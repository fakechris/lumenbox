/** The durable references an async handoff needs. No outcome is cached here.
 * A WorkStamp is checked by WorkAttention, a goal by its board and a Run by
 * its scheduler. A later turn must never resolve a stale ID to today's work. */
import type { InboundMessage } from "../agents/bus.ts";
import { sameRequest, type WorkStamp } from "../agents/work-attention.ts";
import { conversationIdFor, MAIN_CONVERSATION } from "../agents/registry.ts";
import type { ChildScope } from "./child-scope.ts";
import { type GoalMarker, matchesVerification } from "./goal-mode.ts";
import { dispatchablePursuit, sameContinuation } from "./request-settlement.ts";
import { isLive, type TaskStore } from "./tasks.ts";
import { narrowTools, toolAllowed } from "./scopes.ts";
import type { TurnDeps } from "./turn.ts";
import type { ToolContext } from "./tools.ts";

interface Participant {
  agent: string;
  conversation: string;
  box: string;
}
export interface Lineage {
  id: string;
  work?: WorkStamp;
  /** An owner-set, independently scheduled Reminder is still revocable by its origin. */
  scheduledBy?: WorkStamp;
  goal?: { agent: string; conversation: string; marker: GoalMarker };
  task?: { agent: string; conversation: string; id: string; followUp?: string };
  participants: Participant[];
}

type World = Pick<TurnDeps, "registry" | "bus" | "tasks" | "policy" | "scopes" | "routineRunOf" | "pendingWork">;

/** Where the one asked about is running, and the fork its opening message named when it named one. */
export interface Running { conversation: string; fork?: string }

/**
 * Whether `agent`, running in `at`, may act under `work`: go on with a command, a tool, its next step.
 *
 * A fork stands on its own record and on nothing else: the open record of this agent whose own conversation is the one the
 * turn runs in, kept for this request, for as long as the request stands. Not on what the request lets its owner do — a fork
 * is the same agent, and would pass as the owner whenever the request has the focus — and not on the focus either: the person
 * turning to something else takes the focus from the request, not the work it had already started from that work. Which fork
 * a turn is, is read from the record, never guessed. A turn started in this process also names its fork, and the two must
 * agree; one picked up after a restart names the interrupted turn instead, and the conversation is what both have. No such
 * record — reported, stopped, cancelled, never written — and nothing is allowed. Everyone else is whoever the request lets
 * act, as it is now (`valid`).
 */
export function mayAct(host: Pick<World, "bus" | "pendingWork">, work: WorkStamp, agent: string, at?: Running): boolean {
  const board = host.bus.workAttention;
  if (!board) return false;
  if (!at || !at.conversation.startsWith("fork/")) return board.valid(work, agent);
  if (!board.member(work, agent)) return false;
  const fork = host.pendingWork?.open().find(row => row.kind === "fork" && row.agentId === agent && row.child === at.conversation);
  return !!fork && fork.workId === work.id && (at.fork === undefined || at.fork === fork.id);
}

function currentTools(host: World, agent: string, conversation: string) {
  const profile = host.registry.tryGet(agent)?.profile;
  if (!profile) return [];
  const own = host.scopes?.get(profile.scopeId)?.tools ?? profile.tools;
  return narrowTools(own, conversation === MAIN_CONVERSATION ? undefined : host.scopes?.boundTo(conversation, conversationIdFor)?.tools);
}

function ownsGoal(host: World, {agent, conversation, marker}: NonNullable<Lineage["goal"]>) {
  const task = host.tasks?.get(marker.taskId);
  if (marker.verify) return matchesVerification(task, marker, agent, conversation);
  return !!task && task.assigneeId === agent && task.conversation === conversation &&
    sameContinuation(task, marker) && dispatchablePursuit(task);
}

/** The task as this agent's committed work in this conversation, or undefined: whose it is, asked once for both questions below. */
function heldTask(tasks: TaskStore | undefined, id: string, agent: string, conversation: string) {
  const task = tasks?.get(id);
  return task && task.proposedBy === undefined && task.assigneeId === agent && (task.conversation ?? MAIN_CONVERSATION) === conversation ? task : undefined;
}

export function taskCurrent(tasks: TaskStore | undefined, id: string, agent: string, conversation: string) {
  const task = heldTask(tasks, id, agent, conversation);
  return !!task && isLive(task.status);
}

