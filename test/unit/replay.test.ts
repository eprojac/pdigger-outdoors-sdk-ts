// A recording answers as the unit does.
import { describe, expect, it } from "vitest";
import { Replay, type CountsOptions, type JsonObject, type Yard } from "pdigger-outdoors-sdk";
import { makeEvent, makeVisit } from "pdigger-outdoors-sdk/testing";
import { VISIT, YARD, all, errorOf, file, thrown, yardOf, yardUnit } from "../helpers/support.js";

type Row = readonly [kind: string, data: unknown];

/** A recording of these messages. */
function recorded(header: JsonObject, ...messages: Row[]): Replay {
  const rows = messages.map(([kind, data], n) => ({ id: n + 1, kind, data }));
  return Replay.ofLines([{ schema: "om3-record-1", ...header }, ...rows].map((row) => JSON.stringify(row)));
}

function closed(visit: JsonObject): Row {
  return ["visit", { change: "closed", visit }];
}

/** The code and the field of the error that this gives. */
async function failure(work: () => unknown): Promise<[string, string | null]> {
  const { code, field } = await errorOf(work);
  return [code, field];
}

it("the recording itself", async () => {
  const replay = await Replay.open(YARD);
  expect(replay.source).toBe(YARD);
  expect(replay.header!.unitId).toBe("yard-unit");
  expect([replay.messages.length, replay.skipped]).toEqual([72, 0]);
  expect(replay.toDict()).toEqual({
    unit_id: "yard-unit",
    unit_name: "Yard unit",
    places: 3,
    streams: 6,
    messages: 72,
    visits: 19,
    start: "2026-10-27T08:15:00.000Z",
    end: "2026-12-03T07:00:00.000Z",
  });
  expect(JSON.parse(JSON.stringify(replay))).toEqual(replay.toDict());
  replay.messages.length = 0; // a copy
  expect(replay.messages).toHaveLength(72);
  const empty = recorded({});
  expect(empty.source).toBe("recording");
  expect(empty.describe()).toBe("recording: 0 places, 0 streams, 0 messages, 0 visits");
  expect(empty.toDict()).toMatchObject({ unit_id: null, unit_name: null, start: null, end: null });
  expect((await empty.visits()).describe()).toBe("no visits");
  const headless = Replay.ofLines([JSON.stringify({ kind: "visit", data: closed(makeVisit())[1] })]);
  expect([headless.header, headless.toDict().unit_id, headless.toDict().visits]).toEqual([null, null, 1]);
});

it("a recording and its unit say the same", async () => {
  const [replay, yard] = [await Replay.open(YARD), yardOf(yardUnit())];
  const pairs: [Replay, Yard][] = [
    [replay, yard],
    [replay.place("weighbridge"), yard.place("weighbridge")],
    [replay.stream("cam-c"), yard.stream("cam-c")],
  ];
  for (const [here, there] of pairs) {
    const same = async (
      ask: (source: Replay | Yard) => Promise<{ toDict(): unknown; describe(): string }>,
    ): Promise<void> => {
      const [mine, theirs] = [await ask(here), await ask(there)];
      expect(mine.toDict()).toEqual(theirs.toDict());
      expect(mine.describe()).toBe(theirs.describe());
    };
    await same((s) => s.visits({ kind: "all" }));
    await same((s) => s.visits({ since: "-1h", limit: 2 }));
    await same((s) => s.visits({ day: "2026-12-03" }));
    await same((s) => s.events());
    await same((s) => s.events({ last: "1h", limit: 3 }));
    await same((s) => s.places());
    await same((s) => s.streams());
    await same((s) => s.counts({ bucket: "day" }));
    for (const kind of ["vehicle", "person", "all"] as const) {
      expect((await here.counts({ kind })).describe()).toBe((await there.counts({ kind })).describe());
    }
  }
  for (const time of ["2026-12-03T05:33:00Z", "-10m", "now", new Date("2026-12-03T06:57:03Z"), 1_796_280_000]) {
    expect((await replay.at(time, "weighbridge")).toDict()).toEqual((await yard.at(time, "weighbridge")).toDict());
  }
  expect((await replay.visit(VISIT)).toDict()).toEqual((await yard.visit(VISIT)).toDict());
  expect((await replay.alignment("north-gate")).toDict()).toEqual((await yard.alignment("north-gate")).toDict());
});

