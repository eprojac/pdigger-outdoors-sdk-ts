// Reading recordings from files, addresses, bytes and lines.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { inspect } from "node:util";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  OutdoorsError,
  Recording,
  RecordingHeader,
  Replay,
  readRecording,
  type FetchLike,
  type JsonObject,
  type Message,
} from "pdigger-outdoors-sdk";
import { useFake, FakeUnit } from "pdigger-outdoors-sdk/testing";
import { platform } from "../../src/internal/platform.js";
import { lineMessage, shown, sourceName } from "../../src/recording.js";
import { YARD, errorOf, file, inFolder, thrown } from "../helpers/support.js";

const DATA = Uint8Array.from(readFileSync(YARD));
const plain = (messages: readonly Message[]): JsonObject[] => messages.map((m) => m.toDict());

describe("where a recording is", () => {
  it("a file, an address, bytes and lines give the same", async () => {
    const asked: [string, RequestInit][] = [];
    const fetch: FetchLike = async (url, init) => {
      asked.push([String(url), init!]);
      return new Response(gzipSync(DATA));
    };
    const here = await readRecording(YARD);
    expect(here.messages).toHaveLength(72);
    const lines = new TextDecoder().decode(DATA).split("\n");
    async function* oneByOne(): AsyncGenerator<string> {
      for (const line of lines) yield line;
    }
    for (const there of [
      await readRecording("http://files/yard.ndjson.gz", { fetch }),
      await readRecording(new URL("https://files/x"), { fetch }),
      await readRecording(pathToFileURL(YARD)),
      await readRecording(DATA),
      await readRecording(Uint8Array.from(gzipSync(DATA))),
      await readRecording(readFileSync(YARD)),
      await readRecording(lines),
      await readRecording(oneByOne()),
    ]) {
      expect(plain(there.messages)).toEqual(plain(here.messages));
      expect(there.header!.raw).toEqual(here.header!.raw);
    }
    expect(asked.map(([url]) => url)).toEqual(["http://files/yard.ndjson.gz", "https://files/x"]);
    const [, init] = asked[0]!;
    expect([init.method, init.redirect]).toEqual(["GET", "manual"]); // its redirects are checked, then followed
    expect(Object.fromEntries(new Headers(init.headers))).toEqual({ "user-agent": "pdigger-outdoors-sdk-ts/0.1.0" });
  });

  it("bytes that another frame made, or that lie inside of others", async () => {
    const made = runInNewContext("(list) => Uint8Array.from(list)") as (list: Uint8Array) => Uint8Array;
    const inside = new Uint8Array([123, ...DATA, 125]).subarray(1, -1);
    for (const bytes of [made(DATA), made(Uint8Array.from(gzipSync(DATA))), inside, Buffer.from(inside)]) {
      const { header, messages, skipped } = await readRecording(bytes);
      expect([header?.unitId, messages.length, skipped]).toEqual(["yard-unit", 72, 0]);
    }
  });

  it("its name", async () => {
    const fetch: FetchLike = async () => new Response(DATA);
    expect((await Replay.open("http://files/x", { fetch })).source).toBe("http://files/x");
    expect((await Replay.open(new URL("http://files/x"), { fetch })).source).toBe("http://files/x");
    expect((await Replay.open(YARD)).source).toBe(YARD);
    expect((await Replay.open(DATA)).source).toBe("recording");
    expect(Replay.of(new Recording(), "mine").source).toBe("mine");
    expect(sourceName([])).toBe("recording");
  });

  it("the installed fetch, and the runtime's own", async () => {
    const fake = new FakeUnit();
    const error = await useFake(fake, () => errorOf(() => readRecording("http://files/x")));
    expect([error.code, error.status]).toEqual(["not_found", 404]);
    const real = globalThis.fetch;
    globalThis.fetch = async () => new Response(DATA);
    try {
      expect((await readRecording("http://files/x")).messages).toHaveLength(72);
    } finally {
      globalThis.fetch = real;
    }
  });

  it("an address that does not answer", async () => {
    const fetch: FetchLike = () => Promise.reject(new TypeError("fetch failed"));
    const error = await errorOf(() => readRecording("http://files/x", { fetch }));
    expect([error.code, error.message]).toEqual(["transport", "http://files/x: TypeError: fetch failed"]);
  });

  it("a message hides the secrets of an address", async () => {
    const fetch: FetchLike = () => Promise.resolve(new Response(new Uint8Array([0x1f, 0x8b, 0x6e, 0x6f])));
    const bad = await errorOf(() => readRecording("https://files/x.ndjson.gz?key=hidden#hidden", { fetch }));
    expect(bad.message).toBe("https://files/x.ndjson.gz: bad gzip data");
    const user = await errorOf(() => readRecording(`https://me:hidden${"@"}files/x.ndjson.gz`, { fetch }));
    expect([user.code, user.message]).toEqual(["invalid_param", "no user or password in a recording's address"]);
    const cut = await errorOf(() => readRecording(`https://me:hid/den${"@"}files/x.ndjson.gz`, { fetch }));
    expect([cut.code, cut.message]).toEqual(["invalid_param", "not an address: 'https://files/x.ndjson.gz'"]);
  });

  it("a library that names a signed address does not give it away", async () => {
    // the library's words are cut as the recording's name is, and the error does not keep the library's own error as
    // its cause (Node prints it)
    const address = "https://files/x.ndjson.gz?key=hidden";
    const refuse: FetchLike = (input) => Promise.reject(new TypeError(`cannot reach ${String(input)}`));
    const error = await errorOf(() => readRecording(address, { fetch: refuse }));
    const said = "https://files/x.ndjson.gz: TypeError: cannot reach https://files/x.ndjson.gz";
    expect([error.code, error.message]).toEqual(["transport", said]);
    expect(inspect(error)).not.toContain("hidden");
    const node: FetchLike = (input) =>
      Promise.reject(
        new TypeError("fetch failed", { cause: Object.assign(new TypeError("bad"), { url: String(input) }) }),
      );
    const failed = await errorOf(() => readRecording(address, { fetch: node }));
    expect(failed.message).toBe("https://files/x.ndjson.gz: TypeError: fetch failed");
    expect(inspect(failed)).not.toContain("hidden");
  });

  it("an address where nothing listens", async () => {
    expect((await errorOf(() => readRecording("http://127.0.0.1:9/x"))).code).toBe("transport");
  });

  for (const [status, code] of [
    [400, "invalid_param"],
    [404, "not_found"],
  ] as const) {
    it(`an address with nothing there: ${status}`, async () => {
      const fetch: FetchLike = async () => new Response("nothing", { status });
      const error = await errorOf(() => readRecording("http://files/x", { fetch }));
      expect([error.code, error.status, error.message]).toEqual([code, status, "nothing"]);
    });
  }

  it.each([
    [503, "not_ready", true],
    [404, "not_found", false],
  ] as const)("keeps HTTP %i when its error body is interrupted", async (status, code, isRetryable) => {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new TextEncoder().encode('{"error":')),
      pull: (controller) => controller.error(new TypeError("lost connection")),
    });
    const fetch: FetchLike = async () => new Response(body, { status, headers: { "Retry-After": "7" } });
    const error = await errorOf(() => readRecording("https://files/x", { fetch }));
    expect(error).toMatchObject({ code, status, isRetryable, retryMs: 7000, message: `HTTP ${status}`, body: null });
  });

  it("preserves the caller's reason for cancelling an error-body read", async () => {
    const controller = new AbortController();
    const reason = new OutdoorsError("transport", "no longer needed");
    const body = new ReadableStream<Uint8Array>({ pull: () => controller.abort(reason) }, { highWaterMark: 0 });
    const fetch: FetchLike = async () => new Response(body, { status: 503 });
    expect(await thrown(() => readRecording("https://files/x", { fetch, signal: controller.signal }))).toBe(reason);
  });

  it("passes through a reader's own SDK error", async () => {
    const reason = new OutdoorsError("decode", "reader stopped");
    const body = new ReadableStream<Uint8Array>({ pull: (controller) => controller.error(reason) });
    const fetch: FetchLike = async () => new Response(body, { status: 503 });
    expect(await thrown(() => readRecording("https://files/x", { fetch }))).toBe(reason);
  });

  it("an address that is silent for 30 s", async () => {
    vi.useFakeTimers();
    try {
      const fetch: FetchLike = () => new Promise(() => undefined);
      const reading = errorOf(() => readRecording("http://files/x", { fetch }));
      const ended = vi.fn();
      void reading.then(ended);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(ended).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect((await reading).message).toBe("http://files/x: no news for 30000 ms");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a redirect is followed to an address that passes the checks, else it is a transport error", async () => {
    const asked: string[] = [];
    const moved = (location: string | null, status = 302): Response =>
      new Response(null, { status, headers: location === null ? {} : { Location: location } });
    const replies =
      (...given: Response[]): FetchLike =>
      async (url, init) => {
        asked.push(`${String(url)} ${init!.redirect}`);
        return given.shift() ?? new Response(DATA);
      };
    const there = await readRecording("https://files/a/x.ndjson?sig=1", {
      fetch: replies(moved("../b/y.ndjson", 301), moved("HTTPS://other:8443/z?sig=2", 307)),
    });
    expect(there.messages).toHaveLength(72);
    expect(asked.splice(0)).toEqual([
      "https://files/a/x.ndjson?sig=1 manual",
      "https://files/b/y.ndjson manual",
      "https://other:8443/z?sig=2 manual",
    ]);
    // a redirect that does not say where to is the answer, as fetch has it
    const kept = await readRecording("https://files/x", { fetch: replies(new Response(DATA, { status: 303 })) });
    expect([kept.messages.length, asked.splice(0).length]).toEqual([72, 1]);
    for (const [location, shown] of [
      ["https://me:hidden@files/x", "'https://files/x'"],
      ["//me@files/x?sig=hidden", "'https://files/x'"],
      ["ftp://files/x", "'ftp://files/x'"],
      ["https://files:99999/x", "'https://files:99999/x'"],
      ["http://a b/x", "'http://a b/x'"],
    ] as const) {
      const error = await errorOf(() => readRecording("https://files/x?sig=1", { fetch: replies(moved(location)) }));
      expect([error.code, error.message], location).toEqual([
        "transport",
        `https://files/x: a redirect to ${shown} is not followed`,
      ]);
      expect(asked.splice(0)).toHaveLength(1); // the target is not asked
    }
    const loop = await errorOf(() =>
      readRecording("https://files/x", { fetch: replies(...Array.from({ length: 21 }, () => moved("/x"))) }),
    );
    expect([loop.code, loop.message]).toEqual(["transport", "https://files/x: more than 20 redirects"]);
    expect(asked.splice(0)).toHaveLength(21);
  });

  it("a browser that hides where a redirect leads follows it itself", async () => {
    const asked: string[] = [];
    const fetch: FetchLike = async (_url, init) => {
      asked.push(init!.redirect!);
      return init!.redirect === "manual" ? Response.error() : new Response(DATA);
    };
    expect((await readRecording("https://files/x", { fetch })).messages).toHaveLength(72);
    expect(asked).toEqual(["manual", "follow"]);
  });

  it("of an error reply at most 1 MiB is read", async () => {
    let sent = 0;
    const piece = new TextEncoder().encode("x".repeat(64 * 1024));
    const endless = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        sent += piece.length;
        controller.enqueue(piece);
      },
    });
    const fetch: FetchLike = async () => new Response(endless, { status: 500 });
    const error = await errorOf(() => readRecording("https://files/x", { fetch }));
    expect([error.code, error.status]).toEqual(["internal", 500]);
    expect(sent).toBeLessThanOrEqual(2 ** 20 + 2 * piece.length);
  });

  it("an address that only URL refuses, or with a line end in its port", async () => {
    let asked = 0;
    const fetch: FetchLike = async () => (asked++, new Response(DATA));
    // a bad IPv6 address, an IPv4 one out of range, a last label of digits (no such host can be found)
    for (const address of ["https://[1:2]/x", "https://999.1.1.1/x", "https://a.1/x", "https://host:8\n0/x"]) {
      const error = await errorOf(() => readRecording(address, { fetch }));
      expect([error.code, error.field, error.message]).toEqual([
        "invalid_param",
        "url",
        `not an address: '${address}'`,
      ]);
    }
    expect(asked).toBe(0);
  });

  it("lines that come one by one: a wrong first line ends it at once", async () => {
    let pulled = 0;
    async function* lines(): AsyncGenerator<string, void, undefined> {
      for (const line of ['{"schema":"om3-record-2"}', "{}", "{}"]) {
        pulled++;
        yield line;
      }
    }
    const error = await errorOf(() => readRecording(lines()));
    expect(error.message).toBe('recording: not an om3-record-1 recording (its schema is "om3-record-2")');
    expect(pulled).toBe(1);
  });

  it("a file that is not there", async () => {
    expect(await thrown(() => readRecording(file("recordings", "nothing.ndjson")))).toMatchObject({ code: "ENOENT" });
  });

  it("many small pieces of gzip", async () => {
    const data = gzipSync(DATA);
    let at = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (at < data.length) controller.enqueue(data.subarray(at, ++at));
          else controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const recording = await readRecording("https://files/x", { fetch: async () => new Response(body) });
    expect(recording.messages).toHaveLength(72);
  });

  it("gzip data with a fault", async () => {
    const data = Uint8Array.from(gzipSync(DATA)).fill(0xff, DATA.length >> 4);
    const error = await errorOf(() => readRecording("http://files/x", { fetch: async () => new Response(data) }));
    expect(error.code).toBe("decode");
    expect(error.message).toBe("http://files/x: bad gzip data");
  });

  it("stopping", async () => {
    const controller = new AbortController();
    const reason = new Error("enough");
    const fetch: FetchLike = async () => {
      controller.abort(reason);
      return new Response(new ReadableStream({ pull: () => new Promise<void>(() => undefined) }));
    };
    expect(await thrown(() => readRecording("http://files/x", { fetch, signal: controller.signal }))).toBe(reason);
  });

  it("stopped before it is read, and while its lines come", async () => {
    const reason = new Error("enough");
    const stopped = AbortSignal.abort(reason);
    for (const source of [DATA, Uint8Array.from(gzipSync(DATA)), YARD]) {
      expect(await thrown(() => readRecording(source, { signal: stopped }))).toBe(reason);
    }
    expect(await thrown(() => Replay.open(YARD, { signal: stopped }))).toBe(reason);
    const controller = new AbortController();
    let pulled = 0;
    async function* slowly(): AsyncGenerator<string, void, undefined> {
      for (const line of new TextDecoder().decode(DATA).split("\n")) {
        pulled++;
        yield line;
        if (pulled === 2) controller.abort(reason);
      }
    }
    expect(await thrown(() => readRecording(slowly(), { signal: controller.signal }))).toBe(reason);
    expect(pulled).toBe(3);
  });

  it("a file read that is stopped gives the reason", async () => {
    const reason = new Error("enough");
    const controller = new AbortController();
    const real = await platform.files();
    vi.spyOn(platform, "files").mockResolvedValue({
      ...real,
      readFile: (path, options) => {
        controller.abort(reason);
        return real.readFile(path, options);
      },
    });
    try {
      expect(await thrown(() => readRecording(YARD, { signal: controller.signal }))).toBe(reason);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("lines that cannot be read are not hidden", async () => {
    const own = new Error("the disk");
    async function* broken(): AsyncGenerator<string> {
      yield '{"schema":"om3-record-1"}';
      throw own;
    }
    expect(await thrown(() => readRecording(broken()))).toBe(own);
  });
});

describe("a schema in a few words", () => {
  it("as every language says it", () => {
    const values = ["om3", 'ü"', null, true, false, 2, 2.5, [1], { a: 1 }];
    expect(values.map(shown)).toEqual([
      '"om3"',
      '"ü\\""',
      "null",
      "true",
      "false",
      "a number",
      "a number",
      "an array",
      "an object",
    ]);
  });
});

describe("lines", () => {
  const linesOf = (bytes: string | Uint8Array): Promise<Recording> =>
    inFolder(async (folder) => {
      const path = join(folder, "x.ndjson");
      writeFileSync(path, bytes);
      return readRecording(path);
    });

  it("blank ones do not count", async () => {
    const recording = await linesOf('\n{"schema":"om3-record-1"}\r\n  \n5');
    expect([recording.header!.schema, recording.messages.length, recording.skipped]).toEqual(["om3-record-1", 0, 1]);
  });

  it("half a gzip mark is none", async () => {
    const error = await errorOf(() => linesOf(Uint8Array.from([0x1f])));
    expect(error.message).toMatch(/: not an om3-record-1 recording \(nothing in it is a message\)$/);
  });

  it("another schema", async () => {
    const error = await errorOf(() => readRecording(['{"schema":"om3-record-9"}']));
    expect(error.message).toBe('recording: not an om3-record-1 recording (its schema is "om3-record-9")');
    expect((await errorOf(() => readRecording(['{"schema":5}']))).message).toContain("(its schema is a number)");
    expect((await errorOf(() => readRecording([]))).code).toBe("decode");
  });

  it("only the first may be a header", async () => {
    const recording = await readRecording(['{"kind":"odd","data":{}}', '{"schema":"om3-record-1"}']);
    expect([recording.header, recording.messages.length, recording.skipped]).toEqual([null, 1, 1]);
  });

  it("those that are no message", () => {
    expect(lineMessage([])).toBeNull();
    expect(lineMessage({ kind: 5 })).toBeNull();
    expect(lineMessage({ kind: "visit", data: {} })).toBeNull();
    const message = lineMessage({ kind: "odd", data: {}, time: "soon", id: "x" })!;
    expect([message.kind, message.id, message.time]).toEqual(["odd", null, null]);
    const good = lineMessage({ kind: "odd", data: {}, time: "2026-12-03T05:00:00Z", id: 7 })!;
    expect([good.id, good.time]).toEqual([7, new Date("2026-12-03T05:00:00Z")]);
  });

  it("a mistake of the program is not hidden", () => {
    const own = new TypeError("mine");
    const data = {
      get visit(): never {
        throw own;
      },
    };
    expect(() => lineMessage({ kind: "visit", data })).toThrow(own);
  });
});

it("a recording without a header has no names", async () => {
  const recording = await readRecording(file("recordings", "no-header.ndjson.gz"));
  expect(recording.header).toBeNull();
  expect(recording.names.zone("weighbridge", "scale")).toBe("scale");
  expect((await readRecording(YARD)).names.zone("weighbridge", "scale")).toBe("Scale");
});

it("the header", async () => {
  const { header } = await readRecording(YARD);
  expect(header).toMatchObject({
    schema: "om3-record-1",
    unitId: "yard-unit",
    unitName: "Yard unit",
    boot: "fixture-1",
    place: null,
  });
  const full = await readRecording([
    JSON.stringify({
      ...{ schema: "om3-record-1", unit: 5, time: "2026-12-03T07:00:00Z", place: "p", from: "2026-12-01T00:00:00Z" },
      ...{ to: "2026-12-02T00:00:00Z", kinds: ["visit", 5], places: [{ id: "p" }, {}], streams: [{ id: "s" }] },
      ...{ alignments: [{ place: "p", state: "single" }, 5], recorded_from: "by hand", notes: "n" },
    }),
  ]);
  expect(full.header).toMatchObject({
    ...{ unitId: null, unitName: null, place: "p", kinds: ["visit"], recordedFrom: "by hand", notes: "n" },
    ...{ time: new Date("2026-12-03T07:00:00Z"), start: new Date("2026-12-01"), end: new Date("2026-12-02") },
  });
  expect(full.header!.places.map((p) => p.id)).toEqual(["p"]);
  expect(full.header!.streams.map((s) => s.id)).toEqual(["s"]);
  expect(full.header!.alignments.map((a) => a.state)).toEqual(["single"]);
  expect(RecordingHeader.read(full.header!.raw).toDict()).toEqual(full.header!.raw);
  expect(RecordingHeader.read({ schema: "another" }).schema).toBe("another");
});
