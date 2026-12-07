/**
 * Whether a one-time routine (`schedule: "@at <instant>"`) has had its run (INV-2832).
 *
 * The scheduler keeps, for every routine, when a window of it was last accounted for — run, skipped
 * or observed — which is what stops a cron minute firing twice. For a one-time routine that was also
 * read as "it has run", so a single skip at its instant (its agent paused, its chat waiting on a card,
 * a credential missing) was the end of it: never due again, with a stall on the list saying it would
 * run. And a routine given a new instant under the name of one that had run never ran at it.
 *
 * So the two are kept apart. A one-time routine is done when the run ledger has a line that settled
 * its instant: a timed run that started (not one by hand, which is a rehearsal, and not the host's
 * retry, which is the same run again), or a window its own check or observe mode answered. That line
 * is the one written at or after the instant, since the routine was last made: a new instant later
 * than it is owed its own run, and a `created` line starts the routine afresh. Folded from the ledger
 * by one rule, replayed at start and live after, so a restart changes nothing.
 *
 * Until it is done, and for a day after its instant (`ONCE_GRACE_MS`), a window that could not run is
 * tried again a minute later: each try that still cannot run is a skip on the run list, as a window of
 * a recurring routine would be, and "it runs at its next window" is true of it.
 */

import type { RunRecord } from "./routine-runs.ts";
import { isDue, type Schedule } from "./schedule-time.ts";

/** How long after a one-time routine could not run it is tried again. */
export const ONCE_RETRY_MS = 60_000;

export class RoutineOnce {
  /** By routine key: the newest line that settles a one-time window, since the routine was last made. */
  private readonly settled = new Map<string, Date>();

  note(record: RunRecord): void {
    if (record.event === "created") this.settled.delete(record.slug);
    const timedRun = record.event === "started" && record.manual !== true && record.retry === undefined;
    if (timedRun || record.event === "unchanged" || record.event === "observed") this.settled.set(record.slug, new Date(record.at));
  }

  /**
   * What the schedule's own rules (`isDue`, `nextFire`) are to read as its last run. `accounted` is when a window of the
   * routine was last accounted for, which is that for a recurring schedule; a one-time routine's is the line that settled
   * this instant, or nothing.
   */
  last(key: string, schedule: Schedule, accounted: Date | undefined): Date | undefined {
    if (schedule.at === undefined) return accounted;
    const settled = this.settled.get(key);
    return settled !== undefined && settled.getTime() >= schedule.at ? settled : undefined;
  }

  /** Whether the routine is due now. A one-time routine that was accounted for and is not done waits a minute between tries. */
  due(key: string, schedule: Schedule, now: Date, accounted: Date | undefined, timezone?: string): boolean {
    if (!isDue(schedule, now, this.last(key, schedule, accounted), timezone)) return false;
    return schedule.at === undefined || accounted === undefined || accounted.getTime() < schedule.at || now.getTime() - accounted.getTime() >= ONCE_RETRY_MS;
  }
}
