import { parseSrd } from '../../src/srd';
import { canReconstruct, reconstructChannels, spectralMatrix } from '../../src/srd/srd-op-reconstruct';
import { srdBytes, srdPoint } from './srd-fixture';

/** A 4×4 crosstalk matrix in the shape the instrument writes: unit diagonal, leak below it. */
const MATRIX = [
  [1, 0.4, 0.1, 0],
  [0.5, 1, 0.3, 0],
  [0.2, 0.4, 1, 0.2],
  [0.1, 0.2, 0.5, 1],
];

/** The top-level <Matrix> block, where the instrument keeps its 4x4 crosstalk matrix. */
function calibration(rows: readonly (readonly number[])[]): string {
  const arrays = rows
    .map(
      row =>
        `    <ArrayOfDouble>\r\n${row.map(v => `      <double>${v}</double>`).join('\r\n')}\r\n    </ArrayOfDouble>`,
    )
    .join('\r\n');
  return `  <Matrix>\r\n${arrays}\r\n  </Matrix>`;
}

/**
 * Mix pure dye amounts the way the detector sees them, then add a pedestal — the forward direction of
 * what the reconstruction undoes: `raw = M · dyes`, row `i` being window `i`'s view of the four dyes.
 */
function observe(dyes: readonly number[], pedestal: readonly number[]): number[] {
  return [0, 1, 2, 3].map(window => {
    const mixed = dyes.reduce((sum, amount, dye) => sum + amount * MATRIX[window][dye], 0);
    return Math.round(mixed + pedestal[window]);
  });
}

const PEDESTAL = [10000, 15000, 40000, 14000];

/** 60 scans of flat pedestal with one clean peak per channel, well separated. */
function syntheticRun(): Uint8Array {
  const points: string[] = [];
  for (let scan = 0; scan < 60; scan++) {
    const dyes = [0, 0, 0, 0];
    const peakAt = [10, 25, 40, 52];
    peakAt.forEach((centre, dye) => {
      dyes[dye] += 200000 * Math.exp(-((scan - centre) ** 2) / 8);
    });
    points.push(srdPoint(observe(dyes, PEDESTAL)));
  }
  return srdBytes(points, calibration(MATRIX));
}

describe('spectralMatrix', () => {
  it('reads the 4×4 crosstalk matrix out of the top-level Matrix block', () => {
    const doc = parseSrd(srdBytes([srdPoint([1, 2, 3, 4])], calibration(MATRIX)));
    expect(spectralMatrix(doc)).toEqual(MATRIX);
    expect(canReconstruct(doc)).toBe(true);
  });

  it('takes no matrix with an empty, a missing or a spare value', () => {
    const matrixOf = (block: string): unknown => spectralMatrix(parseSrd(srdBytes([srdPoint([1, 2, 3, 4])], block)));
    expect(matrixOf(calibration(MATRIX).replace('<double>0.3</double>', '<double />'))).toBeUndefined();
    expect(matrixOf(calibration(MATRIX.slice(1)))).toBeUndefined();
    expect(matrixOf(calibration([...MATRIX, [1, 2, 3]]))).toBeUndefined();
  });

  it('does not undo a matrix in which two dyes are all but one', () => {
    const alike = [[1, 0.999, 0, 0], [0.999, 1, 0, 0], ...MATRIX.slice(2)];
    const doc = parseSrd(srdBytes([srdPoint([1, 2, 3, 4])], calibration(alike)));
    expect(canReconstruct(doc)).toBe(false);
    expect(reconstructChannels(doc)).toEqual({ channels: [[1], [2], [3], [4]], applied: false });
  });

  it('reports no matrix when the file has none', () => {
    const doc = parseSrd(srdBytes([srdPoint([1, 2, 3, 4])]));
    expect(spectralMatrix(doc)).toBeUndefined();
    expect(canReconstruct(doc)).toBe(false);
  });

  it('ignores calibration arrays that are not 4 long', () => {
    const doc = parseSrd(
      srdBytes(
        [srdPoint([1, 2, 3, 4])],
        calibration([
          [1, 2, 3],
          [4, 5, 6],
        ]),
      ),
    );
    expect(spectralMatrix(doc)).toBeUndefined();
  });

  it('refuses a singular matrix rather than producing garbage', () => {
    const singular = [
      [1, 1, 1, 1],
      [1, 1, 1, 1],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ];
    const doc = parseSrd(srdBytes([srdPoint([1, 2, 3, 4])], calibration(singular)));
    expect(spectralMatrix(doc)).toEqual(singular);
    expect(canReconstruct(doc)).toBe(false);
  });
});

