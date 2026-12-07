// The fake unit: that it answers and misbehaves as it says.
import { describe, expect, it } from "vitest";
import { Recording, Replay, Yard, readRecording, type FetchLike, type JsonObject } from "pdigger-outdoors-sdk";
import {
  FakeExhausted,
  FakeTime,
  FakeUnit,
  makeEvent,
  makeVisit,
  useFake,
  type Operation,
} from "pdigger-outdoors-sdk/testing";
import { BASE } from "../../src/internal/calls.js";
import { SseParser } from "../../src/internal/sse.js";
import {
  VISIT,
  YARD,
  all,
  clientOf,
  errorOf,
  everything,
  frames,
  pieces,
  text,
  thrown,
  yardOf,
  yardUnit,
} from "../helpers/support.js";

/** Asks a fake unit something. */
function get(fake: FakeUnit, path: string, headers: Record<string, string> = {}): Promise<Response> {
  return fake.fetch(`http://fake${BASE}${path}`, { headers });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function json(fake: FakeUnit, path: string, headers: Record<string, string> = {}): Promise<any> {
  return (await get(fake, path, headers)).json();
}

/** The events of a stream until the fake has nothing left, or the stream breaks or ends. */
async function events(
  fake: FakeUnit,
  path: string,
  headers: Record<string, string> = {},
): Promise<[kind: string, data: JsonObject][]> {
  const out: [string, JsonObject][] = [];
  const parser = new SseParser();
  const reply = await get(fake, path, headers);
  const end = await thrown(async () => {
    for await (const piece of pieces(reply)) {
      for (const e of parser.feed(piece)) out.push([e.event, JSON.parse(e.data) as JsonObject]);
    }
    throw new Error("the end");
  });
  expect([FakeExhausted.name, "TypeError", "Error"]).toContain((end as Error).name);
  return out;
}

async function kinds(fake: FakeUnit, path: string, headers: Record<string, string> = {}): Promise<string[]> {
  return (await events(fake, path, headers)).map(([kind]) => kind);
}

describe("parameters are checked", () => {
  for (const [path, field] of [
    ["/visits?color=red", "color"],
    ["/visits?place=weighbridge&place=loading-yard", "place"],
    ["/visits?place=", "place"],
    ["/visits?place=nowhere", "place"],
    ["/visits?stream=nothing", "stream"],
    ["/visits?kind=boat", "kind"],
    ["/visits?type=boat", "type"],
    ["/visits?load=full", "load"],
    ["/visits?state=gone", "state"],
    ["/visits?complete=yes", "complete"],
    ["/visits?min_s=-1", "min_s"],
    ["/visits?zone=nowhere", "zone"],
    ["/visits?place=loading-yard&zone=scale", "zone"],
    ["/counts?zone=nowhere", "zone"],
    ["/counts?min_s=-1", "min_s"],
    ["/visits?from=soon", "from"],
    ["/visits?from=2026-12-03&to=2026-12-01", "from"],
    ["/visits?order=up", "order"],
    ["/visits?limit=0", "limit"],
    ["/visits?limit=201", "limit"],
    ["/visits?limit=x", "limit"],
    ["/visits?limit=x5", "limit"],
    ["/visits?limit=5x", "limit"],
    ["/visits?limit=-5", "limit"],
    ["/visits?limit=5.0", "limit"],
    ["/visits?limit=0000000005", "limit"],
    ["/visits?min_s=x5", "min_s"],
    ["/visits?min_s=5x", "min_s"],
    ["/visits?min_s=1e3", "min_s"],
    ["/visits?cursor=abc", "cursor"],
    ["/visits?cursor=W10=", "cursor"],
    ["/visits?cursor=%25", "cursor"],
    ["/events?kind=odd", "kind"],
    ["/counts?bucket=week", "bucket"],
    ["/streams?kind=x", "kind"],
    ["/streams/cam-a/frames?layers=all", "layers"],
    ["/streams/cam-a/frames?layers=raw,raw", "layers"],
    ["/streams/cam-a/frames?every=x", "every"],
    ["/streams/cam-a/frames/x", "g"],
    ["/streams/cam-a/live?max_s=3601", "max_s"],
    ["/live?kinds=visit,odd", "kinds"],
    ["/live?max_s=0", "max_s"],
    ["/live?max_s=3601", "max_s"],
    ["/export?kinds=now", "kinds"],
    [`/visits/${VISIT}/picture?when=later`, "when"],
    ["/places/weighbridge/now?kind=x", "kind"],
    ["/visits?place=loading-yard&stream=cam-a", "stream"],
    ["/events?place=weighbridge&stream=yard-a", "stream"],
    ["/live?place=loading-yard&stream=cam-a", "stream"],
    ["/visits?min_s=100000000.5", "min_s"],
    ["/counts?min_s=100000000.5", "min_s"],
    ["/streams/cam-a/frames?every=86400.5", "every"],
    [`/visits/${VISIT}/path?step=3600.5`, "step"],
    ["/events?visit=a%20b", "visit"],
    ["/events?visit=_a", "visit"],
    [`/events?visit=${"x".repeat(97)}`, "visit"],
  ] as const) {
    it(path, async () => {
      const reply = await get(yardUnit(), path);
      expect(reply.status).toBe(400);
      expect(reply.headers.get("X-OM3-Boot")).toBe("fixture-1");
      const { error } = (await reply.json()) as { error: JsonObject };
      expect([error.code, error.field]).toEqual(["invalid_param", field]);
    });
  }

  for (const path of [
    "/visits?place=weighbridge&stream=cam-a&min_s=100000000",
    "/events?place=loading-yard&stream=yard-a&visit=nothing.1:2-3_4@5",
    `/events?visit=${"x".repeat(96)}`,
    "/counts?min_s=100000000",
    "/streams/cam-a/frames?every=86400",
    `/visits/${VISIT}/path?step=3600`,
  ]) {
    it(`just right: ${path}`, async () => expect((await get(yardUnit(), path)).status).toBe(200));
  }

  it("every word there is for a kind, a load, a state and a bucket", async () => {
    const words = {
      "/events?kind": [
        ...["arrived", "left", "moving", "stopped", "reversing", "entered", "exited", "crossed", "load", "type"],
        ...["cargo", "stream_up", "stream_down", "aligned", "alignment_weak"],
      ],
      "/visits?kind": ["vehicle", "person"],
      "/visits?load": ["loaded", "empty", "covered", "hidden", "none"],
      "/visits?type": ["semi_trailer", "car", "none"],
      "/visits?state": ["open", "closed", "merged"],
      "/visits?complete": ["true", "false"],
      "/visits?order": ["asc", "desc"],
      "/counts?kind": ["vehicle", "person"],
      "/counts?bucket": ["hour", "day"],
      "/streams?kind": ["camera", "recording"],
      "/live?max_s=1&kinds": ["visit", "event", "alignment", "stream", "now", "visit,now"],
      "/export?kinds": ["visit", "event", "alignment", "stream", "event,stream"],
      "/streams/cam-a/frames?layers": ["clean", "raw", "clean,raw"],
      "/places/weighbridge/now?kind": ["vehicle", "person"],
    };
    for (const [path, known] of Object.entries(words)) {
      for (const word of known) {
        const reply = await get(yardUnit(), `${path}=${word}`);
        expect([path, word, reply.status]).toEqual([path, word, 200]);
        await reply.body?.cancel();
        // words are taken as they are written
        const loud = await get(yardUnit(), `${path}=${word.toUpperCase()}`);
        expect([path, word, loud.status]).toEqual([path, word, 400]);
      }
    }
  });

  it("in the unit's own words", async () => {
    for (const [path, message] of [
      ["/visits?min_s=-1", "min_s is a number of seconds from 0 to 1e+08, not '-1'"],
      ["/streams/cam-a/frames?every=86401", "every is a number of seconds from 0 to 86400, not '86401'"],
      [`/visits/${VISIT}/path?step=x`, "step is a number of seconds from 0 to 3600, not 'x'"],
      ["/live?place=loading-yard&stream=cam-a", "stream 'cam-a' is not at place 'loading-yard'"],
      ["/events?visit=a%20b", "'a b' is not a visit's id"],
    ] as const) {
      expect((await json(yardUnit(), path)).error.message).toBe(message);
    }
  });

  it("a stream that is at no place fits every one", async () => {
    const streams = [{ id: "x" }, { id: "y", place: "p" }];
    const fake = new FakeUnit([
      JSON.stringify({ schema: "om3-record-1", places: [{ id: "p" }, { id: "q" }], streams }),
    ]);
    expect((await get(fake, "/visits?place=q&stream=x")).status).toBe(200);
    expect((await get(fake, "/visits?place=p&stream=y")).status).toBe(200);
    expect((await get(fake, "/visits?place=q&stream=y")).status).toBe(400);
  });
});

describe("what is not there", () => {
  for (const [path, code] of [
    ["/nothing", "not_found"],
    ["/visits/x/y/z", "not_found"],
    ["/visits/", "not_found"],
    ["/visits/nothing", "not_found"],
    ["/streams/x", "not_found"],
    ["/streams/x/live", "not_found"],
    ["/streams/x/frames", "not_found"],
    ["/streams/x/frames/latest", "not_found"],
    ["/places/x/now", "not_found"],
    ["/streams/cam-a/frames/7", "no_data"],
    ["/streams/cam-a/frames/latest", "no_data"],
    ["/streams/cam-a/picture?at=2020-01-01", "no_data"],
    ["/streams/cam-a/picture?at=2030-01-01", "no_data"],
    ["/places/weighbridge/now?at=2020-01-01", "no_data"],
    [`/visits/${VISIT.replace("17", "24")}/picture`, "no_data"],
  ] as const) {
    it(path, async () => {
      const reply = await get(yardUnit(), path);
      const { error } = (await reply.json()) as { error: JsonObject };
      expect([reply.status, error.code]).toEqual([404, code]);
    });
  }

  it("a time before the newest data, when there is none", async () => {
    const reply = await get(new FakeUnit(), "/visits?from=-1h");
    const { error } = (await reply.json()) as { error: JsonObject };
    expect([reply.status, error.code, error.field]).toEqual([404, "no_data", "from"]);
  });

  it("an address of something else, and one that cannot be read", async () => {
    const fake = new FakeUnit();
    expect((await fake.fetch("http://fake/else")).status).toBe(404);
    expect((await get(fake, "/visits/%zz")).status).toBe(404);
    expect(fake.requests.map((r) => [r.operation, r.path])).toEqual([
      ["", "/else"],
      ["getVisit", `${BASE}/visits/%zz`],
    ]);
  });
});

describe("requests", () => {
  it("only reading", async () => {
    const fake = new FakeUnit();
    const reply = await fake.fetch(new Request(`http://fake${BASE}/visits`, { method: "POST" }));
    expect([reply.status, ((await reply.json()) as { error: JsonObject }).error.code]).toEqual([
      405,
      "method_not_allowed",
    ]);
    expect(fake.requests[0]).toMatchObject({ operation: "", params: {} });
    expect((await json(fake, "")).api).toBe("pdigger-outdoors");
    expect((await json(fake, "/")).api).toBe("pdigger-outdoors");
  });

  it("are noted as they came", async () => {
    const fake = yardUnit();
    await get(fake, "/places/north%20gate%2F2/now?at=-15m&kind=person", { "X-Site": "north" });
    const [seen] = fake.requests;
    expect(seen).toMatchObject({
      operation: "getNow",
      path: `${BASE}/places/north gate/2/now`,
      params: { at: "-15m", kind: "person" },
    });
    expect(seen!.headers.get("x-site")).toBe("north");
  });

  it("that are given up", async () => {
    const fake = yardUnit();
    const reason = new Error("enough");
    const gone = fake.fetch(`http://fake${BASE}/`, { signal: AbortSignal.abort(reason) });
    expect(await thrown(() => gone)).toBe(reason);
    const controller = new AbortController();
    const live = await fake.fetch(`http://fake${BASE}/live`, { signal: controller.signal });
    expect(fake.openStreams).toBe(1);
    const reader = live.body!.getReader();
    await reader.read();
    controller.abort(reason);
    expect(await thrown(() => reader.read())).toBe(reason);
    expect(fake.openStreams).toBe(0);
    const other = await get(fake, "/live");
    expect(fake.openStreams).toBe(1);
    await other.body!.cancel();
    expect(fake.openStreams).toBe(0);
  });

  it("a mistake in a test is not hidden", async () => {
    const fake = new FakeUnit();
    fake.addVisit({ ...makeVisit("v"), big: 1n as unknown as number });
    expect(await thrown(() => get(fake, "/visits/v"))).toBeInstanceOf(TypeError);
    for (const work of [
      () => fake.fail("nothing" as Operation),
      () => fake.breakAfter(1, { operation: "nothing" as "live" }),
    ]) {
      expect(await thrown(work)).toEqual(new TypeError("no operation 'nothing'"));
    }
    const told = await thrown(() => new FakeUnit(YARD));
    expect(told).toEqual(new TypeError("a file is opened with FakeUnit.open(path)"));
    expect((await errorOf(() => fake.publish("visit", {}))).code).toBe("decode");
  });
});

describe("lists", () => {
  it("what is no cursor", async () => {
    for (const value of ["null", "{}", "5", '["a"]', '["a", null, null, 0, "x", "y"]', "nothing"]) {
      const { error } = await json(yardUnit(), `/visits?cursor=${encodeURIComponent(btoa(value))}`);
      expect([error.code, error.message], value).toEqual(["invalid_param", "this is not a cursor of this unit"]);
    }
  });

  it("cursors belong to their query", async () => {
    const fake = yardUnit();
    const idsOf = (page: { items: { id: string }[] }): string[] => page.items.map((v) => v.id);
    const first = await json(fake, "/visits?limit=3&kind=vehicle");
    const cursor = encodeURIComponent(first.next as string);
    const second = await json(fake, `/visits?limit=2&kind=vehicle&cursor=${cursor}`);
    const five = await json(fake, "/visits?limit=5&kind=vehicle");
    expect([...idsOf(first), ...idsOf(second)]).toEqual(idsOf(five));
    const wrong = await json(fake, `/visits?limit=3&kind=person&cursor=${cursor}`);
    expect(wrong.error.message).toBe("this cursor belongs to another query");
    const down = await json(fake, "/visits?limit=3&order=desc");
    const more = await json(fake, `/visits?limit=3&order=desc&cursor=${encodeURIComponent(down.next as string)}`);
    const six = await json(fake, "/visits?limit=6&order=desc");
    expect([...idsOf(down), ...idsOf(more)]).toEqual(idsOf(six));
    expect((await json(fake, "/events?from=2026-12-03&limit=200")).next).toBeNull();
  });

  it("say which stretch of time they are of", async () => {
    const fake = yardUnit();
    const all = await json(fake, "/visits");
    expect([all.from, all.to]).toEqual(["2026-10-27T08:15:00.000Z", "2026-12-03T07:00:00.000Z"]);
    const some = await json(fake, "/visits?from=-1h&to=2026-12-03&place=north-gate&limit=1");
    expect([some.from, some.to]).toEqual(["2026-12-03T05:29:00.000Z", "2026-12-04T00:00:00.000Z"]);
    const next = await json(fake, "/visits?from=-1h&limit=1&place=weighbridge");
    const cursor = encodeURIComponent(next.next as string);
    const more = await json(fake, `/visits?from=-1h&limit=1&place=weighbridge&cursor=${cursor}`);
    expect([more.from, more.to]).toEqual([next.from, next.to]);
    const none = await json(new FakeUnit(), "/visits");
    expect([none.items, none.from, none.to]).toEqual([[], null, null]);
  });

  for (const [from, to, found] of [
    [null, null, "abcd"],
    ["2026-12-02T23:59:59.500Z", "2026-12-03T00:00:00.500Z", "bcd"],
    ["2026-12-02T23:59:59.501Z", "2026-12-03T00:00:00.499Z", "c"],
    ["2026-12-03T00:00:00.500Z", "2026-12-03T00:00:00.500Z", "d"],
    [null, "2026-12-02", "ab"],
    [null, "2026-12-03T00:00:00Z", "ab"],
    ["2026-12-03", null, "cd"],
  ] as const) {
    it(`take in both ends of their time, but no midnight: ${from} to ${to}`, async () => {
      const times = ["2T23:00:00.000", "2T23:59:59.500", "3T00:00:00.000", "3T00:00:00.500"].map(
        (t) => `2026-12-0${t}Z`,
      );
      const log = times.map((time, n) => ({
        id: n + 1,
        time,
        kind: "event",
        data: makeEvent("left", { id: "abcd"[n], time }),
      }));
      const streams = [{ id: "cam-a", place: "weighbridge" }];
      const header = { schema: "om3-record-1", streams, places: [{ id: "weighbridge" }] };
      const stored = times.map((time, g) => ({ stream: "cam-a", g, time, objects: [] }));
      const fake = new FakeUnit(
        [header, ...log].map((line) => JSON.stringify(line)),
        { frames: { "cam-a": stored } },
      );
      const { api } = clientOf(fake);
      const [, ...lines] = await all(api.exportLog({ from, to }));
      expect(lines.map((line) => (JSON.parse(line) as { data: { id: string } }).data.id).join("")).toBe(found);
      expect((await api.listEvents({ from, to })).items.map((e) => e.id).join("")).toBe(found);
      expect((await api.listStreamFrames("cam-a", { from, to })).items.map((f) => "abcd"[f.g]).join("")).toBe(found);
    });
  }

  it("go on where they were, whatever changed meanwhile", async () => {
    const fake = new FakeUnit();
    const minute = (n: number): string => `2026-12-03T05:0${n}:00.000Z`;
    for (let n = 1; n <= 4; n++) fake.closeVisit(makeVisit(`v${n}`, { start: minute(n), end: minute(n + 1) }));
    const first = await json(fake, "/visits?limit=2");
    fake.closeVisit(makeVisit("v2", { start: minute(2), end: minute(3), state: "merged", rev: 2 }));
    const second = await json(fake, `/visits?limit=2&cursor=${encodeURIComponent(first.next as string)}`);
    expect(second.items.map((v: JsonObject) => v.id)).toEqual(["v3", "v4"]);
  });

  it("the paths of visits", async () => {
    const points: JsonObject[] = [
      { time: "2026-12-03T05:31:20Z", x: 1 },
      { time: "2026-12-03T05:31:21Z" },
      { time: "2026-12-03T05:31:22.5Z" },
      { time: "soon" },
      { time: "2026-12-03T05:31:23Z" },
    ];
    const fake = yardUnit({ paths: { [VISIT]: points } });
    expect((await json(fake, `/visits/${VISIT}/path`)).points).toEqual(points);
    for (const [step, kept] of [
      ["1", [0, 1, 2, 3, 4]],
      ["1.001", [0, 2, 3, 4]],
      ["2", [0, 2, 3, 4]],
    ] as const) {
      const apart = await json(fake, `/visits/${VISIT}/path?step=${step}`);
      expect(apart.points).toEqual(kept.map((n) => points[n]));
    }
    expect((await json(yardUnit({ paths: { [VISIT]: [] } }), `/visits/${VISIT}/path`)).points).toHaveLength(2);
    const bare = new FakeUnit();
    bare.addVisit(makeVisit("x", { place: "elsewhere", end: null }));
    const path = await json(bare, "/visits/x/path");
    expect([path.visit, path.units, path.points.length]).toEqual(["x", null, 2]);
    expect(path.points[0].time).toBe(path.points[1].time);
  });

  it("a path that a step thins keeps its last point, at a step rounded as the unit rounds it", async () => {
    const at = (ms: number): JsonObject => ({ time: new Date(Date.UTC(2026, 11, 3, 5, 31, 20) + ms).toISOString() });
    const points = [0, 1, 2, 3, 1000, 1500].map(at);
    const fake = yardUnit({ paths: { [VISIT]: points } });
    for (const [step, kept] of [
      ["0.0025", [0, 2, 4, 5]], // 2.5 ms is 2: a half goes to the even one
      ["0.0035", [0, 4, 5]], // and 3.5 ms is 4
      ["1", [0, 4, 5]],
      ["3600", [0, 5]],
    ] as const) {
      const apart = await json(fake, `/visits/${VISIT}/path?step=${step}`);
      expect(apart.points, step).toEqual(kept.map((n) => points[n]));
    }
  });

  it("stored frames", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames() }, storedFrames: 3 });
    const page = await json(fake, "/streams/cam-a/frames?limit=2");
    expect(page.items.map((f: JsonObject) => f.g)).toEqual([26341, 26342]);
    expect("raw" in page.items[0]).toBe(false);
    const cursor = encodeURIComponent(page.next as string);
    const rest = await json(fake, `/streams/cam-a/frames?limit=2&cursor=${cursor}`);
    expect([rest.items.map((f: JsonObject) => f.g), rest.next]).toEqual([[26343], null]);
    expect((await json(fake, "/streams/cam-a/frames/26342?layers=raw")).raw).toBeTypeOf("object");
    expect((await json(fake, "/streams/cam-b/frames")).items).toEqual([]);
    const until = await json(fake, `/streams/cam-a/frames?to=${page.items[1].time}`);
    expect(until.items.map((f: JsonObject) => f.g)).toEqual([26341, 26342]);
    const bare = yardUnit({ frames: { "cam-a": [{ ...frames()[0]!, raw: undefined } as unknown as JsonObject] } });
    fake.addFrame("cam-b", { stream: "cam-b", g: 1, time: "2026-12-03T06:00:00Z" });
    expect((await json(fake, "/streams/cam-b/frames/1?layers=raw,clean")).raw).toBeNull();
    expect((await json(bare, "/streams/cam-a/frames/latest")).g).toBe(26341);
    const broken = yardUnit({ frames: { "cam-a": [{ g: 1 }] } });
    expect((await json(broken, "/streams/cam-a/frames")).error.code).toBe("decode");
  });

  it("one frame", async () => {
    const [a, b, c] = frames() as [JsonObject, JsonObject, JsonObject];
    const fake = yardUnit({ frames: { "cam-a": [a, b, c] }, storedFrames: 2 });
    const g = async (name: unknown): Promise<unknown> => (await json(fake, `/streams/cam-a/frames/${String(name)}`)).g;
    expect([await g(a.g), await g(b.g), await g(c.g), await g("latest")]).toEqual([a.g, b.g, undefined, b.g]);
    fake.addFrame("cam-a", { ...a, g: 5 });
    fake.addFrame("cam-a", { ...a, g: 6 });
    expect(await g("latest")).toBe(6);
    const { items } = await json(fake, "/streams/cam-a/frames");
    expect(items.map((f: JsonObject) => f.g)).toEqual([a.g, b.g, 5, 6]);
  });

  it("stored frames as far apart as asked", async () => {
    const stored = Array.from({ length: 6 }, (_, g) => ({ ...frames()[0]!, g, time: `2026-12-03T05:30:0${g}.000Z` }));
    const { items } = await json(yardUnit({ frames: { "cam-a": stored } }), "/streams/cam-a/frames?every=2");
    expect(items.map((f: JsonObject) => f.g)).toEqual([0, 2, 4]);
  });

  it("pages stay within the interval", async () => {
    const stored = frames()
      .slice(0, 30)
      .map((f, g): JsonObject => ({ ...f, g }));
    const fake = yardUnit({ frames: { "cam-a": stored } });
    for (const path of [
      "/events?from=2026-12-03T05:20:00Z&to=2026-12-03T05:40:00Z",
      `/streams/cam-a/frames?to=${stored[20]!.time as string}`,
    ]) {
      const whole = await json(fake, `${path}&limit=200`);
      let page = await json(fake, `${path}&limit=2`);
      const items = [...page.items];
      let more = 0;
      for (; page.next !== null; more++) {
        page = await json(fake, `${path}&limit=2&cursor=${encodeURIComponent(page.next as string)}`);
        items.push(...page.items);
      }
      expect(items).toEqual(whole.items);
      expect(more).toBeGreaterThan(2);
    }
  });

  it("stored frames whose time goes back", async () => {
    const times = ["02", "00", "01", "03"].map((second) => `2026-12-03T05:30:${second}.000Z`);
    const fake = yardUnit({ frames: { "cam-a": times.map((time, g) => ({ ...frames()[0]!, g, time })) } });
    for (const [query, kept] of [
      ["", [0, 1, 2, 3]],
      ["?limit=2", [0, 1]],
      ["?every=0", [0, 3]],
      ["?every=1", [0, 3]],
    ] as const) {
      const { items } = await json(fake, `/streams/cam-a/frames${query}`);
      expect(items.map((f: JsonObject) => f.g)).toEqual(kept);
    }
  });

  it("stored frames at a distance: one that comes a millisecond early counts", async () => {
    const times = ["00.000", "00.498", "00.499", "00.997", "00.998"].map((second) => `2026-12-03T05:30:${second}Z`);
    const fake = yardUnit({ frames: { "cam-a": times.map((time, g) => ({ ...frames()[0]!, g, time })) } });
    const { items } = await json(fake, "/streams/cam-a/frames?every=0.5");
    expect(items.map((f: JsonObject) => f.g)).toEqual([0, 2, 4]);
  });

  it("pictures are of the data's time", async () => {
    const fake = yardUnit();
    const time = async (at: string): Promise<string | null> =>
      (await get(fake, `/streams/cam-a/picture?at=${at}`)).headers.get("X-OM3-Time");
    const { start, end } = fake.history.bounds(null, "cam-a");
    expect(await time(new Date(start - 5000).toISOString())).toBe(new Date(start).toISOString());
    expect(await time(new Date(end + 5000).toISOString())).toBe(new Date(end).toISOString());
    expect(await time("2026-12-03T05:33:00Z")).toBe("2026-12-03T05:33:00.000Z");
    const reply = await get(fake, `/visits/${VISIT}/picture?when=best`);
    expect([reply.headers.get("Content-Type"), reply.headers.get("X-OM3-Time")]).toEqual(["image/jpeg", null]);
  });
});

