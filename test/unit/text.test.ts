// Numbers and words: the vectors every SDK has, and the sentences no recording brings out.
import { describe, expect, it } from "vitest";
import {
  Alignment,
  Cargo,
  Counts,
  Event,
  Load,
  Names,
  Now,
  Picture,
  Place,
  Root,
  Stream,
  Visit,
  VisitReport,
  summarize,
  type JsonObject,
} from "pdigger-outdoors-sdk";
import { makeEvent, makeVisit, type MakeVisit } from "pdigger-outdoors-sdk/testing";
import { parseJson } from "../../src/internal/json.js";
import * as text from "../../src/text.js";
import { load } from "../helpers/support.js";

const NUMBERS = load("vectors", "numbers.json");
const WORDS = load("vectors", "words.json");

describe("vectors", () => {
  it("numbers", () => {
    for (const [x, d, expected] of NUMBERS.fmt) expect(text.fmt(x, d), `${x} ${d}`).toBe(expected);
    for (const [x, expected] of NUMBERS.percent) expect(text.percent(x), String(x)).toBe(expected);
    for (const [x, expected] of NUMBERS.duration) expect(text.duration(x), String(x)).toBe(expected);
    for (const [n, expected] of NUMBERS.count) expect(text.count(n, "vehicle", "vehicles"), String(n)).toBe(expected);
  });

  it("JSON lines: depth, and numbers no double holds", () => {
    for (const [line, expected] of NUMBERS.json) {
      let got: string;
      try {
        got = JSON.stringify(parseJson(line));
      } catch {
        got = "error";
      }
      expect(got, line.slice(0, 40)).toBe(expected);
    }
  });

  it("makeVisit rounds halves up", () => {
    for (const [seconds, expected] of NUMBERS.made) {
      const made = makeVisit("weighbridge-P000001", { kind: "person", end: null, duration_s: seconds });
      expect((made.cameras as { end: string }[])[0]?.end, String(seconds)).toBe(expected);
    }
  });

  it("words", () => {
    for (const [data, expected] of WORDS.load) expect(text.loadWords(Load.read(data))).toBe(expected);
    for (const [data, expected] of WORDS.cargo) expect(text.cargoWords(Cargo.read(data))).toBe(expected);
    for (const [type, kind, expected] of WORDS.noun) expect(text.noun(type, kind)).toBe(expected);
    for (const [type, expected] of WORDS.plural) expect(text.plural(type)).toBe(expected);
    for (const [kind, expected] of WORDS.kind) expect(text.kindWords(kind)).toBe(expected);
    for (const [items, expected] of WORDS.join) expect(text.joinAnd(items)).toBe(expected);
    for (const [counts, expected] of WORDS.ranked) expect(text.ranked(counts)).toEqual(expected);
  });

  it("descriptions", () => {
    const readers: Record<string, (data: unknown) => { describe(): string }> = {
      root: Root.read,
      stream: Stream.read,
      place: Place.read,
      now: Now.read,
      visit: Visit.read,
      event: Event.read,
      alignment: Alignment.read,
      counts: Counts.read,
    };
    for (const [what, data, expected] of load("vectors", "describe.json")) {
      const read = readers[what] as (data: unknown) => { describe(): string };
      expect(read(data).describe(), what).toBe(expected);
    }
  });
});

it("load and cargo of nothing", () => {
  expect(text.loadWords(null)).toBeNull();
  expect(text.cargoWords(null)).toBeNull();
});

it("names", () => {
  const zones = [{ id: "z", name: "Zone" }, { id: "y" }];
  const place = Place.read({ id: "p", zones, gates: [{ id: "g", name: "Gate" }] });
  const streams = [true, false, null].map((verified, i) => Stream.read({ id: "abc"[i], clock: { verified } }));
  const names = Names.of([place], streams);
  expect([names.zone("p", "z"), names.zone("p", "y"), names.zone("q", "z")]).toEqual(["Zone", "y", "z"]);
  expect([names.gate("p", "g"), names.gate(null, "g")]).toEqual(["Gate", "g"]);
  expect([...names.unverified]).toEqual(["b"]);
});