describe("narrowing", () => {
  it("to a place or a stream", async () => {
    const replay = await Replay.open(YARD);
    expect((await replay.place("north-gate").now()).place).toBe("north-gate");
    expect((await replay.stream("gate-b").alignment()).place).toBe("north-gate");
    expect(await replay.place("weighbridge").visits({ stream: "cam-c" })).toHaveLength(3);
    expect(await replay.stream("cam-c").visits("north-gate")).toHaveLength(2);
    expect(await replay.stream("cam-c").visits({ place: "north-gate" })).toHaveLength(2);
    const there = await replay.stream("cam-c").at("2026-12-03T06:16:18Z");
    expect(there.objects.map((o) => o.id)).toEqual(["weighbridge-V000021", "weighbridge-V000022"]);
    expect(replay.place("north-gate").header).toBe(replay.header);
    expect(replay.place("north-gate").source).toBe(YARD);
    expect((await replay.place("north-gate").streams()).map((s) => s.id)).toEqual(["gate-a", "gate-b"]);
    expect((await replay.stream("gate-b").streams()).map((s) => s.id)).toEqual(["gate-b"]);
    expect((await replay.place("north-gate").places()).map((p) => p.id)).toEqual(["north-gate"]);
    expect((await replay.stream("gate-b").places()).map((p) => p.id)).toEqual(["north-gate"]);
  });

  it("to what there is not", async () => {
    const replay = await Replay.open(YARD);
    for (const work of [() => replay.place("x"), () => replay.now("x")]) {
      expect(await failure(work)).toEqual(["not_found", "place"]);
    }
    for (const work of [() => replay.visits("x"), () => replay.counts("x")]) {
      expect(await failure(work)).toEqual(["invalid_param", "place"]); // a list's filter, as the unit says
    }
    expect(await failure(() => replay.stream("x"))).toEqual(["not_found", "stream"]);
    for (const work of [() => replay.visits({ stream: "x" }), () => replay.follow({ stream: "x" })]) {
      expect(await failure(work)).toEqual(["invalid_param", "stream"]);
    }
    expect(await failure(() => replay.now())).toEqual(["which_place", "place"]);
  });

  it("the only place need not be named", async () => {
    const replay = recorded({}, closed(makeVisit()));
    expect((await replay.now()).place).toBe("weighbridge");
    expect((await replay.places()).map((p) => p.id)).toEqual(["weighbridge"]);
    expect((await replay.streams()).map((s) => s.id)).toEqual(["cam-a"]);
  });

  it("a stream without a place", async () => {
    const header = { streams: [{ id: "x" }], places: [{ id: "p" }] };
    const replay = recorded(header, closed(makeVisit("v", { cameras: ["x"] })));
    expect(await failure(() => replay.stream("x").now())).toEqual(["which_place", "place"]);
  });
});

it("times", async () => {
  const replay = await Replay.open(YARD);
  const time = async (words: string): Promise<Date | null> => (await replay.at(words, "weighbridge")).time;
  expect(await time("-15m")).toEqual(await time("2026-12-03T06:45:00Z"));
  expect(await replay.visits({ since: "2026-10-27", until: "2026-10-27" })).toHaveLength(4);
  expect(await replay.visits({ since: "+00:00:00", stream: "yard-a" })).toHaveLength(4);
  for (const [work, code, field] of [
    [() => replay.visits({ since: "2026-12-03", until: "2026-10-27" }), "invalid_param", "from"],
    [() => replay.visits({ since: "soon" }), "invalid_param", "from"],
    [() => replay.visits({ until: "soon" }), "invalid_param", "to"],
    [() => replay.at("soon", "weighbridge"), "invalid_param", "at"],
    [() => replay.follow({ since: "soon" }), "invalid_param", "since"],
    [() => replay.visits({ last: "1h", day: "2026-10-27" }), "invalid_param", "last"],
    [() => replay.at("2020-01-01", "weighbridge"), "no_data", null],
    [() => replay.visits({ kind: "boat" as "person" }), "invalid_param", "kind"],
    [() => replay.visits({ limit: 0 }), "invalid_param", "limit"],
    [() => replay.events({ limit: 0.5 }), "invalid_param", "limit"],
    [() => replay.visit("nothing"), "not_found", "visit"],
  ] as const) {
    expect(await failure(work)).toEqual([code, field]);
  }
  expect((await errorOf(() => replay.at("2020-01-01", "weighbridge"))).status).toBe(404);
});

