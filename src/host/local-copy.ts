/**
 * Copying between this computer (本机) and an agent's sandbox (INV-2394, prototype D).
 *
 *   - **In** — from a connected folder into the sandbox: no question, because reading is already
 *     allowed. Credential files and links are left out, and the result says so.
 *   - **Out** — from the sandbox into a connected folder. Into a folder the agent may change, a new
 *     file needs nothing more. Into a read-only one, the person is asked (allow this once, allow
 *     changes to this folder, deny); "this once" lets that one copy through and leaves the folder
 *     read-only. Replacing a file that exists always asks, whatever the folder, and the card can show
 *     what changes. Both are answered once, never "always" (local-consent.ts).
 *
 * The approval binds the bytes: the gate is asked about the paths and a digest of what would be
 * written, so a file changed after the person said yes is asked about again.
 *
 * Limits: 10 MB a file (the daemon's and the box's own), 200 files and 50 MB a copy.
 */

import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { BoxClient } from "../box/client.ts";
import { realOrResolved } from "../boxd/headless.ts";
import { workDir } from "./box-paths.ts";
import { isSecretPath, type LocalGrant, localAccess } from "./local-access.ts";
import type { LocalAsk } from "./local-consent.ts";
import type { LocalReach } from "./local-reach.ts";
import { LOCAL_COPY } from "./local-tool-names.ts";
import { absolute, leaf, localGate, refusedOutcome } from "./local-common.ts";
import type { ToolContext, ToolOutcome } from "./tools.ts";

const FILE_BYTES = 10 * 1024 * 1024;
const COPY_FILES = 200;
const COPY_BYTES = 50 * 1024 * 1024;
/** Lines a card's change view compares, each side; past it, the card says how many lines change. */
const DIFF_LINES = 400;

interface Found {
  /** Under the copied path; "" for a single file. */
  rel: string;
  size: number;
}

/** Walks one side, file by file, within the limits; what it left out and why. */
async function walk(list: (path: string) => Promise<{ entries: { name: string; type: string; size: number }[] }>, root: string, single: boolean, size: number): Promise<{ files: Found[]; skipped: string[]; over?: string }> {
  if (single) return size > FILE_BYTES ? { files: [], skipped: [], over: `${root} is ${size} bytes, over the 10 MB limit for one file` } : { files: [{ rel: "", size }], skipped: [] };
  const files: Found[] = [];
  const skipped: string[] = [];
  let total = 0;
  const queue = [""];
  while (queue.length > 0) {
    const rel = queue.shift()!;
    const listing = await list(rel === "" ? root : join(root, rel));
    for (const entry of listing.entries) {
      const child = rel === "" ? entry.name : join(rel, entry.name);
      if (isSecretPath(join(root, child))) { skipped.push(`${child} (credential file)`); continue; }
      if (entry.type === "directory") { queue.push(child); continue; }
      if (entry.type !== "file") { skipped.push(`${child} (${entry.type === "symlink" ? "link" : "not a file"})`); continue; }
      if (entry.size > FILE_BYTES) { skipped.push(`${child} (over 10 MB)`); continue; }
      files.push({ rel: child, size: entry.size });
      total += entry.size;
      if (files.length > COPY_FILES || total > COPY_BYTES) return { files, skipped, over: `${root} holds more than ${COPY_FILES} files or ${COPY_BYTES / 1024 / 1024} MB; copy a smaller part` };
    }
  }
  return { files, skipped };
}

/** What a path is on one side: a file with its size, a folder, or nothing. */
async function kindOf(list: (path: string) => Promise<{ entries: { name: string; type: string; size: number }[] }>, path: string): Promise<{ type: "file"; size: number } | { type: "directory" } | undefined> {
  try {
    // A connected folder itself is listed, never its parent, which is outside what may be read.
    await list(path);
    return { type: "directory" };
  } catch {
    // Not a folder: look for it in the one that holds it.
  }
  try {
    const entry = (await list(dirname(path))).entries.find(found => found.name === leaf(path));
    if (entry?.type === "directory") return { type: "directory" };
    if (entry?.type === "file") return { type: "file", size: entry.size };
    return undefined;
  } catch {
    return undefined;
  }
}

