/**
 * Simple mode: one object for a unit, results that describe themselves (SDK-DESIGN.md, 2).
 *
 * @module
 */
import { OutdoorsError } from "./errors.js";
import { throwIfAborted } from "./internal/abort.js";
import * as calls from "./internal/calls.js";
import type { Picture } from "./internal/calls.js";
import { collect, pages, wholeList } from "./internal/events.js";
import { countVisits, narrowed } from "./internal/history.js";
import { Link, type Wire } from "./internal/link.js";
import { follow, watch } from "./internal/live.js";
import { save } from "./internal/save.js";
import { checkPicture, onlyPlace, onlyStream, readKind, readKinds, readLimit } from "./internal/scope.js";
import { settingsOf } from "./internal/settings.js";
import type { AsyncStream } from "./internal/stream.js";
import { quoted } from "./internal/strings.js";
import { Writer } from "./internal/writer.js";
import { LOGGED } from "./messages.js";
import type { Alignment, Counts, Event, Now, Place, Root, Stream } from "./models.js";
import {
  named,
  type CallOptions,
  type ClientOptions,
  type CountsOptions,
  type EventsOptions,
  type FollowOptions,
  type MomentOptions,
  type PictureOptions,
  type PlaceOptions,
  type SaveOptions,
  type VisitsOptions,
} from "./options.js";
import { whereOf, type Where } from "./replay.js";
import { Results, VisitReport, Visits, filled } from "./report.js";
import type { Saved } from "./saved.js";
import { timeParam, timeWindow, type TimeLike } from "./times.js";

/**
 * A unit: what is in the yard now, and what was there before.
 *
 * ```ts
 * import { Yard } from "pdigger-outdoors-sdk";
 *
 * const yard = new Yard();
 * console.log((await yard.visits({ last: "2h" })).describe());
 * ```
 */
export class Yard {
  /** The unit's address. */
  readonly url: string;
  private readonly link: Link;
  private readonly within: Where = { place: null, stream: null };

  /**
   * @param url - The unit's address. Without it: the environment variable `PDIGGER_OUTDOORS_URL`, else
   * `http://outdoors-orin.local:8130`.
   */
  constructor(url?: string | null, options: ClientOptions = {}) {
    this.link = new Link(settingsOf(url, options));
    this.url = this.link.settings.url;
  }

  /** Closes all connections. Nothing can be asked any more. */
  close(): void {
    this.link.close();
  }

  // ---- narrowing ----------------------------------------------------------------------------------------------------
  /** The same yard, narrowed to one place: every call is about it. */
  place(place: string): Yard {
    return this.narrowedTo({ place, stream: null });
  }

  /** The same yard, narrowed to one camera or recording: every call is about what it saw. */
  stream(stream: string): Yard {
    return this.narrowedTo({ place: null, stream });
  }

  private narrowedTo(within: Where): Yard {
    return Object.assign(Object.create(Object.getPrototypeOf(this) as object) as Yard, this, { within });
  }

  /** The one place a call is about. */
  private async onePlace(wire: Wire, { place, stream }: Where): Promise<string> {
    if (place !== null) return place;
    const its = stream === null ? null : (await wire.ask(calls.getStream(stream))).place;
    return its ?? onlyPlace((await wire.ask(calls.listPlaces())).map((p) => p.id));
  }

  // ---- what there is ------------------------------------------------------------------------------------------------
  /** What the unit is. */
  async about({ signal }: CallOptions = {}): Promise<Root> {
    return this.link.ask(calls.getRoot(), signal);
  }

  /** The cameras and recordings. */
  async streams({ signal }: CallOptions = {}): Promise<Results<Stream>> {
    return this.link.run((wire) => this.listStreams(wire), signal);
  }

  private async listStreams(wire: Wire): Promise<Results<Stream>> {
    const { place, stream } = this.within;
    const all = await wire.ask(calls.listStreams({ place }));
    return filled(
      new Results<Stream>(),
      all.filter((s) => stream === null || s.id === stream),
    );
  }

