/**
 * A routine's runs as the host that is running them holds them.
 *
 * **One run at a time, held by the run** (INV-2844). "Is it running" was a set of names: the tick
 * looked, then waited for the routine's own check — a shell command in the box, up to thirty seconds —
 * and started; "Run now" in that wait started a second run, and the first of the two to end took the
 * name out of the set for both, so the next window piled a third on. `begin` tests and sets in one
 * step and hands back a token; only the run holding it lets go. The scheduler takes it before anything
 * it has to wait for on the way to a start, and with nothing awaited between taking it and starting.
 */

/** One run's hold on its routine. Only the run that was given it releases it. */
export interface RunToken { readonly key: string }

export class LiveRuns {
  private readonly going = new Map<string, RunToken>();

  /** Takes the routine for one run, or undefined when a run of it is going. */
  begin(key: string): RunToken | undefined {
    if (this.going.has(key)) return undefined;
    const run: RunToken = { key };
    this.going.set(key, run);
    return run;
  }

  end(run: RunToken): void {
    if (this.going.get(run.key) === run) this.going.delete(run.key);
  }

  running(key: string): boolean { return this.going.has(key); }
}
