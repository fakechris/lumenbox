/** The selected conversation reads its own work, never another background plan. */
import { workStateConversation } from "../agents/work-attention.ts";
import type { AgentBus } from "../agents/bus.ts";
import type { AgentRegistry } from "../agents/registry.ts";

/**
 * The host's own words for an interruption it has nothing more to say about: a restart (agents/work-attention.ts
 * `afterRestart`) and a turn that was stopped (host/request-settlement.ts `requestOutcome`). The page has its own words for those.
 */
const PLAIN_INTERRUPTION = new Set(["execution interrupted", "aborted"]);
/** What was written about this interruption in particular — who did not finish, why, who could not be told — for the page to show beside its own words. */
export const interruptionSaid = (work: { wait?: string; reason?: string }): string | undefined =>
  work.wait === "interrupted" && work.reason !== undefined && work.reason !== "" && !PLAIN_INTERRUPTION.has(work.reason) ? work.reason.slice(0, 300) : undefined;

export function conversationProgress(registry: AgentRegistry, bus: AgentBus, agent: string, conversation: string) {
  const work = bus.workAttention?.get(agent, conversation);
  const said = work && interruptionSaid(work);
  return { ...registry.readDurableState(agent, workStateConversation(work, conversation)),
    attention: work ? { taskId: work.taskId, status: work.status, wait: work.wait, reason: work.reason, held: bus.heldCount(agent, conversation), ...(said !== undefined ? { said } : {}) } : undefined };
}
