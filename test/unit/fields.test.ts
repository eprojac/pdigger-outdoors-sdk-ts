// Every field of every model is read from its own key of the API (SDK-DESIGN.md, 3.1).
import { describe, expect, it } from "vitest";
import type { ByeMessage, GapMessage, HelloMessage, VisitMessage } from "pdigger-outdoors-sdk";
import {
  Alignment,
  AlignmentBrief,
  AlignmentPair,
  AlignmentStream,
  CameraView,
  Cargo,
  Clock,
  Colors,
  CountBucket,
  Counts,
  Disagreement,
  Doubt,
  Event,
  Frame,
  FrameObject,
  Gate,
  GateCrossing,
  Health,
  Load,
  ModelInfo,
  Now,
  Page,
  Path,
  Person,
  Place,
  PlaceCamera,
  Point,
  RecordingHeader,
  Root,
  Sighting,
  Stop,
  Stream,
  TrailerLoad,
  Visit,
  YardObject,
  Zone,
  ZoneStay,
  type JsonObject,
  type JsonValue,
  type Model,
} from "pdigger-outdoors-sdk";
import { readMessage } from "../../src/messages.js";

/** A key of the API, what the unit says there, and what that reads as (the same, when it is not given). */
type Field = readonly [key: string, said: JsonValue, reads?: unknown];
/** A field for every property of a model, apart from its methods, its JSON and its names. */
type Fields<M> = {
  [K in keyof M as K extends "raw" | "names" ? never : M[K] extends (...args: never[]) => unknown ? never : K]: Field;
};

// no two fields get the same value, so that a field that reads another one's key is noticed
let n = 0;
const word = (key: string): Field => [key, `${key} ${(n += 1)}`];
const num = (key: string): Field => [key, (n += 1) + 0.25];
const whole = (key: string): Field => [key, (n += 1)];
const yes = (key: string): Field => [key, true];
const words = (key: string): Field => [key, [`${key} ${(n += 1)}`, `${key} ${(n += 1)}`]];
const part = (key: string, data: JsonObject, read: (data: unknown) => Model): Field => [key, data, read(data)];
const parts = (key: string, data: JsonObject, read: (data: unknown) => Model): Field => [key, [data], [read(data)]];
function time(key: string): Field {
  const t = new Date(Date.UTC(2026, 11, 3, 5, 0, (n += 1)));
  return [key, t.toISOString(), t];
}

const load = { state: "loaded", text: "a load" };
const cargo = { kind: "block_trays", count: 14 };
const brief = { state: "aligned", text: "they agree" };
const position = { x: 11.5, y: -4.5 };
const square = [
  [0, 1],
  [2, 3],
];

/** Reads an object with all these fields and compares every one. */
function check<M>(what: string, read: (data: unknown) => M, fields: Fields<M>): void {
  it(what, () => {
    const all = Object.entries(fields) as [name: string, field: Field][];
    const model = read(Object.fromEntries(all.map(([, [key, said]]) => [key, said]))) as Record<string, unknown>;
    const expected = all.map(([name, [, said, reads = said]]) => [name, reads]);
    expect(Object.fromEntries(all.map(([name]) => [name, model[name]]))).toEqual(Object.fromEntries(expected));
  });
}

