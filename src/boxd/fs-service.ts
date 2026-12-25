/**
 * Filesystem operations inside the box.
 *
 * Paths are not confined to a root: the agent has a shell in this container
 * anyway, so a path jail here would be theatre. The container is the boundary.
 */

import { writable } from "./own-workspace.ts";
import { Roots, realOrResolved, rootsFrom, type Repository } from "./headless.ts";
import {
  constants,
  readdir,
  lstat,
  mkdir,
  open,
  readFile as fsReadFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile as fsWriteFile,
  type FileHandle,
} from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, extname, resolve } from "node:path";
import type {
  DirEntry,
  ListDirRequest,
  ListDirResult,
  ReadFileRequest,
  ReadFileResult,
  WriteFileRequest,
  WriteFileResult,
  DownloadFileRequest,
  DownloadFileResult,
  UploadFileRequest,
  UploadFileResult,
} from "../protocol/index.ts";

/** Files above this are refused rather than silently truncated to nothing useful. */
const MAX_READ_BYTES = 8 * 1024 * 1024;
/** Lines returned when no explicit range is asked for. */
const DEFAULT_LINE_LIMIT = 2000;

/**
 * The only directory a download may come from.
 *
 * Unlike the other endpoints here, `download` exists to serve **a person through the web UI**, not
 * the agent that owns this box. So it is confined, and confined here rather than only in the caller:
 * the endpoint's whole purpose is handing over work products, and an unconfined one is an arbitrary
 * read of the container — including the orchestrator's own token file.
 *
 * `/home/box/work` is also the directory that survives a rebuild, so "downloadable" and "durable"
 * are the same set, which is one fewer thing to explain.
 */
export const DOWNLOAD_ROOT = process.env.AGENTBOX_WORK_DIR ?? "/home/box/work";

/**
 * Files above this are refused for download rather than served.
 *
 * Lower than the read limit because the body is base64 in JSON — the protocol here is JSON
 * everywhere and the type is the contract — so the wire cost is a third again. Ten megabytes covers
 * reports, spreadsheets, logs and screenshots, which is what this is for. Something larger is a
 * dataset, and the honest answer for a dataset is to archive it and say so rather than to stream it
 * through an API that was not built for it.
 */
const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;

/** Media types worth naming, so a browser renders rather than downloads what it can show. */
const MEDIA_TYPES: Record<string, string> = {
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".zip": "application/zip",
};

/** The directories this box may touch (INV-438); unrestricted unless BOXD_REPOSITORIES or BOXD_REPOSITORIES_FILE says (INV-2393). */
let roots = rootsFrom(process.env);
export function setRoots(repositories: readonly Repository[]): void {
  const fixed = new Roots(repositories);
  roots = () => fixed;
}
export function currentRoots(): Roots {
  return roots();
}

function requireInside(path: string, mode: "ro" | "rw"): string {
  requireInsideOf(roots(), path, mode);
  return path;
}

/**
 * Opens a path that `requireInside` allowed, and proves the open file is still inside the roots (CWE-367): on a restricted
 * box the agent's shell can swap a link in between the check and the open. So the open never follows a final link, and
 * what was opened is judged by its descriptor (Linux) or by matching its identity to the path judged again (elsewhere).
 */
