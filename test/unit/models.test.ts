// Reading leniently: wrong types read as missing, unknown fields are kept, and only what an object cannot do without is
// required.
import { describe, expect, it } from "vitest";
import type { Model } from "pdigger-outdoors-sdk";
import {
  Alignment,
  BaseMessage,
  Counts,
  Event,
  Frame,
  Health,
  Now,
  OutdoorsError,
  Page,
  Path,
  Place,
  Root,
  Stream,
  TrailerLoad,
  Visit,
  VisitMessage,
  type JsonObject,
} from "pdigger-outdoors-sdk";
import { copyJson, parseJson } from "../../src/internal/json.js";
import { Reader, readInt, readNum } from "../../src/internal/reader.js";
import { readMessage } from "../../src/messages.js";
import { FrameObject, Person, YardObject } from "../../src/models.js";
import { errorOf, load } from "../helpers/support.js";

const T = "2026-12-03T05:31:20.250Z";

describe("what is needed", () => {
  for (const [what, read, least] of [
    ["Stream", Stream.read, { id: "s" }],
    ["Place", Place.read, { id: "p" }],
    ["YardObject", YardObject.read, { id: "o" }],
    ["Now", Now.read, { place: "p" }],
    ["Visit", Visit.read, { id: "v", state: "open", start: T }],
    ["Event", Event.read, { time: T, kind: "moving" }],
    ["Path", Path.read, { visit: "v" }],
    ["Alignment", Alignment.read, { place: "p", state: "single" }],
    ["Frame", Frame.read, { stream: "s", g: 5, time: T }],
    ["Counts", Counts.read, {}],
    ["Root", Root.read, {}],
    ["Health", Health.read, {}],
    ["TrailerLoad", TrailerLoad.read, { position: "front" }],
  ] as [string, (data: unknown) => Model, JsonObject][]) {
    it(what, async () => {
      const full = { ...least, future: { x: [1] } };
      const model = read(full);
      expect(model.raw).toBe(full);
      const copied = model.toDict();
      expect(copied).toEqual(full);
      (copied.future as { x: number[] }).x.push(2);
      expect(full.future).toEqual({ x: [1] });
      expect(JSON.parse(JSON.stringify(model))).toEqual(full);
      for (const key of Object.keys(least)) {
        for (const wrong of [undefined, null, [], {}, true]) {
          expect((await errorOf(() => read({ ...least, [key]: wrong }))).code).toBe("decode");
        }
      }
      for (const wrong of [[], null, 5, "x"]) expect((await errorOf(() => read(wrong))).code).toBe("decode");
    });
  }
});

it("each trailer of a rig", () => {
  const sent = load("api", "visits-pieces.json").items as JsonObject[];
  const rigs = sent.map((v) => Visit.read(v));
  expect(rigs.map((v) => v.load?.perTrailer.map((t) => [t.position, t.state, t.band, t.text]))).toEqual([
    [
      ["front", "empty", [0, 10], "empty"],
      ["rear", "empty", [0, 10], "empty"],
    ],
    [
      ["front", "loaded", [50, 75], "loaded, about 50-75 % full"],
      ["rear", "hidden", null, "load not visible from here"],
    ],
    [
      ["front", "covered", null, "covered"],
      ["rear", null, null, "load not established"],
    ],
  ]);
  expect(rigs.map((v) => v.complete)).toEqual([true, false, true]);
  const rows = (sent[1]!.load as JsonObject).per_trailer as JsonObject[];
  expect(rigs[1]!.load!.perTrailer[0]!.toDict()).toEqual(rows[0]);
  expect(rigs[1]!.load!.toDict().per_trailer).toEqual(rows);
  for (const odd of [null, "two", { position: "front" }, [5, { state: "loaded" }]]) {
    expect(Visit.read({ id: "v", state: "closed", start: T, load: { per_trailer: odd } }).load!.perTrailer).toEqual([]);
  }
  expect(Visit.read(load("api", "visit.json")).load!.perTrailer).toEqual([]);
});

it("what is missing is named", async () => {
  for (const [read, message] of [
    [() => Visit.read({ id: "v", state: "open" }), "Visit: no time 'start'"],
    [() => Visit.read({ start: T, state: "open" }), "Visit: no 'id'"],
    [() => Frame.read({ stream: "s", time: T }), "Frame: no whole number 'g'"],
    [() => Frame.read([]), "Frame: not a JSON object"],
  ] as const) {
    expect((await errorOf(read)).message).toBe(message);
  }
});

