/**
 * Turn the raw SRD channels into a readable chromatogram, the way the instrument does for the `.ab1`
 * it writes alongside.
 *
 * Two steps, in this order:
 *
 * 1. **Spectral separation.** Each dye's emission leaks into all four detection windows, so a raw
 *    channel is a mixture, not a dye. The file carries the leak matrix in its top-level `<Matrix>`
 *    (4×4, unit diagonal), oriented as `raw = M · dyes` — row `i` is how window `i` sees each of the
 *    four dyes — so multiplying by its inverse recovers the dyes. The orientation is not documented
 *    but is settled empirically: against the paired `.ab1`, `inv(M)` scores 0.99 per channel where
 *    `inv(Mᵀ)` scores 0.18–0.98. Without this step the four traces are near-copies of each other —
 *    average |r| between channels is about 0.8 raw versus 0.2 after.
 * 2. **Background.** What remains is a slowly drifting pedestal (dark current, scattered light). It is
 *    estimated per channel as a low percentile over a sliding window and subtracted. This is a lower
 *    envelope, not an unbiased estimate of the pedestal: for symmetric noise the 5th percentile sits
 *    about 1.6σ below it, so a quiet stretch lands slightly above zero and weak peaks read slightly
 *    tall. At this instrument's noise (~200 raw units) that is a couple of hundred units against peaks
 *    in the millions — irrelevant for viewing, worth knowing before anyone reads absolute heights off
 *    it. The window is wide enough (401 scans) that a Sanger peak never fills 95% of it.
 *
 * Doing separation first measurably beats the reverse order: checked against the instrument's own
 * `.ab1` on 6 paired files, per-channel correlation is 0.98–0.999 on four of them and 0.76–0.92 on the
 * two whose paired `.ab1` is itself heavily clipped. The residual gap is the instrument's undocumented
 * panel/shutter correction, which the file does not describe.
 */

import { childElement } from './mini-xml';
import { SrdDocument } from './srd-format';

/** Sliding-window width, in scans, for the background estimate. */
const BACKGROUND_WINDOW = 401;

/** Percentile taken as "background" inside the window — low enough to sit under the peaks. */
const BACKGROUND_PERCENTILE = 5;

/** Window positions are evaluated this many times per window and interpolated between. */
const BACKGROUND_STEPS = 8;

/**
 * How many times the inverse of a matrix may blow up a relative error. The matrices of real files are at 2 to 12; far
 * above that two dyes are all but one, and what comes out of the separation is noise.
 */
const WORST_CONDITION = 100;

/** Number of dye channels; the spectral matrix is square over these. */
const CHANNELS = 4;

/**
 * The dye-crosstalk matrix: the four `ArrayOfDouble` rows of the document's top-level `<Matrix>`.
 *
 * Not to be confused with the two other calibration blocks in the same file: `<Parameters><Matrix>` is
 * a 6×6 of zeros that goes with `UseMatrix=false`, and `<SpectrCalibration>` holds four 320-point dye
 * spectra across the camera. Only the top-level 4×4 reproduces what the instrument's `.ab1` shows.
 */
export function spectralMatrix(doc: Pick<SrdDocument, 'root'>): number[][] | undefined {
  const matrix = childElement(doc.root, 'Matrix');
  if (!matrix) return undefined;
  // An empty value is a missing one: `Number('')` would make a zero of it.
  const rows = matrix.children.map(array =>
    array.children.map(({ text }) => (text.trim() === '' ? Number.NaN : Number(text))),
  );
  const isWhole = rows.length === CHANNELS && rows.every(r => r.length === CHANNELS && r.every(Number.isFinite));
  return isWhole ? rows : undefined;
}

/** Whether this document carries what {@link reconstructChannels} needs. */
export function canReconstruct(doc: Pick<SrdDocument, 'root'>): boolean {
  const matrix = spectralMatrix(doc);
  return matrix !== undefined && invert(matrix) !== undefined;
}

/** The four channels as recorded. */
interface RawChannels {
  readonly channels: readonly ArrayLike<number>[];
}

/** Result of {@link reconstructChannels} — the channels plus whether processing actually happened. */
export interface Reconstruction {
  readonly channels: number[][];
  /** False when the file had no invertible matrix, so the channels came back raw. */
  readonly applied: boolean;
}

