import { formatNewick, parseNewick, PhyloNode, PhyloTree, TreeParseError } from '../../src/tree';

const leaf = (name?: string, length?: number): PhyloNode => ({ name, length, children: [] });
const inner = (children: PhyloNode[], name?: string, length?: number): PhyloNode => ({ name, length, children });

/** Reads a text expected to hold exactly one tree and returns its root. */
function rootOf(text: string): PhyloNode {
  const trees = parseNewick(text);
  expect(trees.length).toBe(1);
  return trees[0].root;
}

/** Returns the error a damaged text is rejected with. */
function failureOf(text: string): TreeParseError {
  try {
    parseNewick(text);
  } catch (error) {
    if (error instanceof TreeParseError) return error;
    throw error;
  }
  throw new Error(`Expected a TreeParseError for: ${text}`);
}

/** Returns the reason, offset, line and column a damaged text is rejected with. */
function locationOf(text: string): [string, number, number, number] {
  const { reason, offset, line, column } = failureOf(text);
  return [reason, offset, line, column];
}

describe('parseNewick', () => {
  describe('tree shape', () => {
    // The examples of the Wikipedia "Newick format" article, one per feature.
    it('reads a tree with no names at all', () => {
      expect(rootOf('(,,(,));')).toEqual(inner([leaf(), leaf(), inner([leaf(), leaf()])]));
    });

    it('reads named leaves', () => {
      expect(rootOf('(A,B,(C,D));')).toEqual(inner([leaf('A'), leaf('B'), inner([leaf('C'), leaf('D')])]));
    });

    it('reads named internal nodes and a named root', () => {
      expect(rootOf('(A,B,(C,D)E)F;')).toEqual(inner([leaf('A'), leaf('B'), inner([leaf('C'), leaf('D')], 'E')], 'F'));
    });

    it('reads branch lengths without names, the root included', () => {
      expect(rootOf('(:0.1,:0.2,(:0.3,:0.4):0.5):0.0;')).toEqual(
        inner(
          [
            leaf(undefined, 0.1),
            leaf(undefined, 0.2),
            inner([leaf(undefined, 0.3), leaf(undefined, 0.4)], undefined, 0.5),
          ],
          undefined,
          0,
        ),
      );
    });

    it('reads names and lengths together', () => {
      expect(rootOf('(A:0.1,B:0.2,(C:0.3,D:0.4)E:0.5)F;')).toEqual(
        inner([leaf('A', 0.1), leaf('B', 0.2), inner([leaf('C', 0.3), leaf('D', 0.4)], 'E', 0.5)], 'F'),
      );
    });

    it('keeps a node with a single child as written', () => {
      expect(rootOf('((B:0.2,(C:0.3,D:0.4)E:0.5)F:0.1)A;')).toEqual(
        inner([inner([leaf('B', 0.2), inner([leaf('C', 0.3), leaf('D', 0.4)], 'E', 0.5)], 'F', 0.1)], 'A'),
      );
      expect(rootOf('((A));')).toEqual(inner([inner([leaf('A')])]));
    });

    it('keeps unnamed leaves between commas: they are children too', () => {
      expect(rootOf('(,A,,B);')).toEqual(inner([leaf(), leaf('A'), leaf(), leaf('B')]));
    });

    it('reads a node with many children', () => {
      expect(rootOf('(A,B,C,D,E);')).toEqual(inner([leaf('A'), leaf('B'), leaf('C'), leaf('D'), leaf('E')]));
    });

    it('reads a tree of one leaf', () => {
      expect(rootOf('A;')).toEqual(leaf('A'));
      expect(rootOf('A:0.5;')).toEqual(leaf('A', 0.5));
    });

    it('reads a tree of one unnamed leaf, which only empty quotes can stand for', () => {
      expect(parseNewick("'';")).toEqual([{ root: leaf() }]);
      expect(parseNewick("''[tip]:1;")).toEqual([{ root: { comments: ['tip'], length: 1, children: [] } }]);
      expect(parseNewick(':1;')).toEqual([{ root: leaf(undefined, 1) }]);
    });

    it('does not say whether a tree is rooted when the file does not', () => {
      expect(parseNewick('(A,B,C);')).toEqual([{ root: inner([leaf('A'), leaf('B'), leaf('C')]) }]);
      expect(parseNewick('((A,B),C);')[0].rooted).toBeUndefined();
    });
  });

  describe('labels', () => {
    it('keeps underscores of an unquoted label instead of turning them into blanks', () => {
      expect(rootOf('(Homo_sapiens,Pan_troglodytes);')).toEqual(inner([leaf('Homo_sapiens'), leaf('Pan_troglodytes')]));
    });

    it('reads a quoted label verbatim, punctuation and all', () => {
      expect(rootOf("('Homo sapiens','a(b)c,d:e;f[g]',C);")).toEqual(
        inner([leaf('Homo sapiens'), leaf('a(b)c,d:e;f[g]'), leaf('C')]),
      );
    });

    it('reads a doubled quote inside a quoted label as one quote', () => {
      expect(rootOf("('O''Brien','''','it''s ''x''');")).toEqual(inner([leaf("O'Brien"), leaf("'"), leaf("it's 'x'")]));
    });

    it('keeps blanks and line breaks of a quoted label', () => {
      expect(rootOf("('  two  blanks ','line\nbreak');")).toEqual(inner([leaf('  two  blanks '), leaf('line\nbreak')]));
    });

    it('treats an empty quoted label as no label', () => {
      expect(rootOf("('',A);")).toEqual(inner([leaf(), leaf('A')]));
    });

    it('reads a label in double quotes', () => {
      expect(rootOf('("Homo sapiens","say ""hi""",C);')).toEqual(
        inner([leaf('Homo sapiens'), leaf('say "hi"'), leaf('C')]),
      );
    });

    it('takes blanks inside an unquoted label as part of it, as one blank', () => {
      expect(rootOf('(Homo sapiens:0.1, Pan   troglodytes :0.2,Mus\n musculus);')).toEqual(
        inner([leaf('Homo sapiens', 0.1), leaf('Pan troglodytes', 0.2), leaf('Mus musculus')]),
      );
    });

    it('takes a quote that is not the first character as an ordinary one', () => {
      expect(rootOf("(O'Brien,5',a\"b);")).toEqual(inner([leaf("O'Brien"), leaf("5'"), leaf('a"b')]));
    });

    it('keeps an internal label as text, whether a clade name or a support value', () => {
      expect(rootOf('((A,B)95,(C,D)0.98,(E,F)95.2/100,(G,H)Primates);')).toEqual(
        inner([
          inner([leaf('A'), leaf('B')], '95'),
          inner([leaf('C'), leaf('D')], '0.98'),
          inner([leaf('E'), leaf('F')], '95.2/100'),
          inner([leaf('G'), leaf('H')], 'Primates'),
        ]),
      );
    });

    it('reads a blank-separated root label after the closing parenthesis', () => {
      expect(rootOf('(A,B)my root;')).toEqual(inner([leaf('A'), leaf('B')], 'my root'));
    });
  });

  describe('branch lengths', () => {
    it('reads every way of writing a number', () => {
      expect(rootOf('(A:1,B:-0.25,C:+3,D:.5,E:5.,F:1e-3,G:2.5E+2,H:0);')).toEqual(
        inner([
          leaf('A', 1),
          leaf('B', -0.25),
          leaf('C', 3),
          leaf('D', 0.5),
          leaf('E', 5),
          leaf('F', 0.001),
          leaf('G', 250),
          leaf('H', 0),
        ]),
      );
    });

    it('allows blanks around the colon', () => {
      expect(rootOf('(A : 0.1 , B: 0.2):\n0.3;')).toEqual(inner([leaf('A', 0.1), leaf('B', 0.2)], undefined, 0.3));
    });

    it('reads a negative zero as zero', () => {
      const { length } = rootOf('(A:-0,B):-0.0;').children[0];
      // toBe tells -0 from 0, toEqual on the whole node would too.
      expect(length).toBe(0);
      expect(rootOf('(A,B):-0e5;').length).toBe(0);
    });

    it('takes an empty length, NaN and NA as no length', () => {
      expect(rootOf('(A:,B:NaN,C:NA,D:nan):;')).toEqual(inner([leaf('A'), leaf('B'), leaf('C'), leaf('D')]));
    });
  });

  describe('comments', () => {
    it('attaches a comment before the colon to the node and one after it to the branch', () => {
      expect(rootOf('(A[&height=2]:[&rate=3]0.5,B:0.25[&length_mean=0.3],C[x][y]:[p]1[q])[&root]:[&stem]0;')).toEqual({
        comments: ['&root'],
        branchComments: ['&stem'],
        length: 0,
        children: [
          { name: 'A', comments: ['&height=2'], branchComments: ['&rate=3'], length: 0.5, children: [] },
          { name: 'B', branchComments: ['&length_mean=0.3'], length: 0.25, children: [] },
          { name: 'C', comments: ['x', 'y'], branchComments: ['p', 'q'], length: 1, children: [] },
        ],
      });
    });

    it('keeps a branch comment that has no length next to it', () => {
      expect(rootOf('(A:[&rate=3],B);')).toEqual(
        inner([{ name: 'A', branchComments: ['&rate=3'], children: [] }, leaf('B')]),
      );
    });

    it('attaches a comment written before a subtree to the node that follows', () => {
      expect(rootOf('([first]A,[second](B,C));')).toEqual(
        inner([
          { name: 'A', comments: ['first'], children: [] },
          { comments: ['second'], children: [leaf('B'), leaf('C')] },
        ]),
      );
    });

    it('reads nested comments and keeps their text', () => {
      expect(rootOf('(A[outer [inner] tail],B[&&NHX:S=human:B=100]);')).toEqual(
        inner([
          { name: 'A', comments: ['outer [inner] tail'], children: [] },
          { name: 'B', comments: ['&&NHX:S=human:B=100'], children: [] },
        ]),
      );
    });

    it('ignores structural characters inside a comment', () => {
      expect(rootOf('(A[(,):;],B);')).toEqual(inner([{ name: 'A', comments: ['(,):;'], children: [] }, leaf('B')]));
    });

    it('reads the rooting marker and the other comments written before a tree', () => {
      expect(parseNewick('[&R] (A,B);\n[&u](A,B,C);\n[made by hand] [ &U ] [second] (A,B);')).toEqual([
        { rooted: true, root: inner([leaf('A'), leaf('B')]) },
        { rooted: false, root: inner([leaf('A'), leaf('B'), leaf('C')]) },
        { rooted: false, comments: ['made by hand', 'second'], root: inner([leaf('A'), leaf('B')]) },
      ]);
    });
  });

  describe('files', () => {
    it('reads every tree of a file', () => {
      expect(parseNewick('(A,B);\n(C,D)E;\nF;\n')).toEqual([
        { root: inner([leaf('A'), leaf('B')]) },
        { root: inner([leaf('C'), leaf('D')], 'E') },
        { root: leaf('F') },
      ]);
    });

    it('reads trees that share a line', () => {
      expect(parseNewick('(A,B);(C,D);')).toEqual([
        { root: inner([leaf('A'), leaf('B')]) },
        { root: inner([leaf('C'), leaf('D')]) },
      ]);
    });

    it('reads a tree wrapped over lines of any newline style', () => {
      const expected = inner([inner([leaf('A', 0.1), leaf('B', 0.2)], undefined, 0.3), leaf('C', 0.4)]);
      expect(rootOf('(\n  (A:0.1,\n   B:0.2):0.3,\n  C:0.4\n);\n')).toEqual(expected);
      expect(rootOf('(\r\n(A:0.1,\r\nB:0.2):0.3,\r\nC:0.4\r\n);\r\n')).toEqual(expected);
      expect(rootOf('(\r(A:0.1,\rB:0.2):0.3,\tC:0.4\r);\r')).toEqual(expected);
    });

    it('accepts a last tree with no semicolon', () => {
      expect(parseNewick('(A,B);\n(C,D)')).toEqual([
        { root: inner([leaf('A'), leaf('B')]) },
        { root: inner([leaf('C'), leaf('D')]) },
      ]);
      expect(parseNewick('(A,B)root')).toEqual([{ root: inner([leaf('A'), leaf('B')], 'root') }]);
    });

    it('skips stray semicolons', () => {
      expect(parseNewick(';(A,B);;\n;(C,D);;')).toEqual([
        { root: inner([leaf('A'), leaf('B')]) },
        { root: inner([leaf('C'), leaf('D')]) },
      ]);
    });

    it('returns no trees for an empty file', () => {
      expect(parseNewick('')).toEqual([]);
      expect(parseNewick(' \n\t\r\n')).toEqual([]);
      expect(parseNewick('[only a comment]')).toEqual([]);
    });

    it('reads bytes as UTF-8 and drops a byte-order mark', () => {
      const bytes = new TextEncoder().encode('﻿(Größe,日本);');
      expect(parseNewick(bytes)).toEqual([{ root: inner([leaf('Größe'), leaf('日本')]) }]);
      expect(parseNewick('﻿(A,B);')).toEqual([{ root: inner([leaf('A'), leaf('B')]) }]);
    });

    it('reads a tree deeper than any call stack', () => {
      const depth = 200000;
      const text = `${'('.repeat(depth)}L0${Array.from({ length: depth }, (_, i) => `,L${i + 1}:${i + 1})`).join('')};`;
      const trees = parseNewick(text);
      expect(trees.length).toBe(1);
      let node = trees[0].root;
      let levels = 0;
      let mismatches = 0;
      while (node.children.length > 0) {
        // Each level pairs the deeper subtree with one leaf, numbered from the innermost outwards.
        const [deeper, side] = node.children;
        const number = depth - levels;
        if (
          node.children.length !== 2 ||
          side.name !== `L${number}` ||
          side.length !== number ||
          side.children.length > 0
        ) {
          mismatches++;
        }
        node = deeper;
        levels++;
      }
      expect(mismatches).toBe(0);
      expect(levels).toBe(depth);
      expect(node).toEqual(leaf('L0'));
      expect(formatNewick(trees)).toBe(`${text}\n`);
    });
  });

  describe('damaged files', () => {
    it('rejects parentheses that do not match', () => {
      expect(locationOf('(A,B));')).toEqual(["Unexpected ')': no '(' is open", 5, 1, 6]);
      expect(locationOf('(A,B;')).toEqual(["Unexpected ';' inside a tree: 1 '(' not closed", 4, 1, 5]);
      expect(locationOf('(((A,B),C;')).toEqual(["Unexpected ';' inside a tree: 2 '(' not closed", 9, 1, 10]);
    });

    it('rejects a file that ends inside a tree', () => {
      expect(locationOf('((A,B),C')).toEqual(["The text ends inside a tree: 1 '(' not closed", 8, 1, 9]);
      expect(locationOf('((A,B),(C,\n')).toEqual(["The text ends inside a tree: 2 '(' not closed", 11, 2, 1]);
    });

    it('rejects a comma outside parentheses', () => {
      expect(locationOf('(A,B),C;')).toEqual(["Unexpected ',' outside parentheses", 5, 1, 6]);
      expect(locationOf('A,B;')).toEqual(["Unexpected ',' outside parentheses", 1, 1, 2]);
    });

    it('rejects an opening parenthesis that does not start a node', () => {
      const reason = "Unexpected '(': a ',' or ';' is missing before it";
      expect(locationOf('A(B,C);')).toEqual([reason, 1, 1, 2]);
      expect(locationOf('(A,B)(C,D);')).toEqual([reason, 5, 1, 6]);
      expect(locationOf('(A,B:1(C,D));')).toEqual([reason, 6, 1, 7]);
    });

    it('rejects a second label on a node', () => {
      const reason = 'Unexpected text after a label: a node has one label';
      expect(locationOf("('A' 'B',C);")).toEqual([reason, 5, 1, 6]);
      expect(locationOf("('A'B,C);")).toEqual([reason, 4, 1, 5]);
      expect(locationOf("(A,B)'x' y;")).toEqual([reason, 9, 1, 10]);
      // A comment between two labels does not make them one, unless it touches both.
      expect(locationOf('(A [note] B,C);')).toEqual([reason, 10, 1, 11]);
      expect(locationOf('(A[note] B,C);')).toEqual([reason, 9, 1, 10]);
      expect(locationOf('(A [note]B,C);')).toEqual([reason, 9, 1, 10]);
      expect(locationOf("('A'[note]B,C);")).toEqual([reason, 10, 1, 11]);
      expect(locationOf("(A[note]'B',C);")).toEqual([reason, 8, 1, 9]);
      // A run of comments attaches only as a whole: one blank anywhere in it breaks the label.
      expect(locationOf('(A [one][two]B,C);')).toEqual([reason, 13, 1, 14]);
      expect(locationOf('(A[one] [two][three]B,C);')).toEqual([reason, 20, 1, 21]);
    });

    it('reads a label written around a comment as one label', () => {
      // Rfam writes the taxon id this way, in the middle of every leaf name.
      expect(rootOf('(_X1.1/1-72_Homo_sapiens[9606].1:0.1,B)0.95:0.2;')).toEqual({
        name: '0.95',
        length: 0.2,
        children: [
          { name: '_X1.1/1-72_Homo_sapiens.1', length: 0.1, comments: ['9606'], children: [] },
          { name: 'B', children: [] },
        ],
      });
      // Several comments, a label that goes on with a blank in it, and the label of an inner node.
      expect(rootOf('(a[1][2]b c,d)e[3]f;')).toEqual({
        name: 'ef',
        comments: ['3'],
        children: [
          { name: 'ab c', comments: ['1', '2'], children: [] },
          { name: 'd', children: [] },
        ],
      });
      // A label may be interrupted more than once.
      expect(rootOf('(a[1]b[2]c,d);')).toEqual({
        children: [
          { name: 'abc', comments: ['1', '2'], children: [] },
          { name: 'd', children: [] },
        ],
      });
      // A comment after the label is still just a comment.
      expect(rootOf('(a[1],b[2]:3);')).toEqual({
        children: [
          { name: 'a', comments: ['1'], children: [] },
          { name: 'b', comments: ['2'], length: 3, children: [] },
        ],
      });
    });

    it('rejects text with no punctuation, which is some other kind of file', () => {
      const reason = 'Unexpected text after a label: a node has one label';
      expect(locationOf('hello world')).toEqual([reason, 6, 1, 7]);
      expect(locationOf('see [1] for details')).toEqual([reason, 8, 1, 9]);
      // A bare label may be written around a comment, but still holds no blank.
      expect(locationOf('see[1]the notes')).toEqual([reason, 10, 1, 11]);
      expect(locationOf('>seq1\nACGT\n')).toEqual([reason, 6, 2, 1]);
    });

    it('rejects a second colon and text after a length', () => {
      expect(locationOf('(A:1:2,B);')).toEqual(["Unexpected ':': the node already has one", 4, 1, 5]);
      expect(locationOf('(A:1 x,B);')).toEqual(['Unexpected text after a branch length', 5, 1, 6]);
      expect(locationOf("(A:1'x',B);")).toEqual(["Branch length is not a number: 1'x'", 3, 1, 4]);
    });

    it('rejects a length that is not a finite number', () => {
      expect(locationOf('(A:0.1x,B);')).toEqual(['Branch length is not a number: 0.1x', 3, 1, 4]);
      expect(locationOf('(A:1e,B);')).toEqual(['Branch length is not a number: 1e', 3, 1, 4]);
      expect(locationOf('(A:0x10,B);')).toEqual(['Branch length is not a number: 0x10', 3, 1, 4]);
      expect(locationOf('(A:Infinity,B);')).toEqual(['Branch length is not a number: Infinity', 3, 1, 4]);
      expect(locationOf('(A:1e999,B);')).toEqual(['Branch length 1e999 is out of range', 3, 1, 4]);
    });

    it('rejects a quote or a comment left open', () => {
      expect(locationOf("(A,'B")).toEqual(['A quoted label is not closed', 3, 1, 4]);
      expect(locationOf('(A,B)[note;')).toEqual(['A comment is not closed', 5, 1, 6]);
      expect(locationOf('(A,B)[a [b] c;')).toEqual(['A comment is not closed', 5, 1, 6]);
      expect(locationOf('[title (A,B);')).toEqual(['A comment is not closed', 0, 1, 1]);
    });

    it('rejects a closing bracket with no comment open', () => {
      expect(locationOf('(A],B);')).toEqual(["Unexpected ']': no comment is open", 2, 1, 3]);
      expect(locationOf('(A,]B);')).toEqual(["Unexpected ']': no comment is open", 3, 1, 4]);
      expect(locationOf('(A,B)x y];')).toEqual(["Unexpected ']': no comment is open", 8, 1, 9]);
    });

    it('reports the damaged tree and hands over the trees read before it', () => {
      const error = failureOf('(A,B);\n(C,D);\n((E,F);\n(G,H);\n');
      expect(error.message).toBe("Unexpected ';' inside a tree: 1 '(' not closed (tree 3, line 3, column 7).");
      expect(error.name).toBe('TreeParseError');
      expect(error.reason).toBe("Unexpected ';' inside a tree: 1 '(' not closed");
      expect([error.offset, error.line, error.column, error.treeIndex]).toEqual([20, 3, 7, 2]);
      expect(error.completedTrees).toEqual([
        { root: inner([leaf('A'), leaf('B')]) },
        { root: inner([leaf('C'), leaf('D')]) },
      ]);
    });

    it('counts lines whatever the newline style', () => {
      expect(locationOf('(A,B);\r\n(C,D));')).toEqual(["Unexpected ')': no '(' is open", 13, 2, 6]);
      expect(locationOf('(A,B);\r(C,D));')).toEqual(["Unexpected ')': no '(' is open", 12, 2, 6]);
      expect(locationOf('\n\n  (A,B));')).toEqual(["Unexpected ')': no '(' is open", 9, 3, 8]);
    });

    it('measures the offset in the text without the byte-order mark', () => {
      expect(locationOf('﻿(A,B));')).toEqual(["Unexpected ')': no '(' is open", 5, 1, 6]);
    });
  });
});

