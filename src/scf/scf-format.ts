/**
 * SCF (`.scf`) reader — a Staden chromatogram trace: the called bases, their quality, their peaks and the signal.
 *
 * SCF (Standard Chromatogram Format) is a binary file, big-endian throughout:
 *
 *   Header (128 bytes). The fields this reader uses:
 *     off  field
 *       0  magic ".scf"
 *       4  samples         (uint32 — number of points in the trace)
 *       8  samples_offset  (uint32 — start of the samples section)
 *      12  bases           (uint32 — number of called bases)
 *      24  bases_offset    (uint32 — start of the bases section)
 *      28  comments_size   (uint32)
 *      32  comments_offset (uint32)
 *      36  version[4]      (ASCII, e.g. "2.00" / "3.00")
 *      40  sample_size     (uint32 — bytes in a sample, 1 or 2; not filled in by the oldest files, which have 1)
 *
 *   Samples section — two layouts by version:
 *     • v3.x: all of A, then all of C, G and T. Not the values themselves but the differences of their
 *       differences, in unsigned arithmetic of the sample's own width.
 *     • v2.x: the values as they are, A C G T of one point after another.
 *
 *   Bases section — two layouts by version:
 *     • v3.x (column/SoA): peak indices (bases×uint32), then prob_A/C/G/T (bases bytes each),
 *       then the **base characters** (bases bytes), then spare (bases×3). So the characters begin
 *       at `bases_offset + bases*8`.
 *     • v2.x (interleaved/AoS): `bases` records of 12 bytes each — peak_index(uint32),
 *       prob_A/C/G/T(4), **base char(1)**, spare(3). The character of record i is at
 *       `bases_offset + i*12 + 8`.
 *
 * The record id comes from a `NAME=` field in the comments section when present, else `"scf"`.
 * {@link parseScf} is deliberately lenient (see AGENTS.md): never throws; returns `[]` for a
 * truncated/unreadable file, and best-effort (whatever bases fit) for one truncated mid-section.
 * {@link readScfSamples} is not: a signal cut short would be drawn as if the read ended there.
 */

import { asDataView } from '../abif/bytes';
import { MAX_PHRED } from '../fastx/fastx-format';
import { makeSeqRecord, SeqRecord } from '../seq-record';

const HEADER_SIZE = 128;
/** ".scf" at the start of the file. */
const MAGIC = 0x2e736366;
/** The bases in the order their samples and probabilities are stored. */
export const SCF_BASE_ORDER = 'ACGT';
/** A record of one base in the bases section, in either layout. */
const BASE_SIZE = 12;

/** The called bases of a file. The arrays are parallel. */
export interface ScfBases {
  readonly sequence: string;
  /** The score of each base as the file has it: see {@link isPhred}. */
  readonly scores: readonly number[];
  /** The point of the trace each base has its peak at. */
  readonly positions: readonly number[];
}

/* Report whether these bytes are an SCF file, by its signature. */
export function isScf(bytes: Uint8Array): boolean {
  return bytes.length >= HEADER_SIZE && asDataView(bytes).getUint32(0, false) === MAGIC;
}

/**
 * Tells whether the probabilities of the called bases are Phred scores. The format does not say what they are:
 * today they are, but a base caller may have left them zero or put a scale of its own, up to 255.
 */
export function isPhred(scores: readonly number[]): boolean {
  return scores.some(score => score > 0) && scores.every(score => score <= MAX_PHRED);
}

export function parseScf(input: string | Uint8Array): SeqRecord[] {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  if (!isScf(bytes)) return [];
  const { sequence, scores } = readScfBases(bytes);
  if (sequence.length === 0) return [];
  const record = makeSeqRecord(scfComments(bytes).get('NAME') || 'scf', '', sequence);
  return [isPhred(scores) ? { ...record, qualities: Uint8Array.from(scores) } : record];
}

/** Whether the sections are laid out column by column, as they are since version 3. */
function isColumnar(bytes: Uint8Array): boolean {
  return Number.parseFloat(String.fromCharCode(...bytes.subarray(36, 40))) >= 3;
}

