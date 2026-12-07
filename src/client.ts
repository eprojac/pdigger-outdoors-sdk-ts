/**
 * Advanced mode: a client for everything the unit's API gives (SDK-DESIGN.md, sections 3 and 4).
 *
 * @module
 */
import { Api } from "./api.js";
import { OutdoorsError } from "./errors.js";
import { after, throwIfAborted } from "./internal/abort.js";
import * as calls from "./internal/calls.js";
import { pages } from "./internal/events.js";
import { Link, readNames } from "./internal/link.js";
import { follow, live, watch } from "./internal/live.js";
import { exportLines, recordHeader, recordLine, save } from "./internal/save.js";
import { readKind, readKinds, readLimit, type Words } from "./internal/scope.js";
import { settingsOf } from "./internal/settings.js";
import type { AsyncStream } from "./internal/stream.js";
import { quoted } from "./internal/strings.js";
import { Writer } from "./internal/writer.js";
import { EventMessage, LOGGED, type Message } from "./messages.js";
import type { Event, Now, Path, Visit } from "./models.js";
import type { CallOptions, ClientOptions, Kind } from "./options.js";
import type { VisitReport } from "./report.js";
import type { Saved } from "./saved.js";
import { Streams } from "./streams.js";
import type { Names } from "./text.js";
import { timeWindow, type TimeLike } from "./times.js";

/** What a live stream can be asked for. */
const MESSAGE_KINDS: ReadonlySet<string> = new Set([...LOGGED, "now"]);

/** What live messages are about. */
interface About extends CallOptions {
  place?: string | null;
  stream?: string | null;
}

/** Options of `live`. */
export interface LiveOptions extends About {
  /** Which messages: a list, or one text with commas; without it, all. */
  kinds?: Words | null;
  /** The stored ones from this time on come first. */
  since?: TimeLike | null;
  /** The number of the last message you have: those after it come first. */
  lastId?: number | null;
  /** False: the stream ends when its connection ends. */
  resume?: boolean | null;
  /** How often it connects again in vain before it gives up; without it, as often as it takes. */
  maxReconnects?: number | null;
}

/** Options of the client's `follow`. */
export interface FollowVisitsOptions extends About {
  /** `vehicle`, `person` or `all` (the default). */
  kind?: Kind | null;
  /** Only those that were in this zone of the place. */
  zone?: string | null;
  /** The stored ones from this time on come first. */
  since?: TimeLike | null;
  /** How often it connects again in vain before it gives up; without it, as often as it takes. */
  maxReconnects?: number | null;
}

/** Options of the client's `watch`. */
export interface WatchOptions extends CallOptions {
  /** `vehicle`, `person` or `all` (the default). */
  kind?: Kind | null;
  /** Only what this camera sees. */
  stream?: string | null;
}

/** Options of `waitFor`. */
export interface WaitForOptions extends About {
  /** Which messages are asked for; without it, what is waited for says so. */
  kinds?: Words | null;
  /** The stored ones from this time on count too. */
  since?: TimeLike | null;
  /** How long to wait, in milliseconds; without it, as long as it takes. */
  timeoutMs?: number | null;
}

/** Options of the client's `visits`. */
export interface ListVisitsOptions extends Omit<calls.ListVisitsParams, "from" | "to" | "cursor">, CallOptions {
  since?: TimeLike | null;
  until?: TimeLike | null;
}

/** Options of the client's `events`. */
export interface ListEventsOptions extends Omit<calls.ListEventsParams, "from" | "to" | "cursor">, CallOptions {
  since?: TimeLike | null;
  until?: TimeLike | null;
}

/** Options of `export` and of the client's `save`. */
export interface ExportOptions extends CallOptions {
  place?: string | null;
  since?: TimeLike | null;
  until?: TimeLike | null;
  /** Which messages: a list, or one text with commas; without it `visit,event,alignment,stream`. */
  kinds?: Words | null;
}

