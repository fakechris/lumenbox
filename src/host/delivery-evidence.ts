import type { TaskDeliverable } from "./task-deliverables.ts";
import type { Task } from "./tasks.ts";
import type { ArtifactCheck } from "./artifact-check.ts";

/** Evidence about the delivered bytes. No value here certifies a method or a business conclusion. */
export type ComparisonState = Exclude<ArtifactCheck["status"], "pending"> | "missing";
export function requestId(task: Task) {
  return task.brief?.requests.at(-1);
}

export function sameRequest(task: Task, row: Pick<ArtifactCheck, "by" | "request" | "generation" | "epoch">) {
  return row.by === task.assigneeId && row.request === requestId(task) &&
    row.generation === task.workRoot?.state.generation && row.epoch === task.workRoot?.state.epoch;
}

/** A later command can check a download without re-sending the attachment.
 * Never attach to an earlier delivery of the same path, or a new request for identical bytes. */
export function fileChecks(task: Task, file: TaskDeliverable) {
  const rows = new Map((file.comparisons ?? []).map(row => [row.entry ?? "", row]));
  for (const row of task.comparisons ?? []) {
    if (row.deliveryId === file.id && row.artifact.path === file.path && row.artifact.sha256 === file.sha256 && sameRequest(task, row))
      rows.set(row.entry ?? "", row);
  }
  return [...rows.values()];
}

/** A comparison covers a file (or named archive member), never every other file in the task.
 * Remember previous targets so an edit cannot silently drop a failed check. A supporting
 * attachment that was never compared does not introduce a new requirement. */
export function comparisonState(task: Task): ComparisonState | undefined {
  if (!task.brief?.independent || !task.deliverables?.length) return;
  const newest = new Map(task.deliverables.map(file => [file.path, file]));
  const targets = new Map<string, Map<string, ArtifactCheck>>();
  for (const row of [...task.deliverables.flatMap(file => file.comparisons ?? []), ...task.comparisons ?? []]) {
    if (!newest.has(row.artifact.path) || !sameRequest(task, row)) continue;
    const members = targets.get(row.artifact.path) ?? new Map<string, ArtifactCheck>();
    members.set(row.entry ?? "", row);
    targets.set(row.artifact.path, members);
  }
  if (!targets.size) return "missing";
  for (const [path, members] of targets) {
    const file = newest.get(path)!;
    const checks = fileChecks(task, file);
    for (const row of members.values()) {
      if (row.artifact.sha256 !== file.sha256) return "changed";
      if (row.status === "pending") return "missing";
      if (row.status !== "equal") return row.status;
      const attached = checks.find(c => c.call === row.call && c.turn === row.turn &&
        c.artifact.sha256 === file.sha256 && c.entry === row.entry && sameRequest(task, c));
      if (!attached || attached.status === "pending") return "missing";
      if (attached.status !== "equal") return attached.status;
    }
  }
  return "equal";
}

export function comparisonGap(task: Task) {
  const state = comparisonState(task);
  if (!state || state === "equal") return;
  return `The file was delivered but the requested check is incomplete (${state}). ` +
    `Recompute from the original inputs using another method. Use foreground bash with check=[absolute output path (optionally #ZIP-entry), original input path, ...] and print the expected bytes. ` +
    `For selected values, prepend "reference" to check for the recomputation and "extract" for a separate command reading the same fields from the result. ` +
    `Resolve discrepancies. DeliverFile again only if the file changed. If impossible, hand off with what is missing. Do not copy or hardcode answers to pass.`;
}
