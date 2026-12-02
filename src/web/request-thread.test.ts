import { test } from "node:test";
import assert from "node:assert/strict";
import { threadAnswer } from "./request-thread.ts";
import type { DisplayEntry } from "./transcript.ts";

test("question navigation returns a bounded window around the exact original AskUser call", () => {
  const shown = Array.from({ length: 40 }, (_, index) => ({ kind: "text", role: "assistant", text: `entry ${index}` }) as DisplayEntry);
  shown[5] = { kind: "tools", tools: [{ name: "AskUser", phrase: { en: "asked", zh: "已提问" }, detail: "Which region?", question: { question: "Which region?", questionId: "question-1" } }], background: true };
  const answer = threadAnswer(shown, new URLSearchParams("requests=1&sent=1&tail=6&questionId=question-1"), entries => [...entries]) as DisplayEntry[];
  assert.equal(answer.length, 6);
  assert.equal(answer.some(entry => entry.kind === "tools" && entry.tools.some(tool => tool.question?.questionId === "question-1")), true);
  assert.equal(answer.some(entry => entry.kind === "text" && entry.text === "entry 39"), false, "targeting does not fall back to the latest tail");
});
