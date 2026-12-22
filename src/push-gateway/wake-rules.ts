/**
 * Which phone wakes are held back, and when (INV-2705; docs/101 §2.1). The one home of the rule: the client API's
 * dispatcher (src/web/client-api/push.ts) asks it for every wake, a test wake too, and the words a phone fetches say
 * whether to show it silently from the same table.
 *
 * Quiet hours decide how loud, not whether: a wake that needs the person goes through them and the phone shows it
 * without sound; only a completion is held. Three classes:
 *
 *   completion  work the person asked for reached its end   held by: level `needs-you`, quiet hours
 *   needs-you   something now waits on the person           held by: nothing; silent in quiet hours
 *   urgent      an event raised as urgent (event-urgency)   held by: nothing, ever; never silent
 *
 * The daily allowance (host/push-budget.ts, docs/101 §2) caps an agent's unprompted chat messages; it holds back no phone
 * wake (INV-2795). The push log's `daily-allowance` outcome stays in the API's list of values for old readers and is
 * no longer recorded.
 *
 * After quiet hours end, nothing a completion was held for is sent again (`QUIET_CATCH_UP`): the work is on `/work` and
 * `/changes` as ever, and the device's diagnostics say each one was held. One sound at the end of a night for what
 * finished in it is not worth it; anything that needed the person already came.
 */

import { isWithinQuietHours, type QuietHours } from "./host-dispatch.ts";

export const WAKE_CLASSES = ["completion", "needs-you", "urgent"] as const;
export type WakeClass = (typeof WAKE_CLASSES)[number];

/** Why a wake was held back for a device. */
export type WakeHold = "level" | "quiet-hours";

/** What may hold back each class, in the order it is asked. No class is held by the daily unprompted-message allowance (INV-2795). */
export const HELD_BY: Readonly<Record<WakeClass, readonly WakeHold[]>> = { completion: ["level", "quiet-hours"], "needs-you": [], urgent: [] };

/** What happens to held completions when quiet hours end: `none`, not sent again. */
export const QUIET_CATCH_UP = "none" as const;

/** How a device asked to be woken, as far as the rule reads it. */
export interface WakeSettings {
  readonly level: "needs-you" | "needs-you-and-completions";
  readonly quiet?: QuietHours | undefined;
}

/** Why a wake of this class is held back for this device at `now`; undefined: it goes. */
export function heldBack(wake: WakeClass, device: WakeSettings, now: Date): WakeHold | undefined {
  for (const hold of HELD_BY[wake]) {
    if (hold === "level" && device.level !== "needs-you-and-completions") return hold;
    if (hold === "quiet-hours" && isWithinQuietHours(device.quiet, now)) return hold;
  }
  return undefined;
}

/** Whether the phone shows a wake of this class without sound at `now`: in its quiet hours, unless it is urgent. */
export function silentAt(wake: WakeClass, quiet: QuietHours | undefined, now: Date): boolean {
  return wake !== "urgent" && isWithinQuietHours(quiet, now);
}
