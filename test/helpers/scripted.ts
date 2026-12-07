// A unit that answers from a script: the requests it expects, one after the other, and what it says to each.
//
// The flow vectors (fixtures/vectors/flows.json) are such scripts, so every SDK can run them (SDK-DESIGN.md, 9.4). The
// replay vectors (fixtures/vectors/replay.json) are calls on a recording, for a `Replay` and for a `Yard` alike (9.5).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  Frame,
  OutdoorsClient,
  OutdoorsError,
  Replay,
  Yard,
  type ClientOptions,
  type FetchLike,
  type JsonObject,
  type Saved,
} from "pdigger-outdoors-sdk";
import { PASS } from "../../src/internal/http.js";
import { Policy } from "../../src/internal/policy.js";
import { all, inFolder } from "./support.js";

type Plain = Record<string, unknown>;

/** One request a script expects, and what it says to it. */
export interface Exchange {
  request: Plain;
  reply: {
    error?: string;
    status?: number;
    headers?: Record<string, string>;
    json?: unknown;
    chunks?: string[];
    end?: string;
  };
}

/** A flow vector. */
export interface Flow {
  name: string;
  call: string;
  args?: Plain;
  client?: Plain;
  exchanges: Exchange[];
  expect: Plain;
}

/** The script is over and something more was asked for. The SDK hands it on as it is. */
export class ScriptEnd extends Error {
  readonly [PASS] = true;
}

/** A `fetch` that plays a script. */
export class Script {
  at = 0;
  /** What was asked for that the script did not expect. */
  readonly wrong: string[] = [];

  constructor(private readonly exchanges: readonly Exchange[]) {}

  readonly fetch: FetchLike = async (input, init) => {
    const got = asked(String(input), new Headers(init?.headers));
    const step = this.exchanges[this.at];
    if (step === undefined) throw new ScriptEnd(JSON.stringify(got));
    this.at++;
    if (!isDeepStrictEqual(got, step.request)) {
      this.wrong.push(`exchange ${this.at}: expected ${JSON.stringify(step.request)}, got ${JSON.stringify(got)}`);
    }
    const { error, status = 200, headers = {}, json, chunks, end } = step.reply;
    if (error === "connect") throw new TypeError("fetch failed");
    if (chunks !== undefined) return new Response(bodyOf(chunks, end === "break"), { headers });
    return new Response(JSON.stringify(json), {
      status,
      headers: { "Content-Type": "application/json", ...headers },
    });
  };
}

function bodyOf(chunks: readonly string[], breaks: boolean): ReadableStream<Uint8Array> {
  const left = [...chunks];
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = left.shift();
        if (chunk !== undefined) controller.enqueue(new TextEncoder().encode(chunk));
        else if (breaks) controller.error(new TypeError("terminated"));
        else controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}

/** A request as scripts write it: the path, the parameters, and where a log is resumed. */
export function asked(address: string, headers: Headers): Plain {
  const url = new URL(address);
  const last = headers.get("Last-Event-ID");
  return {
    path: decodeURIComponent(url.pathname),
    query: Object.fromEntries(url.searchParams),
    ...(last === null ? {} : { last_event_id: last }),
  };
}

/** An item as scripts write it: its first line, a frame's number and time, a recording's line. */
function lineOf(item: unknown): unknown {
  if (item instanceof Frame) return `frame ${item.g} ${String(item.raw.time)}`;
  if (item instanceof Object && "describe" in item) return String((item as Saved).describe()).split("\n")[0];
  return JSON.stringify(item);
}

/** A file that was written: its lines as objects, and what the SDK says about it. */
function savedLines(path: string, saved: Saved): unknown[] {
  const lines = readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as JsonObject);
  for (const line of lines) {
    if (typeof line.recorded_from === "string") line.recorded_from = line.recorded_from.split(" by ")[0] as string;
  }
  return [...lines, saved.describe().replace(path, "PATH")];
}

