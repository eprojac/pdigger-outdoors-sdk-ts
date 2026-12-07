/** The flows of live messages: streams that resume, history that joins live data without a hole (SDK-DESIGN.md, 4). */
import { HelloMessage, ByeMessage, GapMessage, NowMessage, VisitMessage, type Message } from "../messages.js";
import type { Frame, Now, Visit } from "../models.js";
import { VisitReport } from "../report.js";
import { NO_NAMES, type Names } from "../text.js";
import { shifted, type TimeLike } from "../times.js";
import { listVisits, live as askLive, withParam, type Question } from "./calls.js";
import { chained, eventStream, readEvent, readFrame, wholeList } from "./events.js";
import { byEnd, compareVersions, lastSeen, narrowed, versionOf, type Version } from "./history.js";
import { readNames, type Wire } from "./link.js";
import { SseParser, type SseEvent } from "./sse.js";
import type { Words } from "./scope.js";

/** After a gap, the history is read from this long before the newest data seen. */
const REFILL_MS = 600_000;
/** A visit closes at most this long after it was last seen. */
const CLOSES_MS = 60_000;
/** How many visits are remembered, so that none comes twice. */
const REMEMBERED = 100_000;
/** Older than every version of a visit. */
export const NO_VERSION: Version = [-1, -1];

// ---- one connection -------------------------------------------------------------------------------------------------
/** The messages of one connection. */
export function oneLive(wire: Wire, question: Question): AsyncIterable<Message> {
  async function* handle(event: SseEvent | null): AsyncGenerator<Message> {
    const message = event === null ? null : readEvent(wire, event, NO_NAMES);
    if (message !== null) yield message;
  }
  return eventStream(wire, () => question, handle, { resume: false });
}

/** The frames of one connection. */
export function oneFrames(wire: Wire, question: Question): AsyncIterable<Frame> {
  async function* handle(event: SseEvent | null): AsyncGenerator<Frame> {
    const frame = event === null ? null : readFrame(wire, event);
    if (frame !== null) yield frame;
  }
  return eventStream(wire, () => question, handle, { resume: false });
}

// ---- messages -------------------------------------------------------------------------------------------------------
/** What was met lately: the newest so many. */
export class Remembered<V> {
  private readonly items = new Map<string, V>();
  /** Goes on from the oldest one. Begun anew for each, it would pass over all that were deleted before. */
  private oldest: Iterator<string> | null = null;
  private count = 0;

  constructor(private readonly most = REMEMBERED) {}

  get(id: string): V | undefined {
    return this.items.get(id);
  }

  set(id: string, value: V): void {
    this.items.delete(id);
    this.items.set(id, value);
    if (++this.count % 1000 === 0) this.oldest = null; // one that waits for long holds the map's older tables in memory
    if (this.items.size <= this.most) return;
    this.oldest ??= this.items.keys();
    this.items.delete(this.oldest.next().value as string);
  }

  clear(): void {
    this.items.clear();
    [this.oldest, this.count] = [null, 0]; // the iterator would hold the cleared map's tables
  }
}

/**
 * Where a reader of the log is, and what it has seen: nothing is handed on twice. `lastId` is the newest message handed
 * on, `top` the highest number the unit told.
 */
export class Cursor {
  private readonly versions = new Remembered<Version>();
  private top: number | null;
  replayScope: string | null = null;

  constructor(public lastId: number | null = null) {
    this.top = lastId;
  }

  /**
   * A connection was made: without stored messages to replay, what comes is newer than the newest then. A log below the
   * highest number told is another log, whose numbers start over.
   */
  hello({ newestId, data }: HelloMessage, replaying: boolean): void {
    // Each hello supplies its own replay window. Older units omit it.
    const scope = data.replay_scope;
    this.replayScope = typeof scope === "string" && scope.length > 0 ? scope : null;
    if (newestId === null) return;
    if (this.top !== null && newestId < this.top) {
      this.versions.clear();
      if (this.lastId !== null && newestId < this.lastId) this.lastId = newestId;
    }
    if (this.lastId === null && !replaying) this.lastId = newestId;
    this.top = newestId;
  }

