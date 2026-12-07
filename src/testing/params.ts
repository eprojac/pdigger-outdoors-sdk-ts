/** The operations, their parameters, and how the unit checks them (UNIT.md, section 8). */
import { BASE } from "../internal/calls.js";
import type { JsonObject } from "../internal/json.js";
import { compareText, quoted } from "../internal/strings.js";

/** Every operation: its path and its parameters. */
export const OPERATIONS = {
  getRoot: ["/", []],
  getOpenApi: ["/openapi.json", []],
  getHealth: ["/health", []],
  getMetrics: ["/metrics", []],
  listStreams: ["/streams", ["place", "kind"]],
  getStream: ["/streams/{stream}", []],
  listStreamFrames: ["/streams/{stream}/frames", ["from", "to", "limit", "cursor", "layers", "every"]],
  getFrame: ["/streams/{stream}/frames/{g}", ["layers"]],
  streamFrames: ["/streams/{stream}/live", ["layers", "max_s"]],
  getStreamPicture: ["/streams/{stream}/picture", ["at"]],
  listPlaces: ["/places", []],
  getPlace: ["/places/{place}", []],
  getNow: ["/places/{place}/now", ["at", "kind"]],
  getAlignment: ["/places/{place}/alignment", []],
  listVisits: [
    "/visits",
    [
      ...["place", "stream", "kind", "type", "load", "state", "zone", "complete", "min_s"],
      ...["from", "to", "order", "limit", "cursor"],
    ],
  ],
  getVisit: ["/visits/{visit}", []],
  getVisitPath: ["/visits/{visit}/path", ["step"]],
  getVisitPicture: ["/visits/{visit}/picture", ["when"]],
  listEvents: ["/events", ["place", "stream", "visit", "kind", "from", "to", "order", "limit", "cursor"]],
  getCounts: ["/counts", ["place", "kind", "zone", "min_s", "from", "to", "bucket"]],
  live: ["/live", ["place", "stream", "kinds", "since", "max_s"]],
  exportLog: ["/export", ["place", "from", "to", "kinds"]],
} as const satisfies Record<string, readonly [path: string, params: readonly string[]]>;

/** The name of an operation, such as `getRoot`. */
export type Operation = keyof typeof OPERATIONS;

/** An error reply. */
export class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly field: string | null = null,
    readonly retryMs: number | null = null,
  ) {
    super(message);
  }

  reply(): Response {
    const { status, code, message, field, retryMs } = this;
    const response = json({ error: { code, message, field, retry_ms: retryMs } }, status);
    if (retryMs !== null) response.headers.set("Retry-After", String(Math.max(1, Math.ceil(retryMs / 1000))));
    return response;
  }
}

