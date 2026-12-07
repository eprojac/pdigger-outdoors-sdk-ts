/**
 * `attach`: gets what the views draw from a unit or a recording, and keeps them current.
 *
 * At a moment (`at`) it asks once: what was there then and a little before (the trails), the cameras' boxes and
 * pictures then, and the events of the stretch before. Without a moment it shows what is there now and goes on, for as
 * long as the source does: in simple mode (a `Yard` or a `Replay`) with `watch` (what is there, about once a second) and
 * `follow` (every visit as it ends), in advanced mode (an `OutdoorsClient`) with `live` (what is there, visits and events
 * as they happen) and each camera's frames.
 *
 * @module
 */
import { OutdoorsClient } from "../client.js";
import { OutdoorsError } from "../errors.js";
import { throwIfAborted } from "../internal/abort.js";
import type { Picture } from "../internal/calls.js";
import { checkEvery } from "../internal/frames.js";
import { narrowed } from "../internal/history.js";
import { onlyPlace, readKind } from "../internal/scope.js";
import { NowMessage } from "../messages.js";
import { Now, type Event, type Frame, type Place, type Stream } from "../models.js";
import type { Kind } from "../options.js";
import type { Replay } from "../replay.js";
import { NO_NAMES, Names } from "../text.js";
import type { TimeLike } from "../times.js";
import type { Yard } from "../yard.js";
import type { Focus } from "./colors.js";
import type { FeedItem } from "./feed.js";
import { OverlayCanvas } from "./overlay.js";
import { firstCamera, positionOf, type Point } from "./place.js";

/** What the views are shown: a place at one moment, as `attach` gathered it. */
export interface Moment {
  /** The place: its zones, gates and cameras; null when the source does not list it. */
  readonly place: Place | null;
  /** The place's streams, by id: what its cameras are called. */
  readonly streams: ReadonlyMap<string, Stream>;
  /** What is there. */
  readonly now: Now | null;
  /** The cameras' frames of that moment, by stream: the unit's boxes in their pictures (advanced mode). */
  readonly frames: ReadonlyMap<string, Frame>;
  /** The cameras' pictures of that moment, by stream. */
  readonly pictures: ReadonlyMap<string, CanvasImageSource>;
  /** Where each object has been, by object id: points in the place's coordinates, oldest first, ending where it is. */
  readonly trails: ReadonlyMap<string, readonly Point[]>;
  /** What happened since the moment shown before, oldest first: events, live messages, visits that ended. */
  readonly news: readonly FeedItem[];
  /** The chosen visits: each view colours them as its colours say (see `Focus`). */
  readonly focus: Focus | null;
}

/** Anything that shows moments: the views of this module, or your own. */
export interface View {
  show(moment: Moment): void;
}

/** Options of {@link attach}. */
export interface AttachOptions {
  /** The place (its id). Without it: the only place there is. */
  place?: string | null;
  /** A moment, such as `"2026-11-12T05:25:40Z"` or `"-5m"`: shown once. Without it: now, and on. */
  at?: TimeLike | null;
  /** `vehicle`, `person` or `all` (the default). */
  kind?: Kind | null;
  /** The chosen visits: bold, in their colours, with a label. */
  focus?: Focus | null;
  /** The cameras whose boxes and pictures are asked for. Without it: the camera of each `OverlayCanvas` among the views. */
  streams?: readonly string[] | null;
  /** Ask for the cameras' pictures (true). */
  pictures?: boolean;
  /** How long a trail is, in seconds (20). At a moment, what was there is asked for every 2 s before it. 0: none. */
  trailS?: number;
  /** At a moment: the events of so many seconds before it go to the feed (600). */
  feedS?: number;
  /** Without a moment: what happened since then comes first (a time, or `"-10m"`). */
  since?: TimeLike | null;
  /**
   * Without a moment, in advanced mode: at least so many seconds between a camera's frames (1), from 0 to 86400;
   * anything else fails `done` with `invalid_param` before anything is asked.
   */
  every?: number;
  /**
   * Makes a picture something a canvas draws. The default: `createImageBitmap`, where there is one (in browsers);
   * elsewhere pictures are not drawn.
   */
  image?: (picture: Picture) => Promise<CanvasImageSource | null> | CanvasImageSource | null;
  /** Called after the views were shown a moment. */
  onUpdate?: (moment: Moment) => void;
  signal?: AbortSignal;
}

