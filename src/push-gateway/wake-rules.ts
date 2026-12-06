/**
 * Which phone wakes are held back, and when (INV-2705; docs/101 §2.1). The one home of the rule: the client API's
 * dispatcher (src/web/client-api/push.ts) asks it for every wake, a test wake too, and the words a phone fetches say
 * whether to show it silently from the same table.
 *
 * Quiet hours decide how loud, not whether: a wake that needs the person goes through them and the phone shows it
 * without sound; only a completion is held. Three classes:
 *
 *   completion  work the person asked for reached its end   held by: level `needs-you`, quiet hours
 *   needs-you   something now waits on the person           held by: nothing (approvals & questions are never held by the daily allowance, INV-2795); silent in quiet hours
 *   urgent      an event raised as urgent (event-urgency)   held by: nothing, ever; never silent
 *
 * The daily allowance (host/push-budget.ts, docs/101 §2) caps unprompted agent messages only — never items waiting on a
 * person (approvals, questions, inbox items). A completion is owed to the person who asked and is counted on no allowance;
 * `urgent` is the class nothing holds back or silences.
 *
 * After quiet hours end, nothing a completion was held for is sent again (`QUIET_CATCH_UP`): the work is on `/work` and
 * `/changes` as ever, and the device's diagnostics say each one was held. One sound at the end of a night for what
 * finished in it is not worth it; anything that needed the person already came.
 */

import { isWithinQuietHours, type QuietHours } from "./host-dispatch.ts";

export const WAKE_CLASSES = ["completion", "needs-you", "urgent"] as const;
export type WakeClass = (typeof WAKE_CLASSES)[number];

/** Why a wake was held back for a device. */
export type WakeHold = "level" | "quiet-hours" | "daily-allowance";

/** What may hold back each class, in the order it is asked. Approvals and questions (`needs-you`) are never held by the daily unprompted-message allowance (INV-2795). */
export const HELD_BY: Readonly<Record<WakeClass, readonly WakeHold[]>> = { completion: ["level", "quiet-hours"], "needs-you": [], urgent: [] };

/** What happens to held completions when quiet hours end: `none`, not sent again. */
export const QUIET_CATCH_UP = "none" as const;

/** How a device asked to be woken, as far as the rule reads it. */
export interface WakeSettings {
  readonly level: "needs-you" | "needs-you-and-completions";
  readonly quiet?: QuietHours | undefined;
}

/** Why a wake of this class is held back for this device at `now`; undefined: it goes. `allowanceSpent`: the agent it is from has spent its day's. */
export function heldBack(wake: WakeClass, device: WakeSettings, now: Date, allowanceSpent = false): WakeHold | undefined {
  for (const hold of HELD_BY[wake]) {
    if (hold === "daily-allowance" && allowanceSpent) return hold;
    if (hold === "level" && device.level !== "needs-you-and-completions") return hold;
    if (hold === "quiet-hours" && isWithinQuietHours(device.quiet, now)) return hold;
  }
  return undefined;
}

/** Whether the phone shows a wake of this class without sound at `now`: in its quiet hours, unless it is urgent. */
export function silentAt(wake: WakeClass, quiet: QuietHours | undefined, now: Date): boolean {
  return wake !== "urgent" && isWithinQuietHours(quiet, now);
}
