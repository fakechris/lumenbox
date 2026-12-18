import type Anthropic from "@anthropic-ai/sdk";
import { pruneOldImages } from "./compaction.ts";
import { imageRefusalOf, replaceRefusedImages } from "./image-refusal.ts";

export function rejectedInput(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 400 || status === 413 || status === 422;
}

/** What kind of "too big" a provider is complaining about, or undefined if it is not that. */
export type Overflow = "context-window" | "too-many-images" | "refused-image";

/**
 * Reads a provider error for the two distinct ways a request can be too large.
 *
 * They are separate because the fixes are separate: a context-window overflow is about total tokens
 * and is helped by dropping anything, while an image-count limit is about the *number* of images
 * regardless of size and is only helped by dropping images. Treating them as one thing means
 * shedding text to fix an image-count error and failing again with the same message.
 *
 * Matched on message text because that is what providers actually give us — status codes are shared
 * with unrelated failures, and an over-broad match here would turn a genuine bug into a silent
 * retry. Hence the specific phrases rather than a search for "token" or "large".
 */
export function classifyOverflow(error: unknown): Overflow | undefined {
  // An image the provider cannot read (INV-1353) is recovered the same way: take it out, retry.
  if (imageRefusalOf(error) !== undefined) return "refused-image";
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const imagePhrases = [
    "too many images",
    "too many images or documents",
    "too much media",
    "image count",
  ];
  if (imagePhrases.some(phrase => message.includes(phrase))) return "too-many-images";

  const contextPhrases = [
    "context window",
    "context_window",
    "prompt is too long",
    "context length",
    "context_length_exceeded",
    "maximum context",
    "input length and `max_tokens` exceed",
    "input token limit",
    "too many total text bytes",
    "request too large",
  ];
  if (contextPhrases.some(phrase => message.includes(phrase))) return "context-window";
  return undefined;
}

/**
 * Output this close to the intended cap counts as reaching it: tokenizers land a few
 * tokens short of a hard limit, and misreading a genuine cap stop as truncation would
 * discard a legitimate long answer and pay to regenerate it.
 */
const GENUINE_CAP_MARGIN_TOKENS = 64;

/**
 * Whether a `max_tokens` stop means "the context squeezed the output", not "the
 * answer reached its intended length".
 *
 * The stop reason alone is ambiguous. Output at (or within a margin of) the cap we
 * asked for is a genuine limit stop — append it and move on. Output well *below* that
 * cap with the same stop reason means the provider clamped the output budget to what
 * little context remained: the documented MiniMax shape (thinking eats the clamped
 * budget and an empty message comes back looking complete), and the standard shape on
 * OpenAI-wire endpoints. Such a response is not an answer; it is a symptom of a
 * request that no longer fits.
 *
 * The reference is the cap we *intended* — what this code sends as `max_tokens` —
 * which for this codebase is always `provider.maxTokens`, never a clamped value.
 */
export function isTruncatedByContext(
  response: { stop_reason: string | null; usage: { output_tokens: number } },
  intendedMaxOutput: number
): boolean {
  if (response.stop_reason !== "max_tokens") return false;
  if (intendedMaxOutput <= 0) return false;
  return response.usage.output_tokens < intendedMaxOutput - GENUINE_CAP_MARGIN_TOKENS;
}

/**
 * Sheds content in place so the same round can be retried, and says what it did.
 *
 * Ordered by what costs least to lose. Images first, because they are the bulk and only the newest
 * matters. Then all images, because an image-count limit is not about size. Only then text, and even
 * then the oldest tool results rather than anything the model said — a tool result is evidence the
 * transcript still holds, while dropping the model's own words rewrites the conversation it is
 * mid-way through.
 *
 * `dropped` of zero means nothing further can be shed, which the caller turns into a clear error
 * rather than another attempt.
 */
export function shedForRetry(
  messages: Anthropic.MessageParam[],
  overflow: Overflow,
  keepImages: number,
  reason = ""
): { dropped: number; detail: string } {
  if (overflow === "refused-image") {
    const replaced = replaceRefusedImages(messages, reason);
    return { dropped: replaced, detail: `image_refused: replaced ${replaced} image(s) with a note (${reason})` };
  }
  // An image-count rejection is not about tokens, so keeping even one may be too many.
  const keep = overflow === "too-many-images" ? 0 : keepImages;
  const pruned = pruneOldImages(messages, keep);
  if (pruned.dropped > 0) {
    messages.length = 0;
    messages.push(...pruned.messages);
    return {
      dropped: pruned.dropped,
      detail:
        `dropped ${pruned.dropped} screenshot(s)` +
        (keep === 0 ? " (all of them: the limit is on image count, not size)" : "") +
        `, about ${pruned.reclaimedTokens} tokens`,
    };
  }

  const trimmed = truncateOldestResults(messages);
  if (trimmed.dropped > 0) {
    return {
      dropped: trimmed.dropped,
      detail: `truncated ${trimmed.dropped} older tool result(s), about ${trimmed.chars} characters`,
    };
  }
  return { dropped: 0, detail: "nothing further can be dropped" };
}

/** Tool-result text kept when a retry has to reach for text. Enough to stay evidence. */
const SHED_RESULT_LIMIT = 500;

/**
 * Shortens the oldest oversized tool results, leaving a note where the rest was.
 *
 * Oldest first and results only: the newest results are what the current decision rests on, and the
 * model's own messages are not ours to rewrite. A truncated result says so, because an agent that
 * silently sees less than it did would draw conclusions from an absence.
 */
function truncateOldestResults(
  messages: Anthropic.MessageParam[]
): { dropped: number; chars: number } {
  let dropped = 0;
  let chars = 0;
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if ((block as { type?: string }).type !== "tool_result") continue;
      const result = block as Anthropic.ToolResultBlockParam;
      if (!Array.isArray(result.content)) continue;
      for (const part of result.content) {
        const typed = part as { type?: string; text?: string };
        if (typed.type !== "text" || typeof typed.text !== "string") continue;
        if (typed.text.length <= SHED_RESULT_LIMIT) continue;
        chars += typed.text.length - SHED_RESULT_LIMIT;
        // Both ends, not the head: a build log is thousands of lines of progress and then
        // the error, an exec result ends with its exit code. Head-only kept the noise and
        // dropped the answer, and a later turn re-ran the command to find out how it ended.
        const half = Math.floor(SHED_RESULT_LIMIT / 2);
        typed.text =
          `${typed.text.slice(0, half)}\n[... truncated to fit the context window ...]\n` +
          typed.text.slice(typed.text.length - half);
        dropped += 1;
        // One pass, and only until something was actually freed: shedding the minimum keeps the
        // most evidence, and the retry will come back if it was not enough.
        if (chars > 20_000) return { dropped, chars };
      }
    }
  }
  return { dropped, chars };
}

/** The shedding cut, exposed for its test; not part of the turn's interface. */
export const truncateOldestResultsForTest = truncateOldestResults;
