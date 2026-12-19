/** Explicit delivery intentions. Rejections are receipts, never implicit review submissions. */
import { HARNESS_ACTORS } from "./task-actors.ts";
import { proposalNotCommitted } from "./task-transition.ts";
import { missingDelivery } from "./work-brief.ts";
import type { Task, TaskStore, TaskChange } from "./tasks.ts";
import { evidenceDigest } from "./review-dispatch.ts";
import { splitAsk } from "./person-ask.ts";

export const DELIVERY_ACTIONS = ["submit", "request_check", "accept", "handoff"] as const;
export type DeliveryAction = typeof DELIVERY_ACTIONS[number];
/** Set only by a host event observer. A delivery note is never a stop reason. */
type StopReason = "turn_budget" | "rounds";
export interface DeliveryRecord { stopReason?: StopReason | "partial"; action: DeliveryAction; version: string; by: string; at: string; deliveredTurn?: string; submitted?: boolean; checkRequested?: boolean }
export interface DeliveryOptions { stopReason?: StopReason; note?: string; evidence?: string[]; checked?: string[]; expectedVersion?: string; generation?: number; epoch?: number }
export interface DeliveryResult { task: Task; outcome: "applied" | "unchanged" | "refused"; coerced?: string }
export function isDeliveryAction(value: unknown): value is DeliveryAction { return DELIVERY_ACTIONS.includes(value as DeliveryAction); }

/**
 * Work handed back unfinished is a choice put to the person, never a result to accept (docs/121 §5): it waits blocked,
 * saying where it stopped and why (the hand-back's own words), and offers continue, change the plan or stop. A hand-back
 * the agent already wrote as a request for the person (person-ask.ts) is that request, as it was written.
 */
export function handedBack(task: Pick<Task, "title">, note: string | undefined): { note: string; options?: string[] } {
  const said = note?.trim() ?? "";
  if (splitAsk(said).ask !== undefined) return { note: said };
  const zh = /[\u3400-\u9fff]/.test(task.title + said);
  const ask = zh
    ? { line: "没做完就停下了。继续、改计划，还是停下？", options: ["继续", "改计划", "停下"] }
    : { line: "It stopped before finishing. Continue, change the plan, or stop?", options: ["Continue", "Change the plan", "Stop"] };
  return { note: said === "" ? ask.line : `${said}\n${ask.line}`, options: ask.options };
}

