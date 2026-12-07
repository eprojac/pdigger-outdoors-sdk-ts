/**
 * What a log of messages says, kept in memory: what `Replay` and `testing.FakeUnit` answer from (SDK-DESIGN.md, 7.3).
 *
 * It answers as the unit does (UNIT.md, section 8), so a saved recording and the unit it came from give the same
 * results. Times are milliseconds here.
 */
import { OutdoorsError } from "../errors.js";
import { AlignmentMessage, EventMessage, NowMessage, StreamMessage, VisitMessage, type Message } from "../messages.js";
import { Alignment, Counts, Now, Place, Stream, type CameraView, type Event, type Visit } from "../models.js";
import type { RecordingHeader } from "../recording.js";
import { sum, tally } from "../report.js";
import { NO_NAMES, hasLoad, loadState, type Names } from "../text.js";
import { halfUp, iso, resolve, shifted } from "../times.js";
import type { JsonObject } from "./json.js";
import { compareText, quoted } from "./strings.js";

/** A `now` message says what was there for this long; the history reaches this far past its newest data. */
const NOW_MS = 5000;
/** The unit's step: at a place that only has recordings, now is the newest data rounded down to a whole step. */
const TICK_MS = 200;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const BUCKET_MS = new Map([
  ["hour", HOUR_MS],
  ["day", DAY_MS],
]);
/** The most buckets of one answer. */
const BUCKETS = 1000;
const STATE_RANK = new Map([
  ["closed", 1],
  ["merged", 2],
]);
/** The type or the load of a visit whose type or load is not known, as a filter and in counts. */
const UNKNOWN = "none";

/** The first and the newest data, or a stretch of time that is asked for. */
export interface Stretch {
  readonly start: number;
  readonly end: number;
}

/** Which visits are asked for. */
export interface VisitAsk {
  readonly place?: string | null;
  readonly stream?: string | null;
  readonly kind?: string | null;
  readonly type?: string | null;
  readonly load?: string | null;
  readonly state?: string | null;
  readonly zone?: string | null;
  readonly complete?: boolean | null;
  readonly minS?: number | null;
  readonly start?: number | null;
  readonly end?: number | null;
}

/** Which events are asked for. */
export interface EventAsk {
  readonly place?: string | null;
  readonly stream?: string | null;
  readonly visit?: string | null;
  readonly kind?: string | null;
  readonly start?: number | null;
  readonly end?: number | null;
}

/** Whether something is as asked, or nothing is asked of it. */
function fits<T>(asked: T | null | undefined, is: (asked: T) => boolean): boolean {
  return asked === null || asked === undefined || is(asked);
}

/** Whether a visit is one of those asked for. */
export function wantsVisit(ask: VisitAsk, v: Visit): boolean {
  return (
    fits(ask.place, (place) => v.place === place) &&
    fits(ask.stream, (stream) => v.cameras.some((c) => c.stream === stream)) &&
    fits(ask.kind, (kind) => v.kind === kind) &&
    fits(ask.type, (type) => (v.type || UNKNOWN) === type) &&
    fits(ask.load, (load) => hasLoad(v) && loadState(v, UNKNOWN) === load) &&
    (ask.state === null || ask.state === undefined ? v.state !== "merged" : v.state === ask.state) &&
    fits(ask.zone, (zone) => v.zones.some((z) => z.zone === zone)) &&
    fits(ask.complete, (complete) => v.complete === complete) &&
    fits(ask.minS, (minS) => stayOf(v) >= minS) &&
    fits(ask.start, (start) => v.end === null || v.end.getTime() >= start) &&
    fits(ask.end, (end) => v.start.getTime() <= lastMs(end))
  );
}

/** Whether an event is one of those asked for. */
export function wantsEvent(ask: EventAsk, e: Event): boolean {
  return (
    fits(ask.place, (place) => e.place === place) &&
    fits(ask.stream, (stream) => e.stream === stream) &&
    fits(ask.visit, (visit) => e.visit === visit) &&
    fits(ask.kind, (kind) => e.kind === kind) &&
    fits(ask.start, (start) => e.time.getTime() >= start) &&
    fits(ask.end, (end) => e.time.getTime() <= lastMs(end))
  );
}