it("a stop takes the whole vehicle from the longest stay", () => {
  const stay = { zone: "z", start: "2026-12-03T05:00:00Z", end: "2026-12-03T05:00:30Z", whole: false };
  const stop = { start: "2026-12-03T05:00:10Z", end: "2026-12-03T05:00:50Z", duration_s: 40, zone: "z" };
  const zones = [stay, { ...stay, start: "2026-12-03T05:00:35Z", end: "2026-12-03T05:01:00Z", whole: true }];
  const v = Visit.read({ id: "v", state: "closed", start: "2026-12-03T05:00:00Z", stops: [stop], zones });
  expect(text.wholeVehicle(v, v.stops[0]!)).toBe(false);
});

describe("a stay or a stop without an end goes on", () => {
  type Part = readonly [start: string, end: string | null];
  const cases: [stop: Part, stays: [...Part, whole: boolean][], whole: boolean | null, passes: number][] = [
    [
      ["05:10", null],
      [
        ["05:00", "05:30", false],
        ["05:40", null, true],
      ],
      true,
      0,
    ],
    [
      ["05:10", null],
      [
        ["05:00", null, true],
        ["05:20", "05:50", false],
      ],
      true,
      0,
    ],
    [
      ["05:10", null],
      [
        ["05:00", "05:30", true],
        ["05:40", "05:59", false],
      ],
      true,
      0,
    ],
    [["05:10", null], [["05:00", "05:10", true]], true, 0],
    [["05:10", null], [["05:00", "05:09", true]], null, 1],
    [
      ["05:10", "05:30"],
      [
        ["05:00", "05:15", false],
        ["05:20", null, true],
      ],
      true,
      0,
    ],
    [
      ["05:10", "05:30"],
      [
        ["05:00", "05:21", false],
        ["05:20", null, true],
      ],
      false,
      0,
    ],
    [
      ["05:10", "05:30"],
      [
        ["05:00", "05:20", false],
        ["05:20", null, true],
      ],
      false,
      0,
    ],
    [["05:10", "05:30"], [["05:31", null, true]], null, 1],
    [
      ["05:10", null],
      [
        ["05:40", null, true],
        ["05:20", null, false],
      ],
      false,
      0,
    ],
  ];
  const part = ([start, end]: Part): JsonObject => ({
    zone: "z",
    start: `2026-12-03T${start}Z`,
    end: end && `2026-12-03T${end}Z`,
  });
  for (const [stop, stays, whole, passes] of cases) {
    it(`${stop.join(" to ")}: ${stays.map((stay) => stay.join(" ")).join(", ")}`, () => {
      const zones = stays.map(([start, end, inside]) => ({ ...part([start, end]), whole: inside }));
      const start = "2026-12-03T05:00:00Z";
      const v = Visit.read({ id: "v", state: "open", start, stops: [part(stop)], zones });
      expect(text.wholeVehicle(v, v.stops[0]!)).toBe(whole);
      expect(text.passes(v)).toHaveLength(passes);
    });
  }
});

it("a zone without a name is none", () => {
  const stop = { start: "2026-12-03T05:00:10Z", end: "2026-12-03T05:00:50Z", zone: "" };
  const stay = { zone: "", start: "2026-12-03T05:00:00Z", end: "2026-12-03T05:00:30Z", whole: true };
  const start = "2026-12-03T05:00:00Z";
  const v = Visit.read({ id: "v", state: "closed", start, stops: [stop], zones: [stay], complete: true });
  expect(v.describe().split("\n").slice(1)).toEqual(["  stopped 40 s"]);
  expect(
    summarize([new VisitReport(v)])
      .describe()
      .split("\n")
      .slice(2),
  ).toEqual(["stops: 1, 40 s in all"]);
});

