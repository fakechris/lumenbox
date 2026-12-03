import { AGENT_MESSAGE_MAX_LENGTH, type AgentBus } from "../agents/bus.ts";
import { type AgentRegistry, clampMessage, conversationIdFor, MAIN_CONVERSATION } from "../agents/registry.ts";
import { NOT_STARTED, type RoutineReason } from "./routine-runs.ts";

type Attention = Pick<AgentBus, "workAttention" | "pauseOf">;

/**
 * Why a routine's turn cannot start in a conversation now (INV-2036): its agent is paused, or an earlier
 * request there is waiting and nothing else is let into that conversation until it is answered or stopped.
 */
export function routineBlocked(bus: Attention, agentId: string, conversation: string, name: string, titleOf?: (taskId: string) => string | undefined): RoutineReason | undefined {
  const pause = bus.pauseOf(agentId);
  if (pause !== undefined) return { code: "member_paused", text: `${name} is paused; resume them, then run this again`, by: pause.by };
  const current = bus.workAttention?.get(agentId, conversation);
  if (current?.status !== "waiting") return undefined;
  const why = current.reason !== undefined ? ` (${current.reason})` : "";
  // The card it waits on, by id and title (INV-2646): what a person is pointed at when windows keep being skipped behind it.
  const title = current.taskId !== undefined ? titleOf?.(current.taskId) : undefined;
  const card = current.taskId !== undefined ? { card: { id: current.taskId, ...(title !== undefined ? { title } : {}) } } : {};
  return { code: "member_busy", text: `${name} is waiting on an earlier request in this chat${why}; answer or stop it there, then run this again`, ...card };
}

/** The scheduler's `busy` for an installation: the routine's own chat, its agent by name, and the board for the title of what is in the way. */
export function routineBusy(bus: Attention, registry: Pick<AgentRegistry, "resolve">, titleOf: (taskId: string) => string | undefined) {
  return (skill: { deliver?: string }, agent: string): RoutineReason | undefined => {
    const record = registry.resolve(agent);
    return routineBlocked(bus, record.id, skill.deliver !== undefined ? conversationIdFor(skill.deliver) : MAIN_CONVERSATION, record.profile.name, titleOf);
  };
}

/**
 * Read after the routine's prompt returned. Its message still queued means no turn ran: it is taken
 * back, so it cannot run hours later, and the run is failed with why rather than a 0-second Done.
 * Not for a member's reminder (Scheduler.once, which has an origin): it stays queued, late to its chat but never lost (INV-2009).
 */
export function routineNotStarted(
  bus: Pick<AgentBus, "workAttention" | "pauseOf" | "dropAdmissionsWhere">,
  agentId: string,
  conversation: string,
  prompt: string,
  name: string
): { result: "failed"; code: typeof NOT_STARTED; reason: string } | undefined {
  const queued = clampMessage(prompt, AGENT_MESSAGE_MAX_LENGTH); // as the bus admitted it
  const unstarted = bus.dropAdmissionsWhere((at, message, owner) => owner === agentId && at === conversation && message.synthetic === true && message.text === queued);
  if (unstarted === 0) return undefined;
  const why = routineBlocked(bus, agentId, conversation, name)?.text ?? `${name} did not take it up (busy with other work in this chat)`;
  return { result: "failed", code: NOT_STARTED, reason: `its turn did not start: ${why}` };
}
