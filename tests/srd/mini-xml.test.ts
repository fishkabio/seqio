import { childElement, childText, parseXml } from '../../src/srd/mini-xml';

describe('parseXml', () => {
  it('reads an element with text', () => {
    const root = parseXml('<TimeStep>250</TimeStep>');
    expect(root.name).toBe('TimeStep');
    expect(root.text).toBe('250');
    expect(root.children).toEqual([]);
  });

  it('skips the XML declaration, comments and a DOCTYPE', () => {
    const root = parseXml('<?xml version="1.0" encoding="utf-8"?>\r\n<!-- note --><!DOCTYPE a><a>x</a><!-- tail -->');
    expect(root.name).toBe('a');
    expect(root.text).toBe('x');
  });

  it('reads attributes in either quote style and keeps namespace prefixes in names', () => {
    const root = parseXml(`<Point C0="1" I='57.79' xsi:nil="true" />`);
    expect(root.name).toBe('Point');
    expect(root.attributes.get('C0')).toBe('1');
    expect(root.attributes.get('I')).toBe('57.79');
    expect(root.attributes.get('xsi:nil')).toBe('true');
    expect(root.children).toEqual([]);
    expect(root.text).toBe('');
  });

  it('tolerates whitespace around attribute equals signs and before the tag end', () => {
    const root = parseXml('<a  x = "1"\n\ty="2"   >t</a  >');
    expect(root.attributes.get('x')).toBe('1');
    expect(root.attributes.get('y')).toBe('2');
    expect(root.text).toBe('t');
  });

  it('nests children and drops layout whitespace around them', () => {
    const root = parseXml('<DyeNames>\r\n  <string>dR110</string>\r\n  <string>dROX</string>\r\n</DyeNames>');
    expect(root.children.map(c => c.text)).toEqual(['dR110', 'dROX']);
    expect(root.text).toBe('');
  });

  it('keeps a leaf value verbatim, including surrounding spaces', () => {
    expect(parseXml('<GelType> POP6  </GelType>').text).toBe(' POP6  ');
  });

  it('handles self-closing and empty elements', () => {
    const root = parseXml('<Parameters><Comment /><Sizes></Sizes></Parameters>');
    expect(root.children.map(c => c.name)).toEqual(['Comment', 'Sizes']);
    expect(root.children.every(c => c.text === '')).toBe(true);
  });

  it('decodes predefined and numeric entities in text and attributes', () => {
    const root = parseXml('<a t="x &amp; y &#65; &#x42;">1 &lt; 2 &gt; 0 &quot;q&quot; &apos;a&apos;</a>');
    expect(root.attributes.get('t')).toBe('x & y A B');
    expect(root.text).toBe(`1 < 2 > 0 "q" 'a'`);
  });

  it('leaves a number that is no character as written', () => {
    expect(parseXml('<a>&#99999999;&#0;&#x10FFFF;</a>').text).toBe('&#99999999;&#0;\u{10FFFF}');
  });

  it('refuses elements nested without end instead of running out of stack', () => {
    const nested = (n: number): string => '<a>'.repeat(n) + '</a>'.repeat(n);
    expect(parseXml(nested(200)).name).toBe('a');
    expect(() => parseXml(nested(100_000))).toThrow(/^XML at \d+: elements nested deeper/);
  });

  it('leaves an unknown entity as written', () => {
    expect(parseXml('<a>&nbsp;</a>').text).toBe('&nbsp;');
  });

  it('reads CDATA and comments inside content', () => {
    expect(parseXml('<a>x<![CDATA[ <raw> & ]]><!-- c -->y</a>').text).toBe('x <raw> & y');
  });

  it('handles a nested element sharing its parent name', () => {
    const root = parseXml('<Data><Point><Data><int>7</int></Data></Point></Data>');
    const point = childElement(root, 'Point');
    expect(point).toBeDefined();
    expect(childText(childElement(point ?? root, 'Data') ?? root, 'int')).toBe('7');
  });

  it('finds children by name and reports a missing one as undefined', () => {
    const root = parseXml('<a><b>1</b><c>2</c></a>');
    expect(childText(root, 'c')).toBe('2');
    expect(childText(root, 'z')).toBeUndefined();
    expect(childElement(root, 'z')).toBeUndefined();
  });

  it('keeps the first of repeated children for lookups, but exposes all of them', () => {
    const root = parseXml('<a><b>1</b><b>2</b></a>');
    expect(childText(root, 'b')).toBe('1');
    expect(root.children).toHaveLength(2);
  });

  describe('rejects malformed input', () => {
    it.each([
      ['unclosed element', '<a>text'],
      ['mismatched closing tag', '<a><b></a></b>'],
      ['unquoted attribute value', '<a x=1></a>'],
      ['unterminated attribute value', '<a x="1></a>'],
      ['unterminated CDATA', '<a><![CDATA[x</a>'],
      ['unterminated comment', '<a><!-- x</a>'],
      ['missing name', '<>x</>'],
      ['a second root element', '<a/><b/>'],
      ['content after the root', '<a/>tail'],
    ])('%s', (_case, source) => {
      expect(() => parseXml(source)).toThrow(/^XML at \d+:/);
    });
  });
});
