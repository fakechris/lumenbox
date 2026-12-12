/**
 * What "runs continuously" changes for an organisation agent (INV-3001): an ordinary budget is a
 * line the admins are told about, not a place the work stops. The decision whether the agent runs
 * this way is SpendLimits.alertsOnly (organisation server, not put back on stopping lines by an
 * Admin); this module only says what each line does under it, so turn.ts and goal-loop.ts ask one
 * question in one place.
 *
 * The same holds for how long work runs (INV-3002): the call budget, the count of fresh turns past the
 * round limit and a Goal's count of continuations and active time are not stops for a continuous
 * agent. Whether work goes on is decided by progress, as progress.ts measures it:
 *
 *   - inside a turn, `detectLoop`: the same single call four rounds running with plan and todos
 *     unchanged ends the turn as stuck;
 *   - at the round limit, `classifyLimit`: a turn that repeated itself, or neither changed its plan
 *     and todos nor varied its calls, ends;
 *   - across fresh turns, `ContinuousRun`: three in a row that each used every round without changing
 *     the plan or todo list once end the run as stuck;
 *   - for a Goal, goal-loop.ts's anti-spin, stall and repeat counters.
 *
 * What else still stops a continuous agent is unchanged: a person's stop or pause, the policy gates
 * and grants, the wake rate checked before each fresh turn, the emergency token ceiling
 * (policy-limits.ts) and the repeat replay in turn-budget.ts.
 */

import type { RoundRecord } from "./progress.ts";
import type { SpendLimits } from "./spend-limits.ts";

type Lines = Pick<SpendLimits, "alertsOnly" | "alertOnce">;

/** One alert per Goal per day while it stays over its budget. */
const GOAL_ALERT_HOURS = 24;

/** Fresh turns in a row that used every round and never changed the plan or todo list: stuck. */
export const FLAT_SLICES = 3;
/** The admins hear about a long run every this many fresh turns: told, never stopped. */
export const CONTINUATION_ALERT_EVERY = 10;

/** Whether this agent runs continuously: an organisation's, not put back on stopping lines. */
export function runsContinuously(lines: Pick<SpendLimits, "alertsOnly"> | undefined, agentId: string | undefined): boolean {
  return agentId !== undefined && lines?.alertsOnly(agentId) === true;
}

/**
 * One turn's fresh turns past the round limit, for a continuous agent (INV-3002). Undefined from
 * `atRoundLimit` means the agent is not continuous and the old count of three applies.
 */
export class ContinuousRun {
  private flat = 0;
  constructor(private readonly lines: Lines | undefined, private readonly agentId: string, private readonly name: string) {}

  /**
   * The turn used every round. Undefined when this agent is not continuous, or the turn was not
   * progressing: the old rules apply. Otherwise no cap on fresh turns, and the line to say; or a cap
   * of 0 and why, when three fresh turns in a row changed nothing.
   */
  atRoundLimit(progressing: boolean, rounds: readonly RoundRecord[], next: number, maxRounds: number): { cap: number; note: string; stuck?: true } | undefined {
    if (!progressing || !runsContinuously(this.lines, this.agentId)) return undefined;
    this.flat = new Set(rounds.map(round => round.stateHash)).size > 1 ? 0 : this.flat + 1;
    if (this.flat >= FLAT_SLICES) {
      const note = `Stopping: ${FLAT_SLICES} fresh turns in a row each used all ${maxRounds} rounds without changing the plan or the todo list once, `
        + "so nothing shows the work is getting closer to done. Say what is left and what is in the way.";
      return { cap: 0, note, stuck: true };
    }
    if (next % CONTINUATION_ALERT_EVERY === 0) {
      this.lines?.alertOnce(`continuation ${this.agentId} ${next}`, 1, `${this.name} is on fresh turn ${next} of one piece of work (${next * maxRounds} rounds) `
        + "and is still making progress. On this organisation it continues; stop it from the agent's page if it should not.");
    }
    return { cap: Number.POSITIVE_INFINITY, note: `Used all ${maxRounds} rounds and was still making progress; continuing in a fresh turn (continuation ${next}).` };
  }
}

/**
 * A Goal has reached the budget a person set on it. Under continuous running the admins are told
 * once a day and the Goal goes on (true); otherwise false, and the caller stops as it always did.
 */
export function goalBudgetOnlyAlerts(lines: Lines | undefined, agentId: string | undefined, taskId: string, budget: number): boolean {
  if (agentId === undefined || lines?.alertsOnly(agentId) !== true) return false;
  lines.alertOnce(`goal ${taskId}`, GOAL_ALERT_HOURS, `Goal ${taskId} has reached its budget (${budget}). On this organisation the work continues; /goal pause stops it, /goal budget raises the line.`);
  return true;
}

/**
 * A Goal has used its count of continuations or its active time (INV-3002). Under continuous running
 * neither stops it: the admins are told once a day and the Goal goes on while its stall checks pass.
 */
export function goalRunOnlyAlerts(lines: Lines | undefined, agentId: string | undefined, taskId: string, limit: "continuations" | "deadline"): boolean {
  if (!runsContinuously(lines, agentId)) return false;
  const what = limit === "continuations" ? "number of continuations" : "active time";
  lines!.alertOnce(`goal ${taskId} ${limit}`, GOAL_ALERT_HOURS, `Goal ${taskId} has gone past its usual ${what} and is still making progress. On this organisation it continues; /goal pause stops it.`);
  return true;
}

/** The Goal loop's question (GoalLoopDeps.onlyAlerts), for the lines the server sets later. */
type GoalLimit = "continuations" | "deadline" | "budget";
export function goalLimitAlerts(lines: () => Lines | undefined): (task: { id: string; assigneeId?: string }, limit: GoalLimit, budget?: number) => boolean {
  return (task, limit, budget) =>
    limit === "budget" ? goalBudgetOnlyAlerts(lines(), task.assigneeId, task.id, budget ?? 0) : goalRunOnlyAlerts(lines(), task.assigneeId, task.id, limit);
}
