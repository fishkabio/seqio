/**
 * SCF (`.scf`) reader — the called base sequence from a Staden chromatogram trace.
 *
 * SCF (Standard Chromatogram Format) is a binary trace file. The **called bases** and
 * their quality are extracted here (the trace samples are ignored — this library reads sequences):
 *
 *   Header (128 bytes, big-endian). The fields this reader uses:
 *     off  field
 *       0  magic ".scf"
 *      12  bases          (uint32 — number of called bases)
 *      24  bases_offset   (uint32 — start of the bases section)
 *      36  version[4]     (ASCII, e.g. "2.00" / "3.00")
 *      28  comments_size  (uint32)
 *      32  comments_offset(uint32)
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
 * Deliberately lenient (see AGENTS.md): never throws; returns `[]` for a truncated/unreadable
 * file, and best-effort (whatever bases fit) for one truncated mid-section.
 */

import { MAX_PHRED } from '../fastx/fastx-format';
import { makeSeqRecord, SeqRecord } from '../seq-record';

const HEADER_SIZE = 128;
/** The bases in the order their probabilities are stored. */
const PROBABILITY_ORDER = 'ACGT';

/**
 * Tells whether the probabilities of the called bases are Phred scores. The format does not say what they are:
 * today they are, but a base caller may have left them zero or put a scale of its own, up to 255.
 */
function isPhred(scores: readonly number[]): boolean {
  return scores.some(score => score > 0) && scores.every(score => score <= MAX_PHRED);
}

export function parseScf(input: string | Uint8Array): SeqRecord[] {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  if (bytes.length < HEADER_SIZE) return [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Magic ".scf" (0x2E736366) at offset 0.
  if (dv.getUint32(0, false) !== 0x2e736366) return [];

  const bases = dv.getUint32(12, false);
  const basesOffset = dv.getUint32(24, false);
  const version = String.fromCharCode(bytes[36], bytes[37], bytes[38], bytes[39]);
  if (bases === 0 || basesOffset === 0) return [];

  // Where the letter of base `i` lies, and the probability of the base number `k` of `PROBABILITY_ORDER` there.
  const columns = Number.parseFloat(version) >= 3;
  const letterAt = (i: number): number => basesOffset + (columns ? bases * 8 + i : i * 12 + 8);
  const probabilityAt = (i: number, k: number): number =>
    basesOffset + (columns ? bases * (4 + k) + i : i * 12 + 4 + k);

  let sequence = '';
  const scores: number[] = [];
  for (let i = 0; i < bases && letterAt(i) < bytes.length; i++) {
    const code = bytes[letterAt(i)];
    // Keep printable base symbols only; a padding NUL or stray control byte isn't a residue.
    if (code <= 0x20 || code >= 0x7f) continue;
    const letter = String.fromCharCode(code);
    sequence += letter;
    const called = PROBABILITY_ORDER.indexOf(letter.toUpperCase());
    // A base that is none of the four has the best of their scores.
    scores.push(
      called >= 0 ? bytes[probabilityAt(i, called)] : Math.max(...[0, 1, 2, 3].map(k => bytes[probabilityAt(i, k)])),
    );
  }
  if (sequence.length === 0) return [];

  const record = makeSeqRecord(readName(bytes, dv), '', sequence);
  return [isPhred(scores) ? { ...record, qualities: Uint8Array.from(scores) } : record];
}

/** The `NAME=` value from the SCF comments section, or `"scf"` when absent/unreadable. */
function readName(bytes: Uint8Array, dv: DataView): string {
  const size = dv.getUint32(28, false);
  const offset = dv.getUint32(32, false);
  if (size === 0 || offset === 0 || offset + size > bytes.length) return 'scf';
  let text = '';
  for (let i = offset; i < offset + size; i++) text += String.fromCharCode(bytes[i]);
  // Comments are newline-separated `KEY=value` lines; take NAME if present.
  const m = /^NAME=(.+)$/im.exec(text);
  return m ? m[1].trim() || 'scf' : 'scf';
}