/**
 * A run longer than the background window (401 scans), with a pedestal that drifts and curves under
 * evenly spaced peaks — this is what actually exercises the sliding estimate and its interpolation;
 * a short run would leave every window covering the whole file.
 */
function driftingRun(): Uint8Array {
  const scans = 1200;
  const points: string[] = [];
  for (let scan = 0; scan < scans; scan++) {
    const dyes = [0, 0, 0, 0];
    // A peak every 30 scans, cycling through the dyes, as a real read looks.
    const centre = Math.round(scan / 30) * 30;
    dyes[Math.round(scan / 30) % 4] = 200000 * Math.exp(-((scan - centre) ** 2) / 8);
    // Drift on the scale a real run shows: a slow climb plus a gentle swing, both far wider than the
    // 401-scan window the estimate slides over.
    const drift = PEDESTAL.map(base => base + scan * 2 + 3000 * Math.sin(scan / 500));
    points.push(srdPoint(observe(dyes, drift)));
  }
  return srdBytes(points, calibration(MATRIX));
}

describe('reconstructChannels', () => {
  it('recovers the dye amounts that produced the observed mixture', () => {
    const doc = parseSrd(syntheticRun());
    const { channels: out } = reconstructChannels(doc);

    // Each channel peaks at its own scan and is near zero at the others' — the mixture is undone.
    const peakAt = [10, 25, 40, 52];
    peakAt.forEach((centre, dye) => {
      expect(out[dye][centre]).toBeGreaterThan(150000);
      peakAt.forEach((other, otherDye) => {
        if (otherDye !== dye) expect(Math.abs(out[dye][other])).toBeLessThan(out[dye][centre] * 0.05);
      });
    });
  });

  it('removes the pedestal, leaving a baseline near zero', () => {
    const { channels: out } = reconstructChannels(parseSrd(syntheticRun()));
    // Scan 0 sits far from every peak, so what is left there is background only.
    out.forEach(channel => expect(Math.abs(channel[0])).toBeLessThan(2000));
  });

  it('tracks a pedestal that drifts and curves across a run longer than the window', () => {
    const { channels: out } = reconstructChannels(parseSrd(driftingRun()));
    // The pedestal climbs by ~2400 across the run and swings by 3000 on top of that; a single constant
    // background would leave the tails thousands of units off zero.
    for (const channel of out) {
      const quiet = channel.filter((_, scan) => scan % 30 === 15); // midway between peaks
      quiet.forEach(value => expect(Math.abs(value)).toBeLessThan(1200));
    }
  });

  it('reports that nothing was applied when the file carries no usable matrix', () => {
    const doc = parseSrd(srdBytes([srdPoint([11763, 16992, 39978, 14671])]));
    expect(reconstructChannels(doc)).toEqual({
      channels: [[11763], [16992], [39978], [14671]],
      applied: false,
    });
  });

  it('drops the crosstalk that makes raw channels near-copies of each other', () => {
    const doc = parseSrd(syntheticRun());
    const before = correlation(doc.channels.map(c => Array.from(c)));
    const after = correlation(reconstructChannels(doc).channels);
    // The synthetic peaks are narrow and far apart, so the raw mirroring here (~0.3) is milder than in
    // a real run (~0.8); what matters is that separation more than halves it.
    expect(before).toBeGreaterThan(0.25);
    expect(after).toBeLessThan(before / 2);
  });
});

/** Mean absolute pairwise correlation between channels — how much they mirror each other. */
function correlation(channels: readonly number[][]): number {
  const centred = channels.map(channel => {
    const mean = channel.reduce((a, b) => a + b, 0) / channel.length;
    return channel.map(v => v - mean);
  });
  const pairs: number[] = [];
  for (let a = 0; a < centred.length; a++) {
    for (let b = a + 1; b < centred.length; b++) {
      const dot = centred[a].reduce((sum, v, i) => sum + v * centred[b][i], 0);
      const norm = Math.sqrt(centred[a].reduce((s, v) => s + v * v, 0) * centred[b].reduce((s, v) => s + v * v, 0));
      pairs.push(norm === 0 ? 0 : Math.abs(dot / norm));
    }
  }
  return pairs.reduce((a, b) => a + b, 0) / pairs.length;
}
