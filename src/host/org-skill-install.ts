/**
 * On-demand local installation, 3-way upstream inspection, staged directory swaps,
 * external revision backups, version-pinned in-place agent updates, and one-click undo for
 * shared organisation skills (INV-3410).
 *
 * Only `required: true` organisation skills are projected read-only into `.lumenbox/org-skills/`.
 * Non-required shared skills install on demand into `<skills>/<slug>/` with `.org-upstream.json`.
 * Pre-update backups and in-progress merge checkpoints live outside the skill folder at
 * `<skills>/.org-revisions/<slug>.json` (skipped by `loadSkills`). Whole-folder transitions
 * (install, unmodified fast-forward, revert) stage the full tree in `<skills>/.staging-<slug>-<nonce>/`
 * and persist the backup before touching `<skills>/<slug>/`, then swap via two `mv` calls (rolling
 * back if the second `mv` fails; a hard crash between the two `mv` calls leaves the old tree in
 * `.old-<slug>-<nonce>/` and the backup intact in `.org-revisions/`). Directories containing
 * symlinks or other non-regular entries never use whole-folder replacement and fall back to
 * in-place agent updates so those entries are never dropped.
 */

import { posix } from "node:path";
import type { ExecResult } from "../protocol/index.ts";
import { namesControlSurface } from "./control-surfaces.ts";
import type { SkillFilesDiff } from "./org-skill-diff.ts";
import { digestOf, type OrgSkill, type OrgSkills, type SkillFiles } from "./org-skills.ts";
import { IMPORT_MAX_FILE_BYTES, IMPORT_MAX_FILES, IMPORT_MAX_TOTAL_BYTES } from "./skill-import.ts";
import { parseSkillFile, SKILL_FILENAME, skillFrom } from "./skills.ts";

export const ORG_UPSTREAM_FILE = ".org-upstream.json";
export const ORG_REVISIONS_DIR = ".org-revisions";
const LEGACY_REVISIONS_FILE = ".org-revisions.json";
const MAX_REVISIONS = 10;
const SAFE_SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SAFE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const ACTOR = "host:org-skill-install";

const quoted = (path: string): string => `'${path.replace(/'/g, "'\\''")}'`;
const makeNonce = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export interface OrgSkillUpstream {
  slug: string;
  version: number;
  digest: string;
  installedAt: string;
}

export interface LocalSkillRevision {
  id: string;
  at: string;
  actor: string;
  summary: string;
  fromVersion?: number;
  toVersion?: number;
  beforeUpstream?: OrgSkillUpstream;
  beforeDigest: string;
  beforeFiles: SkillFiles;
  beforeDotfiles?: SkillFiles;
}

export interface PendingSkillUpdate {
  revision: LocalSkillRevision;
  targetVersion: number;
  targetDigest: string;
}

interface RevisionsDoc {
  revisions: LocalSkillRevision[];
  pending?: PendingSkillUpdate;
}

export interface LocalSkillRevisionMeta {
  id: string;
  at: string;
  actor: string;
  summary: string;
  fromVersion?: number;
  toVersion?: number;
}

export type OrgSkillUpstreamStatus =
  | "current"
  | "evolved"
  | "update_ready"
  | "update_available"
  | "withdrawn";

export interface OrgSkillUpstreamEval {
  status: OrgSkillUpstreamStatus;
  installedVersion: number;
  localModified: boolean;
  localDigest: string;
}

export interface InstallSkillBox {
  listDir(path: string): Promise<{ entries: { name: string; type: string }[] }>;
  readFile(path: string): Promise<{ content: string; truncated?: boolean }>;
  writeFile?: (path: string, content: string) => Promise<unknown>;
  exec?: (command: string, options?: { timeoutMs?: number; actor?: string }) => Promise<Pick<ExecResult, "exit_code" | "stderr">>;
}

export type InstallOrgSkillResult =
  | { ok: true; upstream: OrgSkillUpstream; path: string }
  | { ok: false; code: "invalid" | "unchanged" | "conflict"; why: string; localModified?: boolean; hasUpstream?: boolean };

export type FastForwardSkillUpdateResult =
  | { ok: true; mode: "fast_forward"; revisionId: string; fromVersion?: number; toVersion: number; upstream: OrgSkillUpstream; path: string }
  | { ok: false; code: "invalid" | "unknown" | "unchanged" | "modified" | "stale"; why: string; localDigest?: string };

export type BeginSkillUpdateResult =
  | { ok: true; mode: "fast_forward"; revisionId: string; fromVersion?: number; toVersion: number; upstream: OrgSkillUpstream; path: string }
  | { ok: true; mode: "edit_in_place"; revisionId: string; fromVersion?: number; expectedOrgVersion: number; path: string }
  | { ok: false; code: "invalid" | "unknown" | "unchanged" | "stale"; why: string; localDigest?: string; orgVersion?: number };

export type FinishSkillUpdateResult =
  | { ok: true; mode: "merged"; revisionId: string; fromVersion?: number; toVersion: number; upstream: OrgSkillUpstream; path: string }
  | { ok: false; code: "invalid" | "unknown" | "stale"; why: string; orgVersion?: number };

export type RevertSkillResult =
  | { ok: true; restoredRevisionId: string; undoRevisionId: string; restoredVersion?: number; path: string }
  | { ok: false; code: "invalid" | "unknown"; why: string };

export interface InspectedSkillUpgrade {
  slug: string;
  localPath: string;
  orgVersion: number;
  orgUpdatedAt: string;
  orgNote?: string;
  installedVersion?: number;
  localModified: boolean;
  localDigest: string;
  status: OrgSkillUpstreamStatus;
  baseFiles?: SkillFiles;
  localFiles: SkillFiles;
  orgFiles: SkillFiles;
  upstreamDiff?: SkillFilesDiff;
  localDiff?: SkillFilesDiff;
  directDiff: SkillFilesDiff;
  revisions: LocalSkillRevisionMeta[];
}

