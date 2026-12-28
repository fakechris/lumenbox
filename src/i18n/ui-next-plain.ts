/**
 * Words the conversation needed to read as finished (INV-2398): a consent's exact text behind its one sentence, and the
 * English singular where a count is one ("1 step", never "1 steps"). A key ending in `One` is the form `tCount` picks for one.
 */
export const UI_NEXT_PLAIN: Record<string, readonly [string, string]> = {
  "ui.next.consent.exact": ["确切的操作", "Exact action"],
  "ui.next.chat.stepsOne": ["{n} 步", "{n} step"],
  "ui.next.diag.turnsOne": ["{n}轮", "{n} turn"],
};
