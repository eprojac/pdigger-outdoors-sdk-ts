/** What `testing.useFake()` installs, so that code which makes its own `Yard`, client or `Replay` can be tested. */

/** A `fetch`: the runtime's own, or a fake (see `pdigger-outdoors-sdk/testing`). */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** What waits. It should stop waiting when the signal is aborted. */
export type Sleep = (ms: number, signal: AbortSignal) => unknown;

/** What is used where nothing else is given. */
export interface Defaults {
  readonly fetch?: FetchLike;
  readonly sleep?: Sleep;
  /** A seed for the random part of the waits. */
  readonly seed?: number;
}

let current: Defaults = {};

/** What is used where nothing else is given. */
export function defaults(): Defaults {
  return current;
}

/** Installs other defaults; gives back those before. */
export function setDefaults(next: Defaults): Defaults {
  const before = current;
  current = next;
  return before;
}