/** A running attachment. */
export interface Attachment {
  /** Settles when the source ends or `stop()` is called (resolves), or when asking fails (rejects). */
  readonly done: Promise<void>;
  /** How many moments the views were shown. */
  readonly count: number;
  /** The moment shown last; null before the first. */
  readonly moment: Moment | null;
  /** Chooses other visits, and shows the last moment again with them. */
  setFocus(focus: Focus | null): void;
  /** Stops asking, and closes what is open. */
  stop(): void;
}

/** What `attach` asks a source: the same for simple and advanced mode. */
interface Source {
  /** True: boxes and pictures come with each camera's frames. False: with what is there. */
  readonly framed: boolean;
  /** The place, its streams, and what is there at the moment (else now). */
  start(): Promise<{ place: Place | null; streams: Stream[]; now: Now }>;
  at(time: Date): Promise<Now>;
  /** A camera's frame nearest to a time; null in simple mode. */
  frame(stream: string, time: Date): Promise<Frame | null>;
  /** A camera's picture nearest to a time, else its newest. */
  picture(stream: string, time: Date | null): Promise<Picture>;
  /** The events of a stretch, oldest first: the newest so many. */
  events(since: Date, until: Date): Promise<Event[]>;
  /** Goes on: what is there, news and frames, as they come; ends when the source ends. */
  live(sink: Sink, streams: readonly string[]): Promise<unknown>;
}

interface Sink {
  now(now: Now): Promise<void>;
  news(item: FeedItem): void;
  frame(stream: string, frame: Frame): Promise<void>;
}

/** Reads a stream to its end, handing on each item (and waiting for what is done with it). */
async function each<T>(items: AsyncIterable<T>, use: (item: T) => unknown): Promise<void> {
  for await (const item of items) await use(item);
}

/** What a source says; null where it has no data (before its first, in a gap, or a recording saved without it). */
async function orNone<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof OutdoorsError && e.code === "no_data") return null;
    throw e;
  }
}

/** The step between the moments of a trail that is asked for, in milliseconds. */
const TRAIL_STEP_MS = 2000;
/** How many events go to the feed at most, at a moment. */
const FEED_MOST = 200;

type Simple = Pick<Yard, "places" | "streams" | "at" | "now" | "watch" | "follow" | "events" | "picture">;

function simple(source: Simple, options: AttachOptions, signal: AbortSignal): Source {
  const kind = options.kind ?? "all";
  let place = options.place ?? null;
  return {
    framed: false,
    async start() {
      const at = options.at ?? null;
      const asked = { place, kind, signal };
      const now = await (at === null ? source.now(asked) : source.at(at, asked));
      place = now.place;
      const places = await source.places({ signal });
      const streams = await source.streams({ signal });
      return {
        place: places.find((p) => p.id === place) ?? null,
        streams: streams.filter((s) => s.place === place),
        now,
      };
    },
    at: (time) => source.at(time, { place, kind, signal }),
    frame: async () => null,
    picture: (stream, time) => source.picture(stream, { at: time, signal }),
    events: async (since, until) => [...(await source.events({ place, since, until, limit: FEED_MOST, signal }))],
    live: (sink) => {
      // both are made before either is read, so one that is refused leaves none open
      const nows = source.watch({ place, kind, signal });
      const reports = source.follow({ place, kind, since: options.since, signal });
      return Promise.all([each(nows, (now) => sink.now(now)), each(reports, (report) => sink.news(report))]);
    },
  };
}

