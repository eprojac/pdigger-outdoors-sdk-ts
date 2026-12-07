/** A unit inside your process. */
import { OutdoorsError } from "../errors.js";
import { abortReason, throwIfAborted } from "../internal/abort.js";
import { BASE, PAGE } from "../internal/calls.js";
import type { FetchLike } from "../internal/defaults.js";
import { History, lastMs } from "../internal/history.js";
import { PASS } from "../internal/http.js";
import type { JsonObject } from "../internal/json.js";
import { compareText, quoted } from "../internal/strings.js";
import {
  AlignmentMessage,
  EventMessage,
  LOGGED,
  NowMessage,
  StreamMessage,
  VisitMessage,
  readMessage,
  type Message,
} from "../messages.js";
import { Frame, Visit } from "../models.js";
import {
  Recording,
  RecordingHeader,
  SCHEMA,
  readRecording,
  recordingOf,
  type ReadOptions,
  type RecordingSource,
} from "../recording.js";
import { sum } from "../report.js";
import { NOUNS } from "../text.js";
import { iso, parseTime } from "../times.js";
import {
  OPERATIONS,
  Problem,
  bad,
  choice,
  json,
  readCursor,
  readRequest,
  seconds,
  some,
  unescaped,
  visitId,
  whole,
  writeCursor,
  type Asked,
  type Mark,
  type Operation,
  type Query,
} from "./params.js";
import { FakeTime } from "./time.js";

/** The fake's only picture: 16 x 9 grey pixels. */
const JPEG = Uint8Array.from(
  atob(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9" +
      "lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAAJABAD" +
      "ASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAH/xAAUEQEA" +
      "AAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCYCD//2Q==",
  ),
  (c) => c.charCodeAt(0),
);
const PICTURE_MS = 10_000;
const KINDS = ["vehicle", "person"];
const LOADS = ["loaded", "empty", "covered", "hidden", "none"];
const LOG_KINDS = [...LOGGED];
const MESSAGE_KINDS = [...LOGGED, "now"];
const EVENT_KINDS = [
  ...["arrived", "left", "moving", "stopped", "reversing", "entered", "exited", "crossed", "load", "type", "cargo"],
  ...["stream_up", "stream_down", "aligned", "alignment_weak"],
];
/** The time of a unit that has no data and whose header names none. */
const USUAL_TIME = Date.UTC(2026, 11, 3, 5, 30);
const encoder = new TextEncoder();
const later = globalThis.setTimeout; // a test may replace the timers

/** A live stream has nothing left to send. */
export class FakeExhausted extends Error {
  override readonly name = "FakeExhausted";
  /** @internal */
  readonly [PASS] = true;
}

/** A request that came. */
export interface Seen {
  /** Empty when there is no such operation. */
  readonly operation: string;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly headers: Headers;
}

/** What a fake unit has. */
export interface FakeUnitOptions {
  /**
   * How many of the recording's messages the unit has already when the test begins; the others come live, one by one, as
   * streams read on. Without it, all.
   */
  stored?: number | null;
  /** Frames by stream, as the API sends them. */
  frames?: Readonly<Record<string, readonly JsonObject[]>>;
  /** How many frames of each stream are stored already; the others come live. Without it, all. */
  storedFrames?: number | null;
  /** The points of visits' paths, by visit. */
  paths?: Readonly<Record<string, readonly JsonObject[]>>;
  /** Streams come in pieces of so many bytes (to test readers). */
  chunk?: number | null;
}

/** What goes wrong with the next requests and streams of an operation. */
interface Faults {
  readonly replies: (Response | Error)[];
  /** After how many events a stream ends, and with which last event (null: the connection breaks). */
  readonly ends: { readonly after: number; readonly last: Uint8Array | null }[];
  readonly extra: { readonly after: number; readonly text: Uint8Array }[];
}

interface Logged {
  readonly id: number;
  readonly at: number;
  readonly message: Message;
}

interface FrameStore {
  readonly all: JsonObject[];
  /** How many of them are stored. */
  head: number;
}

/** Where something stands in a list. */
type Spot = Pick<Mark, "at" | "id">;

interface Row extends Spot {
  readonly raw: JsonObject;
}

type Interval = readonly [from: number | null, to: number | null];
type Answer = (asked: Asked, request: Request) => Response;
type Events = AsyncGenerator<Uint8Array, never, undefined>;

