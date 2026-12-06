/**
 * The Newick scanner shared by the Newick reader, the NEXUS TREES reader and format detection.
 * Internal: not re-exported from the package.
 */

import { PhyloNode, PhyloTree } from './types';

const DOUBLE_QUOTE = 0x22;
const SINGLE_QUOTE = 0x27;
const OPEN_PAREN = 0x28;
const CLOSE_PAREN = 0x29;
const COMMA = 0x2c;
const COLON = 0x3a;
const SEMICOLON = 0x3b;
const EQUALS = 0x3d;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;

/** A `[&R]` / `[&U]` comment: the tree is rooted / unrooted. */
const ROOTING_MARKER = /^\s*&([RU])\s*$/i;

const BRANCH_LENGTH = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** What ape writes for a branch with no length. */
const NO_BRANCH_LENGTH = /^(nan|na)$/i;

/** Text that more characters could still turn into a branch length (or into `NaN`). */
const BRANCH_LENGTH_START = /^([+-]?((\d+\.?\d*|\.\d+)([eE][+-]?\d*)?|\.)?|n)$/i;

const WHITESPACE_RUN = /[\x00-\x20\xa0]+/g;

/** What has been read of the node being described; later phases allow less. */
const enum Phase {
  /** Nothing yet. */
  Fresh,
  /** Its children: the node closed with `)`. */
  Closed,
  /** Its label. */
  Labeled,
  /** The `:` — the length may follow. */
  Colon,
  /** The length. */
  Length,
}

/** Why and where reading a tree stopped. */
export class ScanFailure extends Error {
  constructor(
    readonly reason: string,
    /** Index into the scanned text. */
    readonly offset: number,
    /** True when the text simply ran out: more text could have made it valid. */
    readonly atEnd: boolean,
  ) {
    super(reason);
  }
}

export function isSpace(code: number): boolean {
  return code <= 0x20 || code === 0xa0;
}

export function isQuote(code: number): boolean {
  return code === SINGLE_QUOTE || code === DOUBLE_QUOTE;
}

export class TreeScanner {
  /** Commas that separated siblings, over all trees read so far. */
  commas = 0;

  /** Whether the last {@link readTree} stopped at a `;` rather than at the end of the text. */
  terminated = false;

  constructor(
    readonly text: string,
    public pos = 0,
  ) {}

  get atEnd(): boolean {
    return this.pos >= this.text.length;
  }

  /** Returns the code of the next character, or NaN at the end of the text. */
  peek(): number {
    return this.text.charCodeAt(this.pos);
  }

  skipSpace(): void {
    const { text } = this;
    let { pos } = this;
    while (pos < text.length && isSpace(text.charCodeAt(pos))) pos++;
    this.pos = pos;
  }

