/**
 * The API's operations as calls: the path, the parameters, and how the reply is read (SDK-DESIGN.md, 3.3).
 *
 * A call does nothing by itself: a `Wire` sends it. So simple and advanced mode share every path and every parameter.
 */
import { OutdoorsError } from "../errors.js";
import { Alignment, Counts, Event, Frame, Health, Now, Page, Path, Place, Root, Stream, Visit } from "../models.js";
import type { Metric } from "../models.js";
import type { Described } from "../report.js";
import { NO_NAMES, describePicture, type Names } from "../text.js";
import { iso, parseTime, timeParam, type TimeLike } from "../times.js";
import { decodeText } from "./bytes.js";
import { writeFile } from "./files.js";
import { isObject, parseJson, type JsonObject } from "./json.js";
import { decodeError } from "./reader.js";
import type { Words } from "./scope.js";
import { trimmed } from "./strings.js";

/** The path every operation's path comes after. */
export const BASE = "/api/v3";
/** The largest page the API gives. */
export const PAGE = 200;

/** An HTTP reply, whole. */
export interface Reply {
  readonly status: number;
  readonly headers: Headers;
  readonly content: Uint8Array;
}

/** A picture (JPEG). */
export class Picture implements Described {
  constructor(
    readonly jpeg: Uint8Array,
    /** When it was taken; null when the unit does not say. */
    readonly time: Date | null = null,
    /** The stream, or the visit and the moment. */
    readonly source: string = "",
  ) {}

  /** One line of plain English. */
  describe(): string {
    return describePicture(this.source, this.time, this.jpeg.length);
  }

  /** The same as data, without the picture itself. */
  toDict(): JsonObject {
    return { source: this.source, time: this.time === null ? null : iso(this.time), bytes: this.jpeg.length };
  }

  /** What `JSON.stringify` writes. */
  toJSON(): JsonObject {
    return this.toDict();
  }

  /** Writes the picture to a file (Node). */
  save(path: string | URL): Promise<void> {
    return writeFile(path, this.jpeg);
  }
}

/** The unit's metrics: as it sent them, and read. */
export interface Metrics {
  readonly text: string;
  readonly items: readonly Metric[];
}

type Pairs = readonly (readonly [name: string, value: string])[];

/** One request. */
export interface Question {
  readonly operation: string;
  readonly path: string;
  readonly params: Pairs;
  readonly accept: string;
  /** The number to go on from. */
  readonly lastEventId: number | null;
}

/** One request, and how its reply is read. */
export interface Call<T> extends Question {
  readonly read: (reply: Reply) => T;
}

/** The same request with another parameter. */
export function withParam<Q extends Question>(question: Q, name: string, value: string): Q {
  return { ...question, params: [...question.params.filter(([other]) => other !== name), [name, value]] };
}

type Value = string | number | boolean | readonly string[] | null | undefined;

/** The parameters that were given; a list is joined with commas. */
function params(given: Readonly<Record<string, Value>>): Pairs {
  return Object.entries(given).flatMap(([name, v]) =>
    v === null || v === undefined ? [] : [[name, typeof v === "object" ? v.join(",") : String(v)] as const],
  );
}

function time(value: TimeLike | null | undefined, field: string): string | null {
  return value === null || value === undefined ? null : timeParam(value, field);
}

function question(operation: string, path: string, accept: string, pairs: Pairs = []): Question {
  return { operation, path, params: pairs, accept, lastEventId: null };
}

function call<T>(operation: string, path: string, accept: string, read: (reply: Reply) => T, pairs?: Pairs): Call<T> {
  return { ...question(operation, path, accept, pairs), read };
}

/** A call whose reply is JSON. */
function get<T>(operation: string, path: string, read: (data: unknown) => T, pairs: Pairs = []): Call<T> {
  return call(operation, path, "application/json", (reply) => read(readJson(reply, operation)), pairs);
}

function readJson({ content }: Reply, what: string): unknown {
  try {
    return parseJson(new TextDecoder("utf-8", { fatal: true }).decode(content));
  } catch (e) {
    throw decodeError(`${what}: the reply is not JSON (${String(e)})`, e);
  }
}

