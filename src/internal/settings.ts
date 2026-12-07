/** What `Yard` and `OutdoorsClient` have in common: the unit's address, headers, time limits, how often to try again. */
import { OutdoorsError } from "../errors.js";
import type { ClientOptions, Log } from "../options.js";
import { USER_AGENT } from "../version.js";
import { pause } from "./abort.js";
import { defaults, type FetchLike, type Sleep } from "./defaults.js";
import { platform } from "./platform.js";
import { Policy, seeded } from "./policy.js";
import { quoted, strip, trimmed, withoutSecrets } from "./strings.js";

/** Where a unit answers when nothing else is said. */
export const DEFAULT_URL = "http://outdoors-orin.local:8130";
/** The environment variable with the unit's address. */
export const ENV_URL = "PDIGGER_OUTDOORS_URL";
export const TIMEOUT_MS = 10_000;
/** A live stream that is silent for this long is dead: the unit sends a sign of life every 5 s. */
export const STREAM_TIMEOUT_MS = 15_000;

/** Everything a client needs to talk to its unit. */
export interface Settings {
  /** The unit's address. */
  readonly url: string;
  /** The headers every request has. */
  readonly headers: Headers;
  readonly timeoutMs: number;
  readonly streamTimeoutMs: number;
  readonly policy: Policy;
  readonly fetch: FetchLike;
  readonly sleep: Sleep;
  readonly log: Log;
}

/** The settings of a client that is made with these options. */
export function settingsOf(url: string | null | undefined, options: ClientOptions): Settings {
  const usual = defaults();
  const headers = headersOf(options);
  const address = readAddress(url || platform.env(ENV_URL) || DEFAULT_URL);
  const seed = options.seed ?? usual.seed;
  return {
    url: address,
    headers,
    timeoutMs: limitOf(options.timeoutMs, TIMEOUT_MS),
    streamTimeoutMs: limitOf(options.streamTimeoutMs, STREAM_TIMEOUT_MS),
    policy: new Policy(triesAgain(options.retries ?? 3), seed === undefined ? Math.random : seeded(seed)),
    fetch: options.fetch ?? usual.fetch ?? globalThis.fetch,
    sleep: options.sleep ?? usual.sleep ?? pause,
    log: options.log ?? warn,
  };
}

/** How often to try again: never, when that is below 0 or no finite number (with NaN or Infinity, for ever). */
function triesAgain(retries: number): number {
  return retries > 0 && retries < Infinity ? retries : 0;
}

/** A time limit as given; the usual one when none, or NaN, is given. */
function limitOf(ms: number | null | undefined, usual: number): number {
  const given = ms ?? NaN;
  return Number.isNaN(given) ? usual : given;
}

/** A header's name: a token of RFC 9110. */
const NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** The headers every request has: the caller's in their order (each name before its value), then the token. */
function headersOf({ headers: given = {}, token }: ClientOptions): Headers {
  const pairs: [name: string, value: string][] = [];
  if (isHeaders(given)) given.forEach((value, name) => pairs.push([name, value]));
  else pairs.push(...Object.entries(given));
  const headers = new Headers({ "User-Agent": USER_AGENT });
  for (const [name, value] of pairs) {
    if (!NAME.test(name)) {
      throw new OutdoorsError("invalid_param", `headers: ${quoted(name)} is no name of a header`, { field: "headers" });
    }
    headers.set(name, sendable(value, "headers"));
  }
  const bearer = token === null || token === undefined ? "" : sendable(token, "token");
  if (bearer) headers.set("Authorization", `Bearer ${bearer}`); // an empty token is none
  return headers;
}

function isHeaders(given: Headers | Readonly<Record<string, string>>): given is Headers {
  return typeof given.forEach === "function";
}

/** A header's value: printable ASCII and blanks, without blanks and tabs at its ends. The error does not show it. */
function sendable(value: string, field: string): string {
  if (/^[\t\x20-\x7e]*$/.test(value)) return trimmed(value, " \t");
  throw new OutdoorsError("invalid_param", `${field}: a line end or a character no header takes`, { field });
}

/** An http(s) address with a host, without `?`, `#` and characters that cannot be seen. */
const ADDRESS = /^https?:\/\/[^/?#\\\s][^?#\p{Cc}]*$/iu;

/**
 * The address of a unit without a path, as somebody wrote it. It may not hold a `@` (a user or a password may stand in
 * front of it); a message does not show what may be secret.
 */
export function readAddress(words: string): string {
  const said = strip(words);
  const address = (said.includes("://") ? said : `http://${said}`).replace(/\/+$/, "").replace(/\/api\/v3$/, "");
  if (address.slice(address.indexOf("://") + 3).includes("@")) {
    const message = "no user or password in the address: use token or headers";
    throw new OutdoorsError("invalid_param", message, { field: "url" });
  }
  try {
    if (ADDRESS.test(address) && new URL(address)) return address;
  } catch {
    // no address either
  }
  const message = `not an address like ${DEFAULT_URL}: ${quoted(withoutSecrets(address))}`;
  throw new OutdoorsError("invalid_param", message, { field: "url" });
}

/** Warnings go to the console; the rest is not shown. */
function warn(level: "debug" | "warning", message: string): void {
  if (level === "warning") console.warn(`pdigger-outdoors-sdk: ${message}`);
}
