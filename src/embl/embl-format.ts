/**
 * EMBL / Swiss-Prot (UniProtKB) flat-file reader: the sequences, and for EMBL the feature table too.
 *
 * Both formats share one container: two-letter line-type codes in columns 0–1, an `SQ`
 * line that introduces the sequence, indented sequence lines (residues + trailing position
 * counters), and `//` between records. UniProtKB is historically derived from the EMBL
 * format, so a single scanner serves both; they differ only in which field is the id:
 *   - EMBL: the `ID` line's accession, suffixed with the sequence version (`SV n` → `.n`),
 *     falling back to `AC`.
 *   - Swiss-Prot: the primary `AC` accession (the `ID` line is the entry name), falling
 *     back to that entry name.
 * Description comes from the `DE` line(s), joined. The feature table (`FT`) is read by
 * `parseEmblDocument` only; all other codes are skipped.
 *
 * Deliberately lenient (see AGENTS.md): never throws. No `SQ` block → empty sequence; a
 * missing `//` between records flushes the previous one when the next `ID` appears; a
 * truncated final record is flushed at EOF. Residue case is preserved as written.
 */

import { parseFeatureTable, splitSourceLines } from '../genbank/feature-table';
import { GenbankFeature, GenbankTopology } from '../genbank/types';
import { makeSeqRecord, SeqRecord } from '../seq-record';
import { decodeText, firstToken, stripWhitespace, toLines } from '../text';

type IdPolicy = 'embl' | 'swissprot';

/** An EMBL record with its feature table, which is the one GenBank has: same keys, locations and qualifiers. */
export interface EmblDocument {
  /** Accession.version from the ID line, as `parseEmbl` gives it. */
  id: string;
  /** The DE lines joined. */
  definition?: string;
  /** Length declared in the ID line. */
  length?: number;
  /** Unit of that length: `bp`, or `aa` for a protein. */
  unit?: string;
  /** Topology declared in the ID line. */
  topology: GenbankTopology;
  /** The feature table; spans are offsets in the decoded input. */
  features: GenbankFeature[];
  /** Sequence with layout removed. */
  sequence: string;
}

/** What stands for an accession in a record that has none yet. */
const PLACEHOLDER = 'XXX';

/** One record as its lines stand, before it is read as either format. */
interface RawRecord {
  idLine: string;
  ac: string;
  description: string;
  sequence: string;
  /** Indices of the FT lines in the input. */
  featureLines: number[];
}

/** Read EMBL flat files (`.embl`/`.dat`): id = accession.version from the ID line. */
export function parseEmbl(input: string | Uint8Array): SeqRecord[] {
  return parseEmblStyle(input, 'embl');
}

/** Read UniProtKB/Swiss-Prot flat files (`.dat`/`.txt`): id = primary AC accession. */
export function parseSwissprot(input: string | Uint8Array): SeqRecord[] {
  return parseEmblStyle(input, 'swissprot');
}

/** Read EMBL flat files with their feature tables. */
export function parseEmblDocument(input: string | Uint8Array): EmblDocument[] {
  const lines = splitSourceLines(decodeText(input));
  return scanRecords(lines.map(line => line.text)).map((record, recordIndex) => {
    const { idLine, ac, description, sequence, featureLines } = record;
    const size = /(\d+)\s+(BP|AA)\b/i.exec(idLine);
    const topology = /[;\s](linear|circular)\b/i.exec(idLine)?.[1]?.toLowerCase();
    const table = featureLines.map(index => ({ ...lines[index], text: `  ${lines[index].text.slice(2)}` }));
    return {
      id: chooseId('embl', idLine, ac),
      definition: description || undefined,
      length: size ? Number.parseInt(size[1], 10) : undefined,
      unit: size?.[2].toLowerCase(),
      topology: (topology as GenbankTopology | undefined) ?? 'unknown',
      features: parseFeatureTable(table, recordIndex, []),
      sequence,
    };
  });
}

function parseEmblStyle(input: string | Uint8Array, policy: IdPolicy): SeqRecord[] {
  return scanRecords(toLines(input)).map(({ idLine, ac, description, sequence }) =>
    makeSeqRecord(
      chooseId(policy, idLine, ac),
      description,
      sequence,
      policy === 'swissprot' ? 'protein' : undefined, // UniProtKB holds proteins only
    ),
  );
}

function scanRecords(lines: string[]): RawRecord[] {
  const records: RawRecord[] = [];

  let started = false;
  let idLine = '';
  let ac = '';
  let de: string[] = [];
  let seq: string[] = [];
  let featureLines: number[] = [];
  let mode: 'header' | 'sequence' = 'header';

  const flush = (): void => {
    if (!started) return;
    records.push({
      idLine,
      ac,
      description: de.join(' ').trim(),
      sequence: stripWhitespace(seq.join('')),
      featureLines,
    });
    started = false;
    idLine = '';
    ac = '';
    de = [];
    seq = [];
    featureLines = [];
    mode = 'header';
  };

  for (const [index, line] of lines.entries()) {
    if (line.startsWith('//')) {
      flush();
      continue;
    }
    if (mode === 'sequence') {
      // Indented (or blank) lines are sequence data; a code line ends the block, re-handled below.
      if (line.length === 0 || /^\s/.test(line)) {
        seq.push(line.replace(/[\s\d]/g, '')); // drop column spacing and the trailing position counter
        continue;
      }
      mode = 'header';
    }

    const code = line.slice(0, 2);
    if (code === 'ID') {
      if (started) flush(); // next record without a preceding '//'
      started = true;
      idLine = line.slice(2).trim();
    } else if (code === 'AC') {
      // The primary accession, first of a ';'-list. A record not submitted yet has the placeholder there, and
      // the name its author gave it in an `AC * _name` line.
      const accession = line
        .slice(2)
        .split(';')[0]
        .replace(/^\s*\*\s*_?/, '')
        .trim();
      if (!ac && accession !== PLACEHOLDER) ac = accession;
      started = true;
    } else if (code === 'DE') {
      de.push(line.slice(2).trim());
      started = true;
    } else if (code === 'FT') {
      featureLines.push(index);
    } else if (code === 'SQ') {
      mode = 'sequence';
      started = true;
    }
    // XX / FH / OS / RN … — not needed here
  }
  flush();
  return records;
}

/** Pick the record id per format: EMBL accession.version from the ID line, or Swiss-Prot's AC. */
function chooseId(policy: IdPolicy, idLine: string, ac: string): string {
  if (policy === 'swissprot') return ac || firstToken(idLine);
  // EMBL ID line: "X56734; SV 1; linear; mRNA; STD; PLN; 1859 BP." (modern) or
  // "AB000263 standard; RNA; PRI; 368 BP." (old). Accession is the first token; SV is the
  // sequence version, appended as ".n" to match the accession.version convention.
  const parts = idLine.split(';');
  const acc = firstToken(parts[0]);
  if (acc === PLACEHOLDER && ac) return ac;
  let sv = '';
  for (const part of parts) {
    const m = /^\s*SV\s+(\d+)/.exec(part);
    if (m) sv = m[1];
  }
  return (sv ? `${acc}.${sv}` : acc) || ac;
}
