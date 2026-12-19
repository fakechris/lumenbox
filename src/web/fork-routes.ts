/**
 * The page's HTTP and SSE for implicit background worker sessions (`fork/*`, INV-2604, docs/116): live `fork_update`
 * events and the `POST /api/forks/cancel` action. What they say and how a fork is stopped are fork-read.ts's, which
 * `/api/v1` reads too (INV-2710).
 */

import type { AgentBus } from "../agents/bus.ts";
import type { PendingWork } from "../host/pending-work.ts";
import type { UsageRecord } from "../host/usage.ts";
import { summariseForkUsage } from "../host/worktree-isolation.ts";
import { apiError } from "./api-error.ts";
import type { ConversationLive } from "./conversation-live.ts";
import { type CancelDeps, type ForkSummaryView, serializeForkSummary, stopFork } from "./fork-read.ts";

export { type ForkSummaryView, forkAccess, forkChildrenOf, forksForConversation, forksOnPage, serializeForkSummary } from "./fork-read.ts";

export interface ForkUpdateEvent {
  type: "fork_update";
  agentId: string;
  conversation: string;
  fork: ForkSummaryView;
}

/** Subscribes `ForkEvents` to broadcast live `fork_update` SSE events for `next-ui` (INV-2604). */
export function bindForkBroadcast(
  pendingWork: PendingWork | undefined,
  live: ConversationLive,
  bus: Pick<AgentBus, "isActive">,
  broadcast: (event: ForkUpdateEvent) => void,
  usageRecords?: () => readonly UsageRecord[]
): void {
  pendingWork?.forks?.onEvent((_event, fork) => {
    const childLive = bus.isActive(fork.agentId, fork.child) ? live.snapshot(fork.agentId, fork.child, [], true) : null;
    const usage = usageRecords ? summariseForkUsage(usageRecords()).find(row => row.forkId === fork.id) : undefined;
    broadcast({ type: "fork_update", agentId: fork.agentId, conversation: fork.parent, fork: serializeForkSummary(fork, childLive, usage) });
  });
}

/** Handles `POST /api/forks/cancel`, stopping one active fork and recording `aborted`. */
export async function handleForkCancelRoute(
  body: Record<string, unknown>,
  deps: CancelDeps & { mayControl: (agentId: string) => boolean }
): Promise<{ status: number; body: unknown }> {
  const agentId = String(body.agent ?? "").trim();
  const forkId = String(body.forkId ?? body.id ?? "").trim();
  const reason = typeof body.reason === "string" && body.reason.trim() !== "" ? body.reason.trim() : "stopped by user";
  if (agentId === "" || forkId === "") return { status: 400, body: apiError("fork-cancel-fields") };
  const agent = deps.registry.tryGet(agentId);
  if (agent === undefined) return { status: 404, body: apiError("agent-none") };
  if (!deps.mayControl(agentId)) return { status: 403, body: apiError("fork-cancel-forbidden") };
  const result = await stopFork(deps, agent, forkId, reason);
  if (!result.ok) return { status: 409, body: apiError("fork-cancel-failed", { reason: result.error }) };
  return { status: 200, body: { ok: true, id: result.id, child: result.child, worktreeStatus: result.worktreeStatus } };
}
