/**
 * Simple mode's results: a report for every visit, lists of them, and a summary of many (SDK-DESIGN.md, section 6).
 *
 * @module
 */
import type { JsonObject } from "./internal/json.js";
import type { Doubt, GateCrossing, Stop, Visit, ZoneStay } from "./models.js";
import * as text from "./text.js";
import { NO_NAMES, round3, type Names, type Tallies } from "./text.js";
import { iso } from "./times.js";

/** What every result has. */
export interface Described {
  /** Plain English. */
  describe(): string;
  /** Plain data. */
  toDict(): JsonObject;
}

/** A list of results that describes itself. What its array methods such as `filter` give are plain arrays. */
export class Results<T extends Described> extends Array<T> {
  static override get [Symbol.species](): ArrayConstructor {
    return Array;
  }

  /** What an empty list says. */
  protected get nothing(): string {
    return "nothing";
  }

  /** Every result's text, one after the other. */
  describe(): string {
    return this.map((item) => item.describe()).join("\n") || this.nothing;
  }

  /** `{"items": [...]}`. */
  toDict(): JsonObject {
    return { items: this.map((item) => item.toDict()) };
  }
}

/** Puts these items into a list. */
export function filled<T extends Described, L extends Results<T>>(list: L, items: Iterable<T>): L {
  for (const item of items) list.push(item);
  return list;
}

/**
 * One visit in plain English, and as a flat row for a table (`toDict()`). Everything the unit knows about the visit is
 * in `visit`.
 */
export class VisitReport implements Described {
  constructor(
    readonly visit: Visit,
    readonly names: Names = NO_NAMES,
  ) {}

  /** The visit's id, such as `weighbridge-V000017`. */
  get id(): string {
    return this.visit.id;
  }

  get place(): string | null {
    return this.visit.place;
  }

  /** `vehicle` or `person`. */
  get kind(): string | null {
    return this.visit.kind;
  }

  /** The type's code, such as `semi_trailer`; null when it is not known. */
  get type(): string | null {
    return this.visit.type;
  }

  /** The type in words, such as `semi-trailer`; without a type, `vehicle` or `person`. */
  get noun(): string {
    return text.noun(this.visit.type, this.visit.kind);
  }

  /** `open` (still here), `closed` or `merged`. */
  get state(): string {
    return this.visit.state;
  }

  get start(): Date {
    return this.visit.start;
  }

  /** When it was last seen; null while it is still here. */
  get end(): Date | null {
    return this.visit.end;
  }

  /** How long it stayed, in seconds. */
  get durationS(): number | null {
    return this.visit.durationS;
  }

  /** Closed, and nothing in doubt (notes do not count). */
  get complete(): boolean {
    return this.visit.complete;
  }

  get doubts(): readonly Doubt[] {
    return this.visit.doubts;
  }

  /** Why it is not complete, in words. */
  get why(): string[] {
    return text.doubtWords(text.visitDoubts(this.visit)[0]);
  }

  /** What else to know about it, in words, such as `only one camera saw it where two should`. */
  get notes(): string[] {
    return text.doubtWords(text.visitDoubts(this.visit)[1]);
  }

  /** The load when it came, in words, such as `50-75 % full`; null when it is not known. */
  get loadCame(): string | null {
    return text.loadFacts(this.visit).came;
  }

  /** The load when it left, in words. */
  get loadLeft(): string | null {
    return text.loadFacts(this.visit).left;
  }

  /** The load of the visit as a whole, in words. */
  get load(): string | null {
    return text.loadFacts(this.visit).atAll;
  }

  /** What happened to the load here: `loaded_here`, `unloaded_here`, `none`, or null (not known). */
  get loadChange(): string | null {
    return this.visit.loadChange;
  }

  /** How sure the loads are, 0 to 1: the less sure of the two readings, else the only one's. */
  get loadSure(): number | null {
    return text.loadFacts(this.visit).sure;
  }

  /** The cargo in words, such as `14 block trays`. */
  get cargo(): string | null {
    return text.cargoWords(this.visit.cargo);
  }

  get stops(): readonly Stop[] {
    return this.visit.stops;
  }

  /** How long it stood still in all, in seconds. */
  get stoppedS(): number {
    return round3(sum(this.visit.stops.map((s) => s.durationS ?? 0)));
  }

