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
import { type SkillCache, visibleTo } from "../host/skills.ts";
import type { StartAccess } from "./client-api/start.ts";
import { type RoutineSwitchDeps, switchRoutine } from "./routine-switch.ts";
import { shelfLists } from "./template-intake.ts";

export function clientStartAccess(
  orchestrator: { boxClient(): BoxClient | undefined; scheduler: Pick<Scheduler, "resume">; skills: Pick<SkillCache, "refresh">; skillsFor(boxId: string): Pick<SkillCache, "refresh">; bundles: Pick<BundleStore, "forBox"> },
  registry: Pick<AgentRegistry, "defaultBox" | "boxOf" | "get" | "box">,
): { routineSwitch: RoutineSwitchDeps; start: StartAccess } {
  const routineSwitch: RoutineSwitchDeps = {
    box: () => orchestrator.boxClient(), // the installation's own box
    dir: () => skillsDir(registry.defaultBox()),
    resume: (slug, by) => orchestrator.scheduler.resume(slug, by),
    refresh: () => orchestrator.skills.refresh(true),
  };
  return {
    routineSwitch,
    start: {
      shelf: locale => shelfLists(locale),
      // As a turn is offered them (orchestrator.ts, turn.ts): its box's, narrowed by the box's bundles, then by who may see each.
      skillsOf: async agentId => {
        const box = registry.boxOf(agentId);
        return visibleTo(narrowSkills((await orchestrator.skillsFor(box.id).refresh()).skills, orchestrator.bundles.forBox(box)), registry.get(agentId).profile.name);
      },
      switchRoutine: (slug, change, by) => switchRoutine(routineSwitch, slug, change, by),
      ownBoxId: () => registry.box.id,
    },
  };
}
