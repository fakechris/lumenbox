/**
 * The variables DingTalk's consent card template is given, waiting and ended (INV-2931).
 *
 * The template is built in the card console and binds `title` and `description`; a rewrite of an instance replaces
 * its variables and nothing else. So an ended card says how it ended in those two, which every template shows, and
 * also sets `ended` for a template that hides its buttons when it is "true".
 */

import type { ApprovalCardState } from "./manager.ts";
import type { EndedWaitCard } from "./wait-cards.ts";

/** The card variables the lumenbox-approval template renders. */
export function approvalVarsFor(card: ApprovalCardState): {
  title: string;
  description: string;
} {
  return {
    title: `${card.agentName || "An agent"} needs your consent`,
    // The original action verbatim, then what answering means — an approval that
    // paraphrases either is the injection surface the verbatim rule exists to close.
    description: `${card.action !== undefined ? `${card.action}\n\n` : ""}${card.description}\n\n${card.stakes}`,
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