/**
 * A unit inside your process. Give its `fetch` to a `Yard` or an `OutdoorsClient`:
 *
 * ```ts
 * import { Yard } from "pdigger-outdoors-sdk";
 * import { FakeUnit, makeVisit } from "pdigger-outdoors-sdk/testing";
 *
 * const fake = new FakeUnit();
 * fake.closeVisit(makeVisit("weighbridge-V000001", { type: "car" }));
 * const yard = new Yard("http://fake", { fetch: fake.fetch });
 * console.log((await yard.visits()).describe());
 * ```
 *
 * It answers all 22 operations, checks parameters as the unit does, and can misbehave on request: refuse (`fail`), drop
 * connections (`disconnect`, `breakAfter`), end streams (`byeAfter`), send nonsense (`inject`), forget old messages
 * (`forget`) and start anew (`restart`).
 *
 * A live stream never ends by itself. When it has nothing left to send, the fake calls `onIdle`; unless that brings
 * something new, reading throws a `FakeExhausted`, which ends the test's loop.
 */
export class FakeUnit {
  /** A `fetch` that this unit answers. */
  readonly fetch: FetchLike = (input, init) => this.answer(new Request(input, init));
  /** The waits of the code under test; they take no time. */
  readonly time = new FakeTime();
  /** Every request that came. */
  readonly requests: Seen[] = [];
  /** How many live streams are open now. */
  openStreams = 0;
  /** Called when a live stream has nothing left to send; it may publish something. */
  onIdle: (() => unknown) | null = null;
  /** What the recording's first line says, or the place and the cameras of an empty unit. */
  readonly header: RecordingHeader;
  /** What changes when the unit starts anew. */
  boot: string;
  /** @internal */
  history: History;
  private readonly chunk: number | null;
  private readonly frames = new Map<string, FrameStore>();
  private readonly paths: ReadonlyMap<string, readonly JsonObject[]>;
  /** The recording's messages that have not come yet, the next one last. */
  private readonly future: Message[];
  private readonly nows: NowMessage[] = [];
  private readonly faults = new Map<Operation, Faults>();
  private log: Logged[] = [];
  private lastId = 0;
  private low = 0;

  /**
   * @param recording - A recording, or its lines, that says what there is; without it, an empty unit with one place
   * (`weighbridge`) and two cameras (`cam-a`, `cam-b`). A file is opened with `FakeUnit.open`.
   */
  constructor(recording: Recording | Iterable<string> | null = null, options: FakeUnitOptions = {}) {
    if (typeof recording === "string") throw new TypeError("a file is opened with FakeUnit.open(path)");
    const known = recording instanceof Recording || recording === null ? recording : recordingOf(recording);
    const { stored, storedFrames, chunk = null } = options;
    this.header = known?.header ?? usualHeader();
    this.boot = this.header.boot || "fake-boot-1";
    this.history = new History(this.header);
    this.chunk = chunk;
    this.paths = new Map(Object.entries(options.paths ?? {}));
    for (const [stream, frames] of Object.entries(options.frames ?? {})) {
      this.frames.set(stream, { all: [...frames], head: Math.min(storedFrames ?? Infinity, frames.length) });
    }
    this.future = [...(known?.messages ?? [])].reverse();
    for (let n = Math.min(stored ?? Infinity, this.future.length); n > 0; n--) this.advance();
  }

  /** A unit with what a recording says: a file (Node), an address, or bytes. */
  static async open(source: RecordingSource, options: FakeUnitOptions & ReadOptions = {}): Promise<FakeUnit> {
    return new FakeUnit(await readRecording(source, options), options);
  }

  // ---- what the unit comes to know ----------------------------------------------------------------------------------
  /** The next of the recording's messages comes; false when there is none left. */
  advance(): boolean {
    const next = this.future.pop();
    if (next === undefined) return false;
    this.take(next, next.time);
    return true;
  }

  /** A message comes: into the log and to the live streams. Its number in the log (null for a `now`). */
  publish(kind: string, data: JsonObject, { time = null }: { time?: Date | null } = {}): number | null {
    return this.take(readMessage(kind, data), time);
  }

  private take(message: Message, time: Date | null): number | null {
    this.history.add([message]);
    if (message instanceof NowMessage) this.nows.push(message);
    if (!LOGGED.has(message.kind)) return null;
    this.lastId++;
    this.log.push({ id: this.lastId, at: time === null ? this.newest() : time.getTime(), message });
    return this.lastId;
  }

  /** A visit closes (a `visit` message in the log). */
  closeVisit(visit: JsonObject): number | null {
    return this.publish("visit", { change: "closed", visit });
  }

  /** A visit the unit has in its history but not in its log, as it has those of imported days. */
  addVisit(visit: JsonObject): void {
    this.history.addVisit(Visit.read(visit));
  }

  /** A frame comes, as the API sends it. */
  addFrame(stream: string, frame: JsonObject): void {
    const store = this.frames.get(stream) ?? { all: [], head: 0 };
    this.frames.set(stream, store);
    store.all.splice(store.head++, 0, frame);
  }

