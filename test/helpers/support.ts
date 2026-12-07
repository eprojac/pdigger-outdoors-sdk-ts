// Where the fixtures are, and clients of a fake unit.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { OutdoorsClient, OutdoorsError, Yard, type ClientOptions, type JsonObject } from "pdigger-outdoors-sdk";
import { FakeExhausted, FakeUnit, type FakeUnitOptions } from "pdigger-outdoors-sdk/testing";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const FIXTURES = join(ROOT, "fixtures");
export const YARD = join(FIXTURES, "recordings", "yard-synthetic.ndjson");
export const VISIT = "weighbridge-V000017";

/** A file of the fixtures. */
export function file(...name: string[]): string {
  return join(FIXTURES, ...name);
}

/** A text file of the fixtures. */
export function text(...name: string[]): string {
  return readFileSync(file(...name), "utf8");
}

/** A JSON file of the fixtures. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function load(...name: string[]): any {
  return JSON.parse(text(...name));
}

/** The frames of cam-a. */
export function frames(): JsonObject[] {
  return text("frames", "cam-a.ndjson")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as JsonObject);
}

/** A fake unit that knows the synthetic recording of a yard. */
export function yardUnit(options: FakeUnitOptions = {}): FakeUnit {
  return new FakeUnit(text("recordings", "yard-synthetic.ndjson").split("\n"), options);
}

/** A yard on a fake unit. */
export function yardOf(fake: FakeUnit, options: ClientOptions = {}): Yard {
  return new Yard("http://fake", { fetch: fake.fetch, sleep: fake.time.sleep, seed: 1, ...options });
}

/** A client on a fake unit. */
export function clientOf(fake: FakeUnit, options: ClientOptions = {}): OutdoorsClient {
  return new OutdoorsClient("http://fake", { fetch: fake.fetch, sleep: fake.time.sleep, seed: 1, ...options });
}

/** Everything that comes. */
export async function all<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

/** All a stream of a fake unit gives until the fake has nothing left. */
export async function everything<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  const end = await thrown(async () => {
    for await (const item of items) out.push(item);
  });
  if (end instanceof FakeExhausted) return out;
  throw end;
}

/** The SDK's error of something that fails. */
export async function errorOf(work: () => unknown): Promise<OutdoorsError> {
  const e = await thrown(work);
  if (e instanceof OutdoorsError) return e;
  throw e;
}

/** What something throws. */
export async function thrown(work: () => unknown): Promise<unknown> {
  try {
    await work();
  } catch (e) {
    return e;
  }
  throw new Error("nothing was thrown");
}

/** Does something with a folder that is removed afterwards. */
export async function inFolder<T>(work: (folder: string) => Promise<T>): Promise<T> {
  const folder = mkdtempSync(join(tmpdir(), "outdoors-"));
  try {
    return await work(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** A promise and what settles it. */
export function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (e: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Waits so many milliseconds. */
export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => void setTimeout(resolve, ms));
}

/** The body of a reply, piece by piece. */
export function pieces(reply: Response): AsyncIterable<Uint8Array> {
  return reply.body as unknown as AsyncIterable<Uint8Array>; // every Node can iterate over it, its types do not say so
}