/**
 * Whether an execution that was already let in may go on under this task (INV-3282). The task being counted as done does
 * not end it: an acceptance, or a person's "done", is a fact about the work, and the turn that is finishing it ends by
 * itself. What ends it is the task being let go (dropped), moved to another conversation, or a person's stop: a withdrawn
 * mandate ends what runs under it even on a task already counted done (INV-3284), where the stop drops nothing.
 * Never asked at admission: nothing new starts on a task that has ended (`taskCurrent`).
 */
function taskStillHeld(tasks: TaskStore | undefined, id: string, agent: string, conversation: string) {
  const task = heldTask(tasks, id, agent, conversation);
  return !!task && task.status !== "dropped" && task.mandate?.withdrawn === undefined;
}

export function lineageCurrent(host: World, lineage: Lineage, target: string, admitted = false, at?: Running): boolean {
  if (!lineage.id || !lineage.participants?.length) return false;
  if (lineage.work && !mayAct(host, lineage.work, target, at)) return false;
  if (lineage.scheduledBy) {
    const stamp = lineage.scheduledBy, board = host.bus.workAttention, origin = board?.byId(stamp.id);
    if (!origin || !sameRequest(stamp, origin) || origin.unresolved || origin.status === "cancelled" ||
        board!.cancelled(stamp.id) || board!.epoch(stamp.owner, stamp.conversation) !== stamp.epoch) return false;
  }
  if (lineage.goal && !ownsGoal(host, lineage.goal)) return false;
  if (lineage.task && !(admitted ? taskStillHeld : taskCurrent)(host.tasks, lineage.task.id, lineage.task.agent, lineage.task.conversation)) {
    const { id, agent, conversation, followUp } = lineage.task;
    const card = host.tasks?.get(id);
    if (!followUp || !lineage.work || card?.status !== "done" || card.assigneeId !== agent ||
        (card.conversation ?? MAIN_CONVERSATION) !== conversation || !card.workRoot ||
        !sameRequest(lineage.work, card.workRoot.state) ||
        !card.workRoot.requests?.some(r => r.id === followUp && r.relation === "explicit" && r.selectionTaskId === id)) return false;
  }
  return lineage.participants.every(({agent, box}) => host.registry.has(agent) && host.registry.boxOf(agent).id === box &&
    // The one asked about must be allowed to act; those it descends from must still belong to the request, which a request set
    // aside does not take from them (INV-3482).
    (!lineage.work || !!(agent === target ? mayAct(host, lineage.work, agent, at) : host.bus.workAttention?.member(lineage.work, agent))));
}

export function parentCurrent(host: World, agent: string, scope: ChildScope, at?: Running) {
  if (scope.lineage && (!lineageCurrent(host, scope.lineage, agent, false, at) ||
    scope.lineage.participants.some(parent => host.policy?.isStopped(parent.agent)))) return false;
  const parent = scope.routineParent;
  if (!parent) return true;
  const run = parent.runId && host.routineRunOf?.(parent.conversation, parent.runId);
  return !!run && run.id === parent.runId && run.state === "taken" && run.resources?.active !== false;
}

export interface ExecutionCheck {
  lineage: Lineage;
  automaticRoot?: boolean;
  current(): boolean;
  tools(): readonly string[] | undefined;
}

