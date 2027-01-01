/**
 * One decision for the owner of a request at a turn boundary (INV-3091).
 * The durable discriminator is CurrentWork.wait on the root, not another queue.
 * Only the board can prove a scheduled wake or an active continuation.
 * Model output, tool names, and other tasks in the conversation are not inputs.
 */
import { tr } from "../i18n/messages.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import { turnFailedNote } from "./transient.ts";
import { mandateState } from "./mandate.ts";
import { personMessage, type WorkAttention, sameRequest, WORK_WAITS, type CurrentWork, type WorkStamp, type WorkWait } from "../agents/work-attention.ts";
import { actedSince, openWait } from "./task-meaning.ts";
import { dateWakesAssignee } from "./task-wakes.ts";
import type { Task } from "./tasks.ts";

export interface RequestFacts {
  work: WorkStamp;
  how: string;
  now: number;
  confirmation: boolean;
  lacking?: string;
  owed: boolean;
  unfinished: boolean;
  requested: boolean;
}
type Decision =
  | { status: "answered"; reason?: undefined; wait?: undefined }
  | { status: "waiting"; reason: string; wait: WorkWait; onDrain?: CurrentWork["onDrain"] };
type Carrier = Pick<Task, "status" | "history"> & Partial<Task>;

/** One identity and authority check for settlement, task projection and re-dispatch. */
export function ownsRequest(task: Carrier, work: WorkStamp): boolean {
  const root = task.workRoot, state = root?.state;
  return !!state && !root?.cancellation && !state.unresolved && state.status !== "cancelled" &&
    mandateState(task.mandate).state === "valid" && task.status !== "done" && task.status !== "dropped" &&
    sameRequest(state, work) && task.id === work.taskId && task.assigneeId === work.owner &&
    (task.conversation ?? "main") === work.conversation;
}

/**
 * A done card's request, in the one reading every entrance uses (INV-3423): the write that counts the card done, the end of a
 * turn that was running when it was, the drain of work it was owed, and the start after a restart.
 *
 * | fact                                              | the request                                   |
 * | ------------------------------------------------- | --------------------------------------------- |
 * | cancelled, or stopped by a person                 | keeps its cancellation; nothing here touches it |
 * | card done, a turn still runs for it               | left to that turn, which reads the card at its end |
 * | card done, work is still owed to it               | waits for that work, and ends when it has drained |
 * | the same, set aside for another request           | stays set aside, and ends when it has drained |
 * | card done, nothing left                           | answered: the conversation is free            |
 * | card not done                                     | its own lifecycle, as before                  |
 *
 * How the turn itself ended is not part of it: a failure is on the turn's own record and in the exception list, and does not
 * keep a request waiting behind a card that is done and has no Stop. Nor is what the request was waiting for: whether work is
 * owed is asked of the host that counts it (work-owed.ts `owedTo`), by every entrance, and never read off the wait.
 */
export const doneCardDecision = (owed: boolean): Decision =>
  owed ? { status: "waiting", wait: "dependency", reason: "waiting for related work", onDrain: "answered" } : { status: "answered" };

/** Whether the card that carries this request has been counted done, and neither it nor the request was stopped. */
export const cardDone = (task: Carrier | undefined, work: Pick<WorkStamp, "id" | "taskId">): boolean =>
  task?.status === "done" && task.id === work.taskId && task.workRoot?.cancellation === undefined && task.mandate?.withdrawn === undefined &&
  task.workRoot?.state.id === work.id;

/**
 * The done card with its own request settled by that reading, or undefined when there is nothing to write: not done, no
 * request of its own, stopped, running (its turn's), or already as it should be. `owed`: whether related work is still owed
 * to it, as the host counts it. A request set aside for another keeps that word while it is owed something: it holds nothing.
 */
