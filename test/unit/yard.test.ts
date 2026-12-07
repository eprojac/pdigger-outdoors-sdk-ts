// Simple mode on a fake unit.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Replay, Visit, Yard, type JsonObject, type Place, type Results } from "pdigger-outdoors-sdk";
import { FakeExhausted, FakeUnit, makeEvent, makeVisit, useFake } from "pdigger-outdoors-sdk/testing";
import { countVisits } from "../../src/internal/history.js";
import { VISIT, errorOf, everything, inFolder, thrown, yardOf, yardUnit } from "../helpers/support.js";

const ids = (items: Iterable<{ id: string }>): string[] => [...items].map((x) => x.id);
const NOTHING = ['{"schema":"om3-record-1"}'];

it("what is sent", async () => {
  const fake = yardUnit();
  const yard = yardOf(fake, { token: "secret", headers: { "X-Site": "north" } });
  expect((await yard.about()).unitName).toBe("Yard unit");
  const [seen] = fake.requests;
  expect([seen!.operation, seen!.path, seen!.params]).toEqual(["getRoot", "/api/v3/", {}]);
  expect(seen!.headers.get("Authorization")).toBe("Bearer secret");
  expect(seen!.headers.get("X-Site")).toBe("north");
  expect(seen!.headers.get("User-Agent")).toMatch(/^pdigger-outdoors-sdk-ts\//);
  expect(seen!.headers.get("Accept")).toBe("application/json");
  const named = yardOf(fake, { headers: new Headers({ "user-agent": "my program", accept: "x" }) });
  await named.about();
  expect(fake.requests[1]!.headers.get("User-Agent")).toBe("my program");
  expect(fake.requests[1]!.headers.get("Accept")).toBe("application/json");
  expect(fake.requests[1]!.headers.get("Authorization")).toBeNull();
});

it("a closed yard says so", async () => {
  const yard = yardOf(yardUnit());
  const narrowed = yard.place("weighbridge");
  yard.close();
  expect((await errorOf(() => yard.about())).code).toBe("stream_closed");
  expect((await errorOf(() => narrowed.visits())).message).toBe("listVisits: the client is closed");
});

it("places and streams", async () => {
  const yard = yardOf(yardUnit());
  expect(ids(await yard.places())).toEqual(["weighbridge", "loading-yard", "north-gate"]);
  expect(ids(await yard.streams())).toEqual(["cam-a", "cam-b", "cam-c", "yard-a", "gate-a", "gate-b"]);
  expect(ids(await yard.place("north-gate").streams())).toEqual(["gate-a", "gate-b"]);
  expect(ids(await yard.place("north-gate").places())).toEqual(["north-gate"]);
  expect(ids(await yard.stream("cam-b").places())).toEqual(["weighbridge"]);
  expect(ids(await yard.stream("cam-b").streams())).toEqual(["cam-b"]);
  const { items } = (await yard.places()).toDict() as { items: { id: string }[] };
  expect(items[0]!.id).toBe("weighbridge");
  expect((await yard.place("weighbridge").alignment()).state).toBe("aligned");
  expect((await yard.alignment("loading-yard")).state).toBe("single");
  expect((await yard.alignment({ place: "loading-yard" })).state).toBe("single");
  expect((await yard.stream("gate-b").alignment()).place).toBe("north-gate");
});

it("lists are arrays; what their methods give are plain ones", async () => {
  const places: Results<Place> = await yardOf(yardUnit()).places();
  expect(Array.isArray(places)).toBe(true);
  const some = places.filter((p) => p.id !== "weighbridge");
  expect(some).toHaveLength(2);
  expect(some.constructor).toBe(Array);
  expect(JSON.parse(JSON.stringify(places))).toEqual((places.toDict() as { items: unknown }).items);
});

it("several places must be told apart", async () => {
  const error = await errorOf(() => yardOf(yardUnit()).now());
  expect([error.code, error.field, error.message]).toEqual([
    "which_place",
    "place",
    "there are several places, say which one: loading-yard, north-gate, weighbridge",
  ]);
  const none = await errorOf(() => yardOf(new FakeUnit(NOTHING)).now());
  expect([none.code, none.message]).toEqual(["no_data", "there is no place"]);
});

describe("now and at", () => {
  it("what there is, and what is asked", async () => {
    const fake = yardUnit();
    const yard = yardOf(fake).place("weighbridge");
    const now = await yard.now();
    expect([now.place, now.live, now.vehicles]).toEqual(["weighbridge", true, 1]);
    const then = await yard.at("2026-12-03T05:33:00Z");
    expect(then.live).toBe(false);
    expect(then.describe()).toBe(
      "weighbridge, 2026-12-03 05:33:00Z, from history: 1 vehicle, 1 person\n" +
        "  person weighbridge-P000003, seen by cam-a and cam-b\n" +
        "  semi-trailer weighbridge-V000017, standing for 1 min 20 s, on Scale, 50-75 % full, seen by cam-a and cam-b",
    );
    expect((await yard.at("2026-12-03T05:33:00Z", { kind: "person" })).vehicles).toBe(0);
    expect((await yardOf(fake).stream("cam-c").at("2026-12-03T05:33:00Z")).describe()).toBe(
      "weighbridge, 2026-12-03 05:33:00Z, from history: nothing there",
    );
    const asked = fake.requests.filter((r) => r.operation === "getNow").map((r) => r.params);
    expect(asked).toEqual([
      {},
      { at: "2026-12-03T05:33:00Z" },
      { at: "2026-12-03T05:33:00Z", kind: "person" },
      { at: "2026-12-03T05:33:00Z" },
    ]);
    // what zones are called is read once for a yard and all that is narrowed from it
    expect(fake.requests.filter((r) => r.operation === "listPlaces")).toHaveLength(2);
  });

  it("the place may come first or in the options", async () => {
    const yard = yardOf(yardUnit());
    const time = new Date("2026-12-03T05:33:00Z");
    const first = await yard.at(time, "weighbridge", { kind: "vehicle" });
    expect(first.people).toBe(0);
    expect((await yard.at(time, { place: "weighbridge", kind: "vehicle" })).toDict()).toEqual(first.toDict());
    expect((await yard.now("weighbridge", { kind: "person" })).vehicles).toBe(0);
    expect((await yard.now({ place: "weighbridge", kind: "person" })).vehicles).toBe(0);
  });

  it("arguments are checked before anything is sent", async () => {
    const fake = yardUnit();
    const yard = yardOf(fake);
    const boat = "boat" as "all";
    for (const [work, field] of [
      [() => yard.now({ kind: boat }), "kind"],
      [() => yard.at("now", { kind: boat }), "kind"],
      [() => yard.at(NaN), "at"],
      [() => yard.watch({ kind: boat }), "kind"],
      [() => yard.visits({ kind: boat }), "kind"],
      [() => yard.visits({ limit: 0 }), "limit"],
      [() => yard.visits({ last: "soon" }), "last"],
      [() => yard.visits({ day: "2026-02-30" }), "day"],
      [() => yard.visits({ day: "0000-01-01" }), "day"],
      [() => yard.visits({ last: "1h", day: "2026-10-27" }), "last"],
      [() => yard.visits({ since: NaN }), "since"],
      [() => yard.follow({ kind: boat }), "kind"],
      [() => yard.follow({ since: NaN }), "since"],
      [() => yard.events({ limit: -1 }), "limit"],
      [() => yard.events({ until: NaN }), "until"],
      [() => yard.counts({ kind: boat }), "kind"],
      [() => yard.counts({ last: "x" }), "last"],
      [() => yard.picture({ at: NaN }), "at"],
      [() => yard.save("/nowhere/x", { last: "x" }), "last"],
    ] as const) {
      const error = await errorOf(work);
      expect([error.code, error.field]).toEqual(["invalid_param", field]);
    }
    expect((await errorOf(() => yard.now({ kind: boat }))).message).toBe("kind is vehicle, person or all, not 'boat'");
    expect((await errorOf(() => yard.visits({ limit: 0 }))).message).toBe("limit is a whole number, 1 or more, not 0");
    expect(fake.requests).toEqual([]);
  });

  it("a stream is asked for together with the place it is narrowed to", async () => {
    const fake = yardUnit();
    await yardOf(fake).place("weighbridge").visits({ stream: "cam-a" });
    const asked = fake.requests.filter((r) => r.operation === "listVisits").map((r) => r.params);
    expect(asked).toMatchObject([{ place: "weighbridge", stream: "cam-a" }]);
  });

  it("a place without data yet", async () => {
    expect((await yardOf(new FakeUnit()).now()).describe()).toBe("weighbridge: no data yet");
  });

  it("names that cannot be read are asked for again", async () => {
    const fake = yardUnit();
    const yard = yardOf(fake);
    fake.fail("listPlaces", { status: 404, code: "not_found" });
    expect((await yard.at("2026-12-03T05:33:00Z", "weighbridge")).describe()).toContain("on scale, ");
    expect((await yard.at("2026-12-03T05:33:00Z", "weighbridge")).describe()).toContain("on Scale, ");
  });
});

it("watch", async () => {
  const fake = yardUnit({ stored: 60 });
  const yard = yardOf(fake);
  const seen = yard.watch("weighbridge", { kind: "vehicle" });
  for (let n = 0; n < 3; n++) expect((await seen.next()).value!.place).toBe("weighbridge");
  expect(fake.openStreams).toBe(1);
  await seen.close();
  expect(fake.openStreams).toBe(0);
  const asked = fake.requests.find((r) => r.operation === "live")!;
  expect(asked.params).toEqual({ place: "weighbridge", kinds: "now" });
  const [now] = await yard.stream("cam-b").watch().take(1);
  expect(now!.objects.every((o) => o.cameras.includes("cam-b") || "cam-b" in o.tracks)).toBe(true);
  const [there] = await yard.watch({ place: "loading-yard" }).take(1);
  expect(there!.place).toBe("loading-yard");
  expect((await errorOf(() => yard.watch().next())).code).toBe("which_place");
});

describe("visits", () => {
  it("every filter", async () => {
    const yard = yardOf(yardUnit());
    const visits = await yard.visits();
    expect(visits).toHaveLength(16);
    expect(visits[0]!.id).toBe("loading-yard-V000001");
    expect(ids(await yard.visits({ limit: 2 }))).toEqual(["weighbridge-V000026", "weighbridge-V000027"]);
    expect(ids(await yard.visits({ kind: "person" }))).toEqual([3, 4, 5].map((n) => `weighbridge-P00000${n}`));
    expect(await yard.visits({ kind: "all" })).toHaveLength(19);
    expect(await yard.visits({ kind: null })).toHaveLength(19);
    expect(await yard.visits("weighbridge")).toHaveLength(10);
    expect(await yard.visits({ place: "weighbridge" })).toHaveLength(10);
    expect(await yard.place("weighbridge").visits()).toHaveLength(10);
    expect(await yard.stream("cam-c").visits()).toHaveLength(3);
    expect(await yard.place("weighbridge").visits({ stream: "cam-c" })).toHaveLength(3);
    expect(await yard.stream("cam-c").visits("north-gate")).toHaveLength(2);
    expect(ids(await yard.visits({ state: "merged" }))).toEqual(["weighbridge-V000024"]);
    expect(ids(await yard.visits({ state: "open" }))).toEqual(["weighbridge-V000027"]);
    const semis = await yard.visits({ type: "semi_trailer" });
    expect(new Set(semis.map((v) => v.type))).toEqual(new Set(["semi_trailer"]));
    expect((await yard.visits({ complete: true })).every((v) => v.complete)).toBe(true);
    const not = await yard.visits({ complete: false });
    expect([not.length > 0, not.some((v) => v.complete)]).toEqual([true, false]);
    expect(ids(await yard.visits({ minS: 3600.5, load: "covered" }))).toEqual(["loading-yard-V000001"]);
    const onScale = ids(visits.filter((v) => v.visit.zones.some((z) => z.zone === "scale")));
    expect([onScale.length > 0, onScale.length < 16]).toEqual([true, true]);
    expect(ids(await yard.visits({ zone: "scale" }))).toEqual(onScale);
    expect(ids(await yard.place("weighbridge").visits({ zone: "scale" }))).toEqual(onScale);
    const error = await errorOf(() => yard.visits({ zone: "nowhere" }));
    expect([error.code, error.field]).toEqual(["invalid_param", "zone"]);
  });

  it("stretches of time", async () => {
    const yard = yardOf(yardUnit());
    expect(await yard.visits({ day: "2026-10-27" })).toHaveLength(4);
    expect(await yard.visits({ day: new Date("2026-10-27T12:00:00Z") })).toHaveLength(4);
    expect(await yard.visits({ last: "1h" })).toHaveLength(9);
    const since = "2026-12-03T06:00:00Z";
    expect(await yard.visits({ since, until: "2026-12-03T06:10:00Z" })).toHaveLength(5);
    expect(await yard.visits({ since, until: "2026-12-03T06:09:59.999Z" })).toHaveLength(4);
    expect(
      await yard.visits({ since: new Date(since), until: Date.parse("2026-12-03T06:10:00Z") / 1000 }),
    ).toHaveLength(5);
  });

  it("as text", async () => {
    const yard = yardOf(yardUnit());
    expect((await yard.visits()).summary().describe()).toMatch(/^16 visits \(16 vehicles\)/);
    expect((await yard.visits({ type: "tractor", load: "empty" })).describe()).toBe("no visits");
  });

  it("the newest of many pages come oldest first", async () => {
    const fake = new FakeUnit();
    const at = (n: number): string => new Date(Date.UTC(2026, 11, 3, 5, 0, n)).toISOString();
    for (let n = 0; n < 250; n++) fake.addVisit(makeVisit(`v${n}`, { start: at(n), end: at(n + 60) }));
    const visits = await yardOf(fake).visits({ limit: 230 });
    expect([visits.length, visits[0]!.id, visits.at(-1)!.id]).toEqual([230, "v20", "v249"]);
    const asked = fake.requests
      .filter((r) => r.operation === "listVisits")
      .map((r) => [r.params.limit, r.params.order]);
    expect(asked).toEqual([
      ["200", "desc"],
      ["30", "desc"],
    ]);
    expect(ids(await yardOf(fake).visits())).toEqual(Array.from({ length: 250 }, (_, n) => `v${n}`));
  });
});

it("one visit", async () => {
  const yard = yardOf(yardUnit());
  const report = await yard.visit(VISIT);
  expect(report.describe()).toBe(
    "semi-trailer weighbridge-V000017, 2026-12-03 05:31:20Z to 05:34:02Z (2 min 42 s), complete\n" +
      "  looks: white cab, silver body, 2 trailers\n" +
      "  load: 50-75 % full when it came, empty when it left (unloaded here, 81 % sure)\n" +
      "  stopped 1 min 58 s on Scale, whole vehicle on it\n" +
      "  on Queue for 7 s, no stop there\n" +
      "  crossed Barrier at 05:33:50Z (left to right)\n" +
      "  seen by 2 cameras: cam-a, cam-b",
  );
  const row = report.toDict();
  expect(row.text).toBe(report.describe());
  expect(JSON.parse(JSON.stringify(report))).toEqual(row);
  expect([row.start, row.end]).toEqual(["2026-12-03T05:31:20.250Z", "2026-12-03T05:34:02.050Z"]);
  const { id, place, kind, type, noun, state, durationS } = report;
  expect([id, place, kind, type, noun, state, durationS]).toEqual([
    ...[VISIT, "weighbridge", "vehicle", "semi_trailer", "semi-trailer", "closed", 161.8],
  ]);
  expect([report.start.getUTCMinutes(), report.end!.getUTCMinutes()]).toEqual([31, 34]);
  const { loadCame, loadLeft, load, loadChange, loadSure } = report;
  expect([loadCame, loadLeft, load, loadChange, loadSure]).toEqual([
    ...["50-75 % full", "empty", "50-75 % full", "unloaded_here", 0.81],
  ]);
  const { complete, why, cargo, clockVerified, doubts, stops, stoppedS, passes, gates, cameras } = report;
  expect([complete, why, cargo, clockVerified, doubts]).toEqual([true, [], null, true, []]);
  expect([stops.length, stoppedS, passes.length, gates.length, cameras]).toEqual([1, 118.2, 1, 1, ["cam-a", "cam-b"]]);
  const error = await errorOf(() => yard.visit("nothing"));
  expect([error.code, error.status, error.field]).toEqual(["not_found", 404, "visit"]);
});

it("follow", async () => {
  const fake = yardUnit({ stored: 50 });
  const seen: string[] = [];
  const end = await thrown(async () => {
    for await (const report of yardOf(fake).follow({ since: "2026-12-03T05:00:00Z" })) seen.push(report.id);
  });
  expect(end).toBeInstanceOf(FakeExhausted);
  expect(new Set(seen).size).toBe(seen.length);
  expect(seen[0]).toBe("north-gate-V000001");
  expect(fake.openStreams).toBe(0);
  const live = yardOf(yardUnit({ stored: 20 }))
    .place("weighbridge")
    .follow({ kind: "person" });
  expect(ids(await live.take(1))).toEqual(["weighbridge-P000003"]);
  const onScale = yardOf(yardUnit({ stored: 20 })).follow("weighbridge", { kind: "all", zone: "scale" });
  const those = ["P000003", "V000017", "V000018", "V000020", "V000022"].map((n) => `weighbridge-${n}`);
  expect(ids(await everything(onScale))).toEqual(those);
});

it("events", async () => {
  const yard = yardOf(yardUnit());
  const events = await yard.events();
  expect(events).toHaveLength(21);
  expect(events.describe().split("\n")[2]).toBe("2026-12-03 05:31:20Z weighbridge-V000017 arrived");
  expect((await yard.events({ visit: VISIT, limit: 2 })).map((e) => e.kind)).toEqual(["load", "left"]);
  expect((await yard.events({ kind: "crossed" })).map((e) => e.gate)).toEqual(["barrier", null]);
  expect((await yard.place("north-gate").events()).describe()).toBe(
    "2026-12-03 06:29:00Z north-gate: cameras not aligned",
  );
  expect((await yard.events("north-gate")).length).toBe(1);
  expect((await yard.stream("gate-a").events({ last: "1h" })).describe()).toBe("nothing");
  expect(await yard.events({ since: "2026-12-03T06:00:00Z", until: "2026-12-03T06:10:00Z" })).toHaveLength(2);
});

describe("counts", () => {
  it("of everything, a place and a stream", async () => {
    const yard = yardOf(yardUnit());
    const { total, place, bucket } = await yard.counts();
    expect([total.arrived, total.left, place, bucket]).toEqual([16, 15, null, "hour"]);
    const day = await yard.place("north-gate").counts({ kind: "all", bucket: "day" });
    expect(day.total.arrived).toBe(2);
    const two = { since: "2026-12-03T05:00:00Z", until: "2026-12-03T07:00:00Z" };
    expect((await yard.counts("weighbridge", two)).buckets).toHaveLength(2);
    const ofStream = await yard.stream("cam-c").counts({ kind: "all" });
    expect([ofStream.place, ofStream.total.arrived]).toEqual(["weighbridge", 4]);
    expect((await yard.stream("cam-c").counts({ bucket: "day" })).bucket).toBe("day");
    const error = await errorOf(() => yard.counts({ bucket: "week" as "day" }));
    expect([error.code, error.status, error.field]).toEqual(["invalid_param", 400, "bucket"]);
  });

  it("of a stream go through all pages", async () => {
    const fake = new FakeUnit();
    for (let n = 0; n < 250; n++) {
      const start = new Date(Date.UTC(2026, 11, 3, 5, 0, n)).toISOString();
      fake.addVisit(makeVisit(`v${String(n).padStart(4, "0")}`, { start, end: "2026-12-03T05:30:00.000Z" }));
    }
    const { total } = await yardOf(fake).stream("cam-a").counts();
    expect([total.arrived, total.left]).toEqual([250, 250]);
    const asked = fake.requests.filter((r) => r.operation === "listVisits").map((r) => r.params.limit);
    expect(asked).toEqual(["200", "200"]);
  });

  it("of a stream without data", async () => {
    const error = await errorOf(() => yardOf(new FakeUnit()).stream("cam-a").counts());
    expect([error.code, error.message]).toEqual(["no_data", "stream 'cam-a' has no data yet"]);
    for (const ends of [{}, { from: "2026-12-03T05:00:00Z" }, { to: "2026-12-03T05:00:00Z" }]) {
      const half = yardUnit();
      half.reply("listVisits", Response.json({ items: [], next: null, ...ends }));
      const { message } = await errorOf(() => yardOf(half).stream("cam-a").counts());
      expect(message).toBe("stream 'cam-a' has no data yet");
    }
  });

  it("leave merged visits out", () => {
    const visits = [makeVisit("a"), makeVisit("b", { state: "merged" })].map((v) => Visit.read(v));
    const stretch = { start: visits[0]!.start.getTime(), end: visits[0]!.end!.getTime() };
    expect(countVisits(visits, null, null, stretch, "hour").total.arrived).toBe(1);
  });
});

it("pictures", async () => {
  const fake = yardUnit();
  const yard = yardOf(fake);
  const picture = await yard.picture("cam-a", { at: "2026-12-03T05:33:00Z" });
  expect([...picture.jpeg.slice(0, 2)]).toEqual([0xff, 0xd8]);
  const bytes = picture.jpeg.length;
  expect(picture.describe()).toBe(`picture of cam-a, 2026-12-03 05:33:00Z, ${bytes} bytes`);
  const row = { source: "cam-a", time: "2026-12-03T05:33:00.000Z", bytes };
  expect(picture.toDict()).toEqual(row);
  expect(JSON.parse(JSON.stringify(picture))).toEqual(row);
  await inFolder(async (folder) => {
    await picture.save(join(folder, "x.jpg"));
    expect(new Uint8Array(readFileSync(join(folder, "x.jpg")))).toEqual(picture.jpeg);
  });
  expect((await yard.stream("cam-b").picture()).source).toBe("cam-b");
  expect(fake.requests.at(-1)!.operation).toBe("getStreamPicture"); // the streams were not asked for
  expect((await yard.picture({ stream: "cam-b" })).source).toBe("cam-b");
  expect((await yard.picture({ visit: VISIT })).toDict()).toEqual({
    source: `${VISIT} (best view)`,
    time: null,
    bytes,
  });
  expect((await yard.picture({ visit: VISIT, when: "left" })).source).toBe(`${VISIT} (as it left)`);
  expect((await yard.picture({ visit: VISIT, when: "arrived" })).source).toBe(`${VISIT} (as it came)`);
  const several = await errorOf(() => yard.picture());
  expect(several.message).toMatch(/^there are several streams, say which one: cam-a, cam-b, /);
  expect([several.code, several.field]).toEqual(["invalid_param", "stream"]);
  const nowhere = await errorOf(() => yard.place("nothing").picture());
  expect([nowhere.code, nowhere.field]).toEqual(["invalid_param", "place"]);
  for (const one of [yardOf(new FakeUnit(NOTHING)), yard.stream("")]) {
    const none = await errorOf(() => one.picture());
    expect([none.code, none.message]).toEqual(["no_data", "there is no stream"]);
  }
  expect((await errorOf(() => yard.picture({ visit: VISIT, when: "worst" as "best" }))).field).toBe("when");
});

it("a picture is of a stream or of a visit", async () => {
  const fake = yardUnit();
  const yard = yardOf(fake);
  const both = "give a stream or a visit, not both";
  for (const at of [yard, yard.stream("cam-a")]) {
    for (const [work, field, message] of [
      [() => at.picture("cam-a", { visit: VISIT }), "stream", both],
      [() => at.picture("x", { visit: VISIT, at: "now", when: "left" }), "stream", both],
      [() => at.picture({ visit: VISIT, at: NaN }), "at", "at is for the picture of a stream"],
      [() => at.picture("cam-a", { when: "best" }), "when", "when is for the picture of a visit"],
      [() => at.picture({ at: "now", when: "worst" as "best" }), "when", "when is for the picture of a visit"],
    ] as const) {
      const error = await errorOf(work);
      expect([error.code, error.field, error.message]).toEqual(["invalid_param", field, message]);
    }
  }
  expect(fake.requests).toEqual([]);
  expect((await yard.stream("cam-c").picture({ visit: VISIT })).source).toBe(`${VISIT} (best view)`);
});

it("a stream sees what names it among its cameras or its tracks", async () => {
  const fake = new FakeUnit();
  const objects: JsonObject[] = [
    { id: "a", kind: "vehicle", cameras: ["cam-a"] },
    { id: "b", kind: "vehicle", tracks: { "cam-a": "v1" } },
    { id: "c", kind: "person", cameras: ["cam-b"], tracks: { "cam-b": "p1" } },
  ];
  fake.publish("now", { place: "weighbridge", time: "2026-12-03T05:30:00Z", objects });
  const now = await yardOf(fake).stream("cam-a").now();
  expect([now.objects.map((o) => o.id), now.vehicles, now.people]).toEqual([["a", "b"], 2, 0]);
});

it("the only stream need not be named", async () => {
  const fake = new FakeUnit(['{"schema":"om3-record-1","streams":[{"id":"x"}]}']);
  fake.publish("event", makeEvent("stopped", { stream: "x" }));
  expect((await yardOf(fake).picture()).source).toBe("x");
});

it("a stream without a place", async () => {
  const fake = new FakeUnit(['{"schema":"om3-record-1","streams":[{"id":"x"}],"places":[{"id":"p"}]}']);
  expect((await yardOf(fake).stream("x").now()).place).toBe("p");
});

it("code that makes its own yard", async () => {
  const fake = new FakeUnit();
  fake.closeVisit(makeVisit("v", { type: "car" }));
  fake.publish("event", makeEvent());
  fake.fail("getRoot");
  await useFake(fake, async () => {
    const yard = new Yard();
    expect((await yard.about()).unitId).toBe("yard-unit");
    expect((await yard.visits())[0]!.type).toBe("car");
    const replay = await Replay.open("http://outdoors-orin.local:8130/api/v3/export");
    expect(await replay.visits()).toHaveLength(1);
  });
  expect(fake.time.slept).toHaveLength(1);
});

it("a class of one's own stays one when it is narrowed", async () => {
  class MyYard extends Yard {
    async count(): Promise<number> {
      return (await this.visits()).length;
    }
  }
  const fake = yardUnit();
  const yard = new MyYard("http://fake", { fetch: fake.fetch });
  const narrowed = yard.place("north-gate") as MyYard;
  expect([await yard.count(), await narrowed.count(), narrowed.url]).toEqual([16, 2, "http://fake"]);
});
