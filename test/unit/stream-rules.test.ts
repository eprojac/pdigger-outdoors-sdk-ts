// The rules of section 4 one by one: where a stream goes on, what counts as new, when it gives up.
import { describe, expect, it } from "vitest";
import {
  HelloMessage,
  VisitMessage,
  Yard,
  type AsyncStream,
  type JsonObject,
  type Message,
} from "pdigger-outdoors-sdk";
import { FakeUnit, makeEvent, makeVisit, type MakeVisit } from "pdigger-outdoors-sdk/testing";
import { Script, runAdvanced, runSimple, type Exchange, type Flow } from "../helpers/scripted.js";
import { all, clientOf, errorOf, everything, frames, yardOf, yardUnit } from "../helpers/support.js";

const PLACES = { items: [{ id: "weighbridge", zones: [{ id: "scale", name: "Scale" }] }] };
const STREAMS = { items: [{ id: "cam-a", place: "weighbridge" }] };
const T0 = "2026-12-03T05:00:00.000Z";

// ---- a script of a unit ---------------------------------------------------------------------------------------------
function sse(event: string, data: unknown, id?: number | string): string {
  return `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function hello(id: number | null, time: string | null = T0, boot = "b1"): string {
  return sse("hello", { boot, id, time });
}

function closed(id: number, visit: string, more: MakeVisit = {}): string {
  return sse("visit", { change: "closed", visit: makeVisit(visit, more) }, id);
}

/** The live stream is asked for, with this number and these parameters, and gives these pieces. */
function live(
  chunks: string[],
  {
    end = "close",
    last,
    ...query
  }: { end?: string; last?: number; kinds?: string; since?: string; replay_scope?: string } = {},
): Exchange {
  const request = { path: "/api/v3/live", query };
  return {
    request: last === undefined ? request : { ...request, last_event_id: String(last) },
    reply: { chunks, end },
  };
}

/** This is asked for, and this is the reply. */
function get(path: string, json: unknown, query = {}, status = 200): Exchange {
  return { request: { path: `/api/v3${path}`, query }, reply: { status, json } };
}

/** The closed visits since then are asked for; the page is of the time from `start` on. */
function history(since: string, items: JsonObject[], start: string | null = null): Exchange {
  const query = { kind: "vehicle", state: "closed", from: since, order: "asc", limit: "200" };
  return get("/visits", { items, next: null, from: start, to: T0 }, query);
}

const NAMES = [get("/places", PLACES), get("/streams", STREAMS)];
const NO_NAMES = [get("/places", { error: { code: "no_data" } }, {}, 404)];

/** What the script gives; it must be asked exactly what it says, in both modes. */
async function play(call: string, exchanges: Exchange[], args: Flow["args"] = {}): Promise<string[]> {
  const flow: Flow = { name: call, call, args, exchanges, expect: {} };
  const got = await runAdvanced(flow);
  expect([got.wrong, got.end, got.requests]).toEqual([[], "script", exchanges.length]);
  if (call !== "live") expect(await runSimple(flow)).toEqual(got);
  return (got.items as string[]).map((item) => item.split(",")[0]!.split(" ").at(-1)!);
}

const visits = { kinds: "visit" };
const broken = { kinds: "visit", end: "break" };

// ---- 2.3 pages ------------------------------------------------------------------------------------------------------
describe("so many of several pages", () => {
  for (const wanted of [1, 199, 200, 201, 250, 399, 400, 401, 450]) {
    it(String(wanted), async () => {
      const fake = new FakeUnit();
      const ids = Array.from({ length: 450 }, (_, n) => `v${String(n).padStart(4, "0")}`);
      ids.forEach((id, n) =>
        fake.addVisit(makeVisit(id, { start: new Date(Date.UTC(2026, 11, 3, 5, 0, n)).toISOString() })),
      );
      expect((await yardOf(fake).visits({ limit: wanted })).map((v) => v.id)).toEqual(ids.slice(-wanted));
      const asked = fake.requests.filter((r) => r.operation === "listVisits").map((r) => Number(r.params.limit));
      expect(asked).toEqual(Array.from({ length: Math.ceil(wanted / 200) }, (_, k) => Math.min(200, wanted - 200 * k)));
    });
  }
});

it("a list whose first cursor comes again is found out", async () => {
  // a cursor that was given before is a decode error, also when the first page of a list was asked for alone (the
  // visits of one camera that are counted, and the history that follow reads first)
  const asked: string[] = [];
  const fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const path = url.pathname.replace(/^\/api\/v3/, "");
    if (path === "/places" || path === "/streams") return Response.json(path === "/places" ? PLACES : STREAMS);
    if (path === "/live") return new Response(hello(1), { headers: { "Content-Type": "text/event-stream" } });
    const cursor = url.searchParams.get("cursor");
    asked.push(cursor ?? "-");
    const item = makeVisit(cursor === null ? "v1" : "v2", { end: T0 });
    return Response.json({ items: [item], next: asked.length < 3 ? "A" : null, from: T0, to: T0 });
  };
  const asks = [
    (yard: Yard) => yard.stream("cam-a").counts({ kind: "all" }),
    async (yard: Yard) => {
      for await (const visit of yard.follow({ since: T0 })) return visit;
      return null;
    },
  ];
  for (const ask of asks) {
    asked.length = 0;
    const yard = new Yard("http://unit", { fetch, sleep: () => Promise.resolve() });
    expect([(await errorOf(() => ask(yard))).code, asked]).toEqual(["decode", ["-", "A"]]);
  }
});

// ---- 4.2 connecting again -------------------------------------------------------------------------------------------
describe("connecting again", () => {
  it("uses the latest opaque replay scope even without a numbered hello", async () => {
    const first = "one+/ ?&=é";
    const next = " second&+%2F ";
    const scoped = (scope: string): string => sse("hello", { replay_scope: scope });
    const items = await play(
      "live",
      [
        ...NAMES,
        live([scoped(first)], { since: "-15m", end: "break" }),
        live([scoped(next), closed(7, "v7")], { replay_scope: first, end: "break" }),
        live([hello(8)], { replay_scope: next, last: 7, end: "break" }),
        live([closed(8, "v8")], { last: 7 }),
      ],
      { since: "-15m" },
    );
    expect(items).toEqual(["v7", "v8"]);
  });

  it("what comes after bye waits for the next connection", async () => {
    // bye is the end, also when the connection stays open; what came in the same piece is still given
    const bye = sse("bye", { reason: "max_s" });
    const items = await play(
      "follow",
      [
        live([hello(1), closed(2, "v2") + bye + closed(3, "v3"), closed(4, "v4")], visits),
        ...NAMES,
        live([hello(4), closed(4, "v4")], { ...broken, last: 3 }),
        live([hello(4)], { ...visits, last: 4 }),
      ],
      { kind: "all" },
    );
    expect(items).toEqual(["v2", "v3", "v4"]);
  });

  it("a reply that refuses a stream is read", async () => {
    const yard = yardOf(yardUnit());
    for (const [ask, field] of [
      [yard.place("nowhere").follow(), "place"],
      [yard.place("nowhere").follow({ since: "-1h" }), "place"],
      [yard.follow({ since: "soon" }), "from"],
    ] as const) {
      const error = await errorOf(() => ask.next());
      expect([error.code, error.status, error.field]).toEqual(["invalid_param", 400, field]);
    }
    const unit = clientOf(yardUnit());
    const place = "nowhere";
    for (const stream of [unit.live({ place }), unit.follow({ place }), unit.export({ place })]) {
      const error = await errorOf(() => stream.next());
      expect([error.code, error.status, error.field]).toEqual(["invalid_param", 400, "place"]);
    }
  });

  it("giving up is for every stream", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames() }, storedFrames: 20 });
    fake.byeAfter(1, { times: 99 });
    fake.byeAfter(1, { operation: "streamFrames", times: 99 });
    const unit = clientOf(fake);
    const maxReconnects = 2;
    const streams: AsyncStream<unknown>[] = [
      unit.live({ maxReconnects }),
      unit.follow({ maxReconnects }),
      unit.follow({ since: "now", maxReconnects }),
      unit.streams.frames("cam-a", { maxReconnects }),
      unit.streams.packets("cam-a", { maxReconnects }),
    ];
    for (const stream of streams) {
      const error = await errorOf(() => all(stream));
      expect(error.message).toBe("gave up after 2 reconnects: the unit ends every connection at once");
    }
  });

  it("one connection only", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames() }, storedFrames: 20 });
    const unit = clientOf(fake);
    fake.byeAfter(2);
    expect(await all(unit.api.live({ kinds: ["visit"], lastEventId: 50 }))).toHaveLength(3);
    for (const stream of [
      () => unit.api.streamFrames("cam-a"),
      () => unit.streams.frames("cam-a", { resume: false }),
      () => unit.streams.packets("cam-a", { resume: false }),
    ]) {
      fake.byeAfter(2, { operation: "streamFrames" });
      expect(await all<unknown>(stream())).toHaveLength(1);
    }
    fake.breakAfter(1);
    expect((await errorOf(() => unit.api.live().take(9))).code).toBe("transport");
    const asked = fake.requests.map((r) => r.operation);
    expect(asked.filter((o) => o === "live")).toHaveLength(2);
    expect(asked.filter((o) => o === "streamFrames")).toHaveLength(3);
  });

  it("what is logged of a break", async () => {
    const fake = new FakeUnit();
    fake.breakAfter(1);
    fake.byeAfter(1);
    fake.inject("event: visit\nid: 5\ndata: {}\n\n");
    const warnings: string[] = [];
    const log = (level: string, message: string): void => void (level === "warning" && warnings.push(message));
    expect(await everything(yardOf(fake, { log }).follow())).toEqual([]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/^a 'visit' message was skipped: decode: /);
    expect(warnings[1]).toMatch(
      /^the stream broke \(transport: live: TypeError: terminated\); connecting again in 0\./,
    );
  });
});

// ---- 4.3 messages ---------------------------------------------------------------------------------------------------
describe("messages", () => {
  for (const [kind, number, id] of [
    ["event", "7", 7],
    ["event", "9007199254740991", 9007199254740991],
    ["event", "9007199254740992", null], // JavaScript cannot tell it from its neighbour
    ["event", "1000000000000000000", null],
    ["event", "٧", null],
    ["event", "²", null],
    ["event", "-7", null],
    ["event", "7.0", null],
    ["event", "", null],
    ["event", undefined, null],
    ["now", "7", null],
    ["odd", "7", null],
    ["hello", "7", null],
  ] as const) {
    it(`the number ${String(number)} of a message: ${kind}`, async () => {
      const data = { ...makeEvent(), place: "weighbridge", boot: "b", id: 1 };
      const fetch = async (): Promise<Response> => new Response(new TextEncoder().encode(sse(kind, data, number)));
      const [message] = await clientOf(new FakeUnit(), { fetch }).api.live().take(2);
      expect([message!.kind, message!.id]).toEqual([kind, id]);
    });
  }

  it("a number that does not count is no place to go on", async () => {
    const event = makeEvent("moving", { time: T0 });
    const pieces = [hello(3), sse("event", event, 4), sse("now", { place: "p" }, 90), sse("event", {}, 91)];
    const items = await play("live", [
      ...NAMES,
      live(pieces, { end: "break" }),
      live([hello(4), sse("event", event, 5)], { last: 4 }),
    ]);
    expect(items).toHaveLength(3);
  });

  it("a visit that the log tells again", async () => {
    // the same number is not another log: versions that were given are still known
    const again = [hello(4), closed(5, "v1", { rev: 2 }), closed(6, "v1", { rev: 1 }), closed(7, "v1", { rev: 3 })];
    const items = await play("live", [
      ...NAMES,
      live([hello(3), closed(4, "v1", { rev: 2 })], { end: "break" }),
      live(again, { end: "break", last: 4 }),
      live([hello(7)], { last: 7 }),
    ]);
    expect(items).toEqual(["v1", "v1"]);
  });

  it("a log that starts over", async () => {
    const items = await play("live", [
      ...NAMES,
      live([hello(3), closed(4, "v1")], { end: "break" }),
      live([hello(0), closed(1, "v1")], { end: "break", last: 4 }),
      live([hello(1)], { last: 1 }),
    ]);
    expect(items).toEqual(["v1", "v1"]);
  });

  it("a log that starts over below the highest number told", async () => {
    // also when it is above the newest message given: its visits come again, the stream goes on from the newest message
    // given, and the next hello forgets nothing again
    const items = await play("live", [
      ...NAMES,
      live([hello(3), closed(4, "v1")], { end: "break" }),
      live([hello(20)], { end: "break", last: 4 }),
      live([hello(19), closed(20, "v1")], { end: "break", last: 4 }),
      live([hello(20), closed(21, "v1")], { end: "break", last: 20 }),
      live([hello(21)], { last: 21 }),
    ]);
    expect(items).toEqual(["v1", "v1"]);
  });

  it("a hello without a number", async () => {
    const items = await play("live", [
      ...NAMES,
      live([hello(null)], { end: "break" }),
      live([hello(null), closed(4, "v1")], { end: "break" }),
      live([hello(null), closed(4, "v1"), closed(5, "v1")], { end: "break", last: 4 }),
      live([hello(5)], { last: 5 }),
    ]);
    expect(items).toEqual(["v1"]);
  });

  it("of one connection are typed", async () => {
    const fake = yardUnit();
    fake.byeAfter(3);
    const said: Message[] = await all(clientOf(fake).api.live({ kinds: ["visit"], lastEventId: 50 }));
    expect(said[0]).toBeInstanceOf(HelloMessage);
    expect(said.slice(1, -1).every((m) => m instanceof VisitMessage)).toBe(true);
    expect(said.at(-1)!.kind).toBe("bye");
  });
});

// ---- 4.5 follow -----------------------------------------------------------------------------------------------------
describe("follow", () => {
  it("is not confused by a hello without a number", async () => {
    const old = { rev: null as unknown as number };
    const items = await play("follow", [
      live([hello(7), closed(8, "v1", old)], broken),
      ...NAMES,
      live([hello(null), closed(9, "v1", old)], { ...broken, last: 8 }),
      live([hello(9), closed(10, "v1", old)], { ...broken, last: 9 }),
      live([hello(10)], { ...visits, last: 10 }),
    ]);
    expect(items).toEqual(["v1"]);
  });

  it("forgets when the log starts over: below the highest number seen, be it a message's or only a hello's", async () => {
    const one = await play("follow", [
      live([hello(7), closed(8, "v1")], broken),
      ...NAMES,
      live([hello(20)], { ...broken, last: 8 }),
      live([hello(19), closed(20, "v1")], { ...broken, last: 8 }),
      live([hello(20)], { ...visits, last: 20 }),
    ]);
    expect(one).toEqual(["v1", "v1"]);
    const two = await play("follow", [
      live([hello(7), closed(8, "v1")], broken),
      ...NAMES,
      live([hello(7, T0, "b2"), closed(8, "v1")], { ...broken, last: 8 }),
      ...NAMES,
      live([hello(8, T0, "b2")], { ...visits, last: 8 }),
    ]);
    expect(two).toEqual(["v1", "v1"]);
  });

  it("keeps the highest number seen", async () => {
    // an older message told again does not lower the number that a falling hello is held against
    for (const rev of [{}, { rev: null as unknown as number }]) {
      const items = await play("follow", [
        live([hello(7), closed(8, "v1", rev)], broken),
        ...NAMES,
        live([hello(20), closed(15, "v2", rev)], { ...broken, last: 8 }),
        live([hello(19), closed(20, "v1", rev)], { ...broken, last: 15 }),
        live([hello(20)], { ...visits, last: 20 }),
      ]);
      expect(items).toEqual(["v1", "v2", "v1"]);
    }
  });

  it("names that could not be read are read at the next connection", async () => {
    const zones = [{ zone: "scale", start: T0, end: T0, duration_s: 5 }];
    const exchanges = [
      live([hello(1), closed(2, "v2", { zones })], broken),
      ...NAMES,
      live([hello(2, T0, "b2"), closed(3, "v3", { zones })], { ...broken, last: 2 }),
      ...NO_NAMES,
      live([hello(3, T0, "b2"), closed(4, "v4", { zones })], { ...broken, last: 3 }),
      ...NAMES,
      live([hello(4, T0, "b2"), closed(5, "v5", { zones })], { ...broken, last: 4 }),
      live([hello(5, T0, "b2")], { ...visits, last: 5 }),
    ];
    expect(await play("follow", exchanges)).toEqual(["v2", "v3", "v4", "v5"]);
    const { fetch } = new Script(exchanges);
    const yard = new Yard("http://x", { fetch, sleep: () => undefined, log: () => undefined });
    const reports = await yard.follow().take(4);
    const zone = reports.map((r) => r.describe().split("\n")[1]!.split(/ +/)[2]);
    expect(zone).toEqual(["Scale", "scale", "Scale", "Scale"]);
  });

  it("a gap before any visit", async () => {
    // the history is read from the first hello's time, less the minute in which a visit closes
    const items = await play("follow", [
      live([hello(1)], broken),
      ...NAMES,
      live([hello(9, "2026-12-03T06:00:00.000Z"), sse("gap", { missed: 3 })], { ...visits, last: 1 }),
      history("2026-12-03T04:59:00.000Z", [makeVisit("v1")]),
      live([hello(9)], { ...visits, last: 1 }),
    ]);
    expect(items).toEqual(["v1"]);
  });

  it("the hello that tells where the log is may come in pieces", async () => {
    const text = hello(5);
    for (const at of [1, 14, text.length - 1]) {
      const items = await play(
        "follow",
        [
          live([text.slice(0, at), text.slice(at)], visits),
          ...NAMES,
          history("2026-12-03", [makeVisit("v1")]),
          live([hello(5)], { ...visits, last: 5 }),
        ],
        { since: "2026-12-03" },
      );
      expect(items).toEqual(["v1"]);
    }
  });

  it("a gap before any visit, with since", async () => {
    // the time is that of the hello of the live stream, not of the one that only told the number
    const ten = "2026-12-03T05:10:00.000Z";
    const items = await play(
      "follow",
      [
        live([hello(1, "2026-12-03T05:00:00.000Z")], visits),
        ...NAMES,
        history("2026-12-03", [], "2026-12-03T01:00:00.000Z"),
        live([hello(1, "2026-12-03T05:20:00.000Z"), sse("gap", {})], { ...broken, last: 1 }),
        history(ten, [], ten),
        live([hello(1), sse("gap", {})], { ...visits, last: 1 }),
        history(ten, [], ten),
        live([hello(1)], { ...visits, last: 1 }),
      ],
      { since: "2026-12-03" },
    );
    expect(items).toEqual([]);
  });

  it("a gap is filled from ten minutes before the newest time any visit told of", async () => {
    const open = makeVisit("v9", { start: "2026-12-03T07:00:00.000Z", end: null, duration_s: 600 });
    const items = await play("follow", [
      live([hello(1), sse("visit", { change: "updated", visit: open }, 2), closed(3, "v1"), sse("gap", {})], visits),
      ...NAMES,
      history("2026-12-03T07:00:00.000Z", [makeVisit("v1"), makeVisit("v2")]),
      live([hello(3)], { ...visits, last: 3 }),
    ]);
    expect(items).toEqual(["v1", "v2"]);
  });

  it("a log that started over is not taken for another one the next time", async () => {
    const ten = "2026-12-03T05:24:02.000Z";
    const items = await play("follow", [
      live([hello(5), closed(6, "v1")], broken),
      ...NAMES,
      live([hello(0, T0, "b2"), sse("gap", {})], { ...broken, last: 6 }),
      ...NAMES,
      history(ten, [makeVisit("v1")]), // the new log's first visit, under an old id
      live([hello(2, T0, "b2"), sse("gap", {})], { ...broken, last: 0 }),
      history(ten, [makeVisit("v1"), makeVisit("v2")]),
      live([hello(2, T0, "b2")], { ...visits, last: 0 }),
    ]);
    expect(items).toEqual(["v1", "v1", "v2"]);
  });

  it("a gap when no time is known", async () => {
    const items = await play("follow", [
      live([hello(1, null), sse("gap", {})], broken),
      ...NAMES,
      live([hello(1, null), closed(2, "v1"), sse("gap", {})], { ...broken, last: 1 }),
      history("2026-12-03T05:24:02.000Z", [makeVisit("v2")]),
      live([hello(2, null)], { ...visits, last: 2 }),
    ]);
    expect(items).toEqual(["v1", "v2"]);
  });

  it("stored visits come in the order they ended", async () => {
    const a = makeVisit("a", { start: "2026-12-03T05:00:00Z", end: "2026-12-03T05:50:00Z" });
    const b = makeVisit("b", { start: "2026-12-03T05:10:00Z", end: "2026-12-03T05:20:00Z" });
    const c = makeVisit("c", { start: "2026-12-03T05:30:00Z", end: null, state: "closed" });
    const d = makeVisit("d", { start: "2026-12-03T05:15:00Z", end: "2026-12-03T05:20:00Z" });
    const items = await play(
      "follow",
      [live([hello(1)], visits), ...NAMES, history("-2h", [a, d, b, c], T0), live([hello(1)], { ...visits, last: 1 })],
      { since: "-2h" },
    );
    expect(items).toEqual(["b", "d", "c", "a"]);
  });

  it("only the first message tells where the log is", async () => {
    // the connection that tells the number is closed again: nothing more is read of it
    const items = await play(
      "follow",
      [
        live([hello(1) + closed(2, "v2"), closed(3, "v3")], visits),
        ...NAMES,
        history("-2h", [], T0),
        live([hello(3), closed(2, "v2"), closed(3, "v3")], { ...visits, last: 1 }),
        live([hello(3)], { ...visits, last: 3 }),
      ],
      { since: "-2h" },
    );
    expect(items).toEqual(["v2", "v3"]);
  });
});

// ---- 4.4 frames -----------------------------------------------------------------------------------------------------
describe("frames", () => {
  async function framesOf(times: number[], args: Flow["args"] = {}): Promise<number[]> {
    const start = Date.UTC(2026, 11, 3, 5);
    const frame = (g: number, ms: number): unknown => ({
      stream: "cam-a",
      g,
      time: new Date(start + ms).toISOString(),
    });
    const chunks = [sse("stream", { id: "cam-a" }), ...times.map((ms, g) => sse("frame", frame(g, ms)))];
    const request = { path: "/api/v3/streams/cam-a/live", query: {} };
    const exchanges = [{ request, reply: { chunks } }];
    const got = await runAdvanced({
      name: "f",
      call: "frames",
      args: { stream: "cam-a", ...args },
      exchanges,
      expect: {},
    });
    expect(got.wrong).toEqual([]);
    return (got.items as string[]).map((item) => Number(item.split(" ")[1]));
  }

  for (const [times, every, given] of [
    [[0, 398, 399], 0.4, [0, 2]],
    [[0, 399, 798], 0.4, [0, 1, 2]],
    [[0, 399, 797], 0.4, [0, 1]],
    [[0, 400, 400, 399, 800], 0.4, [0, 1, 4]],
    [[0, 999, 1998, 2996, 2997], 1, [0, 1, 2, 4]],
    [[0, 1, 2], 0, [0, 1, 2]],
  ] as const) {
    it(`at most every ${every} s: ${times.join(" ")}`, async () => {
      expect(await framesOf([...times], { every })).toEqual(given);
    });
  }

  it("a camera whose clock was set back", async () => {
    expect(await framesOf([120_000, 60_000, 60_001, 120_001])).toEqual([0, 3]); // 60 s is late, not another timeline
    expect(await framesOf([120_000, 59_999, 60_000, 59_998])).toEqual([0, 1, 2]);
    expect(await framesOf([120_000, 59_999, 60_000], { every: 30 })).toEqual([0, 1]);
  });

  it("after a break are read from the newest one on", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames() }, storedFrames: 8 });
    fake.breakAfter(3, { operation: "streamFrames" });
    const got = await clientOf(fake, { log: () => undefined })
      .streams.frames("cam-a")
      .take(17);
    expect(got.map((f) => f.g)).toEqual(Array.from({ length: 17 }, (_, n) => 26349 + n));
    const asked = fake.requests.filter((r) => r.operation === "listStreamFrames").map((r) => r.params.from);
    expect(asked).toEqual(["2026-12-03T06:57:01.840Z"]);
  });

  it("an event that is none is passed over in silence", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames() }, storedFrames: 20 });
    fake.inject("event: odd\ndata: {}\n\n", { operation: "streamFrames" });
    fake.byeAfter(2, { operation: "streamFrames" });
    const notes: string[] = [];
    const unit = clientOf(fake, { log: (_, message) => void notes.push(message) });
    expect(await all(unit.api.streamFrames("cam-a"))).toHaveLength(1);
    expect(notes).toEqual([]);
  });
});
