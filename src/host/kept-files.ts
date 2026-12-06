/**
 * What the deliverables' store holds, and letting go of it by rule (INV-2769, docs/05 §2.7a).
 *
 * The store (task-deliverables.ts) keeps two kinds of entry under one roof: what a task delivered
 * (`deliverables/<task id>/<sha256>`) and the copy of a file as an agent sent it in a conversation
 * (`deliverables/sent-<digest>/<sha256>`, `sentFilesKey`). Every entry is a hard link to one blob per
 * digest (`deliverables/.blobs/<sha256>`), so the same bytes kept under five keys take their size once.
 *
 * Nothing here decides what to keep. It does what the owner's own removal says: an agent deleted
 * with its records takes its conversations' sent copies with it (web/server.ts), and a confirmed
 * Forget takes every kept file whose text holds the phrase (forget.ts). An entry goes, and its bytes
 * go when no other entry links to them. A key that cannot be told from its name — a sent key is a
 * digest of the agent and the conversation — is found from the owner's own list of conversations.
 */

import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentRegistry } from "../agents/registry.ts";
import { routineConversations } from "./routine-session.ts";
import { BLOBS_DIRNAME, blobFile, deliverablesDir, digestOf, keyDir, sentFilesKey } from "./task-deliverables.ts";

const DIGEST = /^[0-9a-f]{64}$/;
const isSentKey = (key: string): boolean => key.startsWith("sent-");

interface Entry { key: string; sha256: string; file: string; ino: number; size: number; mtimeMs: number; links: number }

/** Every entry in the store, read only. A name that is not a digest is not ours and is skipped. */
export function keptEntries(tasksFile: string): Entry[] {
  const root = deliverablesDir(tasksFile);
  if (!existsSync(root)) return [];
  const entries: Entry[] = [];
  for (const key of readdirSync(root)) {
    if (key === BLOBS_DIRNAME) continue;
    const dir = join(root, key);
    if (!lstatSync(dir).isDirectory()) continue;
    for (const sha256 of readdirSync(dir)) {
      if (!DIGEST.test(sha256)) continue;
      const file = join(dir, sha256), stat = lstatSync(file);
      if (stat.isFile()) entries.push({ key, sha256, file, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, links: stat.nlink });
    }
  }
  return entries;
}

export interface KeptUsage {
  /** Bytes on disk: each stored copy once, however many entries link to it. */
  bytes: number;
  /** Of those, held by a task's deliverable (shared with a sent copy or not), and held by sent copies only. */
  taskBytes: number;
  sentBytes: number;
  /** Entries, the keys they are under, and the distinct copies they point at. */
  entries: number;
  taskKeys: number;
  sentKeys: number;
  copies: number;
  /** What the same entries would take as one copy each: `bytes` plus what sharing saves. */
  unsharedBytes: number;
}

/** What the store takes, counted by the copies on disk rather than by the entries naming them. */
export function keptUsage(tasksFile: string): KeptUsage {
  const entries = keptEntries(tasksFile);
  const copies = new Map<number, { size: number; task: boolean }>();
  for (const entry of entries) {
    const copy = copies.get(entry.ino) ?? { size: entry.size, task: false };
    copy.task ||= !isSentKey(entry.key);
    copies.set(entry.ino, copy);
  }
  let bytes = 0, taskBytes = 0;
  for (const copy of copies.values()) {
    bytes += copy.size;
    if (copy.task) taskBytes += copy.size;
  }
  // A blob whose entries are all gone is still bytes on disk until it is let go.
  const blobs = join(deliverablesDir(tasksFile), BLOBS_DIRNAME);
  if (existsSync(blobs)) {
    for (const name of readdirSync(blobs)) {
      const stat = lstatSync(join(blobs, name));
      if (stat.isFile() && !copies.has(stat.ino)) { copies.set(stat.ino, { size: stat.size, task: false }); bytes += stat.size; }
    }
  }
  const keys = new Set(entries.map(entry => entry.key));
  return {
    bytes, taskBytes, sentBytes: bytes - taskBytes, entries: entries.length,
    taskKeys: [...keys].filter(key => !isSentKey(key)).length, sentKeys: [...keys].filter(isSentKey).length,
    copies: copies.size, unsharedBytes: entries.reduce((sum, entry) => sum + entry.size, 0),
  };
}

/** Removes one entry, and its blob when no entry links to it any more. Returns the bytes that left the disk. */
export function removeEntry(tasksFile: string, entry: Pick<Entry, "file" | "sha256">): number {
  const before = statSync(entry.file), blob = statOrUndefined(blobFile(tasksFile, entry.sha256));
  unlinkSync(entry.file);
  // No blob: the entry was a copy of its own, and its bytes go with it unless something else links to it.
  if (blob === undefined || blob.ino !== before.ino) return before.nlink === 1 ? before.size : 0;
  // The blob's own name is one link; more means an entry somewhere still holds these bytes.
  if (blob.nlink - 1 > 1) return 0;
  unlinkSync(blobFile(tasksFile, entry.sha256));
  return before.size;
}

function statOrUndefined(file: string) {
  try { return statSync(file); } catch { return undefined; }
}

