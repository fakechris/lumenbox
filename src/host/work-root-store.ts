/** Durable root ownership lives on task snapshots; focus is a projection, not another task store. */
import { restoredRequest } from "./request-settlement.ts";
import { requestControls } from "./request-controls.ts";
import { createHash } from "node:crypto";
import { redactText } from "./secret-redaction.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import { isBareContinue } from "../channels/commands.ts";
import { asksToContinue, joinsCurrentRequest, personMessage, type WorkAttention } from "../agents/work-attention.ts";
import { transition } from "./task-transition.ts";
import { isLive, type Task, type TaskStore } from "./tasks.ts";
import type { CancelledWork, CurrentWork, RootPersistence } from "../agents/work-attention.ts";
import { SERVER_ERRORS } from "../i18n/server-errors.ts";
import { notStarted, type ContinuationRefusal, type NotStarted } from "../agents/turn-outcome.ts";

/** A continuation this work's state refuses, as the not-started outcome it is (INV-2850): returned to whoever asked, who reads its code. */
export function continuationRefused(code: ContinuationRefusal): NotStarted {
  return notStarted(code, SERVER_ERRORS[`err.${code}`].join(" / "));
}
export type PreparedMessage = { message: InboundMessage; duplicate?: boolean; admission?: number };
export interface RootRequest {
  id: string;
  hash: string;
  relation: "new" | "continue" | "explicit";
  state: "prepared" | "queued" | "started";
  admission?: number;
  selectionTaskId?: string;
  pendingBrief?: string;
  requestOf?: string;
}
export interface TaskWorkRoot {
  state: CurrentWork;
  cancellation?: CancelledWork;
  automatic?: true;
  requests?: RootRequest[];
  /** A request restored from the record (INV-1808): where it was, and what showed that a person made it. */
  historical?: {
    epoch: number; turnId?: string; sourceIds: string[];
    evidence?: "door" | "heard" | "confirmed"; channel?: string; chatKey?: string; identity?: string;
    /** For `confirmed`: nothing at the door vouched for it, this person did. */
    confirmedBy?: string; confirmedAt?: string;
  };
}
/** Said on a plan nobody was behind, when the host lets go of it. */
export const STRANDED_PLAN = "released: no request was behind this plan, so nobody could finish or stop it";
/**
 * A plan left waiting that nobody can answer: work the host opened for itself (a turn it picked
 * back up after the process ended), with no person's message in it and no goal carrying it on.
 * Recorded as waiting, it refused every routine in its conversation for as long as it stood.
 */
export const strandedPlan = (task: Task): boolean => {
  const state = task.workRoot?.state;
  return !!state && state.status === "waiting" && state.wait === "plan" && state.messages.length === 0 &&
    task.requester === "host" && task.pursuit === undefined && !task.workRoot?.requests?.length;
};
/** A root whose shape can be read at all. One that cannot is left on its task and never loaded (INV-1822). */
const soundRoot = (task: Task): task is Task & { workRoot: TaskWorkRoot } =>
  typeof task.workRoot?.state === "object" && task.workRoot.state !== null;

/**
 * Whose a request is, as its work and its task keep it (INV-3420): the roster person the message's door found, else the name
 * it came under for somebody the roster does not list, else the page nobody signed in to. Written once here; a later
 * message is the same person's when its door found the same id, whoever holds any sign-in by then.
 */
const askerOf = (message: Pick<InboundMessage, "principalId" | "personId">): string => message.personId ?? message.principalId ?? "web";

export class TaskWorkRoots implements RootPersistence {
  private readonly written = new Map<string, string>();
  constructor(
    private readonly tasks: () => readonly Task[],
    private readonly create: TaskStore["create"],
    private readonly write: (task: Task) => void,
    private readonly get: TaskStore["get"],
  ) {}
  admission(focus: WorkAttention) {
    return {
      prepare: (agent: string, message: InboundMessage): PreparedMessage | NotStarted => (personMessage(message) ? this.prepare(agent, message, focus) : { message }),
      committed: (message: InboundMessage, seq: number | undefined) => {
        if (personMessage(message)) this.committed(message, seq);
      },
    };
  }