/** Arguments in the case of this language. */
export function camel(args: Plain = {}): Plain {
  const name = (key: string): string => key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
  return Object.fromEntries(Object.entries(args).map(([key, value]) => [name(key), value]));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** Plays a script with a client. */
async function play(
  flow: Flow,
  make: (options: ClientOptions) => Any,
  call: (client: Any, args: Plain, items: unknown[]) => Promise<void>,
): Promise<Plain> {
  const script = new Script(flow.exchanges);
  const waits: number[] = [];
  const items: unknown[] = [];
  let end: unknown = "done";
  const sleep = (ms: number): void => void waits.push(ms / 1000);
  const client = make({ fetch: script.fetch, sleep, log: () => undefined, ...camel(flow.client) });
  const { settings } = client.link;
  // no luck: every wait is the longest it may be
  client.link.settings = { ...settings, policy: new Policy(settings.policy.retries, () => 1) };
  try {
    await call(client, camel(flow.args), items);
  } catch (e) {
    if (e instanceof OutdoorsError) end = { code: e.code };
    else if (e instanceof ScriptEnd) end = "script";
    else throw e;
  }
  return {
    items,
    waits: waits.map((w) => Number(w.toFixed(6))),
    requests: script.at,
    end,
    wrong: script.wrong,
  };
}

async function iterate(stream: AsyncIterable<unknown>, items: unknown[]): Promise<void> {
  for await (const item of stream) items.push(lineOf(item));
}

async function save(work: (path: string) => Promise<Saved>, items: unknown[]): Promise<void> {
  await inFolder(async (folder) => {
    const path = join(folder, "x.ndjson");
    const saved = await work(path);
    items.push(...savedLines(path, saved));
  });
}

/** Plays a script in simple mode. */
export function runSimple(flow: Flow): Promise<Plain> {
  return play(
    flow,
    (options) => new Yard("http://unit", options),
    async (yard, args, items) => {
      if (flow.call === "follow" || flow.call === "watch") return iterate(yard[flow.call](args), items);
      if (flow.call === "save") return save((path) => yard.save(path, args), items);
      const { time, ...more } = args;
      const got = await (time === undefined ? yard[flow.call](more) : yard.at(time, more));
      items.push(...(Array.isArray(got) ? got : [got]).map(lineOf));
    },
  );
}

/** Plays a script with the advanced client (which follows everything unless told otherwise, simple mode only vehicles). */
export function runAdvanced(flow: Flow): Promise<Plain> {
  return play(
    flow,
    (options) => new OutdoorsClient("http://unit", options),
    async (client, args, items) => {
      if (flow.call === "save" || flow.call === "record") return save((path) => client[flow.call](path, args), items);
      if (flow.call === "follow") return iterate(client.follow({ kind: "vehicle", ...args }), items);
      const { stream, place, ...more } = args;
      if (flow.call === "frames") return iterate(client.streams.frames(stream, more), items);
      if (flow.call === "watch") return iterate(client.watch(place, more), items);
      return iterate(client[flow.call](args), items);
    },
  );
}

// ---- calls on a recording -------------------------------------------------------------------------------------------
/** A replay vector. */
export interface Case {
  recording: string;
  place?: string;
  stream?: string;
  call: string;
  args: Plain;
  expect: unknown;
  unit?: boolean;
}

/** What a call of a replay vector gives, in plain data (the text of an error too, but a unit has its own words). */
export async function ask(source: Yard | Replay, { place, stream, call, args }: Case): Promise<unknown> {
  try {
    if (place !== undefined) source = source.place(place);
    if (stream !== undefined) source = source.stream(stream);
    const { time, id, ...more } = camel(args);
    const given = [time, id].filter((x) => x !== undefined);
    const got = (source as Any)[call](...given, more);
    if (call === "follow" || call === "watch") {
      const items = await all(got as AsyncIterable<Any>);
      return call === "follow" ? items.map((r) => r.id) : items.map((n) => n.describe());
    }
    const result = await got;
    if (["visits", "places", "streams"].includes(call)) return result.map((r: Any) => r.id);
    return result.describe().split("\n");
  } catch (e) {
    if (!(e instanceof OutdoorsError)) throw e;
    return source instanceof Replay ? { error: e.code, text: e.toString() } : { error: e.code };
  }
}
