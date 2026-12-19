/**
 * Multiple-sequence-alignment readers — one aligned row = one record.
 *
 * Covers the common alignment formats: Clustal (`.aln`), Stockholm (`.sto`/`.stk`),
 * PHYLIP (`.phy`), NEXUS (`.nex`), GCG/MSF (`.msf`) and MEGA (`.meg`). Each returns the alignment's rows
 * as {@link SeqRecord}s: `id` = the taxon/sequence name, `sequence` = that row **with its
 * gap characters preserved** (an aligned row is data; de-gapping is a caller's choice).
 * Only line spacing and wrap are removed. No description field — these formats don't carry
 * a per-row one.
 *
 * Deliberately lenient (see AGENTS.md): never throws, best-effort on malformed input, and
 * always returns every row it can. Interleaved blocks are accumulated by name.
 */

import { makeSeqRecord, Molecule, SeqRecord } from '../seq-record';
import { decodeText, isBlank, stripWhitespace, toLines } from '../text';

/** Accumulates aligned blocks by row name, preserving first-seen order (handles interleaving). */
class Alignment {
  private readonly order: string[] = [];
  private readonly blocks = new Map<string, string[]>();

  add(name: string, block: string): void {
    const parts = this.blocks.get(name);
    if (parts) parts.push(block);
    else {
      this.blocks.set(name, [block]);
      this.order.push(name);
    }
  }

  toRecords(): SeqRecord[] {
    return this.order.map(name => makeSeqRecord(name, '', stripWhitespace((this.blocks.get(name) ?? []).join(''))));
  }
}

/** Alignment-column characters: residues (any letter/digit), gaps and match/missing symbols. */
const ALIGN_BLOCK = /^[A-Za-z0-9.*?~-]+$/;

/** Read a Clustal (`.aln`) alignment. Also handles the Clustal-format output of MUSCLE, MAFFT, etc. */
export function parseClustal(input: string | Uint8Array): SeqRecord[] {
  const aln = new Alignment();
  let seenFirst = false;
  let banner = false;
  for (const line of toLines(input)) {
    // Blank lines separate blocks; a conservation line is indented (no name in column 0).
    if (isBlank(line) || /^\s/.test(line)) continue;
    if (!seenFirst) {
      seenFirst = true;
      // The program banner is the first line; every aligner emits its own. Skip it — the
      // block guard below also rejects a banner's prose token, so this is belt-and-braces.
      if (
        /multiple (sequence )?alignment/i.test(line) ||
        /^(CLUSTAL|MUSCLE|MAFFT|T-?COFFEE|PROBCONS|KALIGN|MVIEW|PROMALS)/i.test(line)
      ) {
        banner = true;
        continue;
      }
    }
    const m = /^(\S+)\s+(\S+)/.exec(line); // name + one block (trailing coordinate columns ignored)
    // Under a banner every such line is a row, whatever symbols it holds: dropping a block for an
    // odd character would shift the rest of that row under the wrong columns. With no banner the
    // symbols are what tells a row from prose.
    if (m && (banner || ALIGN_BLOCK.test(m[2]))) aln.add(m[1], m[2]);
  }
  return aln.toRecords();
}

/** Read a Stockholm (`.sto`/`.stk`) alignment; multiple `//`-separated alignments are all returned. */
export function parseStockholm(input: string | Uint8Array): SeqRecord[] {
  const records: SeqRecord[] = [];
  let aln = new Alignment();
  for (const line of toLines(input)) {
    if (line.startsWith('//')) {
      records.push(...aln.toRecords());
      aln = new Alignment();
      continue;
    }
    // '#' lines are the header and #=GF/#=GC/#=GR/#=GS markup — not sequence rows.
    if (isBlank(line) || line.startsWith('#')) continue;
    const m = /^(\S+)\s+(\S+)/.exec(line);
    if (m) aln.add(m[1], m[2]);
  }
  records.push(...aln.toRecords());
  return records;
}

