/**
 * How a turn ended, as a value (INV-2850).
 *
 * The bus used to learn how a turn ended from whether the runner's promise rejected, and the
 * runner deliberately did not reject for an interruption. So an errand interrupted for a person
 * looked the same as one that finished; a turn refused before it started looked the same as one
 * that ran; and a continuation the work's state refused was known only by the class of an error
 * thrown three modules away. Here the ending is one closed union. The runner returns it, the bus
 * decides what becomes of the turn's messages from it, and the one terminal event carries it.
 *
 * It imports nothing, so every layer can name an outcome.
 */

/** A continuation the work's own state refuses: the three codes the client API answers with 409. */
export const CONTINUATION_REFUSALS = ["work-continue-paused", "work-continue-withdrawn", "goal-resume-stopped"] as const;
export type ContinuationRefusal = (typeof CONTINUATION_REFUSALS)[number];

/** Why a goal's own wake was not run when its turn came up. */
export type GoalRefusal =
  /** The goal stopped being pursued, a person spoke first, or a newer continuation replaced this one. */
  | "goal-continuation-stale"
  /** The verification attempt this wake was for is no longer the one the gate is waiting on. */
  | "goal-verification-stale"
  /** A person pressed Stop before the continuation began; the goal is paused for them. */
  | "goal-stopped";

/** Why nothing ran. `nothing-to-run`: the turn returned before it opened, because what it was for no longer stands. */
export type NotStartedCode = ContinuationRefusal | GoalRefusal | "nothing-to-run";

/** Who cut a running turn short. `host` covers a pause and any other reason the host gives in words. */
export type InterruptedBy = "person" | "send_now" | "priority_message" | "urgent_event" | "work_cancelled" | "host";

export type TurnOutcome =
  /** It ran to its own end. `as` is how the turn itself closed. */
  | { how: "completed"; as: "done" | "silent" | "waiting_confirmation" | "empty_output" | "tool_unavailable" }
  /** Something threw and no retry saved it. `class` is the failure's category; `error` its message. */
  | { how: "failed"; class: string; error: string; phase?: FailedIn }
  /** Cut short and not tried again. `reason` is the word the interrupter gave, when it gave one. */
  | { how: "interrupted"; by: InterruptedBy; reason?: string }
  /** A colleague's errand that gave way to the person's work: its messages are queued again. */
  | { how: "preempted"; for: "user_work" }
  /** No turn ran. The code is data: a client's 409 and a goal's refusal are read from here, not from an error's class. */
  | NotStarted
  /** It stopped itself at a limit and handed the work back. `rounds` is the loop guard: going in circles. */
  | { how: "budget"; which: "turn_budget" | "goal_budget" | "spend_limit" | "rounds" };

/** Where a failed turn had got to: `opening`, before its own record had its messages, so nothing was said or done with them; `running`, after. Set by the bus, which holds the messages. */
export type FailedIn = "opening" | "running";

/** How many times a turn may fail to begin on one message before the message is dropped and its sender told (INV-2850): the number of retries a side errand has. */
export const BEGIN_ATTEMPTS = 3;

export interface NotStarted { how: "not_started"; code: NotStartedCode; reason: string }

export const COMPLETED: TurnOutcome = { how: "completed", as: "done" };

export function notStarted(code: NotStartedCode, reason: string): NotStarted {
  return { how: "not_started", code, reason };
}

/** The `default` of a switch over an outcome: one added later does not compile until every switch decides what it does. */
export function unhandled(value: never): never {
  throw new Error(`turn outcome not handled: ${JSON.stringify(value)}`);
}

/** What was thrown, for each failed outcome made from a throw: whoever awaits the turn is thrown the same thing. Kept beside the outcome so the outcome stays plain data on an event. */
const causes = new WeakMap<TurnOutcome, unknown>();

/** A failed outcome for something thrown. `category` is the failure class the turn worked out, when it got that far. */
export function failed(error: unknown, category = "thrown"): TurnOutcome {
  const outcome: TurnOutcome = { how: "failed", class: category, error: error instanceof Error ? error.message : String(error) };
  causes.set(outcome, error);
  return outcome;
}

/** What a failed outcome's turn threw; an error made from its message when it was built as data. */
export function causeOf(outcome: Extract<TurnOutcome, { how: "failed" }>): unknown {
  return causes.has(outcome) ? causes.get(outcome) : new Error(outcome.error);
}

/** How a turn that was asked to end is said to have ended. Nobody on record asked: the turn found its own work gone, or its own deadline passed. */
export function interrupted(request: { by: InterruptedBy | "user_work"; reason: string } | undefined): TurnOutcome {
  if (request === undefined) return { how: "interrupted", by: "host" };
  return request.by === "user_work" ? { how: "preempted", for: "user_work" } : { how: "interrupted", by: request.by, reason: request.reason };
}

/**
 * A refusal on its way through a call chain that is still shaped as a rejection: `Orchestrator.prompt`
 * for the callers that only await it, and a chat door's request. It carries the outcome and nothing
 * else; a reader takes the outcome back with `notStartedOf` and reads the code from that.
 */
export class TurnNotStarted extends Error {
  constructor(readonly outcome: NotStarted) {
    super(outcome.reason);
    this.name = "TurnNotStarted";
  }
}

/** The outcome a rejection carries, when it is a turn that was refused before it started. */
export function notStartedOf(error: unknown): NotStarted | undefined {
  return error instanceof TurnNotStarted ? error.outcome : undefined;
}

/** For a caller that reads a refusal as a value: the outcome a rejection carried, or the rejection thrown again. */
export function refusalIn(error: unknown): NotStarted {
  const outcome = notStartedOf(error);
  if (outcome === undefined) throw error;
  return outcome;
}

/** Whether a refusal is one of the three a client is answered 409 for. */
export function isContinuationRefusal(code: NotStartedCode): code is ContinuationRefusal {
  return (CONTINUATION_REFUSALS as readonly string[]).includes(code);
}

/** What became of one message a turn had taken, said when the turn closes. */
export type MessageFate =
  /** A turn took it: its record is the turn's from here. */
  | { fate: "consumed" }
  /** Queued again under a new admission, for another try. */
  | { fate: "requeued"; as: number | undefined }
  /** Kept for recovery: the turn failed before it took the message, so it stays admitted and the next start tries again. `attempt` is which failed try this was. */
  | { fate: "kept"; attempt: number; why: string }
  /** It will not run, and why. */
  | { fate: "dropped"; why: string }
  /** Still admitted: its fate could not be written, so the next start replays it. */
  | { fate: "left"; why: string };

/** What became of a system note handed to the bus. A note dropped as superseded has no sequence: nothing is queued under one (INV-2850). */
export type Delivery =
  | { how: "queued"; seq: number | undefined }
  /** A result for work that is no longer the conversation's current work: kept on the record for diagnosis, and dropped. */
  | { how: "superseded" };
