/**
 * The shapes of the unit's API (UNIT.md, section 8.3) as typed, read-only objects.
 *
 * Reading is lenient (SDK-DESIGN.md, 3.1): a field that is missing, null or of another type reads as null (or as an
 * empty list), and an object that lacks one of the few fields it cannot do without is a `decode` error. Every object
 * keeps the JSON it was read from in `raw`, unknown fields included; `toDict()` gives a copy of it.
 *
 * The API's `from` and `to` are `start` and `end` here. Times are `Date`s.
 *
 * @module
 */
import { copyJson, type JsonObject } from "./internal/json.js";
import { Reader, decodeError, readNum } from "./internal/reader.js";
import * as text from "./text.js";
import { NO_NAMES, type Names } from "./text.js";
import { secondsBetween } from "./times.js";

/** What every object of the API has. */
export abstract class Model {
  /** The JSON object as the unit sent it. */
  readonly raw: JsonObject;

  protected constructor(r: Reader) {
    this.raw = r.o;
  }

  /** A copy of the JSON object as the unit sent it. */
  toDict(): JsonObject {
    return copyJson(this.raw);
  }

  /** What `JSON.stringify` writes. */
  toJSON(): JsonObject {
    return this.toDict();
  }
}

// ---- small parts ----------------------------------------------------------------------------------------------------
/** The neural network that reads the pictures. */
export class ModelInfo extends Model {
  readonly name: string | null;
  readonly version: string | null;

  private constructor(r: Reader) {
    super(r);
    this.name = r.text("name");
    this.version = r.text("version");
  }

  static read(data: unknown): ModelInfo {
    return new ModelInfo(new Reader(data, "ModelInfo"));
  }
}

/** Where a stream's times come from. */
export class Clock extends Model {
  readonly source: string | null;
  /** False: the times are nominal (a recording whose true start time is not known). */
  readonly verified: boolean | null;

  private constructor(r: Reader) {
    super(r);
    this.source = r.text("source");
    this.verified = r.flag("verified");
  }

  static read(data: unknown): Clock {
    return new Clock(new Reader(data, "Clock"));
  }
}

/** How well a place's cameras are tied together, in short. */
export class AlignmentBrief extends Model {
  readonly state: string | null;
  readonly text: string | null;

  private constructor(r: Reader) {
    super(r);
    this.state = r.text("state");
    this.text = r.text("text");
  }

  static read(data: unknown): AlignmentBrief {
    return new AlignmentBrief(new Reader(data, "AlignmentBrief"));
  }
}

/** The load of one trailer of a rig of two (`Load.perTrailer`). */
export class TrailerLoad extends Model {
  /** `front` or `rear`. */
  readonly position: string;
  /** `loaded`, `empty`, `covered`, `hidden` (out of sight), or null (not established). */
  readonly state: string | null;
  /** How full, in percent: lowest and highest. */
  readonly band: readonly [low: number, high: number] | null;
  /** The unit's own words, such as `loaded, about 75-100 % full`. */
  readonly text: string | null;

  private constructor(r: Reader) {
    super(r);
    this.position = r.needText("position");
    this.state = r.text("state");
    this.band = r.pair("band");
    this.text = r.text("text");
  }

  static read(data: unknown): TrailerLoad {
    return new TrailerLoad(new Reader(data, "TrailerLoad"));
  }
}

/** What a vehicle carries in the bed, as seen. */
export class Load extends Model {
  /** `loaded`, `empty`, `covered` (under a sheet), `hidden` (out of sight), or null (not established). */
  readonly state: string | null;
  /** How full, in percent: lowest and highest. */
  readonly band: readonly [low: number, high: number] | null;
  /** How sure the unit is, 0 to 1. */
  readonly sure: number | null;
  readonly text: string | null;
  /** Of a rig of two trailers whose load is established: each trailer's load, front first; else empty. */
  readonly perTrailer: readonly TrailerLoad[];

  private constructor(r: Reader) {
    super(r);
    this.state = r.text("state");
    this.band = r.pair("band");
    this.sure = r.num("sure");
    this.text = r.text("text");
    this.perTrailer = r.many("per_trailer", TrailerLoad.read);
  }

  static read(data: unknown): Load {
    return new Load(new Reader(data, "Load"));
  }
}

/** What kind of cargo it is, and how many block trays when it is those. */
export class Cargo extends Model {
  readonly kind: string | null;
  readonly count: number | null;
  /** Whether the count is settled for the visit. */
  readonly fixed: boolean;
  readonly text: string | null;

  private constructor(r: Reader) {
    super(r);
    this.kind = r.text("kind");
    this.count = r.whole("count");
    this.fixed = r.flag("fixed") ?? false;
    this.text = r.text("text");
  }

