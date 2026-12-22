/**
 * On-demand local installation, 3-way upstream inspection, host-backed revisions,
 * optimistic concurrency, and one-click undo for shared organisation skills (INV-3410).
 *
 * Only `required: true` organisation skills are projected read-only into `.lumenbox/org-skills/`.
 * Ordinary shared organisation skills are installed on demand into a sandbox's writable
 * `skills/<slug>/` directory alongside two hidden dotfiles (ignored by `loadSkills` and
 * `readBoxSkill`):
 *   - `.org-upstream.json`: `{ slug, version, digest, installedAt }`
 *   - `.org-revisions.json`: bounded history of pre-update snapshots for one-click undo
 *
 * Responsibilities:
 *   - Host: supplies all 3 versions (installed base, current local, latest org), checks
 *     optimistic concurrency (`expectedLocalDigest`), validates written files, saves a
 *     restorable backup before every update, updates `.org-upstream.json` atomically, and
 *     provides fast-forward updates (when unmodified) plus one-click revert.
 *   - Agent: inspects 3-way diffs when local customizations exist, preserves custom edits
 *     while merging upstream improvements, asks the user only on genuine business conflicts,
 *     and commits through `applyOrgSkillUpdate` so no manual "mark synced" step is ever needed.
 */

import type { ExecResult } from "../protocol/index.ts";
import { namesControlSurface } from "./control-surfaces.ts";
import type { SkillFilesDiff } from "./org-skill-diff.ts";
import { digestOf, type OrgSkill, type OrgSkills, type SkillFiles } from "./org-skills.ts";
import { IMPORT_MAX_FILE_BYTES, IMPORT_MAX_FILES, IMPORT_MAX_TOTAL_BYTES } from "./skill-import.ts";
import { parseSkillFile, SKILL_FILENAME, skillFrom } from "./skills.ts";

export const ORG_UPSTREAM_FILE = ".org-upstream.json";
export const ORG_REVISIONS_FILE = ".org-revisions.json";
const MAX_REVISIONS = 10;
const SAFE_SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SAFE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const ACTOR = "host:org-skill-install";

const quoted = (path: string): string => `'${path.replace(/'/g, "'\\''")}'`;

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

export type ApplySkillUpdateResult =
  | {
      ok: true;
      mode: "fast_forward" | "merged";
      revisionId: string;
      fromVersion?: number;
      toVersion: number;
      upstream: OrgSkillUpstream;
      path: string;
    }
  | { ok: false; code: "invalid" | "unknown" | "unchanged" | "modified" | "stale"; why: string; localDigest?: string };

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

/** Parses `.org-upstream.json` strictly; returns undefined on missing or malformed content. */
export function parseOrgUpstream(raw: string | undefined): OrgSkillUpstream | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return undefined; }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.slug !== "string" || !SAFE_SLUG.test(obj.slug)) return undefined;
  if (typeof obj.version !== "number" || !Number.isInteger(obj.version) || obj.version < 1) return undefined;
  if (typeof obj.digest !== "string" || obj.digest.trim() === "") return undefined;
  const installedAt = typeof obj.installedAt === "string" ? obj.installedAt : "";
  return { slug: obj.slug, version: obj.version, digest: obj.digest, installedAt };
}

/** Parses `.org-revisions.json` strictly; returns empty array on missing or corrupt content. */
export function parseLocalRevisions(raw: string | undefined): LocalSkillRevision[] {
  if (raw === undefined || raw.trim() === "") return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  const arr = Array.isArray(parsed) ? parsed : (parsed as { revisions?: unknown } | null)?.revisions;
  if (!Array.isArray(arr)) return [];
  const out: LocalSkillRevision[] = [];
  for (const item of arr) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || typeof rec.at !== "string" || typeof rec.actor !== "string") continue;
    if (typeof rec.beforeDigest !== "string" || typeof rec.beforeFiles !== "object" || rec.beforeFiles === null) continue;
    const files: Record<string, string> = {};
    let ok = true;
    for (const [k, v] of Object.entries(rec.beforeFiles as Record<string, unknown>)) {
      if (typeof v !== "string") { ok = false; break; }
      files[k] = v;
    }
    if (!ok) continue;
    const beforeUpstream = rec.beforeUpstream !== undefined ? parseOrgUpstream(JSON.stringify(rec.beforeUpstream)) : undefined;
    out.push({
      id: rec.id,
      at: rec.at,
      actor: rec.actor,
      summary: typeof rec.summary === "string" ? rec.summary : "",
      ...(typeof rec.fromVersion === "number" ? { fromVersion: rec.fromVersion } : {}),
      ...(typeof rec.toVersion === "number" ? { toVersion: rec.toVersion } : {}),
      ...(beforeUpstream !== undefined ? { beforeUpstream } : {}),
      beforeDigest: rec.beforeDigest,
      beforeFiles: files,
    });
  }
  return out.slice(-MAX_REVISIONS);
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

