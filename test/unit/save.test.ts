// Saving history and recording live messages to files that Replay reads.
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Replay, Saved, type JsonObject } from "pdigger-outdoors-sdk";
import { FakeUnit, makeEvent, makeVisit, type MakeVisit } from "pdigger-outdoors-sdk/testing";
import { writeAll } from "../../src/internal/files.js";
import { platform, type Files, type OpenFile } from "../../src/internal/platform.js";
import { Writer } from "../../src/internal/writer.js";
import { VISIT, all, clientOf, errorOf, inFolder, thrown, yardOf, yardUnit } from "../helpers/support.js";

type Row = JsonObject & { id: number | null; kind: string; time: string | null; data: JsonObject };

function lines(path: string): Row[] {
  const bytes = readFileSync(path);
  const text = (path.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8");
  expect(text.endsWith("\n")).toBe(true);
  return text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Row);
}

const changeOf = (row: Row): unknown => row.data.change;
const idOf = (row: Row): string => (row.data.visit as { id: string }).id;

let folder = "";
let leave = (): void => undefined;
let left: Promise<unknown> = Promise.resolve();

beforeEach(async () => {
  const ready = new Promise<void>((resolve) => {
    left = inFolder((path) => {
      folder = path;
      resolve();
      return new Promise<void>((done) => {
        leave = done;
      });
    });
  });
  await ready;
});

afterEach(async () => {
  vi.restoreAllMocks();
  leave();
  await left;
});

const at = (name: string): string => join(folder, name);
const files = (): string[] => readdirSync(folder).sort();