  static read(data: unknown): Cargo {
    return new Cargo(new Reader(data, "Cargo"));
  }
}

// ---- streams and places ---------------------------------------------------------------------------------------------
/** One camera's view over time: a live camera, or a recording gathered earlier. */
export class Stream extends Model {
  readonly id: string;
  readonly name: string | null;
  readonly place: string | null;
  /** `camera` or `recording`. */
  readonly kind: string | null;
  /** `live`, `connecting`, `no_signal`, `offline`, `idle`, `replaying` or `stored`. */
  readonly state: string | null;
  readonly stateSince: Date | null;
  /** Frames a second, measured over the last 10 s. */
  readonly fps: number | null;
  readonly width: number | null;
  readonly height: number | null;
  /** The first data there is (the API's `from`). */
  readonly start: Date | null;
  /** The newest data there is (the API's `to`). */
  readonly end: Date | null;
  readonly durationS: number | null;
  readonly clock: Clock | null;
  /** Whether the camera's place in the yard was measured. */
  readonly calibrated: boolean | null;
  /** Whether there are pictures of it. */
  readonly picture: boolean;
  /** How many visits it saw. */
  readonly visits: number | null;
  /** The name of the neural network that reads its pictures. */
  readonly model: string | null;

  private constructor(r: Reader) {
    super(r);
    this.id = r.needText("id");
    this.name = r.text("name");
    this.place = r.text("place");
    this.kind = r.text("kind");
    this.state = r.text("state");
    this.stateSince = r.time("state_since");
    this.fps = r.num("fps");
    this.width = r.whole("width");
    this.height = r.whole("height");
    this.start = r.time("from");
    this.end = r.time("to");
    this.durationS = r.num("duration_s");
    this.clock = r.one("clock", Clock.read);
    this.calibrated = r.flag("calibrated");
    this.picture = r.flag("picture") ?? false;
    this.visits = r.whole("visits");
    this.model = modelName(r);
  }

  static read(data: unknown): Stream {
    return new Stream(new Reader(data, "Stream"));
  }

  /** One line of plain English. */
  describe(): string {
    return text.describeStream(this);
  }
}

/** A marked area of a place, such as the scale. */
export class Zone extends Model {
  readonly id: string;
  readonly name: string | null;
  readonly polygon: readonly (readonly [x: number, y: number])[];

  private constructor(r: Reader) {
    super(r);
    this.id = r.needText("id");
    this.name = r.text("name");
    this.polygon = r.points("polygon");
  }

  static read(data: unknown): Zone {
    return new Zone(new Reader(data, "Zone"));
  }
}

/** A marked line of a place, such as a barrier. */
export class Gate extends Model {
  readonly id: string;
  readonly name: string | null;
  readonly line: readonly (readonly [x: number, y: number])[];

  private constructor(r: Reader) {
    super(r);
    this.id = r.needText("id");
    this.name = r.text("name");
    this.line = r.points("line");
  }

  static read(data: unknown): Gate {
    return new Gate(new Reader(data, "Gate"));
  }
}

/** Where a camera stands and where it looks, in the place's coordinates. */
export class PlaceCamera extends Model {
  readonly stream: string;
  readonly x: number | null;
  readonly y: number | null;
  readonly height: number | null;
  readonly fovDeg: number | null;
  readonly looksDeg: number | null;

  private constructor(r: Reader) {
    super(r);
    this.stream = r.needText("stream");
    this.x = r.num("x");
    this.y = r.num("y");
    this.height = r.num("height");
    this.fovDeg = r.num("fov_deg");
    this.looksDeg = r.num("looks_deg");
  }

  static read(data: unknown): PlaceCamera {
    return new PlaceCamera(new Reader(data, "PlaceCamera"));
  }
}

/** One location of the yard, seen by one or more streams. */
export class Place extends Model {
  readonly id: string;
  readonly name: string | null;
  /** `m`, `relative`, or null. */
  readonly units: string | null;
  readonly streams: readonly string[];
  readonly live: boolean | null;
  readonly start: Date | null;
  readonly end: Date | null;
  readonly zones: readonly Zone[];
  readonly gates: readonly Gate[];
  readonly cameras: readonly PlaceCamera[];
  readonly alignment: AlignmentBrief | null;

  private constructor(r: Reader) {
    super(r);
    this.id = r.needText("id");
    this.name = r.text("name");
    this.units = r.text("units");
    this.streams = r.texts("streams");
    this.live = r.flag("live");
    this.start = r.time("from");
    this.end = r.time("to");
    this.zones = r.many("zones", Zone.read);
    this.gates = r.many("gates", Gate.read);
    this.cameras = r.many("cameras", PlaceCamera.read);
    this.alignment = r.one("alignment", AlignmentBrief.read);
  }