describe('formatNewick', () => {
  const tree = (root: PhyloNode): PhyloTree => ({ root });

  it('writes one tree per line', () => {
    expect(
      formatNewick(
        tree(inner([leaf('A', 0.1), leaf('B', 0.2), inner([leaf('C', 0.3), leaf('D', 0.4)], 'E', 0.5)], 'F')),
      ),
    ).toBe('(A:0.1,B:0.2,(C:0.3,D:0.4)E:0.5)F;\n');
    expect(formatNewick([tree(inner([leaf('A'), leaf('B')])), tree(leaf('C'))])).toBe('(A,B);\nC;\n');
    expect(formatNewick([])).toBe('');
  });

  it('writes unnamed nodes and single children as they are', () => {
    expect(formatNewick(tree(inner([leaf(), leaf('A'), leaf(), inner([inner([leaf()])])])))).toBe('(,A,,(()));\n');
  });

  it('quotes a label only when it would not read back otherwise', () => {
    const names = [
      'Homo_sapiens',
      'Homo sapiens',
      "O'Brien",
      'a(b',
      'a)b',
      'a[b',
      'a]b',
      'a:b',
      'a;b',
      'a,b',
      '"x"',
      'a"b',
      'tab\tbed',
      '95.2/100',
      'a=b|c*d',
    ];
    expect(formatNewick(tree(inner(names.map(name => leaf(name)))))).toBe(
      `(Homo_sapiens,'Homo sapiens','O''Brien','a(b','a)b','a[b','a]b','a:b','a;b','a,b','"x"',a"b,'tab\tbed',95.2/100,a=b|c*d);\n`,
    );
  });

  it('writes an empty name as no name', () => {
    expect(formatNewick(tree(inner([leaf(''), leaf('A')])))).toBe('(,A);\n');
  });

  it('writes empty quotes for a tree that is one unnamed leaf, so that it is still a tree', () => {
    expect(formatNewick(tree(leaf()))).toBe("'';\n");
    expect(formatNewick(tree(leaf('')))).toBe("'';\n");
    expect(formatNewick(tree({ comments: ['tip'], length: 1, children: [] }))).toBe("''[tip]:1;\n");
    expect(formatNewick({ rooted: true, comments: ['note'], root: leaf(undefined, 2) })).toBe("[&R][note] '':2;\n");
    // An unnamed root that has children needs nothing in its place.
    expect(formatNewick(tree(inner([leaf()])))).toBe('();\n');
  });

  it('writes lengths as the shortest text that reads back to the same number', () => {
    const lengths = [0, 1, -0.25, 0.1, 1e-7, 1.5e21, 123456.789, 5e-324];
    expect(formatNewick(tree(inner(lengths.map(length => leaf(undefined, length)))))).toBe(
      '(:0,:1,:-0.25,:0.1,:1e-7,:1.5e+21,:123456.789,:5e-324);\n',
    );
  });

  it('writes node comments before the colon and branch comments right after it', () => {
    const root: PhyloNode = {
      comments: ['&root'],
      children: [
        { name: 'A', comments: ['&height=2'], branchComments: ['&rate=3'], length: 0.5, children: [] },
        { name: 'B', branchComments: ['&length_mean=0.3', 'q'], length: 0.25, children: [] },
        { name: 'C', branchComments: ['&rate=3'], children: [] },
        { name: 'D', comments: ['a [nested] b', 'c'], children: [] },
      ],
    };
    expect(formatNewick(tree(root))).toBe(
      '(A[&height=2]:[&rate=3]0.5,B:[&length_mean=0.3][q]0.25,C:[&rate=3],D[a [nested] b][c])[&root];\n',
    );
  });

  it('writes the rooting marker and the comments of a tree, but not its name', () => {
    const root = inner([leaf('A'), leaf('B')], 'R');
    expect(formatNewick({ name: 'tree1', rooted: true, root })).toBe('[&R] (A,B)R;\n');
    expect(formatNewick({ rooted: false, comments: ['made by hand', 'second'], root })).toBe(
      '[&U][made by hand][second] (A,B)R;\n',
    );
    expect(formatNewick({ comments: ['note'], root })).toBe('[note] (A,B)R;\n');
  });

  it('writes a tree that is read-only and carries fields of its own, leaving it untouched', () => {
    // A tree as an immutable model keeps it: frozen through and through, each node with an id.
    const frozen = Object.freeze({
      rooted: true,
      comments: Object.freeze(['note']),
      root: Object.freeze({
        id: 0,
        comments: Object.freeze(['r']),
        children: Object.freeze([
          Object.freeze({
            id: 1,
            name: 'A',
            length: 1,
            branchComments: Object.freeze(['b']),
            children: Object.freeze([]),
          }),
          Object.freeze({ id: 2, name: 'B c', children: Object.freeze([]) }),
        ]),
      }),
    });
    expect(formatNewick(frozen)).toBe("[&R][note] (A:[b]1,'B c')[r];\n");
    expect(formatNewick([frozen, frozen])).toBe("[&R][note] (A:[b]1,'B c')[r];\n[&R][note] (A:[b]1,'B c')[r];\n");
  });

  it('refuses a length Newick has no way to write', () => {
    expect(() => formatNewick(tree(inner([leaf('A', NaN)])))).toThrow(
      new Error('Newick cannot express the branch length NaN.'),
    );
    expect(() => formatNewick(tree(inner([leaf('A', -Infinity)])))).toThrow(
      new Error('Newick cannot express the branch length -Infinity.'),
    );
  });

  it('refuses a comment that would break the text around it', () => {
    const withComment = (comment: string): PhyloTree => tree({ name: 'A', comments: [comment], children: [] });
    expect(() => formatNewick(withComment('a]b'))).toThrow(
      new Error('Newick cannot express a comment with unpaired brackets: a]b'),
    );
    expect(() => formatNewick(withComment('a[b'))).toThrow(
      new Error('Newick cannot express a comment with unpaired brackets: a[b'),
    );
    expect(() => formatNewick(withComment(']['))).toThrow(
      new Error('Newick cannot express a comment with unpaired brackets: ]['),
    );
    expect(() => formatNewick({ comments: ['x]'], root: leaf('A') })).toThrow(
      new Error('Newick cannot express a comment with unpaired brackets: x]'),
    );
  });
});