describe("save", () => {
  it("a saved unit says the same", async () => {
    const yard = yardOf(yardUnit());
    const path = at("all.ndjson");
    const saved = await yard.save(path);
    expect(saved).toBeInstanceOf(Saved);
    expect(saved.describe()).toBe(`saved 67 messages to ${path} (visit 39, event 21, alignment 5, stream 2)`);
    const row = { path, messages: 67, kinds: { alignment: 5, event: 21, stream: 2, visit: 39 } };
    expect(saved.toDict()).toEqual(row);
    expect(JSON.parse(JSON.stringify(saved))).toEqual(row);
    expect(Object.keys(saved.kinds)).toEqual(["alignment", "event", "stream", "visit"]);
    const replay = await Replay.open(path);
    const kind = "all";
    expect((await replay.visits({ kind })).toDict()).toEqual((await yard.visits({ kind })).toDict());
    expect((await replay.events()).toDict()).toEqual((await yard.events()).toDict());
    expect((await replay.places()).toDict()).toEqual((await yard.places()).toDict());
    expect((await replay.counts()).describe()).toEqual((await yard.counts()).describe());
    expect(files()).toEqual(["all.ndjson"]);
  });

  it("a reply that comes byte by byte", async () => {
    const ask = { since: "2026-12-03T06:00:00Z", until: "2026-12-03T06:10:00Z" };
    const [path, other] = [at("x.ndjson"), at("y.ndjson")];
    const saved = await yardOf(yardUnit({ chunk: 1 })).save(path, ask);
    expect(saved.messages).toBeGreaterThan(3);
    expect((await yardOf(yardUnit()).save(other, ask)).messages).toBe(saved.messages);
    expect(readFileSync(path, "utf8")).toBe(readFileSync(other, "utf8"));
  });

  it("a part of it", async () => {
    const yard = yardOf(yardUnit());
    const path = at("x.ndjson.gz");
    const hour = { since: "2026-12-03T06:00:00Z", until: "2026-12-03T07:00:00Z" };
    await yard.stream("cam-a").save(path, { ...hour, kinds: ["visit"] });
    const [header, ...rows] = lines(path) as [JsonObject & Record<string, { id: string; place: string }[]>, ...Row[]];
    expect([header.place, header.kinds]).toEqual(["weighbridge", ["visit"]]);
    expect(header.places!.map((p) => p.id)).toEqual(["weighbridge"]);
    expect(header.streams!.map((s) => s.id)).toEqual(["cam-a", "cam-b", "cam-c"]);
    expect(header.alignments!.map((a) => a.place)).toEqual(["weighbridge"]);
    expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(["visit"]));
    const visits = await (await Replay.open(path)).visits({ kind: "all" });
    expect(new Set(visits.map((v) => v.place))).toEqual(new Set(["weighbridge"]));
    const again = await yard.save(at("y.ndjson"), { day: "2026-10-27", kinds: ["event"] });
    expect(again.messages).toBe(0);
    const both = await yard.save(at("z.ndjson"), { day: "2026-10-27", kinds: "visit, event" });
    expect(both.kinds).toEqual({ visit: 8 });
    const there = await yard.save(at("w.ndjson"), { place: "north-gate", kinds: "alignment" });
    expect((lines(there.path)[0] as JsonObject).place).toBe("north-gate");
  });

  it("to the address of a file", async () => {
    const saved = await yardOf(yardUnit()).save(pathToFileURL(at("a b.ndjson")), { kinds: "stream" });
    expect(saved.path).toBe(at("a b.ndjson"));
    expect(files()).toEqual(["a b.ndjson"]);
  });

  it("what is not in the log is added", async () => {
    const fake = new FakeUnit();
    fake.addVisit(makeVisit("weighbridge-V000001", { type: "car" }));
    fake.addVisit(makeVisit("weighbridge-V000002", { end: null }));
    fake.closeVisit(makeVisit("weighbridge-V000003"));
    fake.publish("event", makeEvent("stopped", { id: "e1" }));
    fake.fail("getAlignment", { status: 404, code: "no_data" });
    await yardOf(fake).save(at("x.ndjson"));
    const [header, ...rows] = lines(at("x.ndjson")) as [JsonObject, ...Row[]];
    expect(header.alignments).toEqual([]);
    expect(rows.map((r) => [r.id, r.kind, changeOf(r)])).toEqual([
      [1, "visit", "closed"],
      [2, "event", undefined],
      [null, "visit", "closed"],
      [null, "visit", "opened"],
    ]);
    expect(rows[2]!.time).toBe("2026-12-03T05:34:02.000Z");
    expect(await (await Replay.open(at("x.ndjson"))).visits()).toHaveLength(3);
  });

  it("what went on after that time is saved as it is now", async () => {
    const visit = (n: number, rev: number, fields: MakeVisit = {}): JsonObject =>
      makeVisit(`weighbridge-V00000${n}`, { rev, ...fields });
    const fake = new FakeUnit();
    for (const n of [1, 2, 3, 4, 5]) {
      fake.publish("visit", { change: "opened", visit: visit(n, 1, { end: null }) });
    }
    fake.closeVisit(visit(4, 2));
    fake.addVisit(visit(1, 3)); // closed since
    fake.addVisit(visit(2, 2, { state: "merged", merged_into: "weighbridge-V000001" })); // part of another since
    fake.addVisit(visit(3, 2, { end: null, type: "car" })); // still here, and now known to be a car
    const yard = yardOf(fake);
    await yard.save(at("x.ndjson"));
    const added = lines(at("x.ndjson")).filter((r) => r.id === null);
    expect(added.map((r) => [changeOf(r), idOf(r).at(-1)])).toEqual([
      ["closed", "1"],
      ["updated", "3"],
      ["merged", "2"],
    ]);
    const replay = await Replay.open(at("x.ndjson"));
    expect((await replay.visits()).map((v) => v.state)).toEqual(["closed", "open", "closed", "open"]);
    for (const state of [null, "open", "closed", "merged"]) {
      expect((await replay.visits({ state })).toDict()).toEqual((await yard.visits({ state })).toDict());
    }
    expect((await all(replay.follow())).map((r) => r.id.at(-1)).sort()).toEqual(["1", "4"]);
  });

  it("only the newest version in the log counts", async () => {
    const fake = new FakeUnit();
    fake.closeVisit(makeVisit("v", { rev: 5 }));
    fake.closeVisit(makeVisit("v", { rev: 4 }));
    const saved = await yardOf(fake).save(at("x.ndjson"));
    expect(saved.messages).toBe(2);
  });

  it("a visit that turns out to have ended before that time", async () => {
    const fake = new FakeUnit();
    const open = makeVisit("weighbridge-V000001", { start: "2026-12-03T05:00:00Z", end: null, duration_s: 590 });
    fake.publish("visit", { change: "updated", visit: open }, { time: new Date("2026-12-03T05:10:02Z") });
    const ended = { start: "2026-12-03T05:00:00Z", end: "2026-12-03T05:09:50Z", rev: 2 };
    fake.addVisit(makeVisit("weighbridge-V000001", ended));
    const later = { start: "2026-12-03T05:20:00Z", end: "2026-12-03T05:30:00Z" };
    fake.closeVisit(makeVisit("weighbridge-V000002", later));
    const [yard, since] = [yardOf(fake), "2026-12-03T05:10:00Z"];
    await yard.save(at("x.ndjson"), { since });
    const replay = await Replay.open(at("x.ndjson"));
    expect((await yard.visits({ since })).map((v) => v.id)).toEqual(["weighbridge-V000002"]);
    expect((await replay.visits({ since })).toDict()).toEqual((await yard.visits({ since })).toDict());
    expect(await replay.visits({ state: "open" })).toHaveLength(0);
  });

  it("events without an id", async () => {
    const fake = new FakeUnit();
    const { id: _, ...event } = makeEvent();
    fake.publish("event", event);
    fake.publish("stream", { id: "cam-a", place: "weighbridge" });
    await yardOf(fake).save(at("x.ndjson"));
    const rows = lines(at("x.ndjson")).slice(1);
    expect(rows.map((r) => r.kind)).toEqual(["event", "stream"]);
  });

  function exported(...rows: unknown[]): Response {
    const text = rows.map((r) => `${typeof r === "string" ? r : JSON.stringify(r)}\n`).join("");
    return new Response(text, { headers: { "Content-Type": "application/x-ndjson" } });
  }

  it("an export without a header", async () => {
    const fake = new FakeUnit();
    const visit = makeVisit();
    fake.addVisit(visit);
    fake.publish("event", makeEvent("stopped", { id: "e1" }));
    const rows = [
      { id: 1, kind: "visit", data: { change: "closed", visit } },
      { id: 2, kind: "odd", data: 5 },
      { id: 3, kind: "visit", data: { visit: 5 } },
      { id: 4, data: {} },
    ];
    fake.reply("exportLog", exported(...rows));
    const saved = await yardOf(fake).save(at("x.ndjson"));
    const [header, ...kept] = lines(at("x.ndjson")) as [JsonObject, ...Row[]];
    expect(header.schema).toBe("om3-record-1");
    expect(kept.map((r) => r.kind)).toEqual(["visit", "odd", "visit", undefined, "event"]);
    expect(saved.kinds).toEqual({ visit: 2, odd: 1, event: 1, None: 1 });
  });

  it("events without an id are told apart by their time, kind, place, stream and visit; never by an id", async () => {
    // the export has one without an id; of the listed ones, that one is not written again, the others are (one
    // differs only in its visit, written "null"; one has an id that reads like the old key of the first)
    const fake = new FakeUnit();
    const time = "2026-12-03T06:00:00.000Z";
    const first = { ...makeEvent("stopped", { time }), id: null, stream: null, visit: null };
    const named = { ...first, visit: "null" };
    const looksLike = { ...first, id: `${time} stopped null` };
    for (const event of [first, named, looksLike]) fake.publish("event", event);
    fake.reply("exportLog", exported({ schema: "om3-record-1" }, { id: 1, kind: "event", time, data: first }));
    const saved = await yardOf(fake).save(at("x.ndjson"), { kinds: ["event"] });
    const rows = lines(at("x.ndjson")).slice(1);
    expect(rows.map((r) => [r.data.id, r.data.visit])).toEqual([
      [null, null],
      [null, "null"],
      [`${time} stopped null`, null],
    ]);
    expect(saved.messages).toBe(3);
  });

  it("an export read as a file: CRLF, byte order marks, blanks and blank lines", async () => {
    const fake = new FakeUnit();
    const body = `\ufeff{"schema":"om3-record-1"}\r\n\r\n \t{"id":1,"kind":"stream","data":{"id":"cam-a"}}\t\r\n\n  `;
    fake.reply("exportLog", new Response(body, { headers: { "Content-Type": "application/x-ndjson" } }));
    const saved = await yardOf(fake).save(at("x.ndjson"), { kinds: ["stream"] });
    expect(saved.kinds).toEqual({ stream: 1 });
    expect(lines(at("x.ndjson")).map((r) => r.kind ?? r.schema)).toEqual(["om3-record-1", "stream"]);
  });

  for (const [schema, shown] of [
    ["om3-record-2", '"om3-record-2"'],
    [null, "null"],
    [2, "a number"],
  ] as const) {
    it(`an export of another schema is refused, and nothing written: ${shown}`, async () => {
      const fake = new FakeUnit();
      fake.reply("exportLog", exported({ schema }, { id: 1, kind: "stream", data: { id: "cam-a" } }));
      const error = await errorOf(() => yardOf(fake).save(at("x.ndjson")));
      expect([error.code, error.message]).toEqual([
        "decode",
        `exportLog: not an om3-record-1 recording (its schema is ${shown})`,
      ]);
      expect([files(), fake.requests.length, fake.openStreams]).toEqual([[], 1, 0]);
    });
  }

  it("a line longer than 64 MiB is refused before it fills the memory, and the export is let go", async () => {
    const piece = new Uint8Array(2 ** 20).fill(0x61);
    let sent = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        sent += piece.length;
        controller.enqueue(piece);
      },
      cancel: () => void (cancelled = true),
    });
    const fake = new FakeUnit();
    fake.reply("exportLog", new Response(body, { headers: { "Content-Type": "application/x-ndjson" } }));
    const error = await errorOf(() => yardOf(fake).save(at("x.ndjson")));
    expect([error.code, error.message]).toEqual(["decode", "exportLog: a line is longer than 67108864 bytes"]);
    expect(sent).toBeLessThanOrEqual(66 * 2 ** 20); // a line without an end is not read to its end
    expect([cancelled, files()]).toEqual([true, []]);
  });

  for (const row of ["no json", "[]"]) {
    it(`an export that is none: ${row}`, async () => {
      const fake = new FakeUnit();
      fake.reply("exportLog", exported(row));
      const error = await errorOf(() => yardOf(fake).save(at("x.ndjson")));
      expect(error.code).toBe("decode");
      expect(error.message).toMatch(/^exportLog: a line is not /);
      expect(files()).toEqual([]);
    });
  }

  it("a folder that is not there is found out before anything is sent", async () => {
    const fake = yardUnit();
    const error = await thrown(() => yardOf(fake).save(at("nowhere/x.ndjson")));
    expect((error as { code: string }).code).toBe("ENOENT");
    expect(fake.requests).toEqual([]);
  });

  it("a signal that is aborted already comes before the file", async () => {
    const signal = AbortSignal.abort("enough");
    for (const yard of [yardOf(yardUnit()), yardOf(yardUnit()).stream("cam-a")]) {
      expect(await thrown(() => yard.save(at("nowhere/x.ndjson"), { signal }))).toBe("enough");
    }
  });

  it("a disk that is full leaves nothing behind", async () => {
    const real = await platform.files();
    const full: Files = {
      ...real,
      readFile: (path) => real.readFile(path),
      rename: (from, to) => real.rename(from, to),
      rm: (path, options) => real.rm(path, options),
      open: async (path, flags) => {
        const file = await real.open(path, flags);
        const open: OpenFile = { write: () => Promise.reject(new Error("disk full")), close: () => file.close() };
        return open;
      },
    };
    vi.spyOn(platform, "files").mockResolvedValue(full);
    expect(await thrown(() => yardOf(yardUnit()).save(at("x.ndjson")))).toEqual(new Error("disk full"));
    expect(files()).toEqual([]);
  });

  it("a window of words keeps the times the unit worked out", async () => {
    // the lists after the export ask for the export's own times: "-1h" and "now" sent again would mean later ones
    const fake = new FakeUnit();
    fake.publish("event", makeEvent("stopped", { id: "e0", time: "2026-12-03T11:01:00.000Z" }));
    fake.forget(1); // only in the history now
    fake.publish("event", makeEvent("stopped", { id: "e1", time: "2026-12-03T12:00:00.000Z" }));
    let moved = false;
    const later: typeof fake.fetch = (input, init) => {
      if (!moved && String(input instanceof Request ? input.url : input).includes("/visits")) {
        moved = true; // the unit's clock goes on while it is saved
        fake.publish("event", makeEvent("stopped", { id: "e2", time: "2026-12-03T12:02:00.000Z" }));
      }
      return fake.fetch(input, init);
    };
    await yardOf(fake, { fetch: later }).save(at("x.ndjson"), { since: "-1h", until: "now" });
    const lists = fake.requests.filter((r) => r.operation === "listVisits" || r.operation === "listEvents");
    expect(lists).toHaveLength(3);
    const times = new Set(lists.map((r) => `${r.params.from} ${r.params.to}`));
    expect([...times]).toEqual(["2026-12-03T11:00:00.000Z 2026-12-03T12:00:00.000Z"]);
    expect(
      lines(at("x.ndjson"))
        .slice(1)
        .map((row) => row.data.id),
    ).toEqual(["e1", "e0"]);
  });

  it("history is written page by page", async () => {
    // a page is written before the next one is asked for; when a later page fails, nothing is left
    const fake = new FakeUnit();
    for (let n = 0; n < 201; n++) {
      const time = `2026-12-03T05:${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}.000Z`;
      fake.publish("event", makeEvent("stopped", { id: `e${String(n).padStart(3, "0")}`, time }));
    }
    fake.forget(201);
    const write = vi.spyOn(Writer.prototype, "write");
    const failing: typeof fake.fetch = (input, init) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.pathname.endsWith("/events") && url.searchParams.has("cursor")) {
        const error = { error: { code: "invalid_param", message: "no", field: "cursor" } };
        return Promise.resolve(Response.json(error, { status: 400 }));
      }
      return fake.fetch(input, init);
    };
    const error = await errorOf(() => yardOf(fake, { fetch: failing }).save(at("x.ndjson"), { kinds: ["event"] }));
    expect([error.code, write.mock.calls.length]).toEqual(["invalid_param", 1 + 200]);
    expect(files()).toEqual([]);
  });

  it("with the client", async () => {
    const fake = yardUnit();
    const unit = clientOf(fake);
    const saved = await unit.save(at("x.ndjson"), { place: "weighbridge", since: "2026-12-03", until: "now" });
    expect(saved.messages).toBeGreaterThan(40);
    expect(await (await Replay.open(saved.path)).visits()).toHaveLength(10);
    fake.fail("exportLog", { status: 500, code: "internal" });
    expect((await errorOf(() => unit.save(at("y.ndjson"), { kinds: ["visit"] }))).code).toBe("internal");
    const signal = AbortSignal.abort("enough");
    expect(await thrown(() => unit.save(at("z.ndjson"), { signal }))).toBe("enough");
    expect(await thrown(() => yardOf(fake).save(at("z.ndjson"), { signal }))).toBe("enough");
    expect(files()).toEqual(["x.ndjson"]);
  });

  it("stopped in the middle it leaves nothing behind", async () => {
    const fake = yardUnit();
    const controller = new AbortController();
    const ask = fake.fetch;
    const stopping: typeof ask = (input, init) => {
      if (String(input).includes("/visits")) controller.abort("enough");
      return ask(input, init);
    };
    const yard = yardOf(fake, { fetch: stopping });
    expect(await thrown(() => yard.save(at("x.ndjson"), { signal: controller.signal }))).toBe("enough");
    expect([files(), fake.openStreams]).toEqual([[], 0]);
  });
});

