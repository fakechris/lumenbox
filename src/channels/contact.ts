import type { ChannelManagerDeps, InboundMessage } from "./manager.ts";
import { parseAddress } from "./commands.ts";
import { guestsClosed } from "./strings.ts";

export type ContactTarget = { id: string; name: string };

/** Never resolve an arbitrary @name against the roster for a channel-only sender. */
export function contactRoute(agent: ContactTarget, message: InboundMessage): ReturnType<NonNullable<ChannelManagerDeps["route"]>> {
  const { agentName } = parseAddress(message.text);
  if (message.questionId || message.interaction || message.files?.length ||
      (agentName && agentName !== agent.id && agentName.toLowerCase() !== agent.name.toLowerCase())) {
    return { say: guestsClosed() };
  }
  return { agent, fallback: agent };
}
