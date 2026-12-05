import { test } from "node:test";
import assert from "node:assert/strict";
import { promptAdmission, sendMessage, type SendMessageDeps } from "./send-message.ts";
import { questionAnswerOf } from "./question-inbox.ts";

function fixture(answer: "question-not-waiting" | "question-not-for-you" | undefined) {
  const acceptedAt = "2026-12-03T10:00:00.000Z";
  const events: { questionId?: string; at?: string }[] = [];
  let turns = 0;
  const deps: SendMessageDeps = {
    has: () => true,
    modelReady: async () => true,
    surfaceWork: () => undefined,
    chatKeyFor: () => undefined,
    pushToChat: () => {},
    turn: async (_agent, _text, _context, options) => { turns++; options.onAdmitted?.(acceptedAt); },
    transcriptLength: () => 0,
    replySince: () => "",
    settleIn: async () => {},
    admitted: event => events.push(event),
    questionAnswer: () => answer,
    failed: () => {},
    log: () => {},
  };
  return { deps, events, acceptedAt, turns: () => turns };
}

test("an inbox answer is bound to one pending question and the recipient", async () => {
  for (const refusal of ["question-not-waiting", "question-not-for-you"] as const) {
    const state = fixture(refusal);
    const result = await sendMessage(state.deps, { agentId: "ada", conversation: "main", messageId: "m1", text: "Europe", userId: "other", questionId: "q1" });
    assert.equal("refused" in result && result.refused, refusal);
    assert.equal(state.turns(), 0, "a stale or misaddressed answer is not sent");
  }
  const state = fixture(undefined);
  const result = await sendMessage(state.deps, { agentId: "ada", conversation: "main", messageId: "m2", text: "Europe", userId: "chris", questionId: "q1" });
  assert.equal("admitted" in result, true);
  assert.equal(state.events[0]?.questionId, "q1", "settlement receives the exact question id after admission");
  assert.equal(state.events[0]?.at, state.acceptedAt, "the queued event carries the host admission time");
  assert.equal("admitted" in result ? result.at : undefined, state.acceptedAt, "the send response uses that same time");
});

test("an admitted prompt keeps its message identity and host time in the live event", () => {
  const events: unknown[] = [];
  const prompt = promptAdmission(event => events.push(event), "ada", "m1", "hello", "chris", "topic");
  prompt.onAdmitted("2026-12-03T10:00:00.000Z");
  assert.equal(prompt.messageId, "m1");
  assert.deepEqual(events, [{ type: "prompt", agentId: "ada", messageId: "m1", text: "hello", userId: "chris", conversation: "topic", at: "2026-12-03T10:00:00.000Z" }]);
});

test("question-answer checks honor principal aliases and reject expired or cross-person items", () => {
  const question = {
    id: "q1", agentId: "ada", agentName: "Ada", conversation: "main", question: "Which region?",
    asker: "feishu:ou_chris", askedAt: 1, expiresAt: 10_000,
  };
  const people = [{ id: "chris", identities: ["web:chris", "feishu:ou_chris"] }, { id: "other", identities: ["web:other"] }];
  assert.equal(questionAnswerOf([question], people, { agentId: "ada", conversation: "main", questionId: "q1", userId: "web:chris" }, 5), undefined);
  assert.equal(questionAnswerOf([question], people, { agentId: "ada", conversation: "main", questionId: "q1", userId: "web:other" }, 5), "question-not-for-you");
  assert.equal(questionAnswerOf([question], people, { agentId: "ada", conversation: "main", questionId: "q1", userId: "web:chris" }, 10_000), "question-not-waiting");
});
