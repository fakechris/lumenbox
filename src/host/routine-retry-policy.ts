import { randomUUID } from "node:crypto";
import { isDesktopWrite } from "./computer-vision.ts";
import { sideEffectOf } from "./side-effects.ts";
import type { ToolOutcome } from "./tool-outcome.ts";
import type { RoutineRunMarks } from "./routine-outcome.ts";

export function shellDisposition(result: import("../protocol/index.ts").ExecResult): Pick<ToolOutcome, "pendingJob" | "outcome"> {
  if (result.still_running) return { pendingJob: result.still_running, outcome: "unknown" };
  if (result.timed_out || !Number.isInteger(result.exit_code) || result.exit_code < 0) return { outcome: "unknown" };
  return { outcome: result.exit_code === 0 ? "ok" : "failed" };
}

/** A new invocation cannot safely replace this one. Keep the original request and its receipts. */
export function preserveRoutineRun(run?: RoutineRunMarks): boolean {
  return !!(run && (run.reconcile || run.parked || run.resumedFrom || run.trigger === "event"));
}

/** A failed turn may have crossed a boundary already. This affects replay only, never admission. */
export function noteRoutineAction(run: RoutineRunMarks | undefined, name: string, input: Record<string, unknown>): string | undefined {
  if (!run || run.state !== "taken" || !requiresReconciliation(name, input)) return;
  const id = randomUUID();
  run.activity?.({ kind: "attempt", tool: name, id });
  run.reconcile = true;
  return id;
}

/** Only a returned outcome can discharge an attempt. Throw, loss of ownership or
 * failure to persist leaves it open, independently of every other call. */
export async function routineAction(run: RoutineRunMarks | undefined, name: string, input: Record<string, unknown>, invoke: () => Promise<ToolOutcome>): Promise<ToolOutcome> {
  const id = noteRoutineAction(run, name, input);
  const result = await invoke();
  if (id && run?.state === "taken") {
    if (result.pendingJob) {
      // The tool returned a launch receipt. The attempt stays open across crashes.
      run.resources?.awaitExit(id, result.pendingJob);
      return result;
    }
    const outcome = result.outcome ?? (result.approval || result.unavailable ? "refused" : result.isError ? "failed" : "ok");
    run.activity?.({ kind: "result", id, outcome, delivery: result.delivery });
  }
  return result;
}

export function requiresReconciliation(name: string, input: Record<string, unknown>): boolean {
  // A change to the agent's own state is also a change. The policy tier only
  // exempts observations, never an unrecognised extension or a local write.
  if (name === "computer" && Array.isArray(input.actions)) return input.actions.some(action => action && isDesktopWrite(action));
  return sideEffectOf(name, input).tier !== "observe";
}

/**
 * `event`: the run was started by an event from outside — a call to its webhook or a matching message (INV-2098). The host
 * keeps no copy of that request to run again, so only its sender can repeat it; `inspect` is set with it.
 */
export type RoutineWork = { run?: string; alertIds?: string[]; code?: string; inspect?: boolean; event?: boolean };
/** Why a run's end may not be replayed by a name-only retry: `"event"` when an outside event started it. */
export type Preserved = boolean | "event";

/** A name-only manual retry cannot restore an event's input, alert scope or an uncertain side effect. */
export function canRetryException(entry: { kind: string; notice?: true; work?: RoutineWork; outcome?: string; help?: unknown }): boolean {
  if (entry.kind === "job") return false; // A display excerpt has neither a replay recipe nor authorization.
  if (entry.kind === "box" && entry.notice) return false; // files that could not be read (skills-unread.ts): reading them again is the host's, and automatic
  if (entry.kind !== "routine") return true;
  return !(entry.outcome && !entry.work) && !entry.help && entry.outcome !== "unreported" && !entry.work?.alertIds?.length && !entry.work?.inspect &&
    entry.work?.code !== "interrupted" && entry.work?.code !== "delivery_unconfirmed";
}
