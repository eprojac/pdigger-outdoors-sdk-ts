/** Bytes and the lines in them. */
import { trimmed } from "./strings.js";

const LF = 10;

/** Several pieces as one. */
export function concat(pieces: readonly Uint8Array[]): Uint8Array {
  if (pieces.length === 1) return pieces[0] as Uint8Array;
  const out = new Uint8Array(pieces.reduce((n, piece) => n + piece.length, 0));
  let pos = 0;
  for (const piece of pieces) {
    out.set(piece, pos);
    pos += piece.length;
  }
  return out;
}

/** Bytes as text: what is no UTF-8 reads as U+FFFD, a byte order mark is kept. */
export function decodeText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}

/** The longest line, and the error of a longer one. */
export interface LineLimit {
  readonly most: number;
  readonly error: () => Error;
}

/** Cuts bytes that come in pieces at their line ends (LF); a line longer than `limit` is its error. */
export class LineCutter {
  private rest: Uint8Array[] = [];
  private size = 0;

  constructor(private readonly limit: LineLimit | null = null) {}

  /** The lines a piece ends. */
  *feed(piece: Uint8Array): Generator<Uint8Array> {
    let start = 0;
    for (let end = piece.indexOf(LF); end >= 0; end = piece.indexOf(LF, start)) {
      this.check(this.size + end - start);
      const line = concat([...this.rest, piece.subarray(start, end)]);
      [this.rest, this.size] = [[], 0];
      start = end + 1;
      yield line;
    }
    if (start < piece.length) {
      this.rest.push(piece.subarray(start));
      this.size += piece.length - start;
      this.check(this.size); // before a line that does not end fills the memory
    }
  }

  private check(length: number): void {
    if (this.limit !== null && length > this.limit.most) throw this.limit.error();
  }

  /** What comes after the last line end. */
  end(): Uint8Array {
    return concat(this.rest);
  }
}

/** The lines of UTF-8 text that comes in pieces. */
export function* textLines(pieces: Iterable<Uint8Array>): Generator<string> {
  const cutter = new LineCutter();
  for (const piece of pieces) {
    for (const line of cutter.feed(piece)) yield decodeText(line);
  }
  yield decodeText(cutter.end());
}

/** The lines without blanks, line ends and byte order marks at both ends; blank lines do not count. */
export function* notBlank(lines: Iterable<string>): Generator<string> {
  for (const line of lines) {
    const text = trimmed(line, " \t\r\n\ufeff");
    if (text) yield text;
  }
}