function advanced(client: OutdoorsClient, options: AttachOptions, signal: AbortSignal): Source {
  let place = "";
  let kind: string | null = null;
  let names = NO_NAMES;
  /** What is there at a time (else now), with what the place's zones and gates are called. */
  const nowAt = async (at: TimeLike | null | undefined): Promise<Now> =>
    Now.read((await client.api.getNow(place, { at, kind, signal })).raw, names);
  return {
    framed: true,
    async start() {
      if ((options.at ?? null) === null) checkEvery(options.every); // as frames take it, before anything is asked
      kind = readKind(options.kind);
      place = options.place ?? onlyPlace((await client.api.listPlaces({ signal })).map((p) => p.id));
      const found = await client.api.getPlace(place, { signal });
      const streams = await client.api.listStreams({ place, signal });
      names = Names.of([found], streams);
      return { place: found, streams: [...streams], now: await nowAt(options.at) };
    },
    at: nowAt,
    async frame(stream, time) {
      const t = time.getTime();
      const near = (f: Frame): number => Math.abs(f.time.getTime() - t);
      let best: Frame | null = null;
      for await (const f of client.streams.history(stream, { since: t / 1000 - 1, until: t / 1000 + 1, signal })) {
        if (best === null || near(f) < near(best)) best = f;
      }
      return best;
    },
    picture: (stream, time) => client.streams.picture(stream, { at: time, signal }),
    async events(since, until) {
      const found: Event[] = [];
      for await (const e of client.events({ place, since, until, order: "desc", limit: FEED_MOST, signal })) {
        found.unshift(e);
      }
      return found;
    },
    live: (sink, streams) => {
      const messages = client.live({ place, kinds: ["now", "visit", "event"], since: options.since, signal });
      const cameras = streams.map((s) => [s, client.streams.frames(s, { every: options.every ?? 1, signal })] as const);
      return Promise.all([
        each(messages, (m) => (m instanceof NowMessage ? sink.now(narrowed(m.now, kind, null)) : sink.news(m))),
        ...cameras.map(([stream, items]) => each(items, (f) => sink.frame(stream, f))),
      ]);
    },
  };
}

