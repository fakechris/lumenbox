/**
 * A failing routine on an organisation keeps its schedule and backs off (INV-3003).
 *
 * A monitor that pauses itself is a monitor nobody watches, so under the organisation default a
 * routine is not held after K failures in a row (routine-runs.ts) unless an Admin chose that
 * number explicitly. Instead each failure in a row stretches the wait before the next scheduled
 * window: the cadence, then twice it, four times, up to an hour (or the cadence itself, when that
 * is longer). One run that succeeds clears the streak and the cadence is back. Only scheduled
 * windows wait: a webhook or a message the routine listens for runs as it arrives.
 */

import { nextFire, type Schedule } from "./schedule-time.ts";

export const BACKOFF_CAP_MS = 3_600_000;

/** How far apart a schedule's windows are, from one instant: `@every`'s interval, or the gap between a cron's next two firings. */
export function cadenceOf(schedule: Schedule, from: Date, timezone?: string): number | undefined {
  if (schedule.at !== undefined) return undefined;
  if (schedule.everyMs !== undefined) return schedule.everyMs;
  const first = nextFire(schedule, from, from, timezone);
  const second = first === undefined ? undefined : nextFire(schedule, first, first, timezone);
  return first === undefined || second === undefined ? undefined : second.getTime() - first.getTime();
}

/** The wait after `failures` failures in a row: cadence × 2^(failures − 1), at most an hour or the cadence. */
export function backoffMs(cadenceMs: number, failures: number): number {
  if (failures <= 1) return cadenceMs;
  return Math.min(cadenceMs * 2 ** Math.min(failures - 1, 30), Math.max(BACKOFF_CAP_MS, cadenceMs));
}

/** When a failing routine may next run, or undefined when nothing holds it back (no failures, no cadence, no last run). */
export function backedOffUntil(schedule: Schedule, lastRun: Date | undefined, failures: number, timezone?: string): Date | undefined {
  if (failures < 2 || lastRun === undefined) return undefined;
  const cadence = cadenceOf(schedule, lastRun, timezone);
  return cadence === undefined ? undefined : new Date(lastRun.getTime() + backoffMs(cadence, failures));
}

/** The later of two instants, either possibly absent: a failing routine's next run is its next firing or the end of its wait. */
export function laterOf(a: Date | undefined, b: Date | undefined): Date | undefined {
  return a === undefined ? undefined : b === undefined || b <= a ? a : b;
}
