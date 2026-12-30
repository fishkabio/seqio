/**
 * Reader for `.srd` — the raw-data format of the Nanofor-05 capillary sequencer (Sintol / IAI RAS).
 *
 * An `.srd` file is a UTF-8 XML document rooted at `<RawDocument>`: a header of ~109 run/calibration
 * fields, then a `<Data>` block with one `<Point>` per scan carrying four raw dye intensities plus
 * per-scan instrument telemetry (voltage, current, temperatures).
 *
 * The two halves are read differently on purpose: the header (~60 KB) goes through the XML reader, while
 * the `<Data>` block is scanned by index — it is a flat run of ~80 000 numbers whose shape never varies,
 * and building a node tree for it would cost hundreds of megabytes on a 5 MB file.
 *
 * This module only READS — it decodes the document and interprets nothing. Turning the raw channels into
 * a chromatogram (background, spectral separation, scaling) is a separate layer.
 */

import { XmlElement, childElement, parseXml, rootName } from './mini-xml';

/**
 * Per-scan instrument telemetry, one entry per scan, in file order.
 *
 * A series is absent when the corresponding `<Point>` attribute isn't in the file at all — better an
 * absent series than an array of zeros pretending to be readings. Every scan must agree on which
 * attributes it carries; a file that drops one halfway through is rejected.
 */
export interface SrdTelemetry {
  /** `C0` attribute — capillary index. */
  readonly c0?: Int32Array;
  /** `Img` attribute — camera image index. */
  readonly img?: Int32Array;
  /** `t` attribute — oven temperature, °C. */
  readonly temperature?: Float32Array;
  /** `U` attribute — electrophoresis voltage, V (integral in every file seen). */
  readonly voltage?: Int32Array;
  /** `I` attribute — current, µA. */
  readonly current?: Float32Array;
  /** `T1` attribute — first thermostat probe, °C. */
  readonly temperature1?: Float32Array;
  /** `T2` attribute — second thermostat probe, °C. */
  readonly temperature2?: Float32Array;
}

/** `<Point>` attribute name → the telemetry series it feeds, and whether that series is integral. */
const TELEMETRY_ATTRS: ReadonlyArray<{ attr: string; key: keyof SrdTelemetry; integral: boolean }> = [
  { attr: 'C0', key: 'c0', integral: true },
  { attr: 'Img', key: 'img', integral: true },
  { attr: 't', key: 'temperature', integral: false },
  { attr: 'U', key: 'voltage', integral: true },
  { attr: 'I', key: 'current', integral: false },
  { attr: 'T1', key: 'temperature1', integral: false },
  { attr: 'T2', key: 'temperature2', integral: false },
];

export interface SrdDocument {
  /**
   * The source XML with the whole `<Data>…</Data>` block replaced by a self-closing `<Data />`, verbatim
   * otherwise (line endings, field order, encoding). Everything the header carries — including fields
   * this reader doesn't name — survives here, so nothing is lost by not modelling it.
   */
  readonly header: string;
  /** The parsed header tree, for consumers that need structures this interface doesn't name. */
  readonly root: XmlElement;
  /**
   * Scalar leaf fields of the header by name, first occurrence wins. Includes fields nested in
   * `<Parameters>`/`<ExperimentParams>` — their names don't collide with the top level.
   */
  readonly fields: ReadonlyMap<string, string>;
  /** `<DyeNames>` entries, in channel order (e.g. dR110, dR6G, dTAMRA, dROX). */
  readonly dyeNames: readonly string[];
  /** Number of `<Point>` elements. */
  readonly scanCount: number;
  /** Four raw dye channels, `scanCount` values each, exactly as stored (no scaling, no baseline). */
  readonly channels: readonly Int32Array[];
  readonly telemetry: SrdTelemetry;
}

/** Number of dye channels a `<Point>` carries — the format is fixed at four. */
const CHANNELS = 4;

/** Bytes of the head of the file that {@link isSrd} sniffs for the root element. */
const SNIFF_BYTES = 512;

