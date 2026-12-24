/**
 * What a tool result may ask the harness to do (INV-861).
 *
 * Before this an extension could only answer in text, so anything with a lifecycle — ask the
 * person first and then continue, start something that finishes later, come back to it tomorrow —
 * had to be written into the core per extension, or left to the model to remember. The harness now
 * reads a short, closed list of **effects** from a result and does them itself:
 *
 * - `pause_turn` — puts a confirmation in front of the person (the ordinary approval card and chat
 *   push, `Policy.requestConfirmation`). When they answer, the harness calls the extension's
 *   host-only `resumeTool` with `{ ...resumeInput, approved }` and delivers what it returns. The
 *   agent is told to stop and wait; it does not retry anything.
 * - `background_job` — the extension started work that finishes later. `api.jobDone` delivers the
 *   result to the agent that started it; after a restart the harness calls `resumeTool` with
 *   `{ jobId, recovering: true }` so the extension can pick the job back up.
 * - `reminder` — delivered to the agent as a system note at or after `at`. The record is the one a
 *   member's own `Reminder` tool writes (reminders.ts, INV-1878), so both count towards one limit
 *   and both show on the automations page; only a member's may name a chat to report to.
 *
 * Each is written to the pending-work ledger before the agent hears it was accepted, and settled
 * once delivered, so a restart neither loses one nor delivers it twice in silence. Anything outside
 * the list is dropped with a log line: an effect is never code. The shape comes from Manus Cue's
 * addon results (`job_start`, `agent_pause`, …); the machinery is ours — approvals, pending work,
 * the inbox — because every piece of it already existed.
 */

import { delegationIn } from "../agents/work-attention.ts";
import { type ApprovalEnding, unallowedWords, unreachable } from "./approval-ending.ts";
import { sameRequest, type WorkStamp } from "../agents/work-attention.ts";
import type { Phrase } from "./activity-phrase.ts";
import type { McpManager, ToolEffect } from "./mcp.ts";
import { MCP_SEPARATOR } from "./mcp.ts";
import type { OpenFork, PendingWork } from "./pending-work.ts";
import type { PendingApproval } from "./policy.ts";
import { MAX_REMINDER_MS, owedReminder, type Reminder, setReminder } from "./reminders.ts";
import { askedInRoutine } from "./policy-describe.ts";

/** Reads effects from a tool's raw result, keeping only well-formed members of the closed set. */
export function parseEffects(raw: unknown): { effects: ToolEffect[]; problems: string[] } {
  const effects: ToolEffect[] = [];
  const problems: string[] = [];
  if (raw === undefined) return { effects, problems };
  if (!Array.isArray(raw)) return { effects, problems: ["effects must be a list"] };
  for (const entry of raw) {
    const item = (entry ?? {}) as Record<string, unknown>;
    const text = (key: string) => (typeof item[key] === "string" ? (item[key] as string).trim() : "");
    switch (item.type) {
      case "pause_turn":
        if (text("reason") === "" || text("resumeTool") === "") problems.push("pause_turn needs a reason and a resumeTool");
        else
          effects.push({
            type: "pause_turn",
            reason: text("reason"),
            resumeTool: text("resumeTool"),
            ...(item.resumeInput !== null && typeof item.resumeInput === "object" && !Array.isArray(item.resumeInput)
              ? { resumeInput: item.resumeInput as Record<string, unknown> }
              : {}),
          });
        break;
      case "background_job":
        if (text("jobId") === "" || text("resumeTool") === "") problems.push("background_job needs a jobId and a resumeTool");
        else effects.push({ type: "background_job", jobId: text("jobId"), resumeTool: text("resumeTool"), ...(text("brief") !== "" ? { brief: text("brief") } : {}) });
        break;
      case "reminder":
        if (text("text") === "" || text("at") === "") problems.push("reminder needs text and at");
        else effects.push({ type: "reminder", text: text("text"), at: text("at") });
        break;
      default:
        problems.push(`unknown effect ${JSON.stringify(item.type ?? null)} ignored`);
    }
  }
  return { effects, problems };
}

