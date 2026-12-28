/**
 * The INSDC feature table, the part GenBank and EMBL flat files share: a key in column 6, a location and
 * `/qualifiers` from column 22. The two differ only in the first two columns, blank in GenBank and `FT` in EMBL.
 */

import { parseGenbankLocation } from './location';
import { GenbankDiagnostic, GenbankFeature, GenbankQualifier, GenbankSourceSpan } from './types';

export interface SourceLine {
  text: string;
  start: number;
  end: number;
  number: number;
}

interface QualifierBuilder {
  name: string;
  chunks: string[];
  rawChunks: string[];
  quoted: boolean;
  closed: boolean;
  startLine: SourceLine;
  startColumn: number;
  endLine: SourceLine;
}

export const TOP_LEVEL_WIDTH = 12;
const FEATURE_KEY_START = 5;
const FEATURE_LOCATION_START = 21;

export function splitSourceLines(source: string): SourceLine[] {
  const lines: SourceLine[] = [];
  const pattern = /[^\r\n]*(?:\r\n|\r|\n|$)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const raw = match[0];
    if (raw.length === 0) break;
    const text = raw.replace(/[\r\n]+$/, '');
    lines.push({ text, start: match.index, end: match.index + text.length, number: lines.length + 1 });
    if (pattern.lastIndex === source.length) break;
  }
  return lines;
}

/** Read the features of a table, from its first line to the next top-level key of the record. */
export function parseFeatureTable(
  lines: SourceLine[],
  recordIndex: number,
  diagnostics: GenbankDiagnostic[],
): GenbankFeature[] {
  const features: GenbankFeature[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line) break;
    const key = featureKey(line.text);
    if (topLevelKey(line.text) && !key) break;
    if (!key) {
      index += 1;
      continue;
    }
    const featureStart = index;
    index += 1;
    while (index < lines.length) {
      const candidate = lines[index];
      if (!candidate || featureKey(candidate.text) || topLevelKey(candidate.text)) break;
      index += 1;
    }
    const featureLines = lines.slice(featureStart, index);
    const feature = parseFeature(featureLines, recordIndex, features.length, diagnostics);
    features.push(feature);
  }
  return features;
}

function parseFeature(
  lines: SourceLine[],
  recordIndex: number,
  featureIndex: number,
  diagnostics: GenbankDiagnostic[],
): GenbankFeature {
  const first = lines[0];
  const last = lines[lines.length - 1];
  if (!first || !last) throw new Error('Internal GenBank feature range is empty.');
  const key = featureKey(first.text) ?? '';
  const locationLines: SourceLine[] = [first];
  for (const line of lines.slice(1)) {
    if (featureContent(line.text).startsWith('/')) break;
    locationLines.push(line);
  }
  const locationText = locationLines.map(line => featureContent(line.text).trim()).join('');
  const locationResult = parseGenbankLocation(locationText);
  const locationLast = locationLines[locationLines.length - 1] ?? first;
  const locationSpan = spanBetween(first, FEATURE_LOCATION_START, locationLast, locationLast.text.length);
  if (!locationResult.complete) {
    diagnostics.push({
      ...diagnostic(
        'unparsed-feature-location',
        `Could not fully parse feature location: ${locationText}`,
        locationSpan,
      ),
      recordIndex,
      featureIndex,
    });
  }
  return {
    key,
    locationText,
    location: locationResult.location,
    qualifiers: parseQualifiers(lines.slice(locationLines.length), recordIndex, featureIndex, diagnostics),
    span: spanBetween(first, FEATURE_KEY_START, last, last.text.length),
    locationSpan,
  };
}

