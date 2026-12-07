/**
 * The messages of the unit's live stream and of recordings (UNIT.md, section 8.3), typed.
 *
 * A message has a `kind`: `visit`, `event`, `alignment` and `stream` are kept in the unit's log and have its `id`; `now`
 * (the newest picture of a place), `hello`, `gap` and `bye` are not and have none. A kind this SDK does not know is an
 * {@link OtherMessage}: nothing is lost.
 *
 * @module
 */
import { copyJson, type JsonObject } from "./internal/json.js";
import { Reader } from "./internal/reader.js";
import { Alignment, Event, Now, Stream, Visit } from "./models.js";
import * as text from "./text.js";
import { NO_NAMES, type Names } from "./text.js";
import { iso } from "./times.js";

/** The kinds the unit's log keeps. */
export const LOGGED: ReadonlySet<string> = new Set(["visit", "event", "alignment", "stream"]);

/** Where a message stands in the log. */
export interface MessageInit {
  /** The log's number of the message. */
  id?: number | null;
  /** When the unit logged it. */
  time?: Date | null;
}

/** What every message has. */
export abstract class BaseMessage {
  readonly kind: string;
  /** The log's number of the message; it only goes up. Null when the log does not keep it. */
  readonly id: number | null;
  /** When the unit logged it, in a recording; null on the live stream. */
  readonly time: Date | null;
  /** The JSON object as the unit sent it. */
  readonly data: JsonObject;

  protected constructor(kind: string, r: Reader, { id = null, time = null }: MessageInit) {
    this.kind = kind;
    this.id = id;
    this.time = time;
    this.data = r.o;
  }

  /** One line of plain English. */
  abstract describe(): string;

  /** The message as a line of a recording holds it. */
  toDict(): JsonObject {
    const time = this.time === null ? null : iso(this.time);
    return { id: this.id, time, kind: this.kind, data: copyJson(this.data) };
  }

  /** What `JSON.stringify` writes. */
  toJSON(): JsonObject {
    return this.toDict();
  }
}

/** The first message of a connection. */
export class HelloMessage extends BaseMessage {
  declare readonly kind: "hello";
  readonly boot: string | null;
  /** The newest number of the log then; later messages are newer. */
  readonly newestId: number | null;
  readonly unitTime: Date | null;

  /** @internal */
  constructor(r: Reader) {
    super("hello", r, {});
    this.boot = r.text("boot");
    this.newestId = r.whole("id");
    this.unitTime = r.time("time");
  }

  override describe(): string {
    return `connected${this.unitTime === null ? "" : ` at ${text.dayTime(this.unitTime)}`}`;
  }
}

/** A visit opened, changed, closed, or turned out to be part of another. */
export class VisitMessage extends BaseMessage {
  declare readonly kind: "visit";
  /** `opened`, `updated`, `closed` or `merged`. */
  readonly change: string | null;
  readonly visit: Visit;
  readonly names: Names;

  /** @internal */
  constructor(r: Reader, init: MessageInit, names: Names) {
    super("visit", r, init);
    this.visit = Visit.read(r.o.visit);
    this.change = r.text("change");
    this.names = names;
  }

  override describe(): string {
    return `visit ${text.words(this.change || this.visit.state)}: ${text.visitLine(this.visit)}`;
  }
}

/** Something happened. */
export class EventMessage extends BaseMessage {
  declare readonly kind: "event";
  readonly event: Event;

  /** @internal */
  constructor(r: Reader, init: MessageInit, names: Names) {
    super("event", r, init);
    this.event = Event.read(r.o, names);
  }

  override describe(): string {
    return this.event.describe();
  }
}

/** How a place's cameras fit together has changed. */
export class AlignmentMessage extends BaseMessage {
  declare readonly kind: "alignment";
  readonly alignment: Alignment;

  /** @internal */
  constructor(r: Reader, init: MessageInit) {
    super("alignment", r, init);
    this.alignment = Alignment.read(r.o);
  }

  override describe(): string {
    return `alignment: ${text.alignmentLine(this.alignment)}`;
  }
}

/** A stream came up, went down or changed. */
export class StreamMessage extends BaseMessage {
  declare readonly kind: "stream";
  readonly stream: Stream;

  /** @internal */
  constructor(r: Reader, init: MessageInit) {
    super("stream", r, init);
    this.stream = Stream.read(r.o);
  }

  override describe(): string {
    return `stream: ${text.describeStream(this.stream)}`;
  }
}

/** The newest picture of a place. */
export class NowMessage extends BaseMessage {
  declare readonly kind: "now";
  readonly now: Now;

  /** @internal */
  constructor(r: Reader, { time }: MessageInit, names: Names) {
    super("now", r, { time });
    this.now = Now.read(r.o, names);
  }

  override describe(): string {
    return `now: ${text.nowLine(this.now)}`;
  }
}

/** The unit's log no longer holds messages that were asked for. */
export class GapMessage extends BaseMessage {
  declare readonly kind: "gap";
  /** How many; null when the unit does not know. */
  readonly missed: number | null;

  /** @internal */
  constructor(r: Reader, { time }: MessageInit) {
    super("gap", r, { time });
    this.missed = r.whole("missed");
  }

  override describe(): string {
    return this.missed === null ? "messages missed" : `${text.count(this.missed, "message", "messages")} missed`;
  }
}

/** The unit ends this connection; the SDK connects again and goes on where it was. */
export class ByeMessage extends BaseMessage {
  declare readonly kind: "bye";
  readonly reason: string | null;

  /** @internal */
  constructor(r: Reader) {
    super("bye", r, {});
    this.reason = r.text("reason");
  }

  override describe(): string {
    return `connection ended by the unit${this.reason ? ` (${text.words(this.reason)})` : ""}`;
  }
}

/** A message of a kind this SDK does not know. */
export class OtherMessage extends BaseMessage {
  /** @internal */
  constructor(kind: string, r: Reader, init: MessageInit) {
    super(kind, r, init);
  }

  override describe(): string {
    return text.words(this.kind);
  }
}

/** Any message. */
export type Message =
  | HelloMessage
  | VisitMessage
  | EventMessage
  | AlignmentMessage
  | StreamMessage
  | NowMessage
  | GapMessage
  | ByeMessage
  | OtherMessage;

/** The typed message; a `decode` error when the data is not what its kind needs. */
export function readMessage(kind: string, data: unknown, init: MessageInit = {}, names: Names = NO_NAMES): Message {
  const r = new Reader(data, kind);
  switch (kind) {
    case "visit":
      return new VisitMessage(r, init, names);
    case "event":
      return new EventMessage(r, init, names);
    case "alignment":
      return new AlignmentMessage(r, init);
    case "stream":
      return new StreamMessage(r, init);
    case "now":
      return new NowMessage(r, init, names);
    case "hello":
      return new HelloMessage(r);
    case "gap":
      return new GapMessage(r, init);
    case "bye":
      return new ByeMessage(r);
    default:
      return new OtherMessage(kind, r, init);
  }
}
