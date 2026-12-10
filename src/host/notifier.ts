/**
 * Telling listeners that something changed, without letting them into the change (INV-2848).
 *
 * A store saves and then tells whoever listens. Written by hand as a loop over an array, that
 * has three accidents in it. A listener that throws keeps every later listener from hearing the
 * change and hands its error to whoever made the change, though the change is already saved. A
 * listener that makes a further change from inside its call has that newer change told at once,
 * to everyone, and the loop it interrupted then hands the older value to the listeners after it.
 * And a listener that returns a promise has its rejection looked at by nobody.
 *
 * A `Notifier` is that loop written once:
 *
 *   - every listener is called, whatever an earlier one did; what one throws, or rejects with,
 *     goes to `onError` and never to the caller of `notify`;
 *   - a `notify` made while listeners are being told waits its turn: the value is queued and told
 *     to everyone after the round under way, so each listener hears values in the order they were
 *     notified and never an older one after a newer one;
 *   - a round tells the listeners subscribed when it began. One added during it first hears the
 *     next value; one removed during it is not called again.
 *
 * It tells; it does not save. The caller saves first and notifies after, so a listener never hears
 * of a change that a failed save did not keep. It imports nothing, so it can move.
 */
export type Listener<T> = (value: T) => unknown;

/** Where a listener's failure goes. The caller logs it; it is called once per failure, with the listener that failed. */
export type ListenerFailed<T> = (error: unknown, listener: Listener<T>) => void;

export class Notifier<T> {
  /** Replaced, never changed in place, so a round under way keeps the list it began with. */
  private subscribed: readonly { listener: Listener<T>; on: boolean }[] = [];
  private readonly queue: T[] = [];
  private telling = false;

  constructor(private readonly onError: ListenerFailed<T>) {}

  /** Subscribes `listener`; the function returned unsubscribes it, and does nothing the second time. */
  on(listener: Listener<T>): () => void {
    const entry = { listener, on: true };
    this.subscribed = [...this.subscribed, entry];
    return () => {
      if (!entry.on) return;
      entry.on = false;
      this.subscribed = this.subscribed.filter(other => other !== entry);
    };
  }

  /** How many listeners are subscribed. */
  get size(): number {
    return this.subscribed.length;
  }

  /** Tells every listener `value`: now, or after the round under way when called from inside a listener. Never throws. */
  notify(value: T): void {
    this.queue.push(value);
    if (this.telling) return;
    this.telling = true;
    try {
      while (this.queue.length > 0) {
        const next = this.queue.shift() as T;
        for (const entry of this.subscribed) {
          if (entry.on) this.tell(entry.listener, next);
        }
      }
    } finally {
      this.telling = false;
    }
  }

  private tell(listener: Listener<T>, value: T): void {
    try {
      const returned = listener(value);
      if (isThenable(returned)) returned.then(undefined, error => this.failed(error, listener));
    } catch (error) {
      this.failed(error, listener);
    }
  }

  /** A report that itself throws has nowhere further to go; the listeners after it still hear the value. */
  private failed(error: unknown, listener: Listener<T>): void {
    try {
      this.onError(error, listener);
    } catch {
      // Nothing is left to tell: the failure was the reporting of a failure.
    }
  }
}

/**
 * One listener behind a `Notifier`, for an emitter that is handed a single callback: the function
 * returned never throws, and a call made from inside the listener is delivered after the one under way.
 */
export function isolated<T>(listener: Listener<T>, onError: (error: unknown) => void): (value: T) => void {
  const notifier = new Notifier<T>(error => onError(error));
  notifier.on(listener);
  return value => notifier.notify(value);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";
}