describe("what a fake is made from", () => {
  it("lines, a recording, a file", async () => {
    const lines = text("recordings", "yard-synthetic.ndjson").split("\n");
    const visits = await json(new FakeUnit(lines), "/visits");
    expect(visits.items).toHaveLength(19);
    expect(await json(new FakeUnit(await readRecording(YARD)), "/visits")).toEqual(visits);
    expect(await json(await FakeUnit.open(YARD), "/visits")).toEqual(visits);
    expect((await json(await FakeUnit.open(YARD, { stored: 3 }), "/visits")).items).toHaveLength(2);
    expect((await json(new FakeUnit(lines, { stored: 1000 }), "/visits")).items).toHaveLength(19);
    const bytes = new TextEncoder().encode(lines.join("\n"));
    const there: FetchLike = async () => new Response(bytes);
    const read = await FakeUnit.open("http://files/x", { fetch: there });
    expect(await json(read, "/visits")).toEqual(visits);
    expect(new FakeUnit(new Recording()).header.unitId).toBe("yard-unit");
  });

  it("a unit without a name has a usual one", async () => {
    for (const unit of [{ id: "", name: "" }, {}, null]) {
      const fake = new FakeUnit([JSON.stringify({ schema: "om3-record-1", unit, boot: "" })]);
      const [head] = (await (await get(fake, "/export")).text()).split("\n");
      for (const said of [await json(fake, "/"), JSON.parse(head!)]) {
        expect(said).toMatchObject({ unit: { id: "yard-unit", name: "Yard unit" }, boot: "fake-boot-1" });
      }
    }
  });

  it("very many messages", () => {
    // the work grows with their number, not with its square: this takes a second, with the square a minute
    const [message] = Replay.ofLines(text("recordings", "yard-synthetic.ndjson").split("\n")).messages;
    const messages = Array.from({ length: 250_000 }, () => message!);
    const start = performance.now();
    const fake = new FakeUnit(new Recording(null, messages), { stored: messages.length - 1 });
    expect([fake.advance(), fake.advance()]).toEqual([true, false]);
    expect(performance.now() - start).toBeLessThan(20_000);
  });

  it("what is there without asking for more", async () => {
    const stored = Array.from({ length: 60 }, (_, g) => ({ ...frames()[0]!, g }));
    const fake = yardUnit({ frames: { "cam-a": stored } });
    expect((await json(fake, "/streams/cam-a/frames")).items).toHaveLength(50);
    expect((await json(fake, "/")).limits).toEqual({ page: 200, page_default: 50, live_s: 3600 });
    const nothing = new FakeUnit(['{"schema":"om3-record-1"}']);
    const reply = await get(nothing, "/visits?from=now");
    expect([reply.status, ((await reply.json()) as { error: JsonObject }).error.code]).toEqual([404, "no_data"]);
  });

  it("what its replies are", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames().slice(0, 3) } });
    for (const [path, type] of [
      ["/live", "text/event-stream"],
      ["/streams/cam-a/live", "text/event-stream"],
      ["/export", "application/x-ndjson"],
      ["/streams/cam-a/picture", "image/jpeg"],
      ["/metrics", "text/plain"],
      ["/places", "application/json"],
    ] as const) {
      const reply = await get(fake, path);
      expect([path, reply.headers.get("Content-Type")]).toEqual([path, type]);
      await reply.body!.cancel();
    }
  });

  for (const [retryMs, seconds] of [
    [null, null],
    [0, "1"],
    [1, "1"],
    [1000, "1"],
    [1001, "2"],
  ] as const) {
    it(`a busy unit says when to come back: ${retryMs} ms`, async () => {
      const fake = new FakeUnit();
      fake.fail("listVisits", { status: 429, code: "busy", retryMs });
      const reply = await get(fake, "/visits");
      expect([reply.status, reply.headers.get("Retry-After")]).toEqual([429, seconds]);
      const { error } = (await reply.json()) as { error: JsonObject };
      expect([error.code, error.retry_ms]).toEqual(["busy", retryMs]);
    });
  }

  it("a unit that has nothing says a usual time", async () => {
    const named = new FakeUnit(['{"schema":"om3-record-1","time":"2026-12-03T05:00:00Z"}']);
    expect(await json(named, "/")).toMatchObject({ time: "2026-12-03T05:00:00.000Z", model: null });
    const ends = new FakeUnit(['{"schema":"om3-record-1","to":"2026-12-03T06:00:00Z","boot":"b"}']);
    expect(await json(ends, "/")).toMatchObject({ time: "2026-12-03T06:00:00.000Z", boot: "b" });
    expect(await json(new FakeUnit(), "/")).toMatchObject({
      time: "2026-12-03T05:30:00.000Z",
      boot: "fake-boot-1",
      unit: { id: "yard-unit", name: "Yard unit" },
      model: { name: "fake-model", version: "fake-model" },
    });
    expect(await json(new FakeUnit(), "/health")).toEqual({
      status: "ok",
      boot: "fake-boot-1",
      time: "2026-12-03T05:30:00.000Z",
      uptime_s: 60,
      gather: { connected: true, model: null },
      streams: { "cam-a": { state: "live", reason: "" }, "cam-b": { state: "live", reason: "" } },
      places: { weighbridge: { alignment: "aligned" } },
    });
    expect((await json(named, "/health")).places).toEqual({});
    const bare = new FakeUnit(['{"schema":"om3-record-1","places":[{"id":"p"}]}']);
    expect((await json(bare, "/health")).places).toEqual({ p: { alignment: null } });
    expect(await json(bare, "/places/p/now")).toEqual({
      ...{ place: "p", time: null, objects: [], vehicles: 0, people: 0 },
      ...{ alignment: null, live: false, age_s: null },
    });
    expect(await json(new FakeUnit(), "/places/weighbridge/now")).toMatchObject({
      alignment: { state: "aligned", text: "2 cameras agree within 0.6 m." },
      live: false,
    });
  });

  it("the newest picture of a place is live when a stream of it is", async () => {
    const fake = new FakeUnit();
    fake.closeVisit(makeVisit());
    expect(await json(fake, "/places/weighbridge/now")).toMatchObject({
      time: "2026-12-03T05:34:02.000Z",
      live: true,
      age_s: 0.5,
      alignment: { state: "aligned" },
    });
    for (const id of ["cam-a", "cam-b"]) fake.publish("stream", { id, place: "weighbridge", state: "stored" });
    expect(await json(fake, "/places/weighbridge/now")).toMatchObject({ live: false, age_s: null });
    const now = { place: "weighbridge", time: "2026-12-03T05:40:00Z", objects: [], alignment: { state: "weak" } };
    fake.publish("now", now);
    expect((await json(fake, "/places/weighbridge/now")).alignment).toEqual({ state: "weak" });
    const people = await json(yardUnit(), "/places/weighbridge/now?kind=person");
    expect([people.vehicles, people.people]).toEqual([0, 1]);
  });

  it("the alignment of a picture that says nothing of it is that of its place, when that is known", async () => {
    const now = { place: "p", time: "2026-12-03T05:40:00Z", objects: [] };
    const of = async (place: JsonObject, told: JsonObject): Promise<unknown> => {
      const head = { schema: "om3-record-1", places: [{ id: "p", ...place }] };
      const fake = new FakeUnit([JSON.stringify(head)]);
      fake.publish("now", { ...now, ...told });
      return (await json(fake, "/places/p/now")).alignment;
    };
    const known = { alignment: { state: "weak", text: "t" } };
    const nothing: JsonObject[] = [null, {}, [], "", 0, false].map((alignment) => ({ alignment }));
    for (const told of [{}, ...nothing]) {
      expect([told, await of(known, told)]).toEqual([told, { state: "weak", text: "t" }]);
      expect(await of({}, told)).toEqual(told.alignment);
    }
    for (const alignment of [{ state: "aligned" }, "x", 5]) {
      expect(await of(known, { alignment })).toEqual(alignment);
      expect(await of({}, { alignment })).toEqual(alignment);
    }
  });

  it("numbers of the log", () => {
    const fake = new FakeUnit();
    expect(fake.publish("now", { place: "weighbridge", time: "2026-12-03T05:00:00Z", objects: [] })).toBeNull();
    expect(fake.publish("odd", {})).toBeNull();
    expect(fake.closeVisit(makeVisit())).toBe(1);
    expect(fake.publish("event", makeEvent())).toBe(2);
    expect(fake.advance()).toBe(false);
    expect(yardUnit({ stored: 0 }).advance()).toBe(true);
  });

  it("an export is a recording", async () => {
    const fake = yardUnit();
    const lines = (await (await get(fake, "/export?from=2026-12-03T06:00:00Z&to=2026-12-03T06:30:00Z")).text())
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as JsonObject & { time: string });
    const [head, ...rows] = lines;
    expect(head).toEqual({
      schema: "om3-record-1",
      unit: { id: "yard-unit", name: "Yard unit" },
      boot: "fixture-1",
      time: "2026-12-03T07:00:00.000Z",
      place: null,
      from: "2026-12-03T06:00:00.000Z",
      to: "2026-12-03T06:30:00.000Z",
      kinds: ["visit", "event", "alignment", "stream"],
    });
    expect(rows.length).toBeGreaterThan(3);
    expect(rows.every((r) => r.time >= head!.from! && r.time < (head!.to as string))).toBe(true);
    const stream = await get(yardUnit({ chunk: 11 }), "/export");
    const sizes: number[] = [];
    for await (const piece of pieces(stream)) sizes.push(piece.length);
    expect(Math.max(...sizes)).toBe(11);
  });
});

