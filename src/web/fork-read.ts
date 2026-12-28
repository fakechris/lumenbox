/**
 * What a person reads of implicit background worker sessions (`fork/*`, INV-2604, docs/116), and how one is stopped:
 * the serialized summary shape, snapshot enrichment (the live step, the usage), a thread's folded children, and the one
 * cancellation (`cancelForkById`, src/host/fork-tool.ts).
 *
 * Every reader reads it here: the page's routes and events (fork-routes.ts) and `/api/v1` (INV-2710, through `forkAccess`),
 * so a phone and the page never read two versions of one fork.
 */

import type { AgentBus } from "../agents/bus.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import type { ForkChild, ForkEvents, ForkStatus } from "../host/fork-events.ts";
import { cancelForkById } from "../host/fork-tool.ts";
import type { PendingWork } from "../host/pending-work.ts";
import type { UsageRecord } from "../host/usage.ts";
import { type ForkMode, type ForkUsageBreakdown, summariseForkUsage } from "../host/worktree-isolation.ts";
import type { ConversationLive, ConversationLiveState } from "./conversation-live.ts";

export interface ForkSummaryView {
  id: string;
  /** The agent whose fork it is: whoever may read that agent's conversations may read it. */
  agentId: string;
  child: string;
  parent: string;
  brief: string;
  title: string;
  status: ForkStatus;
  handoff?: ForkChild["handoff"];
  returned?: true;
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
    agentId: fork.agentId,
    child: fork.child,
    parent: fork.parent,
    brief: fork.brief,
    title: fork.title ?? fork.brief,
    status: fork.status,
    ...(fork.handoff ? { handoff: fork.handoff } : {}),
    ...(fork.returned ? { returned: true as const } : {}),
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

/** Each fork with its live step while it runs and its usage: the one projection the page and `/api/v1` read. */
function summarize(
  forks: readonly ForkChild[],
  live: ConversationLive,
  bus: Pick<AgentBus, "isActive">,
  usageRecords?: () => readonly UsageRecord[]
): ForkSummaryView[] {
  const byFork = new Map<string, ForkUsageBreakdown>();
  if (forks.length > 0 && usageRecords !== undefined) {
    for (const row of summariseForkUsage(usageRecords())) byFork.set(row.forkId, row);
  }
  return forks.map(fork => {
    const running = bus.isActive(fork.agentId, fork.child);
    const childLive = running ? live.snapshot(fork.agentId, fork.child, [], true) : null;
    return serializeForkSummary(fork, childLive, byFork.get(fork.id));
  });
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
  return summarize(children.filter(fork => fork.parent === parentConversation).slice(-24), live, bus, usageRecords);
}

/**
 * The runs a page showing this conversation needs (`GET /api/transcript?sync=1`): those sent out of it, and, when the
 * conversation is a run's own, that run itself, whole, by its conversation and however many runs came after it. A run's
 * page says what stopping it does from this record, so it is never one of a recent few.
 */
export function forksOnPage(
  pendingWork: PendingWork | undefined,
  live: ConversationLive,
  bus: Pick<AgentBus, "isActive">,
  agentId: string,
  conversation: string,
  usageRecords?: () => readonly UsageRecord[]
): ForkSummaryView[] {
  const children = pendingWork?.forks?.children(agentId) ?? [];
  return summarize([...children.filter(fork => fork.child === conversation), ...children.filter(fork => fork.parent === conversation).slice(-24)], live, bus, usageRecords);
}

/** A thread's children as the page's thread picker folds them under it (`GET /api/conversations`, INV-1667). */
export function forkChildrenOf(forks: readonly ForkChild[], conversation: string) {
  return forks.filter(fork => fork.parent === conversation).map(fork => ({
    id: fork.child, forkId: fork.id, title: fork.title ?? fork.brief, brief: fork.brief, status: fork.status,
    ...(fork.reason !== undefined ? { reason: fork.reason } : {}),
    ...(fork.waitingFor !== undefined ? { waitingFor: fork.waitingFor } : {}), lastAt: fork.lastAt,
  }));
}

export interface CancelDeps {
  registry: Pick<AgentRegistry, "tryGet">;
  bus: AgentBus;
  pendingWork: PendingWork | undefined;
  orchestrator: Pick<import("../host/orchestrator.ts").Orchestrator, "boxClient" | "jobWatch">;
}

/** Stops one fork of one agent and records `aborted`: the one cancellation the page's button and `/api/v1` both make. */
export function stopFork(deps: CancelDeps, agent: NonNullable<ReturnType<AgentRegistry["tryGet"]>>, forkId: string, reason: string) {
  return cancelForkById({ agent, bus: deps.bus, pendingWork: deps.pendingWork, box: deps.orchestrator.boxClient(agent.id), jobWatch: deps.orchestrator.jobWatch }, forkId, reason);
}

/** What `/api/v1` reads of forks and does to them (client-api/forks.ts): this module's projection and cancellation, nothing of its own. */
export interface ForkAccess {
  /** A conversation's forks, as `GET /api/transcript?sync=1` lists them. */
  ofConversation(agentId: string, conversation: string): ForkSummaryView[];
  /** The forks sent out for a piece of work, oldest first, as its panel lists them. */
  ofTask(taskId: string): ForkSummaryView[];
  /** One fork by its ledger id, with its chain of steps, oldest first. */
  get(id: string): { view: ForkSummaryView; steps: ForkChild["steps"] } | undefined;
  /** Whether this conversation of this agent is a fork's own. */
  isChild(agentId: string, conversation: string): boolean;
  /** The fork of this agent whose step waits on this approval (bubbled up to its parent, INV-2603). */
  byApproval(agentId: string, approvalId: string): string | undefined;
  /** The page's cancel; when it could not, why, in English. */
  cancel(agentId: string, forkId: string, reason: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Told of every step of every fork, after it is applied. */
  onChange(listener: (fork: ForkChild) => void): void;
}

export function forkAccess(
  orchestrator: CancelDeps["orchestrator"] & { pendingWork: PendingWork | undefined; bus: AgentBus },
  registry: CancelDeps["registry"],
  live: ConversationLive,
  usageRecords: () => readonly UsageRecord[]
): ForkAccess {
  const events = (): ForkEvents | undefined => orchestrator.pendingWork?.forks;
  const { bus, pendingWork } = orchestrator;
  return {
    ofConversation: (agentId, conversation) => forksForConversation(pendingWork, live, bus, agentId, conversation, usageRecords),
    ofTask: taskId => summarize(events()?.ofTask(taskId) ?? [], live, bus, usageRecords),
    get: id => {
      const fork = events()?.get(id);
      return fork === undefined ? undefined : { view: summarize([fork], live, bus, usageRecords)[0]!, steps: fork.steps };
    },
    isChild: (agentId, conversation) => events()?.byChildConversation(agentId, conversation) !== undefined,
    byApproval: (agentId, approvalId) => events()?.children(agentId).find(fork => fork.waitingApprovalId === approvalId)?.id,
    cancel: async (agentId, forkId, reason) => {
      const agent = registry.tryGet(agentId);
      if (agent === undefined) return { ok: false, reason: "the agent is gone" };
      const result = await stopFork({ registry, bus, pendingWork, orchestrator }, agent, forkId, reason);
      return result.ok ? { ok: true } : { ok: false, reason: result.error };
    },
    onChange: listener => { events()?.onEvent((_event, fork) => listener(fork)); },
  };
}