  // ---- what goes wrong ----------------------------------------------------------------------------------------------
  private fault(operation: Operation): Faults {
    if (!Object.hasOwn(OPERATIONS, operation)) throw new TypeError(`no operation ${quoted(operation)}`);
    const faults = this.faults.get(operation) ?? { replies: [], ends: [], extra: [] };
    this.faults.set(operation, faults);
    return faults;
  }

  /** The next requests of an operation are refused. */
  fail(
    operation: Operation,
    {
      status = 503,
      code = "not_ready",
      message = "the unit is starting",
      retryMs = null,
      times = 1,
    }: { status?: number; code?: string; message?: string; retryMs?: number | null; times?: number } = {},
  ): void {
    const { replies } = this.fault(operation);
    for (let i = 0; i < times; i++) replies.push(new Problem(status, code, message, null, retryMs).reply());
  }

  /** The next request of an operation gets this reply. */
  reply(operation: Operation, response: Response): void {
    this.fault(operation).replies.push(response);
  }

  /** The next requests of an operation find no unit. */
  disconnect(operation: Operation, { times = 1 }: { times?: number } = {}): void {
    const { replies } = this.fault(operation);
    for (let i = 0; i < times; i++) replies.push(new TypeError("fetch failed"));
  }

  /** The next streams of an operation break after so many events. */
  breakAfter(
    events: number,
    { operation = "live", times = 1 }: { operation?: "live" | "streamFrames"; times?: number } = {},
  ): void {
    const { ends } = this.fault(operation);
    for (let i = 0; i < times; i++) ends.push({ after: events, last: null });
  }

  /** The unit ends the next streams of an operation after so many events. */
  byeAfter(
    events: number,
    {
      operation = "live",
      reason = "max_s",
      times = 1,
    }: { operation?: "live" | "streamFrames"; reason?: string; times?: number } = {},
  ): void {
    const { ends } = this.fault(operation);
    for (let i = 0; i < times; i++) ends.push({ after: events, last: sse("bye", { reason }) });
  }

  /** The next stream of an operation sends this text (event-stream format) after so many events. */
  inject(
    text: string,
    { after = 1, operation = "live" }: { after?: number; operation?: "live" | "streamFrames" } = {},
  ): void {
    this.fault(operation).extra.push({ after, text: encoder.encode(text) });
  }

  /** The log loses its oldest messages. */
  forget(messages: number): void {
    for (const { id } of this.log.splice(0, messages)) this.low = Math.max(this.low, id);
  }

  /**
   * The unit starts anew, with another `boot`. When it was wiped, it has also lost its log and its history, and numbers
   * start over.
   */
  restart({ wiped = false }: { wiped?: boolean } = {}): void {
    const counted = /^([^]+)-([0-9]+)$/.exec(this.boot);
    this.boot = counted === null ? `${this.boot}-2` : `${counted[1]}-${Number(counted[2]) + 1}`;
    if (!wiped) return;
    [this.log, this.lastId, this.low] = [[], 0, 0];
    this.history = new History(this.header);
  }

  // ---- requests -----------------------------------------------------------------------------------------------------
  private async answer(request: Request): Promise<Response> {
    await turn();
    throwIfAborted(request.signal);
    const url = new URL(request.url);
    const seen = { path: unescaped(url.pathname), headers: request.headers };
    let asked: Asked;
    try {
      asked = readRequest(request.method, url);
    } catch (e) {
      this.requests.push({ ...seen, operation: "", params: {} });
      return this.signed(refusal(e));
    }
    const { operation, query } = asked;
    this.requests.push({ ...seen, operation, params: Object.fromEntries(query) });
    const planned = this.fault(operation).replies.shift();
    if (planned instanceof Error) throw planned;
    if (planned !== undefined) return this.signed(planned);
    try {
      return this.signed(this.answers[operation](asked, request));
    } catch (e) {
      return this.signed(refusal(e));
    }
  }

  private signed(response: Response): Response {
    const signed = new Response(response.body, response);
    signed.headers.set("X-OM3-Boot", this.boot);
    return signed;
  }

