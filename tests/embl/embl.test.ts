import * as fs from 'fs';
import * as path from 'path';
import { parseEmbl, parseEmblDocument, parseSwissprot } from '../../src/embl';

const fixture = (name: string): string => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8');

describe('parseEmbl', () => {
  it('reads the two-record fixture: accession.version id, joined DE, SQ sequence', () => {
    expect(parseEmbl(fixture('records.embl'))).toEqual([
      {
        id: 'X56734.1',
        description: 'Trifolium repens mRNA for non-cyanogenic beta-glucosidase',
        sequence: 'aaacaaaccaaatatggattttattgtagccatatttgct',
      },
      { id: 'AB000263.1', description: 'Homo sapiens test.', sequence: 'acgtacgtacgt' },
    ]);
  });

  it('falls back to AC and to the bare accession when SV is absent', () => {
    expect(parseEmbl('ID   AB000263 standard; RNA; PRI; 4 BP.\nSQ   Sequence 4 BP;\n     acgt        4\n//\n')).toEqual(
      [{ id: 'AB000263', sequence: 'acgt' }],
    );
  });

  it('names a record not submitted yet by its AC line, not by the placeholder', () => {
    const record = (ac: string): string =>
      `ID   XXX; XXX; linear; genomic DNA; XXX; XXX; 4 BP.\n${ac}\nSQ   Sequence 4 BP;\n     acgt        4\n//\n`;
    const text = ['AC   contig_1;', 'AC   XXX;\nAC * _contig_2', 'AC   ;\nAC * _contig_3', 'AC   XXX;']
      .map(record)
      .join('');
    expect(parseEmbl(text).map(({ id }) => id)).toEqual(['contig_1', 'contig_2', 'contig_3', 'XXX']);
  });

  it('is lenient: empty sequence with no SQ block, and [] for empty input', () => {
    expect(parseEmbl('ID   NOSEQ; SV 1; linear; mRNA; STD; PLN; 0 BP.\nDE   nothing.\n//\n')).toEqual([
      { id: 'NOSEQ.1', description: 'nothing.', sequence: '' },
    ]);
    expect(parseEmbl('')).toEqual([]);
  });
});

describe('parseEmblDocument', () => {
  const RECORDS = [
    'ID   J01749; SV 1; circular; other DNA; STD; SYN; 12 BP.',
    'DE   Made after pBR322.',
    'FH   Key             Location/Qualifiers',
    'FH',
    'FT   source          1..12',
    'FT                   /focus',
    'FT   CDS             join(complement(10..12),',
    'FT                   complement(1..3))',
    'FT                   /transl_table=11',
    'FT                   /product="tetracycline',
    'FT                   resistance protein"',
    'FT                   /translation="MK',
    'FT                   SN"',
    'XX',
    'SQ   Sequence 12 BP;',
    '     acgtacgtac gt        12',
    '//',
    'ID   OLD00001 standard; circular DNA; SYN; 4 BP.',
    'FT   gene            <1..>4',
    'SQ   Sequence 4 BP;',
    '     acgt        4',
    'ID   PROT; SV 2; linear; protein; STD; PLN; 2 AA.',
    'SQ   Sequence 2 AA;',
    '     MK        2',
  ];

  it.each(['\n', '\r\n'])('reads the feature table of each record, whatever ends its lines', newline => {
    const text = RECORDS.join(newline);
    const documents = parseEmblDocument(new TextEncoder().encode(text));
    expect(
      documents.map(({ features, ...rest }) => ({ ...rest, features: features.map(f => [f.key, f.locationText]) })),
    ).toEqual([
      {
        id: 'J01749.1',
        definition: 'Made after pBR322.',
        length: 12,
        unit: 'bp',
        topology: 'circular',
        sequence: 'acgtacgtacgt',
        features: [
          ['source', '1..12'],
          ['CDS', 'join(complement(10..12),complement(1..3))'],
        ],
      },
      {
        id: 'OLD00001',
        length: 4,
        unit: 'bp',
        topology: 'circular',
        sequence: 'acgt',
        features: [['gene', '<1..>4']],
      },
      { id: 'PROT.2', length: 2, unit: 'aa', topology: 'linear', sequence: 'MK', features: [] },
    ]);
    const cds = documents[0].features[1];
    expect(cds.qualifiers.map(({ name, value }) => [name, value])).toEqual([
      ['transl_table', '11'],
      ['product', 'tetracycline resistance protein'],
      ['translation', 'MKSN'],
    ]);
    expect(text.slice(cds.locationSpan.start, cds.locationSpan.end)).toMatch(/^join\(.*complement\(1\.\.3\)\)$/s);
  });

  it('gives [] for empty input', () => {
    expect(parseEmblDocument('')).toEqual([]);
  });
});

describe('parseSwissprot', () => {
  it('reads the two-record fixture: primary AC id, DE description, protein sequence', () => {
    expect(parseSwissprot(fixture('records.sp'))).toEqual([
      {
        id: 'P12345',
        description: 'RecName: Full=Test protein;',
        sequence: 'MKVLATTHGHIKLPQRSTVW',
        molecule: 'protein',
      },
      { id: 'Q99999', description: 'RecName: Full=Other protein;', sequence: 'ACDEFGHIKL', molecule: 'protein' },
    ]);
  });

  it('falls back to the entry name when AC is absent', () => {
    expect(parseSwissprot('ID   NAMEONLY   Reviewed;   3 AA.\nSQ   SEQUENCE 3 AA;\n     ACD\n//\n')).toEqual([
      { id: 'NAMEONLY', sequence: 'ACD', molecule: 'protein' },
    ]);
  });
});
