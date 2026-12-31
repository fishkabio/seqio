/**
 * Convert an `.scf` trace into ABIF bytes, so that it can be treated exactly like any `.ab1`.
 *
 * SCF keeps the signal a base caller has processed, so it goes to `DATA9..12`, where ABIF has it, with the letters,
 * their peaks and — when they are Phred scores — their qualities beside it. There is no raw signal in an SCF file,
 * and none is made up: `DATA1..4` are absent.
 */

import { findEntry, readAbif, upsertEntry, writeAbif } from '../abif/abif-format';
import { buildAbif, charEntry, pStringEntry, shortEntry } from '../abif/abif-op-build';
import { setConfidences, setPositions, setSequence } from '../abif/setters';
import { AbifEntry } from '../abif/types';
import { isPhred, isScf, readScfBases, readScfSamples, SCF_BASE_ORDER, scfComments } from './scf-format';

/** The most a sample of ABIF can be; one of SCF can be twice as much. */
const INT16_MAX = 32767;

/* Convert an `.scf` file to ABIF bytes. Throws when the input isn't one, or its trace is missing or cut short. */
export function convertScfToAbif(bytes: Uint8Array): Uint8Array {
  if (!isScf(bytes)) throw new Error('Not an SCF file.');
  const { sequence, scores, positions } = readScfBases(bytes);
  const file = readAbif(
    buildAbif([
      ...traceEntries(readScfSamples(bytes)),
      ...commentEntries(scfComments(bytes)),
      charEntry('FWO_', 1, SCF_BASE_ORDER),
    ]),
  );
  if (sequence.length > 0) {
    setSequence(file, sequence);
    setPositions(file, positions);
    if (isPhred(scores)) setConfidences(file, scores);
    // The letters as called and as edited, the same until somebody edits them: some programs read the latter alone.
    for (const tag of ['PBAS', 'PLOC', 'PCON']) {
      const called = findEntry(file, tag, 2);
      if (called) upsertEntry(file, tag, 1, new Uint8Array(called.payload), called);
    }
  }
  return writeAbif(file);
}

/** The channels, all divided by one factor when the highest of them does not fit: their heights stay in proportion. */
function traceEntries(channels: readonly number[][]): AbifEntry[] {
  let highest = 0;
  for (const channel of channels) for (const value of channel) highest = Math.max(highest, value);
  const divisor = Math.max(1, highest / INT16_MAX);
  return channels.map((channel, i) =>
    shortEntry(
      'DATA',
      i + 9,
      channel.map(value => value / divisor),
    ),
  );
}

/** The comments: those that have a place of their own in ABIF there, and all of them as they were written. */
function commentEntries(comments: ReadonlyMap<string, string>): AbifEntry[] {
  const entries = [...comments].map(([key, value], i) => pStringEntry('CMNT', i + 1, `${key}=${value}`));
  const name = comments.get('NAME');
  const machine = comments.get('MACH');
  const lane = Number(comments.get('LANE') || NaN);
  if (name) entries.push(pStringEntry('SMPL', 1, name));
  if (machine) entries.push(pStringEntry('MCHN', 1, machine));
  if (Number.isInteger(lane)) entries.push(shortEntry('LANE', 1, [lane]));
  return entries;
}
