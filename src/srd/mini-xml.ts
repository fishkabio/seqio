/**
 * A small, self-contained XML reader — enough for machine-generated documents (the `.srd` header is
 * written by .NET's XmlSerializer), not a conforming parser.
 *
 * Handles: elements, attributes (either quote style), text, CDATA, comments, the XML declaration, a
 * DOCTYPE without an internal subset, self-closing tags, and the five predefined entities plus numeric
 * character references. Does NOT handle: DTD entity declarations, namespace resolution (a prefix stays
 * part of the name), or processing instructions inside content.
 *
 * Kept deliberately isolated so it can be swapped for a real library without touching the SRD reader.
 */

export interface XmlElement {
  /** Tag name, namespace prefix included (e.g. `xsi:nil` stays as written). */
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: readonly XmlElement[];
  /** Direct text content with entities decoded; whitespace-only runs between children are dropped. */
  readonly text: string;
}

/** Far more than the format has: its header is a handful of levels deep. */
const MAX_DEPTH = 200;

/** Named character references XML predefines — the only ones legal without a DTD. */
const ENTITIES = new Map<string, string>([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

/* Parse a document and return its root element. Throws on malformed input, with the offset. */
export function parseXml(source: string): XmlElement {
  return new XmlScanner(source).document();
}

/* Name of the root element, for telling a document by its first bytes; undefined when there is none to be seen. */
export function rootName(source: string): string | undefined {
  try {
    return new XmlScanner(source).rootName();
  } catch {
    return undefined;
  }
}

/* Find the first direct child with the given name. */
export function childElement(parent: XmlElement, name: string): XmlElement | undefined {
  return parent.children.find(c => c.name === name);
}

/* Text of the first direct child with the given name, or undefined when there is no such child. */
export function childText(parent: XmlElement, name: string): string | undefined {
  return childElement(parent, name)?.text;
}

class XmlScanner {
  private pos = 0;

  constructor(private readonly src: string) {}

  document(): XmlElement {
    this.skipMisc();
    const root = this.element();
    this.skipMisc();
    // A document has exactly one root: trailing content would otherwise be dropped in silence, which
    // matters when the parsed text is meant to be a faithful copy of the source.
    if (this.pos < this.src.length) this.fail('trailing content after the root element');
    return root;
  }

  rootName(): string {
    this.skipMisc();
    this.expect('<');
    return this.name();
  }

  /** Parse one element, assuming the cursor sits on its `<`. */
  private element(depth = 1): XmlElement {
    // Elements are read by recursion: a clear error is better than a stack that overflows.
    if (depth > MAX_DEPTH) this.fail(`elements nested deeper than ${MAX_DEPTH}`);
    this.expect('<');
    const name = this.name();
    const attributes = this.attributes();

    if (this.src.startsWith('/>', this.pos)) {
      this.pos += 2;
      return { name, attributes, children: [], text: '' };
    }
    this.expect('>');

    const children: XmlElement[] = [];
    let text = '';
    for (;;) {
      const next = this.src.indexOf('<', this.pos);
      if (next < 0) this.fail(`unclosed <${name}>`);
      text += decodeEntities(this.src.slice(this.pos, next));
      this.pos = next;

      if (this.src.startsWith('</', this.pos)) {
        this.pos += 2;
        const closing = this.name();
        if (closing !== name) this.fail(`</${closing}> closes <${name}>`);
        this.skipSpace();
        this.expect('>');
        // Layout whitespace around children isn't content; a leaf's own text is kept verbatim.
        return { name, attributes, children, text: children.length > 0 ? text.trim() : text };
      }
      if (this.src.startsWith('<![CDATA[', this.pos)) {
        text += this.cdata();
        continue;
      }
      if (this.src.startsWith('<!--', this.pos)) {
        this.skipUntil('-->');
        continue;
      }
      children.push(this.element(depth + 1));
    }
  }

  /** Skip the XML declaration, DOCTYPE, comments and whitespace between top-level constructs. */
  private skipMisc(): void {
    for (;;) {
      this.skipSpace();
      if (this.src.startsWith('<?', this.pos)) this.skipUntil('?>');
      else if (this.src.startsWith('<!--', this.pos)) this.skipUntil('-->');
      else if (this.src.startsWith('<!DOCTYPE', this.pos)) this.skipUntil('>');
      else return;
    }
  }

  private attributes(): ReadonlyMap<string, string> {
    const attributes = new Map<string, string>();
    for (;;) {
      this.skipSpace();
      const ch = this.src[this.pos];
      if (ch === undefined || ch === '>' || ch === '/') return attributes;

      const name = this.name();
      this.skipSpace();
      this.expect('=');
      this.skipSpace();
      const quote = this.src[this.pos];
      if (quote !== '"' && quote !== "'") this.fail(`attribute ${name} has no quoted value`);
      const end = this.src.indexOf(quote, this.pos + 1);
      if (end < 0) this.fail(`attribute ${name} has no closing quote`);
      attributes.set(name, decodeEntities(this.src.slice(this.pos + 1, end)));
      this.pos = end + 1;
    }
  }

  private name(): string {
    const start = this.pos;
    while (this.pos < this.src.length && !/[\s/>=]/.test(this.src[this.pos])) this.pos++;
    if (this.pos === start) this.fail('expected a name');
    return this.src.slice(start, this.pos);
  }

  private cdata(): string {
    const start = this.pos + '<![CDATA['.length;
    const end = this.src.indexOf(']]>', start);
    if (end < 0) this.fail('unterminated CDATA');
    this.pos = end + ']]>'.length;
    return this.src.slice(start, end);
  }

  private skipSpace(): void {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos])) this.pos++;
  }

  private skipUntil(marker: string): void {
    const end = this.src.indexOf(marker, this.pos);
    if (end < 0) this.fail(`unterminated ${marker}`);
    this.pos = end + marker.length;
  }

  private expect(token: string): void {
    if (!this.src.startsWith(token, this.pos)) this.fail(`expected "${token}"`);
    this.pos += token.length;
  }

  private fail(message: string): never {
    throw new Error(`XML at ${this.pos}: ${message}.`);
  }
}

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES.get(body) ?? whole;
  });
}
