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

test("a press on Needs you lands on the message it is about, also when it is older than the window: marked, never a guess (INV-2739)", () => {
  const said = (text: string, extra: Record<string, unknown> = {}) => ({ kind: "text", role: "assistant", text, ...extra }) as DisplayEntry;
  const shown: DisplayEntry[] = Array.from({ length: 40 }, (_, index) => said(`entry ${index}`, { turnId: `turn-${index}` }));
  shown[4] = { kind: "text", role: "user", text: "Please reconcile October", turnId: "turn-park", causedBy: ["message-1"] };
  shown[5] = said("checking the board", { turnId: "turn-park", aside: true });
  shown[6] = said("The invoice needs you.", { turnId: "turn-park" });
  const read = (query: string) => threadAnswer(shown, new URLSearchParams(`requests=1&tail=6&${query}`), entries => [...entries]) as DisplayEntry[];
  const landed = (entries: DisplayEntry[]) => entries.filter(entry => entry.anchored === true).map(entry => (entry.kind === "text" ? entry.text : entry.kind));
  // The turn that asked: its last words to the person, not its commentary nor the person's message that opened it.
  const byTurn = read("turn=turn-park");
  assert.deepEqual([byTurn.length, landed(byTurn)], [6, ["The invoice needs you."]]);
  assert.equal(byTurn.some(entry => entry.kind === "text" && entry.text === "entry 39"), false, "the window is around it, not the newest part");
  // No turn on record for it: the person's message that opened the work.
  assert.deepEqual(landed(read("message=message-1")), ["Please reconcile October"]);
  // A turn the conversation does not hold falls to the message; neither held: the newest part, nothing marked.
  assert.deepEqual(landed(read("turn=elsewhere&message=message-1")), ["Please reconcile October"]);
  const none = read("turn=elsewhere");
  assert.deepEqual([landed(none), none.some(entry => entry.kind === "text" && entry.text === "entry 39")], [[], true]);
});
