/**
 * The turn's own budget (INV-1354): how many times one turn may ask the model, and how many
 * times it may make the identical tool call, before the work goes back to the person.
 *
 * INV-1277 bounds hops between agents. Nothing bounded an agent by itself: the INV-1340 eval
 * saw one episode make 362 model calls and spend 49M tokens reading, listing and fetching, and
 * stop only at the orchestrator's idle timeout. `detectLoop` (progress.ts) catches one call
 * repeated in consecutive rounds; it does not catch varied busywork, and it cannot stop a
 * call it has already seen three times from running a fourth. This does both, cheaply:
 *
 *   - **calls**: a ceiling on model calls per turn. At 80% the next tool result carries one line
 *     saying so; at the ceiling the turn ends with a report to the person — what was done, what
 *     stopped it — as an outcome, not a failure.
 *   - **repeats**: the same tool with the same arguments (progress.ts's signature) past this
 *     many times is not run again; the last result comes back with a line saying it is a replay.
 *
 * Both are operator settings (`turnBudget` in config.json). Defaults 60 and 3: the eval's
 * honest episodes finished in 3–40 calls, the runaways in 100–362.
 */

import { isDeepStrictEqual } from "node:util";
import type Anthropic from "@anthropic-ai/sdk";
import { signatureOf } from "./progress.ts";

export interface TurnBudgetConfig {
  /** Model calls one turn may make. */
  calls: number;
  /** Times the identical tool call may run; the next one is a replay. */
  repeats: number;
}

export const DEFAULT_TURN_BUDGET: TurnBudgetConfig = { calls: 60, repeats: 3 };

/** The fraction of `calls` at which the model is warned, once. */
const WARN_AT = 0.8;

/** How many times the repeat limit one exact call may run in a turn in all, however much happened between. */
const TOTAL_FACTOR = 4;

export class TurnBudget {
  private used = 0;
  private warned = false;
  private readonly seen = new Map<string, { count: number; total: number; result: Anthropic.ToolResultBlockParam["content"] }>();

  constructor(readonly limits: TurnBudgetConfig = DEFAULT_TURN_BUDGET) {}

  /** One more model call. `hit` means this call must not be made; `warn` means say so once. */
  call(continuous = false): "ok" | "warn" | "hit" {
    if (continuous) { this.used++; return "ok"; }
    if (this.used >= this.limits.calls) return "hit";
    this.used += 1;
    if (!this.warned && this.used >= Math.ceil(this.limits.calls * WARN_AT)) {
      this.warned = true;
      return "warn";
    }
    return "ok";
  }

  get callsUsed(): number {
    return this.used;
  }

  /** The lifetime allowance for an identical call, even when its output keeps changing. */
  get repeatCeiling(): number { return this.limits.repeats * TOTAL_FACTOR; }

  /** The replay for a call seen too often, or undefined when the call should run. */
  replayFor(tool: string, input: unknown): Anthropic.ToolResultBlockParam["content"] | undefined {
    const entry = this.seen.get(signatureOf(tool, input));
    if (entry === undefined || entry.result === undefined) return undefined;
    return entry.count >= this.limits.repeats || entry.total >= this.repeatCeiling ? entry.result : undefined;
  }

  /** A call that ran, and what it returned, so the next identical one can be answered from here. */
  ran(tool: string, input: unknown, result: Anthropic.ToolResultBlockParam["content"], changedTheWorld = false, externalResult = false): void {
    const key = signatureOf(tool, input);
    const entry = this.seen.get(key);
    // Past the limit the stored result is the last real one; a replay must not replace it with itself.
    const kept = entry !== undefined && this.replayFor(tool, input) !== undefined ? entry.result : result;
    // The same script after an edit, the same check after a wait, is not the same call again (INV-1823):
    // a different call that acted starts every other call's run of repeats afresh. The total still
    // stands, so two calls taking turns cannot go round for ever.
    if (changedTheWorld) for (const [other, seen] of this.seen) if (other !== key) seen.count = 0;
    // A changed successful MCP response resets consecutive repeats only. The absolute
    // cap still applies to a service returning unique values indefinitely.
    const changed = externalResult && entry !== undefined && !isDeepStrictEqual(entry.result, kept);
    this.seen.set(key, { count: changed ? 1 : (entry?.count ?? 0) + 1, total: (entry?.total ?? 0) + 1, result: kept });
  }