describe("doubts and notes", () => {
  const cases: [state: string, complete: boolean | null, codes: string, why: string, notes: string][] = [
    ["closed", true, "gap stitched", "", "gap stitched"],
    ["closed", false, "stitched gap merged load_not_sure", "gap load_not_sure", "stitched merged"],
    ["closed", false, "one_camera merged", "one_camera merged", ""],
    ["closed", false, "still_here", "still_here", ""],
    ["closed", null, "one_camera", "", "one_camera"],
    ["closed", null, "one_camera gap", "gap", "one_camera"],
    ["open", false, "still_here stitched", "", "stitched"],
    ["open", false, "still_here gap stitched", "gap", "stitched"],
    ["merged", false, "merged", "merged", ""],
    ["closed", null, "pieces", "", "pieces"],
    ["closed", null, "lost_inside pieces", "lost_inside", "pieces"],
    ["open", false, "still_here pieces", "", "pieces"],
  ];
  for (const [state, complete, codes, why, notes] of cases) {
    it(`${state} ${complete} ${codes}`, () => {
      const doubts = codes.split(" ").map((code) => ({ code }));
      const visit = Visit.read({ id: "v", state, start: "2026-12-03T05:31:20Z", complete, doubts });
      const parts = text.visitDoubts(visit).map((part) => part.map((d) => d.code).join(" "));
      expect(parts).toEqual([why, notes]);
      const report = new VisitReport(visit);
      expect(report.notes).toEqual(text.doubtWords(text.visitDoubts(visit)[1]));
      expect(report.toDict().notes).toEqual(report.notes);
      expect(report.complete).toBe(complete ?? !why);
      expect(report.describe().includes("note: ")).toBe(notes !== "" && state !== "merged");
      expect(report.describe().includes("not complete because: ")).toBe(why !== "" && state === "closed");
    });
  }

  it("notes that the unit sends by themselves", () => {
    const notes = [{ code: "stitched", text: "again" }, { code: "one_camera" }, { text: "no code" }, "merged"];
    const report = new VisitReport(Visit.read(makeVisit("v", { doubts: ["gap", "stitched"], notes })));
    expect(report.visit.notes.map((d) => d.code)).toEqual(["stitched", "one_camera"]);
    expect(report.why).toEqual(["it was out of sight for over 10 s"]);
    expect(report.notes).toEqual([
      "two stretches were joined by place and look",
      "only one camera saw it where two should",
    ]);
    expect(report.toDict().doubts).toEqual(["gap", "stitched"]);
    const own = [{ code: "one_camera", text: "its own words" }];
    const alone = new VisitReport(Visit.read(makeVisit("v", { notes: own })));
    expect([alone.complete, alone.why, alone.notes]).toEqual([true, [], ["its own words"]]);
  });
});

describe("the load of each trailer", () => {
  const trailers = (...rows: [string, string | null, number[] | null][]): Load =>
    Load.read({ state: "loaded", per_trailer: rows.map(([position, state, band]) => ({ position, state, band })) });
  const cases: [load: Load | null, said: string | null][] = [
    [null, null],
    [Load.read({ state: "loaded", band: [50, 75] }), null],
    [trailers(["front", "loaded", [50, 75]], ["rear", "loaded", [50, 75]]), null],
    [trailers(["front", "empty", [0, 10]], ["rear", "empty", null]), null],
    [trailers(["front", "loaded", [50, 75]]), null],
    [trailers(["front", "hidden", null]), null],
    [
      trailers(["front", "loaded", [50, 75]], ["rear", "hidden", null]),
      "front trailer 50-75 % full; rear trailer not visible",
    ],
    [
      trailers(["front", "hidden", null], ["rear", "hidden", null]),
      "front trailer not visible; rear trailer not visible",
    ],
    [
      trailers(["front", "loaded", [75, 100]], ["rear", "loaded", [50, 75]]),
      "front trailer 75-100 % full; rear trailer 50-75 % full",
    ],
    [trailers(["front", "covered", null], ["rear", null, null]), "front trailer covered; rear trailer not known"],
    [trailers(["front", "", null], ["rear", "empty", null]), "front trailer not known; rear trailer empty"],
  ];
  for (const [load, said] of cases) {
    it(JSON.stringify(load), () => {
      expect(text.trailerWords(load)).toBe(said);
      const visit = Visit.read(makeVisit("v", { load: load === null ? null : load.raw }));
      const lines = visit
        .describe()
        .split("\n")
        .filter((line) => line.startsWith("  load by trailer: "));
      expect(lines).toEqual(said === null ? [] : [`  load by trailer: ${said}`]);
    });
  }

  it("rigs in pieces", () => {
    const reports = (load("api", "visits-pieces.json").items as JsonObject[]).map(
      (v) => new VisitReport(Visit.read(v)),
    );
    expect(reports.map((r) => r.complete)).toEqual([true, false, true]);
    expect(reports.map((r) => r.notes)).toEqual([
      [text.DOUBT_TEXT.get("pieces")],
      ["near the camera it was boxed in pieces, and the pieces were joined to it"],
      ["two stretches were joined by place and look", text.DOUBT_TEXT.get("pieces")],
    ]);
    expect(reports[1]!.why).toEqual(["it was last seen inside, not at an edge of the view"]);
    expect(reports[1]!.describe().split("\n").slice(2, 4)).toEqual([
      "  load: 50-75 % full (no change, 88 % sure)",
      "  load by trailer: front trailer 50-75 % full; rear trailer not visible",
    ]);
    expect(reports.map((r) => r.load)).toEqual(["empty", "50-75 % full", "covered"]);
    expect(reports[0]!.describe()).not.toContain("load by trailer");
  });
});