it("filters that the unit refuses are refused", async () => {
  // a state the unit does not know, and a shortest stay that is no number of seconds from 0 to 1e8, are refused in the
  // unit's words; the counts look at the shortest stay last
  const replay = await Replay.open(YARD);
  for (const [work, field, words] of [
    [() => replay.visits({ state: "gone" }), "state", "state is open, closed, merged, not 'gone'"],
    [() => replay.visits({ minS: -1 }), "min_s", "min_s is a number of seconds from 0 to 1e+08, not '-1'"],
    [() => replay.visits({ minS: 2e8 }), "min_s", "min_s is a number of seconds from 0 to 1e+08, not '200000000'"],
    [() => replay.counts({ minS: -1.5 }), "min_s", "min_s is a number of seconds from 0 to 1e+08, not '-1.5'"],
    [() => replay.counts({ minS: -1, bucket: "week" as "day" }), "bucket", "bucket is hour or day, not 'week'"],
  ] as const) {
    const { code, field: named, message } = await errorOf(work);
    expect([code, named, message]).toEqual(["invalid_param", field, words]);
  }
  const closed = await replay.visits({ minS: 0.5, state: "closed" });
  expect(closed.length).toBeGreaterThan(0);
  expect(new Set(closed.map((v) => v.state))).toEqual(new Set(["closed"]));
});

it("nothing to tell of", async () => {
  const places: JsonObject[] = [
    { id: "p", alignment: { state: "single" } },
    { id: "q" },
    { id: "r", alignment: { text: "x" } },
  ];
  const empty = recorded({ places, streams: [{ id: "s" }] });
  for (const [work, words, status] of [
    [() => empty.now("p"), "place 'p' has no data", 404],
    [() => empty.at("now", "p"), "no data", null],
    [() => empty.at("2026-12-03", "p"), "place 'p' has no data", 404],
    [() => empty.counts(), "there is no data", 404],
    [() => empty.counts("p"), "place 'p' has no data", 404],
    [() => empty.stream("s").counts(), "stream 's' has no data", 404],
    [() => empty.visits({ last: "1h" }), "no data", null],
    [() => empty.alignment("q"), "place 'q' has no alignment", 404],
    [() => empty.alignment("r"), "place 'r' has no alignment", 404],
    [() => empty.picture(), "", null],
    [() => empty.picture("s"), "", null],
  ] as const) {
    const error = await errorOf(work);
    expect([error.code, error.status]).toEqual(["no_data", status]);
    expect(error.message).toContain(words);
  }
  expect((await empty.alignment("p")).state).toBe("single");
  expect((await empty.events()).describe()).toBe("nothing");
  expect(await all(empty.follow())).toEqual([]);
});

it("follow and watch", async () => {
  const replay = await Replay.open(YARD);
  const ids = (await all(replay.follow({ kind: "all" }))).map((r) => r.id);
  expect([ids.length, new Set(ids).size, ids[0]]).toEqual([17, 17, "loading-yard-V000002"]);
  const some = await all(replay.follow("loading-yard", { since: "2026-10-27T10:00:00Z" }));
  expect(some.map((r) => r.id)).toEqual(["loading-yard-V000003", "loading-yard-V000004"]);
  const seen = await all(replay.place("weighbridge").watch({ kind: "person" }));
  expect(seen.map((n) => [n.vehicles, n.people])).toEqual([
    [0, 1],
    [0, 0],
    [0, 0],
    [0, 0],
    [0, 1],
  ]);
  expect(await all(replay.watch("loading-yard"))).toEqual([]);
  const controller = new AbortController();
  const reason = new Error("enough");
  const following = replay.follow({ signal: controller.signal });
  await following.next();
  controller.abort(reason);
  expect(await thrown(() => following.next())).toBe(reason);
});