function parseQualifiers(
  lines: SourceLine[],
  recordIndex: number,
  featureIndex: number,
  diagnostics: GenbankDiagnostic[],
): GenbankQualifier[] {
  const qualifiers: GenbankQualifier[] = [];
  let builder: QualifierBuilder | undefined;
  const flush = (): void => {
    if (!builder) return;
    if (builder.quoted && !builder.closed) {
      diagnostics.push({
        ...diagnostic(
          'unterminated-qualifier',
          `Qualifier /${builder.name} has no closing quote.`,
          lineSpan(builder.endLine),
        ),
        recordIndex,
        featureIndex,
      });
    }
    qualifiers.push(finishQualifier(builder));
    builder = undefined;
  };

  for (const line of lines) {
    const content = featureContent(line.text);
    if (content.startsWith('/')) {
      flush();
      builder = startQualifier(line, content);
      continue;
    }
    if (!builder) continue;
    builder.chunks.push(content.trim());
    builder.rawChunks.push(content);
    builder.endLine = line;
    if (builder.quoted && hasClosingQuote(content)) builder.closed = true;
  }
  flush();
  return qualifiers;
}

function startQualifier(line: SourceLine, content: string): QualifierBuilder {
  const equal = content.indexOf('=');
  const name = content.slice(1, equal < 0 ? undefined : equal).trim();
  const rawValue = equal < 0 ? '' : content.slice(equal + 1).trim();
  const quoted = rawValue.startsWith('"');
  return {
    name,
    chunks: equal < 0 ? [] : [rawValue],
    rawChunks: equal < 0 ? [] : [content.slice(equal + 1)],
    quoted,
    closed: !quoted || hasClosingQuote(rawValue.slice(1)),
    startLine: line,
    startColumn: Math.max(FEATURE_LOCATION_START, line.text.indexOf('/')),
    endLine: line,
  };
}

function finishQualifier(builder: QualifierBuilder): GenbankQualifier {
  const { name, chunks, rawChunks, quoted, startLine, startColumn, endLine } = builder;
  const rawValue = rawChunks.length > 0 ? rawChunks.join('\n') : undefined;
  let value: string | undefined;
  if (chunks.length > 0) {
    const normalized =
      name === 'translation' ? chunks.join('').replace(/\s+/g, '') : chunks.join(' ').replace(/\s+/g, ' ');
    value = quoted ? normalized.replace(/^"/, '').replace(/"$/, '').replace(/""/g, '"') : normalized;
  }
  return {
    name,
    value,
    rawValue,
    quoted,
    terminated: !quoted || builder.closed,
    span: spanBetween(startLine, startColumn, endLine, endLine.text.length),
  };
}

export function topLevelKey(line: string): string | undefined {
  if (/^\/\/\s*$/.test(line)) return '//';
  if (/^LOCUS(?:\s|$)/i.test(line)) return 'LOCUS';
  const field = line.slice(0, TOP_LEVEL_WIDTH).trim();
  return /^[A-Za-z][A-Za-z0-9_ ]*$/.test(field) ? field.toUpperCase() : undefined;
}

export function featureKey(line: string): string | undefined {
  if (line.length <= FEATURE_KEY_START || !/^\s{5}\S/.test(line)) return undefined;
  const key = line.slice(FEATURE_KEY_START, FEATURE_LOCATION_START).trim();
  return key && !key.startsWith('/') ? key : undefined;
}

function featureContent(line: string): string {
  return line.slice(FEATURE_LOCATION_START);
}

function hasClosingQuote(value: string): boolean {
  let quoteCount = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== '"') continue;
    if (value[index + 1] === '"') {
      index += 1;
      continue;
    }
    quoteCount += 1;
  }
  return quoteCount % 2 === 1;
}

export function lineSpan(line: SourceLine): GenbankSourceSpan {
  return spanBetween(line, 0, line, line.text.length);
}

export function spanBetween(
  startLine: SourceLine,
  startColumn: number,
  endLine: SourceLine,
  endColumn: number,
): GenbankSourceSpan {
  return {
    start: startLine.start + startColumn,
    end: endLine.start + endColumn,
    startLine: startLine.number,
    startColumn: startColumn + 1,
    endLine: endLine.number,
    endColumn: endColumn + 1,
  };
}

export function diagnostic(code: string, message: string, span: GenbankSourceSpan): GenbankDiagnostic {
  return { code, severity: 'warning', message, span };
}