  static read(data: unknown): Place {
    return new Place(new Reader(data, "Place"));
  }

  /** One line of plain English. */
  describe(): string {
    return text.describePlace(this);
  }
}

// ---- now ------------------------------------------------------------------------------------------------------------
/** Left, top, right, bottom, as shares of the picture (0 to 1). */
export type Box = readonly [left: number, top: number, right: number, bottom: number];

/** A vehicle or a person at a place (the API's `Object`). */
export class YardObject extends Model {
  readonly id: string;
  readonly visit: string | null;
  /** `vehicle` or `person`. */
  readonly kind: string | null;
  readonly type: string | null;
  readonly label: string | null;
  readonly typeSure: number | null;
  readonly description: string | null;
  readonly x: number | null;
  /** Where it is, in the place's coordinates. Both as a pair: `position`. */
  readonly y: number | null;
  readonly headingDeg: number | null;
  /** Length, width, height. */
  readonly sizeM: readonly [length: number, width: number, height: number] | null;
  readonly speedMps: number | null;
  /** `moving`, `standing` or `unknown`. */
  readonly state: string | null;
  /** When its present state (moving, standing) began. */
  readonly since: Date | null;
  /** When it was last seen. */
  readonly seen: Date | null;
  /** The streams that see it now. */
  readonly cameras: readonly string[];
  /** Its track in every stream, by stream. */
  readonly tracks: Readonly<Record<string, string>>;
  /** Its box in every stream's picture, by stream. */
  readonly boxes: Readonly<Record<string, Box>>;
  readonly zones: readonly string[];
  readonly load: Load | null;
  readonly cargo: Cargo | null;

  private constructor(r: Reader) {
    super(r);
    const position = r.part("position");
    const tracks = r.part("tracks");
    const boxes = r.part("boxes");
    this.id = r.needText("id");
    this.visit = r.text("visit");
    this.kind = r.text("kind");
    this.type = r.text("type");
    this.label = r.text("label");
    this.typeSure = r.num("type_sure");
    this.description = r.text("description");
    this.x = position.num("x");
    this.y = position.num("y");
    this.headingDeg = r.num("heading_deg");
    this.sizeM = r.triple("size_m");
    this.speedMps = r.num("speed_mps");
    this.state = r.text("state");
    this.since = r.time("since");
    this.seen = r.time("seen");
    this.cameras = r.texts("cameras");
    this.tracks = byKey(tracks, (key) => tracks.text(key));
    this.boxes = byKey(boxes, (key) => boxes.box(key));
    this.zones = r.texts("zones");
    this.load = r.one("load", Load.read);
    this.cargo = r.one("cargo", Cargo.read);
  }

  static read(data: unknown): YardObject {
    return new YardObject(new Reader(data, "Object"));
  }

  /** Where it is, as a pair (x, y); null when that is not known. */
  get position(): readonly [x: number, y: number] | null {
    return pair(this.x, this.y);
  }
}

/** What is at a place at one time. */
export class Now extends Model {
  readonly place: string;
  /** Null: the place has no data yet. */
  readonly time: Date | null;
  /** False: what the history holds for that time. */
  readonly live: boolean;
  readonly ageS: number | null;
  readonly vehicles: number;
  readonly people: number;
  readonly objects: readonly YardObject[];
  readonly alignment: AlignmentBrief | null;
  readonly names: Names;

  private constructor(r: Reader, names: Names) {
    super(r);
    this.objects = r.many("objects", YardObject.read);
    this.place = r.needText("place");
    this.time = r.time("time");
    this.live = r.flag("live") ?? false;
    this.ageS = r.num("age_s");
    this.vehicles = r.whole("vehicles") ?? this.objects.filter((o) => o.kind === "vehicle").length;
    this.people = r.whole("people") ?? this.objects.filter((o) => o.kind === "person").length;
    this.alignment = r.one("alignment", AlignmentBrief.read);
    this.names = names;
  }

  static read(data: unknown, names: Names = NO_NAMES): Now {
    return new Now(new Reader(data, "Now"), names);
  }

  /** Plain English: a line for the place and one for everything there. */
  describe(): string {
    return text.describeNow(this, this.names);
  }
}

// ---- visits ---------------------------------------------------------------------------------------------------------
/** The colours of a vehicle. */
export class Colors extends Model {
  readonly cab: string | null;
  readonly body: string | null;

  private constructor(r: Reader) {
    super(r);
    this.cab = r.text("cab");
    this.body = r.text("body");
  }

  static read(data: unknown): Colors {
    return new Colors(new Reader(data, "Colors"));
  }
}

