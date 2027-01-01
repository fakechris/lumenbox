/** Evidence for an operator reading local outcomes. No message text, filenames or Box paths leave here. */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { fileChecks, sameRequest } from "./delivery-evidence.ts";
import { DELIVERABLE_LIMIT_BYTES, keyDir, readSnapshot, sentFilesKey, type TaskDeliverable } from "./task-deliverables.ts";
import type { Task } from "./tasks.ts";
import type { TellFile } from "./tell.ts";

export interface FileTurn {
  id: string; agentId?: string; conversation?: string; taskBinding?: { taskId?: string };
}
interface Told { agentId: string; conversation: string; files: TellFile[] }
interface FileReceipt {
  turnId: string;
  version?: number;
  source: "conversation" | "task";
  copy: "available" | "unavailable" | "unknown";
  comparison: "equal" | "different" | "failed" | "unverified";
}
export interface DeliveryEvidence {
  answer: "recorded" | "unknown";
  attachments: "recorded" | "unknown";
  files: FileReceipt[];
}

function comparison(task: Task, file: TaskDeliverable): FileReceipt["comparison"] {
  if (!digest(file.sha256) || !sameRequest(task, file)) return "unverified";
  const checks = fileChecks(task, file).filter(check => check.artifact.sha256 === file.sha256 &&
    check.artifact.path === file.path && sameRequest(task, check) && (!check.deliveryId || check.deliveryId === file.id));
  if (checks.some(c => c.status === "different")) return "different";
  if (checks.some(c => c.status === "failed")) return "failed";
  return checks.length && checks.every(c => c.status === "equal") ? "equal" : "unverified";
}

// Snapshot integrity and a comparison of the contents are independent observations.
const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function copy(board: string, key: string, file: Pick<TellFile, "sha256" | "size">): FileReceipt["copy"] {
  const { sha256, size } = file;
  if (!digest(sha256)) return "unknown";
  try {
    const stat = lstatSync(join(keyDir(board, key), sha256));
    if (!stat.isFile() || stat.size > DELIVERABLE_LIMIT_BYTES || (size !== undefined && stat.size !== size)) return "unavailable";
    return readSnapshot(board, key, { sha256 }) ? "available" : "unavailable";
  } catch { return "unavailable"; }
}

/** The activity feed is bounded. Absence can never establish that a file wasn't sent. */
export function receiptReader(board: string, activity: Iterable<string>) {
  const byTurn = new Map<string, Told[]>();
  for (const line of activity) {
    let event: Told & { type: string; turnId: string };
    try { event = JSON.parse(line); } catch { continue; }
    if (event?.type !== "told" || typeof event.turnId !== "string" || !Array.isArray(event.files)) continue;
    const list = byTurn.get(event.turnId) ?? [];
    list.push({ agentId: event.agentId, conversation: event.conversation, files: event.files });
    byTurn.set(event.turnId, list);
  }
  return (task: Task, turns: readonly FileTurn[]): DeliveryEvidence => {
    const { owner, conversation, status } = task.workRoot!.state;
    const files: FileReceipt[] = [];
    // Row-local identifiers let the operator distinguish revisions without printing a fingerprint.
    const versions = new Map<string, number>();
    function version(file: TellFile | TaskDeliverable) {
      if (!digest(file.sha256)) return {};
      if (!versions.has(file.sha256)) versions.set(file.sha256, versions.size + 1);
      return { version: versions.get(file.sha256)! };
    }
    const mine = new Set(turns.filter(turn => /^[\w-]{1,128}$/.test(turn.id) && owner && conversation && turn.agentId === owner &&
      (turn.conversation ?? "main") === conversation && (!turn.taskBinding || turn.taskBinding.taskId === task.id)).map(turn => turn.id));
    for (const turnId of mine) {
      const items = (task.deliverables ?? []).filter(file => file.run === turnId && file.by === owner);
      for (const file of items) {
        files.push({ ...version(file), turnId, source: "task", copy: copy(board, task.id, file), comparison: comparison(task, file) });
      }
      for (const event of byTurn.get(turnId) ?? []) {
        if (event.agentId !== owner || event.conversation !== conversation) continue;
        for (const file of event.files) {
          if (!file || typeof file.name !== "string" || !file.name) continue;
          const ref = file.deliverable;
          const item = ref && ref.task === task.id && task.deliverables?.find(f => f.id === ref.id && f.by === owner &&
            f.sha256 === file.sha256 && f.run && mine.has(f.run));
          // The Tell itself records the attachment even when its copy or board link is missing.
          files.push({ ...version(file), turnId, source: "conversation", copy: copy(board, sentFilesKey(owner, conversation), file),
            comparison: item ? comparison(task, item) : "unverified" });
        }
      }
    }
    return { answer: status === "answered" ? "recorded" : "unknown", attachments: files.length ? "recorded" : "unknown", files };
  };
}