/** Leaf tags naming a value type rather than a field — skipped when collecting scalar fields. */
const VALUE_TAGS = new Set(['double', 'string', 'int', 'short', 'bool', 'boolean', 'Data']);

/**
 * Attribute of the empty `<Data>` that stands for the scans in {@link SrdDocument.root}. The scans are found in the text,
 * where a commented-out block looks like any other: only if this comes back from the parser were they the real ones.
 */
const CUT_OUT = 'scans-cut-out';

/* Report whether these bytes look like an `.srd` document (sniffs content, ignores the file name). */
export function isSrd(bytes: Uint8Array): boolean {
  return rootName(new TextDecoder('utf-8').decode(bytes.subarray(0, SNIFF_BYTES))) === 'RawDocument';
}

/* Parse an `.srd` document. Throws when the file isn't one, or its `<Data>` block is malformed. */
export function parseSrd(bytes: Uint8Array): SrdDocument {
  // Strict decoding: the header is handed on as a verbatim copy, and the lenient decoder would quietly
  // replace broken bytes with U+FFFD, making a damaged file look intact.
  // `ignoreBOM` keeps a leading U+FEFF in the string rather than stripping it, so the header stays a
  // literal copy of the file for a document that carries one.
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error('Not an SRD file: the bytes are not valid UTF-8.');
  }
  if (!xml.includes('<RawDocument')) throw new Error('Not an SRD file: no <RawDocument> element.');

  const { start, end } = dataBlockRange(xml);
  const [before, after] = [xml.slice(0, start), xml.slice(end)];
  const root = parseXml(`${before}<Data ${CUT_OUT}="" />${after}`);
  if (root.name !== 'RawDocument') throw new Error(`Not an SRD file: root element is <${root.name}>.`);
  const blocks = root.children.filter(({ name }) => name === 'Data');
  if (!blocks.some(({ attributes }) => attributes.has(CUT_OUT)) || blocks.some(block => childElement(block, 'Point'))) {
    throw new Error('SRD scans are not in the <Data> block of the document.');
  }

  return {
    header: `${before}<Data />${after}`,
    root,
    fields: collectFields(root),
    dyeNames: childElement(root, 'DyeNames')?.children.map(c => c.text) ?? [],
    ...parseScans(xml, start, end),
  };
}

/**
 * Locate the outer `<Data>` block — the one holding the `<Point>` elements.
 *
 * Every `<Point>` nests its own `<Data>`, so the boundaries are found structurally rather than by
 * first/last matching: the opening tag must sit immediately before the first `<Point>` (whitespace
 * aside), and the closing one immediately after the last `</Point>`. A document carrying a second,
 * unrelated `<Data>` element therefore can't drag the block's end past where the scans really stop.
 */
function dataBlockRange(xml: string): { start: number; end: number } {
  const firstPoint = indexOfPoint(xml, 0);
  if (firstPoint < 0) throw new Error('SRD has no <Point> elements.');
  const start = xml.lastIndexOf('<Data>', firstPoint);
  if (start < 0 || xml.slice(start + '<Data>'.length, firstPoint).trim() !== '') {
    throw new Error('SRD <Point> elements are not directly inside a <Data> block.');
  }

  let cursor = firstPoint;
  for (;;) {
    const closing = xml.indexOf('</Point>', cursor);
    if (closing < 0) throw new Error('SRD <Data> block has an unclosed <Point>.');
    cursor = closing + '</Point>'.length;
    while (cursor < xml.length && /\s/.test(xml[cursor])) cursor++;
    if (indexOfPoint(xml, cursor) === cursor) continue;
    if (!xml.startsWith('</Data>', cursor)) {
      throw new Error('SRD <Data> block does not close right after its last <Point>.');
    }
    return { start, end: cursor + '</Data>'.length };
  }
}

/**
 * Index of the next `<Point` whose element name really is "Point", or -1. Matching the prefix alone
 * would accept `<PointBogus>` — and since the block is cut out before the header reaches the XML
 * reader, nothing downstream would ever notice the mismatched name.
 */