/**
 * Read a PHYLIP (`.phy`) alignment. Supports relaxed (whitespace-delimited names) interleaved
 * and single-block layouts — the common modern output (RAxML/PhyML/aligners). The first line is
 * `<ntax> <nchar>`; the next `ntax` non-blank lines carry names + the first block; any further
 * non-blank lines are interleaved continuation, appended round-robin and clipped at `nchar` so a
 * stray line can't overrun residues into another taxon.
 *
 * Limitation: multi-line *sequential* PHYLIP (each taxon's whole sequence spanning consecutive
 * lines before the next taxon) is read as interleaved and would be misassigned; it is rare next to
 * interleaved output. Single-line sequential (one line per taxon) reads correctly.
 */
export function parsePhylip(input: string | Uint8Array): SeqRecord[] {
  const lines = toLines(input);
  let i = 0;
  while (i < lines.length && isBlank(lines[i])) i++;
  const header = (lines[i] ?? '').trim().split(/\s+/);
  const ntax = Number.parseInt(header[0] ?? '', 10);
  const nchar = Number.parseInt(header[1] ?? '', 10);
  if (!Number.isFinite(ntax) || ntax <= 0) return []; // no "<ntax> <nchar>" header — not PHYLIP
  i++;

  const names: string[] = [];
  const rows: string[] = [];
  for (; i < lines.length && names.length < ntax; i++) {
    if (isBlank(lines[i])) continue;
    const m = /^(\S+)\s+(.*)$/.exec(lines[i]);
    if (!m) continue;
    names.push(m[1]);
    rows.push(m[2].replace(/\s+/g, ''));
  }
  const nt = names.length;
  if (nt === 0) return [];

  // Remaining non-blank lines: interleaved continuation, appended round-robin. Bound each row
  // at nchar (when known) so a stray/sequential line can't overrun residues into another taxon.
  const cap = Number.isFinite(nchar) && nchar > 0 ? nchar : Number.POSITIVE_INFINITY;
  for (let k = 0; i < lines.length; i++) {
    if (isBlank(lines[i])) continue;
    const idx = k % nt;
    if (rows[idx].length < cap) rows[idx] += lines[i].replace(/\s+/g, '');
    k++;
  }
  return names.map((name, idx) =>
    makeSeqRecord(name, '', cap === Number.POSITIVE_INFINITY ? rows[idx] : rows[idx].slice(0, cap)),
  );
}

/**
 * Read a NEXUS (`.nex`) DATA/CHARACTERS block's MATRIX. Handles interleaved matrices (names
 * repeat across blocks), space-grouped rows, a first row written on the MATRIX line itself, and a
 * final row that closes the matrix with `;`.
 *
 * The symbols the block's FORMAT command declares are resolved, so every row means what it says on
 * its own (see {@link applySymbolRoles}): `MATCHCHAR` — "same state as the first taxon here" — is
 * replaced by that state, a `GAP` symbol becomes `-` and a `MISSING` symbol becomes `?`. Nothing is
 * assumed without a declaration: NEXUS has no default match character.
 *
 * Only a matrix of characters is read: the MATRIX of a DISTANCES block holds numbers, and is passed
 * over on the way to the one that holds sequence.
 *
 * Not supported: label-less matrices (`FORMAT LABELS=NO`, relying on TAXLABELS order), whose rows
 * carry no name and are skipped; and `TRANSPOSE`, whose rows are characters rather than taxa — they
 * are returned as rows all the same, with the match character left unresolved.
 */