describe("record", () => {
  it("so many messages", async () => {
    const fake = yardUnit({ stored: 5 });
    const unit = clientOf(fake);
    const saved = await unit.record(at("x.ndjson.gz"), { messages: 40, since: "2026-10-27" });
    expect(saved.messages).toBe(40);
    const [header, ...rows] = lines(at("x.ndjson.gz")) as [JsonObject, ...Row[]];
    expect(header.kinds).toEqual(["visit", "event", "alignment", "stream", "now"]);
    expect(header.recorded_from).toMatch(/^recorded from the live stream by pdigger-outdoors-sdk-ts\/\d/);
    expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(header.kinds as string[]));
    expect(rows.every((r) => typeof r.time === "string")).toBe(true);
    const visits = await (await Replay.open(at("x.ndjson.gz"))).visits();
    expect(visits.map((v) => v.id)).toContain(VISIT);
    const some = { messages: 1, place: "weighbridge", stream: "cam-a", kinds: ["now"] };
    const again = await unit.record(at("y.ndjson"), some);
    expect(again.kinds).toEqual({ now: 1 });
    const replay = await Replay.open(at("y.ndjson"));
    expect(await all(replay.watch("weighbridge"))).toHaveLength(1);
    const savedWithout = await errorOf(() => all(replay.follow()));
    expect(savedWithout.message).toBe("the recording holds no visits: it was saved without them");
    const metrics = await clientOf(await FakeUnit.open(at("y.ndjson"))).api.getMetrics();
    expect(metrics.items[0]).toEqual({ name: "outdoors_visits", labels: {}, value: 0 });
    expect(files()).toEqual(["x.ndjson.gz", "y.ndjson"]);
  });

  it("messages of kinds not known", async () => {
    const fake = new FakeUnit();
    fake.inject("event: odd_kind\ndata: {}\n\n");
    const saved = await clientOf(fake).record(at("x.ndjson"), { messages: 1 });
    expect(saved.kinds).toEqual({ odd_kind: 1 });
    expect(lines(at("x.ndjson"))[1]!.time).toBeNull();
  });

  it("a unit that does not say the time", async () => {
    const fake = new FakeUnit();
    fake.reply("getRoot", Response.json({ unit: { id: "u" }, boot: "b" }));
    fake.onIdle = () => fake.closeVisit(makeVisit());
    await clientOf(fake).record(at("x.ndjson"), { messages: 1, kinds: "visit" });
    const [header] = lines(at("x.ndjson"));
    expect(header).toMatchObject({ unit: { id: "u", name: null }, boot: "b", time: null, from: null, to: null });
  });

  function quiet(): { response: Response; asked: Promise<void> } {
    let tell = (): void => undefined;
    const asked = new Promise<void>((resolve) => {
      tell = resolve;
    });
    const body = new ReadableStream<Uint8Array>(
      {
        pull: () => {
          tell();
          return new Promise(() => undefined);
        },
      },
      { highWaterMark: 0 },
    );
    return { response: new Response(body), asked };
  }

  it("for some seconds", async () => {
    const fake = new FakeUnit();
    fake.reply("live", quiet().response);
    const saved = await clientOf(fake).record(at("x.ndjson"), { seconds: 0.05 });
    expect(saved.messages).toBe(0);
    expect(lines(at("x.ndjson"))).toHaveLength(1);
  });

  it("until it is stopped", async () => {
    const fake = new FakeUnit();
    const { response, asked } = quiet();
    fake.reply("live", response);
    const controller = new AbortController();
    const recording = thrown(() => clientOf(fake).record(at("x.ndjson"), { signal: controller.signal }));
    await asked;
    controller.abort("enough");
    expect(await recording).toBe("enough");
    expect(lines(at("x.ndjson"))).toHaveLength(1);
  });

  it("what is written is there at once, also as gzip", async () => {
    const fake = new FakeUnit();
    const seen: number[] = [];
    let n = 0;
    fake.onIdle = () => {
      seen.push(lines(at("x.ndjson.gz")).length);
      fake.closeVisit(makeVisit(`v${n++}`));
    };
    await clientOf(fake).record(at("x.ndjson.gz"), { messages: 3 });
    expect(seen).toEqual([1, 2, 3]);
    expect(lines(at("x.ndjson.gz"))).toHaveLength(4);
  });
});