/** A name as a part of a path. */
function seg(name: string): string {
  return encodeURIComponent(name).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function pageOf<T>(read: (data: unknown) => T): (data: unknown) => Page<T> {
  return (data) => Page.read(data, read);
}

function itemsOf<T>(read: (data: unknown) => T): (data: unknown) => readonly T[] {
  return (data) => Page.read(data, read).items;
}

// ---- the operations, in the order of UNIT.md 8.2 --------------------------------------------------------------------
export function getRoot(): Call<Root> {
  return get("getRoot", "/", Root.read);
}

export function getOpenApi(): Call<JsonObject> {
  return get("getOpenApi", "/openapi.json", (data) => {
    if (!isObject(data)) throw decodeError("getOpenApi: not a JSON object");
    return data;
  });
}

export function getHealth(): Call<Health> {
  return get("getHealth", "/health", Health.read);
}

export function getMetrics(): Call<Metrics> {
  return call("getMetrics", "/metrics", "text/plain", (reply) => readMetrics(decodeText(reply.content)));
}

/** Parameters of `listStreams`. */
export interface ListStreamsParams {
  place?: string | null;
  /** `camera` or `recording`. */
  kind?: string | null;
}

export function listStreams({ place, kind }: ListStreamsParams = {}): Call<readonly Stream[]> {
  return get("listStreams", "/streams", itemsOf(Stream.read), params({ place, kind }));
}

export function getStream(stream: string): Call<Stream> {
  return get("getStream", `/streams/${seg(stream)}`, Stream.read);
}

/** Parameters of `listStreamFrames`. */
export interface ListStreamFramesParams {
  from?: TimeLike | null;
  to?: TimeLike | null;
  limit?: number | null;
  cursor?: string | null;
  /** `clean`, `raw` or both. */
  layers?: Words | null;
  /** At least so many seconds between frames. */
  every?: number | null;
}

export function listStreamFrames(stream: string, ask: ListStreamFramesParams = {}): Call<Page<Frame>> {
  const { from, to, limit, cursor, layers, every } = ask;
  const pairs = params({ from: time(from, "from"), to: time(to, "to"), limit, cursor, layers, every });
  return get("listStreamFrames", `/streams/${seg(stream)}/frames`, pageOf(Frame.read), pairs);
}

export function getFrame(stream: string, g: number | "latest", layers?: Words | null): Call<Frame> {
  return get("getFrame", `/streams/${seg(stream)}/frames/${seg(String(g))}`, Frame.read, params({ layers }));
}

/** Parameters of `streamFrames`. */
export interface StreamFramesParams {
  layers?: Words | null;
  /** The unit ends the connection after so many seconds. */
  maxS?: number | null;
}

export function streamFrames(stream: string, { layers, maxS }: StreamFramesParams = {}): Question {
  const pairs = params({ layers, max_s: maxS });
  return question("streamFrames", `/streams/${seg(stream)}/live`, "text/event-stream", pairs);
}

export function getStreamPicture(stream: string, at?: TimeLike | null): Call<Picture> {
  const pairs = params({ at: time(at, "at") });
  return call(
    "getStreamPicture",
    `/streams/${seg(stream)}/picture`,
    "image/jpeg",
    (r) => readPicture(r, stream),
    pairs,
  );
}

export function listPlaces(): Call<readonly Place[]> {
  return get("listPlaces", "/places", itemsOf(Place.read));
}

export function getPlace(place: string): Call<Place> {
  return get("getPlace", `/places/${seg(place)}`, Place.read);
}

/** Parameters of `getNow`. */
export interface GetNowParams {
  at?: TimeLike | null;
  kind?: string | null;
}

export function getNow(place: string, { at, kind }: GetNowParams = {}): Call<Now> {
  return getNamedNow(place, { at, kind }, NO_NAMES);
}

/** `getNow` by somebody who knows what zones are called. */
export function getNamedNow(place: string, { at, kind }: GetNowParams, names: Names): Call<Now> {
  const pairs = params({ at: time(at, "at"), kind });
  return get("getNow", `/places/${seg(place)}/now`, (data) => Now.read(data, names), pairs);
}

export function getAlignment(place: string): Call<Alignment> {
  return get("getAlignment", `/places/${seg(place)}/alignment`, Alignment.read);
}

/** Parameters of `listVisits`. */
export interface ListVisitsParams {
  place?: string | null;
  stream?: string | null;
  kind?: string | null;
  type?: string | null;
  load?: string | null;
  state?: string | null;
  zone?: string | null;
  complete?: boolean | null;
  minS?: number | null;
  from?: TimeLike | null;
  to?: TimeLike | null;
  /** `asc` or `desc`. */
  order?: string | null;
  limit?: number | null;
  cursor?: string | null;
}

export function listVisits(ask: ListVisitsParams = {}): Call<Page<Visit>> {
  const { place, stream, kind, type, load, state, zone, complete, minS, from, to, order, limit, cursor } = ask;
  const pairs = params({
    place,
    stream,
    kind,
    type,
    load,
    state,
    zone,
    complete,
    min_s: minS,
    from: time(from, "from"),
    to: time(to, "to"),
    order,
    limit,
    cursor,
  });
  return get("listVisits", "/visits", pageOf(Visit.read), pairs);
}

export function getVisit(visit: string): Call<Visit> {
  return get("getVisit", `/visits/${seg(visit)}`, Visit.read);
}

export function getVisitPath(visit: string, step?: number | null): Call<Path> {
  return get("getVisitPath", `/visits/${seg(visit)}/path`, Path.read, params({ step }));
}

const MOMENTS = new Map([
  ["best", "best view"],
  ["arrived", "as it came"],
  ["left", "as it left"],
]);

export function getVisitPicture(visit: string, when?: string | null): Call<Picture> {
  const moment = MOMENTS.get(when ?? "best") ?? when;
  const read = (r: Reply): Picture => readPicture(r, `${visit} (${moment})`);
  return call("getVisitPicture", `/visits/${seg(visit)}/picture`, "image/jpeg", read, params({ when }));
}

/** Parameters of `listEvents`. */
export interface ListEventsParams {
  place?: string | null;
  stream?: string | null;
  visit?: string | null;
  kind?: string | null;
  from?: TimeLike | null;
  to?: TimeLike | null;
  /** `asc` or `desc`. */
  order?: string | null;
  limit?: number | null;
  cursor?: string | null;
}

export function listEvents(ask: ListEventsParams = {}, names: Names = NO_NAMES): Call<Page<Event>> {
  const { place, stream, visit, kind, from, to, order, limit, cursor } = ask;
  const pairs = params({
    place,
    stream,
    visit,
    kind,
    from: time(from, "from"),
    to: time(to, "to"),
    order,
    limit,
    cursor,
  });
  return get(
    "listEvents",
    "/events",
    pageOf((data) => Event.read(data, names)),
    pairs,
  );
}

/** Parameters of `getCounts`. */
export interface GetCountsParams {
  place?: string | null;
  kind?: string | null;
  zone?: string | null;
  minS?: number | null;
  from?: TimeLike | null;
  to?: TimeLike | null;
  /** `hour` or `day`. */
  bucket?: string | null;
}

export function getCounts(ask: GetCountsParams = {}): Call<Counts> {
  const { place, kind, zone, minS, from, to, bucket } = ask;
  const pairs = params({ place, kind, zone, min_s: minS, from: time(from, "from"), to: time(to, "to"), bucket });
  return get("getCounts", "/counts", Counts.read, pairs);
}

/** Parameters of `live`. */
export interface LiveParams {
  place?: string | null;
  stream?: string | null;
  /** Which messages: a list, or one text with commas. */
  kinds?: Words | null;
  since?: TimeLike | null;
  /** The unit ends the connection after so many seconds. */
  maxS?: number | null;
  /** The number of the last message you have. */
  lastEventId?: number | null;
}

export function live({ place, stream, kinds, since, maxS, lastEventId = null }: LiveParams = {}): Question {
  const pairs = params({ place, stream, kinds, since: time(since, "since"), max_s: maxS });
  return { ...question("live", "/live", "text/event-stream", pairs), lastEventId };
}

/** Parameters of `exportLog`. */
export interface ExportLogParams {
  place?: string | null;
  from?: TimeLike | null;
  to?: TimeLike | null;
  /** Which messages: a list, or one text with commas. */
  kinds?: Words | null;
}

export function exportLog({ place, from, to, kinds }: ExportLogParams = {}): Question {
  const pairs = params({ place, from: time(from, "from"), to: time(to, "to"), kinds });
  return question("exportLog", "/export", "application/x-ndjson", pairs);
}

// ---- reading replies ------------------------------------------------------------------------------------------------
function readPicture({ content, headers, status }: Reply, source: string): Picture {
  if (content.length === 0) {
    throw new OutdoorsError("decode", `picture of ${source}: the reply is empty`, { status });
  }
  const ms = parseTime(headers.get("X-OM3-Time") ?? "");
  return new Picture(content, ms === null ? null : new Date(ms), source);
}

/** `name{label="value",...} number`, without a time behind it. */
const METRIC = /^([A-Za-z_:][\w:]*) ?(?:\{([^]*)\})?[ \t]+([^ \t\n\r\f\v]+)$/;
const LABEL = /[ ,]*([A-Za-z_]\w*)="((?:[^"\\]|\\[^])*)"[ ,]*/y;

