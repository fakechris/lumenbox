/**
 * Fan-out by plan (INV-862): one sub-agent per item, then optionally one reducer, run behind the
 * turn and delivered as a single message.
 *
 * Fork answers "split this into a few pieces now" and stops at twelve, because each piece is a full
 * turn and the model schedules them by hand. Thirty items and a summary meant batches the model had
 * to track itself, and a restart made it forget which batches had finished. A **plan** says the
 * whole job at once — the items, what to ask about each, what to do with the answers — so the
 * harness can count it, apply any configured confirmation policy, run it with bounded concurrency, and pick
 * it back up after a restart without re-running what finished.
 *
 * The plan is data, not code. Manus Cue's workflow addon lets the model write JavaScript for this
 * and runs it in QuickJS; Chris chose (2026-09-29) a declarative plan instead: `node:vm` is not a
 * boundary (model code reaches `process` through `this.constructor.constructor`), and a real
 * sandbox would be a fourth runtime dependency. A plan runs no code, needs nothing new, and replays
 * deterministically by construction; what it gives up is branching, which "N items → answers →
 * one summary" does not need.
 *
 * - **Counted exactly.** Calls = items + the reducer. With an explicit threshold, above `confirmAt` the person confirms first
 *   (`Policy.requestConfirmation`, the INV-861 path); nothing runs until they do.
 * - **Idempotent by position, within one run.** Each item's answer is kept under the run (its ledger
 *   record) and its index, so a plan resumed after a restart runs only the items without an answer,
 *   and a plan re-submitted while it is still open is not started twice. Answers are not memoized
 *   across runs — the same question asked next week is asked again — nor shared between agents.
 * - **Fenced like a fork.** Items run in `fork/…` conversations, so they get the fork prompt, the
 *   fork tool fence (no Orchestrate, no Fork, no messaging) and the fork sweep's cleanup.
 * - **One record.** The pending-work ledger holds one `orchestrate` record per plan: prepared when
 *   submitted, admitted when it starts, committed when the result is delivered.
 */

import { delegationIn } from "../agents/work-attention.ts";
import { type ApprovalEnding, type Unallowed, unallowedWords, unreachable } from "./approval-ending.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Phrase } from "./activity-phrase.ts";
import { appendLineDurably } from "./jsonl.ts";
import type { OpenFork, PendingWork } from "./pending-work.ts";
import { describeRunResult, planResult } from "./run-result.ts";
import type { PendingApproval } from "./policy.ts";

/** Items running at once, by default. Each is a full model turn. */
export const ORCHESTRATE_CONCURRENCY = 4;
/** How much of one item's answer reaches the parent when there is no reducer. */
export const ITEM_REPORT_CHARS = 4000;

export interface OrchestrationPlan {
  /** What the whole job is for, in a line; shown to the person and in the result. */
  brief: string;
  items: string[];
  /** What each sub-agent is asked; `{{item}}` is replaced with its item. */
  prompt: string;
  /** What each answer must contain, appended to every item's brief. */
  expect?: string;
  /** The reducer's brief; `{{results}}` is replaced with every item's answer. */
  reduce?: string;
}

export type ItemStatus = "done" | "partial" | "blocked" | "unstated" | "failed";
interface ItemResult {
  index: number;
  status: ItemStatus;
  text: string;
}

/** Reads a plan from tool input, or says what is wrong with it. */
export function parsePlan(input: Record<string, unknown>, maxItems?: number): { plan: OrchestrationPlan } | { problem: string } {
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
  const items = Array.isArray(input.items) ? input.items.map(item => String(item).trim()).filter(item => item !== "") : [];
  if (text("brief") === "") return { problem: "A plan needs a brief: what the whole job is for." };
  if (items.length === 0) return { problem: "A plan needs at least one item." };
  if (maxItems !== undefined && items.length > maxItems) return { problem: `${items.length} items is more than the ${maxItems} a plan may hold. Split the job, or narrow it.` };
  if (!text("prompt").includes("{{item}}")) return { problem: "The prompt must contain {{item}}, where each item goes." };
  if (text("reduce") !== "" && !text("reduce").includes("{{results}}")) {
    return { problem: "The reduce brief must contain {{results}}, where the items' answers go." };
  }
  return {
    plan: {
      brief: text("brief"),
      items,
      prompt: text("prompt"),
      ...(text("expect") !== "" ? { expect: text("expect") } : {}),
      ...(text("reduce") !== "" ? { reduce: text("reduce") } : {}),
    },
  };
}