export function deliverTask(board: TaskStore, id: string, action: DeliveryAction, by: string, options: DeliveryOptions = {}, run?: string, now = new Date()): DeliveryResult | undefined {
  const task = board.get(id);
  if (!task) return undefined;
  const refused = (reason: string): DeliveryResult => { board.refuseDelivery(task, by, reason, now); return { task, outcome: "refused", coerced: reason }; };
  if (!isDeliveryAction(action)) return refused("Unknown delivery action; use submit, request_check, accept or handoff.");
  const root = task.workRoot?.state;
  if (root?.status === "cancelled") return refused("This work was cancelled; a late delivery cannot restart it.");
  if (root?.unresolved) return refused("Historical execution is unverified; establish the work's provenance before submitting a result.");
  if (options.generation !== undefined && root?.generation !== options.generation || options.epoch !== undefined && root?.epoch !== options.epoch) return refused("The work version changed; read the current task before delivering.");
  if (options.expectedVersion !== undefined && options.expectedVersion !== evidenceDigest(task)) return refused("The evidence changed; read the current task before delivering.");
  if (action !== "accept" && !board.mayDeliver(task, by, action)) return refused("Only this task's requester, assignee or reviewer may submit or request a check.");
  if (task.status === "dropped" || task.status === "done" && action !== "accept") return refused("This task has ended; delivery does not reopen it.");
  // A check is asked of a result: one in review, or one just submitted and not ended yet, which the asking puts into review.
  const delivered = task.delivery?.submitted === true && (task.status === "open" || task.status === "doing" || task.status === "blocked");
  if (action === "request_check" && task.status !== "review" && !delivered) return refused("Submit the result first, then request a check of that result.");
  const evidence = options.evidence?.map(line => line.trim().slice(0, 300)).filter(Boolean).slice(0, 6);
  const version = evidenceDigest(evidence?.length ? { ...task, history: [...task.history, { at: now.toISOString(), by, evidence }] } : task);
  if (action === "request_check" && version !== evidenceDigest(task)) return refused("New evidence must be submitted before requesting its check.");
  if (action === "accept" && !board.mayDeliver(task, by, action)) return refused("Only the authorized requester or reviewer may accept this result.");
  const previous = task.delivery?.version === version ? task.delivery : undefined;
  const submitted = previous?.submitted ?? previous?.action === "submit";
  const checkRequested = previous?.checkRequested ?? previous?.action === "request_check";
  if (action === "request_check" && previous?.action === "handoff" && !submitted) return refused("This execution handed back incomplete work; submit a result before requesting a check.");
  // The same result said again is not a second delivery, whoever says it and from where: it does not move the delivery to
  // another turn and it ends nothing. In review it is a repeat; anywhere else it is refused, as a result sent back is when
  // it comes again unchanged. (For one release a different turn id was taken to mean the first turn had died, and the
  // repeat ended the work under a turn still running. The host knows which turns run and which a restart takes up again.)
  if (action === "submit" && submitted || action === "request_check" && checkRequested) return task.status === "review" ? { task, outcome: "unchanged" }
    : refused("This evidence was already submitted. Update the evidence before submitting again.");
  const handed = action === "handoff" ? handedBack(task, options.note) : undefined;
  if (previous?.action === action && (action === "accept" && task.status === "done" || handed !== undefined && task.status === "blocked" && handed.note === task.history.at(-1)?.note
      && previous.stopReason === options.stopReason)) return { task, outcome: "unchanged" };
  // Delivered from outside any turn while the turn that delivered an earlier version still runs: that turn is still the
  // one whose end ends the work. Known from the bus, never inferred.
  const holding = task.delivery?.deliveredTurn !== undefined && board.turnRunning?.(task.delivery.deliveredTurn) === true ? task.delivery.deliveredTurn : undefined;
  const deliveredTurn = action === "submit" ? run ?? holding : action === "handoff" ? run : previous?.deliveredTurn;
  const { stopReason, ...details } = options;
  const delivery: DeliveryRecord = {
    ...(action === "handoff" ? { stopReason: stopReason ?? "partial" } : {}),
    action, version, by, at: now.toISOString(), ...(deliveredTurn !== undefined ? { deliveredTurn } : {}),
    ...(submitted || action === "submit" ? { submitted: true } : {}), ...(checkRequested || action === "request_check" ? { checkRequested: true } : {}),
  };
  // A result goes into review only where the work was set up to be looked at first (INV-3282). Otherwise the submission is
  // recorded and the task stays as it is: it ends when the turn that delivered it does (review-settle.ts `settleDeliveredBy`),
  // so what the agent still does in that turn, another file among them, is not refused for a task that "has ended".
  // Delivered outside any turn, there is no turn to wait for: it ends here.
  const reviewed = action === "request_check" || task.status === "review" || board.reviewsOnDelivery(task);
  // What a move into review was refused for is refused of the delivery itself, now that not every delivery is such a move.
  if (action === "submit" && task.proposedBy !== undefined && !HARNESS_ACTORS.has(by)) return refused(proposalNotCommitted(task));
  if (action === "submit" && !reviewed && by !== task.requester) { const missing = missingDelivery(task); if (missing) return refused(missing); }
  const status = action === "accept" ? { status: "done" as const } : handed ? { status: "blocked" as const } : reviewed ? { status: "review" as const }
    : deliveredTurn === undefined ? { status: "done" as const, closed: "delivery" as const } : {};
  const updated = board.update(id, { ...status, ...details, ...handed, ...(evidence ? { evidence } : {}), delivery }, by, run, now);
  if (!updated) return undefined;
  return { ...updated, outcome: updated.coerced ? "refused" : "applied" };
}

export function requestsResultCheck(change: TaskChange | undefined): boolean {
  return change?.delivery?.action === "submit" || change?.delivery?.action === "request_check";
}
