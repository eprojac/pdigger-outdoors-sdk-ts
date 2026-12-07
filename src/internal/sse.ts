/**
 * An incremental server-sent events parser that follows the HTML standard's event-stream rules (SDK-DESIGN.md, 4.1).
 *
 * Fields `event`, `data` (several lines joined with a line end), `id` and `retry`; lines starting with `:` are comments;
 * lines end with CRLF, LF or CR (also when a CRLF is split between two pieces); the input is UTF-8; a byte order mark at
 * the very start is ignored; an event that is not ended by a blank line before the stream closes is discarded.
 */
import { decodeError } from "./reader.js";

/**
 * The longest line, and the most data of one event, a stream may send, in characters. More is a `decode` error that ends
 * the connection.
 */
export const MAX_LINE = 64 << 20;

const LINE_END = /\r\n|\r|\n/g;

/** One event. */
export interface SseEvent {
  /** Its type (`message` when it named none). */
  readonly event: string;
  /** Its data lines, joined with line ends. */
  readonly data: string;
  /** The `id` this very event carried; null when it carried none (the standard would keep the last one). */
  readonly id: string | null;
}

/** Feed it bytes as they arrive; it returns the events each piece completes. */
export class SseParser {
  /** How many comment lines came (the unit's sign of life). */
  comments = 0;
  private readonly decoder = new TextDecoder(); // it drops a byte order mark at the very start
  private rest = "";
  private afterCr = false;
  private event = "";
  private id: string | null = null;
  private data: string[] = [];
  private dataSize = 0;

  constructor(private readonly limit = MAX_LINE) {}

  /** Parses a piece; the events it completes. */
  feed(piece: Uint8Array): SseEvent[] {
    const out: SseEvent[] = [];
    for (const line of this.lines(this.decoder.decode(piece, { stream: true }))) {
      const event = this.line(line);
      if (event !== null) out.push(event);
    }
    return out;
  }

  /** The lines that new text completes; only the new text is searched for line ends. */
  private *lines(text: string): Generator<string> {
    if (text === "") return;
    // the CR at the end of the last piece may have been the first half of a CRLF
    const fresh = this.afterCr && text.startsWith("\n") ? text.slice(1) : text;
    this.afterCr = text.endsWith("\r");
    let at = 0;
    for (const end of fresh.matchAll(LINE_END)) {
      const line = this.rest + fresh.slice(at, end.index);
      this.check(line.length, "a line");
      this.rest = "";
      at = end.index + end[0].length;
      yield line;
    }
    this.rest += fresh.slice(at);
    this.check(this.rest.length, "a line");
  }

  private check(size: number, what: string): void {
    if (size > this.limit) throw decodeError(`${what} of the stream is longer than ${this.limit} characters`);
  }

  /** Takes a line; gives the event it ends. */
  private line(line: string): SseEvent | null {
    if (line === "") return this.end();
    const colon = line.indexOf(":");
    const name = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(line[colon + 1] === " " ? colon + 2 : colon + 1);
    if (name === "") this.comments++;
    else if (name === "event") this.event = value;
    else if (name === "data") {
      this.dataSize += value.length + (this.data.length > 0 ? 1 : 0); // a line end comes between two
      this.check(this.dataSize, "an event");
      this.data.push(value);
    } else if (name === "id" && !value.includes("\0")) this.id = value;
    return null;
  }

  private end(): SseEvent | null {
    const { event, data, id } = this;
    [this.event, this.id, this.data, this.dataSize] = ["", null, [], 0];
    return data.length === 0 ? null : { event: event || "message", data: data.join("\n"), id };
  }
}
