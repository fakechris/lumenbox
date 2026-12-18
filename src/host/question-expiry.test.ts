/**
 * Questions that expire (INV-526): answered clears silently; expired with a default wakes
 * the agent to proceed on it and tells the chat; expired without one is a skip; the window
 * is bounded; a second question in the same conversation supersedes the first. And
 * (INV-533) only the person who was asked answers it, the ledger survives a restart.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { QUESTION_EXPIRED_CUE, QUESTION_TTL_MAX_MS, QUESTION_TTL_MIN_MS, QUESTION_TTL_MS, QuestionWatch, speakersOf, spokeSince, UNSIGNED } from "./question-expiry.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TaskStore } from "./tasks.ts";
import { attentionFor } from "./attention.ts";

useTempDirCleanup();

const T0 = Date.parse("2026-09-14T09:00:00Z");

test("ending a chat turn after AskUser closes the request without consuming its answer", () => {
  const dir = tempDir("chat-question-"), tasksPath = join(dir, "tasks.jsonl"), questionsPath = join(dir, "questions.jsonl");
  const tasks = new TaskStore(tasksPath), watch = new QuestionWatch(questionsPath);
  const conversation = "feishu-ops", task = tasks.create({
    title: "Confirm the schedule", requester: "feishu:chris", assigneeId: "a1", conversation,
    workRoot: { state: { id: "w1", owner: "a1", conversation, generation: 1, epoch: 0, status: "waiting", wait: "confirmation", messages: ["request"], peers: [], awaiting: [] } },
  })!;
  tasks.update(task.id, { status: "doing" }, "channel");
  watch.followTasks(tasks);
  const { question } = watch.ask({ agentId: "a1", agentName: "Ada", conversation, taskId: task.id, asker: "feishu:chris", question: "UTC or local time?" });
  assert.equal(tasks.turnFinished(task.id)?.task.status, "done");
  assert.ok(watch.waits(question.id));
  const board = new TaskStore(tasksPath), resumed = new QuestionWatch(questionsPath);
  resumed.followTasks(board);
  const needs = () => attentionFor({ tasks: board.list(), questions: resumed.list(), nameOf: id => id, principalId: "chris", identities: ["feishu:chris"] }).mine.map(item => item.kind);
  assert.deepEqual(needs(), ["question"]);
  assert.deepEqual(resumed.noteReply("a1", "feishu:chris", question.id, conversation), [question]);
  assert.equal(board.get(task.id)?.status, "done");
  assert.deepEqual(needs(), []);
  assert.deepEqual(resumed.closedIn("a1", conversation), []);
});

test("ordinary board closes retire only bound questions and replay their history after a restart", () => {
  const path = join(tempDir("question-task-close-"), "questions.jsonl"), tasks = new TaskStore(null);
  const task = tasks.create({ title: "Finish report", requester: "web", assigneeId: "a1" })!;
  const watch = new QuestionWatch(path), ask = { agentId: "a1", agentName: "Ada", question: "Which report?" };
  const closed = watch.ask({ ...ask, conversation: "main", taskId: task.id }).question;
  const unrelated = watch.ask({ ...ask, conversation: "elsewhere", taskId: "other" }).question;
  const second = watch.ask({ ...ask, conversation: "another-thread", taskId: task.id }).question;
  watch.followTasks(tasks);
  assert.equal(tasks.update(task.id, { status: "done" }, "web")?.task.status, "done");
  assert.deepEqual(watch.list(), [unrelated]);
  const replay = new QuestionWatch(path);
  assert.deepEqual(replay.list(), [unrelated]);
  assert.deepEqual(replay.closedIn("a1", "main"), [closed]);
  assert.deepEqual(replay.closedIn("a1", "another-thread"), [second]);
});

test("an answered question clears; an expired one goes to its default and says so; one without a default is skipped", () => {
  const watch = new QuestionWatch();
  const linked = watch.ask({ agentId: "a1", agentName: "Ada", conversation: "main", question: "EU or US region?", fallback: "EU, as last quarter", options: ["EU", "US"], turnId: "turn-1", toolUseId: "call-1", now: T0 }).question;
  watch.ask({ agentId: "a2", agentName: "Bob", conversation: "feishu-x", question: "Which account?", now: T0 });
  watch.ask({ agentId: "a3", agentName: "Cy", conversation: "main", question: "Ship Friday?", fallback: "yes", now: T0 });
  assert.equal(watch.list(T0).length, 3);
  assert.deepEqual(watch.list(T0).find(question => question.id === linked.id), linked, "the answer options and original tool identity survive persistence in the watch");

  // Before the window: nothing due, except the one that was answered.
  const early = watch.sweep(q => q.agentId === "a3", T0 + 60_000);
  assert.deepEqual(early.map(e => [e.question.agentId, e.verdict]), [["a3", "answered"]]);
  assert.equal(watch.list(T0 + 60_000).length, 2);

  const due = watch.sweep(() => false, T0 + QUESTION_TTL_MS + 1);
  assert.deepEqual(due.map(e => [e.question.agentId, e.verdict]), [["a1", "default"], ["a2", "skipped"]]);
  const byDefault = due[0]!;
  assert.ok(byDefault.verdict === "default");
  assert.ok(byDefault.cue.startsWith(QUESTION_EXPIRED_CUE));
  assert.match(byDefault.cue, /No answer in 4 hours to your question "EU or US region\?"\. Proceed on the default you named — EU, as last quarter — and say in one line/);
  assert.match(byDefault.toChat, /^Ada: no answer to "EU or US region\?" in 4 hours — going with the default: EU, as last quarter$/);
  const skipped = due[1]!;
  assert.ok(skipped.verdict === "skipped");
  assert.match(skipped.cue, /The person has moved on; treat it as skipped: decide it yourself/);
  assert.equal(watch.list(T0 + QUESTION_TTL_MS + 1).length, 0, "settled either way");
  assert.deepEqual(watch.sweep(() => false, T0 + QUESTION_TTL_MS * 2), [], "nothing fires twice");
});

test("the window is bounded, and a second question in the same conversation replaces the first", () => {
  const watch = new QuestionWatch();
  const short = watch.ask({ agentId: "a1", agentName: "Ada", conversation: "main", question: "q", ttlMs: 1, now: T0 }).question;
  assert.equal(short.expiresAt - short.askedAt, QUESTION_TTL_MIN_MS);
  const second = watch.ask({ agentId: "a1", agentName: "Ada", conversation: "main", question: "q2", ttlMs: 365 * 86_400_000, now: T0 });
  assert.equal(second.question.expiresAt - second.question.askedAt, QUESTION_TTL_MAX_MS);
  assert.equal(second.superseded?.question, "q", "the first is settled, not silently dropped");
  assert.deepEqual(watch.list(T0).map(q => q.question), ["q2"], "one open question per conversation");
  assert.deepEqual(watch.list(T0 + QUESTION_TTL_MAX_MS + 1), [], "an expired item is not pending while the sweep is waiting");
});

test("only the person who was asked answers it (INV-533)", () => {
  const watch = new QuestionWatch();
  const asked = watch.ask({ agentId: "a1", agentName: "Ada", conversation: "feishu-oc_x", question: "Which account — work or personal?", fallback: "work", asker: "feishu:ou_chris", now: T0 }).question;

  // A colleague in the same room says something. The transcript rule would call that an
  // answer; the watch does not, because the question was put to somebody.
  assert.deepEqual(watch.sweep(() => true, T0 + 60_000), [], "somebody else talking is not an answer");
  assert.equal(watch.list(T0 + 60_000).length, 1);

  // Their own reply is.
  assert.deepEqual(watch.noteReply("a1", "feishu:ou_mia", asked.id, asked.conversation, T0 + 1).length, 0, "a reply from the wrong person changes nothing");
  assert.deepEqual(watch.noteReply("a1", "feishu:ou_chris", "wrong", asked.conversation, T0 + 1), []);
  assert.deepEqual(watch.noteReply("a1", "feishu:ou_chris", asked.id, "another-room", T0 + 1), []);
  assert.deepEqual(watch.noteReply("a1", "feishu:ou_chris", asked.id, asked.conversation, T0 + QUESTION_TTL_MS), []);
  assert.deepEqual(watch.noteReply("a1", "feishu:ou_chris", asked.id, asked.conversation, T0 + 1).map(q => q.id), [asked.id]);
  assert.deepEqual(watch.sweep(() => false, T0 + 60_000).map(e => e.verdict), ["answered"]);

  // Put on the page to the person whose turn asked it (INV-2340): Ivy, who shares the sandbox, speaking in the
  // conversation does not answer Dee's question, so it still expires to its default; Dee's own words, or her answer
  // from her inbox, do. A question put to nobody is answered by anybody, as before.
  const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
  const resolve = (id: string) => (id === "ding:dee-staff" ? "dee" : id);
  const ivySpoke = [{ role: "user", text: "lunch?", at: at(1), fromPerson: true, by: ["ivy"] }];
  const deeSpoke = [...ivySpoke, { role: "user", text: "the work account", at: at(2), fromPerson: true, by: ["ding:dee-staff"] }];
  const page = new QuestionWatch();
  const toDee = page.ask({ agentId: "a1", agentName: "Ada", conversation: "main", question: "Which account?", fallback: "work", forPerson: "dee", now: T0 }).question;
  assert.equal(spokeSince(ivySpoke, toDee, resolve, "ann"), false, "somebody else in the sandbox is not an answer");
  assert.equal(spokeSince(deeSpoke, toDee, resolve, "ann"), true, "Dee's words, from any of her identities");
  assert.equal(spokeSince([{ role: "user", text: "go", at: at(1), fromPerson: true }], toDee, resolve, "dee"), true, "a message with nobody signed in is the sole Admin's");
  assert.equal(spokeSince([{ role: "user", text: "go", at: at(1), fromPerson: true }], toDee, resolve, "ann"), false);
  assert.equal(spokeSince([{ role: "user", text: "[host] carry on", at: at(1), host: true }], toDee, resolve, "dee"), false, "the host's words are nobody's answer");
  // An answer written on a card reaches the agent in the host's voice, and is still its writer speaking (INV-2387): the
  // entry it was heard under says whose words it carried, as a typed message's does. A press that said nothing names nobody.
  const carried = (wordOf?: string) => [{ role: "user", text: "[The person answered on t1 …]", at: at(1), ...speakersOf([{ fromId: "system", ...(wordOf !== undefined ? { wordOf } : {}) }]) }];
  assert.equal(spokeSince(carried("ding:dee-staff"), toDee, resolve, "ann"), true, "Dee's answer on the card answers Dee's question");
  assert.equal(spokeSince(carried("ivy"), toDee, resolve, "ann"), false, "Ivy's answer on a card does not");
  assert.equal(spokeSince(carried(), toDee, resolve, "dee"), false, "a wordless press is not speech");
  assert.equal(spokeSince(carried(UNSIGNED), toDee, resolve, "dee"), true, "written with nobody signed in: the sole Admin's, as a typed message is");
  assert.equal(spokeSince(carried(UNSIGNED), toDee, resolve, "ann"), false);
  assert.equal(spokeSince(ivySpoke, { askedAt: T0 }, resolve, "ann"), true, "a question put to nobody: anybody's words");
  assert.deepEqual(page.sweep(question => spokeSince(ivySpoke, question, resolve, "ann"), T0 + QUESTION_TTL_MS + 1).map(e => e.verdict), ["default"], "Ivy spoke; the agent still gets its default");
  const again = page.ask({ agentId: "a1", agentName: "Ada", conversation: "main", question: "Which account?", forPerson: "dee", now: T0 }).question;
  assert.deepEqual(page.noteReply("a1", "ivy", again.id, "main", T0 + 1), [], "Ivy cannot answer it from her inbox");
  assert.deepEqual(page.noteReply("a1", "dee", again.id, "main", T0 + 1).map(q => q.id), [again.id], "Dee can, from hers");
  assert.deepEqual(page.list(T0 + QUESTION_TTL_MS + 1), []);
  // INV-2398: typed on the page, the answer was left in "needs you" until the next sweep, up to a minute: it leaves when the
  // message arrives, by the same rule — Ivy's message does not answer Dee's question, Dee's does, another conversation's nothing.
  const typed = page.ask({ agentId: "a1", agentName: "Ada", conversation: "main", question: "Which account?", forPerson: "dee", now: T0 }).question;
  page.noteSaid("a1", "main", "ivy", resolve, "ann", T0 + 1);
  page.noteSaid("a1", "goal-3", "ding:dee-staff", resolve, "ann", T0 + 1);
  assert.deepEqual(page.list(T0 + 1).map(q => q.id), [typed.id]);
  page.noteSaid("a1", "main", "ding:dee-staff", resolve, "ann", T0 + 2);
  assert.deepEqual([page.list(T0 + 2), page.sweep(() => false, T0 + QUESTION_TTL_MS + 1).map(e => e.verdict)], [[], ["answered"]], "gone at once, and never its default");
});

test("an explicitly answered question cannot apply its default after restart before the sweep", () => {
  const dir = tempDir("agentbox-answered-");
  try {
    const path = join(dir, "questions.jsonl");
    const first = new QuestionWatch(path);
    const q = first.ask({ agentId: "a1", agentName: "Ada", conversation: "room", question: "Which?", asker: "one", fallback: "us", now: T0 }).question;
    assert.equal(first.noteReply("a1", "one", q.id, "room", T0 + 1).length, 1);
    assert.equal(first.noteReply("a1", "one", q.id, "room", T0 + 2).length, 0);
    const restored = new QuestionWatch(path);
    assert.deepEqual(restored.list(T0), []);
    assert.deepEqual(restored.sweep(() => false, T0 + QUESTION_TTL_MS), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a pending question survives a restart, with its default and its clock (INV-533)", () => {
  const dir = tempDir("agentbox-questions-");
  try {
    const path = join(dir, "questions.jsonl");
    const first = new QuestionWatch(path);
    const asked = first.ask({ agentId: "a1", agentName: "Ada", conversation: "feishu-oc_x", question: "Which account?", fallback: "work", asker: "feishu:ou_chris", now: T0 }).question;
    first.ask({ agentId: "a2", agentName: "Bob", conversation: "main", question: "settled before the restart", now: T0 });
    first.sweep(() => true, T0 + 60_000); // a2's is answered and written as settled

    // The process stops. Everything still open is still open, with the same window.
    const after = new QuestionWatch(path);
    assert.deepEqual(after.list(T0).map(q => [q.id, q.question, q.fallback, q.asker, q.expiresAt]), [[asked.id, "Which account?", "work", "feishu:ou_chris", T0 + QUESTION_TTL_MS]]);
    const due = after.sweep(() => false, T0 + QUESTION_TTL_MS + 1);
    assert.deepEqual(due.map(e => e.verdict), ["default"]);

    // And a third start sees nothing open: the settlement is on the ledger too.
    assert.deepEqual(new QuestionWatch(path).list(T0 + QUESTION_TTL_MS + 1), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("expiry retains the work version that asked, rather than adopting a later user request", () => {
  const dir=tempDir("question-work-scope-");
  try {
    const path=join(dir,"questions.jsonl"), work={id:"install",owner:"Mia",conversation:"main",generation:2,epoch:1};
    new QuestionWatch(path).ask({agentId:"Mia",agentName:"Mia",conversation:"main",question:"Which directory?",work,now:T0});
    const expiry=new QuestionWatch(path).sweep(()=>false,T0+QUESTION_TTL_MS+1)[0]!;
    assert.deepEqual(expiry.question.work,work,"the host can version-check the continuation after a restart");
  } finally {rmSync(dir,{recursive:true,force:true});}
});
