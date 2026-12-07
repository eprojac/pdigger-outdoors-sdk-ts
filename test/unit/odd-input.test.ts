// What is odd, broken or at the edge: replies, addresses, headers, times, files.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  EventMessage,
  OutdoorsClient,
  OutdoorsError,
  Replay,
  Visit,
  VisitReport,
  Yard,
  readRecording,
  summarize,
  type ClientOptions,
  type FetchLike,
  type JsonObject,
  type Message,
  type VisitsOptions,
  type WaitForOptions,
} from "pdigger-outdoors-sdk";
import { FakeUnit, makeEvent, makeVisit, useFake } from "pdigger-outdoors-sdk/testing";
import { LineCutter, decodeText } from "../../src/internal/bytes.js";
import { readMetrics } from "../../src/internal/calls.js";
import { platform, type Files, type OpenFile } from "../../src/internal/platform.js";
import { SseParser } from "../../src/internal/sse.js";
import { strip } from "../../src/internal/strings.js";
import { Writer } from "../../src/internal/writer.js";
import { parseTime } from "../../src/times.js";
import { VISIT, YARD, clientOf, errorOf, inFolder, text, thrown, yardOf, yardUnit } from "../helpers/support.js";

/** The code and the field of the error that this gives. */
async function failure(work: () => unknown): Promise<[string, string | null]> {
  const { code, field } = await errorOf(work);
  return [code, field];
}

// ---- metrics --------------------------------------------------------------------------------------------------------
describe("metrics", () => {
  for (const [line, read] of [
    [String.raw`x{path="C:\\new"} 1`, ["x", { path: String.raw`C:\new` }, 1]],
    [String.raw`x{path="a\nb\"c\t"} 1`, ["x", { path: 'a\nb"c\\t' }, 1]],
    ['x{a="} 1"} 2', ["x", { a: "} 1" }, 2]],
    ['x{a="\u2028", b="2",}\t1.5e3\r', ["x", { a: "\u2028", b: "2" }, 1500]],
    ['x{a="1",a="2"} 1', ["x", { a: "2" }, 1]],
    ["x{} .5", ["x", {}, 0.5]],
    ["a:b_1 5.", ["a:b_1", {}, 5]],
    ["x  -1E2", ["x", {}, -100]],
    ["x +1e400", ["x", {}, Infinity]],
    ["x -Inf", ["x", {}, -Infinity]],
    ["x +infinity", ["x", {}, Infinity]],
    ["x NaN", ["x", {}, NaN]],
    ["x 1 1700000000", null],
    ["not a metric 5", null],
    ["x 1_0", null],
    ["x 0x10", null],
    ["x \u0661", null],
    ["x 1\u00a0", null],
    ['x{a="1"}1', null],
    ['x{1a="1"} 1', null],
    ['x{a="1} 1', null],
    ["x{ } 1", null],
    ["x", null],
    ["# HELP x y", null],
    ["", null],
  ] as const) {
    it(JSON.stringify(line), () => {
      const items = readMetrics(line).items.map((m) => [m.name, m.labels, m.value]);
      expect(items).toEqual(read === null ? [] : [read]);
    });
  }

  it("a label may be called anything", () => {
    const [metric] = readMetrics('x{__proto__="p"} 1\ny 2').items;
    expect(Object.entries(metric!.labels)).toEqual([["__proto__", "p"]]);
  });
});

// ---- times ----------------------------------------------------------------------------------------------------------
function linesOf(...visits: JsonObject[]): string[] {
  const rows = visits.map((visit, n) => ({ id: n + 1, kind: "visit", data: { change: visit.state, visit } }));
  return [{ schema: "om3-record-1" }, ...rows].map((row) => JSON.stringify(row));
}