/** What is known after some messages. `stretch`: of a saved stretch of time only what its header's times hold. */
export class History {
  readonly names: Names;
  private readonly saved: RecordingHeader | null;
  private readonly headerPlaces: readonly Place[];
  private readonly knownStreams = new Map<string, Stream>();
  private readonly knownVisits = new Map<string, Visit>();
  private readonly closed = new Map<string, Visit>();
  private readonly happened: Event[] = [];
  private readonly alignments = new Map<string, { at: number | null; alignment: Alignment }[]>();
  private readonly nows = new Map<string, { at: number; now: Now }[]>();
  private readonly kinds: readonly string[];

  constructor(header: RecordingHeader | null = null, stretch = false) {
    this.names = header?.names ?? NO_NAMES;
    this.kinds = header?.kinds ?? [];
    this.saved = stretch && header !== null && (header.start ?? header.end) !== null ? header : null;
    this.headerPlaces = header?.places ?? [];
    for (const s of header?.streams ?? []) this.knownStreams.set(s.id, s);
    for (const a of header?.alignments ?? []) this.alignments.set(a.place, [{ at: ms(a.updated), alignment: a }]);
  }

  /** Takes more messages, in the order of the log. */
  add(messages: Iterable<Message>): void {
    for (const m of messages) {
      if (m instanceof VisitMessage) this.addVisit(m.visit);
      else if (m instanceof EventMessage) this.happened.push(m.event);
      else if (m instanceof AlignmentMessage) {
        const { alignment } = m;
        append(this.alignments, alignment.place, { at: ms(alignment.updated ?? m.time), alignment });
      } else if (m instanceof StreamMessage) this.knownStreams.set(m.stream.id, m.stream);
      else if (m instanceof NowMessage && m.now.time !== null) {
        append(this.nows, m.now.place, { at: m.now.time.getTime(), now: m.now });
      }
    }
  }

  /** Takes a version of a visit: the highest `rev` counts, then the last state, then the later message. */
  addVisit(v: Visit): void {
    const known = this.knownVisits.get(v.id);
    if (known === undefined || compareVersions(versionOf(v), versionOf(known)) >= 0) this.knownVisits.set(v.id, v);
    if (v.state === "closed" && !this.closed.has(v.id)) this.closed.set(v.id, v);
  }

  // ---- what there is ------------------------------------------------------------------------------------------------
  /** The places of the header, then those only the messages name. */
  places(): Place[] {
    const known = new Map(this.headerPlaces.map((p) => [p.id, p]));
    const visits = [...this.knownVisits.values()].flatMap((v) => (v.place === null ? [] : [v.place]));
    const streams = this.streams();
    for (const id of [...visits, ...this.alignments.keys(), ...this.nows.keys()]) {
      if (known.has(id)) continue;
      const here = streams.filter((s) => s.place === id).map((s) => s.id);
      known.set(id, Place.read({ id, name: id, streams: here, live: false }));
    }
    return [...known.values()];
  }

  /** The streams of the header and of the messages, then those only the visits name. */
  streams(): Stream[] {
    const known = new Map(this.knownStreams);
    for (const v of this.knownVisits.values()) {
      for (const { stream: id } of v.cameras) {
        if (known.has(id)) continue;
        known.set(id, Stream.read({ id, name: id, place: v.place, kind: "recording", state: "stored" }));
      }
    }
    return [...known.values()];
  }

  place(id: string): Place {
    return found(
      this.places().find((p) => p.id === id),
      id,
      "place",
    );
  }

  stream(id: string): Stream {
    return found(
      this.streams().find((s) => s.id === id),
      id,
      "stream",
    );
  }

  /**
   * The place and the stream that filter a list: the unit's, and the stream at the place (a wrong one is an
   * `invalid_param`, as the unit says; where an id is part of what is asked for, it is `not_found`).
   */
  check(place: string | null, stream: string | null): void {
    if (place !== null)
      oneOf(
        this.places().map((p) => p.id),
        place,
        "place",
      );
    if (stream === null) return;
    oneOf(
      this.streams().map((s) => s.id),
      stream,
      "stream",
    );
    const at = this.stream(stream).place;
    if (place !== null && at !== null && at !== place) {
      throw new OutdoorsError("invalid_param", `stream ${quoted(stream)} is not at place ${quoted(place)}`, {
        field: "stream",
      });
    }
  }

  /** A `no_data` error when the recording was saved without this kind of message: its header's `kinds` leave it out, and it holds none. */
  holds(kind: "visit" | "event"): void {
    const held = kind === "visit" ? this.knownVisits.size > 0 : this.happened.length > 0;
    if (this.kinds.length > 0 && !this.kinds.includes(kind) && !held) {
      throw noData(`the recording holds no ${kind}s: it was saved without them`);
    }
  }

