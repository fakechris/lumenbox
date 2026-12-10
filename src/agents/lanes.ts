/** Which lane a queued message belongs to, and in what order the lanes are served. Read by the bus (bus.ts). */
import type { Lane } from "./admission-options.ts";
import type { InboundMessage } from "./admitted-message.ts";
import { SYSTEM_SENDER } from "./senders.ts";

/** Prefix that marks a turn as woken by a teammate rather than the user. */
export const AGENT_WAKE_CUE = "[agent]";

export { SYSTEM_SENDER };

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

