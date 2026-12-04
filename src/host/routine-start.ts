import { AGENT_MESSAGE_MAX_LENGTH, type AgentBus } from "../agents/bus.ts";
import { type AgentRegistry, clampMessage } from "../agents/registry.ts";
import type { DisplayLease } from "../box/display-lease.ts";
import { desktopBusy } from "./routine-desktop.ts";
import { NOT_STARTED, type RoutineReason } from "./routine-runs.ts";
import { routineConversation } from "./routine-session.ts";

type Attention = Pick<AgentBus, "workAttention" | "pauseOf">;

/**
 * Why a routine's turn cannot start in a conversation now (INV-2036): its agent is paused, or an earlier
 * request there is waiting and nothing else is let into that conversation until it is answered or stopped.
 */
export function routineBlocked(bus: Attention, agentId: string, conversation: string, name: string, titleOf?: (taskId: string) => string | undefined): RoutineReason | undefined {
  const pause = bus.pauseOf(agentId);
  // `since`: when this pause began, so a later pause is a new cause and not the old one still standing (event-undelivered.ts).
  if (pause !== undefined) return { code: "member_paused", text: `${name} is paused; resume them, then run this again`, by: pause.by, ...(pause.at !== "" ? { since: pause.at } : {}) };
  const current = bus.workAttention?.get(agentId, conversation);
  if (current?.status !== "waiting") return undefined;
  const why = current.reason !== undefined ? ` (${current.reason})` : "";
  // The card it waits on, by id and title (INV-2646): what a person is pointed at when windows keep being skipped behind it.
  const title = current.taskId !== undefined ? titleOf?.(current.taskId) : undefined;
  const card = current.taskId !== undefined ? { card: { id: current.taskId, ...(title !== undefined ? { title } : {}) } } : {};
  return { code: "member_busy", text: `${name} is waiting on an earlier request in this chat${why}; answer or stop it there, then run this again`, ...card };
}

/**
 * The scheduler's `busy` for an installation: the routine's own conversation (routine-session.ts), its agent by name,
 * and the board for the title of what is in the way. A request waiting in the agent's main conversation or in the chat
 * the routine reports to is not in its way any more (INV-2641): only what one of its own runs left waiting is — and,
 * for a routine that declares the desktop, another conversation of its agent having the screen (routine-desktop.ts, INV-2684).
 */
export function routineBusy(bus: Attention, registry: Pick<AgentRegistry, "resolve">, titleOf: (taskId: string) => string | undefined, display?: Pick<DisplayLease, "seatOf">) {
  return (skill: { slug: string; allowedTools?: readonly string[] }, agent: string): RoutineReason | undefined => {
    const record = registry.resolve(agent), conversation = routineConversation(skill.slug);
    return routineBlocked(bus, record.id, conversation, record.profile.name, titleOf) ?? desktopBusy(display, record.id, conversation, skill.allowedTools);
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
