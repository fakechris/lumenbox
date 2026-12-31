/**
 * What a person sees of a fork (INV-1667): each child of a conversation, its state, its one-line
 * brief, its last activity, and the chain of one delegation — sent, started, reported, merged.
 *
 * The fork ledger (pending-work.ts, docs/32) is the authority for *whether* a fork's findings
 * reached its parent, and it forgets: it is compacted to nothing whenever nothing is open, because
 * its job is recovery, not history. This is the history beside it — the same forks, keyed by the
 * same ledger id, as events a page and the side door can read after the fact:
 *
 * - `fork.spawned`  the child's brief reached the durable inbox (the Fork tool, after `admitted`)
 * - `fork.started`  the child's first turn began (turn.ts)
 * - `fork.fenced`   the fence refused a withheld tool in the child (the dispatch refusal, docs/32 §2)
 * - `fork.reported` the child's findings came back, with its handoff status
 * - `fork.merged`   the findings are durably the parent's (the ledger's `committed`)
 * - `fork.dropped`  a restart dropped it before that (the ledger's `dropped`)
 *
 * Observation only: nothing here decides, fences or retries anything, and a write that fails is
 * a warning — the fork runs whether or not a person can see it.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appendLine, type LedgerKind } from "./jsonl.ts";
import { Notifier } from "./notifier.ts";
import { pendingWorkPath } from "./pending-work.ts";
import type { ForkMode } from "./worktree-isolation.ts";

export type ForkEventKind =
  | "fork.spawned"
  | "fork.started"
  | "fork.waiting"
  | "fork.resumed"
  | "fork.steered"
  | "fork.cancelled"
  | "fork.fenced"
  | "fork.reported"
  | "fork.handed"
  | "fork.retained"
  | "fork.merged"
  | "fork.dropped";

/** How a child stands, for a person: still going, waiting on approval, finished, stuck, fenced, cancelled, or lost to a restart. */
export type ForkStatus = "running" | "waiting" | "done" | "stuck" | "fenced" | "cancelled" | "dropped";

export interface ForkEvent {
  check?: import("./fork-check.ts").ForkCheck;
  /** On `fork.spawned`, the parent's turn and its tool call that forked (INV-3586). A record only. */
  by?: import("../agents/admitted-message.ts").SpawnPoint;
  causes?: readonly { id: string; forkReceipt?: string }[];
  report?: string;
  /** On `fork.handed`: the report as whoever started the fork is to read it, its own id, and the request it is for when it has one. */
  told?: string;
  reportId?: string;
  workId?: string;
  event: ForkEventKind;
  /** The fork ledger's id (pw-…). */
  id: string;
  at: string;
  /** On `fork.spawned`, who forked, from where, into which conversation, about what, for which task. */
  agentId?: string;
  parent?: string;
  child?: string;
  brief?: string;
  title?: string;
  scope?: string;
  doNotTouch?: string[];
  doneWhen?: string;
  childScope?: import("./child-scope.ts").ChildScope; forwardedRequest?: string;
  /** The routine Run whose turn spawned it (INV-2974): a steer is framed as the routine's delegation by this. */
  routineRunId?: string;
  mode?: ForkMode;
  cwd?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  worktreeRepoRoot?: string;
  worktreeBaseRef?: string;
  worktreeStatus?: string;
  model?: string;
  taskId?: string;
  /** `fork.reported`: the child's handoff status, or `failed`; `fork.merged`: how it was committed; `fork.dropped`: why; `fork.waiting`: approval id. */
  status?: string;
  /** `fork.reported`: the handoff's reason; `fork.fenced`: the tool the fence refused; `fork.waiting`/`fork.cancelled`/`fork.steered`: summary. */
  detail?: string;
  /** `fork.fenced`: which limit refused the tool, as the place that refused it knew it (INV-3472). Absent on older lines. */
  fence?: string;
}

