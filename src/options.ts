/**
 * What clients and their calls take. Everything may be left out.
 *
 * @module
 */
import type { FetchLike, Sleep } from "./internal/defaults.js";
import type { TimeLike, Window } from "./times.js";

/** Takes the SDK's notes: what it tries again (`debug`), and what was lost or broke (`warning`). */
export type Log = (level: "debug" | "warning", message: string) => void;

/** How `Yard` and `OutdoorsClient` talk to their unit. */
export interface ClientOptions {
  /** A bearer token, when a proxy in front of the unit asks for one. */
  token?: string | null;
  /** The longest a request may take without any news, in milliseconds (10000). */
  timeoutMs?: number;
  /** The longest a live stream may be silent before it counts as broken, in milliseconds (15000). */
  streamTimeoutMs?: number;
  /** How often a failed request is sent again (3). */
  retries?: number;
  /** More headers to send. */
  headers?: Headers | Readonly<Record<string, string>>;
  /** What sends the requests instead of the runtime's `fetch` (a proxy, or `FakeUnit`'s `fetch`). */
  fetch?: FetchLike;
  /** What waits, instead of a timer. */
  sleep?: Sleep;
  /** A seed for the random part of the waits. */
  seed?: number;
  /** Takes the SDK's notes. Without it, warnings go to the console. */
  log?: Log;
}

/** What to look at. */
export type Kind = "vehicle" | "person" | "all";

/** What every call takes. */
export interface CallOptions {
  /** Stops the call: it then fails with the signal's reason. */
  signal?: AbortSignal;
}

/** One place. */
export interface PlaceOptions extends CallOptions {
  place?: string | null;
}

/** Options of `now`, `at` and `watch`. */
export interface MomentOptions extends PlaceOptions {
  /** `vehicle`, `person` or `all` (the default). */
  kind?: Kind | null;
}

/** Options of `visits`. Without `since`, `until`, `last` and `day`: all there are. */
export interface VisitsOptions extends PlaceOptions, Window {
  /** Only those this camera saw. */
  stream?: string | null;
  /** `vehicle` (the default), `person` or `all`. */
  kind?: Kind | null;
  /** Only this type, such as `semi_trailer` (`none`: not known). */
  type?: string | null;
  /** Only with this load: `loaded`, `empty`, `covered`, `hidden`, or `none` (not known). */
  load?: string | null;
  /** Only those that were in this zone of the place (its id, such as `scale`). */
  zone?: string | null;
  /** Only `open`, `closed` or `merged` ones; without it, all but the merged ones. */
  state?: string | null;
  /** Only complete ones, or only the others. */
  complete?: boolean | null;
  /** Only those at least that many seconds long. */
  minS?: number | null;
  /** Only the newest so many. */
  limit?: number | null;
}

/** Options of `follow`. */
export interface FollowOptions extends PlaceOptions {
  /** Only those this camera saw. */
  stream?: string | null;
  /** `vehicle` (the default), `person` or `all`. */
  kind?: Kind | null;
  /** Only those that were in this zone of the place. */
  zone?: string | null;
  /** The stored ones from this time on come first. */
  since?: TimeLike | null;
}

/** Options of `events`. Without `since`, `until`, `last` and `day`: all there are. */
export interface EventsOptions extends PlaceOptions, Window {
  /** Only those of this camera. */
  stream?: string | null;
  /** Only those of this visit. */
  visit?: string | null;
  /** Only this kind of event, such as `stopped` or `crossed`. */
  kind?: string | null;
  /** Only the newest so many. */
  limit?: number | null;
}

/** Options of `counts`. Without `since`, `until`, `last` and `day`: all there is. */
export interface CountsOptions extends PlaceOptions, Window {
  /** `vehicle` (the default), `person` or `all`. */
  kind?: Kind | null;
  /** Only those that were in this zone of the place. */
  zone?: string | null;
  /** Only those at least that many seconds long. */
  minS?: number | null;
  /** How long one stretch is that is counted by itself: `hour` or `day`; without it `hour`, or `day` for over 1000 hours. */
  bucket?: "hour" | "day" | null;
}

/** Options of `picture`: of a stream, or of a visit. */
export interface PictureOptions extends CallOptions {
  stream?: string | null;
  /** The picture nearest to this time; without it the newest. */
  at?: TimeLike | null;
  visit?: string | null;
  /** Of a visit: `best` (the default), `arrived` or `left`. */
  when?: "best" | "arrived" | "left" | null;
}

/** Options of `save`. Without `since`, `until`, `last` and `day`: all there is. */
export interface SaveOptions extends PlaceOptions, Window {
  /** Which messages: a list, or one text with commas; without it `visit,event,alignment,stream`. */
  kinds?: string | readonly string[] | null;
}

/** The options of a call whose place (or stream) may come as a first text. */
export function named<K extends string, O extends object>(
  key: K,
  first: string | O | null | undefined,
  more: O | undefined,
): O {
  return typeof first === "string" ? ({ ...more, [key]: first } as O) : ({ ...first, ...more } as O);
}