/** How something came or left: when, and whether that was seen. */
export class Sighting extends Model {
  readonly time: Date | null;
  /** Whether it was seen coming (or leaving) at an edge of a view. */
  readonly seen: boolean | null;
  readonly edge: string | null;
  readonly stream: string | null;
  readonly load: Load | null;

  private constructor(r: Reader) {
    super(r);
    this.time = r.time("time");
    this.seen = r.flag("seen");
    this.edge = r.text("edge");
    this.stream = r.text("stream");
    this.load = r.one("load", Load.read);
  }

  static read(data: unknown): Sighting {
    return new Sighting(new Reader(data, "Sighting"));
  }
}

/** A stretch of standing still. */
export class Stop extends Model {
  readonly start: Date;
  readonly end: Date | null;
  readonly durationS: number | null;
  readonly zone: string | null;

  private constructor(r: Reader) {
    super(r);
    this.start = r.needTime("start");
    this.end = r.time("end");
    this.durationS = duration(r, this.start, this.end);
    this.zone = r.text("zone");
  }

  static read(data: unknown): Stop {
    return new Stop(new Reader(data, "Stop"));
  }
}

/** A stretch inside a zone. */
export class ZoneStay extends Model {
  readonly zone: string;
  readonly start: Date;
  readonly end: Date | null;
  readonly durationS: number | null;
  /** Whether the whole vehicle was inside. */
  readonly whole: boolean | null;

  private constructor(r: Reader) {
    super(r);
    this.start = r.needTime("start");
    this.end = r.time("end");
    this.zone = r.needText("zone");
    this.durationS = duration(r, this.start, this.end);
    this.whole = r.flag("whole");
  }

  static read(data: unknown): ZoneStay {
    return new ZoneStay(new Reader(data, "ZoneStay"));
  }
}

/** A line that was crossed. */
export class GateCrossing extends Model {
  readonly time: Date;
  /** The place's gate; null: the line drawn in a camera's own picture. */
  readonly gate: string | null;
  /** `left_to_right` or `right_to_left`. */
  readonly direction: string | null;

  private constructor(r: Reader) {
    super(r);
    this.time = r.needTime("time");
    this.gate = r.text("gate");
    this.direction = r.text("direction");
  }

  static read(data: unknown): GateCrossing {
    return new GateCrossing(new Reader(data, "GateCrossing"));
  }
}

/** One camera's part in a visit. */
export class CameraView extends Model {
  readonly stream: string;
  readonly start: Date | null;
  readonly end: Date | null;
  readonly tracks: readonly string[];
  /** The share of the visit this camera saw, 0 to 1. */
  readonly share: number | null;

  private constructor(r: Reader) {
    super(r);
    this.stream = r.needText("stream");
    this.start = r.time("start");
    this.end = r.time("end");
    this.tracks = r.texts("tracks");
    this.share = r.num("share");
  }

  static read(data: unknown): CameraView {
    return new CameraView(new Reader(data, "CameraView"));
  }
}

/** Something about a visit that is not sure, or a note about it. */
export class Doubt extends Model {
  readonly code: string;
  readonly text: string | null;

  private constructor(r: Reader) {
    super(r);
    this.code = r.needText("code");
    this.text = r.text("text");
  }

  static read(data: unknown): Doubt {
    return new Doubt(new Reader(data, "Doubt"));
  }
}

/** What a person wears and does. `true` worn, `false` not worn, null not known. */
export class Person extends Model {
  readonly hiVis: boolean | null;
  readonly hardHat: boolean | null;
  readonly posture: string | null;

  private constructor(r: Reader) {
    super(r);
    this.hiVis = worn(r, "hi_vis");
    this.hardHat = worn(r, "hard_hat");
    this.posture = r.text("posture");
  }

  static read(data: unknown): Person {
    return new Person(new Reader(data, "Person"));
  }
}

