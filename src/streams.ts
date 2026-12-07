/**
 * One stream's interpreted frames and raw packets, live and from history (SDK-DESIGN.md, 4.4).
 *
 * @module
 */
import * as calls from "./internal/calls.js";
import type { ListStreamsParams, Picture } from "./internal/calls.js";
import { pages } from "./internal/events.js";
import { checkEvery, frames, packets } from "./internal/frames.js";
import type { JsonObject } from "./internal/json.js";
import type { Link } from "./internal/link.js";
import { readLimit, type Words } from "./internal/scope.js";
import type { AsyncStream } from "./internal/stream.js";
import type { Frame, Stream } from "./models.js";
import type { CallOptions } from "./options.js";
import { timeWindow, type TimeLike } from "./times.js";

/** Options of `streams.packets`. */
export interface PacketsOptions extends CallOptions {
  /** The stored ones from this time on come first. */
  since?: TimeLike | null;
  /** False: the stream ends when its connection ends. */
  resume?: boolean | null;
  /** How often it connects again in vain before it gives up; without it, as often as it takes. */
  maxReconnects?: number | null;
}

/** Options of `streams.frames`. */
export interface FramesOptions extends PacketsOptions {
  /** `clean` (the default), `raw` (the model's packet) or both. */
  layers?: Words | null;
  /** At least so many seconds between frames: 0 (every frame) to 86400; anything else is `invalid_param`. */
  every?: number | null;
}

/** Options of `streams.history`. */
export interface FrameHistoryOptions extends CallOptions {
  since?: TimeLike | null;
  until?: TimeLike | null;
  /** `clean` (the default), `raw` (the model's packet) or both. */
  layers?: Words | null;
  /** At least so many seconds between frames. */
  every?: number | null;
  /** Only the first so many. */
  limit?: number | null;
}

/** What single cameras and recordings see (`client.streams`). */
export class Streams {
  /** @internal */
  constructor(private readonly link: Link) {}

  /** The streams. */
  async list({ signal, ...ask }: ListStreamsParams & CallOptions = {}): Promise<readonly Stream[]> {
    return this.link.ask(calls.listStreams(ask), signal);
  }

  /**
   * A stream's frames as they are interpreted, with `since` the stored ones from then on first.
   *
   * When the connection breaks it is opened again, and the frames in between are read from the unit's history, so none
   * is missing and none comes twice.
   */
  frames(stream: string, { since, signal, ...ask }: FramesOptions = {}): AsyncStream<Frame> {
    const [from] = timeWindow({ since });
    checkEvery(ask.every);
    return this.link.stream((wire) => frames(wire, stream, { ...ask, since: from }), signal);
  }

  /** A stream's stored frames, oldest first, page by page. */
  history(stream: string, options: FrameHistoryOptions = {}): AsyncStream<Frame> {
    const { since, until, layers, every, limit, signal } = options;
    const [from, to] = timeWindow({ since, until });
    const call = calls.listStreamFrames(stream, { from, to, layers, every });
    const most = readLimit(limit);
    return this.link.stream((wire) => pages(wire, call, most), signal);
  }

  /** The model's raw packets (`om1l1`) of a stream, like `frames`. */
  packets(stream: string, { since, signal, ...ask }: PacketsOptions = {}): AsyncStream<JsonObject> {
    const [from] = timeWindow({ since });
    return this.link.stream((wire) => packets(wire, stream, { ...ask, since: from }), signal);
  }

  /** A picture of a stream: the newest, or the one nearest to a time. */
  async picture(stream: string, { at, signal }: { at?: TimeLike | null } & CallOptions = {}): Promise<Picture> {
    return this.link.ask(calls.getStreamPicture(stream, at), signal);
  }
}