  /**
   * Whether a place only has recordings: the recording names its streams, and none is a camera. Then its history ends
   * with its data, as the unit's does once they are over.
   */
  recorded(place: string): boolean {
    const named = [...this.knownStreams.values()].filter((s) => s.place === place);
    return named.length > 0 && !named.some((s) => s.kind === "camera");
  }

  /** Every visit, also of a recording saved without them (there are none then). */
  allVisits(): Visit[] {
    return [...this.knownVisits.values()];
  }

  /** The first and the newest data of a place or a stream; a `no_data` error when there is none. */
  bounds(place: string | null = null, stream: string | null = null): Stretch {
    const times: number[] = [];
    for (const v of this.knownVisits.values()) {
      if (wantsVisit({ place, stream }, v)) times.push(v.start.getTime(), lastSeen(v));
    }
    for (const e of this.happened) if (wantsEvent({ place, stream }, e)) times.push(e.time.getTime());
    for (const [id, items] of stream === null ? this.nows : []) {
      if (place === null || place === id) for (const n of items) times.push(n.at);
    }
    for (const of of stream === null ? (this.saved?.places ?? []) : (this.saved?.streams ?? [])) {
      const its = stream === null ? place === null || of.id === place : of.id === stream;
      for (const t of its ? [of.start, of.end] : []) if (t !== null) times.push(t.getTime());
    }
    const nothing = noData(`${whose(place, stream)} no data`);
    if (times.length === 0) throw nothing;
    const start = Math.max(earliest(times), ms(this.saved?.start ?? null) ?? -Infinity);
    const end = Math.min(latest(times), ms(this.saved?.end ?? null) ?? Infinity);
    if (start > end) throw nothing;
    return { start, end };
  }

  /** What a time parameter means here: the newest data stands for now. */
  time(
    text: string,
    role: "from" | "to" | "at" | "since",
    place: string | null = null,
    stream: string | null = null,
  ): number {
    let here: Stretch;
    try {
      here = this.bounds(place, stream);
    } catch {
      return resolve(text, role, null);
    }
    return resolve(text, role, here.end, stream === null ? null : here.start);
  }

  // ---- visits and events --------------------------------------------------------------------------------------------
  /** The visits as they are known now, by start, then id. Nobody is still there at a time nothing is known of. */
  visits(ask: VisitAsk): Visit[] {
    this.holds("visit");
    const wanted = [...this.knownVisits.values()].filter((v) => wantsVisit(ask, v));
    const known = this.knownAt(ask.start ?? null, wanted);
    const there = wanted.filter((v) => v.state !== "open" || known.has(v.place));
    return there.sort((a, b) => a.start.getTime() - b.start.getTime() || compareText(a.id, b.id));
  }

  /** The places of open visits that anything is known of at a time or later. A camera goes on when nothing is there. */
  private knownAt(t: number | null, visits: readonly Visit[]): Set<string | null> {
    const places = new Set(visits.filter((v) => v.state === "open").map((v) => v.place));
    if (t === null || places.size === 0) return places;
    const watched = new Set(this.streams().flatMap((s) => (s.kind === "camera" ? [s.place] : [])));
    const reaches = (place: string | null): boolean => {
      try {
        return t <= this.bounds(watched.has(place) ? null : place).end;
      } catch {
        return false;
      }
    };
    return new Set([...places].filter(reaches));
  }

  visit(id: string): Visit {
    return found(this.knownVisits.get(id), id, "visit");
  }

  /** Every visit as it was when it closed, in the order they ended. */
  closings(): Visit[] {
    this.holds("visit");
    return [...this.closed.values()].sort(byEnd);
  }

  /** The events by time, then id. */
  events(ask: EventAsk): Event[] {
    this.holds("event");
    const id = (e: Event): string => e.id ?? "";
    const wanted = this.happened.filter((e) => wantsEvent(ask, e));
    return wanted.sort((a, b) => a.time.getTime() - b.time.getTime() || compareText(id(a), id(b)));
  }

  // ---- one moment ---------------------------------------------------------------------------------------------------
  /**
   * What was at a place: as its last `now` message of the seconds before says, else from the visits. At a place that
   * only has recordings, a time after the newest data's step is told as of that step, and there is nothing after the
   * newest data.
   */
  at(place: string, t: number, kind: string | null = null, stream: string | null = null): Now {
    this.place(place);
    this.holds("visit");
    const { start, end } = this.bounds(place);
    const over = this.recorded(place);
    if (t < start || t > Math.min(over ? end : shifted(end, NOW_MS), this.saved?.end?.getTime() ?? Infinity)) {
      throw noData(`place ${quoted(place)} has data from ${iso(start)} to ${iso(end)}`);
    }
    return this.picture(place, t, over ? Math.min(t, lastTick(end)) : t, kind, stream);
  }

