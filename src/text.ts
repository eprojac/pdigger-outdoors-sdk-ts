/**
 * Every sentence the SDK writes (SDK-DESIGN.md, sections 5 and 6): the same in every pDigger Outdoors SDK, byte for
 * byte.
 *
 * Every function is pure. Numbers never go through JavaScript's own formatting, which rounds ties differently from other
 * languages: they are rounded with `floor(x * 10^d + 0.5)` in doubles, and the decimal point is put into the whole
 * number.
 *
 * @module
 */
import { compareText } from "./internal/strings.js";
import type {
  Alignment,
  AlignmentStream,
  Cargo,
  CountBucket,
  Counts,
  Doubt,
  Event,
  GateCrossing,
  Load,
  Now,
  Place,
  Root,
  Stop,
  Stream,
  TrailerLoad,
  Visit,
  YardObject,
  ZoneStay,
} from "./models.js";
import type { Summary } from "./report.js";
import { iso, secondsBetween } from "./times.js";

/** Numbers by a word. */
export type Tallies = Readonly<Record<string, number>>;

/** A type's word, for one and for several. */
export const NOUNS: ReadonlyMap<string, readonly [one: string, several: string]> = new Map([
  ["semi_trailer", ["semi-trailer", "semi-trailers"]],
  ["straight_truck", ["straight truck", "straight trucks"]],
  ["pickup", ["pickup truck", "pickup trucks"]],
  ["car", ["car", "cars"]],
  ["utv", ["UTV", "UTVs"]],
  ["skid_steer", ["skid-steer", "skid-steers"]],
  ["wheel_loader", ["wheel loader", "wheel loaders"]],
  ["tractor", ["tractor", "tractors"]],
  ["forklift", ["forklift", "forklifts"]],
  ["other_machinery", ["machine", "machines"]],
  ["freight_rail_wagon", ["rail wagon", "rail wagons"]],
  ["locomotive", ["locomotive", "locomotives"]],
  ["human", ["person", "people"]],
]);

/** What a doubt means (the unit sends the same words; these are for a unit that sends only the code). */
export const DOUBT_TEXT: ReadonlyMap<string, string> = new Map([
  ["first_seen_inside", "it was already inside when it was first seen"],
  ["still_here", "it has not left yet"],
  ["lost_inside", "it was last seen inside, not at an edge of the view"],
  ["stream_ended", "the stream ended while it was there"],
  ["type_not_sure", "its type is not sure"],
  ["load_not_sure", "its load could not be read"],
  ["gap", "it was out of sight for over 10 s"],
  ["mixed", "the observed positions leave the object's identity uncertain"],
  ["split", "it and another one were told as one for a while"],
  ["same_spot", "another visit was in the same spot at the same time: the two may be one"],
  ["stitched", "two stretches were joined by place and look"],
  ["one_camera", "only one camera saw it where two should"],
  ["alignment", "a camera that saw it did not fit the others"],
  ["merged", "two objects turned out to be one"],
  ["pieces", "near the camera it was boxed in pieces, and the pieces were joined to it"],
  ["camera_id_reused", "a camera reused its track ID and the interpreter separated the two vehicle tracks"],
]);
/** The doubts that are only notes: a visit can have them and be complete. */
export const NOTES: ReadonlySet<string> = new Set(["one_camera", "stitched", "merged", "pieces", "camera_id_reused"]);

/** How a place's cameras fit together. */
export const ALIGNMENT_WORDS: ReadonlyMap<string, string> = new Map([
  ["single", "one camera, nothing to align"],
  ["learning", "still learning how they fit together"],
  ["aligned", "aligned"],
  ["weak", "only roughly aligned"],
  ["failed", "not aligned"],
  ["off", "not being aligned"],
]);
/** Why a camera is not aligned. */
export const REASON_WORDS: ReadonlyMap<string, string> = new Map([
  ["no_evidence", "nothing seen by it and another camera yet"],
  ["few_objects", "too few objects seen by it and another camera so far"],
  ["no_fit", "no position fits enough of the objects it and another camera saw so far"],
  ["one_line", "all that two cameras see goes along one line"],
  ["ambiguous", "more than one position fits so far"],
  ["to_confirm", "one position fits, more objects must confirm it"],
  ["not_met", "one position fits, but the others do not see what it sees"],
  ["disagree", "it does not agree with the others"],
  ["not_held", "the position learned for it does not hold"],
]);
const MEMBER_WORDS: ReadonlyMap<string, string> = new Map([
  ["weak", "roughly aligned"],
  ["learning", "still learning"],
]);
const STREAM_WORDS: ReadonlyMap<string, string> = new Map([
  ["no_signal", "no signal"],
  ["replaying", "being replayed"],
]);
/** What happened to a load. */
export const CHANGE_WORDS: ReadonlyMap<string, string> = new Map([
  ["loaded_here", "loaded here"],
  ["unloaded_here", "unloaded here"],
  ["none", "no change"],
]);
/** The types whose load one wants to know. */
const CARGO_BODY: ReadonlySet<string | null> = new Set(["semi_trailer", "straight_truck", "freight_rail_wagon"]);
/** What a vehicle carries. */
export const CARGO_WORDS: ReadonlyMap<string, string> = new Map([
  ["block_trays", "block trays"],
  ["bulk", "bulk load"],
  ["empty_bed", "empty bed"],
  ["covered", "covered load"],
  ["closed_body", "closed body"],
  ["other_cargo", "other cargo"],
]);
/** The states of an alignment that are worth a line below what is at a place. */
const NOT_ALIGNED: ReadonlySet<string> = new Set(["learning", "weak", "failed", "off"]);
/** The keys of `by_type` and `by_load` that stand for "not known". */
const NOT_KNOWN_KEYS: ReadonlySet<string> = new Set(["", "null", "none", "None", "unknown"]);
/** How many stops, passes and crossings of one visit are listed. */
const SHOWN = 3;
/** A live picture of a place that is older than this says so (seconds). */
const OLD_S = 10;

