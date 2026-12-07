/** Probe cards (INV-2827): named when created, kept off the person's board, and gone on a short clock. */
import { envNumber } from "../config.ts";
import { AGING_ACTOR } from "./task-actors.ts";

export const TEMPORARY_TTL_MS = envNumber("AGENTBOX_TASKS_TEMPORARY_HOURS", 24) * 3_600_000;
export const COMPACT_BYTES = envNumber("AGENTBOX_TASKS_COMPACT_BYTES", 2 * 1024 * 1024);

/** The field is what later reads. A title is not a guess. */
export function temporaryFields(input: { temporary?: boolean; requester: string }): { temporary: true; createdBy: string } | undefined {
  if (input.temporary !== true) return undefined;
  return { temporary: true, createdBy: input.requester };
}

type ExpiringBoard = {
  list(): { id: string; temporary?: true; pursuit?: unknown; goal?: unknown; status: string; createdAt: string }[];
  update(id: string, changes: { status: "dropped"; note: string }, by: string, run: undefined, now: Date): { task: { status: string } } | undefined;
  compactNow(now: Date): void;
};

/** Live probe cards past their hours are dropped, then the compact archives them. A goal stays for the person. */
export function expireTemporaryCards(store: ExpiringBoard, now: Date): number {
  const cutoff = now.getTime() - TEMPORARY_TTL_MS;
  let expired = 0;
  for (const task of store.list()) {
    if (task.temporary !== true || task.pursuit !== undefined || task.goal !== undefined || task.status === "done" || task.status === "dropped" || Date.parse(task.createdAt) > cutoff) continue;
    const moved = store.update(task.id, { status: "dropped", note: "temporary card expired" }, AGING_ACTOR, undefined, now);
    if (moved?.task.status === "dropped") expired += 1;
  }
  if (expired > 0) store.compactNow(now);
  return expired;
}
