/**
 * What `save` and `record` give.
 *
 * @module
 */
import type { JsonObject } from "./internal/json.js";
import type { Described } from "./report.js";
import { describeSaved, type Tallies } from "./text.js";

/** A recording that was written. */
export class Saved implements Described {
  constructor(
    readonly path: string,
    readonly messages: number = 0,
    /** How many messages of each kind. */
    readonly kinds: Tallies = {},
  ) {}

  /** One line of plain English. */
  describe(): string {
    return describeSaved(this.path, this.messages, this.kinds);
  }

  /** The same as data. */
  toDict(): JsonObject {
    return { path: this.path, messages: this.messages, kinds: { ...this.kinds } };
  }

  /** What `JSON.stringify` writes. */
  toJSON(): JsonObject {
    return this.toDict();
  }
}