  /** What was at a place at `seen`, told as of `t`. */
  private picture(place: string, t: number, seen: number, kind: string | null, stream: string | null): Now {
    let last: { at: number; now: Now } | null = null;
    for (const n of this.nows.get(place) ?? []) {
      if (n.at <= seen && n.at >= seen - NOW_MS && (last === null || n.at > last.at)) last = n;
    }
    const raw = last === null ? this.fromVisits(place, seen) : copyOf(last.now);
    return narrowed(Now.read({ ...raw, time: iso(t), live: false, age_s: null }, this.names), kind, stream);
  }

  private fromVisits(place: string, t: number): JsonObject {
    const here = this.visits({ place }).filter((v) => isThere(v, t));
    here.sort((a, b) => compareText(a.id, b.id));
    const a = this.alignmentAt(place, t);
    return {
      place,
      ...counted(here),
      objects: here.map((v) => objectOf(v, t)),
      alignment: a === null ? null : { state: a.state, text: a.text },
    };
  }

  /** What was at a place at the end of the data; of a place that only has recordings, at its newest step. */
  now(place: string, kind: string | null = null, stream: string | null = null): Now {
    this.place(place);
    this.holds("visit");
    const { end } = this.bounds(place);
    if (!this.recorded(place)) return this.at(place, end, kind, stream);
    return this.picture(place, lastTick(end), lastTick(end), kind, stream);
  }

  /** The alignment a place had at a time (one without a time counts for all times). */
  alignmentAt(place: string, t: number): Alignment | null {
    const known = (this.alignments.get(place) ?? []).filter(({ at }) => at === null || at <= t);
    return known.at(-1)?.alignment ?? null;
  }

  /** The last alignment of a place. */
  alignment(place: string): Alignment {
    const last = this.alignments.get(place)?.at(-1);
    if (last !== undefined) return last.alignment;
    const { alignment: brief, units } = this.place(place);
    if (brief === null || brief.state === null) throw noData(`place ${quoted(place)} has no alignment`);
    const { state, text } = brief;
    return Alignment.read({ place, state, reference: null, units, updated: null, text, streams: [], pairs: [] });
  }

  // ---- counts -------------------------------------------------------------------------------------------------------
  /** How many came and left, in all and by the hour or day of UTC. */
  counts(ask: VisitAsk, bucket: string | null): Counts {
    const { place = null, stream = null, start = null, end = null, ...more } = ask;
    if (place !== null) this.place(place);
    const visits = this.visits({ place, stream, ...more });
    const counts = countVisits(visits, place, ask.kind ?? null, this.stretch(place, stream, start, end), bucket);
    checkMinS(ask.minS ?? null); // the unit looks at it last
    return counts;
  }

  /** From when to when is counted: what is not given is the data's, or the other end where all the data is beyond that. */
  private stretch(place: string | null, stream: string | null, start: number | null, end: number | null): Stretch {
    if (start !== null && end !== null) return { start, end };
    const here = this.bounds(place, stream);
    return {
      start: start ?? Math.min(here.start, end ?? here.start),
      end: end ?? Math.max(here.end, start ?? here.end),
    };
  }
}

/** The states a visit can be in. */
export const VISIT_STATES = ["open", "closed", "merged"] as const;

/** The longest shortest stay the unit takes, in seconds. */
const MIN_S_MOST = 1e8;

/** A state that the unit knows, or `invalid_param` in its words. */
export function checkState(state: string | null | undefined): void {
  if (state === null || state === undefined || (VISIT_STATES as readonly string[]).includes(state)) return;
  throw new OutdoorsError("invalid_param", `state is ${VISIT_STATES.join(", ")}, not ${quoted(state)}`, {
    field: "state",
  });
}

/** A shortest stay that the unit takes (as the yard sends it: a number from 0 to 1e8), or `invalid_param` in its words. */
export function checkMinS(minS: number | null | undefined): void {
  if (minS === null || minS === undefined) return;
  const text = String(minS);
  if (/^[0-9]{1,9}(\.[0-9]{1,20})?$/.test(text) && Number(text) <= MIN_S_MOST) return;
  throw new OutdoorsError(
    "invalid_param",
    `min_s is a number of seconds from 0 to 1e+08, not ${quoted(text.slice(0, 40))}`,
    {
      field: "min_s",
    },
  );
}

