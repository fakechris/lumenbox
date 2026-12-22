/**
 * Agent-facing `OrgSkills` tool (INV-3410): lets an agent list shared organisation skills,
 * install one into its sandbox's writable `skills/` folder, inspect 3-way updates
 * (base / local / latest), upgrade via version-pinned `begin_update` -> in-place `edit_file` /
 * `write_file` -> `finish_update` (without regenerating unchanged files), and revert a recent
 * update directly from chat.
 *
 * Offered only on organisation installations (withheld in single-machine, isolated, guest,
 * and fork turns) so personal-mode prompts pay zero bytes.
 */

import type Anthropic from "@anthropic-ai/sdk";
import {
  beginOrgSkillUpdate,
  evaluateOrgUpstream,
  finishOrgSkillUpdate,
  inspectOrgSkillUpgrade,
  installOrgSkillToBox,
  type InstallSkillBox,
  readLocalSkillFiles,
  revertLocalSkill,
  revisionMetaOf,
} from "./org-skill-install.ts";
import type { OrgSkills } from "./org-skills.ts";

export const ORG_SKILLS_TOOL = "OrgSkills";

export function orgSkillsToolDefinition(): Anthropic.Tool {
  return {
    name: ORG_SKILLS_TOOL,
    description:
      "Inspect, install, update, and undo organisation shared skills in this sandbox's writable skills directory.\n" +
      "- `list`: show available organisation shared skills, installed versions, which have newer versions, and recent undoable revision IDs.\n" +
      "- `install`: install a non-required organisation shared skill into this sandbox's writable skills folder.\n" +
      "- `inspect`: read 3-way upgrade context (`localPath`, `localDigest`, `orgVersion`, `localModified`, `upstreamDiff`, `localDiff`, and changed/removed org files).\n" +
      "- `begin_update`: pass `expectedLocalDigest` and `expectedOrgVersion` from `inspect`. If `localModified` is false, " +
      "fast-forwards atomically in one step; if `localModified` is true, records a restorable backup checkpoint so you can " +
      "edit only the changed files under `localPath` in place with `edit_file` / `write_file` (leaving unchanged files untouched).\n" +
      "- `finish_update`: after editing changed files in place, pass `expectedOrgVersion` (plus optional `removeFiles` and " +
      "`summary`) to validate the skill and record the new upstream version. Ask via AskUser only on genuine business conflicts.\n" +
      "- `revert`: restore the skill to a verified pre-update backup snapshot.",
    input_schema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "install", "inspect", "begin_update", "finish_update", "revert"],
          description: "Operation to perform.",
        },
        slug: {
          type: "string",
          description: "Skill directory slug (required for install, inspect, begin_update, finish_update, revert).",
        },
        expectedLocalDigest: {
          type: "string",
          description: "Required for begin_update: localDigest returned by inspect.",
        },
        expectedOrgVersion: {
          type: "integer",
          description: "Required for begin_update and finish_update: orgVersion returned by inspect.",
        },
        removeFiles: {
          type: "array",
          items: { type: "string" },
          description: "Optional relative file paths removed upstream to delete during finish_update.",
        },
        summary: {
          type: "string",
          description: "Short summary for finish_update of what changed and what customizations were preserved.",
        },
        revisionId: {
          type: "string",
          description: "Optional revision ID for revert (defaults to the latest backup).",
        },
      },
      required: ["action"],
    },
  };
}

export interface OrgSkillsToolContext {
  library: OrgSkills | undefined;
  box: InstallSkillBox | undefined;
  skillsDir: string;
  agentId: string;
  agentName: string;
  isGuest: boolean;
  refreshSkills?: () => Promise<unknown>;
  noteWrite?: (path: string) => void;
}

