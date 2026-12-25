import * as fs from 'fs';
import * as path from 'path';
import { parseClustal, parseMega, parseMsf, parseNexus, parsePhylip, parseStockholm } from '../../src/msa';
import { Molecule, SeqRecord } from '../../src/seq-record';

const fixture = (name: string): string => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8');

/** The rows as read from a file that declares them to be this molecule. */
const declared = (molecule: Molecule, rows: SeqRecord[]): SeqRecord[] => rows.map(row => ({ ...row, molecule }));
const dna = (rows: SeqRecord[]): SeqRecord[] => declared('dna', rows);

describe('MSA readers (aligned row = record, gaps preserved)', () => {
  it('parseClustal accumulates interleaved blocks by name', () => {
    expect(parseClustal(fixture('align.aln'))).toEqual([
      { id: 'seq1', sequence: 'ACGT-ACGTACGTACGT' },
      { id: 'seq2', sequence: 'ACGTAACGTACGTACGT' },
    ]);
  });

  it('parseStockholm ignores #=GC markup and the header', () => {
    expect(parseStockholm(fixture('align.sto'))).toEqual([
      { id: 'seq1', sequence: 'ACGT-ACGT' },
      { id: 'seq2', sequence: 'ACGTAACGT' },
    ]);
  });

  it('parsePhylip reads relaxed interleaved layout', () => {
    expect(parsePhylip(fixture('align.phy'))).toEqual([
      { id: 'seq1', sequence: 'ACGT-ACGTACGTACGT' },
      { id: 'seq2', sequence: 'ACGTAACGTACGTACGT' },
    ]);
  });

  it('parseNexus reads the MATRIX block', () => {
    expect(parseNexus(fixture('align.nex'))).toEqual(
      dna([
        { id: 'seq1', sequence: 'ACGT-ACGT' },
        { id: 'seq2', sequence: 'ACGTAACGT' },
      ]),
    );
  });

  it('parseMega reads interleaved #Name rows, skipping the #mega header and !directives', () => {
    const meg = [
      '#mega',
      '!Title Example;',
      '!Format DataType=DNA;',
      '#taxonA ACGT ACGT',
      '#taxonB ACGA A.GT',
      '',
      '#taxonA GGGG',
      '#taxonB GG-G',
    ].join('\n');
    expect(parseMega(meg)).toEqual(
      dna([
        { id: 'taxonA', sequence: 'ACGTACGTGGGG' },
        { id: 'taxonB', sequence: 'ACGAACGTGG-G' },
      ]),
    );
  });

  describe('the identity symbol of MEGA', () => {
    const mega = (format: string[], rows: string[]): string => ['#mega', '!Title t;', ...format, ...rows].join('\n');

    it('is the dot when the file names none, and stands for the residue of the first sequence', () => {
      expect(parseMega(mega([], ['#first ACG-TT', '#second ..A..C', '#third T.....']))).toEqual([
        { id: 'first', sequence: 'ACG-TT' },
        { id: 'second', sequence: 'ACA-TC' },
        { id: 'third', sequence: 'TCG-TT' },
      ]);
    });

    it('is the symbol the Format command names, under either keyword, and then the dot is not one', () => {
      const rows = ['#first ACGT', '#second *.*G'];
      const expected = dna([
        { id: 'first', sequence: 'ACGT' },
        { id: 'second', sequence: 'A.GG' },
      ]);
      expect(parseMega(mega(['!Format DataType=DNA Identical=* Indel=-;'], rows))).toEqual(expected);
      expect(parseMega(mega(['!format datatype=dna matchchar = * ;'], rows))).toEqual(expected);
      // The command may wrap, and the symbol may be the last thing before its ';'.
      expect(parseMega(mega(['!Format DataType=DNA', '  Missing=? Identical=*;'], rows))).toEqual(expected);
    });

    it('is not the dot when the Format command gives the dot another role, and that role is written out', () => {
      const rows = ['#first ACGT', '#second A..T'];
      // A dot that is a gap and a dot that is missing data must not come out as the same character.
      expect(parseMega(mega(['!Format DataType=DNA Indel=.;'], rows))).toEqual(
        dna([
          { id: 'first', sequence: 'ACGT' },
          { id: 'second', sequence: 'A--T' },
        ]),
      );
      expect(parseMega(mega(['!Format DataType=DNA Missing=.;'], rows))).toEqual(
        dna([
          { id: 'first', sequence: 'ACGT' },
          { id: 'second', sequence: 'A??T' },
        ]),
      );
      // Other commands say nothing about symbols, on a line of their own or after the Format command.
      const resolved = [
        { id: 'first', sequence: 'ACGT' },
        { id: 'second', sequence: 'ACGT' },
      ];
      expect(parseMega(mega(['!Description Indel=. is not a format command;'], rows))).toEqual(resolved);
      expect(parseMega(mega(['!Format DataType=DNA; !Description Missing=A;'], rows))).toEqual(dna(resolved));
      // ...and the Format command counts wherever on the line it stands.
      expect(parseMega(['#mega', '!Title demo; !Format Missing=.;', '#first AC', '#second .C'].join('\n'))).toEqual([
        { id: 'first', sequence: 'AC' },
        { id: 'second', sequence: '?C' },
      ]);
    });

    it('copies missing data and gaps of the first sequence as what they are', () => {
      const rows = ['#first A.G~', '#second **C*'];
      expect(parseMega(mega(['!Format DataType=DNA Identical=* Missing=. Indel=~;'], rows))).toEqual(
        dna([
          { id: 'first', sequence: 'A?G-' },
          { id: 'second', sequence: 'A?C-' },
        ]),
      );
    });

    it('is not read out of a comment, and comments take no column', () => {
      const text = [
        '#mega',
        '!Title a [COI] set;',
        '!Format DataType=DNA [was Identical=*] Identical=.;',
        '[        1  [nested]  2 ]',
        '#first A[note]CG "old style" T',
        '#second ..[x].A',
      ].join('\n');
      expect(parseMega(text)).toEqual(
        dna([
          { id: 'first', sequence: 'ACGT' },
          { id: 'second', sequence: 'ACGA' },
        ]),
      );
      // A bracket inside a quoted comment is not a comment, and the other way round.
      expect(parseMega(['#mega', '#first A"["C', '#second G"]"T', '#third [a " b] .['].join('\n'))).toEqual([
        { id: 'first', sequence: 'AC' },
        { id: 'second', sequence: 'GT' },
        { id: 'third', sequence: 'A[' },
      ]);
      // A bracket that never closes is not a comment.
      expect(parseMega('#mega\n#first AC\n#second .[')).toEqual([
        { id: 'first', sequence: 'AC' },
        { id: 'second', sequence: 'A[' },
      ]);
    });

    it('is left as written where the first sequence has nothing to copy', () => {
      expect(parseMega(mega([], ['#first AC.T', '#second ....GG.']))).toEqual([
        { id: 'first', sequence: 'AC.T' },
        { id: 'second', sequence: 'AC.TGG.' },
      ]);
    });
  });

  it('parseMega handles a multi-line !directive and residues wrapped onto following lines', () => {
    const meg = ['#mega', '!Title a title that', 'wraps across lines;', '#s1', 'ACGT', 'ACGT', '#s2', 'TTTTGGGG'].join(
      '\n',
    );
    expect(parseMega(meg)).toEqual([
      { id: 's1', sequence: 'ACGTACGT' },
      { id: 's2', sequence: 'TTTTGGGG' },
    ]);
  });

  it('parseMsf reads sequence blocks after the header "//" (gaps "." preserved)', () => {
    expect(parseMsf(fixture('align.msf'))).toEqual(
      declared('nucleotide', [
        { id: 'seq1', sequence: 'ACGT.ACGT' },
        { id: 'seq2', sequence: 'ACGTAACGT' },
      ]),
    );
  });

  it('parseMsf skips the numeric position rulers interleaved between blocks (digit guard)', () => {
    // GCG & GeneDoc interleave position rulers ("        1        9") between sequence blocks; these
    // must not become bogus "1"/"9" records. Residue runs never carry digits, so the digit guard
    // drops the rulers while every real row is kept and accumulated across blocks.
    const msf = [
      '  demo.msf  MSF: 9  Type: P  Check: 0  ..',
      ' Name: seq1  Len: 9  Check: 0  Weight: 1.00',
      ' Name: seq2  Len: 9  Check: 0  Weight: 1.00',
      '//',
      '           1         9',
      'seq1  ACGT. ACGT',
      'seq2  ACGTA ACGT',
      '          10        18',
      'seq1  ACGT. ACGT',
      'seq2  ACGTA ACGT',
    ].join('\n');
    expect(parseMsf(msf)).toEqual(
      declared('protein', [
        { id: 'seq1', sequence: 'ACGT.ACGTACGT.ACGT' },
        { id: 'seq2', sequence: 'ACGTAACGTACGTAACGT' },
      ]),
    );
  });

  it('parseMsf keeps a row even when the header did not declare its name (stays lenient)', () => {
    // The reader must not drop a genuine (digit-free) row just because the exporter renamed/omitted
    // its Name: label — only numeric rulers are filtered.
    const msf = '  x.msf  MSF: 4  Check: 0  ..\n Name: a  Len: 4  Check: 0  Weight: 1.00\n//\na  ACGT\nb  TTTT\n';
    expect(parseMsf(msf)).toEqual([
      { id: 'a', sequence: 'ACGT' },
      { id: 'b', sequence: 'TTTT' },
    ]);
  });

  it('parseMsf accepts a numeric sequence name (only the residue field is digit-guarded)', () => {
    expect(parseMsf('//\n     1        5\n1  ACGTA\n2  TTTTT\n')).toEqual([
      { id: '1', sequence: 'ACGTA' },
      { id: '2', sequence: 'TTTTT' },
    ]);
  });

  it('parseMsf merges rows that share a name (interleaved-block accumulation) — so a file that DUPLICATES a sequence yields one over-long row; documented limitation for malformed input', () => {
    // A well-formed interleaved MSF repeats each name once per block and accumulates it. A file that
    // declares/embeds the SAME name twice is ambiguous; by-name accumulation concatenates them.
    const msf = '//\ndup  ACGT\nother  TTTT\ndup  GGGG\nother  CCCC\n';
    expect(parseMsf(msf)).toEqual([
      { id: 'dup', sequence: 'ACGTGGGG' },
      { id: 'other', sequence: 'TTTTCCCC' },
    ]);
  });

  it('parseNexus ends the matrix at its semicolon, whatever stands after it on the line', () => {
    const rows = [
      { id: 'a', sequence: 'ACGT' },
      { id: 'b;c', sequence: 'ACGA' },
    ];
    expect(parseNexus("#NEXUS\nBEGIN DATA;\nMATRIX\na ACGT\n'b;c' ACGA; END;\n")).toEqual(rows);
    expect(
      parseNexus("#NEXUS\nBEGIN DATA;\nMATRIX\na ACGT\n'b;c' ACGA\n; END; BEGIN TREES; TREE t = (a,b); END;\n"),
    ).toEqual(rows);
  });

  it('parseNexus keeps space-grouped residues in a row (does not drop after the first token)', () => {
    expect(parseNexus('#NEXUS\nMATRIX\nseq1  ACGT ACGT\nseq2  ACGT AACG\n;\n')).toEqual([
      { id: 'seq1', sequence: 'ACGTACGT' },
      { id: 'seq2', sequence: 'ACGTAACG' },
    ]);
  });

  it('parseNexus reads the matrix of characters, not a matrix of distances that stands before it', () => {
    const distances = ['BEGIN DISTANCES;', '  FORMAT TRIANGLE=LOWER;', '  MATRIX', '  a 0', '  b 1 0', '  ;', 'END;'];
    const data = ['BEGIN CHARACTERS;', '  FORMAT DATATYPE=DNA;', '  MATRIX', '  a ACGT', '  b ACGA', '  ;', 'END;'];
    const rows = [
      { id: 'a', sequence: 'ACGT' },
      { id: 'b', sequence: 'ACGA' },
    ];
    expect(parseNexus(['#NEXUS', ...distances, ...data].join('\n'))).toEqual(dna(rows));
    expect(parseNexus(['#NEXUS', ...data, ...distances].join('\n'))).toEqual(dna(rows));
    // Distances alone are no alignment at all.
    expect(parseNexus(['#NEXUS', ...distances].join('\n'))).toEqual([]);
    // A matrix that shares the line with its keyword and its end is passed over just the same.
    expect(parseNexus(['#NEXUS', 'BEGIN DISTANCES;', 'MATRIX a 0, b 1 0;', 'END;', ...data].join('\n'))).toEqual(
      dna(rows),
    );
    // What follows the end of the matrix on its last line is commands again, not more of the matrix.
    const crowded = [
      '#NEXUS',
      'BEGIN DISTANCES;',
      'MATRIX',
      'a 0',
      "'b;c' 1 0; END; BEGIN CHARACTERS;",
      ...data.slice(1),
    ];
    expect(parseNexus(crowded.join('\n'))).toEqual(dna(rows));
    expect(
      parseNexus(['#NEXUS', 'BEGIN DISTANCES;', 'MATRIX a 0, b 1 0; END; BEGIN DATA;', ...data.slice(1)].join('\n')),
    ).toEqual(dna(rows));
    // ...the MATRIX of the next block among them, with its first row.
    const oneLine = ['#NEXUS', 'BEGIN DISTANCES;', 'MATRIX', 'a 0', 'b 1 0; END; BEGIN DATA; MATRIX a ACGT', 'b ACGA;'];
    expect(parseNexus([...oneLine, 'END;'].join('\n'))).toEqual(rows);
    expect(parseNexus('#NEXUS BEGIN DATA; FORMAT MATCHCHAR=.; MATRIX a ACGT\nb ...A;\nEND;')).toEqual(rows);
  });

  describe('MATCHCHAR of NEXUS', () => {
    const nexus = (format: string, matrix: string[]): string =>
      [
        '#NEXUS',
        'BEGIN DATA;',
        '  DIMENSIONS NTAX=3 NCHAR=8;',
        `  ${format}`,
        '  MATRIX',
        ...matrix,
        '  ;',
        'END;',
      ].join('\n');

    it('stands for the residue of the first taxon in the same column, across interleaved blocks', () => {
      const text = nexus('FORMAT DATATYPE=DNA GAP=- MATCHCHAR=. INTERLEAVE;', [
        'first   ACG-',
        'second  ..T.',
        'third   T...',
        '',
        'first   TTGA',
        'second  ...C',
        'third   -...',
      ]);
      expect(parseNexus(text)).toEqual(
        dna([
          { id: 'first', sequence: 'ACG-TTGA' },
          { id: 'second', sequence: 'ACT-TTGC' },
          { id: 'third', sequence: 'TCG--TGA' },
        ]),
      );
    });

    it('is read whatever the case, the spacing and the quotes of the declaration', () => {
      const matrix = ['first ACGT', 'second A**T'];
      const expected = dna([
        { id: 'first', sequence: 'ACGT' },
        { id: 'second', sequence: 'ACGT' },
      ]);
      expect(parseNexus(nexus('format datatype=dna matchchar = * ;', matrix))).toEqual(expected);
      expect(parseNexus(nexus("Format MatchChar='*' DataType=DNA;", matrix))).toEqual(expected);
      expect(parseNexus(nexus('FORMAT\n    DATATYPE=DNA\n    MATCHCHAR="*";', matrix))).toEqual(expected);
    });

    it('is not assumed: without a declaration a dot stays a dot', () => {
      const matrix = ['first ACGT', 'second A..T'];
      const untouched = [
        { id: 'first', sequence: 'ACGT' },
        { id: 'second', sequence: 'A..T' },
      ];
      expect(parseNexus(nexus('FORMAT DATATYPE=DNA GAP=- MISSING=?;', matrix))).toEqual(dna(untouched));
      expect(parseNexus('#NEXUS\nMATRIX\nfirst ACGT\nsecond A..T\n;\n')).toEqual(untouched);
      // A comment is not a declaration.
      expect(parseNexus(nexus('FORMAT DATATYPE=DNA [MATCHCHAR=.];', matrix))).toEqual(dna(untouched));
    });

    it('is not declared by a comment, however the comment is nested or quoted', () => {
      const matrix = ['first ACGT', 'second A..T'];
      const untouched = [
        { id: 'first', sequence: 'ACGT' },
        { id: 'second', sequence: 'A..T' },
      ];
      // The inner bracket does not end the comment: GAP=A is still inside it.
      expect(parseNexus(nexus('FORMAT DATATYPE=DNA [old [note] GAP=A];', matrix))).toEqual(dna(untouched));
      // An apostrophe is not an opening quote unless the quote closes on its line.
      expect(parseNexus(nexus("TITLE O'Brien set;\n  FORMAT DATATYPE=DNA [it's MATCHCHAR=.];", matrix))).toEqual(
        dna(untouched),
      );
      // A bracket inside a quoted taxon name is part of the name.
      expect(parseNexus(nexus('FORMAT DATATYPE=DNA MATCHCHAR=.;', ["'t [1]' ACGT", 'second A..T [note]']))).toEqual(
        dna([
          { id: 't [1]', sequence: 'ACGT' },
          { id: 'second', sequence: 'ACGT' },
        ]),
      );
    });

    it('copies a row written around a comment that runs over a line break', () => {
      const text = nexus('FORMAT DATATYPE=DNA MATCHCHAR=.;', ['ref AC[note', 'continued]GT', 'other ....']);
      expect(parseNexus(text)).toEqual(
        dna([
          { id: 'ref', sequence: 'ACGT' },
          { id: 'other', sequence: 'ACGT' },
        ]),
      );
    });

    it('is copied past a comment that an apostrophe in a taxon name must not hide', () => {
      const text = nexus('FORMAT DATATYPE=DNA MATCHCHAR=.;', ["O'Brien AC[it's old]GT", 'other ....']);
      expect(parseNexus(text)).toEqual(
        dna([
          { id: "O'Brien", sequence: 'ACGT' },
          { id: 'other', sequence: 'ACGT' },
        ]),
      );
    });

    it('is not declared by text inside a quoted title, semicolons or not', () => {
      const format = "FORMAT DATATYPE=DNA;\n  TITLE 'run; FORMAT GAP=A MATCHCHAR=.; notes';";
      expect(parseNexus(nexus(format, ['first ACGT', 'second A..T']))).toEqual(
        dna([
          { id: 'first', sequence: 'ACGT' },
          { id: 'second', sequence: 'A..T' },
        ]),
      );
    });

    it('copies from a first taxon whose quoted name holds a doubled quote', () => {
      const text = nexus('FORMAT DATATYPE=DNA MATCHCHAR=.;', ["'O''Brien sample' AC", '"a ""b"" c" .G']);
      expect(parseNexus(text)).toEqual(
        dna([
          { id: "O'Brien sample", sequence: 'AC' },
          { id: 'a "b" c', sequence: 'AG' },
        ]),
      );
    });

    it('counts sites, not characters: a set of states in braces or parentheses is one site', () => {
      const format = 'FORMAT DATATYPE=DNA MATCHCHAR=.;';
      expect(parseNexus(nexus(format, ['first {AG}C', 'second T.', 'third .G']))).toEqual(
        dna([
          { id: 'first', sequence: '{AG}C' },
          { id: 'second', sequence: 'TC' },
          { id: 'third', sequence: '{AG}G' },
        ]),
      );
      expect(parseNexus(nexus(format, ['first ACG', 'second (C T)..', 'third .{AC}.']))).toEqual(
        dna([
          { id: 'first', sequence: 'ACG' },
          { id: 'second', sequence: '(CT)CG' },
          { id: 'third', sequence: 'A{AC}G' },
        ]),
      );
      // A brace that is never closed groups nothing.
      expect(parseNexus(nexus(format, ['first AC{G', 'second ...T']))).toEqual(
        dna([
          { id: 'first', sequence: 'AC{G' },
          { id: 'second', sequence: 'AC{T' },
        ]),
      );
      // The members of a set are symbols too; its braces are not.
      expect(parseNexus(nexus('FORMAT GAP=~ MISSING=. MATCHCHAR=*;', ['first {A~}.C', 'second *G{.T}']))).toEqual([
        { id: 'first', sequence: '{A-}?C' },
        { id: 'second', sequence: '{A-}G{?T}' },
      ]);
    });

    it('is taken from the FORMAT command of the block the MATRIX is in, not from an earlier block', () => {
      const file = (ownFormat: string[]): string =>
        [
          '#NEXUS',
          'BEGIN CHARACTERS;',
          '  FORMAT DATATYPE=STANDARD MATCHCHAR=1;',
          'END;',
          'BEGIN DATA;',
          ...ownFormat,
          '  MATRIX',
          'first 0020',
          'second 1.10',
          '  ;',
          'END;',
        ].join('\n');
      // No FORMAT of its own: the 1 of the other block is an ordinary state here.
      expect(parseNexus(file([]))).toEqual([
        { id: 'first', sequence: '0020' },
        { id: 'second', sequence: '1.10' },
      ]);
      expect(parseNexus(file(['  FORMAT DATATYPE=STANDARD MATCHCHAR=.;']))).toEqual([
        { id: 'first', sequence: '0020' },
        { id: 'second', sequence: '1010' },
      ]);
    });

    it('copies from the first taxon even when its row shares the line with MATRIX', () => {
      const text = ['#NEXUS', 'BEGIN DATA;', 'FORMAT MATCHCHAR=.;', 'MATRIX ref AC', 'other GT', 'third ..;', 'END;'];
      expect(parseNexus(text.join('\n'))).toEqual([
        { id: 'ref', sequence: 'AC' },
        { id: 'other', sequence: 'GT' },
        { id: 'third', sequence: 'AC' },
      ]);
    });

    it('is a letter in either case, unless the file respects case', () => {
      const matrix = ['first 01', 'second xX'];
      expect(parseNexus(nexus('FORMAT DATATYPE=STANDARD MATCHCHAR=X;', matrix))).toEqual([
        { id: 'first', sequence: '01' },
        { id: 'second', sequence: '01' },
      ]);
      expect(parseNexus(nexus('FORMAT DATATYPE=STANDARD RESPECTCASE MATCHCHAR=X;', matrix))).toEqual([
        { id: 'first', sequence: '01' },
        { id: 'second', sequence: 'x1' },
      ]);
    });

    it('reads its options from the command, not from a quoted list of symbols', () => {
      const format = 'FORMAT DATATYPE=STANDARD RESPECTCASE SYMBOLS="transpoSe gap=t" MATCHCHAR=.;';
      expect(parseNexus(nexus(format, ['first tr', 'second ..']))).toEqual([
        { id: 'first', sequence: 'tr' },
        { id: 'second', sequence: 'tr' },
      ]);
    });

    it('reads its options past a quoted list that wraps over a line', () => {
      const format = 'FORMAT DATATYPE=STANDARD RESPECTCASE SYMBOLS="transpoSe\n" MATCHCHAR=.;';
      expect(parseNexus(nexus(format, ['first tr', 'second ..']))).toEqual([
        { id: 'first', sequence: 'tr' },
        { id: 'second', sequence: 'tr' },
      ]);
    });

    it('is read next to other quoted symbols', () => {
      expect(parseNexus(nexus("FORMAT GAP='~' MATCHCHAR='.' MISSING='N';", ['first A~N', 'second ..C']))).toEqual([
        { id: 'first', sequence: 'A-?' },
        { id: 'second', sequence: 'A-C' },
      ]);
    });

    it('is not resolved in a transposed matrix, whose first row is not a taxon', () => {
      const matrix = ['site1 AC', 'site2 .G'];
      expect(parseNexus(nexus('FORMAT DATATYPE=DNA TRANSPOSE MATCHCHAR=.;', matrix))).toEqual(
        dna([
          { id: 'site1', sequence: 'AC' },
          { id: 'site2', sequence: '.G' },
        ]),
      );
    });

    it('writes the declared gap as - and the declared missing symbol as ?, the first taxon included', () => {
      const matrix = ['first A~.T', 'second **C*'];
      expect(parseNexus(nexus('FORMAT DATATYPE=DNA GAP=~ MISSING=. MATCHCHAR=*;', matrix))).toEqual(
        dna([
          { id: 'first', sequence: 'A-?T' },
          { id: 'second', sequence: 'A-CT' },
        ]),
      );
      expect(parseNexus(nexus('FORMAT DATATYPE=DNA GAP=. MISSING=?;', ['first ACGT', 'second A..T']))).toEqual(
        dna([
          { id: 'first', sequence: 'ACGT' },
          { id: 'second', sequence: 'A--T' },
        ]),
      );
    });

    it('is left as written where the first taxon has nothing to copy', () => {
      const text = nexus('FORMAT DATATYPE=DNA MATCHCHAR=.;', ['first AC.T', 'second ....GG.']);
      expect(parseNexus(text)).toEqual(
        dna([
          { id: 'first', sequence: 'AC.T' },
          { id: 'second', sequence: 'AC.TGG.' },
        ]),
      );
    });
  });

  it('parseClustal skips a non-CLUSTAL program banner (MUSCLE) instead of making a bogus row', () => {
    expect(parseClustal('MUSCLE (3.8) multiple sequence alignment\n\nseq1  ACGT\nseq2  ACGT\n')).toEqual([
      { id: 'seq1', sequence: 'ACGT' },
      { id: 'seq2', sequence: 'ACGT' },
    ]);
  });

  it('parseStockholm returns rows from every //-separated alignment (multi-record)', () => {
    const two = '# STOCKHOLM 1.0\na AC\nb GT\n//\n# STOCKHOLM 1.0\nc TT\n//\n';
    expect(parseStockholm(two)).toEqual([
      { id: 'a', sequence: 'AC' },
      { id: 'b', sequence: 'GT' },
      { id: 'c', sequence: 'TT' },
    ]);
  });

  describe('the declared molecule', () => {
    const moleculesOf = (records: SeqRecord[]): (string | undefined)[] => records.map(record => record.molecule);

    it('is the DATATYPE of the NEXUS FORMAT command, for every row; other data types declare none', () => {
      const nexus = (format: string): string =>
        ['#NEXUS', 'BEGIN DATA;', `  ${format}`, '  MATRIX', 'a ACGT', 'b ACGA', '  ;', 'END;'].join('\n');
      const read = (format: string): (string | undefined)[] => moleculesOf(parseNexus(nexus(format)));
      expect(read('FORMAT DATATYPE=PROTEIN;')).toEqual(['protein', 'protein']);
      expect(read('format datatype = dna;')).toEqual(['dna', 'dna']);
      expect(read('FORMAT DataType=Rna GAP=-;')).toEqual(['rna', 'rna']);
      expect(read('FORMAT DATATYPE=NUCLEOTIDE;')).toEqual(['nucleotide', 'nucleotide']);
      expect(read('FORMAT DATATYPE=STANDARD;')).toEqual([undefined, undefined]);
      expect(read('FORMAT DATATYPE=CONTINUOUS;')).toEqual([undefined, undefined]);
      expect(read('FORMAT DATATYPE=MIXED(DNA:1-2,PROTEIN:3-4);')).toEqual([undefined, undefined]);
      // Only the whole value counts: a name that starts like a molecule is not one.
      expect(read('FORMAT DATATYPE=DNA2;')).toEqual([undefined, undefined]);
      expect(read('FORMAT DATATYPE=Protein-Unknown;')).toEqual([undefined, undefined]);
      expect(read('FORMAT DATATYPE=constructor;')).toEqual([undefined, undefined]);
      // No DATATYPE is STANDARD; a declaration inside a comment or a quoted list of symbols is none.
      expect(read('FORMAT GAP=-;')).toEqual([undefined, undefined]);
      expect(read('FORMAT [DATATYPE=PROTEIN] GAP=-;')).toEqual([undefined, undefined]);
      expect(read('FORMAT SYMBOLS="DATATYPE=PROTEIN";')).toEqual([undefined, undefined]);
    });

    it('is taken from the block the NEXUS MATRIX is in, not from an earlier one', () => {
      const text = [
        '#NEXUS',
        'BEGIN CHARACTERS;',
        '  FORMAT DATATYPE=PROTEIN;',
        'END;',
        'BEGIN DATA;',
        '  MATRIX',
        'a ACGT',
        '  ;',
        'END;',
      ].join('\n');
      expect(parseNexus(text)).toEqual([{ id: 'a', sequence: 'ACGT' }]);
    });

    it('is the Type of the MSF summary line, before the banner, which counts only when the summary is silent', () => {
      const msf = (header: string[]): string => [...header, ' Name: a  Len: 4', '//', 'a  ACGT'].join('\n');
      const read = (header: string[]): (string | undefined)[] => moleculesOf(parseMsf(msf(header)));
      expect(read(['  x.msf  MSF: 4  Type: P  Check: 0  ..'])).toEqual(['protein']);
      expect(read(['  x.msf  MSF: 4  type: n  Check: 0  ..'])).toEqual(['nucleotide']);
      expect(read(['!!NA_MULTIPLE_ALIGNMENT 1.0', '  x.msf  MSF: 4  Type: P  Check: 0  ..'])).toEqual(['protein']);
      expect(read(['!!AA_MULTIPLE_ALIGNMENT 1.0', '  x.msf  MSF: 4  Check: 0  ..'])).toEqual(['protein']);
      expect(read(['!!NA_MULTIPLE_ALIGNMENT 1.0', '  x.msf  MSF: 4  Type: X  Check: 0  ..'])).toEqual(['nucleotide']);
      expect(read(['  x.msf  MSF: 4  Check: 0  ..'])).toEqual([undefined]);
      // Free text in the header is not the summary line, before it or after it.
      expect(read(['Type: P alignment of kinases', '  x.msf  MSF: 4  Check: 0  ..'])).toEqual([undefined]);
      expect(read(['  x.msf  MSF: 4  Type: P  Check: 0  ..', 'Converted to MSF: see notes'])).toEqual(['protein']);
      expect(read(['  x.msf  MSF: 4  Type: P  Check: 0  ..', 'old.msf  MSF: 9  Type: N'])).toEqual(['protein']);
      expect(read(['Saved as MSF: Type: P', '  x.msf  MSF: 4  Type: N  Check: 0  ..'])).toEqual(['nucleotide']);
    });

    it('is the DataType of the MEGA Format command, exactly one of DNA, RNA, Nucleotide or Protein', () => {
      const mega = (format: string[]): string => ['#mega', ...format, '#a ACGT', '#b ACGA'].join('\n');
      const read = (format: string[]): (string | undefined)[] => moleculesOf(parseMega(mega(format)));
      expect(read(['!Format DataType=Protein;'])).toEqual(['protein', 'protein']);
      expect(read(['!Format datatype = nucleotide;'])).toEqual(['nucleotide', 'nucleotide']);
      expect(read(['!Format DataType=RNA;'])).toEqual(['rna', 'rna']);
      expect(read(['!Format DataType=Distance;'])).toEqual([undefined, undefined]);
      expect(read(['!Format DataType=Nuc;'])).toEqual([undefined, undefined]);
      expect(read(['!Format DataType=DNA2;'])).toEqual([undefined, undefined]);
      expect(read(['!Format DataType=Protein-Unknown;'])).toEqual([undefined, undefined]);
      expect(read(['!Format DataType=constructor;'])).toEqual([undefined, undefined]);
      expect(read(['!Description DataType=Protein;'])).toEqual([undefined, undefined]);
      expect(read([])).toEqual([undefined, undefined]);
    });

    it('is read, like the symbols, from every MEGA Format command, a later one overriding an earlier one', () => {
      const text = (format: string[]): string => ['#mega', ...format, '#a ACGT', '#b *CG*'].join('\n');
      expect(parseMega(text(['!Format DataType=Protein;', '!Format Identical=*;']))).toEqual(
        declared('protein', [
          { id: 'a', sequence: 'ACGT' },
          { id: 'b', sequence: 'ACGT' },
        ]),
      );
      // The later command makes the dot the identity symbol again: the star is then a residue as written.
      const later = ['#mega', '!Format DataType=Protein Identical=*;', '!Format DataType=DNA Identical=.;'];
      expect(parseMega([...later, '#a ACGT', '#b *.G*'].join('\n'))).toEqual(
        dna([
          { id: 'a', sequence: 'ACGT' },
          { id: 'b', sequence: '*CG*' },
        ]),
      );
    });
  });
});