/** The plan's identity: same brief, items, prompt, expectation and reducer → same answers reused. */
export function planHash(plan: OrchestrationPlan): string {
  const canonical = JSON.stringify([plan.brief, plan.items, plan.prompt, plan.expect ?? "", plan.reduce ?? ""]);
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

// The admitted run retains its original model and turn. A later turn can only discover
// that it is still open, never replace that execution scope.
function planBoundary(scope?: ChildScope, principalId?: unknown, taskId?: unknown) {
  return JSON.stringify([
    principalId ?? scope?.principalId, scope?.principalId,
    scope?.orgReader?.member, scope?.orgReader?.gateway,
    scope?.boxId, scope?.workId,
    scope?.tools && [...new Set(scope.tools)].sort(),
    taskId ?? scope?.binding?.taskId, scope?.binding?.taskId, scope?.binding?.role,
  ]);
}

/** How many sub-agent turns a plan costs. */
export function planCalls(plan: OrchestrationPlan): number {
  return plan.items.length + (plan.reduce !== undefined ? 1 : 0);
}

export function itemBrief(plan: OrchestrationPlan, index: number): string {
  const item = plan.items[index] ?? "";
  return (
    `Item ${index + 1} of ${plan.items.length} in "${plan.brief}".\n\n` +
    plan.prompt.split("{{item}}").join(item) +
    (plan.expect !== undefined ? `\n\nYour answer must contain: ${plan.expect}` : "")
  );
}

// A transport accepting arbitrary message lengths does not imply an unbounded model window.
// Keep short reports intact. If necessary share space across items so the tail is represented too.
const REDUCE_CHARS = 64 * 1024;
function clipped(text: string, limit: number) {
  return text.length <= limit ? text : text.slice(0, limit - 1) + "…";
}

function itemReports(plan: OrchestrationPlan, results: readonly ItemResult[], budget: number, limit = Infinity) {
  const size = results.reduce((total, r) => total + (plan.items[r.index]?.length ?? 0) + r.text.length + 40, 0);
  const capacity = Math.floor((budget - 200) / 32);
  const omitted = Math.max(0, results.length - capacity);
  const visible = omitted ? [...results.slice(0, Math.ceil(capacity / 2)), ...results.slice(-Math.floor(capacity / 2))] : results;
  const perItem = size <= budget ? Infinity : Math.floor((budget - 200) / Math.max(1, visible.length));
  const rows: string[] = [];
  let truncated = omitted > 0;
  for (const result of visible) {
    if (perItem < 80) {
      const prefix = `#${result.index + 1} ${result.status}: `;
      rows.push(prefix + clipped(result.text, perItem - prefix.length - 2));
      truncated = true;
      continue;
    }
    const name = plan.items[result.index] ?? "";
    const label = clipped(name, Math.max(8, Math.floor(perItem / 4)));
    const header = `--- item ${result.index + 1}: ${label} (${result.status}) ---\n`;
    const text = clipped(result.text, Math.min(limit, Math.max(16, perItem - header.length - 2)));
    truncated ||= label !== name || text !== result.text;
    rows.push(header + text);
  }
  const body = rows.join("\n\n");
  if (!truncated && body.length <= budget) return { text: body, truncated: false };
  const notice = `[Item reports truncated. ${results.length} items in total. ${omitted} middle items omitted. State any gaps. Do not infer missing facts or repeat actions.]\n`;
  return { text: notice + clipped(body, budget - notice.length), truncated: true };
}

function reduction(plan: OrchestrationPlan, results: readonly ItemResult[]) {
  const parts = (plan.reduce ?? "").split("{{results}}");
  parts[0] = `The last step of "${plan.brief}".\n\n${parts[0]}`;
  if (parts.length < 2) return undefined;
  const room = Math.floor((REDUCE_CHARS - parts.join("").length) / (parts.length - 1));
  if (room < 512) return undefined;
  const reports = itemReports(plan, results, room);
  return { brief: parts.join(reports.text), truncated: reports.truncated };
}

import { requiresReconciliation } from "./routine-retry-policy.ts";
import { itemScope, type ChildScope } from "./child-scope.ts";
import { askedInRoutine } from "./policy-describe.ts";
export interface OrchestrationDeps {
  returnFor?: (agentId:string,conversation:string,workId:string,delegation?:string) => import("../agents/work-attention.ts").WorkReturn | undefined;
  isCancelled?: (workId: string) => boolean;
  pendingWork: PendingWork;
  policy: {
    requestConfirmation(input: { returnTo?: import("../agents/work-attention.ts").WorkReturn; principalId?: string | undefined; personId?: string | undefined;
      agentId: string; agentName: string; description: string; action?: string; phrase?: Phrase }): PendingApproval;
    pending(): PendingApproval[];
  };
  /**
   * Runs one sub-agent turn in a fork conversation of the agent and returns its final message,
   * handoff line included. Throws when the turn could not run.
   */
  runChild: (agentId: string, conversation: string, brief: string, workId?: string, parent?: string, scope?: ChildScope, itemId?: string) => Promise<string>;
  /** Reads the handoff line off a child's answer (tools.ts `readHandoff`). */
  readHandoff: (text: string) => { status: "done" | "partial" | "blocked" | "unstated"; body: string; reason?: string };
  /** Queues a system note durably in the conversation; returns whether it was admitted. */
  deliver: (agentId: string, text: string, conversation: string, workId?: string, scope?: ChildScope) => boolean;
  /** Where each plan's answers are kept, one file per plan hash. Resolved when first needed. */
  resultsDir: string | (() => string);
  confirmAt?: number;
  concurrency?: number;
  log?: (line: string) => void;
  /**
   * The task board's side of a plan (INV-1740, plan-cards.ts): when the plan is submitted from a turn
   * working a task, its items become cards that task waits on, and each card closes with its item.
   */
  board?: PlanBoard;
}

/** What the board does with a plan; absent, a plan leaves no cards. */
export interface PlanBoard {
  /** Cards for a plan just submitted, in item order — or one card for the whole plan — or none when no task is in hand. */
  /** `recorded` is called with the cards once they exist and before the task is made to wait on them: the plan's record takes them there. */
  open(input: { taskId?:string; agentId: string; parent: string; plan: OrchestrationPlan; recorded?: (cards: string[]) => void }): string[];
  /** Closes a card with what its item (or, for a whole-plan card, the plan) came to. */
  settle(cardId: string, status: ItemStatus, text: string): void;
}

interface Running {
  scope?: ChildScope;
  workId?: string;
  id: string;
  agentId: string;
  parent: string;
  plan: OrchestrationPlan;
  hash: string;
  /** The board cards of its items (one per item), or one card for the whole plan; empty when none. */
  cards: string[];
}

/** Only the operator can set these values. An invalid explicit threshold must not silently waive approval. */
export function orchestrationSettings(env: NodeJS.ProcessEnv): Pick<OrchestrationDeps, "concurrency" | "confirmAt"> {
  const settings: Pick<OrchestrationDeps, "concurrency" | "confirmAt"> = {};
  const slots = env.AGENTBOX_ORCHESTRATE_CONCURRENCY?.trim();
  if (slots) {
    if (Number.isSafeInteger(Number(slots)) && Number(slots) > 0) settings.concurrency = Number(slots);
    else console.error(`[config] Invalid AGENTBOX_ORCHESTRATE_CONCURRENCY, using ${ORCHESTRATE_CONCURRENCY}`);
  }
  const threshold = env.AGENTBOX_ORCHESTRATE_CONFIRM_AT?.trim();
  if (threshold) {
    if (Number.isSafeInteger(Number(threshold)) && Number(threshold) >= 0) settings.confirmAt = Number(threshold);
    else {
      console.error("[config] Invalid AGENTBOX_ORCHESTRATE_CONFIRM_AT, asking before every plan");
      settings.confirmAt = 0;
    }
  }
  return settings;
}

export class Orchestrations {
  private readonly executing = new Map<string, { running: Running; index: number }>();

  // On interruption a recorded receipt always wins. Until then, do not repeat an uncertain write.
  beforeAction(conversation: string, name: string, input: Record<string, unknown>) {
    const item = this.executing.get(conversation);
    if (!item || !requiresReconciliation(name, input)) return;
    this.keep(item.running, { index: item.index, status: "blocked",
      text: `Interrupted during ${name} in ${conversation}. Check the original receipt before doing more work. Do not repeat the operation.` });
    this.executing.delete(conversation);
  }

  private readonly active = new Map<string, Promise<void>>();

  constructor(private readonly deps: OrchestrationDeps) {}

  private log(line: string): void {
    this.deps.log?.(line);
  }

  private dir(): string {
    return typeof this.deps.resultsDir === "function" ? this.deps.resultsDir() : this.deps.resultsDir;
  }

  /** One file per run: the plan's hash for a reader, the ledger record for uniqueness. */
  private resultsPath(running: Pick<Running, "hash" | "id">): string {
    return join(this.dir(), `${running.hash}-${running.id}.jsonl`);
  }

  /** What this run already has, by index; -1 is the reducer. */
  private results(running: Pick<Running, "hash" | "id">): Map<number, ItemResult> {
    const known = new Map<number, ItemResult>();
    const path = this.resultsPath(running);
    if (!existsSync(path)) return known;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        const result = JSON.parse(line) as ItemResult;
        if (typeof result.index === "number" && typeof result.text === "string") known.set(result.index, result);
      } catch {
        // A torn last line costs one re-run of that item.
      }
    }
    return known;
  }

  private keep(running: Pick<Running, "hash" | "id">, result: ItemResult): void {
    mkdirSync(this.dir(), { recursive: true });
    // Durable: replay after a crash trusts these lines to mean "this item is answered".
    appendLineDurably(this.resultsPath(running), JSON.stringify(result));
  }

  private open(): OpenFork[] {
    return this.deps.pendingWork.open().filter(work => work.kind === "orchestrate");
  }

  private toRunning(work: OpenFork): Running | undefined {
    const plan = work.data?.plan as OrchestrationPlan | undefined;
    if (plan === undefined || !Array.isArray(plan.items)) return undefined;
    const cards = Array.isArray(work.data?.cards) ? (work.data.cards as unknown[]).map(String) : [];
    return { ...(work.data?.scope ? { scope: work.data.scope as ChildScope } : {}), workId: work.workId, id: work.id, agentId: work.agentId, parent: work.parent, plan, hash: String(work.data?.hash ?? planHash(plan)), cards };
  }

  /**
   * Takes a plan from a turn. Returns what the model is told, and the approval when the person has
   * to confirm first. A plan identical to one still open is not started twice.
   */
  submit(input: { scope?: ChildScope; taskId?:string; workId?: string; principalId?: string | undefined; personId?: string | undefined;
    taskLevel?: 1 | 2 | 3 | 4 | 5; turnId?: string; agentId: string; agentName: string; parent: string; plan: OrchestrationPlan }): { text: string; approval?: { id: string } } {
    if (input.workId && this.deps.isCancelled?.(input.workId)) return {text:"Work cancelled; no plan was started."};
    const hash = planHash(input.plan);
    const calls = planCalls(input.plan);
    const boundary = planBoundary(input.scope, input.principalId, input.taskId);
    const already = this.open().find(work =>
      work.agentId === input.agentId && work.parent === input.parent && work.workId === input.workId &&
      work.data?.hash === hash &&
      planBoundary(work.data.scope as ChildScope | undefined, work.data.principalId, work.data.taskId) === boundary);
    if (already !== undefined) {
      const routes = (s?: ChildScope) => JSON.stringify([s?.runtime, s?.worker?.runtime, s?.summaryWorker?.runtime]);
      const changed = routes(input.scope) !== routes(already.data?.scope as ChildScope | undefined);
      return {
        text:
          `This plan is already ${already.admitted ? "running" : "waiting for the person to confirm"}; its result will ` +
          "arrive here as one message. Do not submit it again." +
          (changed ? " The requested model change was not applied. This plan keeps its original models to avoid repeating actions." : ""),
      };
    }
    const confirmAt = this.deps.confirmAt ?? Infinity;
    const needsConfirm = calls > confirmAt;
    const approval = needsConfirm
      ? this.deps.policy.requestConfirmation({
          agentId: input.agentId,
          principalId: input.principalId, personId: input.personId, ...(input.taskLevel !== undefined ? { taskLevel: input.taskLevel } : {}), ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
          agentName: input.agentName, ...askedInRoutine(input.parent), ...(input.workId ? {returnTo:this.deps.returnFor?.(input.agentId,input.parent,input.workId,delegationIn(input.scope?.lineage?.work,input.workId))} : {}),
          description: `Run ${calls} sub-agent turns for "${input.plan.brief}" (${input.plan.items.length} items${input.plan.reduce !== undefined ? " and a summary" : ""}).`,
          action: "start a fan-out of sub-agents",
          phrase: { en: "start a fan-out of sub-agents", zh: "派出一组子任务并行处理" }, // what the card and the Needs you title say in each language (INV-2883)
        })
      : undefined;
    // The ledger first (INV-2851): durable, or it throws with nothing on the board. Cards opened before it were left
    // with no plan behind them when this write failed or the process ended between the two, and the task that waited
    // on them waited until the ageing sweep archived them. Then the cards, written on the plan's record before the
    // task is made to wait on them (plan-cards.ts), so a start finds every card a task waits on.
    const id = this.deps.pendingWork.prepare({
      agentId: input.agentId,
      kind: "orchestrate", workId: input.workId,
      parent: input.parent,
      child: `plan:${hash}`,
      brief: input.plan.brief,
      data: { plan: input.plan, hash, principalId: input.principalId, taskId: input.taskId, ...(input.scope ? { scope: input.scope } : {}), ...(approval !== undefined ? { approvalId: approval.id } : {}) },
    });
    let cards: string[] = [];
    try {
      const recorded = (made: string[]): void => { cards = made; this.deps.pendingWork.noted(id, { cards: made }); };
      cards = this.deps.board?.open({ taskId:input.taskId, agentId: input.agentId, parent: input.parent, plan: input.plan, recorded }) ?? [];
    } catch (error) {
      // The cards could not be opened or written down: nothing runs, the cards made so far close, and the plan's record with them.
      for (const card of cards) this.deps.board?.settle(card, "failed", "the plan could not be recorded; nothing ran");
      this.deps.pendingWork.dropped(id, "unrecorded");
      throw error;
    }
    if (approval !== undefined) {
      return {
        approval: { id: approval.id },
        text:
          `This plan needs ${calls} sub-agent turns, over the ${confirmAt} that run without asking, so the person ` +
          `has been asked to confirm it. End your turn now and say that you are waiting for their go-ahead. ` +
          `When they answer, it starts (or not) by itself and the result arrives here as one message — do not ` +
          `resubmit, poll, or predict it.`,
      };
    }
    this.start({ ...(input.scope ? { scope: input.scope } : {}), workId: input.workId, id, agentId: input.agentId, parent: input.parent, plan: input.plan, hash, cards });
    return {
      text:
        `Started ${calls} sub-agent turn(s) for "${input.plan.brief}" in the background. The result arrives ` +
        `here as one message. End your turn with what the person should hear; do not check on it or predict it.`,
    };
  }

  /** A person answered a plan's confirmation. Returns whether a plan was waiting on it. */
  settleApproval(approvalId: string, ending: ApprovalEnding): boolean {
    // Every plan waiting on it: two plans whose confirmation reads the same share one approval.
    const waiting = this.open().filter(item => item.data?.approvalId === approvalId && !item.admitted);
    for (const work of waiting) {
      const running = this.toRunning(work);
      if (running === undefined) continue;
      if (ending.how === "allowed") {
        this.start(running);
        continue;
      }
      const words = planEnded(running.plan.brief, ending);
      if (this.deps.deliver(work.agentId, words.agent, work.parent, work.workId, running.scope)) {
        this.deps.pendingWork.dropped(work.id, ending.how);
        for (const card of running.cards) this.deps.board?.settle(card, "failed", words.card);
      }
    }
    return waiting.length > 0;
  }

  /**
   * After a restart: a started plan continues from the items without an answer; a plan whose
   * confirmation no longer waits is reported and closed; one still waiting stays for the person.
   */
  recover(): { resumed: number; closed: number } {
    const outcome = { resumed: 0, closed: 0 };
    const waiting = new Set(this.deps.policy.pending().map(approval => approval.id));
    for (const work of this.open()) {
      const running = this.toRunning(work);
      if (running === undefined) continue;
      if (work.admitted || work.data?.approvalId === undefined) {
        this.start(running, false);
        outcome.resumed += 1;
        continue;
      }
      if (waiting.has(String(work.data.approvalId))) continue;
      if (this.deps.deliver(work.agentId, `[The plan "${running.plan.brief}" was waiting for a confirmation that is gone after a restart; nothing ran. Submit it again if it is still wanted.]`, work.parent, work.workId, running.scope)) {
        this.deps.pendingWork.dropped(work.id, "restart");
        for (const card of running.cards) this.deps.board?.settle(card, "failed", "its confirmation was lost in a restart; nothing ran");
        outcome.closed += 1;
      }
    }
    return outcome;
  }

  /** Resolves when every plan started by this instance has finished. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.active.size > 0) await Promise.allSettled([...this.active.values()]);
  }

  private start(running: Running, markAdmitted = true): void {
    if (this.active.has(running.id) || running.workId && this.deps.isCancelled?.(running.workId)) return;
    if (markAdmitted) this.deps.pendingWork.admitted(running.id, undefined);
    const run = this.run(running)
      .catch(error => this.log(`plan ${running.hash}: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => this.active.delete(running.id));
    this.active.set(running.id, run);
  }

  private async runOne(running: Running, index: number, brief: string): Promise<ItemResult> {
    const conversation = `fork/${running.parent}-plan-${running.id}-${index < 0 ? "reduce" : index + 1}-${Date.now().toString(36)}`;
    this.executing.set(conversation, { running, index });
    try {
      const said = await this.deps.runChild(running.agentId, conversation, brief, running.workId, running.parent, itemScope(running.scope, index), `${running.id}/${index}`);
      const handoff = this.deps.readHandoff(said);
      const text = handoff.body.trim() === "" ? "(said nothing)" : handoff.body.trim();
      if (handoff.reason === undefined || handoff.status === "done") return { index, status: handoff.status, text };
      // Item cards use the first line of the answer. A reducer has no card and its preview can be clipped.
      const reason = `(${handoff.reason})`;
      return { index, status: handoff.status, text: index < 0 ? `${reason}\n${text}` : `${text}\n${reason}` };
    } catch (error) {
      return { index, status: "failed", text: error instanceof Error ? error.message : String(error) };
    } finally {
      this.executing.delete(conversation);
    }
  }

  private async run(running: Running): Promise<void> {
    const known = this.results(running);
    const missing = running.plan.items.map((_, index) => index).filter(index => !known.has(index));
    const concurrency = Math.max(1, this.deps.concurrency ?? ORCHESTRATE_CONCURRENCY);
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < missing.length) {
        if (running.workId && this.deps.isCancelled?.(running.workId)) return;
        const index = missing[next++]!;
        const result = await this.runOne(running, index, itemBrief(running.plan, index));
        if (running.workId && this.deps.isCancelled?.(running.workId)) return;
        this.keep(running, result);
        known.set(index, result);
        // An item's card closes with it — but the last one only after the result is delivered, so the
        // task waiting on the cards is released by the same message that tells it what they found.
        if (running.cards.length === running.plan.items.length && known.size < running.plan.items.length) this.deps.board?.settle(running.cards[index]!, result.status, result.text);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, missing.length) }, () => worker()));

    if (running.workId && this.deps.isCancelled?.(running.workId)) return;
    const items = running.plan.items.map((_, index) => known.get(index)!).filter(result => result !== undefined);
    let summary: ItemResult | undefined;
    if (running.plan.reduce !== undefined) {
      summary = known.get(-1);
      if (summary === undefined) {
        const input = reduction(running.plan, items);
        summary = input ? await this.runOne(running, -1, input.brief)
          : { index: -1, status: "failed", text: "The summary instructions leave no room for item reports." };
        if (input?.truncated && summary.status === "done") {
          summary = { ...summary, status: "partial", text: "Summary based on truncated item reports.\n" + summary.text };
        }
        if (running.workId && this.deps.isCancelled?.(running.workId)) return;
        this.keep(running, summary);
      }
    }
    // Done, partial or failed, with the counts (INV-1404): "done" no longer covers "done except two".
    const counts = planResult(items);
    const incomplete = summary?.status === "done" ? undefined : summary?.status;
    const outcome = incomplete && counts.result === "done" ? "partial" : counts.result;
    const status = incomplete ? `${outcome} (${counts.doneCount} of ${items.length} items done; summary ${incomplete})` : describeRunResult(counts);
    const header = `[The plan "${clipped(running.plan.brief, ITEM_REPORT_CHARS)}" finished ${status}.`;
    const body = summary?.status === "done"
      ? `${header} The summary:]\n\n${summary.text}`
      : summary
        ? `${header} Keep these results. Do not repeat completed actions.]\n${clipped(summary.text, ITEM_REPORT_CHARS)}\n\n${itemReports(running.plan, items, REDUCE_CHARS).text}`
        : `${header}]\n\n${itemReports(running.plan, items, REDUCE_CHARS - header.length - 3, ITEM_REPORT_CHARS).text}`;
    if (this.deps.deliver(running.agentId, body, running.parent, running.workId, running.scope)) {
      this.deps.pendingWork.commit([{ id: running.id, how: outcome, why: status }]);
      if (running.cards.length === running.plan.items.length) running.cards.forEach((card, index) => { const item = known.get(index); if (item !== undefined) this.deps.board?.settle(card, item.status, item.text); });
      else for (const card of running.cards) this.deps.board?.settle(card, outcome === "failed" || incomplete ? "failed" : outcome, status);
    } else {
      this.log(`plan ${running.hash}: finished, but the result could not be delivered; it stays open for the next start`);
    }
  }
}

/** A plan nobody allowed, as its agent and its cards are told. Only a person's no is worded as one (INV-2849). */
function planEnded(brief: string, ending: Unallowed): { agent: string; card: string } {
  switch (ending.how) {
    case "refused":
      return { agent: `[The person declined the plan "${brief}"; nothing ran. Do not resubmit it unless they ask.]`, card: "the person declined the plan; nothing ran" };
    case "expired":
      return {
        agent: `[Nobody answered the plan "${brief}" in time, so it expired; nothing ran, and nobody refused it. Submit it again if it is still needed.]`,
        card: "nobody answered the plan in time; it expired and nothing ran",
      };
    case "withdrawn":
      return { agent: `[The plan "${brief}": ${unallowedWords(ending)}; nothing ran.]`, card: "the plan was withdrawn before anyone answered; nothing ran" };
    default:
      return unreachable(ending);
  }
}
