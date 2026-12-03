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
import type { UsageRecord } from "../host/usage.ts";
import { type ForkMode, type ForkUsageBreakdown, summariseForkUsage } from "../host/worktree-isolation.ts";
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
  mode?: ForkMode;
  model?: string;
  worktreeBranch?: string;
  worktreePath?: string;
  worktreeStatus?: string;
  tokens?: number;
  calls?: number;
  startedAt: string;
  lastAt: string;
  stepsCount: number;
  doing?: string | Record<string, string>;
  /** The work it was sent out for (INV-2676): the inspector says so and links back to it. */
  taskId?: string;
}

/** Projects one `ForkChild` plus optional live step state and usage into the wire shape `next-ui` reads. */
export function serializeForkSummary(
  fork: ForkChild,
  live?: ConversationLiveState | null,
  usage?: ForkUsageBreakdown
): ForkSummaryView {
  const model = usage?.model ?? fork.model;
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
    ...(fork.mode !== undefined ? { mode: fork.mode } : {}),
    ...(model !== undefined && model !== "" ? { model } : {}),
    ...(fork.worktreeBranch !== undefined ? { worktreeBranch: fork.worktreeBranch } : {}),
    ...(fork.worktreePath !== undefined ? { worktreePath: fork.worktreePath } : {}),
    ...(fork.worktreeStatus !== undefined ? { worktreeStatus: fork.worktreeStatus } : {}),
    ...(usage !== undefined ? { tokens: usage.totalTokens, calls: usage.calls } : {}),
    startedAt: fork.steps[0]?.at ?? fork.lastAt,
    lastAt: fork.lastAt,
    stepsCount: fork.steps.length,
    ...(live?.doing ? { doing: live.doing } : {}),
    ...(fork.taskId !== undefined ? { taskId: fork.taskId } : {}),
  };
}

/** Lists all recent forks belonging to `(agentId, parentConversation)` for a transcript snapshot. */
export function forksForConversation(
  pendingWork: PendingWork | undefined,
  live: ConversationLive,
  bus: Pick<AgentBus, "isActive">,
  agentId: string,
  parentConversation: string,
  usageRecords?: () => readonly UsageRecord[]
): ForkSummaryView[] {
  const children = pendingWork?.forks?.children(agentId) ?? [];
  const visible = children.filter(fork => fork.parent === parentConversation).slice(-24);
  const byFork = new Map<string, ForkUsageBreakdown>();
  if (visible.length > 0 && usageRecords !== undefined) {
    for (const row of summariseForkUsage(usageRecords())) byFork.set(row.forkId, row);
  }
  return visible.map(fork => {
    const running = bus.isActive(agentId, fork.child);
    const childLive = running ? live.snapshot(agentId, fork.child, [], true) : null;
    return serializeForkSummary(fork, childLive, byFork.get(fork.id));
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
  deps: {
    registry: AgentRegistry;
    bus: AgentBus;
    pendingWork: PendingWork | undefined;
    orchestrator: Pick<import("../host/orchestrator.ts").Orchestrator, "boxClient" | "jobWatch">;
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
  const result = await cancelForkById({ agent, bus: deps.bus, pendingWork: deps.pendingWork, box: deps.orchestrator.boxClient(agentId), jobWatch: deps.orchestrator.jobWatch }, forkId, reason);
  if (!result.ok) return { status: 409, body: apiError("fork-cancel-failed", { reason: result.error }) };
  return { status: 200, body: { ok: true, id: result.id, child: result.child, worktreeStatus: result.worktreeStatus } };
}