const quote = (path: string) => `'${path.replace(/'/g, `'\\''`)}'`;

/** The lines that change, for the card: a plain before/after list, or a count when the files are long or not text. */
export function changeView(before: Buffer, after: Buffer): string {
  const text = (bytes: Buffer) => (bytes.includes(0) ? undefined : bytes.toString("utf8").split("\n"));
  const a = text(before), b = text(after);
  if (a === undefined || b === undefined) return `binary: ${before.length} bytes → ${after.length} bytes`;
  if (a.length > DIFF_LINES || b.length > DIFF_LINES) return `${a.length} lines → ${b.length} lines`;
  // Longest common subsequence, then the walk that prints it: small files only, so the square is small.
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const out: string[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
    else if (i < a.length && (j === b.length || table[i + 1]![j]! >= table[i]![j + 1]!)) out.push(`- ${a[i++]}`);
    else out.push(`+ ${b[j++]}`);
  }
  return out.length === 0 ? "no change" : out.slice(0, 200).join("\n");
}

/**
 * One write the person allowed into a folder connected read-only (decision 12): done by the host
 * itself, because the daemon's roots keep that folder read-only — which is the point. The same
 * checks as the daemon's: inside the folder as the filesystem resolves it, not through a link out,
 * whole or not at all.
 */
function writeOnce(grant: LocalGrant, target: string, bytes: Buffer): void {
  const base = realOrResolved(grant.path);
  const real = realOrResolved(target);
  if (real !== base && !real.startsWith(`${base}/`)) throw new Error(`${target} is outside ${grant.path}`);
  const there = lstatSync(target, { throwIfNoEntry: false });
  if (there?.isSymbolicLink()) throw new Error(`${target} is a link; not written through`);
  if (there?.isDirectory()) throw new Error(`${target} is a folder; name the file to write`);
  mkdirSync(dirname(real), { recursive: true });
  const partial = `${real}.${process.pid}.part`;
  writeFileSync(partial, bytes);
  renameSync(partial, real);
}

async function copyIn(context: ToolContext, reach: LocalReach, daemon: BoxClient, box: BoxClient, local: string, input: Record<string, unknown>): Promise<ToolOutcome> {
  const verdict = localAccess(reach.state(), { agentId: context.agent.id, path: local, kind: "read", online: reach.online() });
  if (!verdict.ok) return refusedOutcome(verdict);
  const into = absolute(input.sandbox) ?? join(workDir({ kind: context.boxKind, workDir: context.boxWorkDir }), "inbox", leaf(local));
  const refused = localGate(context, LOCAL_COPY, { direction: "in", local, sandbox: into });
  if (refused !== undefined) return refused;
  const what = await kindOf(path => daemon.listDir(path), local);
  if (what === undefined) return { text: `${local} does not exist on this computer.`, isError: true };
  const found = await walk(path => daemon.listDir(path), local, what.type === "file", what.type === "file" ? what.size : 0);
  if (found.over !== undefined) return { text: `Not copied: ${found.over}.`, isError: true };
  let bytes = 0;
  for (const file of found.files) {
    const source = file.rel === "" ? local : join(local, file.rel);
    const target = file.rel === "" ? into : join(into, file.rel);
    const got = await daemon.downloadFile(source);
    await box.exec(`mkdir -p ${quote(dirname(target))}`, { actor: "host:local-copy" });
    await box.uploadFile(target, got.base64);
    bytes += got.size;
  }
  const skipped = found.skipped.length > 0 ? `\nLeft out: ${found.skipped.join(", ")}.` : "";
  return { text: `Copied ${found.files.length} file(s), ${bytes} bytes, from ${local} on this computer to ${into} in your sandbox.${skipped}` };
}

async function copyOut(context: ToolContext, reach: LocalReach, daemon: BoxClient, box: BoxClient, local: string, input: Record<string, unknown>): Promise<ToolOutcome> {
  const from = absolute(input.sandbox);
  if (from === undefined) return { text: "`sandbox` must be the absolute path of what to copy out of your sandbox.", isError: true };
  const state = reach.state();
  const where = localAccess(state, { agentId: context.agent.id, path: local, kind: "write", online: reach.online() });
  if (!where.ok && where.code !== "read-only") return refusedOutcome(where);
  // Read-only is a question, not a refusal: the folder that holds it, as the same check finds it.
  const held = localAccess(state, { agentId: context.agent.id, path: local, kind: "read", online: reach.online() });
  if (!held.ok) return refusedOutcome(held);
  const grant = held.grant;
  const source = await kindOf(path => box.listDir(path), from);
  if (source === undefined) return { text: `${from} does not exist in your sandbox.`, isError: true };
  const found = await walk(path => box.listDir(path), from, source.type === "file", source.type === "file" ? source.size : 0);
  if (found.over !== undefined) return { text: `Not copied: ${found.over}.`, isError: true };
  // Into a folder that exists, a file keeps its name, as `cp` does.
  const into = source.type === "file" && (await kindOf(path => daemon.listDir(path), local))?.type === "directory" ? join(local, leaf(from)) : local;
  const files: { target: string; bytes: Buffer; replaces?: Buffer }[] = [];
  const skipped = [...found.skipped];
  for (const file of found.files) {
    const target = file.rel === "" ? into : join(into, file.rel);
    const verdict = localAccess(state, { agentId: context.agent.id, path: target, kind: "write", online: reach.online() });
    if (!verdict.ok && verdict.code !== "read-only") { skipped.push(`${relative(into, target) || leaf(target)} (${verdict.code === "secret" ? "credential file" : "not allowed"})`); continue; }
    const bytes = Buffer.from((await box.downloadFile(file.rel === "" ? from : join(from, file.rel))).base64, "base64");
    const existing = await kindOf(path => daemon.listDir(path), target);
    const replaces = existing?.type === "file" ? Buffer.from((await daemon.downloadFile(target)).base64, "base64") : undefined;
    files.push({ target, bytes, ...(replaces !== undefined ? { replaces } : {}) });
  }
  if (files.length === 0) return { text: `Nothing copied.${skipped.length > 0 ? ` Left out: ${skipped.join(", ")}.` : ""}`, isError: true };
  const replaced = files.filter(file => file.replaces !== undefined);
  const digest = createHash("sha256");
  for (const file of files) digest.update(file.target).update("\0").update(file.bytes);
  const asked = replaced.length > 0 || grant.mode === "ro";
  const ask: LocalAsk | undefined = !asked ? undefined : {
    kind: replaced.length > 0 ? "overwrite" : "write", folder: grant.path, target: into,
    ...(replaced.length === 1 ? { diff: changeView(replaced[0]!.replaces!, replaced[0]!.bytes) } : replaced.length > 1 ? { diff: replaced.map(file => `replaces ${relative(grant.path, file.target)}`).join("\n") } : {}),
    ...(reach.computerName() !== undefined ? { computer: reach.computerName()! } : {}),
  };
  const refused = localGate(context, LOCAL_COPY, { direction: "out", local: into, sandbox: from, sha256: digest.digest("hex"), ...(replaced.length > 0 ? { replace: true } : {}) }, ask);
  if (refused !== undefined) return refused;
  try {
    for (const file of files) {
      if (grant.mode === "ro") { writeOnce(grant, file.target, file.bytes); continue; }
      await daemon.exec(`mkdir -p ${quote(dirname(file.target))}`, { cwd: grant.path, actor: `agent:${context.agent.id}`, roots: [{ path: grant.path, mode: "rw" }] });
      await daemon.uploadFile(file.target, file.bytes.toString("base64"));
    }
  } catch (error) {
    return { text: `Copy stopped: ${error instanceof Error ? error.message : String(error)}`, isError: true };
  }
  const note = [
    replaced.length > 0 ? `Replaced ${replaced.length} existing file(s).` : "",
    grant.mode === "ro" ? `${grant.path} stays read-only; the person allowed this one copy.` : "",
    skipped.length > 0 ? `Left out: ${skipped.join(", ")}.` : "",
  ].filter(part => part !== "").join(" ");
  return { text: `Copied ${files.length} file(s) from ${from} in your sandbox to ${into} on this computer.${note === "" ? "" : ` ${note}`}` };
}

export async function localCopyTool(context: ToolContext, reach: LocalReach, input: Record<string, unknown>): Promise<ToolOutcome> {
  const local = absolute(input.local);
  if (local === undefined) return { text: "`local` must be an absolute path on this computer, inside a connected folder.", isError: true };
  const box = context.box;
  if (box === undefined) return { text: "There is no sandbox to copy to or from.", isError: true };
  const daemon = reach.daemon();
  if (daemon === undefined) {
    // Said before anything else is looked at: the same answer whatever was asked.
    const verdict = localAccess(reach.state(), { agentId: context.agent.id, path: local, kind: "read", online: false });
    return refusedOutcome(verdict.ok ? { ok: false, code: "offline", reason: "This computer is not online." } : verdict);
  }
  try {
    if (input.direction === "in") return await copyIn(context, reach, daemon, box, local, input);
    if (input.direction === "out") return await copyOut(context, reach, daemon, box, local, input);
    return { text: "`direction` is in (this computer to your sandbox) or out (your sandbox to this computer).", isError: true };
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), isError: true };
  }
}
