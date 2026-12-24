/**
 * DEFLATE decompression (RFC 1951): one compressed stream inside a larger input.
 *
 * Written here and not left to the platform because of what gzip files in this field look like: BAM
 * and everything `bgzip` writes are thousands of gzip members one after another, and to go on to the
 * next member one has to know where the stream before it ended. `DecompressionStream` does not say;
 * in a browser it fails on the first byte after the first member.
 */

/** What is wrong with compressed data that cannot be read to its end. */
export class InflateError extends Error {}

/** Longest Huffman code DEFLATE allows. */
const MAX_CODE_BITS = 15;
/** Longest copy one length/distance pair makes. */
const MAX_COPY = 258;
/** Symbol of the literal/length alphabet that ends a block. */
const END_OF_BLOCK = 256;

// Length symbols 257..285 and distance symbols 0..29: a base value, and how many extra bits add to it.
const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
  8193, 12289, 16385, 24577,
];
const DISTANCE_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
/** The order in which a dynamic block lists the lengths of the codes its own code lengths are written in. */
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** A Huffman code as a table: indexed by the next `bits` bits, an entry is `symbol << 4 | code length`. */
interface HuffmanTable {
  readonly entries: Uint16Array;
  readonly bits: number;
}

/** Output that grows as it is written, shared by the members of one file. */
export class ByteSink {
  bytes: Uint8Array<ArrayBuffer>;
  length = 0;

  /** @param limit Inflating stops once this much is there; it may be passed by one copy. */
  constructor(
    expected: number,
    readonly limit = Infinity,
  ) {
    this.bytes = new Uint8Array(Math.max(expected, 1024) + MAX_COPY);
  }

  get full(): boolean {
    return this.length >= this.limit;
  }

  /** Makes room for this many more bytes. */
  reserve(more: number): void {
    const needed = this.length + more;
    if (needed <= this.bytes.length) return;
    const grown = new Uint8Array(Math.max(needed, this.bytes.length * 2));
    grown.set(this.bytes.subarray(0, this.length));
    this.bytes = grown;
  }
}

/**
 * Inflates the stream that starts at `start`, appending to the sink; returns where the stream ended.
 * Returns early, with the position meaning nothing, when the sink is full.
 * @throws InflateError when the data is damaged or cut off; the sink keeps what was read before that.
 */
export function inflate(input: Uint8Array, start: number, sink: ByteSink): number {
  const reader = new BitReader(input, start);
  // A copy never reaches behind the start of its own stream.
  const origin = sink.length;
  let last = false;
  while (!last && !sink.full) {
    last = reader.read(1) === 1;
    const type = reader.read(2);
    if (type === 0) copyStored(reader, sink);
    else if (type === 1) inflateBlock(reader, sink, origin, FIXED_LITERALS, FIXED_DISTANCES);
    else if (type === 2) {
      const { literals, distances } = readTables(reader);
      inflateBlock(reader, sink, origin, literals, distances);
    } else throw new InflateError('unknown block type');
  }
  return reader.byteEnd();
}

/** Bits of the input, least significant first. */
class BitReader {
  buffer = 0;
  count = 0;

  constructor(
    readonly input: Uint8Array,
    public position: number,
  ) {}

  /** Reads up to 16 bits as a number. */
  read(bits: number): number {
    while (this.count < bits) {
      if (this.position >= this.input.length) throw new InflateError('the data is cut off');
      this.buffer |= this.input[this.position++] << this.count;
      this.count += 8;
    }
    const value = this.buffer & ((1 << bits) - 1);
    this.buffer >>>= bits;
    this.count -= bits;
    return value;
  }

  /** Decodes one symbol. */
  symbol({ entries, bits }: HuffmanTable): number {
    while (this.count < bits && this.position < this.input.length) {
      this.buffer |= this.input[this.position++] << this.count;
      this.count += 8;
    }
    const entry = entries[this.buffer & ((1 << bits) - 1)];
    const length = entry & 15;
    if (length === 0) throw new InflateError('invalid code');
    if (length > this.count) throw new InflateError('the data is cut off');
    this.buffer >>>= length;
    this.count -= length;
    return entry >> 4;
  }