describe("models", () => {
  check("ModelInfo", ModelInfo.read, { name: word("name"), version: word("version") });
  check("Clock", Clock.read, { source: word("source"), verified: yes("verified") });
  check("AlignmentBrief", AlignmentBrief.read, { state: word("state"), text: word("text") });
  check("Load", Load.read, {
    state: word("state"),
    band: ["band", [25, 50]],
    sure: num("sure"),
    text: word("text"),
    perTrailer: parts("per_trailer", { position: "rear", state: "hidden" }, TrailerLoad.read),
  });
  check("TrailerLoad", TrailerLoad.read, {
    position: word("position"),
    state: word("state"),
    band: ["band", [50, 75]],
    text: word("text"),
  });
  check("Cargo", Cargo.read, { kind: word("kind"), count: whole("count"), fixed: yes("fixed"), text: word("text") });
  check("Stream", Stream.read, {
    id: word("id"),
    name: word("name"),
    place: word("place"),
    kind: word("kind"),
    state: word("state"),
    stateSince: time("state_since"),
    fps: num("fps"),
    width: whole("width"),
    height: whole("height"),
    start: time("from"),
    end: time("to"),
    durationS: num("duration_s"),
    clock: part("clock", { source: "ntp" }, Clock.read),
    calibrated: yes("calibrated"),
    picture: yes("picture"),
    visits: whole("visits"),
    model: ["model", { name: "om", version: "3" }, "om"],
  });
  check("Zone", Zone.read, { id: word("id"), name: word("name"), polygon: ["polygon", square] });
  check("Gate", Gate.read, { id: word("id"), name: word("name"), line: ["line", square] });
  check("PlaceCamera", PlaceCamera.read, {
    stream: word("stream"),
    x: num("x"),
    y: num("y"),
    height: num("height"),
    fovDeg: num("fov_deg"),
    looksDeg: num("looks_deg"),
  });
  check("Place", Place.read, {
    id: word("id"),
    name: word("name"),
    units: word("units"),
    streams: words("streams"),
    live: yes("live"),
    start: time("from"),
    end: time("to"),
    zones: parts("zones", { id: "z" }, Zone.read),
    gates: parts("gates", { id: "g" }, Gate.read),
    cameras: parts("cameras", { stream: "s" }, PlaceCamera.read),
    alignment: part("alignment", brief, AlignmentBrief.read),
  });
  check("YardObject", YardObject.read, {
    id: word("id"),
    visit: word("visit"),
    kind: word("kind"),
    type: word("type"),
    label: word("label"),
    typeSure: num("type_sure"),
    description: word("description"),
    x: ["position", position, 11.5],
    y: ["position", position, -4.5],
    position: ["position", position, [11.5, -4.5]],
    headingDeg: num("heading_deg"),
    sizeM: ["size_m", [16.5, 2.5, 4]],
    speedMps: num("speed_mps"),
    state: word("state"),
    since: time("since"),
    seen: time("seen"),
    cameras: words("cameras"),
    tracks: ["tracks", { a: "v1" }],
    boxes: ["boxes", { a: [0, 0.25, 0.5, 1] }],
    zones: words("zones"),
    load: part("load", load, Load.read),
    cargo: part("cargo", cargo, Cargo.read),
  });
  check("Now", Now.read, {
    place: word("place"),
    time: time("time"),
    live: yes("live"),
    ageS: num("age_s"),
    vehicles: whole("vehicles"),
    people: whole("people"),
    objects: parts("objects", { id: "o" }, YardObject.read),
    alignment: part("alignment", brief, AlignmentBrief.read),
  });
  check("Colors", Colors.read, { cab: word("cab"), body: word("body") });
  check("Sighting", Sighting.read, {
    time: time("time"),
    seen: yes("seen"),
    edge: word("edge"),
    stream: word("stream"),
    load: part("load", load, Load.read),
  });
  check("Stop", Stop.read, {
    start: time("start"),
    end: time("end"),
    durationS: num("duration_s"),
    zone: word("zone"),
  });
  check("ZoneStay", ZoneStay.read, {
    zone: word("zone"),
    start: time("start"),
    end: time("end"),
    durationS: num("duration_s"),
    whole: yes("whole"),
  });
  check("GateCrossing", GateCrossing.read, {
    time: time("time"),
    gate: word("gate"),
    direction: word("direction"),
  });
  check("CameraView", CameraView.read, {
    stream: word("stream"),
    start: time("start"),
    end: time("end"),
    tracks: words("tracks"),
    share: num("share"),
  });
  check("Doubt", Doubt.read, { code: word("code"), text: word("text") });
  check("Person", Person.read, { hiVis: yes("hi_vis"), hardHat: ["hard_hat", false], posture: word("posture") });
  check("Visit", Visit.read, {
    id: word("id"),
    place: word("place"),
    kind: word("kind"),
    state: word("state"),
    mergedInto: word("merged_into"),
    start: time("start"),
    end: time("end"),
    durationS: num("duration_s"),
    type: word("type"),
    label: word("label"),
    typeSure: num("type_sure"),
    description: word("description"),
    colors: part("colors", { cab: "red" }, Colors.read),
    trailers: whole("trailers"),
    arrived: part("arrived", { edge: "left" }, Sighting.read),
    left: part("left", { edge: "right" }, Sighting.read),
    load: part("load", load, Load.read),
    loadChange: word("load_change"),
    cargo: part("cargo", cargo, Cargo.read),
    stops: parts("stops", { start: "2026-12-03T05:00:00Z" }, Stop.read),
    zones: parts("zones", { zone: "z", start: "2026-12-03T05:00:00Z" }, ZoneStay.read),
    gates: parts("gates", { time: "2026-12-03T05:00:00Z", gate: "g" }, GateCrossing.read),
    cameras: parts("cameras", { stream: "s" }, CameraView.read),
    pathM: num("path_m"),
    topSpeedMps: num("top_speed_mps"),
    complete: yes("complete"),
    doubts: parts("doubts", { code: "gap" }, Doubt.read),
    notes: parts("notes", { code: "stitched" }, Doubt.read),
    person: part("person", { posture: "standing" }, Person.read),
    source: word("source"),
    model: word("model"),
    picture: yes("picture"),
    rev: whole("rev"),
  });
  const data = {
    ...{ seen: true, duration_s: 4.5, stopped_s: 5.5, direction: "in", type: "car", load, load_change: "same", cargo },
    ...{ state: "lost", reason: "no pictures" },
  };
  check("Event", Event.read, {
    time: time("time"),
    kind: word("kind"),
    id: word("id"),
    place: word("place"),
    visit: word("visit"),
    object: word("object"),
    zone: word("zone"),
    gate: word("gate"),
    stream: word("stream"),
    text: word("text"),
    data: ["data", data],
    seen: ["data", data, true],
    durationS: ["data", data, 4.5],
    direction: ["data", data, "in"],
    type: ["data", data, "car"],
    load: ["data", data, Load.read(load)],
    loadChange: ["data", data, "same"],
    cargo: ["data", data, Cargo.read(cargo)],
    state: ["data", data, "lost"],
    reason: ["data", data, "no pictures"],
  });
  it("Event: how long it stood, and an id that is a number", () => {
    const event = Event.read({ id: 7, kind: "moving", time: "2026-12-03T05:00:00Z", data });
    expect([event.id, event.durationS]).toEqual(["7", 5.5]);
  });
  check("Point", Point.read, {
    time: time("time"),
    x: num("x"),
    y: num("y"),
    headingDeg: num("heading_deg"),
    speedMps: num("speed_mps"),
    cameras: words("cameras"),
    mode: word("mode"),
  });
  check("Path", Path.read, {
    visit: word("visit"),
    units: word("units"),
    points: parts("points", { time: "2026-12-03T05:00:00Z" }, Point.read),
  });
  check("Disagreement", Disagreement.read, { before: num("before"), after: num("after"), p90: num("p90") });
  check("AlignmentStream", AlignmentStream.read, {
    stream: word("stream"),
    role: word("role"),
    state: word("state"),
    method: word("method"),
    reason: word("reason"),
    clockOffsetS: num("clock_offset_s"),
    clockState: word("clock_state"),
    rangeScale: num("range_scale"),
    shiftM: ["shift_m", [0.5, -1.5]],
    rotationDeg: num("rotation_deg"),
    disagreement: part("disagreement_m", { before: 2.5 }, Disagreement.read),
    sharedObjects: whole("shared_objects"),
    sharedS: num("shared_s"),
  });
  check("AlignmentPair", AlignmentPair.read, {
    a: word("a"),
    b: word("b"),
    sharedObjects: whole("shared_objects"),
    sharedS: num("shared_s"),
    medianM: num("median_m"),
    p90M: num("p90_m"),
    state: word("state"),
  });
  check("Alignment", Alignment.read, {
    place: word("place"),
    state: word("state"),
    reference: word("reference"),
    units: word("units"),
    updated: time("updated"),
    text: word("text"),
    streams: parts("streams", { stream: "s" }, AlignmentStream.read),
    pairs: parts("pairs", { a: "s", b: "t" }, AlignmentPair.read),
  });
  check("FrameObject", FrameObject.read, {
    id: word("id"),
    object: word("object"),
    kind: word("kind"),
    type: word("type"),
    label: word("label"),
    box: ["box", [0, 0.25, 0.5, 1]],
    mode: word("mode"),
    score: num("score"),
    x: ["position", position, 11.5],
    y: ["position", position, -4.5],
    position: ["position", position, [11.5, -4.5]],
    headingDeg: num("heading_deg"),
    sizeM: ["size_m", [16.5, 2.5, 4]],
    action: word("action"),
    load: ["load", load],
  });
  check("Frame", Frame.read, {
    stream: word("stream"),
    g: whole("g"),
    run: whole("run"),
    time: time("time"),
    t: num("t"),
    objects: parts("objects", { id: "o" }, FrameObject.read),
    packet: ["raw", { l: 1 }],
  });
  check("CountBucket", CountBucket.read, {
    start: time("start"),
    end: time("end"),
    arrived: whole("arrived"),
    left: whole("left"),
    byType: ["by_type", { car: 2 }],
    byLoad: ["by_load", { empty: 1 }],
    longestS: num("longest_s"),
    meanS: num("mean_s"),
  });
  check("Counts", Counts.read, {
    place: word("place"),
    kind: word("kind"),
    start: time("from"),
    end: time("to"),
    bucket: word("bucket"),
    buckets: parts("buckets", { arrived: 1 }, CountBucket.read),
    total: part("total", { arrived: 2 }, CountBucket.read),
  });
  check("Root", Root.read, {
    api: word("api"),
    version: word("version"),
    unitId: ["unit", { id: "u", name: "Unit" }, "u"],
    unitName: ["unit", { id: "u", name: "Unit" }, "Unit"],
    boot: word("boot"),
    time: time("time"),
    model: part("model", { name: "om" }, ModelInfo.read),
    links: ["links", { self: "/api/v3" }],
    limits: ["limits", { page: 200 }],
  });
  check("Health", Health.read, {
    status: word("status"),
    boot: word("boot"),
    time: time("time"),
    uptimeS: num("uptime_s"),
  });
  check("Page", (page) => Page.read(page, Stream.read), {
    items: parts("items", { id: "s" }, Stream.read),
    next: word("next"),
    start: time("from"),
    end: time("to"),
  });
  check("RecordingHeader", RecordingHeader.read, {
    schema: word("schema"),
    unitId: ["unit", { id: "u", name: "Unit" }, "u"],
    unitName: ["unit", { id: "u", name: "Unit" }, "Unit"],
    boot: word("boot"),
    time: time("time"),
    place: word("place"),
    start: time("from"),
    end: time("to"),
    kinds: words("kinds"),
    places: parts("places", { id: "p" }, Place.read),
    streams: parts("streams", { id: "s" }, Stream.read),
    alignments: parts("alignments", { place: "p", state: "single" }, Alignment.read),
    recordedFrom: word("recorded_from"),
    notes: word("notes"),
  });
});

describe("messages", () => {
  const read =
    (kind: string) =>
    (data: unknown): unknown =>
      readMessage(kind, data);
  /** The fields that only this kind of message has. */
  type Own<M> = Omit<Fields<M>, "kind" | "id" | "time" | "data">;
  const own = <M>(what: string, kind: string, fields: Own<M>): void =>
    check(what, read(kind) as (data: unknown) => M, fields as Fields<M>);
  own<HelloMessage>("HelloMessage", "hello", { boot: word("boot"), newestId: whole("id"), unitTime: time("time") });
  own<GapMessage>("GapMessage", "gap", { missed: whole("missed") });
  own<ByeMessage>("ByeMessage", "bye", { reason: word("reason") });
  const visit = { id: "v", state: "open", start: "2026-12-03T05:00:00Z" };
  own<VisitMessage>("VisitMessage", "visit", { visit: part("visit", visit, Visit.read), change: word("change") });
});