export function parseNexus(input: string | Uint8Array): SeqRecord[] {
  // Comments may be inline — in the middle of a row, too, and over a line break, which then breaks
  // no row. A bracket inside a quoted taxon name is part of the name.
  const text = stripComments(decodeText(input), { literalQuotes: `'"` });
  const aln = new Alignment();
  let inMatrix = false;
  // Everything before the MATRIX: the FORMAT command of its block is in there.
  const preamble: string[] = [];
  /** Reads one line of the matrix; returns true when it closes the matrix. */
  const readRow = (line: string): boolean => {
    // MATRIX ends at the first ';' — whatever follows it on the line is another command.
    const end = semicolonIndex(line);
    const endsMatrix = end >= 0;
    const data = (endsMatrix ? line.slice(0, end) : line).trim();
    if (isBlank(data)) return endsMatrix;
    // name + the REST of the row (residues may be space-grouped), unquoting a 'quoted name'.
    const m = /^("(?:[^"]|"")+"|'(?:[^']|'')+'|\S+)\s+(.+)$/.exec(data);
    if (m) aln.add(unquoteNexusLabel(m[1]), m[2].replace(/\s+/g, ''));
    return endsMatrix;
  };
  // Inside a MATRIX of another kind of block (DISTANCES, say): its rows are not sequences.
  let skipping = false;
  /** Reads one line outside a matrix of characters; returns true when it opened one and closed it too. */
  const readLine = (line: string): boolean => {
    if (skipping) {
      // The matrix ends at its `;` — and what follows on the line is commands again: an END, the
      // BEGIN of the block that does hold the sequences.
      const rest = afterSemicolon(line);
      if (rest === undefined) return false;
      skipping = false;
      return readLine(rest);
    }
    // The MATRIX keyword opens the data. It starts a command: a line, or what follows a `;` on one.
    const at = matrixCommandStart(line);
    if (at < 0) {
      preamble.push(line);
      return false;
    }
    preamble.push(line.slice(0, at));
    const rest = line.slice(at).replace(/^\s*matrix\b/i, '');
    if (!holdsCharacters(nexusContext(preamble.join('\n')).block)) {
      skipping = true;
      return readLine(rest);
    }
    inMatrix = true;
    // The first row may share the line with the keyword.
    return readRow(rest);
  };
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (inMatrix ? readRow(line) : readLine(line)) break;
  }
  const options = formatOptions(nexusContext(preamble.join('\n')).format);
  const records = applySymbolRoles(aln.toRecords(), nexusSymbolRoles(options), nexusSites);
  return declareMolecule(records, nexusMolecule(options));
}

/**
 * Returns where on a line a MATRIX command starts — at its beginning, or right after the `;` of
 * another command — or -1 when the line has none.
 */
function matrixCommandStart(line: string): number {
  let start = 0;
  for (let index = 0; index <= line.length; index++) {
    if (index === line.length || line[index] === ';') {
      if (/^\s*matrix\b/i.test(line.slice(start))) return start;
      start = index + 1;
    } else {
      const close = quotedSpanEnd(line, index);
      if (close > 0) index = close - 1;
    }
  }
  return -1;
}

/** Returns the index of the first `;` of a line that is not inside a quoted span, or -1. */
function semicolonIndex(line: string): number {
  for (let index = 0; index < line.length; index++) {
    if (line[index] === ';') return index;
    const close = quotedSpanEnd(line, index);
    if (close > 0) index = close - 1;
  }
  return -1;
}

/** Returns what follows that `;`, if the line has one. */
function afterSemicolon(line: string): string | undefined {
  const index = semicolonIndex(line);
  return index < 0 ? undefined : line.slice(index + 1);
}

/**
 * Tells whether the MATRIX of a block is a matrix of characters — rows of sequence. DATA and
 * CHARACTERS blocks hold one; a DISTANCES block has a MATRIX too, of numbers. A MATRIX outside any
 * block is taken for sequence: a file cut down to its matrix is still readable.
 */
function holdsCharacters(block: string): boolean {
  return block === '' || block === 'data' || block === 'characters';
}

/** A label as it is meant: without its quotes, a doubled quote inside standing for one. */
function unquoteNexusLabel(label: string): string {
  const quote = label[0];
  if ((quote !== "'" && quote !== '"') || label.length < 2 || !label.endsWith(quote)) return label;
  return label
    .slice(1, -1)
    .split(quote + quote)
    .join(quote);
}

/**
 * Splits text into commands at every `;` that is not inside a quoted span — a title may hold one.
 * A quote has to close on its line to open a span, as in {@link stripComments}.
 */
function splitCommands(text: string): string[] {
  const commands: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === ';') {
      commands.push(text.slice(start, index));
      start = index + 1;
    } else {
      const close = quotedSpanEnd(text, index);
      if (close > 0) index = close - 1;
    }
  }
  commands.push(text.slice(start));
  return commands;
}

