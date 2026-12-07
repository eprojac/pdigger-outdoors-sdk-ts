// The SDK's own reader of gzip: it must give what zlib gives, and refuse what zlib refuses.
import { constants, crc32, deflateRawSync, gunzipSync, gzipSync, inflateRawSync, type ZlibOptions } from "node:zlib";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { concat } from "../../src/internal/bytes.js";
import { crc32 as ours, gunzip, isGzip } from "../../src/internal/gunzip.js";
import { seeded } from "../../src/internal/policy.js";
import { YARD, errorOf, thrown } from "../helpers/support.js";

const random = seeded(3);
const noise = (n: number, values = 256): Uint8Array =>
  Uint8Array.from({ length: n }, () => Math.floor(random() * values));
const whole = (data: Uint8Array): Uint8Array => concat(gunzip(data));
const plain = (data: Uint8Array): Uint8Array => Uint8Array.from(data);

/** A gzip member of these compressed bytes, with the sum and the size of what they are. */
function member(deflated: Uint8Array, content: Uint8Array, head = [0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]): Uint8Array {
  const tail = new DataView(new ArrayBuffer(8));
  tail.setUint32(0, crc32(content), true);
  tail.setUint32(4, content.length, true);
  return concat([Uint8Array.from(head), deflated, new Uint8Array(tail.buffer)]);
}

/** Bits, the lowest first; a code's bits come highest first. */
class Bits {
  private readonly bits: number[] = [];

  /** A number of `n` bits. */
  put(value: number, n: number): this {
    for (let i = 0; i < n; i++) this.bits.push((value >> i) & 1);
    return this;
  }

  /** A Huffman code, written as its bits. */
  code(bits: string): this {
    for (const bit of bits) this.bits.push(Number(bit));
    return this;
  }

  bytes(): Uint8Array {
    const out = new Uint8Array(Math.ceil(this.bits.length / 8));
    this.bits.forEach((bit, i) => (out[i >> 3]! |= bit << (i & 7)));
    return out;
  }
}

const block = (type: number, last = 1): Bits => new Bits().put(last, 1).put(type, 2);
/** The code of a literal, a length or the end in a block of fixed codes. */
const fixed = (s: number): string =>
  s < 144
    ? (0x30 + s).toString(2).padStart(8, "0")
    : s < 256
      ? (0x190 + s - 144).toString(2).padStart(9, "0")
      : s < 280
        ? (s - 256).toString(2).padStart(7, "0")
        : (0xc0 + s - 280).toString(2).padStart(8, "0");

describe("good data", () => {
  const texts = new Map<string, Uint8Array>([
    ["nothing", new Uint8Array()],
    ["one byte", Uint8Array.of(7)],
    ["one byte again and again", new Uint8Array(70_000).fill(65)],
    ["a recording", plain(readFileSync(YARD))],
    ["noise", noise(70_000)],
    ["noise of few values", noise(70_000, 3)],
    ["noise of two values", noise(70_000, 2)],
    ["far repeats", concat([noise(32_768), noise(10), noise(32_000)])],
  ]);
  const far = texts.get("far repeats")!;
  texts.set("what is far back", concat([far, far.subarray(0, 32_768), far]));
  const ways: ZlibOptions[] = [
    ...Array.from({ length: 10 }, (_, level) => ({ level })),
    { strategy: constants.Z_FIXED },
    { strategy: constants.Z_HUFFMAN_ONLY },
    { strategy: constants.Z_RLE },
    { strategy: constants.Z_FILTERED, memLevel: 1 },
    { windowBits: 9 },
  ];
  for (const [name, text] of texts) {
    it(name, () => {
      for (const way of ways) {
        const read = whole(plain(gzipSync(text, way)));
        expect(read.length).toBe(text.length);
        expect(crc32(read)).toBe(crc32(text));
      }
    });
  }

  it("several members, an empty one too", () => {
    const parts = [noise(1000), new Uint8Array(), noise(5)];
    const pieces = gunzip(concat(parts.map((part) => plain(gzipSync(part)))));
    expect(pieces).toEqual(parts);
    expect(gunzip(new Uint8Array())).toEqual([]);
  });

  it("many short members keep no room to work in", () => {
    const parts = Array.from({ length: 2000 }, (_, n) => new TextEncoder().encode(`line ${n}\n`));
    const pieces = gunzip(concat(parts.map((part) => plain(gzipSync(part)))));
    expect(pieces).toEqual(parts);
    expect(pieces.every((piece) => piece.buffer.byteLength === piece.byteLength)).toBe(true);
  });

  it("a part of other bytes", () => {
    const data = plain(gzipSync(noise(100)));
    const within = concat([noise(13), data, noise(13)]).subarray(13, 13 + data.length);
    expect(whole(within)).toEqual(whole(data));
  });

  it("heads with a name, a comment, more, and a sum", () => {
    const content = new TextEncoder().encode("hello");
    const deflated = plain(deflateRawSync(content));
    const more = [...[3, 0, 1, 2, 3], ...[97, 98, 0], ...[99, 0]];
    for (const [flags, rest] of [
      [4, more.slice(0, 5)],
      [8, [97, 0]],
      [16, [0]],
      [1, []],
      [4 + 8 + 16, more],
    ] as const) {
      const head = [0x1f, 0x8b, 8, flags, 1, 2, 3, 4, 2, 255, ...rest];
      expect(whole(member(deflated, content, head))).toEqual(content);
      const summed = [...head];
      summed[3] = flags + 2;
      const sum = crc32(Uint8Array.from(summed)) & 0xffff;
      expect(whole(member(deflated, content, [...summed, sum & 255, sum >> 8]))).toEqual(content);
    }
  });

  it("blocks that zlib itself does not write", () => {
    const hi = new Uint8Array([72, 105]);
    const empty = block(1, 0).code(fixed(256));
    for (const [bits, content] of [
      // an empty fixed block, then one with text
      [empty.put(1, 1).put(1, 2).code(fixed(72)).code(fixed(105)).code(fixed(256)), hi],
      // a length of 258 at its own code, and one of 3 at distance 1
      [block(1).code(fixed(72)).code(fixed(285)).put(0, 5).code(fixed(256)), new Uint8Array(259).fill(72)],
      [block(1).code(fixed(72)).code(fixed(257)).put(0, 5).code(fixed(256)), new Uint8Array(4).fill(72)],
      // dynamic codes: only an end, of one bit, and no distances
      [onlyAnEnd(), new Uint8Array()],
    ] as const) {
      const deflated = bits.bytes();
      expect(plain(inflateRawSync(deflated))).toEqual(content);
      expect(whole(member(deflated, content))).toEqual(content);
    }
  });

  it("sums", () => {
    for (const data of [new Uint8Array(), noise(1), noise(5000)]) expect(ours(data)).toBe(crc32(data));
  });

  it("what is gzip", () => {
    expect(isGzip(Uint8Array.of(0x1f, 0x8b))).toBe(true);
    for (const other of [[], [0x1f], [0x8b, 0x1f], [0x1f, 0x8c]]) expect(isGzip(Uint8Array.from(other))).toBe(false);
  });
});

