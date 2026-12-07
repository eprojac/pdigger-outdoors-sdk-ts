// The event-stream parser: the vectors every SDK has, every cut of them, and the limits.
import { describe, expect, it } from "vitest";
import { SseParser } from "../../src/internal/sse.js";
import { errorOf, load } from "../helpers/support.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function pieces(whole: Uint8Array, size: number): Uint8Array[] {
  return Array.from({ length: Math.ceil(whole.length / size) }, (_, i) => whole.subarray(i * size, (i + 1) * size));
}

describe("vectors", () => {
  const cases = load("vectors", "sse.json") as {
    name: string;
    chunks: string[];
    events: unknown[];
    comments: number;
  }[];
  for (const one of cases) {
    it(one.name, () => {
      const whole = bytes(one.chunks.join(""));
      for (const cut of [one.chunks.map(bytes), ...[1, 2, 3, 5].map((size) => pieces(whole, size))]) {
        const parser = new SseParser();
        const events = cut.flatMap((piece) => parser.feed(piece));
        expect(events.map((e) => [e.event, e.data, e.id])).toEqual(one.events);
        expect(parser.comments).toBe(one.comments);
      }
    });
  }
});

describe("the rest", () => {
  it("bytes that are no text", () => {
    const [event] = new SseParser().feed(new Uint8Array([...bytes("data: "), 0xff, 10, 10]));
    expect(event?.data).toBe("�");
  });

  it("a byte order mark that is not at the very start", () => {
    const [event] = new SseParser().feed(bytes("data: ﻿x\n﻿data: y\n\n"));
    expect(event?.data).toBe("﻿x");
  });

  it("only one blank after the colon goes", () => {
    const [event] = new SseParser().feed(bytes("data:  x \ndata:\tx\ndata\n\n"));
    expect(event?.data).toBe(" x \n\tx\n");
  });

  for (const sent of ["data: 12345678901", "data: 12345678901\n", "data: 1234\ndata: 1234\ndata: 1\n"]) {
    it(`limits: ${JSON.stringify(sent)}`, async () => {
      const error = await errorOf(() => new SseParser(10).feed(bytes(sent)));
      expect(error.code).toBe("decode");
      expect(error.message).toContain("longer than 10 characters");
    });
  }

  it("a line and an event of just the limit", () => {
    const [event] = new SseParser(10).feed(bytes("data: 1234\ndata:5678\n\n"));
    expect(event?.data).toBe("1234\n5678");
  });

  it("the limit counts all pieces of a line, and each line by itself", async () => {
    const parser = new SseParser(10);
    parser.feed(bytes("data: 12"));
    parser.feed(bytes("34"));
    expect((await errorOf(() => parser.feed(bytes("5")))).code).toBe("decode");
    expect(new SseParser(10).feed(bytes(`${":123456789\n".repeat(5)}data: x\n\n`))).toHaveLength(1);
  });

  for (const sent of ["data:123456\n", "id:1\ndata:123456", ":12345678901\n", "event:78901\n"]) {
    it(`a line may be as long as the limit, whatever came before: ${JSON.stringify(sent)}`, async () => {
      for (const size of [1, 2, 3, 7, 99]) {
        const parser = new SseParser(10);
        const fits = pieces(bytes("id:1\ndata:12345\n\nid:1\ndata:12345\n\n"), size);
        const events = fits.flatMap((piece) => parser.feed(piece));
        expect(events.map((e) => [e.id, e.data])).toEqual([
          ["1", "12345"],
          ["1", "12345"],
        ]);
        const error = await errorOf(() => pieces(bytes(sent), size).forEach((piece) => parser.feed(piece)));
        expect(error.message).toContain("a line of the stream is longer than 10 characters");
      }
    });
  }

  it("nothing new", () => {
    const parser = new SseParser();
    expect(parser.feed(bytes(""))).toEqual([]);
    expect(parser.feed(bytes("data: x\r"))).toEqual([]);
    expect(parser.feed(bytes(""))).toEqual([]);
    expect(parser.feed(bytes("\ndata: y\r\n\r\n")).map((e) => e.data)).toEqual(["x\ny"]);
  });

  it("line ends of several kinds in pieces", () => {
    const parser = new SseParser();
    const sent = ["data: a\r", "\n", "\n", "data: b\n", "\r", "\n", "\n"];
    const seen = sent.map((piece) => parser.feed(bytes(piece)).map((e) => e.data));
    expect(seen).toEqual([[], [], ["a"], [], ["b"], [], []]);
  });

  it("an id and a name count for their own event only", () => {
    const events = new SseParser().feed(bytes("id: 5\nevent: a\ndata: 1\n\ndata: 2\n\nid: 6\nid: a\0b\ndata: 3\n\n"));
    expect(events).toEqual([
      { event: "a", data: "1", id: "5" },
      { event: "message", data: "2", id: null },
      { event: "message", data: "3", id: "6" },
    ]);
  });
});
