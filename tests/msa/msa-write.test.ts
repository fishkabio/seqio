import { detectFormat } from '../../src/detect';
import { formatClustal, formatPhylip, parseClustal, parsePhylip } from '../../src/msa';
import { SeqRecord } from '../../src/seq-record';

const ROWS: SeqRecord[] = [
  { id: 'human', sequence: 'ACGT-ACGTAC' },
  { id: 'mouse', sequence: 'ACGTTACG-AC' },
  { id: 'frog', sequence: '-CGTTACGTAC' },
];

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('formatClustal', () => {
  it('writes the banner, then the rows under their names, padded to one column', () => {
    expect(formatClustal(ROWS)).toBe(
      [
        'CLUSTAL format alignment',
        '',
        '',
        'human   ACGT-ACGTAC',
        'mouse   ACGTTACG-AC',
        'frog    -CGTTACGTAC',
        '',
      ].join('\n'),
    );
  });

  it('breaks the rows into blocks, every row in every block', () => {
    expect(formatClustal(ROWS, { lineWidth: 4 })).toBe(
      [
        'CLUSTAL format alignment',
        '',
        '',
        'human   ACGT',
        'mouse   ACGT',
        'frog    -CGT',
        '',
        'human   -ACG',
        'mouse   TACG',
        'frog    TACG',
        '',
        'human   TAC',
        'mouse   -AC',
        'frog    TAC',
        '',
      ].join('\n'),
    );
  });

  it('breaks at 60 columns unless told otherwise, and not at all for a width of zero', () => {
    const long: SeqRecord[] = [{ id: 'r', sequence: 'A'.repeat(60) + 'C'.repeat(60) + 'G' }];
    const blocks = (text: string): string[] => text.split('\n').filter(line => line.startsWith('r '));
    expect(blocks(formatClustal(long)).map(line => line.length - 4)).toEqual([60, 60, 1]);
    expect(blocks(formatClustal(long, { lineWidth: 0 })).map(line => line.length - 4)).toEqual([121]);
  });

  it('reads back as what was written, and is recognised as Clustal', () => {
    for (const lineWidth of [undefined, 4, 0]) {
      const text = formatClustal(ROWS, { lineWidth });
      expect(parseClustal(text)).toEqual(ROWS);
      expect(detectFormat(bytes(text))).toBe('clustal');
    }
  });

  it('fills a short row out with gaps: the format holds a rectangle', () => {
    const text = formatClustal([
      { id: 'a', sequence: 'ACGTAC' },
      { id: 'b', sequence: 'AC' },
      { id: 'c', sequence: '' },
    ]);
    expect(parseClustal(text)).toEqual([
      { id: 'a', sequence: 'ACGTAC' },
      { id: 'b', sequence: 'AC----' },
      { id: 'c', sequence: '------' },
    ]);
  });

  it('writes a name as one token, and names a row that has none by its place', () => {
    const text = formatClustal([
      { id: 'Homo sapiens', sequence: 'AC' },
      { id: '  ', sequence: 'AG' },
      { id: 'tab\there', sequence: 'AT' },
    ]);
    expect(parseClustal(text)).toEqual([
      { id: 'Homo_sapiens', sequence: 'AC' },
      { id: 'seq2', sequence: 'AG' },
      { id: 'tab_here', sequence: 'AT' },
    ]);
  });

  it('tells rows of one name apart: a reader would join their blocks into one row', () => {
    const text = formatClustal(
      [
        { id: 'a', sequence: 'ACGT' },
        { id: 'a', sequence: 'CCGT' },
        { id: 'a_2', sequence: 'GCGT' },
        { id: 'a', sequence: 'TCGT' },
      ],
      { lineWidth: 2 },
    );
    // The second `a` cannot be `a_2`: a row is already called that.
    expect(parseClustal(text)).toEqual([
      { id: 'a', sequence: 'ACGT' },
      { id: 'a_3', sequence: 'CCGT' },
      { id: 'a_2', sequence: 'GCGT' },
      { id: 'a_4', sequence: 'TCGT' },
    ]);
  });

  it('keeps case, gap symbols and ambiguity codes as given', () => {
    const rows: SeqRecord[] = [
      { id: 'x', sequence: 'acgNRY?*.~' },
      { id: 'y', sequence: 'ACG-------' },
    ];
    expect(parseClustal(formatClustal(rows))).toEqual(rows);
  });

  it('keeps a row whole when it holds a symbol no alignment should: no block of it is dropped', () => {
    const rows: SeqRecord[] = [
      { id: 'odd', sequence: 'AC!GT#' },
      { id: 'even', sequence: 'ACGGTA' },
    ];
    expect(parseClustal(formatClustal(rows))).toEqual(rows);
    // In blocks of two the odd symbols fall into different blocks, each of which must survive.
    expect(parseClustal(formatClustal(rows, { lineWidth: 2 }))).toEqual(rows);
  });

  it('drops whitespace inside a row before measuring it', () => {
    const text = formatClustal([
      { id: 'a', sequence: 'AC GT\nAC' },
      { id: 'b', sequence: 'ACGTAC' },
    ]);
    expect(parseClustal(text)).toEqual([
      { id: 'a', sequence: 'ACGTAC' },
      { id: 'b', sequence: 'ACGTAC' },
    ]);
  });

  it('takes a block width that is not a whole number of columns as the whole number below it', () => {
    const blocks = (lineWidth: number): string[] =>
      formatClustal([{ id: 'r', sequence: 'ACGTACG' }], { lineWidth })
        .split('\n')
        .filter(line => line.startsWith('r '))
        .map(line => line.slice(4));
    expect(blocks(3.9)).toEqual(['ACG', 'TAC', 'G']);
    // Less than a column to a block is no blocks at all: the row on one line.
    expect(blocks(0.5)).toEqual(['ACGTACG']);
    expect(blocks(-1)).toEqual(['ACGTACG']);
  });

  it('writes rows of no columns as their names, which read back as no rows', () => {
    const text = formatClustal([
      { id: 'a', sequence: '' },
      { id: 'b', sequence: '' },
    ]);
    expect(text).toBe('CLUSTAL format alignment\n\n\na   \nb   \n');
    expect(parseClustal(text)).toEqual([]);
  });

  it('writes two hundred thousand short rows', () => {
    const many: SeqRecord[] = Array.from({ length: 200_000 }, (_, index) => ({ id: `r${index}`, sequence: 'A' }));
    const text = formatClustal(many);
    expect(text.split('\n')).toHaveLength(200_004);
    expect(formatPhylip(many).split('\n')[0]).toBe('200000 1');
  });

  it('is not taken for a trace when the letters ABIF fall at byte 128', () => {
    // The banner, two blank lines and the name column put this row's residue 100 at byte 128.
    const sequence = `${'A'.repeat(128 - 'CLUSTAL format alignment\n\n\nr   '.length)}ABIF`;
    const text = formatClustal([{ id: 'r', sequence }], { lineWidth: 0 });
    expect(text.slice(128, 132)).toBe('ABIF');
    expect(detectFormat(bytes(text))).toBe('clustal');
    expect(parseClustal(text)).toEqual([{ id: 'r', sequence }]);
  });

  it('writes an alignment with no rows as the banner alone', () => {
    expect(formatClustal([])).toBe('CLUSTAL format alignment\n\n');
    expect(parseClustal(formatClustal([]))).toEqual([]);
  });
});