export function settleDoneCard(task: Task, owed: boolean): Task | undefined {
  const root = task.workRoot, state = root?.state;
  if (root === undefined || state === undefined || state.status !== "waiting" || !cardDone(task, state)) return undefined;
  const decision = doneCardDecision(owed);
  if (decision.status === "waiting" && (state.wait === "focus" || (state.wait === decision.wait && state.onDrain === decision.onDrain))) return undefined;
  const { reason: _reason, wait: _wait, onDrain: _onDrain, ...rest } = state;
  const next = decision.status === "answered" ? { ...rest, status: "answered" as const } : { ...rest, status: "waiting" as const, reason: decision.reason, wait: decision.wait, onDrain: decision.onDrain };
  return { ...task, workRoot: { ...root, state: next as CurrentWork } };
}

function registration(work: WorkStamp, task: Carrier | undefined, now: number, immediate: boolean) {
  if (!task || !ownsRequest(task, work) || task.workRoot?.state.status === "answered") return "unavailable";
  // A request for input holds execution. Acceptance of a delivery belongs to review.
  const question = openWait(task);
  if (question?.for === "blocked" && question.on && !task.waitingOn) return "person";
  const parkedDate = task.workRoot?.state.wait === "scheduled" && task.pursuit?.status === "paused" && task.pursuit.pausedReason === "needs_person";
  if (
    task.pursuit &&
    (task.pursuit.workId !== work.id || (!parkedDate && task.pursuit.status !== "active" && task.pursuit.status !== "complete"))
  )
    return "unavailable";
  // A request can have both kinds of receipt. A date still belongs to the request
  // when its agent finishes a slice without asking to run again immediately.
  const active = task.pursuit?.status === "active";
  if (active && immediate) return "plan";
  const date = task.snoozeUntil ?? task.due;
  if (
    task.title &&
    dateWakesAssignee({ ...task, title: task.title }) &&
    date && Date.parse(date) > now && !actedSince(task, date)
  )
    return "scheduled";
  if (active) return "plan";
  return task.workRoot?.automatic && (task.status === "doing" || task.status === "open") ? "eligible" : "unavailable";
}

/** Carry the request that authorised this continuation through the timer, queue and turn ledger.
 * Work IDs can survive a change of generation. Never restamp a delayed wake from current state. */
export interface ContinuationClaim {
  taskId: string;
  workId: string;
  request?: WorkStamp;
}
export function automaticAnswer(task: Task): task is Task & Required<Pick<Task, "pursuit" | "workRoot">> {
  return task.pursuit?.completion === "answer" && task.workRoot?.automatic === true;
}
export function continuationClaim(task: Task): ContinuationClaim {
  const claim = { taskId: task.id, workId: task.pursuit!.workId };
  if (!automaticAnswer(task)) return claim;
  const { id, taskId, generation, epoch, owner, conversation } = task.workRoot.state;
  return { ...claim, request: { id, taskId, generation, epoch, owner, conversation } };
}
export function sameContinuation(task: Task, claim: ContinuationClaim): boolean {
  if (task.id !== claim.taskId || task.pursuit?.workId !== claim.workId) return false;
  if (!automaticAnswer(task)) return !claim.request;
  return !!claim.request && claim.request.id === claim.workId && ownsRequest(task, claim.request);
}

/** Checked before arming, delivering and accepting a slice. The process can die between
 * settling the root and retiring its pursuit. A leftover active flag never overrides the root. */
export function dispatchablePursuit(task: Task): boolean {
  if (task.pursuit?.status !== "active") return false;
  if (!automaticAnswer(task)) return true;
  const state = task.workRoot.state;
  if (registration(state, task, -Infinity, true) !== "plan") return false;
  if (state.status === "running") return true;
  const wait = requestWait(task);
  return wait !== undefined && WORK_WAITS[wait]?.dispatch === true;
}

export const HANDOFF_REASON = "no registered continuation";
const waitFor = (wait: WorkWait, reason: string): Decision => ({ status: "waiting", wait, reason });

