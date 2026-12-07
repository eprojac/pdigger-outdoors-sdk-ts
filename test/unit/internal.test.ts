// The small parts inside: texts, streams, what only some runtimes have.
import { describe, expect, it, vi } from "vitest";
import { AsyncStream } from "../../src/internal/stream.js";
import { concat } from "../../src/internal/bytes.js";
import { chained, collect } from "../../src/internal/events.js";
import { Remembered } from "../../src/internal/live.js";
import { load, platform } from "../../src/internal/platform.js";
import { onlyPlace, onlyStream, readKinds } from "../../src/internal/scope.js";
import { compareText, firstChars, strip } from "../../src/internal/strings.js";
import { all, deferred, errorOf, thrown } from "../helpers/support.js";

describe("texts", () => {
  it("blanks at the ends, as Python sees them", () => {
    const blanks = "\t\n\v\f\r\u001c\u001d\u001e\u001f \u0085        　";
    expect(strip(`${blanks}a${blanks}b${blanks}`)).toBe(`a${blanks}b`);
    expect(strip(blanks)).toBe("");
    for (const kept of ["﻿", "​", "\u001b", "᠎"]) expect(strip(`${kept}a${kept}`)).toBe(`${kept}a${kept}`);
  });

  it("their order is that of their code points", () => {
    const car = String.fromCodePoint(0x1f697);
    const cab = String.fromCodePoint(0x1f695);
    const rare = [0x10000, 0x103fe, 0x103ff].map((point) => String.fromCodePoint(point));
    const order = ["", "A", "a", "ab", "b", "é", "퟿", "", "￿", ...rare, cab, car, `${car}a`];
    expect([...order].reverse().sort(compareText)).toEqual(order);
    for (const [i, a] of order.entries()) {
      for (const [j, b] of order.entries()) expect(Math.sign(compareText(a, b))).toBe(Math.sign(i - j));
    }
  });

  it("their first characters", () => {
    const car = String.fromCodePoint(0x1f697);
    expect([firstChars("abc", 2), firstChars("a", 2), firstChars(`${car}${car}b`, 2)]).toEqual(["ab", "a", car + car]);
  });
});

describe("the only one there is", () => {
  it("or an error that names them all", async () => {
    expect([onlyPlace(["a"]), onlyStream(["b"])]).toEqual(["a", "b"]);
    for (const [work, code, field, message] of [
      [() => onlyPlace([]), "no_data", null, "there is no place"],
      [() => onlyStream([]), "no_data", null, "there is no stream"],
      [() => onlyPlace(["b", "a"]), "which_place", "place", "there are several places, say which one: a, b"],
      [() => onlyStream(["b", "a"]), "invalid_param", "stream", "there are several streams, say which one: a, b"],
    ] as const) {
      const error = await errorOf(work);
      expect([error.code, error.field, error.message]).toEqual([code, field, message]);
    }
  });

  it("several kinds", () => {
    const usual = new Set(["visit", "event"]);
    for (const none of [null, undefined, []]) expect(readKinds(none, usual)).toEqual(["visit", "event"]);
    expect(readKinds(" visit, now ", usual)).toEqual(["visit", "now"]);
    expect(readKinds(["x"], usual)).toEqual(["x"]);
  });
});