/** A `now` message's picture as JSON, with only the objects that can be read. */
function copyOf(now: Now): JsonObject {
  return { ...now.raw, objects: now.objects.map((o) => o.raw) };
}

/** How many vehicles and people there are. */
function counted(things: readonly { kind: string | null }[]): { vehicles: number; people: number } {
  return {
    vehicles: things.filter((x) => x.kind === "vehicle").length,
    people: things.filter((x) => x.kind === "person").length,
  };
}

/** A picture of a place with only its vehicles or people, and only what one stream sees; as it is without both. */
export function narrowed(now: Now, kind: string | null, stream: string | null): Now {
  if (kind === null && stream === null) return now;
  const kept = now.objects.filter(
    (o) =>
      (kind === null || o.kind === kind) &&
      (stream === null || o.cameras.includes(stream) || Object.hasOwn(o.tracks, stream)),
  );
  return Now.read({ ...now.raw, ...counted(kept), objects: kept.map((o) => o.raw) }, now.names);
}

/**
 * Counts as the unit makes them (SDK-DESIGN.md, 7.4): a visit came at its start and left at its end; types and loads are
 * of those that came, the stays of those that left. The last moment counts in, unless a bucket starts there.
 */
export function countVisits(
  visits: readonly Visit[],
  place: string | null,
  kind: string | null,
  { start, end }: Stretch,
  bucket: string | null,
): Counts {
  const [lo, hi] = [start, Math.max(start, end)];
  /** The last moment that counts, and the first and the last bucket. */
  const edges = (step: number): { last: number; first: number; final: number } => {
    const last = hi % step === 0 && hi > lo ? hi - 1 : hi;
    return { last, first: Math.floor(lo / step), final: Math.floor(last / step) };
  };
  const hours = edges(HOUR_MS);
  const name = bucket ?? (hours.final - hours.first < BUCKETS ? "hour" : "day"); // days when hours would be too many
  const step = BUCKET_MS.get(name);
  if (step === undefined) {
    throw new OutdoorsError("invalid_param", `bucket is hour or day, not ${quoted(name)}`, { field: "bucket" });
  }
  const { last, first, final } = edges(step);
  if (final - first >= BUCKETS) {
    const message = `more than ${BUCKETS} buckets: ask for a shorter time${name === "day" ? "" : " or bucket=day"}`;
    throw new OutdoorsError("invalid_param", message, { field: "bucket" });
  }
  const kept = visits.filter((v) => v.state !== "merged");
  const came = kept.map((v) => ({ v, at: v.start.getTime() })).filter(({ at }) => lo <= at && at <= last);
  const left = kept
    .flatMap((v) => (v.state === "closed" && v.end !== null ? [{ v, at: v.end.getTime() }] : []))
    .filter(({ at }) => lo <= at && at <= last);
  const [cameIn, leftIn] = [new Map<number, Visit[]>(), new Map<number, Visit[]>()];
  for (const { v, at } of came) append(cameIn, Math.floor(at / step), v);
  for (const { v, at } of left) append(leftIn, Math.floor(at / step), v);
  const buckets: JsonObject[] = [];
  for (let i = first; i <= final; i++) {
    buckets.push({
      start: iso(Math.max(lo, i * step)),
      end: iso(Math.min(hi, (i + 1) * step)),
      ...talliesOf(cameIn.get(i) ?? [], leftIn.get(i) ?? []),
    });
  }
  const total = talliesOf(
    came.map(({ v }) => v),
    left.map(({ v }) => v),
  );
  return Counts.read({ place, kind, from: iso(lo), to: iso(hi), bucket: name, buckets, total });
}

/** What came and left in one stretch of time. */
function talliesOf(came: readonly Visit[], left: readonly Visit[]): JsonObject {
  const stays = left.map((v) => halfUp(stayOf(v) * 1000));
  return {
    arrived: came.length,
    left: left.length,
    by_type: tallied(came.map((v) => v.type || UNKNOWN)),
    by_load: tallied(came.filter(hasLoad).map((v) => loadState(v, UNKNOWN))),
    longest_s: stays.length ? latest(stays) / 1000 : null,
    mean_s: stays.length ? halfUp(sum(stays) / stays.length) / 1000 : null,
  };
}

