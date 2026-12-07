/**
 * A client's connection to its unit: what sends calls, reads streams and tries again (SDK-DESIGN.md, 3.2).
 *
 * What a client does is a flow: a function that gets a `Wire` and does one thing after the other with it. Simple and
 * advanced mode run the same flows, so they retry, resume and join history and live data by the very same code.
 */
import { OutdoorsError } from "../errors.js";
import type { Log } from "../options.js";
import { NO_NAMES, Names } from "../text.js";
import { abortReason, orAborted, throwIfAborted } from "./abort.js";
import { BASE, listPlaces, listStreams, type Call, type Question, type Reply } from "./calls.js";
import { Incoming } from "./http.js";
import { MAX_WAIT_MS, askedWait, type Policy } from "./policy.js";
import type { Settings } from "./settings.js";
import { AsyncStream } from "./stream.js";
import { strip } from "./strings.js";

const NOTHING = new Uint8Array();

/** Does something with the unit, and gives items as they come. */
export type Flow<T> = (wire: Wire) => AsyncIterable<T> | Promise<AsyncIterable<T>>;

/** The connection that a client, and all that is narrowed from it, share. */
export class Link {
  private readonly wires = new Set<Wire>();
  private names: Names | null = null;
  private closed = false;

  constructor(readonly settings: Settings) {}

  /** Does something with the unit. */
  async run<T>(flow: (wire: Wire) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const wire = this.wire(signal);
    try {
      return await flow(wire);
    } finally {
      this.end(wire);
    }
  }

  /** What a flow gives, as it comes. */
  stream<T>(flow: Flow<T>, signal?: AbortSignal): AsyncStream<T> {
    return new AsyncStream((stop) => this.drive(flow, stop), signal);
  }

  private async *drive<T>(flow: Flow<T>, signal: AbortSignal): AsyncGenerator<T, void, undefined> {
    const wire = this.wire(signal);
    try {
      yield* await flow(wire);
    } finally {
      this.end(wire);
    }
  }

  /** Sends one call and reads its reply. */
  ask<T>(call: Call<T>, signal?: AbortSignal): Promise<T> {
    return this.run((wire) => wire.ask(call), signal);
  }

  /** What zones and gates are called: read once, and again the next time as long as the unit cannot tell. */
  async readNames(wire: Wire): Promise<Names> {
    if (this.names !== null) return this.names;
    const names = await readNames(wire);
    if (names !== NO_NAMES) this.names = names;
    return names;
  }

  /** Nothing more is sent, and what is open ends with an error. */
  close(): void {
    this.closed = true;
    for (const wire of this.wires) wire.cut(new OutdoorsError("stream_closed", "the client is closed"));
  }

  private wire(signal: AbortSignal | undefined): Wire {
    throwIfAborted(signal);
    const wire = new Wire(this, this.settings, signal);
    this.wires.add(wire);
    return wire;
  }

  private end(wire: Wire): void {
    wire.end();
    this.wires.delete(wire);
  }

  /** Nothing can be sent with a closed client. */
  check({ operation }: Question): void {
    if (this.closed) throw new OutdoorsError("stream_closed", `${operation}: the client is closed`);
  }
}

/** What one flow works with: its requests, one after the other, and at most one open stream. */
export class Wire {
  /** Aborted when the flow must end. */
  readonly signal: AbortSignal;
  readonly policy: Policy;
  readonly log: Log;
  private readonly controller = new AbortController();
  private readonly hangUp = (): void => this.controller.abort(abortReason(this.outer as AbortSignal));
  private stream: Incoming | null = null;

  constructor(
    private readonly link: Link,
    private readonly settings: Settings,
    private readonly outer: AbortSignal | undefined,
  ) {
    this.signal = this.controller.signal;
    this.policy = settings.policy;
    this.log = settings.log;
    outer?.addEventListener("abort", this.hangUp, { once: true });
  }

  /** Sends a call, trying again when that may help (no reply, 429, 502, 503, 504), and reads its reply. */
  async ask<T>(call: Call<T>): Promise<T> {
    return call.read(await this.tried(call, this.policy, () => this.fetch(call)));
  }

  /** Opens a stream, trying again like `ask`; one that is refused (a redirect, a web page) is closed at once. */
  async open(question: Question, policy = this.policy): Promise<void> {
    try {
      await this.tried(question, policy, () => this.connect(question));
    } catch (e) {
      this.disconnect();
      throw e;
    }
  }

