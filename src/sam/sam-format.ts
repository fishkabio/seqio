/**
 * SAM (`.sam`) reader — read-sequence extraction.
 *
 * SAM is a read-alignment format: one record per alignment, tab-delimited, with 11 mandatory
 * fields (QNAME FLAG RNAME POS MAPQ CIGAR RNEXT PNEXT TLEN SEQ QUAL). This reader returns each
 * record's read sequence — field 10, `SEQ`. Records whose SEQ is `*` (sequence not stored) are
 * skipped: there's nothing to pick.
 *
 * The sequence is returned VERBATIM as written. For a reverse-strand alignment (FLAG bit 0x10) SAM
 * already stores the reverse complement (reference-forward orientation), so that reference-oriented
 * sequence is what you get — it is deliberately not un-flipped to the original read orientation; `reverseStrand` marks it.
 *
 * One sequence per read: secondary (FLAG 0x100) and supplementary (0x800) alignments are skipped —
 * they re-map the same read (a duplicate, or a hard-clipped split fragment), which would pollute a
 * "pick the sequences" list. What's kept is the read's SEQ from its primary (or unmapped) record —
 * i.e. the sequence as SAM stores it, which for a hard-clipped primary alignment omits the clipped
 * flanks rather than reconstructing the original full read.
 *
 * `@`-prefixed lines are skipped as headers — the SAM spec's QNAME charset `[!-?A-~]` excludes '@'
 * (0x40) precisely so a read name can never be confused with a header. Lenient: never throws; lines
 * with fewer than 11 fields are ignored rather than rejected.
 */

import { SeqRecord } from '../seq-record';
import { toLines } from '../text';
import { SamAlignment, SamAlignments, SamReference } from './alignments';
import { isSecondaryOrSupplementary, mateId, readRecord } from './common';

export function parseSam(input: string | Uint8Array): SeqRecord[] {
  const records: SeqRecord[] = [];
  for (const line of toLines(input)) {
    if (line.length === 0 || line.charCodeAt(0) === 0x40) continue; // '@' header / blank
    const f = line.split('\t');
    if (f.length < 11) continue;
    const seq = f[9];
    if (!seq || seq === '*') continue;
    const flag = int(f[1]);
    if (isSecondaryOrSupplementary(flag)) continue; // one sequence per read
    const scores = phred33(f[10], seq.length);
    records.push(
      readRecord(
        { name: f[0], flag, referenceName: f[2], position: int(f[3]), sequence: seq },
        scores && Uint8Array.from(scores, score => Math.max(0, score)),
      ),
    );
  }
  return records;
}

/** Reads a SAM with the placement of every read. Lines with fewer than 11 fields are left out. */
export function parseSamAlignments(input: string | Uint8Array): SamAlignments {
  const references: SamReference[] = [];
  const records: SamAlignment[] = [];
  for (const line of toLines(input)) {
    if (line.length === 0) continue;
    const f = line.split('\t');
    if (line.charCodeAt(0) === 0x40) {
      if (f[0] !== '@SQ') continue;
      const name = f.find(field => field.startsWith('SN:'))?.slice(3);
      if (name) references.push({ name, length: int(f.find(field => field.startsWith('LN:'))?.slice(3) ?? '') });
      continue;
    }
    if (f.length < 11) continue;
    const flag = int(f[1]);
    const sequence = f[9] === '*' ? '' : f[9];
    const record: SamAlignment = {
      name: mateId(f[0], flag),
      flag,
      referenceName: f[2] === '*' ? null : f[2],
      start: int(f[3]) - 1,
      cigar: f[5],
      sequence,
    };
    const qualities = phred33(f[10], sequence.length);
    records.push(qualities ? { ...record, qualities } : record);
  }
  return { references, records };
}

/** QUAL is Phred+33, or '*' when it was not kept. One base of Q9 is written '*' too, and is read as not kept. */
function phred33(text: string, length: number): number[] | undefined {
  if (length === 0 || text === '*' || text.length !== length) return undefined;
  const scores = new Array<number>(length);
  for (let i = 0; i < length; i++) scores[i] = text.charCodeAt(i) - 33;
  return scores;
}

function int(s: string): number {
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) ? n : 0;
}
