/**
 * The words a ShowUI card's own controls say when the agent named none (INV-3360): the Approve pair and what it says once
 * pressed. Small on purpose: the card bundle (a2ui-approve.ts) and the chat card (surface-card.ts) both import it.
 */
export const UI_CARD_WORDS = {
  "ui.card.allow": ["允许", "Allow"],
  "ui.card.reject": ["拒绝", "Reject"],
  "ui.card.allowed": ["已允许", "allowed"],
  "ui.card.rejected": ["已拒绝", "rejected"],
} as const satisfies Record<string, readonly [zh: string, en: string]>;

/** A card word in a language: Chinese unless English was asked for. */
export function cardWord(key: keyof typeof UI_CARD_WORDS, english: boolean): string {
  return UI_CARD_WORDS[key][english ? 1 : 0];
}