  private readonly answers: Readonly<Record<Operation, Answer>> = {
    getRoot: () => {
      const model = this.history.streams().find((s) => s.model)?.model ?? null;
      return json({
        api: "pdigger-outdoors",
        version: "3.0.0",
        unit: this.unit(),
        boot: this.boot,
        time: iso(this.newest()),
        model: model === null ? null : { name: model, version: model },
        links: { self: BASE, visits: `${BASE}/visits`, live: `${BASE}/live` },
        limits: { page: PAGE, page_default: 50, live_s: 3600 },
      });
    },
    getOpenApi: () => {
      const paths = Object.entries(OPERATIONS).map(([operationId, [path]]) => [path, { get: { operationId } }]);
      const info = { title: "pDigger Outdoors, yard unit API", version: "3.0.0" };
      return json({ openapi: "3.1.0", info, paths: Object.fromEntries(paths) as JsonObject });
    },
    getHealth: () => {
      const { history } = this;
      return json({
        status: "ok",
        boot: this.boot,
        time: iso(this.newest()),
        uptime_s: 60,
        gather: { connected: true, model: null },
        streams: Object.fromEntries(history.streams().map((s) => [s.id, { state: s.state, reason: "" }])),
        places: Object.fromEntries(history.places().map((p) => [p.id, { alignment: p.alignment?.state ?? null }])),
      });
    },
    getMetrics: () => {
      const lines = [
        "# TYPE outdoors_visits gauge",
        `outdoors_visits ${this.history.allVisits().filter((v) => v.state !== "merged").length}`,
      ];
      for (const { id, state } of this.history.streams()) {
        lines.push(`outdoors_stream_live{stream="${id}"} ${state === "live" ? 1 : 0}`);
      }
      return new Response(`${lines.join("\n")}\n`, { headers: { "Content-Type": "text/plain" } });
    },

    listStreams: ({ query }) => {
      const [place, kind] = [this.place(query), choice(query, "kind", ["camera", "recording"])];
      const found = this.history.streams().filter((s) => fits(place, s.place) && fits(kind, s.kind));
      return json({ items: found.map((s) => s.raw) });
    },
    getStream: ({ name }) => json(this.history.stream(name).raw),
    listStreamFrames: (asked) => this.listStreamFrames(asked),
    getFrame: ({ name, part: g, query }) => {
      this.history.stream(name);
      const layers = layersOf(query);
      if (g !== "latest" && !/^[0-9]{1,15}$/.test(g)) throw bad("g", "g is a frame number or latest");
      const found = this.storedFrames(name).filter((f) => g === "latest" || f.g === Number(g));
      const frame = found.at(-1);
      if (frame === undefined) throw new Problem(404, "no_data", `frame ${g} of ${quoted(name)} is not kept`);
      return json(withLayers(frame, layers));
    },
    streamFrames: ({ name, query }, request) => {
      const { raw } = this.history.stream(name);
      const layers = layersOf(query);
      whole(query, "max_s", 900, 3600);
      return this.eventStream("streamFrames", this.frameEvents(name, raw, layers), request);
    },
    getStreamPicture: ({ name, query }) => {
      this.history.stream(name);
      const { start, end } = this.history.bounds(null, name);
      const at = this.when(query, "at", null, name) ?? end;
      if (at < start - PICTURE_MS || at > end + PICTURE_MS) {
        throw new Problem(404, "no_data", `stream ${quoted(name)} has no picture within 10 s of ${iso(at)}`);
      }
      return picture({ "X-OM3-Time": iso(Math.min(Math.max(at, start), end)) });
    },

    listPlaces: () => json({ items: this.history.places().map((p) => p.raw) }),
    getPlace: ({ name }) => json(this.history.place(name).raw),
    getNow: ({ name, query }) => {
      const kind = choice(query, "kind", KINDS);
      this.history.place(name);
      const at = this.when(query, "at", name, null);
      return json(at === null ? this.now(name, kind) : this.history.at(name, at, kind).raw);
    },
    getAlignment: ({ name }) => json(this.history.alignment(name).raw),

    listVisits: (asked) => {
      const { query } = asked;
      const [place, stream] = this.where(query);
      const ask = {
        place,
        stream,
        kind: choice(query, "kind", KINDS),
        type: choice(query, "type", [...NOUNS.keys(), "none"]),
        load: choice(query, "load", LOADS),
        state: choice(query, "state", ["open", "closed", "merged"]),
        zone: this.zone(query, place),
        complete: flag(choice(query, "complete", ["true", "false"])),
        minS: seconds(query, "min_s"),
      };
      const [sign, limit] = [orderOf(query), whole(query, "limit", 50, PAGE)];
      const [start, end] = this.interval(asked, place, stream);
      const found = this.history.visits({ ...ask, start, end });
      const rows = found.map((v) => ({ at: v.start.getTime(), id: v.id, raw: v.raw }));
      return this.sorted(asked, rows, sign, limit, [start, end]);
    },
    getVisit: ({ name }) => json(this.history.visit(name).raw),
    getVisitPath: ({ name, query }) => {
      const gap = halfEven((seconds(query, "step") ?? 0) * 1000); // as the unit rounds it
      const found = this.history.visit(name);
      const given = this.paths.get(name) ?? [];
      const all = given.length ? given : straight(found);
      const points: JsonObject[] = [];
      for (const point of all) {
        const [at, before] = [timeOf(point), timeOf(points.at(-1))];
        if (at === null || before === null || at - before >= gap) points.push(point);
      }
      if (points.at(-1) !== all.at(-1)) points.push(all.at(-1) as JsonObject); // the last point always
      const units = this.history.places().find((p) => p.id === found.place)?.units ?? null;
      return json({ visit: name, units, points });
    },
    getVisitPicture: ({ name, query }) => {
      choice(query, "when", ["best", "arrived", "left"]);
      if (this.history.visit(name).picture) return picture({});
      throw new Problem(404, "no_data", `visit ${quoted(name)} has no picture of that moment`);
    },
    listEvents: (asked) => {
      const { query } = asked;
      const [place, stream] = this.where(query);
      const [visit, kind] = [visitId(query), choice(query, "kind", EVENT_KINDS)];
      const [sign, limit] = [orderOf(query), whole(query, "limit", 50, PAGE)];
      const [start, end] = this.interval(asked, place, stream);
      const found = this.history.events({ place, stream, visit, kind, start, end });
      const rows = found.map((e) => ({ at: e.time.getTime(), id: e.id ?? "", raw: e.raw }));
      return this.sorted(asked, rows, sign, limit, [start, end]);
    },
    getCounts: (asked) => {
      const { query } = asked;
      const [place, kind] = [this.place(query), choice(query, "kind", KINDS)];
      const bucket = choice(query, "bucket", ["hour", "day"]);
      const [start, end] = this.interval(asked, place, null);
      const counts = this.history.counts({ place, kind, start, end }, bucket); // no data, too many buckets: first
      const [zone, minS] = [this.zone(query, place), seconds(query, "min_s")];
      if (zone === null && minS === null) return json(counts.raw);
      return json(this.history.counts({ place, kind, zone, minS, start, end }, bucket).raw);
    },

    live: ({ query }, request) => {
      const [place, stream] = this.where(query);
      const kinds = some(query, "kinds", MESSAGE_KINDS);
      whole(query, "max_s", 900, 3600);
      const since = this.when(query, "since", place, stream);
      const last = request.headers.get("Last-Event-ID");
      if (last !== null && !/^[0-9]{1,18}$/.test(last)) {
        throw bad("Last-Event-ID", "Last-Event-ID is the id of a message of this stream");
      }
      const wants = this.wants(place, stream, kinds);
      return this.eventStream("live", this.liveEvents(wants, since, last === null ? null : Number(last)), request);
    },
    exportLog: (asked, request) => {
      const { query } = asked;
      const place = this.place(query);
      const kinds = some(query, "kinds", LOG_KINDS);
      const [from, to] = this.interval(asked, place, null);
      const wants = this.wants(place, null, kinds);
      const kept = this.log.filter(({ at, message }) => wants(message) && within(at, [from, to]));
      const head = {
        schema: SCHEMA,
        unit: this.unit(),
        boot: this.boot,
        time: iso(this.newest()),
        place,
        from: isoOrNull(from),
        to: isoOrNull(to),
        kinds: [...kinds],
      };
      const lines = kept.map(({ id, at, message }) => ({ id, time: iso(at), kind: message.kind, data: message.data }));
      const body = bodyOf(linesOf([head, ...lines]), this.chunk, request.signal, () => undefined);
      return new Response(body, { headers: { "Content-Type": "application/x-ndjson" } });
    },
  };