/** One child of a conversation, as the thread picker, the task card and the record show it. */
export interface ForkChild {
  id: string;
  by?: ForkEvent["by"];
  agentId: string;
  parent: string;
  child: string;
  brief: string;
  title?: string;
  scope?: string;
  doNotTouch?: string[];
  doneWhen?: string;
  childScope?: import("./child-scope.ts").ChildScope; forwardedRequest?: string;
  /** The routine Run whose turn spawned it (INV-2974): a steer is framed as the routine's delegation by this. */
  routineRunId?: string;
  mode?: ForkMode;
  cwd?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  worktreeRepoRoot?: string;
  worktreeBaseRef?: string;
  worktreeStatus?: string;
  model?: string;
  waitingFor?: string;
  waitingApprovalId?: string;
  taskId?: string;
  status: ForkStatus;
  handoff?: { status: string; detail?: string };
  /** The latest report is durably the parent's, even if the child left completion unspecified. */
  returned?: true;
  /** The handoff's status word when it reported anything other than done, or the tool the fence refused. */
  reason?: string;
  lastAt: string;
  /** Its latest report as its starter is to read it (`fork.handed`): the fact a turn reads from, whatever became of the message that announced it. */
  handed?: { id: string; at: string; text: string; work?: string };
  /** The chain, oldest first. */
  steps: { event: ForkEventKind; check?: ForkEvent["check"]; at: string; status?: string; detail?: string; fence?: string }[];
}

/** A window on the forks: the newest are kept whole and the oldest fall off; the ledger, not this, is owed every fork. */
export const LEDGER_KIND: LedgerKind = "feed";

/** How many forks the file keeps; older ones are dropped whole when it is rewritten. */
/** A tool's identifier as tools are named here and by MCP servers: letters, digits and `_ . - / :`, at most 128. */
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.\-/:]{0,127}$/;
/** What a refusal is recorded under when the name the model gave is not shaped like one. */
export const UNKNOWN_TOOL = "an unrecognised tool name";
const KEEP_FORKS = 500;
const COMPACT_AT = 4000;

/** How much of a worktree's status the record keeps, and how much of that is its beginning. */
const WORKTREE_STATUS_CHARS = 400;
const WORKTREE_STATUS_HEAD = 100;

/**
 * A worktree's status reads `<branch> @ <path> — <what is in it> (<cleaned | not cleaned: why>)`, and
 * the end is the part a person needs: whether their work is still there, and why it was kept. The
 * path is as long as the machine makes it, so a status over the bound loses its middle — the path,
 * which the record holds whole in `worktreePath` — and never its end (INV-2691).
 */
function boundWorktreeStatus(status: string): string {
  if (status.length <= WORKTREE_STATUS_CHARS) return status;
  return `${status.slice(0, WORKTREE_STATUS_HEAD)}…${status.slice(status.length - (WORKTREE_STATUS_CHARS - WORKTREE_STATUS_HEAD - 1))}`;
}

/** Beside the fork ledger, so whatever moves the ledger (a test's home, an override) moves this with it. */
export function forkEventsPath(ledgerPath = pendingWorkPath()): string {
  return join(dirname(ledgerPath), "fork-events.jsonl");
}

function statusOf(steps: ForkChild["steps"]): Pick<ForkChild, "status" | "reason" | "waitingFor" | "waitingApprovalId" | "handoff" | "returned"> {
  const cancelled = steps.find(step => step.event === "fork.cancelled");
  if (cancelled !== undefined) return { status: "cancelled", ...(cancelled.detail !== undefined ? { reason: cancelled.detail } : {}) };
  if (steps.some(step => step.event === "fork.dropped")) return { status: "dropped" };
  const events = steps.map(step => step.event);
  const lastReportedIdx = events.lastIndexOf("fork.reported");
  const lastResumedIdx = events.lastIndexOf("fork.resumed");
  const lastWaitIdx = events.lastIndexOf("fork.waiting");
  const lastFencedIdx = events.lastIndexOf("fork.fenced");
  const activeAfterReport = lastResumedIdx > lastReportedIdx;
  if (!activeAfterReport) {
    const reported = lastReportedIdx >= 0 ? steps[lastReportedIdx] : undefined;
    const fenced = lastFencedIdx >= 0 && lastFencedIdx >= lastResumedIdx ? steps[lastFencedIdx] : undefined;
    if (reported?.status === "done") return { status: "done" };
    if (fenced !== undefined) return { status: "fenced", ...(fenced.detail !== undefined ? { reason: fenced.detail } : {}) };
    if (reported !== undefined) {
      return {
        status: "stuck",
        ...(reported.status === "unstated" && events.lastIndexOf("fork.merged") > lastReportedIdx ? { returned: true as const } : {}),
        handoff: { status: reported.status ?? "unstated", ...(reported.detail ? { detail: reported.detail } : {}) },
        reason: reported.detail !== undefined ? `${reported.status}: ${reported.detail}` : reported.status ?? "unstated",
      };
    }
  }
  if (lastWaitIdx > lastResumedIdx && lastWaitIdx > lastReportedIdx) {
    const waiting = steps[lastWaitIdx]!;
    return {
      status: "waiting",
      ...(waiting.detail !== undefined ? { reason: waiting.detail, waitingFor: waiting.detail } : {}),
      ...(waiting.status !== undefined ? { waitingApprovalId: waiting.status } : {}),
    };
  }
  return { status: "running" };
}