describe('formatPhylip', () => {
  it('writes the size of the alignment, then one line per row', () => {
    expect(formatPhylip(ROWS)).toBe(
      ['3 11', 'human  ACGT-ACGTAC', 'mouse  ACGTTACG-AC', 'frog   -CGTTACGTAC', ''].join('\n'),
    );
  });

  it('reads back as what was written, and is recognised as PHYLIP', () => {
    const text = formatPhylip(ROWS);
    expect(parsePhylip(text)).toEqual(ROWS);
    expect(detectFormat(bytes(text))).toBe('phylip');
  });

  it('never wraps a row, however long', () => {
    const long: SeqRecord[] = [
      { id: 'a', sequence: 'ACGT'.repeat(500) },
      { id: 'b', sequence: 'TGCA'.repeat(500) },
    ];
    const text = formatPhylip(long);
    expect(text.split('\n')).toHaveLength(4);
    expect(parsePhylip(text)).toEqual(long);
  });

  it('writes a name whole, past the ten characters of the strict format', () => {
    const rows: SeqRecord[] = [
      { id: 'GLB1_GLYDI/28-141', sequence: 'KDC' },
      { id: 'A0A3P7CCD7_NIPBR/27-142', sequence: 'KDF' },
    ];
    expect(parsePhylip(formatPhylip(rows))).toEqual(rows);
  });

  it('fills a short row out with gaps and counts the columns of the longest', () => {
    const text = formatPhylip([
      { id: 'a', sequence: 'AC' },
      { id: 'b', sequence: 'ACGTAC' },
    ]);
    expect(text.split('\n')[0]).toBe('2 6');
    expect(parsePhylip(text)).toEqual([
      { id: 'a', sequence: 'AC----' },
      { id: 'b', sequence: 'ACGTAC' },
    ]);
  });

  it('writes a name as one token, and leaves a repeated name alone: rows are found by their place', () => {
    const text = formatPhylip([
      { id: 'Homo sapiens', sequence: 'AC' },
      { id: 'dup', sequence: 'AG' },
      { id: 'dup', sequence: 'AT' },
      { id: '', sequence: 'AA' },
    ]);
    expect(parsePhylip(text)).toEqual([
      { id: 'Homo_sapiens', sequence: 'AC' },
      { id: 'dup', sequence: 'AG' },
      { id: 'dup', sequence: 'AT' },
      { id: 'seq4', sequence: 'AA' },
    ]);
  });

  it('drops whitespace inside a row, so that the size it states is the size it writes', () => {
    const text = formatPhylip([
      { id: 'a', sequence: 'AC GT' },
      { id: 'b', sequence: 'ACGT' },
    ]);
    expect(text).toBe('2 4\na  ACGT\nb  ACGT\n');
  });

  it('keeps rows of no columns as rows', () => {
    const rows: SeqRecord[] = [
      { id: 'a', sequence: '' },
      { id: 'b', sequence: '' },
    ];
    expect(parsePhylip(formatPhylip(rows))).toEqual(rows);
  });

  it('is not taken for a trace when the letters ABIF fall at byte 128', () => {
    const sequence = `${'A'.repeat(119)}ABIF`;
    const text = formatPhylip([{ id: 'r', sequence }]);
    expect(text.slice(128, 132)).toBe('ABIF');
    expect(detectFormat(bytes(text))).toBe('phylip');
    expect(parsePhylip(text)).toEqual([{ id: 'r', sequence }]);
  });

  it('writes an alignment with no rows as a size of nothing', () => {
    expect(formatPhylip([])).toBe('0 0\n');
    expect(parsePhylip(formatPhylip([]))).toEqual([]);
  });
});
