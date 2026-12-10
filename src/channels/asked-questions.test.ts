import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { PersonWaits } from "../host/person-waits.ts";
import { QuestionWatch } from "../host/question-expiry.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { questionExpired } from "../web/wait-events.ts";
import { type AskedInChat, AskedQuestions } from "./asked-questions.ts";

useTempDirCleanup();

const T0 = Date.parse("2026-12-10T09:00:00Z");

/** A host's question watch and a chat's table over one home; again over the same home is a restart. */
function open(root: string) {
  const questions = new QuestionWatch(join(root, "questions.jsonl"));
  const asked = new AskedQuestions(() => new PersonWaits<AskedInChat>(join(root, "chat-questions.jsonl")), id => questions.waits(id, T0));
  const ask = (agentId: string, conversationKey: string) => {
    const { question } = questions.ask({ agentId, agentName: agentId, conversation: `conv-${conversationKey}`, question: "Which account?", asker: "feishu:ou_chris", now: T0, ttlMs: 30 * 60_000 });
    asked.asked({ questionId: question.id, agentId, agentName: agentId, identity: "feishu:ou_chris", adapterName: "feishu", conversationKey, question: question.question, expiresAt: question.expiresAt }, T0);
    return question;
  };
  return { questions, asked, ask };
}

test("a question asked in a chat is still answerable there after a restart (INV-2849)", () => {
  const root = tempDir("agentbox-asked-");
  const before = open(root);
  const question = before.ask("ada", "feishu:oc_room");

  const after = open(root);
  const live = after.asked.live(question.id, T0);
  assert.deepEqual([live?.identity, live?.adapterName, live?.conversationKey, live?.agentId], ["feishu:ou_chris", "feishu", "feishu:oc_room", "ada"], "who may answer it, and where, was only in memory");
  assert.equal(after.asked.waitingIn("feishu:oc_room", T0), true);
  after.asked.answered(question.id, "feishu:ou_chris");
  assert.equal(after.asked.live(question.id, T0), undefined);
  assert.equal(open(root).asked.live(question.id, T0), undefined, "answered stays answered across the next restart");
});

test("a question that ended at the host is not answerable in the chat, without the chat's table being told", () => {
  const w = open(tempDir("agentbox-asked-ended-"));
  const answered = w.ask("ada", "feishu:oc_a"), cancelled = w.ask("vic", "feishu:oc_b"), late = w.ask("zed", "feishu:oc_c");
  w.questions.noteReply("ada", "feishu:ou_chris", answered.id, answered.conversation, T0);
  w.questions.agentRemoved("vic", "user:chris");
  assert.equal(w.asked.live(answered.id, T0), undefined, "answered on the page");
  assert.equal(w.asked.live(cancelled.id, T0), undefined, "its agent was removed");
  assert.equal(w.asked.waitingIn("feishu:oc_a", T0), false, "and it holds no new context back");
  assert.notEqual(w.asked.live(late.id, T0), undefined);
  assert.equal(w.asked.live(late.id, late.expiresAt + 1), undefined, "out of time");
});

test("the same agent asking again in a chat replaces what it asked there; another chat's question stays", () => {
  const w = open(tempDir("agentbox-asked-again-"));
  const first = w.ask("ada", "feishu:oc_room"), elsewhere = w.ask("vic", "feishu:oc_other"), second = w.ask("ada", "feishu:oc_room");
  assert.equal(w.asked.live(first.id, T0), undefined);
  assert.notEqual(w.asked.live(second.id, T0), undefined);
  assert.notEqual(w.asked.live(elsewhere.id, T0), undefined);
});

test("question_expired names the question by its id and its conversation, and still carries its words (INV-2849)", () => {
  const questions = new QuestionWatch();
  const { question } = questions.ask({ agentId: "ada", agentName: "Ada", conversation: "topic-7", question: "Which account?", now: T0, ttlMs: 5 * 60_000 });
  const [expiry] = questions.sweep(() => false, T0 + 5 * 60_000 + 1);
  assert.ok(expiry !== undefined && expiry.verdict === "skipped");
  assert.deepEqual(questionExpired(expiry), { type: "question_expired", agentId: "ada", agentName: "Ada", question: "Which account?", verdict: "skipped", questionId: question.id, conversation: "topic-7" });
});
