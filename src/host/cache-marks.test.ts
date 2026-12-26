/** Where a request to an endpoint with explicit prompt caching is marked, and that nothing else is (cache-marks.ts). */

import assert from "node:assert/strict";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { markingClient, withCacheMarks } from "./cache-marks.ts";

type Message = Anthropic.MessageParam;
const result = (id: string): Anthropic.ToolResultBlockParam => ({ type: "tool_result", tool_use_id: id, content: "ok" });
const step = (id: string): Message[] => [
  { role: "assistant", content: [{ type: "thinking", thinking: "hm", signature: "s" }, { type: "tool_use", id, name: "bash", input: {} }] },
  { role: "user", content: [result(id)] },
];
/** Which messages carry a mark, and on which of their blocks. */
const marks = (messages: readonly Message[]) => messages.flatMap((one, i) => typeof one.content === "string" ? []
  : one.content.flatMap((block, j) => ("cache_control" in block && block.cache_control ? [`${i}.${j}`] : [])));
const bare = (messages: readonly Message[]) => messages.map(one => ({ role: one.role, content: (typeof one.content === "string"
  ? [{ type: "text", text: one.content }] : one.content).map(block => ({ ...block, cache_control: undefined })) }));

test("the newest message is marked, and the message that opened what the next turn will still find", () => {
  const day: Message[] = [{ role: "user", content: "first" }, ...step("a"), { role: "assistant", content: "done" }];
  const opening: Message[] = [...day, { role: "user", content: "second" }];
  assert.deepEqual(marks(withCacheMarks(opening)), ["0.0", "4.0"]);

  // However many calls the turn makes, the message that opened it is still marked: a lookback of 20 would not reach it.
  const long = [...opening, ...Array.from({ length: 30 }, (_, i) => step(`b${i}`)).flat()];
  assert.deepEqual(marks(withCacheMarks(long)), ["4.0", `${long.length - 1}.0`]);
  assert.deepEqual(marks(withCacheMarks([{ role: "user", content: "only" }])), ["0.0"]);
});

test("a mark changes no words, is not kept by the history, and goes on a block that may carry one", () => {
  const messages: Message[] = [
    { role: "user", content: [{ type: "text", text: "look" }, { type: "text", text: "" }] }, ...step("a"),
    { role: "user", content: [result("b"), { type: "text", text: "" }] },
  ];
  const before = structuredClone(messages), sent = withCacheMarks(messages);
  assert.deepEqual(messages, before, "the turn's own messages are as they were");
  assert.deepEqual(marks(sent), ["0.0", "3.0"], "never an empty text block");
  assert.deepEqual(bare(sent), bare(before));
  assert.deepEqual(withCacheMarks([]), []);
});

test("a turn's request carries at most four marks, and a request whose system prompt is not marked carries none", () => {
  const seen: Anthropic.MessageCreateParams[] = [];
  const client = markingClient({ messages: {
    create: (params: Anthropic.MessageCreateParams) => { seen.push(params); }, stream: (params: Anthropic.MessageCreateParams) => { seen.push(params); },
  } } as unknown as Anthropic);
  const messages: Message[] = [{ role: "user", content: "one" }, { role: "assistant", content: "yes" }, { role: "user", content: "two" }];
  const base = { model: "m", max_tokens: 10, messages };
  client.messages.stream({ ...base, system: [{ type: "text", text: "who you are", cache_control: { type: "ephemeral" } }] });
  void client.messages.create({ ...base, system: "Summarise." });
  void client.messages.create(base);
  assert.deepEqual(seen.map(params => marks(params.messages).length), [2, 0, 0]);
  assert.ok((JSON.stringify(seen[0]).match(/"cache_control"/g) ?? []).length <= 4);
});
