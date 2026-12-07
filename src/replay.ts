/**
 * Simple mode without a unit: the same questions, answered from a recording (SDK-DESIGN.md, 7.3).
 *
 * @module
 */
import { OutdoorsError } from "./errors.js";
import type { Picture } from "./internal/calls.js";
import { History, checkMinS, checkState, lastSeen, narrowed, wantsVisit } from "./internal/history.js";
import { throwIfAborted } from "./internal/abort.js";
import type { JsonObject } from "./internal/json.js";
import { onlyPlace, readKind, readLimit } from "./internal/scope.js";
import { AsyncStream } from "./internal/stream.js";
import { NowMessage, type Message } from "./messages.js";
import { Counts, type Alignment, type Event, type Now, type Place, type Stream } from "./models.js";
import {
  named,
  type CallOptions,
  type CountsOptions,
  type EventsOptions,
  type FollowOptions,
  type MomentOptions,
  type PictureOptions,
  type PlaceOptions,
  type VisitsOptions,
} from "./options.js";
import {
  readRecording,
  recordingOf,
  sourceName,
  type ReadOptions,
  type Recording,
  type RecordingHeader,
  type RecordingSource,
} from "./recording.js";
import { Results, VisitReport, Visits, filled, type Described, type Summary } from "./report.js";
import { describeRecording, type RecordingFacts } from "./text.js";
import { iso, timeParam, timeWindow, type TimeLike } from "./times.js";

type Role = "from" | "to" | "at" | "since";

/** What a call is about. */
export interface Where {
  readonly place: string | null;
  readonly stream: string | null;
}

/**
 * A recording, with the calls of a `Yard`.
 *
 * ```ts
 * import { Replay } from "pdigger-outdoors-sdk";
 *
 * const replay = await Replay.open("yard.ndjson");
 * console.log((await replay.visits()).describe());
 * ```
 */
export class Replay implements Described {
  /** Where it was read from. */
  readonly source: string;
  /** @internal */
  readonly history: History;
  private readonly recording: Recording;
  private readonly within: Where;

  private constructor(recording: Recording, source: string, history: History, within: Where) {
    this.recording = recording;
    this.source = source;
    this.history = history;
    this.within = within;
  }

  /** A recording that was read already (see `readRecording`). */
  static of(recording: Recording, source = "recording"): Replay {
    const history = new History(recording.header, true);
    history.add(recording.messages);
    return new Replay(recording, source, history, { place: null, stream: null });
  }

  /** A recording in a file (Node), at an `http(s)` address, or as bytes; plain or gzip. */
  static async open(source: RecordingSource, options: ReadOptions = {}): Promise<Replay> {
    return Replay.of(await readRecording(source, options), sourceName(source));
  }

  /** A recording that is in memory already, as its lines. */
  static ofLines(lines: Iterable<string>): Replay {
    return Replay.of(recordingOf(lines));
  }

  /** The recording's first line. */
  get header(): RecordingHeader | null {
    return this.recording.header;
  }

  /** All its messages, in the order of the log. */
  get messages(): Message[] {
    return [...this.recording.messages];
  }

  /** How many lines were no message. */
  get skipped(): number {
    return this.recording.skipped;
  }

  /** One line of plain English. */
  describe(): string {
    return describeRecording(this.facts());
  }

  /** The same as data. */
  toDict(): JsonObject {
    const f = this.facts();
    return {
      unit_id: f.unitId,
      unit_name: f.unitName,
      places: f.places,
      streams: f.streams,
      messages: f.messages,
      visits: f.visits,
      start: f.start === null ? null : iso(f.start),
      end: f.end === null ? null : iso(f.end),
    };
  }

  /** What `JSON.stringify` writes. */
  toJSON(): JsonObject {
    return this.toDict();
  }

  private facts(): RecordingFacts {
    const { header, history } = this;
    return {
      unitId: header === null ? null : header.unitId,
      unitName: header === null ? null : header.unitName,
      places: history.places().length,
      streams: history.streams().length,
      messages: this.recording.messages.length,
      visits: history.allVisits().filter((v) => v.state !== "merged").length,
      ...this.span(),
    };
  }

  private span(): { start: Date | null; end: Date | null } {
    try {
      const { start, end } = this.history.bounds();
      return { start: new Date(start), end: new Date(end) };
    } catch {
      return { start: null, end: null };
    }
  }

  // ---- narrowing ----------------------------------------------------------------------------------------------------
  /** The same recording, narrowed to one place. A `not_found` error when it does not have it. */
  place(place: string): Replay {
    this.history.place(place);
    return new Replay(this.recording, this.source, this.history, { place, stream: null });
  }

  /** The same recording, narrowed to one camera. A `not_found` error when it does not have it. */
  stream(stream: string): Replay {
    this.history.stream(stream);
    return new Replay(this.recording, this.source, this.history, { place: null, stream });
  }

