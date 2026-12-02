/**
 * HTTP and SSE projection for implicit background worker sessions (`fork/*`, INV-2604, docs/116).
 *
 * Keeps `server.ts` thin by owning the serialized summary shape, snapshot enrichment,
 * live `fork_update` SSE event formatting, and the `POST /api/forks/cancel` action (reusing
 * `cancelForkById` from `src/host/fork-tool.ts` so there is one cancellation path).
 */

import type { AgentBus } from "../agents/bus.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import type { ForkChild, ForkStatus } from "../host/fork-events.ts";
import { cancelForkById } from "../host/fork-tool.ts";
import type { PendingWork } from "../host/pending-work.ts";
import { apiError } from "./api-error.ts";
import type { ConversationLive, ConversationLiveState } from "./conversation-live.ts";

export interface ForkSummaryView {
  id: string;
  child: string;
  parent: string;
  brief: string;
  title: string;
  status: ForkStatus;
  reason?: string;
  waitingFor?: string;
  waitingApprovalId?: string;
  scope?: string;
  doNotTouch?: string[];
  doneWhen?: string;
  forwardedRequest?: string;
  startedAt: string;
  lastAt: string;
  stepsCount: number;
  doing?: string | Record<string, string>;
}

/** Projects one `ForkChild` plus optional live step state into the wire shape `next-ui` reads. */
export function serializeForkSummary(fork: ForkChild, live?: ConversationLiveState | null): ForkSummaryView {
  return {
    id: fork.id,
    child: fork.child,
    parent: fork.parent,
    brief: fork.brief,
    title: fork.title ?? fork.brief,
    status: fork.status,
    ...(fork.reason !== undefined ? { reason: fork.reason } : {}),
    ...(fork.waitingFor !== undefined ? { waitingFor: fork.waitingFor } : {}),
    ...(fork.waitingApprovalId !== undefined ? { waitingApprovalId: fork.waitingApprovalId } : {}),
    ...(fork.scope !== undefined ? { scope: fork.scope } : {}),
    ...(fork.doNotTouch !== undefined ? { doNotTouch: fork.doNotTouch } : {}),
    ...(fork.doneWhen !== undefined ? { doneWhen: fork.doneWhen } : {}),
    ...(fork.forwardedRequest !== undefined ? { forwardedRequest: fork.forwardedRequest } : {}),
    startedAt: fork.steps[0]?.at ?? fork.lastAt,
    lastAt: fork.lastAt,
    stepsCount: fork.steps.length,
    ...(live?.doing ? { doing: live.doing } : {}),
  };
}

/** Lists all recent forks belonging to `(agentId, parentConversation)` for a transcript snapshot. */
export function forksForConversation(
  pendingWork: PendingWork | undefined,
  live: ConversationLive,
  bus: Pick<AgentBus, "isActive">,
  agentId: string,
  parentConversation: string
): ForkSummaryView[] {
  const children = pendingWork?.forks?.children(agentId) ?? [];
  return children
    .filter(fork => fork.parent === parentConversation)
    .slice(-24)
    .map(fork => {
      const running = bus.isActive(agentId, fork.child);
      const childLive = running ? live.snapshot(agentId, fork.child, [], true) : null;
      return serializeForkSummary(fork, childLive);
    });
}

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
  broadcast: (event: ForkUpdateEvent) => void
): void {
  pendingWork?.forks?.onEvent((_event, fork) => {
    const childLive = bus.isActive(fork.agentId, fork.child) ? live.snapshot(fork.agentId, fork.child, [], true) : null;
    broadcast({ type: "fork_update", agentId: fork.agentId, conversation: fork.parent, fork: serializeForkSummary(fork, childLive) });
  });
}

/** Handles `POST /api/forks/cancel`, stopping one active fork and recording `aborted`. */
export async function handleForkCancelRoute(
  body: Record<string, unknown>,
  deps: {
    registry: AgentRegistry;
    bus: AgentBus;
    pendingWork: PendingWork | undefined;
    mayControl: (agentId: string) => boolean;
  }
): Promise<{ status: number; body: unknown }> {
  const agentId = String(body.agent ?? "").trim();
  const forkId = String(body.forkId ?? body.id ?? "").trim();
  const reason = typeof body.reason === "string" && body.reason.trim() !== "" ? body.reason.trim() : "stopped by user";
  if (agentId === "" || forkId === "") return { status: 400, body: apiError("fork-cancel-fields") };
  const agent = deps.registry.tryGet(agentId);
  if (agent === undefined) return { status: 404, body: apiError("agent-none") };
  if (!deps.mayControl(agentId)) return { status: 403, body: apiError("fork-cancel-forbidden") };
  const result = cancelForkById({ agent, bus: deps.bus, pendingWork: deps.pendingWork }, forkId, reason);
  if (!result.ok) return { status: 409, body: apiError("fork-cancel-failed", { reason: result.error }) };
  return { status: 200, body: { ok: true, id: result.id, child: result.child } };
}
