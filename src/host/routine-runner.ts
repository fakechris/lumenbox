/** Which agent a routine runs as: read from its record (routine-binding.ts), never worked out from who touched its folder (INV-3421). */

export interface RunnerDeps {
  defaultAgent: (boxId?: string) => string | undefined;
  /** Resolves the name or id in a file's `agent:` line, for a routine nobody has decided a runner for. */
  resolveAgent?: (nameOrId: string, boxId?: string) => string | undefined;
  /** This routine's record, when somebody has decided who runs it. A record naming no runner says: the sandbox's default agent. */
  binding?: (slug: string, boxId?: string) => { runner?: string } | undefined;
  /** The agent whose built-in heartbeat this slug is. The host makes those; a folder cannot be one. */
  heartbeatOf?: (slug: string, boxId?: string) => string | undefined;
  /** Whether this agent is still there to run in this sandbox. */
  canRun?: (agentId: string, boxId?: string) => boolean;
}

const REPAIR_DEFAULT = "An administrator can repair a missing or invalid binding with POST /api/schedules/default-runner using boxId and agentId.";
const ASSIGN = "A person who directs that agent can set it with POST /api/schedules/runner using slug, boxId and agentId.";

export function decideRunner(deps: RunnerDeps, skill: { slug: string; runAs?: string; boxId?: string }, display: (id: string) => string): { agent?: string; reason?: string; bound?: true } {
  const own = deps.heartbeatOf?.(skill.slug, skill.boxId);
  if (own !== undefined) return { agent: own, bound: true };
  const record = deps.binding?.(skill.slug, skill.boxId);
  // Nobody has decided: the file's request is all there is, and it is honoured only where it borrows nothing.
  if (record === undefined) return newRunner(deps, skill.runAs, skill.boxId, display);
  // Somebody decided. From here the file's `agent:` line is not read: what it says is content, and content does not choose who runs.
  const bound = record.runner;
  if (bound === undefined) return newRunner(deps, undefined, skill.boxId, display);
  return deps.canRun?.(bound, skill.boxId) === false
    ? { reason: `${display(bound)}, the agent set to run this automation, is no longer available in this sandbox. ${ASSIGN}` }
    : { agent: bound, bound: true };
}

/** Who a routine nobody has set a runner for runs as, and so who a routine made on the page may be given: the default agent, asked for or not. */
export function newRunner(deps: Pick<RunnerDeps, "defaultAgent" | "resolveAgent">, runAs: string | undefined, boxId: string | undefined, display: (id: string) => string): { agent?: string; reason?: string } {
  const fallback = deps.defaultAgent(boxId);
  if (runAs === undefined) return fallback === undefined ? { reason: "No default agent is available. " + REPAIR_DEFAULT } : { agent: fallback };
  // Nobody set a runner, and the file asks for one. Asking for the default is asking for what it gets anyway.
  if (fallback !== undefined && (runAs === fallback || deps.resolveAgent?.(runAs, boxId) === fallback)) return { agent: fallback };
  return { reason: `${runAs} can't run this automation: its file asks for that agent, and nobody with the right to has set it. ` +
    `An agent sets itself by saving its own routine; naming another agent would borrow its permissions. ` +
    (fallback === undefined ? `${ASSIGN} ${REPAIR_DEFAULT}` : `Choose ${display(fallback)}. ${ASSIGN}`) };
}
