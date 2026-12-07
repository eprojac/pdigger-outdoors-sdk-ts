/** How often and how soon to try again (SDK-DESIGN.md, 3.2 and 4.2). Times are milliseconds here. */
import type { OutdoorsError } from "../errors.js";

/** A unit that asks to wait longer than this is not waited for. */
export const MAX_WAIT_MS = 30_000;

/** The longest random wait before the first try, and the longest of all. */
const BASE_MS = 250;
const LONGEST_MS = 5000;

/** Gives numbers from 0 to 1. */
export type Random = () => number;

/** How often and how soon to try again. */
export class Policy {
  constructor(
    readonly retries: number,
    readonly random: Random,
  ) {}

  /** The same without trying again. */
  once(): Policy {
    return new Policy(0, this.random);
  }

  /**
   * How long to wait: what the unit asks for, and a random time on top, so that those who were sent away together do not
   * all come back together.
   */
  delay(attempt: number, error: OutdoorsError | null): number {
    return askedWait(error) + this.random() * Math.min(LONGEST_MS, BASE_MS * 2 ** Math.min(attempt, 60));
  }
}

/** The wait a unit asks for. */
export function askedWait(error: OutdoorsError | null): number {
  return error?.retryMs ?? 0;
}

/** Numbers that look random, the same ones for the same seed (mulberry32). */
export function seeded(seed: number): Random {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
