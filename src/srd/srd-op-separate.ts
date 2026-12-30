/**
 * The processing of an `.srd` for a file that was opened as recorded: it is ABIF by now, and the `.srd` itself is
 * gone, but the ABIF holds what the processing takes — the four channels as recorded and the header with the spectral
 * matrix (see `srd-to-abif`).
 */

import { findEntry } from '../abif/abif-format';
import { buildAbif } from '../abif/abif-op-build';
import { AbifEntry, AbifFile } from '../abif/types';
import { getDataChannel } from '../abif/view';
import { parseXml } from './mini-xml';
import { SrdDocument } from './srd-format';
import { canReconstruct, reconstructChannels } from './srd-op-reconstruct';
import { RECORDED_TAG, SEPARATED, signalEntries } from './srd-to-abif';

/** The header of the `.srd` a file was made from; undefined when there is none to be read, or nothing left to do. */
function headerOf(file: AbifFile): Pick<SrdDocument, 'root'> | undefined {
  const header = findEntry(file, 'SrdX', 1);
  if (!header || isSeparated(file)) return undefined;
  try {
    return { root: parseXml(new TextDecoder().decode(header.payload)) };
  } catch {
    return undefined;
  }
}

/** Whether the dyes are separated already: the matrix undone twice gives a wrong signal. */
function isSeparated(file: AbifFile): boolean {
  const label = findEntry(file, 'SrdP', 1);
  return label !== undefined && new TextDecoder().decode(label.payload).startsWith(SEPARATED);
}

/** Whether the file has a matrix to separate its dyes by, and they are not separated yet. */
export function canSeparateDyes(file: AbifFile): boolean {
  const header = headerOf(file);
  return header !== undefined && canReconstruct(header);
}

/**
 * Separates the dyes of a file opened as recorded and takes the background off: what comes out is the file that
 * "Processed" would have given. Undefined when the file has no matrix for it or is processed already.
 */
export function separateDyes(file: AbifFile): Uint8Array | undefined {
  const header = headerOf(file);
  const channels = recordedChannels(file);
  if (!header || !channels) return undefined;
  const { channels: separated, applied } = reconstructChannels({ root: header.root, channels });
  if (!applied) return undefined;
  const signal = signalEntries(separated, SEPARATED);
  const isOld = (entry: AbifEntry): boolean =>
    entry.tagName === RECORDED_TAG ||
    signal.some(({ tagName, tagNumber }) => tagName === entry.tagName && tagNumber === entry.tagNumber);
  // Without `raw`, the place an entry had in the old file: the new one is laid out anew.
  const kept = file.entries.filter(entry => !isOld(entry)).map(entry => ({ ...entry, raw: undefined }));
  return buildAbif([...kept, ...signal]);
}

/** The channels in the numbers of the `.srd`. A file converted before they were kept has them rounded, in `DATA`. */
function recordedChannels(file: AbifFile): number[][] | undefined {
  const factor = scaleOf(findEntry(file, 'Scal', 1));
  const channels = [1, 2, 3, 4].map(n => {
    const exact = findEntry(file, RECORDED_TAG, n);
    return exact ? longValues(exact) : Array.from(getDataChannel(file, n) ?? [], value => value * factor);
  });
  const length = channels[0].length;
  return length > 0 && channels.every(channel => channel.length === length) ? channels : undefined;
}

function longValues({ payload }: AbifEntry): number[] {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  return Array.from({ length: Math.floor(payload.byteLength / 4) }, (_, i) => view.getInt32(4 * i, false));
}

/** The factor the channels were divided by when the file was converted. */
function scaleOf(entry: AbifEntry | undefined): number {
  if (!entry || entry.payload.length < 4) return 1;
  return new DataView(entry.payload.buffer, entry.payload.byteOffset).getFloat32(0, false);
}