/** A picture as `createImageBitmap` makes it, where there is one (browsers); else none. */
async function bitmap(picture: Picture): Promise<CanvasImageSource | null> {
  if (typeof globalThis.createImageBitmap !== "function") return null;
  return globalThis.createImageBitmap(new Blob([picture.jpeg as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
}

/** Where objects have been: their positions of the last so many milliseconds, by object. */
class Trails {
  private readonly seen = new Map<string, { t: number; at: Point }[]>();

  constructor(private readonly ms: number) {}

  /** What is there at a time: the points before it that are not too old stay (all, when time goes back, are gone). */
  add(now: Now): void {
    if (now.time === null || this.ms <= 0) return;
    const t = now.time.getTime();
    for (const [id, points] of this.seen) {
      const kept = points.filter((p) => p.t >= t - this.ms && p.t < t);
      if (kept.length) this.seen.set(id, kept);
      else this.seen.delete(id);
    }
    for (const o of now.objects) {
      const at = positionOf(o);
      if (at !== null) this.seen.set(o.id, [...(this.seen.get(o.id) ?? []), { t, at }]);
    }
  }

  /** The trails, by object. */
  get points(): Map<string, Point[]> {
    return new Map([...this.seen].map(([id, points]) => [id, points.map((p) => p.at)]));
  }
}

/**
 * Shows views what a unit (a `Yard`, or an `OutdoorsClient` in advanced mode) or a recording (a `Replay`) says of a
 * place: at a moment, once; else now, and on, until the source ends or `stop()` is called.
 *
 * ```ts
 * const shown = attach([map, overlay, feed], new OutdoorsClient(location.origin), { place: "weighbridge" });
 * ```
 */
export function attach(
  views: View | readonly View[],
  source: Yard | Replay | OutdoorsClient,
  options: AttachOptions = {},
): Attachment {
  const list: readonly View[] = Array.isArray(views) ? views : [views as View];
  const controller = new AbortController();
  const { signal } = controller;
  const given = options.signal ?? new AbortController().signal;
  const once = (options.at ?? null) !== null;
  const ask = source instanceof OutdoorsClient ? advanced(source, options, signal) : simple(source, options, signal);
  const image = options.image ?? bitmap;
  const withPictures = options.pictures ?? true;
  const trailMs = (options.trailS ?? 20) * 1000;
  const trails = new Trails(trailMs);
  let focus = options.focus ?? null;
  let place: Place | null = null;
  let streams = new Map<string, Stream>();
  let now: Now | null = null;
  const frames = new Map<string, Frame>();
  const pictures = new Map<string, CanvasImageSource>();
  /** Pictures that no view draws once the next moment is shown. */
  let retired: CanvasImageSource[] = [];
  let news: FeedItem[] = [];
  let count = 0;
  let moment: Moment | null = null;

  /** Closes bitmaps that the default `image` made (one that the caller makes is the caller's). */
  const close = (made: Iterable<CanvasImageSource>): void => {
    if (options.image === undefined) for (const one of made) (one as ImageBitmap).close();
  };
  const halt = (reason: unknown): void => {
    controller.abort(reason);
    close([...pictures.values(), ...retired]);
    pictures.clear();
    retired = [];
    if (moment !== null) moment = { ...moment, pictures: new Map() };
  };
  const stopWith = (): void => halt(given.reason);
  if (given.aborted) stopWith();
  else given.addEventListener("abort", stopWith, { once: true });

  const show = (): void => {
    moment = {
      place,
      streams,
      now,
      frames: new Map(frames),
      pictures: new Map(pictures),
      trails: trails.points,
      news,
      focus,
    };
    news = [];
    for (const view of list) view.show(moment);
    close(retired); // the views draw the new ones now
    retired = [];
    count++;
    options.onUpdate?.(moment);
  };
  /** A camera's picture of a time (without one: its newest); none when the source has none. */
  const pictureOf = async (stream: string, time: Date | null): Promise<void> => {
    if (!withPictures) return;
    let made: CanvasImageSource | null = null;
    try {
      made = await image(await ask.picture(stream, time));
    } catch (e) {
      if (!(e instanceof OutdoorsError)) throw e;
    }
    if (signal.aborted) close(made === null ? [] : [made]); // too late: nothing draws it,
    throwIfAborted(signal); // nor is a moment shown
    const before = pictures.get(stream);
    if (before !== undefined && before !== made) retired.push(before);
    if (made === null) pictures.delete(stream);
    else pictures.set(stream, made);
  };
  /** The cameras' frames and pictures of a time (of a moment without a time: the newest pictures). */
  const gather = async (cameras: readonly string[], time: Date | null): Promise<void> => {
    for (const stream of cameras) {
      const f = time === null ? null : await ask.frame(stream, time);
      if (f !== null) frames.set(stream, f);
      await pictureOf(stream, f?.time ?? time);
    }
  };

  const done = (async () => {
    try {
      const first = await ask.start();
      ({ place, now } = first);
      streams = new Map(first.streams.map((s) => [s.id, s]));
      const named =
        options.streams ?? list.flatMap((v) => (v instanceof OverlayCanvas ? [v.stream ?? firstCamera(place)] : []));
      const cameras = [...new Set(named.filter((s): s is string => s !== null))];
      const time = now.time;
      if (once && time !== null) {
        const t = time.getTime();
        for (let back = Math.floor(trailMs / TRAIL_STEP_MS); back >= 1; back--) {
          const then = await orNone(() => ask.at(new Date(t - back * TRAIL_STEP_MS))); // none before the first data
          if (then !== null) trails.add(then);
        }
        news = (await orNone(() => ask.events(new Date(t - (options.feedS ?? 600) * 1000), time))) ?? [];
      }
      trails.add(now);
      await gather(cameras, time);
      show();
      if (once) return;
      await ask.live(
        {
          async now(n) {
            now = n;
            trails.add(n);
            if (!ask.framed) for (const stream of cameras) await pictureOf(stream, n.time);
            show();
          },
          news(item) {
            news.push(item);
            show();
          },
          async frame(stream, f) {
            frames.set(stream, f);
            await pictureOf(stream, f.time);
            show();
          },
        },
        cameras,
      );
    } catch (e) {
      if (!signal.aborted) throw e;
    } finally {
      controller.abort();
      given.removeEventListener("abort", stopWith);
    }
  })();
  return {
    done,
    get count() {
      return count;
    },
    get moment() {
      return moment;
    },
    setFocus(chosen) {
      focus = chosen;
      if (moment !== null) show();
    },
    stop: () => halt(new DOMException("stopped", "AbortError")),
  };
}
