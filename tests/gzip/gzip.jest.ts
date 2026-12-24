import { constants, gzipSync } from 'zlib';
import { detectFormat, gunzip, gunzipHead, GzipError, isGzip, parseBam } from '../../src';

const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString('latin1');
const join = (...parts: Uint8Array[]): Uint8Array => new Uint8Array(Buffer.concat(parts));

const FASTA = '>one\n' + 'ACGTTGCA'.repeat(500) + '\n';

/** The empty block every BAM ends with, as the SAM specification prints it. */
const BGZF_EOF = Buffer.from('1f8b08040000000000ff0600424302001b0003000000000000000000', 'hex');

/** One BGZF block: a gzip member whose extra field `BC` holds its own size less one. */
function bgzfBlock(data: Uint8Array): Uint8Array {
  const plain = gzipSync(data);
  const extra = Buffer.from([6, 0, 0x42, 0x43, 2, 0, 0, 0]);
  extra.writeUInt16LE(plain.length + extra.length - 1, 6);
  const block = Buffer.concat([plain.subarray(0, 10), extra, plain.subarray(10)]);
  block[3] = 0x04;
  return block;
}

/** An inflated BAM with no references and one unmapped read, `r1` = ACGT. */
function smallBam(): Uint8Array {
  const record = Buffer.alloc(32 + 3 + 2 + 4);
  record.writeInt32LE(-1, 0);
  record.writeInt32LE(-1, 4);
  record[8] = 3;
  record.writeUInt16LE(4, 14);
  record.writeInt32LE(4, 16);
  record.writeInt32LE(-1, 20);
  record.writeInt32LE(-1, 24);
  record.write('r1\0', 32, 'latin1');
  record.set([0x12, 0x48, 30, 30, 30, 30], 35);
  const head = Buffer.alloc(16);
  head.write('BAM\x01', 0, 'latin1');
  head.writeInt32LE(record.length, 12);
  return Buffer.concat([head, record]);
}

describe('isGzip', () => {
  it('goes by the first two bytes', () => {
    expect(isGzip(gzipSync(''))).toBe(true);
    expect(isGzip(Buffer.from(FASTA))).toBe(false);
    expect(isGzip(new Uint8Array([0x1f]))).toBe(false);
  });
});