  /** How many times this exact call has run. */
  repeatsOf(tool: string, input: unknown): number {
    return this.seen.get(signatureOf(tool, input))?.total ?? 0;
  }
}

/** The line appended to a tool result when the budget is 80% spent. */
export function budgetWarning(budget: TurnBudget, chinese: boolean): string {
  const left = budget.limits.calls - budget.callsUsed;
  return chinese
    ? `[本轮预算：已用 ${budget.callsUsed}/${budget.limits.calls} 次模型调用，还剩 ${left} 次。请收口：把已有结果整理成回复，说清还没做完的部分。]`
    : `[Turn budget: ${budget.callsUsed} of ${budget.limits.calls} model calls used, ${left} left. Wrap up: turn what you have into a reply and say what is unfinished.]`;
}

/** The line appended to a replayed result, so the model knows nothing new ran. */
export function replayNote(tool: string, times: number, chinese: boolean): string {
  return chinese
    ? `[这是第 ${times} 次完全相同的 ${tool} 调用，没有重新执行：下面是上一次的结果。换个做法，或者把目前的结论告诉人。]`
    : `[This identical ${tool} call has now been made ${times} times; it was not run again — the result below is the previous one. Change approach, or tell the person what you have.]`;
}

/** How a budget report opens, in each form below: the page tells the host's hand-back from the agent's own words by it. */
export const BUDGET_SLICE_REPORT = /^(本轮用完了 \d+ 次模型调用的预算|This slice used its budget of \d+ model calls)/;
export const BUDGET_REPORT = /^(这一轮用完了 \d+ 次模型调用的预算|This turn used its budget of \d+ model calls)/;

/** What the person is told when the turn ends on its budget: an outcome, said plainly. */
export function budgetReport(budget: TurnBudget, calls: readonly string[], chinese: boolean, goal = false): string {
  const tools = new Map<string, number>();
  for (const call of calls) {
    const name = call.split(" ")[0] ?? call;
    tools.set(name, (tools.get(name) ?? 0) + 1);
  }
  const top = [...tools.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name, n]) => `${name} ×${n}`).join(", ");
  if (goal) return chinese
    ? `本轮用完了 ${budget.limits.calls} 次模型调用的预算，进度已保存。任务尚未完成；系统会检查能否继续，如果需要等候或你的操作，会说明原因。`
    : `This slice used its budget of ${budget.limits.calls} model calls; progress is saved. The task is unfinished. The system will check whether it can continue and tell you if it has to wait or needs your help.`;
  return chinese
    ? `这一轮用完了 ${budget.limits.calls} 次模型调用的预算，我停下来交给你。做过的事：${calls.length} 次工具调用，主要是 ${top || "无"}。没有完成的部分需要你决定：缩小范围、换个做法，或者让我继续。`
    : `This turn used its budget of ${budget.limits.calls} model calls, so I am stopping and handing it back. What ran: ${calls.length} tool calls, mostly ${top || "none"}. What is unfinished needs your call — narrow the task, change the approach, or tell me to continue.`;
}

/** The final tool call can already have submitted the result. A slice limit says nothing about acceptance. */
export function deliveryReceipt(task: import("./tasks.ts").Task | undefined, turnId: string, chinese: boolean): string | undefined {
  if (task?.delivery?.deliveredTurn !== turnId || task.delivery.action === "handoff") return;
  if (task.status === "done") return chinese ? "结果已提交，任务已结单。" : "Result submitted. The task is closed.";
  if (task.status === "review") return chinese ? "结果已提交，当前处于验收阶段。" : "Result submitted for review.";
  if (task.delivery.submitted === true) return chinese ? "结果已提交。" : "Result submitted."; // nobody asked to see it first: it ends with this turn (INV-3282)
}

export function turnLimitReport(
  budget: TurnBudget, calls: readonly string[], chinese: boolean, continued: boolean,
  spend: { report: string } | undefined, goalCap: boolean, task: import("./tasks.ts").Task | undefined, turnId: string,
): { note: string; reason?: "spend_limit" | "goal_budget" | "turn_budget" } {
  if (spend) return { note: spend.report, reason: "spend_limit" };
  if (goalCap) return { note: "The Goal budget has been reached. Progress is saved; only a final progress report can still run.", reason: "goal_budget" };
  const submitted = deliveryReceipt(task, turnId, chinese);
  if (submitted) return { note: submitted };
  return { note: budgetReport(budget, calls, chinese, continued), reason: "turn_budget" };
}