/**
 * Returns the index just past the quote that closes the quoted span opened at `start`, or -1 when
 * no span opens there. A quote opens one only where a token starts and only if it closes on the
 * same line: anywhere else it is an apostrophe (`O'Brien`), which must not pair up with the next
 * one down the file and hide what stands between them.
 */
function quotedSpanEnd(text: string, start: number): number {
  const quote = text[start];
  if (quote !== "'" && quote !== '"') return -1;
  if (start > 0 && !/[\s=;,]/.test(text[start - 1])) return -1;
  for (let index = start + 1; index < text.length; index++) {
    const char = text[index];
    if (char === '\n' || char === '\r') return -1;
    if (char !== quote) continue;
    // A doubled quote is a quote inside the span, not its end.
    if (text[index + 1] === quote) index++;
    else return index + 1;
  }
  return -1;
}

/** What the symbols of a matrix stand for, as its file declares them. */
interface SymbolRoles {
  /** "The same state as the first row has in this column." */
  readonly identity?: string;
  readonly gap?: string;
  readonly missing?: string;
  /** Whether a letter used as a symbol differs from the same letter in the other case. */
  readonly respectCase: boolean;
}

const GAP_SYMBOL = '-';
const MISSING_SYMBOL = '?';

/**
 * Where a MATRIX stands, judging by the commands before it: the name of its block, in lower case
 * (empty outside any block), and the FORMAT command of that block. A block boundary forgets the
 * FORMAT before it: the command of another block says nothing about this matrix.
 */
