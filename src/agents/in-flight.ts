/**
 * The turns in flight: the one answer to "is something running" (INV-2850).
 *
 * That question used to have a different source for each asker. The bus kept its running turns by
 * the conversation a turn was taken from, and told its events under the conversation the turn ran
 * in, so a colleague's turn made the person's conversation read as running with nothing to show
 * for it. A reader that named no conversation was answered about `main`, so an agent working in a
 * chat thread, a routine or a fork read as idle. And the page's facts were cleared for the whole
 * agent whenever any of its conversations ended a turn.
 *
 * Here a turn in flight is one entry, written in two places and nowhere else: `TurnExits.started`
 * adds it and `TurnExits.ended` removes it (turn-exit.ts). Every reader asks this set, and says
 * which question it is asking:
 *
 *   - `runningIn(agent, conversation)`: a turn is writing in this conversation;
 *   - `occupying(agent, conversation)`: a turn holds this conversation, because it was taken from
 *     its queue or runs in it, so nothing else may start here;
 *   - `of(agent)`: every turn of the agent, for whoever means "any conversation".
 */
import type { TurnInterrupt } from "./step-interrupt.ts";
import { requestInterrupt } from "./active-turn.ts";

/** What a turn is for, as the bus knows it from what it was started on. */
export type TurnFor =
  /** A person's own message. */
  | "person"
  /** A colleague's message, in the conversation it was addressed to. */
  | "colleague"
  /** A colleague's errand run beside a person's waiting work, which gives way to it. */
  | "errand"
  /** A goal's own continuation or verification. */
  | "goal"
  /** An interrupted turn taken up again. */
  | "resume"
  /** The host's own prompt: a routine, a fork, a reminder, a result. `origin` says which, when the host said. */
  | "host";

export interface InFlightTurn {
  solo?: boolean; // Own turn, without changing the meaning of a typed reply.
  chatModel?: string;
  /** The delegation the turn runs under, when it is a member's: only messages of that delegation join it while it runs. */
  delegation?: string;
  /** The interrupted turn this one goes on for, when it is a resumption. */
  resumes?: string;
  /** Who the turn is for, by roster id, as its first message was admitted (INV-3378). */
  personId?: string;
  agentId: string;
  /** The conversation the turn runs and writes in. */
  conversation: string;
  /** The queue it was taken from and serialised on: the same, except for a colleague's turn, which runs in a conversation of its own. */
  queueConversation: string;
  /** One id for the turn: the events, the turn ledger and this entry name it the same. */
  turnId: string;
  executionId: string;
  inboundCount: number;
  startedAt: string;
  for: TurnFor;
  origin?: string;
  workId?: string;
  principalId?: string;
  controller: TurnInterrupt;
  /** True when the turn was started on a person's message, not by a wake. */
  userDriven: boolean;
  routineRunId?: string;
  effectStarted?: boolean;
  /** A person's work is moving in this turn — their message, or the host continuing it: side work yields (INV-1824). */
  forPerson?: boolean;
}

/** The key a conversation's turns are serialised on: one agent within one queue conversation. */
export function workerKey(agentId: string, conversation: string): string {
  return `${agentId}\0${conversation}`;
}

export class InFlight {
  private readonly turns = new Map<string, InFlightTurn>();

  /** The turns by the key they are serialised on. Read only: the two writers are below. */
  get byQueue(): ReadonlyMap<string, InFlightTurn> {
    return this.turns;
  }

  /** A turn started. Called by `TurnExits.started` and by nothing else. */
  start(turn: InFlightTurn): void {
    this.turns.set(workerKey(turn.agentId, turn.queueConversation), turn);
  }

  /** A turn ended. Called by `TurnExits.ended` and by nothing else. */
  end(turn: InFlightTurn): void {
    const key = workerKey(turn.agentId, turn.queueConversation);
    if (this.turns.get(key) === turn) this.turns.delete(key);
  }

  get size(): number {
    return this.turns.size;
  }

  all(): InFlightTurn[] {
    return [...this.turns.values()];
  }

  /** Every turn of one agent, in any conversation. */
  of(agentId: string): InFlightTurn[] {
    return this.all().filter(turn => turn.agentId === agentId);
  }

  /** The turn writing in this conversation, if one is. */
  runningIn(agentId: string, conversation: string): InFlightTurn | undefined {
    return this.all().find(turn => turn.agentId === agentId && turn.conversation === conversation);
  }
  /** Whom the turn running in this conversation answers, by roster id (a chat contact by their sign-in); undefined when it is nobody's. */
  personIn(agentId: string, conversation: string): string | undefined {
    const turn = this.runningIn(agentId, conversation);
    return turn?.personId ?? turn?.principalId;
  }

  stopTurn(agentId: string, conversation: string, turnId: string, executionId: string): boolean {
    const turn = this.runningIn(agentId, conversation);
    if (!turn || turn.turnId !== turnId || turn.executionId !== executionId) return false;
    requestInterrupt(turn, { by: "person", reason: "stopped" });
    return true;
  }

  /** A turn that holds this conversation: taken from its queue, or running in it. */
  occupying(agentId: string, conversation: string): InFlightTurn | undefined {
    return this.turns.get(workerKey(agentId, conversation)) ?? this.runningIn(agentId, conversation);
  }
}
