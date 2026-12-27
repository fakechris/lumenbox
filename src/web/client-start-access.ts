/**
 * The page's own parts that `/api/v1`'s start operations read (client-api/start.ts, INV-2264): the routine switch the
 * page's Pause and Turn on use, the shelf the page lists, and the skills an agent's turn is offered. Built once in
 * server.ts, so the page and v1 hold the same objects.
 */

import type { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import { skillsDir } from "../host/box-paths.ts";
import { type BundleStore, narrowSkills } from "../host/bundles.ts";
import type { Scheduler } from "../host/schedule.ts";
import type { SkillCache } from "../host/skill-cache.ts";
import { visibleTo } from "../host/skills.ts";
import { apiError } from "./api-error.ts";
import type { StartAccess } from "./client-api/start.ts";
import { type RoutineSwitchDeps, switchRoutine } from "./routine-switch.ts";
import { shelfLists } from "./template-intake.ts";

export async function composerSkills(agentId: string, mayRead: (id: string) => boolean, start: StartAccess) {
  if (!mayRead(agentId)) return { status: 404, body: apiError("api-not-found") };
  const skills = await start.skillsOf(agentId);
  return { status: 200, body: { skills: skills.map(({ slug, name, description }) => ({ slug, name, description })) } };
}

export function clientStartAccess(
  orchestrator: { boxClientById(boxId: string): BoxClient | undefined; scheduler: Pick<Scheduler, "resume" | "keyOf">; skillsFor(boxId: string): Pick<SkillCache, "refresh">; bundles: Pick<BundleStore, "forBox"> },
  registry: Pick<AgentRegistry, "boxById" | "defaultBox" | "boxOf" | "get" | "box">,
): { routineSwitch: RoutineSwitchDeps; start: StartAccess } {
  const routineSwitch: RoutineSwitchDeps = {
    box: boxId => orchestrator.boxClientById(boxId), // the box the routine lives in (INV-2754)
    dir: boxId => { const box = boxId === registry.box.id ? registry.defaultBox() : registry.boxById(boxId); if (box === undefined) throw new Error(`no box ${boxId}`); return skillsDir(box); },
    resume: (routine, by) => orchestrator.scheduler.resume(orchestrator.scheduler.keyOf(routine), by),
    refresh: boxId => orchestrator.skillsFor(boxId).refresh(true),
  };
  return {
    routineSwitch,
    start: {
      shelf: locale => shelfLists(locale),
      // As a turn is offered them (orchestrator.ts, turn.ts): its box's, narrowed by the box's bundles, then by who may see each.
      skillsOf: async agentId => {
        const box = registry.boxOf(agentId);
        return visibleTo(narrowSkills((await orchestrator.skillsFor(box.id).refresh()).skills, orchestrator.bundles.forBox(box)), registry.get(agentId).profile.name, agentId);
      },
      switchRoutine: (routine, change, by) => switchRoutine(routineSwitch, routine, change, by),
    },
  };
}
