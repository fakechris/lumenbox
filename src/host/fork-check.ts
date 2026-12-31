import type { ForkChild, ForkEvent } from "./fork-events.ts";
import { evidenceDigest } from "./review-dispatch.ts";
import type { ToolContext } from "./tools.ts";

/** The containing report identifies the fork. Never copy a verifier's free text into the check. */
export interface ForkCheck {
  source: "fork-verifier";
  treeDigest: string;
  generation: number;
  at: string;
  passed: boolean;
  root?: { workId: string; generation: number; epoch: number; digest: string };
}

/** Snapshot before awaiting the independent check. A concurrent replacement must not inherit it. */
export function forkRoot(context: Pick<ToolContext, "work" | "tasks">, fork?: ForkChild): ForkCheck["root"] {
  const scope = fork?.childScope, work = scope?.lineage?.work ?? context.work;
  if (!work?.taskId || !scope?.workId || scope.workId !== work.id) return;
  const task = context.tasks?.get(work.taskId), state = task?.workRoot?.state;
  if (!task || !state || state.id !== work.id || state.epoch !== work.epoch || state.generation !== work.generation) return;
  return { workId: work.id, generation: work.generation, epoch: work.epoch, digest: evidenceDigest(task) };
}

/** Replay in ledger order. A replacement without a check supersedes a checked report too. */
export function currentForkChecks(events: readonly ForkEvent[]): ForkCheck[] {
  const roots = new Map<string, string>(), current = new Map<string, ForkCheck>();
  for (const row of events) {
    if (!row.id || typeof row.id !== "string") continue;
    if (row.event === "fork.spawned") {
      roots.set(row.id, row.childScope?.workId ?? "");
      current.delete(row.id);
    } else if (row.event === "fork.cancelled" || row.event === "fork.dropped") {
      roots.delete(row.id);
      current.delete(row.id);
    } else if (row.event === "fork.started" || row.event === "fork.resumed" || row.event === "fork.steered") {
      current.delete(row.id);
    } else if (row.event === "fork.reported") {
      current.delete(row.id);
      const c = row.check;
      if (c?.source === "fork-verifier" && c.root?.workId && roots.get(row.id) === c.root.workId &&
          typeof c.passed === "boolean" && typeof c.treeDigest === "string" && /^[a-f0-9]{16}$/.test(c.treeDigest) &&
          Number.isSafeInteger(c.generation) && c.generation > 0 && typeof c.at === "string" && Number.isFinite(Date.parse(c.at))) current.set(row.id, c);
    }
  }
  return [...current.values()];
}