/** Reads a local writable skill folder's non-hidden files, `.org-upstream.json`, and `.org-revisions.json`. */
export async function readLocalSkillFiles(
  box: Pick<InstallSkillBox, "listDir" | "readFile">,
  dir: string,
): Promise<
  | { exists: true; files: SkillFiles; upstream?: OrgSkillUpstream; revisions: LocalSkillRevision[] }
  | { exists: false; files: SkillFiles; revisions: LocalSkillRevision[] }
  | { error: string }
> {
  let rootEntries: { name: string; type: string }[];
  try {
    rootEntries = (await box.listDir(dir)).entries;
  } catch {
    return { exists: false, files: {}, revisions: [] };
  }
  const files: Record<string, string> = {};
  const walk = async (at: string, prefix: string, entries?: { name: string; type: string }[]): Promise<string | undefined> => {
    const list = entries ?? (await box.listDir(at)).entries;
    for (const entry of list) {
      if (entry.name.startsWith(".")) continue;
      if (entry.type === "directory") {
        const problem = await walk(`${at}/${entry.name}`, `${prefix}${entry.name}/`);
        if (problem !== undefined) return problem;
      } else if (entry.type === "file") {
        if (Object.keys(files).length >= IMPORT_MAX_FILES) return `it has more than ${IMPORT_MAX_FILES} files`;
        const read = await box.readFile(`${at}/${entry.name}`);
        if (read.truncated === true) return `${prefix}${entry.name} is too long to read whole`;
        files[`${prefix}${entry.name}`] = read.content;
      }
    }
    return undefined;
  };
  try {
    const problem = await walk(dir, "", rootEntries);
    if (problem !== undefined) return { error: problem };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  let upstream: OrgSkillUpstream | undefined;
  if (rootEntries.some(entry => entry.type === "file" && entry.name === ORG_UPSTREAM_FILE)) {
    const raw = await box.readFile(`${dir}/${ORG_UPSTREAM_FILE}`).then(r => r.content, () => undefined);
    upstream = parseOrgUpstream(raw);
  }
  let revisions: LocalSkillRevision[] = [];
  if (rootEntries.some(entry => entry.type === "file" && entry.name === ORG_REVISIONS_FILE)) {
    const raw = await box.readFile(`${dir}/${ORG_REVISIONS_FILE}`).then(r => r.content, () => undefined);
    revisions = parseLocalRevisions(raw);
  }
  return { exists: true, files, ...(upstream !== undefined ? { upstream } : {}), revisions };
}

/** Compares a locally installed skill's current files and recorded baseline against the standing org skill. */
export function evaluateOrgUpstream(
  localFiles: SkillFiles,
  upstream: OrgSkillUpstream | undefined,
  orgSkill: Pick<OrgSkill, "slug" | "version" | "digest" | "required"> | undefined,
): OrgSkillUpstreamEval | undefined {
  if (upstream === undefined) return undefined;
  const localDigest = digestOf(localFiles);
  const localModified = localDigest !== upstream.digest;
  if (orgSkill === undefined) {
    return { status: "withdrawn", installedVersion: upstream.version, localModified, localDigest };
  }
  if (orgSkill.version > upstream.version && orgSkill.digest !== localDigest) {
    return {
      status: localModified ? "update_available" : "update_ready",
      installedVersion: upstream.version,
      localModified,
      localDigest,
    };
  }
  return {
    status: localModified ? "evolved" : "current",
    installedVersion: upstream.version,
    localModified,
    localDigest,
  };
}

/** Validates local writable skill files (permits local schedules/scopes, blocks traversal/control-surfaces/invalid SKILL.md). */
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
  if ("problem" in read) return read.problem;
  return undefined;
}

