/**
 * The SDK's one error type, {@link OutdoorsError}, and the error codes.
 *
 * Decide on `OutdoorsError.code`, never on the message: the codes stay the same between versions, the words may not.
 *
 * @module
 */
import { isObject, parseJson, type JsonObject } from "./internal/json.js";
import { firstChars, strip } from "./internal/strings.js";

/**
 * Every error code. They are plain texts: `err.code === ErrorCode.NotFound` and `err.code === "not_found"` are the same
 * test. A unit may send a code that is not listed here; the SDK passes it on as it is.
 */
export const ErrorCode = {
  /** A parameter is missing, unknown, repeated or out of range (`field` names it). */
  InvalidParam: "invalid_param",
  /** There is no such stream, place, visit or frame. */
  NotFound: "not_found",
  /** The unit has nothing stored for what was asked. */
  NoData: "no_data",
  MethodNotAllowed: "method_not_allowed",
  /** Too many requests or open streams: wait `retryMs`. */
  TooManyRequests: "too_many_requests",
  /** The unit failed. */
  Internal: "internal",
  /** The unit is starting: wait `retryMs`. */
  NotReady: "not_ready",
  /** The unit does not answer this address or token (HTTP 401 or 403). */
  Forbidden: "forbidden",
  /** No usable HTTP reply: the connection failed, broke or timed out. */
  Transport: "transport",
  /** A reply that is not what the API documents. */
  Decode: "decode",
  /** A live stream gave up reconnecting, or a closed client was used. */
  StreamClosed: "stream_closed",
  /** `waitFor` waited in vain. */
  Timeout: "timeout",
  /** The unit has several places: say which one. */
  WhichPlace: "which_place",
} as const;

/** One of the error codes the SDK knows. */
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** What an {@link OutdoorsError} may carry besides its code and its message. */
export interface OutdoorsErrorInit {
  status?: number | null;
  field?: string | null;
  retryMs?: number | null;
  body?: JsonObject | null;
  /** The error behind this one. */
  cause?: unknown;
}

/** The code of an error reply without the API's JSON error body (a proxy's page, say). */
const STATUS_CODES = new Map<number, string>([
  [400, "invalid_param"],
  [401, "forbidden"],
  [403, "forbidden"],
  [404, "not_found"],
  [405, "method_not_allowed"],
  [429, "too_many_requests"],
  [503, "not_ready"],
]);

/** The replies worth asking again. */
const RETRY_STATUS = new Set([429, 502, 503, 504]);

/** An error of the unit's API or of the SDK. */
export class OutdoorsError extends Error {
  override readonly name = "OutdoorsError";
  /** The stable error code (see {@link ErrorCode}; a unit may send others). */
  readonly code: ErrorCode | (string & Record<never, never>);
  /** The HTTP status, or null when there was no HTTP reply. */
  readonly status: number | null;
  /** The parameter at fault, if any. */
  readonly field: string | null;
  /** How long the unit asks to wait before trying again, in milliseconds, if it said. */
  readonly retryMs: number | null;
  /** The error reply's JSON object, when there was one. */
  readonly body: JsonObject | null;

  /**
   * @param code - The stable error code.
   * @param message - What happened, in words.
   */
  constructor(
    code: ErrorCode | (string & Record<never, never>),
    message: string,
    { status = null, field = null, retryMs = null, body = null, cause }: OutdoorsErrorInit = {},
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.code = code;
    this.status = status;
    this.field = field;
    this.retryMs = retryMs;
    this.body = body;
  }

  /** `HTTP 400 invalid_param: what is wrong (field kind)`, without the parts that are not there. */
  override toString(): string {
    const status = this.status === null ? "" : `HTTP ${this.status} `;
    const where = this.field ? ` (field ${this.field})` : "";
    return `${status}${this.code}: ${this.message}${where}`;
  }

  /** Whether the same call may work a little later: no reply at all, or HTTP 429, 502, 503 or 504. */
  get isRetryable(): boolean {
    return this.code === ErrorCode.Transport || (this.status !== null && RETRY_STATUS.has(this.status));
  }

  /**
   * The error of an HTTP error reply: its JSON error body when it has one, else a code from the status. `retryMs` is
   * the body's, else the `Retry-After` header when it is a number of seconds.
   */
  static fromReply(status: number, content: Uint8Array, headers?: Headers): OutdoorsError {
    const retryAfter = retryAfterMs(headers);
    const body = readBody(content);
    const error = isObject(body) ? body.error : null;
    if (!isObject(body) || !isObject(error) || typeof error.code !== "string") {
      const code = STATUS_CODES.get(status) ?? (status >= 500 && status < 600 ? "internal" : "decode");
      const text = firstChars(strip(decode(content, false)), 200);
      return new OutdoorsError(code, text || `HTTP ${status}`, { status, retryMs: retryAfter });
    }
    const { code, message, field } = error;
    return new OutdoorsError(code, typeof message === "string" && message ? message : code, {
      status,
      field: typeof field === "string" ? field : null,
      retryMs: waitMs(error.retry_ms, retryAfter),
      body,
    });
  }
}

/** Whether something is an {@link OutdoorsError}, and, when a code is given, one with that code. */
export function isOutdoorsError(
  error: unknown,
  code?: ErrorCode | (string & Record<never, never>),
): error is OutdoorsError {
  return error instanceof OutdoorsError && (code === undefined || error.code === code);
}

/** Bytes as text, with a byte order mark kept. */
function decode(content: Uint8Array, fatal: boolean): string {
  return new TextDecoder("utf-8", { fatal, ignoreBOM: true }).decode(content);
}

function readBody(content: Uint8Array): unknown {
  try {
    return parseJson(decode(content, true));
  } catch {
    return null;
  }
}

/** A number of milliseconds that can be waited, else what is given. */
function waitMs(v: unknown, otherwise: number | null): number | null {
  return typeof v === "number" && v >= 0 && v < 1e12 ? Math.trunc(v) : otherwise;
}

/** `Retry-After: <seconds>` in milliseconds (an HTTP date there is not read). */
function retryAfterMs(headers: Headers | undefined): number | null {
  const text = strip(headers?.get("Retry-After") ?? "");
  return /^[0-9]{1,6}$/.test(text) ? Number(text) * 1000 : null;
}