/** Options of `record`. */
export interface RecordOptions extends About {
  /** How long, in seconds. */
  seconds?: number | null;
  /** How many messages. */
  messages?: number | null;
  /** Which messages: a list, or one text with commas; without it, all. */
  kinds?: Words | null;
  /** The stored ones from this time on come first. */
  since?: TimeLike | null;
}

/**
 * A connection to a unit.
 *
 * ```ts
 * import { OutdoorsClient } from "pdigger-outdoors-sdk";
 *
 * const unit = new OutdoorsClient();
 * for await (const message of unit.live({ since: "-1h" })) console.log(message.describe());
 * ```
 */
export class OutdoorsClient {
  /** The unit's address. */
  readonly url: string;
  /** One method per operation of the API. */
  readonly api: Api;
  /** What single cameras and recordings see. */
  readonly streams: Streams;
  private readonly link: Link;

  /**
   * @param url - The unit's address. Without it: the environment variable `PDIGGER_OUTDOORS_URL`, else
   * `http://outdoors-orin.local:8130`.
   */
  constructor(url?: string | null, options: ClientOptions = {}) {
    this.link = new Link(settingsOf(url, options));
    this.url = this.link.settings.url;
    this.api = new Api(this.link);
    this.streams = new Streams(this.link);
  }

  /** Closes all connections. Nothing can be asked any more. */
  close(): void {
    this.link.close();
  }

  /** What zones and gates are called (read once; empty while the unit does not say). */
  async names({ signal }: CallOptions = {}): Promise<Names> {
    return this.link.run((wire) => wire.names(), signal);
  }

  // ---- live ---------------------------------------------------------------------------------------------------------
  /**
   * The unit's messages as they come: visits, events, alignments, stream states, and `now` pictures.
   *
   * With `since` (or `lastId`) the stored ones come first. When the connection ends it is opened again where it was: none
   * is missing and none comes twice. A `GapMessage` says that the unit's log no longer holds what was asked for.
   */
  live({ since, signal, ...ask }: LiveOptions = {}): AsyncStream<Message> {
    const [from] = timeWindow({ since });
    return this.link.stream((wire) => live(wire, { ...ask, since: from }), signal);
  }

  /**
   * A report of every visit as it closes (with `zone` only of those that were in it); with `since` the stored ones first,
   * none missing and none twice.
   */
  follow({ kind, since, signal, ...ask }: FollowVisitsOptions = {}): AsyncStream<VisitReport> {
    const [from] = timeWindow({ since });
    const wanted = readKind(kind);
    return this.link.stream((wire) => follow(wire, { ...ask, kind: wanted, since: from }), signal);
  }

  /** What is at a place, about once a second. */
  watch(place: string, { kind, stream = null, signal }: WatchOptions = {}): AsyncStream<Now> {
    const wanted = readKind(kind);
    return this.link.stream((wire) => watch(wire, place, wanted, stream), signal);
  }

  /**
   * The first message that fits: a function that says so, a kind of message (`"visit"`), or a kind of event
   * (`"stopped"`). A `timeout` error after `timeoutMs` without one.
   */
  async waitFor(what: string | ((message: Message) => boolean), options: WaitForOptions = {}): Promise<Message> {
    const { place, stream, since, signal, timeoutMs = null, kinds } = options;
    throwIfAborted(signal);
    if (timeoutMs !== null && Number.isNaN(timeoutMs)) {
      throw new OutdoorsError("invalid_param", "timeoutMs is a number of milliseconds", { field: "timeoutMs" });
    }
    const { fits, label, kind } = sought(what);
    const messages = this.live({ place, stream, since, signal, kinds: kinds?.length ? kinds : kind });
    if (timeoutMs === null || timeoutMs > 0) {
      const stop = after(timeoutMs, () => void messages.close());
      try {
        for await (const message of messages) if (fits(message)) return message;
      } finally {
        stop();
      }
    }
    throw new OutdoorsError("timeout", `waited ${(timeoutMs as number) / 1000} s for ${label}`);
  }