function indexOfPoint(xml: string, from: number): number {
  for (let i = xml.indexOf('<Point', from); i >= 0; i = xml.indexOf('<Point', i + 1)) {
    const after = xml[i + '<Point'.length];
    if (after === '>' || after === '/' || (after !== undefined && /\s/.test(after))) return i;
  }
  return -1;
}

/** Scan-indexed arrays parsed out of the `<Data>` block. */
type SrdScans = Pick<SrdDocument, 'scanCount' | 'channels' | 'telemetry'>;

/**
 * Read every `<Point>` in one forward pass, requiring the exact canonical shape the instrument writes:
 *
 *     <Point …attrs…> <Data> <int>n</int> ×4 </Data> </Point>
 *
 * with nothing but whitespace between the tokens. Insisting on the literal form is what makes the fast
 * index scan safe: a comment or CDATA section holding `<int>` — which a "find the next `<int>`" search
 * would happily read as channel data — is rejected here rather than silently parsed, as is a point
 * whose values hide inside some other wrapper element.
 */
function parseScans(xml: string, start: number, end: number): SrdScans {
  const count = countPoints(xml, start, end);
  const channels = Array.from({ length: CHANNELS }, () => new Int32Array(count));
  const series = new Map<keyof SrdTelemetry, Int32Array | Float32Array>();

  let cursor = start;
  for (let scan = 0; scan < count; scan++) {
    const open = indexOfPoint(xml, cursor);
    const openEnd = xml.indexOf('>', open);
    if (open < 0 || openEnd < 0) throw new Error(`SRD scan ${scan}: unterminated <Point>.`);
    readAttributes(xml.slice(open + '<Point'.length, openEnd), scan, count, series);

    cursor = expect(xml, openEnd + 1, '<Data>', scan);
    for (let ch = 0; ch < CHANNELS; ch++) {
      cursor = expect(xml, cursor, '<int>', scan);
      const valueEnd = xml.indexOf('</int>', cursor);
      if (valueEnd < 0) throw new Error(`SRD scan ${scan}: unterminated <int>.`);
      channels[ch][scan] = channelValue(xml.slice(cursor, valueEnd), scan, ch);
      cursor = valueEnd + '</int>'.length;
    }
    cursor = expect(xml, cursor, '</Data>', scan);
    cursor = expect(xml, cursor, '</Point>', scan);
  }

  return { scanCount: count, channels, telemetry: Object.fromEntries(series) };
}

/**
 * Split a tag's attribute text into name → value, accepting either quote style and consuming the text
 * end to end. A pattern-matching pass would skip whatever it doesn't recognize, turning an unsupported
 * spelling into "the attribute wasn't there" — a missing telemetry series instead of an error.
 */
function splitAttributes(attrs: string, scan: number): Map<string, string> {
  const values = new Map<string, string>();
  let pos = 0;
  const skipSpace = (): void => {
    while (pos < attrs.length && /\s/.test(attrs[pos])) pos++;
  };
  for (let first = true; ; first = false) {
    const before = pos;
    skipSpace();
    if (pos >= attrs.length) return values;
    // Attributes must be separated: `C0="1"Img="2"` is not valid XML, and reading it anyway would mean
    // accepting a corrupted opening tag.
    if (!first && pos === before) {
      throw new Error(`SRD scan ${scan}: <Point> attributes are not separated near "${attrs.slice(pos, pos + 20)}".`);
    }

    const nameStart = pos;
    while (pos < attrs.length && /[^\s=]/.test(attrs[pos])) pos++;
    const name = attrs.slice(nameStart, pos);
    skipSpace();
    if (name === '' || attrs[pos] !== '=') {
      throw new Error(
        `SRD scan ${scan}: malformed <Point> attributes near "${attrs.slice(nameStart, nameStart + 20)}".`,
      );
    }
    if (values.has(name)) throw new Error(`SRD scan ${scan}: attribute ${name} appears twice.`);
    pos++;
    skipSpace();
    const quote = attrs[pos];
    const end = quote === '"' || quote === "'" ? attrs.indexOf(quote, pos + 1) : -1;
    if (end < 0) throw new Error(`SRD scan ${scan}: attribute ${name} has no quoted value.`);
    values.set(name, attrs.slice(pos + 1, end));
    pos = end + 1;
  }
}

