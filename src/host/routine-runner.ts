/** Which agent a routine runs as (audit 2026-09-01, #2): the reasoning is on `Scheduler.runnerDecision`. */
const heartbeats = new WeakMap<object, { agentId: string; agentName: string }>();

/** Only the host constructs these descriptors. A skill file or serialized copy
 * can share every public field without inheriting this identity. */
export function bindHeartbeat<T extends object>(descriptor: T, agentId: string, agentName: string): T {
  heartbeats.set(descriptor, { agentId, agentName });
  return descriptor;
}

export interface RunnerDeps {
  defaultAgent: (boxId?: string) => string | undefined;
  resolveAgent?: (nameOrId: string, boxId?: string) => string | undefined;
  writerOf?: (slug: string, boxId?: string) => { agentId: string; agentName: string } | undefined;
}

export function decideRunner(deps: RunnerDeps, skill: { slug: string; runAs?: string; boxId?: string }, display: (id: string) => string): { agent?: string; reason?: string; seen?: string } {
  const fallback = deps.defaultAgent(skill.boxId);
  const repair = "An administrator can repair a missing or invalid binding with POST /api/schedules/default-runner using boxId and agentId.";
  if (skill.runAs === undefined) return fallback === undefined
    ? { reason: "No default agent is available. " + repair }
    : { agent: fallback };
  const named = deps.resolveAgent?.(skill.runAs, skill.boxId);
  if (named !== undefined && named === fallback) return { agent: named };
  if (named === undefined && skill.runAs === fallback) return { agent: fallback };
  // An agent may schedule its own skill to run as itself: the host saw it write the file, so the
  // permissions the run carries are its own. Any other name is still borrowing.
  const writer = heartbeats.get(skill) ?? deps.writerOf?.(skill.slug, skill.boxId);
  if (named !== undefined && writer !== undefined && writer.agentId === named) return { agent: named };
  const seen =
    writer === undefined
      ? "the host has no record of who wrote it"
      : `the host saw ${writer.agentName} write it`;
  const options = [...new Set([fallback === undefined ? undefined : display(fallback), writer?.agentName].filter(value => value !== undefined))];
  return { seen, reason: `${skill.runAs} can't run this automation: a routine runs as this installation's default agent or as the agent that wrote it, ` +
    `because naming another agent would borrow its permissions. ${options.length ? `Choose ${options.join(" or ")}.` : "No allowed agent is available."}` + (fallback ? "" : " " + repair) };
}