  // ---- history ------------------------------------------------------------------------------------------------------
  /** The visits of the unit's history, page by page (`limit` in all). */
  visits({ since, until, kind, limit, signal, ...ask }: ListVisitsOptions = {}): AsyncStream<Visit> {
    const [from, to] = timeWindow({ since, until });
    const call = calls.listVisits({ ...ask, kind: readKind(kind), from, to });
    const most = readLimit(limit);
    return this.link.stream((wire) => pages(wire, call, most), signal);
  }

  /** The events of the unit's history, page by page (`limit` in all). */
  events({ since, until, limit, signal, ...ask }: ListEventsOptions = {}): AsyncStream<Event> {
    const [from, to] = timeWindow({ since, until });
    const most = readLimit(limit);
    return this.link.stream(
      async (wire) => pages(wire, calls.listEvents({ ...ask, from, to }, await readNames(wire)), most),
      signal,
    );
  }

  /** The way a visit's object took (`step`: at least this many seconds between points). */
  async path(visit: string, { step, signal }: { step?: number | null } & CallOptions = {}): Promise<Path> {
    return this.link.ask(calls.getVisitPath(visit, step), signal);
  }

  /** The lines of the unit's own recording (`om3-record-1`). `save` writes one that is complete by itself. */
  export({ place, since, until, kinds, signal }: ExportOptions = {}): AsyncStream<string> {
    const [from, to] = timeWindow({ since, until });
    const call = calls.exportLog({ place, from, to, kinds });
    return this.link.stream((wire) => exportLines(wire, call), signal);
  }

  // ---- recordings ---------------------------------------------------------------------------------------------------
  /** Writes the history of a stretch of time to a file that `Replay.open` reads (gzip when it ends in `.gz`; Node). */
  async save(path: string | URL, options: ExportOptions = {}): Promise<Saved> {
    const { place = null, since, until, kinds, signal } = options;
    const [from, to] = timeWindow({ since, until });
    const ask = { place, from, to, kinds: readKinds(kinds, LOGGED) };
    throwIfAborted(signal);
    return Writer.whole(
      path,
      this.link.stream((wire) => save(wire, ask), signal),
    );
  }

  /**
   * Writes the live messages to a file as they come, `now` pictures too (Node): for so many `seconds`, until there are so
   * many `messages`, or until the signal is aborted. What is written stays readable whatever happens.
   */
  async record(path: string | URL, options: RecordOptions = {}): Promise<Saved> {
    const { seconds = null, messages = null, place = null, stream, kinds, since, signal } = options;
    const wanted = readKinds(kinds, MESSAGE_KINDS);
    const made = `recorded from the live stream by ${this.link.settings.headers.get("User-Agent")}`;
    const lines = this.live({ place, stream, kinds: wanted, since, signal });
    const header = await this.link.run((wire) => recordHeader(wire, place, wanted, made), signal);
    const writer = await Writer.open(path, { direct: true });
    const ms = seconds === null ? null : seconds * 1000;
    let left = ms === null || ms > 0 ? (messages ?? Infinity) : 0;
    const stop = after(left > 0 ? ms : null, () => void lines.close());
    try {
      await writer.write(header);
      await writer.flush();
      while (left-- > 0) {
        const { done, value } = await lines.next();
        if (done) break;
        await writer.write(recordLine(value));
        await writer.flush();
      }
    } catch (e) {
      stop();
      await lines.close();
      await writer.finish().catch(() => undefined); // what went wrong first is the error
      throw e;
    }
    stop();
    await lines.close();
    return writer.finish();
  }
}

/** Which message `waitFor` waits for, and the kind of messages that can be it. */
function sought(what: string | ((message: Message) => boolean)): {
  fits: (message: Message) => boolean;
  label: string;
  kind: string | null;
} {
  if (typeof what === "function") return { fits: what, label: "a message that fits", kind: null };
  if (MESSAGE_KINDS.has(what)) return { fits: (m) => m.kind === what, label: `a ${what} message`, kind: what };
  const fits = (m: Message): boolean => m instanceof EventMessage && m.event.kind === what;
  return { fits, label: `a ${quoted(what)} event`, kind: "event" };
}
