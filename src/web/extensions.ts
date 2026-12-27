import { apiError } from "./api-error.ts";
import type { Orchestrator } from "../host/orchestrator.ts";
import { skillsDir } from "../host/box-paths.ts";
import { clawHubProposal, searchClawHub } from "../host/clawhub.ts";
import { DEFAULT_SKILLS, seedStarterSkills, starterSkillsWithEvals } from "../host/starter-skills.ts";
import { catalogDataDir, hubSkillSlugs } from "../host/catalog.ts";
import { parseSkillFile } from "../host/skills.ts";
import { templatesEnabled } from "../host/template.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function optionalSkills() {
  const all = starterSkillsWithEvals().map(({ slug, content }) => ({ slug, content }));
  for (const slug of hubSkillSlugs()) all.push({ slug, content: readFileSync(join(catalogDataDir(), "skills", slug, "SKILL.md"), "utf8") });
  return all.filter(({ slug }) => !DEFAULT_SKILLS.some(name => name === slug) && (slug !== "export-template" || templatesEnabled()))
    .map(({ slug, content }) => ({ slug, summary: parseSkillFile(content).meta.description?.slice(0, 320) ?? "" }))
    .sort((a, b) => a.slug.localeCompare(b.slug));
}

type Host = Pick<Orchestrator, "registry" | "teachDrafts" | "boxClientById" | "skillsFor">;
export async function extensionsRoute(host: Host, body: Record<string, unknown>, ctx: {
  boxId?: string;
  allowed: (agentId?: string) => boolean;
  refused: (act: { act: string; subject: string; to: string }) => boolean;
  send: (status: number, data: unknown) => void;
  log: (line: string) => void;
}, hub = { searchClawHub, clawHubProposal }) {
  const { boxId, send } = ctx;
  if (!boxId || boxId !== body.boxId || !ctx.allowed()) return send(403, apiError("extension-access"));
  try {
    if (body.action === "list") return send(200, { items: optionalSkills() });
    if (body.action === "search" && typeof body.query === "string") {
      const hits = await hub.searchClawHub(body.query);
      if (!ctx.allowed()) return send(403, apiError("extension-access"));
      return send(200, { hits });
    }
    const { slug, owner, agentId } = body;
    if (body.action === "add" && typeof slug === "string" && optionalSkills().some(item => item.slug === slug)) {
      const box = host.boxClientById(boxId);
      if (!box) return send(409, apiError("extension-offline"));
      if (ctx.refused({ act: "skills.install", subject: slug, to: boxId })) return;
      await seedStarterSkills(box, ctx.log, skillsDir(host.registry.boxById(boxId)), [slug], true);
      const loaded = await host.skillsFor(boxId).readFresh();
      if (!loaded?.read || !loaded.skills.some(skill => skill.slug === slug && skill.scope === "global" && skill.origin !== "organisation")) {
        return send(409, apiError("extension-local"));
      }
      return send(200, { slug });
    }
    if (body.action === "draft" && typeof slug === "string" && typeof owner === "string" && typeof agentId === "string") {
      const valid = () => ctx.allowed(agentId) && host.registry.agentsIn(boxId).some(agent => agent.id === agentId);
      if (!valid()) return send(403, apiError("extension-access"));
      const proposal = await hub.clawHubProposal({ boxId, agentId, owner, slug });
      if (!valid()) return send(403, apiError("extension-access"));
      if (ctx.refused({ act: "skills.import", subject: owner + "/" + slug, to: agentId })) return;
      const draft = host.teachDrafts.create(proposal);
      return send(200, { id: draft.id, status: draft.status });
    }
    send(400, apiError("extension-unknown"));
  } catch (error) {
    send(409, apiError("extension-unavailable", { reason: error instanceof Error ? error.message : "" }));
  }
}