type Scope = import("./child-scope.ts").ChildScope;
export interface EffectsDeps {
  current?: (agent: string, scope: Scope) => boolean;
  returnFor?: (agentId:string,conversation:string,workId:string,delegation?:string) => import("../agents/work-attention.ts").WorkReturn | undefined;
  isCancelled?: (workId: string) => boolean;
  pendingWork: PendingWork;
  policy: {
    requestConfirmation(input: { returnTo?: import("../agents/work-attention.ts").WorkReturn; principalId?: string | undefined; personId?: string | undefined; agentId: string; agentName: string;
      description: string; action?: string; phrase?: Phrase; taskLevel?: 1 | 2 | 3 | 4 | 5; turnId?: string }): PendingApproval;
    pending(): PendingApproval[];
  };
  mcp: () => McpManager | undefined;
  /** Queues a system note durably in the conversation; returns whether it was admitted. */
  deliver: (agentId: string, text: string, conversation: string, related?: string | WorkStamp, scope?: Scope, taskId?: string) => boolean;
  /**
   * Runs a member's turn on a reminder that names a chat and reports what it said there — the
   * routine's report door, so nothing reaches a person by a second way. Absent, such a reminder is
   * delivered as a note like any other.
   */
  report?: (reminder: Reminder & { chat: string }, scope?: Scope) => Promise<void>;
  log?: (line: string) => void;
  now?: () => Date;
}

/** What applying a result's effects produced: a line for the model, and the approval a pause opened. */
export interface Applied {
  notes: string[];
  approval?: { id: string };
}

function serverOf(tool: string): string {
  const at = tool.indexOf(MCP_SEPARATOR);
  return at > 0 ? tool.slice(0, at) : "";
}

export class Effects {
  constructor(private readonly deps: EffectsDeps) {}