/** Re-read after a registration attempt. Success of a tool call alone is not a receipt. */
export function requestOutcome(f: RequestFacts, read: () => Task | undefined, register?: () => boolean): Decision {
  // The card was counted done while this turn ran (accepted, say): the request is read as any done card's is (`doneCardDecision`),
  // however the turn ended.
  if (cardDone(read(), f.work)) return doneCardDecision(f.owed);
  if (f.confirmation || f.how === "waiting_confirmation") return waitFor("confirmation", "waiting for confirmation");
  if (f.lacking) return waitFor("capability", "required tool unavailable: " + f.lacking);
  if (f.how === "failed" || f.how === "model_auth_rejected") return waitFor(f.how, f.how);
  if (f.how === "aborted") return waitFor("interrupted", f.how);
  if (f.how !== "done" && f.how !== "incomplete" && f.how !== "empty_output") return waitFor("execution", f.how);
  const immediate = f.requested || f.how === "incomplete";
  let source = registration(f.work, read(), f.now, immediate);
  if (source === "eligible" && f.unfinished && f.requested && f.how === "done" && register?.()) {
    source = registration(f.work, read(), f.now, immediate);
  }
  if (f.owed)
    return {
      status: "waiting",
      wait: "dependency",
      reason: "waiting for related work",
      onDrain: !f.unfinished && f.how === "done" ? "answered" : source === "plan" && immediate ? "continue" : "reassess",
    };

  if (source === "person") return waitFor("confirmation", "waiting for a reply on the task");
  if (source !== "scheduled" && !f.unfinished && f.how === "done") return { status: "answered" };
  if (source === "scheduled") return waitFor("scheduled", "waiting for task date");
  if (source === "plan" && immediate) return waitFor("plan", "unfinished plan");
  if (f.how === "empty_output") return waitFor("empty_output", f.how);
  if (f.how === "incomplete") return waitFor("execution", f.how);
  return waitFor("handoff", HANDOFF_REASON);
}

/** A pause, a revocation or a legacy snapshot may outlive the registration. Never recreate it on read. */
export function requestWait(task: Carrier): WorkWait | undefined {
  const state = task.workRoot?.state;
  if (state?.status !== "waiting") return undefined;
  // Compatibility only: old ledgers put the machine failure code in reason.
  if (state.wait === "execution" || state.wait === undefined) {
    if (state.reason === "failed" || state.reason === "empty_output" || state.reason === "model_auth_rejected")
      return state.reason;
    if (state.reason === "aborted") return "interrupted";
  }
  if (!state.wait || !Object.hasOwn(WORK_WAITS, state.wait) || WORK_WAITS[state.wait].proof === "event") return state.wait;
  // A due date that passed during downtime is still owed to the task wake sweep.
  return registration(state, task, -Infinity, WORK_WAITS[state.wait].proof === "pursuit") === state.wait ? state.wait : "handoff";
}

export function restoredRequest(task: Carrier, state: CurrentWork): CurrentWork {
  const wait = requestWait(task);
  return wait && wait !== state.wait ? { ...state, wait, ...(wait === "handoff" ? { reason: HANDOFF_REASON } : {}) } : state;
}

/** Only a settled work boundary can mint a retry notice. Renderers consume it as a wire string. */
declare const issued: unique symbol;
export type WorkNotice = "empty_output" & { readonly [issued]: true };

interface TurnBoundary {
  attention?: WorkAttention;
  stamp?: WorkStamp;
  agent: string;
  conversation: string;
  inputs: readonly InboundMessage[];
  cued?: boolean;
  how: string;
  error?: unknown;
  category?: string;
  chinese: boolean;
  facts: (current: CurrentWork) => Omit<RequestFacts, "work">;
  read: (current: CurrentWork) => Task | undefined;
  register: (current: CurrentWork) => boolean;
}

type Resolution = {
  answered?: CurrentWork;
  notice?: { text: string; hostNotice?: WorkNotice };
};

/** The execution reports what happened. Only the owner that won settlement can tell
 * a waiting person to retry. An internal continuation owes assessment, not another
 * human reply. Absent or stale stamps never fall back to the conversation's focus. */