describe("live streams", () => {
  it("where a log goes on", async () => {
    const fake = new FakeUnit();
    for (let n = 1; n <= 6; n++)
      fake.publish("event", makeEvent("moving", { id: `e${n}`, time: `2026-12-03T05:0${n}:00.000Z` }));
    const last = (id: string): Record<string, string> => ({ "Last-Event-ID": id });
    const three = ["event", "event", "event"];
    expect(await kinds(fake, "/live?kinds=event")).toEqual(["hello"]);
    expect(await kinds(fake, "/live?kinds=event&since=2026-12-03T05:04:00Z")).toEqual(["hello", ...three]);
    expect(await kinds(fake, "/live?kinds=event&since=now")).toEqual(["hello", "event"]);
    expect(await kinds(fake, "/live?kinds=event&since=2026-12-04")).toEqual(["hello"]);
    expect(await kinds(fake, "/live?kinds=event", last("4"))).toEqual(["hello", "event", "event"]);
    expect(await kinds(fake, "/live?kinds=event", last("99"))).toEqual(["hello", "gap"]);
    const [hello] = await events(fake, "/live?kinds=event", last("4"));
    expect(hello).toEqual([
      "hello",
      { boot: "fake-boot-1", id: 6, time: "2026-12-03T05:06:00.000Z", replayed_from: "2026-12-03T05:06:00.000Z" },
    ]);
    const [asked] = await events(fake, "/live?kinds=event&since=2026-12-03T05:04:00Z");
    expect(asked![1].replayed_from).toBe("2026-12-03T05:04:00.000Z");
    fake.forget(3);
    expect((await events(fake, "/live?kinds=event", last("2")))[1]).toEqual(["gap", { missed: 1 }]);
    expect(await kinds(fake, "/live?kinds=event", last("3"))).toEqual(["hello", ...three]);
    expect(await kinds(fake, "/live?kinds=event&since=2026-12-03T05:01:00Z")).toEqual(["hello", "gap", ...three]);
    expect(await kinds(fake, "/live?kinds=event&since=2026-12-03T05:04:00Z")).toEqual(["hello", ...three]);
    fake.forget(99);
    expect(await kinds(fake, "/live?kinds=event&since=2026-12-03T05:04:00Z")).toEqual(["hello", "gap"]);
    fake.forget(1);
    const wrong = await json(fake, "/live", last("x"));
    expect(wrong.error.field).toBe("Last-Event-ID");
  });

  it("what comes while an old log is read", async () => {
    const fake = new FakeUnit();
    const event = (id: string, time: string): JsonObject => makeEvent("moving", { id, time });
    fake.publish("event", event("a", "2026-12-03T05:10:00.000Z"));
    fake.publish("event", event("b", "2026-12-03T05:01:00.000Z"), { time: new Date("2026-12-03T05:01:00Z") });
    let more = 1;
    fake.onIdle = () => {
      if (more-- > 0) fake.publish("event", event("c", "2026-12-03T05:02:00.000Z"), { time: new Date(0) });
    };
    const said = await events(fake, "/live?kinds=event&since=2026-12-03T05:05:00Z");
    // of the old ones only those of that time, of the new ones all
    expect(said.slice(1).map(([, data]) => data.id)).toEqual(["a", "c"]);
  });

  it("what a stream of the unit is asked for", async () => {
    const some = new Set(await kinds(yardUnit({ stored: 0 }), "/live?stream=cam-c"));
    expect(some).toEqual(new Set(["hello", "stream", "visit", "alignment", "event", "now"]));
    const about = await events(yardUnit({ stored: 0 }), "/live?place=north-gate&kinds=event,alignment");
    expect(new Set(about.slice(1).map(([, data]) => data.place))).toEqual(new Set(["north-gate"]));
    expect(await events(new FakeUnit(), "/live?stream=cam-a&kinds=visit,alignment")).toEqual([
      ["hello", { boot: "fake-boot-1", id: 0, time: "2026-12-03T05:30:00.000Z", replayed_from: null }],
    ]);
  });

  it("what a stream of the unit is told of the past", async () => {
    const fake = new FakeUnit();
    for (const id of ["cam-b", "cam-a"]) {
      fake.publish("event", makeEvent("crossed", { stream: id, time: "2026-12-03T05:32:00.000Z" }));
      fake.publish("stream", { id, place: "weighbridge" });
    }
    const [hello, ...said] = await events(fake, "/live?stream=cam-a&since=2026-12-03");
    expect(hello![1].replayed_from).toBe("2026-12-03T00:00:00.000Z");
    expect(said.filter(([kind]) => kind === "stream").map(([, data]) => data.id)).toEqual(["cam-a"]);
    expect(said.filter(([kind]) => kind === "event").map(([, data]) => data.stream)).toEqual(["cam-a"]);
  });

  it("since a moment still to come", async () => {
    const fake = new FakeUnit();
    fake.publish("event", makeEvent("moving", { id: "before" }));
    fake.onIdle = () => {
      fake.onIdle = null;
      fake.publish("event", makeEvent("moving", { id: "after" }), { time: new Date("2026-12-05T00:00:00Z") });
    };
    const [, ...said] = await events(fake, "/live?kinds=event&since=2026-12-04");
    expect(said.map(([, data]) => data.id)).toEqual(["after"]);
    const lines = (await (await get(fake, "/export")).text()).trimEnd().split("\n");
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ time: "2026-12-05T00:00:00.000Z" });
  });

  it("messages that come when nothing is left", async () => {
    const fake = new FakeUnit();
    const now = { place: "weighbridge", time: "2026-12-03T05:00:00Z", objects: [] };
    const alignment = { place: "weighbridge", state: "aligned", streams: [{ stream: "cam-a" }] };
    const toDo = [
      () => fake.publish("now", now),
      () => fake.publish("now", { ...now, place: "elsewhere" }),
      () => fake.publish("alignment", alignment),
      () => fake.publish("alignment", { ...alignment, streams: [{ stream: "cam-b" }] }),
      () => fake.publish("visit", { visit: { ...makeVisit(), cameras: null } }),
      () => fake.publish("event", makeEvent("moving", { stream: "cam-b" })),
      () => fake.publish("stream", { id: "cam-b", place: "weighbridge" }),
      async () => fake.closeVisit(makeVisit("b")),
    ];
    fake.onIdle = () => toDo.shift()?.();
    expect(await kinds(fake, "/live?stream=cam-a")).toEqual(["hello", "now", "alignment", "visit"]);
  });

  it("live frames wait for more", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames().slice(0, 1) } });
    const more = frames().slice(1, 3);
    fake.onIdle = () => {
      const next = more.shift();
      if (next !== undefined) fake.addFrame("cam-a", next);
    };
    const said = await events(fake, "/streams/cam-a/live");
    expect(said.filter(([kind]) => kind === "frame").map(([, data]) => data.g)).toEqual([26342, 26343]);
  });

  it("live frames", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames().slice(0, 3) }, storedFrames: 1 });
    const said = await events(fake, "/streams/cam-a/live?layers=raw");
    expect(said.map(([kind]) => kind)).toEqual(["stream", "frame", "frame"]);
    expect([said[0]![1].id, "raw" in said[1]![1]]).toEqual(["cam-a", true]);
    expect(await kinds(fake, "/streams/cam-b/live")).toEqual(["stream"]);
    const late = yardUnit();
    late.onIdle = () => {
      late.onIdle = null;
      late.addFrame("cam-b", { stream: "cam-b", g: 1, time: "2026-12-03T06:00:00Z" });
    };
    expect(await kinds(late, "/streams/cam-b/live")).toEqual(["stream", "frame"]);
  });

  it("that break", async () => {
    const fake = new FakeUnit();
    fake.breakAfter(1);
    fake.byeAfter(1, { reason: "shutdown" });
    const body = (await get(fake, "/live")).body!.getReader();
    for (let n = 0; n < 2; n++) expect((await body.read()).done).toBe(false);
    expect(await thrown(() => body.read())).toEqual(new TypeError("terminated"));
    expect(fake.openStreams).toBe(0);
    const ended = await (await get(fake, "/live")).text();
    expect(ended).toMatch(/^retry: 3000\n\nevent: hello\ndata: [^]*event: bye\ndata: \{"reason":"shutdown"\}\n\n$/);
    expect(fake.openStreams).toBe(0);
    fake.inject("event: a\ndata: 1\n\n", { after: 0 });
    fake.inject("event: b\ndata: 2\n\n");
    expect(await kinds(fake, "/live")).toEqual(["a", "hello", "b"]);
    expect(await kinds(fake, "/live")).toEqual(["hello"]);
  });

  it("have nothing left", async () => {
    const fake = new FakeUnit();
    const error = await thrown(() => all(clientOf(fake).live()));
    expect(error).toBeInstanceOf(FakeExhausted);
    expect([(error as Error).name, (error as Error).message]).toEqual([
      "FakeExhausted",
      "the live stream has nothing left to send",
    ]);
    const frames = await thrown(() => all(clientOf(fake).streams.frames("cam-a")));
    expect((frames as Error).message).toBe("the live frames of cam-a has nothing left to send");
    expect(fake.time.slept).toEqual([]);
  });
});