/** Read the called bases, as many as are there. A base the caller could not tell, written as `-`, is an `N`. */
export function readScfBases(bytes: Uint8Array): ScfBases {
  const view = asDataView(bytes);
  const bases = view.getUint32(12, false);
  const offset = view.getUint32(24, false);
  if (bases === 0 || offset === 0) return { sequence: '', scores: [], positions: [] };

  // Where the letter of base `i` lies, its peak, and the probability of the base number `k` of `SCF_BASE_ORDER` there.
  const columns = isColumnar(bytes);
  const letterAt = (i: number): number => offset + (columns ? bases * 8 + i : i * BASE_SIZE + 8);
  const peakAt = (i: number): number => offset + i * (columns ? 4 : BASE_SIZE);
  const probabilityAt = (i: number, k: number): number =>
    offset + (columns ? bases * (4 + k) + i : i * BASE_SIZE + 4 + k);

  let sequence = '';
  const scores: number[] = [];
  const positions: number[] = [];
  for (let i = 0; i < bases && letterAt(i) < bytes.length; i++) {
    const code = bytes[letterAt(i)];
    // Keep printable base symbols only; a padding NUL or stray control byte isn't a residue.
    if (code <= 0x20 || code >= 0x7f) continue;
    const letter = code === 0x2d ? 'N' : String.fromCharCode(code);
    sequence += letter;
    const called = SCF_BASE_ORDER.indexOf(letter.toUpperCase());
    // A base that is none of the four has the best of their scores.
    scores.push(
      called >= 0 ? bytes[probabilityAt(i, called)] : Math.max(...[0, 1, 2, 3].map(k => bytes[probabilityAt(i, k)])),
    );
    positions.push(view.getUint32(peakAt(i), false));
  }
  return { sequence, scores, positions };
}

/** Read the signal of the four bases, in the order of {@link SCF_BASE_ORDER}. Throws when it is not all there. */
export function readScfSamples(bytes: Uint8Array): number[][] {
  const view = asDataView(bytes);
  const samples = view.getUint32(4, false);
  const offset = view.getUint32(8, false);
  const size = view.getUint32(40, false) === 2 ? 2 : 1;
  const channels = SCF_BASE_ORDER.length;
  if (samples === 0) throw new Error('The SCF file has no trace.');
  if (offset + samples * channels * size > bytes.length)
    throw new Error('The SCF file is cut short: its trace is not all there.');

  const columns = isColumnar(bytes);
  const valueAt = (index: number): number =>
    size === 2 ? view.getUint16(offset + index * 2, false) : view.getUint8(offset + index);
  return Array.from({ length: channels }, (_, channel) => {
    const values = new Array<number>(samples);
    if (!columns) {
      for (let i = 0; i < samples; i++) values[i] = valueAt(i * channels + channel);
      return values;
    }
    const mask = size === 2 ? 0xffff : 0xff;
    let step = 0;
    let value = 0;
    for (let i = 0; i < samples; i++) {
      step = (step + valueAt(channel * samples + i)) & mask;
      value = (value + step) & mask;
      values[i] = value;
    }
    return values;
  });
}

/** The `KEY=value` lines of the comments section, by the key in capitals; the first of a repeated one counts. */
export function scfComments(bytes: Uint8Array): ReadonlyMap<string, string> {
  const view = asDataView(bytes);
  const size = view.getUint32(28, false);
  const offset = view.getUint32(32, false);
  const comments = new Map<string, string>();
  if (size === 0 || offset === 0 || offset + size > bytes.length) return comments;
  const text = new TextDecoder().decode(bytes.subarray(offset, offset + size));
  for (const line of text.split(/[\r\n\0]+/)) {
    const [, key, value] = /^([^=]+)=(.*)$/.exec(line) ?? [];
    if (key && !comments.has(key.toUpperCase())) comments.set(key.toUpperCase(), value.trim());
  }
  return comments;
}
