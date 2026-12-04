/**
 * The three lanes a message waits in, and which one a message belongs to. The bus drains them in
 * this order; `bus.ts` re-exports these names, which is where the rest of the code reads them.
 */

import type { Lane } from "./admission-options.ts";
import type { InboundMessage } from "./admitted-message.ts";

/**
 * The sender of a message the system generates about itself.
 *
 * Its own name so these cannot cascade: a failure notice never produces another one, whatever
 * happens to the turn that receives it.
 */
export const SYSTEM_SENDER = "system";

/** Ordered: `user` beats `agent` beats `background`, and the drain enforces exactly that. */
const LANE_ORDER: readonly Lane[] = ["user", "agent", "background"];

/** The lane a message belongs to, from what it declared or what it is. */
export function laneOf(message: InboundMessage): Lane {
  if (message.lane !== undefined) return message.lane;
  if (message.fromId === "user") return "user";
  if (message.fromId === SYSTEM_SENDER) return "background";
  return "agent";
}

/** User work wins regardless of how long background has waited. Fairness never grants authority. */
export function chooseLane(messages: readonly InboundMessage[], _now: number, _legacyWindow?: number): Lane | undefined {
  return LANE_ORDER.find(lane => messages.some(message => laneOf(message) === lane));
}