describe("times", () => {
  it("a stay that is too long to be true", async () => {
    const open = makeVisit("weighbridge-V000001", { end: null, duration_s: 1e12 });
    expect(Replay.ofLines(linesOf(open)).describe()).toMatch(/2026-12-03 05:31:20Z to 9999-12-31 23:59:59Z$/);
    const fake = new FakeUnit();
    const news = [open, makeVisit("weighbridge-V000001", { rev: 2 })];
    fake.onIdle = () => fake.publish("visit", { visit: news.shift()! });
    expect((await yardOf(fake).follow().take(1)).map((r) => r.id)).toEqual(["weighbridge-V000001"]);
  });

  it("a recording that ends with the calendar", async () => {
    const visit = makeVisit("v", { start: "9999-12-31T23:59:50Z", end: "9999-12-31T23:59:59.999Z" });
    expect((await Replay.ofLines(linesOf(visit)).now()).vehicles).toBe(1);
  });
});

// ---- addresses, headers, places -------------------------------------------------------------------------------------
describe("headers", () => {
  function noting(sent: Headers[]): FetchLike {
    return async (_, init) => {
      sent.push(new Headers(init!.headers));
      return Response.json({});
    };
  }

  it("every header is sent once", async () => {
    const sent: Headers[] = [];
    const fetch = noting(sent);
    const given = { "user-agent": "mine", accept: "text/html", authorization: "Basic x", "X-Site": "north" };
    await new Yard("http://x", { fetch, headers: given, token: "secret" }).about();
    await new Yard("http://x", { fetch, headers: given }).about();
    await new Yard("http://x", { fetch, headers: new Headers(given) }).about();
    const both = { "user-agent": "mine", accept: "application/json", "x-site": "north" };
    expect(sent.map((headers) => Object.fromEntries(headers))).toEqual([
      { ...both, authorization: "Bearer secret" },
      { ...both, authorization: "Basic x" },
      { ...both, authorization: "Basic x" },
    ]);
  });

  for (const value of ["secret\n", "sec\r\nX-Other: 1", "\u0441ecret", "secret\x7f", "secret\0", "s\u00e9cret"]) {
    it(`a secret that no header takes is refused and not shown: ${JSON.stringify(value)}`, async () => {
      const options: [ClientOptions, string][] = [
        [{ token: value }, "token"],
        [{ headers: { "X-Key": value } }, "headers"],
      ];
      for (const [given, field] of options) {
        const error = await errorOf(() => new Yard("http://x", given));
        expect([error.code, error.field]).toEqual(["invalid_param", field]);
        expect(error.message).toBe(`${field}: a line end or a character no header takes`);
      }
    });
  }

  it("tabs, and names that are none", async () => {
    const sent: Headers[] = [];
    await new Yard("http://x", { fetch: noting(sent), token: "two\twords and a tab" }).about();
    expect(sent[0]!.get("Authorization")).toBe("Bearer two\twords and a tab");
    expect(await failure(() => new Yard("http://x", { headers: { "a b": "1" } }))).toEqual([
      "invalid_param",
      "headers",
    ]);
    const odd = new Headers({ "X-Key": "s\u00e9cret" }); // a header object takes what the SDK does not
    expect(await failure(() => new Yard("http://x", { headers: odd }))).toEqual(["invalid_param", "headers"]);
  });
});

it("an empty place is not all places", async () => {
  const fake = new FakeUnit();
  fake.closeVisit(makeVisit());
  for (const yard of [yardOf(fake), yardOf(fake).place("weighbridge")]) {
    const place = "";
    for (const ask of [() => yard.visits({ place }), () => yard.events({ place }), () => yard.counts({ place })]) {
      expect(await failure(ask)).toEqual(["invalid_param", "place"]);
    }
  }
  const replay = Replay.ofLines(linesOf(makeVisit()));
  expect(await failure(() => replay.visits({ place: "" }))).toEqual(["invalid_param", "place"]); // as the unit says
});