  hasRequest(taskId: string, id: string): boolean {
    return !!this.get(taskId)?.workRoot?.requests?.some(request => request.id === id);
  }
  load(legacy?: { records: CurrentWork[]; cancellations: CancelledWork[] }) {
    const recordsWithRevocations = [
      ...(legacy?.records ?? []),
      ...(legacy?.cancellations ?? [])
        .filter(row => !legacy?.records.some(state => state.id === row.id))
        .map(row => ({
          ...row,
          status: "cancelled" as const,
          unresolved: true as const,
          messages: row.sourceMessages ?? [row.id],
          peers: row.participants.filter(id => id !== row.owner),
          awaiting: [],
        })),
    ];
    for (const state of recordsWithRevocations) {
      const recorded = this.tasks().find(task => soundRoot(task) && task.workRoot.state.id === state.id);
      if (recorded) {
        const cancelled = legacy?.cancellations.find(row => row.id === state.id);
        if (cancelled && !recorded.workRoot!.cancellation)
          this.write({
            ...recorded,
            workRoot: { ...recorded.workRoot!, state: { ...recorded.workRoot!.state, status: "cancelled" }, cancellation: cancelled },
          });
        continue;
      }
      const task = this.tasks().find(
        task =>
          task.id === state.taskId &&
          task.assigneeId === state.owner &&
          (task.conversation ?? "main") === state.conversation &&
          !task.workRoot,
      );
      const cancellation = legacy?.cancellations.find(row => row.id === state.id);
      if (task) this.write(followRoot({ ...task, workRoot: { state, cancellation } }));
      else {
        const made = this.create({
          title: "Recovered work: " + state.id,
          requester: "host",
          assigneeId: state.owner,
          conversation: state.conversation,
          origin: { kind: "internal", workId: state.id },
          durable: true,
          workRoot: { state: { ...state, unresolved: true }, cancellation },
        });
        if (made && followRoot(made) !== made) this.write(followRoot(made));
      }
    }
    const records: CurrentWork[] = [],
      cancellations: CancelledWork[] = [];
    for (const held of this.tasks())
      if (soundRoot(held)) {
        const task = strandedPlan(held) ? this.release(held) : held;
        const state = restoredRequest(task, task.workRoot.state);
        // Reconcile older active answer pursuits with the same transition used on a live wait.
        if (state.status === "waiting" && task.pursuit?.completion === "answer" && task.pursuit.status === "active") {
          const snapshot = { ...task, workRoot: { ...task.workRoot, state } };
          const projected = followRoot(snapshot);
          if (projected !== snapshot) this.write(projected);
        }
        records.push(state);
        if (task.workRoot.cancellation) cancellations.push(task.workRoot.cancellation);
        this.written.set(task.id, JSON.stringify(task.workRoot));
      }
    return { records, cancellations };
  }
  /** Ends a stranded plan where it is recorded, so the conversation it held is open again when the host starts. */
  private release(task: Task & { workRoot: TaskWorkRoot }): Task & { workRoot: TaskWorkRoot } {
    const { wait: _wait, ...state } = task.workRoot.state;
    // Whether the card ends with its plan is the transition's rule (task-transition.ts): an open or running one does.
    const moved = transition(task, { door: "release", note: STRANDED_PLAN }, "host", new Date());
    const closed = "refused" in moved ? {} : moved.task;
    const released = { ...task, ...closed, workRoot: { ...task.workRoot, state: { ...state, status: "answered" as const, reason: STRANDED_PLAN } } };
    this.write(released);
    return released;
  }
  save(records: readonly CurrentWork[], cancellations: readonly CancelledWork[]) {
    const tasks = new Map(this.tasks().map(task => [task.id, task]));
    const revoked = new Map(cancellations.map(row => [row.id, row]));
    for (const state of records) {
      let task = state.taskId ? tasks.get(state.taskId) : undefined;
      // A request that is over and whose record has since been retired is not given a new one to live on.
      if (!task && state.taskId !== undefined && (state.status === "answered" || state.status === "cancelled")) continue;
      if (!task) {
        task = this.create({
          title: "Host work: " + state.id,
          requester: "host",
          assigneeId: state.owner,
          conversation: state.conversation,
          origin: { kind: "internal", workId: state.id },
          durable: true,
          workRoot: { state, cancellation: revoked.get(state.id) },
        });
        if (!task) throw new Error("Work root could not be persisted");
        state.taskId = task.id;
        tasks.set(task.id, task);
      }
      state.principal ??= task.requester;
      if (task.workRoot && task.workRoot.state.id !== state.id) throw new Error("A task already has another work root");
      const workRoot: TaskWorkRoot = {
        ...task.workRoot,
        state,
        ...(revoked.has(state.id) ? { cancellation: revoked.get(state.id)! } : {}),
      };
      const value = JSON.stringify(workRoot);
      if (this.written.get(task.id) === value) continue;
      this.write(followRoot({ ...task, workRoot: structuredClone(workRoot) }));
      this.written.set(task.id, value);
    }
  }
  /** A door that prepares its card first must reject bare continuations before opening a new task. */
  checkIncomingContinuation(text: string, agentId: string, conversation: string, principal: string, focus: WorkAttention): NotStarted | undefined {
    return isBareContinue(text) ? this.checkPreviousContinuation(focus.get(agentId, conversation), principal, focus) : undefined;
  }

