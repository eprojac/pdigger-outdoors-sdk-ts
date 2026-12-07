/**
 * Recordings (`om3-record-1`, SDK-DESIGN.md section 7): a header line, then a line for every message, as NDJSON.
 *
 * The unit's `/export` writes them, and so do the SDK's recorder and `save`. A reader skips what it does not understand.
 *
 * @module
 */
import { isOutdoorsError, OutdoorsError } from "./errors.js";
import { throwIfAborted } from "./internal/abort.js";
import { notBlank, textLines } from "./internal/bytes.js";
import { defaults, type FetchLike } from "./internal/defaults.js";
import { gunzip, isGzip } from "./internal/gunzip.js";
import { Incoming } from "./internal/http.js";
import { isObject, parseJson } from "./internal/json.js";
import { platform } from "./internal/platform.js";
import { Reader, decodeError, readInt } from "./internal/reader.js";
import { quoted, withoutSecrets } from "./internal/strings.js";
import { readMessage, type Message } from "./messages.js";
import { Alignment, Model, Place, Stream } from "./models.js";
import { NO_NAMES, Names } from "./text.js";
import { parseTime } from "./times.js";
import { USER_AGENT } from "./version.js";

/** What the first line of a recording names. */
export const SCHEMA = "om3-record-1";
/** The longest the other side may be silent while a recording is read from an address, in milliseconds. */
const SILENCE_MS = 30_000;
/** What an address may name as its host: ASCII letters, digits, `-`, `.`, `_` and `~`, or IPv6 in brackets. */
const HOST = /^(?:[A-Za-z0-9._~-]+|\[[0-9A-Fa-f:.]+\])$/;
/** The statuses of a redirect, and how many are followed at most (as `fetch` does). */
const REDIRECT = new Set([301, 302, 303, 307, 308]);
const REDIRECTS = 20;
/** Of an error reply at most so many bytes are read. */
const ERROR_BYTES = 2 ** 20;

/** The first line of a recording. */
export class RecordingHeader extends Model {
  readonly schema: string;
  readonly unitId: string | null;
  readonly unitName: string | null;
  readonly boot: string | null;
  /** When it was made. */
  readonly time: Date | null;
  /** The one place it is of; null for all of the unit's. */
  readonly place: string | null;
  /** The stretch of time that was asked for (the header's `from`). */
  readonly start: Date | null;
  readonly end: Date | null;
  readonly kinds: readonly string[];
  readonly places: readonly Place[];
  readonly streams: readonly Stream[];
  /** How the places' cameras fitted together when it was made. */
  readonly alignments: readonly Alignment[];
  /** How it was made, in words. */
  readonly recordedFrom: string | null;
  readonly notes: string | null;
  /** What its zones and gates are called. */
  readonly names: Names;

  private constructor(r: Reader) {
    super(r);
    const unit = r.part("unit");
    this.schema = r.needText("schema");
    this.unitId = unit.text("id");
    this.unitName = unit.text("name");
    this.boot = r.text("boot");
    this.time = r.time("time");
    this.place = r.text("place");
    this.start = r.time("from");
    this.end = r.time("to");
    this.kinds = r.texts("kinds");
    this.places = r.many("places", Place.read);
    this.streams = r.many("streams", Stream.read);
    this.alignments = r.many("alignments", Alignment.read);
    this.recordedFrom = r.text("recorded_from");
    this.notes = r.text("notes");
    this.names = Names.of(this.places, this.streams);
  }

  static read(data: unknown): RecordingHeader {
    return new RecordingHeader(new Reader(data, "header"));
  }
}

/** A recording as read. */
export class Recording {
  constructor(
    /** Its first line, when that is a header. */
    readonly header: RecordingHeader | null = null,
    /** All its messages, in the order of the log. */
    readonly messages: readonly Message[] = [],
    /** Lines that were no message. */
    readonly skipped: number = 0,
  ) {}

  /** What its zones and gates are called. */
  get names(): Names {
    return this.header === null ? NO_NAMES : this.header.names;
  }
}