it("a unit that starts anew", async () => {
  const fake = new FakeUnit();
  fake.closeVisit(makeVisit("weighbridge-V000001"));
  let step = 0;
  fake.onIdle = () => {
    step++;
    if (step === 1) fake.closeVisit(makeVisit("weighbridge-V000002", { type: "car" }));
    if (step !== 2) return;
    fake.restart({ wiped: true });
    fake.closeVisit(makeVisit("weighbridge-V000002", { type: "tractor", rev: 2 }));
    throw new Error("the unit is gone");
  };
  const reports = await everything(yardOf(fake, { log: () => undefined }).follow());
  expect(reports.map((r) => `${r.id} ${r.type}`)).toEqual(["weighbridge-V000002 car", "weighbridge-V000002 tractor"]);
  expect(fake.boot).toBe("fake-boot-2");
  fake.restart();
  expect(fake.boot).toBe("fake-boot-3");
  expect((await json(fake, "/visits")).items).toHaveLength(1);
  fake.boot = "odd";
  fake.restart({ wiped: true });
  expect(fake.boot).toBe("odd-2");
  fake.boot = "-7";
  fake.restart();
  expect(fake.boot).toBe("-7-2");
  expect((await json(fake, "/visits")).items).toHaveLength(0);
  expect(fake.publish("event", makeEvent())).toBe(1);
});