  /** The stays in a zone in which it did not stop meanwhile. */
  get passes(): ZoneStay[] {
    return text.passes(this.visit);
  }

  get gates(): readonly GateCrossing[] {
    return this.visit.gates;
  }

  /** The streams that saw it. */
  get cameras(): string[] {
    return text.visitCameras(this.visit);
  }

  /** False when its times are nominal: a recording's true start is not known. */
  get clockVerified(): boolean {
    return !this.cameras.some((c) => this.names.unverified.has(c));
  }

  /** Plain English: a line for the visit, then one for each thing to know about it. */
  describe(): string {
    return text.describeVisit(this.visit, this.names);
  }

  /** A flat row: the keys are the same in every language (SDK-DESIGN.md, 6.2). */
  toDict(): JsonObject {
    const [v, names] = [this.visit, this.names];
    const load = text.loadFacts(v);
    return {
      id: v.id,
      place: v.place,
      kind: v.kind,
      type: v.type,
      noun: this.noun,
      state: v.state,
      start: iso(v.start),
      end: isoOrNull(v.end),
      duration_s: v.durationS,
      complete: v.complete,
      doubts: v.doubts.map((d) => d.code),
      why: this.why,
      notes: this.notes,
      load_came: load.came,
      load_left: load.left,
      load: load.atAll,
      load_change: v.loadChange,
      load_sure: load.sure,
      cargo: this.cargo,
      trays: v.cargo?.kind === "block_trays" ? v.cargo.count : null,
      cab: v.colors?.cab ?? null,
      body: v.colors?.body ?? null,
      trailers: v.trailers,
      hi_vis: v.person?.hiVis ?? null,
      hard_hat: v.person?.hardHat ?? null,
      posture: v.person?.posture ?? null,
      stops: v.stops.map((s) => ({
        start: iso(s.start),
        end: isoOrNull(s.end),
        duration_s: s.durationS,
        zone: s.zone,
        zone_name: s.zone === null ? null : names.zone(v.place, s.zone),
        whole: s.zone === null ? null : text.wholeVehicle(v, s),
      })),
      stopped_s: this.stoppedS,
      passes: this.passes.map((z) => ({
        start: iso(z.start),
        end: isoOrNull(z.end),
        duration_s: z.durationS,
        zone: z.zone,
        zone_name: names.zone(v.place, z.zone),
      })),
      gates: v.gates.map((g) => ({
        gate: g.gate,
        gate_name: g.gate === null ? null : names.gate(v.place, g.gate),
        time: iso(g.time),
        direction: g.direction,
      })),
      cameras: this.cameras,
      clock_verified: this.clockVerified,
      text: this.describe(),
    };
  }

  /** What `JSON.stringify` writes. */
  toJSON(): JsonObject {
    return this.toDict();
  }
}

/** The reports of many visits. */
export class Visits extends Results<VisitReport> {
  protected override get nothing(): string {
    return "no visits";
  }

  /** All of them in a few lines. */
  summary(): Summary {
    return summarize(this);
  }
}

/** Many visits in a few lines (visits merged into others do not count). */
export class Summary implements Described {
  readonly visits: number;
  readonly vehicles: number;
  readonly people: number;
  readonly open: number;
  readonly closed: number;
  /** Closed, and nothing in doubt (notes do not count). */
  readonly complete: number;
  /** The earliest start. */
  readonly first: Date | null;
  /** The latest time anything was there. */
  readonly last: Date | null;
  /** The vehicles by type (`unknown` when it is not known). */
  readonly types: Tallies;
  /** The visits with a load to ask for, by its state: `loaded`, `empty`, `covered`, `hidden`, or `unknown`. */
  readonly loads: Tallies;
  /**
   * Those of them that are closed, by what happened to the load here: `loaded_here`, `unloaded_here`, `none` (it did not
   * change), or `unknown`.
   */
  readonly loadChanges: Tallies;
  /** How long the closed ones stayed on average, in seconds. */
  readonly meanS: number | null;
  readonly longestS: number | null;
  readonly longestId: string | null;
  readonly stops: number;
  /** How long they stood still in all, in seconds. */
  readonly stoppedS: number;
  /** The stops on a zone, by the zone's name. */
  readonly stopZones: Tallies;
  /** The visits every stream saw. */
  readonly cameras: Tallies;
  readonly places: Tallies;
  /** Why closed visits are not complete, by code. */
  readonly doubts: Tallies;