/**
 * Separate the dyes and remove the background. Falls back to the raw channels when the file has no
 * invertible matrix — a caller that asked for processing gets the best available answer rather than an
 * error, and `applied` says which it got so nothing mislabels raw data as processed.
 */
export function reconstructChannels(doc: Pick<SrdDocument, 'root'> & RawChannels): Reconstruction {
  const matrix = spectralMatrix(doc);
  const inverse = matrix ? invert(matrix) : undefined;
  if (!inverse) return { channels: doc.channels.map(channel => Array.from(channel)), applied: false };

  const separated = unmix(doc.channels, inverse);
  const channels = separated.map(channel => {
    const background = slidingBackground(channel);
    return channel.map((value, i) => value - background[i]);
  });
  return { channels, applied: true };
}

/** Apply the inverse matrix — `dyes = inv(M) · raw`, i.e. `out[i] = Σ_j inverse[i][j] · raw[j]`. */
function unmix(channels: readonly ArrayLike<number>[], inverse: number[][]): number[][] {
  const scans = channels[0]?.length ?? 0;
  const out = Array.from({ length: CHANNELS }, () => new Array<number>(scans));
  for (let scan = 0; scan < scans; scan++) {
    for (let dye = 0; dye < CHANNELS; dye++) {
      let sum = 0;
      for (let window = 0; window < CHANNELS; window++) sum += inverse[dye][window] * channels[window][scan];
      out[dye][scan] = sum;
    }
  }
  return out;
}

/**
 * Per-scan background: a low percentile over a window centred on each scan. It is evaluated at every
 * `window / BACKGROUND_STEPS`-th scan and linearly interpolated in between — sampling every scan would
 * cost a sort per sample for a curve that, by construction, only drifts slowly.
 */
function slidingBackground(channel: readonly number[]): number[] {
  const scans = channel.length;
  const step = Math.max(1, Math.floor(BACKGROUND_WINDOW / BACKGROUND_STEPS));
  const half = Math.floor(BACKGROUND_WINDOW / 2);

  const knots: number[] = [];
  const values: number[] = [];
  for (let at = 0; at < scans; at += step) {
    knots.push(at);
    values.push(
      percentile(channel.slice(Math.max(0, at - half), Math.min(scans, at + half + 1)), BACKGROUND_PERCENTILE),
    );
  }
  if (knots[knots.length - 1] !== scans - 1 && scans > 0) {
    knots.push(scans - 1);
    values.push(percentile(channel.slice(Math.max(0, scans - 1 - half)), BACKGROUND_PERCENTILE));
  }

  const background = new Array<number>(scans);
  for (let k = 0; k + 1 < knots.length; k++) {
    const [from, to] = [knots[k], knots[k + 1]];
    const span = to - from;
    for (let i = from; i <= to; i++) {
      background[i] = span === 0 ? values[k] : values[k] + ((values[k + 1] - values[k]) * (i - from)) / span;
    }
  }
  if (knots.length === 1) background.fill(values[0]);
  return background;
}

/** Linear-interpolated percentile of a sample, 0..100. */
function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const position = ((sorted.length - 1) * p) / 100;
  const lower = Math.floor(position);
  const upper = Math.min(sorted.length - 1, lower + 1);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

/**
 * Invert a small square matrix by Gauss-Jordan elimination with partial pivoting. Returns undefined for
 * a singular (or near-singular, see {@link WORST_CONDITION}) matrix rather than producing garbage.
 */
function invert(matrix: readonly number[][]): number[][] | undefined {
  const n = matrix.length;
  const work = matrix.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(work[row][col]) > Math.abs(work[pivot][col])) pivot = row;
    }
    if (work[pivot][col] === 0) return undefined;
    [work[col], work[pivot]] = [work[pivot], work[col]];

    const scale = work[col][col];
    for (let j = col; j < 2 * n; j++) work[col][j] /= scale;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = work[row][col];
      if (factor === 0) continue;
      for (let j = col; j < 2 * n; j++) work[row][j] -= factor * work[col][j];
    }
  }
  const inverse = work.map(row => row.slice(n));
  // Written so that a NaN fails as well.
  return norm(matrix) * norm(inverse) <= WORST_CONDITION ? inverse : undefined;
}

/** The greatest sum of magnitudes in a row. */
function norm(matrix: readonly (readonly number[])[]): number {
  return Math.max(...matrix.map(row => row.reduce((sum, value) => sum + Math.abs(value), 0)));
}
