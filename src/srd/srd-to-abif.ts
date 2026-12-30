/**
 * Convert a parsed `.srd` document into ABIF bytes, so that a Nanofor raw file can be treated exactly like
 * any `.ab1`.
 *
 * Two deliberate choices:
 *
 * 1. **Scaling.** SRD intensities reach ~4·10⁶ while ABIF `DATA` is int16, so all four channels are
 *    divided by ONE common factor chosen to put the file's peak at 30000 — the same target the
 *    instrument itself uses in the `.ab1` it writes alongside. A single factor keeps the channels'
 *    relative heights intact. The factor is written to `Scal`.
 * 2. **Metadata is the truth.** The instrument's own `.ab1` fills most tags with ABI 3130 boilerplate
 *    (`MCHN=APPLIED-…`, `GTyp=POP6`, `DyeN=6-FAM/VIC/NED/PET`, a run date off by a month). We write the
 *    real values from the SRD header instead, and skip the boilerplate tags entirely. Whatever has no
 *    ABIF home stays in `SrdX1`, which holds the source XML verbatim.
 *
 * Signal processing is opt-in: by default the channels go out raw as recorded, crosstalk and pedestal
 * included; `reconstruct` runs them through {@link reconstructChannels} first. Either way `SrdP1` records
 * which it was.
 */

import {
  AbifDate,
  AbifTime,
  buildAbif,
  charEntry,
  cStringEntry,
  dateEntry,
  floatEntry,
  longEntry,
  pStringEntry,
  shortEntry,
  timeEntry,
} from '../abif/abif-op-build';
import { AbifEntry } from '../abif/types';
import { parseSrd, SrdDocument } from './srd-format';
import { reconstructChannels } from './srd-op-reconstruct';

/**
 * Peak value the scaled channels are stretched to. Matches what the instrument targets in its own
 * `.ab1` (the maximum lands on exactly 30000 in every paired file), leaving headroom below int16's
 * 32767 for anything downstream that smooths or sharpens the trace.
 */
const PEAK_TARGET = 30000;

/**
 * Dye order of the four channels. The instrument's paired `.ab1` declares GATC in every file, and the
 * channels come out in the same order there, so the SRD channel order maps straight onto it.
 */
const DYE_ORDER = 'GATC';

/** The tag of our own for the channels as recorded, in the numbers of the `.srd`; only in a file opened that way. */
export const RECORDED_TAG = 'SrdR';

/** `SrdP` of a file whose dyes are separated and whose background is taken off. */
export const SEPARATED = 'separated+baseline';

/** How the dye channels are written out. */
export interface SrdConvertOptions {
  /**
   * Separate the dyes with the file's own spectral matrix and subtract the background, as the
   * instrument does for its `.ab1` (see {@link reconstructChannels}). When false the channels are
   * written exactly as recorded, crosstalk and pedestal included.
   */
  readonly reconstruct: boolean;
}

/* Convert an `.srd` file to ABIF bytes. Throws when the input isn't a well-formed SRD document. */
export function convertSrdToAbif(bytes: Uint8Array, options?: SrdConvertOptions): Uint8Array {
  return srdToAbif(parseSrd(bytes), options);
}

/* Convert a parsed SRD document to ABIF bytes. */
export function srdToAbif(doc: SrdDocument, options: SrdConvertOptions = { reconstruct: false }): Uint8Array {
  const reconstruction = options.reconstruct ? reconstructChannels(doc) : undefined;
  const channels = reconstruction?.channels ?? doc.channels.map(c => Array.from(c));
  return buildAbif([
    // The label records how the file was actually read — including the case where processing was asked for but
    // the file carried no usable calibration, so nothing labels raw samples as processed.
    ...signalEntries(channels, processingLabel(options, reconstruction?.applied ?? false)),
    // Kept exact beside the rounded `DATA`: the dyes may be separated later (see `srd-separate`), and what is left
    // of a weak peak then is of the size of the rounding.
    ...(reconstruction ? [] : doc.channels.map((channel, i) => longEntry(RECORDED_TAG, i + 1, channel))),
    ...telemetryEntries(doc),
    ...metadataEntries(doc),
    charEntry('FWO_', 1, DYE_ORDER),
    charEntry('SrdX', 1, doc.header),
  ]);
}

/** The channels, the factor they are divided by to fit, and how they came to be. */
export function signalEntries(channels: readonly number[][], processing: string): AbifEntry[] {
  const divisor = scaleDivisor(channels);
  return [...traceEntries(channels, divisor), floatEntry('Scal', 1, [divisor]), cStringEntry('SrdP', 1, processing)];
}