async function openInside(path: string, mode: "ro" | "rw", flags: number, exact = false): Promise<FileHandle> {
  const current = requireInsideOf(roots(), path, mode);
  if (!current.restricted && !exact) return open(path, flags);
  const target = realOrResolved(path);
  if (exact && target !== path) throw new Error("A report path may not follow a link.");
  const handle = await open(target, flags | constants.O_NOFOLLOW);
  try {
    const opened = process.platform === "linux" ? await realpath(`/proc/self/fd/${handle.fd}`) : realOrResolved(target);
    if (exact && opened !== path) throw new Error("Report path changed while opening the file.");
    const refusal = current.refusal(opened, mode);
    if (refusal !== undefined) throw new Error(refusal);
    if (process.platform !== "linux") {
      const [held, named] = [await handle.stat({ bigint: true }), await stat(opened, { bigint: true })];
      if (held.dev !== named.dev || held.ino !== named.ino) throw new Error(`${path} changed while it was being opened`);
    }
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function requireInsideOf(current: Roots, path: string, mode: "ro" | "rw"): Roots {
  const refusal = current.refusal(path, mode);
  if (refusal !== undefined) throw new Error(refusal);
  return current;
}

function requirePath(path: string | undefined, field = "path"): string {
  if (!path || typeof path !== "string" || path.trim() === "") {
    throw new Error(`${field} must be a non-empty string`);
  }
  return resolve(path);
}

function withinDownloadRoot(real: string, root: string): boolean {
  return real === root || real.startsWith(`${root}/`);
}

/**
 * May a file be handed over here: inside the download root, or — on a box whose roots are restricted,
 * the person's own machine — inside a root that allows this (INV-2394). There a file is handed between
 * this computer and an agent's sandbox, and the roots are what the person connected. A container's
 * roots are unrestricted, so there only the work directory is.
 */
function transferable(real: string, root: string, mode: "ro" | "rw"): boolean {
  if (withinDownloadRoot(real, root)) return true;
  const current = roots();
  return current.restricted && current.refusal(real, mode) === undefined;
}

/**
 * Resolves a path and refuses anything outside the download root.
 *
 * `realpath` rather than `resolve`, because a symlink inside the root pointing out of it is the
 * obvious way past a prefix check — and an agent can create one with a single command.
 */
async function requireDownloadable(path: string | undefined, workRoot?: string): Promise<string> {
  const requested = requirePath(path);
  let real: string;
  try {
    real = await realpath(requested);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    // Report the requested path, not the resolved one: a "no such file" naming a path the caller
    // never typed is a confusing answer to a typo.
    throw new Error(`${requested} does not exist`);
  }
  const root = workRoot ?? await realpath(DOWNLOAD_ROOT).catch(() => DOWNLOAD_ROOT);
  if (!transferable(real, root, "ro")) {
    throw new Error(
      `${requested} is outside ${DOWNLOAD_ROOT}. Only files under that directory can be handed ` +
        `over, because it is the one a person is allowed to browse and the one that survives a rebuild.`
    );
  }
  return real;
}

export async function downloadFile(request: DownloadFileRequest): Promise<DownloadFileResult> {
  const root = resolve(DOWNLOAD_ROOT);
  const resolved = await realpath(root).catch(() => root);
  const path = await requireDownloadable(request.path, resolved);
  const info = await stat(path);
  if (info.isDirectory()) throw new Error(`${path} is a directory`);
  if (!info.isFile()) throw new Error(`${path} is not a regular file`);
  if (info.size > MAX_DOWNLOAD_BYTES) {
    throw new Error(
      `${path} is ${info.size} bytes, over the ${MAX_DOWNLOAD_BYTES}-byte limit for handing a file ` +
        `over. Archive it or split it, and say which part is which.`
    );
  }
  const bytes = await fsReadFile(path);
  return {
    path,
    ...(root === resolved ? {} : { work_root: { path: root, resolved } }),
    size: info.size,
    media_type: MEDIA_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
    base64: bytes.toString("base64"),
  };
}

/**
 * Where an upload to `path` lands, checked (`realpath` on the *parent*, not the file, since the file is usually about to be created): inside the work tree (or a root that allows writing), and through an in-tree
 * symlink to its target. Shared by a whole upload and a chunked one (upload-part.ts), so the two cannot confine differently.
 */
export async function uploadTarget(path: string): Promise<{ requested: string; destination: string }> {
  const requested = requirePath(path);
  const parent = dirname(requested);
  const root = await realpath(DOWNLOAD_ROOT).catch(() => DOWNLOAD_ROOT);
  const realParent = await realpath(parent).catch(() => {
    throw new Error(`${parent} does not exist`);
  });
  if (!transferable(realParent, root, "rw")) {
    throw new Error(`${requested} is outside ${DOWNLOAD_ROOT}; only that tree accepts uploads`);
  }
  // And the destination itself, not only its parent. `writeFile` follows a symlink, so a name inside
  // the work directory that already points outside it was a way through the confinement: leave
  // `work/report.pdf` pointing at a browser profile file, and the next upload to that name rewrites
  // the profile. The parent check passes, because the parent really is inside the root.
  //
  // A link is resolved rather than refused: one pointing somewhere inside the tree is a normal thing
  // to have. This is containment against accidents and confused deputies — the agent has a shell as
  // this uid and does not need to go through here — so the resolve-then-check race is acceptable
  // where the same race in a security boundary would not be.
  const existing = await lstat(requested).catch(() => undefined);
  if (existing?.isSymbolicLink()) {
    const target = await realpath(requested).catch(() => undefined);
    if (target === undefined) {
      throw new Error(
        `${requested} is a symlink to something that does not exist. Remove it or upload to a ` +
          `different name; writing through it would create a file outside ${DOWNLOAD_ROOT}.`
      );
    }
    if (!transferable(target, root, "rw")) {
      throw new Error(
        `${requested} is a symlink to ${target}, which is outside ${DOWNLOAD_ROOT}. Writing to it ` +
          `would change a file outside the work directory, so it is refused.`
      );
    }
  }

  // Through an in-tree symlink, the write goes to its *target* (validated above), the
  // same place a direct write would have landed — renaming onto the link itself would
  // quietly replace the link with a plain file, which is a different edit than asked for.
  const destination = existing?.isSymbolicLink() === true ? await realpath(requested) : requested;
  return { requested, destination };
}

/**
 * Puts a file into the work directory, verbatim.
 *
 * The other half of handing work over: a person gives the agent a document to work on. Confined the
 * same way as download, and for the same reason — this one is reachable by anyone with a UI token,
 * and an unconfined write is worse than an unconfined read.
 *
 * `realpath` on the *parent*, not the file, since the file is usually about to be created.
 */
export async function uploadFile(request: UploadFileRequest): Promise<UploadFileResult> {
  const { requested, destination } = await uploadTarget(request.path);
  const bytes = Buffer.from(request.base64, "base64");
  if (bytes.length > MAX_DOWNLOAD_BYTES) {
    throw new Error(`${bytes.length} bytes is over the ${MAX_DOWNLOAD_BYTES}-byte upload limit`);
  }
  // Whole or absent, never half. A direct write that dies mid-way leaves a torn file
  // under the final name, and a torn file *looks* delivered — the reader that finds it
  // has no way to know bytes are missing. So the bytes land under a temporary name and
  // take the final name in one rename, which the filesystem makes atomic.
  const partial = `${destination}.${randomBytes(4).toString("hex")}.part`;
  try {
    await writable(partial, () => fsWriteFile(partial, bytes));
    await rename(partial, destination);
  } catch (error) {
    // The torn half has a distinctive name; nothing mistakes it for the document.
    await unlink(partial).catch(() => {});
    throw error;
  }
  return { path: requested, size: bytes.length };
}

export async function readFile(
  request: ReadFileRequest
): Promise<ReadFileResult> {
  const path = requirePath(request.path);
  // Non-blocking, so a FIFO planted under the name answers "not a regular file" below instead of hanging the open.
  const handle = await openInside(path, "ro", constants.O_RDONLY | constants.O_NONBLOCK);
  let raw: string;
  try {
    const info = await handle.stat();
    if (info.isDirectory()) {
      throw new Error(`${path} is a directory; use fs/list`);
    }
    // Only regular files. A character device like /dev/zero reports size 0 — the same as an empty
    // file — and reading it never ends, so it walks straight past the size guard below and reads
    // until the daemon is out of memory. "Size 0" meaning both "empty" and "unbounded" is the same
    // two-states bug this review keeps finding.
    if (!info.isFile()) {
      throw new Error(`${path} is not a regular file, so it cannot be read as text.`);
    }
    if (info.size > MAX_READ_BYTES) {
      throw new Error(
        `${path} is ${info.size} bytes, over the ${MAX_READ_BYTES}-byte read limit. ` +
          "Use exec with sed/head/awk to pull out the part you need."
      );
    }
    raw = await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
  const lines = raw.split("\n");
  const totalLines = lines.length;

  const start = Math.max(1, request.start_line ?? 1);
  const end = Math.min(
    totalLines,
    request.end_line ?? start + DEFAULT_LINE_LIMIT - 1
  );

  const selected = lines.slice(start - 1, end);
  return {
    path,
    content: selected.join("\n"),
    total_lines: totalLines,
    truncated: start > 1 || end < totalLines,
  };
}

/** Never create report directories through an existing alias, even for deep missing paths. */
async function prepareReportParent(path: string): Promise<void> {
  const missing: string[] = [];
  let parent = dirname(path);
  for (;;) {
    try {
      if (await realpath(parent) !== parent) throw new Error("A report path may not follow a link.");
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === dirname(parent)) throw error;
      missing.push(parent);
      parent = dirname(parent);
    }
  }
  for (const folder of missing.reverse()) {
    try { await mkdir(folder); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    if (await realpath(folder) !== folder) throw new Error("A report path may not follow a link.");
  }
}

export async function writeFile(
  request: WriteFileRequest, exact = false
): Promise<WriteFileResult> {
  const path = requireInside(requirePath(request.path), "rw");
  if (typeof request.content !== "string") {
    throw new Error("content must be a string");
  }

  if (exact && request.mkdirp !== false) await prepareReportParent(path);
  else if (request.mkdirp !== false) {
    const folder = dirname(currentRoots().restricted ? realOrResolved(path) : path);
    await writable(folder, () => mkdir(folder, { recursive: true }));
  }
  // Truncated only once the open file is known to be inside the roots, never by the open itself.
  const handle = await writable(path, () => openInside(path, "rw", constants.O_WRONLY | constants.O_CREAT | constants.O_NONBLOCK, exact));
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error(`${path} is not a regular file, so it cannot be written as text.`);
    if (exact && info.nlink !== 1) throw new Error("A report file cannot have another name.");
    await handle.truncate(0);
    await handle.writeFile(request.content, "utf8");
  } finally {
    await handle.close();
  }

  return { path, bytes_written: Buffer.byteLength(request.content) };
}

async function listEntries(directory: string, workRoot?: string): Promise<DirEntry[]> {
  const names = await readdir(directory);

  const entries: DirEntry[] = [];
  for (const name of names) {
    try {
      const path = resolve(directory, name);
      const info = await lstat(path);
      const target = workRoot !== undefined && info.isSymbolicLink()
        ? await realpath(path).catch(() => undefined)
        : undefined;
      const targetInWork = workRoot !== undefined && info.isSymbolicLink()
        ? target !== undefined && withinDownloadRoot(target, workRoot)
        : undefined;
      const targetInfo = targetInWork && target !== undefined ? await lstat(target).catch(() => undefined) : undefined;
      const targetType = targetInfo?.isFile() ? "file" : targetInfo?.isDirectory() ? "directory" : undefined;
      entries.push({
        name,
        type: info.isDirectory()
          ? "directory"
          : info.isSymbolicLink()
            ? "symlink"
            : info.isFile()
              ? "file"
              : "other",
        size: info.size,
        modified: info.mtime.toISOString(),
        ...(targetInWork === undefined ? {} : { target_in_work: targetInWork }),
        ...(targetType === undefined ? {} : { target_type: targetType }),
      });
    } catch {
      // A entry that vanished between readdir and lstat is not worth failing over.
    }
  }

  entries.sort((a, b) => {
    if (a.type === "directory" && b.type !== "directory") return -1;
    if (b.type === "directory" && a.type !== "directory") return 1;
    return a.name.localeCompare(b.name);
  });

  return entries;
}

export async function listDir(request: ListDirRequest): Promise<ListDirResult> {
  const path = requireInside(requirePath(request.path), "ro");
  if (!request.work_only) return { path, entries: await listEntries(path) };

  const workRoot = await realpath(DOWNLOAD_ROOT);
  const resolved = await requireDownloadable(path, workRoot);
  const handle = await open(resolved, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    if (process.platform === "linux") {
      const directory = `/proc/self/fd/${handle.fd}`;
      await requireDownloadable(directory, workRoot);
      return { path, entries: await listEntries(directory, workRoot), work_only: true };
    }

    const entries = await listEntries(resolved, workRoot);
    const opened = await handle.stat({ bigint: true });
    const current = await stat(await requireDownloadable(resolved, workRoot), { bigint: true });
    if (opened.dev !== current.dev || opened.ino !== current.ino) {
      throw new Error(`${path} changed during listing`);
    }
    return { path, entries, work_only: true };
  } finally {
    await handle.close();
  }
}
