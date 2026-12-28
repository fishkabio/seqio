/**
 * Domain-layer operation: lay a file saved as its reverse complement back the way it was recorded.
 *
 * Instrument software can turn a read around before saving it, and marks that with RevC1. Only a part
 * of the file is turned then (checked on 109 such files from 3730xl, SeqStudio and SeqStudio Flex):
 *
 *   - turned: every version of PBAS (reverse complement), PCON and PLOC, the processed channels
 *     DATA9..12, and FWO_, which names the complement of every dye;
 *   - left as recorded: the raw channels DATA1..4, and KB's own per-base tags (P1AM, P2BA, ...),
 *     which therefore do not go with the letters of such a file.
 *
 * So a program that calls bases from the raw channels by FWO_ gets the complement of the read, never
 * reversed: a sequence that does not exist. After this operation all parts go the same way.
 *
 * PLOC is dropped when there is no processed trace it fits, for its positions cannot be mirrored then.
 *
 * Returns a new, independently mutable AbifFile on the same terms as cropAbif. A file that is not
 * reverse-complemented comes back with nothing changed.
 */

import { findEntry, upsertEntry } from './abif-format';
import { asciiBytes, asciiString, complementBases, encodeUnsignedShorts } from './bytes';
import { AbifEntry, AbifFile } from './types';
import { getPositionsForVersion, getReverseComplemented, getSequenceForVersion } from './view';

/** Processed channels: dyes 1-4 and the optional fifth. */
const PROCESSED_CHANNELS = [9, 10, 11, 12, 205];

const BASECALL_TAGS = ['PBAS', 'PCON', 'PLOC'];

/** Undoes the reverse complement of a file marked with RevC1. See the module doc comment for the model. */
export function unreverseAbif(file: AbifFile): AbifFile {
  const result: AbifFile = { ...file, entries: file.entries.map(e => ({ ...e })) };
  if (!getReverseComplemented(file)) return result;

  upsertEntry(result, 'RevC', 1, new Uint8Array(2), { elementType: 4, elementSize: 2, elementCount: 1 });
  const fwo = findEntry(result, 'FWO_', 1);
  if (fwo) setElements(result, fwo, asciiBytes(complementBases(asciiString(elements(fwo)))));
  for (const n of PROCESSED_CHANNELS) {
    const channel = findEntry(result, 'DATA', n);
    if (channel) setElements(result, channel, reverseElements(channel, channel.elementCount));
  }
  for (const version of versionsOfAnyPart(file)) unreverseBasecall(file, result, version);
  return result;
}

/** Turns PBAS, PCON and PLOC of one version; any of them may be missing. */
function unreverseBasecall(file: AbifFile, result: AbifFile, version: number): void {
  // Trailing NULs of a padded PBAS are not bases: scores and positions are taken for the bases only.
  const sequence = getSequenceForVersion(file, version);
  const pbas = findEntry(result, 'PBAS', version);
  if (pbas && sequence !== undefined) {
    setElements(result, pbas, asciiBytes(Array.from(complementBases(sequence)).reverse().join('')));
  }
  const pcon = findEntry(result, 'PCON', version);
  if (pcon) setElements(result, pcon, reverseElements(pcon, sequence?.length ?? pcon.elementCount));

  const positions = getPositionsForVersion(file, version)?.slice(0, sequence?.length);
  if (!positions) return;
  const traceLength = processedTraceLength(file);
  const mirrored = positions.reverse().map(position => (traceLength ?? 0) - 1 - position);
  if (mirrored.some(position => position < 0 || position > 0xffff)) {
    // No trace to count from its other end, or no room for the result: none are better than wrong ones.
    result.entries = result.entries.filter(e => e.tagName !== 'PLOC' || e.tagNumber !== version);
    return;
  }
  const payload = encodeUnsignedShorts(mirrored);
  upsertEntry(result, 'PLOC', version, payload, { elementType: 4, elementSize: 2, elementCount: mirrored.length });
}

/** The length DATA9..12 share; undefined when a channel is missing or empty, or when they differ. */
function processedTraceLength(file: AbifFile): number | undefined {
  const lengths = new Set([9, 10, 11, 12].map(n => findEntry(file, 'DATA', n)?.elementCount));
  const [length] = lengths;
  return lengths.size === 1 && length ? length : undefined;
}

/** Tag numbers of every basecall version, one that has lost its PBAS included. */
function versionsOfAnyPart(file: AbifFile): Set<number> {
  return new Set(file.entries.filter(e => BASECALL_TAGS.includes(e.tagName)).map(e => e.tagNumber));
}

/** The declared elements of an entry; the payload may carry padding beyond them. */
function elements(e: AbifEntry): Uint8Array {
  return e.payload.subarray(0, e.elementCount * e.elementSize);
}

/** The first `count` elements of an entry, last to first. */
function reverseElements(e: AbifEntry, count: number): Uint8Array {
  const { elementSize } = e;
  const bytes = elements(e).subarray(0, count * elementSize);
  const reversed = new Uint8Array(bytes.length);
  for (let from = 0; from < bytes.length; from += elementSize) {
    reversed.set(bytes.subarray(from, from + elementSize), bytes.length - from - elementSize);
  }
  return reversed;
}

/** Stores new elements in an entry, of the type and the size it has. */
function setElements(file: AbifFile, e: AbifEntry, payload: Uint8Array): void {
  const { tagName, tagNumber, elementType, elementSize } = e;
  if (elementSize <= 0) return;
  const elementCount = payload.length / elementSize;
  upsertEntry(file, tagName, tagNumber, payload, { elementType, elementSize, elementCount });
}