it("only the path of the API is answered", async () => {
  const fake = new FakeUnit();
  const status = async (path: string): Promise<number> => (await fake.fetch(`http://fake/${path}`)).status;
  for (const path of ["places", "api/v4/places", "api/v34/places", "api/places", "", "api/v3places"]) {
    expect([path, await status(path)]).toEqual([path, 404]);
  }
  for (const path of ["api/v3", "api/v3/", "api/v3/places"]) expect([path, await status(path)]).toEqual([path, 200]);
});

// ---- replies that are not what the API documents --------------------------------------------------------------------
function page(status = 200, kind: string | null = "text/html", said: string | null = "<html>sign in</html>"): Response {
  const headers = new Headers({ Location: "http://elsewhere/" });
  if (kind !== null) headers.set("Content-Type", kind);
  return new Response(said, { status, headers });
}

describe("a sign-in page instead of the unit", () => {
  for (const [words, reply] of [
    ["200", () => page()],
    ["302", () => page(302)],
    ["204", () => page(204, null, null)],
    ["304", () => page(304, null, null)],
    ["what a browser shows of a redirect", () => Response.error()],
  ] as const) {
    it(`for simple mode: ${words}`, () =>
      inFolder(async (folder) => {
        const yard = new Yard("http://x", { fetch: async () => reply() });
        const asks: (() => unknown)[] = [
          () => yard.about(),
          () => yard.visits(),
          () => yard.picture("cam-a"),
          () => yard.picture({ visit: VISIT }),
          () => yard.follow({ since: "-1h" }).next(),
          () => yard.follow().next(),
          () => yard.save(join(folder, "x.ndjson")),
        ];
        for (const ask of asks) expect(await failure(ask)).toEqual(["decode", null]);
        expect(readdirSync(folder)).toEqual([]);
      }));
  }

  it("for the client", async () => {
    const unit = new OutdoorsClient("http://x", { fetch: async () => page() });
    for (const stream of [unit.live(), unit.follow(), unit.streams.frames("cam-a"), unit.export(), unit.api.live()]) {
      const error = await errorOf(() => stream.next());
      expect([error.code, error.status]).toEqual(["decode", 200]);
      expect(error.message).toMatch(/ is expected, not text\/html$/);
    }
    const error = await errorOf(() => unit.api.getMetrics());
    expect([error.code, error.message]).toEqual(["decode", "getMetrics: text/plain is expected, not text/html"]);
    const moved = new OutdoorsClient("http://x", { fetch: async () => page(301) });
    expect((await errorOf(() => moved.api.getRoot())).toString()).toBe(
      "HTTP 301 decode: getRoot: this is no reply of the API",
    );
  });

  it("after a break it ends a stream", async () => {
    const fake = new FakeUnit();
    fake.closeVisit(makeVisit());
    fake.byeAfter(2);
    const follow = yardOf(fake).follow({ since: "-1h" });
    expect((await follow.next()).value!.id).toBe("weighbridge-V000001");
    fake.reply("live", page(302));
    expect(await failure(() => follow.next())).toEqual(["decode", null]);
  });

  it("types with more to say", async () => {
    const bytes = new Uint8Array([1]);
    const headers = { "Content-Type": "Image/JPEG ; q=1" };
    const jpeg = new Yard("http://x", { fetch: async () => new Response(bytes, { headers }) });
    expect((await jpeg.picture("cam-a")).jpeg).toEqual(bytes);
    const odd = new Yard("http://x", { fetch: async () => new Response('{"items": []}', { status: 203 }) });
    expect(await odd.places()).toHaveLength(0);
  });
});

describe("error replies", () => {
  for (const [status, content, code, message] of [
    [404, '{"error": {"code": "x", "a": NaN}}', "not_found", '{"error": {"code": "x", "a": NaN}}'],
    [600, "", "decode", "HTTP 600"],
    [599, "", "internal", "HTTP 599"],
  ] as const) {
    it(`${status} ${content}`, () => {
      const error = OutdoorsError.fromReply(status, new TextEncoder().encode(content));
      expect([error.code, error.message]).toEqual([code, message]);
    });
  }
});