/** The box said the path is not there. A read that failed for any other reason is not that. */
export function isMissingPathError(error: unknown): boolean {
  if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return true;
  const msg = error instanceof Error ? error.message : String(error);
  return /\bENOENT\b|no such (?:file or )?directory/i.test(msg);
}

async function readOptionalFile(
  box: Pick<InstallSkillBox, "readFile">,
  path: string,
): Promise<{ found: true; content: string } | { found: false } | { error: string }> {
  try {
    const read = await box.readFile(path);
    if (read.truncated === true) return { error: `${path} is too long to read whole` };
    return { found: true, content: read.content };
  } catch (error) {
    if (isMissingPathError(error)) return { found: false };
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function parseStringMap(raw: unknown): SkillFiles | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") return undefined;
    out[k] = v;
  }
  return out;
}

export function parseOrgUpstream(raw: string | undefined): OrgSkillUpstream | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return undefined; }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.slug !== "string" || !SAFE_SLUG.test(obj.slug)) return undefined;
  if (typeof obj.version !== "number" || !Number.isInteger(obj.version) || obj.version < 1) return undefined;
  if (typeof obj.digest !== "string" || obj.digest.trim() === "") return undefined;
  return { slug: obj.slug, version: obj.version, digest: obj.digest, installedAt: typeof obj.installedAt === "string" ? obj.installedAt : "" };
}

function parseOneRevision(item: unknown): LocalSkillRevision | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const rec = item as Record<string, unknown>;
  if (typeof rec.id !== "string" || typeof rec.at !== "string" || typeof rec.actor !== "string" || typeof rec.beforeDigest !== "string") return undefined;
  const beforeFiles = parseStringMap(rec.beforeFiles);
  if (beforeFiles === undefined) return undefined;
  const beforeDotfiles = rec.beforeDotfiles !== undefined ? parseStringMap(rec.beforeDotfiles) : undefined;
  const beforeUpstream = rec.beforeUpstream !== undefined ? parseOrgUpstream(JSON.stringify(rec.beforeUpstream)) : undefined;
  return {
    id: rec.id,
    at: rec.at,
    actor: rec.actor,
    summary: typeof rec.summary === "string" ? rec.summary : "",
    ...(typeof rec.fromVersion === "number" ? { fromVersion: rec.fromVersion } : {}),
    ...(typeof rec.toVersion === "number" ? { toVersion: rec.toVersion } : {}),
    ...(beforeUpstream !== undefined ? { beforeUpstream } : {}),
    beforeDigest: rec.beforeDigest,
    beforeFiles,
    ...(beforeDotfiles !== undefined ? { beforeDotfiles } : {}),
  };
}

function parseRevisionsDoc(raw: string | undefined): RevisionsDoc {
  if (raw === undefined || raw.trim() === "") return { revisions: [] };
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return { revisions: [] }; }
  const arr = Array.isArray(parsed) ? parsed : (parsed as { revisions?: unknown } | null)?.revisions;
  const revisions = Array.isArray(arr) ? arr.map(parseOneRevision).filter((r): r is LocalSkillRevision => r !== undefined).slice(-MAX_REVISIONS) : [];
  let pending: PendingSkillUpdate | undefined;
  const rawPending = !Array.isArray(parsed) ? (parsed as { pending?: unknown } | null)?.pending : undefined;
  if (typeof rawPending === "object" && rawPending !== null) {
    const p = rawPending as Record<string, unknown>;
    const rev = parseOneRevision(p.revision);
    if (rev !== undefined && typeof p.targetVersion === "number" && Number.isInteger(p.targetVersion) && p.targetVersion >= 1 && typeof p.targetDigest === "string") {
      pending = { revision: rev, targetVersion: p.targetVersion, targetDigest: p.targetDigest };
    }
  }
  return { revisions, ...(pending !== undefined ? { pending } : {}) };
}

export function revisionMetaOf(rev: LocalSkillRevision): LocalSkillRevisionMeta {
  return {
    id: rev.id,
    at: rev.at,
    actor: rev.actor,
    summary: rev.summary,
    ...(rev.fromVersion !== undefined ? { fromVersion: rev.fromVersion } : {}),
    ...(rev.toVersion !== undefined ? { toVersion: rev.toVersion } : {}),
  };
}

export function allRevisionsOf(local: { revisions: readonly LocalSkillRevision[]; pending?: PendingSkillUpdate }): LocalSkillRevision[] {
  return local.pending !== undefined ? [...local.revisions, local.pending.revision] : [...local.revisions];
}

function revisionsPath(skillsDir: string, slug: string): string {
  return `${skillsDir}/${ORG_REVISIONS_DIR}/${slug}.json`;
}

/**
 * Reads a local writable skill folder's visible files, user dotfiles (e.g. `.local-config`),
 * non-regular entries (e.g. symlinks), `.org-upstream.json`, and external `<skills>/.org-revisions/<slug>.json`.
 * Reading failure is never treated as absence: only genuine `ENOENT` maps to missing.
 */
export async function readLocalSkillFiles(
  box: Pick<InstallSkillBox, "listDir" | "readFile">,
  dir: string,
): Promise<
  | { exists: true; files: SkillFiles; dotfiles: SkillFiles; specialEntries: string[]; upstream?: OrgSkillUpstream; revisions: LocalSkillRevision[]; pending?: PendingSkillUpdate }
  | { exists: false; files: SkillFiles; dotfiles: SkillFiles; specialEntries: string[]; revisions: LocalSkillRevision[] }
  | { error: string }
