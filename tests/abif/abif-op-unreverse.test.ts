import * as fs from 'fs';
import * as path from 'path';
import { findEntry, readAbif, upsertEntry, writeAbif } from '../../src/abif/abif-format';
import { unreverseAbif } from '../../src/abif/abif-op-unreverse';
import { asciiBytes, asciiString, asDataView } from '../../src/abif/bytes';
import { parseAbif } from '../../src/abif/parser';
import { AbifFile } from '../../src/abif/types';
import {
  getChannelMap,
  getConfidencesForVersion,
  getDataChannel,
  getFwo,
  getPositionsForVersion,
  getRawFwo,
  getReverseComplemented,
  getSequenceForVersion,
} from '../../src/abif/view';

const fixture = (name: string): Uint8Array => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name));

function shorts(values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 2);
  values.forEach((v, i) => asDataView(bytes).setInt16(i * 2, v, false));
  return bytes;
}
const setShorts = (f: AbifFile, tag: string, n: number, values: number[]): void =>
  upsertEntry(f, tag, n, shorts(values), { elementType: 4, elementSize: 2, elementCount: values.length });
const setChars = (f: AbifFile, tag: string, n: number, text: string): void =>
  upsertEntry(f, tag, n, asciiBytes(text), { elementType: 2, elementSize: 1, elementCount: text.length });
const setBytes = (f: AbifFile, tag: string, n: number, values: number[]): void =>
  upsertEntry(f, tag, n, Uint8Array.from(values), { elementType: 2, elementSize: 1, elementCount: values.length });

/**
 * A file the way instrument software saves a read turned around. Recorded was GAATC with the dyes in the
 * order G, A, T, C: its first peak is the dye G, channel 1. Turned it is GATTC, and channel 9, the same dye,
 * is now called C and has its peak at the end.
 */