it("wrong types read as missing", () => {
  const v = Visit.read({
    ...{ id: "v", state: "closed", start: T, end: 5, duration_s: "long", type: 7, trailers: 1.5, load: "full" },
    ...{ stops: { a: 1 }, zones: [5, { zone: "z" }, { zone: "z", start: T, end: "x" }] },
    ...{ cameras: [{ stream: "a", tracks: ["v1", 5] }, {}], doubts: [{ code: "gap" }, { text: "x" }] },
    ...{ complete: "yes", picture: 1, rev: true, colors: { cab: 5, body: "red" }, model: { name: "m" } },
  });
  expect([v.end, v.durationS, v.type, v.trailers, v.load, v.stops, v.rev, v.picture]).toEqual([
    ...[null, null, null, null, null, [], null, false],
  ]);
  expect(v.zones.map((z) => [z.zone, z.end])).toEqual([["z", null]]);
  expect(v.cameras.map((c) => [c.stream, c.tracks])).toEqual([["a", ["v1"]]]);
  expect([v.doubts.map((d) => d.code), v.complete]).toEqual([["gap"], false]);
  expect([v.colors!.cab, v.colors!.body, v.model]).toEqual([null, "red", "m"]);
});

it("what is not said is not so", () => {
  expect(Stream.read({ id: "s" }).picture).toBe(false);
  expect(Visit.read({ id: "v", state: "open", start: T, cargo: {} })).toMatchObject({
    ...{ picture: false, complete: false },
    cargo: { kind: null, count: null, fixed: false, text: null },
  });
  expect(Now.read({ place: "p" })).toMatchObject({ live: false, time: null, vehicles: 0, people: 0 });
});

it("what follows from the rest", () => {
  const v = Visit.read({ id: "v", state: "closed", start: T, end: "2026-12-03T05:31:30.750Z" });
  expect([v.durationS, v.complete]).toEqual([10.5, true]);
  expect(Visit.read({ id: "v", state: "closed", start: T, duration_s: -5 }).durationS).toBe(0);
  const now = Now.read({
    place: "p",
    objects: [
      { id: "a", kind: "vehicle" },
      { id: "b", kind: "person" },
    ],
  });
  expect([now.vehicles, now.people]).toEqual([1, 1]);
  expect(Now.read({ ...now.raw, vehicles: 4, people: 0 }).vehicles).toBe(4);
  expect(Person.read({ hi_vis: 0.5, hard_hat: 0.49 })).toMatchObject({ hiVis: true, hardHat: false });
  expect(Person.read({ hi_vis: true, hard_hat: "yes" })).toMatchObject({ hiVis: true, hardHat: null });
});

it("objects and frames", () => {
  const o = YardObject.read({
    id: "o",
    position: { x: 1, y: "far" },
    size_m: [1, 2],
    tracks: { a: "v1", b: 5 },
    boxes: { a: [0, 0, 1, 1], b: [0, 0, 1], c: [0, 0, 1, "x"] },
  });
  expect([o.x, o.y, o.sizeM, o.tracks, o.boxes]).toEqual([1, null, null, { a: "v1" }, { a: [0, 0, 1, 1] }]);
  expect(o.position).toBeNull();
  for (const read of [YardObject.read, FrameObject.read]) {
    expect(read({ id: "o", position: { x: 11.5, y: 0 } }).position).toEqual([11.5, 0]);
    expect(read({ id: "o", position: null }).position).toBeNull();
  }
  const f = Frame.read({ stream: "s", g: 5.0, time: T, objects: [{ id: "x", box: [0, 0, 1, 1] }, 5], raw: 5 });
  expect([f.g, f.run, f.packet, f.objects[0]!.box]).toEqual([5, 0, null, [0, 0, 1, 1]]);
});

it("points of zones", () => {
  const zones = [{ id: "z", polygon: [[0, 1], [2], "x", [3, 4.5]] }];
  expect(Place.read({ id: "p", zones }).zones[0]!.polygon).toEqual([
    [0, 1],
    [3, 4.5],
  ]);
});

it("keys that objects have by themselves", () => {
  const raw = JSON.parse('{"id":"o","tracks":{"__proto__":"v1"},"boxes":{"constructor":[0,0,1,1]}}') as JsonObject;
  const o = YardObject.read(raw);
  expect(Object.entries(o.tracks)).toEqual([["__proto__", "v1"]]);
  expect(Object.entries(o.boxes)).toEqual([["constructor", [0, 0, 1, 1]]]);
  expect(JSON.stringify(copyJson(raw))).toBe(JSON.stringify(raw));
});

it("pages", async () => {
  const page = Page.read({ items: [{ id: "a" }, {}, 5], next: "n", from: T }, Stream.read);
  expect([page.items.map((s) => s.id), page.next, page.start, page.end]).toEqual([["a"], "n", new Date(T), null]);
  for (const wrong of [{ items: {} }, {}, []]) {
    expect((await errorOf(() => Page.read(wrong, Stream.read))).code).toBe("decode");
  }
});

describe("numbers", () => {
  for (const [v, number, whole] of [
    [5, 5, 5],
    [5.5, 5.5, null],
    [-0, -0, 0],
    [true, null, null],
    ["5", null, null],
    [null, null, null],
    [2 ** 53 - 1, null, 2 ** 53 - 1],
    [1 - 2 ** 53, null, 1 - 2 ** 53],
    [2 ** 53, null, null],
    [-(2 ** 53), null, null],
    [1e12, 1e12, 1e12],
    [-1e12, -1e12, -1e12],
    [1e13, null, 1e13],
    [NaN, null, null],
    [Infinity, null, null],
    [1e300, null, null],
  ] as const) {
    it(String(v), () => {
      expect(readNum(v)).toBe(number);
      expect(readInt(v)).toBe(whole);
    });
  }
});