it("what stands does not move, even with a speed: its state says it", () => {
  const van = { id: "a", kind: "vehicle", type: "van", state: "standing", speed_mps: 0.3 };
  const there = { ...van, since: "2026-12-03T05:30:00Z", load: { state: "loaded", band: [5, 10] } };
  const now = Now.read({ place: "p", time: "2026-12-03T05:31:00Z", objects: [there] });
  expect(now.describe().split("\n")[1]).toBe("  van a, standing for 1 min, 5-10 % full");
});

it("an object that was last seen, when the picture does not say its own time", () => {
  const now = Now.read({ place: "p", objects: [{ id: "o", seen: "2026-12-03T05:31:20Z" }] });
  expect(now.describe()).toContain("last seen 05:31:20Z");
});

describe("events that say less than they might", () => {
  for (const [kind, fields, said] of [
    ["entered", {}, "v: entered"],
    ["exited", {}, "v: exited"],
    ["exited", { zone: "scale" }, "v left scale"],
    ["crossed", {}, "v: crossed"],
    ["crossed", { stream: "cam-a" }, "v crossed the line of cam-a"],
    ["load", {}, "v: load"],
    ["type", {}, "v: type"],
    ["cargo", {}, "v: cargo"],
    ["odd_kind", {}, "v: odd kind"],
    ["odd_kind", { text: "its own words" }, "v: its own words"],
  ] as const) {
    it(`${kind} ${JSON.stringify(fields)}`, () => {
      const event = Event.read({ time: "2026-12-03T05:31:20Z", kind, visit: "v", ...fields });
      expect(text.eventSentence(event)).toBe(said);
    });
  }
});

describe("an event says what its kind is about, whatever else it carries", () => {
  const data = {
    ...{ seen: true, duration_s: 65, stopped_s: 70, direction: "a_to_b", type: "van" },
    ...{ load: { state: "loaded", band: [5, 10], sure: 0.4 }, load_change: "none" },
    ...{ cargo: { kind: "stone_trays", count: 3 }, state: "weak", reason: "timeout" },
  };
  for (const [kind, said] of [
    ["arrived", "v arrived"],
    ["left", "v left after 1 min 5 s"],
    ["moving", "v moved off from z after 1 min 10 s"],
    ["stopped", "v stopped on z"],
    ["reversing", "v is reversing"],
    ["entered", "v entered z"],
    ["exited", "v left z after 1 min 5 s"],
    ["crossed", "v crossed g (a to b)"],
    ["load", "v: load 5-10 % full (40 % sure)"],
    ["type", "v is a van"],
    ["cargo", "v carries stone trays, 3"],
    ["stream_up", "stream s started (timeout)"],
    ["stream_down", "stream s stopped (timeout)"],
    ["aligned", "p: cameras only roughly aligned"],
    ["alignment_weak", "p: cameras only roughly aligned"],
    ["other_kind", "v: other kind"],
  ] as const) {
    it(kind, () => {
      const about = { place: "p", visit: "v", zone: "z", gate: "g", stream: "s" };
      const event = Event.read({ time: "2026-12-03T05:32:00Z", kind, ...about, data });
      expect(text.eventSentence(event)).toBe(said);
    });
  }

  it("an alignment is of the place", () => {
    const event = Event.read(makeEvent("aligned", { visit: null, stream: "cam-b", place: "weighbridge" }));
    expect(event.describe()).toBe("2026-12-03 05:32:00Z weighbridge: cameras aligned");
  });
});