describe("visits and events to test with", () => {
  it("a person is of the type human", () => {
    expect(makeVisit("p", { kind: "person" })).toMatchObject({ type: "human", label: "Person" });
    expect(makeVisit("p", { kind: "person", type: null })).toMatchObject({ type: null, label: "Vehicle" });
    expect(makeVisit("p", { kind: "person", type: "car" })).toMatchObject({ type: "car", label: "Car" });
  });

  it("what is not said is filled in", () => {
    expect(makeVisit()).toEqual({
      id: "weighbridge-V000001",
      place: "weighbridge",
      kind: "vehicle",
      state: "closed",
      merged_into: null,
      start: "2026-12-03T05:31:20.000Z",
      end: "2026-12-03T05:34:02.000Z",
      duration_s: 162,
      type: "semi_trailer",
      label: "Semi-trailer",
      type_sure: 0.95,
      description: null,
      colors: { cab: null, body: null },
      trailers: null,
      arrived: { time: "2026-12-03T05:31:20.000Z", seen: true, edge: "left", stream: "cam-a", load: null },
      left: { time: "2026-12-03T05:34:02.000Z", seen: true, edge: "right", stream: "cam-a", load: null },
      load: null,
      load_change: null,
      cargo: null,
      stops: [],
      zones: [],
      gates: [],
      cameras: [
        {
          stream: "cam-a",
          start: "2026-12-03T05:31:20.000Z",
          end: "2026-12-03T05:34:02.000Z",
          tracks: ["v1"],
          share: 1,
        },
      ],
      path_m: null,
      top_speed_mps: null,
      complete: true,
      doubts: [],
      person: null,
      source: "unit",
      model: null,
      picture: false,
      rev: 1,
    });
  });

  it("what is said counts", () => {
    const open = makeVisit("v", { end: null, cameras: [], type: null });
    expect([open.state, open.label, open.duration_s, open.left]).toEqual(["open", "Vehicle", 0, null]);
    expect(open.arrived).toMatchObject({ stream: null });
    expect((open.doubts as JsonObject[]).map((d) => d.code)).toEqual(["still_here"]);
    const staying = makeVisit("v", { end: null, duration_s: 90.5, cameras: ["a", "b"] });
    expect(staying.duration_s).toBe(90.5);
    expect((staying.cameras as JsonObject[]).map((c) => c.end)).toEqual(Array(2).fill("2026-12-03T05:32:50.500Z"));
    const odd = makeVisit("v", { start: "soon", end: null, doubts: ["gap", "odd"], type: "odd" });
    expect([odd.duration_s, odd.complete]).toEqual([null, false]);
    expect((odd.cameras as JsonObject[])[0]!.end).toBe("soon");
    expect((odd.doubts as JsonObject[])[1]).toEqual({ code: "odd", text: "odd" });
    expect(makeVisit("v", { doubts: ["one_camera"] }).complete).toBe(true);
    expect(makeVisit("v", { type: "utv" }).label).toBe("Utv");
    expect(makeVisit("v", { cameras: ["a", "b"] }).left).toMatchObject({ stream: "b" });
    expect(makeEvent("stopped", { visit: null }).id).toBe("weighbridge-stopped-2026-12-03T05:32:00.000Z");
    expect(makeEvent("stream_up", { id: "e", zone: "scale" })).toEqual({
      ...{ id: "e", time: "2026-12-03T05:32:00.000Z", place: "weighbridge", kind: "stream_up", zone: "scale" },
      ...{ visit: "weighbridge-V000001", object: "weighbridge-V000001", gate: null, stream: null, data: {} },
      text: "stream up",
    });
  });

  it("a visit from its start to its end", () => {
    const visit = makeVisit("v", {
      start: "2026-12-03T05:00:00Z",
      end: "2026-12-03T05:10:00Z",
      cameras: ["cam-a", "cam-b"],
    });
    expect(visit.arrived).toMatchObject({ time: visit.start, stream: "cam-a", seen: true });
    expect(visit.left).toMatchObject({ time: visit.end, stream: "cam-b", seen: true });
    expect(visit.duration_s).toBe(600);
  });

  it("what is given is copied", () => {
    const stops = [{ start: "2026-12-03T05:32:00Z" }];
    const visit = makeVisit("v", { stops });
    stops[0]!.start = "x";
    expect(visit.stops).toEqual([{ start: "2026-12-03T05:32:00Z" }]);
  });
});

