/** Lists that come page by page, and streams of events: what the flows of live data are made of. */
import { OutdoorsError } from "../errors.js";
import { LOGGED, readMessage, type Message } from "../messages.js";
import { Frame, type Page } from "../models.js";
import type { Names } from "../text.js";
import { PAGE, withParam, type Call, type Question } from "./calls.js";
import { parseJson } from "./json.js";
import type { Wire } from "./link.js";
import { MAX_WAIT_MS, askedWait } from "./policy.js";
import { decodeError } from "./reader.js";
import { SseParser, type SseEvent } from "./sse.js";

// ---- lists ----------------------------------------------------------------------------------------------------------
/** Every item of a list, page by page (at most `limit`); `used`: the cursors already used for it. */
export async function* pages<T>(
  wire: Wire,
  call: Call<Page<T>>,
  limit: number | null = null,
  used: readonly string[] = [],
): AsyncGenerator<T, void, undefined> {
  const known = new Set<string>(used);
  let left = limit ?? Infinity;
  let next = call;
  for (;;) {
    const page = await wire.ask(withParam(next, "limit", String(Math.min(PAGE, left))));
    yield* page.items.slice(0, left);
    left -= page.items.length;
    if (page.next === null || left <= 0) return;
    if (known.has(page.next)) throw decodeError(`${call.operation}: the unit gives the same page again`);
    known.add(page.next);
    next = withParam(next, "cursor", page.next);
  }
}

/** Everything that comes, as a list. */
export async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

/** The items of one thing after the other; each is begun when those before it are over. */
export async function* chained<T>(...parts: (() => AsyncIterable<T>)[]): AsyncGenerator<T, void, undefined> {
  for (const part of parts) yield* part();
}

/** Every item of a list, and the stretch of time it is of. */
export async function wholeList<T>(
  wire: Wire,
  call: Call<Page<T>>,
): Promise<{ items: T[]; start: Date | null; end: Date | null }> {
  const { items, next, start, end } = await wire.ask(withParam(call, "limit", String(PAGE)));
  const more = next === null ? [] : await collect(pages(wire, withParam(call, "cursor", next), null, [next]));
  return { items: [...items, ...more], start, end };
}

// ---- streams --------------------------------------------------------------------------------------------------------
/** How a stream is read. */
export interface StreamOptions {
  /** The events every connection has: they are no sign that the unit works. */
  readonly quiet?: readonly string[];
  /** False: one connection only. */
  readonly resume?: boolean | null;
  readonly maxReconnects?: number | null;
}

/**
 * What `handle` makes of the events of a stream; it gets null before those of every connection. The first connection must
 * work; after that the stream is opened again whenever it ends. The waits grow with every connection in a row that
 * brought neither a sign of life (a comment line) nor an event other than the quiet ones. An error of the unit's in
 * `handle` ends the connection like an error of the stream.
 */
export async function* eventStream<T>(
  wire: Wire,
  question: () => Question,
  handle: (event: SseEvent | null) => AsyncIterable<T>,
  { quiet = ["hello", "bye"], resume, maxReconnects = null }: StreamOptions = {},
): AsyncGenerator<T, void, undefined> {
  const { policy } = wire;
  let [first, failed] = [true, 0];
  for (;;) {
    let error: OutdoorsError | null = null;
    try {
      await wire.open(question(), first ? policy : policy.once());
      first = false;
      yield* handle(null);
      const parser = new SseParser();
      for (let done = false; !done;) {
        const piece = await wire.receive();
        done = piece.length === 0;
        for (const event of parser.feed(piece)) {
          if (!quiet.includes(event.event)) failed = 0;
          yield* handle(event);
          done ||= event.event === "bye";
        }
        if (parser.comments > 0) failed = 0;
      }
    } catch (e) {
      error = wire.caught(e);
      // a unit that asks for over 30 s is not waited for, as in a request (SDK-DESIGN.md, 4.2)
      if (first || resume === false || !error.isRetryable || askedWait(error) > MAX_WAIT_MS) throw error;
    } finally {
      wire.disconnect(); // whatever ended it, and before a wait
    }
    if (resume === false) return;
    if (maxReconnects !== null && failed >= maxReconnects) {
      const why = error === null ? "the unit ends every connection at once" : error.toString();
      throw new OutdoorsError("stream_closed", `gave up after ${failed} reconnects: ${why}`, {
        cause: error ?? undefined,
      });
    }
    const wait = policy.delay(failed, error);
    failed++;
    if (error !== null) {
      const again = `connecting again in ${(wait / 1000).toFixed(2)} s`;
      wire.log("warning", `the stream broke (${error.toString()}); ${again}`);
    }
    await wire.wait(wait);
  }
}

/** The frame of an event; null when it is of another kind or (with a warning) does not decode. */
export function readFrame(wire: Wire, event: SseEvent): Frame | null {
  if (event.event !== "frame") return null;
  return tolerant(wire, "a frame", () => Frame.read(parseJson(event.data)));
}

/** The message of an event; null (and a warning) when it does not decode. */
export function readEvent(wire: Wire, event: SseEvent, names: Names): Message | null {
  const number = LOGGED.has(event.event) && /^[0-9]{1,18}$/.test(event.id ?? "") ? Number(event.id) : NaN;
  const id = Number.isSafeInteger(number) ? number : null;
  return tolerant(wire, `a '${event.event}' message`, () =>
    readMessage(event.event, parseJson(event.data), { id }, names),
  );
}

function tolerant<T>(wire: Wire, what: string, read: () => T): T | null {
  try {
    return read();
  } catch (e) {
    wire.log("warning", `${what} was skipped: ${String(e)}`);
    return null;
  }
}
