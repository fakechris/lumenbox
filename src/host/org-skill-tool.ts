/**
 * Agent-facing `OrgSkills` tool (INV-3410): lets an agent list shared organisation skills,
 * install one into its sandbox's writable `skills/` folder, inspect 3-way updates
 * (base / local / latest), apply fast-forward or semantically merged updates with automatic
 * undo snapshots, and revert a recent update directly from chat.
 *
 * Offered only on organisation installations (withheld in single-machine, isolated, guest,
 * and fork turns) so personal-mode prompts pay zero bytes.
 */

import type Anthropic from "@anthropic-ai/sdk";
import {
  applyOrgSkillUpdate,
  evaluateOrgUpstream,
  inspectOrgSkillUpgrade,
  installOrgSkillToBox,
  type InstallSkillBox,
  readLocalSkillFiles,
  revertLocalSkill,
  revisionMetaOf,
} from "./org-skill-install.ts";
import type { OrgSkills, SkillFiles } from "./org-skills.ts";

export const ORG_SKILLS_TOOL = "OrgSkills";

export function orgSkillsToolDefinition(): Anthropic.Tool {
  return {
    name: ORG_SKILLS_TOOL,
    description:
      "Inspect, install, update, and undo organisation shared skills in this sandbox's writable skills directory.\n" +
      "- `list`: show available organisation shared skills, installed versions, which have newer versions, and recent undoable revision IDs.\n" +
      "- `install`: install a non-required organisation shared skill into this sandbox's writable skills folder.\n" +
      "- `inspect`: read all three versions (installed base, current local copy + expectedLocalDigest, latest org version + changelog) and diffs.\n" +
      "- `apply_update`: commit an update with an automatic undo backup and updated upstream version. " +
      "Omit `files` when `localModified` is false for instant fast-forward; pass merged `files` and " +
      "`expectedLocalDigest` when preserving local customizations. Ask the user via AskUser only for " +
      "genuine business conflicts; otherwise merge cleanly, apply, and report what changed, what was " +
      "preserved, and that the update can be undone.\n" +
      "- `revert`: restore the skill to its previous pre-update snapshot (files and upstream version).",
    input_schema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "install", "inspect", "apply_update", "revert"],
          description: "Operation to perform.",
        },
        slug: {
          type: "string",
          description: "Skill directory slug (required for install, inspect, apply_update, revert).",
        },
        files: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Complete merged relative-path -> text map for apply_update when local customizations exist.",
        },
        expectedLocalDigest: {
          type: "string",
          description: "localDigest returned by inspect; prevents clobbering concurrent edits during merge.",
        },
        summary: {
          type: "string",
          description: "Short summary of what changed and what local customizations were preserved.",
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
      const last = local.revisions[local.revisions.length - 1];
      installed.set(local.upstream.slug, {
        version: ev.installedVersion,
        status: ev.status,
        localModified: ev.localModified,
        revisions: local.revisions.length,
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
    return { text: JSON.stringify(res.data, null, 2) };
  }

  if (action === "apply_update") {
    let files: SkillFiles | undefined;
    if (input.files !== undefined) {
      if (typeof input.files !== "object" || input.files === null || Array.isArray(input.files)) {
        return { text: `"files" must be an object mapping relative file paths to text.`, isError: true };
      }
      files = Object.fromEntries(Object.entries(input.files as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
    }
    const expectedLocalDigest = typeof input.expectedLocalDigest === "string" ? input.expectedLocalDigest : undefined;
    const summary = typeof input.summary === "string" ? input.summary : undefined;
    const res = await applyOrgSkillUpdate(ctx.box, ctx.skillsDir, slug, ctx.library, {
      ...(files !== undefined ? { files } : {}),
      ...(expectedLocalDigest !== undefined ? { expectedLocalDigest } : {}),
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