  // ---- what there is ------------------------------------------------------------------------------------------------
  private unit(): JsonObject {
    return { id: this.header.unitId || "yard-unit", name: this.header.unitName || "Yard unit" };
  }

  /** The unit's time: that of its newest data. */
  private newest(): number {
    const { time, end } = this.header;
    return attempt(() => this.history.bounds().end) ?? (time ?? end)?.getTime() ?? USUAL_TIME;
  }

  /** The newest picture of a place, live when one of its streams is. */
  private now(place: string, kind: string | null = null): JsonObject {
    const nothing = { place, time: null, objects: [], vehicles: 0, people: 0, alignment: null };
    const now = attempt(() => this.history.now(place, kind).raw) ?? nothing;
    const live = now.time !== null && this.history.streams().some((s) => s.place === place && s.state === "live");
    const known = attempt(() => this.history.alignment(place));
    const said = now.alignment ?? "";
    const says = typeof said === "object" ? Object.keys(said).length > 0 : Boolean(said);
    const brief: JsonObject = known === null || says ? {} : { alignment: { state: known.state, text: known.text } };
    return { ...now, ...brief, live, age_s: live ? 0.5 : null };
  }

  private storedFrames(stream: string): JsonObject[] {
    const store = this.frames.get(stream);
    return store === undefined ? [] : store.all.slice(0, store.head);
  }