  private checkPreviousContinuation(previous: CurrentWork | undefined, principal: string, focus: WorkAttention): NotStarted | undefined {
    if (!previous || (previous.principal ?? "web") !== principal) return undefined;
    if (previous.status === "cancelled" || focus.cancelled(previous.id))
      return continuationRefused("goal-resume-stopped");
    const task = previous.taskId === undefined ? undefined : this.get(previous.taskId);
    if (task?.mandate?.withdrawn) return continuationRefused("work-continue-withdrawn");
    if (task?.pursuit?.completion === "answer" && task.pursuit.status === "paused" && task.pursuit.pausedReason !== "needs_person")
      return continuationRefused("work-continue-paused");
    return undefined;
  }

  prepareChannelTask(taskId: string, id: string, text: string, identity: string, principalId: string, requestOf: string | undefined, focus: WorkAttention): NotStarted | undefined {
    const task = this.get(taskId);
    if (!task?.assigneeId) throw new Error("No agent admitted to this request");
    const prepared = this.prepare(task.assigneeId, {
      id, requestOf, text, fromId: "user", fromName: identity, principalId, conversation: task.conversation, steerable: false,
      taskBinding: { taskId, role: "executor" }, priority: false, receivedAt: new Date().toISOString(),
    }, focus);
    if ("how" in prepared) return prepared;
    if (prepared.message.work) focus.settle(prepared.message.work, "waiting", "Awaiting channel dispatch", "execution");
    return undefined;
  }