  /** The places. */
  async places({ signal }: CallOptions = {}): Promise<Results<Place>> {
    const { place, stream } = this.within;
    const all = await this.link.ask(calls.listPlaces(), signal);
    return filled(
      new Results<Place>(),
      all.filter((p) => (place === null || p.id === place) && (stream === null || p.streams.includes(stream))),
    );
  }

  /** How a place's cameras are tied together. */
  alignment(options?: PlaceOptions): Promise<Alignment>;
  alignment(place: string, options?: CallOptions): Promise<Alignment>;
  async alignment(first?: string | PlaceOptions, more?: PlaceOptions): Promise<Alignment> {
    const { place, signal } = named("place", first, more);
    const where = whereOf(this.within, place);
    return this.link.run(async (wire) => wire.ask(calls.getAlignment(await this.onePlace(wire, where))), signal);
  }

  // ---- one moment ---------------------------------------------------------------------------------------------------
  /** What is at a place now. */
  now(options?: MomentOptions): Promise<Now>;
  now(place: string, options?: MomentOptions): Promise<Now>;
  async now(first?: string | MomentOptions, more?: MomentOptions): Promise<Now> {
    return this.moment(null, named("place", first, more));
  }

  /** What was at a place at a time, such as `"2026-11-06T09:30:00Z"`, `"-15m"` or a `Date`. */
  at(time: TimeLike, options?: MomentOptions): Promise<Now>;
  at(time: TimeLike, place: string, options?: MomentOptions): Promise<Now>;
  async at(time: TimeLike, first?: string | MomentOptions, more?: MomentOptions): Promise<Now> {
    return this.moment(timeParam(time, "at"), named("place", first, more));
  }

  private moment(at: string | null, { place, kind, signal }: MomentOptions): Promise<Now> {
    const where = whereOf(this.within, place);
    const wanted = readKind(kind);
    return this.link.run(async (wire) => {
      const here = await this.onePlace(wire, where);
      const now = await wire.ask(calls.getNamedNow(here, { at, kind: wanted }, await wire.names()));
      return narrowed(now, null, where.stream);
    }, signal);
  }

  /** What is at a place, about once a second, for as long as you read on. */
  watch(options?: MomentOptions): AsyncStream<Now>;
  watch(place: string, options?: MomentOptions): AsyncStream<Now>;
  watch(first?: string | MomentOptions, more?: MomentOptions): AsyncStream<Now> {
    const { place, kind, signal } = named("place", first, more);
    const where = whereOf(this.within, place);
    const wanted = readKind(kind);
    return this.link.stream(
      async (wire) => watch(wire, await this.onePlace(wire, where), wanted, where.stream),
      signal,
    );
  }