  /**
   * What a call is about: its own arguments, else what this replay is narrowed to (as `Yard`; nothing is looked up yet:
   * the arguments are checked first, in the order a `Yard` checks them).
   */
  private where(place: string | null | undefined, stream?: string | null): Where {
    return whereOf(this.within, place, stream);
  }

  private onePlace({ place, stream }: Where): string {
    if (place !== null) return place;
    const its = stream === null ? null : this.history.stream(stream).place;
    return its ?? onlyPlace(this.history.places().map((p) => p.id));
  }

  private time(text: string | null, role: Role, { place, stream }: Where): number | null {
    return text === null ? null : this.history.time(text, role, place, stream);
  }

  /** The times of a window (`timeWindow` checked them already), as the unit works them out. */
  private interval(from: string | null, to: string | null, where: Where): { start: number | null; end: number | null } {
    const [start, end] = [this.time(from, "from", where), this.time(to, "to", where)];
    if (start !== null && end !== null && start > end) {
      throw new OutdoorsError("invalid_param", `from (${iso(start)}) is after to (${iso(end)})`, { field: "from" });
    }
    return { start, end };
  }

  // ---- what there is ------------------------------------------------------------------------------------------------
  /** The cameras and recordings. */
  async streams({ signal }: CallOptions = {}): Promise<Results<Stream>> {
    throwIfAborted(signal);
    const { place, stream } = this.within;
    const all = this.history.streams();
    return filled(
      new Results<Stream>(),
      all.filter((s) => (place === null || s.place === place) && (stream === null || s.id === stream)),
    );
  }

  /** The places. */
  async places({ signal }: CallOptions = {}): Promise<Results<Place>> {
    throwIfAborted(signal);
    const { place, stream } = this.within;
    const all = this.history.places();
    return filled(
      new Results<Place>(),
      all.filter((p) => (place === null || p.id === place) && (stream === null || p.streams.includes(stream))),
    );
  }

  /** How a place's cameras were tied together at the end. */
  alignment(options?: PlaceOptions): Promise<Alignment>;
  alignment(place: string, options?: CallOptions): Promise<Alignment>;
  async alignment(first?: string | PlaceOptions, more?: PlaceOptions): Promise<Alignment> {
    const { place, signal } = named("place", first, more);
    throwIfAborted(signal);
    const here = this.onePlace(this.where(place));
    this.history.place(here);
    return this.history.alignment(here);
  }

  // ---- one moment ---------------------------------------------------------------------------------------------------
  /** What was at a place at the end of the recording. */
  now(options?: MomentOptions): Promise<Now>;
  now(place: string, options?: MomentOptions): Promise<Now>;
  async now(first?: string | MomentOptions, more?: MomentOptions): Promise<Now> {
    const { place, kind, signal } = named("place", first, more);
    throwIfAborted(signal);
    const wanted = readKind(kind);
    const where = this.where(place);
    return this.history.now(this.onePlace(where), wanted, where.stream);
  }

  /** What was at a place at a time (`"-15m"` counts from the end of the recording). */
  at(time: TimeLike, options?: MomentOptions): Promise<Now>;
  at(time: TimeLike, place: string, options?: MomentOptions): Promise<Now>;
  async at(time: TimeLike, first?: string | MomentOptions, more?: MomentOptions): Promise<Now> {
    const { place, kind, signal } = named("place", first, more);
    throwIfAborted(signal);
    const where = this.where(place);
    const [wanted, text] = [readKind(kind), timeParam(time, "at")];
    const here = this.onePlace(where);
    this.history.place(here);
    return this.history.at(here, this.history.time(text, "at", here), wanted, where.stream);
  }

  /** The recorded `now` pictures of a place, in their order (only a recording of live messages has them). */
  watch(options?: MomentOptions): AsyncStream<Now>;
  watch(place: string, options?: MomentOptions): AsyncStream<Now>;
  watch(first?: string | MomentOptions, more?: MomentOptions): AsyncStream<Now> {
    const { place, kind, signal } = named("place", first, more);
    const where = this.where(place);
    const wanted = readKind(kind);
    const here = this.onePlace(where);
    this.history.place(here);
    const nows = this.recording.messages.flatMap((m) => (m instanceof NowMessage && m.now.place === here ? m.now : []));
    return oneByOne(nows, (now) => narrowed(now, wanted, where.stream), signal);
  }

