/**
 * Times: whole milliseconds of UTC, the same in every pDigger Outdoors SDK (SDK-DESIGN.md, section 5.1).
 *
 * A time is a `Date` in models and a number of milliseconds inside the SDK. The API writes it as
 * `2026-12-03T05:31:20.250Z`.
 *
 * @module
 */
import { OutdoorsError } from "./errors.js";
import { quoted, shown, strip, trimmed } from "./internal/strings.js";

/**
 * What the SDK takes as a time: the API's own words (`"2026-12-03T05:31:20Z"`, `"2026-12-03"`, `"now"`, `"-2h"`,
 * `"+00:10:00"`), a `Date`, or UTC epoch seconds.
 */
export type TimeLike = string | Date | number;

const DAY = 86_400_000;
/** The first and the last millisecond of the years 1 to 9999. */
const FIRST = -62_135_596_800_000;
const FINAL = 253_402_300_799_999;
/** The first and the last time that can be asked for. */
const EARLIEST = FIRST + DAY;
const LATEST = FINAL + 1 - 2 * DAY;

const ISO = /^(\d{4})-(\d\d)-(\d\d)[Tt ](\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,9}))?)? ?([Zz]|[+-]\d\d:?\d\d)?$/;
const DATE = /^(\d{4})-(\d\d)-(\d\d)$/;
const BACK = /^-(\d{1,9}(?:\.\d{1,3})?)([smhd])$/;
const OFFSET = /^\+(\d{1,4}):([0-5]\d):([0-5]\d(?:\.\d{1,9})?)$/;
const LAST = /^-?(\d{1,9}(?:\.\d{1,3})?[smhd])$/;
const UNIT_MS = new Map([
  ["s", 1000],
  ["m", 60_000],
  ["h", 3_600_000],
  ["d", DAY],
]);

/** Whether a number of milliseconds is a time of the years 1 to 9999. */
function isTime(ms: number): boolean {
  return ms >= FIRST && ms <= FINAL;
}

/** `2026-12-03T05:31:20.250Z`. */
export function iso(t: Date | number): string {
  return new Date(t).toISOString();
}

/** The time so many milliseconds after another; the first or the last time there is when that would be beyond it. */
export function shifted(t: number, ms: number): number {
  return Math.min(FINAL, Math.max(FIRST, t + ms));
}

/** Seconds from `start` to `end`. */
export function secondsBetween(start: Date, end: Date): number {
  return (end.getTime() - start.getTime()) / 1000;
}

/** The first millisecond of a date; null when there is no such date. */
function dayMs(year: number, month: number, day: number): number | null {
  if (year < 1) return null;
  const t = new Date(0);
  t.setUTCFullYear(year, month - 1, day);
  // a date that does not exist (the 31st of November) comes out as another one
  return t.getUTCMonth() === month - 1 && t.getUTCDate() === day ? t.getTime() : null;
}

/** The first millisecond of a date such as `2026-12-03`; null when it is not one. */
function parseDate(text: string): number | null {
  const m = DATE.exec(text);
  return m === null ? null : dayMs(Number(m[1]), Number(m[2]), Number(m[3]));
}

/**
 * An ISO 8601 date and time (`Z`, an offset, or none, which is UTC) in milliseconds, rounded to the millisecond; null
 * when it is not one.
 */
export function parseTime(text: string): number | null {
  const m = ISO.exec(trimmed(text, " \t\r\n"));
  if (m === null) return null;
  const day = dayMs(Number(m[1]), Number(m[2]), Number(m[3]));
  const [hour, minute, second] = [Number(m[4]), Number(m[5]), Number(m[6] ?? 0)];
  if (day === null || hour > 23 || minute > 59 || second > 59) return null;
  const digits = (m[7] ?? "").padEnd(4, "0");
  const ms = Number(digits.slice(0, 3)) + (digits.charAt(3) >= "5" ? 1 : 0);
  const t = day + hour * 3_600_000 + minute * 60_000 + second * 1000 + ms;
  const utc = t - offsetMs(m[8] ?? "Z");
  return isTime(t) && isTime(utc) ? utc : null;
}