/** The Prometheus text format: `name{label="value",...} number`; lines that are not that are left out. */
export function readMetrics(text: string): Metrics {
  return { text, items: text.split("\n").flatMap((line) => readMetric(trimmed(line, " \t\r"))) };
}

function readMetric(line: string): Metric[] {
  const m = METRIC.exec(line);
  if (m === null) return [];
  const [name, labels, value] = [m[1] as string, readLabels(m[2] ?? ""), readNumber(m[3] as string)];
  return labels === null || value === null ? [] : [{ name, labels, value }];
}

/** `1`, `2.5e3`, `NaN`, `+Inf`; null when it is no number. */
function readNumber(text: string): number | null {
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text)) return Number(text);
  if (/^[+-]?nan$/i.test(text)) return NaN;
  if (!/^[+-]?inf(inity)?$/i.test(text)) return null;
  return text.startsWith("-") ? -Infinity : Infinity;
}

/** `a="x",b="y"`; null when it is not that. A value may hold `\"`, `\\` and `\n`. */
function readLabels(text: string): Record<string, string> | null {
  const out: [string, string][] = [];
  for (LABEL.lastIndex = 0; LABEL.lastIndex < text.length;) {
    const m = LABEL.exec(text);
    if (m === null) return null;
    out.push([m[1] as string, (m[2] as string).replace(/\\(["\\n])/g, (_, c: string) => (c === "n" ? "\n" : c))]);
  }
  return Object.fromEntries(out);
}