  /** The summary of these visits, in their order. */
  constructor(reports: Iterable<VisitReport> = []) {
    const kept = [...reports].filter((r) => r.state !== "merged");
    const closed = kept.filter((r) => r.state === "closed");
    const stays = closed.flatMap((r) => (r.durationS === null ? [] : [{ id: r.id, s: r.durationS }]));
    const longest = stays.reduce<(typeof stays)[number] | null>((a, b) => (a === null || b.s > a.s ? b : a), null);
    const stops = kept.flatMap((r) => r.stops.map((stop) => ({ r, stop })));
    const starts = kept.map((r) => r.start.getTime());
    const ends = kept.map((r) => (r.end ?? r.start).getTime());
    this.visits = kept.length;
    this.vehicles = kept.filter((r) => r.kind === "vehicle").length;
    this.people = kept.filter((r) => r.kind === "person").length;
    this.open = kept.filter((r) => r.state === "open").length;
    this.closed = closed.length;
    this.complete = closed.filter((r) => r.complete).length;
    this.first = kept.length ? new Date(starts.reduce((a, b) => Math.min(a, b))) : null;
    this.last = kept.length ? new Date(ends.reduce((a, b) => Math.max(a, b))) : null;
    this.types = tally(kept.filter((r) => r.kind === "vehicle").map((r) => r.type || "unknown"));
    const loads = kept.filter((r) => text.hasLoad(r.visit));
    this.loads = tally(loads.map((r) => text.loadState(r.visit, "unknown")));
    this.loadChanges = tally(loads.filter((r) => r.state === "closed").map(changeOf));
    this.meanS = stays.length ? round3(sum(stays.map((x) => x.s)) / stays.length) : null;
    this.longestS = longest === null ? null : longest.s;
    this.longestId = longest === null ? null : longest.id;
    this.stops = stops.length;
    this.stoppedS = round3(sum(stops.map(({ stop }) => stop.durationS ?? 0)));
    this.stopZones = tally(stops.flatMap(({ r, stop }) => (stop.zone ? [r.names.zone(r.place, stop.zone)] : [])));
    this.cameras = tally(kept.flatMap((r) => r.cameras));
    this.places = tally(kept.flatMap((r) => (r.place === null ? [] : [r.place])));
    this.doubts = tally(closed.flatMap((r) => (r.complete ? [] : [...codesOf(r)])));
  }

  /** A few lines of plain English. */
  describe(): string {
    return text.describeSummary(this);
  }

  /** The same as data (SDK-DESIGN.md, 6.5). */
  toDict(): JsonObject {
    return {
      visits: this.visits,
      vehicles: this.vehicles,
      people: this.people,
      open: this.open,
      closed: this.closed,
      complete: this.complete,
      not_complete: this.closed - this.complete,
      first: isoOrNull(this.first),
      last: isoOrNull(this.last),
      types: { ...this.types },
      loads: { ...this.loads },
      load_changes: { ...this.loadChanges },
      mean_s: this.meanS,
      longest_s: this.longestS,
      longest_id: this.longestId,
      stops: this.stops,
      stopped_s: this.stoppedS,
      stop_zones: { ...this.stopZones },
      cameras: { ...this.cameras },
      places: { ...this.places },
      doubts: { ...this.doubts },
    };
  }

  /** What `JSON.stringify` writes. */
  toJSON(): JsonObject {
    return this.toDict();
  }
}

/** The summary of these visits, in their order. */
export function summarize(reports: Iterable<VisitReport>): Summary {
  return new Summary(reports);
}

/** The codes of why a visit is not complete, each once. */
function codesOf(r: VisitReport): Set<string> {
  return new Set(text.visitDoubts(r.visit)[0].map((d) => d.code));
}

/** What happened to a visit's load, as the summary counts it. */
function changeOf(r: VisitReport): string {
  return r.loadChange !== null && text.CHANGE_WORDS.has(r.loadChange) ? r.loadChange : "unknown";
}

/** How often each word comes. */
export function tally(items: readonly string[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return Object.fromEntries(counts);
}

/** The sum, one after the other. */
export function sum(items: readonly number[]): number {
  return items.reduce((a, b) => a + b, 0);
}

function isoOrNull(t: Date | null): string | null {
  return t === null ? null : iso(t);
}