/** One vehicle's or person's stay at a place, from first to last seen. */
export class Visit extends Model {
  readonly id: string;
  readonly place: string | null;
  /** `vehicle` or `person`. */
  readonly kind: string | null;
  /** `open`, `closed` or `merged` (it turned out to be part of `mergedInto`). */
  readonly state: string;
  readonly mergedInto: string | null;
  readonly start: Date;
  readonly end: Date | null;
  readonly durationS: number | null;
  readonly type: string | null;
  readonly label: string | null;
  readonly typeSure: number | null;
  readonly description: string | null;
  readonly colors: Colors | null;
  readonly trailers: number | null;
  readonly arrived: Sighting | null;
  readonly left: Sighting | null;
  readonly load: Load | null;
  /** What happened to the load here: `loaded_here`, `unloaded_here`, `none`, or null (not known). */
  readonly loadChange: string | null;
  readonly cargo: Cargo | null;
  readonly stops: readonly Stop[];
  readonly zones: readonly ZoneStay[];
  readonly gates: readonly GateCrossing[];
  readonly cameras: readonly CameraView[];
  readonly pathM: number | null;
  readonly topSpeedMps: number | null;
  /** Closed, and nothing in doubt (notes do not count). */
  readonly complete: boolean;
  /** What is not sure about it. (`one_camera`, `stitched`, `merged`, `pieces` and `camera_id_reused` count as notes.) */
  readonly doubts: readonly Doubt[];
  /** What else to know about it. */
  readonly notes: readonly Doubt[];
  /** Of a person. */
  readonly person: Person | null;
  /** `unit`, or `precomputed` (imported from a day analysed earlier). */
  readonly source: string | null;
  readonly model: string | null;
  readonly picture: boolean;
  /** Goes up with every change of the visit. */
  readonly rev: number | null;

  private constructor(r: Reader) {
    super(r);
    this.start = r.needTime("start");
    this.end = r.time("end");
    this.state = r.needText("state");
    this.id = r.needText("id");
    this.place = r.text("place");
    this.kind = r.text("kind");
    this.mergedInto = r.text("merged_into");
    this.durationS = duration(r, this.start, this.end);
    this.type = r.text("type");
    this.label = r.text("label");
    this.typeSure = r.num("type_sure");
    this.description = r.text("description");
    this.colors = r.one("colors", Colors.read);
    this.trailers = r.whole("trailers");
    this.arrived = r.one("arrived", Sighting.read);
    this.left = r.one("left", Sighting.read);
    this.load = r.one("load", Load.read);
    this.loadChange = r.text("load_change");
    this.cargo = r.one("cargo", Cargo.read);
    this.stops = r.many("stops", Stop.read);
    this.zones = r.many("zones", ZoneStay.read);
    this.gates = r.many("gates", GateCrossing.read);
    this.cameras = r.many("cameras", CameraView.read);
    this.pathM = r.num("path_m");
    this.topSpeedMps = r.num("top_speed_mps");
    this.doubts = r.many("doubts", Doubt.read);
    this.notes = r.many("notes", Doubt.read);
    this.complete = r.flag("complete") ?? (this.state === "closed" && this.doubts.every((d) => text.NOTES.has(d.code)));
    this.person = r.one("person", Person.read);
    this.source = r.text("source");
    this.model = modelName(r);
    this.picture = r.flag("picture") ?? false;
    this.rev = r.whole("rev");
  }

  static read(data: unknown): Visit {
    return new Visit(new Reader(data, "Visit"));
  }

  /** Plain English: a line for the visit, then what happened in it. */
  describe(names: Names = NO_NAMES): string {
    return text.describeVisit(this, names);
  }
}

/** Something that happened at a time. */
export class Event extends Model {
  readonly time: Date;
  /**
   * `arrived`, `left`, `moving`, `stopped`, `reversing`, `entered`, `exited`, `crossed`, `load`, `type`, `cargo`,
   * `stream_up`, `stream_down`, `aligned` or `alignment_weak`.
   */
  readonly kind: string;
  readonly id: string | null;
  readonly place: string | null;
  readonly visit: string | null;
  readonly object: string | null;
  readonly zone: string | null;
  readonly gate: string | null;
  readonly stream: string | null;
  /** The unit's own words. */
  readonly text: string | null;
  /** What belongs to the kind; the fields below are read from it. */
  readonly data: JsonObject;
  /** Of `arrived` and `left`: whether it was seen coming (or leaving) at an edge of a view. */
  readonly seen: boolean | null;
  /** Of `left` the stay, of `exited` the time in the zone, of `moving` the stop that ended. */
  readonly durationS: number | null;
  /** Of `crossed`. */
  readonly direction: string | null;
  /** Of `type`. */
  readonly type: string | null;
  /** Of `load`: the load that was made out. */
  readonly load: Load | null;
  /** Of `load`: `loaded_here` or `unloaded_here`. */
  readonly loadChange: string | null;
  /** Of `cargo`. */
  readonly cargo: Cargo | null;
  /** Of `aligned` and `alignment_weak`: the alignment's state. */
  readonly state: string | null;
  /** Of `stream_up` and `stream_down`: why, in words. */
  readonly reason: string | null;
  readonly names: Names;