function nexusContext(preamble: string): { block: string; format: string } {
  let block = '';
  let format = '';
  // The `#NEXUS` header has no `;` of its own: it stands in front of the first command.
  for (const command of splitCommands(preamble.replace(/^\s*#nexus\b/i, ''))) {
    const begin = /^\s*begin\s+(\S+)/i.exec(command);
    if (begin) {
      block = begin[1].toLowerCase();
      format = '';
    } else if (/^\s*(?:end|endblock)\b/i.test(command)) {
      block = '';
      format = '';
    } else if (/^\s*format\b/i.test(command)) {
      format = command;
    }
  }
  return { block, format };
}

/**
 * The options of a FORMAT command (see {@link nexusContext}). A quoted list of values (SYMBOLS="...")
 * is data, not options: nothing is to be read out of it. A quoted single character is a symbol and
 * stays.
 */
function formatOptions(format: string): string {
  return format.replace(/(['"])((?:(?!\1)[\s\S])*)\1/g, (span: string, _quote: string, value: string) =>
    value.length === 1 ? span : ' ',
  );
}

/**
 * The molecules a NEXUS `DATATYPE` or a MEGA `DataType` may name, by the value in lower case. Any other
 * value — STANDARD (the NEXUS default), CONTINUOUS, MIXED, Distance — declares no molecule.
 */
const DATA_TYPE_MOLECULES: ReadonlyMap<string, Molecule> = new Map([
  ['dna', 'dna'],
  ['rna', 'rna'],
  ['nucleotide', 'nucleotide'],
  ['protein', 'protein'],
]);

/** The value of a data-type option: up to a blank, a `;`, or the `(` of `MIXED(…)`. */
const DATA_TYPE_VALUE = '[^\\s;()]+';

/** Reads the molecule the `DATATYPE` of a FORMAT command declares. */
function nexusMolecule(options: string): Molecule | undefined {
  const value = new RegExp(`\\bdatatype\\s*=\\s*(${DATA_TYPE_VALUE})`, 'i').exec(options)?.[1];
  return value === undefined ? undefined : DATA_TYPE_MOLECULES.get(value.toLowerCase());
}

/** Gives every record the molecule its file declares, if it declares one. */
function declareMolecule(records: SeqRecord[], molecule: Molecule | undefined): SeqRecord[] {
  return molecule ? records.map(record => ({ ...record, molecule })) : records;
}

/** Reads the symbols a FORMAT command declares, from its {@link formatOptions}. */
function nexusSymbolRoles(options: string): SymbolRoles {
  const symbolOf = (keyword: string): string | undefined => {
    const m = new RegExp(`\\b${keyword}\\s*=\\s*(?:'([^'])'|"([^"])"|([^\\s'"]))`, 'i').exec(options);
    return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
  };
  return {
    // The rows of a transposed matrix are characters: its first row is not a taxon to copy from.
    identity: /\btranspose\b/i.test(options) ? undefined : symbolOf('matchchar'),
    gap: symbolOf('gap'),
    missing: symbolOf('missing'),
    respectCase: /\brespectcase\b/i.test(options),
  };
}

/** Splits a row into its sites: the pieces that each fill one column of the matrix. */
type SiteSplitter = (sequence: string) => readonly string[];

/** One character, one site — every format but NEXUS. */
const characterSites: SiteSplitter = sequence => Array.from(sequence);

const GROUP_CLOSERS: Record<string, string | undefined> = { '{': '}', '(': ')' };

/**
 * The sites of a NEXUS row. A site is one character, or a set of states written in braces or
 * parentheses — `{AG}`, `(AG)` — which is several characters and still one column. A group that is
 * never closed is not one.
 */
const nexusSites: SiteSplitter = sequence => {
  if (!/[{(]/.test(sequence)) return characterSites(sequence);
  const sites: string[] = [];
  // Once a closer is known to be absent from the rest of the row it is not looked for again.
  const absent = new Set<string>();
  for (let index = 0; index < sequence.length; ) {
    const closer = GROUP_CLOSERS[sequence[index]];
    const end = closer === undefined || absent.has(closer) ? -1 : sequence.indexOf(closer, index + 1);
    if (closer !== undefined && end < 0) absent.add(closer);
    const next = end < 0 ? index + 1 : end + 1;
    sites.push(sequence.slice(index, next));
    index = next;
  }
  return sites;
};

/**
 * Rewrites the rows so that none of them needs the file's declarations to be read:
 * - the identity symbol, in every row but the first, becomes the state the first row has at that
 *   site — its gap or its missing-data symbol included, which is what "the same" means there. It
 *   stays as written where there is nothing to copy: past the end of the first row, or over an
 *   identity symbol of the first row itself;
 * - the declared gap symbol becomes `-` and the declared missing-data symbol becomes `?`. Left as
 *   declared, a missing-data `.` and a gap `.` would be the same character to every later reader.
 *
 * Rows are compared site by site, not character by character: see {@link nexusSites}.
 */
function applySymbolRoles(
  records: SeqRecord[],
  roles: SymbolRoles,
  sitesOf: SiteSplitter = characterSites,
): SeqRecord[] {
  const fold = (symbol: string): string => (roles.respectCase ? symbol : symbol.toLowerCase());
  const identity = roles.identity === undefined ? undefined : fold(roles.identity);
  const gap = roles.gap === undefined || roles.gap === GAP_SYMBOL ? undefined : fold(roles.gap);
  const missing = roles.missing === undefined || roles.missing === MISSING_SYMBOL ? undefined : fold(roles.missing);
  const first = records[0];
  if (first === undefined || (identity === undefined && gap === undefined && missing === undefined)) return records;

  const reference = sitesOf(first.sequence);
  return records.map((record, index) => {
    const { sequence } = record;
    let rewritten = '';
    for (const [site, written] of sitesOf(sequence).entries()) {
      let symbol = written;
      if (index > 0 && fold(symbol) === identity) {
        const meant = reference[site];
        if (meant !== undefined && fold(meant) !== identity) symbol = meant;
      }
      // A set of states is rewritten member by member; its delimiters are not symbols.
      for (const member of symbol) {
        const folded = fold(member);
        rewritten += folded === gap ? GAP_SYMBOL : folded === missing ? MISSING_SYMBOL : member;
      }
    }
    return rewritten === sequence ? record : { ...record, sequence: rewritten };
  });
}

/**
 * Removes the comments of a file: `[…]`, which may hold further comments inside, and — where the
 * format has them — spans between `commentQuotes`. Inside a comment of one kind the marks of the
 * other mean nothing, and neither do they inside a span between `literalQuotes` (a quoted name),
 * which is kept as written and has to close on its own line.
 *
 * A comment leaves nothing behind, a line break inside it included — unless `keepLineBreaks` asks
 * for those, for a format whose rows are told apart by where a line starts.
 *
 * A comment that is never closed is not a comment: the mark that would have opened it, and
 * everything after it, are kept as written.
 */
function stripComments(
  text: string,
  options: { literalQuotes?: string; commentQuotes?: string; keepLineBreaks?: boolean },
): string {
  const { literalQuotes = '', commentQuotes = '', keepLineBreaks = false } = options;
  const remains = (comment: string): string => (keepLineBreaks ? comment.replace(/[^\r\n]/g, '') : '');
  let kept = '';
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === '[') {
      const end = nestedCommentEnd(text, index);
      if (end < 0) return kept + text.slice(index);
      kept += remains(text.slice(index, end));
      index = end;
    } else if (commentQuotes.includes(char)) {
      const close = text.indexOf(char, index + 1);
      if (close < 0) return kept + text.slice(index);
      kept += remains(text.slice(index, close + 1));
      index = close + 1;
    } else if (literalQuotes.includes(char)) {
      const end = quotedSpanEnd(text, index);
      const next = end < 0 ? index + 1 : end;
      kept += text.slice(index, next);
      index = next;
    } else {
      kept += char;
      index++;
    }
  }
  return kept;
}

/** Returns the index just past the `]` that closes the comment opened at `start`, or -1. */
function nestedCommentEnd(text: string, start: number): number {
  let depth = 0;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (char === '[') depth++;
    else if (char === ']' && --depth === 0) return index + 1;
  }
  return -1;
}

/**
 * Read a GCG/MSF (`.msf`) alignment (the sequence blocks after the header's `//`).
 *
 * The molecule is the `Type:` of the summary line — the first line with `MSF:` and the length of the
 * alignment (`… MSF: 120  Type: P  Check: …`): `P` protein, `N` nucleotide. A summary that does not
 * say leaves it to the `!!AA_MULTIPLE_ALIGNMENT` or `!!NA_MULTIPLE_ALIGNMENT` banner; free text
 * elsewhere in the header declares nothing.
 */
export function parseMsf(input: string | Uint8Array): SeqRecord[] {
  const aln = new Alignment();
  let inSeq = false;
  // The part of the summary line after the length, once it is found.
  let summary: string | undefined;
  let banner: Molecule | undefined;
  for (const line of toLines(input)) {
    if (!inSeq) {
      if (line.trimStart().startsWith('//'))
        inSeq = true; // '//' separates header from sequence
      else if (/^\s*!!AA_MULTIPLE_ALIGNMENT\b/i.test(line)) banner = 'protein';
      else if (/^\s*!!NA_MULTIPLE_ALIGNMENT\b/i.test(line)) banner = 'nucleotide';
      else summary ??= /\bMSF:\s*\d+(.*)$/.exec(line)?.[1];
      continue;
    }
    if (isBlank(line)) continue;
    const m = /^\s*(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const residues = m[2].replace(/\s+/g, ''); // space-grouped residues (gaps '.'/'~' kept)
    // Skip the position rulers / coordinate lines GCG & GeneDoc interleave between blocks
    // ("        1        50"): they carry digits, which real residue runs never do. This stays
    // lenient (every genuine row is kept, even if the header's Name: labels were truncated) while
    // dropping the only systematic noise. (A row's name IS allowed to contain digits — only the
    // residue field is guarded.)
    if (/\d/.test(residues)) continue;
    aln.add(m[1], residues);
  }
  const type = summary === undefined ? undefined : /\bType:\s*([A-Za-z])\b/i.exec(summary)?.[1].toUpperCase();
  return declareMolecule(aln.toRecords(), (type === undefined ? undefined : MSF_MOLECULES.get(type)) ?? banner);
}

const MSF_MOLECULES: ReadonlyMap<string, Molecule> = new Map([
  ['P', 'protein'],
  ['N', 'nucleotide'],
]);

/**
 * Read a MEGA (`.meg`) alignment / sequence set.
 *
 * MEGA files open with `#mega` (or `#MEGA`), carry `!Command …;` directives (Title/Format/…), then
 * the sequences as `#Name residues` rows — interleaved (each name repeats per block) or with the
 * residues wrapped onto following lines. Rows are accumulated by name. Comments — `[…]`, which may
 * nest, and `"…"` — are dropped wherever they are.
 *
 * The symbols are resolved, so every row means what it says on its own (see
 * {@link applySymbolRoles}). The identity symbol — `.`, or whatever `!Format Identical=` names —
 * means "same residue as the first sequence here" and is replaced by that residue. A symbol that
 * `!Format` declares for gaps (`Indel=`) becomes `-`, one for missing data (`Missing=`) becomes `?`;
 * a dot given either of those roles is not an identity symbol.
 *
 * Deliberately lenient: never throws.
 */
export function parseMega(input: string | Uint8Array): SeqRecord[] {
  const aln = new Alignment();
  let current: string | undefined;
  let command: string | undefined; // text of the `!…;` directive being read, which may wrap
  const formats: string[] = [];
  // Both kinds of comment go first, in one scan: a bracket inside "…" is not a comment, nor is a
  // quote inside […], and a comment may sit in the middle of a row or run over several lines.
  // Line breaks inside a comment stay: a row is recognised by the `#` its line starts with.
  const text = stripComments(decodeText(input), { commentQuotes: '"', keepLineBreaks: true });
  for (const line of text.split(/\r\n|\r|\n/)) {
    let rest = line.trim();
    // Directives first, as many as the line holds: each runs to its own `;`.
    while (rest.length > 0 && (command !== undefined || rest.startsWith('!'))) {
      const end = rest.indexOf(';');
      command = `${command ?? ''} ${end < 0 ? rest : rest.slice(0, end)}`;
      if (end < 0) break; // the directive wraps onto later lines
      if (/^\s*!\s*format\b/i.test(command)) formats.push(command);
      command = undefined;
      rest = rest.slice(end + 1).trim();
    }
    if (rest.length === 0 || command !== undefined) continue;
    if (/^#mega\b/i.test(rest)) continue; // format header
    if (rest.startsWith('#')) {
      // `#Name` optionally followed by residues on the same line.
      const m = /^#(\S+)\s*(.*)$/.exec(rest);
      if (m) {
        current = m[1];
        const res = stripWhitespace(m[2]);
        if (res) aln.add(current, res);
      }
    } else if (current !== undefined) {
      aln.add(current, stripWhitespace(rest)); // wrapped residues for the current sequence
    }
  }
  return declareMolecule(applySymbolRoles(aln.toRecords(), megaSymbolRoles(formats)), megaMolecule(formats));
}

/**
 * Reads what the `!Format` commands of a MEGA file set a keyword to. A file may split its format over
 * several commands; a keyword set twice keeps the later value.
 */
function megaFormatValue(formats: readonly string[], keyword: string, value: string): string | undefined {
  const pattern = new RegExp(`\\b(?:${keyword})\\s*=\\s*(${value})`, 'i');
  for (let index = formats.length - 1; index >= 0; index--) {
    const found = pattern.exec(formats[index])?.[1];
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Reads the molecule the `DataType` of the `!Format` commands declares. */
function megaMolecule(formats: readonly string[]): Molecule | undefined {
  const value = megaFormatValue(formats, 'datatype', DATA_TYPE_VALUE);
  return value === undefined ? undefined : DATA_TYPE_MOLECULES.get(value.toLowerCase());
}

/**
 * Reads the symbols the MEGA `!Format` commands leave in force. Without a declaration the identity
 * symbol is the customary `.` — unless the commands give the dot to gaps or to missing data.
 */
function megaSymbolRoles(formats: readonly string[]): SymbolRoles {
  const symbolOf = (keyword: string): string | undefined => megaFormatValue(formats, keyword, '[^\\s;]');
  const gap = symbolOf('indel');
  const missing = symbolOf('missing');
  const identity = symbolOf('identical|matchchar') ?? (gap === '.' || missing === '.' ? undefined : '.');
  return { identity, gap, missing, respectCase: false };
}
