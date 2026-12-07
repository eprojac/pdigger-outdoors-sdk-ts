/** Waiting, and giving up waiting. */

/** The reason an aborted signal carries. */
export function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("This operation was aborted", "AbortError");
}

/** Throws the signal's reason when it is aborted. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortReason(signal);
}

/**
 * A promise that settles as `work` does, or fails with the signal's reason when that is aborted first. `work` gets on
 * with what it does; its result then goes to `late`.
 */
export function orAborted<T>(work: Promise<T>, signal: AbortSignal, late?: (result: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let gaveUp = false;
    const onAbort = (): void => {
      gaveUp = true;
      reject(abortReason(signal));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        if (gaveUp) late?.(result);
        else resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** The longest time a timer takes, in milliseconds. */
const LONGEST = 2 ** 31 - 1;

/** Does something after so many milliseconds (null: never); gives what calls it off. */
export function after(ms: number | null, action: () => void): () => void {
  const timer = ms === null || ms > LONGEST ? undefined : setTimeout(action, ms);
  return () => clearTimeout(timer);
}

/** Waits so many milliseconds (24.8 days at most); fails with the signal's reason when that is aborted first. */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    throwIfAborted(signal);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortReason(signal as AbortSignal));
    };
    const timer = setTimeout(
      () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      },
      Math.min(ms, LONGEST), // a timer takes a longer one for 1 ms
    );
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