  // ---- visits -------------------------------------------------------------------------------------------------------
  /** The visits of a stretch of time, oldest first (see `Yard.visits`). */
  visits(options?: VisitsOptions): Promise<Visits>;
  visits(place: string, options?: VisitsOptions): Promise<Visits>;
  async visits(first?: string | VisitsOptions, more?: VisitsOptions): Promise<Visits> {
    const {
      place,
      stream,
      kind = "vehicle",
      type,
      load,
      zone,
      state,
      complete,
      minS,
      limit,
      signal,
      ...window
    } = named("place", first, more);
    throwIfAborted(signal);
    const where = this.where(place, stream);
    const [from, to] = timeWindow(window);
    const [most, wanted] = [readLimit(limit), readKind(kind)];
    this.history.check(where.place, where.stream);
    checkState(state);
    checkMinS(minS);
    const ask = { ...where, kind: wanted, type, load, zone, state, complete, minS };
    const found = this.history.visits({ ...ask, ...this.interval(from, to, where) });
    return filled(
      new Visits(),
      newest(found, most).map((v) => new VisitReport(v, this.history.names)),
    );
  }

  /** One visit. */
  async visit(id: string, { signal }: CallOptions = {}): Promise<VisitReport> {
    throwIfAborted(signal);
    return new VisitReport(this.history.visit(id), this.history.names);
  }

  /** A report of every visit that closed, in the order they ended; with `since` only those that ended later. */
  follow(options?: FollowOptions): AsyncStream<VisitReport>;
  follow(place: string, options?: FollowOptions): AsyncStream<VisitReport>;
  follow(first?: string | FollowOptions, more?: FollowOptions): AsyncStream<VisitReport> {
    const { place, stream, kind = "vehicle", zone, since, signal } = named("place", first, more);
    const where = this.where(place, stream);
    const [text, kinds] = [since === null || since === undefined ? null : timeParam(since, "since"), readKind(kind)];
    this.history.check(where.place, where.stream);
    const ask = { ...where, kind: kinds, zone };
    const start = this.time(text, "since", where);
    const closed = this.history
      .closings()
      .filter((v) => wantsVisit(ask, v) && (start === null || lastSeen(v) >= start));
    return oneByOne(closed, (v) => new VisitReport(v, this.history.names), signal);
  }

  /** All visits in a few lines. */
  async summary(options: CallOptions = {}): Promise<Summary> {
    return (await this.visits({ ...options, kind: "all" })).summary();
  }

  // ---- events and counts --------------------------------------------------------------------------------------------
  /** What happened in a stretch of time, oldest first (see `Yard.events`). */
  events(options?: EventsOptions): Promise<Results<Event>>;
  events(place: string, options?: EventsOptions): Promise<Results<Event>>;
  async events(first?: string | EventsOptions, more?: EventsOptions): Promise<Results<Event>> {
    const { place, stream, visit, kind, limit, signal, ...window } = named("place", first, more);
    throwIfAborted(signal);
    const where = this.where(place, stream);
    const [from, to] = timeWindow(window);
    const most = readLimit(limit);
    this.history.check(where.place, where.stream);
    const found = this.history.events({ ...where, visit, kind, ...this.interval(from, to, where) });
    return filled(new Results<Event>(), newest(found, most));
  }

  /** How many came and left, in all and by the hour (`bucket: "day"`: by the day; also when there would be over 1000 hours). */
  counts(options?: CountsOptions): Promise<Counts>;
  counts(place: string, options?: CountsOptions): Promise<Counts>;
  async counts(first?: string | CountsOptions, more?: CountsOptions): Promise<Counts> {
    const { place, kind = "vehicle", zone, minS, bucket = null, signal, ...window } = named("place", first, more);
    throwIfAborted(signal);
    const where = this.where(place);
    const [from, to] = timeWindow(window);
    const wanted = readKind(kind);
    this.history.check(where.place, where.stream);
    const ask = { ...this.interval(from, to, where), kind: wanted, zone, minS };
    if (where.place !== null || where.stream === null) {
      return this.history.counts({ ...ask, place: where.place }, bucket);
    }
    const counts = this.history.counts({ ...ask, stream: where.stream }, bucket);
    return Counts.read({ ...counts.raw, place: this.onePlace(where) });
  }

  /** A recording holds no pictures: always a `no_data` error. */
  picture(options?: PictureOptions): Promise<Picture>;
  picture(stream: string, options?: PictureOptions): Promise<Picture>;
  async picture(first?: string | PictureOptions, more?: PictureOptions): Promise<Picture> {
    throwIfAborted(named("stream", first, more).signal);
    throw new OutdoorsError("no_data", "a recording holds no pictures");
  }
}

/** What a call is about: its own place and stream, else what the yard is narrowed to. */
export function whereOf(within: Where, place: string | null | undefined, stream?: string | null): Where {
  if ((place ?? stream ?? null) === null) return within;
  return { place: place ?? within.place, stream: stream ?? null };
}

function newest<T>(items: T[], limit: number | null): T[] {
  return limit === null ? items : items.slice(-limit);
}

/** Items that are there already, one by one. */
function oneByOne<A, B>(items: readonly A[], read: (item: A) => B, signal: AbortSignal | undefined): AsyncStream<B> {
  return new AsyncStream(async function* () {
    for (const item of items) yield read(item);
  }, signal);
}