for (const [since, ids] of [
  ["05:10:00.000", "abc"],
  ["05:10:00.001", "bc"],
  ["05:20:00.500", "bc"],
  ["05:20:00.501", "c"],
  ["05:31", ""],
] as const) {
  it(`follow gives the visits that ended at that moment or later: ${since}`, async () => {
    const start = "2026-12-03T05:00:00Z";
    const replay = recorded(
      {},
      closed(makeVisit("a", { start, end: "2026-12-03T05:10:00Z" })),
      // without an end: its start and its length, to the millisecond
      closed(makeVisit("b", { start, end: null, duration_s: 1200.4996, state: "closed" })),
      closed(makeVisit("c", { start, end: "2026-12-03T05:30:00Z" })),
    );
    const found = await all(replay.follow({ since: `2026-12-03T${since}Z` }));
    expect(found.map((r) => r.id).sort()).toEqual([...ids]);
  });
}

it("a signal that is aborted already", async () => {
  const replay = (await Replay.open(YARD)).place("weighbridge");
  const reason = new Error("enough");
  const signal = AbortSignal.abort(reason);
  for (const work of [
    () => replay.streams({ signal }),
    () => replay.places({ signal }),
    () => replay.alignment({ signal }),
    () => replay.now({ signal }),
    () => replay.at("now", { signal }),
    () => replay.watch({ signal }).next(),
    () => replay.visits({ signal }),
    () => replay.visit(VISIT, { signal }),
    () => replay.follow({ signal }).next(),
    () => replay.summary({ signal }),
    () => replay.events({ signal }),
    () => replay.counts({ signal }),
    () => replay.picture({ signal }),
    () => replay.picture("cam-a", { signal }),
  ]) {
    expect(await thrown(work)).toBe(reason);
  }
});

it("days share nothing", async () => {
  const times = { a: "2026-12-02T23:59:59.999Z", b: "2026-12-03T00:00:00.000Z" };
  const ends = Object.entries(times);
  const replay = recorded(
    {},
    ...ends.map(([id, t]) => closed(makeVisit(id, { start: t, end: t }))),
    ...ends.map(([id, time]): Row => ["event", makeEvent("moving", { id, time })]),
  );
  for (const [day, id] of [
    ["2026-12-02", "a"],
    ["2026-12-03", "b"],
  ]) {
    expect((await replay.visits({ day })).map((r) => r.id)).toEqual([id]);
    expect((await replay.events({ day })).map((e) => e.id)).toEqual([id]);
  }
});

it("a stream has its own first and newest data", async () => {
  const time = (minute: string): string => `2026-12-03T${minute}:00Z`;
  const late = makeEvent("crossed", { stream: "cam-b", time: time("07:00") });
  const replay = recorded(
    {},
    closed(makeVisit("a", { cameras: ["cam-a"], start: time("05:00"), end: time("05:10") })),
    closed(makeVisit("b", { cameras: ["cam-b"], start: time("04:00"), end: time("06:00") })),
    ["event", late],
  );
  const ofA = replay.stream("cam-a");
  for (const [asked, ids] of [
    [{ last: "1m" }, ["a"]],
    [{ since: "+00:10:00" }, ["a"]],
    [{ since: "+00:10:00.001" }, []],
  ] as const) {
    expect((await ofA.visits(asked)).map((r) => r.id)).toEqual(ids);
  }
  expect((await replay.events({ last: "1m" })).map((e) => e.id)).toEqual([late.id]);
  // only a stream has a start
  expect(await failure(() => replay.visits({ since: "+00:10:00" }))).toEqual(["invalid_param", "from"]);
});

it("when a visit was last seen at a past moment", async () => {
  const time = (minute: string | null): string | null => minute && `2026-12-03T${minute}:00Z`;
  const visit = makeVisit("a", { start: time("05:00")!, end: time("05:10") });
  const views = [
    ["05:01", "05:02"],
    ["05:03", "05:04"],
    ["05:06", null],
  ] as const;
  visit.cameras = views.map(([start, end], n) => ({ stream: `cam-${n}`, start: time(start), end: time(end) }));
  const replay = recorded({}, closed(visit));
  for (const [at, seen] of [
    ["05:00:30", "05:00:00"],
    ["05:02:30", "05:02:00"],
    ["05:05:00", "05:04:00"],
  ]) {
    const { objects } = await replay.at(`2026-12-03T${at}Z`);
    expect(objects.map((o) => o.raw.seen)).toEqual([`2026-12-03T${seen}.000Z`]);
  }
});

