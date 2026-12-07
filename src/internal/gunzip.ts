/**
 * Reading gzip (RFC 1952, RFC 1951). Browsers and Node have readers of their own, but they differ: some know only one
 * member, some do not mind what is behind the last one, or that a file is cut off. This one is the same everywhere, and
 * as strict as the other languages.
 */
import { decodeError } from "./reader.js";

/** What a length symbol (257 and up) stands for: the shortest length, and how many more bits follow. */
const LENGTHS = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LENGTH_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCES = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
  8193, 12289, 16385, 24577,
];
const DISTANCE_BITS = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
/** In which order the lengths of the code for lengths come. */
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const END = 256;

/** What is wrong with gzip data: `cut` when it ends early; `why` says more, for whoever reads the code. */
class Fault extends Error {
  constructor(
    readonly cut: boolean,
    readonly why: string,
  ) {
    super(why);
  }
}

function bad(why: string): Error {
  return new Fault(false, why);
}

function cutOff(): Error {
  return new Fault(true, "it ends early");
}

/** A byte, or a number of a table. The places asked for are there. */
function at(items: ArrayLike<number>, i: number): number {
  return items[i] as number;
}

/** Huffman codes as a table: what the next `bits` bits begin with, as symbol * 16 + length (0: no code). */
interface Codes {
  readonly bits: number;
  readonly table: Uint16Array;
}

/**
 * The codes with these lengths. As in zlib, they must use up all bit patterns; only a single code of one bit may stand
 * alone (not among the code lengths), and there may be none at all.
 */
function codes(lengths: ArrayLike<number>, alone: boolean): Codes {
  const counts = new Uint16Array(16);
  for (let i = 0; i < lengths.length; i++) counts[at(lengths, i)] = at(counts, at(lengths, i)) + 1;
  counts[0] = 0;
  let bits = 15;
  while (bits > 0 && at(counts, bits) === 0) bits--;
  const next = new Uint16Array(17);
  let left = 1;
  for (let n = 1; n <= bits; n++) {
    left = 2 * left - at(counts, n);
    if (left < 0) throw bad("too many codes");
    next[n + 1] = 2 * (at(next, n) + at(counts, n));
  }
  if (left > 0 && bits > 0 && !(alone && bits === 1)) throw bad("codes are missing");
  const table = new Uint16Array(1 << bits);
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const n = at(lengths, symbol);
    if (n === 0) continue;
    const code = at(next, n);
    next[n] = code + 1;
    let first = 0; // the code's bits, from the last to the first
    for (let i = 0; i < n; i++) first |= ((code >> i) & 1) << (n - 1 - i);
    for (let i = first; i < table.length; i += 1 << n) table[i] = symbol * 16 + n;
  }
  return { bits, table };
}

const FIXED = Uint8Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8));
let fixed: readonly [Codes, Codes] | null = null;

/** Reads one member's compressed data. */
class Inflater {
  private held = 0;
  private have = 0;
  private out = new Uint8Array(1 << 16);
  private size = 0;

  constructor(
    private readonly data: Uint8Array,
    private pos: number,
  ) {}

  /** The next `n` bits (at most 16) as a number. */
  private bits(n: number): number {
    while (this.have < n) {
      if (this.pos >= this.data.length) throw cutOff();
      this.held |= at(this.data, this.pos++) << this.have;
      this.have += 8;
    }
    const value = this.held & ((1 << n) - 1);
    this.held >>>= n;
    this.have -= n;
    return value;
  }

  private symbol({ bits, table }: Codes): number {
    while (this.have < bits && this.pos < this.data.length) {
      this.held |= at(this.data, this.pos++) << this.have;
      this.have += 8;
    }
    const found = at(table, this.held & (table.length - 1));
    const n = found & 15;
    if (n === 0) throw bad("no such code");
    this.bits(n); // an error when there are not so many left
    return found >> 4;
  }

  private room(n: number): void {
    if (this.size + n <= this.out.length) return;
    const bigger = new Uint8Array(2 * this.out.length + n);
    bigger.set(this.out.subarray(0, this.size));
    this.out = bigger;
  }

  /** Goes on at the next whole byte; whole bytes that were read too far are given back. */
  private align(): void {
    this.pos -= this.have >> 3;
    this.held = this.have = 0;
  }

  private stored(): void {
    this.align();
    const n = this.bits(16);
    if (n !== (~this.bits(16) & 0xffff)) throw bad("lengths differ");
    const part = this.data.subarray(this.pos, this.pos + n);
    if (part.length < n) throw cutOff();
    this.room(n);
    this.out.set(part, this.size);
    this.size += n;
    this.pos += n;
  }

