import { randomUUID } from "node:crypto";
import { isDesktopWrite } from "./computer-vision.ts";
import { sideEffectOf } from "./side-effects.ts";
import type { RoutineRunMarks } from "./routine-outcome.ts";

/** A new invocation cannot safely replace this one. Keep the original request and its receipts. */
export function preserveRoutineRun(run?: RoutineRunMarks): boolean {
  return !!(run && (run.reconcile || run.parked || run.resumedFrom || run.trigger === "event"));
}

/** A failed turn may have crossed a boundary already. This affects replay only, never admission. */
export function noteRoutineAction(run: RoutineRunMarks | undefined, name: string, input: Record<string, unknown>): void {
  if (!run || run.state !== "taken" || !requiresReconciliation(name, input)) return;
  run.activity?.({ kind: "attempt", tool: name, id: randomUUID() });
  run.reconcile = true;
}

export function requiresReconciliation(name: string, input: Record<string, unknown>): boolean {
  const { tier } = sideEffectOf(name, input);
  return tier !== "observe" && tier !== "self" || opaque.has(name) ||
    (name === "computer" && Array.isArray(input.actions) && input.actions.some(action => action && isDesktopWrite(action)));
}

// These local tools can also act externally without giving the scheduler a replayable operation.
const opaque = new Set(["local_copy", "bash", "browser_act", "Fork", "Orchestrate", "Delegate", "DeliverFile", "FeishuWrite", "DingTalkWrite"]);

export type RoutineWork = { run?: string; alertIds?: string[]; code?: string; inspect?: boolean };

/** A name-only manual retry cannot restore an event's input, alert scope or an uncertain side effect. */
export function canRetryException(entry: { kind: string; work?: RoutineWork; outcome?: string; help?: unknown }): boolean {
  if (entry.kind !== "routine") return true;
  return !(entry.outcome && !entry.work) && !entry.help && entry.outcome !== "unreported" && !entry.work?.alertIds?.length && !entry.work?.inspect &&
    entry.work?.code !== "interrupted" && entry.work?.code !== "delivery_unconfirmed";
}
