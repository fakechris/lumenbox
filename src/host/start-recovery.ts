/**
 * What a start does about the last process, in one place and one order, before the gate opens (INV-2852).
 *
 * The steps were written at different times and each sat where it was added: stopped work, forks,
 * background jobs, plans, the inbox, interrupted turns, goals, and — somewhere else, started
 * earlier and finishing later — the rescue of tasks nobody is working on. Nothing said when they
 * were all done, so nothing could wait for it.
 *
 * Here they run in the order that makes each one's premise true:
 *
 *   1. what the last process left is read once, before any step changes it;
 *   2. work a person stopped stays stopped, and forks are settled before anything of theirs replays;
 *   3. background jobs and plans are handed back (the extensions are loaded by now);
 *   4. the inbox, then interrupted turns: a turn already begun is further along than a message only
 *      accepted, and each conversation runs in the order queued;
 *   5. goals are looked at again;
 *   6. last, a task still marked as being worked on with nothing behind it is put back on the board
 *      and its chat told — asked of the same evidence the reply sweep reads (work-behind.ts), so a
 *      task whose turn was continued in step 4 or whose reply is owed is not called lost.
 *
 * Then the gate opens with the conclusion. Until it does the bus runs no turn, so every step above
 * reads what the last process left and nothing this one started.
 */
import type { Orchestrator } from "./orchestrator.ts";
import type { Stuck, WorkBehind } from "./rescue.ts";
import type { LastStop } from "./home-lock.ts";
import type { StartGate } from "./start-gate.ts";
import { inHandOf, type InHand } from "./work-behind.ts";

/** What the last process left behind, counted before recovery touched any of it. */
export interface LeftBehind {
  /** Turns that had begun and not ended, forks included. */
  turns: number;
  /** Replies accepted from a chat and not handed over. */
  replies: number;
  /** Tasks the board says somebody is working on. */
  doing: number;
  /** How the run before this one ended, from the home's own record (home-lock.ts); absent where no home is held. */
  stop?: LastStop;
}

/** The conclusion of a start's recovery: what was found and what became of each kind of it. */
export interface Recovered {
  left: LeftBehind;
  forksDropped: number;
  effects: { resumedJobs: number; lostJobs: number; closedPauses: number };
  plans: { resumed: number; closed: number };
  /** Messages accepted before the stop and never started, queued again. */
  messages: number;
  turns: { resumed: number; abandoned: number; parked?: number };
  forks: { continued: number; failed: number };
  goals: number;
  /** Tasks nothing was going to finish, put back on the board. */
  rescued: readonly Stuck[];
}

export type RecoveringHost = Pick<Orchestrator, "turns" | "tasks" | "bus" | "jobWatch" | "sweepPendingWork" | "recoverEffects" | "recoverOrchestrations" | "resumeInterrupted" | "resumeForks" | "rearmGoals">;

/** The one reading of "is anything going to finish this" for a host and its delivery book. */
export function inHandFor(host: Pick<Orchestrator, "turns" | "bus" | "jobWatch">, owed: WorkBehind["owed"]): InHand {
  return inHandOf({
    openTurns: () => host.turns?.interrupted({ includeForks: true }) ?? [],
    bus: host.bus,
    openJobs: (agentId, conversation) => host.jobWatch.openJobs(agentId, conversation).length,
    owed,
  });
}

