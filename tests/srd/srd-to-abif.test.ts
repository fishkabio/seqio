import { AbifDirEntry, ParsedAbif, parseAbif } from '../../src/abif';
import { parseSrd } from '../../src/srd';
import { srdToAbif } from '../../src/srd/srd-to-abif';
import { srdBytes, srdPoint } from './srd-fixture';

function convert(points: readonly string[]): ParsedAbif {
  return parseAbif(srdToAbif(parseSrd(srdBytes(points))), 'sample.srd');
}

function entryOf(parsed: ParsedAbif, tag: string, number = 1): AbifDirEntry | undefined {
  return parsed.entries.find(e => e.tag === tag && e.tagNumber === number);
}

function textOf(parsed: ParsedAbif, tag: string, number = 1): string | undefined {
  const decoded = entryOf(parsed, tag, number)?.decoded;
  return decoded?.kind === 'string' ? decoded.value : undefined;
}

/** Two scans of realistic magnitude — the peak (40207) already exceeds int16, so it is scaled down. */
const SMALL = [srdPoint([11763, 16992, 39978, 14671]), srdPoint([11478, 16728, 40207, 14536])];

/** A peak of 4 000 000 — the real-world case that cannot fit int16 unscaled. */
const HUGE = [srdPoint([1_000_000, 2_000_000, 4_000_000, 500_000]), srdPoint([10, 20, 30, 40])];

