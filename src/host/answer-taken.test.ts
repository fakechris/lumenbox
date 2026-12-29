/**
 * A person's answer, and the turn that was given it (INV-3423).
 *
 * "The person answered and the member has not run yet" and "the member ran on the answer and stopped" used to be one
 * record: a blocked card with an answer on it. The first is the member's move; the second was nobody's — off the
 * person's list as answered, holding the conversation as work in hand, with nothing that would ever end it. The host
 * sees the turn end, so it writes that on the answer, and the card follows.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import { Orchestrator } from "./orchestrator.ts";
import { TurnLedger } from "./resume.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { fixturePrompt } from "../testing/admission.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { holdsConversation } from "./task-attention.ts";
import { taskStage } from "./task-stage.ts";

useTempDirCleanup();

function reply(content: unknown[], stop: Anthropic.Message["stop_reason"] = "end_turn"): Anthropic.Message {
  return { id: "m", type: "message", role: "assistant", model: "scenario", content, stop_reason: stop, stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Message;
}
const say = (text: string) => reply([{ type: "text", text, citations: [] }]);
const WORLD = { undelivered: false, questionPending: false, active: false };

/** Ada is asked for something, blocks her card with a question, and mia answers on the card; `after` is what her next turn does. */
async function askedAndAnswered(after: (stop: () => void) => Anthropic.Message | Promise<Anthropic.Message>, typed?: string) {
  const root = tempDir("agentbox-answer-");
  process.env.AGENTBOX_HOME = root;
  const registry = new AgentRegistry(join(root, "agents"));
  const ada = registry.create({ name: "Ada" });
  let host!: Orchestrator, asked = false, told = false;
  const card = () => host.tasks!.list().find(task => task.assigneeId === ada.id)!;
  host = new Orchestrator({
    registry, useBox: false, inbox: null, turns: new TurnLedger(join(root, "turns.jsonl")),
    client: fakeModel(() => {
      if (!asked) { asked = true; return reply([{ type: "tool_use", id: "toolu_ask", name: "Tasks", input: { action: "update", id: card().id, status: "blocked", note: typed === undefined ? "Which account should it go from?" : "Please tell me: which account it should go from" } }], "tool_use"); }
      if (!told) { told = true; return say("I have asked on the task."); }
      return after(() => host.stopAgent(ada.id, "p-mia"));
    }),
  });
  await host.prompt(ada.id, "Send the supplier the corrected invoice", { userId: "p-mia" }, fixturePrompt({ userId: "p-mia" }, {}));
  await host.settle();
  assert.equal(card().status, "blocked", "the member asked");
  assert.equal(taskStage(card(), WORLD), "person/blocked", "unanswered, it waits on the person");
  // On the card; or, typed, whatever they say next in the conversation, which is taken as the answer (INV-2491).
  if (typed === undefined) host.tasks!.update(card().id, { note: "the work account" }, "p-mia");
  const given = card();
  if (typed !== undefined) await host.prompt(ada.id, typed, { userId: "p-mia" }, fixturePrompt({ userId: "p-mia" }, {}));
  await host.settle();
  return { host, ada, card, given, turns: () => new TurnLedger(join(root, "turns.jsonl")), cleanup: () => { delete process.env.AGENTBOX_HOME; } };
}

test("answered, the member's turn runs on the answer and completes without touching the card: the record says so, nothing is asked of the person, and the conversation is free", async () => {
  const f = await askedAndAnswered(() => say("Sent from the work account."));
  try {
    // Between the answer and the turn: one record, and it says whose move it is.
    assert.equal(f.given.wait?.answer?.taken, undefined);
    assert.equal(taskStage(f.given, WORLD), "working/queued", "answered and not yet taken up is the member's move");
    const card = f.card();
    assert.equal(card.wait?.answer?.taken?.outcome, "completed", "the answer records the turn that was given it and how that turn ended");
    // The host does not unblock it: what the person said may not have been what the member lacked (scenario.test.ts, INV-2491).
    assert.equal(card.status, "blocked");
    assert.equal(taskStage(card, WORLD), "idle", "nothing asked of the person, nothing running: not the member's move any more, and not theirs");
    assert.equal(card.workRoot?.state.status, "answered", "the request was answered in the turn that ended; it is not handed back with nobody to continue it");
    assert.equal(holdsConversation(card), false, "nothing is held behind it: a routine in this conversation is not skipped as busy");
  } finally { f.cleanup(); }
});