  /** The stream's next bytes; none at the end. */
  async receive(): Promise<Uint8Array> {
    return (await this.stream?.read()) ?? NOTHING;
  }

  /** Closes the stream. */
  disconnect(): void {
    this.stream?.close();
    this.stream = null;
  }

  /** What zones and gates are called (read once for the client). */
  names(): Promise<Names> {
    return this.link.readNames(this);
  }

  /** Waits so many milliseconds. */
  async wait(ms: number): Promise<void> {
    await orAborted(Promise.resolve(this.settings.sleep(ms, this.signal)), this.signal);
  }

  /** An error of the unit or of the connection to it; every other one, and the wish to stop, is thrown again. */
  caught(e: unknown): OutdoorsError {
    if (this.signal.aborted || !(e instanceof OutdoorsError)) throw e;
    return e;
  }

  /** Ends whatever goes on, with this error. */
  cut(error: OutdoorsError): void {
    this.controller.abort(error);
  }

  /** The flow is over. */
  end(): void {
    this.outer?.removeEventListener("abort", this.hangUp);
    this.disconnect();
  }

  private async tried(question: Question, policy: Policy, send: () => Promise<Reply>): Promise<Reply> {
    let attempt = 0;
    for (;;) {
      try {
        const reply = await send();
        if (reply.status < 400) return documented(question, reply);
        throw OutdoorsError.fromReply(reply.status, reply.content, reply.headers);
      } catch (e) {
        const error = this.caught(e);
        if (!error.isRetryable || attempt >= policy.retries || askedWait(error) > MAX_WAIT_MS) throw error;
        const wait = policy.delay(attempt, error);
        attempt++;
        const what = `try ${attempt + 1} of ${policy.retries + 1} in ${(wait / 1000).toFixed(2)} s`;
        this.log("debug", `${question.operation}: ${error.toString()}; ${what}`);
        await this.wait(wait);
      }
    }
  }

  private async fetch(question: Question): Promise<Reply> {
    return this.whole(await this.send(question, this.settings.timeoutMs));
  }

  private async connect(question: Question): Promise<Reply> {
    this.disconnect();
    const incoming = await this.send(question, this.settings.streamTimeoutMs);
    if (incoming.status >= 400) return this.whole(incoming);
    this.stream = incoming;
    return { status: incoming.status, headers: incoming.headers, content: NOTHING };
  }

  private send(question: Question, silenceMs: number): Promise<Incoming> {
    this.link.check(question);
    const { url: base, headers: usual, fetch } = this.settings;
    const query = new URLSearchParams(question.params.map(([name, value]) => [name, value])).toString();
    const headers = new Headers(usual);
    headers.set("Accept", question.accept);
    if (question.lastEventId !== null) headers.set("Last-Event-ID", String(question.lastEventId));
    const url = `${base}${BASE}${question.path}${query && `?${query}`}`;
    return Incoming.open(fetch, {
      what: question.operation,
      url,
      headers,
      redirect: "manual",
      silenceMs,
      signal: this.signal,
    });
  }

  /** A reply with all its bytes; an error reply whose body breaks has none. */
  private async whole(incoming: Incoming): Promise<Reply> {
    const { status, headers } = incoming;
    try {
      return { status, headers, content: await incoming.readAll() };
    } catch (e) {
      if (status < 400) throw e;
      this.caught(e);
      return { status, headers, content: NOTHING };
    }
  }
}

/**
 * The reply, when its status and its type are what the API documents. A redirect is not, nor is a web page in the place
 * of a picture or a stream (JSON is what reads as JSON, whatever its type).
 */
function documented({ operation, accept }: Question, reply: Reply): Reply {
  const { status, headers } = reply;
  const kind = strip((headers.get("Content-Type") ?? "").split(";", 1).join("")).toLowerCase();
  if (status !== 200 && status !== 203) {
    throw new OutdoorsError("decode", `${operation}: this is no reply of the API`, { status });
  }
  if (kind !== "" && kind !== accept && accept !== "application/json") {
    throw new OutdoorsError("decode", `${operation}: ${accept} is expected, not ${kind}`, { status });
  }
  return reply;
}

/** What zones and gates are called. Reports only look nicer with it, so a unit that cannot tell is no error. */
export async function readNames(wire: Wire): Promise<Names> {
  try {
    const places = await wire.ask(listPlaces());
    return Names.of(places, await wire.ask(listStreams()));
  } catch (e) {
    wire.log("debug", `no names: ${wire.caught(e).toString()}`);
    return NO_NAMES;
  }
}