describe('srdToAbif', () => {
  it('produces a file the ABIF parser accepts', () => {
    const parsed = convert(SMALL);
    expect(parsed.abifVersion).toBe(101);
    expect(parsed.entries.length).toBeGreaterThan(20);
  });

  it('puts the four channels in DATA1..4 under a GATC dye order', () => {
    const parsed = convert(SMALL);
    expect(parsed.chromatogram.baseOrder).toBe('GATC');
    expect(parsed.chromatogram.dataChannels[1]).toHaveLength(2);
    // GATC means DATA1→G, DATA2→A, DATA3→T, DATA4→C.
    const { data1To4 } = parsed.chromatogram;
    expect(data1To4.G).toEqual(parsed.chromatogram.dataChannels[1]);
    expect(data1To4.C).toEqual(parsed.chromatogram.dataChannels[4]);
  });

  it('scales all channels by one common factor so the peak lands on 30000', () => {
    const parsed = convert(HUGE);
    const channels = [1, 2, 3, 4].map(n => parsed.chromatogram.dataChannels[n]);
    expect(Math.max(...channels.flat())).toBe(30000);
    // 4 000 000 → 30000 means a divisor of 133.33; the other channels follow the same ruler.
    expect(channels[0][0]).toBe(Math.round(1_000_000 / (4_000_000 / 30000)));
    expect(channels[1][0]).toBe(Math.round(2_000_000 / (4_000_000 / 30000)));
    expect(channels[3][0]).toBe(Math.round(500_000 / (4_000_000 / 30000)));
  });

  it('records the divisor in Scal', () => {
    const scal = entryOf(convert(HUGE), 'Scal')?.decoded;
    expect(scal?.kind).toBe('number');
    expect(scal?.kind === 'number' ? scal.value : 0).toBeCloseTo(4_000_000 / 30000, 3);
  });

  it('never scales a file up: a divisor below 1 is clamped', () => {
    const parsed = convert([srdPoint([1, 2, 3, 4])]);
    expect(parsed.chromatogram.dataChannels[3]).toEqual([3]);
    const scal = entryOf(parsed, 'Scal')?.decoded;
    expect(scal?.kind === 'number' ? scal.value : 0).toBe(1);
  });

  it('carries the run metadata the viewer shows, taken from SRD rather than boilerplate', () => {
    const { metadata } = convert(SMALL);
    expect(metadata.sampleName).toBe('1_1');
    expect(metadata.tube).toBe('A3');
    expect(metadata.laneNumber).toBe(3);
    expect(metadata.runDate).toBe('2024-05-22');
    // seqio keeps the LAST RUNT it meets, so this is the run's stop time — the same thing it reports
    // for any real .ab1, which also carries RUNT1..4.
    expect(metadata.runTime).toBe('12:16:21');
    expect(metadata.machineName).toBe('Нанофор 5');
    // MODL is deliberately absent so the machine name is what a viewer reports.
    expect(metadata.machineModel).toBeUndefined();
  });

  it('writes both run and collection timestamps into RUND/RUNT 1..4', () => {
    const parsed = convert(SMALL);
    expect(entryOf(parsed, 'RUND', 1)?.preview).toContain('2024-05-22');
    expect(entryOf(parsed, 'RUNT', 2)?.preview).toContain('12:16:21');
    // The fixture has no collection stamps, so 3/4 are absent rather than invented.
    expect(entryOf(parsed, 'RUND', 3)).toBeUndefined();
  });

  it('brings the run, written in UTC, to the local clock of the data collection', () => {
    // As in every file seen: the run in UTC, the collection in the time of the place. Stamps of a real file.
    const collection = [
      '  <DataCollectionStarted>2024-05-22T23:37:11.3483473+03:00</DataCollectionStarted>',
      '  <DataCollectionStopped>2024-05-23T00:16:21.910229+03:00</DataCollectionStopped>',
    ].join('\r\n');
    const source = new TextDecoder()
      .decode(srdBytes(SMALL, collection))
      .replace('2024-05-22T11:13:21.8487813Z', '2024-05-22T20:13:21.8487813Z')
      .replace('2024-05-22T12:16:21.910229Z', '2024-05-22T21:16:21.910229Z');
    const parsed = parseAbif(srdToAbif(parseSrd(new TextEncoder().encode(source))), 'sample.srd');
    const stamp = (n: number): string =>
      `${entryOf(parsed, 'RUND', n)?.preview} ${entryOf(parsed, 'RUNT', n)?.preview}`;
    expect(stamp(1)).toContain('2024-05-22');
    expect(stamp(1)).toContain('23:13:21');
    // Past midnight the day goes along, and the run stops when the collection does.
    expect(stamp(2)).toContain('2024-05-23');
    expect(stamp(2)).toContain('00:16:21');
    expect(stamp(4)).toBe(stamp(2));
    expect(stamp(3)).toContain('23:37:11');
  });

  describe('timestamps', () => {
    const START = '2024-05-22T11:13:21.8487813Z';
    const startOf = (run: string, collection?: string): string | undefined => {
      const extra = collection && `  <DataCollectionStarted>${collection}</DataCollectionStarted>`;
      const source = new TextDecoder().decode(srdBytes(SMALL, extra)).replace(START, run);
      const parsed = parseAbif(srdToAbif(parseSrd(new TextEncoder().encode(source))), 'sample.srd');
      const [date, time] = [entryOf(parsed, 'RUND'), entryOf(parsed, 'RUNT')];
      return date && `${date.preview} ${time?.preview}`;
    };

    it('go over the end of a year, east and west', () => {
      expect(startOf('2024-12-31T22:30:00Z', '2025-01-01T01:40:00+03:00')).toContain('2025-01-01 01:30:00');
      expect(startOf('2025-01-01T02:30:00Z', '2024-12-31T21:40:00-05:00')).toContain('2024-12-31 21:30:00');
    });

    it('stay as written where no offset is stated', () => {
      expect(startOf('2024-12-31T22:30:00Z')).toContain('2024-12-31 22:30:00');
      for (const damaged of [
        '2025-01-01T01:40:00+99:99',
        '2025-01-01T01:40:00+14:30',
        'garbage+03:00',
        '2025-02-29T10:00:00+03:00',
      ]) {
        expect(startOf('2024-12-31T22:30:00Z', damaged)).toContain('2024-12-31 22:30:00');
      }
    });

    it('that do not exist are left out, not rolled over', () => {
      expect(startOf('2025-02-29T10:00:00Z')).toBeUndefined();
      expect(startOf('2025-02-28T25:00:00Z')).toBeUndefined();
      expect(startOf('0024-02-28T10:00:00Z')).toBeUndefined();
      expect(startOf('2025-02-28T10:00:00 or so')).toBeUndefined();
    });
  });

  it('leaves out a setting that was not filled in, instead of a zero', () => {
    const source = new TextDecoder().decode(srdBytes(SMALL)).replace(/<LaserPower>.*?<\/LaserPower>/, '<LaserPower />');
    const parsed = parseAbif(srdToAbif(parseSrd(new TextEncoder().encode(source))), 'sample.srd');
    expect(entryOf(parsed, 'LsrP')).toBeUndefined();
    expect(entryOf(parsed, 'EPVt')).toBeDefined();
  });

  it('maps instrument settings to their ABIF tags with the real values', () => {
    const parsed = convert(SMALL);
    const numberOf = (tag: string): number | undefined => {
      const decoded = entryOf(parsed, tag)?.decoded;
      return decoded?.kind === 'number' ? decoded.value : undefined;
    };
    expect(numberOf('EPVt')).toBe(10500);
    expect(numberOf('InVt')).toBe(2000);
    expect(numberOf('InSc')).toBe(5);
    expect(numberOf('LsrP')).toBe(110);
    expect(numberOf('LNTD')).toBe(36);
    expect(numberOf('NLNE')).toBe(96);
    expect(numberOf('PXLB')).toBe(3);
    expect(numberOf('Tmpr')).toBe(60);
    expect(numberOf('SCAN')).toBe(2);
  });

  it('writes the real dye names, not the ABI boilerplate', () => {
    const parsed = convert(SMALL);
    expect([1, 2, 3, 4].map(n => textOf(parsed, 'DyeN', n))).toEqual(['dR110', 'dR6G', 'dTAMRA', 'dROX']);
    expect(textOf(parsed, 'DySN')).toBe('Syntol-GenSeq');
  });

  it('omits the tags the instrument fills with ABI 3130 boilerplate', () => {
    const parsed = convert(SMALL);
    for (const tag of ['PDMF', 'HCFG', 'RMdX', 'APrX', 'LIMS', 'MODL']) {
      expect(entryOf(parsed, tag)).toBeUndefined();
    }
  });

  it('keeps the whole SRD header verbatim in SrdX1', () => {
    const parsed = convert(SMALL);
    const decoded = entryOf(parsed, 'SrdX')?.decoded;
    const xml = decoded?.kind === 'string' ? decoded.value : '';
    expect(xml.startsWith('<?xml')).toBe(true);
    expect(xml).toContain('<Data />');
    expect(xml).toContain('<TimeStep>250</TimeStep>');
    // Fields with no ABIF home survive here — that is the point of the blob.
    expect(xml).toContain('<UseMatrix>false</UseMatrix>');
  });

  it('keeps per-scan telemetry at full precision, collapsing constant series', () => {
    const varying = [
      srdPoint([1, 2, 3, 4], 'C0="1" Img="1" t="60.5" U="9893" I="57.79" T1="59.3" T2="60.1"'),
      srdPoint([5, 6, 7, 8], 'C0="1" Img="1" t="60.7" U="10501" I="58.52" T1="59.4" T2="60.2"'),
    ];
    const parsed = convert(varying);
    const numbers = (tag: string, number = 1): number[] => {
      const decoded = entryOf(parsed, tag, number)?.decoded;
      if (decoded?.kind === 'numbers') return decoded.value;
      return decoded?.kind === 'number' ? [decoded.value] : [];
    };
    expect(numbers('SrdU')).toEqual([9893, 10501]);
    expect(numbers('SrdI')[1]).toBeCloseTo(58.52, 4);
    expect(numbers('SrdT')[0]).toBeCloseTo(60.5, 4);
    expect(numbers('SrdT', 2)[1]).toBeCloseTo(59.4, 4);
    // C0 never changes, so it is stored once rather than once per scan.
    expect(numbers('SrdC')).toEqual([1]);
  });

  it('records how the file was actually read', () => {
    expect(textOf(convert(SMALL), 'SrdP')).toBe('raw');
    // Asking for processing on a file with no calibration matrix must not label raw samples as
    // processed — the fixture has no <Matrix>, so this is that case.
    const asked = parseAbif(srdToAbif(parseSrd(srdBytes(SMALL)), { reconstruct: true }));
    const decoded = asked.entries.find(e => e.tag === 'SrdP')?.decoded;
    expect(decoded?.kind === 'string' ? decoded.value : '').toBe('raw (no calibration matrix)');
  });

  it('scales by magnitude, so a deep trough cannot clip at the int16 floor', () => {
    // A channel that swings far more negative than positive: the divisor has to follow the trough.
    const swing = [srdPoint([-4_000_000, 1, 1, 1]), srdPoint([500_000, 1, 1, 1])];
    const channel = convert(swing).chromatogram.dataChannels[1];
    expect(Math.min(...channel)).toBe(-30000);
    expect(Math.min(...channel)).toBeGreaterThan(-32768);
  });

  it('reports no basecalls — an SRD carries none', () => {
    const parsed = convert(SMALL);
    expect(parsed.baseCalls).toBeUndefined();
    expect(parsed.baseCallVariants).toEqual([]);
    expect(parsed.chromatogram.data9To12.A).toEqual([]);
  });
});