  private constructor(r: Reader, names: Names) {
    super(r);
    const number = r.whole("id");
    const more = r.part("data");
    this.kind = r.needText("kind");
    this.time = r.needTime("time");
    this.id = number === null ? r.text("id") : String(number);
    this.place = r.text("place");
    this.visit = r.text("visit");
    this.object = r.text("object");
    this.zone = r.text("zone");
    this.gate = r.text("gate");
    this.stream = r.text("stream");
    this.text = r.text("text");
    this.data = more.o;
    this.seen = more.flag("seen");
    this.durationS = more.num(this.kind === "moving" ? "stopped_s" : "duration_s");
    this.direction = more.text("direction");
    this.type = more.text("type");
    this.load = more.one("load", Load.read);
    this.loadChange = more.text("load_change");
    this.cargo = more.one("cargo", Cargo.read);
    this.state = more.text("state");
    this.reason = more.text("reason");
    this.names = names;
  }

  static read(data: unknown, names: Names = NO_NAMES): Event {
    return new Event(new Reader(data, "Event"), names);
  }

  /** One line of plain English. */
  describe(): string {
    return text.describeEvent(this, this.names);
  }
}

/** Where a visit's object was at a time. */
export class Point extends Model {
  readonly time: Date;
  readonly x: number | null;
  readonly y: number | null;
  readonly headingDeg: number | null;
  readonly speedMps: number | null;
  readonly cameras: readonly string[];
  /** `observed`, or `held` (nobody saw it in that moment). */
  readonly mode: string | null;

  private constructor(r: Reader) {
    super(r);
    this.time = r.needTime("time");
    this.x = r.num("x");
    this.y = r.num("y");
    this.headingDeg = r.num("heading_deg");
    this.speedMps = r.num("speed_mps");
    this.cameras = r.texts("cameras");
    this.mode = r.text("mode");
  }

  static read(data: unknown): Point {
    return new Point(new Reader(data, "Point"));
  }
}

/** The way a visit's object took. */
export class Path extends Model {
  readonly visit: string;
  readonly units: string | null;
  readonly points: readonly Point[];

  private constructor(r: Reader) {
    super(r);
    this.visit = r.needText("visit");
    this.units = r.text("units");
    this.points = r.many("points", Point.read);
  }

  static read(data: unknown): Path {
    return new Path(new Reader(data, "Path"));
  }
}

// ---- alignment ------------------------------------------------------------------------------------------------------
/**
 * How far apart two cameras place the same objects: the middle value before and after the correction, and the distance
 * nine in ten stay under.
 */
export class Disagreement extends Model {
  readonly before: number | null;
  readonly after: number | null;
  readonly p90: number | null;

  private constructor(r: Reader) {
    super(r);
    this.before = r.num("before");
    this.after = r.num("after");
    this.p90 = r.num("p90");
  }

  static read(data: unknown): Disagreement {
    return new Disagreement(new Reader(data, "Disagreement"));
  }
}

/** How one stream is tied to the place. */
export class AlignmentStream extends Model {
  readonly stream: string;
  /** `reference` or `member`. */
  readonly role: string | null;
  readonly state: string | null;
  /** `calibrated`, `learned` or null. */
  readonly method: string | null;
  readonly reason: string | null;
  readonly clockOffsetS: number | null;
  /** `fixed`, `measured` or `not_identifiable`. */
  readonly clockState: string | null;
  readonly rangeScale: number | null;
  readonly shiftM: readonly [x: number, y: number] | null;
  readonly rotationDeg: number | null;
  /** The API's `disagreement_m`. */
  readonly disagreement: Disagreement | null;
  readonly sharedObjects: number | null;
  readonly sharedS: number | null;

  private constructor(r: Reader) {
    super(r);
    this.stream = r.needText("stream");
    this.role = r.text("role");
    this.state = r.text("state");
    this.method = r.text("method");
    this.reason = r.text("reason");
    this.clockOffsetS = r.num("clock_offset_s");
    this.clockState = r.text("clock_state");
    this.rangeScale = r.num("range_scale");
    this.shiftM = r.pair("shift_m");
    this.rotationDeg = r.num("rotation_deg");
    this.disagreement = r.one("disagreement_m", Disagreement.read);
    this.sharedObjects = r.whole("shared_objects");
    this.sharedS = r.num("shared_s");
  }

  static read(data: unknown): AlignmentStream {
    return new AlignmentStream(new Reader(data, "AlignmentStream"));
  }
}

/** How well two streams agree. */
export class AlignmentPair extends Model {
  readonly a: string;
  readonly b: string;
  readonly sharedObjects: number | null;
  readonly sharedS: number | null;
  readonly medianM: number | null;
  readonly p90M: number | null;
  readonly state: string | null;

  private constructor(r: Reader) {
    super(r);
    this.a = r.needText("a");
    this.b = r.needText("b");
    this.sharedObjects = r.whole("shared_objects");
    this.sharedS = r.num("shared_s");
    this.medianM = r.num("median_m");
    this.p90M = r.num("p90_m");
    this.state = r.text("state");
  }