// ---- event streams and long lines -----------------------------------------------------------------------------------
describe("long lines", () => {
  const bytes = (said: string): Uint8Array => new TextEncoder().encode(said);

  it("the data of an event may be as long as the limit", async () => {
    const data = (said: string): string[] => new SseParser(10).feed(bytes(said)).map((e) => e.data);
    expect(data("data:1234\ndata:56789\n\n")).toEqual(["1234\n56789"]);
    expect(data("data:1234\ndata\ndata:5678\n\n")).toEqual(["1234\n\n5678"]);
    expect((await errorOf(() => data("data:1234\ndata:567890\n"))).code).toBe("decode");
    expect(data("data:1234\ndata:56789\n\ndata:1234\ndata:56789\n\n")).toHaveLength(2);
  });

  it("lines in pieces", () => {
    const cutter = new LineCutter();
    const pieces = ["", "a", "b", "c\nd\n\ne", "f\xd0", "\xb6\n", "g"];
    const lines = pieces.map((p) => [...cutter.feed(Uint8Array.from(p, (c) => c.charCodeAt(0)))].map(decodeText));
    expect(lines).toEqual([[], [], [], ["abc", "d", ""], [], ["ef\u0436"], []]);
    expect(decodeText(cutter.end())).toBe("g");
    expect(new LineCutter().end()).toHaveLength(0);
  });

  it("a line longer than its limit is its error, also before its end comes", () => {
    const tooLong = new Error("too long");
    const cutter = new LineCutter({ most: 4, error: () => tooLong });
    expect([...cutter.feed(bytes("abcd\nab"))].map(decodeText)).toEqual(["abcd"]);
    expect(() => [...cutter.feed(bytes("c"))]).not.toThrow();
    expect(() => [...cutter.feed(bytes("de"))]).toThrow(tooLong); // five bytes and no end yet
    expect(() => [...new LineCutter({ most: 4, error: () => tooLong }).feed(bytes("abcde\n"))]).toThrow(tooLong);
  });

  it("a long line is put together once", async () => {
    // the work grows with the line, not with its square: every piece is copied once, when the line is whole
    const size = 4 << 20;
    const cutter = new LineCutter();
    const piece = new Uint8Array(1 << 10).fill(0x78);
    for (let n = 0; n < size; n += piece.length) expect([...cutter.feed(piece)]).toEqual([]);
    const [line] = [...cutter.feed(bytes("\n"))];
    expect(line).toHaveLength(size);
  });
});

describe("very many blanks inside a text", () => {
  // the work grows with the text, not with its square: these take a few milliseconds, with the square a minute
  const blanks = " ".repeat(200_000);
  for (const [what, work] of [
    [
      "a line of a recording",
      async () => (await readRecording(linesOf({ ...makeVisit(), label: `a${blanks}b` }))).messages,
    ],
    ["a line that is no message", async () => (await readRecording([...linesOf(makeVisit()), `{${blanks}x`])).messages],
    ["a time", () => [parseTime(`2026-12-03${blanks}T05:00:00Z`) ?? "none"]],
    ["words", () => [strip(`a${blanks}b`)]],
    ["metrics", () => readMetrics(`x${blanks}y\nx${blanks}1`).items],
    ["the page of an error", () => [OutdoorsError.fromReply(502, new TextEncoder().encode(`<p>${blanks}</p>`))]],
  ] as [string, () => unknown[] | Promise<unknown[]>][]) {
    it(what, async () => {
      const start = performance.now();
      expect(await work()).toHaveLength(1);
      expect(performance.now() - start).toBeLessThan(10_000);
    });
  }
});