it("a visit without a length was last seen when it came", () => {
  const start = "2026-12-03T05:00:00.000Z";
  const visit = makeVisit("v", { start, end: null, duration_s: null });
  const replay = recorded({}, ["visit", { change: "opened", visit }]);
  expect(replay.toDict()).toMatchObject({ start, end: start });
});

it("nobody is still there when nothing is known of the place", async () => {
  const start = "2026-12-03T05:00:00Z";
  const opened = (place: string): Row => {
    return ["visit", { change: "opened", visit: makeVisit(place, { place, start, end: null, duration_s: 60 }) }];
  };
  const streams = [
    { id: "a", place: "played", kind: "recording" },
    { id: "b", place: "seen", kind: "camera" },
  ];
  const late = makeEvent("stopped", { place: "elsewhere", time: "2026-12-03T06:00:00Z", visit: null });
  const replay = recorded({ streams }, opened("played"), opened("seen"), ["event", late]);
  const since = async (time: string): Promise<string[]> => (await replay.visits({ since: time })).map((r) => r.id);
  expect(await since("2026-12-03T05:01:00Z")).toEqual(["played", "seen"]);
  expect(await since("2026-12-03T05:01:00.001Z")).toEqual(["seen"]);
  expect(await since("2026-12-03T06:00:00Z")).toEqual(["seen"]);
  expect(await since("2026-12-03T06:00:00.001Z")).toEqual([]);
  expect((await replay.visits({ until: "2026-12-03T07:00:00Z" })).map((r) => r.id)).toEqual(["played", "seen"]);
});

it("a saved stretch of time", async () => {
  const gone = closed(makeVisit("a", { start: "2026-12-03T05:00:00Z", end: "2026-12-03T05:10:00Z" }));
  const open = makeVisit("b", { start: "2026-12-03T05:05:00Z", end: null, duration_s: 600 });
  const here: Row = ["visit", { visit: open }];
  const since = recorded({ from: "2026-12-03T05:04:00Z" }, gone, here);
  expect(since.toDict()).toMatchObject({ start: "2026-12-03T05:04:00.000Z", end: "2026-12-03T05:15:00.000Z" });
  expect((await since.at("2026-12-03T05:15:05Z")).vehicles).toBe(1); // without a `to` as of any recording
  const until = recorded({ to: "2026-12-03T05:06:00Z" }, gone, here);
  expect(until.toDict()).toMatchObject({ start: "2026-12-03T05:00:00.000Z", end: "2026-12-03T05:06:00.000Z" });
  expect((await until.visits({ since: "now" })).map((r) => r.id)).toEqual(["a", "b"]);
  expect((await until.visits({ since: "2026-12-03T05:06:00.001Z" })).map((r) => r.id)).toEqual(["a"]);
  expect(await failure(() => until.at("2026-12-03T05:06:00.001Z"))).toEqual(["no_data", null]);
  const past = recorded({ from: "2026-12-03T08:00:00Z", to: "2026-12-03T09:00:00Z" }, gone, here);
  expect(past.toDict()).toMatchObject({ start: null, end: null });
  expect((await past.visits()).map((r) => r.id)).toEqual(["a", "b"]);
  expect((await past.visits({ since: "2026-12-03T05:00:00Z" })).map((r) => r.id)).toEqual(["a"]);
  expect(await failure(() => past.now())).toEqual(["no_data", null]);
});

it("a version without a number is the oldest", async () => {
  const replay = recorded(
    {},
    closed(makeVisit("v", { rev: 1, type: "car" })),
    closed({ ...makeVisit("v", { type: "utv" }), rev: null }),
  );
  expect((await replay.visits()).map((v) => v.type)).toEqual(["car"]);
});

it("of the same number, a version that is closed is later than one that is not", async () => {
  for (const state of ["open", "paused"]) {
    const replay = recorded({}, closed(makeVisit("v", { rev: 1, type: "car" })), [
      "visit",
      { change: "updated", visit: makeVisit("v", { rev: 1, state, type: "utv" }) },
    ]);
    expect((await replay.visits()).map((v) => v.type)).toEqual(["car"]);
  }
});