function processingLabel(options: SrdConvertOptions, applied: boolean): string {
  if (applied) return SEPARATED;
  return options.reconstruct ? 'raw (no calibration matrix)' : 'raw';
}

/**
 * Factor that maps the largest sample across all four channels onto {@link PEAK_TARGET}. Never below 1:
 * a file that already fits int16 is written unchanged rather than stretched up.
 *
 * Magnitude, not just the maximum: spectral separation can drive a sample below zero, and scaling by the
 * positive peak alone would let a deeper trough clip at int16's floor.
 */
function scaleDivisor(channels: readonly number[][]): number {
  let extreme = 0;
  for (const channel of channels) {
    for (const value of channel) {
      const magnitude = Math.abs(value);
      if (magnitude > extreme) extreme = magnitude;
    }
  }
  return Math.max(1, extreme / PEAK_TARGET);
}

function traceEntries(channels: readonly number[][], divisor: number): AbifEntry[] {
  return channels.map((channel, i) => {
    // Plain numbers, not an Int16Array: a typed array wraps an out-of-range value around instead of
    // clamping it, which would corrupt the sample before shortEntry ever gets to clamp it. Separation
    // can push a sample negative, so the clamp in shortEntry is what keeps the floor honest.
    const scaled = new Array<number>(channel.length);
    for (let s = 0; s < channel.length; s++) scaled[s] = channel[s] / divisor;
    return shortEntry('DATA', i + 1, scaled);
  });
}

/**
 * Per-scan telemetry, in tags of our own — the spec's `DATA5..8` are int16 and would round the current
 * and temperatures to whole units. A channel whose value never changes is written once instead of once
 * per scan, which is the common case for `C0`/`Img`.
 */
function telemetryEntries(doc: SrdDocument): AbifEntry[] {
  const { c0, img, temperature, voltage, current, temperature1, temperature2 } = doc.telemetry;
  const entries: AbifEntry[] = [];
  const push = (
    make: (tag: string, number: number, values: ArrayLike<number>) => AbifEntry,
    tag: string,
    number: number,
    values: ArrayLike<number> | undefined,
  ): void => {
    // A series the file didn't carry stays absent rather than being written as a run of zeros.
    if (values) entries.push(make(tag, number, compact(values)));
  };
  push(longEntry, 'SrdC', 1, c0);
  push(longEntry, 'SrdC', 2, img);
  push(longEntry, 'SrdU', 1, voltage);
  push(floatEntry, 'SrdI', 1, current);
  push(floatEntry, 'SrdT', 1, temperature);
  push(floatEntry, 'SrdT', 2, temperature1);
  push(floatEntry, 'SrdT', 3, temperature2);
  return entries;
}

function metadataEntries(doc: SrdDocument): AbifEntry[] {
  const text = (name: string): string | undefined => doc.fields.get(name) || undefined;
  const number = (name: string): number | undefined => {
    // An empty field is one that was not filled in, not a zero.
    const field = doc.fields.get(name)?.trim();
    const value = Number(field);
    return field && Number.isFinite(value) ? value : undefined;
  };

  const entries: AbifEntry[] = [
    shortEntry('Dye#', 1, [doc.dyeNames.length || doc.channels.length]),
    longEntry('SCAN', 1, [doc.scanCount]),
    shortEntry('Scan', 1, [doc.scanCount]),
  ];
  doc.dyeNames.forEach((dye, i) => entries.push(pStringEntry('DyeN', i + 1, dye)));

  // MODL is left out on purpose: the SRD model number ("96") is meaningless as a machine name, and
  // consumers prefer MODL over MCHN, which would hide the real instrument.
  pushText(entries, pStringEntry, 'SMPL', 1, text('SampleName'));
  pushText(entries, pStringEntry, 'TUBE', 1, text('TubePosition'));
  pushText(entries, pStringEntry, 'MCHN', 1, text('InstrumentName'));
  pushText(entries, pStringEntry, 'GTyp', 1, text('GelType'));
  pushText(entries, pStringEntry, 'DySN', 1, text('DyeSetName'));
  pushText(entries, pStringEntry, 'User', 1, text('User'));
  pushText(entries, pStringEntry, 'CMNT', 1, text('Comment'));
  pushText(entries, pStringEntry, 'SVER', 1, text('DataCollectionSoftVersion'));
  pushText(entries, pStringEntry, 'SVER', 2, text('FirmwareVersion'));
  pushText(entries, cStringEntry, 'RunN', 1, text('RunName'));
  pushText(entries, cStringEntry, 'CTNM', 1, text('ProjectName'));
  pushText(entries, cStringEntry, 'CTID', 1, text('SampleId'));
  pushText(entries, cStringEntry, 'CTOw', 1, text('PlateOwner'));

  pushNumber(entries, shortEntry, 'LANE', 1, number('Lane'));
  pushNumber(entries, shortEntry, 'NLNE', 1, number('Capillaries'));
  pushNumber(entries, shortEntry, 'LNTD', 1, number('LengthToDetector'));
  pushNumber(entries, longEntry, 'EPVt', 1, number('ElectrophoresisVoltage'));
  pushNumber(entries, longEntry, 'InVt', 1, number('InjectionVoltage'));
  pushNumber(entries, longEntry, 'InSc', 1, number('InjectionTime'));
  pushNumber(entries, longEntry, 'LsrP', 1, number('LaserPower'));
  pushNumber(entries, longEntry, 'PXLB', 1, number('PixelBinSize'));
  pushNumber(entries, longEntry, 'Tmpr', 1, number('RunTemperature'));

  // ABIF numbers these 1..4 as run start / run stop / collection start / collection stop.
  const stamps = ['RunStarted', 'RunStopped', 'DataCollectionStarted', 'DataCollectionStopped'].map(field =>
    parseTimestamp(doc.fields.get(field)),
  );
  // The run starts and stops with the collection, so each takes the offset of its own pair: the clocks may change between.
  const [, , started, stopped] = stamps.map(stamp => stamp?.offset);
  stamps.forEach((stamp, i) => {
    if (!stamp) return;
    const { date, time } = onTheWall(stamp, i % 2 === 0 ? (started ?? stopped) : (stopped ?? started));
    entries.push(dateEntry('RUND', i + 1, date), timeEntry('RUNT', i + 1, time));
  });

  return entries;
}

