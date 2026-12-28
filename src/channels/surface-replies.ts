import { randomBytes } from "node:crypto";
import type { A2uiMessage } from "../host/show-ui-catalog.ts";
import type { ChannelAdapter, InboundMessage } from "./manager.ts";
import { CHAT_CARD_BUTTONS, buttonText, surfaceCard, surfaceText, type SurfaceCardState } from "./surface-card.ts";

type Recipient = { adapter: ChannelAdapter; identity: string; chatKey?: string };
export type SurfacePush = {
  agentId: string; agentName: string; conversation?: string; principalId?: string;
  surfaceId: string; draw?: string; messages: readonly A2uiMessage[]; title?: string;
  close?: boolean; delivery?: (reached: Promise<boolean>) => void;
};
type Posted = { adapter: string; identity: string; thread: string; agentId: string; card: SurfaceCardState };

/** A short reference is only a way to look up a displayed button. The normal interaction path still checks draw, task and cancellation. */
export class SurfaceReplies {
  private readonly posted = new Map<string, Posted>();

  post(input: SurfacePush, to: Recipient, log: (line: string) => void): void {
    const { adapter, identity, chatKey } = to;
    const thread = chatKey ?? identity;
    for (const [code, old] of this.posted) {
      if (old.agentId === input.agentId && old.thread === thread && old.adapter === adapter.name && old.card.surfaceId === input.surfaceId) this.posted.delete(code);
    }
    if (input.close) return;
    const card = surfaceCard(input);
    const byText = !adapter.postSurfaceCard || card.buttons.length > CHAT_CARD_BUTTONS || card.needsForm;
    let code: string | undefined;
    if (byText && input.draw && card.buttons.length && !card.needsForm) {
      do { code = randomBytes(4).toString("hex"); } while (this.posted.has(code));
    }
    if (code) {
      // Session-local, like the chat route. A restart or eviction requires a fresh card, never a guess at the last question.
      if (this.posted.size >= 512) this.posted.delete(this.posted.keys().next().value!);
      this.posted.set(code, { adapter: adapter.name, identity, thread, agentId: input.agentId, card });
    }
    const push = adapter.postSurfaceCard && !byText
      ? adapter.postSurfaceCard(identity, card, chatKey)
      : chatKey !== undefined && adapter.sendToChat
        ? adapter.sendToChat(chatKey, surfaceText(card, code))
        : adapter.send(identity, surfaceText(card, code));
    const reached = push.then(() => true, (error: unknown) => {
      if (code) this.posted.delete(code);
      log(`channel ${adapter.name}: card ${input.surfaceId} not delivered (${error instanceof Error ? error.message : String(error)})`);
      return false;
    });
    input.delivery?.(reached);
  }

  resolve(adapter: string, message: InboundMessage, agent: string | undefined, text: string): InboundMessage | string | undefined {
    if (!/^#pick-/i.test(text)) return undefined;
    const match = /^#pick-([a-f0-9]{8})\s+([1-9]\d*)$/i.exec(text);
    const row = match && this.posted.get(match[1]!.toLowerCase());
    const button = match && row?.card.buttons[Number(match[2]) - 1];
    if (!row || !button || message.files?.length || message.questionId || message.interaction ||
        row.adapter !== adapter || row.identity !== message.identity || row.thread !== (message.threadKey ?? message.chatKey ?? message.identity) ||
        agent !== row.agentId) {
      return "请在原对话中回复最新卡片的编号和选项，或打开应用查看。 / Reply to the latest card in its original chat or open the app.";
    }
    return { ...message, to: { ...message.to, agent: row.agentId }, text: buttonText(row.card, button), cardDraw: row.card.draw, interaction: true };
  }
}