  /** Reads the comment that starts here and returns its text without the outer brackets. Comments nest. */
  readComment(): string {
    const { text, pos: start } = this;
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === OPEN_BRACKET) {
        depth++;
      } else if (code === CLOSE_BRACKET && --depth === 0) {
        this.pos = i + 1;
        return text.slice(start + 1, i);
      }
    }
    throw new ScanFailure('A comment is not closed', start, true);
  }

  /** Reads the quoted label that starts here. A doubled quote inside stands for one quote character. */
  readQuoted(): string {
    const { text, pos: start } = this;
    const quote = text.charCodeAt(start);
    let label = '';
    let from = start + 1;
    for (let i = from; i < text.length; i++) {
      if (text.charCodeAt(i) !== quote) continue;
      label += text.slice(from, i);
      if (text.charCodeAt(i + 1) !== quote) {
        this.pos = i + 1;
        return label;
      }
      label += text[i];
      i++;
      from = i + 1;
    }
    throw new ScanFailure('A quoted label is not closed', start, true);
  }

  /**
   * Reads a NEXUS word: everything up to whitespace, `;`, `,`, `[` and, when asked, `=`. Returns ''
   * when one of those is the next character.
   */
  readWord(stopAtEquals: boolean): string {
    const { text, pos: start } = this;
    let i = start;
    for (; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (isSpace(code) || code === SEMICOLON || code === COMMA || code === OPEN_BRACKET) break;
      if (stopAtEquals && code === EQUALS) break;
    }
    this.pos = i;
    return text.slice(start, i);
  }

  /**
   * Moves past the `;` that ends the current NEXUS command, ignoring those inside comments and quoted
   * tokens. A quote opens a token only at its start: the apostrophe of `O'Brien` is an ordinary one.
   */
  skipCommand(): void {
    const { text } = this;
    let tokenStart = true;
    while (this.pos < text.length) {
      const code = text.charCodeAt(this.pos);
      if (code === SEMICOLON) {
        this.pos++;
        return;
      }
      if (code === OPEN_BRACKET) {
        // A comment does not end a token nor start one: what follows `=[note]` is still a token start.
        this.readComment();
      } else if (tokenStart && isQuote(code)) {
        this.readQuoted();
        tokenStart = false;
      } else {
        tokenStart = isSpace(code) || code === COMMA || code === EQUALS || code === OPEN_PAREN;
        this.pos++;
      }
    }
  }

  /**
   * Reads one tree, up to and including its `;`. A tree that reaches the end of the text with all its
   * parentheses closed is accepted without the `;`.
   * @returns The tree, or undefined when there was only a stray `;` or nothing left to read.
   */
  readTree(): PhyloTree | undefined {
    const { text } = this;
    const treeComments: string[] = [];
    let rooted: boolean | undefined;
    for (;;) {
      this.skipSpace();
      if (this.peek() !== OPEN_BRACKET) break;
      const comment = this.readComment();
      const marker = ROOTING_MARKER.exec(comment);
      if (marker) rooted = marker[1].toUpperCase() === 'R';
      else treeComments.push(comment);
    }
    this.terminated = false;
    if (this.atEnd) return undefined;
    if (this.peek() === SEMICOLON) {
      this.pos++;
      this.terminated = true;
      return undefined;
    }

    const root: PhyloNode = { children: [] };
    // Ancestors of `node` — the nodes whose ')' has not been met yet.
    const open: PhyloNode[] = [];
    let node = root;
    let phase = Phase.Fresh;
    // Where the unquoted label of `node` may go on: the position right after it, or right after a
    // comment that itself began there. Anything else — a blank, a quoted label — puts an end to it.
    let labelBlanks = false;
    let labelResume = -1;
    for (;;) {
      this.skipSpace();
      const at = this.pos;
      if (at >= text.length) {
        if (open.length > 0) {
          throw new ScanFailure(`The text ends inside a tree: ${open.length} '(' not closed`, at, true);
        }
        break;
      }
      const code = text.charCodeAt(at);
      if (code === OPEN_PAREN) {
        if (phase !== Phase.Fresh)
          throw new ScanFailure("Unexpected '(': a ',' or ';' is missing before it", at, false);
        const child: PhyloNode = { children: [] };
        node.children.push(child);
        open.push(node);
        node = child;
        this.pos = at + 1;
      } else if (code === COMMA) {
        const parent = open[open.length - 1];
        if (parent === undefined) throw new ScanFailure("Unexpected ',' outside parentheses", at, false);
        node = { children: [] };
        parent.children.push(node);
        phase = Phase.Fresh;
        this.commas++;
        this.pos = at + 1;
      } else if (code === CLOSE_PAREN) {
        const parent = open.pop();
        if (parent === undefined) throw new ScanFailure("Unexpected ')': no '(' is open", at, false);
        node = parent;
        phase = Phase.Closed;
        this.pos = at + 1;
      } else if (code === SEMICOLON) {
        if (open.length > 0) {
          throw new ScanFailure(`Unexpected ';' inside a tree: ${open.length} '(' not closed`, at, false);
        }
        this.pos = at + 1;
        this.terminated = true;
        break;
      } else if (code === OPEN_BRACKET) {
        const insideLabel = phase === Phase.Labeled && at === labelResume;
        const comment = this.readComment();
        if (phase >= Phase.Colon) (node.branchComments ??= []).push(comment);
        else (node.comments ??= []).push(comment);
        labelResume = insideLabel ? this.pos : -1;
      } else if (code === COLON) {
        if (phase >= Phase.Colon) throw new ScanFailure("Unexpected ':': the node already has one", at, false);
        phase = Phase.Colon;
        this.pos = at + 1;
      } else if (phase === Phase.Colon) {
        const length = this.readBranchLength();
        if (length !== undefined) node.length = length;
        phase = Phase.Length;
      } else if (phase === Phase.Length) {
        throw new ScanFailure('Unexpected text after a branch length', at, false);
      } else if (phase === Phase.Labeled) {
        // `Genus_species[9606].1` — a comment in the middle of an unquoted label, touching it on both
        // sides, as Rfam writes a taxon id. The label goes on after it: read any other way the file
        // has no tree in it at all. With a blank anywhere between the two pieces — before the
        // comment, after it, or between two comments — they are two labels, which is damage.
        if (at !== labelResume || isQuote(code)) {
          throw new ScanFailure('Unexpected text after a label: a node has one label', at, false);
        }
        node.name = (node.name ?? '') + this.readUnquotedLabel(labelBlanks);
        labelResume = this.resumeOfLabel();
      } else {
        // A bare label is a whole tree of one leaf. Blanks are not allowed in that one: otherwise any
        // text with no punctuation in it — a file of another format — would read as such a tree.
        labelBlanks = open.length > 0 || phase === Phase.Closed;
        const quoted = isQuote(code);
        const name = quoted ? this.readQuoted() : this.readUnquotedLabel(labelBlanks);
        if (name.length > 0) node.name = name;
        labelResume = quoted ? -1 : this.resumeOfLabel();
        phase = Phase.Labeled;
      }
    }

    const tree: PhyloTree = { root };
    if (rooted !== undefined) tree.rooted = rooted;
    if (treeComments.length > 0) tree.comments = treeComments;
    return tree;
  }

  /**
   * Returns the position an unquoted label just read may go on from — the current one — or -1 when
   * a blank followed the label: what comes after a blank is not part of it.
   */
  private resumeOfLabel(): number {
    return this.pos > 0 && !isSpace(this.text.charCodeAt(this.pos - 1)) ? this.pos : -1;
  }

  /**
   * Reads a label written without quotes: everything up to the next structural character. Whitespace
   * inside it is kept as one blank — some tools write `Homo sapiens` unquoted — and a quote that is
   * not the first character is an ordinary one. A `]` is not: with no `[` before it, it is what is
   * left of a damaged comment.
   */
  private readUnquotedLabel(allowBlanks: boolean): string {
    const { text, pos: start } = this;
    let end = start;
    let hasSpace = false;
    let i = start;
    for (; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (
        code === OPEN_PAREN ||
        code === CLOSE_PAREN ||
        code === COMMA ||
        code === COLON ||
        code === SEMICOLON ||
        code === OPEN_BRACKET
      ) {
        break;
      }
      if (code === CLOSE_BRACKET) throw new ScanFailure("Unexpected ']': no comment is open", i, false);
      if (isSpace(code)) {
        if (!allowBlanks) break;
        hasSpace = true;
      } else {
        end = i + 1;
      }
    }
    this.pos = i;
    const label = text.slice(start, end);
    // `hasSpace` is also set by trailing whitespace, which the slice has already dropped.
    return hasSpace ? label.replace(WHITESPACE_RUN, ' ') : label;
  }

  /** Reads the number after a `:`. Returns undefined for the `NaN` / `NA` that stand for "no length". */
  private readBranchLength(): number | undefined {
    const { text, pos: start } = this;
    let i = start;
    for (; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (
        isSpace(code) ||
        code === OPEN_PAREN ||
        code === CLOSE_PAREN ||
        code === COMMA ||
        code === COLON ||
        code === SEMICOLON ||
        code === OPEN_BRACKET
      ) {
        break;
      }
    }
    this.pos = i;
    const token = text.slice(start, i);
    if (BRANCH_LENGTH.test(token)) {
      // Adding zero turns -0 into 0: the writer cannot tell them apart, so neither should the reader.
      const length = Number(token) + 0;
      // 1e999 matches the grammar and reads as Infinity, and no further text brings it back. A long
      // run of digits may still be: by a negative exponent, or by more digits of the one it has.
      if (!Number.isFinite(length)) {
        const atEnd = i >= text.length && !/e\+?\d/i.test(token);
        throw new ScanFailure(`Branch length ${token} is out of range`, start, atEnd);
      }
      return length;
    }
    if (NO_BRANCH_LENGTH.test(token)) return undefined;
    // A token cut by the end of the text may be the beginning of a valid one — but only if it is one.
    const atEnd = i >= text.length && BRANCH_LENGTH_START.test(token);
    throw new ScanFailure(`Branch length is not a number: ${token}`, start, atEnd);
  }
}

/**
 * Tells whether a text reads as the beginning of a Newick file. Stricter than the reader on purpose,
 * so that prose such as "(c) Copyright" is not taken for a tree: the first tree must open with `(`,
 * hold a comma between siblings and — when the whole file is in hand — end with `;`.
 * @param complete False when the text is only the head of a longer file: running out of text is then
 *   not held against it.
 */
export function looksLikeNewick(text: string, complete: boolean): boolean {
  const scanner = new TreeScanner(text);
  try {
    // A copy of the leading-comment loop of readTree: the tree itself must start with '('.
    for (;;) {
      scanner.skipSpace();
      if (scanner.peek() !== OPEN_BRACKET) break;
      scanner.readComment();
    }
    if (scanner.peek() !== OPEN_PAREN) return false;
    scanner.readTree();
  } catch (error) {
    if (!(error instanceof ScanFailure)) throw error;
    return !complete && error.atEnd && scanner.commas > 0;
  }
  return scanner.commas > 0 && (scanner.terminated || !complete);
}