describe("code that makes its own clients", () => {
  it("gets the fake, for as long as it runs", async () => {
    const fake = new FakeUnit();
    fake.fail("getRoot", { times: 2, retryMs: 1200 });
    const given = await useFake(fake, async () => {
      await new Yard().about();
      return 5;
    });
    expect(given).toBe(5);
    const waits = [...fake.time.slept];
    expect(waits).toHaveLength(2);
    expect(waits.every((ms) => ms >= 1200 && ms <= 1700)).toBe(true);
  });

  it("the waits are the same every time, and others with another seed", async () => {
    const waits: string[] = [];
    for (const options of [undefined, { seed: 0 }, { seed: 0 }, { seed: 1 }, { seed: 1 }, { seed: 2 }]) {
      const fake = new FakeUnit();
      fake.fail("getRoot", { times: 3 });
      await useFake(fake, () => new Yard().about(), options);
      expect(fake.time.slept).toHaveLength(3);
      waits.push(fake.time.slept.join());
    }
    expect(waits[0]).toBe(waits[1]);
    expect(new Set(waits).size).toBe(3);
  });

  it("whatever happens, not longer", async () => {
    const fake = new FakeUnit();
    const within = await thrown(() => useFake(fake, () => Promise.reject(new Error("x"))));
    expect(within).toEqual(new Error("x"));
    const real = globalThis.fetch;
    globalThis.fetch = () => Promise.reject(new TypeError("no network"));
    try {
      const error = await errorOf(() => new Yard(null, { retries: 0 }).about());
      expect(error.message).toBe("getRoot: TypeError: no network");
      expect((await errorOf(() => Replay.open("http://files/x"))).message).toBe(
        "http://files/x: TypeError: no network",
      );
    } finally {
      globalThis.fetch = real;
    }
    expect(fake.requests).toEqual([]);
  });

  it("what is given to a client itself comes first", async () => {
    const [fake, mine] = [new FakeUnit(), new FakeUnit()];
    mine.fail("getRoot");
    await useFake(fake, () => new Yard("http://x", { fetch: mine.fetch, sleep: mine.time.sleep }).about());
    expect([fake.requests.length, mine.requests.length]).toEqual([0, 2]);
    expect([fake.time.slept.length, mine.time.slept.length]).toEqual([0, 1]);
  });
});

