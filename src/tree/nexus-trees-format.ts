/**
 * Reader of the trees in a NEXUS file (`.nex` / `.nexus` / `.tre` / `.trees`): every `TREE` and
 * `UTREE` command of every TREES block. The alignment of the same file is read by `parseNexus`.
 */

import { decodeText } from '../text';
import { asTreeParseError } from './newick-format';
import { isQuote, ScanFailure, TreeScanner } from './newick-scan';
import { PhyloTree } from './types';

const ASTERISK = 0x2a;
const COMMA = 0x2c;
const SEMICOLON = 0x3b;
const EQUALS = 0x3d;
const OPEN_BRACKET = 0x5b;

/** A leaf label that may be the one-based number of a taxon rather than its name. */
const TAXON_NUMBER = /^[1-9]\d*$/;

/** Blocks that may declare taxa: with TAXLABELS, with `DIMENSIONS NEWTAXA`, or — DATA — by being there. */
const TAXA_BLOCKS: ReadonlySet<string> = new Set(['taxa', 'data', 'characters', 'unaligned', 'distances']);

/**
 * Reads the trees of a NEXUS file. Each comes back with its name, and with its leaves named as the
 * file means them:
 * - a leaf label found in the TRANSLATE table of its block is replaced by the name it stands for;
 * - otherwise a label that is a number and not itself the name of a taxon is taken as the one-based
 *   position of a taxon in TAXLABELS.
 * Only leaves are renamed: the label `95` on an internal node is a support value, not taxon 95.
 *
 * A number is left as written whenever the taxon it means is not certain: it fits no taxon; the file
 * declares several different lists of taxa (which one a TREES block is linked to is not read); or
 * some taxa are declared only by the rows of a MATRIX — a DATA block, or any block with NEWTAXA, that
 * has no TAXLABELS of its own — whose order the lenient MATRIX reader does not vouch for. A wrong
 * name would attach the leaf to another sample's row, which is worse than a number nobody can match.
 *
 * Lenient about everything outside the TREES blocks; inside them a damaged tree, table or command
 * throws a `TreeParseError`, as `parseNewick` does.
 */
export function parseNexusTrees(input: string | Uint8Array): PhyloTree[] {
  const text = decodeText(input);
  const scanner = new TreeScanner(text);
  const trees: PhyloTree[] = [];
  // The TRANSLATE table in force for each tree, parallel to `trees`: a file may hold several blocks.
  const tables: ReadonlyMap<string, string>[] = [];
  const taxLabelLists: string[][] = [];
  // A block that declares taxa and gives no TAXLABELS: a set of taxa known only by its MATRIX.
  let hasUnlistedTaxa = false;
  let declaresNewTaxa = false;
  const closeBlock = (): void => {
    hasUnlistedTaxa ||= declaresNewTaxa;
    declaresNewTaxa = false;
  };
  let block = '';
  let table: ReadonlyMap<string, string> = new Map();
  let failure: unknown;
  try {
    for (;;) {
      skipBlank(scanner);
      if (scanner.atEnd) break;
      const word = scanner.readWord(true).toLowerCase();
      if (word === '') {
        // Punctuation with no command around it.
        scanner.pos++;
      } else if (word === '#nexus') {
        // The file header: the only word that no ';' follows.
      } else if (word === 'begin') {
        // The block changes only once its opening or closing command has been read to the ';': damage
        // in `BEGIN TREES` is not yet inside the block, damage in its `END` still is.
        skipBlank(scanner);
        const name = scanner.readWord(true).toLowerCase();
        scanner.skipCommand();
        closeBlock();
        block = name;
        table = new Map();
        // A DATA block is a CHARACTERS block with NEWTAXA implied.
        declaresNewTaxa = name === 'data';
      } else if (word === 'end' || word === 'endblock') {
        scanner.skipCommand();
        closeBlock();
        block = '';
      } else if (block === 'trees' && word === 'translate') {
        table = readTranslate(scanner);
      } else if (block === 'trees' && (word === 'tree' || word === 'utree')) {
        trees.push(readTreeCommand(scanner, word === 'utree'));
        tables.push(table);
      } else if (TAXA_BLOCKS.has(block) && word === 'taxlabels') {
        const labels = readLabels(scanner);
        if (labels.length > 0) {
          taxLabelLists.push(labels);
          declaresNewTaxa = false;
        }
      } else if (TAXA_BLOCKS.has(block) && word === 'dimensions') {
        if (readLabels(scanner).some(label => label.toLowerCase() === 'newtaxa')) declaresNewTaxa = true;
      } else {
        scanner.skipCommand();
      }
    }
  } catch (error) {
    // Damage outside a TREES block (a comment left open in a MATRIX, say) spoils no tree: stop there.
    if (!(error instanceof ScanFailure) || block === 'trees') failure = error;
    // What the unread rest of the file declares is unknown, so the taxa are no longer certain.
    hasUnlistedTaxa = true;
  }

  closeBlock();
  const names = hasUnlistedTaxa ? [] : certainTaxa(taxLabelLists);
  const taxa: Taxa = { names, nameSet: new Set(names) };
  for (const [index, tree] of trees.entries()) nameLeaves(tree, tables[index], taxa);
  if (failure !== undefined) throw asTreeParseError(failure, text, trees);
  return trees;
}