  /** Whether a message was not handed on before. */
  isNew(message: Message): boolean {
    if (message.id !== null) {
      if (this.lastId !== null && message.id <= this.lastId) return false;
      this.lastId = message.id;
      this.top = this.top === null ? message.id : Math.max(this.top, message.id);
    }
    return !(message instanceof VisitMessage) || this.isNewer(message.visit);
  }

  /**
   * Whether this is another, later version of a visit than the last one (a unit that sends no `rev` always sends later
   * ones).
   */
  private isNewer(visit: Visit): boolean {
    if (visit.rev === null) return true;
    const version = versionOf(visit);
    if (compareVersions(version, this.versions.get(visit.id) ?? NO_VERSION) <= 0) return false;
    this.versions.set(visit.id, version);
    return true;
  }
}

/** What a live stream is asked for. */
export interface LiveAsk {
  readonly place?: string | null;
  readonly stream?: string | null;
  readonly kinds?: Words | null;
  readonly since?: string | null;
  readonly lastId?: number | null;
  readonly resume?: boolean | null;
  readonly maxReconnects?: number | null;
}

/** What `handle` makes of every message, `hello` and `bye` of every connection too, each once. */
function allMessages<T>(
  wire: Wire,
  ask: LiveAsk,
  names: Names,
  handle: (message: Message) => AsyncIterable<T>,
): AsyncIterable<T> {
  const { place, stream, kinds, since = null, lastId, resume, maxReconnects } = ask;
  const cursor = new Cursor(lastId);

  function question(): Question {
    const { lastId, replayScope } = cursor;
    const from = lastId === null && replayScope === null ? since : null;
    const call = askLive({ place, stream, kinds, since: from, lastEventId: lastId });
    return replayScope === null ? call : withParam(call, "replay_scope", replayScope);
  }

  async function* take(event: SseEvent | null): AsyncGenerator<T> {
    const message = event === null ? null : readEvent(wire, event, names);
    if (message === null) return;
    if (message instanceof HelloMessage) cursor.hello(message, since !== null);
    else if (!cursor.isNew(message)) return;
    yield* handle(message);
  }

  return eventStream(wire, question, take, { resume, maxReconnects });
}

/** The messages of the live stream: `visit`, `event`, `alignment`, `stream`, `now`, `gap`, and kinds not known. */
export async function live(wire: Wire, ask: LiveAsk): Promise<AsyncIterable<Message>> {
  return allMessages(wire, ask, await readNames(wire), async function* (message): AsyncGenerator<Message> {
    if (!(message instanceof HelloMessage) && !(message instanceof ByeMessage)) yield message;
  });
}

/** The newest picture of a place, again and again. */
export async function watch(
  wire: Wire,
  place: string,
  kind: string | null,
  stream: string | null,
): Promise<AsyncIterable<Now>> {
  const ask = { place, kinds: ["now"] };
  return allMessages(wire, ask, await readNames(wire), async function* (message): AsyncGenerator<Now> {
    if (message instanceof NowMessage) yield narrowed(message.now, kind, stream);
  });
}

// ---- history, then live ---------------------------------------------------------------------------------------------
/** Which visits are followed. */
export interface FollowAsk {
  readonly place?: string | null;
  readonly stream?: string | null;
  readonly kind?: string | null;
  readonly zone?: string | null;
  readonly since: string | null;
  readonly maxReconnects?: number | null;
}

/** Whether a visit is closed, and one of those that are followed. */
function wants({ place = null, stream = null, kind = null, zone = null }: FollowAsk, visit: Visit): boolean {
  const { cameras } = visit;
  return (
    visit.state === "closed" &&
    (kind === null || visit.kind === kind) &&
    (place === null || visit.place === null || visit.place === place) &&
    (stream === null || cameras.length === 0 || cameras.some((c) => c.stream === stream)) &&
    (zone === null || visit.zones.some((z) => z.zone === zone))
  );
}

/** Reports every closed visit once. */
class Follower {
  private names: Names = NO_NAMES;
  /** Where the live stream goes on. */
  private lastId: number | null = null;
  /** The newest time any visit told of. */
  private newest: number | null = null;
  /** What ended before this is not followed. */
  private begin: number | null = null;
  private boot: string | null = null;
  private logId = 0;
  private readonly seen = new Remembered<true>();

  constructor(
    private readonly wire: Wire,
    private readonly ask: FollowAsk,
  ) {}