  prepare(
    agentId: string,
    message: InboundMessage,
    focus: WorkAttention,
  ): PreparedMessage | NotStarted {
    const conversation = message.conversation ?? "main",
      tasks = this.tasks();
    const hash = createHash("sha256")
      .update(JSON.stringify([agentId, conversation, message.principalId ?? "web", message.text, message.workRelation ?? null]))
      .digest("hex");
    for (const task of tasks) {
      const request = task.workRoot?.requests?.find(row => row.id === message.id);
      if (!request) continue;
      if (request.hash !== hash) throw new Error("An admitted message id cannot identify different content or authority");
      const state = task.workRoot!.state;
      if (focus.cancelled(state.id)) throw new Error("This work was cancelled; begin a new request explicitly");
      if (request.state === "prepared") this.focus(state, focus);
      return {
        message: {
          ...message,
          work: state,
          taskBinding: {
            taskId: request.selectionTaskId ?? task.id,
            role: "executor",
          },
        },
        duplicate: request.state !== "prepared",
        admission: request.admission,
      };
    }
    const selected = message.taskBinding
      ? tasks.find(row => row.id === message.taskBinding!.taskId)
      : tasks.find(row => row.sourceMessageId === message.id);
    if (
      message.taskBinding &&
      (!selected || selected.assigneeId !== agentId || (selected.conversation ?? "main") !== conversation || selected.proposedBy)
    )
      throw new Error("The selected task is not admitted to this execution context");
    const explicit = message.work ? focus.byId(message.work.id) : selected?.workRoot?.state;
    if (message.work && (!explicit || !focus.valid(message.work, agentId)))
      throw new Error("The explicitly continued work is not executable");
    if (selected?.sourceMessageId === message.id && (selected.status === "done" || selected.status === "dropped"))
      return { message, duplicate: true };
    if (selected?.workRoot?.historical && selected.sourceMessageId === message.id) return { message, duplicate: true };
    if (explicit?.principal && explicit.principal !== askerOf(message))
      throw new Error("The work belongs to another principal; admit a separate request");
    const previous = focus.get(agentId, conversation);
    const requested = asksToContinue(message);
    const refused = requested && !explicit ? this.checkPreviousContinuation(previous, askerOf(message), focus) : undefined;
    if (refused) return refused;
    let continuing =
      explicit && focus.valid(explicit, agentId)
        ? explicit
        : !selected &&
            previous &&
            joinsCurrentRequest(message, previous) &&
            focus.valid(previous, agentId) &&
            (previous.principal ?? "web") === askerOf(message)
          ? previous
          : undefined;
    if (message.workRelation === "continue" && !continuing)
      throw new Error("There is no live work to continue; select new work explicitly");
    let task = tasks.find(row => row.id === continuing?.taskId) ?? selected;
    // The board can close a task before focus observes the settlement. A new
    // human admission cannot inherit that terminal execution by proximity.
    if (task && task === selected && task.status === "done" && !requested && !message.work) {
      // A new request explicitly attached to an old result keeps its history,
      // but starts a new generation. No old callback is renewed.
      continuing = undefined;
    } else if (task && !isLive(task.status)) {
      if (selected || message.work || requested) return continuationRefused("goal-resume-stopped");
      continuing = undefined;
      task = undefined;
    }
    if (task?.pursuit?.completion === "answer" && task.pursuit.status === "paused" && task.pursuit.pausedReason !== "needs_person") {
      if (selected || message.work || requested)
        return continuationRefused("work-continue-paused");
      // An unrelated request must not inherit the paused pursuit or spend its allowance.
      continuing = undefined;
      task = undefined;
    }
    const rootId = continuing?.id ?? selected?.workRoot?.state.id ?? selected?.pursuit?.workId ?? message.id;
    if (focus.cancelled(rootId) || selected?.mandate?.withdrawn) throw new Error("This work was cancelled; begin a new request explicitly");
    const state: CurrentWork = continuing
      ? {
          ...continuing,
          status: "waiting",
          messages: [...new Set([...continuing.messages, message.id])].slice(-128),
        }
      : {
          id: rootId,
          owner: agentId,
          conversation,
          generation: Math.max(focus.generation(agentId, conversation), selected?.workRoot?.state.generation ?? 0) + 1,
          epoch: focus.epoch(agentId, conversation),
          isolated: !selected?.pursuit,
          principal: askerOf(message),
          status: "waiting",
          reason: "queued",
          wait: "queue",
          messages: [message.id],
          peers: [],
          awaiting: [],
        };
    if (state.owner !== agentId || state.conversation !== conversation)
      throw new Error("A human request cannot assume another work owner's authority");
    const request: RootRequest = {
      id: message.id,
      hash,
      ...(!message.synthetic && personMessage(message) ? { pendingBrief: redactText(message.text) } : {}),
      relation: continuing ? "continue" : task ? "explicit" : "new",
      state: "prepared",
      ...(message.requestOf ? { requestOf: message.requestOf } : {}),
      ...(selected ? { selectionTaskId: selected.id } : {}),
    };
    const workRoot: TaskWorkRoot = {
      state,
      requests: [...(task?.workRoot?.requests ?? []), request],
      ...(task?.workRoot?.automatic || (task?.sourceMessageId === message.id && !task.pursuit) ? { automatic: true } : {}),
    };
    const { title, fields: constraints } = requestControls(message.text, task);
    if (!task) {
      workRoot.automatic = true;
      task = this.create({
        ...constraints,
        title: redactText(title).slice(0, 180) || "User request",
        description: redactText(message.text),
        requester: askerOf(message),
        sourceMessageId: message.id,
        assigneeId: agentId,
        conversation,
        origin: { kind: "user", workId: state.id },
        durable: true,
        workRoot,
      });
    } else {
      state.taskId = task.id;
      this.write({ ...task, ...constraints, workRoot: structuredClone(workRoot) });
    }
    if (!task) throw new Error("The user request could not be recorded");
    const recorded = this.tasks().find(row => row.id === task!.id)!.workRoot!.state;
    this.focus(recorded, focus);
    return {
      message: {
        ...message,
        ...(!continuing && previous ? { steerable: false } : {}),
        work: recorded,
        taskBinding: { taskId: selected?.id ?? task.id, role: "executor" },
      },
    };
  }
  private focus(state: CurrentWork, focus: WorkAttention): void {
    focus.project(state, true, false);
  }

