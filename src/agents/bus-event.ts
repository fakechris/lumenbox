import type { SEND_NOW } from "./step-interrupt.ts";
import type { SettledMessage } from "./turn-custody.ts";
import type { TurnOutcome } from "./turn-outcome.ts";

/** A chain the bus stopped: who was about to message whom, how deep, and when. */
export interface PausedChain {
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  hops: number;
  at: string;
}

/**
 * What a failure is the failure of (INV-2853). A started turn's names the turn. One with no turn says so itself, in
 * `scope`: the conversation whose messages no turn could be started on, or the agent, when what failed belongs to no
 * conversation (its desktop would not start). A reader is never left to conclude either from an id that is absent.
 */
export type FailedWhere =
  | { conversation: string; turnId: string; scope?: never }
  | { conversation: string; turnId?: never; scope: "conversation"; /** The messages no turn could be started on: what a reader marks. */ messageIds: string[] }
  | { conversation?: never; turnId?: never; scope: "agent" };

export type BusEvent =
  | {
      type: "message_sent";
      fromId: string;
      fromName: string;
      toId: string;
      toName: string;
      priority: boolean;
      text: string;
    }
  | { type: "turn_started"; agentId: string; conversation: string; turnId: string; executionId?: string; inboundCount: number }
  /**
   * A started turn ended: once per turn, from one place (turn-exit.ts, INV-2850). `conversation` is where it ran and
   * `queueConversation` the queue it was taken from; `outcome` is how it ended and `messages` what became of each
   * message it had taken. `turn_finished` and `turn_failed` below are made from this event and follow it.
   */
  | { type: "turn_ended"; agentId: string; conversation: string; queueConversation: string; turnId: string; executionId?: string; outcome: TurnOutcome; messages: SettledMessage[] }
  | { type: "turn_finished"; agentId: string; conversation: string; turnId: string; outcome?: "failed" }
  | { type: "steered"; agentId: string; conversation: string; messageIds: string[] }
  | ({
      type: "turn_failed";
      agentId: string;
      error: string;
      /**
       * Messages still queued for this agent, which the failure did not consume.
       *
       * Reported because they are kept rather than discarded, and a queue nobody mentions is
       * indistinguishable from work that was silently thrown away.
       */
      waiting: number;
    } & FailedWhere)
  /** A turn ended because somebody asked it to: made from `turn_ended` (turn-exit.ts), told once, straight after it, with the word the interrupter gave. */
  | { type: "turn_interrupted"; agentId: string; conversation: string; turnId: string; reason: string }
  | { type: "step_interrupted"; agentId: string; conversation: string; turnId: string; reason: typeof SEND_NOW }
  | { type: "boundary_probe"; agentId: string; kind: string; detail: string }
  /** The teammate chain budget stopped a send (INV-1277); the attention panel shows the pair. */
  | ({ type: "chain_paused" } & PausedChain);