// ---- recordings -----------------------------------------------------------------------------------------------------
describe("recordings", () => {
  it("lines in memory read like a file", () =>
    inFolder(async (folder) => {
      const said = `\n\ufeff${linesOf(makeVisit()).join("\n \n")}\r\n\n`;
      const path = join(folder, "x.ndjson");
      writeFileSync(path, said);
      const [there, here] = [await readRecording(path), await readRecording(said.split("\n"))];
      expect(there.header).not.toBeNull();
      expect(here).toEqual(there);
      expect([here.messages.length, here.skipped]).toEqual([1, 0]);
    }));

  it("names are made once for a recording", async () => {
    const header = text("recordings", "yard-synthetic.ndjson").split("\n", 1);
    const event = '{"kind":"event","data":{"time":"2026-12-03T05:00:00Z","kind":"stopped"}}';
    const recording = await readRecording([...header, event, event, event]);
    const names = recording.messages.map((m) => (m as EventMessage).event.names);
    expect(names).toHaveLength(3);
    expect(names[0]!.zone("weighbridge", "scale")).toBe("Scale");
    expect(names.every((n) => n === names[0])).toBe(true);
    expect(recording.names).toBe(names[0]);
  });

  it("a replay checks what it is asked at once", async () => {
    const replay = await Replay.open(YARD);
    const boat = "boat" as "person";
    expect(await failure(() => replay.follow({ kind: boat }))).toEqual(["invalid_param", "kind"]);
    expect(await failure(() => replay.watch("weighbridge", { kind: boat }))).toEqual(["invalid_param", "kind"]);
    expect(await failure(() => replay.watch())).toEqual(["which_place", "place"]);
  });

  it("messages give copies", async () => {
    const [message] = (await Replay.open(YARD)).messages;
    const row = message!.toDict();
    for (const key of Object.keys(row.data as JsonObject)) delete (row.data as JsonObject)[key];
    expect(Object.keys(message!.data)).not.toEqual([]);
  });
});

// ---- arguments ------------------------------------------------------------------------------------------------------
describe("arguments", () => {
  const last = "last is a number and s, m, h or d, as in '2h', not";
  const day = "day is a date, as in '2026-11-06', not";
  const limit = "limit is a whole number, 1 or more, not";
  for (const [asked, message] of [
    [{ last: 2 }, `${last} 2`],
    [{ last: new Date(0) }, `${last} ${String(new Date(0))}`],
    [{ last: "" }, `${last} ''`],
    [{ last: " 2 h" }, `${last} ' 2 h'`],
    [{ day: 20261106 }, `${day} '20261106'`],
    [{ day: "" }, `${day} ''`],
    [{ limit: "5" }, `${limit} '5'`],
    [{ limit: 2.5 }, `${limit} 2.5`],
    [{ limit: -1 }, `${limit} -1`],
    [{ limit: Infinity }, `${limit} Infinity`],
  ] as const) {
    it(`of another type are refused by name: ${message}`, async () => {
      const fake = yardUnit();
      for (const source of [yardOf(fake), await Replay.open(YARD)]) {
        const error = await errorOf(() => source.visits(asked as VisitsOptions));
        expect([error.code, error.field, error.message]).toEqual(["invalid_param", Object.keys(asked)[0], message]);
      }
      expect(fake.requests).toEqual([]);
    });
  }

  for (const every of [NaN, Infinity, -Infinity, -1, 86_400.5]) {
    it(`frames every ${every} s: refused before anything is asked, with since or without`, async () => {
      const fake = yardUnit();
      for (const since of [null, "2026-12-03T06:57:00Z"]) {
        const error = await errorOf(() => clientOf(fake).streams.frames("cam-a", { every, since }));
        const message = "every is a number of seconds from 0 to 86400";
        expect([error.code, error.field, error.message]).toEqual(["invalid_param", "every", message]);
      }
      expect(fake.requests).toEqual([]);
    });
  }

  for (const [minS, ids] of [
    [null, "abc"],
    [0, "abc"],
    [0.001, "ac"],
    [59.999, "ac"],
    [60, "a"],
    [60.001, ""],
  ] as const) {
    it(`stays of at least ${minS} s`, async () => {
      const stays = { a: { duration_s: 60 }, b: { end: null }, c: { duration_s: 59.999 } };
      const visits = Object.entries(stays).map(([id, more]) => makeVisit(id, more));
      const fake = new FakeUnit();
      for (const v of visits) fake.addVisit(v);
      for (const source of [Replay.ofLines(linesOf(...visits)), yardOf(fake)]) {
        expect((await source.visits({ minS })).map((r) => r.id).join("")).toBe(ids);
      }
    });
  }

  it("counts of a place without data: nothing, or an error when an end is open", async () => {
    const header = { schema: "om3-record-1", places: [{ id: "a" }, { id: "b" }] };
    const lines = [JSON.stringify(header), ...linesOf(makeVisit("v", { place: "a" })).slice(1)];
    for (const source of [Replay.ofLines(lines), yardOf(new FakeUnit(lines))]) {
      const counts = await source.counts("b", { day: "2026-12-03", bucket: "day" });
      expect(counts.describe()).toBe("b, vehicles, 2026-12-03 00:00:00Z to 2026-12-04 00:00:00Z: 0 came, 0 left");
      for (const open of [{}, { since: "2026-12-03" }, { until: "2026-12-03" }]) {
        expect((await failure(() => source.counts("b", open)))[0]).toBe("no_data");
      }
    }
  });

  it("an empty bucket is none", async () => {
    for (const source of [yardOf(yardUnit()), await Replay.open(YARD)]) {
      expect(await failure(() => source.counts({ bucket: "" as "day" }))).toEqual(["invalid_param", "bucket"]);
    }
  });
});