/** Capture once at admission. Compare again at model return, dispatch and the actual resource call. */
export function bindExecution(host: World, agent: string, conversation: string, inbound: readonly InboundMessage[], id: string, work?: WorkStamp): ExecutionCheck {
  const first = inbound[0]!, scope = first.childScope, prior = scope?.lineage;
  const source = prior?.work ?? first.work ?? work;
  const root = first.routineRunId;
  const parents = prior?.participants ?? [];
  const here = { agent, conversation, box: host.registry.boxOf(agent).id };
  const participants = parents.some(p => p.agent === agent && p.conversation === conversation) ? parents : [...parents, here];
  const lineage: Lineage = {
    ...prior, id: prior?.id ?? id, participants,
    ...(source ? { work: source } : {}),
    ...(first.goal ? { goal: { agent, conversation, marker: first.goal } } : {}),
    ...(first.taskBinding?.role === "executor" && !first.goal && !prior?.task
      ? { task: { agent, conversation, id: first.taskBinding.taskId,
        ...(first.execution?.source === "person" && host.tasks?.get(first.taskBinding.taskId)?.status === "done" ? { followUp:first.id } : {}) } } : {}),
  };
  // Let in once, by the strict reading; after that its own task ending as done does not put it out (INV-3282). The mark is
  // this object's: an execution rebuilt after a restart, or a new one on the same task, is read strictly again.
  let admitted = false;
  const at: Running = { conversation, ...(first.execution?.kind === "derived" && first.execution.source === "child" ? { fork: first.execution.id } : {}) };
  const valid = () => {
    if (scope && !parentCurrent(host, agent, scope, at)) return false;
    if (prior?.work && first.work && !sameRequest(prior.work, first.work)) return false;
    if (root && host.routineRunOf) {
      const run = host.routineRunOf(conversation, root);
      if (!run || run.id !== root || run.state !== "taken" || run.resources?.active === false) return false;
    }
    // Only its own task is read this way: a task it inherited from the execution it derives from is still that one's to hold.
    const current = lineageCurrent(host, lineage, agent, admitted && !prior?.task, at);
    if (current) admitted = true;
    return current;
  };
  const card = lineage.task && host.tasks?.get(lineage.task.id);
  const automaticRoot = !!card?.workRoot?.automatic && !!source && source.taskId === card.id &&
    sameRequest(card.workRoot.state, source) && !prior;
  return { lineage, automaticRoot, current: valid, tools: () => participants.reduce<readonly string[] | undefined>(
    (tools, participant) => narrowTools(tools, currentTools(host, participant.agent, participant.conversation)), scope?.tools) };
}

/** Persist references and the maximum scope, never a live predicate or an approver's credentials. */
export function followScope(context: Pick<ToolContext, "executionCheck" | "childTools" | "caller" | "routineParent" | "routineRunId" | "agent" | "conversation">): ChildScope | undefined {
  if (!context.executionCheck) return undefined;
  const parent = context.routineParent ?? (context.routineRunId
    ? { agentId: context.agent.id, conversation: context.conversation ?? MAIN_CONVERSATION, runId: context.routineRunId } : undefined);
  return { lineage: context.executionCheck.lineage,
    ...(context.childTools ? { tools: [...context.childTools] } : {}),
    ...(context.caller?.userId ? { principalId: context.caller.userId, ...(context.caller.personId !== undefined ? { personId: context.caller.personId } : {}) } : {}),
    ...(context.caller?.orgReader ? { orgReader: context.caller.orgReader } : {}),
    ...(parent ? { routineParent: parent } : {}) };
}

/** Only the owner's explicit schedule can outlive an answer. Callback reminders,
 * peer requests, tasks and routine reminders keep their original lifetime. */
export function scheduleScope(context: Parameters<typeof followScope>[0]) {
  const scope = followScope(context), lineage = scope?.lineage;
  if (!lineage?.work || scope?.routineParent || (lineage.task && !context.executionCheck?.automaticRoot) || lineage.goal || lineage.participants.length !== 1 ||
    lineage.work.owner !== context.agent.id || lineage.work.conversation !== (context.conversation ?? MAIN_CONVERSATION)) return scope;
  const { work, task: _automaticCard, ...refs } = lineage;
  return { ...scope, lineage: { ...refs, scheduledBy: work } };
}

/** A result goes back to the sender, never under the child's worker profile.
 * Restore the run role only in the exact owner's context. */
export function resultScope(scope: ChildScope | undefined, agent: string, conversation: string):
    Pick<InboundMessage, "childScope" | "routineRunId" | "principalId" | "personId" | "orgReader"> {
  if (!scope) return {};
  const { lineage, tools, principalId, personId, orgReader, routineParent: parent } = scope, person = personId !== undefined ? { personId } : {};
  const owner = parent && parent.agentId === agent && parent.conversation === conversation;
  return {
    childScope: { lineage, tools, principalId, ...person, orgReader, ...(parent && !owner ? { routineParent: parent } : {}) },
    ...(owner ? { routineRunId: parent.runId } : {}),
    principalId, ...person, orgReader,
  };
}

export function currentExecution(check?: ExecutionCheck, target?: string) {
  return !check || (check.current() && (target === undefined || toolAllowed(check.tools(), target)));
}
