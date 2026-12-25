import * as fs from 'fs';
import * as path from 'path';
import { formatNewick, parseNexusTrees, PhyloNode, TreeParseError } from '../../src/tree';

const fixture = (name: string): string => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8');
const leaf = (name?: string, length?: number): PhyloNode => ({ name, length, children: [] });
const inner = (children: PhyloNode[], name?: string, length?: number): PhyloNode => ({ name, length, children });

/** Wraps commands into a NEXUS file with one TREES block. */
const treesBlock = (...commands: string[]): string => ['#NEXUS', 'BEGIN TREES;', ...commands, 'END;', ''].join('\n');

function failureOf(text: string): TreeParseError {
  try {
    parseNexusTrees(text);
  } catch (error) {
    if (error instanceof TreeParseError) return error;
    throw error;
  }
  throw new Error(`Expected a TreeParseError for: ${text}`);
}

describe('parseNexusTrees', () => {
  it('reads the tree of a MrBayes consensus file: translated tips, comments on both sides of the colon', () => {
    const trees = parseNexusTrees(fixture('trees.nex'));
    expect(trees).toEqual([
      {
        name: 'con_50_majrule',
        rooted: false,
        root: {
          children: [
            {
              name: 'Pongo_abelii',
              comments: ['&prob=1.0'],
              length: 0.0171,
              branchComments: ['&length_mean=1.74e-02'],
              children: [],
            },
            {
              name: 'Gorilla gorilla',
              comments: ['&prob=1.0'],
              length: 0.0091,
              branchComments: ['&length_mean=9.3e-03'],
              children: [],
            },
            {
              comments: ['&prob=9.8e-01'],
              length: 0.0025,
              branchComments: ['&length_mean=2.6e-03'],
              children: [
                { name: 'Homo_sapiens', comments: ['&prob=1.0'], length: 0.0067, children: [] },
                { name: 'Pan_troglodytes', comments: ['&prob=1.0'], length: 0.0072, children: [] },
              ],
            },
          ],
        },
      },
    ]);
    // The same tree as Newick: each comment stays on its side of the colon.
    expect(formatNewick(trees)).toBe(
      "[&U] (Pongo_abelii[&prob=1.0]:[&length_mean=1.74e-02]0.0171,'Gorilla gorilla'[&prob=1.0]:[&length_mean=9.3e-03]0.0091," +
        '(Homo_sapiens[&prob=1.0]:0.0067,Pan_troglodytes[&prob=1.0]:0.0072)[&prob=9.8e-01]:[&length_mean=2.6e-03]0.0025);\n',
    );
  });

  it('keeps apart the tree name, the root label and an internal label that looks like a taxon number', () => {
    const text = treesBlock(
      '  TRANSLATE 1 Homo_sapiens, 2 Pan_troglodytes, 3 Gorilla_gorilla, 95 Pongo_abelii;',
      '  TREE best = [&R] ((1:0.1,2:0.2)95:0.3,(3,95)2)root;',
    );
    expect(parseNexusTrees(text)).toEqual([
      {
        name: 'best',
        rooted: true,
        root: inner(
          [
            // Internal "95" and "2" are support values: only the leaves go through the table.
            inner([leaf('Homo_sapiens', 0.1), leaf('Pan_troglodytes', 0.2)], '95', 0.3),
            inner([leaf('Gorilla_gorilla'), leaf('Pongo_abelii')], '2'),
          ],
          'root',
        ),
      },
    ]);
  });

  it('reads every tree of every TREES block, each block with its own table', () => {
    const text = [
      '#NEXUS',
      'Begin Trees;',
      '  Translate 1 A, 2 B;',
      '  Tree first = (1,2);',
      '  Tree second = (2,1);',
      'End;',
      'begin trees;',
      '  translate 1 X, 2 Y;',
      '  tree third = (1,2);',
      'endblock;',
      'BEGIN TREES;',
      '  TREE fourth = (1,2);',
      'END;',
    ].join('\n');
    expect(parseNexusTrees(text)).toEqual([
      { name: 'first', root: inner([leaf('A'), leaf('B')]) },
      { name: 'second', root: inner([leaf('B'), leaf('A')]) },
      { name: 'third', root: inner([leaf('X'), leaf('Y')]) },
      // No table and no taxa in the file: the numbers are all there is.
      { name: 'fourth', root: inner([leaf('1'), leaf('2')]) },
    ]);
  });

  it('reads the forms of the TREE command: default mark, UTREE, quoted name, name glued to "="', () => {
    const text = treesBlock(
      '  TREE * best = (A,B);',
      '  UTREE u1 = (A,B,C);',
      '  UTREE u2 = [&R] (A,B);',
      "  TREE 'my tree; v2' = (A,B);",
      '  tree glued=(A,B);',
    );
    const ab = inner([leaf('A'), leaf('B')]);
    expect(parseNexusTrees(text)).toEqual([
      { name: 'best', root: ab },
      { name: 'u1', rooted: false, root: inner([leaf('A'), leaf('B'), leaf('C')]) },
      { name: 'u2', rooted: true, root: ab },
      { name: 'my tree; v2', root: ab },
      { name: 'glued', root: ab },
    ]);
  });

  it('keeps the comments written before and after the "=" as comments of the tree', () => {
    // BEAST writes the state of the chain before the "=".
    const text = treesBlock('tree STATE_1000 [&lnP=-34291.617,posterior=-34455.4] = [&R] [note] (A:1,B:1)[&height=1];');
    expect(parseNexusTrees(text)).toEqual([
      {
        name: 'STATE_1000',
        rooted: true,
        comments: ['&lnP=-34291.617,posterior=-34455.4', 'note'],
        root: { comments: ['&height=1'], children: [leaf('A', 1), leaf('B', 1)] },
      },
    ]);
  });

  it('reads a TRANSLATE table with quoted names, comments, and words in place of numbers', () => {
    const text = treesBlock(
      "  TRANSLATE [first] t1 'Homo sapiens', t2 'O''Brien' [inline], t3 'a = b' , 4 plain,;",
      "  TREE a = (t1,t2,t3,4,'t1',unknown);",
    );
    expect(parseNexusTrees(text)).toEqual([
      {
        name: 'a',
        root: inner([
          leaf('Homo sapiens'),
          leaf("O'Brien"),
          leaf('a = b'),
          leaf('plain'),
          leaf('Homo sapiens'),
          leaf('unknown'),
        ]),
      },
    ]);
  });

  describe('taxon numbers', () => {
    const taxaBlock =
      "BEGIN TAXA;\n  DIMENSIONS NTAX=3;\n  TAXLABELS Homo_sapiens 'Pan troglodytes' [third] Gorilla;\nEND;";

    it('resolves a number through TAXLABELS when the table has no such token', () => {
      const text = [
        '#NEXUS',
        taxaBlock,
        'BEGIN TREES;',
        '  TRANSLATE x Gorilla;',
        '  TREE a = ((1,2)3,x,4,0,01);',
        'END;',
      ].join('\n');
      expect(parseNexusTrees(text)).toEqual([
        {
          name: 'a',
          // 4 is past the last taxon, and 0 and 01 are not taxon numbers: all three stay as written.
          root: inner([
            inner([leaf('Homo_sapiens'), leaf('Pan troglodytes')], '3'),
            leaf('Gorilla'),
            leaf('4'),
            leaf('0'),
            leaf('01'),
          ]),
        },
      ]);
    });

    it('lets the table win over the position, and a taxon named by a number over both', () => {
      const text = [
        '#NEXUS',
        'BEGIN TAXA;',
        '  TAXLABELS 3 alpha beta;',
        'END;',
        'BEGIN TREES;',
        '  TRANSLATE 2 gamma;',
        '  TREE a = (1,2,3);',
        'END;',
      ].join('\n');
      // 1 → first taxon, whose name is "3"; 2 → the table; 3 → the taxon named "3", not the third one.
      expect(parseNexusTrees(text)).toEqual([{ name: 'a', root: inner([leaf('3'), leaf('gamma'), leaf('3')]) }]);
    });

    it('leaves the numbers when the taxa are only the rows of a MATRIX', () => {
      const text = [
        '#NEXUS',
        'BEGIN DATA;',
        '  DIMENSIONS NTAX=3 NCHAR=4;',
        '  FORMAT DATATYPE=DNA GAP=-;',
        '  MATRIX',
        '    seqA ACGT',
        '    seqB AC-T',
        '    seqC ACGA',
        '  ;',
        'END;',
        'BEGIN TREES;',
        '  TREE a = ((1:0.1,2:0.2),3);',
        'END;',
      ].join('\n');
      expect(parseNexusTrees(text)).toEqual([
        { name: 'a', root: inner([inner([leaf('1', 0.1), leaf('2', 0.2)]), leaf('3')]) },
      ]);
    });

    it('leaves the numbers when the file has two different lists of taxa', () => {
      const taxa = (title: string, labels: string): string =>
        `BEGIN TAXA;\n  TITLE ${title};\n  TAXLABELS ${labels};\nEND;`;
      const rootsOf = (...blocks: string[]): PhyloNode[] =>
        parseNexusTrees(['#NEXUS', ...blocks, 'BEGIN TREES;', '  TREE a = (1,2);', 'END;'].join('\n')).map(
          tree => tree.root,
        );
      const numbers = [inner([leaf('1'), leaf('2')])];
      // Which list the TREES block is linked to is not read, so neither may be assumed.
      expect(rootsOf(taxa('first', 'A B'), taxa('second', 'X Y'))).toEqual(numbers);
      expect(rootsOf(taxa('first', 'A B'), taxa('second', 'B A'))).toEqual(numbers);
      expect(rootsOf(taxa('first', 'A B'), taxa('second', 'A B C'))).toEqual(numbers);
      // Labels that only look the same once joined: a quoted label may hold a line break.
      expect(rootsOf(taxa('first', "'A\nB' C"), taxa('second', "A 'B\nC'"))).toEqual(numbers);
      // The same list said twice is one list.
      expect(rootsOf(taxa('first', 'A B'), taxa('second', "'A' B"))).toEqual([inner([leaf('A'), leaf('B')])]);
    });

    it('leaves the numbers when a block declares new taxa without listing them', () => {
      const file = (block: string, dimensions: string, trees: string): string =>
        [
          '#NEXUS',
          'BEGIN TAXA;',
          '  TAXLABELS A B;',
          'END;',
          `BEGIN ${block};`,
          `  DIMENSIONS ${dimensions};`,
          '  MATRIX',
          '    X ACGT',
          '    Y TGCA',
          '  ;',
          'END;',
          'BEGIN TREES;',
          trees,
          'END;',
        ].join('\n');
      const numbers = [{ name: 'a', root: inner([leaf('1'), leaf('2')]) }];
      // The trees may be about X and Y as well as about A and B.
      expect(parseNexusTrees(file('CHARACTERS', 'NewTaxa NTAX=2 NCHAR=4', '  TREE a = (1,2);'))).toEqual(numbers);
      expect(parseNexusTrees(file('DISTANCES', 'NEWTAXA NTAX=2', '  TREE a = (1,2);'))).toEqual(numbers);
      // A DATA block brings its own taxa without saying NEWTAXA.
      expect(parseNexusTrees(file('DATA', 'NTAX=2 NCHAR=4', '  TREE a = (1,2);'))).toEqual(numbers);
      // A table says outright what its tokens mean, so it still applies.
      expect(parseNexusTrees(file('DATA', 'NTAX=2 NCHAR=4', '  TRANSLATE 1 X;\n  TREE a = (1,2);'))).toEqual([
        { name: 'a', root: inner([leaf('X'), leaf('2')]) },
      ]);
      // A CHARACTERS block without NEWTAXA is about the taxa already listed.
      expect(parseNexusTrees(file('CHARACTERS', 'NCHAR=4', '  TREE a = (1,2);'))).toEqual([
        { name: 'a', root: inner([leaf('A'), leaf('B')]) },
      ]);
    });

    it('takes the list a DATA block gives for its own taxa', () => {
      const text = [
        '#NEXUS',
        'BEGIN DATA;',
        '  DIMENSIONS NTAX=2 NCHAR=4;',
        '  TAXLABELS X Y;',
        '  MATRIX',
        '    X ACGT',
        '    Y TGCA',
        '  ;',
        'END;',
        'BEGIN TREES;',
        '  TREE a = (2,1);',
        'END;',
      ].join('\n');
      expect(parseNexusTrees(text)).toEqual([{ name: 'a', root: inner([leaf('Y'), leaf('X')]) }]);
    });
  });

  it('returns no trees for a file without a TREES block', () => {
    expect(parseNexusTrees(fixture('align.nex'))).toEqual([]);
    expect(parseNexusTrees('')).toEqual([]);
  });

  it('ignores the other commands of a TREES block and "tree" commands of other blocks', () => {
    const text = [
      '#NEXUS',
      'BEGIN NOTES;',
      '  TREE not_a_tree = (X,Y);',
      "  TEXT TAXON=1 TEXT='a; b [c';",
      'END;',
      'BEGIN TREES;',
      "  TITLE 'Trees; from Mesquite';",
      '  LINK Taxa = Taxa;',
      '  TREE a = (A,B);',
      'END;',
    ].join('\n');
    expect(parseNexusTrees(text)).toEqual([{ name: 'a', root: inner([leaf('A'), leaf('B')]) }]);
  });

  it('does not end a skipped command at a ";" inside a quoted value or a comment', () => {
    const text = [
      '#NEXUS',
      'BEGIN NOTES;',
      "  TEXT x=[c]'a; END; BEGIN TREES; TREE fake = (X,Y); b';",
      '  TEXT y="a; BEGIN TREES; TREE fake2 = (X,Y);";',
      "  TEXT z=O'Brien [a; b] it's;",
      'END;',
      'BEGIN TREES;',
      '  TREE a = (A,B);',
      'END;',
    ].join('\n');
    expect(parseNexusTrees(text)).toEqual([{ name: 'a', root: inner([leaf('A'), leaf('B')]) }]);
  });

  it('survives damage outside the TREES blocks', () => {
    const text = [
      '#NEXUS',
      'BEGIN TREES;',
      '  TREE a = (A,B);',
      'END;',
      'BEGIN NOTES;',
      '  TEXT [never closed;',
      'END;',
    ].join('\n');
    expect(parseNexusTrees(text)).toEqual([{ name: 'a', root: inner([leaf('A'), leaf('B')]) }]);
  });

  it('does not use a TAXLABELS list that the file ends in', () => {
    const text = '#NEXUS\nBEGIN TREES; TREE t = 1; END;\nBEGIN DATA; TAXLABELS Homo_sap';
    // The list may have been cut in the middle of a name.
    expect(parseNexusTrees(text)).toEqual([{ name: 't', root: leaf('1') }]);
    expect(parseNexusTrees(`${text};`)).toEqual([{ name: 't', root: leaf('Homo_sap') }]);
  });

  it('does not number taxa by position in a file it could not read to the end', () => {
    const file = (notes: string): string =>
      ['#NEXUS', 'BEGIN TAXA;', '  TAXLABELS A B;', 'END;', 'BEGIN TREES;', '  TREE a = (1,2);', 'END;', notes].join(
        '\n',
      );
    expect(parseNexusTrees(file('BEGIN NOTES;\n  TEXT [closed];\nEND;'))).toEqual([
      { name: 'a', root: inner([leaf('A'), leaf('B')]) },
    ]);
    // The unread rest could have declared other taxa.
    expect(parseNexusTrees(file('BEGIN NOTES;\n  TEXT [never closed;\nEND;'))).toEqual([
      { name: 'a', root: inner([leaf('1'), leaf('2')]) },
    ]);
  });

  it('rejects a damaged tree, locating it in the file and handing over the trees before it', () => {
    const text = [
      '#NEXUS',
      'BEGIN TREES;',
      '  TRANSLATE 1 A, 2 B;',
      '  TREE a = (1,2);',
      '  TREE b = ((1,2);',
      '  TREE c = (2,1);',
      'END;',
    ].join('\n');
    const error = failureOf(text);
    // Lines: 1 "#NEXUS" (7 with its newline), 2 "BEGIN TREES;" (13), 3 the table (22), 4 tree a (18).
    expect(error.message).toBe("Unexpected ';' inside a tree: 1 '(' not closed (tree 2, line 5, column 18).");
    expect([error.offset, error.line, error.column, error.treeIndex]).toEqual([77, 5, 18, 1]);
    expect(error.completedTrees).toEqual([{ name: 'a', root: inner([leaf('A'), leaf('B')]) }]);
  });

  it('rejects a TREE command with no tree in it', () => {
    const error = failureOf(treesBlock('  TREE a = (A,B);', '  TREE broken = ;', '  TREE c = (A,B);'));
    // Line 4 starts at 38 = 7 + 13 + 18; the tree was due right after the "=", at column 16.
    expect(error.message).toBe('A TREE command has no tree (tree 2, line 4, column 16).');
    expect([error.offset, error.treeIndex]).toEqual([53, 1]);
    expect(error.completedTrees).toEqual([{ name: 'a', root: inner([leaf('A'), leaf('B')]) }]);
  });

  it('rejects a table that gives a token no name, or two names', () => {
    const noName = failureOf(treesBlock('  TRANSLATE 1, 2 B;', '  TREE a = (1,2);'));
    expect(noName.message).toBe('TRANSLATE gives no name to 1 (tree 1, line 3, column 13).');
    expect(noName.completedTrees).toEqual([]);
    const twoNames = failureOf(treesBlock('  TREE a = (A,B);', '  TRANSLATE 1 A, 1 B;', '  TREE b = (1,2);'));
    expect(twoNames.message).toBe('TRANSLATE gives 1 two names: A and B (tree 2, line 4, column 18).');
    expect(twoNames.completedTrees).toEqual([{ name: 'a', root: inner([leaf('A'), leaf('B')]) }]);
    // Saying the same thing twice is not a conflict.
    expect(parseNexusTrees(treesBlock('  TRANSLATE 1 A, 1 A, 2 B,;', '  TREE a = (1,2);'))).toEqual([
      { name: 'a', root: inner([leaf('A'), leaf('B')]) },
    ]);
  });

  it('rejects a table with its ";" missing instead of reading the next TREE command as a name', () => {
    const text = treesBlock(
      '  TREE good = (A,B);',
      '  TRANSLATE 1 A, 2 B',
      '  TREE lost = (1,2);',
      '  TREE kept = (1,2);',
    );
    const error = failureOf(text);
    // The pair that went wrong starts at the "2" of line 4.
    expect(error.message).toBe(
      'TRANSLATE has more than a token and a name: 2 B TREE lost = (1 (tree 2, line 4, column 18).',
    );
    expect(error.completedTrees).toEqual([{ name: 'good', root: inner([leaf('A'), leaf('B')]) }]);
    expect(failureOf(treesBlock('  TRANSLATE 1 Homo sapiens, 2 B;', '  TREE a = (1,2);')).reason).toBe(
      'TRANSLATE has more than a token and a name: 1 Homo sapiens',
    );
  });

  it('rejects a comment left open in any command of a TREES block instead of losing the trees after it', () => {
    const error = failureOf(treesBlock('  TREE a = (A,B);', '  TITLE [never closed;', '  TREE b = (A,B);'));
    expect(error.message).toBe('A comment is not closed (tree 2, line 4, column 9).');
    expect(error.completedTrees).toEqual([{ name: 'a', root: inner([leaf('A'), leaf('B')]) }]);
  });

  it('counts damage in the END of a TREES block as damage inside it, and damage in its BEGIN as outside', () => {
    const error = failureOf('#NEXUS\nBEGIN TREES;\n  TREE ok = (A,B);\nEND [never closed');
    // No tree was being read: the index is that of the tree that would have come next.
    expect(error.message).toBe('A comment is not closed (tree 2, line 4, column 5).');
    expect(error.completedTrees).toEqual([{ name: 'ok', root: inner([leaf('A'), leaf('B')]) }]);
    expect(parseNexusTrees('#NEXUS\nBEGIN TREES;\n  TREE ok = (A,B);\nEND;\nBEGIN TREES [never closed')).toEqual([
      { name: 'ok', root: inner([leaf('A'), leaf('B')]) },
    ]);
  });

  it('rejects a TREE command with no "=" and a table left open', () => {
    expect(failureOf(treesBlock('  TREE a (A,B);')).reason).toBe("A TREE command has no '='");
    expect(failureOf('#NEXUS\nBEGIN TREES;\n  TREE a').reason).toBe("A TREE command has no '='");
    expect(failureOf('#NEXUS\nBEGIN TREES;\n  TRANSLATE 1 A, 2 B').reason).toBe('A TRANSLATE command is not closed');
  });

  it('accepts a last tree that the file ends in', () => {
    expect(parseNexusTrees('#NEXUS\nBEGIN TREES;\n  TREE a = (A,B)')).toEqual([
      { name: 'a', root: inner([leaf('A'), leaf('B')]) },
    ]);
  });
});