// ---- files ----------------------------------------------------------------------------------------------------------
describe("files", () => {
  it("an export without any line is still a recording", () =>
    inFolder(async (folder) => {
      const fake = new FakeUnit();
      for (const [name, kinds] of [
        ["x.ndjson", null],
        ["y.ndjson", "stream"],
      ] as const) {
        const path = join(folder, name);
        fake.reply("exportLog", new Response(null, { headers: { "Content-Type": "application/x-ndjson" } }));
        expect((await yardOf(fake).save(path, { kinds })).messages).toBe(0);
        const replay = await Replay.open(path);
        expect((await replay.places()).map((p) => p.id)).toEqual(["weighbridge"]);
        expect(readFileSync(path, "utf8").trimEnd().split("\n")).toHaveLength(1);
      }
    }));

  /** Files on a disk that takes so many bytes, or does something else to a file. */
  async function onDisk<T>(change: (file: OpenFile) => Partial<OpenFile>, work: () => Promise<T>): Promise<T> {
    const real: Files = await platform.files();
    const open: Files["open"] = async (path, flags) => {
      const there = await real.open(path, flags);
      return { write: (data) => there.write(data), close: () => there.close(), ...change(there) };
    };
    const spy = vi.spyOn(platform, "files").mockResolvedValue({
      readFile: (path) => real.readFile(path),
      rename: (from, to) => real.rename(from, to),
      rm: (path, options) => real.rm(path, options),
      open,
    });
    try {
      return await work();
    } finally {
      spy.mockRestore();
    }
  }

  for (const name of ["x.ndjson", "x.ndjson.gz"]) {
    for (const room of [0, 1000]) {
      it(`a full disk leaves nothing behind: ${name}, ${room} bytes`, () =>
        inFolder(async (folder) => {
          let left = room;
          const full = new Error("no space left on device");
          const writes = (file: OpenFile): Partial<OpenFile> => ({
            write: async (data) => {
              const part = data.subarray(0, left);
              if (part.length === 0) throw full;
              left -= part.length;
              return file.write(part);
            },
          });
          const save = (): Promise<unknown> => yardOf(yardUnit()).save(join(folder, name));
          expect(await thrown(() => onDisk(writes, save))).toBe(full);
          expect(readdirSync(folder)).toEqual([]);
        }));
    }
  }

  it("a folder cannot be written to", () =>
    inFolder(async (folder) => {
      for (const name of ["folder", "folder.gz"]) {
        mkdirSync(join(folder, name));
        for (const save of [
          () => yardOf(yardUnit()).save(join(folder, name)),
          () => clientOf(yardUnit()).save(join(folder, name)),
        ]) {
          expect((await thrown(save)) as Error).toMatchObject({ syscall: "rename" });
        }
      }
      expect(readdirSync(folder).sort()).toEqual(["folder", "folder.gz"]);
    }));

  it("the end of a file that cannot be written", () =>
    inFolder(async (folder) => {
      const path = join(folder, "x.ndjson.gz");
      const lost = new Error("bad file descriptor");
      const failing = (file: OpenFile): Partial<OpenFile> => ({
        close: async () => {
          await file.close();
          throw lost;
        },
      });
      const finish = async (direct: boolean): Promise<void> => {
        const writer = await Writer.open(path, { direct });
        await writer.write({ kind: "visit" });
        await writer.finish();
      };
      expect(await thrown(() => onDisk(failing, () => finish(false)))).toBe(lost);
      expect(readdirSync(folder)).toEqual([]);
      // what was recorded stays
      expect(await thrown(() => onDisk(failing, () => finish(true)))).toBe(lost);
      expect(existsSync(path)).toBe(true);
    }));

  it("no message is wanted, or for no time", () =>
    inFolder(async (folder) => {
      for (const options of [{ messages: 0 }, { seconds: 0 }, { seconds: -1, messages: 5 }]) {
        const fake = yardUnit();
        const path = join(folder, "x.ndjson");
        const saved = await clientOf(fake).record(path, { ...options, since: "2026-12-01" });
        expect(saved.messages).toBe(0);
        expect((await Replay.open(path)).header).not.toBeNull();
        // nothing but what the header tells is asked for
        const header = ["getRoot", "listPlaces", "listStreams", "getAlignment", "getAlignment", "getAlignment"];
        expect(fake.requests.map((r) => r.operation)).toEqual(header);
      }
    }));
});