// The pair the host cannot tell apart by anything it sees, and so does not try to: after each, a turn given "the answer" ran to
// its end. Whether the question is settled, and whether the work is finished, is the member's to say with the board's own moves.
test("the person says something else while the request waits and the member answers that: the conversation is free, and the request is not ended for them", async () => {
  const f = await askedAndAnswered(() => say("Yes, it went out yesterday."), "By the way, did yesterday's mail go out?");
  try {
    const card = f.card();
    assert.deepEqual([card.wait?.answer?.heard, card.wait?.answer?.taken?.outcome], [true, "completed"], "their message is on record as the answer, and the turn given it ended");
    assert.equal(card.status, "blocked", "the member still lacks what it asked for, and only it can say otherwise");
    assert.equal(card.workRoot?.state.status, "answered");
    assert.equal(holdsConversation(card), false);
  } finally { f.cleanup(); }
});

test("the person answers, the member says the block is over and finishes: the card ends by the board's own rule for a turn ending, and is never asked about", async () => {
  let moved = false;
  const f = await askedAndAnswered(() => {
    if (!moved) { moved = true; return reply([{ type: "tool_use", id: "toolu_on", name: "Tasks", input: { action: "update", id: "t1", status: "doing", note: "Got the account; sending." } }], "tool_use"); }
    return say("Sent from the work account.");
  });
  try {
    const card = f.card(), answer = card.wait?.answer;
    assert.deepEqual([card.status, card.closed], ["done", "delivery"]);
    assert.deepEqual([answer?.what, answer?.by, answer?.text, answer?.taken?.outcome], ["answered", "p-mia", "the work account", "completed"], "ended, the card still says what the person said and which turn was given it");
    assert.equal(card.workRoot?.state.status, "answered");
    assert.deepEqual(f.host.tasks!.age(new Date(Date.now() + 60 * 24 * 3_600_000)).filter(event => event.task.id === card.id), [], "finished work is not asked about");
  } finally { f.cleanup(); }
});

test("answered, the member's turn fails: the answer says so, the card stays where it was, and the same question is not put again", async () => {
  const f = await askedAndAnswered(() => { throw new Error("upstream unavailable"); });
  try {
    const card = f.card();
    assert.equal(card.wait?.answer?.taken?.outcome, "failed");
    assert.equal(card.status, "blocked");
    assert.equal(card.workRoot?.state.status, "waiting", "the request says why it stopped");
    assert.equal(taskStage(card, WORLD), "person/blocked", "no longer the member's move: a turn ended on the answer");
  } finally { f.cleanup(); }
});

test("answered, the turn given the answer fails, the person says carry on and that turn completes: the answer says how the work last ended, and the conversation is free", async () => {
  let failed = false;
  const f = await askedAndAnswered(() => { if (!failed) { failed = true; throw new Error("upstream unavailable"); } return say("Sent from the work account."); });
  try {
    const first = f.card().wait!.answer!;
    assert.equal(first.taken?.outcome, "failed");
    assert.equal(holdsConversation(f.card()), true, "stopped on a failure: the request waits, and says why");
    // Nothing in the words is read: it is a turn of the same task, which is what the turn itself records.
    await f.host.prompt(f.ada.id, "ok, go on", { userId: "p-mia" }, fixturePrompt({ userId: "p-mia" }, {}));
    await f.host.settle();
    const card = f.card(), answer = card.wait!.answer!;
    assert.deepEqual([answer.id, answer.what, answer.by, answer.text], [first.id, "answered", "p-mia", "the work account"], "the person is not asked again, and their answer is the one on record");
    assert.deepEqual(answer.taken, first.taken, "the turn that was given the answer, and that it failed, stays as written");
    assert.equal(answer.since?.outcome, "completed", "the later turn of the same task is recorded beside it: the work went on, and this is how it last ended");
    assert.notEqual(answer.since?.turn, first.taken?.turn);
    assert.equal(card.workRoot?.state.status, "answered");
    assert.equal(holdsConversation(card), false, "a routine in this conversation is not skipped as busy");
    assert.equal(taskStage(card, WORLD), "idle");
    // The ledger, the card and the request agree: the turn the answer names ended completed, for this task.
    const ends = f.turns().executionRecords().records.filter(record => record.event === "end") as unknown as { id: string; outcome?: { how: string }; taskId?: string }[];
    const of = (turn: string | undefined) => ends.filter(end => end.id === turn).at(-1);
    assert.deepEqual([of(answer.taken?.turn)?.outcome?.how, of(answer.taken?.turn)?.taskId], ["failed", card.id]);
    assert.deepEqual([of(answer.since?.turn)?.outcome?.how, of(answer.since?.turn)?.taskId], ["completed", card.id]);
  } finally { f.cleanup(); }
});