/** A reply in JSON. */
export function json(data: JsonObject, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

export function bad(field: string, message: string): Problem {
  return new Problem(400, "invalid_param", message, field);
}

/** The parameters of a request. */
export type Query = ReadonlyMap<string, string>;

/** What a request asks for. */
export interface Asked {
  readonly operation: Operation;
  /** The name in the path, such as a stream's id; empty when there is none. */
  readonly name: string;
  /** The second name in the path. */
  readonly part: string;
  readonly query: Query;
}

/** Reads a request. */
export function readRequest(method: string, url: URL): Asked {
  if (!["GET", "HEAD", "OPTIONS"].includes(method))
    throw new Problem(405, "method_not_allowed", "only GET, HEAD, OPTIONS");
  const path = url.pathname === BASE ? `${BASE}/` : url.pathname;
  const parts = path.startsWith(BASE) ? path.slice(BASE.length).split("/") : [];
  for (const [operation, [template, allowed]] of Object.entries(OPERATIONS)) {
    const wanted = template.split("/");
    const fits = wanted.every((w, i) => w === parts[i] || (w.startsWith("{") && parts[i]));
    if (!fits || wanted.length !== parts.length) continue;
    const [name, part] = [unescaped(parts[2] ?? ""), unescaped(parts[4] ?? "")];
    return { operation: operation as Operation, name, part, query: readQuery(url.searchParams, allowed) };
  }
  throw new Problem(404, "not_found", "there is nothing here");
}

/** A path as it is meant. */
export function unescaped(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function readQuery(params: URLSearchParams, allowed: readonly string[]): Query {
  const query = new Map<string, string>();
  for (const [name, value] of params) {
    if (!allowed.includes(name)) throw bad(name, `unknown parameter ${quoted(name)}`);
    if (query.has(name)) throw bad(name, `${name} is given more than once`);
    if (value === "") throw bad(name, `${name} is empty`);
    query.set(name, value);
  }
  return query;
}

/** One of some words. */
export function choice(query: Query, name: string, values: readonly string[]): string | null {
  const value = query.get(name) ?? null;
  if (value === null || values.includes(value)) return value;
  throw bad(name, `${name} is ${values.join(", ")}, not ${quoted(value)}`);
}

/** Some of some words, each once, with commas; without any, the usual ones. */
export function some(query: Query, name: string, values: readonly string[], usual = values): readonly string[] {
  const text = query.get(name);
  if (text === undefined) return usual;
  const given = text.split(",");
  if (given.every((v) => values.includes(v)) && new Set(given).size === given.length) return given;
  throw bad(name, `${name} takes ${values.join(", ")}, not ${quoted(text)}`);
}

/** A whole number from 1 to `most`. */
export function whole(query: Query, name: string, usual: number, most: number): number {
  const text = query.get(name);
  if (text === undefined) return usual;
  if (/^[0-9]{1,9}$/.test(text) && Number(text) >= 1 && Number(text) <= most) return Number(text);
  throw bad(name, `${name} is a whole number from 1 to ${most}, not ${quoted(text)}`);
}

/** The most seconds the unit takes, as it writes them. */
const MOST_S = { min_s: "1e+08", every: "86400", step: "3600" };

/** A number of seconds. */
export function seconds(query: Query, name: keyof typeof MOST_S): number | null {
  const text = query.get(name);
  if (text === undefined) return null;
  const most = MOST_S[name];
  if (/^[0-9]{1,9}(\.[0-9]{1,20})?$/.test(text) && Number(text) <= Number(most)) return Number(text);
  throw bad(name, `${name} is a number of seconds from 0 to ${most}, not ${quoted(text)}`);
}

/** The id of a visit, whether there is such a visit or not. */
export function visitId(query: Query): string | null {
  const id = query.get("visit");
  if (id === undefined) return null;
  if (/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,95}$/.test(id)) return id;
  throw bad("visit", `${quoted(id)} is not a visit's id`);
}

// ---- cursors --------------------------------------------------------------------------------------------------------
/** Where a list goes on: what it was asked for, its stretch of time, and the last item given. */
export interface Mark {
  readonly from: string | null;
  readonly to: string | null;
  readonly at: number;
  readonly id: string;
}

/** A cursor; it belongs to the operation and all its parameters but the cursor and the page's length. */
export function writeCursor(asked: Asked, { from, to, at, id }: Mark): string {
  return btoa(encodeURIComponent(JSON.stringify([binding(asked), from, to, at, id])));
}

export function readCursor(asked: Asked): Mark | null {
  const text = asked.query.get("cursor");
  if (text === undefined) return null;
  let parts: unknown;
  try {
    parts = JSON.parse(decodeURIComponent(atob(text)));
  } catch {
    parts = null;
  }
  if (!Array.isArray(parts) || parts.length !== 5) throw bad("cursor", "this is not a cursor of this unit");
  const [bound, from, to, at, id] = parts as [string, string | null, string | null, number, string];
  if (bound !== binding(asked)) throw bad("cursor", "this cursor belongs to another query");
  return { from, to, at, id };
}

function binding({ operation, name, query }: Asked): string {
  const given = [...query].filter(([param]) => param !== "cursor" && param !== "limit");
  return JSON.stringify([operation, name, given.sort(([a], [b]) => compareText(a, b))]);
}