export function settleWorkTurn(t: TurnBoundary): Resolution {
  const { attention, stamp, agent, conversation } = t;
  const direct = t.cued === true || t.inputs.some(m => (personMessage(m) && m.addressed !== false) || m.resumeOf?.personCanAnswer === true);
  // No verdict from an unsolicited reader. In particular, do not turn a
  // missing assessment into a new request for the person to do anything.
  if (!direct && !t.inputs.some(m => m.goal) && !["done", "incomplete", "waiting_confirmation"].includes(t.how)) return {};
  if (stamp) {
    if (!attention || stamp.owner !== agent || stamp.conversation !== conversation || !attention.valid(stamp, agent)) return {};
    const current = attention.byId(stamp.id);
    if (!current) return {};
    const facts = t.facts(current);
    const decision = requestOutcome({ ...facts, work: current, how: !direct && facts.how === "empty_output" ? "incomplete" : facts.how }, () => t.read(current), () => t.register(current));
    if (!attention.finishRunning(stamp, decision.status, decision.reason, decision.wait, decision.status === "waiting" ? decision.onDrain : undefined)) return {};
    // A pre-tool connection loss releases custody (waitHow) but leaves the
    // person without a reply. Releasing custody is not evidence of delivery.
    if (decision.status === "answered") {
      if (direct && t.how === "failed" && facts.how === "done" && !cardDone(t.read(current), current))
        return { answered: current, notice: { text: turnFailedNote(t.error, t.category) } };
      return { answered: current };
    }
    if (t.how === "empty_output" && decision.wait !== "empty_output") return {};
  } else if (t.inputs.some(m => m.work)) return {};
  if (!direct) return {};
  if (t.how === "empty_output") return {
    notice: { text: tr("ui.next.chat.ended.empty", t.chinese ? "zh" : "en"), hostNotice: "empty_output" as WorkNotice },
  };
  if (t.how === "failed" && t.category !== undefined) return { notice: { text: turnFailedNote(t.error, t.category) } };
  return {};
}

export const NOTHING_OWED = "what it waited for ended without a message";

/** Only a prior committed answer permits closing on drain without another assessment. */
export function settleDrainedWork(attention: Pick<WorkAttention, "settle">, work: CurrentWork, now: Date, read: () => Task | undefined): boolean {
  if (work.onDrain !== "answered") {
    const result = requestOutcome({ work, how: "done", now: now.getTime(), owed: false, unfinished: true,
      confirmation: false, requested: work.onDrain === "continue" }, read);
    attention.settle(work, result.status, result.reason, result.wait);
    return false;
  }
  attention.settle(work, "answered", NOTHING_OWED);
  return true;
}

export const COMPUTER_OUT_OF_REACH = "required tool unavailable: Bash";
export function jobAvailabilityChanged(attention: WorkAttention, stamp: WorkStamp, agentId: string, reachable: boolean): void {
  const root = attention.byId(stamp.id);
  if (root === undefined || !sameRequest(root, stamp)) return;
  const waitingOnJobBox = root.unavailable?.some(block => block.participant === agentId && block.tool === "Bash");
  attention.capability(stamp, agentId, "Bash", reachable);
  if (root.status !== "waiting") return;
  if (!reachable && root.wait === "dependency") attention.settle(stamp, "waiting", COMPUTER_OUT_OF_REACH, "capability");
  else if (reachable && root.wait === "capability" && waitingOnJobBox && !attention.byId(stamp.id)?.unavailable?.length) attention.settle(stamp, "waiting", "waiting for related work", "dependency");
}

export function awaitChannelDispatch(attention: WorkAttention, stamp: WorkStamp): void {
  attention.settle(stamp, "waiting", "Awaiting channel dispatch", "execution");
}

export function settleReleasedCard(attention: WorkAttention, work: CurrentWork, task: Task, last: Task["history"][number] | undefined): void {
  if (work.taskId !== task.id) return;
  const stopped = task.mandate?.withdrawn;
  if (stopped !== undefined && task.workRoot?.state.id === work.id) attention.cancel(work, stopped.by, stopped.reason);
  else if (task.status === "dropped" && task.workRoot?.state.id === work.id) attention.cancel(work, last?.by ?? "host", last?.note ?? "stopped on the board");
  else attention.settle(work, "answered");
}
