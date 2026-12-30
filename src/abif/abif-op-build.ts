/**
 * Builders for an ABIF file made from scratch — directory entries of each element type, plus assembly
 * of the whole file through `writeAbif`.
 *
 * Only the raw byte layer is touched here; nothing knows what any tag means. Strings are written as
 * UTF-8: the ABIF spec fixes no encoding, and the alternative (dropping the high byte) would corrupt
 * every non-ASCII field.
 */

import { writeAbif } from './abif-format';
import { AbifEntry, AbifFile } from './types';

/** ABIF header size, and the offset the directory block starts at in a file we write from scratch. */
const HEADER_SIZE = 128;
const ENTRY_SIZE = 28;
/** ABIF v1.01 — the version every instrument writes. */
const ABIF_VERSION = 101;
/** pString stores its length in one leading byte, so its payload can't exceed 255 characters. */
const P_STRING_MAX = 255;

/** A calendar date as ABIF stores it (element type 10). */
export interface AbifDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** A wall-clock time as ABIF stores it (element type 11); `hsec` is hundredths of a second. */
export interface AbifTime {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly hsec: number;
}

/* Build an entry of raw characters (type 2) — used for free-form text and for FWO_. */
export function charEntry(tag: string, number: number, text: string): AbifEntry {
  const payload = new TextEncoder().encode(text);
  return entry(tag, number, 2, 1, payload.length, payload);
}

/* Build a Pascal-string entry (type 18): one length byte then the bytes, truncated at 255. */
export function pStringEntry(tag: string, number: number, text: string): AbifEntry {
  const bytes = new TextEncoder().encode(text).subarray(0, P_STRING_MAX);
  const payload = new Uint8Array(bytes.length + 1);
  payload[0] = bytes.length;
  payload.set(bytes, 1);
  return entry(tag, number, 18, 1, payload.length, payload);
}

/* Build a C-string entry (type 19): the bytes plus a terminating NUL. */
export function cStringEntry(tag: string, number: number, text: string): AbifEntry {
  const bytes = new TextEncoder().encode(text);
  const payload = new Uint8Array(bytes.length + 1);
  payload.set(bytes, 0);
  return entry(tag, number, 19, 1, payload.length, payload);
}

/* Build a signed 16-bit entry (type 4), scalar or array. Values are clamped to the int16 range. */
export function shortEntry(tag: string, number: number, values: ArrayLike<number>): AbifEntry {
  return numericEntry(tag, number, 4, 2, values, (view, offset, v) => view.setInt16(offset, clampInt16(v), false));
}

/* Build a signed 32-bit entry (type 5), scalar or array. */
export function longEntry(tag: string, number: number, values: ArrayLike<number>): AbifEntry {
  return numericEntry(tag, number, 5, 4, values, (view, offset, v) => view.setInt32(offset, Math.trunc(v), false));
}

/* Build a 32-bit float entry (type 7), scalar or array. */
export function floatEntry(tag: string, number: number, values: ArrayLike<number>): AbifEntry {
  return numericEntry(tag, number, 7, 4, values, (view, offset, v) => view.setFloat32(offset, v, false));
}

/* Build a date entry (type 10). */
export function dateEntry(tag: string, number: number, date: AbifDate): AbifEntry {
  const payload = new Uint8Array(4);
  const view = new DataView(payload.buffer);
  view.setInt16(0, date.year, false);
  payload[2] = date.month;
  payload[3] = date.day;
  return entry(tag, number, 10, 4, 1, payload);
}

/* Build a time entry (type 11). */
export function timeEntry(tag: string, number: number, time: AbifTime): AbifEntry {
  return entry(tag, number, 11, 4, 1, new Uint8Array([time.hour, time.minute, time.second, time.hsec]));
}

/**
 * Assemble entries into ABIF bytes. Entries are sorted by tag name then number, the order instruments
 * write and the one a directory is expected to be in.
 */
export function buildAbif(entries: readonly AbifEntry[]): Uint8Array {
  const sorted = [...entries].sort((a, b) => a.tagName.localeCompare(b.tagName) || a.tagNumber - b.tagNumber);
  const file: AbifFile = {
    version: ABIF_VERSION,
    tdir: {
      entryCount: sorted.length,
      rawEntryCount: sorted.length,
      elementType: 1023,
      tagNumber: 1,
      entrySize: ENTRY_SIZE,
      dataSize: sorted.length * ENTRY_SIZE,
      dataOffset: HEADER_SIZE,
      dataOffsetBytes: new Uint8Array(4),
      dataHandle: 0,
      paddingBytes: new Uint8Array(0),
    },
    entries: sorted,
    macBinaryOffset: 0,
    headerReserved: new Uint8Array(94),
    unreferencedRanges: [],
  };
  return writeAbif(file);
}

function numericEntry(
  tag: string,
  number: number,
  elementType: number,
  elementSize: number,
  values: ArrayLike<number>,
  write: (view: DataView, offset: number, value: number) => void,
): AbifEntry {
  const payload = new Uint8Array(values.length * elementSize);
  const view = new DataView(payload.buffer);
  for (let i = 0; i < values.length; i++) write(view, i * elementSize, values[i]);
  return entry(tag, number, elementType, elementSize, values.length, payload);
}

function entry(
  tagName: string,
  tagNumber: number,
  elementType: number,
  elementSize: number,
  elementCount: number,
  payload: Uint8Array,
): AbifEntry {
  if (tagName.length !== 4) throw new Error(`ABIF tag must be 4 characters: "${tagName}"`);
  return { tagName, tagNumber, elementType, elementSize, elementCount, payload, dataHandle: 0 };
}

function clampInt16(value: number): number {
  return Math.max(-32768, Math.min(32767, Math.round(value)));
}