/** Replaces a local skill directory cleanly and writes its files plus hidden upstream & revision metadata. */
async function writeSkillDir(
  box: InstallSkillBox,
  targetDir: string,
  files: SkillFiles,
  upstream: OrgSkillUpstream | undefined,
  revisions: readonly LocalSkillRevision[],
  clearFirst: boolean,
): Promise<string | undefined> {
  if (typeof box.writeFile !== "function") return "This sandbox does not support writing local skills.";
  if (clearFirst && typeof box.exec === "function") {
    const cleaned = await box.exec(`rm -rf ${quoted(targetDir)}`, { timeoutMs: 30_000, actor: ACTOR });
    if (cleaned.exit_code !== 0) return `Could not clear previous files: ${cleaned.stderr.trim() || `exit ${cleaned.exit_code}`}`;
  }
  for (const [relPath, content] of Object.entries(files)) {
    await box.writeFile(`${targetDir}/${relPath}`, content);
  }
  if (upstream !== undefined) {
    await box.writeFile(`${targetDir}/${ORG_UPSTREAM_FILE}`, `${JSON.stringify(upstream, null, 2)}\n`);
  }
  if (revisions.length > 0) {
    await box.writeFile(`${targetDir}/${ORG_REVISIONS_FILE}`, `${JSON.stringify({ revisions: revisions.slice(-MAX_REVISIONS) }, null, 2)}\n`);
  }
  return undefined;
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
  if (typeof box.writeFile !== "function") return { ok: false, code: "invalid", why: "This sandbox does not support writing local skills." };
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
    return {
      ok: false,
      code: "conflict",
      why: `A local skill named "${skill.slug}" already exists in this sandbox.`,
      localModified,
      hasUpstream,
    };
  }
  const upstream: OrgSkillUpstream = {
    slug: skill.slug,
    version: skill.version,
    digest: skill.digest,
    installedAt: (options.now?.() ?? new Date()).toISOString(),
  };
  const err = await writeSkillDir(box, targetDir, files, upstream, [], false);
  if (err !== undefined) return { ok: false, code: "invalid", why: err };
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
  const evalState = evaluateOrgUpstream(local.files, local.upstream, standing);
  const baseFiles = local.upstream !== undefined ? library.filesAt(local.upstream.slug, local.upstream.version) : undefined;
  const maskedOrgFiles = maskFiles(orgFiles, library);
  const maskedBaseFiles = baseFiles !== undefined ? maskFiles(baseFiles, library) : undefined;
  const maskedLocalFiles = maskFiles(local.files, library);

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
      ...(maskedBaseFiles !== undefined ? { baseFiles: maskedBaseFiles } : {}),
      localFiles: maskedLocalFiles,
      orgFiles: maskedOrgFiles,
      ...(baseFiles !== undefined ? { upstreamDiff: library.safeDiff(baseFiles, orgFiles), localDiff: library.safeDiff(baseFiles, local.files) } : {}),
      directDiff: library.safeDiff(local.files, orgFiles),
      revisions: local.revisions.map(revisionMetaOf),
    },
  };
}

/**
 * Applies an update to a local skill with automatic backup snapshot, optimistic concurrency check,
 * and atomic `.org-upstream.json` update:
 *   - Omit `files`: deterministic fast-forward ONLY when local copy has no custom edits.
 *   - Supply `files`: commits the Agent's semantically merged files (validating `expectedLocalDigest`).
 */
