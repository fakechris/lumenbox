/** The selected conversation reads its own work, never another background plan. */
import { workStateConversation } from "../agents/work-attention.ts";
import type { AgentBus } from "../agents/bus.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { unreadReports } from "../host/fork-report.ts";
import type { PendingWork } from "../host/pending-work.ts";

/**
 * The host's own words for an interruption it has nothing more to say about: a restart (agents/work-attention.ts
 * `afterRestart`) and a turn that was stopped (host/request-settlement.ts `requestOutcome`). The page has its own words for those.
 */
const PLAIN_INTERRUPTION = new Set(["execution interrupted", "aborted"]);
/** What was written about this interruption in particular — who did not finish, why, who could not be told — for the page to show beside its own words. */
export const interruptionSaid = (work: { wait?: string; reason?: string }): string | undefined =>
  work.wait === "interrupted" && work.reason !== undefined && work.reason !== "" && !PLAIN_INTERRUPTION.has(work.reason) ? work.reason.slice(0, 300) : undefined;

/**
 * What the page is told of a request that waits on nothing but a fork's report it has not read, with nothing queued or running
 * for it (INV-3603): the reminder was never kept, or went with a stop or a restart. Nothing starts by itself from here, so the
 * page says so where it says a request was interrupted, with what there is to do. Read off the records each time; no state is kept for it.
 */
export function unreadReportSaid(bus: Pick<AgentBus, "relatedPending" | "isActive">, work: { status: string; wait?: string; owner: string; conversation: string }, unread: readonly string[]): string | undefined {
  if (unread.length === 0 || work.status !== "waiting" || work.wait !== "dependency") return undefined;
  if (bus.isActive(work.owner, work.conversation) || bus.relatedPending(work.owner, work as never) > 0) return undefined;
  const one = unread.length === 1, which = one ? `A fork's report (${unread[0]})` : `${unread.length} forks' reports (${unread.join(", ")})`;
  return `${which} for this request ${one ? "is" : "are"} on record and ${one ? "has" : "have"} not been read. Nothing is running for it and nothing will start by itself. ` +
    "Say something here to have it read and go on, or stop the request.";
}

/** `host`: the registry and the bus, and the pending-work ledger when the host keeps one (its fork records say what is unread). */
export function conversationProgress(host: { registry: AgentRegistry; bus: AgentBus; pendingWork?: PendingWork | undefined }, agent: string, conversation: string) {
  const { registry, bus } = host, work = bus.workAttention?.get(agent, conversation);
  const forks = work ? unreadReports(host, work) : [], unread = work ? unreadReportSaid(bus, work, forks) : undefined;
  const said = unread ?? (work && interruptionSaid(work));
  const wait = unread !== undefined ? "interrupted" as const : work?.wait;
  return { ...registry.readDurableState(agent, workStateConversation(work, conversation)),
    attention: work ? { taskId: work.taskId, status: work.status, wait, reason: work.reason, held: bus.heldCount(agent, conversation),
      ...(said !== undefined ? { said } : {}), ...(unread !== undefined ? { unread: forks } : {}) } : undefined };
}
