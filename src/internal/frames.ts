/** The flows of one stream's frames: history and live data without a hole (SDK-DESIGN.md, 4.4). */
import { OutdoorsError } from "../errors.js";
import type { Frame } from "../models.js";
import type { TimeLike } from "../times.js";
import { listStreamFrames, streamFrames } from "./calls.js";
import { eventStream, pages, readFrame } from "./events.js";
import type { JsonObject } from "./json.js";
import type { Wire } from "./link.js";
import type { Words } from "./scope.js";
import type { SseEvent } from "./sse.js";

/** A live frame this much older than the last one starts a new timeline (the camera's clock was set back). */
const BACK_MS = 60_000;

/** An `every` as the unit takes it, before anything is asked: a number of seconds from 0 (every frame) to a day. */
export function checkEvery(every: number | null | undefined): void {
  if (every === null || every === undefined || (0 <= every && every <= 86_400)) return;
  throw new OutdoorsError("invalid_param", "every is a number of seconds from 0 to 86400", { field: "every" });
}

/** Which frames are asked for. */
export interface FramesAsk {
  readonly layers?: Words | null;
  readonly every?: number | null;
  readonly since: string | null;
  readonly resume?: boolean | null;
  readonly maxReconnects?: number | null;
}

/** Hands on every frame of a stream once, in the order of their times. */
class Frames {
  private newest: number | null = null;
  private given: number | null = null;

  constructor(
    private readonly wire: Wire,
    private readonly stream: string,
    private readonly ask: FramesAsk,
  ) {}

  async *history(since: TimeLike): AsyncGenerator<Frame, void, undefined> {
    const { layers, every } = this.ask;
    const call = listStreamFrames(this.stream, { from: since, layers, every });
    for await (const frame of pages(this.wire, call)) yield* this.take(frame);
  }

  async *event(event: SseEvent | null): AsyncGenerator<Frame, void, undefined> {
    if (event === null) {
      const since = this.newest === null ? this.ask.since : new Date(this.newest);
      if (since !== null) yield* this.history(since);
      return;
    }
    const frame = readFrame(this.wire, event);
    if (frame === null) return;
    if (this.newest !== null && frame.time.getTime() < this.newest - BACK_MS) this.newest = this.given = null;
    yield* this.take(frame);
  }

  private *take(frame: Frame): Generator<Frame, void, undefined> {
    const t = frame.time.getTime();
    if (this.newest !== null && t <= this.newest) return;
    this.newest = t;
    if (this.given !== null && t < this.given + (this.ask.every ?? 0) * 1000 - 1) return;
    this.given = t;
    yield frame;
  }
}

/**
 * A stream's frames: the stored ones from `since` on, then the live ones; after a break, those in between are read from
 * the history.
 */
export async function* frames(wire: Wire, stream: string, ask: FramesAsk): AsyncGenerator<Frame, void, undefined> {
  const { since, layers, resume, maxReconnects } = ask;
  const state = new Frames(wire, stream, ask);
  if (since !== null) yield* state.history(since);
  const options = { quiet: ["stream", "bye"], resume, maxReconnects };
  const call = streamFrames(stream, { layers });
  yield* eventStream(
    wire,
    () => call,
    (event) => state.event(event),
    options,
  );
}

/** The raw packets of a stream's frames. */
export async function* packets(
  wire: Wire,
  stream: string,
  ask: FramesAsk,
): AsyncGenerator<JsonObject, void, undefined> {
  for await (const { packet } of frames(wire, stream, { ...ask, layers: ["clean", "raw"] })) {
    if (packet !== null) yield packet;
  }
}