/** Every entry under these keys, gone; bytes another key still holds stay. */
export function removeKeys(tasksFile: string, keys: readonly string[]): { entries: number; bytes: number } {
  let entries = 0, bytes = 0;
  for (const key of new Set(keys)) {
    const dir = keyDir(tasksFile, key);
    if (!existsSync(dir)) continue;
    for (const sha256 of readdirSync(dir)) {
      if (!DIGEST.test(sha256)) continue;
      bytes += removeEntry(tasksFile, { file: join(dir, sha256), sha256 });
      entries += 1;
    }
    try { rmdirSync(dir); } catch { /* something not ours is in it: left as it is */ }
  }
  return { entries, bytes };
}

/**
 * The sent keys of every conversation an agent has: its main one, each it lists, and its routines'.
 * Read before the agent's directory goes, since the conversations are only known from there.
 */
export function sentKeysOf(registry: Pick<AgentRegistry, "listConversations" | "contextStore">, agentId: string): string[] {
  const conversations = new Set(["main", ...registry.listConversations(agentId).map(item => item.id), ...routineConversations(registry, agentId)]);
  return [...conversations].map(conversation => sentFilesKey(agentId, conversation));
}

/**
 * An agent removed, and with it the files its conversations sent when its records go too. Archived, its
 * records can be moved back, so its sent copies stay for them. The roster's removal comes first: what is
 * kept follows the owner, never the other way. A store that cannot be cleaned does not undo the removal;
 * what was left is said.
 */
export function removeAgent(
  registry: Pick<AgentRegistry, "listConversations" | "contextStore" | "remove">, tasksFile: string | null | undefined, agentId: string, options: { archive: boolean }
): { archivedTo?: string; kept?: { entries: number; bytes: number } | { error: string } } {
  const sent = options.archive || tasksFile == null ? [] : sentKeysOf(registry, agentId);
  const result = registry.remove(agentId, options);
  if (sent.length === 0) return result;
  try {
    return { ...result, kept: removeKeys(tasksFile!, sent) };
  } catch (error) {
    return { ...result, kept: { error: error instanceof Error ? error.message : String(error) } };
  }
}

/** The digests whose kept bytes hold this text, read as UTF-8 and compared without case. A picture or a PDF is rarely found. */
export function keptMentioning(tasksFile: string, needle: string): string[] {
  const lower = needle.toLowerCase(), seen = new Map<number, boolean>(), found = new Set<string>();
  for (const entry of keptEntries(tasksFile)) {
    if (!seen.has(entry.ino)) seen.set(entry.ino, readFileSync(entry.file, "utf8").toLowerCase().includes(lower));
    if (seen.get(entry.ino) === true) found.add(entry.sha256);
  }
  return [...found];
}

/** Every entry of these digests under any key, and their blobs: what Forget does to kept files. */
export function removeDigests(tasksFile: string, digests: readonly string[]): number {
  const wanted = new Set(digests);
  const entries = keptEntries(tasksFile).filter(entry => wanted.has(entry.sha256));
  for (const entry of entries) removeEntry(tasksFile, entry);
  for (const sha256 of wanted) {
    const blob = blobFile(tasksFile, sha256);
    if (existsSync(blob)) unlinkSync(blob);
  }
  return wanted.size;
}

// ── format 3: entries written before blobs share them (home-format.ts) ─────────────────────────

const homeTasksFile = (home: string): string => join(home, "tasks.jsonl");

/** Whether this home holds an entry that is not yet its digest's shared copy. Reads only. */
export function keptNeedSharing(home: string): boolean {
  try {
    const tasksFile = homeTasksFile(home);
    return keptEntries(tasksFile).some(entry => {
      const blob = statOrUndefined(blobFile(tasksFile, entry.sha256));
      return blob === undefined || blob.ino !== entry.ino;
    });
  } catch {
    return false;
  }
}

/**
 * Makes every entry a link to its digest's blob. An entry whose digest has no blob becomes the blob
 * (a link, no bytes copied). An entry that is a second copy of a blob's bytes is replaced by a link —
 * only after its bytes are read and match the digest it is named by, and by a rename, so the entry is
 * at every moment either the old copy or the link. An entry whose bytes no longer match its name is
 * left as it is: it is what readers already refuse, and not ours to repair. Safe to meet its own
 * half-finished work: a leftover `.share` link is replaced on the next pass.
 */
export function shareKept(home: string): void {
  const tasksFile = homeTasksFile(home);
  for (const entry of keptEntries(tasksFile)) {
    const blob = blobFile(tasksFile, entry.sha256), there = statOrUndefined(blob);
    if (there?.ino === entry.ino) continue;
    if (digestOf(readFileSync(entry.file)) !== entry.sha256) continue;
    if (there === undefined) {
      linkFresh(entry.file, blob);
      continue;
    }
    if (digestOf(readFileSync(blob)) !== entry.sha256) continue;
    const temporary = `${entry.file}.share`;
    linkFresh(blob, temporary);
    renameSync(temporary, entry.file);
  }
}

function linkFresh(from: string, to: string): void {
  if (existsSync(to)) unlinkSync(to);
  mkdirSync(dirname(to), { recursive: true });
  linkSync(from, to);
}
