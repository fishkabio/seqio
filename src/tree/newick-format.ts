/**
 * Newick (`.nwk` / `.newick` / `.tre` / `.tree`) reader and writer.
 *
 * Lenient where a file can be read only one way: whitespace and line breaks anywhere, nested
 * comments, a missing final `;`, stray extra `;`, a label in double quotes, blanks inside an unquoted
 * label, a tree of one leaf, `NaN` in place of a length. NOT lenient about the shape of the tree:
 * parentheses that do not match, a file that ends inside a tree, a second label or `:` on a node.
 * There a guess would hand back a wrong tree with nothing to show for it, so the reader throws a
 * {@link TreeParseError}, which carries the trees read before the damage.
 *
 * Two deliberate departures from the letter of the format:
 * - an underscore in an unquoted label stays an underscore instead of becoming a blank — the tree
 *   builders (RAxML, IQ-TREE, FastTree) and ape treat it so, and a leaf has to match the alignment
 *   row it was built from;
 * - Rich Newick's extra `:support:probability` fields are not read.
 */

import { decodeText } from '../text';
import { ScanFailure, TreeScanner } from './newick-scan';
import { PhyloNodeView, PhyloTree, PhyloTreeView } from './types';

/** A tree file whose structure is damaged. */
export class TreeParseError extends Error {
  /** What is wrong, without the location. */
  readonly reason: string;
  /** Where reading stopped: a UTF-16 index into the text (after a leading BOM, if there was one). */
  readonly offset: number;
  /** One-based line of {@link offset}. */
  readonly line: number;
  /** One-based column of {@link offset}, in UTF-16 units. */
  readonly column: number;
  /**
   * Zero-based index, among the trees of the file, of the tree that was being read — or, when the
   * damage is in a NEXUS command between trees, of the tree that was due next.
   */
  readonly treeIndex: number;
  /** The trees read in full before the damaged one. */
  readonly completedTrees: PhyloTree[];

  constructor(reason: string, text: string, offset: number, completedTrees: PhyloTree[]) {
    const { line, column } = locate(text, offset);
    super(`${reason} (tree ${completedTrees.length + 1}, line ${line}, column ${column}).`);
    this.name = 'TreeParseError';
    this.reason = reason;
    this.offset = offset;
    this.line = line;
    this.column = column;
    this.treeIndex = completedTrees.length;
    this.completedTrees = completedTrees;
  }
}

/** Reads every tree of a Newick file. */
export function parseNewick(input: string | Uint8Array): PhyloTree[] {
  const text = decodeText(input);
  const scanner = new TreeScanner(text);
  const trees: PhyloTree[] = [];
  try {
    while (!scanner.atEnd) {
      const tree = scanner.readTree();
      if (tree) trees.push(tree);
    }
  } catch (error) {
    throw asTreeParseError(error, text, trees);
  }
  return trees;
}

/**
 * Writes trees as Newick, one per line. A label is quoted only when it has to be; a tree's name is
 * not written — in Newick it would read as the label of the root.
 *
 * Comments attached to a branch are written right after the `:`, before the length, wherever the
 * source had them. Throws on what Newick cannot express: a length that is not a finite number, and a
 * comment whose brackets do not pair up.
 */
export function formatNewick(trees: PhyloTreeView | readonly PhyloTreeView[]): string {
  const out: string[] = [];
  for (const tree of isTreeList(trees) ? trees : [trees]) {
    const start = out.length;
    if (tree.rooted !== undefined) out.push(tree.rooted ? '[&R]' : '[&U]');
    for (const comment of tree.comments ?? []) out.push(formatComment(comment));
    if (out.length > start) out.push(' ');
    // A lone unnamed leaf writes as nothing, and a bare ';' is not a tree: its comments would pass to
    // the tree, or the whole tree would be skipped as a stray semicolon. Empty quotes hold its place.
    const { root } = tree;
    if (root.children.length === 0 && !root.name) out.push("''");
    writeSubtree(root, out);
    out.push(';\n');
  }
  return out.join('');
}

/** Turns a scanner failure into the public error; anything else is passed through untouched. */
export function asTreeParseError(error: unknown, text: string, completedTrees: PhyloTree[]): unknown {
  return error instanceof ScanFailure ? new TreeParseError(error.reason, text, error.offset, completedTrees) : error;
}

function isTreeList(trees: PhyloTreeView | readonly PhyloTreeView[]): trees is readonly PhyloTreeView[] {
  return Array.isArray(trees);
}

/** Appends the subtree to `out`. Walks with its own stack, so a very deep tree is not a problem. */
function writeSubtree(root: PhyloNodeView, out: string[]): void {
  // The nodes on the path from the root to the one being written, each with the index of its next child.
  const path: PhyloNodeView[] = [];
  const nextChild: number[] = [];
  let node: PhyloNodeView | undefined = root;
  while (node !== undefined) {
    if (node.children.length > 0) {
      out.push('(');
      path.push(node);
      nextChild.push(1);
      node = node.children[0];
      continue;
    }
    writeNodeTail(node, out);
    // Climb until a node with an unwritten child is found, closing the finished ones on the way.
    node = undefined;
    while (path.length > 0) {
      const last = path.length - 1;
      const parent: PhyloNodeView = path[last];
      const index = nextChild[last];
      if (index < parent.children.length) {
        nextChild[last] = index + 1;
        out.push(',');
        node = parent.children[index];
        break;
      }
      out.push(')');
      writeNodeTail(parent, out);
      path.pop();
      nextChild.pop();
    }
  }
}

/** Appends what follows a leaf or a `)`: label, node comments, then `:` with branch comments and length. */
function writeNodeTail(node: PhyloNodeView, out: string[]): void {
  const { name, length, comments, branchComments } = node;
  if (name) out.push(formatLabel(name));
  for (const comment of comments ?? []) out.push(formatComment(comment));
  const hasBranchComments = branchComments !== undefined && branchComments.length > 0;
  if (length === undefined && !hasBranchComments) return;
  // The colon is written even with no length: it is what makes the comments belong to the branch.
  out.push(':');
  for (const comment of branchComments ?? []) out.push(formatComment(comment));
  if (length === undefined) return;
  if (!Number.isFinite(length)) throw new Error(`Newick cannot express the branch length ${length}.`);
  out.push(String(length));
}

/** Characters that end or split an unquoted label, plus a leading double quote, which would open one. */
const NEEDS_QUOTES = /[\x00-\x20\xa0()[\]':;,]|^"/;

function formatLabel(name: string): string {
  return NEEDS_QUOTES.test(name) ? `'${name.replace(/'/g, "''")}'` : name;
}

function formatComment(comment: string): string {
  let depth = 0;
  for (let i = 0; i < comment.length && depth >= 0; i++) {
    const char = comment[i];
    if (char === '[') depth++;
    else if (char === ']') depth--;
  }
  if (depth !== 0) throw new Error(`Newick cannot express a comment with unpaired brackets: ${comment}`);
  return `[${comment}]`;
}

/** Returns the one-based line and column of an offset. LF, CRLF and CR all end a line. */
function locate(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset; i++) {
    const code = text.charCodeAt(i);
    if (code !== 0x0a && code !== 0x0d) continue;
    if (code === 0x0d && text.charCodeAt(i + 1) === 0x0a && i + 1 < offset) i++;
    line++;
    lineStart = i + 1;
  }
  return { line, column: offset - lineStart + 1 };
}
