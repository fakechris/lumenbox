/**
 * A task's deliverables (INV-1663): the files an agent marked as what the task produced.
 *
 * Until this, "done" had nothing to open. A file pasted into a reply reached the chat it was
 * asked in and nowhere else, the board's evidence was a list of strings, and the box kept
 * changing underneath both — a report rewritten the next morning was no longer the one a
 * person accepted. A deliverable is the other kind of file: named on purpose, with a line on
 * what it is, and copied off the box at the moment it was named, so what the task page
 * offers for download is the bytes the agent handed over, whatever the box does next.
 *
 * Storage beside the board's own file: `<dir of tasks.jsonl>/deliverables/<task id>/<sha256>`,
 * content-addressed and written once, read-only. The record — name, size, digest, note, who,
 * when — rides on the task like its history. Each delivery is its own record; deliveries of one path
 * are listed as versions of one file (delivered-files.ts). Not built: diffs between versions, and a
 * library of files across tasks.
 *
 * One copy per digest (INV-2769): the bytes are written once to `deliverables/.blobs/<sha256>` and
 * each key's entry is a hard link to it, so a file sent in three conversations and delivered on a task
 * takes its size once. The entry is still the file every reader opens; the blob is only the shared
 * inode, and the bytes go when the last entry does (kept-files.ts). Where a link cannot be made the
 * entry is a copy of its own, as before.
 */

import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { boxPathsNamed } from "./named-files.ts";
import { type NewTaskChange, withChange } from "./task-history.ts";
import type { Task } from "./tasks.ts";

export interface TaskDeliverable {
  request?: string;
  generation?: number;
  epoch?: number;
  comparisons?: import("./artifact-check.ts").ArtifactCheck[];
  /** "d1", "d2", … per task: what a person or an agent says, and what the download names. */
  id: string;
  /** The file's name as the person will save it: the basename of `path`. */
  name: string;
  /** Where in the box it was when it was delivered. Informational; the snapshot is the file. */
  path: string;
  /** `path` relative to the box's work directory (INV-2740): what is shown, and what makes two deliveries one file. Absent on older records. */
  relativePath?: string;
  size: number;
  sha256: string;
  /** What it is, in the agent's words: one line. */
  note: string;
  at: string;
  by: string;
  /** The turn it was delivered in. */
  run?: string;
}

/** Past this a file is not taken: the same cap the chat outbox has. */
export const DELIVERABLE_LIMIT_BYTES = 25 * 1024 * 1024;
/** Deliveries kept on one task. A task that hands over more is a batch, and should be zipped. */
export const DELIVERABLES_PER_TASK = 50;
export const DELIVERABLE_NOTE_MAX = 300;

/** Where a board keeps its deliverables: beside the board's own file, so one home holds both. */
export function deliverablesDir(tasksFile: string): string {
  return join(dirname(tasksFile), "deliverables");
}

/** The directory one key's entries are in: a task id, or a conversation's `sentFilesKey`. Never `.blobs`: a key is word characters. */
export function keyDir(tasksFile: string, key: string): string {
  return join(deliverablesDir(tasksFile), key.replace(/[^A-Za-z0-9_-]/g, "_"));
}

function snapshotFile(tasksFile: string, taskId: string, sha256: string): string {
  return join(keyDir(tasksFile, taskId), sha256);
}

/** The one copy of these bytes every entry links to (INV-2769). */
export function blobFile(tasksFile: string, sha256: string): string {
  return join(deliverablesDir(tasksFile), BLOBS_DIRNAME, sha256);
}
export const BLOBS_DIRNAME = ".blobs";

export function digestOf(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Writes the snapshot, once. Content-addressed, so a second delivery of the same bytes is the
 * same file, and a file that is already there is never rewritten — which is what makes it
 * immutable in practice, not only by permission bits. The bytes go to the shared blob once and the
 * key's entry links to it; keeping them again marks them as kept now (the shared inode's mtime), which
 * is the order the store's space limit lets copies go in.
 */
