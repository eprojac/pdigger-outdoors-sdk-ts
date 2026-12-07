/**
 * Text handled the same way in every language: JavaScript's own `trim` and sort order differ from the other languages'.
 */

const BLANKS =
  "\t\n\v\f\r\x1c\x1d\x1e\x1f \x85\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a" +
  "\u2028\u2029\u202f\u205f\u3000";

/** A text without the blanks at its ends (a byte order mark is no blank). */
export function strip(text: string): string {
  return trimmed(text, BLANKS);
}

/** A text without the letters of `ends` at its ends, however many there are. */
export function trimmed(text: string, ends: string): string {
  let [start, end] = [0, text.length];
  while (start < end && ends.includes(text.charAt(start))) start++;
  while (start < end && ends.includes(text.charAt(end - 1))) end--;
  return text.slice(start, end);
}

/** The first `n` characters of a text; a letter that takes two units of JavaScript's text counts as one. */
export function firstChars(text: string, n: number): string {
  return Array.from(text.slice(0, 2 * n))
    .slice(0, n)
    .join("");
}

/** Orders texts by their Unicode code points, as the other languages do (JavaScript compares UTF-16 units). */
export function compareText(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x === y) continue;
    // surrogates stand for code points above all others
    const high = isSurrogate(x);
    return high === isSurrogate(y) ? x - y : high ? 1 : -1;
  }
  return a.length - b.length;
}

function isSurrogate(unit: number): boolean {
  return unit >= 0xd800 && unit <= 0xdfff;
}

/**
 * An address as a message shows it (SDK-DESIGN.md, 3.2): of what follows `://` (all, without one) only what lies
 * between the last `@` and the first `?` or `#`; nothing when that `@` comes after them.
 */
export function withoutSecrets(address: string): string {
  const scheme = address.indexOf("://");
  const start = scheme < 0 ? 0 : scheme + 3;
  const ends = [address.indexOf("?", start), address.indexOf("#", start)].filter((i) => i >= 0);
  const cut = ends.length > 0 ? Math.min(...ends) : address.length;
  const at = address.lastIndexOf("@");
  if (at < start) return address.slice(0, cut);
  return at < cut ? address.slice(0, start) + address.slice(at + 1, cut) : address.slice(0, start);
}

/** A text with every address in it (a scheme and `://`, to a blank, a quote or `<>`) as `withoutSecrets` makes it. */
export function scrub(text: string): string {
  return text.replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/[^ \t\r\n\f\v'"<>]*/g, withoutSecrets);
}

/** A text as Python shows it in a message: `'text'`. */
export function quoted(text: string): string {
  return `'${text}'`;
}

/** What was given in place of something else, as a message shows it. */
export function shown(value: unknown): string {
  return typeof value === "string" ? quoted(value) : String(value);
}