// ── the record itself, on a real board ──────────────────────────────────────────────────────────────────────────────
import { TaskStore, type Task } from "./tasks.ts";
import { continueAcrossBudget } from "./long-request.ts";
import { answerTyped, watchPersonWord } from "./person-word.ts";
import { closesWithTurn } from "./task-attention.ts";
import { attentionFor } from "./attention.ts";
import type { CurrentWork } from "../agents/work-attention.ts";

const AGENTS = new Set(["ada"]);
function board(): TaskStore { const store = new TaskStore(null); store.agents = { has: id => AGENTS.has(id) }; return store; }
const rootState = (taskId: string, over: Partial<CurrentWork> = {}): CurrentWork =>
  ({ id: "w1", taskId, owner: "ada", conversation: "main", generation: 1, epoch: 0, principal: "p-mia", status: "running", messages: ["m1"], peers: [], awaiting: [], ...over } as CurrentWork);
/** A person's ordinary request: an automatic root on a card of its own. */
function request(store: TaskStore, title: string): Task {
  const made = store.create({ title, requester: "p-mia", assigneeId: "ada", conversation: "main", workRoot: { automatic: true, state: rootState("") } })!;
  store.workRoots.save([rootState(made.id)], []);
  return store.get(made.id)!;
}
const listed = (store: TaskStore, id: string, list: "mine" | "theirs") => attentionFor({ principalId: "p-mia", identities: [], tasks: store.list(), questions: [], nameOf: name => name, agentIds: AGENTS, personIds: new Set(["p-mia"]), active: () => false, checkPending: () => false, now: new Date() })
  [list].filter(item => item.ref === id).map(item => item.kind + (item.requestWait ? ":" + item.requestWait : "") + (item.decision ? " (decision)" : ""));
const mine = (store: TaskStore, id: string) => listed(store, id, "mine");

test("a long request handed back, continued on the person's word and answered in the chat, is no longer out of reach of the ageing sweep", () => {
  const store = board(), task = request(store, "Reconcile the October books"), start = Date.now();
  continueAcrossBudget(store, { taskId: task.id, workId: "w1", agentId: "ada", conversation: "main", worked: true, origin: "person" }, { continuations: 30, activeMs: 12 * 3_600_000 });
  store.deliveryCommand(task.id, "handoff", "ada", { note: "Reached the turn budget with two accounts left.", stopReason: "turn_budget" }, "turn-1");
  store.workRoots.save([rootState(task.id, { status: "waiting", wait: "handoff", reason: "no registered continuation" })], []);
  store.update(task.id, { note: "Continue" }, "p-mia");
  store.workRoots.save([rootState(task.id)], []);
  store.answerTaken(task.id, store.get(task.id)!.wait!.answer!.id, "turn-2", "completed");
  store.workRoots.save([rootState(task.id, { status: "answered" })], []);
  const card = store.get(task.id)!;
  assert.equal(card.status, "blocked", "the member did not move it, and the host does not guess");
  assert.equal(taskStage(card, WORLD), "idle");
  // Its pursuit ended as an answer, so it is an ordinary card: sitting still, it is asked about like any other. It used to be skipped for good.
  assert.ok(store.age(new Date(start + 60 * 24 * 3_600_000)).some(event => event.task.id === task.id), "asked about after it sat still");
});