it("replies and refusals", async () => {
  const fake = new FakeUnit({ [Symbol.iterator]: () => ['{"schema":"om3-record-1"}'].values() }, { chunk: 3 });
  fake.disconnect("listVisits", { times: 2 });
  fake.reply("getRoot", Response.json({ api: "other" }, { headers: { "X-Mine": "1" } }));
  const reply = await get(fake, "/");
  expect([reply.headers.get("X-Mine"), reply.headers.get("X-OM3-Boot")]).toEqual(["1", "fake-boot-1"]);
  for (let n = 0; n < 2; n++) expect(await thrown(() => get(fake, "/visits"))).toEqual(new TypeError("fetch failed"));
  expect((await get(fake, "/visits")).status).toBe(200);
  fake.fail("getRoot", { status: 429, code: "too_many_requests", message: "slowly", retryMs: 1 });
  const refused = await get(fake, "/");
  expect([refused.status, refused.headers.get("Retry-After")]).toEqual([429, "1"]);
  expect(await refused.json()).toEqual({
    error: { code: "too_many_requests", message: "slowly", field: null, retry_ms: 1 },
  });
  fake.fail("getRoot", { retryMs: 2001 });
  expect((await get(fake, "/")).headers.get("Retry-After")).toBe("3");
  fake.fail("getRoot");
  expect((await get(fake, "/")).headers.get("Retry-After")).toBeNull();
  const time = new FakeTime();
  time.sleep(5);
  expect(time.slept).toEqual([5]);
});

it("a fake in pieces, with a client", async () => {
  const fake = new FakeUnit(null, { chunk: 3 });
  fake.closeVisit(makeVisit());
  fake.disconnect("listVisits");
  const unit = clientOf(fake);
  expect((await all(unit.visits())).map((v) => v.id)).toEqual(["weighbridge-V000001"]);
  expect((await errorOf(() => unit.api.getFrame("cam-a", 5))).code).toBe("no_data");
  expect(fake.time.slept).toHaveLength(1);
});
