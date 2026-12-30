/**
 * BAM (`.bam`) reader — read-sequence extraction from the binary alignment format.
 *
 * BAM is the binary twin of SAM. On disk it is BGZF-compressed (a gzip stream of concatenated
 * blocks); this reader expects the INFLATED bytes — starting with the "BAM\1" magic. The caller
 * peels the wrapper first with `gunzip`, which reads all of BGZF's members.
 *
 * Semantics mirror the SAM reader exactly (see {@link parseSam}): one sequence per read (secondary
 * 0x100 / supplementary 0x800 skipped), reverse-strand sequence stored verbatim (reference-forward),
 * id = read name (+ /1,/2 for paired mates), description = "RNAME:POS (+/-)" or "unmapped". Records
 * without a stored sequence (l_seq = 0) are skipped. Lenient: on any truncation or garble it stops
 * and returns what it parsed cleanly, never throwing.
 */

import { SeqRecord } from '../seq-record';
import { SamAlignment, SamAlignments, SamReference } from './alignments';
import { isSecondaryOrSupplementary, mateId, readRecord } from './common';

/** 4-bit encoded base → IUPAC letter (BAM spec `seq_nt16_str`), indexed by nibble 0–15. */
const SEQ_NT16 = '=ACMGRSVTWYHKDBN';

/** Fixed-size prefix of an alignment record before the variable read_name/cigar/seq/qual/tags. */
const ALIGN_FIXED = 32;

export function parseBam(bytes: Uint8Array): SeqRecord[] {
  const records: SeqRecord[] = [];
  walkBam(bytes, (raw, references) => {
    if (raw.sequenceLength === 0 || isSecondaryOrSupplementary(raw.flag)) return;
    const { name, flag } = raw;
    records.push(
      readRecord(
        {
          name,
          flag,
          referenceName: references[raw.refId]?.name,
          position: raw.pos + 1,
          sequence: raw.sequence(),
        },
        raw.qualities(),
      ),
    );
  });
  return records;
}

/**
 * Reads a BAM with the placement of every read; the bytes are the inflated ones, as for {@link parseBam}.
 * The records are the same `parseSamAlignments` gives for the SAM of this file.
 */
export function parseBamAlignments(bytes: Uint8Array): SamAlignments {
  const records: SamAlignment[] = [];
  const references = walkBam(bytes, (raw, known) => {
    const record: SamAlignment = {
      name: mateId(raw.name, raw.flag),
      flag: raw.flag,
      referenceName: known[raw.refId]?.name ?? null,
      start: raw.pos,
      cigar: raw.cigar(),
      sequence: raw.sequence(),
    };
    const qualities = raw.qualities();
    records.push(qualities ? { ...record, qualities: Array.from(qualities) } : record);
  });
  return { references, records };
}

/** A record as it lies in the file; what takes decoding is decoded when asked for. */
interface RawBamRecord {
  readonly name: string;
  readonly flag: number;
  readonly refId: number;
  readonly pos: number;
  readonly sequenceLength: number;
  readonly cigar: () => string;
  readonly sequence: () => string;
  readonly qualities: () => Uint8Array | undefined;
}

/** Goes over the records in file order and returns the reference table. Stops at the first broken one. */
function walkBam(
  bytes: Uint8Array,
  visit: (record: RawBamRecord, references: readonly SamReference[]) => void,
): readonly SamReference[] {
  const references: SamReference[] = [];
  // "BAM\1" magic — absent unless the BGZF/gzip wrapper was already inflated by the caller.
  if (!(bytes[0] === 0x42 && bytes[1] === 0x41 && bytes[2] === 0x4d && bytes[3] === 0x01)) return references;

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();
  const cstr = (at: number, len: number): string => dec.decode(bytes.subarray(at, at + Math.max(0, len - 1)));

  // Header + reference table. Every length is bounds-checked BEFORE advancing: a malformed header
  // (e.g. a huge n_ref with a non-advancing negative l_name) must not loop/allocate unboundedly on
  // untrusted input — bail out with whatever was parsed (nothing, here) instead.
  const len = bytes.length;
  let p = 4;
  if (p + 4 > len) return references;
  const lText = dv.getInt32(p, true);
  p += 4;
  if (lText < 0 || p + lText + 4 > len) return references;
  p += lText; // skip the SAM header text
  const nRef = dv.getInt32(p, true);
  p += 4;
  for (let i = 0; i < nRef; i++) {
    if (p + 4 > len) return references;
    const lName = dv.getInt32(p, true);
    p += 4;
    if (lName <= 0 || p + lName + 4 > len) return references;
    references.push({ name: cstr(p, lName), length: dv.getInt32(p + lName, true) });
    p += lName + 4; // name + l_ref
  }

  while (p + 4 <= len) {
    const blockSize = dv.getInt32(p, true);
    p += 4;
    if (blockSize < ALIGN_FIXED || p + blockSize > len) break; // truncated → stop cleanly
    const end = p + blockSize;
    const lReadName = dv.getUint8(p + 8);
    const nCigar = dv.getUint16(p + 12, true);
    const lSeq = dv.getInt32(p + 16, true);
    const cigarAt = p + ALIGN_FIXED + lReadName;
    const seqAt = cigarAt + nCigar * 4;
    const qualAt = seqAt + ((lSeq + 1) >> 1);
    // A record whose own lengths do not fit in it is broken; the next one is still where it says.
    if (lSeq >= 0 && qualAt + lSeq <= end) {
      visit(
        {
          name: cstr(p + ALIGN_FIXED, lReadName),
          flag: dv.getUint16(p + 14, true),
          refId: dv.getInt32(p, true),
          pos: dv.getInt32(p + 4, true),
          sequenceLength: lSeq,
          cigar: () => decodeCigar(dv, cigarAt, nCigar),
          sequence: () => decodeSeq(bytes, seqAt, lSeq),
          // 0xFF in the first score stands for "not stored".
          qualities: () => (lSeq === 0 || bytes[qualAt] === 0xff ? undefined : bytes.slice(qualAt, qualAt + lSeq)),
        },
        references,
      );
    }
    p = end;
  }
  return references;
}

/** The operations of a CIGAR by their code in BAM. */
const CIGAR_OPS = 'MIDNSHP=X';

function decodeCigar(dv: DataView, at: number, count: number): string {
  if (count === 0) return '*';
  let cigar = '';
  for (let i = 0; i < count; i++) {
    const packed = dv.getUint32(at + i * 4, true);
    cigar += `${packed >>> 4}${CIGAR_OPS[packed & 0x0f] ?? '?'}`;
  }
  return cigar;
}

/** Decode `lSeq` 4-bit-packed bases (2 per byte, high nibble first) starting at byte offset `at`. */
function decodeSeq(bytes: Uint8Array, at: number, lSeq: number): string {
  let s = '';
  for (let i = 0; i < lSeq; i++) {
    const byte = bytes[at + (i >> 1)];
    s += SEQ_NT16[i & 1 ? byte & 0x0f : byte >> 4];
  }
  return s;
}