  private log(line: string): void {
    this.deps.log?.(line);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** The callback a result names, prefixed with the result's own server, if it is one only the harness may call. */
  private callback(tool: string, bare: string): string | undefined {
    const full = `${serverOf(tool)}${MCP_SEPARATOR}${bare}`;
    return this.deps.mcp()?.isHostOnly(full) === true ? full : undefined;
  }

  /**
   * Acts on the effects of one tool result. `tool` is the prefixed name that returned them; a
   * callback it names must be a host-only tool of the same server — a result cannot aim the
   * harness at another server's tools, or at a tool the model could call itself.
   */
  apply(input: { scope?: Scope; agentId: string; agentName: string; conversation: string; workId?: string; principalId?: string | undefined; personId?: string | undefined;
    taskLevel?: 1 | 2 | 3 | 4 | 5; turnId?: string; tool: string; effects: readonly ToolEffect[] }): Applied {
    const applied: Applied = { notes: [] };
    if (input.workId && this.deps.isCancelled?.(input.workId)) return { notes: ["Work cancelled; no follow-up effects were admitted."] };
    for (const effect of input.effects) {
      switch (effect.type) {
        case "pause_turn": {
          if (applied.approval !== undefined) {
            applied.notes.push("[A second pause in one result was ignored: one confirmation at a time.]");
            continue;
          }
          const resume = this.callback(input.tool, effect.resumeTool);
          if (resume === undefined) {
            this.log(`${input.tool}: pause_turn names ${effect.resumeTool}, which is not a host-only tool of its server; ignored`);
            applied.notes.push(`[The tool asked to pause for a confirmation but named no valid callback; nothing is waiting.]`);
            continue;
          }
          const approval = this.deps.policy.requestConfirmation({
            agentId: input.agentId,
            principalId: input.principalId, personId: input.personId, ...(input.taskLevel !== undefined ? { taskLevel: input.taskLevel } : {}), ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
            agentName: input.agentName, ...askedInRoutine(input.conversation), ...(input.workId ? {returnTo:this.deps.returnFor?.(input.agentId,input.conversation,input.workId,delegationIn(input.scope?.lineage?.work,input.workId))} : {}),
            description: effect.reason,
            action: `continue ${input.tool} once you answer`,
            phrase: { en: `continue ${input.tool} once you answer`, zh: `继续 ${input.tool}（你回答之后）` }, // what the card and the Needs you title say in each language (INV-2883)
          });
          this.deps.pendingWork.prepare({
            agentId: input.agentId,
            kind: "pause", workId: input.workId,
            parent: input.conversation,
            child: resume,
            brief: effect.reason,
            data: { scope: input.scope, approvalId: approval.id, reason: effect.reason, resumeInput: effect.resumeInput ?? {}, agentName: input.agentName },
          });
          applied.approval = { id: approval.id };
          applied.notes.push(
            `[Waiting for the person to confirm: "${effect.reason}". End your turn now. When they answer, the ` +
              `result comes back to you by itself — do not ask again and do not retry.]`
          );
          break;
        }
        case "background_job": {
          const resume = this.callback(input.tool, effect.resumeTool);
          if (resume === undefined) {
            this.log(`${input.tool}: background_job names ${effect.resumeTool}, which is not a host-only tool of its server; ignored`);
            applied.notes.push(`[The tool reported a background job but named no valid recovery callback; it is not tracked.]`);
            continue;
          }
          this.deps.pendingWork.prepare({
            agentId: input.agentId,
            kind: "ext-job", workId: input.workId,
            parent: input.conversation,
            child: `${serverOf(input.tool)}:${effect.jobId}`,
            brief: effect.brief ?? effect.jobId,
            data: { scope: input.scope, jobId: effect.jobId, server: serverOf(input.tool), resumeTool: resume, brief: effect.brief ?? effect.jobId },
          });
          applied.notes.push(`[Background job ${effect.jobId} is running; its result is delivered to you when it finishes. Do not wait for it or poll.]`);
          break;
        }
        case "reminder": {
          const at = new Date(effect.at);
          const now = this.now();
          if (Number.isNaN(at.getTime()) || at.getTime() - now.getTime() > MAX_REMINDER_MS) {
            applied.notes.push(`[The reminder was not set: "${effect.at}" is not a time within a year.]`);
            continue;
          }
          const set = setReminder(this.deps.pendingWork, { scope: input.scope, agentId: input.agentId, conversation: input.conversation, text: effect.text, due: at, tool: input.tool, now });
          applied.notes.push(set.ok ? `[Reminder set for ${at.toISOString()}.]` : `[The reminder was not set: ${set.reason}.]`);
          break;
        }
      }
    }
    return applied;
  }

  private openOf(kind: OpenFork["kind"]): OpenFork[] {
    return this.deps.pendingWork.open().filter(work => work.kind === kind && !(work.workId && this.deps.isCancelled?.(work.workId)));
  }

  /**
   * A person answered an approval. If a `pause_turn` is waiting on it, the harness calls the
   * extension's callback and delivers what it said; returns whether one was. Told before the
   * record is settled, so a crash in between costs a repeated note rather than a lost one.
   */
  async settleApproval(approvalId: string, ending: ApprovalEnding): Promise<boolean> {
    // Every pause waiting on it: identical reasons share one approval, and each pause keeps its own
    // callback and input.
    const pauses = this.openOf("pause").filter(work => work.data?.approvalId === approvalId);
    for (const pause of pauses) await this.settlePause(pause, ending);
    return pauses.length > 0;
  }

  private active(row: OpenFork) {
    const scope = row.data?.scope as Scope | undefined;
    if (scope && !this.deps.current?.(row.agentId, scope)) {
      this.deps.pendingWork.commit([{ id: row.id, how: "late", why: "Parent execution no longer active" }], this.now());
      return false;
    }
    return this.deps.pendingWork.resourceAllowed(row.id);
  }

  private async settlePause(pause: OpenFork, ending: ApprovalEnding): Promise<void> {
    if (!this.active(pause)) return;
    // The extension's callback is told yes or no; the agent is told how the no came about.
    const approved = ending.how === "allowed";
    const reason = String(pause.data?.reason ?? pause.brief);
    let text: string;
    let failed = false;
    try {
      const mcp = this.deps.mcp();
      if (mcp === undefined) throw new Error("no tool servers are loaded");
      const result = await mcp.callFromHost(pause.child, { ...((pause.data?.resumeInput as Record<string, unknown>) ?? {}), approved });
      text = result.text;
      if (!this.active(pause)) return;
      const follow = this.apply({ scope: pause.data?.scope as Scope | undefined,
        agentId: pause.agentId, agentName: String(pause.data?.agentName ?? ""), conversation: pause.parent, workId: pause.workId, tool: pause.child, effects: result.effects ?? [] });
      if (follow.notes.length > 0) text = `${text}\n${follow.notes.join("\n")}`;
    } catch (error) {
      failed = true;
      text = `The follow-up could not run: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (!this.active(pause)) return;
    const message = `[You asked the person to confirm "${reason}"; ${confirmationWords(ending)}.] ${text}`;
    // The callback has run and must not run again, so what it said is made durable before the
    // pause is closed: a note due now, which `deliverDue` retries until the inbox takes it —
    // across a restart too, rather than the restart reporting a follow-up that did run as lost.
    this.deps.pendingWork.prepare({
      agentId: pause.agentId,
      kind: "reminder",
      parent: pause.parent,
      child: "pause-result", workId: pause.workId,
      brief: reason,
      data: { scope: pause.data?.scope, text: message, at: this.now().toISOString(), verbatim: true },
    });
    this.deps.pendingWork.commit([{ id: pause.id, how: failed ? "failed" : "done" }], this.now());
    this.deliverDue();
  }

  /** An extension says its background job finished. Delivers once; returns whether a job was open. */
  jobDone(server: string, jobId: string, text: string, ok = true): boolean {
    const job = this.openOf("ext-job").find(work => work.child === `${server}:${jobId}`);
    if (job === undefined || !this.active(job)) return false;
    const delivered = this.deps.deliver(job.agentId, `[Background job ${jobId} (${job.brief}) ${ok ? "finished" : "failed"}] ${text}`, job.parent, job.workId, job.data?.scope as Scope | undefined);
    if (!delivered) return false;
    this.deps.pendingWork.commit([{ id: job.id, how: ok ? "done" : "failed" }], this.now());
    return true;
  }

  /** Delivers every reminder that is due. Returns how many were. */
  deliverDue(): number {
    const now = this.now();
    let count = 0;
    for (const reminder of this.openOf("reminder")) {
      const at = new Date(String(reminder.data?.at ?? ""));
      if (Number.isNaN(at.getTime()) || at > now) continue;
      if (!this.active(reminder)) continue;
      const scope = reminder.data?.scope as Scope | undefined;
      const body = String(reminder.data?.text ?? reminder.brief);
      const missed = typeof reminder.data?.missedChat === "string" ? ` [It was to be reported to ${reminder.data.missedChat}, but that turn could not run: ${String(reminder.data.why ?? "")}]` : "";
      const text = reminder.data?.verbatim === true ? body : `[Reminder you set: ${body}]${missed}`;
      const chat = reminder.data?.chat, report = this.deps.report;
      if (typeof chat === "string" && report !== undefined) {
        // Closed before its turn starts, as a schedule's window is marked before its run: a restart in
        // the middle of the turn must not start it a second time. If the turn cannot start at all, the
        // member is owed its note: written down as a reminder of its own with no chat, so it is late to
        // the chat rather than lost, and retried until the inbox takes it rather than dropped (INV-2009).
        this.deps.pendingWork.commit([{ id: reminder.id, how: "done" }], now);
        count += 1;
        const fired = { scope, agentId: reminder.agentId, text: body, conversation: reminder.parent, chat, ...(reminder.workId !== undefined ? { workId: reminder.workId } : {}) };
        void report({ id: reminder.id, agentId: reminder.agentId, text: body, due: at.toISOString(), setAt: reminder.at, conversation: reminder.parent, chat }, scope).catch(error => {
          const why = error instanceof Error ? error.message : String(error);
          try {
            const owed = owedReminder(this.deps.pendingWork, fired, why, this.now());
            this.log(`reminder ${reminder.id}: its turn for ${chat} did not run (${why}); owed to the member as a note (${owed})`);
          } catch (failure) {
            this.log(`reminder ${reminder.id}: its turn for ${chat} did not run (${why}), and the note owed for it could not be written: ${String(failure)}`);
            return;
          }
          this.deliverDue();
        });
        continue;
      }
      let related: WorkStamp | string | undefined = reminder.workId;
      if (reminder.child === "task-due" && reminder.workId !== undefined) {
        // Keep the original stamp all the way into the inbox. Never upgrade an old ID-only note.
        const saved = reminder.data?.work as WorkStamp | undefined;
        if (!saved) continue; // Only the task sweep can reconcile a pre-upgrade date with the board.
        const live = this.deps.returnFor?.(reminder.agentId, reminder.parent, reminder.workId, reminder.delegation ?? saved.delegation)?.work;
        if (!live || !sameRequest(saved, live)) {
          this.deps.pendingWork.commit([{ id: reminder.id, how: "late", why: "dated request no longer matches" }], now);
          continue;
        }
        related = saved;
      }
      const taskId = typeof reminder.data?.taskId === "string" ? reminder.data.taskId : undefined;
      if (!this.deps.deliver(reminder.agentId, text, reminder.parent, related, scope, taskId)) continue;
      this.deps.pendingWork.commit([{ id: reminder.id, how: "done" }], now);
      count += 1;
    }
    return count;
  }

  /**
   * After a restart, once extensions are loaded: background jobs are handed back to their
   * extension to pick up; a pause whose approval no longer waits (answered while the process was
   * down, or lost) is reported to the agent and closed; reminders simply stay open for
   * `deliverDue`.
   */
  async recover(): Promise<{ resumedJobs: number; lostJobs: number; closedPauses: number }> {
    const outcome = { resumedJobs: 0, lostJobs: 0, closedPauses: 0 };
    const mcp = this.deps.mcp();
    for (const job of this.openOf("ext-job")) {
      if (!this.active(job)) continue;
      const resume = String(job.data?.resumeTool ?? "");
      if (mcp?.isHostOnly(resume) === true) {
        try {
          await mcp.callFromHost(resume, { jobId: job.data?.jobId, recovering: true });
          outcome.resumedJobs += 1;
          continue;
        } catch (error) {
          this.log(`job ${job.child}: ${resume} failed on recovery: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (this.active(job) && this.deps.deliver(job.agentId,
        `[Background job ${String(job.data?.jobId)} (${job.brief}) was lost in a restart: nothing picked it back up. Anything it did is an attempt, not a result.]`, job.parent, job.workId, job.data?.scope as Scope | undefined)) {
        this.deps.pendingWork.dropped(job.id, "restart", this.now());
        outcome.lostJobs += 1;
      }
    }
    const waiting = new Set(this.deps.policy.pending().map(approval => approval.id));
    for (const pause of this.openOf("pause")) {
      if (waiting.has(String(pause.data?.approvalId))) continue;
      if (this.active(pause) && this.deps.deliver(pause.agentId, `[The confirmation you asked for ("${String(pause.data?.reason ?? pause.brief)}") is no longer waiting after a restart, and its follow-up did not run. Ask again if it is still needed.]`, pause.parent, pause.workId, pause.data?.scope as Scope | undefined)) {
        this.deps.pendingWork.dropped(pause.id, "restart", this.now());
        outcome.closedPauses += 1;
      }
    }
    return outcome;
  }
}

/** What came of a confirmation, as the agent is told it. Only a person's no is worded as one (INV-2849). */
function confirmationWords(ending: ApprovalEnding): string {
  switch (ending.how) {
    case "allowed":
      return "they confirmed";
    case "refused":
      return "they declined";
    case "expired":
    case "withdrawn":
      return unallowedWords(ending);
    default:
      return unreachable(ending);
  }
}