function turnedFile(): AbifFile {
  const f = readAbif(fixture('raw-no-basecalls.ab1'));
  setShorts(f, 'RevC', 1, [1]);
  setChars(f, 'FWO_', 1, 'CTAG');
  // Raw, as recorded, longer than the processed trace.
  setShorts(f, 'DATA', 1, [0, 0, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  setShorts(f, 'DATA', 2, [0, 0, 0, 0, 8, 0, 7, 0, 0, 0, 0, 0, 0]);
  setShorts(f, 'DATA', 3, [0, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0, 0]);
  setShorts(f, 'DATA', 4, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 0, 0]);
  // Processed, turned.
  setShorts(f, 'DATA', 9, [0, 0, 0, 0, 0, 0, 0, 0, 0, 9, 0]);
  setShorts(f, 'DATA', 10, [0, 0, 0, 0, 0, 7, 0, 8, 0, 0, 0]);
  setShorts(f, 'DATA', 11, [0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
  setShorts(f, 'DATA', 12, [0, 5, 0, 0, 0, 0, 0, 0, 0, 0, -1]);
  setChars(f, 'PBAS', 2, 'GATTC');
  setBytes(f, 'PCON', 2, [10, 20, 30, 40, 50]);
  setShorts(f, 'PLOC', 2, [1, 3, 5, 7, 9]);
  // The edited version has one base less and a code.
  setChars(f, 'PBAS', 1, 'GRTC');
  setBytes(f, 'PCON', 1, [11, 21, 31, 51]);
  setShorts(f, 'PLOC', 1, [1, 3, 6, 9]);
  // KB's height of every peak: software leaves it in the order of recording.
  setShorts(f, 'P1AM', 1, [9, 8, 7, 6, 5]);
  return f;
}

describe('a file saved as its reverse complement', () => {
  it('names the dyes of the raw channels as they were recorded', () => {
    const f = turnedFile();
    expect(getFwo(f)).toBe('CTAG');
    expect(getRawFwo(f)).toBe('GATC');
    expect(getChannelMap(f)).toEqual({ G: 1, A: 2, T: 3, C: 4 });
  });

  it('maps DATA1..4 by the recorded dyes and DATA9..12 by the turned ones in parseAbif', () => {
    const { data1To4, data9To12, baseOrder } = parseAbif(writeAbif(turnedFile())).chromatogram;
    expect(baseOrder).toBe('CTAG');
    expect(data1To4.G.indexOf(9)).toBe(2);
    expect(data1To4.C.indexOf(5)).toBe(10);
    expect(data9To12.C.indexOf(9)).toBe(9);
    expect(data9To12.G.indexOf(5)).toBe(1);
  });
});

describe('unreverseAbif', () => {
  it('lays every turned part back the way it was recorded', () => {
    const f = readAbif(writeAbif(unreverseAbif(turnedFile())));
    expect(getReverseComplemented(f)).toBe(false);
    expect(getFwo(f)).toBe('GATC');
    expect(Array.from(getDataChannel(f, 9) ?? [])).toEqual([0, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(Array.from(getDataChannel(f, 10) ?? [])).toEqual([0, 0, 0, 8, 0, 7, 0, 0, 0, 0, 0]);
    expect(Array.from(getDataChannel(f, 11) ?? [])).toEqual([0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0]);
    expect(Array.from(getDataChannel(f, 12) ?? [])).toEqual([-1, 0, 0, 0, 0, 0, 0, 0, 0, 5, 0]);
    expect(getSequenceForVersion(f, 2)).toBe('GAATC');
    expect(getConfidencesForVersion(f, 2)).toEqual([50, 40, 30, 20, 10]);
    expect(getPositionsForVersion(f, 2)).toEqual([1, 3, 5, 7, 9]);
    expect(getSequenceForVersion(f, 1)).toBe('GAYC');
    expect(getConfidencesForVersion(f, 1)).toEqual([51, 31, 21, 11]);
    expect(getPositionsForVersion(f, 1)).toEqual([1, 4, 7, 9]);
  });

  it('puts the letter of the highest processed channel at every position again', () => {
    const { baseCalls, chromatogram } = parseAbif(writeAbif(unreverseAbif(turnedFile())));
    const { A, C, G, T } = chromatogram.data9To12;
    const highest = baseCalls?.positions.map(
      p => 'ACGT'[[A, C, G, T].map(c => c[p]).indexOf(Math.max(A[p], C[p], G[p], T[p]))],
    );
    expect(highest?.join('')).toBe('GAATC');
  });

  it('leaves the raw channels and the per-base tags of KB, which were never turned', () => {
    const before = turnedFile();
    const after = unreverseAbif(turnedFile());
    for (const n of [1, 2, 3, 4]) expect(getDataChannel(after, n)).toEqual(getDataChannel(before, n));
    expect(findEntry(after, 'P1AM', 1)?.payload).toEqual(shorts([9, 8, 7, 6, 5]));
  });

  it('does not touch the file it is given, and turns nothing twice', () => {
    const f = turnedFile();
    const once = unreverseAbif(f);
    expect(f).toEqual(turnedFile());
    expect(unreverseAbif(once)).toEqual(once);
  });

  it('drops positions that count from the end of a trace that is not there', () => {
    const f = turnedFile();
    f.entries = f.entries.filter(e => e.tagName !== 'DATA' || e.tagNumber < 9);
    const after = unreverseAbif(f);
    expect(getSequenceForVersion(after, 2)).toBe('GAATC');
    expect(findEntry(after, 'PLOC', 2)).toBeUndefined();
  });

  it.each([
    ['is empty', [9, 10, 11, 12], []],
    ['has channels of different lengths', [10], [0, 0, 0, 7, 0, 8, 0, 0, 0, 0]],
    ['is shorter than the positions', [9, 10, 11, 12], [0, 9, 0, 8, 0, 0]],
  ])('drops positions when the processed trace %s', (_, channels, values) => {
    const f = turnedFile();
    for (const n of channels) setShorts(f, 'DATA', n, values);
    const after = unreverseAbif(f);
    expect(getSequenceForVersion(after, 2)).toBe('GAATC');
    expect(findEntry(after, 'PLOC', 2)).toBeUndefined();
  });

  it('turns the scores and positions of a version that has lost its letters', () => {
    const f = turnedFile();
    f.entries = f.entries.filter(e => e.tagName !== 'PBAS' || e.tagNumber !== 1);
    const after = unreverseAbif(f);
    expect(getConfidencesForVersion(after, 1)).toEqual([51, 31, 21, 11]);
    expect(getPositionsForVersion(after, 1)).toEqual([1, 4, 7, 9]);
  });

  it('keeps scores stored as shorts', () => {
    const f = turnedFile();
    setShorts(f, 'PCON', 2, [10, 20, 30, 40, 50]);
    const after = unreverseAbif(f);
    expect(findEntry(after, 'PCON', 2)?.payload).toEqual(shorts([50, 40, 30, 20, 10]));
    expect(getConfidencesForVersion(after, 2)).toEqual([50, 40, 30, 20, 10]);
  });

  it('drops positions that do not fit into PLOC after the turn', () => {
    const f = turnedFile();
    for (const n of [9, 10, 11, 12]) setShorts(f, 'DATA', n, new Array<number>(70000).fill(0));
    expect(findEntry(unreverseAbif(f), 'PLOC', 2)).toBeUndefined();
  });

  it('leaves nothing of a read whose letters are padding only', () => {
    const f = turnedFile();
    setChars(f, 'PBAS', 2, '\0\0');
    const after = unreverseAbif(f);
    for (const tag of ['PBAS', 'PCON', 'PLOC']) expect(findEntry(after, tag, 2)?.elementCount).toBe(0);
  });

  it('takes the usual order of dyes, GATC as recorded, without FWO_', () => {
    const f = turnedFile();
    f.entries = f.entries.filter(e => e.tagName !== 'FWO_');
    expect([getFwo(f), getRawFwo(f)]).toEqual(['CTAG', 'GATC']);
    const { data1To4, data9To12 } = parseAbif(writeAbif(f)).chromatogram;
    expect([data1To4.G.indexOf(9), data9To12.C.indexOf(9)]).toEqual([2, 9]);
    const after = unreverseAbif(f);
    expect([getFwo(after), getRawFwo(after)]).toEqual(['GATC', 'GATC']);
  });

  it('takes scores and positions of the bases only when PBAS is padded', () => {
    const f = turnedFile();
    setChars(f, 'PBAS', 2, 'GATTC\0');
    setBytes(f, 'PCON', 2, [10, 20, 30, 40, 50, 0]);
    const after = unreverseAbif(f);
    expect(getSequenceForVersion(after, 2)).toBe('GAATC');
    expect(getConfidencesForVersion(after, 2)).toEqual([50, 40, 30, 20, 10]);
  });

  it.each(['basecalled.ab1', 'raw-no-basecalls.ab1', 'revc-flag.ab1'])('keeps %s, not turned, byte for byte', name => {
    const bytes = fixture(name);
    expect(Buffer.compare(Buffer.from(writeAbif(unreverseAbif(readAbif(bytes)))), Buffer.from(bytes))).toBe(0);
    expect(getRawFwo(readAbif(bytes))).toBe(
      asciiString(findEntry(readAbif(bytes), 'FWO_', 1)?.payload ?? new Uint8Array()),
    );
  });
});