/** A block of dynamic codes that has an end and nothing else: 257 literals of which only the last has a code. */
function onlyAnEnd(): Bits {
  // the codes for lengths: 1 for "18" (a run of zeros), 1 for "1"
  const bits = block(2).put(0, 5).put(0, 5).put(14, 4);
  for (const symbol of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1]) {
    bits.put(symbol === 18 || symbol === 1 ? 1 : 0, 3);
  }
  // 256 zeros, an end of one bit, a distance of one bit; then the end itself
  return bits.code("1").put(127, 7).code("1").put(107, 7).code("0").code("0").code("0");
}

/** What the reader found wrong, beside the words every language shares. */
function why(error: Error): string {
  return error.cause instanceof Error ? error.cause.message : "";
}

describe("damaged data", () => {
  const hello = new TextEncoder().encode("hello hello hello hello");
  const good = plain(gzipSync(hello));
  const changed = (at: number, value: number): Uint8Array => {
    const data = Uint8Array.from(good);
    data[at] = value;
    return data;
  };
  const tooLate = block(1).code(fixed(72)).code(fixed(257)).code("00001").code(fixed(256));

  /** A dynamic block with these lengths of the code for lengths, in the order 16, 17, 18, 0, 8, 7, ... */
  const dynamic = (...lengths: number[]): Bits => {
    const bits = block(2)
      .put(0, 5)
      .put(0, 5)
      .put(lengths.length - 4, 4);
    for (const n of lengths) bits.put(n, 3);
    return bits;
  };

  for (const [words, deflated] of [
    ["no such block", block(3).put(0, 30)],
    ["lengths differ", block(0).put(0, 5).put(5, 16).put(5, 16).put(0, 64)],
    ["a distance too far back", tooLate],
    ["no such distance", block(1).code(fixed(72)).code(fixed(257)).code("11110").code(fixed(256))],
    ["no such distance", block(1).code(fixed(72)).code(fixed(257)).code("11111").code(fixed(256))],
    ["no such length", block(1).code(fixed(72)).code(fixed(286)).code("00000").code(fixed(256))],
    ["no such length", block(1).code(fixed(72)).code(fixed(287)).code("00000").code(fixed(256))],
    ["too many symbols", block(2).put(30, 5).put(0, 5).put(0, 4).put(0, 64)],
    ["too many symbols", block(2).put(0, 5).put(30, 5).put(0, 4).put(0, 64)],
    ["too many codes", dynamic(1, 1, 1, 0).put(0, 64)],
    ["codes are missing", dynamic(0, 0, 1, 0).put(0, 64)],
    ["codes are missing", dynamic(0, 0, 2, 2).put(0, 64)],
    ["no such code", dynamic(0, 0, 0, 0).put(0, 64)],
    ["nothing to repeat", dynamic(1, 1, 0, 0).code("0").put(0, 64)],
    ["too many lengths", dynamic(0, 1, 1, 0).code("1").put(127, 7).code("1").put(127, 7).put(0, 64)],
    ["no end", dynamic(0, 1, 1, 0).code("1").put(127, 7).code("1").put(109, 7).put(0, 64)],
  ] as const) {
    it(words, async () => {
      const bytes = deflated.bytes();
      expect(() => inflateRawSync(bytes)).toThrow();
      const error = await errorOf(() => gunzip(member(bytes, new Uint8Array())));
      expect([error.code, error.message, why(error)]).toEqual(["decode", "recording: bad gzip data", words]);
    });
  }

  it("codes of literals or distances that are missing", async () => {
    // lengths 1 (two codes: 0 and 18) so that an end of two bits can be given
    const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2];
    const bits = dynamic(...order.map((s) => (s === 18 ? 1 : s === 2 || s === 0 ? 2 : 0)));
    // 256 zeros, an end of two bits and nothing beside it, one distance without a code
    const bytes = bits.code("0").put(127, 7).code("0").put(107, 7).code("11").code("10").put(0, 64).bytes();
    expect(() => inflateRawSync(bytes)).toThrow();
    expect(why(await errorOf(() => gunzip(member(bytes, new Uint8Array()))))).toBe("codes are missing");
  });

  for (const [words, data] of [
    ["not gzip", concat([good, Uint8Array.of(1, 2, 3)])],
    ["not gzip", concat([good, new Uint8Array(9)])],
    ["an unknown method", changed(2, 7)],
    ["unknown flags", changed(3, 0x20)],
    ["unknown flags", changed(3, 0x80)],
    ["a wrong sum", changed(good.length - 6, good[good.length - 6]! ^ 1)],
    ["a wrong size", changed(good.length - 1, 1)],
    ["a wrong size", changed(good.length - 4, 22)],
    ["a wrong sum of its head", concat([Uint8Array.from([0x1f, 0x8b, 8, 2, 0, 0, 0, 0, 0, 3, 1, 1]), good])],
  ] as const) {
    it(words, async () => {
      const error = await errorOf(() => gunzip(data, "x.gz"));
      expect([error.message, why(error)]).toEqual(["x.gz: bad gzip data", words]);
    });
  }

  it("a head whose second byte of the sum is wrong", async () => {
    const head = [0x1f, 0x8b, 8, 2, 0, 0, 0, 0, 0, 3];
    const sum = crc32(Uint8Array.from(head)) & 0xffff;
    const data = member(plain(deflateRawSync(hello)), hello, [...head, sum & 255, (sum >> 8) ^ 1]);
    expect(why(await errorOf(() => gunzip(data)))).toBe("a wrong sum of its head");
  });

  it("cut off anywhere", async () => {
    const stored = plain(gzipSync(noise(300), { level: 0 }));
    const head = [0x1f, 0x8b, 8, 4 + 8 + 16 + 2, 0, 0, 0, 0, 0, 3, 3, 0, 1, 2, 3, 97, 0, 99, 0];
    const sum = crc32(Uint8Array.from(head)) & 0xffff;
    const named = member(plain(deflateRawSync(hello)), hello, [...head, sum & 255, sum >> 8]);
    for (const data of [good, stored, named, plain(gzipSync(noise(3000, 9)))]) {
      expect(() => gunzip(data)).not.toThrow();
      for (let n = 1; n < data.length; n++) {
        const error = await errorOf(() => gunzip(data.subarray(0, n)));
        expect(error.code).toBe("decode");
        expect(error.message).toBe("recording: the gzip data ends early (the file is cut off)");
      }
    }
  });

  it("what is no fault of the data is no decode error", async () => {
    const data = plain(gzipSync(hello));
    const full = new RangeError("Array buffer allocation failed");
    Object.defineProperty(data, "buffer", {
      get: () => {
        throw full;
      },
    });
    expect(await thrown(() => gunzip(data))).toBe(full);
  });

  /** What something gives; null when it is refused. */
  function outcome(work: () => Uint8Array): Buffer | null {
    try {
      return Buffer.from(work());
    } catch {
      return null;
    }
  }

  it("changed anywhere: refused as zlib refuses it", () => {
    const texts = [hello, plain(readFileSync(YARD)).subarray(0, 4000), noise(2000, 5)];
    const ways: ZlibOptions[] = [{}, { strategy: constants.Z_FIXED }, { level: 0 }];
    let [refused, read] = [0, 0];
    for (const text of texts) {
      for (const way of ways) {
        const deflated = plain(deflateRawSync(text, way));
        for (let n = 0; n < 150; n++) {
          const data = Uint8Array.from(deflated);
          const at = Math.floor(random() * Math.min(data.length, n % 2 ? 60 : data.length));
          data[at]! ^= 1 << Math.floor(random() * 8);
          const content = outcome(() => inflateRawSync(data)) ?? new Uint8Array();
          const gz = member(data, content);
          const theirs = outcome(() => gunzipSync(gz));
          expect(outcome(() => whole(gz))?.toString("hex")).toBe(theirs?.toString("hex"));
          if (theirs === null) refused++;
          else read++;
        }
      }
    }
    expect([refused > 100, read > 100]).toEqual([true, true]); // both were tried often
  });
});