  static read(data: unknown): AlignmentPair {
    return new AlignmentPair(new Reader(data, "AlignmentPair"));
  }
}

/** How a place's streams are tied together in time and space. */
export class Alignment extends Model {
  readonly place: string;
  /** `single`, `learning`, `aligned`, `weak`, `failed` or `off`. */
  readonly state: string;
  readonly reference: string | null;
  readonly units: string | null;
  readonly updated: Date | null;
  readonly text: string | null;
  readonly streams: readonly AlignmentStream[];
  readonly pairs: readonly AlignmentPair[];

  private constructor(r: Reader) {
    super(r);
    this.place = r.needText("place");
    this.state = r.needText("state");
    this.reference = r.text("reference");
    this.units = r.text("units");
    this.updated = r.time("updated");
    this.text = r.text("text");
    this.streams = r.many("streams", AlignmentStream.read);
    this.pairs = r.many("pairs", AlignmentPair.read);
  }

  static read(data: unknown): Alignment {
    return new Alignment(new Reader(data, "Alignment"));
  }

  /** Plain English: a line for the place and one for every camera tied to its reference. */
  describe(): string {
    return text.describeAlignment(this);
  }
}

// ---- frames ---------------------------------------------------------------------------------------------------------
/** One object as one stream sees it in one frame. */
export class FrameObject extends Model {
  readonly id: string;
  /** The id of the place's object it belongs to. */
  readonly object: string | null;
  readonly kind: string | null;
  readonly type: string | null;
  readonly label: string | null;
  readonly box: Box | null;
  readonly mode: string | null;
  readonly score: number | null;
  readonly x: number | null;
  readonly y: number | null;
  readonly headingDeg: number | null;
  readonly sizeM: readonly [length: number, width: number, height: number] | null;
  readonly action: string | null;
  /** What the model itself says about the load (not the `Load` of a visit). */
  readonly load: JsonObject | null;

  private constructor(r: Reader) {
    super(r);
    const position = r.part("position");
    this.id = r.needText("id");
    this.object = r.text("object");
    this.kind = r.text("kind");
    this.type = r.text("type");
    this.label = r.text("label");
    this.box = r.box("box");
    this.mode = r.text("mode");
    this.score = r.num("score");
    this.x = position.num("x");
    this.y = position.num("y");
    this.headingDeg = r.num("heading_deg");
    this.sizeM = r.triple("size_m");
    this.action = r.text("action");
    this.load = r.obj("load");
  }

  static read(data: unknown): FrameObject {
    return new FrameObject(new Reader(data, "FrameObject"));
  }

  /** Where it is, as a pair (x, y); null when that is not known. */
  get position(): readonly [x: number, y: number] | null {
    return pair(this.x, this.y);
  }
}

/** One interpreted picture of one stream. */
export class Frame extends Model {
  readonly stream: string;
  /** The frame's number. */
  readonly g: number;
  /** The stream's unbroken stretch it belongs to (0 when the unit does not say). */
  readonly run: number;
  readonly time: Date;
  /** Seconds from the stream's start. */
  readonly t: number | null;
  readonly objects: readonly FrameObject[];
  /** The model's raw packet (the API's `raw`), when it was asked for. */
  readonly packet: JsonObject | null;

  private constructor(r: Reader) {
    super(r);
    this.stream = r.needText("stream");
    this.g = r.needWhole("g");
    this.run = r.whole("run") ?? 0;
    this.time = r.needTime("time");
    this.t = r.num("t");
    this.objects = r.many("objects", FrameObject.read);
    this.packet = r.obj("raw");
  }

  static read(data: unknown): Frame {
    return new Frame(new Reader(data, "Frame"));
  }
}

// ---- counts ---------------------------------------------------------------------------------------------------------
/** What came and left in a stretch of time. */
export class CountBucket extends Model {
  readonly start: Date | null;
  readonly end: Date | null;
  readonly arrived: number;
  readonly left: number;
  readonly byType: Readonly<Record<string, number>>;
  readonly byLoad: Readonly<Record<string, number>>;
  readonly longestS: number | null;
  readonly meanS: number | null;

  private constructor(r: Reader) {
    super(r);
    const byType = r.part("by_type");
    const byLoad = r.part("by_load");
    this.start = r.time("start");
    this.end = r.time("end");
    this.arrived = r.whole("arrived") ?? 0;
    this.left = r.whole("left") ?? 0;
    this.byType = byKey(byType, (key) => byType.whole(key));
    this.byLoad = byKey(byLoad, (key) => byLoad.whole(key));
    this.longestS = r.num("longest_s");
    this.meanS = r.num("mean_s");
  }