  /** The stored visits; but first, where the log is, so that what closes while they are read is not missed. */
  async *stored(): AsyncGenerator<VisitReport, void, undefined> {
    const { place, stream, since } = this.ask;
    if (since === null) return;
    const hello = await firstHello(this.wire, askLive({ place, stream, kinds: ["visit"] }));
    if (hello === null) this.names = await readNames(this.wire);
    else {
      await this.hello(hello);
      this.lastId = hello.newestId;
      this.newest = null;
    }
    yield* this.history(since);
  }

  /** What closes from then on. */
  live(): AsyncIterable<VisitReport> {
    const { place, stream, since, maxReconnects } = this.ask;
    const ask = { place, stream, kinds: ["visit"], since, lastId: this.lastId, maxReconnects };
    return allMessages(this.wire, ask, NO_NAMES, (message) => this.message(message));
  }

  /** The stored visits that closed since then, in the order they ended. */
  private async *history(since: TimeLike): AsyncGenerator<VisitReport, void, undefined> {
    const { place, stream, kind, zone } = this.ask;
    const call = listVisits({ place, stream, kind, state: "closed", zone, from: since, order: "asc" });
    const { items, start } = await wholeList(this.wire, call);
    this.begin ??= start === null ? null : start.getTime();
    for (const visit of items.sort(byEnd)) yield* this.report(visit);
  }

  /**
   * A connection: the names are read again when the unit has started anew, or when they could not be read; a log that
   * starts over tells of other visits under the same ids.
   */
  private async hello({ newestId, boot, unitTime }: HelloMessage): Promise<void> {
    if (newestId !== null) {
      if (newestId < this.logId) this.seen.clear();
      this.logId = newestId;
    }
    if (this.names === NO_NAMES || this.boot === null || this.boot !== boot) {
      this.boot = boot;
      this.names = await readNames(this.wire);
    }
    if (unitTime === null) return;
    this.newest ??= unitTime.getTime();
    if (this.ask.since === null) this.begin ??= shifted(unitTime.getTime(), -CLOSES_MS);
  }

  private async *message(message: Message): AsyncGenerator<VisitReport, void, undefined> {
    if (message.id !== null) this.logId = Math.max(this.logId, message.id);
    if (message instanceof HelloMessage) await this.hello(message);
    else if (message instanceof VisitMessage) yield* this.report(message.visit);
    else if (message instanceof GapMessage && this.newest !== null) yield* this.refill(this.newest);
  }

  /** The log no longer holds what came: the history does. */
  private refill(newest: number): AsyncIterable<VisitReport> {
    return this.history(new Date(Math.max(shifted(newest, -REFILL_MS), this.begin ?? -Infinity)));
  }

  private *report(visit: Visit): Generator<VisitReport, void, undefined> {
    this.newest = Math.max(this.newest ?? -Infinity, lastSeen(visit));
    if (!wants(this.ask, visit) || this.seen.get(visit.id)) return;
    this.seen.set(visit.id, true);
    yield new VisitReport(visit, this.names);
  }
}

/**
 * A report of every visit as it closes; with `since` the stored ones first, none missing and none twice.
 *
 * The log's newest number is noted before the history is read, and the live stream goes on from that number: what closes
 * while the history is read comes in both, and is reported once.
 */
export function follow(wire: Wire, ask: FollowAsk): AsyncIterable<VisitReport> {
  const follower = new Follower(wire, ask);
  return chained(
    () => follower.stored(),
    () => follower.live(),
  );
}

/** The first message of a connection, which is closed again; null when it is another one or none comes. */
async function firstHello(wire: Wire, question: Question): Promise<HelloMessage | null> {
  await wire.open(question);
  const parser = new SseParser();
  let first: SseEvent | undefined;
  try {
    let piece: Uint8Array;
    do {
      piece = await wire.receive();
      [first] = parser.feed(piece);
    } while (first === undefined && piece.length > 0);
  } catch (e) {
    wire.log("debug", `no hello: ${wire.caught(e).toString()}`);
  } finally {
    wire.disconnect(); // only its first message was wanted
  }
  const message = first === undefined ? null : readEvent(wire, first, NO_NAMES);
  return message instanceof HelloMessage ? message : null;
}
