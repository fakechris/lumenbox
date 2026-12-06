/**
 * The installation's space for kept files, and what is let go to stay in it (INV-2769, docs/05 §2.7a).
 *
 * Every file an agent sends with Tell is kept as it was sent, up to 25 MB each, for as long as its
 * agent is: a long-running installation would fill its disk with copies nobody opens. So the store
 * has a limit (`keptFilesLimitMB` in config.json, 2048 by default), and past it the copies kept
 * longest ago that only conversations hold are let go first, until it fits again. "Kept" is the last
 * time the bytes were kept by anyone (task-deliverables.ts `writeSnapshot`), so a file sent again
 * today is today's. What a task delivered is never let go here — not while the task is open, and not
 * after: it is the record of what was handed over, and it leaves only with its owner (kept-files.ts).
 * When the tasks' own deliverables are past the limit nothing more is let go, and `agentbox doctor`
 * and Settings say so.
 *
 * What was let go is written down (`deliverables/released.jsonl`, one line per entry, append-only,
 * never compacted), so a reader can say why a file is not there: let go for space, or removed.
 */

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { KEPT_FILES_LIMIT_MB, loadConfig } from "../config.ts";
import { appendLine } from "./jsonl.ts";
import { keptEntries, removeEntry } from "./kept-files.ts";
import { BLOBS_DIRNAME, deliverablesDir, keyDir, sentFilesKey } from "./task-deliverables.ts";

export const RELEASED_LEDGER = "released.jsonl";
/** From this share of the limit on, `agentbox doctor` and Settings say the store is near it. */
export const NEAR_LIMIT = 0.9;

export const limitBytesOf = (config: { keptFilesLimitMB?: number }): number => (config.keptFilesLimitMB ?? KEPT_FILES_LIMIT_MB) * 1024 * 1024;

/**
 * Lets go of the copies only conversations hold, kept longest ago first, until the store fits the limit.
 * A blob no entry links to is let go whatever the size: nothing can read it.
 */
export function keepUnderLimit(tasksFile: string, limitBytes: number, now: Date = new Date()): { released: number; bytes: number; over: boolean } {
  const root = deliverablesDir(tasksFile);
  if (!existsSync(root)) return { released: 0, bytes: 0, over: false };
  const copies = new Map<number, { size: number; keptAt: number; task: boolean; entries: ReturnType<typeof keptEntries> }>();
  for (const entry of keptEntries(tasksFile)) {
    const copy = copies.get(entry.ino) ?? { size: entry.size, keptAt: entry.mtimeMs, task: false, entries: [] };
    copy.task ||= !entry.key.startsWith("sent-");
    copy.entries.push(entry);
    copies.set(entry.ino, copy);
  }
  const blobs = join(root, BLOBS_DIRNAME);
  if (existsSync(blobs)) {
    for (const name of readdirSync(blobs)) {
      const file = join(blobs, name), stat = lstatSync(file);
      if (stat.isFile() && stat.nlink === 1 && !copies.has(stat.ino)) unlinkSync(file);
    }
  }
  let bytes = [...copies.values()].reduce((sum, copy) => sum + copy.size, 0), released = 0;
  if (bytes <= limitBytes) return { released, bytes, over: false };
  const lines: string[] = [];
  for (const copy of [...copies.values()].filter(candidate => !candidate.task).sort((a, b) => a.keptAt - b.keptAt)) {
    if (bytes <= limitBytes) break;
    for (const entry of copy.entries) {
      removeEntry(tasksFile, entry);
      lines.push(JSON.stringify({ at: now.toISOString(), key: entry.key, sha256: entry.sha256, bytes: entry.size, why: "space-limit" }));
    }
    bytes -= copy.size;
    released += 1;
  }
  if (lines.length > 0) {
    mkdirSync(root, { recursive: true });
    appendLine(join(root, RELEASED_LEDGER), lines.join("\n"));
  }
  return { released, bytes, over: bytes > limitBytes };
}

const ledgers = new Map<string, { stamp: string; released: Set<string> }>();

/** `<key>\n<sha256>` of every entry let go for space, read again only when the ledger changed. */
function releasedSet(tasksFile: string): Set<string> {
  const path = join(deliverablesDir(tasksFile), RELEASED_LEDGER);
  let stamp = "";
  try { const stat = statSync(path); stamp = `${stat.size}:${stat.mtimeMs}`; } catch { return new Set(); }
  const held = ledgers.get(path);
  if (held?.stamp === stamp) return held.released;
  const released = new Set<string>();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    try {
      const row = JSON.parse(line) as { key?: unknown; sha256?: unknown };
      if (typeof row.key === "string" && typeof row.sha256 === "string") released.add(`${row.key}\n${row.sha256}`);
    } catch { /* a torn last line: the rest still says what it says */ }
  }
  ledgers.set(path, { stamp, released });
  return released;
}

/** Why a sent copy is not there: let go for space, or removed (Forget, its agent's records, or lost). Undefined while it is kept. */
export function sentCopyGone(tasksFile: string, agentId: string, conversation: string, sha256: string): "space-limit" | "removed" | undefined {
  const key = sentFilesKey(agentId, conversation);
  if (existsSync(join(keyDir(tasksFile, key), sha256))) return undefined;
  return releasedSet(tasksFile).has(`${key}\n${sha256}`) ? "space-limit" : "removed";
}

type ShownFile = { sha256?: string; copyGone?: "space-limit" | "removed" };

/**
 * A conversation's entries as the page and `/api/v1` read them, each file sent with a copy marked when the
 * copy is gone and why. The file itself is not touched, and the page opens nothing in its place (next-chat-ui.ts `toldFile`).
 */
export function withKeptState<E extends { kind: string; files?: ShownFile[] }>(entries: E[], tasksFile: string | null | undefined, agentId: string, conversation: string): E[] {
  if (tasksFile == null) return entries;
  return entries.map(entry => {
    if (entry.kind !== "text" || entry.files === undefined || !entry.files.some(file => file.sha256 !== undefined)) return entry;
    const files = entry.files.map(file => {
      const gone = file.sha256 === undefined ? undefined : sentCopyGone(tasksFile, agentId, conversation, file.sha256);
      return gone === undefined ? file : { ...file, copyGone: gone };
    });
    return { ...entry, files };
  });
}

/** The limit as config.json says it now, applied; what was let go is logged, and a store that cannot be read is said, not thrown. */
export function keepToConfiguredLimit(tasksFile: string | null | undefined, log: (line: string) => void): void {
  if (tasksFile == null) return;
  try {
    const kept = keepUnderLimit(tasksFile, limitBytesOf(loadConfig(log)));
    if (kept.released > 0) log(`kept files: let go of ${kept.released} sent cop${kept.released === 1 ? "y" : "ies"} to stay under the limit (docs/05 §2.7a)`);
    if (kept.over) log("kept files: what tasks delivered alone is past the limit; nothing they hold is let go — raise keptFilesLimitMB in config.json");
  } catch (error) {
    log(`kept files: could not apply the limit (${error instanceof Error ? error.message : String(error)})`);
  }
}

/** What Settings and `agentbox doctor` say of the store: how much of its limit it takes. */
export function limitState(usedBytes: number, limitBytes: number): { usedBytes: number; limitBytes: number; share: number; near: boolean; over: boolean } {
  const share = limitBytes > 0 ? usedBytes / limitBytes : 1;
  return { usedBytes, limitBytes, share, near: share >= NEAR_LIMIT, over: usedBytes > limitBytes };
}
