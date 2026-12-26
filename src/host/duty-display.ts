import { createHash } from "node:crypto";
import type { ExceptionEntry } from "./exceptions.ts";
import { handler } from "./routine-help.ts";
import type { Scheduler } from "./schedule.ts";

/** A view change is only available to the current handler of an ordinary, unlinked help notice. */
export function dutySnapshot(entry: ExceptionEntry, by: string) {
  if (entry.kind !== "routine" || !entry.agent || !entry.notice || !entry.help?.owner || handler(entry.help) !== by ||
      entry.urgent || entry.resolvedAt || entry.task || entry.handedAt || entry.work || entry.skip || entry.help.duty?.at(-1)?.question) return;
  return createHash("sha256").update(JSON.stringify([by, entry.id, entry.agent, entry.subject, entry.attempt,
    entry.at, entry.help.duty?.length, entry.display?.version])).digest("hex");
}

export type DutyState = Pick<Scheduler, "holds" | "executions"> & { incidents: Pick<Scheduler["incidents"], "waiting"> };

/** One synchronous read per scope, valid only for this render or this commit. */
export function dutyDisplayFilter(state: DutyState) {
  const blocked = new Map<string, "all" | Set<string>>();
  return (entry: ExceptionEntry) => {
    const key = entry.subject, run = entry.help?.origin?.runId;
    if (!blocked.has(key)) {
      // An opaque command has its own review in Automations. It cannot undo a person’s archive.
      const pending = state.incidents.waiting(key).filter(item => item.receipt.kind !== "effect");
      const all = !!state.holds.holdOf(key);
      blocked.set(key, all ? "all" : new Set(pending.flatMap(item => item.ids)));
    }
    const held = blocked.get(key)!;
    return held !== "all" && (!entry.help?.alertId || !held.has(entry.help.alertId)) && (!run || state.executions.decision(run) !== "active");
  };
}