/** Consume whitespace then the expected token, or throw naming what was found instead. */
function expect(xml: string, from: number, token: string, scan: number): number {
  let pos = from;
  while (pos < xml.length && /\s/.test(xml[pos])) pos++;
  if (!xml.startsWith(token, pos)) {
    throw new Error(`SRD scan ${scan}: expected ${token} but found "${xml.slice(pos, pos + 20)}".`);
  }
  return pos + token.length;
}

/** Parse one channel reading — an int32 literal and nothing else. */
function channelValue(text: string, scan: number, channel: number): number {
  if (!/^-?\d+$/.test(text)) throw new Error(`SRD scan ${scan}: channel ${channel + 1} is not an integer ("${text}").`);
  const value = Number(text);
  if (value < -0x80000000 || value > 0x7fffffff) {
    throw new Error(`SRD scan ${scan}: channel ${channel + 1} is out of 32-bit range (${text}).`);
  }
  return value;
}

function countPoints(xml: string, start: number, end: number): number {
  let count = 0;
  for (let i = indexOfPoint(xml, start); i >= 0 && i < end; i = indexOfPoint(xml, i + 1)) count++;
  if (count === 0) throw new Error('SRD <Data> block holds no scans.');
  return count;
}

/**
 * Parse one `<Point>` tag's attributes (`C0="1" Img="1" t="60.0" …`) into the telemetry series,
 * allocating a series the first time its attribute appears. Which attributes a point carries is fixed
 * by the first scan: a later point that adds or drops one is a malformed file, not a partial series.
 */
function readAttributes(
  attrs: string,
  scan: number,
  count: number,
  series: Map<keyof SrdTelemetry, Int32Array | Float32Array>,
): void {
  const values = splitAttributes(attrs, scan);

  for (const { attr, key, integral } of TELEMETRY_ATTRS) {
    const raw = values.get(attr);
    if (raw === undefined) {
      if (series.has(key)) throw new Error(`SRD scan ${scan}: attribute ${attr} is missing but earlier scans have it.`);
      continue;
    }
    if (scan > 0 && !series.has(key)) throw new Error(`SRD scan ${scan}: attribute ${attr} appears only mid-file.`);
    const value = Number(raw);
    if (!/^[-+]?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(raw) || !Number.isFinite(value)) {
      throw new Error(`SRD scan ${scan}: attribute ${attr} is not a number ("${raw}").`);
    }
    // The typed array the value lands in would quietly truncate a fraction or overflow a huge
    // magnitude, so what it can't represent faithfully is rejected instead.
    if (integral && (!Number.isInteger(value) || value < -0x80000000 || value > 0x7fffffff)) {
      throw new Error(`SRD scan ${scan}: attribute ${attr} is not a 32-bit integer ("${raw}").`);
    }
    if (!integral && !Number.isFinite(Math.fround(value))) {
      throw new Error(`SRD scan ${scan}: attribute ${attr} is out of 32-bit float range ("${raw}").`);
    }
    const target = series.get(key) ?? (integral ? new Int32Array(count) : new Float32Array(count));
    target[scan] = value;
    series.set(key, target);
  }
}

/** Walk the header tree and collect every leaf that names a field, keeping the first of a repeat. */
function collectFields(root: XmlElement): ReadonlyMap<string, string> {
  const fields = new Map<string, string>();
  const visit = (el: XmlElement): void => {
    if (el.children.length > 0) {
      el.children.forEach(visit);
      return;
    }
    if (!VALUE_TAGS.has(el.name) && !fields.has(el.name)) fields.set(el.name, el.text);
  };
  root.children.forEach(visit);
  return fields;
}