  private listStreamFrames(asked: Asked): Response {
    const { name: stream, query } = asked;
    this.history.stream(stream);
    const limit = whole(query, "limit", 50, PAGE);
    const every = seconds(query, "every");
    const step = every === null ? -Infinity : every * 1000 - 1;
    const layers = layersOf(query);
    const interval = this.interval(asked, null, stream);
    const after = readCursor(asked)?.at ?? -Infinity;
    const found: JsonObject[] = [];
    let last = after;
    for (const frame of this.storedFrames(stream).map(Frame.read)) {
      const t = frame.time.getTime();
      if (!within(t, interval) || t <= after || t - last < step) continue;
      if (found.length === limit) return this.page(asked, found, { at: last, id: "" }, interval);
      last = t;
      found.push(withLayers(frame.raw, layers));
    }
    return this.page(asked, found, null, interval);
  }

  // ---- live ---------------------------------------------------------------------------------------------------------
  /** Which messages a stream of the unit is asked for (UNIT.md, 8.2). */
  private wants(place: string | null, stream: string | null, kinds: readonly string[]): (m: Message) => boolean {
    return (m) => {
      if (!kinds.includes(m.kind)) return false;
      const about = this.about(m);
      return fits(place, about.place) && (stream === null || about.streams.includes(stream));
    };
  }

  /** The place and the streams a message is about. */
  private about(m: Message): { place: string | null; streams: readonly (string | null)[] } {
    if (m instanceof VisitMessage) return { place: m.visit.place, streams: m.visit.cameras.map((c) => c.stream) };
    if (m instanceof EventMessage) return { place: m.event.place, streams: [m.event.stream] };
    if (m instanceof StreamMessage) return { place: m.stream.place, streams: [m.stream.id] };
    if (m instanceof AlignmentMessage) {
      return { place: m.alignment.place, streams: m.alignment.streams.map((s) => s.stream) };
    }
    const { place } = (m as NowMessage).now;
    const its = this.history.streams().filter((s) => s.place === place);
    return { place, streams: its.map((s) => s.id) };
  }

  private async *liveEvents(wants: (m: Message) => boolean, since: number | null, last: number | null): Events {
    const head = this.lastId;
    const replayed = last === null && since === null ? null : iso(since ?? this.newest());
    yield sse("hello", { boot: this.boot, id: head, time: iso(this.newest()), replayed_from: replayed });
    let cursor = head;
    if (last !== null) {
      if (last > head) yield sse("gap", { missed: null });
      else {
        if (last < this.low) yield sse("gap", { missed: this.low - last });
        cursor = Math.max(last, this.low);
      }
    } else if (since !== null) {
      if (this.low > 0 && (this.log[0]?.at ?? Infinity) > since) yield sse("gap", { missed: null });
      cursor = (this.log.find(({ at }) => at >= since)?.id ?? head + 1) - 1;
    }
    let nows = this.nows.length;
    const first = this.history.places().map(({ id }) => this.now(id));
    for (const now of first) if (now.time !== null && wants(readMessage("now", now))) yield sse("now", now);
    for (;;) {
      const ready = this.log.filter(({ id }) => id > cursor);
      for (const { id, at, message } of ready) {
        cursor = id;
        const asked = since === null || last !== null || id > head || at >= since;
        if (asked && wants(message)) yield sse(message.kind, message.data, id);
      }
      const fresh = this.nows.slice(nows);
      nows += fresh.length;
      for (const message of fresh) if (wants(message)) yield sse("now", message.data);
      if (ready.length + fresh.length === 0 && !this.advance()) await this.idle("the live stream");
    }
  }

  private async *frameEvents(stream: string, raw: JsonObject, layers: readonly string[]): Events {
    yield sse("stream", raw);
    let at = this.storedFrames(stream).length;
    for (;;) {
      const store = this.frames.get(stream);
      const frame = this.storedFrames(stream)[at];
      if (frame !== undefined) {
        at++;
        yield sse("frame", withLayers(frame, layers));
      } else if (store !== undefined && store.head < store.all.length) store.head++;
      else await this.idle(`the live frames of ${stream}`);
    }
  }

  /** Nothing is left to send: `onIdle` may change that. */
  private async idle(what: string): Promise<void> {
    const before = this.progress();
    await turn();
    await this.onIdle?.();
    if (this.progress() === before) throw new FakeExhausted(`${what} has nothing left to send`);
  }

  private progress(): string {
    const frames = sum([...this.frames.values()].map(({ head }) => head));
    return [this.lastId, this.nows.length, frames, this.future.length].join();
  }