it("the last version of a visit counts", async () => {
  const replay = recorded(
    {},
    closed(makeVisit("a", { rev: 3, type: "car" })),
    closed(makeVisit("a", { rev: 2, type: "tractor" })),
    ["visit", { change: "merged", visit: makeVisit("a", { rev: 3, state: "merged", type: "utv" }) }],
    closed(makeVisit("b", { rev: 1 })),
  );
  expect((await replay.visits()).map((v) => v.id)).toEqual(["b"]);
  expect((await replay.visits({ state: "merged" })).map((v) => [v.id, v.type])).toEqual([["a", "utv"]]);
  // follow gives every visit as it was when it first closed, as the live stream did
  expect((await all(replay.follow())).map((r) => [r.id, r.type])).toEqual([
    ["a", "car"],
    ["b", "semi_trailer"],
  ]);
});

it("places and streams that only the messages name", async () => {
  const replay = recorded(
    {},
    closed(makeVisit("a", { place: "yard", cameras: ["cam-x"] })),
    ["alignment", { place: "gate", state: "single" }],
    ["now", { place: "shed", time: "2026-12-03T05:00:00Z", objects: [] }],
    ["now", { place: "nowhere" }],
    ["stream", { id: "cam-y", place: "gate", kind: "camera" }],
    closed({ ...makeVisit("b"), place: null }),
  );
  const places = "yard: 1 stream (cam-x)\ngate: 1 stream (cam-y)\nshed: 0 streams";
  expect((await replay.places()).describe()).toBe(places);
  const streams = "cam-y: camera at gate\ncam-x: recording at yard, stored\ncam-a: recording, stored";
  expect((await replay.streams()).describe()).toBe(streams);
  expect((await replay.alignment("gate")).describe()).toBe("gate: one camera, nothing to align");
});

it("a past moment has the alignment of its time", async () => {
  const state = async (replay: Replay, time: string): Promise<string | null> => {
    const { alignment } = await replay.at(`2026-12-03T${time}Z`, "weighbridge");
    return alignment === null ? null : alignment.state;
  };
  const told = (state: string, updated: string | null): JsonObject => ({ place: "weighbridge", state, updated });
  const places = [{ id: "weighbridge", alignment: { state: "aligned" } }];
  const visit = closed(makeVisit("v", { start: "2026-12-03T05:00:00Z", end: "2026-12-03T06:00:00Z" }));
  // what is in the header is how it was when the recording was made
  const header = recorded({ places }, visit);
  expect([await state(header, "05:30:00"), (await header.alignment()).state]).toEqual([null, "aligned"]);
  expect((await header.now()).alignment).toBeNull();
  const replay = recorded({ places, alignments: [told("weak", "2026-12-03T05:20:00Z")] }, visit, [
    "alignment",
    told("failed", "2026-12-03T05:40:00Z"),
  ]);
  const states: (string | null)[] = [];
  for (const time of ["05:19:59.999", "05:20:00", "05:39:59", "05:40:00", "06:00:00", "05:20:00"]) {
    states.push(await state(replay, time));
  }
  expect(states).toEqual([null, "weak", "weak", "failed", "failed", "weak"]);
  expect((await replay.alignment()).state).toBe("failed");
  expect((await replay.at("2026-12-03T05:20:00Z")).describe()).toMatch(/cameras only roughly aligned$/);
  // one that says no time counts for all times
  const always = recorded({ places, alignments: [told("learning", null)] }, visit);
  expect(await state(always, "05:00:00")).toBe("learning");
});

it("a now message tells of the next five seconds", async () => {
  const now = { place: "weighbridge", time: "2026-12-03T05:33:00Z", objects: [{ id: "x", kind: "vehicle" }, 5] };
  const before = { ...now, time: "2026-12-03T05:32:58Z", objects: [{ id: "w", kind: "vehicle" }] };
  const replay = recorded({}, closed(makeVisit()), ["now", now], ["now", before]);
  const there = async (time: string): Promise<string[]> =>
    (await replay.at(`2026-12-03T${time}Z`)).objects.map((o) => o.id);
  expect(await there("05:33:05")).toEqual(["x"]);
  expect(await there("05:32:59.999")).toEqual(["w"]);
  expect(await there("05:33:05.001")).toEqual(["weighbridge-V000001"]);
  expect(await there("05:32:57")).toEqual(["weighbridge-V000001"]);
  expect(await there("05:34:07")).toEqual([]);
  expect((await errorOf(() => there("05:34:07.001"))).code).toBe("no_data");
  expect((await errorOf(() => there("05:31:19.999"))).code).toBe("no_data");
  // the picture that is made of the visits is as whole as one of the unit
  const made = (await replay.at("2026-12-03T05:33:05.001Z")).toDict();
  expect(Object.keys(made)).toEqual(["place", "vehicles", "people", "objects", "alignment", "time", "live", "age_s"]);
  expect(made).toMatchObject({ vehicles: 1, people: 0, live: false, age_s: null });
});