describe("a load is as sure as the less sure end", () => {
  for (const [came, went, sure] of [
    [0.5, null, ""],
    [null, 0.5, ""],
    [0.5, 0.4, ", 40 % sure"],
    [0.3, 0.4, ", 30 % sure"],
  ] as const) {
    it(`${came} and ${went}`, () => {
      const end = (sure: number | null): JsonObject => ({ load: { state: "loaded", band: [50, 75], sure } });
      const visit = makeVisit("v", { arrived: end(came), left: end(went), load_change: "none" });
      expect(Visit.read(visit).describe().split("\n")[1]).toBe(`  load: 50-75 % full (no change${sure})`);
    });
  }
});

it("stops without a length", () => {
  const stops = Array.from({ length: 6 }, (_, n) => ({
    start: `2026-12-03T05:0${n}:00Z`,
    duration_s: n === 0 || n === 4 ? null : n + 1,
  }));
  const v = Visit.read({ id: "v", state: "closed", start: "2026-12-03T05:00:00Z", stops, complete: true });
  expect(v.describe().split("\n").slice(1)).toEqual([
    "  standing since 05:02:00Z",
    "  standing since 05:03:00Z",
    "  standing since 05:05:00Z",
    "  and 3 more stops, 2 s in all",
  ]);
});

it("what has no start or no end says no time", () => {
  expect(Stream.read({ id: "s", from: "2026-12-03T05:00:00Z" }).describe()).toBe("s: stream");
  expect(Stream.read({ id: "s", to: "2026-12-03T05:00:00Z" }).describe()).toBe("s: stream");
  const hour = { start: "2026-12-03T05:00:00Z", end: "2026-12-03T06:00:00Z" };
  const buckets = [{ arrived: 1 }, { left: 1, start: hour.start }, { left: 1, end: hour.end }, { arrived: 2, ...hour }];
  const counts = Counts.read({ buckets, total: { arrived: 3, left: 2 } });
  expect(counts.describe().split("\n").slice(1)).toEqual(["  2026-12-03 05:00:00Z to 06:00:00Z: 2 came, 0 left"]);
});

describe("summaries", () => {
  function report(n: number, state: string | null = null, change: string | null = null, fields: MakeVisit = {}) {
    const visit: JsonObject = makeVisit(`v${n}`, { ...fields, load: state === null ? null : { state } });
    return new VisitReport(Visit.read({ ...visit, load_change: change }));
  }

  it("the loads", () => {
    const s = summarize([
      report(1, "loaded", "loaded_here"),
      report(2, "empty", "unloaded_here"),
      report(3, "loaded", "none"),
      report(4, "hidden", "odd_change"),
      report(5), // a semi-trailer whose load nobody saw
      report(6, ""),
      report(7, "covered", null, { end: null }), // still here: nobody knows yet what changes
      report(8, null, null, { type: "car" }), // no load to ask for
      report(9, "empty", null, { type: "car" }),
      report(10, "loaded", null, { type: null }),
      report(11, null, null, { kind: "person", type: "human" }),
      report(12, "loaded", "loaded_here", { state: "merged" }),
    ]);
    expect(s.loads).toEqual({ loaded: 3, empty: 2, hidden: 1, unknown: 2, covered: 1 });
    expect(s.loadChanges).toEqual({ loaded_here: 1, unloaded_here: 1, none: 1, unknown: 5 });
    const said = s.describe().split("\n");
    expect(said[3]).toBe("loads: 3 loaded, 2 empty, 1 covered, 1 not visible, 2 not known");
    expect(said[4]).toBe("load changes: 1 loaded here, 1 unloaded here, 1 no change, 5 not known");
    expect(s.toDict().load_changes).toEqual(s.loadChanges);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s.toDict());
  });

  it("nothing, and a kind that is not known", () => {
    const nothing = summarize([]);
    expect(nothing.describe()).toBe("no visits");
    expect(nothing).toMatchObject({ first: null, last: null, meanS: null, longestS: null, longestId: null });
    const visit = Visit.read({ id: "v", state: "closed", start: "2026-12-03T05:31:20Z", complete: false });
    const lines = summarize([new VisitReport(visit)])
      .describe()
      .split("\n");
    expect(lines[0]).toBe("1 visit (kind not known), 2026-12-03 05:31:20Z to 05:31:20Z");
    expect(lines[1]).toBe("1 finished (0 complete, 1 not complete)");
  });
});

it("pictures", () => {
  expect(new Picture(new Uint8Array(1), null, "cam-a").describe()).toBe("picture of cam-a, 1 byte");
});