  private eventStream(operation: Operation, events: Events, { signal }: Request): Response {
    const { ends, extra } = this.fault(operation);
    const chunks = streamBody(events, ends.shift() ?? { after: Infinity, last: null }, extra.splice(0));
    this.openStreams++;
    const body = bodyOf(chunks, this.chunk, signal, () => {
      this.openStreams--;
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  }

  // ---- parameters and pages -----------------------------------------------------------------------------------------
  private place(query: Query): string | null {
    const ids = this.history.places().map((p) => p.id);
    return choice(query, "place", ids);
  }

  /** The place and the stream, which must fit each other. */
  private where(query: Query): [place: string | null, stream: string | null] {
    const places = new Map(this.history.streams().map((s) => [s.id, s.place]));
    const [place, stream] = [this.place(query), choice(query, "stream", [...places.keys()])];
    if (place === null || stream === null) return [place, stream];
    if ((places.get(stream) ?? place) === place) return [place, stream];
    throw bad("stream", `stream ${quoted(stream)} is not at place ${quoted(place)}`);
  }

  /** One of the place's zones (of any place's, when none is named). */
  private zone(query: Query, place: string | null): string | null {
    const places = this.history.places().filter((p) => fits(place, p.id));
    const ids = new Set(places.flatMap((p) => p.zones.map((z) => z.id)));
    return choice(query, "zone", [...ids].sort(compareText));
  }

  private when(
    query: Query,
    name: "from" | "to" | "at" | "since",
    place: string | null,
    stream: string | null,
  ): number | null {
    const text = query.get(name);
    return text === undefined ? null : this.history.time(text, name, place, stream);
  }

  /** The stretch of time a request asks for; a page that goes on has it in its cursor. */
  private interval(asked: Asked, place: string | null, stream: string | null): Interval {
    const mark = readCursor(asked);
    if (mark !== null) return [parseTime(mark.from ?? ""), parseTime(mark.to ?? "")];
    const { query } = asked;
    const [from, to] = [this.when(query, "from", place, stream), this.when(query, "to", place, stream)];
    if (from === null || to === null || from <= to) return [from, to];
    throw bad("from", `from (${iso(from)}) is after to (${iso(to)})`);
  }

  /** A page of rows in the order of their time and id (`sign` -1: the newest first). */
  private sorted(asked: Asked, rows: Row[], sign: number, limit: number, interval: Interval): Response {
    const mark = readCursor(asked);
    const left = rows
      .sort((a, b) => sign * compareRows(a, b))
      .filter((row) => mark === null || sign * compareRows(row, mark) > 0);
    const last = left.length > limit ? (left[limit - 1] as Row) : null;
    const items = left.slice(0, limit).map((row) => row.raw);
    return this.page(asked, items, last, interval);
  }

  private page(asked: Asked, items: JsonObject[], last: Spot | null, [from, to]: Interval): Response {
    const stretch = { from: isoOrNull(from), to: isoOrNull(to) };
    const { name, query } = asked;
    const [place, stream] = [query.get("place") ?? null, name || (query.get("stream") ?? null)];
    const known = from === null || to === null ? attempt(() => this.history.bounds(place, stream)) : null;
    const [lo, hi] = [from ?? known?.start ?? null, to ?? known?.end ?? null];
    const [start, end] = lo !== null && hi !== null && lo > hi ? (from === null ? [hi, hi] : [lo, lo]) : [lo, hi];
    return json({
      items,
      next: last === null ? null : writeCursor(asked, { ...stretch, at: last.at, id: last.id }),
      from: isoOrNull(start),
      to: isoOrNull(end),
    });
  }
}

// ---- small parts ----------------------------------------------------------------------------------------------------
/** One place with two cameras, one zone and one gate. */
function usualHeader(): RecordingHeader {
  const camera = (id: string, name: string): JsonObject => ({
    id,
    name,
    place: "weighbridge",
    kind: "camera",
    state: "live",
    fps: 5,
    clock: { source: "received", verified: true },
    calibrated: true,
    picture: true,
    model: "fake-model",
  });
  const corners = [
    [4, -1.5],
    [19, -1.5],
    [19, 1.5],
    [4, 1.5],
  ];
  const line = [
    [20, -3],
    [20, 3],
  ];
  const place = {
    id: "weighbridge",
    name: "Weighbridge",
    units: "m",
    streams: ["cam-a", "cam-b"],
    live: true,
    zones: [{ id: "scale", name: "Scale", polygon: corners }],
    gates: [{ id: "barrier", name: "Barrier", line }],
    cameras: [],
    alignment: { state: "aligned", text: "2 cameras agree within 0.6 m." },
  };
  return RecordingHeader.read({
    schema: SCHEMA,
    unit: { id: "yard-unit", name: "Yard unit" },
    places: [place],
    streams: [camera("cam-a", "Gatehouse"), camera("cam-b", "Scale house")],
  });
}

/** Lets everything else go on for a moment. */
function turn(): Promise<void> {
  return new Promise((resolve) => void later(resolve, 0));
}

/** What something gives; null when it fails. */
function attempt<T>(work: () => T): T | null {
  try {
    return work();
  } catch {
    return null;
  }
}

/** The reply to a request that cannot be answered. */
function refusal(e: unknown): Response {
  if (e instanceof Problem) return e.reply();
  if (!(e instanceof OutdoorsError)) throw e;
  const status = e.status ?? (e.code === "no_data" ? 404 : 400);
  return new Problem(status, e.code, e.message, e.field).reply();
}

/** The time of a point of a path. */
function timeOf(point: JsonObject | undefined): number | null {
  return typeof point?.time === "string" ? parseTime(point.time) : null;
}

function compareRows(a: Spot, b: Spot): number {
  return a.at - b.at || compareText(a.id, b.id);
}

function fits(asked: string | null, is: string | null): boolean {
  return asked === null || asked === is;
}

function flag(word: string | null): boolean | null {
  return word === null ? null : word === "true";
}

function isoOrNull(t: number | null): string | null {
  return t === null ? null : iso(t);
}

/** 1 for the oldest first (`order=asc`, the default), -1 for the newest first. */
function orderOf(query: Query): number {
  return choice(query, "order", ["asc", "desc"]) === "desc" ? -1 : 1;
}

/** A number rounded as Python rounds it: a half to the even neighbour. */
function halfEven(x: number): number {
  const near = Math.round(x);
  return near - x === 0.5 && near % 2 !== 0 ? near - 1 : near;
}

function within(t: number, [from, to]: Interval): boolean {
  return (from === null || t >= from) && (to === null || t <= lastMs(to));
}

function layersOf(query: Query): readonly string[] {
  return some(query, "layers", ["clean", "raw"], ["clean"]);
}

function withLayers(frame: JsonObject, layers: readonly string[]): JsonObject {
  if (layers.includes("raw")) return { raw: null, ...frame };
  return Object.fromEntries(Object.entries(frame).filter(([key]) => key !== "raw"));
}

function picture(headers: Record<string, string>): Response {
  return new Response(JPEG, { headers: { "Content-Type": "image/jpeg", ...headers } });
}

/** A path nobody measured: a straight line of two points. */
function straight({ start, end, cameras }: Visit): JsonObject[] {
  return [start, end ?? start].map((t, x) => ({
    time: iso(t),
    x,
    y: 0,
    heading_deg: 0,
    speed_mps: null,
    cameras: cameras.map((c) => c.stream),
    mode: "observed",
  }));
}

function sse(event: string, data: JsonObject, id?: number): Uint8Array {
  const number = id === undefined ? "" : `id: ${id}\n`;
  return encoder.encode(`${number}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function* linesOf(lines: readonly JsonObject[]): AsyncGenerator<Uint8Array, void, undefined> {
  for (const line of lines) yield encoder.encode(`${JSON.stringify(line)}\n`);
}

async function* streamBody(
  events: Events,
  end: Faults["ends"][number],
  extra: Faults["extra"],
): AsyncGenerator<Uint8Array, void, undefined> {
  yield encoder.encode("retry: 3000\n\n");
  let sent = 0;
  for (;;) {
    for (const { after, text } of extra) if (after === sent) yield text;
    if (sent >= end.after) {
      if (end.last === null) throw new TypeError("terminated");
      yield end.last;
      return;
    }
    yield (await events.next()).value;
    sent++;
  }
}

/** A body that is made as it is read, in pieces of so many bytes. */
function bodyOf(
  chunks: AsyncIterable<Uint8Array>,
  size: number | null,
  signal: AbortSignal,
  ended: () => void,
): ReadableStream<Uint8Array> {
  const parts = partsOf(chunks, size);
  let open = true;
  const end = (): void => {
    if (open) ended();
    open = false;
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const cut = (): void => {
          end();
          controller.error(abortReason(signal));
        };
        signal.addEventListener("abort", cut, { once: true });
      },
      async pull(controller) {
        try {
          const { done, value } = await parts.next();
          if (!done) return controller.enqueue(value);
          end();
          controller.close();
        } catch (e) {
          end();
          throw e;
        }
      },
      cancel: end,
    },
    { highWaterMark: 0 },
  );
}

async function* partsOf(
  chunks: AsyncIterable<Uint8Array>,
  size: number | null,
): AsyncGenerator<Uint8Array, void, undefined> {
  for await (const chunk of chunks) {
    const most = size || chunk.length;
    for (let at = 0; at < chunk.length; at += most) yield chunk.subarray(at, at + most);
  }
}
