import { readFileSync } from 'fs';
import { join } from 'path';
import { gunzip } from '../../src/gzip';
import { parseBamAlignments, parseSamAlignments, SAM_FLAGS } from '../../src/sam';

const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(join(__dirname, '../fixtures/sam', name)));

const sam = (...lines: string[]): string => lines.map(line => line.replace(/ /g, '\t')).join('\n');

describe('parseSamAlignments', () => {
  it('gives the references of the header and where every read lies', () => {
    const { references, records } = parseSamAlignments(
      sam(
        '@HD VN:1.6 SO:coordinate',
        '@SQ SN:plasmid LN:4700',
        '@SQ LN:900 SN:insert',
        'r1 0 plasmid 101 60 2S3M1D2M * 0 0 ACGTACG IIIII#!',
        'r2 16 insert 1 0 4M * 0 0 TTTT *',
      ),
    );
    expect(references).toEqual([
      { name: 'plasmid', length: 4700 },
      { name: 'insert', length: 900 },
    ]);
    expect(records).toEqual([
      {
        name: 'r1',
        flag: 0,
        referenceName: 'plasmid',
        start: 100,
        cigar: '2S3M1D2M',
        sequence: 'ACGTACG',
        qualities: [40, 40, 40, 40, 40, 2, 0],
      },
      { name: 'r2', flag: SAM_FLAGS.reverse, referenceName: 'insert', start: 0, cigar: '4M', sequence: 'TTTT' },
    ]);
  });

  it('keeps every record, whatever its kind, and tells the mates of a pair apart', () => {
    const { records } = parseSamAlignments(
      sam(
        'p 77 * 0 0 * * 0 0 ACGT IIII',
        'p 141 * 0 0 * * 0 0 GGCC IIII',
        's 256 ref 5 0 4M * 0 0 * *',
        'too short 0 ref',
      ),
    );
    expect(
      records.map(({ name, flag, referenceName, start, cigar, sequence }) => [
        name,
        flag & SAM_FLAGS.unmapped,
        flag & SAM_FLAGS.secondary,
        referenceName,
        start,
        cigar,
        sequence,
      ]),
    ).toEqual([
      ['p/1', SAM_FLAGS.unmapped, 0, null, -1, '*', 'ACGT'],
      ['p/2', SAM_FLAGS.unmapped, 0, null, -1, '*', 'GGCC'],
      ['s', 0, SAM_FLAGS.secondary, 'ref', 4, '4M', ''],
    ]);
  });
});

/** One record in BAM's layout; the lengths can be made to lie. */
function bamRecord(fields: {
  name: string;
  flag: number;
  refId: number;
  pos: number;
  cigar: readonly (readonly [number, string])[];
  seq: string;
  quals: readonly number[];
  statedLength?: number;
}): number[] {
  const name = [...new TextEncoder().encode(fields.name), 0];
  const body = new Uint8Array(
    32 + name.length + fields.cigar.length * 4 + ((fields.seq.length + 1) >> 1) + fields.quals.length,
  );
  const view = new DataView(body.buffer);
  view.setInt32(0, fields.refId, true);
  view.setInt32(4, fields.pos, true);
  view.setUint8(8, name.length);
  view.setUint16(12, fields.cigar.length, true);
  view.setUint16(14, fields.flag, true);
  view.setInt32(16, fields.statedLength ?? fields.seq.length, true);
  body.set(name, 32);
  let at = 32 + name.length;
  for (const [length, op] of fields.cigar) {
    view.setUint32(at, (length << 4) | 'MIDNSHP=X'.indexOf(op), true);
    at += 4;
  }
  [...fields.seq].forEach((base, i) => {
    body[at + (i >> 1)] |= '=ACMGRSVTWYHKDBN'.indexOf(base) << (i & 1 ? 0 : 4);
  });
  body.set(fields.quals, at + ((fields.seq.length + 1) >> 1));
  const size = new Uint8Array(new Int32Array([body.length]).buffer);
  return [...size, ...body];
}

const int32 = (value: number): number[] => [...new Uint8Array(new Int32Array([value]).buffer)];
const bamFile = (...records: number[][]): Uint8Array =>
  Uint8Array.from([
    0x42,
    0x41,
    0x4d,
    1,
    ...int32(0),
    ...int32(1),
    ...int32(4),
    0x72,
    0x65,
    0x66,
    0,
    ...int32(500),
    ...records.flat(),
  ]);

describe('parseBamAlignments', () => {
  it('reads from a BAM written by htslib what its SAM says', () => {
    const bam = parseBamAlignments(gunzip(fixture('two-references.bam')));
    expect(bam).toEqual(parseSamAlignments(fixture('two-references.sam')));
    expect(bam.references.length).toBe(2);
    expect(bam.records.length).toBe(16);
  });

  it('decodes every operation, an odd number of bases and their scores', () => {
    const cigar = [...'HSM=XIDNPMSH'].map((op, i) => [i + 1, op] as const);
    const bam = bamFile(
      bamRecord({ name: 'all', flag: 16, refId: 0, pos: 41, cigar, seq: 'ACGTN', quals: [0, 1, 40, 93, 2] }),
      bamRecord({ name: 'bare', flag: 4, refId: -1, pos: -1, cigar: [], seq: 'RY', quals: [255, 255] }),
    );
    expect(parseBamAlignments(bam)).toEqual({
      references: [{ name: 'ref', length: 500 }],
      records: [
        {
          name: 'all',
          flag: 16,
          referenceName: 'ref',
          start: 41,
          cigar: '1H2S3M4=5X6I7D8N9P10M11S12H',
          sequence: 'ACGTN',
          qualities: [0, 1, 40, 93, 2],
        },
        { name: 'bare', flag: 4, referenceName: null, start: -1, cigar: '*', sequence: 'RY' },
      ],
    });
  });

  it('leaves out a record that does not hold what it states, and reads the next one', () => {
    const read = { flag: 0, refId: 0, pos: 0, cigar: [[4, 'M']] as const, seq: 'ACGT', quals: [9, 9, 9, 9] };
    const bam = bamFile(
      bamRecord({ ...read, name: 'liar', statedLength: 4000 }),
      bamRecord({ ...read, name: 'negative', statedLength: -5 }),
      bamRecord({ ...read, name: 'sound' }),
    );
    expect(parseBamAlignments(bam).records.map(({ name }) => name)).toEqual(['sound']);
    // Cut off in the middle of the last record.
    expect(parseBamAlignments(bam.subarray(0, bam.length - 3)).records).toEqual([]);
  });
});