  /** Drops the rest of the byte being read, gives back whole bytes read ahead, and returns the position. */
  byteEnd(): number {
    this.position -= this.count >> 3;
    this.buffer = 0;
    this.count = 0;
    return this.position;
  }
}

/** Copies a block that was stored without compression. */
function copyStored(reader: BitReader, sink: ByteSink): void {
  const at = reader.byteEnd();
  const { input } = reader;
  if (at + 4 > input.length) throw new InflateError('the data is cut off');
  const length = input[at] | (input[at + 1] << 8);
  const check = input[at + 2] | (input[at + 3] << 8);
  if ((length ^ check) !== 0xffff) throw new InflateError('damaged block length');
  const block = input.subarray(at + 4, at + 4 + length);
  sink.reserve(block.length);
  sink.bytes.set(block, sink.length);
  sink.length += block.length;
  reader.position = at + 4 + block.length;
  if (block.length < length) throw new InflateError('the data is cut off');
}

/**
 * Inflates one block of Huffman codes. The bit buffer is kept in local variables: this loop is where
 * all the time goes. A symbol with its extra bits takes 15 + 13 bits at most, and the buffer is
 * topped up to 25 or more; so it is topped up before each of the three things a step reads.
 */
function inflateBlock(
  reader: BitReader,
  sink: ByteSink,
  origin: number,
  literals: HuffmanTable,
  distances: HuffmanTable,
): void {
  const { input } = reader;
  const literalMask = (1 << literals.bits) - 1;
  const distanceMask = (1 << distances.bits) - 1;
  let { position, buffer, count } = reader;
  let out = sink.bytes;
  let length = sink.length;
  // Past the end of the input the buffer is filled with zeros, and `count` goes on being honest: a
  // step that used bits which were not there leaves it negative.
  try {
    for (;;) {
      while (count <= 24 && position < input.length) {
        buffer |= input[position++] << count;
        count += 8;
      }
      const literal = literals.entries[buffer & literalMask];
      const literalBits = literal & 15;
      if (literalBits === 0) throw new InflateError('invalid code');
      buffer >>>= literalBits;
      count -= literalBits;
      if (count < 0) throw new InflateError('the data is cut off');
      const symbol = literal >> 4;

      if (length + MAX_COPY > out.length) {
        sink.length = length;
        sink.reserve(MAX_COPY);
        out = sink.bytes;
      }
      if (symbol < END_OF_BLOCK) {
        out[length++] = symbol;
        if (length >= sink.limit) return;
        continue;
      }
      if (symbol === END_OF_BLOCK) return;

      const lengthIndex = symbol - END_OF_BLOCK - 1;
      if (lengthIndex >= LENGTH_BASE.length) throw new InflateError('invalid length');
      const lengthExtra = LENGTH_EXTRA[lengthIndex];
      // At least 10 bits are left of the 25: enough for the 5 extra ones a length has at most.
      const copyLength = LENGTH_BASE[lengthIndex] + (buffer & ((1 << lengthExtra) - 1));
      buffer >>>= lengthExtra;
      count -= lengthExtra;
      if (count < 0) throw new InflateError('the data is cut off');

      while (count <= 24 && position < input.length) {
        buffer |= input[position++] << count;
        count += 8;
      }
      const distance = distances.entries[buffer & distanceMask];
      const distanceBits = distance & 15;
      if (distanceBits === 0) throw new InflateError('invalid code');
      buffer >>>= distanceBits;
      count -= distanceBits;
      if (count < 0) throw new InflateError('the data is cut off');
      const distanceIndex = distance >> 4;
      if (distanceIndex >= DISTANCE_BASE.length) throw new InflateError('invalid distance');
      while (count <= 24 && position < input.length) {
        buffer |= input[position++] << count;
        count += 8;
      }
      const distanceExtra = DISTANCE_EXTRA[distanceIndex];
      const back = DISTANCE_BASE[distanceIndex] + (buffer & ((1 << distanceExtra) - 1));
      buffer >>>= distanceExtra;
      count -= distanceExtra;
      if (count < 0) throw new InflateError('the data is cut off');

      if (back > length - origin) throw new InflateError('invalid distance');
      // Byte by byte: a copy may overlap what it is writing, which is how a run is spelled.
      for (let from = length - back, end = length + copyLength; length < end; ) out[length++] = out[from++];
      if (length >= sink.limit) return;
    }
  } finally {
    sink.length = length;
    reader.position = position;
    reader.buffer = buffer;
    reader.count = count;
  }
}