describe("the writer", () => {
  it("stopped, it leaves nothing behind", async () => {
    const writer = await Writer.open(at("x.ndjson.gz"));
    await writer.write({ kind: "visit" });
    await writer.flush();
    expect(files()).toEqual(["x.ndjson.gz.part"]);
    await writer.abort();
    expect(files()).toEqual([]);
  });

  it("two saves to one file do not share its working file", async () => {
    // the second fails at once and leaves the first's working file alone; the first ends whole
    const first = await Writer.open(at("x.ndjson"));
    await first.write({ schema: "om3-record-1" });
    expect(await thrown(() => Writer.open(at("x.ndjson")))).toMatchObject({ code: "EEXIST" });
    expect(files()).toEqual(["x.ndjson.part"]);
    await first.write({ kind: "visit" });
    await first.finish();
    expect(lines(at("x.ndjson"))).toEqual([{ schema: "om3-record-1" }, { kind: "visit" }]);
    writeFileSync(at("y.ndjson.part"), "left by a save that was killed");
    expect(await thrown(() => yardOf(yardUnit()).save(at("y.ndjson")))).toMatchObject({ code: "EEXIST" });
    expect(readFileSync(at("y.ndjson.part"), "utf8")).toBe("left by a save that was killed");
    expect(files()).toEqual(["x.ndjson", "y.ndjson.part"]);
  });

  it("nothing new, nothing written", async () => {
    const writer = await Writer.open(at("x.ndjson.gz"));
    await writer.write({ kind: "visit" });
    await writer.flush();
    const whole = readFileSync(at("x.ndjson.gz.part"));
    await writer.flush();
    await writer.finish();
    expect(readFileSync(at("x.ndjson.gz"))).toEqual(whole);
  });

  it("a file that somebody took away does not hide what went wrong", async () => {
    const stopped = await Writer.open(at("x.ndjson"));
    rmSync(at("x.ndjson.part"));
    await stopped.abort();
    const ended = await Writer.open(at("y.ndjson"));
    rmSync(at("y.ndjson.part"));
    expect(await thrown(() => ended.finish())).toMatchObject({ code: "ENOENT", syscall: "rename" });
    expect(files()).toEqual([]);
  });

  it("hands on long files piece by piece", async () => {
    const writer = await Writer.open(at("x.ndjson"));
    const line = { kind: "visit", text: "x".repeat(600_000) };
    await writer.write(line);
    expect(readFileSync(at("x.ndjson.part"))).toHaveLength(0);
    await writer.write(line);
    expect(readFileSync(at("x.ndjson.part")).length).toBeGreaterThan(1_200_000);
    const saved = await writer.finish();
    expect([saved.messages, lines(at("x.ndjson")).length]).toEqual([2, 2]);
  });

  it("a working file that cannot be removed does not hide what went wrong", async () => {
    const real = await platform.files();
    const stuck: Files = {
      ...real,
      rm: () => Promise.reject(new Error("cannot remove")),
      open: async (path, flags) => {
        const file = await real.open(path, flags);
        return { write: () => Promise.reject(new Error("disk full")), close: () => file.close() };
      },
    };
    vi.spyOn(platform, "files").mockResolvedValue(stuck);
    expect(await thrown(() => yardOf(yardUnit()).save(at("x.ndjson")))).toEqual(new Error("disk full"));
  });

  it("a file that takes none of the bytes is an error, not a loop without end", async () => {
    const file: OpenFile = { write: async () => ({ bytesWritten: 0 }), close: async () => undefined };
    expect(await thrown(() => writeAll(file, new Uint8Array(3)))).toEqual(new Error("the file took none of 3 bytes"));
  });

  it("writes on when the system takes only some of the bytes", async () => {
    const real = await platform.files();
    const slow: Files = {
      ...real,
      rename: (from, to) => real.rename(from, to),
      open: async (path, flags) => {
        const file = await real.open(path, flags);
        return { write: (data) => file.write(data.subarray(0, 3)), close: () => file.close() };
      },
    };
    vi.spyOn(platform, "files").mockResolvedValue(slow);
    const writer = await Writer.open(at("x.ndjson"));
    await writer.write({ kind: "visit", text: "häßlich" });
    await writer.finish();
    expect(lines(at("x.ndjson"))).toEqual([{ kind: "visit", text: "häßlich" }]);
  });
});