it("what a visit says of a moment", async () => {
  const visit = makeVisit("v", {
    start: "2026-12-03T05:00:00.000Z",
    end: "2026-12-03T05:10:00.000Z",
    stops: [{ start: "2026-12-03T05:02:00.000Z", end: "2026-12-03T05:03:00.000Z" }],
    zones: [
      { zone: "scale", start: "2026-12-03T05:02:00.000Z", end: "2026-12-03T05:04:00.000Z" },
      { zone: "scale", start: "2026-12-03T05:02:30.000Z", end: null },
      { zone: "nowhen" },
    ],
    cameras: ["a", "b"],
  });
  (visit.cameras as JsonObject[])[0]!.end = "2026-12-03T05:01:00.000Z";
  (visit.cameras as JsonObject[])[1]!.start = "2026-12-03T05:03:00.000Z";
  const replay = recorded({}, closed(visit));
  const at = async (time: string): Promise<JsonObject> => {
    const [object] = (await replay.at(`2026-12-03T${time}Z`)).objects;
    return object!.raw;
  };
  expect(await at("05:00:30")).toMatchObject({
    ...{ state: "unknown", since: null, cameras: ["a"], tracks: { a: "v1" }, zones: [], load: null, cargo: null },
    seen: "2026-12-03T05:00:30.000Z",
  });
  expect(await at("05:02:30")).toMatchObject({
    ...{ state: "standing", since: "2026-12-03T05:02:00.000Z", cameras: [], tracks: {}, zones: ["scale"] },
    seen: "2026-12-03T05:01:00.000Z", // when a camera last saw it
  });
  expect(await at("05:05:00")).toMatchObject({ state: "unknown", cameras: ["b"], zones: ["scale"] });
  const unseen = recorded({}, closed(makeVisit("v", { cameras: [] })));
  const [object] = (await unseen.now()).objects;
  expect(object!.raw.seen).toBe("2026-12-03T05:31:20.000Z"); // its start
});

it("a visit that does not say how long it has lasted counts as just begun", async () => {
  const open = makeVisit("a", { end: null });
  const told = makeVisit("b", { end: null, duration_s: 60 });
  const replay = recorded({}, ["visit", { visit: { ...open, duration_s: null } }], ["visit", { visit: told }]);
  expect((await replay.visits({ minS: 1 })).map((v) => v.id)).toEqual(["b"]);
  expect((await replay.visits({ minS: 0 })).map((v) => v.id)).toEqual(["a", "b"]);
});

it("events of the same time are sorted by their id, those without one first", async () => {
  const event = (id: string | null): Row => ["event", { ...makeEvent("moving"), id }];
  const replay = recorded({}, event("b"), event(null), event("a"));
  expect((await replay.events()).map((e) => e.id)).toEqual([null, "a", "b"]);
});

