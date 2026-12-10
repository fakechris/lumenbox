/**
 * One thing at a time per key, in the order asked (INV-2848).
 *
 * `run(key, work)` starts `work` when every earlier call for the same key has settled, and returns
 * its outcome. Calls for different keys do not wait for each other. A call that rejects rejects
 * for its own caller only: the next one for the key starts all the same. When the last call for a
 * key settles the key is forgotten, so the map holds only keys with work out.
 *
 * It is the sibling of `SingleFlight`: that one gives a second caller the first caller's result;
 * this one gives every caller its own run, after the others. It imports nothing, so it can move.
 */
export class SerialByKey {
  private readonly tails = new Map<string, Promise<void>>();

  /** The outcome of `work`, run after every earlier call for `key` has settled. */
  run<T>(key: string, work: () => Promise<T> | T): Promise<T> {
    const before = this.tails.get(key) ?? Promise.resolve();
    // Started from `then`, so work that throws at once is a rejection like any other.
    const result = before.then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }

  /** How many keys have work out. */
  get size(): number {
    return this.tails.size;
  }
}
