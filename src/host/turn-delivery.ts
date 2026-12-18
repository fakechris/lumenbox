import type Anthropic from "@anthropic-ai/sdk";

export const LAST_DELIVERY_CALL =
  "[last round] You have one response left in this turn and no tools. Reply now with what " +
  "you have: the result so far, marked partial where it is, and what is left. Anything you " +
  "checkpointed is already safe; do not repeat it, point at it.";

export function responseText(response: Anthropic.Message, separator = ""): string {
  return response.content.flatMap(block => block.type === "text" ? [block.text] : []).join(separator);
}
