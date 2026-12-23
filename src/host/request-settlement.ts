/**
 * One decision for the owner of a request at a turn boundary (INV-3091).
 * The durable discriminator is CurrentWork.wait on the root, not another queue.
 * Only the board can prove a scheduled wake or an active continuation.
 * Model output, tool names, and other tasks in the conversation are not inputs.
 */
import { mandateState } from "./mandate.ts";
import { sameRequest, WORK_WAITS, type CurrentWork, type WorkStamp, type WorkWait } from "../agents/work-attention.ts";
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
 * The card's own request, when the card is counted done while that request only waits: over with it, in the same snapshot
 * (INV-3423). A done card whose request still waited held its conversation behind work that had ended, with no Stop on it;
 * written by a listener afterwards, the two could part — a turn still running, another request current, the process ending
 * between the two writes. A request that runs is left to its turn, which reads the card when it ends (`requestOutcome`); a
 * stopped one keeps its cancellation.
 */
export function endRequestWithCard(before: Pick<Task, "status">, after: Task): Task {
  const root = after.workRoot;
  if (after.status !== "done" || before.status === "done" || root === undefined || root.cancellation !== undefined || root.state.status !== "waiting" || root.state.taskId !== after.id) return after;
  const { reason: _reason, wait: _wait, onDrain: _onDrain, ...state } = root.state;
  return { ...after, workRoot: { ...root, state: { ...state, status: "answered" } } };
}

/** Whether the card that carries this request has been counted done: the work is over, whatever the turn was doing. */
const cardDone = (task: Carrier | undefined, work: WorkStamp): boolean =>
  task?.status === "done" && task.id === work.taskId && task.workRoot?.cancellation === undefined && task.workRoot?.state.id === work.id;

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
  // The card was counted done while this turn ran (accepted, say): the request ends with it and is not handed back, or left
  // waiting on a failure, behind a card that has no Stop. Work still owed to it is waited for as before.
  if (!f.owed && cardDone(read(), f.work)) return { status: "answered" };
  if (f.confirmation || f.how === "waiting_confirmation") return waitFor("confirmation", "waiting for confirmation");
  if (f.lacking) return waitFor("capability", "required tool unavailable: " + f.lacking);
  if (f.how === "failed" || f.how === "empty_output" || f.how === "model_auth_rejected") return waitFor(f.how, f.how);
  if (f.how === "aborted") return waitFor("interrupted", f.how);
  if (f.how !== "done" && f.how !== "incomplete") return waitFor("execution", f.how);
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
