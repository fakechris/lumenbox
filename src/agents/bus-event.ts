import type { SEND_NOW } from "./step-interrupt.ts";

/** A chain the bus stopped: who was about to message whom, how deep, and when. */
export interface PausedChain {
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  hops: number;
  at: string;
}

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
  | { type: "turn_started"; agentId: string; conversation: string; turnId: string; inboundCount: number }
  | { type: "turn_finished"; agentId: string; conversation?: string; turnId?: string; outcome?: "failed" }
  | { type: "steered"; agentId: string; conversation: string; messageIds: string[] }
  | {
      type: "turn_failed";
      agentId: string;
      conversation?: string;
      turnId?: string;
      error: string;
      /**
       * Messages still queued for this agent, which the failure did not consume.
       *
       * Reported because they are kept rather than discarded, and a queue nobody mentions is
       * indistinguishable from work that was silently thrown away.
       */
      waiting: number;
    }
  | { type: "turn_interrupted"; agentId: string; conversation?: string; turnId?: string; reason: string }
  | { type: "step_interrupted"; agentId: string; conversation: string; reason: typeof SEND_NOW }
  | { type: "boundary_probe"; agentId: string; kind: string; detail: string }
  /** The teammate chain budget stopped a send (INV-1277); the attention panel shows the pair. */
  | ({ type: "chain_paused" } & PausedChain);