function pushText(
  entries: AbifEntry[],
  make: (tag: string, number: number, text: string) => AbifEntry,
  tag: string,
  number: number,
  value: string | undefined,
): void {
  if (value !== undefined) entries.push(make(tag, number, value));
}

function pushNumber(
  entries: AbifEntry[],
  make: (tag: string, number: number, values: ArrayLike<number>) => AbifEntry,
  tag: string,
  number: number,
  value: number | undefined,
): void {
  if (value !== undefined) entries.push(make(tag, number, [value]));
}

/** Collapse a constant series to a single value; anything varying is returned as-is. */
function compact(values: ArrayLike<number>): ArrayLike<number> {
  for (let i = 1; i < values.length; i++) {
    if (values[i] !== values[0]) return values;
  }
  return values.length > 0 ? [values[0]] : values;
}

/** An ISO timestamp from its first letter to its last: date, time, fraction of a second, `Z` or an offset from UTC. */
const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):([0-5]\d))?$/;

/** No place on Earth is further from UTC, in minutes. */
const FURTHEST_OFFSET = 14 * 60;

/** A timestamp as written: its date and time, and the zone it states. */
interface Timestamp {
  /** The written date and time, held as if they were UTC. */
  readonly written: number;
  readonly hsec: number;
  readonly isUtc: boolean;
  /** Minutes from UTC (`+03:00`); undefined for `Z` and for a time without a zone. */
  readonly offset: number | undefined;
}

/** Read an ISO timestamp. One that does not exist gives nothing: it is neither rolled over nor asked for its zone. */
function parseTimestamp(value: string | undefined): Timestamp | undefined {
  const m = value?.match(TIMESTAMP);
  if (!m) return undefined;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const written = Date.UTC(year, month - 1, day, hour, minute, second);
  if (new Date(written).toISOString().slice(0, 19) !== value?.slice(0, 19)) return undefined;
  const minutes = m[9] ? 60 * Number(m[10]) + Number(m[11]) : undefined;
  if (minutes !== undefined && minutes > FURTHEST_OFFSET) return undefined;
  return {
    written,
    hsec: Number((m[7] ?? '').padEnd(2, '0').slice(0, 2)),
    isUtc: m[8] === 'Z',
    offset: minutes !== undefined && m[9] === '-' ? -minutes : minutes,
  };
}

/**
 * The time the clock on the wall showed. The instrument writes the run in UTC (`…T09:30:47.8487813Z`) and the data
 * collection in local time (`…T13:05:23.3483473+03:00`), while ABIF has no place for a zone: a UTC time is brought to
 * the local clock by `offset`, taken from the collection. Without one it stays as written.
 */
function onTheWall({ written, hsec, isUtc }: Timestamp, offset = 0): { date: AbifDate; time: AbifTime } {
  const local = new Date(written + (isUtc ? offset * 60_000 : 0));
  return {
    date: { year: local.getUTCFullYear(), month: local.getUTCMonth() + 1, day: local.getUTCDate() },
    time: { hour: local.getUTCHours(), minute: local.getUTCMinutes(), second: local.getUTCSeconds(), hsec },
  };
}