test("a long request handed back, continued on the person's word, where the member says it is in hand again and finishes: the card ends with the turn", () => {
  const store = board(), task = request(store, "Reconcile the November books");
  continueAcrossBudget(store, { taskId: task.id, workId: "w1", agentId: "ada", conversation: "main", worked: true, origin: "person" }, { continuations: 30, activeMs: 12 * 3_600_000 });
  store.deliveryCommand(task.id, "handoff", "ada", { note: "Reached the turn budget with two accounts left.", stopReason: "turn_budget" }, "turn-1");
  store.workRoots.save([rootState(task.id, { status: "waiting", wait: "handoff", reason: "no registered continuation" })], []);
  store.update(task.id, { note: "Continue" }, "p-mia");
  const answer = store.get(task.id)!.wait!.answer!;
  store.workRoots.save([rootState(task.id)], []);
  // The member's own move, in the turn given the answer: the hand-back is over.
  assert.equal(store.update(task.id, { status: "doing", note: "Finishing the last two accounts." }, "ada", "turn-2")?.task.status, "doing");
  store.answerTaken(task.id, answer.id, "turn-2", "completed");
  store.workRoots.save([rootState(task.id, { status: "answered" })], []);
  // What the turn's end does for a request answered in its own turn (turn.ts, `closesWithTurn`).
  assert.equal(closesWithTurn(store.get(task.id)), true);
  const ended = store.turnFinished(task.id)!.task;
  assert.deepEqual([ended.status, ended.closed, ended.wait?.answer?.text, ended.wait?.answer?.taken?.outcome], ["done", "delivery", "Continue", "completed"]);
  assert.deepEqual(store.age(new Date(Date.now() + 60 * 24 * 3_600_000)).filter(event => event.task.id === task.id), []);
});

test("only the answer that still stands is marked: a member that asked again keeps its new question", () => {
  const store = board(), task = store.create({ title: "Book the venue", requester: "p-mia", assigneeId: "ada", conversation: "main" })!;
  store.update(task.id, { status: "blocked", note: "Which city?" }, "ada", "turn-1");
  store.update(task.id, { note: "Lisbon" }, "p-mia");
  const first = store.get(task.id)!.wait!.answer!;
  store.update(task.id, { status: "blocked", note: "Which week?" }, "ada", "turn-2"); // asked again inside the turn given the answer
  store.answerTaken(task.id, first.id, "turn-2", "completed");
  const after = store.get(task.id)!;
  assert.equal(after.wait?.note, "Which week?");
  assert.equal(after.wait?.answer, undefined, "the new question is unanswered, and waits on the person");
});

test("typed in the conversation, the message says which answer it is", () => {
  const store = board(), task = store.create({ title: "Book the venue", requester: "p-mia", assigneeId: "ada", conversation: "main" })!;
  store.update(task.id, { status: "blocked", note: "Please tell me: which city" }, "ada", "turn-1");
  const carried = answerTyped(store, "ada", { id: "m1", admissionKind: "person" as const, fromId: "user", fromName: "user", text: "Lisbon", priority: false, receivedAt: "", principalId: "p-mia" } as never);
  assert.deepEqual(carried, { taskId: task.id, id: store.get(task.id)!.wait!.answer!.id });
});

test("a turn ended on the answer without completing and the request was handed back: it is in the work's progress as stopped, and the person is not asked again", () => {
  const store = board(), task = request(store, "Send the supplier the corrected invoice");
  store.update(task.id, { status: "blocked", note: "Which account should it go from?" }, "ada", "turn-1");
  store.workRoots.save([rootState(task.id, { status: "waiting", wait: "confirmation", reason: "waiting for a reply on the task" })], []);
  store.update(task.id, { note: "the work account" }, "p-mia");
  assert.deepEqual(mine(store, task.id), [], "answered and not yet run: the member's move");
  store.answerTaken(task.id, store.get(task.id)!.wait!.answer!.id, "turn-2", "budget");
  store.workRoots.save([rootState(task.id, { status: "waiting", wait: "handoff", reason: "no registered continuation" })], []);
  // It asks nothing specific of the person: not put before them again, and not lost — it is in the work's progress, as stopped,
  // with what they said and how the turn given it ended still on the card.
  assert.deepEqual(mine(store, task.id), []);
  assert.deepEqual(listed(store, task.id, "theirs"), ["waiting:handoff"]);
  const kept = store.get(task.id)!.wait?.answer;
  assert.deepEqual([kept?.what, kept?.by, kept?.text, kept?.taken?.turn, kept?.taken?.outcome], ["answered", "p-mia", "the work account", "turn-2", "budget"]);
});