describe('gunzip', () => {
  it('unpacks every kind of block', () => {
    const noise = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 7919 + (i >> 3) * 31) & 0xff));
    for (const data of [Buffer.alloc(0), Buffer.from(FASTA), noise]) {
      for (const options of [{ level: 0 }, { level: 9 }, { strategy: constants.Z_FIXED }]) {
        expect(Buffer.from(gunzip(gzipSync(data, options))).equals(data)).toBe(true);
      }
    }
  });

  it('gives back an array that owns its whole buffer', () => {
    expect(gunzip(gzipSync(FASTA)).buffer.byteLength).toBe(FASTA.length);
  });

  it('reads all the members of files joined together', () => {
    const joined = join(gzipSync('>a\nACGT\n'), gzipSync(''), gzipSync('>b\nTTTT\n'));
    expect(text(gunzip(joined))).toBe('>a\nACGT\n>b\nTTTT\n');
  });

  it('reads a BAM: BGZF blocks with extra fields, cut across a record, and the empty one at the end', () => {
    const bam = smallBam();
    const file = join(bgzfBlock(bam.subarray(0, 30)), bgzfBlock(bam.subarray(30)), BGZF_EOF);
    const bytes = gunzip(file);
    expect(detectFormat(bytes)).toBe('bam');
    expect(parseBam(bytes).map(({ id, sequence }) => ({ id, sequence }))).toEqual([{ id: 'r1', sequence: 'ACGT' }]);
  });

  it('passes over the optional fields of a header', () => {
    const plain = gzipSync(FASTA);
    const fields = Buffer.concat([
      Buffer.from([3, 0, 1, 2, 3]), // extra
      Buffer.from('reads.fa\0a comment\0', 'latin1'),
      Buffer.from([0, 0]), // header checksum
    ]);
    const file = Buffer.concat([plain.subarray(0, 10), fields, plain.subarray(10)]);
    file[3] = 0x02 | 0x04 | 0x08 | 0x10;
    expect(text(gunzip(file))).toBe(FASTA);
  });

  it('reads a view into a larger buffer', () => {
    const file = gzipSync(FASTA);
    const view = join(Buffer.alloc(7, 0xff), file, Buffer.alloc(5, 0xff)).subarray(7, 7 + file.length);
    expect(text(gunzip(view))).toBe(FASTA);
  });

  it('takes zeros after the last member for padding', () => {
    expect(text(gunzip(join(gzipSync(FASTA), Buffer.alloc(100))))).toBe(FASTA);
  });

  it('refuses a file with a wrong checksum, a wrong length, or something else after it', () => {
    const file = gzipSync(FASTA);
    const wrongChecksum = Buffer.from(file);
    wrongChecksum[file.length - 8] ^= 1;
    expect(() => gunzip(wrongChecksum)).toThrow(GzipError);
    const wrongLength = Buffer.from(file);
    wrongLength[file.length - 4] ^= 1;
    expect(() => gunzip(wrongLength)).toThrow(GzipError);
    expect(() => gunzip(join(file, Buffer.from('tail')))).toThrow(GzipError);
  });

  it('refuses a header with fields it does not know', () => {
    const file = Buffer.from(gzipSync(FASTA));
    file[3] = 0x20;
    expect(() => gunzip(file)).toThrow(GzipError);
  });

  it('refuses a file cut off anywhere', () => {
    const file = gzipSync('>one\nACGTTGCATTGACCA\n');
    for (let length = 0; length < file.length; length++) {
      expect(() => gunzip(file.subarray(0, length))).toThrow(GzipError);
    }
  });

  it('never returns another text for a file with one bit flipped', () => {
    const data = '>one\nACGTTGCATTGACCA\n';
    const file = gzipSync(data);
    for (let bit = 0; bit < file.length * 8; bit++) {
      const damaged = Buffer.from(file);
      damaged[bit >> 3] ^= 1 << (bit & 7);
      let result = data;
      try {
        result = text(gunzip(damaged));
      } catch (error) {
        expect(error).toBeInstanceOf(GzipError);
      }
      expect(result).toBe(data);
    }
  });
});

describe('gunzipHead', () => {
  const file = gzipSync(FASTA);

  it('stops at the length asked for', () => {
    const { bytes, complete } = gunzipHead(file, 100);
    expect(text(bytes)).toBe(FASTA.slice(0, 100));
    expect(complete).toBe(false);
  });

  it('says when it is the whole of it, to the byte', () => {
    expect(gunzipHead(file, FASTA.length)).toEqual({ bytes: gunzip(file), complete: true });
    expect(gunzipHead(file, FASTA.length - 1).complete).toBe(false);
  });

  it('goes over from one member to the next', () => {
    const { bytes, complete } = gunzipHead(join(gzipSync('>a\n'), gzipSync('ACGT\n'), BGZF_EOF), 1000);
    expect(text(bytes)).toBe('>a\nACGT\n');
    expect(complete).toBe(true);
  });

  it('gives what a cut-off piece holds', () => {
    const { bytes, complete } = gunzipHead(gzipSync(FASTA, { level: 0 }).subarray(0, 10 + 5 + 300), 100_000);
    expect(text(bytes)).toBe(FASTA.slice(0, 300));
    expect(complete).toBe(false);
  });

  it('gives nothing for what is not gzip inside', () => {
    expect(gunzipHead(new Uint8Array([0x1f, 0x8b, 8, 0, 1, 2]), 100)).toEqual({
      bytes: new Uint8Array(0),
      complete: false,
    });
  });
});