interface Taxa {
  readonly names: readonly string[];
  readonly nameSet: ReadonlySet<string>;
}

/** Returns the taxa of the file in their numbered order, or none when the file gives several different orders. */
function certainTaxa(taxLabelLists: string[][]): readonly string[] {
  const [first, ...others] = taxLabelLists;
  if (first === undefined) return [];
  const same = others.every(
    list => list.length === first.length && list.every((label, index) => label === first[index]),
  );
  return same ? first : [];
}

/** Skips whitespace and comments. */
function skipBlank(scanner: TreeScanner): void {
  for (;;) {
    scanner.skipSpace();
    if (scanner.peek() !== OPEN_BRACKET) return;
    scanner.readComment();
  }
}

/**
 * Reads the rest of a `TREE [*] name [comments] = tree;` command. The comments before the `=` — BEAST
 * puts the state of the chain there — join the comments of the tree.
 */
function readTreeCommand(scanner: TreeScanner, unrooted: boolean): PhyloTree {
  const nameParts: string[] = [];
  const comments: string[] = [];
  for (;;) {
    scanner.skipSpace();
    const at = scanner.pos;
    const code = scanner.peek();
    if (code === EQUALS) {
      scanner.pos++;
      break;
    }
    if (scanner.atEnd || code === SEMICOLON) throw new ScanFailure("A TREE command has no '='", at, scanner.atEnd);
    if (code === OPEN_BRACKET) {
      comments.push(scanner.readComment());
    } else if (code === ASTERISK || code === COMMA) {
      // The asterisk marks the default tree of the block.
      scanner.pos++;
    } else {
      nameParts.push(isQuote(code) ? scanner.readQuoted() : scanner.readWord(true));
    }
  }
  const bodyStart = scanner.pos;
  const tree = scanner.readTree();
  // The command promised a tree: an empty one is damage, not something to skip.
  if (!tree) throw new ScanFailure('A TREE command has no tree', bodyStart, scanner.atEnd);
  const name = nameParts.join(' ');
  if (name.length > 0) tree.name = name;
  if (unrooted && tree.rooted === undefined) tree.rooted = false;
  if (comments.length > 0) tree.comments = [...comments, ...(tree.comments ?? [])];
  return tree;
}

/**
 * Reads the rest of a `TRANSLATE token name, token name, ...;` command. Strict about each pair being
 * exactly a token and a name: a table with its `;` missing would otherwise swallow the TREE commands
 * after it as one long name, and a token given two names would rename leaves by guess.
 */
function readTranslate(scanner: TreeScanner): Map<string, string> {
  const table = new Map<string, string>();
  let pair: string[] = [];
  let pairStart = 0;
  const closePair = (): void => {
    // A trailing comma leaves an empty pair behind, which is harmless.
    if (pair.length === 0) return;
    const [token, name] = pair;
    if (pair.length !== 2) {
      const problem =
        pair.length === 1 ? `gives no name to ${token}` : `has more than a token and a name: ${pair.join(' ')}`;
      throw new ScanFailure(`TRANSLATE ${problem}`, pairStart, false);
    }
    const known = table.get(token);
    if (known !== undefined && known !== name) {
      throw new ScanFailure(`TRANSLATE gives ${token} two names: ${known} and ${name}`, pairStart, false);
    }
    table.set(token, name);
    pair = [];
  };
  for (;;) {
    skipBlank(scanner);
    const code = scanner.peek();
    if (scanner.atEnd) throw new ScanFailure('A TRANSLATE command is not closed', scanner.pos, true);
    if (code === SEMICOLON || code === COMMA) {
      closePair();
      scanner.pos++;
      if (code === SEMICOLON) return table;
    } else {
      if (pair.length === 0) pairStart = scanner.pos;
      pair.push(isQuote(code) ? scanner.readQuoted() : scanner.readWord(false));
    }
  }
}

/** Reads the words of the rest of a command, such as `TAXLABELS name name ...;`. */
function readLabels(scanner: TreeScanner): string[] {
  const labels: string[] = [];
  for (;;) {
    skipBlank(scanner);
    const code = scanner.peek();
    // A list the file ends in may be cut short, its last word included: it is not a list to rely on.
    if (scanner.atEnd) throw new ScanFailure('A command is not closed', scanner.pos, true);
    if (code === SEMICOLON) {
      scanner.pos++;
      return labels;
    }
    if (code === COMMA) scanner.pos++;
    else labels.push(isQuote(code) ? scanner.readQuoted() : scanner.readWord(false));
  }
}

/** Replaces the leaf labels that stand for a taxon with its name. */
function nameLeaves(tree: PhyloTree, table: ReadonlyMap<string, string>, taxa: Taxa): void {
  const pending = [tree.root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (node.children.length > 0) {
      for (const child of node.children) pending.push(child);
      continue;
    }
    const { name } = node;
    if (name === undefined) continue;
    const translated = table.get(name);
    if (translated !== undefined) {
      node.name = translated;
    } else if (TAXON_NUMBER.test(name)) {
      const { names, nameSet } = taxa;
      const position = Number(name);
      if (!nameSet.has(name) && position <= names.length) node.name = names[position - 1];
    }
  }
}
