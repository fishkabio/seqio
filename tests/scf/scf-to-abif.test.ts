import { parseAbif } from '../../src/abif';
import { convertScfToAbif, isScf } from '../../src/scf';

interface Trace {
  readonly version: '2.00' | '3.00';
  readonly sampleSize: 0 | 1 | 2;
  /** A, C, G, T. */
  readonly channels: readonly (readonly number[])[];
  readonly sequence?: string;
  readonly positions?: readonly number[];
  readonly scores?: readonly number[];
  readonly comments?: string;
}

/** Differences of differences, as version 3 stores a channel. */
function deltas(values: readonly number[]): number[] {
  return values.map((v, i) => v - 2 * (values[i - 1] ?? 0) + (values[i - 2] ?? 0));
}

/** Write an SCF file by the description of the format. */
function buildScf({ version, sampleSize, channels, sequence = '', ...rest }: Trace): Uint8Array {
  const { positions = [], scores = [], comments = '' } = rest;
  const [points, n, width] = [channels[0].length, sequence.length, sampleSize || 1];
  const samplesSize = points * 4 * width;
  const buf = new Uint8Array(128 + samplesSize + n * 12 + comments.length);
  const dv = new DataView(buf.buffer);
  const basesAt = 128 + samplesSize;
  const fields: [number, number][] = [
    [0, 0x2e736366],
    [4, points],
    [8, 128],
    [12, n],
    [24, basesAt],
    [28, comments.length],
    [32, basesAt + n * 12],
    [40, sampleSize],
  ];
  for (const [at, value] of fields) dv.setUint32(at, value);
  buf.set(new TextEncoder().encode(version), 36);

  const columns = version === '3.00';
  channels.forEach((channel, k) =>
    (columns ? deltas(channel) : channel).forEach((value, i) => {
      const at = 128 + width * (columns ? k * points + i : i * 4 + k);
      if (width === 2) dv.setUint16(at, value & 0xffff);
      else dv.setUint8(at, value & 0xff);
    }),
  );
  for (let i = 0; i < n; i++) {
    const k = Math.max(0, 'ACGT'.indexOf(sequence[i]));
    dv.setUint32(basesAt + (columns ? i * 4 : i * 12), positions[i] ?? 0);
    buf[basesAt + (columns ? n * (4 + k) + i : i * 12 + 4 + k)] = scores[i] ?? 0;
    buf[basesAt + (columns ? n * 8 + i : i * 12 + 8)] = sequence.charCodeAt(i);
  }
  buf.set(new TextEncoder().encode(comments), basesAt + n * 12);
  return buf;
}

const CHANNELS = [
  [0, 90, 200, 80, 0, 0],
  [3, 0, 0, 40, 251, 30],
  [0, 0, 7, 0, 0, 0],
  [255, 0, 255, 0, 1, 2],
];
const READ = { sequence: 'TAC', positions: [0, 2, 4], scores: [12, 40, 0] };

describe('convertScfToAbif', () => {
  it.each([
    ['3.00', 1],
    ['3.00', 2],
    ['2.00', 1],
    ['2.00', 2],
    // The oldest files do not say how wide a sample is.
    ['2.00', 0],
  ] as const)('keeps the trace, the letters, their peaks and qualities (v%s, %i bytes)', (version, sampleSize) => {
    const { chromatogram, baseCalls, baseCallVariants } = parseAbif(
      convertScfToAbif(buildScf({ version, sampleSize, channels: CHANNELS, ...READ })),
    );
    const [A, C, G, T] = CHANNELS;
    expect(chromatogram.data9To12).toEqual({ A, C, G, T });
    expect(chromatogram.data1To4).toEqual({ A: [], C: [], G: [], T: [] });
    expect(baseCalls).toEqual({ sequence: 'TAC', positions: [0, 2, 4], confidences: [12, 40, 0], pbasVersion: 2 });
    const read = { sequence: 'TAC', positions: [0, 2, 4], confidences: [12, 40, 0] };
    expect(baseCallVariants).toEqual([
      { version: 1, role: 'edited', ...read },
      { version: 2, role: 'called', ...read },
    ]);
  });

  it('brings a signal higher than ABIF can hold down as a whole', () => {
    const channels = [
      [65534, 0],
      [32768, 2],
      [0, 0],
      [100, 4],
    ];
    const { data9To12 } = parseAbif(
      convertScfToAbif(buildScf({ version: '3.00', sampleSize: 2, channels })),
    ).chromatogram;
    expect(data9To12).toEqual({ A: [32767, 0], C: [16384, 1], G: [0, 0], T: [50, 2] });
  });

  it('has no qualities when the scores are not Phred, and N for a dash', () => {
    const read = { ...READ, sequence: 'T-C', scores: [254, 10, 10] };
    const { baseCalls } = parseAbif(
      convertScfToAbif(buildScf({ version: '3.00', sampleSize: 2, channels: CHANNELS, ...read })),
    );
    expect(baseCalls).toEqual({ sequence: 'TNC', positions: [0, 2, 4], confidences: [], pbasVersion: 2 });
  });

  it('keeps the comments, and those ABIF has a place for there as well', () => {
    const comments = 'NAME=clone 7\nMACH=ABI 373A\nLANE=12\nSIGN=A=1,C=2\n\0';
    const { metadata } = parseAbif(
      convertScfToAbif(buildScf({ version: '3.00', sampleSize: 1, channels: CHANNELS, comments })),
    );
    expect(metadata).toEqual({
      sampleName: 'clone 7',
      machineName: 'ABI 373A',
      laneNumber: 12,
      comments: ['NAME=clone 7', 'MACH=ABI 373A', 'LANE=12', 'SIGN=A=1,C=2'],
    });
  });

  it('opens a trace nobody has read the letters of', () => {
    const { baseCalls, chromatogram } = parseAbif(
      convertScfToAbif(buildScf({ version: '3.00', sampleSize: 1, channels: CHANNELS })),
    );
    expect(baseCalls).toBeUndefined();
    expect(chromatogram.data9To12.A).toEqual(CHANNELS[0]);
  });

  it('refuses what is no SCF file, has no trace, or has lost a part of it', () => {
    const scf = buildScf({ version: '3.00', sampleSize: 2, channels: CHANNELS });
    expect(isScf(scf)).toBe(true);
    expect(isScf(scf.subarray(0, 100))).toBe(false);
    expect(() => convertScfToAbif(new TextEncoder().encode('ABIF'))).toThrow('Not an SCF file.');
    expect(() => convertScfToAbif(scf.subarray(0, scf.length - 1))).toThrow('cut short');
    expect(() => convertScfToAbif(buildScf({ version: '3.00', sampleSize: 2, channels: [[], [], [], []] }))).toThrow(
      'no trace',
    );
  });
});