// ---- waiting --------------------------------------------------------------------------------------------------------
describe("waiting", () => {
  it("an error of the caller is passed on", async () => {
    const own = new OutdoorsError("timeout", "the caller's own");
    const fits = (): boolean => {
      throw own;
    };
    for (const timeoutMs of [null, 5000]) {
      const unit = clientOf(yardUnit());
      expect(await thrown(() => unit.waitFor(fits, { since: "2026-12-01", timeoutMs }))).toBe(own);
    }
  });

  it("a disk that does not answer is no end of a recording", () =>
    inFolder(async (folder) => {
      const lost = new Error("connection timed out");
      const flush = vi.spyOn(Writer.prototype, "flush").mockResolvedValueOnce().mockRejectedValue(lost);
      try {
        const record = clientOf(yardUnit()).record(join(folder, "x.ndjson"), { seconds: 5, since: "2026-12-01" });
        expect(await thrown(() => record)).toBe(lost);
      } finally {
        flush.mockRestore();
      }
    }));

  it("what went wrong first is the error, not what fails after it", () =>
    inFolder(async (folder) => {
      const full = new Error("disk full");
      const real = Writer.prototype.finish;
      const write = vi.spyOn(Writer.prototype, "write").mockResolvedValueOnce().mockRejectedValue(full);
      const finish = vi.spyOn(Writer.prototype, "finish").mockImplementation(async function (this: Writer) {
        await real.call(this).catch(() => undefined);
        throw new Error("cannot close");
      });
      try {
        const record = clientOf(yardUnit()).record(join(folder, "x.ndjson"), { messages: 5, since: "2026-12-01" });
        expect(await thrown(() => record)).toBe(full);
        expect(finish).toHaveBeenCalledTimes(1);
      } finally {
        write.mockRestore();
        finish.mockRestore();
      }
    }));

  it("a signal that is aborted already counts, whatever the wait", async () => {
    const signal = AbortSignal.abort("enough");
    for (const timeoutMs of [0, -1, null, 5000]) {
      const fake = new FakeUnit();
      expect(await thrown(() => clientOf(fake).waitFor("left", { timeoutMs, signal }))).toBe("enough");
      expect(fake.requests).toEqual([]);
    }
  });

  it("a wait that is no number is no wait", async () => {
    const fake = new FakeUnit();
    const error = await errorOf(() => clientOf(fake).waitFor("left", { timeoutMs: NaN }));
    expect([error.code, error.field, error.message]).toEqual([
      "invalid_param",
      "timeoutMs",
      "timeoutMs is a number of milliseconds",
    ]);
    expect(fake.requests).toEqual([]);
  });

  it("only its own options go on to the live stream", async () => {
    // from JavaScript more may come, such as `resume: false`: that stream would end with its first connection
    const fake = new FakeUnit();
    fake.byeAfter(1);
    fake.onIdle = () => fake.publish("event", makeEvent("left"));
    const options: WaitForOptions = Object.assign({ timeoutMs: null }, { resume: false, lastId: 7 });
    const found = await clientOf(fake).waitFor("left", options);
    expect(found).toBeInstanceOf(EventMessage);
    expect(fake.requests.filter((r) => r.operation === "live")).toHaveLength(2);
  });

  for (const [timeoutMs, words] of [
    [0, "0"],
    [10, "0.01"],
    [-1000, "-1"],
  ] as const) {
    it(`waits are written as short as possible: ${words}`, async () => {
      const fake = new FakeUnit();
      fake.onIdle = () => fake.publish("event", makeEvent("stopped"));
      const error = await errorOf(() => clientOf(fake).waitFor("left", { timeoutMs }));
      expect(error.message).toBe(`waited ${words} s for a 'left' event`);
      expect(fake.requests.length === 0).toBe(timeoutMs <= 0);
    });
  }

  it("long waits are written in full", async () => {
    for (const [timeoutMs, words] of [
      [2_000_000_000, "2000000"],
      [1_234_567_000, "1234567"],
    ] as const) {
      const fake = new FakeUnit();
      fake.onIdle = () => fake.publish("event", makeEvent("stopped"));
      const real = globalThis.setTimeout;
      const quick = vi
        .spyOn(globalThis, "setTimeout")
        .mockImplementation(((work: () => void, ms: number) =>
          real(work, ms === timeoutMs ? 0 : ms)) as typeof setTimeout);
      try {
        const error = await errorOf(() => clientOf(fake).waitFor("left", { timeoutMs }));
        expect(error.message).toBe(`waited ${words} s for a 'left' event`);
      } finally {
        quick.mockRestore();
      }
    }
  });
});

