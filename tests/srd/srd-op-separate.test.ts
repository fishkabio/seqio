import { findEntry, readAbif } from '../../src/abif';
import { canSeparateDyes, convertSrdToAbif, separateDyes } from '../../src/srd';
import { srdBytes, srdPoint } from './srd-fixture';

/** A matrix as the instrument writes it, at the top level of the document. */
const MATRIX = [
  [1, 0.4, 0.1, 0],
  [0.5, 1, 0.3, 0],
  [0.2, 0.4, 1, 0.2],
  [0.1, 0.2, 0.5, 1],
];
const CALIBRATION = `  <Matrix>${MATRIX.map(row => `<ArrayOfDouble>${row.map(v => `<double>${v}</double>`).join('')}</ArrayOfDouble>`).join('')}</Matrix>`;
const POINTS = Array.from({ length: 50 }, (_, scan) =>
  srdPoint([0, 1, 2, 3].map(channel => 20_000 + 3_000_000 * (scan === 10 + 8 * channel ? 1 : 0) + 7 * scan * channel)),
);

describe('separateDyes', () => {
  it('makes of a file opened as recorded what processing at once would have given, to the byte', () => {
    const srd = srdBytes(POINTS, CALIBRATION);
    const recorded = readAbif(convertSrdToAbif(srd, { reconstruct: false }));
    expect(canSeparateDyes(recorded)).toBe(true);
    expect(separateDyes(recorded)).toEqual(convertSrdToAbif(srd, { reconstruct: true }));
  });

  it('works from the exact channels, which only a file opened as recorded keeps', () => {
    const srd = srdBytes(POINTS, CALIBRATION);
    expect(findEntry(readAbif(convertSrdToAbif(srd)), 'SrdR', 4)?.elementCount).toBe(50);
    expect(findEntry(readAbif(convertSrdToAbif(srd, { reconstruct: true })), 'SrdR', 4)).toBeUndefined();
  });

  it('does not separate twice', () => {
    const processed = readAbif(convertSrdToAbif(srdBytes(POINTS, CALIBRATION), { reconstruct: true }));
    expect(canSeparateDyes(processed)).toBe(false);
    expect(separateDyes(processed)).toBeUndefined();
  });

  it('gives nothing without a matrix', () => {
    const recorded = readAbif(convertSrdToAbif(srdBytes(POINTS)));
    expect(canSeparateDyes(recorded)).toBe(false);
    expect(separateDyes(recorded)).toBeUndefined();
  });
});