/** Where a recording is: a path (Node), an `http(s)` address, or its bytes; plain or gzip. */
export type RecordingSource = string | URL | Uint8Array;

/** How a recording is read. */
export interface ReadOptions {
  /** The `fetch` to use for an address. */
  fetch?: FetchLike;
  /** Stops reading. */
  signal?: AbortSignal;
}

/** What to call a recording in messages: its path, or its address without a user, a password, and what follows ? or #. */
export function sourceName(source: RecordingSource | object): string {
  const name = typeof source === "string" ? source : source instanceof URL ? source.href : "recording";
  return isAddress(name) ? withoutSecrets(name) : name;
}

/** Whether a recording is read from an address: a text that begins with `http://` or `https://`, in any case. */
function isAddress(name: string): boolean {
  return /^https?:\/\//i.test(name);
}

/** What is wrong with an address, in words; null when nothing is (SDK-DESIGN.md, 7.2). */
function addressFault(address: string): string | null {
  const authority = address
    .slice(address.indexOf("://") + 3)
    .split(/[/?#]/, 1)
    .join("");
  if (authority.includes("@")) return "no user or password in a recording's address";
  const colon = authority.indexOf(":", authority.startsWith("[") ? authority.indexOf("]") + 1 : 0);
  const [host, port] = colon < 0 ? [authority, ""] : [authority.slice(0, colon), authority.slice(colon + 1)];
  const odd = [...address].some((c) => c <= " " || c === "\\" || c === "\x7f");
  const fine = !odd && HOST.test(host) && (port === "" || (/^[0-9]{1,5}$/.test(port) && Number(port) <= 65_535));
  return fine && parsed(address) !== null ? null : `not an address: ${quoted(withoutSecrets(address))}`;
}

/** An address as `URL` reads it, maybe from where another one is; null when it is none. */
function parsed(address: string, base?: string): string | null {
  try {
    return new URL(address, base).href;
  } catch {
    return null;
  }
}

/** The bytes of a recording, as they are stored. Its address is checked before anything is asked. */
async function readBytes(source: RecordingSource, options: ReadOptions): Promise<Uint8Array> {
  const { signal } = options;
  if (ArrayBuffer.isView(source)) return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  const url = typeof source === "string" ? source : source.href;
  if (!isAddress(url)) {
    const files = await platform.files();
    try {
      return await files.readFile(source, { signal });
    } catch (e) {
      throwIfAborted(signal); // Node's own error only carries the reason
      throw e;
    }
  }
  const fault = addressFault(url);
  if (fault !== null) throw new OutdoorsError("invalid_param", fault, { field: "url" });
  return download(url, options);
}

/** The bytes at an address; a redirect is followed only to an address that passes the same checks. */
async function download(url: string, { fetch, signal }: ReadOptions): Promise<Uint8Array> {
  const what = sourceName(url);
  const send = fetch ?? defaults().fetch ?? globalThis.fetch;
  const ask = { what, headers: new Headers({ "User-Agent": USER_AGENT }), silenceMs: SILENCE_MS, secret: true };
  const stop = signal ?? new AbortController().signal;
  let [at, redirect, hops] = [url, "manual" as "manual" | "follow", 0];
  for (;;) {
    const reply = await Incoming.open(send, { ...ask, url: at, redirect, signal: stop });
    const location = REDIRECT.has(reply.status) ? reply.headers.get("Location") : null;
    const hidden = reply.status === 0 && redirect === "manual"; // a browser does not show where a redirect leads
    if (location === null && !hidden) {
      if (reply.status < 400) return reply.readAll();
      const body = await reply.readAll(ERROR_BYTES).catch((e: unknown) => {
        throwIfAborted(signal);
        if (!isOutdoorsError(e, "transport")) throw e;
        return new Uint8Array(); // The status and retry header have already arrived.
      });
      throw OutdoorsError.fromReply(reply.status, body, reply.headers);
    }
    reply.close();
    if (location !== null) at = redirected(at, location, what, ++hops);
    else redirect = "follow"; // the browser follows it itself, and refuses a user or a password
  }
}

/** Where a redirect leads; one to an address that fails the checks is a `transport` error, and is not asked. */
function redirected(from: string, location: string, what: string, hops: number): string {
  if (hops > REDIRECTS) throw new OutdoorsError("transport", `${what}: more than ${REDIRECTS} redirects`);
  const target = parsed(location, from);
  if (target !== null && isAddress(target) && addressFault(target) === null) return target;
  const where = quoted(withoutSecrets(target ?? location));
  throw new OutdoorsError("transport", `${what}: a redirect to ${where} is not followed`);
}

/**
 * A whole recording: a path, an address or its bytes, or its lines. Something else is a `decode` error.
 *
 * Files can be read in Node (and what is like it). In a browser give an address, or the bytes of the file:
 * `new Uint8Array(await file.arrayBuffer())`.
 */
export async function readRecording(
  source: RecordingSource | Iterable<string> | AsyncIterable<string>,
  options: ReadOptions = {},
): Promise<Recording> {
  const what = sourceName(source);
  const { signal } = options;
  throwIfAborted(signal);
  // bytes from another frame, or from outside of a test's sandbox, are no `instanceof Uint8Array` here
  if (typeof source === "string" || source instanceof URL || ArrayBuffer.isView(source)) {
    const bytes = await readBytes(source, options);
    throwIfAborted(signal); // what follows does not wait
    return recordingOf(textLines(isGzip(bytes) ? gunzip(bytes, what) : [bytes]), what);
  }
  const reading = new Reading(what);
  for await (const line of source) {
    throwIfAborted(signal);
    reading.add([line]); // each line as it comes: a wrong header ends it at once
  }
  return reading.end();
}

/** The recording with these lines; blank ones do not count. */
export function recordingOf(lines: Iterable<string>, what = "recording"): Recording {
  const reading = new Reading(what);
  reading.add(lines);
  return reading.end();
}

/** A recording that is read line by line. */
class Reading {
  private header: RecordingHeader | null = null;
  private names: Names = NO_NAMES;
  private readonly messages: Message[] = [];
  private lines = 0;
  private skipped = 0;

  constructor(private readonly what: string) {}

  add(lines: Iterable<string>): void {
    for (const line of notBlank(lines)) {
      const value = readLine(line);
      if (this.lines++ === 0 && isObject(value) && Object.hasOwn(value, "schema")) {
        if (value.schema !== SCHEMA) {
          throw decodeError(`${this.what}: not an ${SCHEMA} recording (its schema is ${shown(value.schema)})`);
        }
        this.header = RecordingHeader.read(value);
        this.names = this.header.names;
        continue;
      }
      const message = lineMessage(value, this.names);
      if (message === null) this.skipped++;
      else this.messages.push(message);
    }
  }

  end(): Recording {
    if (this.header === null && this.messages.length === 0) {
      throw decodeError(`${this.what}: not an ${SCHEMA} recording (nothing in it is a message)`);
    }
    return new Recording(this.header, this.messages, this.skipped);
  }
}

/** A JSON value in a few words: a text as JSON, null, true and false as they are, anything else by what it is. */
export function shown(value: unknown): string {
  if (typeof value === "string" || typeof value === "boolean" || value === null) return JSON.stringify(value);
  return Array.isArray(value) ? "an array" : typeof value === "object" ? "an object" : "a number";
}

function readLine(line: string): unknown {
  try {
    return parseJson(line);
  } catch {
    return null;
  }
}

/** The message of a decoded line; null when the line is none. */
export function lineMessage(value: unknown, names: Names = NO_NAMES): Message | null {
  if (!isObject(value) || typeof value.kind !== "string") return null;
  const ms = typeof value.time === "string" ? parseTime(value.time) : null;
  const init = { id: readInt(value.id), time: ms === null ? null : new Date(ms) };
  try {
    return readMessage(value.kind, value.data, init, names);
  } catch (e) {
    if (e instanceof OutdoorsError) return null;
    throw e;
  }
}
