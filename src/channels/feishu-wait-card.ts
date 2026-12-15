/**
 * The consent card and the question card as Feishu draws them, waiting and ended (INV-2931).
 *
 * A waiting card has its buttons. An ended one is the same message rewritten: the same title and the same request, in
 * grey, with how it ended written on it and no buttons, so nothing on it can be pressed any more. Both are declared as
 * shared cards (`update_multi`), which is what the vendor's update call rewrites: one card, the same for everyone in
 * the chat.
 */

import type { ApprovalCardState, QuestionCardState } from "./manager.ts";
import { CONSENT_BUTTONS, WAIT_ENDED_NOTE, consentTitle, questionTitle } from "./strings.ts";
import type { EndedWaitCard } from "./wait-cards.ts";

const SHARED = { wide_screen_mode: true, update_multi: true };

/**
 * The consent request as a card: the original action verbatim in the body, the three
 * answers as buttons, and a note that the words still work — because a person typing
 * "允许" at a card is right, not wrong.
 */
export function renderApprovalCard(card: ApprovalCardState, chatKey?: string): object {
  const button = (label: string, type: string, reply: string) => ({
    tag: "button",
    text: { tag: "plain_text", content: label },
    type,
    value: {
      approval: card.approvalId,
      reply,
      ...(chatKey !== undefined ? { chatKey } : {}),
    },
  });
  return {
    config: SHARED,
    header: {
      title: {
        tag: "plain_text",
        content: consentTitle(card.agentName),
      },
      template: "orange",
    },
    elements: [
      // The host's phrase for what this does (INV-691), plain text so nothing in it renders as markup.
      ...(card.action !== undefined ? [{ tag: "div", text: { tag: "plain_text", content: card.action } }] : []),
      { tag: "div", text: { tag: "lark_md", content: card.description } },
      // The agent's claim, apart from the action (INV-1651).
      ...(card.agentCase !== undefined ? [{ tag: "note", elements: [{ tag: "plain_text", content: card.agentCase }] }] : []),
      {
        tag: "action",
        actions: [
          button(CONSENT_BUTTONS.once, "primary", "once"),
          button(CONSENT_BUTTONS.always, "default", "always"),
          button(CONSENT_BUTTONS.deny, "danger", "deny"),
        ],
      },
      {
        tag: "note",
        elements: [
          {
            tag: "plain_text",
            content: `${card.stakes} 也可回复 /consent ${card.approvalId} 允许 或 /consent ${card.approvalId} 拒绝。`,
          },
        ],
      },
    ],
  };
}

/**
 * A question as Feishu renders it: the question in the body, each answer a button.
 *
 * Blue, not orange: orange is consent, and a business question wearing the consent colour
 * teaches people that questions are dangerous. The note says words still work, because a
 * person mid-commute answers with a thumb and a person at a desk answers in their own
 * phrasing — both have to land.
 */
export function renderQuestionCard(card: QuestionCardState, chatKey?: string): object {
  const button = (option: string) => ({
    tag: "button",
    text: { tag: "plain_text", content: option },
    type: "default",
    value: {
      ask: option,
      ...(card.questionId !== undefined ? { questionId: card.questionId } : {}),
      ...(chatKey !== undefined ? { chatKey } : {}),
    },
  });
  return {
    config: SHARED,
    header: {
      title: { tag: "plain_text", content: questionTitle(card.agentName) },
      template: "blue",
    },
    elements: [
      { tag: "div", text: { tag: "lark_md", content: card.question } },
      // Feishu lays buttons out horizontally and long options wrap badly; six is already
      // generous for "answerable in a sentence", and past that the words path is better.
      { tag: "action", actions: card.options.slice(0, 6).map(button) },
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: card.questionId !== undefined ? `点按钮，或回复 /answer ${card.questionId} 你的答案。` : "这是旧问题卡；请单独发送新的请求。" }],
      },
    ],
  };
}

/**
 * A consent or question card after its wait ended: what was asked, as it was asked, then the ending in bold as plain
 * text (a name in it is never read as markup), and a note that the buttons are gone. No `action` element at all.
 */
export function renderEndedWaitCard(ended: EndedWaitCard): object {
  const asked = ended.kind === "approval"
    ? [
        ...(ended.card.action !== undefined ? [{ tag: "div", text: { tag: "plain_text", content: ended.card.action } }] : []),
        { tag: "div", text: { tag: "lark_md", content: ended.card.description } },
        ...(ended.card.agentCase !== undefined ? [{ tag: "note", elements: [{ tag: "plain_text", content: ended.card.agentCase }] }] : []),
      ]
    : [{ tag: "div", text: { tag: "lark_md", content: ended.card.question } }];
  return {
    config: SHARED,
    header: {
      title: { tag: "plain_text", content: ended.kind === "approval" ? consentTitle(ended.card.agentName) : questionTitle(ended.card.agentName) },
      template: "grey",
    },
    elements: [
      ...asked,
      { tag: "hr" },
      { tag: "div", text: { tag: "plain_text", content: ended.mark } },
      { tag: "note", elements: [{ tag: "plain_text", content: WAIT_ENDED_NOTE }] },
    ],
  };
}

/** Why the vendor did not take a card update, from its answer; undefined when it did. The SDK resolves with a code for some refusals instead of throwing. */
export function patchRefusal(answer: unknown): string | undefined {
  const { code, msg } = (answer ?? {}) as { code?: unknown; msg?: unknown };
  return typeof code === "number" && code !== 0 ? `feishu card update refused: ${code} ${typeof msg === "string" ? msg : ""}`.trim() : undefined;
}