// Only the host records "stuck" when stop cannot be confirmed. Handoff status
// from a child is restricted to done, partial, blocked or unstated.
export function stopUnconfirmed(fork: Pick<ForkChild, "steps">): boolean {
  return fork.steps.some(step => step.event === "fork.reported" && step.status === "stuck") &&
    !fork.steps.some(step => step.event === "fork.cancelled");
}

export class ForkEvents {
  private readonly path: string | undefined;
  private readonly forks = new Map<string, ForkChild>();
  private readonly byChild = new Map<string, string>();
  private readonly told = new Notifier<[ForkEvent, ForkChild]>(error => this.onWarn(`fork-events: a listener threw (${error instanceof Error ? error.message : String(error)})`));
  private lines = 0;

  constructor(path: string | null = forkEventsPath(), private readonly onWarn: (message: string) => void = () => {}) {
    this.path = path ?? undefined;
    if (this.path === undefined || !existsSync(this.path)) return;
    try {
      const checked: ForkChild["steps"] = [];
      for (const line of readFileSync(this.path, "utf8").split("\n")) {
        if (line.trim() === "") continue;
        this.lines += 1;
        try {
          const event = JSON.parse(line) as ForkEvent;
          if (!event || typeof event !== "object") throw new Error("invalid fork event");
          const step = this.apply(event)?.steps.at(-1);
          if (step?.check) checked.push(step);
        } catch {
          // A lost step may have replaced any earlier report. Compaction removes this
          // damaged line, so it must also remove the checks the line invalidated.
          for (const step of checked) delete step.check;
          checked.length = 0;
        }
      }
    } catch (error) {
      this.onWarn(`fork-events: cannot read ${this.path} (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  /** Called for every event that lands on a known fork, after it is applied. */
  onEvent(listener: (event: ForkEvent, fork: ForkChild) => void): () => void {
    return this.told.on(([event, fork]) => listener(event, fork));
  }

  spawned(
    input: {
      id: string;
      agentId: string;
      parent: string;
      child: string;
      brief: string;
      title?: string;
      scope?: string;
      doNotTouch?: string[];
      doneWhen?: string;
      causes?: ForkEvent["causes"]; by?: ForkEvent["by"]; childScope?: import("./child-scope.ts").ChildScope; forwardedRequest?: string;
      routineRunId?: string;
      mode?: ForkMode;
      cwd?: string;
      worktreePath?: string;
      worktreeBranch?: string;
      worktreeRepoRoot?: string;
      worktreeBaseRef?: string;
      taskId?: string;
    },
    now = new Date()
  ): boolean {
    const brief = input.brief.replace(/\s+/g, " ").trim().slice(0, 120);
    const scope = input.scope ?? (brief !== input.brief.trim() ? input.brief : undefined);
    return this.record({
      event: "fork.spawned", causes: input.causes, ...(input.by?.turnId !== undefined ? { by: input.by } : {}),
      id: input.id,
      agentId: input.agentId,
      parent: input.parent,
      child: input.child,
      brief,
      ...(input.title !== undefined && input.title !== "" ? { title: input.title.slice(0, 120) } : {}),
      ...(scope !== undefined && scope !== "" ? { scope: scope.slice(0, 1000) } : {}),
      ...(input.doNotTouch !== undefined && input.doNotTouch.length > 0 ? { doNotTouch: input.doNotTouch.slice(0, 20) } : {}),
      ...(input.doneWhen !== undefined && input.doneWhen !== "" ? { doneWhen: input.doneWhen.slice(0, 400) } : {}),
      ...(input.childScope ? { childScope: input.childScope } : {}), ...(input.forwardedRequest !== undefined && input.forwardedRequest !== "" ? { forwardedRequest: input.forwardedRequest } : {}),
      ...(input.routineRunId !== undefined ? { routineRunId: input.routineRunId } : {}),
      ...(input.mode !== undefined ? { mode: input.mode } : {}),
      ...(input.cwd !== undefined && input.cwd !== "" ? { cwd: input.cwd.slice(0, 400) } : {}),
      ...(input.worktreePath !== undefined && input.worktreePath !== "" ? { worktreePath: input.worktreePath.slice(0, 400) } : {}),
      ...(input.worktreeBranch !== undefined && input.worktreeBranch !== "" ? { worktreeBranch: input.worktreeBranch.slice(0, 160) } : {}),
      ...(input.worktreeRepoRoot !== undefined && input.worktreeRepoRoot !== "" ? { worktreeRepoRoot: input.worktreeRepoRoot.slice(0, 400) } : {}),
      ...(input.worktreeBaseRef !== undefined && input.worktreeBaseRef !== "" ? { worktreeBaseRef: input.worktreeBaseRef.slice(0, 160) } : {}),
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      at: now.toISOString(),
    }, true);
  }

  /** A turn began in a fork conversation; only its first counts (records model when known). */
  started(agentId: string, child: string, now = new Date(), model?: string): void {
    const fork = this.childOf(agentId, child);
    if (fork === undefined || fork.steps.some(step => step.event === "fork.started")) return;
    this.record({
      event: "fork.started",
      id: fork.id,
      ...(model !== undefined && model !== "" ? { model } : {}),
      at: now.toISOString(),
    });
  }

  /** The child is paused waiting for a person's approval on the parent's surface. */
  waiting(agentId: string, child: string, detail: string, approvalId?: string, now = new Date()): void {
    const fork = this.childOf(agentId, child);
    if (fork === undefined) return;
    this.record({
      event: "fork.waiting",
      id: fork.id,
      detail: detail.slice(0, 240),
      ...(approvalId !== undefined ? { status: approvalId } : {}),
      at: now.toISOString(),
    });
  }

  /** The child resumed after an approval decision or wait ended. */
  resumed(agentId: string, child: string, detail?: string, now = new Date()): void {
    const fork = this.childOf(agentId, child);
    if (fork === undefined) return;
    this.record({
      event: "fork.resumed",
      id: fork.id,
      ...(detail !== undefined ? { detail: detail.slice(0, 240) } : {}),
      at: now.toISOString(),
    });
  }

  /** The parent steered a running child conversation. */
  steered(id: string, detail?: string, now = new Date()): void {
    if (!this.forks.has(id)) return;
    this.record({
      event: "fork.steered",
      id,
      ...(detail !== undefined ? { detail: detail.slice(0, 240) } : {}),
      at: now.toISOString(),
    });
  }

  /** The parent or person cancelled this child conversation. */
  cancelled(id: string, reason?: string, now = new Date()): void {
    if (!this.forks.has(id)) return;
    this.record({
      event: "fork.cancelled",
      id,
      ...(reason !== undefined && reason !== "" ? { detail: reason.slice(0, 240) } : {}),
      at: now.toISOString(),
    });
  }

  /** Lookup one child by its ledger id (pw-…). */
  get(id: string): ForkChild | undefined {
    return this.forks.get(id);
  }

  /** Lookup one child by agent id and child conversation name (`fork/...`). */
  byChildConversation(agentId: string, child: string): ForkChild | undefined {
    return this.childOf(agentId, child);
  }

  /**
   * The fence refused `tool` in a fork conversation. The name is the model's text (a call may name anything, and a
   * gateway call carries its target as an argument), and this record is read to a person and to the parent as the host's
   * own: it keeps the text only when it is shaped like a tool name, and otherwise records that a name was not recognised.
   */
  fenced(agentId: string, child: string, tool: string, fence?: string, now = new Date()): void {
    const fork = this.childOf(agentId, child);
    const detail = TOOL_NAME.test(tool) ? tool : UNKNOWN_TOOL;
    if (fork !== undefined) this.record({ event: "fork.fenced", id: fork.id, detail, ...(fence !== undefined ? { fence } : {}), at: now.toISOString() });
  }

  /** The tools a fork was refused and by which limit, each once, in the order they were first refused: the host's record, not the child's words (INV-3472). */
  fences(id: string): { tool: string; fence?: string }[] {
    const seen = new Map<string, { tool: string; fence?: string }>();
    for (const step of this.forks.get(id)?.steps ?? []) {
      if (step.event !== "fork.fenced" || step.detail === undefined || seen.has(step.detail)) continue;
      seen.set(step.detail, { tool: step.detail, ...(step.fence !== undefined ? { fence: step.fence } : {}) });
    }
    return [...seen.values()];
  }

  retained(id: string, worktreeStatus: string, now: Date): void {
    this.record({ event: "fork.retained", id, worktreeStatus: boundWorktreeStatus(worktreeStatus), at: now.toISOString() });
  }

  reported(id: string, status: string, reason?: string, now = new Date(), worktreeStatus?: string, report?: string, check?: ForkEvent["check"]): void {
    this.record({
      event: "fork.reported", ...(check ? { check } : {}),
      ...(report && this.get(id)?.routineRunId ? { report: report.slice(0, 1200) } : {}),
      id,
      status,
      ...(reason !== undefined ? { detail: reason } : {}),
      ...(worktreeStatus !== undefined && worktreeStatus !== "" ? { worktreeStatus: boundWorktreeStatus(worktreeStatus) } : {}),
      at: now.toISOString(),
    });
  }

  /**
   * The report of a fork that reports by message, as its starter is to read it, for the request it was started under. Written
   * before anybody is told and apart from telling them: a turn of that request reads what it has not read from here.
   * Returns whether it is kept. It is somebody's result and not only history, so it is written before it is believed: one that could not be written is not on this record, in this process or the next.
   */
  handed(id: string, reportId: string, text: string, workId?: string, now = new Date()): boolean {
    return this.forks.has(id) && this.record({ event: "fork.handed", id, reportId, told: text, ...(workId !== undefined ? { workId } : {}), at: now.toISOString() }, true);
  }

  /** Whether the fork's report is on record and it has not been started again since: all that is left to do for it is settle its row. */
  reportStands(id: string): boolean {
    const events = (this.forks.get(id)?.steps ?? []).map(step => step.event);
    return events.lastIndexOf("fork.handed") > Math.max(events.lastIndexOf("fork.resumed"), events.lastIndexOf("fork.steered"), events.lastIndexOf("fork.started"));
  }

  /** The forks of one conversation that have a report on record, oldest report first. A fork has one: reporting again after a steer replaces it. */
  handedIn(agentId: string, parent: string): (ForkChild & { handed: NonNullable<ForkChild["handed"]> })[] {
    return [...this.forks.values()].filter((fork): fork is ForkChild & { handed: NonNullable<ForkChild["handed"]> } => fork.agentId === agentId && fork.parent === parent && fork.handed !== undefined)
      .sort((a, b) => a.handed.at.localeCompare(b.handed.at));
  }

  /** The ledger committed or dropped this id; ids that are not forks (delegates, effects) are ignored. */
  settled(id: string, how: "merged" | "dropped", status: string, now = new Date()): void {
    if (this.forks.has(id)) this.record({ event: how === "merged" ? "fork.merged" : "fork.dropped", id, status, at: now.toISOString() });
  }

  /** Every child an agent forked, in the order they were sent — fork 1 before fork 2. */
  children(agentId: string): ForkChild[] {
    return [...this.forks.values()].filter(fork => fork.agentId === agentId).sort((a, b) => a.steps[0]!.at.localeCompare(b.steps[0]!.at));
  }

  /** The children forked while working a task, oldest first — the order they were sent. */
  ofTask(taskId: string): ForkChild[] {
    return [...this.forks.values()].filter(fork => fork.taskId === taskId).sort((a, b) => a.steps[0]!.at.localeCompare(b.steps[0]!.at));
  }

  /** "分了 N 个子任务，M 个完成" for a task's reply in a chat, or nothing when it forked nothing. */
  tallyLine(taskId: string): string | undefined {
    const forks = this.ofTask(taskId);
    if (forks.length === 0) return undefined;
    const done = forks.filter(fork => fork.status === "done").length;
    const running = forks.filter(fork => fork.status === "running" || fork.status === "waiting").length;
    return `分了 ${forks.length} 个子任务，${done} 个完成${running > 0 ? `，${running} 个仍在进行` : ""}。`;
  }

  private childOf(agentId: string, child: string): ForkChild | undefined {
    const id = this.byChild.get(`${agentId}\u0000${child}`);
    return id === undefined ? undefined : this.forks.get(id);
  }

  private apply(event: ForkEvent): ForkChild | undefined {
    if (typeof event?.id !== "string" || typeof event.event !== "string") return undefined;
    let fork = this.forks.get(event.id);
    if (event.event === "fork.spawned") {
      if (fork !== undefined || event.agentId === undefined || event.child === undefined) return undefined;
      fork = {
        id: event.id, ...(event.by ? { by: event.by } : {}),
        agentId: event.agentId,
        parent: event.parent ?? "main",
        child: event.child,
        brief: event.brief ?? "",
        ...(event.title !== undefined ? { title: event.title } : {}),
        ...(event.scope !== undefined ? { scope: event.scope } : {}),
        ...(event.doNotTouch !== undefined ? { doNotTouch: event.doNotTouch } : {}),
        ...(event.doneWhen !== undefined ? { doneWhen: event.doneWhen } : {}),
        ...(event.childScope ? { childScope: event.childScope } : {}), ...(event.forwardedRequest !== undefined ? { forwardedRequest: event.forwardedRequest } : {}),
        ...(event.routineRunId !== undefined ? { routineRunId: event.routineRunId } : {}),
        ...(event.mode !== undefined ? { mode: event.mode } : {}),
        ...(event.cwd !== undefined ? { cwd: event.cwd } : {}),
        ...(event.worktreePath !== undefined ? { worktreePath: event.worktreePath } : {}),
        ...(event.worktreeBranch !== undefined ? { worktreeBranch: event.worktreeBranch } : {}),
        ...(event.worktreeRepoRoot !== undefined ? { worktreeRepoRoot: event.worktreeRepoRoot } : {}),
        ...(event.worktreeBaseRef !== undefined ? { worktreeBaseRef: event.worktreeBaseRef } : {}),
        ...(event.taskId !== undefined ? { taskId: event.taskId } : {}),
        status: "running",
        lastAt: event.at,
        steps: [],
      };
      this.forks.set(event.id, fork);
      this.byChild.set(`${fork.agentId}\u0000${fork.child}`, fork.id);
    }
    if (fork === undefined) return undefined;
    if (event.model !== undefined && event.model !== "") fork.model = event.model;
    if (event.worktreeStatus !== undefined && event.worktreeStatus !== "") fork.worktreeStatus = event.worktreeStatus;
    if (event.event === "fork.handed" && event.told !== undefined && event.reportId !== undefined) fork.handed = { id: event.reportId, at: event.at, text: event.told, ...(event.workId !== undefined ? { work: event.workId } : {}) };
    fork.steps.push({
      ...(event.check ? { check: event.check } : {}),
      event: event.event, at: event.at, ...(event.status !== undefined ? { status: event.status } : {}),
      ...(event.detail !== undefined ? { detail: event.detail } : {}), ...(event.fence !== undefined ? { fence: event.fence } : {}),
    });
    fork.lastAt = event.at;
    const { status, reason, waitingFor, waitingApprovalId, handoff, returned } = statusOf(fork.steps);
    fork.status = status;
    if (handoff) fork.handoff = handoff; else delete fork.handoff;
    if (returned) fork.returned = true; else delete fork.returned;
    if (reason !== undefined) fork.reason = reason; else delete fork.reason;
    if (waitingFor !== undefined) fork.waitingFor = waitingFor; else delete fork.waitingFor;
    if (waitingApprovalId !== undefined) fork.waitingApprovalId = waitingApprovalId; else delete fork.waitingApprovalId;
    return fork;
  }

  /**
   * `first`: write before applying, and say whether it was kept. That is a fork's creation and its report: a report is
   * somebody's result, and without the creation on disk nothing later written for the fork can be read back as its.
   * Anything else is history: applied, then written when it can be.
   */
  private record(event: ForkEvent, first = false): boolean {
    if (first && !this.write(event)) return false;
    const fork = this.apply(event);
    if (fork === undefined) return false;
    if (!first) this.write(event);
    if (this.path !== undefined && this.lines > COMPACT_AT) {
      try { this.compact(); }
      catch (error) { this.onWarn(`fork-events: cannot compact ${this.path} (${error instanceof Error ? error.message : String(error)})`); }
    }
    this.told.notify([event, fork]);
    return true;
  }

  private write(event: ForkEvent): boolean {
    if (this.path === undefined) return true;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendLine(this.path, JSON.stringify(event));
      this.lines += 1;
      return true;
    } catch (error) {
      this.onWarn(`fork-events: cannot write ${this.path} (${error instanceof Error ? error.message : String(error)})`);
      return false;
    }
  }

  /**
   * Which forks the cleanup below keeps whatever their age, asked once per cleanup. This file began as history, which may be
   * forgotten; it now also holds reports, and one that somebody is still owed is not history yet. The host says which those
   * are (fork-report.ts `owedForks`). A question that cannot be answered keeps the fork.
   */
  holds: () => (fork: ForkChild) => boolean = () => () => false;

  /** Keeps the newest forks whole, and older ones somebody is still owed: a fork's later steps without its `spawned` would be unreadable. */
  private compact(): void {
    const all = [...this.forks.values()].sort((a, b) => a.steps[0]!.at.localeCompare(b.steps[0]!.at)), recent = new Set(all.slice(-KEEP_FORKS));
    let held: (fork: ForkChild) => boolean = () => true;
    try { held = this.holds(); } catch (error) { this.onWarn(`fork-events: cannot tell which old forks are still owed, so all are kept (${error instanceof Error ? error.message : String(error)})`); }
    const kept = all.filter(fork => { if (recent.has(fork)) return true; try { return held(fork); } catch { return true; } });
    for (const fork of this.forks.values()) {
      if (!kept.includes(fork)) { this.forks.delete(fork.id); this.byChild.delete(`${fork.agentId}\u0000${fork.child}`); }
    }
    const lines = kept.flatMap(fork => fork.steps.map(step => JSON.stringify({
      event: step.event, id: fork.id, at: step.at,
      ...(step.event === "fork.spawned"
        ? {
            agentId: fork.agentId,
            parent: fork.parent,
            child: fork.child, ...(fork.by ? { by: fork.by } : {}),
            brief: fork.brief,
            ...(fork.title !== undefined ? { title: fork.title } : {}),
            ...(fork.scope !== undefined ? { scope: fork.scope } : {}),
            ...(fork.doNotTouch !== undefined ? { doNotTouch: fork.doNotTouch } : {}),
            ...(fork.doneWhen !== undefined ? { doneWhen: fork.doneWhen } : {}),
            ...(fork.childScope ? { childScope: fork.childScope } : {}), ...(fork.forwardedRequest !== undefined ? { forwardedRequest: fork.forwardedRequest } : {}),
            ...(fork.routineRunId !== undefined ? { routineRunId: fork.routineRunId } : {}),
            ...(fork.mode !== undefined ? { mode: fork.mode } : {}),
            ...(fork.cwd !== undefined ? { cwd: fork.cwd } : {}),
            ...(fork.worktreePath !== undefined ? { worktreePath: fork.worktreePath } : {}),
            ...(fork.worktreeBranch !== undefined ? { worktreeBranch: fork.worktreeBranch } : {}),
            ...(fork.worktreeRepoRoot !== undefined ? { worktreeRepoRoot: fork.worktreeRepoRoot } : {}),
            ...(fork.worktreeBaseRef !== undefined ? { worktreeBaseRef: fork.worktreeBaseRef } : {}),
            ...(fork.worktreeStatus !== undefined ? { worktreeStatus: fork.worktreeStatus } : {}),
            ...(fork.model !== undefined ? { model: fork.model } : {}),
            ...(fork.taskId !== undefined ? { taskId: fork.taskId } : {}),
          }
        : {}),
      ...(step.check ? { check: step.check } : {}),
      ...(step.status !== undefined ? { status: step.status } : {}),
      ...(step.detail !== undefined ? { detail: step.detail } : {}), ...(step.fence !== undefined ? { fence: step.fence } : {}),
      ...(step.event === "fork.handed" && fork.handed?.at === step.at ? { told: fork.handed.text, reportId: fork.handed.id, ...(fork.handed.work !== undefined ? { workId: fork.handed.work } : {}) } : {}),
    })));
    const temp = `${this.path!}.${process.pid}.tmp`;
    writeFileSync(temp, lines.length > 0 ? `${lines.join("\n")}\n` : "", "utf8");
    renameSync(temp, this.path!);
    this.lines = lines.length;
  }
}
