/** What goes on and on: items as they come. */
import { abortReason, throwIfAborted } from "./abort.js";

/**
 * Items as they come: `for await (const item of stream)`. Leaving the loop closes the connection behind it, and so do
 * `close()` and the signal that was given. It can be gone through once.
 */
export class AsyncStream<T> implements AsyncIterableIterator<T> {
  private readonly controller = new AbortController();
  private readonly items: AsyncGenerator<T, void, undefined>;
  private closed = false;

  /** @internal */
  constructor(make: (signal: AbortSignal) => AsyncIterable<T>, signal?: AbortSignal) {
    this.items = this.run(make, signal);
  }

  private async *run(
    make: (signal: AbortSignal) => AsyncIterable<T>,
    outer: AbortSignal | undefined,
  ): AsyncGenerator<T, void, undefined> {
    const { signal } = this.controller;
    const stop = (): void => this.controller.abort(abortReason(outer as AbortSignal));
    if (outer?.aborted) stop();
    else outer?.addEventListener("abort", stop, { once: true });
    try {
      throwIfAborted(signal);
      for await (const item of make(signal)) {
        yield item;
        throwIfAborted(signal);
      }
    } finally {
      outer?.removeEventListener("abort", stop);
    }
  }

  [Symbol.asyncIterator](): this {
    return this;
  }

  /** The next item. */
  async next(): Promise<IteratorResult<T, undefined>> {
    if (this.closed) return END;
    try {
      const { done, value } = await this.items.next();
      return done ? END : { done: false, value };
    } catch (e) {
      if (this.closed) return END;
      throw e;
    }
  }

  /** What a loop does that is left early: the same as `close`. */
  async return(): Promise<IteratorResult<T, undefined>> {
    await this.close();
    return END;
  }

  /** The next `n` items (fewer when the stream ends), then closes the stream. */
  async take(n: number): Promise<T[]> {
    const out: T[] = [];
    try {
      while (out.length < n) {
        const { done, value } = await this.next();
        if (done) break;
        out.push(value);
      }
    } finally {
      await this.close();
    }
    return out;
  }

  /** Closes the connection. Whoever still waits for an item is told that this is the end. */
  async close(): Promise<void> {
    this.closed = true;
    this.controller.abort();
    await this.items.return();
  }
}

const END: IteratorReturnResult<undefined> = { done: true, value: undefined };