> {
  let rootEntries: { name: string; type: string }[];
  try {
    rootEntries = (await box.listDir(dir)).entries;
  } catch (error) {
    if (isMissingPathError(error)) return { exists: false, files: {}, dotfiles: {}, specialEntries: [], revisions: [] };
    return { error: error instanceof Error ? error.message : String(error) };
  }
  const files: Record<string, string> = {};
  const dotfiles: Record<string, string> = {};
  const specialEntries: string[] = [];
  let totalFiles = 0;
  const walk = async (at: string, prefix: string, hidden: boolean, entries?: { name: string; type: string }[]): Promise<string | undefined> => {
    const list = entries ?? (await box.listDir(at)).entries;
    for (const entry of list) {
      if (prefix === "" && (entry.name === ORG_UPSTREAM_FILE || entry.name === LEGACY_REVISIONS_FILE)) continue;
      const isHidden = hidden || entry.name.startsWith(".");
      if (entry.type === "directory") {
        const problem = await walk(`${at}/${entry.name}`, `${prefix}${entry.name}/`, isHidden);
        if (problem !== undefined) return problem;
      } else if (entry.type === "file") {
        totalFiles += 1;
        if (totalFiles > IMPORT_MAX_FILES * 2) return `it has more than ${IMPORT_MAX_FILES * 2} files`;
        const read = await box.readFile(`${at}/${entry.name}`);
        if (read.truncated === true) return `${prefix}${entry.name} is too long to read whole`;
        (isHidden ? dotfiles : files)[`${prefix}${entry.name}`] = read.content;
      } else {
        specialEntries.push(`${prefix}${entry.name}`);
      }
    }
    return undefined;
  };
  try {
    const problem = await walk(dir, "", false, rootEntries);
    if (problem !== undefined) return { error: problem };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  let upstream: OrgSkillUpstream | undefined;
  if (rootEntries.some(entry => entry.type === "file" && entry.name === ORG_UPSTREAM_FILE)) {
    const upRead = await readOptionalFile(box, `${dir}/${ORG_UPSTREAM_FILE}`);
    if ("error" in upRead) return { error: `Could not read ${ORG_UPSTREAM_FILE}: ${upRead.error}` };
    if (upRead.found) upstream = parseOrgUpstream(upRead.content);
  }
  const extRead = await readOptionalFile(box, revisionsPath(posix.dirname(dir), posix.basename(dir)));
  if ("error" in extRead) return { error: `Could not read revision backup: ${extRead.error}` };
  let revRaw = extRead.found ? extRead.content : undefined;
  if (revRaw === undefined && rootEntries.some(e => e.type === "file" && e.name === LEGACY_REVISIONS_FILE)) {
    const legRead = await readOptionalFile(box, `${dir}/${LEGACY_REVISIONS_FILE}`);
    if ("error" in legRead) return { error: `Could not read ${LEGACY_REVISIONS_FILE}: ${legRead.error}` };
    if (legRead.found) revRaw = legRead.content;
  }
  const doc = parseRevisionsDoc(revRaw);
  return {
    exists: true,
    files,
    dotfiles,
    specialEntries,
    ...(upstream !== undefined ? { upstream } : {}),
    revisions: doc.revisions,
    ...(doc.pending !== undefined ? { pending: doc.pending } : {}),
  };
}

export function evaluateOrgUpstream(
  localFiles: SkillFiles,
  upstream: OrgSkillUpstream | undefined,
  orgSkill: Pick<OrgSkill, "slug" | "version" | "digest" | "required"> | undefined,
  hasSpecialEntries = false,
): OrgSkillUpstreamEval | undefined {
  if (upstream === undefined) return undefined;
  const localDigest = digestOf(localFiles);
  const localModified = localDigest !== upstream.digest || hasSpecialEntries;
  if (orgSkill === undefined) {
    return { status: "withdrawn", installedVersion: upstream.version, localModified, localDigest };
  }
  if (orgSkill.version > upstream.version && (orgSkill.digest !== localDigest || hasSpecialEntries)) {
    return { status: localModified ? "update_available" : "update_ready", installedVersion: upstream.version, localModified, localDigest };
  }
  return { status: localModified ? "evolved" : "current", installedVersion: upstream.version, localModified, localDigest };
}

export function validateLocalSkillFiles(slug: string, files: SkillFiles): string | undefined {
  if (!SAFE_SLUG.test(slug)) return `Invalid skill slug "${slug}".`;
  const paths = Object.keys(files);
  const text = files[SKILL_FILENAME];
  if (typeof text !== "string") return `Missing ${SKILL_FILENAME}.`;
  if (paths.length > IMPORT_MAX_FILES) return `Skill has ${paths.length} files (max ${IMPORT_MAX_FILES}).`;
  let total = 0;
  for (const path of paths) {
    const content = files[path];
    if (!SAFE_PATH.test(path) || path.split("/").some(part => part === "." || part === ".." || part.startsWith("."))) {
      return `"${path}" is not a valid relative file path inside the skill.`;
    }
    if (typeof content !== "string" || content.includes("\0")) return `${path} must be plain text.`;
    const bytes = Buffer.byteLength(content);
    total += bytes;
    if (bytes > IMPORT_MAX_FILE_BYTES || total > IMPORT_MAX_TOTAL_BYTES) return `${path} exceeds skill size limits.`;
    const named = namesControlSurface(content);
    if (named !== undefined) return `${path} names ${named}, which a skill may not touch.`;
  }
  const read = skillFrom(slug, parseSkillFile(text), paths.filter(p => p !== SKILL_FILENAME));
  return "problem" in read ? read.problem : undefined;
}

async function putBoxFile(box: InstallSkillBox, path: string, content: string): Promise<void> {
  if (typeof box.writeFile !== "function") throw new Error("This sandbox does not support writing local skills.");
  await box.writeFile(path, content);
}

async function putAtomicFile(box: InstallSkillBox, targetPath: string, content: string): Promise<string | undefined> {
  if (typeof box.writeFile !== "function" || typeof box.exec !== "function") {
    return "This sandbox does not support atomic local skill updates.";
  }
  const tmpPath = `${posix.dirname(targetPath)}/.tmp-${posix.basename(targetPath)}-${makeNonce()}`;
  try {
    await putBoxFile(box, tmpPath, content);
  } catch (error) {
    await box.exec(`rm -f ${quoted(tmpPath)}`, { timeoutMs: 15_000, actor: ACTOR }).catch(() => {});
    return error instanceof Error ? error.message : String(error);
  }
  const moved = await box.exec(`mv ${quoted(tmpPath)} ${quoted(targetPath)}`, { timeoutMs: 15_000, actor: ACTOR });
  if (moved.exit_code !== 0) {
    await box.exec(`rm -f ${quoted(tmpPath)}`, { timeoutMs: 15_000, actor: ACTOR }).catch(() => {});
    return `Could not finalize ${posix.basename(targetPath)}: ${moved.stderr.trim() || `exit ${moved.exit_code}`}`;
  }
  return undefined;
}

async function saveRevisionsDoc(box: InstallSkillBox, skillsDir: string, slug: string, doc: RevisionsDoc): Promise<string | undefined> {
  const payload = {
    revisions: doc.revisions.slice(-MAX_REVISIONS),
    ...(doc.pending !== undefined ? { pending: doc.pending } : {}),
  };
  return putAtomicFile(box, revisionsPath(skillsDir, slug), `${JSON.stringify(payload, null, 2)}\n`);
}

/**
 * Stages a complete replacement directory in `<skills>/.staging-<slug>-<nonce>/`, persists the
 * external revision backup BEFORE touching `<skills>/<slug>/`, and swaps via `mv` (move old aside,
 * then move staging into place, restoring old on failure). Any staging write failure leaves
 * `<skills>/<slug>/` completely untouched.
 */
async function stageAndSwapSkillDir(
  box: InstallSkillBox,
  skillsDir: string,
  slug: string,
  plan: {
    mode: "install" | "replace";
    files: SkillFiles;
    dotfiles: SkillFiles;
    upstream?: OrgSkillUpstream;
    revisionsDoc?: RevisionsDoc;
  },
): Promise<{ ok: true } | { ok: false; conflict?: boolean; why: string }> {
  if (typeof box.writeFile !== "function" || typeof box.exec !== "function") {
    return { ok: false, why: "This sandbox does not support writing local skills." };
  }
  const nonce = makeNonce();
  const targetDir = `${skillsDir}/${slug}`;
  const stagingDir = `${skillsDir}/.staging-${slug}-${nonce}`;
  try {
    for (const [relPath, content] of Object.entries(plan.files)) {
      await putBoxFile(box, `${stagingDir}/${relPath}`, content);
    }
    for (const [relPath, content] of Object.entries(plan.dotfiles)) {
      await putBoxFile(box, `${stagingDir}/${relPath}`, content);
    }
    if (plan.upstream !== undefined) {
      await putBoxFile(box, `${stagingDir}/${ORG_UPSTREAM_FILE}`, `${JSON.stringify(plan.upstream, null, 2)}\n`);
    }
  } catch (error) {
    await box.exec(`rm -rf ${quoted(stagingDir)}`, { timeoutMs: 30_000, actor: ACTOR }).catch(() => {});
    return { ok: false, why: error instanceof Error ? error.message : String(error) };
  }

  if (plan.revisionsDoc !== undefined) {
    const revErr = await saveRevisionsDoc(box, skillsDir, slug, plan.revisionsDoc);
    if (revErr !== undefined) {
      await box.exec(`rm -rf ${quoted(stagingDir)}`, { timeoutMs: 30_000, actor: ACTOR }).catch(() => {});
      return { ok: false, why: revErr };
    }
  }

  if (plan.mode === "install") {
    const cmd = `if [ -e ${quoted(targetDir)} ] || [ -L ${quoted(targetDir)} ]; then rm -rf ${quoted(stagingDir)}; echo 'EXISTS' >&2; exit 1; fi && mv ${quoted(stagingDir)} ${quoted(targetDir)}`;
    const res = await box.exec(cmd, { timeoutMs: 30_000, actor: ACTOR });
    if (res.exit_code !== 0) {
      await box.exec(`rm -rf ${quoted(stagingDir)}`, { timeoutMs: 30_000, actor: ACTOR }).catch(() => {});
      if (res.stderr.includes("EXISTS")) {
        return { ok: false, conflict: true, why: `A local skill named "${slug}" already exists in this sandbox.` };
      }
      return { ok: false, why: `Could not install ${slug}: ${res.stderr.trim() || `exit ${res.exit_code}`}` };
    }
    return { ok: true };
  }

  const oldDir = `${skillsDir}/.old-${slug}-${nonce}`;
  const swapCmd =
    `rm -rf ${quoted(oldDir)} && ` +
    `if [ -e ${quoted(targetDir)} ] || [ -L ${quoted(targetDir)} ]; then mv ${quoted(targetDir)} ${quoted(oldDir)}; fi && ` +
    `if mv ${quoted(stagingDir)} ${quoted(targetDir)}; then rm -rf ${quoted(oldDir)}; ` +
    `else if [ -e ${quoted(oldDir)} ]; then mv ${quoted(oldDir)} ${quoted(targetDir)}; fi; rm -rf ${quoted(stagingDir)}; exit 1; fi`;
  const swapped = await box.exec(swapCmd, { timeoutMs: 30_000, actor: ACTOR });
  if (swapped.exit_code !== 0) {
    return { ok: false, why: `Could not replace ${slug}: ${swapped.stderr.trim() || `exit ${swapped.exit_code}`}` };
  }
  return { ok: true };
}

function maskFiles(files: SkillFiles, library: Pick<OrgSkills, "redactDisplay">): SkillFiles {
  return Object.fromEntries(Object.entries(files).map(([path, text]) => [path, library.redactDisplay(text)]));
}

/** First-time installation of a shared organisation skill into a sandbox's writable `skills/<slug>/`. */
export async function installOrgSkillToBox(
  box: InstallSkillBox,
  skillsDir: string,
  skill: Pick<OrgSkill, "slug" | "version" | "digest">,
  files: SkillFiles,
  options: { now?: () => Date } = {},
): Promise<InstallOrgSkillResult> {
  if (!SAFE_SLUG.test(skill.slug)) return { ok: false, code: "invalid", why: `Invalid skill slug "${skill.slug}".` };
  const targetDir = `${skillsDir}/${skill.slug}`;
  const current = await readLocalSkillFiles(box, targetDir);
  if ("error" in current) return { ok: false, code: "invalid", why: `Could not inspect existing local skill: ${current.error}` };
  if (current.exists) {
    const localDigest = digestOf(current.files);
    const hasUpstream = current.upstream !== undefined && current.upstream.slug === skill.slug;
    const localModified = hasUpstream ? localDigest !== current.upstream!.digest : true;
    if (hasUpstream && current.upstream!.version === skill.version && localDigest === skill.digest) {
      return { ok: false, code: "unchanged", why: `${skill.slug} v${skill.version} is already installed in this sandbox.` };
    }
    return { ok: false, code: "conflict", why: `A local skill named "${skill.slug}" already exists in this sandbox.`, localModified, hasUpstream };
  }
  const upstream: OrgSkillUpstream = {
    slug: skill.slug,
    version: skill.version,
    digest: skill.digest,
    installedAt: (options.now?.() ?? new Date()).toISOString(),
  };
  const swapped = await stageAndSwapSkillDir(box, skillsDir, skill.slug, { mode: "install", files, dotfiles: {}, upstream });
  if (!swapped.ok) {
    if (swapped.conflict) return { ok: false, code: "conflict", why: swapped.why, localModified: true, hasUpstream: false };
    return { ok: false, code: "invalid", why: swapped.why };
  }
  return { ok: true, upstream, path: targetDir };
}

/** Returns the 3-way inspection bundle (base, local, latest) with redacted display diffs and revisions. */
export async function inspectOrgSkillUpgrade(
  box: Pick<InstallSkillBox, "listDir" | "readFile">,
  skillsDir: string,
  slug: string,
  library: Pick<OrgSkills, "get" | "getSafe" | "filesOf" | "filesAt" | "safeDiff" | "redactDisplay">,
): Promise<{ ok: true; data: InspectedSkillUpgrade } | { ok: false; code: "unknown" | "invalid" | "missing_local"; why: string }> {
  if (!SAFE_SLUG.test(slug)) return { ok: false, code: "invalid", why: `Invalid skill slug "${slug}".` };
  const standing = library.get(slug);
  const safeStanding = library.getSafe(slug);
  const orgFiles = standing !== undefined ? library.filesOf(standing) : undefined;
  if (standing === undefined || safeStanding === undefined || orgFiles === undefined) {
    return { ok: false, code: "unknown", why: `The organisation has no standing skill "${slug}".` };
  }
  const localPath = `${skillsDir}/${slug}`;
  const local = await readLocalSkillFiles(box, localPath);
  if ("error" in local) return { ok: false, code: "invalid", why: `Could not read local skill: ${local.error}` };
  if (!local.exists) return { ok: false, code: "missing_local", why: `Skill "${slug}" is not installed in this sandbox.` };

  const localDigest = digestOf(local.files);
  const evalState = evaluateOrgUpstream(local.files, local.upstream, standing, local.specialEntries.length > 0);
  const baseFiles = local.upstream !== undefined ? library.filesAt(local.upstream.slug, local.upstream.version) : undefined;
  const allRevisions = allRevisionsOf(local);

  return {
    ok: true,
    data: {
      slug,
      localPath,
      orgVersion: safeStanding.version,
      orgUpdatedAt: safeStanding.at,
      ...(safeStanding.note !== undefined ? { orgNote: safeStanding.note } : {}),
      ...(evalState !== undefined ? { installedVersion: evalState.installedVersion } : {}),
      localModified: evalState?.localModified ?? true,
      localDigest,
      status: evalState?.status ?? "update_available",
      ...(baseFiles !== undefined ? { baseFiles: maskFiles(baseFiles, library) } : {}),
      localFiles: maskFiles(local.files, library),
      orgFiles: maskFiles(orgFiles, library),
      ...(baseFiles !== undefined ? { upstreamDiff: library.safeDiff(baseFiles, orgFiles), localDiff: library.safeDiff(baseFiles, local.files) } : {}),
      directDiff: library.safeDiff(local.files, orgFiles),
      revisions: allRevisions.map(revisionMetaOf),
    },
  };
}

async function executeFastForward(
  box: InstallSkillBox,
  skillsDir: string,
  slug: string,
  standing: Pick<OrgSkill, "version" | "digest">,
  orgFiles: SkillFiles,
  current: { files: SkillFiles; dotfiles: SkillFiles; upstream: OrgSkillUpstream; revisions: LocalSkillRevision[] },
  localDigest: string,
  options: { actor: string; now?: () => Date },
): Promise<FastForwardSkillUpdateResult> {
  if (current.upstream.version === standing.version && localDigest === standing.digest) {
    return { ok: false, code: "unchanged", why: `${slug} is already up to date at v${standing.version}.` };
  }
  const targetDir = `${skillsDir}/${slug}`;
  const nowIso = (options.now?.() ?? new Date()).toISOString();
  const revId = `r${current.revisions.length + 1}-${localDigest.slice(0, 8)}`;
  const backup: LocalSkillRevision = {
    id: revId,
    at: nowIso,
    actor: options.actor,
    summary: `Updated to organisation v${standing.version}`,
    fromVersion: current.upstream.version,
    toVersion: standing.version,
    beforeUpstream: current.upstream,
    beforeDigest: localDigest,
    beforeFiles: current.files,
    beforeDotfiles: current.dotfiles,
  };
  const nextUpstream: OrgSkillUpstream = { slug, version: standing.version, digest: standing.digest, installedAt: nowIso };
  const swapped = await stageAndSwapSkillDir(box, skillsDir, slug, {
    mode: "replace",
    files: orgFiles,
    dotfiles: current.dotfiles,
    upstream: nextUpstream,
    revisionsDoc: { revisions: [...current.revisions, backup] },
  });
  if (!swapped.ok) return { ok: false, code: "invalid", why: swapped.why };
  return { ok: true, mode: "fast_forward", revisionId: revId, fromVersion: current.upstream.version, toVersion: standing.version, upstream: nextUpstream, path: targetDir };
}

/** Deterministic fast-forward from the web UI when the local copy has zero modifications or special entries. */
export async function fastForwardOrgSkillUpdate(
  box: InstallSkillBox,
  skillsDir: string,
  slug: string,
  library: Pick<OrgSkills, "get" | "filesOf">,
  options: { actor: string; now?: () => Date },
): Promise<FastForwardSkillUpdateResult> {
  if (!SAFE_SLUG.test(slug)) return { ok: false, code: "invalid", why: `Invalid skill slug "${slug}".` };
  const standing = library.get(slug);
  const orgFiles = standing !== undefined ? library.filesOf(standing) : undefined;
  if (standing === undefined || orgFiles === undefined) return { ok: false, code: "unknown", why: `The organisation has no standing skill "${slug}".` };
  if (standing.required) return { ok: false, code: "invalid", why: `${slug} is required by the organisation and is synced automatically.` };
  const targetDir = `${skillsDir}/${slug}`;
  const current = await readLocalSkillFiles(box, targetDir);
  if ("error" in current) return { ok: false, code: "invalid", why: `Could not inspect local skill: ${current.error}` };
  if (!current.exists) return { ok: false, code: "unknown", why: `Local skill "${slug}" is not installed in this sandbox.` };

  const localDigest = digestOf(current.files);
  const hasUpstream = current.upstream !== undefined && current.upstream.slug === slug;
  if (current.specialEntries.length > 0) {
    return {
      ok: false,
      code: "modified",
      why: `Local skill "${slug}" contains links or non-regular entries (${current.specialEntries.join(", ")}); let the agent update it in place so they are preserved.`,
      localDigest,
    };
  }
  const localModified = hasUpstream ? localDigest !== current.upstream!.digest : true;
  if (!hasUpstream || localModified) {
    return { ok: false, code: "modified", why: `Local skill "${slug}" has custom modifications; let the agent inspect and merge changes.`, localDigest };
  }
  return executeFastForward(box, skillsDir, slug, standing, orgFiles, { ...current, upstream: current.upstream! }, localDigest, options);
}

/**
 * Starts a version-pinned update after `inspect`:
 *   - Requires both `expectedLocalDigest` and `expectedOrgVersion` (refuses `stale` on mismatch).
 *   - If unmodified locally (and free of symlinks/special entries), fast-forwards using the already-verified
 *     version and files without re-reading the library.
 *   - Otherwise saves a restorable pre-update backup snapshot so the agent can edit only the changed files
 *     in place with `edit_file` / `write_file` and finalize via `finishOrgSkillUpdate`.
 */
export async function beginOrgSkillUpdate(
  box: InstallSkillBox,
  skillsDir: string,
  slug: string,
  library: Pick<OrgSkills, "get" | "filesOf">,
  options: { expectedLocalDigest: string; expectedOrgVersion: number; actor: string; now?: () => Date },
): Promise<BeginSkillUpdateResult> {
  if (!SAFE_SLUG.test(slug)) return { ok: false, code: "invalid", why: `Invalid skill slug "${slug}".` };
  if (!options.expectedLocalDigest.trim()) return { ok: false, code: "invalid", why: `Missing required "expectedLocalDigest" from inspect.` };
  if (!Number.isInteger(options.expectedOrgVersion) || options.expectedOrgVersion < 1) {
    return { ok: false, code: "invalid", why: `Missing required positive integer "expectedOrgVersion" from inspect.` };
  }
  const standing = library.get(slug);
  const orgFiles = standing !== undefined ? library.filesOf(standing) : undefined;
  if (standing === undefined || orgFiles === undefined) return { ok: false, code: "unknown", why: `The organisation has no standing skill "${slug}".` };
  if (standing.required) return { ok: false, code: "invalid", why: `${slug} is required by the organisation and is synced automatically.` };
  if (standing.version !== options.expectedOrgVersion) {
    return {
      ok: false,
      code: "stale",
      why: `Organisation skill "${slug}" is now at v${standing.version} (expected v${options.expectedOrgVersion}). Re-run inspect first.`,
      orgVersion: standing.version,
    };
  }
  const targetDir = `${skillsDir}/${slug}`;
  const current = await readLocalSkillFiles(box, targetDir);
  if ("error" in current) return { ok: false, code: "invalid", why: `Could not inspect local skill: ${current.error}` };
  if (!current.exists) return { ok: false, code: "unknown", why: `Local skill "${slug}" is not installed in this sandbox.` };

  const localDigest = digestOf(current.files);
  if (localDigest !== options.expectedLocalDigest) {
    return { ok: false, code: "stale", why: `Local skill "${slug}" changed since inspect. Re-run inspect first.`, localDigest };
  }

  const hasUpstream = current.upstream !== undefined && current.upstream.slug === slug;
  const localModified = hasUpstream ? localDigest !== current.upstream!.digest || current.specialEntries.length > 0 : true;
  if (hasUpstream && !localModified) {
    const ff = await executeFastForward(box, skillsDir, slug, standing, orgFiles, { ...current, upstream: current.upstream! }, localDigest, {
      actor: options.actor,
      ...(options.now !== undefined ? { now: options.now } : {}),
    });
    if (!ff.ok) return { ok: false, code: ff.code === "modified" ? "stale" : ff.code, why: ff.why, ...(ff.localDigest !== undefined ? { localDigest: ff.localDigest } : {}) };
    return ff;
  }

  const nowIso = (options.now?.() ?? new Date()).toISOString();
  const priorRevisions = current.pending !== undefined && current.pending.revision.beforeDigest !== localDigest
    ? [...current.revisions, current.pending.revision].slice(-MAX_REVISIONS)
    : current.revisions;
  const revId = `r${priorRevisions.length + 1}-${localDigest.slice(0, 8)}`;
  const backup: LocalSkillRevision = {
    id: revId,
    at: nowIso,
    actor: options.actor,
    summary: `Pre-update backup before merging organisation v${standing.version}`,
    ...(current.upstream?.version !== undefined ? { fromVersion: current.upstream.version } : {}),
    toVersion: standing.version,
    ...(current.upstream !== undefined ? { beforeUpstream: current.upstream } : {}),
    beforeDigest: localDigest,
    beforeFiles: current.files,
    beforeDotfiles: current.dotfiles,
  };
  const err = await saveRevisionsDoc(box, skillsDir, slug, {
    revisions: priorRevisions,
    pending: { revision: backup, targetVersion: standing.version, targetDigest: standing.digest },
  });
  if (err !== undefined) return { ok: false, code: "invalid", why: err };
  return {
    ok: true,
    mode: "edit_in_place",
    revisionId: revId,
    ...(current.upstream?.version !== undefined ? { fromVersion: current.upstream.version } : {}),
    expectedOrgVersion: standing.version,
    path: targetDir,
  };
}

/**
 * Finalizes an in-place agent merge started by `beginOrgSkillUpdate`:
 *   - Verifies `standing.version === expectedOrgVersion` (never marks v3 synced when v2 was merged!).
 *   - Optionally deletes upstream-removed relative file paths (`removeFiles`), leaving untouched files in place.
 *   - Validates the resulting skill directory (`SKILL.md`, frontmatter, control surfaces).
 *   - Commits the backup revision and atomically updates `.org-upstream.json` to `expectedOrgVersion`.
 */
export async function finishOrgSkillUpdate(
  box: InstallSkillBox,
  skillsDir: string,
  slug: string,
  library: Pick<OrgSkills, "get">,
  options: { expectedOrgVersion: number; removeFiles?: readonly string[]; summary?: string; actor: string; now?: () => Date },
): Promise<FinishSkillUpdateResult> {
  if (!SAFE_SLUG.test(slug)) return { ok: false, code: "invalid", why: `Invalid skill slug "${slug}".` };
  if (!Number.isInteger(options.expectedOrgVersion) || options.expectedOrgVersion < 1) {
    return { ok: false, code: "invalid", why: `Missing required positive integer "expectedOrgVersion".` };
  }
  if (typeof box.writeFile !== "function" || typeof box.exec !== "function") {
    return { ok: false, code: "invalid", why: "This sandbox does not support writing local skills." };
  }
  const standing = library.get(slug);
  if (standing === undefined) return { ok: false, code: "unknown", why: `The organisation has no standing skill "${slug}".` };
  if (standing.required) return { ok: false, code: "invalid", why: `${slug} is required by the organisation and is synced automatically.` };

  const targetDir = `${skillsDir}/${slug}`;
  const current = await readLocalSkillFiles(box, targetDir);
  if ("error" in current) return { ok: false, code: "invalid", why: `Could not inspect local skill: ${current.error}` };
  if (!current.exists) return { ok: false, code: "unknown", why: `Local skill "${slug}" is not installed in this sandbox.` };
  if (current.pending === undefined) {
    return { ok: false, code: "invalid", why: `No active update checkpoint for "${slug}". Run begin_update after inspect before finishing.` };
  }
  if (current.pending.targetVersion !== options.expectedOrgVersion) {
    return {
      ok: false,
      code: "stale",
      why: `Update checkpoint was started for v${current.pending.targetVersion}, not v${options.expectedOrgVersion}. Re-run inspect and begin_update.`,
      orgVersion: standing.version,
    };
  }
  if (standing.version !== options.expectedOrgVersion || standing.digest !== current.pending.targetDigest) {
    return {
      ok: false,
      code: "stale",
      why: `Organisation skill "${slug}" moved to v${standing.version} while you were merging v${options.expectedOrgVersion}. Re-run inspect and begin_update for v${standing.version}.`,
      orgVersion: standing.version,
    };
  }

  const removals = [...new Set((options.removeFiles ?? []).map(p => p.trim()).filter(p => p !== ""))];
  for (const rel of removals) {
    if (rel === SKILL_FILENAME || !SAFE_PATH.test(rel) || rel.split("/").some(part => part === "." || part === ".." || part.startsWith("."))) {
      return { ok: false, code: "invalid", why: `"${rel}" cannot be removed as a relative skill file.` };
    }
  }
  const afterFiles: Record<string, string> = { ...current.files };
  for (const rel of removals) delete afterFiles[rel];
  const problem = validateLocalSkillFiles(slug, afterFiles);
  if (problem !== undefined) return { ok: false, code: "invalid", why: problem };

  const nowIso = (options.now?.() ?? new Date()).toISOString();
  const committed: LocalSkillRevision = {
    ...current.pending.revision,
    at: nowIso,
    actor: options.actor,
    summary: (options.summary?.trim() || `Merged organisation v${standing.version}`).slice(0, 300),
  };
  const nextUpstream: OrgSkillUpstream = { slug, version: standing.version, digest: standing.digest, installedAt: nowIso };
  if (removals.length > 0) {
    const rmCmd = removals.map(rel => `rm -f ${quoted(`${targetDir}/${rel}`)}`).join(" && ");
    const rmRes = await box.exec(rmCmd, { timeoutMs: 15_000, actor: ACTOR });
    if (rmRes.exit_code !== 0) return { ok: false, code: "invalid", why: `Could not remove obsolete files: ${rmRes.stderr.trim() || `exit ${rmRes.exit_code}`}` };
  }
  const upErr = await putAtomicFile(box, `${targetDir}/${ORG_UPSTREAM_FILE}`, `${JSON.stringify(nextUpstream, null, 2)}\n`);
  if (upErr !== undefined) return { ok: false, code: "invalid", why: upErr };
  const revErr = await saveRevisionsDoc(box, skillsDir, slug, { revisions: [...current.revisions, committed] });
  if (revErr !== undefined) return { ok: false, code: "invalid", why: revErr };

  return {
    ok: true,
    mode: "merged",
    revisionId: committed.id,
    ...(committed.fromVersion !== undefined ? { fromVersion: committed.fromVersion } : {}),
    toVersion: standing.version,
    upstream: nextUpstream,
    path: targetDir,
  };
}

/**
 * Restores a local skill to a verified pre-update revision snapshot (files, user dotfiles, and
 * previous upstream version). Refuses corrupted backups whose files do not match `beforeDigest`.
 */
export async function revertLocalSkill(
  box: InstallSkillBox,
  skillsDir: string,
  slug: string,
  options: { revisionId?: string; actor: string; now?: () => Date },
): Promise<RevertSkillResult> {
  if (!SAFE_SLUG.test(slug)) return { ok: false, code: "invalid", why: `Invalid skill slug "${slug}".` };
  const targetDir = `${skillsDir}/${slug}`;
  const current = await readLocalSkillFiles(box, targetDir);
  if ("error" in current) return { ok: false, code: "invalid", why: `Could not inspect local skill: ${current.error}` };
  const pool = current.exists ? allRevisionsOf(current) : [];
  if (!current.exists || pool.length === 0) {
    return { ok: false, code: "unknown", why: `No saved revision is available to undo for "${slug}".` };
  }
  if (current.specialEntries.length > 0) {
    return {
      ok: false,
      code: "invalid",
      why: `Local skill "${slug}" contains links or non-regular entries (${current.specialEntries.join(", ")}) that whole-directory undo cannot preserve.`,
    };
  }
  const target = options.revisionId !== undefined && options.revisionId.trim() !== ""
    ? pool.find(r => r.id === options.revisionId)
    : pool[pool.length - 1];
  if (target === undefined) {
    return { ok: false, code: "unknown", why: `Revision "${options.revisionId}" was not found for "${slug}".` };
  }
  if (digestOf(target.beforeFiles) !== target.beforeDigest) {
    return { ok: false, code: "invalid", why: `Saved backup "${target.id}" failed integrity verification and was not restored.` };
  }
  const problem = validateLocalSkillFiles(slug, target.beforeFiles);
  if (problem !== undefined) {
    return { ok: false, code: "invalid", why: `Saved backup "${target.id}" is not a valid skill: ${problem}` };
  }

  const nowIso = (options.now?.() ?? new Date()).toISOString();
  const currentDigest = digestOf(current.files);
  const undoId = `r${pool.length + 1}-${currentDigest.slice(0, 8)}`;
  const preRevert: LocalSkillRevision = {
    id: undoId,
    at: nowIso,
    actor: options.actor,
    summary: `Reverted ${target.id}`,
    ...(current.upstream?.version !== undefined ? { fromVersion: current.upstream.version } : {}),
    ...(target.beforeUpstream?.version !== undefined ? { toVersion: target.beforeUpstream.version } : {}),
    ...(current.upstream !== undefined ? { beforeUpstream: current.upstream } : {}),
    beforeDigest: currentDigest,
    beforeFiles: current.files,
    beforeDotfiles: current.dotfiles,
  };
  const swapped = await stageAndSwapSkillDir(box, skillsDir, slug, {
    mode: "replace",
    files: target.beforeFiles,
    dotfiles: target.beforeDotfiles ?? current.dotfiles,
    upstream: target.beforeUpstream,
    revisionsDoc: { revisions: [...current.revisions, preRevert] },
  });
  if (!swapped.ok) return { ok: false, code: "invalid", why: swapped.why };
  return {
    ok: true,
    restoredRevisionId: target.id,
    undoRevisionId: undoId,
    ...(target.beforeUpstream?.version !== undefined ? { restoredVersion: target.beforeUpstream.version } : {}),
    path: targetDir,
  };
}