export interface StartRecovery {
  host: RecoveringHost;
  gate: StartGate<Recovered>;
  /** The evidence every recovery reads; the reply sweep holds the same object. */
  inHand: InHand;
  /** How the last run ended, when the host holds its home. */
  lastStop?: LastStop;
  /** Work a person stopped before the last process ended: its resources are stopped again and confirmed. */
  stoppedWork?: () => Promise<void>;
  /** Puts back the tasks nothing will finish and tells whoever waits on them; given the evidence to ask. */
  rescue: (behind: WorkBehind) => readonly Stuck[];
  /**
   * Recoveries that begin once the gate is open, in this order, and that the start does not wait for: each can take
   * minutes (a box brought back) or waits on a turn (an open event), and none decides what the steps above read.
   */
  afterOpen?: readonly { what: string; run: () => Promise<unknown> }[];
  log: (line: string) => void;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** Runs the recovery in order and opens the gate with its conclusion. A step that throws fails the gate: nothing kept at it runs. */
export async function recoverThenOpen(deps: StartRecovery): Promise<Recovered> {
  const { host, log } = deps;
  try {
    const left: LeftBehind = {
      turns: host.turns?.left({ includeForks: true }).length ?? 0, // by the run that began them, not by when this is read
      replies: deps.inHand.behind.owed().length,
      doing: host.tasks?.list().filter(task => task.status === "doing").length ?? 0,
      ...(deps.lastStop !== undefined ? { stop: deps.lastStop } : {}),
    };
    if (left.stop === "died") log(`start: the last run did not stop on purpose; it left ${plural(left.turns, "turn")} open and ${plural(left.replies, "reply", "replies")} owed`);
    await deps.stoppedWork?.();
    // Forks before their admissions replay (docs/32 §1): this ends what the turn ledger would otherwise resume.
    const forksDropped = await host.sweepPendingWork();
    if (forksDropped > 0) log(`dropped ${plural(forksDropped, "fork")} left open by the last restart; their parents were told`);
    // Effects next (INV-861): a note about a lost background job is queued before the inbox replays.
    const effects = await host.recoverEffects();
    if (effects.resumedJobs + effects.lostJobs + effects.closedPauses > 0) {
      log(`effects after restart: ${effects.resumedJobs} background job(s) handed back, ${effects.lostJobs} lost, ${effects.closedPauses} confirmation(s) closed`);
    }
    // Plans (INV-862) after the fork sweep, which ended their interrupted children; only items without an answer restart.
    const plans = host.recoverOrchestrations();
    if (plans.resumed + plans.closed > 0) log(`plans after restart: ${plans.resumed} continued, ${plans.closed} closed`);
    const messages = host.bus.recover();
    if (messages > 0) log(`resumed ${plural(messages, "message")} accepted before the last restart and never started`);
    const turns = host.resumeInterrupted();
    if (turns.resumed > 0) log(`picking up ${plural(turns.resumed, "turn")} interrupted by a restart`);
    if (turns.abandoned > 0) log(`${plural(turns.abandoned, "interrupted turn")} not picked up again after repeated failures; said so in the transcript`);
    const forks = host.resumeForks(); // background forks go on, or end with what they had (INV-2644)
    if (forks.continued + forks.failed > 0) log(`background forks after restart: ${forks.continued} continued, ${forks.failed} ended with what they had`);
    const goals = host.rearmGoals();
    if (goals > 0) log(`looking again at ${plural(goals, "goal")} that ${goals === 1 ? "was" : "were"} active before the restart`);
    // Last, and it asks the others (INV-2839): a task with an open turn, queued work or an owed reply is not stuck.
    let rescued: readonly Stuck[] = [];
    try {
      rescued = deps.rescue(deps.inHand.behind);
    } catch (error) {
      // The start goes on: a board that could not be swept is a notice not sent, and every other recovery is done.
      log(`rescue after restart did not run: ${error instanceof Error ? error.message : String(error)}`);
    }
    const recovered: Recovered = { left, forksDropped, effects, plans, messages, turns, forks, goals, rescued };
    if (deps.gate.held > 0) log(`start: ${plural(deps.gate.held, "request")} that arrived while recovering ${deps.gate.held === 1 ? "is" : "are"} handled now`);
    deps.gate.open(recovered);
    for (const later of deps.afterOpen ?? []) {
      void Promise.resolve().then(later.run).catch((error: unknown) => log(`${later.what}: ${error instanceof Error ? error.message : String(error)}`));
    }
    return recovered;
  } catch (error) {
    deps.gate.fail(error);
    throw error;
  }
}