it("JSON only", () => {
  expect(parseJson('{"a": 1}')).toEqual({ a: 1 });
  expect(parseJson(String.raw`["\ud83d\ude00", "\\ud800"]`)).toEqual(["\u{1f600}", "\\ud800"]);
  const half = String.raw`{"\ud800": ["a\uDFFF", {"b": "\udbff\ud800", "c": 1, "d": null}]}`;
  expect(parseJson(half)).toEqual({ "\ufffd": ["a\ufffd", { b: "\ufffd\ufffd", c: 1, d: null }] });
  // half a pair as itself, in a string handed over as it is (Replay.ofLines, lines of a recording): the same
  expect(parseJson('"a\uD800b"')).toBe("a\uFFFDb");
  expect(parseJson('{"\uDC00": ["\uD83D\uDE00"]}')).toEqual({ "\uFFFD": ["\u{1F600}"] });
  for (const text of ["NaN", "[Infinity]", "{", "", "[".repeat(100_000)])
    expect(() => parseJson(text)).toThrow(SyntaxError);
});

describe("how deep JSON may be nested", () => {
  const nested = (n: number, inside = ""): string => "[".repeat(n) + inside + "]".repeat(n);

  it("a hundred levels, as in every language", () => {
    expect(() => parseJson(nested(100, " "))).not.toThrow();
    expect(() => parseJson(nested(101))).toThrow(new SyntaxError("JSON nested too deep"));
    expect(() => parseJson('{"a":'.repeat(101) + "1" + "}".repeat(101))).toThrow("JSON nested too deep");
    expect(() => parseJson('{"a":'.repeat(100) + "1" + "}".repeat(100))).not.toThrow();
  });

  it("what is in texts does not count, nor what is side by side", () => {
    expect(() => parseJson(JSON.stringify("[".repeat(5000)))).not.toThrow();
    expect(() => parseJson(JSON.stringify(`"${"[".repeat(5000)}\\"`))).not.toThrow();
    expect(() => parseJson(`[${Array(2000).fill("[]").join(",")}]`)).not.toThrow();
    expect(() => parseJson(`["\\\\",${nested(100)}]`)).toThrow("JSON nested too deep");
  });
});

it("messages", async () => {
  const visit = { id: "v", state: "closed", start: T, end: T };
  const message = readMessage("visit", { change: "closed", visit }, { id: 5 });
  expect(message).toBeInstanceOf(VisitMessage);
  expect(message).toBeInstanceOf(BaseMessage);
  expect(message).toMatchObject({ id: 5, change: "closed", visit: { id: "v" } });
  expect(message.describe()).toBe("visit closed: object v, 2026-12-03 05:31:20Z to 05:31:20Z (0 s), complete");
  expect(readMessage("visit", { visit }).describe()).toMatch(/^visit closed: /);
  const line = { id: 5, time: null, kind: "visit", data: { change: "closed", visit } };
  expect(message.toDict()).toEqual(line);
  expect(JSON.parse(JSON.stringify(message))).toEqual(line);
  const dated = readMessage("odd", {}, { time: new Date(T) });
  expect(dated.toDict()).toEqual({ id: null, time: T, kind: "odd", data: {} });
  for (const [kind, data] of [
    ["visit", {}],
    ["visit", { visit: 5 }],
    ["event", {}],
    ["stream", {}],
    ["odd", 5],
  ] as const) {
    expect((await errorOf(() => readMessage(kind, data))).code).toBe("decode");
  }
});

describe("a message keeps what came", () => {
  for (const [kind, data, id, time] of [
    ["visit", { change: "opened", visit: { id: "v", state: "open", start: T } }, 7, T],
    ["event", { time: T, kind: "moving" }, 7, T],
    ["alignment", { place: "p", state: "single" }, 7, T],
    ["stream", { id: "s" }, 7, T],
    ["now", { place: "p" }, null, T],
    ["gap", { missed: 3 }, null, T],
    ["hello", { boot: "b", id: 5, time: T }, null, null],
    ["bye", { reason: "slow" }, null, null],
    ["weather", { rain: true }, 7, T],
  ] as const) {
    it(kind, () => {
      const message = readMessage(kind, data, { id: 7, time: new Date(T) });
      expect(message.toDict()).toEqual({ id, time, kind, data });
    });
  }
});

it("a mistake in a reader is not hidden", () => {
  const own = new TypeError("mine");
  const read = (): never => {
    throw own;
  };
  expect(() => new Reader({ a: [1] }, "x").many("a", read)).toThrow(own);
  const refuse = (): never => {
    throw new OutdoorsError("decode", "no");
  };
  expect(new Reader({ a: [1] }, "x").many("a", refuse)).toEqual([]);
});