/** Reads the two Huffman codes a dynamic block opens with. */
function readTables(reader: BitReader): { literals: HuffmanTable; distances: HuffmanTable } {
  const literalCount = reader.read(5) + 257;
  const distanceCount = reader.read(5) + 1;
  const orderCount = reader.read(4) + 4;
  const orderLengths = new Uint8Array(CODE_LENGTH_ORDER.length);
  for (let i = 0; i < orderCount; i++) orderLengths[CODE_LENGTH_ORDER[i]] = reader.read(3);
  const codeLengths = buildTable(orderLengths);

  // One run of lengths for both alphabets: a repeat may cross from the first into the second.
  const total = literalCount + distanceCount;
  const lengths = new Uint8Array(total);
  let at = 0;
  while (at < total) {
    const symbol = reader.symbol(codeLengths);
    if (symbol < 16) {
      lengths[at++] = symbol;
      continue;
    }
    if (symbol === 16 && at === 0) throw new InflateError('nothing to repeat');
    const value = symbol === 16 ? lengths[at - 1] : 0;
    const repeat = symbol === 16 ? 3 + reader.read(2) : symbol === 17 ? 3 + reader.read(3) : 11 + reader.read(7);
    if (at + repeat > total) throw new InflateError('too many code lengths');
    lengths.fill(value, at, at + repeat);
    at += repeat;
  }
  return {
    literals: buildTable(lengths.subarray(0, literalCount)),
    distances: buildTable(lengths.subarray(literalCount)),
  };
}

/** Builds the lookup table of the canonical Huffman code with these code lengths (0 = unused symbol). */
function buildTable(lengths: Uint8Array): HuffmanTable {
  const counts = new Uint16Array(MAX_CODE_BITS + 1);
  for (const length of lengths) counts[length]++;
  counts[0] = 0;
  let bits = MAX_CODE_BITS;
  while (bits > 1 && counts[bits] === 0) bits--;

  const nextCode = new Uint16Array(MAX_CODE_BITS + 2);
  let code = 0;
  for (let length = 1; length <= bits; length++) {
    code = (code + counts[length - 1]) << 1;
    nextCode[length] = code;
    if (code + counts[length] > 1 << length) throw new InflateError('invalid code lengths');
  }

  // A code with places left over is allowed; an entry nobody filled stays 0, which no symbol gives.
  const entries = new Uint16Array(1 << bits);
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol];
    if (length === 0) continue;
    const reversed = reverseBits(nextCode[length]++, length);
    for (let index = reversed; index < entries.length; index += 1 << length) entries[index] = (symbol << 4) | length;
  }
  return { entries, bits };
}

/** Huffman codes are packed most significant bit first, the opposite of everything else in the stream. */
function reverseBits(code: number, length: number): number {
  let reversed = 0;
  for (let i = 0; i < length; i++) {
    reversed = (reversed << 1) | (code & 1);
    code >>= 1;
  }
  return reversed;
}

const FIXED_LITERALS = buildTable(
  new Uint8Array(288).fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280, 288),
);
const FIXED_DISTANCES = buildTable(new Uint8Array(32).fill(5));