// ---- sums -----------------------------------------------------------------------------------------------------------
it("sums are made in one way: one after the other", () => {
  const seconds = [7.781, 28.4343, 10.5093, 14.3249];
  const stops = seconds.map((duration_s) => ({ start: "2026-12-03T05:32:00Z", duration_s }));
  const report = new VisitReport(Visit.read(makeVisit("v", { stops })));
  expect([report.stoppedS, summarize([report]).stoppedS]).toEqual([61.049, 61.049]);
  const stays = seconds.map((duration_s, n) => new VisitReport(Visit.read(makeVisit(`v${n}`, { duration_s }))));
  expect(summarize(stays).meanS).toBe(15.262);
});

// ---- tests of programs ----------------------------------------------------------------------------------------------
it("a fake within a fake", async () => {
  const [fake, other] = [new FakeUnit(), new FakeUnit()];
  fake.closeVisit(makeVisit());
  const work = async (): Promise<number> => (await new Yard().visits()).length;
  const seen = await useFake(other, async () => [await useFake(fake, work), await work()]);
  expect(seen).toEqual([1, 0]);
});

it("kinds of messages are told by their class", async () => {
  const found: Message = await clientOf(yardUnit()).waitFor("stopped", { since: "2026-12-01" });
  expect(found).toBeInstanceOf(EventMessage);
});