// ---- names ----------------------------------------------------------------------------------------------------------
type Called = ReadonlyMap<string, ReadonlyMap<string, string>>;

/**
 * What zones and gates are called, and which streams' clocks are not verified: the API's visits carry ids only.
 */
export class Names {
  private constructor(
    private readonly zones: Called,
    private readonly gates: Called,
    /** The streams whose times are nominal. */
    readonly unverified: ReadonlySet<string>,
  ) {}

  /** The names in these places and streams. */
  static of(places: Iterable<Place>, streams: Iterable<Stream>): Names {
    const zones = new Map<string, Map<string, string>>();
    const gates = new Map<string, Map<string, string>>();
    for (const place of places) {
      add(zones, place.id, place.zones);
      add(gates, place.id, place.gates);
    }
    const unverified = new Set<string>();
    for (const s of streams) if (s.clock?.verified === false) unverified.add(s.id);
    return new Names(zones, gates, unverified);
  }

  /** A zone's name, or its id. */
  zone(place: string | null, zone: string): string {
    return nameOf(this.zones, place, zone);
  }

  /** A gate's name, or its id. */
  gate(place: string | null, gate: string): string {
    return nameOf(this.gates, place, gate);
  }
}

function nameOf(called: Called, place: string | null, id: string): string {
  return (place === null ? undefined : called.get(place)?.get(id)) ?? id;
}

function add(
  called: Map<string, Map<string, string>>,
  place: string,
  parts: readonly { id: string; name: string | null }[],
): void {
  for (const part of parts) {
    if (!part.name) continue;
    const known = called.get(place) ?? new Map<string, string>();
    called.set(place, known.set(part.id, part.name));
  }
}

/** No names at all: ids stand for themselves. */
export const NO_NAMES: Names = Names.of([], []);

// ---- numbers, words, times ------------------------------------------------------------------------------------------
/** `x` with `d` decimals: `floor(|x| * 10^d + 0.5)` with the point put in, and a minus sign when the result is not zero. */
export function fmt(x: number, d: number): string {
  const n = Math.floor(Math.abs(x) * 10 ** d + 0.5);
  const digits = String(n).padStart(d + 1, "0");
  const said = d === 0 ? digits : `${digits.slice(0, -d)}.${digits.slice(-d)}`;
  return x < 0 && n !== 0 ? `-${said}` : said;
}

/** `x` as a whole number. */
export function whole(x: number): string {
  return fmt(x, 0);
}

/** A share of 1 as `81 %`. */
export function percent(share: number): string {
  return `${whole(share * 100)} %`;
}

/** Rounded to a thousandth, halves up. */
export function round3(x: number): number {
  return Math.floor(x * 1000 + 0.5) / 1000;
}

/** A code as words: `not_identifiable` is `not identifiable`. */
export function words(code: string): string {
  return code.replaceAll("_", " ");
}

