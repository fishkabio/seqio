/**
 * Multiple-sequence-alignment writers: Clustal and PHYLIP.
 *
 * Both formats hold a rectangle — every row as long as every other — and name a row by one token.
 * The writers make what they are given fit, so that what they write always reads back:
 *
 * - a row shorter than the longest is filled out with `-` at its end;
 * - whitespace inside a name becomes `_`, and a row with no name is called `seq<N>` by its place;
 * - whitespace inside a row is dropped before anything is measured: a row is its residues.
 *
 * The rows are written as given otherwise: gap symbols, case and ambiguity codes are the caller's.
 * (FASTA, which holds ragged rows and free-text names as they are, is `formatFasta`.)
 *
 * A column is one UTF-16 unit, as it is to the readers: residues and gap symbols are ASCII. A symbol
 * from outside the basic plane takes two columns, and a Clustal block may end between them — such a
 * row is not promised to read back.
 *
 * What the writers preserve is what a file opened again holds — not what every program downstream
 * accepts. Tree builders are stricter about names than the formats are (RAxML refuses two rows of
 * one name, and reads `Homo sapiens` and `Homo_sapiens` as one), and some readers refuse `.` as a
 * gap; neither is repaired here.
 */

import { SeqRecord } from '../seq-record';

/** How a Clustal alignment is laid out. */
export interface ClustalWriteOptions {
  /** Columns per block; `<= 0` writes each row on one line. Default 60. */
  lineWidth?: number;
}

const DEFAULT_BLOCK_WIDTH = 60;
const GAP = '-';

/**
 * Serialize rows as a Clustal (`.aln`) alignment, interleaved in blocks (trailing newline included).
 *
 * A Clustal reader puts the blocks of a row back together by its name, so two rows of one name would
 * read back as one. Every name is therefore written once: a repeated one gets `_2`, `_3`… after it.
 * No conservation line is written — it is optional, and the one Clustal computes is not ours to claim.
 *
 * Rows of no columns at all are written as their names alone, and a reader finds no rows in that:
 * the format has no way to say "a row, and nothing in it".
 */
export function formatClustal(records: readonly SeqRecord[], options?: ClustalWriteOptions): string {
  const rows = rectangle(records);
  const names = uniqueNames(rowNames(records));
  const width = rows[0]?.length ?? 0;
  const nameWidth = longest(names);
  const lineWidth = options?.lineWidth ?? DEFAULT_BLOCK_WIDTH;
  // Whole columns to a block, or the whole row: a width under one would write blocks of nothing.
  const step = lineWidth >= 1 ? Math.floor(lineWidth) : Math.max(1, width);
  const lines = ['CLUSTAL format alignment', ''];
  for (let start = 0; start < Math.max(1, width) && rows.length > 0; start += step) {
    lines.push('');
    for (let index = 0; index < rows.length; index++) {
      lines.push(`${names[index].padEnd(nameWidth)}   ${rows[index].slice(start, start + step)}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Serialize rows as a relaxed PHYLIP (`.phy`) alignment: the `<rows> <columns>` line, then a line
 * per row — the name, blanks, the whole row (trailing newline included).
 *
 * One line per row, never interleaved or wrapped: it is the one layout every reader of the format
 * takes the same way (RAxML, IQ-TREE, PhyML). Names are written whole — the strict format's ten
 * characters would cut them, and a name is what ties a row to a leaf of its tree. Rows are found by
 * their place, so a repeated name is written as it is.
 */
export function formatPhylip(records: readonly SeqRecord[]): string {
  const rows = rectangle(records);
  const names = rowNames(records);
  const nameWidth = longest(names);
  const lines = [`${rows.length} ${rows[0]?.length ?? 0}`];
  for (let index = 0; index < rows.length; index++) {
    lines.push(`${names[index].padEnd(nameWidth)}  ${rows[index]}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Length of the longest string — by a loop: a list of a million rows is too many arguments for `Math.max`. */
function longest(strings: readonly string[]): number {
  let length = 0;
  for (const string of strings) if (string.length > length) length = string.length;
  return length;
}

/** The rows with whitespace dropped, each filled out with gaps to the length of the longest. */
function rectangle(records: readonly SeqRecord[]): string[] {
  const rows = records.map(record => record.sequence.replace(/\s+/g, ''));
  const width = longest(rows);
  return rows.map(row => row.padEnd(width, GAP));
}

/** A one-token name for every row: whitespace closed up with `_`, a missing name made from the row's place. */
function rowNames(records: readonly SeqRecord[]): string[] {
  return records.map((record, index) => {
    const name = record.id.trim().replace(/\s+/g, '_');
    return name === '' ? `seq${index + 1}` : name;
  });
}

/**
 * The names with every repeat told apart: the second row of a name gets `_2`, the third `_3` — or the
 * next number that no row already has, so that a suffix never makes a new repeat.
 */
function uniqueNames(names: readonly string[]): string[] {
  const taken = new Set(names);
  /** For a name seen before: the suffix to try next. Only grows, so no suffix is tried twice. */
  const nextSuffix = new Map<string, number>();
  return names.map(name => {
    const next = nextSuffix.get(name);
    if (next === undefined) {
      nextSuffix.set(name, 2);
      return name;
    }
    let suffix = next;
    while (taken.has(`${name}_${suffix}`)) suffix++;
    nextSuffix.set(name, suffix + 1);
    const unique = `${name}_${suffix}`;
    taken.add(unique);
    return unique;
  });
}
