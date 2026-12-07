/** One HTTP request and its reply, with a limit on silence. */
import { OutdoorsError } from "../errors.js";
import { abortReason, after, orAborted, throwIfAborted } from "./abort.js";
import { concat } from "./bytes.js";
import type { FetchLike } from "./defaults.js";
import { scrub } from "./strings.js";

/**
 * Errors with this mark set to true are handed on as they are; every other error of a `fetch` is a `transport` error.
 * The fake unit marks its own.
 */
export const PASS = Symbol.for("pdigger-outdoors-sdk.pass");

/** One request. */
export interface Sending {
  /** What it is for, at the start of every error's message. */
  readonly what: string;
  readonly url: string;
  readonly headers: Headers;
  readonly redirect: "follow" | "manual";
  /** The longest the other side may be silent, in milliseconds. */
  readonly silenceMs: number;
  /** Ends it. */
  readonly signal: AbortSignal;
  /** Its address may hold secrets (a recording's): an error does not keep the library's own error as its cause. */
  readonly secret?: boolean;
}

/** A reply that is coming in. */
export class Incoming {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array> | null;

  private constructor(
    private readonly line: Line,
    readonly status: number,
    readonly headers: Headers,
    body: ReadableStream<Uint8Array> | null,
  ) {
    this.reader = body === null ? null : body.getReader();
  }

  /** Sends a request; gives the reply as soon as its head is there. */
  static async open(fetch: FetchLike, sending: Sending): Promise<Incoming> {
    const line = new Line(sending);
    const { url, headers, redirect } = sending;
    const response = await line.take(
      () => fetch(url, { method: "GET", headers, redirect, signal: line.signal }),
      (late) => void late.body?.cancel().catch(ignore),
    );
    return new Incoming(line, response.status, response.headers, response.body);
  }

  /** The next bytes; null at the end. */
  async read(): Promise<Uint8Array | null> {
    const reader = this.reader;
    for (;;) {
      const value = reader === null ? undefined : (await this.line.take(() => reader.read())).value;
      if (value === undefined) {
        this.line.release();
        return null;
      }
      if (value.length > 0) return value;
    }
  }

  /** All the bytes there are, or the first `most`; when that fails, or there are more, the rest is let go. */
  async readAll(most = Infinity): Promise<Uint8Array> {
    const pieces: Uint8Array[] = [];
    let size = 0;
    try {
      for (let piece = await this.read(); piece !== null; piece = await this.read()) {
        pieces.push(piece);
        size += piece.length;
        if (size >= most) {
          this.close();
          return concat(pieces).subarray(0, most);
        }
      }
    } catch (e) {
      this.close();
      throw e;
    }
    return concat(pieces);
  }

  /** Gives up reading. */
  close(): void {
    this.line.cut();
    void this.reader?.cancel().catch(ignore);
  }
}

/** The connection of one request: what ends it, and the errors that come of it. */
class Line {
  private readonly controller = new AbortController();
  private readonly hangUp: () => void;

  constructor(private readonly sending: Sending) {
    throwIfAborted(sending.signal);
    this.hangUp = () => this.controller.abort(abortReason(sending.signal));
    sending.signal.addEventListener("abort", this.hangUp, { once: true });
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Does one thing that may take a while, but not longer than silence may. */
  async take<T>(work: () => Promise<T>, late?: (result: T) => void): Promise<T> {
    const { silenceMs, what } = this.sending;
    const silent = new OutdoorsError("transport", `${what}: no news for ${silenceMs} ms`);
    const heard = after(silenceMs, () => this.controller.abort(silent));
    let error: unknown;
    try {
      return await orAborted(work(), this.signal, late);
    } catch (e) {
      error = this.failure(e);
    } finally {
      heard();
    }
    this.cut();
    throw error;
  }

  /** The reply is whole. */
  release(): void {
    this.sending.signal.removeEventListener("abort", this.hangUp);
  }

  /** Nothing more is wanted. */
  cut(): void {
    this.release();
    this.controller.abort();
  }

  private failure(e: unknown): unknown {
    if (this.signal.aborted) return abortReason(this.signal);
    if (e instanceof OutdoorsError || isPassed(e)) return e;
    const words = scrub(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
    const message = `${this.sending.what}: ${words}`;
    const kept = this.sending.secret !== true && !namesSecrets(e);
    return new OutdoorsError("transport", message, kept ? { cause: e } : {});
  }
}

function isPassed(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as Record<symbol, unknown>)[PASS] === true;
}

/** Whether `scrub` changes the words of an error, or of any it wraps (its causes, the errors of an `AggregateError`). */
function namesSecrets(e: unknown): boolean {
  const [left, seen] = [[e], new Set<unknown>()];
  while (left.length > 0) {
    const x = left.pop();
    if (typeof x === "string" && scrub(x) !== x) return true;
    if (typeof x !== "object" || x === null || seen.has(x)) continue;
    seen.add(x);
    const { message, cause, errors } = x as { message?: unknown; cause?: unknown; errors?: unknown };
    left.push(message, cause, ...(Array.isArray(errors) ? (errors as unknown[]) : []));
  }
  return false;
}

function ignore(): void {
  // a reply that nobody reads any more
}