  // ---- visits -------------------------------------------------------------------------------------------------------
  /**
   * The visits of a stretch of time, oldest first: `since` and `until`, or `last: "2h"`, or `day: "2026-11-06"`; without
   * any of them, all there are.
   */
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
    const [from, to] = timeWindow(window);
    const most = readLimit(limit);
    const call = calls.listVisits({
      ...whereOf(this.within, place, stream),
      kind: readKind(kind),
      type,
      load,
      state,
      zone,
      complete,
      minS,
      from,
      to,
      order: most === null ? "asc" : "desc",
    });
    return this.link.run(async (wire) => {
      const found = await collect(pages(wire, call, most));
      if (most !== null) found.reverse();
      const kept = found.filter((v) => typeof state === "string" || v.state !== "merged");
      const names = await wire.names();
      return filled(
        new Visits(),
        kept.map((v) => new VisitReport(v, names)),
      );
    }, signal);
  }

  /** One visit. */
  async visit(id: string, { signal }: CallOptions = {}): Promise<VisitReport> {
    return this.link.run(
      async (wire) => new VisitReport(await wire.ask(calls.getVisit(id)), await wire.names()),
      signal,
    );
  }

  /**
   * A report of every visit as it closes, for as long as you read on (with `zone` only of those that were in it). With
   * `since` (a time, or `"-2h"`) the stored ones come first, then live ones: none missing, none twice.
   */
  follow(options?: FollowOptions): AsyncStream<VisitReport>;
  follow(place: string, options?: FollowOptions): AsyncStream<VisitReport>;
  follow(first?: string | FollowOptions, more?: FollowOptions): AsyncStream<VisitReport> {
    const { place, stream, kind = "vehicle", zone, since, signal } = named("place", first, more);
    const [from] = timeWindow({ since });
    const ask = { ...whereOf(this.within, place, stream), kind: readKind(kind), zone, since: from };
    return this.link.stream((wire) => follow(wire, ask), signal);
  }

  // ---- events and counts --------------------------------------------------------------------------------------------
  /** What happened in a stretch of time, oldest first. */
  events(options?: EventsOptions): Promise<Results<Event>>;
  events(place: string, options?: EventsOptions): Promise<Results<Event>>;
  async events(first?: string | EventsOptions, more?: EventsOptions): Promise<Results<Event>> {
    const { place, stream, visit, kind, limit, signal, ...window } = named("place", first, more);
    const [from, to] = timeWindow(window);
    const most = readLimit(limit);
    const order = most === null ? "asc" : "desc";
    const ask = { ...whereOf(this.within, place, stream), visit, kind, from, to, order };
    return this.link.run(async (wire) => {
      const found = await collect(pages(wire, calls.listEvents(ask, await wire.names()), most));
      if (most !== null) found.reverse();
      return filled(new Results<Event>(), found);
    }, signal);
  }

  /**
   * How many came and left, in all and by the hour (`bucket: "day"`: by the day; also when there would be over 1000 hours).
   * Of a yard narrowed to a stream, the visits that stream saw.
   */
  counts(options?: CountsOptions): Promise<Counts>;
  counts(place: string, options?: CountsOptions): Promise<Counts>;
  async counts(first?: string | CountsOptions, more?: CountsOptions): Promise<Counts> {
    const { place, kind: said = "vehicle", zone, minS, bucket = null, signal, ...window } = named("place", first, more);
    const where = whereOf(this.within, place);
    const [from, to] = timeWindow(window);
    const kind = readKind(said);
    const { stream } = where;
    const ask = { kind, zone, minS, from, to };
    if (stream === null) return this.link.ask(calls.getCounts({ ...ask, place: where.place, bucket }), signal);
    return this.link.run(async (wire) => {
      const { items, start, end } = await wholeList(wire, calls.listVisits({ ...ask, stream }));
      if (start === null || end === null) {
        throw new OutdoorsError("no_data", `stream ${quoted(stream)} has no data yet`);
      }
      const here = await this.onePlace(wire, where);
      return countVisits(items, here, kind, { start: start.getTime(), end: end.getTime() }, bucket);
    }, signal);
  }

  // ---- pictures and recordings --------------------------------------------------------------------------------------
  /** A picture: of a stream, the newest or the one nearest to `at`; or of a visit. */
  picture(options?: PictureOptions): Promise<Picture>;
  picture(stream: string, options?: PictureOptions): Promise<Picture>;
  async picture(first?: string | PictureOptions, more?: PictureOptions): Promise<Picture> {
    const { stream, at: said, visit, when, signal } = named("stream", first, more);
    checkPicture(stream, said, visit, when);
    if (typeof visit === "string") return this.link.ask(calls.getVisitPicture(visit, when), signal);
    const at = said === undefined || said === null ? null : timeParam(said, "at");
    return this.link.run(async (wire) => {
      const its = stream ?? (this.within.stream || onlyStream((await this.listStreams(wire)).map((s) => s.id)));
      return wire.ask(calls.getStreamPicture(its, at));
    }, signal);
  }

  /** Writes the history of a stretch of time to a file that `Replay.open` reads (gzip when it ends in `.gz`; Node). */
  async save(path: string | URL, options: SaveOptions = {}): Promise<Saved> {
    const { place: said, kinds: wanted, signal, ...window } = options;
    const [from, to] = timeWindow(window);
    const kinds = readKinds(wanted, LOGGED);
    const where = whereOf(this.within, said);
    const place =
      where.stream === null ? where.place : await this.link.run((wire) => this.onePlace(wire, where), signal);
    throwIfAborted(signal); // before the file is begun
    return Writer.whole(
      path,
      this.link.stream((wire) => save(wire, { place, from, to, kinds }), signal),
    );
  }
}
