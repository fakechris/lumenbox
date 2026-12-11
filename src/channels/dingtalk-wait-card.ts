/**
 * The variables DingTalk's consent card template is given, waiting and ended (INV-2931).
 *
 * The template is built in the card console and binds `title` and `description`; a rewrite of an instance replaces
 * its variables and nothing else. So an ended card says how it ended in those two, which every template shows, and
 * also sets `ended` for a template that hides its buttons when it is "true".
 */

import type { PersonWaits } from "../host/person-waits.ts";
import type { ApprovalCardState, ApprovalReply } from "./manager.ts";
import type { EndedWaitCard, SentWaitCard } from "./wait-cards.ts";

export interface CardCallbackFrame {
  userId?: string;
  content?: string;
  outTrackId?: string;
}

/** The official callback nests template params; earlier templates also sent them flat. */
export function approvalPressFrom(frame: CardCallbackFrame): { reply: ApprovalReply; userId: string; instanceId: string } | undefined {
  if (typeof frame?.outTrackId !== "string" || frame.outTrackId === "") return undefined;
  try {
    const params = JSON.parse(frame.content ?? "{}") as { action?: unknown; cardPrivateData?: { params?: { action?: unknown } } } | null;
    const reply = params?.cardPrivateData?.params?.action ?? params?.action;
    if (reply === "once" || reply === "always" || reply === "deny") {
      return { reply, userId: typeof frame.userId === "string" ? frame.userId : "", instanceId: frame.outTrackId };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

// The handle survives in WaitCards; keep the wire mode there too, so a legacy handle stays staff-id mode after restart.
export const UNION_CARD_PREFIX = "lumenbox-u-";
export const cardReplyWords = (id: string): string => `请 @机器人，并回复以下其中一行：\n/consent ${id} 允许\n/consent ${id} 一直允许\n/consent ${id} 拒绝`;

export type PendingApprovalCard = { approvalId: string; chatKey: string; identity: string };

export function restoreApprovalCard(ledger: PersonWaits<SentWaitCard> | undefined, adapter: string, handle: string): PendingApprovalCard | undefined {
  const sent = ledger?.list().find(card => card.kind === "approval" && card.adapter === adapter && card.handle === handle);
  if (sent?.chatKey === undefined) return undefined;
  return { approvalId: sent.waitId, chatKey: sent.chatKey, identity: sent.identity };
}

/** The card variables the lumenbox-approval template renders. */
export function approvalVarsFor(card: ApprovalCardState, external = false): {
  title: string;
  description: string;
} {
  return {
    title: `${card.agentName || "An agent"} needs your consent`,
    // The original action verbatim, then what answering means — an approval that
    // paraphrases either is the injection surface the verbatim rule exists to close.
    description: `${card.action !== undefined ? `${card.action}\n\n` : ""}${card.description}\n\n${card.stakes}${external ? `\n\n按钮不可用时，${cardReplyWords(card.approvalId)}` : ""}`,
  };
}

/**
 * The variables of a consent card that ended (INV-2931): the title and the description lead with how it ended, so a
 * template that binds only those two already says it; `ended` is "true" for a template that hides its buttons on it,
 * and `mark` is the ending by itself. The stakes line is left out: nothing is waiting any more.
 */
export function endedVarsFor(ended: EndedWaitCard): Record<string, string> {
  const asked = ended.kind === "approval" ? `${ended.card.action !== undefined ? `${ended.card.action}\n\n` : ""}${ended.card.description}` : ended.card.question;
  return { title: `${ended.mark} · ${ended.card.agentName || "An agent"}`, description: `${ended.mark}\n\n${asked}`, ended: "true", mark: ended.mark };
}