/** `1 vehicle`, `0 vehicles`, `2 vehicles`. */
export function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** `a`, `a and b`, `a, b and c`. */
export function joinAnd(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.slice(-1).join("")}`;
}

const DURATIONS = [
  [86_400, "d", 3600, "h"],
  [3600, "h", 60, "min"],
  [60, "min", 1, "s"],
] as const;

/**
 * `42 s`, `2 min 42 s`, `2 min`, `1 h 5 min`, `2 d 3 h`: whole seconds (halves up), then the largest two units (what is
 * left over is cut off).
 */
export function duration(seconds: number): string {
  const n = Math.floor(Math.max(0, seconds) + 0.5);
  for (const [size, big, part, small] of DURATIONS) {
    if (n < size) continue;
    const rest = Math.floor((n % size) / part);
    return `${Math.floor(n / size)} ${big}${rest ? ` ${rest} ${small}` : ""}`;
  }
  return `${n} s`;
}

/** `2026-12-03 05:31:20Z` (the milliseconds are cut off). */
export function dayTime(t: Date): string {
  const s = iso(t);
  return `${s.slice(0, 10)} ${s.slice(11, 19)}Z`;
}

/** `05:34:02Z` on the same UTC day as `beside`, else `2026-12-04 00:02:02Z`. */
export function clock(t: Date, beside: Date): string {
  const s = dayTime(t);
  return s.slice(0, 10) === dayTime(beside).slice(0, 10) ? s.slice(11) : s;
}

/** `2026-12-03 05:31:20Z to 05:34:02Z`. */
export function span(start: Date, end: Date): string {
  return `${dayTime(start)} to ${clock(end, start)}`;
}

/** The word for a type; without one, for the kind. */
export function noun(type: string | null, kind: string | null): string {
  if (type) return NOUNS.get(type)?.[0] ?? words(type);
  return kind ? words(kind) : "object";
}

/** The word for several of a type. */
export function plural(type: string): string {
  return NOUNS.get(type)?.[1] ?? `${words(type)}s`;
}

/** `vehicles`, `people`, or both. */
export function kindWords(kind: string | null): string {
  if (kind === null) return "vehicles and people";
  return kind === "person" ? "people" : `${words(kind)}s`;
}

/** `a pickup`, `an excavator`. */
function a(word: string): string {
  return /^[aeio]/i.test(word) ? `an ${word}` : `a ${word}`;
}

function named(id: string, name: string | null): string {
  return name && name !== id ? `${id} (${name})` : id;
}

/** The words for a code, else the code as words. */
function lookUp(known: ReadonlyMap<string, string>, code: string): string {
  return known.get(code) ?? words(code);
}

// ---- loads and cargo ------------------------------------------------------------------------------------------------
/** `50-75 % full`, `loaded`, `empty`, `covered`, `not visible`; null when it is not known. */
export function loadWords(load: Load | TrailerLoad | null): string | null {
  if (load === null || !load.state) return null;
  if (load.state === "loaded" && load.band !== null) {
    const [low, high] = [whole(load.band[0]), whole(load.band[1])];
    return low === high ? `${high} % full` : `${low}-${high} % full`;
  }
  return load.state === "hidden" ? "not visible" : words(load.state);
}

/**
 * Each trailer's load, such as `front trailer 50-75 % full; rear trailer not visible`, when a rig's trailers are not
 * loaded alike or one of them cannot be seen (`perTrailer`); null otherwise.
 */
export function trailerWords(load: Load | null): string | null {
  const rows = load?.perTrailer ?? [];
  const said = rows.map((t) => loadWords(t));
  if (rows.length < 2 || (new Set(said).size === 1 && !rows.some((t) => t.state === "hidden"))) return null;
  return rows.map((t, i) => `${t.position} trailer ${said[i] ?? "not known"}`).join("; ");
}

/** `14 block trays`, `about 14 block trays`, `bulk load`; null when there is nothing to say. */
export function cargoWords(cargo: Cargo | null): string | null {
  if (cargo === null || !cargo.kind || cargo.kind === "no_cargo_area") return null;
  const what = lookUp(CARGO_WORDS, cargo.kind);
  if (cargo.kind !== "block_trays") return cargo.count === null ? what : `${what}, ${cargo.count}`;
  if (cargo.count === null) return `${what}, number not known`;
  return (cargo.fixed ? "" : "about ") + count(cargo.count, "block tray", "block trays");
}

/** `81 % sure`, or nothing. */
function sureWords(sure: number | null): string[] {
  return sure === null ? [] : [`${percent(sure)} sure`];
}

function inBrackets(notes: readonly string[]): string {
  return notes.length ? ` (${notes.join(", ")})` : "";
}

/** What a visit's loads say. */
export interface LoadFacts {
  /** The load when it came, in words. */
  readonly came: string | null;
  /** The load when it left. */
  readonly left: string | null;
  /** The load of the visit as a whole. */
  readonly atAll: string | null;
  /** How sure: of the less sure of both readings, else of the only one. */
  readonly sure: number | null;
  /** The report's line about it. */
  readonly line: string | null;
}

/** Whether it makes sense to ask for a visit's load: it has one, or it is a vehicle made to carry one. */
export function hasLoad(v: Visit): boolean {
  return v.load !== null || (v.kind === "vehicle" && CARGO_BODY.has(v.type));
}

/** The state of a visit's load, or this word when it is not known. */
export function loadState(v: Visit, unknown: string): string {
  return v.load?.state || unknown;
}

/** What a visit's loads say, and the line about them (null for a visit without any). */
export function loadFacts(v: Visit): LoadFacts {
  const [came, left, atAll] = [v.arrived?.load ?? null, v.left?.load ?? null, v.load];
  const facts = { came: loadWords(came), left: loadWords(left), atAll: loadWords(atAll) };
  if (atAll === null && facts.came === null && facts.left === null) return { ...facts, sure: null, line: null };
  const [said, sure, more] = loadSaid(v, facts, [sureOf(came), sureOf(left), sureOf(atAll)]);
  const notes = v.loadChange ? [lookUp(CHANGE_WORDS, v.loadChange)] : more;
  return { ...facts, sure, line: `load: ${said}${inBrackets([...notes, ...sureWords(sure)])}` };
}

function sureOf(load: Load | null): number | null {
  return load === null ? null : load.sure;
}

/** What the line says, how sure it is, and its notes when no change of the load is known. */
function loadSaid(
  v: Visit,
  { came, left, atAll }: Pick<LoadFacts, "came" | "left" | "atAll">,
  [sureCame, sureLeft, sureAtAll]: readonly [number | null, number | null, number | null],
): [said: string, sure: number | null, notes: string[]] {
  if (came !== null && left !== null) {
    const said = came === left && v.loadChange === "none" ? came : `${came} when it came, ${left} when it left`;
    const sure = sureCame !== null && sureLeft !== null ? Math.min(sureCame, sureLeft) : null;
    return [said, sure, ["change not known"]];
  }
  if (came !== null) {
    return [`${came} when it came${v.state === "open" ? "" : ", not known when it left"}`, sureCame, []];
  }
  if (left !== null) return [`not known when it came, ${left} when it left`, sureLeft, []];
  return atAll === null ? ["not known", null, []] : [atAll, sureAtAll, []];
}

// ---- visits ---------------------------------------------------------------------------------------------------------
/** The first line of a visit's report. */
export function visitLine(v: Visit): string {
  const end = v.state === "open" ? null : v.end;
  const when = end === null ? `since ${dayTime(v.start)}` : span(v.start, end);
  const stay = v.durationS === null ? "" : ` (${duration(v.durationS)}${end === null ? " so far" : ""})`;
  return `${noun(v.type, v.kind)} ${v.id}, ${when}${stay}, ${status(v)}`;
}

function status(v: Visit): string {
  if (v.state === "closed") return v.complete ? "complete" : "not complete";
  if (v.state === "merged") return `part of ${v.mergedInto || "another visit"}`;
  return v.state === "open" ? "still here" : words(v.state);
}

function looks(v: Visit): string[] {
  const parts: string[] = [];
  if (v.colors?.cab) parts.push(`${words(v.colors.cab)} cab`);
  if (v.colors?.body) parts.push(`${words(v.colors.body)} body`);
  if (v.trailers !== null) parts.push(v.trailers ? count(v.trailers, "trailer", "trailers") : "no trailer");
  if (v.person !== null) {
    const { hiVis, hardHat, posture } = v.person;
    if (hiVis !== null) parts.push(hiVis ? "hi-vis vest" : "no hi-vis vest");
    if (hardHat !== null) parts.push(hardHat ? "hard hat" : "no hard hat");
    if (posture) parts.push(words(posture));
  }
  return parts.length ? [`looks: ${parts.join(", ")}`] : [];
}

/** Later than any time, in milliseconds. */
const WITHOUT_END = 1e15;

/** How long a stay and a stop overlap, in milliseconds; below 0 when they do not. One without an end goes on. */
function overlapMs(stay: ZoneStay, stop: Stop): number {
  const start = Math.max(stay.start.getTime(), stop.start.getTime());
  return Math.min(stay.end?.getTime() ?? WITHOUT_END, stop.end?.getTime() ?? WITHOUT_END) - start;
}

/**
 * Whether the whole vehicle stood inside the stop's zone, as the stay in that zone says that overlaps the stop the
 * longest (the first of equal ones).
 */
export function wholeVehicle(v: Visit, stop: Stop): boolean | null {
  let best: boolean | null = null;
  let longest = -1;
  for (const stay of v.zones) {
    const overlap = stay.zone === stop.zone ? overlapMs(stay, stop) : -1;
    if (overlap > longest) [best, longest] = [stay.whole, overlap];
  }
  return best;
}

/** The stays in a zone in which the visit did not stop meanwhile. */
export function passes(v: Visit): ZoneStay[] {
  return v.zones.filter((z) => !v.stops.some((s) => s.zone === z.zone && overlapMs(z, s) >= 0));
}

/** The longest three (the earlier of equal ones) in their order, and the seconds of all the others. */
function longestOf<T extends Stop | ZoneStay>(items: readonly T[]): [shown: T[], rest: number] {
  const order = [...items.keys()].sort((i, j) => seconds(items[j]) - seconds(items[i]) || i - j);
  const shown = new Set(order.slice(0, SHOWN));
  let rest = 0;
  items.forEach((item, i) => {
    if (!shown.has(i)) rest += seconds(item);
  });
  return [items.filter((_, i) => shown.has(i)), rest];
}

function seconds(item: Stop | ZoneStay | undefined): number {
  return item?.durationS ?? 0;
}

function stopLine(v: Visit, s: Stop, names: Names): string {
  const line = s.end === null ? `standing since ${clock(s.start, v.start)}` : `stopped ${duration(seconds(s))}`;
  if (!s.zone) return line;
  const inside = v.kind === "person" ? null : wholeVehicle(v, s);
  const part = inside === null ? "" : inside ? ", whole vehicle on it" : ", not the whole vehicle on it";
  return `${line} on ${names.zone(v.place, s.zone)}${part}`;
}

function passLine(v: Visit, z: ZoneStay, names: Names): string {
  const howLong = z.end === null ? `since ${clock(z.start, v.start)}` : `for ${duration(seconds(z))}`;
  return `on ${names.zone(v.place, z.zone)} ${howLong}, no stop there`;
}

function gateLine(v: Visit, g: GateCrossing, names: Names): string {
  const what = g.gate ? names.gate(v.place, g.gate) : "a camera's line";
  return `crossed ${what} at ${clock(g.time, v.start)}${inBrackets(g.direction ? [words(g.direction)] : [])}`;
}

/** Why a visit is not complete, and its notes. That an open one has not left yet goes without saying. */
export function visitDoubts(v: Visit): [why: Doubt[], notes: Doubt[]] {
  const said = v.doubts.filter((d) => v.state !== "open" || d.code !== "still_here");
  let why = v.complete ? [] : said.filter((d) => !NOTES.has(d.code));
  if (why.length === 0 && !v.complete && v.state !== "open") why = said;
  const codes = new Set(said.map((d) => d.code));
  return [why, [...said.filter((d) => !why.includes(d)), ...v.notes.filter((d) => !codes.has(d.code))]];
}

/** What these doubts say. */
export function doubtWords(doubts: readonly Doubt[]): string[] {
  return doubts.map((d) => d.text || lookUp(DOUBT_TEXT, d.code));
}

/** The streams that saw the visit, each once, in the order sent. */
export function visitCameras(v: Visit): string[] {
  return [...new Set(v.cameras.map((c) => c.stream))];
}

/** `and 2 more stops, 40 s in all`, when there are more than are listed. */
function moreLine(n: number, one: string, many: string, rest: number): string[] {
  return n > SHOWN ? [`and ${count(n - SHOWN, one, many)}, ${duration(rest)} in all`] : [];
}

/** The report of a visit: a line for the visit, then one for each thing to know about it, indented two spaces. */
export function describeVisit(v: Visit, names: Names = NO_NAMES): string {
  const lines = looks(v);
  const load = loadFacts(v).line;
  if (load !== null) lines.push(load);
  const byTrailer = trailerWords(v.load);
  if (byTrailer !== null) lines.push(`load by trailer: ${byTrailer}`);
  const cargo = cargoWords(v.cargo);
  if (cargo !== null) lines.push(`cargo: ${cargo}`);
  const [stops, moreStops] = longestOf(v.stops);
  lines.push(...stops.map((s) => stopLine(v, s, names)));
  lines.push(...moreLine(v.stops.length, "more stop", "more stops", moreStops));
  const through = passes(v);
  const [shown, morePasses] = longestOf(through);
  lines.push(...shown.map((z) => passLine(v, z, names)));
  lines.push(...moreLine(through.length, "more pass", "more passes", morePasses));
  lines.push(...v.gates.slice(0, SHOWN).map((g) => gateLine(v, g, names)));
  if (v.gates.length > SHOWN) lines.push(`and ${count(v.gates.length - SHOWN, "more crossing", "more crossings")}`);
  const cameras = visitCameras(v);
  if (cameras.length) lines.push(`seen by ${count(cameras.length, "camera", "cameras")}: ${cameras.join(", ")}`);
  if (v.state !== "merged") {
    const [why, notes] = visitDoubts(v);
    const head = v.state === "open" ? "so far in doubt" : "not complete because";
    if (why.length) lines.push(`${head}: ${doubtWords(why).join("; ")}`);
    if (notes.length) lines.push(`note: ${doubtWords(notes).join("; ")}`);
  }
  const nominal = cameras.filter((c) => names.unverified.has(c));
  if (nominal.length === 1) lines.push(`times are nominal: the clock of ${nominal.join("")} is not verified`);
  if (nominal.length > 1) lines.push(`times are nominal: the clocks of ${joinAnd(nominal)} are not verified`);
  return [visitLine(v), ...lines.map((line) => `  ${line}`)].join("\n");
}

// ---- events ---------------------------------------------------------------------------------------------------------
/** What happened, without its time. */
export function eventSentence(e: Event, names: Names = NO_NAMES): string {
  const who = e.visit || e.object || e.stream || e.place || "something";
  const zone = e.zone ? names.zone(e.place, e.zone) : "";
  const after = e.durationS === null ? "" : ` after ${duration(e.durationS)}`;
  switch (e.kind) {
    case "arrived":
      return e.seen === false ? `${who} first seen, already inside` : `${who} arrived`;
    case "left":
      return `${who} ${e.seen === false ? "lost from view" : "left"}${after}`;
    case "moving":
      return `${who} moved off${zone ? ` from ${zone}` : ""}${after}`;
    case "stopped":
      return `${who} stopped${zone ? ` on ${zone}` : ""}`;
    case "reversing":
      return `${who} is reversing`;
    case "entered":
      if (zone) return `${who} entered ${zone}`;
      break;
    case "exited":
      if (zone) return `${who} left ${zone}${after}`;
      break;
    case "crossed":
      if (e.gate || e.stream) {
        const what = e.gate ? names.gate(e.place, e.gate) : `the line of ${e.stream}`;
        return `${who} crossed ${what}${inBrackets(e.direction ? [words(e.direction)] : [])}`;
      }
      break;
    case "load": {
      if (e.loadChange === "loaded_here" || e.loadChange === "unloaded_here")
        return `${who} was ${words(e.loadChange)}`;
      const load = loadWords(e.load);
      if (load !== null) return `${who}: load ${load}${inBrackets(sureWords(sureOf(e.load)))}`;
      break;
    }
    case "type":
      if (e.type) return `${who} is ${a(noun(e.type, null))}`;
      break;
    case "cargo": {
      const cargo = cargoWords(e.cargo);
      if (cargo !== null) return `${who} carries ${cargo}`;
      break;
    }
    case "stream_up":
    case "stream_down":
      return `stream ${e.stream || who} ${e.kind === "stream_up" ? "started" : "stopped"}${inBrackets(e.reason ? [e.reason] : [])}`;
    case "aligned":
    case "alignment_weak": {
      const state = e.state || (e.kind === "aligned" ? "aligned" : "weak");
      return `${e.place || who}: cameras ${lookUp(ALIGNMENT_WORDS, state)}`;
    }
  }
  return `${who}: ${e.text || words(e.kind)}`;
}

/** One line: the time, and what happened. */
export function describeEvent(e: Event, names: Names = NO_NAMES): string {
  return `${dayTime(e.time)} ${eventSentence(e, names)}`;
}

// ---- now ------------------------------------------------------------------------------------------------------------
/** `2 vehicles, 1 person`, without those that are none. */
function vehiclesAndPeople(vehicles: number, people: number): string[] {
  const parts: string[] = [];
  if (vehicles) parts.push(count(vehicles, "vehicle", "vehicles"));
  if (people) parts.push(count(people, "person", "people"));
  return parts;
}

/** The first line of what is at a place. */
export function nowLine(n: Now): string {
  if (n.time === null) return `${n.place}: no data yet`;
  let mode = "from history";
  if (n.live) mode = n.ageS !== null && n.ageS > OLD_S ? `live, ${duration(n.ageS)} old` : "live";
  const what = vehiclesAndPeople(n.vehicles, n.people).join(", ") || "nothing there";
  return `${n.place}, ${dayTime(n.time)}, ${mode}: ${what}`;
}

function objectLine(n: Now, o: YardObject, names: Names): string {
  const parts = [`${noun(o.type, o.kind)} ${o.id}`];
  const speed = o.speedMps === null ? "0.0" : fmt(o.speedMps, 1);
  if (o.state === "moving" && speed !== "0.0") parts.push(`moving at ${speed} m/s`);
  else if (o.state === "standing" && o.since !== null && n.time !== null) {
    parts.push(`standing for ${duration(secondsBetween(o.since, n.time))}`);
  } else if (o.state && o.state !== "unknown") parts.push(words(o.state));
  if (o.zones.length) parts.push(`on ${joinAnd(o.zones.map((z) => names.zone(n.place, z)))}`);
  const load = loadWords(o.load);
  if (load !== null) parts.push(/^\p{Nd}|^(loaded|empty)$/u.test(load) ? load : `load ${load}`);
  const cargo = cargoWords(o.cargo);
  if (cargo !== null) parts.push(cargo);
  if (o.cameras.length) parts.push(`seen by ${joinAnd(o.cameras)}`);
  else if (o.seen !== null) parts.push(`last seen ${clock(o.seen, n.time ?? o.seen)}`);
  return parts.join(", ");
}

/** A line for the place, one for everything there, and one when the cameras are not aligned. */
export function describeNow(n: Now, names: Names = NO_NAMES): string {
  const lines = [nowLine(n), ...n.objects.map((o) => `  ${objectLine(n, o, names)}`)];
  const state = n.alignment?.state;
  if (state && NOT_ALIGNED.has(state)) lines.push(`  cameras ${lookUp(ALIGNMENT_WORDS, state)}`);
  return lines.join("\n");
}

// ---- alignment, streams, places -------------------------------------------------------------------------------------
/** The first line of an alignment. */
export function alignmentLine(a: Alignment): string {
  const said = lookUp(ALIGNMENT_WORDS, a.state);
  if (a.state === "single") return `${a.place}: ${said}`;
  const cameras = a.streams.length ? `${count(a.streams.length, "camera", "cameras")}, ` : "";
  return `${a.place}: ${cameras}${said}${a.reference ? `, measured against ${a.reference}` : ""}`;
}

function memberLine(s: AlignmentStream, units: string | null): string {
  const parts = [lookUp(MEMBER_WORDS, s.state || "unknown") + (s.reason ? ` (${lookUp(REASON_WORDS, s.reason)})` : "")];
  const unit = units === null || units === "m" ? "m" : "units";
  const d = s.disagreement;
  if (d !== null && d.after !== null) {
    const before = d.before === null ? "" : ` (${fmt(d.before, 2)} ${unit} before)`;
    parts.push(`typically ${fmt(d.after, 2)} ${unit} apart${before}`);
    if (d.p90 !== null) parts.push(`9 in 10 under ${fmt(d.p90, 2)} ${unit}`);
  }
  if (s.clockState === "measured" && s.clockOffsetS !== null) {
    const offset = fmt(s.clockOffsetS, 2);
    parts.push(`clock ${offset.startsWith("-") ? offset : `+${offset}`} s`);
  } else if (s.clockState === "not_identifiable") parts.push("clock difference not measurable");
  if (s.sharedObjects !== null && !(s.state === "learning" && s.sharedObjects === 0)) {
    // (counted once a position fits)
    const howLong = duration(s.sharedS ?? 0);
    const shared = count(s.sharedObjects, "shared object", "shared objects");
    parts.push(shared + (howLong === "0 s" ? "" : ` in ${howLong}`));
  }
  return `${s.stream}: ${parts.join(", ")}`;
}

/** A line for the place, and one for every stream tied to its reference. */
export function describeAlignment(a: Alignment): string {
  const alone = a.state === "single" || a.state === "off";
  const members = alone ? [] : a.streams.filter((s) => s.role !== "reference");
  return [alignmentLine(a), ...members.map((s) => `  ${memberLine(s, a.units)}`)].join("\n");
}

/** One line for a stream. */
export function describeStream(s: Stream): string {
  const parts = [(s.kind ? words(s.kind) : "stream") + (s.place ? ` at ${s.place}` : "")];
  if (s.state) parts.push(lookUp(STREAM_WORDS, s.state));
  if (s.fps !== null) parts.push(`${fmt(s.fps, 1)} pictures a second`);
  if (s.start !== null && s.end !== null) parts.push(`data ${span(s.start, s.end)}`);
  if (s.visits !== null) parts.push(count(s.visits, "visit", "visits"));
  if (s.clock?.verified === false) parts.push("times are nominal");
  return `${named(s.id, s.name)}: ${parts.join(", ")}`;
}

/** `zone Scale`, `zones Scale and Queue`; nothing without any. */
function marked(one: string, parts: readonly { id: string; name: string | null }[]): string[] {
  if (parts.length === 0) return [];
  return [`${parts.length === 1 ? one : `${one}s`} ${joinAnd(parts.map((p) => p.name || p.id))}`];
}

/** One line for a place. */
export function describePlace(p: Place): string {
  const streams = p.streams.length ? ` (${p.streams.join(", ")})` : "";
  const state = p.alignment?.state;
  const parts = [
    count(p.streams.length, "stream", "streams") + streams,
    ...(state && state !== "single" ? [lookUp(ALIGNMENT_WORDS, state)] : []),
    ...marked("zone", p.zones),
    ...marked("gate", p.gates),
  ];
  return `${named(p.id, p.name)}: ${parts.join(", ")}`;
}

/** One line for the unit. */
export function describeRoot(r: Root): string {
  const parts = [named(r.unitId || "unit", r.unitName), (r.api || "API") + (r.version ? ` ${r.version}` : "")];
  if (r.model?.name) {
    const { name, version } = r.model;
    parts.push(`model ${name}${version && version !== name ? ` ${version}` : ""}`);
  }
  return parts.join(", ");
}

/** One line for a picture. */
export function describePicture(source: string, time: Date | null, size: number): string {
  return `picture of ${source}${time === null ? "" : `, ${dayTime(time)}`}, ${count(size, "byte", "bytes")}`;
}

/** What there is to say about a recording. */
export interface RecordingFacts {
  readonly unitId: string | null;
  readonly unitName: string | null;
  readonly places: number;
  readonly streams: number;
  readonly messages: number;
  readonly visits: number;
  readonly start: Date | null;
  readonly end: Date | null;
}

/** One line for a recording. */
export function describeRecording(r: RecordingFacts): string {
  const parts = [
    count(r.places, "place", "places"),
    count(r.streams, "stream", "streams"),
    count(r.messages, "message", "messages"),
    count(r.visits, "visit", "visits"),
  ];
  if (r.start !== null && r.end !== null) parts.push(span(r.start, r.end));
  return `recording${r.unitId ? ` of ${named(r.unitId, r.unitName)}` : ""}: ${parts.join(", ")}`;
}

/** One line for a recording that was written. */
export function describeSaved(path: string, messages: number, kinds: Tallies): string {
  const parts = ranked(kinds).map(([kind, n]) => `${words(kind)} ${n}`);
  return `saved ${count(messages, "message", "messages")} to ${path}${inBrackets(parts)}`;
}

// ---- counts and summary ---------------------------------------------------------------------------------------------
/** By number, the most first; equal numbers by key. */
export function ranked(counts: Tallies): [key: string, n: number][] {
  return Object.entries(counts).sort(([a, n], [b, m]) => m - n || compareText(a, b));
}

/** What is known, the most first, then how many are not: `4 semi-trailers, 1 car, 2 not known`. */
function knownList(counts: Tallies, say: (key: string, n: number) => string): string {
  const parts: string[] = [];
  let unknown = 0;
  for (const [key, n] of ranked(counts)) {
    if (NOT_KNOWN_KEYS.has(key)) unknown += n;
    else if (n > 0) parts.push(say(key, n));
  }
  if (unknown > 0) parts.push(`${unknown} not known`);
  return parts.join(", ");
}

/** `4 semi-trailers, 1 car, 2 not known`. */
function typeList(counts: Tallies): string {
  return knownList(counts, (type, n) => count(n, noun(type, null), plural(type)));
}

/** `3 loaded, 2 empty, 1 not visible, 2 not known`. */
function loadList(counts: Tallies): string {
  return knownList(counts, (state, n) => `${n} ${state === "hidden" ? "not visible" : words(state)}`);
}

/** `, stay 6 min 3 s on average, 1 h 12 min at most`. */
function stay(b: CountBucket): string {
  const parts: string[] = [];
  if (b.meanS !== null) parts.push(`${duration(b.meanS)} on average`);
  if (b.longestS !== null) parts.push(`${duration(b.longestS)} at most`);
  return parts.length ? `, stay ${parts.join(", ")}` : "";
}

/** A line with the totals, the types, the loads, and (of several) one for every stretch in which something came or left. */
export function describeCounts(c: Counts): string {
  const head = [c.place || "all places", kindWords(c.kind)];
  if (c.start !== null && c.end !== null) head.push(span(c.start, c.end));
  const lines = [`${head.join(", ")}: ${c.total.arrived} came, ${c.total.left} left${stay(c.total)}`];
  const [types, loads] = [typeList(c.total.byType), loadList(c.total.byLoad)];
  if (types) lines.push(`  types: ${types}`);
  if (loads) lines.push(`  loads: ${loads}`);
  for (const b of c.buckets.length > 1 ? c.buckets : []) {
    if ((b.arrived === 0 && b.left === 0) || b.start === null || b.end === null) continue;
    lines.push(`  ${span(b.start, b.end)}: ${b.arrived} came, ${b.left} left`);
  }
  return lines.join("\n");
}

const CHANGES = [...CHANGE_WORDS, ["unknown", "not known"] as const];

/** A few lines about many visits. */
export function describeSummary(s: Summary): string {
  if (s.first === null || s.last === null) return "no visits";
  const kinds = joinAnd(vehiclesAndPeople(s.vehicles, s.people)) || "kind not known";
  const list = (counts: Tallies): string =>
    ranked(counts)
      .map(([key, n]) => `${key} ${n}`)
      .join(", ");
  const lines = [
    `${count(s.visits, "visit", "visits")} (${kinds}), ${span(s.first, s.last)}`,
    `${s.closed} finished (${s.complete} complete, ${s.closed - s.complete} not complete)` +
      (s.open ? `, ${s.open} still here` : ""),
  ];
  if (some(s.types)) lines.push(`types: ${typeList(s.types)}`);
  if (some(s.loads)) lines.push(`loads: ${loadList(s.loads)}`);
  if (some(s.loadChanges)) {
    const changes = new Map(Object.entries(s.loadChanges));
    const said = CHANGES.filter(([key]) => changes.has(key)).map(([key, what]) => `${changes.get(key)} ${what}`);
    lines.push(`load changes: ${said.join(", ")}`);
  }
  if (s.meanS !== null && s.longestS !== null) {
    lines.push(`stay: ${duration(s.meanS)} on average, ${duration(s.longestS)} at most (${s.longestId})`);
  }
  if (s.stops) {
    const zones = ranked(s.stopZones).map(([zone, n]) => `${n} on ${zone}`);
    lines.push(`stops: ${s.stops}, ${duration(s.stoppedS)} in all${inBrackets(zones)}`);
  }
  if (some(s.cameras)) lines.push(`cameras: ${list(s.cameras)}`);
  if (some(s.places)) lines.push(`places: ${list(s.places)}`);
  if (some(s.doubts)) {
    const why = ranked(s.doubts).map(([code, n]) => `${n} because ${lookUp(DOUBT_TEXT, code)}`);
    lines.push(`not complete: ${why.join("; ")}`);
  }
  return lines.join("\n");
}

function some(counts: Tallies): boolean {
  return Object.keys(counts).length > 0;
}