test("the card ending afterwards does not write over what the person said or which turn was given it", () => {
  const store = board(), task = store.create({ title: "Book the venue", requester: "p-mia", assigneeId: "ada", conversation: "main" })!;
  store.update(task.id, { status: "blocked", note: "Which city?" }, "ada", "turn-1");
  store.update(task.id, { note: "Lisbon" }, "p-mia");
  const answer = store.get(task.id)!.wait!.answer!;
  store.answerTaken(task.id, answer.id, "turn-2", "completed");
  store.update(task.id, { status: "doing" }, "ada", "turn-3");
  store.update(task.id, { status: "done", closed: "delivery" }, "ada", "turn-3");
  const ended = store.get(task.id)!;
  assert.equal(ended.status, "done");
  assert.equal(ended.closed, "delivery", "how the card ended is the card's own fact");
  assert.deepEqual([ended.wait?.answer?.id, ended.wait?.answer?.what, ended.wait?.answer?.by, ended.wait?.answer?.text, ended.wait?.answer?.taken?.turn, ended.wait?.answer?.taken?.outcome],
    [answer.id, "answered", "p-mia", "Lisbon", "turn-2", "completed"]);
  // A wait nobody answered still ends as closed, as before.
  const other = store.create({ title: "Order the cake", requester: "p-mia", assigneeId: "ada", conversation: "main" })!;
  store.update(other.id, { status: "blocked", note: "Which flavour?" }, "ada", "turn-1");
  store.update(other.id, { status: "done", closed: "delivery" }, "ada", "turn-2");
  assert.equal(store.get(other.id)!.wait?.answer?.what, "closed");
});

test("after restart a handed-back reply without a turn receipt is not queued or asked twice", () => {
  const path = join(tempDir("answer-restart-"), "tasks.jsonl");
  const store = new TaskStore(path);
  store.agents = { has: id => AGENTS.has(id) };
  const task = request(store, "Compare two proposals");
  store.deliveryCommand(task.id, "handoff", "ada", { note: "One quote is missing.", stopReason: "turn_budget" }, "first");
  store.update(task.id, { note: "Use the draft quote" }, "p-mia");
  const answer = store.get(task.id)!.wait!.answer!;
  assert.equal(answer.what, "answered");
  // Older turns did not record which reply they consumed. Only the handoff survived.
  store.workRoots.save([rootState(task.id, { status: "waiting", wait: "handoff", reason: "no registered continuation" })], []);
  const restored = new TaskStore(path);
  const card = restored.get(task.id)!;
  assert.equal(taskStage(card, WORLD), "person/blocked");
  assert.deepEqual(mine(restored, task.id), []);
  assert.deepEqual(listed(restored, task.id, "theirs"), ["waiting:handoff"]);
  assert.deepEqual(card.wait?.answer, answer, "do not invent a receipt for an old turn");
  assert.equal(taskStage(card, { ...WORLD, active: true }), "working");
  const delivered: string[] = [];
  watchPersonWord(restored, id => AGENTS.has(id), (_task, _text, _by, id) => delivered.push(id));
  restored.workRoots.save([rootState(task.id, { status: "running", generation: 2 })], []);
  assert.deepEqual(delivered, [], "resuming the work must not deliver the previous answer a second time");
});

test("an old answered request handed back without a turn receipt does not reopen the approval", () => {
  const store = board(), task = request(store, "Print the draft");
  store.update(task.id, { status: "blocked", note: "Please approve: Print two copies" }, "ada", "first");
  assert.deepEqual(mine(store, task.id), ["question (decision)"]);
  store.update(task.id, { note: "Use one copy" }, "p-mia");
  store.workRoots.save([rootState(task.id, { status: "waiting", wait: "handoff" })], []);
  assert.deepEqual(mine(store, task.id), []);
  assert.deepEqual(listed(store, task.id, "theirs"), ["waiting:handoff"]);
});

test("stopping the turn that took the reply records the interruption and never queues another attempt", async () => {
  let attempts = 0;
  const f = await askedAndAnswered(stop => {
    attempts++;
    queueMicrotask(stop);
    return new Promise<Anthropic.Message>(() => {}); // The transport is still awaiting the model when stopped.
  });
  try {
    const card = f.card();
    assert.equal(attempts, 1);
    assert.equal(card.wait?.answer?.taken?.outcome, "interrupted");
    assert.notEqual(taskStage(card, WORLD), "working/queued");
    assert.deepEqual(mine(f.host.tasks!, card.id), []);
  } finally { f.cleanup(); }
});
