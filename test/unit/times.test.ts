// Times: the vectors every SDK has, and what JavaScript takes besides.
import { describe, expect, it } from "vitest";
import { OutdoorsError } from "pdigger-outdoors-sdk";
import * as text from "../../src/text.js";
import { iso, parseTime, resolve, secondsBetween, shifted, timeParam, timeWindow } from "../../src/times.js";
import { errorOf, load } from "../helpers/support.js";

const VECTORS = load("vectors", "times.json");

function time(words: string): Date {
  return new Date(parseTime(words) as number);
}

function tried(make: () => unknown): unknown {
  try {
    return make();
  } catch (e) {
    if (!(e instanceof OutdoorsError)) throw e;
    return { error: e.code, field: e.field };
  }
}

describe("vectors", () => {
  it("parse", () => {
    for (const [words, expected] of VECTORS.parse) {
      const t = parseTime(words);
      expect(t === null ? null : iso(t), words).toBe(expected);
    }
  });

  it("written times", () => {
    for (const [words, expected] of VECTORS.day_time) expect(text.dayTime(time(words))).toBe(expected);
    for (const [words, beside, expected] of VECTORS.clock) expect(text.clock(time(words), time(beside))).toBe(expected);
    for (const [start, end, expected] of VECTORS.span) expect(text.span(time(start), time(end))).toBe(expected);
  });

  it("windows", () => {
    for (const { args, result } of VECTORS.window) expect(tried(() => [...timeWindow(args)])).toEqual(result);
  });

  it("parameters", () => {
    for (const [value, expected] of VECTORS.param) expect(tried(() => timeParam(value, "from"))).toEqual(expected);
  });

  it("what a parameter means", () => {
    for (const { text: words, role, newest, start, result } of VECTORS.resolve) {
      const from = start === null ? null : parseTime(start);
      expect(
        tried(() => iso(resolve(words, role, parseTime(newest), from))),
        words,
      ).toEqual(result);
    }
    for (const [words, expected] of VECTORS.resolve_without_data) {
      expect(
        tried(() => iso(resolve(words, "from", null))),
        words,
      ).toEqual(expected);
    }
  });
});

it("JavaScript's times", () => {
  const t = new Date("2026-12-03T05:31:20.250Z");
  expect(iso(t)).toBe("2026-12-03T05:31:20.250Z");
  expect(iso(t.getTime())).toBe("2026-12-03T05:31:20.250Z");
  expect(timeParam(t, "from")).toBe("2026-12-03T05:31:20.250Z");
  expect(timeParam(t.getTime() / 1000, "from")).toBe("2026-12-03T05:31:20.250Z");
  expect(timeWindow({ day: new Date("2026-11-06T09:30:00Z") })).toEqual(["2026-11-06", "2026-11-06"]);
  expect(timeWindow({ since: t, until: "now " })).toEqual(["2026-12-03T05:31:20.250Z", "now"]);
  expect(timeWindow({ since: null, until: null, last: null, day: null })).toEqual([null, null]);
  expect(secondsBetween(t, new Date(t.getTime() + 1500))).toBe(1.5);
});

it("the years before 100 are not those of the 1900s", () => {
  expect(parseTime("0099-03-01T00:00:00Z")).toBe(Date.parse("0099-03-01T00:00:00Z"));
  expect(parseTime("0000-03-01T00:00:00Z")).toBeNull();
});

describe("what is no time", () => {
  for (const value of [10 ** 300, NaN, Infinity, 1.1e11, -1.1e11, true as unknown as number]) {
    it(String(value), async () => {
      const error = await errorOf(() => timeParam(value, "since"));
      const words = "not a time: epoch seconds are a number of at most 1e11 in size";
      expect([error.code, error.field, error.message]).toEqual(["invalid_param", "since", words]);
    });
  }
  for (const value of [-1e11, -7e10, new Date(NaN), new Date(Date.UTC(10_000, 0, 1)), new Date(-7e13)]) {
    it(String(value), async () => {
      const error = await errorOf(() => timeParam(value, "until"));
      const words = `not a time of the years 1 to 9999: ${String(value)}`;
      expect([error.code, error.field, error.message]).toEqual(["invalid_param", "until", words]);
    });
  }
});

it("something before or behind a time makes it none", async () => {
  const t = Date.UTC(2026, 11, 3);
  for (const words of ["2026-12-03T05:31:20Z", "2026-12-03", "-90s", "+00:01:00.5"]) {
    expect(resolve(words, "from", t, t)).toBeGreaterThan(0);
    for (const more of [`${words}x`, `x${words}`, `${words}0`, `0${words}`, `${words} ${words}`]) {
      if (more === "+00:01:00.50") continue; // the same time
      const error = await errorOf(() => resolve(more, "from", t, t));
      expect([error.code, error.message]).toEqual(["invalid_param", `not a time: '${more}'`]);
    }
  }
  for (const last of ["2hx", "x2h", "1h30m", "2h0", "--2h"]) {
    const error = await errorOf(() => timeWindow({ last }));
    expect([error.code, error.field]).toEqual(["invalid_param", "last"]);
  }
});

it("times stay within the calendar", () => {
  const t = Date.UTC(2026, 11, 3);
  expect(iso(shifted(t, -1500))).toBe("2026-12-02T23:59:58.500Z");
  expect(iso(shifted(t, 1e15))).toBe("9999-12-31T23:59:59.999Z");
  expect(iso(shifted(t, -1e15))).toBe("0001-01-01T00:00:00.000Z");
  expect(timeParam(-62_135_596_800, "from")).toBe("0001-01-01T00:00:00.000Z");
  expect(timeParam(1e11, "from")).toBe("5138-11-16T09:46:40.000Z");
});