  private dynamic(): readonly [Codes, Codes] {
    const [literals, distances, lengths] = [this.bits(5) + 257, this.bits(5) + 1, this.bits(4) + 4];
    if (literals > 286 || distances > 30) throw bad("too many symbols");
    const short = new Uint8Array(19);
    for (let i = 0; i < lengths; i++) short[at(ORDER, i)] = this.bits(3);
    const code = codes(short, false);
    const all = new Uint8Array(literals + distances);
    for (let i = 0; i < all.length;) {
      const symbol = this.symbol(code);
      if (symbol < 16) {
        all[i++] = symbol;
        continue;
      }
      if (symbol === 16 && i === 0) throw bad("nothing to repeat");
      const value = symbol === 16 ? at(all, i - 1) : 0;
      const n = symbol === 16 ? 3 + this.bits(2) : symbol === 17 ? 3 + this.bits(3) : 11 + this.bits(7);
      if (i + n > all.length) throw bad("too many lengths");
      all.fill(value, i, i + n);
      i += n;
    }
    if (at(all, END) === 0) throw bad("no end");
    return [codes(all.subarray(0, literals), true), codes(all.subarray(literals), true)];
  }

  private block([literals, distances]: readonly [Codes, Codes]): void {
    for (;;) {
      const symbol = this.symbol(literals);
      if (symbol === END) return;
      if (symbol < END) {
        this.room(1);
        this.out[this.size++] = symbol;
        continue;
      }
      const l = symbol - END - 1;
      if (l >= LENGTHS.length) throw bad("no such length");
      const n = at(LENGTHS, l) + this.bits(at(LENGTH_BITS, l));
      const d = this.symbol(distances);
      if (d >= DISTANCES.length) throw bad("no such distance");
      const back = at(DISTANCES, d) + this.bits(at(DISTANCE_BITS, d));
      if (back > this.size) throw bad("a distance too far back");
      this.room(n);
      for (let i = 0; i < n; i++, this.size++) this.out[this.size] = at(this.out, this.size - back);
    }
  }

  /** The bytes, and where the compressed data ends. */
  run(): readonly [bytes: Uint8Array, end: number] {
    for (let last = 0; last === 0;) {
      last = this.bits(1);
      const type = this.bits(2);
      if (type === 3) throw bad("no such block");
      if (type === 0) this.stored();
      else if (type === 1) this.block((fixed ??= [codes(FIXED, false), codes(new Uint8Array(32).fill(5), false)]));
      else this.block(this.dynamic());
    }
    this.align();
    return [this.out.slice(0, this.size), this.pos]; // a copy: the room to work in is let go
  }
}

let crcs: Uint32Array | null = null;

/** CRC-32 of bytes. */
export function crc32(bytes: Uint8Array): number {
  crcs ??= Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n;
  });
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = at(crcs, (crc ^ at(bytes, i)) & 0xff) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Whether bytes begin as gzip does. */
export function isGzip(data: Uint8Array): boolean {
  return data[0] === 0x1f && data[1] === 0x8b;
}

/**
 * Where a member's compressed data begins. Bytes that say it is no gzip are bad; bytes that end before its head does
 * are cut off.
 */
function behindHead(data: Uint8Array, start: number): number {
  const [first, second, method, flags] = [data[start], data[start + 1], data[start + 2], data[start + 3]];
  if (first !== 0x1f || (second !== undefined && second !== 0x8b)) throw bad("not gzip");
  if (method !== undefined && method !== 8) throw bad("an unknown method");
  if (flags !== undefined && flags & 0xe0) throw bad("unknown flags");
  if (flags === undefined || data.length < start + 10) throw cutOff();
  let pos = start + 10;
  if (flags & 4) pos += 2 + (data[pos] ?? 0) + 256 * (data[pos + 1] ?? 0);
  if (flags & 8) pos = behindZero(data, pos); // a name
  if (flags & 16) pos = behindZero(data, pos); // a comment
  if (flags & 2) {
    if (pos + 2 > data.length) throw cutOff();
    const sum = crc32(data.subarray(start, pos)) & 0xffff;
    if (data[pos] !== (sum & 0xff) || data[pos + 1] !== sum >> 8) throw bad("a wrong sum of its head");
    pos += 2;
  }
  return pos;
}

function behindZero(data: Uint8Array, pos: number): number {
  const zero = data.indexOf(0, pos);
  return zero < 0 ? data.length : zero + 1;
}

/**
 * The bytes of gzip data, one piece for every member. Data that ends inside a member (also inside its head), or goes
 * on with something that is no member, is a `decode` error that names `name`.
 */
export function gunzip(data: Uint8Array, name = "recording"): Uint8Array[] {
  try {
    return members(data);
  } catch (e) {
    if (!(e instanceof Fault)) throw e; // such as a lack of memory: no fault of the data
    throw decodeError(e.cut ? `${name}: the gzip data ends early (the file is cut off)` : `${name}: bad gzip data`, e);
  }
}

function members(data: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let pos = 0; pos < data.length;) {
    const [bytes, end] = new Inflater(data, behindHead(data, pos)).run();
    const tail = new DataView(data.buffer, data.byteOffset + end, Math.min(8, data.length - end));
    if (tail.byteLength < 8) throw cutOff();
    if (tail.getUint32(0, true) !== crc32(bytes)) throw bad("a wrong sum");
    if (tail.getUint32(4, true) !== bytes.length % 2 ** 32) throw bad("a wrong size");
    out.push(bytes);
    pos = end + 8;
  }
  return out;
}
