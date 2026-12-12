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
 *   - across fresh turns, `ContinuousRun`: three in a row that made no new call, got back no new
 *     result and left the plan and todos as they were end the run as stuck;
 *   - for a Goal, goal-loop.ts's anti-spin, stall and repeat counters.
 *
 * What else still stops a continuous agent is unchanged: a person's stop or pause, the policy gates
 * and grants, the wake rate checked before each fresh turn, the emergency token ceiling
 * (policy-limits.ts) and the repeat replay in turn-budget.ts.
 */

import { MAX_CONTINUATIONS, type RoundRecord } from "./progress.ts";
import type { SpendLimits } from "./spend-limits.ts";

type Lines = Pick<SpendLimits, "alertsOnly" | "alertOnce">;

/** One alert per Goal per day while it stays over its budget. */
const GOAL_ALERT_HOURS = 24;

/** Fresh turns in a row that used every round and brought nothing new: stuck. */
export const FLAT_SLICES = 3;
/** The admins hear about one agent's long run at most once in this many hours; the count is in the conversation. */
export const LONG_RUN_ALERT_HOURS = 24;
/** How many recent calls and results a run remembers when judging what is new. */
const SEEN_LIMIT = 50_000;

/** Whether this agent runs continuously: an organisation's, not put back on stopping lines. */
export function runsContinuously(lines: Pick<SpendLimits, "alertsOnly"> | undefined, agentId: string | undefined): boolean {
  return agentId !== undefined && lines?.alertsOnly?.(agentId) === true;
}

/**
 * One turn's fresh turns past the round limit, for a continuous agent (INV-3002). Undefined from
 * `atRoundLimit` means the agent is not continuous and the old count of three applies.
 *
 * Progress across fresh turns is what the host already records for each round (progress.ts): the
 * calls made (tool and input, so a file written or a message sent with new content is a new call),
 * what they returned, and the plan and todo list. A fresh turn is flat when it made no call the run
 * had not made before, got back no result it had not seen before, and left the plan and todos as they
 * were. The todo list is one input among these: on its own it never stops anything, since a monitor
 * or an investigation can work for many turns without touching it.
 */
export class ContinuousRun {
  private flat = 0;
  private lastState: string | undefined;
  private readonly recent: string[] = [];
  private readonly seen = new Map<string, number>();
  private cursor = 0;
  constructor(private readonly lines: Lines | undefined, private readonly agentId: string, private readonly name: string) {}

  /**
   * Whether a turn's last round withholds its tools, so the model says where it is (INV-410). Not for a continuous agent's own
   * work outside a Goal (INV-3004): its turn goes on in a fresh one at the limit while it makes progress, and a model that
   * obeyed "no tools" there would end the turn with a partial reply instead, and a routine's run with no outcome.
   */
  lastRoundForDelivery(inGoal: boolean): boolean {
    return inGoal || !runsContinuously(this.lines, this.agentId);
  }

  /** Whether this fresh turn brought anything the run had not had; remembers what it did. */
  private broughtSomethingNew(rounds: readonly RoundRecord[]): boolean {
    let fresh = false;
    for (const round of rounds) {
      for (const mark of [...round.signatures.map(signature => `call ${signature}`), ...(round.resultHash !== undefined ? [`result ${round.resultHash}`] : [])]) {
        if (!this.seen.has(mark)) fresh = true;
        // Evict only the last copy of a mark. Repeated observations stay recent.
        const old = this.recent[this.cursor];
        if (old !== undefined && this.seen.get(old) === this.cursor) this.seen.delete(old);
        this.recent[this.cursor] = mark;
        this.seen.set(mark, this.cursor);
        this.cursor = (this.cursor + 1) % SEEN_LIMIT;
      }
    }
    const states = new Set(rounds.map(round => round.stateHash));
    const moved = states.size > 1 || (this.lastState !== undefined && !states.has(this.lastState));
    this.lastState = rounds.at(-1)?.stateHash ?? this.lastState;
    return fresh || moved;
  }

  /**
   * The turn used every round. Undefined when this agent is not continuous, or the turn was not
   * progressing: the old rules apply. Otherwise no cap on fresh turns, and the line to say; or a cap
   * of 0 and why, when three fresh turns in a row brought nothing new.
   */
  atRoundLimit(progressing: boolean, rounds: readonly RoundRecord[], next: number, maxRounds: number): { cap: number; note: string; stuck?: true } | undefined {
    if (!progressing || !runsContinuously(this.lines, this.agentId)) return undefined;
    this.flat = this.broughtSomethingNew(rounds) ? 0 : this.flat + 1;
    if (this.flat >= FLAT_SLICES) {
      const note = `Stopping: ${FLAT_SLICES} fresh turns in a row of ${maxRounds} rounds each made only calls already made, got back only results already seen `
        + "and left the plan and todo list as they were, so nothing new is happening. Say what is left and what is in the way.";
      return { cap: 0, note, stuck: true };
    }
    if (next > MAX_CONTINUATIONS) {
      this.lines?.alertOnce(`long run ${this.agentId}`, LONG_RUN_ALERT_HOURS, `${this.name} has been working on one piece of work for more than ${MAX_CONTINUATIONS * maxRounds} rounds `
        + "and is still bringing back new results. On this organisation it continues; stop it from the agent's page if it should not.", this.agentId);
    }
    return { cap: Number.POSITIVE_INFINITY, note: `Used all ${maxRounds} rounds and was still making progress; continuing in a fresh turn (continuation ${next}).` };
  }
}

/**
 * A Goal has reached the budget a person set on it. Under continuous running the admins are told
 * once a day and the Goal goes on (true); otherwise false, and the caller stops as it always did.
 */
export function goalBudgetOnlyAlerts(lines: Lines | undefined, agentId: string | undefined, taskId: string, budget: number): boolean {
  if (!runsContinuously(lines, agentId)) return false;
  lines!.alertOnce(`goal ${taskId}`, GOAL_ALERT_HOURS, `Goal ${taskId} has reached its budget (${budget}). On this organisation the work continues; /goal pause stops it, /goal budget raises the line.`, agentId);
  return true;
}

/**
 * A Goal has used its count of continuations or its active time (INV-3002). Under continuous running
 * neither stops it: the admins are told once a day and the Goal goes on while its stall checks pass.
 */
export function goalRunOnlyAlerts(lines: Lines | undefined, agentId: string | undefined, taskId: string, limit: "continuations" | "deadline"): boolean {
  if (!runsContinuously(lines, agentId)) return false;
  const what = limit === "continuations" ? "number of continuations" : "active time";
  lines!.alertOnce(`goal ${taskId} ${limit}`, GOAL_ALERT_HOURS, `Goal ${taskId} has gone past its usual ${what} and is still making progress. On this organisation it continues; /goal pause stops it.`, agentId);
  return true;
}

/** The Goal loop's question (GoalLoopDeps.onlyAlerts), for the lines the server sets later. */
type GoalLimit = "continuations" | "deadline" | "budget";
export function goalLimitAlerts(lines: () => Lines | undefined): (task: { id: string; assigneeId?: string }, limit: GoalLimit, budget?: number) => boolean {
  return (task, limit, budget) =>
    limit === "budget" ? goalBudgetOnlyAlerts(lines(), task.assigneeId, task.id, budget ?? 0) : goalRunOnlyAlerts(lines(), task.assigneeId, task.id, limit);
}
