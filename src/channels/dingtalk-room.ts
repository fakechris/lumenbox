/**
 * What a DingTalk robot message says about where it was said (INV-2225).
 *
 * The three facts `ChannelManager.handle` decides on — a direct message, a message for the
 * bot, the room's name — read off the fields DingTalk's robot callback carries
 * (open.dingtalk.com/document/development/robot-message-type, "机器人接收消息 > 消息体"):
 *
 * - `conversationType`: `"1"` a one-to-one session (单聊), `"2"` a group (群聊).
 * - `isInAtList`: whether the robot is in the message's @ list.
 * - `conversationTitle`: the group's title, present only in a group (群聊时才有的会话标题).
 *
 * The stream topic does not replace explicit evidence of a mention. The
 * default all-messages policy still admits messages with missing flags.
 */

import type { InboundMessage } from "./manager.ts";

export type RoomFacts = Pick<InboundMessage, "privateChat" | "addressed" | "chatName" | "roomKey">;

export function roomFactsOf(message: {
  conversationType?: string;
  isInAtList?: boolean;
  conversationTitle?: string;
}): RoomFacts {
  if (message.conversationType === "1") return { privateChat: true, addressed: true };
  const title = typeof message.conversationTitle === "string" ? message.conversationTitle.trim() : "";
  return {
    ...(message.conversationType === "2" ? { privateChat: false } : {}),
    ...(typeof message.isInAtList === "boolean" ? { addressed: message.isInAtList } : {}),
    ...(title !== "" ? { chatName: title } : {}),
  };
}