/** An offset such as `+01:00` in milliseconds; `NaN` when its hours are over 23 or its minutes over 59. */
function offsetMs(zone: string): number {
  if (zone === "Z" || zone === "z") return 0;
  const [hours, minutes] = [Number(zone.slice(1, 3)), Number(zone.slice(-2))];
  if (hours > 23 || minutes > 59) return NaN;
  return (zone.startsWith("-") ? -1 : 1) * (hours * 3_600_000 + minutes * 60_000);
}

function bad(field: string, message: string): OutdoorsError {
  return new OutdoorsError("invalid_param", message, { field });
}

/** A time as the API takes it. Words are passed on as they are: the unit knows its streams and checks them. */
export function timeParam(value: TimeLike, field: string): string {
  if (typeof value === "string") return strip(value);
  const ms = value instanceof Date ? value.getTime() : secondsMs(value, field);
  if (!isTime(ms)) throw bad(field, `not a time of the years 1 to 9999: ${String(value)}`);
  return iso(ms);
}

/** Epoch seconds in milliseconds. */
function secondsMs(value: unknown, field: string): number {
  if (typeof value === "number" && Math.abs(value) <= 1e11) return halfUp(value * 1000);
  throw bad(field, "not a time: epoch seconds are a number of at most 1e11 in size");
}

/** What may be given as a stretch of time. */
export interface Window {
  since?: TimeLike | null;
  until?: TimeLike | null;
  last?: string | null;
  day?: string | Date | null;
}

/** The `from` and `to` of the API. */
export type Bounds = readonly [from: string | null, to: string | null];

/**
 * The `from` and `to` of a stretch of time given in one of three ways: `since` and/or `until`, `last: "2h"`, or
 * `day: "2026-11-06"` (a whole UTC day).
 */
export function timeWindow({ since = null, until = null, last = null, day = null }: Window): Bounds {
  if ([since !== null || until !== null, last !== null, day !== null].filter(Boolean).length > 1) {
    throw bad("last", "give since and until, or last, or day, not several of them");
  }
  if (last !== null) {
    const m = LAST.exec(strip(String(last)));
    if (m === null) throw bad("last", `last is a number and s, m, h or d, as in '2h', not ${shown(last)}`);
    return [`-${m[1]}`, null];
  }
  if (day !== null) {
    const text = day instanceof Date ? timeParam(day, "day").slice(0, 10) : strip(String(day));
    if (parseDate(text) === null) throw bad("day", `day is a date, as in '2026-11-06', not ${quoted(text)}`);
    return [text, text];
  }
  return [since === null ? null : timeParam(since, "since"), until === null ? null : timeParam(until, "until")];
}

/** Milliseconds, halves up. */
export function halfUp(ms: number): number {
  return Math.floor(ms + 0.5);
}

/**
 * The instant a time parameter means, in milliseconds, as the unit reads it (UNIT.md, section 8.1): an ISO time; a date
 * (its first instant, for `to` the next day's); `now` and `-90s`, `-15m`, `-2h`, `-3d` from `newest`, the newest data
 * of what is asked; `+HH:MM:SS` from `start`, the stream's first data.
 */
export function resolve(
  words: string,
  role: "from" | "to" | "at" | "since",
  newest: number | null,
  start: number | null = null,
): number {
  const text = strip(words);
  const t = parseTime(text) ?? meant(text, role, newest, start);
  if (t === null || t < EARLIEST || t > LATEST) throw bad(role, `not a time: ${quoted(text)}`);
  return t;
}

/** What a date, `now`, `-15m` or `+00:10:00` means. */
function meant(text: string, role: string, newest: number | null, start: number | null): number | null {
  const date = parseDate(text);
  if (date !== null) return role === "to" ? date + DAY : date;
  const back = BACK.exec(text);
  if (text === "now" || back !== null) {
    if (newest === null) throw new OutdoorsError("no_data", "there is no data yet", { field: role });
    return back === null ? newest : newest - halfUp(Number(back[1]) * (UNIT_MS.get(back[2] as string) as number));
  }
  const offset = OFFSET.exec(text);
  if (offset === null || start === null) return null;
  const [hours, minutes, seconds] = [Number(offset[1]), Number(offset[2]), Number(offset[3])];
  return start + hours * 3_600_000 + minutes * 60_000 + halfUp(seconds * 1000);
}