export function writeSnapshot(tasksFile: string, taskId: string, bytes: Buffer): string {
  const sha256 = digestOf(bytes);
  const file = snapshotFile(tasksFile, taskId, sha256);
  if (!existsSync(file)) {
    const blob = blobFile(tasksFile, sha256);
    // A blob that is no longer these bytes is never linked to: the entry gets a copy of its own.
    const sound = writeOnce(blob, bytes) || digestOf(readFileSync(blob)) === sha256;
    mkdirSync(dirname(file), { recursive: true });
    try {
      if (!sound) throw Object.assign(new Error("altered blob"), { code: "EALTERED" });
      linkSync(blob, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") writeOnce(file, bytes); // no hard links here, or an altered blob: an entry of its own
    }
  }
  try {
    const now = new Date();
    utimesSync(file, now, now);
  } catch { /* the order of letting go is a preference; the copy is what matters */ }
  return sha256;
}

/** Whether this call wrote it: false when it was already there. */
function writeOnce(file: string, bytes: Buffer): boolean {
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, bytes, { flag: "wx", mode: 0o444 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return false;
  }
}

/**
 * Where the files a conversation was sent are kept (INV-2735): the same store, under a name of the conversation's in
 * place of a task id, so a file the agent told the person about is the bytes it sent, whatever the box does next. One
 * conversation's name never opens another's copies, whatever digest is asked for.
 */
export function sentFilesKey(agentId: string, conversation: string): string {
  return `sent-${createHash("sha256").update(`${agentId}\n${conversation}`).digest("hex").slice(0, 32)}`;
}

/** A deliverable's bytes, checked against the digest it was recorded under; undefined if gone or altered. */
export function readSnapshot(tasksFile: string, taskId: string, item: Pick<TaskDeliverable, "sha256">): Buffer | undefined {
  const file = snapshotFile(tasksFile, taskId, item.sha256);
  if (!existsSync(file)) return undefined;
  const bytes = readFileSync(file);
  return digestOf(bytes) === item.sha256 ? bytes : undefined;
}

/** A file's bytes as they were sent in a conversation: what `/api/v1/attachments` and the page's link both open (INV-2735, INV-2770). */
export function readSent(tasksFile: string, agentId: string, conversation: string, sha256: string): Buffer | undefined {
  return readSnapshot(tasksFile, sentFilesKey(agentId, conversation), { sha256 });
}

/** The next task with one more deliverable, or undefined when there is no such task. */
export function applyDeliverable(
  task: Task | undefined,
  item: Omit<TaskDeliverable, "id">,
  historyLimit: number
): { task: Task; item: TaskDeliverable } | undefined {
  if (task === undefined) return undefined;
  const existing = task.deliverables ?? [];
  const numbers = existing.map(entry => Number(entry.id.slice(1))).filter(Number.isFinite);
  const delivered: TaskDeliverable = { id: `d${Math.max(0, ...numbers) + 1}`, ...item, note: item.note.replace(/\s+/g, " ").trim().slice(0, DELIVERABLE_NOTE_MAX) };
  const change: NewTaskChange = { at: item.at, by: item.by, origin: "agent", note: `delivered ${delivered.name}${delivered.note !== "" ? ` — ${delivered.note}` : ""}`, ...(item.run !== undefined ? { run: item.run } : {}) };
  return {
    item: delivered,
    task: { ...task, deliverables: [...existing, delivered].slice(-DELIVERABLES_PER_TASK), updatedAt: item.at, history: withChange(task.history, change, historyLimit) },
  };
}

/**
 * The newest delivery of this path, when it is these bytes: a retried call, not a second delivery. Bytes that match an
 * earlier version only are a version of their own, the newest again (INV-2740).
 */
export function alreadyDelivered(task: Pick<Task, "deliverables">, path: string, sha256: string): TaskDeliverable | undefined {
  const newest = (task.deliverables ?? []).findLast(entry => entry.path === path);
  return newest?.sha256 === sha256 ? newest : undefined;
}

/**
 * Files a task's submission for review points at, when the task has no deliverable at all.
 *
 * The agent said it made something — its move to review names a file in the box — and marked
 * nothing, so the task page has nothing to open. A path comparison, not a judgement: the
 * person is told, and decides whether it matters.
 */
export function claimedButNotDelivered(task: Pick<Task, "status" | "history" | "deliverables">, work: string): string[] { // work: the assignee's box's (INV-1737)
  if (task.status !== "review" || (task.deliverables ?? []).length > 0) return [];
  const submission = [...task.history].reverse().find(change => change.status === "review");
  if (submission === undefined) return [];
  return boxPathsNamed([submission.note ?? "", ...(submission.evidence ?? [])].join("\n"), work);
}

/**
 * What may be shown where the card stands instead of downloaded (`&inline=1`, INV-1923): pictures,
 * recordings and text, each under a type the browser will not run. Never HTML or SVG: a file an agent
 * wrote is not a page of ours. Anything else stays a download.
 */
const TEXT = "text/plain; charset=utf-8";
const INLINE: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", mp4: "video/mp4", webm: "video/webm", md: TEXT, txt: TEXT, csv: TEXT, json: TEXT, log: TEXT,
};
/** The type a deliverable may be shown under by its name (the page's card, a phone's viewer), or undefined: then it is only downloaded. */
export function inlineTypeOf(name: string): string | undefined {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  return Object.hasOwn(INLINE, extension) ? INLINE[extension] : undefined;
}

/** Every type a deliverable may be sent as: the inline ones, and a download. */
export const DELIVERABLE_TYPES: readonly string[] = [...new Set([...Object.values(INLINE), "application/octet-stream"])];
