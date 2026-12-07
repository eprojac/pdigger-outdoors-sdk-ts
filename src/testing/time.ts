/** Waits that take no time, and code under test that uses a fake. */
import { setDefaults } from "../internal/defaults.js";
import type { FakeUnit } from "./fake.js";

/** Waits that take no time. */
export class FakeTime {
  /** Every wait asked for, in milliseconds. */
  readonly slept: number[] = [];

  /** Waits for nothing, and notes how long that would have taken. */
  readonly sleep = (ms: number): void => {
    this.slept.push(ms);
  };
}

/**
 * While `run` runs, every `Yard`, `OutdoorsClient` and `Replay` made without a `fetch` uses the fake: for code that makes
 * its own, such as an example script. One at a time.
 */
export async function useFake<T>(
  fake: FakeUnit,
  run: () => T | Promise<T>,
  { seed = 0 }: { seed?: number } = {},
): Promise<T> {
  const before = setDefaults({ fetch: fake.fetch, sleep: fake.time.sleep, seed });
  try {
    return await run();
  } finally {
    setDefaults(before);
  }
}
