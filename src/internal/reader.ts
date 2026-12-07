/**
 * Reading JSON leniently: what the SDK does not need may be missing, null or of another type (SDK-DESIGN.md, 3.1).
 *
 * A field of the wrong type reads as if it were not there. Only the few fields a model cannot do without are required
 * (`need...`): without one of them the whole object does not decode, which is a `decode` error. Every model keeps the
 * object it was read from, so unknown fields are never lost.
 */
import { OutdoorsError } from "../errors.js";
import { parseTime } from "../times.js";
import { isObject, type JsonObject, type JsonValue } from "./json.js";
import { quoted } from "./strings.js";

/** The largest whole number every language reads exactly. */
const MAX_INT = 2 ** 53 - 1;
/** Larger numbers are no quantity of a yard: they read as missing. */
const MAX_NUM = 1e12;

/** A `decode` error. */
export function decodeError(message: string, cause?: unknown): OutdoorsError {
  return new OutdoorsError("decode", message, { cause });
}

/** A finite JSON number of at most 1e12 in size, else null (a boolean is no number). */
export function readNum(v: unknown): number | null {
  return typeof v === "number" && Math.abs(v) <= MAX_NUM ? v : null;
}

/** A whole JSON number (`5` or `5.0`) of at most 2^53 - 1 in size, else null. */
export function readInt(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && Math.abs(v) <= MAX_INT ? v + 0 : null;
}

/** Reads the fields of one JSON object. */
export class Reader {
  readonly o: JsonObject;

  constructor(
    data: unknown,
    private readonly what: string,
  ) {
    if (!isObject(data)) throw decodeError(`${what}: not a JSON object`);
    this.o = data;
  }

  text(key: string): string | null {
    const v = this.o[key];
    return typeof v === "string" ? v : null;
  }

  num(key: string): number | null {
    return readNum(this.o[key]);
  }

  whole(key: string): number | null {
    return readInt(this.o[key]);
  }

  flag(key: string): boolean | null {
    const v = this.o[key];
    return typeof v === "boolean" ? v : null;
  }

  time(key: string): Date | null {
    const v = this.o[key];
    const ms = typeof v === "string" ? parseTime(v) : null;
    return ms === null ? null : new Date(ms);
  }

  /** The array, or an empty one. */
  items(key: string): JsonValue[] {
    const v = this.o[key];
    return Array.isArray(v) ? v : [];
  }

  /** The strings of an array (anything else in it is left out). */
  texts(key: string): string[] {
    return this.items(key).filter((x) => typeof x === "string");
  }

  /** An array of exactly two numbers, else null. */
  pair(key: string): readonly [number, number] | null {
    return nums(this.o[key], 2) as [number, number] | null;
  }

  /** An array of exactly three numbers, else null. */
  triple(key: string): readonly [number, number, number] | null {
    return nums(this.o[key], 3) as [number, number, number] | null;
  }

  /** An array of exactly four numbers, else null. */
  box(key: string): readonly [number, number, number, number] | null {
    return nums(this.o[key], 4) as [number, number, number, number] | null;
  }

  /** The pairs of numbers in an array (anything else in it is left out). */
  points(key: string): (readonly [number, number])[] {
    return this.items(key)
      .map((p) => nums(p, 2) as [number, number] | null)
      .filter((p) => p !== null);
  }

  obj(key: string): JsonObject | null {
    const v = this.o[key];
    return isObject(v) ? v : null;
  }

  /** A reader of a nested object, of an empty one when it is missing. */
  part(key: string): Reader {
    return new Reader(this.obj(key) ?? {}, `${this.what}.${key}`);
  }

  needText(key: string): string {
    return this.need(this.text(key), quoted(key));
  }

  needTime(key: string): Date {
    return this.need(this.time(key), `time ${quoted(key)}`);
  }

  needWhole(key: string): number {
    return this.need(this.whole(key), `whole number ${quoted(key)}`);
  }

  private need<T>(v: T | null, what: string): T {
    if (v === null) throw decodeError(`${this.what}: no ${what}`);
    return v;
  }

  /** A nested object read with `read`; null when it is missing. */
  one<T>(key: string, read: (data: unknown) => T): T | null {
    const v = this.o[key];
    return isObject(v) ? read(v) : null;
  }

  /** The objects of an array, read with `read`; those that do not decode are left out. */
  many<T>(key: string, read: (data: unknown) => T): T[] {
    const out: T[] = [];
    for (const v of this.items(key)) {
      try {
        out.push(read(v));
      } catch (e) {
        if (!(e instanceof OutdoorsError)) throw e;
      }
    }
    return out;
  }
}

function nums(v: JsonValue | undefined, n: number): number[] | null {
  if (!Array.isArray(v) || v.length !== n) return null;
  const good = v.map(readNum).filter((x) => x !== null);
  return good.length === n ? good : null;
}