export async function applyOrgSkillUpdate(
  box: InstallSkillBox,
  skillsDir: string,
  slug: string,
  library: Pick<OrgSkills, "get" | "filesOf">,
  options: { files?: SkillFiles; expectedLocalDigest?: string; actor: string; summary?: string; now?: () => Date },
): Promise<ApplySkillUpdateResult> {
  if (!SAFE_SLUG.test(slug)) return { ok: false, code: "invalid", why: `Invalid skill slug "${slug}".` };
  const standing = library.get(slug);
  const orgFiles = standing !== undefined ? library.filesOf(standing) : undefined;
  if (standing === undefined || orgFiles === undefined) {
    return { ok: false, code: "unknown", why: `The organisation has no standing skill "${slug}".` };
  }
  if (standing.required) {
    return { ok: false, code: "invalid", why: `${slug} is required by the organisation and is synced automatically.` };
  }
  const targetDir = `${skillsDir}/${slug}`;
  const current = await readLocalSkillFiles(box, targetDir);
  if ("error" in current) return { ok: false, code: "invalid", why: `Could not inspect local skill: ${current.error}` };
  if (!current.exists) return { ok: false, code: "unknown", why: `Local skill "${slug}" is not installed in this sandbox.` };

  const localDigest = digestOf(current.files);
  if (options.expectedLocalDigest !== undefined && options.expectedLocalDigest !== localDigest) {
    return {
      ok: false,
      code: "stale",
      why: `Local skill "${slug}" changed since you inspected it. Re-inspect before applying the update.`,
      localDigest,
    };
  }

  const hasUpstream = current.upstream !== undefined && current.upstream.slug === slug;
  const localModified = hasUpstream ? localDigest !== current.upstream!.digest : true;
  const isFastForward = options.files === undefined;
  if (isFastForward) {
    if (!hasUpstream || localModified) {
      return {
        ok: false,
        code: "modified",
        why: `Local skill "${slug}" has custom modifications; let the agent inspect and merge changes instead of overwriting.`,
        localDigest,
      };
    }
    if (current.upstream!.version === standing.version && localDigest === standing.digest) {
      return { ok: false, code: "unchanged", why: `${slug} is already up to date at v${standing.version}.` };
    }
  } else {
    const problem = validateLocalSkillFiles(slug, options.files!);
    if (problem !== undefined) return { ok: false, code: "invalid", why: problem };
  }

  const nowIso = (options.now?.() ?? new Date()).toISOString();
  const nextFiles = options.files ?? orgFiles;
  const revId = `r${current.revisions.length + 1}-${localDigest.slice(0, 8)}`;
  const backup: LocalSkillRevision = {
    id: revId,
    at: nowIso,
    actor: options.actor,
    summary: (options.summary?.trim() || (isFastForward ? `Updated to organisation v${standing.version}` : `Merged organisation v${standing.version}`)).slice(0, 300),
    ...(current.upstream?.version !== undefined ? { fromVersion: current.upstream.version } : {}),
    toVersion: standing.version,
    ...(current.upstream !== undefined ? { beforeUpstream: current.upstream } : {}),
    beforeDigest: localDigest,
    beforeFiles: current.files,
  };
  const nextUpstream: OrgSkillUpstream = {
    slug,
    version: standing.version,
    digest: standing.digest,
    installedAt: nowIso,
  };
  const nextRevisions = [...current.revisions, backup].slice(-MAX_REVISIONS);
  const err = await writeSkillDir(box, targetDir, nextFiles, nextUpstream, nextRevisions, true);
  if (err !== undefined) return { ok: false, code: "invalid", why: err };
  return {
    ok: true,
    mode: isFastForward ? "fast_forward" : "merged",
    revisionId: revId,
    ...(current.upstream?.version !== undefined ? { fromVersion: current.upstream.version } : {}),
    toVersion: standing.version,
    upstream: nextUpstream,
    path: targetDir,
  };
}

/** Restores a local skill to a saved pre-update revision snapshot (files + previous upstream version). */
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
  if (!current.exists || current.revisions.length === 0) {
    return { ok: false, code: "unknown", why: `No saved revision is available to undo for "${slug}".` };
  }
  const target = options.revisionId !== undefined && options.revisionId.trim() !== ""
    ? current.revisions.find(r => r.id === options.revisionId)
    : current.revisions[current.revisions.length - 1];
  if (target === undefined) {
    return { ok: false, code: "unknown", why: `Revision "${options.revisionId}" was not found for "${slug}".` };
  }
  const nowIso = (options.now?.() ?? new Date()).toISOString();
  const currentDigest = digestOf(current.files);
  const undoId = `r${current.revisions.length + 1}-${currentDigest.slice(0, 8)}`;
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
  };
  const nextRevisions = [...current.revisions, preRevert].slice(-MAX_REVISIONS);
  const err = await writeSkillDir(box, targetDir, target.beforeFiles, target.beforeUpstream, nextRevisions, true);
  if (err !== undefined) return { ok: false, code: "invalid", why: err };
  return {
    ok: true,
    restoredRevisionId: target.id,
    undoRevisionId: undoId,
    ...(target.beforeUpstream?.version !== undefined ? { restoredVersion: target.beforeUpstream.version } : {}),
    path: targetDir,
  };
}
