/**
 * Where a request says "cached up to here", for an endpoint that caches only what it is told to
 * (`promptCaching`: Claude, and a custom model whose slot turns prompt caching on).
 *
 * The system prompt carried the only marks, so the conversation was read again at the full price on
 * every call: a long turn of tool calls paid for its whole history once per call. Two more marks, of
 * the four a request may carry:
 *   - the newest message, so the next call of the turn reads everything up to it;
 *   - the newest message before it that somebody's words opened. A mark looks back over at most 20
 *     positions, and the start of a turn needs what the turn before opened with: its tool results
 *     are stored shorter than they were sent and its thinking is not stored, so nothing after that
 *     message matches, and a turn of many calls puts it out of reach of the newest mark.
 *
 * Put on a copy as the request leaves the client: the marks move with every call, a history that kept
 * old ones would run past the four, and what the turn holds stays the words themselves. Only where the
 * system prompt is marked too. A summary, a memory pass or a review marks nothing: nobody sends its
 * messages again, and a write costs more than plain input.
 */

import type Anthropic from "@anthropic-ai/sdk";

const MARK = { type: "ephemeral" } as const;

/** Words, not only tool results: what opened a turn. */
const opens = (message: Anthropic.MessageParam) =>
  message.role === "user" && (typeof message.content === "string" || message.content.every(block => block.type !== "tool_result"));

/** The message with a mark on its last block that may carry one, or as it is where none may. */
function marked(message: Anthropic.MessageParam): Anthropic.MessageParam {
  const blocks: Anthropic.ContentBlockParam[] = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
  const at = blocks.findLastIndex(block => block.type === "text" ? block.text !== "" : block.type === "tool_result" || block.type === "tool_use" || block.type === "image");
  return at < 0 ? message : { ...message, content: blocks.map((block, i) => (i === at ? { ...block, cache_control: MARK } as typeof block : block)) } as Anthropic.MessageParam;
}

export function withCacheMarks(messages: readonly Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const newest = messages.length - 1, opened = messages.findLastIndex((message, i) => i < newest && opens(message));
  return messages.map((message, i) => (i === newest || i === opened ? marked(message) : message));
}

/** The client with the marks put on as each request leaves (provider.ts `clientFor`). */
export function markingClient(client: Anthropic): Anthropic {
  const calls = client.messages as unknown as Record<"create" | "stream", (params: Anthropic.MessageCreateParams, ...rest: unknown[]) => unknown>;
  for (const method of ["create", "stream"] as const) {
    const send = calls[method].bind(calls);
    calls[method] = (params, ...rest) => {
      const cached = Array.isArray(params.system) && params.system.some(block => block.cache_control != null);
      return send(cached ? { ...params, messages: withCacheMarks(params.messages) } : params, ...rest);
    };
  }
  return client;
}
