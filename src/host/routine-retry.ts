/**
 * The host's own retry of a routine's run (INV-1741), apart from the scheduler that takes it (schedule.ts `launch`):
 * how many, how far apart, and which failures earn one.
 */

import { classifyFailure } from "./failure-taxonomy.ts";

/**
 * A routine run that failed on a passing cause — a rate limit, the network, a timeout — is tried
 * again by the host, at most this many times, 1, 2 then 4 minutes apart (INV-1741). Anything else
 * is not: a run the agent's own turn failed is the agent's to judge, and the next window comes.
 */
export const ROUTINE_RETRIES = 3;
export function routineRetryDelayMs(retry: number): number {
  return 60_000 * 2 ** Math.max(0, retry - 1);
}
/** Whether a failed run's reason names a cause that waiting can fix. */
export function passingFailure(reason: string | undefined): boolean {
  if (reason === undefined) return false;
  if (/\((rate_limit|network|timeout)\)/.test(reason)) return true;
  const category = classifyFailure(reason);
  return category === "rate_limit" || category === "network" || category === "timeout";
}