describe('Newick round trip', () => {
  it('gives back the same text for text already in the written form', () => {
    const texts = [
      '(,,(,));\n',
      '(A:0.1,B:0.2,(C:0.3,D:0.4)E:0.5)F;\n',
      "('Homo sapiens':0.1,'O''Brien':0.2,Pan_troglodytes:1e-7)95.2/100:0;\n",
      '[&R] ((A[&height=2]:[&rate=3]0.5,B:[&rate=3])[&posterior=0.98]:0.1,C)[&root];\n',
      '(A,B);\n(C,D)E;\nF;\n',
      '[&U][note] (A,B,C);\n',
      "'';\n",
      "''[tip]:1;\n",
      "[note] ''[tip];\n(A,B);\n",
    ];
    for (const text of texts) {
      expect(formatNewick(parseNewick(text))).toBe(text);
    }
  });

  it('brings text written another way to the written form without changing the tree', () => {
    const cases: [string, string][] = [
      ['( A : 0.10 ,\n "B c" : 2.0E-1 )\n', "(A:0.1,'B c':0.2);\n"],
      ['(A:0.5[&length_mean=0.4],B:NaN,C:)', '(A:[&length_mean=0.4]0.5,B,C);\n'],
      ['([c]A,[d](B,C));;', '(A[c],(B,C)[d]);\n'],
      ["(Homo sapiens,'plain');", "('Homo sapiens',plain);\n"],
    ];
    for (const [text, written] of cases) {
      const trees = parseNewick(text);
      expect(formatNewick(trees)).toBe(written);
      expect(parseNewick(written)).toEqual(trees);
    }
  });
});
