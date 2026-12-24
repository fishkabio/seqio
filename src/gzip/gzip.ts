/**
 * The gzip wrapper (RFC 1952) sequence files come in: `.fastq.gz`, `.gb.gz`, BAM, whatever `bgzip`
 * wrote. A gzip file is one or more members, and all of them are read: BGZF is nothing but a long row
 * of small ones, and files joined with `cat a.gz b.gz` are gzip too.
 */
import { ByteSink, inflate, InflateError } from './inflate';

/** Thrown for a file that starts as gzip and cannot be unpacked to its end. */
export class GzipError extends Error {
  constructor(reason: string) {
    super(`Damaged gzip file: ${reason}`);
    this.name = 'GzipError';
  }
}

/** Bits of the FLG byte of a member header: the optional fields that follow. */
const FLAG_HEADER_CRC = 0x02;
const FLAG_EXTRA = 0x04;
const FLAG_NAME = 0x08;
const FLAG_COMMENT = 0x10;
/** Fields nobody has defined: with one of them there is no telling where the data starts. */
const FLAGS_RESERVED = 0xe0;
const FIXED_HEADER_BYTES = 10;
const TRAILER_BYTES = 8;
/** Most room made for the output in advance; what does not fit makes its own as it comes. */
const MAX_INITIAL_BYTES = 64 * 1024 * 1024;

/** Whether the bytes start as gzip does. The content alone decides: the name of a file says nothing. */
export function isGzip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Unpacks a gzip file: every member of it, one after another.
 *
 * The length and the checksum of each member are compared with what the file says, so a damaged file
 * is never returned as if it were whole. Zeros after the last member are padding and are passed over.
 * @throws GzipError when the file is damaged, cut off, or followed by something that is not gzip.
 */
export function gunzip(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const sink = new ByteSink(Math.min(bytes.length * 4, MAX_INITIAL_BYTES));
  readMembers(bytes, sink);
  return sink.bytes.slice(0, sink.length);
}

/**
 * Unpacks the beginning of a gzip file, to tell what is inside without unpacking all of it.
 *
 * `bytes` may be a cut-off piece of the file, and damage is not reported: what was read before it is
 * returned. `complete` is true when the bytes given were unpacked to their very end.
 */
export function gunzipHead(
  bytes: Uint8Array,
  maxLength: number,
): { bytes: Uint8Array<ArrayBuffer>; complete: boolean } {
  const sink = new ByteSink(maxLength, maxLength + 1);
  let complete = false;
  try {
    readMembers(bytes, sink);
    complete = sink.length <= maxLength;
  } catch (error) {
    if (!(error instanceof GzipError)) throw error;
  }
  return { bytes: sink.bytes.slice(0, Math.min(sink.length, maxLength)), complete };
}

/** Reads members until the input ends or the sink is full. */
function readMembers(bytes: Uint8Array, sink: ByteSink): void {
  let position = 0;
  do {
    position = readMember(bytes, position, sink);
  } while (!sink.full && !isPadding(bytes, position));
}

/** Whether there is nothing but zeros from here on: what tape blocks and some disks leave behind. */
function isPadding(bytes: Uint8Array, position: number): boolean {
  while (position < bytes.length && bytes[position] === 0) position++;
  return position === bytes.length;
}

/** Reads one member and returns where the next one starts. */
function readMember(bytes: Uint8Array, start: number, sink: ByteSink): number {
  const dataStart = skipHeader(bytes, start);
  const from = sink.length;
  let end: number;
  try {
    end = inflate(bytes, dataStart, sink);
  } catch (error) {
    throw error instanceof InflateError ? new GzipError(error.message) : error;
  }
  if (sink.full) return end;
  if (end + TRAILER_BYTES > bytes.length) throw new GzipError('the data is cut off');
  const trailer = new DataView(bytes.buffer, bytes.byteOffset + end, TRAILER_BYTES);
  const member = sink.bytes.subarray(from, sink.length);
  if (trailer.getUint32(0, true) !== crc32(member)) throw new GzipError('the checksum does not match');
  // The length is stored modulo 2^32.
  if (trailer.getUint32(4, true) !== member.length >>> 0) throw new GzipError('the length does not match');
  return end + TRAILER_BYTES;
}

/** Checks the header of a member and returns where its compressed data starts. */
function skipHeader(bytes: Uint8Array, start: number): number {
  if (bytes.length > start + 1 && !(bytes[start] === 0x1f && bytes[start + 1] === 0x8b)) {
    throw new GzipError('it goes on with something that is not gzip');
  }
  if (start + FIXED_HEADER_BYTES > bytes.length) throw new GzipError('the data is cut off');
  if (bytes[start + 2] !== 8) throw new GzipError('unknown compression method');
  const flags = bytes[start + 3];
  if (flags & FLAGS_RESERVED) throw new GzipError('unknown header fields');
  let position = start + FIXED_HEADER_BYTES;
  if (flags & FLAG_EXTRA) position += 2 + (bytes[position] | (bytes[position + 1] << 8));
  if (flags & FLAG_NAME) position = afterZero(bytes, position);
  if (flags & FLAG_COMMENT) position = afterZero(bytes, position);
  if (flags & FLAG_HEADER_CRC) position += 2;
  return position;
}

/** The position after the zero that ends a text field. */
function afterZero(bytes: Uint8Array, position: number): number {
  const zero = bytes.indexOf(0, position);
  return zero < 0 ? bytes.length : zero + 1;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  return crc;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
  return ~crc >>> 0;
}
