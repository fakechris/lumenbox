/**
 * An ordinary request that does not fit in one turn's budget (INV-1823).
 *
 * The long-run work (INV-1776) made a goal cross turn budgets, survive compaction, lost receipts and
 * restarts — and left it behind `/goal`, which the app's own chat refuses. Somebody who simply typed a
 * big task got sixty model calls and a hand-back. This is the missing door: when a person's request
 * reaches the turn budget having done real work, the host gives its task a pursuit that completes by
 * answering, and the continuation loop that already exists carries it — with the same stops for
 * spinning, repeating, a count of slices and active time.
 *
 * The same admission is used at the budget line and for an explicit continuation request.
 */
import { mandateState } from "./mandate.ts";
import { DEFAULT_PURSUIT_LIMITS, newPursuit } from "./goal-mode.ts";
import { SYSTEM_SENDER } from "../agents/senders.ts";
import type { Task, TaskChangeOrigin, TaskStore } from "./tasks.ts";

export interface LongRequestLimits { continuations: number; activeMs: number }

/**
 * How much the installation is willing to put into one request before the host stops carrying it (INV-1844).
 *
 * One rough choice instead of numbers to fill in. Chris, 2026-11-13: a person's control over spend comes
 * down to how they pay and one preference, and beyond that the agent should judge for itself whether the
 * work is worth continuing rather than ask. `standard` is what the installation did before the choice existed.
 */
export type Effort = "lean" | "standard" | "open";
export const EFFORT_LIMITS: Record<Effort, LongRequestLimits> = {
  lean: { continuations: 8, activeMs: 4 * 3_600_000 },
  standard: { ...DEFAULT_PURSUIT_LIMITS },
  open: { continuations: 120, activeMs: 48 * 3_600_000 },
};
export const effortOf = (value: unknown): Effort => (value === "lean" || value === "open" ? value : "standard");

/** The ceiling for anything the host continues unattended: the level's, unless somebody wrote numbers of their own. */
export function longRequestLimits(configured?: { continuations?: unknown; activeHours?: unknown }, effort?: unknown): LongRequestLimits {
  // A setting that is not a whole number in range is ignored, not guessed at: 0 slices turns continuation off.
  const whole = (value: unknown, min: number, max: number): number | undefined =>
    typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
  const hours = whole(configured?.activeHours, 1, 168);
  return {
    continuations: whole(configured?.continuations, 0, 1000) ?? EFFORT_LIMITS[effortOf(effort)].continuations,
    activeMs: hours !== undefined ? hours * 3_600_000 : EFFORT_LIMITS[effortOf(effort)].activeMs,
  };
}

export interface BudgetSlice {
  /** The last SetTodos explicitly asked for another slice with actionable steps. */
  requested?: boolean;
  /** The task the request was admitted under. */
  taskId?: string;
  turnId?: string;
  workId: string;
  agentId: string;
  conversation: string;
  /** Whether any tool that is work ran in the slice. A slice that only talked is not continued. */
  worked: boolean;
  /** Whose word the slice carried out: a person who opened or steered the turn, another agent, or the host's own wake. */
  origin: TaskChangeOrigin;
}

/** Whose word a turn's messages are: a person's (`fromId: "user"`, not synthetic), another agent's, or the host's. */
export const sliceOrigin = (personSpoke: boolean, inbound: readonly { fromId: string }[]): TaskChangeOrigin =>
  personSpoke ? "person" : inbound.some(message => message.fromId !== "user" && message.fromId !== SYSTEM_SENDER) ? "agent" : "system";

type AlertPolicy = (task: Task, limit: "continuations" | "deadline") => boolean;

/** Registration and dispatch share the organisation's policy and deduplicated alerts. */
export function runLimit(task: Task, limits: LongRequestLimits, spent: LongRequestLimits, alerts?: AlertPolicy) {
  if (limits.continuations === 0) return "continuations"; // Explicitly disabled even in alert-only organisations.
  if (spent.continuations >= limits.continuations && !alerts?.(task, "continuations")) return "continuations";
  if (spent.activeMs >= limits.activeMs && !alerts?.(task, "deadline")) return "deadline";
  return undefined;
}

/** True when the host will continue this request itself; the turn then says so instead of handing back. */
export function continueAcrossBudget(tasks: TaskStore, slice: BudgetSlice, limits: LongRequestLimits, alerts?: AlertPolicy): boolean {
  const task = slice.taskId === undefined ? undefined : tasks.get(slice.taskId);
  if (task === undefined || (!slice.worked && !slice.requested)) return false;
  // Only a request the host itself recorded for this agent in this conversation: a card somebody
  // made by hand, a subtask or an internal record keeps the hand-back it always had.
  const root = task.workRoot;
  if (root?.automatic !== true || root.state.id !== slice.workId || root.cancellation !== undefined) return false;
  if (mandateState(task.mandate).state !== "valid" || root.state.unresolved || root.state.status === "cancelled") return false;
  if (task.assigneeId !== slice.agentId || (task.conversation ?? "main") !== slice.conversation) return false;

  // A delivery can be the last call in a slice. Its turn cannot reclaim it as unfinished work.
  if (slice.turnId !== undefined && task.delivery?.deliveredTurn === slice.turnId) return false;

  const note = slice.requested ? "continuation requested with the plan" : "the request reached its turn budget with work done; the host continues it";
  if (task.pursuit === undefined) {
    if (runLimit(task, limits, { continuations: 0, activeMs: 0 }, alerts)) return false;
    const pursuit = newPursuit({ objective: task.description ?? task.title, workId: slice.workId, completion: "answer", limits });
    return tasks.setPursuit(task.id, current => current, note, undefined, undefined, pursuit) !== undefined;
  }
  // A request taken up again after an answer: the same allowance, not a fresh one.
  // A card that ended is reopened only when the person's own word started the slice; the host's or an agent's
  // continuation is refused by the board (ended-card-stays-ended) and the turn hands back as it always did.
  const pursuit = task.pursuit;
  if (pursuit.workId !== slice.workId || pursuit.completion !== "answer" || pursuit.status !== "complete") return false;
  if (runLimit(task, { ...pursuit.limits, continuations: limits.continuations <= 0 ? 0 : pursuit.limits.continuations }, pursuit.spent, alerts)) return false;
  return tasks.setPursuit(task.id, current => ({ ...current, status: "active" }), "taken up again and reached its turn budget; the host continues it", undefined, undefined, undefined, slice.origin) !== undefined;
}