  static read(data: unknown): CountBucket {
    return new CountBucket(new Reader(data, "CountBucket"));
  }
}

/** How many came and left, in all and by the hour or day. */
export class Counts extends Model {
  readonly place: string | null;
  readonly kind: string | null;
  readonly start: Date | null;
  readonly end: Date | null;
  readonly bucket: string | null;
  readonly buckets: readonly CountBucket[];
  readonly total: CountBucket;

  private constructor(r: Reader) {
    super(r);
    this.place = r.text("place");
    this.kind = r.text("kind");
    this.start = r.time("from");
    this.end = r.time("to");
    this.bucket = r.text("bucket");
    this.buckets = r.many("buckets", CountBucket.read);
    this.total = CountBucket.read(r.part("total").o);
  }

  static read(data: unknown): Counts {
    return new Counts(new Reader(data, "Counts"));
  }

  /** Plain English: a line with the totals, the types and loads, and a line for every busy bucket. */
  describe(): string {
    return text.describeCounts(this);
  }
}

// ---- the unit itself ------------------------------------------------------------------------------------------------
/** What the unit is. */
export class Root extends Model {
  readonly api: string | null;
  readonly version: string | null;
  readonly unitId: string | null;
  readonly unitName: string | null;
  /** Changes whenever the unit starts. */
  readonly boot: string | null;
  readonly time: Date | null;
  readonly model: ModelInfo | null;
  readonly links: JsonObject;
  readonly limits: JsonObject;

  private constructor(r: Reader) {
    super(r);
    const unit = r.part("unit");
    this.api = r.text("api");
    this.version = r.text("version");
    this.unitId = unit.text("id");
    this.unitName = unit.text("name");
    this.boot = r.text("boot");
    this.time = r.time("time");
    this.model = r.one("model", ModelInfo.read);
    this.links = r.part("links").o;
    this.limits = r.part("limits").o;
  }

  static read(data: unknown): Root {
    return new Root(new Reader(data, "Root"));
  }

  /** One line of plain English. */
  describe(): string {
    return text.describeRoot(this);
  }
}

/** Whether the unit works. The rest of what it says about itself is in `raw`. */
export class Health extends Model {
  /** `ok`, `starting`, or what is wrong, in a word. */
  readonly status: string | null;
  readonly boot: string | null;
  readonly time: Date | null;
  readonly uptimeS: number | null;

  private constructor(r: Reader) {
    super(r);
    this.status = r.text("status");
    this.boot = r.text("boot");
    this.time = r.time("time");
    this.uptimeS = r.num("uptime_s");
  }

  static read(data: unknown): Health {
    return new Health(new Reader(data, "Health"));
  }
}

/** One line of the unit's metrics. */
export interface Metric {
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

// ---- pages ----------------------------------------------------------------------------------------------------------
/** One page of a list. */
export class Page<T> extends Model {
  readonly items: readonly T[];
  /** The cursor of the next page; null on the last one. */
  readonly next: string | null;
  readonly start: Date | null;
  readonly end: Date | null;

  private constructor(r: Reader, read: (data: unknown) => T) {
    super(r);
    if (!Array.isArray(r.o.items)) throw decodeError("Page: no list 'items'");
    this.items = r.many("items", read);
    this.next = r.text("next");
    this.start = r.time("from");
    this.end = r.time("to");
  }

  /** A page whose items `read` reads; those that do not decode are left out. */
  static read<T>(data: unknown, read: (data: unknown) => T): Page<T> {
    return new Page(new Reader(data, "Page"), read);
  }
}

function pair(x: number | null, y: number | null): readonly [x: number, y: number] | null {
  return x === null || y === null ? null : [x, y];
}

/** `duration_s`, else the time from start to end; never below 0. */
function duration(r: Reader, start: Date, end: Date | null): number | null {
  const sent = r.num("duration_s") ?? (end === null ? null : secondsBetween(start, end));
  return sent === null ? null : Math.max(0, sent);
}

/** The model's name: a string, or an object's `name`. */
function modelName(r: Reader): string | null {
  const info = r.one("model", ModelInfo.read);
  return info === null ? r.text("model") : info.name;
}

/** Worn or not: a boolean, or a likelihood (0.5 and more is worn). */
function worn(r: Reader, key: string): boolean | null {
  const sure = readNum(r.o[key]);
  return sure === null ? r.flag(key) : sure >= 0.5;
}

/** What the fields of an object read as, without those that have no value. */
function byKey<T>(r: Reader, read: (key: string) => T | null): Record<string, T> {
  const out: [string, T][] = [];
  for (const key of Object.keys(r.o)) {
    const value = read(key);
    if (value !== null) out.push([key, value]);
  }
  return Object.fromEntries(out);
}