describe("counts", () => {
  it("of a place that is not there", async () => {
    const asked = { since: "2026-12-03T05:00:00Z", until: "2026-12-03T06:00:00Z" };
    expect(await failure(async () => (await Replay.open(YARD)).counts("nowhere", asked))).toEqual([
      ...["invalid_param", "place"],
    ]);
  });

  it("of a thousand buckets at most, and of days when hours would be too many", async () => {
    const replay = await Replay.open(YARD);
    const since = "2026-12-03T05:00:00Z";
    const until = Date.parse(since) + 1000 * 3_600_000;
    const hours = await replay.counts({ since, until: new Date(until) });
    expect([hours.bucket, hours.buckets.length]).toEqual(["hour", 1000]);
    const longer = { since, until: new Date(until + 1) };
    const days = await replay.counts(longer);
    expect([days.bucket, days.buckets.length]).toEqual(["day", 42]);
    expect(days.toDict()).toEqual((await replay.counts({ ...longer, bucket: "day" })).toDict());
    const words = "more than 1000 buckets: ask for a shorter time";
    for (const [ask, said] of [
      [{ ...longer, bucket: "hour" }, `${words} or bucket=day`],
      [{ ...longer, since: "2020-01-01", bucket: "day" }, words],
    ] as const) {
      const { code, field, message } = await errorOf(() => replay.counts(ask));
      expect([code, field, message]).toEqual(["invalid_param", "bucket", said]);
    }
  });

  it("of a time without data", async () => {
    const replay = await Replay.open(YARD);
    for (const [ask, at] of [
      [{ until: "2020-01-01T10:00:00Z" }, "2020-01-01T10:00:00.000Z"],
      [{ since: "2030-01-01" }, "2030-01-01T00:00:00.000Z"],
    ] as const) {
      const counts = await replay.counts("weighbridge", ask);
      expect([counts.start, counts.end]).toEqual([new Date(at), new Date(at)]);
      expect(counts.buckets.map((b) => [b.arrived, b.left])).toEqual([[0, 0]]);
    }
  });

  it("from or to a moment", async () => {
    const replay = await Replay.open(YARD);
    const [moment, bucket] = ["2026-12-03T05:00:00.000Z", "day"] as const;
    const whole = await replay.counts({ bucket });
    const later = await replay.counts({ since: moment, bucket });
    const earlier = await replay.counts({ until: moment, bucket });
    expect([later.start, later.end]).toEqual([new Date(moment), whole.end]);
    expect([earlier.start, earlier.end]).toEqual([whole.start, new Date(moment)]);
  });

  it("by the hour, and what is refused", async () => {
    const replay = await Replay.open(YARD);
    const asked = { since: "2026-12-03T05:00:00Z", until: "2026-12-03T07:00:00Z" };
    const counts = await replay.counts("weighbridge", asked);
    expect(counts.buckets.map((b) => [b.arrived, b.left])).toEqual([
      [3, 2],
      [7, 7],
    ]);
    const week = { bucket: "week" } as unknown as CountsOptions;
    expect(await failure(() => replay.counts(week))).toEqual(["invalid_param", "bucket"]);
    expect(await failure(() => replay.counts({ since: "2020-01-01", bucket: "hour" }))).toEqual([
      ...["invalid_param", "bucket"],
    ]);
  });

  it("at the edges", async () => {
    const hour = "2026-12-03T05:00:00.000Z";
    const visits = [
      makeVisit("a", { start: hour, end: "2026-12-03T06:00:00.000Z" }),
      makeVisit("b", { start: "2026-12-03T05:30:00.000Z", end: null }),
      makeVisit("c", { start: "2026-12-03T05:59:59.999Z", end: "2026-12-03T06:00:00.000Z", duration_s: 0.0005 }),
    ];
    const event: Row = ["event", makeEvent("stopped", { time: "2026-12-03T06:30:00.000Z" })];
    const replay = recorded({}, ...visits.map(closed), event);
    const numbers = async (since: string, until: string): Promise<number[][]> =>
      (await replay.counts({ since, until })).buckets.map((b) => [b.arrived, b.left]);
    expect(await numbers(hour, "2026-12-03T06:00:00Z")).toEqual([[3, 0]]);
    expect(await numbers(hour, "2026-12-03T06:00:00.001Z")).toEqual([
      [3, 0],
      [0, 2],
    ]);
    expect(await numbers(hour, hour)).toEqual([[1, 0]]);
    const { total } = await replay.counts({ since: hour, until: "2026-12-03T06:00:00.001Z" });
    expect([total.meanS, total.longestS]).toEqual([1800.001, 3600]);
    expect((await replay.counts()).buckets).toHaveLength(2);
  });
});

it("the busy recording", async () => {
  const replay = await Replay.open(file("recordings", "busy-synthetic.ndjson.gz"));
  expect(await replay.visits({ kind: "all" })).toHaveLength(150);
  expect((await replay.summary()).visits).toBe(150);
  expect((await replay.visits()).summary().toDict().not_complete).toBe(31);
});