describe("streams", () => {
  async function* numbers(log: string[] = []): AsyncGenerator<number> {
    try {
      for (let n = 1; ; n++) yield n;
    } finally {
      log.push("closed");
    }
  }

  it("left early, they are closed", async () => {
    const log: string[] = [];
    const stream = new AsyncStream(() => numbers(log));
    for await (const n of stream) if (n === 3) break;
    expect(log).toEqual(["closed"]);
    expect(await stream.next()).toEqual({ done: true, value: undefined });
    expect(await stream.return()).toEqual({ done: true, value: undefined });
  });

  it("so many items", async () => {
    const log: string[] = [];
    expect(await new AsyncStream(() => numbers(log)).take(3)).toEqual([1, 2, 3]);
    expect(await new AsyncStream(() => numbers()).take(0)).toEqual([]);
    const two = new AsyncStream(async function* () {
      yield 1;
      yield 2;
    });
    expect(await two.take(5)).toEqual([1, 2]);
    expect(log).toEqual(["closed"]);
  });

  it("an error closes them too", async () => {
    const own = new Error("mine");
    const broken = new AsyncStream<number>(async function* () {
      yield 1;
      throw own;
    });
    expect(await thrown(() => broken.take(5))).toBe(own);
    expect(await broken.next()).toEqual({ done: true, value: undefined });
  });

  it("whoever still waits when they are closed is told that this is the end", async () => {
    const waiting = new AsyncStream<number>(async function* (signal) {
      const gone = deferred<never>();
      signal.addEventListener("abort", () => gone.reject(signal.reason));
      yield await gone.promise;
    });
    const next = waiting.next();
    await waiting.close();
    expect(await next).toEqual({ done: true, value: undefined });
    expect(await all(waiting)).toEqual([]);
  });

  it("a signal ends them between two items", async () => {
    const controller = new AbortController();
    const log: string[] = [];
    const stream = new AsyncStream(() => numbers(log), controller.signal);
    expect(await stream.next()).toEqual({ done: false, value: 1 });
    controller.abort("enough");
    expect(await thrown(() => stream.next())).toBe("enough");
    expect(log).toEqual(["closed"]);
  });

  it("nothing is made before the first item is asked for", async () => {
    const make = vi.fn(() => numbers());
    const stream = new AsyncStream(make);
    await stream.close();
    expect(await stream.next()).toEqual({ done: true, value: undefined });
    expect(make).not.toHaveBeenCalled();
  });
});

it("one thing after the other", async () => {
  const log: string[] = [];
  async function* items(...said: string[]): AsyncGenerator<string> {
    log.push(`begin ${said.join("")}`);
    yield* said;
  }
  const chain = chained(
    () => items("a", "b"),
    () => items(),
    () => items("c"),
  );
  expect((await chain.next()).value).toBe("a");
  expect(log).toEqual(["begin ab"]);
  expect(await collect(chain)).toEqual(["b", "c"]);
  expect(log).toEqual(["begin ab", "begin ", "begin c"]);
});

it("pieces of bytes", () => {
  const one = Uint8Array.of(1, 2);
  expect(concat([one])).toBe(one);
  expect(concat([one, new Uint8Array(), Uint8Array.of(3)])).toEqual(Uint8Array.of(1, 2, 3));
  expect(concat([])).toEqual(new Uint8Array());
});

it("a browser has no environment", () => {
  expect(platform.env("PATH")).toBe(process.env.PATH);
  for (const process of [undefined, {}, { env: {} }]) {
    vi.stubGlobal("process", process);
    try {
      expect(platform.env("PATH")).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  }
});

it("where there are no files, the error says so", async () => {
  const error = await thrown(() => load("node:nothing"));
  expect(String(error)).toBe("TypeError: files are read and written in Node only (node:nothing cannot be loaded)");
  expect((error as Error).cause).toBeInstanceOf(Error);
});

describe("what is remembered", () => {
  it("the newest so many; cleared, it keeps nothing of the old map", () => {
    const seen = new Remembered<number>(2);
    for (const [n, id] of ["a", "b", "c", "d"].entries()) seen.set(id, n);
    expect([seen.get("a"), seen.get("b"), seen.get("c"), seen.get("d")]).toEqual([undefined, undefined, 2, 3]);
    const inside = seen as unknown as { oldest: unknown; count: number };
    expect(inside.oldest).not.toBeNull(); // goes on from the oldest
    seen.clear();
    expect([inside.oldest, inside.count, seen.get("d")]).toEqual([null, 0, undefined]);
    for (const [n, id] of ["e", "f", "g"].entries()) seen.set(id, n);
    expect([seen.get("e"), seen.get("f"), seen.get("g")]).toEqual([undefined, 1, 2]);
  });
});