function tallied(words: readonly string[]): Record<string, number> {
  return Object.fromEntries(Object.entries(tally(words)).sort(([a], [b]) => compareText(a, b)));
}

/**
 * The last millisecond of a stretch of time: its end counts in, unless it is midnight (UTC), so that days share nothing.
 */
export function lastMs(end: number): number {
  return end % DAY_MS === 0 ? end - 1 : end;
}

/** What orders a visit's versions: its `rev`, then the rank of its state. */
export type Version = readonly [rev: number, rank: number];

export function versionOf(v: Visit): Version {
  return [v.rev ?? 0, STATE_RANK.get(v.state) ?? 0];
}

export function compareVersions(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1];
}

/** How long a visit lasted or has lasted so far, in seconds. */
function stayOf(v: Visit): number {
  return v.durationS ?? 0;
}

/** The newest time a visit tells of. */
export function lastSeen(v: Visit): number {
  return v.end === null ? shifted(v.start.getTime(), halfUp(stayOf(v) * 1000)) : v.end.getTime();
}

/** Orders visits by their end. */
export function byEnd(a: Visit, b: Visit): number {
  const end = (v: Visit): number => (v.end ?? v.start).getTime();
  return end(a) - end(b) || compareText(a.id, b.id);
}

/** The last whole step of the unit (`TICK_MS`) at or before a time. */
function lastTick(t: number): number {
  return t - (((t % TICK_MS) + TICK_MS) % TICK_MS);
}

function oneOf(ids: readonly string[], id: string, what: string): void {
  if (!ids.includes(id)) {
    throw new OutdoorsError("invalid_param", `${what} is ${ids.join(", ")}, not ${quoted(id)}`, { field: what });
  }
}

function found<T>(item: T | undefined, id: string, what: string): T {
  if (item !== undefined) return item;
  throw new OutdoorsError("not_found", `no ${what} ${quoted(id)}`, { status: 404, field: what });
}

function noData(message: string): OutdoorsError {
  return new OutdoorsError("no_data", message, { status: 404 });
}

function whose(place: string | null, stream: string | null): string {
  if (stream !== null) return `stream ${quoted(stream)} has`;
  return place === null ? "there is" : `place ${quoted(place)} has`;
}

function ms(t: Date | null): number | null {
  return t === null ? null : t.getTime();
}

function append<K, T>(lists: Map<K, T[]>, key: K, item: T): void {
  const list = lists.get(key);
  if (list === undefined) lists.set(key, [item]);
  else list.push(item);
}

function earliest(times: readonly number[]): number {
  return times.reduce((a, b) => Math.min(a, b));
}

function latest(times: readonly number[]): number {
  return times.reduce((a, b) => Math.max(a, b));
}

/** Whether a visit, a stop, a stay or a view holds a time; one without an end goes on. */
function isThere(part: { readonly start: Date | null; readonly end: Date | null }, t: number): boolean {
  return part.start !== null && part.start.getTime() <= t && (part.end === null || t <= part.end.getTime());
}

/** What a visit says about its object at a time: no position, but the rest. */
function objectOf(v: Visit, t: number): JsonObject {
  const stop = v.stops.find((s) => isThere(s, t));
  const seen = v.cameras.filter((c) => isThere(c, t));
  return {
    id: v.id,
    visit: v.id,
    kind: v.kind,
    type: v.type,
    label: v.label,
    type_sure: v.typeSure,
    description: v.description,
    position: null,
    heading_deg: null,
    size_m: null,
    speed_mps: null,
    state: stop === undefined ? "unknown" : "standing",
    since: stop === undefined ? null : iso(stop.start),
    seen: iso(seen.length ? t : lastView(v, t)),
    cameras: seen.map((c) => c.stream),
    tracks: Object.fromEntries(seen.flatMap((c) => c.tracks.slice(-1).map((track) => [c.stream, track]))),
    boxes: {},
    zones: [...new Set(v.zones.filter((z) => isThere(z, t)).map((z) => z.zone))],
    load: v.load === null ? null : v.load.raw,
    cargo: v.cargo === null ? null : v.cargo.raw,
  };
}

/** When a camera last saw a visit before a time; without any its start. */
function lastView(v: Visit, t: number): number {
  const ends = v.cameras.flatMap((c: CameraView) => (c.end !== null && c.end.getTime() <= t ? [c.end.getTime()] : []));
  return ends.length ? latest(ends) : v.start.getTime();
}
