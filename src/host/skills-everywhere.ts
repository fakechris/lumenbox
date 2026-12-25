import type { Orchestrator } from "./orchestrator.ts";
import type { Skill } from "./skills.ts";
import { UnreadNotes } from "./skills-unread.ts";

type Host = Pick<Orchestrator, "registry" | "scheduler" | "runners" | "exceptions" | "skillsFor" | "boxClientById">;

/** A slug the host has run as a routine, or has a runner on record for: known even while its file cannot be read. */
export function knownRoutine(host: Pick<Host, "scheduler" | "runners">, slug: string, boxId: string): boolean {
  return host.scheduler.runs(host.scheduler.keyOf({ slug, boxId }), 1).length > 0 || host.runners().deps.binding(slug, boxId) !== undefined;
}

/**
 * Every connected box's skills, each with where it lives: what the scheduler unions over. Every tick passes here, so this
 * is also where the exception list hears which files could not be read, and that they can be again (INV-3579).
 */
export function skillsEverywhere(host: Host): () => Promise<{ boxId: string; skills: Skill[] }[]> {
  const notes = new UnreadNotes(() => host.exceptions, (slug, boxId) => knownRoutine(host, slug, boxId));
  return async () => {
    const out: { boxId: string; skills: Skill[] }[] = [];
    for (const { id: boxId } of host.registry.listBoxes()) {
      if (host.boxClientById(boxId) === undefined) continue;
      const { skills, unread } = await host.skillsFor(boxId).refresh();
      notes.note(boxId, unread);
      for (const { slug, outbound } of skills) if (outbound?.length) host.scheduler.routes.required(host.scheduler.keyOf({ slug, boxId }), true);
      out.push({ boxId, skills });
    }
    return out;
  };
}
