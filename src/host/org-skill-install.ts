/**
 * On-demand local installation, upstream tracking, and safe upgrade of shared organisation
 * skills (INV-3410).
 *
 * Only `required: true` organisation skills are projected read-only into `.lumenbox/org-skills/`.
 * Ordinary shared organisation skills stay in the organisation catalog until a member installs
 * one into their own sandbox's writable `skills/<slug>/` directory, alongside a lightweight
 * `.org-upstream.json` marker recording `{ slug, version, digest, installedAt }`.
 *
 * Members and agents can then evolve the local copy freely without ever being overwritten by
 * organisation updates. When the organisation publishes a newer version, we compare the local
 * directory's current digest against the recorded baseline digest:
 *   - Unmodified local copy  -> `update_ready` (safe one-click fast-forward upgrade)
 *   - Evolved local copy     -> `update_available` (never silently overwritten; diff + agent merge
 *                               or explicit user-confirmed overwrite / mark_merged)
 */

import type { ExecResult } from "../protocol/index.ts";
import { digestOf, type OrgSkill, type SkillFiles } from "./org-skills.ts";
import { IMPORT_MAX_FILES } from "./skill-import.ts";

export const ORG_UPSTREAM_FILE = ".org-upstream.json";
const SAFE_SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ACTOR = "host:org-skill-install";

const quoted = (path: string): string => `'${path.replace(/'/g, "'\\''")}'`;

export interface OrgSkillUpstream {
  slug: string;
  version: number;
  digest: string;
  installedAt: string;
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

export type InstallMode = "install" | "upgrade" | "overwrite" | "mark_merged";

export type InstallOrgSkillResult =
  | { ok: true; upstream: OrgSkillUpstream; path: string }
  | { ok: false; code: "invalid" | "unchanged" | "conflict" | "modified"; why: string; localModified?: boolean; hasUpstream?: boolean };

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

/** Reads a local writable skill folder's non-hidden text files and optional `.org-upstream.json`. */
export async function readLocalSkillFiles(
  box: Pick<InstallSkillBox, "listDir" | "readFile">,
  dir: string,
): Promise<{ exists: true; files: SkillFiles; upstream?: OrgSkillUpstream } | { exists: false; files: SkillFiles } | { error: string }> {
  let rootEntries: { name: string; type: string }[];
  try {
    rootEntries = (await box.listDir(dir)).entries;
  } catch {
    return { exists: false, files: {} };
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
  return { exists: true, files, ...(upstream !== undefined ? { upstream } : {}) };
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

/**
 * Installs, fast-forward upgrades, explicitly overwrites, or marks merged a shared organisation
 * skill into a sandbox's writable `skills/<slug>/` directory.
 */
export async function installOrgSkillToBox(
  box: InstallSkillBox,
  skillsDir: string,
  skill: Pick<OrgSkill, "slug" | "version" | "digest">,
  files: SkillFiles,
  options: { mode?: InstallMode; now?: () => Date } = {},
): Promise<InstallOrgSkillResult> {
  if (!SAFE_SLUG.test(skill.slug)) {
    return { ok: false, code: "invalid", why: `Invalid skill slug "${skill.slug}".` };
  }
  if (typeof box.writeFile !== "function") {
    return { ok: false, code: "invalid", why: "This sandbox does not support writing local skills." };
  }
  const mode: InstallMode = options.mode ?? "install";
  const targetDir = `${skillsDir}/${skill.slug}`;
  const current = await readLocalSkillFiles(box, targetDir);
  if ("error" in current) {
    return { ok: false, code: "invalid", why: `Could not inspect existing local skill: ${current.error}` };
  }
  const upstream: OrgSkillUpstream = {
    slug: skill.slug,
    version: skill.version,
    digest: skill.digest,
    installedAt: (options.now?.() ?? new Date()).toISOString(),
  };

  if (mode === "mark_merged") {
    if (!current.exists) {
      return { ok: false, code: "invalid", why: `Local skill "${skill.slug}" does not exist in this sandbox.` };
    }
    await box.writeFile(`${targetDir}/${ORG_UPSTREAM_FILE}`, `${JSON.stringify(upstream, null, 2)}\n`);
    return { ok: true, upstream, path: targetDir };
  }

  if (current.exists) {
    const localDigest = digestOf(current.files);
    const hasUpstream = current.upstream !== undefined && current.upstream.slug === skill.slug;
    const localModified = hasUpstream ? localDigest !== current.upstream!.digest : true;
    if (mode === "install") {
      if (hasUpstream && current.upstream!.version === skill.version && localDigest === skill.digest) {
        return { ok: false, code: "unchanged", why: `${skill.slug} v${skill.version} is already installed in this sandbox.` };
      }
      return {
        ok: false,
        code: "conflict",
        why: `A local skill named "${skill.slug}" already exists in this sandbox. Review changes and upgrade, merge, or explicitly replace it instead of overwriting.`,
        localModified,
        hasUpstream,
      };
    }
    if (mode === "upgrade") {
      if (!hasUpstream || localModified) {
        return {
          ok: false,
          code: "modified",
          why: `Local skill "${skill.slug}" has custom modifications; refusing to overwrite silently. Compare changes and merge with your agent or explicitly replace.`,
          localModified: true,
          hasUpstream,
        };
      }
      if (current.upstream!.version === skill.version && localDigest === skill.digest) {
        return { ok: false, code: "unchanged", why: `${skill.slug} is already up to date at v${skill.version}.` };
      }
    }
    // Remove stale files from prior version when replacing an existing skill directory.
    if (typeof box.exec === "function") {
      const cleaned = await box.exec(`rm -rf ${quoted(targetDir)}`, { timeoutMs: 30_000, actor: ACTOR });
      if (cleaned.exit_code !== 0) {
        return { ok: false, code: "invalid", why: `Could not clear previous files for ${skill.slug}: ${cleaned.stderr.trim() || `exit ${cleaned.exit_code}`}` };
      }
    }
  }

  for (const [relPath, content] of Object.entries(files)) {
    await box.writeFile(`${targetDir}/${relPath}`, content);
  }
  await box.writeFile(`${targetDir}/${ORG_UPSTREAM_FILE}`, `${JSON.stringify(upstream, null, 2)}\n`);
  return { ok: true, upstream, path: targetDir };
}