export async function runOrgSkillsTool(
  input: Record<string, unknown>,
  ctx: OrgSkillsToolContext,
): Promise<{ text: string; isError?: boolean }> {
  if (ctx.isGuest || ctx.library === undefined || ctx.library.mode() === "single-machine") {
    return { text: "Organisation shared skills are unavailable in this context.", isError: true };
  }
  if (ctx.box === undefined) {
    return { text: "The sandbox is not connected; cannot access local skills.", isError: true };
  }
  const action = typeof input.action === "string" ? input.action : "";
  const slug = typeof input.slug === "string" ? input.slug.trim() : "";
  const actor = `agent:${ctx.agentName}`;

  if (action === "list") {
    const shared = ctx.library.listSafe().filter(s => !s.required);
    const localEntries = await ctx.box.listDir(ctx.skillsDir).then(r => r.entries.filter(e => e.type === "directory" && !e.name.startsWith(".")), () => []);
    const installed = new Map<string, { version: number; status: string; localModified: boolean; revisions: number; lastRevisionId?: string }>();
    for (const entry of localEntries) {
      const local = await readLocalSkillFiles(ctx.box, `${ctx.skillsDir}/${entry.name}`);
      if ("error" in local || !local.exists || local.upstream === undefined) continue;
      const org = ctx.library.get(local.upstream.slug);
      const ev = evaluateOrgUpstream(local.files, local.upstream, org);
      if (ev === undefined) continue;
      const pool = local.pending !== undefined ? [...local.revisions, local.pending.revision] : local.revisions;
      const last = pool[pool.length - 1];
      installed.set(local.upstream.slug, {
        version: ev.installedVersion,
        status: ev.status,
        localModified: ev.localModified,
        revisions: pool.length,
        ...(last !== undefined ? { lastRevisionId: last.id } : {}),
      });
    }
    const items = shared.map(s => ({
      slug: s.slug,
      name: s.name,
      description: s.description,
      orgVersion: s.version,
      ...(s.note !== undefined ? { orgNote: s.note } : {}),
      installed: installed.get(s.slug) ?? null,
    }));
    return { text: JSON.stringify({ sharedSkills: items }, null, 2) };
  }

  if (slug === "") return { text: `Missing required parameter "slug" for action "${action}".`, isError: true };

  if (action === "install") {
    const standing = ctx.library.get(slug);
    const files = standing !== undefined ? ctx.library.filesOf(standing) : undefined;
    if (standing === undefined || files === undefined) return { text: `No organisation skill "${slug}" found.`, isError: true };
    if (standing.required) return { text: `"${slug}" is a required organisation skill and is already synced automatically.`, isError: true };
    const res = await installOrgSkillToBox(ctx.box, ctx.skillsDir, standing, files);
    if (!res.ok) return { text: res.why, isError: true };
    ctx.noteWrite?.(`${res.path}/SKILL.md`);
    await ctx.refreshSkills?.();
    return { text: JSON.stringify({ ok: true, slug, version: standing.version, path: res.path }, null, 2) };
  }

  if (action === "inspect") {
    const res = await inspectOrgSkillUpgrade(ctx.box, ctx.skillsDir, slug, ctx.library);
    if (!res.ok) return { text: res.why, isError: true };
    const d = res.data;
    const compareBase = d.baseFiles ?? d.localFiles;
    const changedOrgFiles = Object.fromEntries(Object.entries(d.orgFiles).filter(([p, content]) => compareBase[p] !== content));
    const removedOrgFiles = d.baseFiles !== undefined ? Object.keys(d.baseFiles).filter(p => !(p in d.orgFiles)) : [];
    return {
      text: JSON.stringify({
        slug: d.slug,
        localPath: d.localPath,
        installedVersion: d.installedVersion ?? null,
        orgVersion: d.orgVersion,
        orgUpdatedAt: d.orgUpdatedAt,
        ...(d.orgNote !== undefined ? { orgNote: d.orgNote } : {}),
        localModified: d.localModified,
        localDigest: d.localDigest,
        status: d.status,
        ...(d.upstreamDiff !== undefined ? { upstreamDiff: d.upstreamDiff } : {}),
        ...(d.localDiff !== undefined ? { localDiff: d.localDiff } : {}),
        directDiff: d.directDiff,
        changedOrgFiles,
        removedOrgFiles,
        revisions: d.revisions,
      }, null, 2),
    };
  }

  if (action === "begin_update") {
    const expectedLocalDigest = typeof input.expectedLocalDigest === "string" ? input.expectedLocalDigest : "";
    const expectedOrgVersion = typeof input.expectedOrgVersion === "number" ? input.expectedOrgVersion : Number.NaN;
    const res = await beginOrgSkillUpdate(ctx.box, ctx.skillsDir, slug, ctx.library, {
      expectedLocalDigest,
      expectedOrgVersion,
      actor,
    });
    if (!res.ok) return { text: res.why, isError: true };
    if (res.mode === "fast_forward") {
      ctx.noteWrite?.(`${res.path}/SKILL.md`);
      await ctx.refreshSkills?.();
    }
    return { text: JSON.stringify(res, null, 2) };
  }

  if (action === "finish_update") {
    const expectedOrgVersion = typeof input.expectedOrgVersion === "number" ? input.expectedOrgVersion : Number.NaN;
    const removeFiles = Array.isArray(input.removeFiles) ? input.removeFiles.filter((item): item is string => typeof item === "string") : undefined;
    const summary = typeof input.summary === "string" ? input.summary : undefined;
    const res = await finishOrgSkillUpdate(ctx.box, ctx.skillsDir, slug, ctx.library, {
      expectedOrgVersion,
      ...(removeFiles !== undefined ? { removeFiles } : {}),
      ...(summary !== undefined ? { summary } : {}),
      actor,
    });
    if (!res.ok) return { text: res.why, isError: true };
    ctx.noteWrite?.(`${res.path}/SKILL.md`);
    await ctx.refreshSkills?.();
    return { text: JSON.stringify(res, null, 2) };
  }

  if (action === "revert") {
    const revisionId = typeof input.revisionId === "string" ? input.revisionId : undefined;
    const res = await revertLocalSkill(ctx.box, ctx.skillsDir, slug, {
      ...(revisionId !== undefined ? { revisionId } : {}),
      actor,
    });
    if (!res.ok) return { text: res.why, isError: true };
    ctx.noteWrite?.(`${res.path}/SKILL.md`);
    await ctx.refreshSkills?.();
    const after = await readLocalSkillFiles(ctx.box, res.path);
    const revisions = !("error" in after) && after.exists ? after.revisions.map(revisionMetaOf) : [];
    return { text: JSON.stringify({ ...res, revisions }, null, 2) };
  }

  return { text: `Unknown OrgSkills action "${action}".`, isError: true };
}
