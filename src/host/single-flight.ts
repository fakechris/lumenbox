/**
 * One piece of work per key at a time. A caller that arrives while the work for its key
 * is still out gets that same promise instead of starting the work again; when it
 * settles, either way, the key is free and the next caller starts afresh.
 *
 * It exists for work that must not overlap with itself — spending a refresh token that
 * the provider replaces on use is the first case — and imports nothing, so it can move.
 */
export class SingleFlight<T> {
  private readonly flights = new Map<string, Promise<T>>();

  /** The outcome of `work` for `key`: the run already out if there is one, else a new one. */
  run(key: string, work: () => Promise<T>): Promise<T> {
    const out = this.flights.get(key);
    if (out !== undefined) return out;
    // Started inside an async function so work that throws at once still becomes a rejection.
    const flight = (async () => work())().finally(() => {
      this.flights.delete(key);
    });
    this.flights.set(key, flight);
    return flight;
  }
}