  recover(
    agentId: string,
    record: {
      source: string;
      conversation: string;
      epoch: number;
      turnId?: string;
      text: string;
      sourceIds: string[];
      evidence: "door" | "heard" | "confirmed";
      principal?: string; channel?: string; chatKey?: string; identity?: string;
      confirmedBy?: string; confirmedAt?: string;
    },
  ) {
    // Who asked is what the evidence says and nothing more: an unknown principal is left unknown, not called "web".
    const requester = record.principal ?? (record.channel !== undefined ? `${record.channel}:${record.identity}` : "unverified");
    const existing = this.tasks().find(
      task =>
        task.sourceMessageId === record.source ||
        (task.workRoot?.state.id === record.source && task.assigneeId === agentId && (task.conversation ?? "main") === record.conversation),
    );
    if (existing?.workRoot && !existing.workRoot.state.unresolved) return existing;
    const state: CurrentWork = {
      id: record.source,
      owner: agentId,
      conversation: record.conversation,
      generation: 0,
      epoch: record.epoch,
      ...(record.principal !== undefined ? { principal: record.principal } : {}),
      status: "waiting",
      reason: "Historical request; execution and completion unverified",
      messages: record.sourceIds,
      peers: [],
      awaiting: [],
      unresolved: true,
    };
    const workRoot: TaskWorkRoot = {
      ...existing?.workRoot,
      state,
      automatic: true,
      historical: {
        epoch: record.epoch,
        turnId: record.turnId,
        sourceIds: record.sourceIds,
        evidence: record.evidence,
        ...(record.channel !== undefined ? { channel: record.channel, chatKey: record.chatKey, identity: record.identity } : {}),
        ...(record.confirmedBy !== undefined ? { confirmedBy: record.confirmedBy, confirmedAt: record.confirmedAt } : {}),
      },
    };
    const title = record.text.split("\n")[0]!.slice(0, 180) || "Historical user request";
    if (!existing)
      return this.create({
        title,
        description: record.text,
        requester,
        sourceMessageId: record.source,
        assigneeId: agentId,
        conversation: record.conversation,
        origin: { kind: "user", workId: record.source },
        durable: true,
        workRoot,
      });
    state.taskId = existing.id;
    this.write({
      ...existing,
      title,
      description: record.text,
      sourceMessageId: record.source,
      origin: { kind: "user", workId: record.source },
      workRoot,
    });
    return this.tasks().find(task => task.id === existing.id);
  }
  committed(message: InboundMessage, admission: number | undefined) {
    const task = this.tasks().find(row => row.id === message.work?.taskId);
    if (!task?.workRoot) return;
    this.write({
      ...task,
      workRoot: {
        ...task.workRoot,
        requests: task.workRoot.requests?.map(row => (row.id === message.id ? { ...row, state: "queued", admission } : row)),
      },
    });
  }
  started(ids: readonly string[]) {
    const wanted = new Set(ids);
    for (const task of this.tasks())
      if (task.workRoot?.requests?.some(row => wanted.has(row.id) && row.state !== "started"))
        this.write({
          ...task,
          workRoot: {
            ...task.workRoot,
            requests: task.workRoot.requests.map(row => (wanted.has(row.id) ? { ...row, state: "started" } : row)),
          },
        });
  }
}

/** Execution is distinct from business acceptance; all read faces share this projection. */
export function workRootSummary(task: Pick<Task, "workRoot">) {
  const root = task.workRoot;
  if (!root) return undefined;
  const { state } = root;
  const phase = root.cancellation
    ? "cancelled"
    : state.unresolved
      ? "unresolved"
      : state.status === "waiting"
        ? state.wait === "queue"
          ? "queued"
          : state.wait === "interrupted"
            ? "interrupted"
            : "waiting"
        : state.status;
  return {
    id: state.id,
    taskId: state.taskId,
    phase,
    reason: state.reason,
    generation: state.generation,
    epoch: state.epoch,
    automatic: root.automatic === true,
  };
}

/**
 * The board status a root's transition requires (docs/99 §4). A request that started is not "open",
 * and one a person stopped is not still on the board: the root is where those facts are observed, so
 * the card follows it here, in the one place a root is written, instead of every reader correcting
 * for a status nobody moved. What somebody said of the card — blocked, in review, done — stands, and
 * a goal's card follows its pursuit.
 */
export function followRoot(task: Task, now: Date = new Date()): Task {
  // Which status follows which phase is the transition's table (ROOT_FOLLOWS, task-transition.ts); a card it leaves alone is returned as it came.
  const moved = transition(task, { door: "root", phase: workRootSummary(task)?.phase }, "host", now);
  return "refused" in moved ? task : moved.task;
}
