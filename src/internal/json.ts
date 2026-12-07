/** JSON: values, reading them from text, and copies of them. */

/** What JSON can say. */
export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;

/** A JSON object. */
export interface JsonObject {
  [key: string]: JsonValue;
}

/** JSON nested deeper than this (arrays and objects inside each other) is not read, in every language alike. */
export const MAX_DEPTH = 100;

/** Numbers that may be too large for a double: an exponent of three digits, or 200 digits in a row. */
const HUGE = /[eE][+]?\d{3}|\d{200}/;

/** Whether a value read from JSON is an object (not an array, not null). */
export function isObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The value of a JSON text; a `SyntaxError` when it is none, or is nested deeper than `MAX_DEPTH`. A number that no
 * double holds (`1e400`) reads as null. Half of a surrogate pair reads as U+FFFD, escaped (`"\\ud800"`) or not.
 */
export function parseJson(text: string): JsonValue {
  if (text.length > 2 * MAX_DEPTH && depthOf(text) > MAX_DEPTH) throw new SyntaxError("JSON nested too deep");
  const value = (HUGE.test(text) ? JSON.parse(text, finite) : JSON.parse(text)) as JsonValue;
  return /\\ud|[\ud800-\udfff]/iu.test(text) ? whole(value) : value; // with `u`, whole pairs are no halves
}

/** A number that no double holds is null. */
function finite(_key: string, v: unknown): unknown {
  return typeof v === "number" && !Number.isFinite(v) ? null : v;
}

/** The same value without halves of surrogate pairs. */
function whole(v: JsonValue): JsonValue {
  if (typeof v === "string") return wholeText(v);
  if (Array.isArray(v)) return v.map(whole);
  if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [wholeText(k), whole(x)]));
  return v;
}

function wholeText(text: string): string {
  return text.replace(/[\ud800-\udfff]/gu, "\ufffd"); // with `u`, whole pairs are no halves
}

/** How deep a JSON text is nested. */
function depthOf(text: string): number {
  let [depth, deepest, inText] = [0, 0, false];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inText) {
      if (c === 0x5c) i++;
      else if (c === 0x22) inText = false;
    } else if (c === 0x22) inText = true;
    else if (c === 0x7b || c === 0x5b) deepest = Math.max(deepest, ++depth);
    else if (c === 0x7d || c === 0x5d) depth--;
  }
  return deepest;
}

/** A copy of a JSON value, down to its smallest part. */
export function copyJson<T extends JsonValue>(v: T): T {
  if (Array.isArray(v)) return v.map(copyJson) as T;
  // fromEntries keeps a key such as "__proto__" a key
  if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copyJson(x)])) as T;
  return v;
}
