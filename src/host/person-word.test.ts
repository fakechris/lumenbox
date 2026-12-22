import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { Orchestrator } from "./orchestrator.ts";
import { answerTyped, awaitsPerson, personWordLine, personWordsIn, receiptOf, watchPersonWord } from "./person-word.ts";
import { GOAL_GATE_ACTOR } from "./goal-mode.ts";
import { PLAN_ACTOR } from "./task-deps.ts";
import { lastReport } from "../web/task-board-record.ts";
import { handedFilesNote } from "../channels/drop-files.ts";
import { TaskStore } from "./tasks.ts";
import { fakeModel } from "./testing/fake-model.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const settled = async (done: () => boolean): Promise<void> => { for (let i = 0; i < 300 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 10)); };

test("a result sent back with a reason starts the member's turn, and the reason is in what it reads", async () => {
  // 2026-11-19: "send back" on the page wrote the reason to the task and moved it to doing. Nothing told the member:
  // measured here, against the orchestrator the server runs, the send-back was followed by zero model calls.
  const root = tempDir("person-word-");
  const previousHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  try {
    const registry = new AgentRegistry(join(root, "agents")), mia = registry.create({ name: "Mia" }), board = new TaskStore(null), read: string[] = [];
    const orchestrator = new Orchestrator({
      registry, useBox: false, inbox: null, mcp: null, hooks: null, tasks: board, extensions: null, pendingWork: null,
      client: fakeModel(({ params }) => {
        read.push(JSON.stringify(params.messages.at(-1)?.content));
        return { id: "r", type: "message", role: "assistant", model: "test", content: [{ type: "text", text: "On it." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 4 } } as never;
      }),
    });
    const task = board.create({ title: "Fix the export", requester: "web", assigneeId: mia.id, conversation: "main", origin: { kind: "user" }, signOff: true })!;
    board.update(task.id, { status: "doing" }, mia.id);
    board.deliveryCommand(task.id, "submit", mia.id, { evidence: ["npm test"] });
    assert.equal(board.get(task.id)!.status, "review");
    // What POST /api/tasks/update does with { id, status: "doing", note } from the card's "send back".
    board.update(task.id, { status: "doing", note: "The DST branch is still wrong at 02:30 on the change day." }, "web");
    await settled(() => read.length > 0);
    await orchestrator.settle(5000);
    assert.equal(read.length, 1, "one turn, started by the send-back");
    assert.match(read[0]!, /sent it back to you/);
    assert.match(read[0]!, /The DST branch is still wrong at 02:30 on the change day\./, "the reason, as the person wrote it");
    // An answer written on work that waits is heard the same way; an acceptance starts nothing.
    board.update(task.id, { status: "blocked", note: "Please approve: Ship the fix\nWhy you: it changes invoices." }, mia.id);
    board.update(task.id, { note: "Don't ship: wait for the audit." }, "web");
    await settled(() => read.length > 1);
    await orchestrator.settle(5000);
    assert.match(read[1]!, /answered on.*Don't ship: wait for the audit\./s);
    board.update(task.id, { status: "review", note: "Result: shipped nothing.\nNot done or limits: none" }, mia.id);
    board.update(task.id, { status: "done" }, "web");
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(read.length, 2, "accepting is not something to act on");
  } finally {
    if (previousHome === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("a settled wait reads as one line: what was asked, how it ended, by whom; the newest wait is the one that counts", () => {
  const board = new TaskStore(null), isAgent = (id: string) => id === "mia" || id === "ada";
  const task = board.create({ title: "Renewal notices", requester: "web", assigneeId: "mia", signOff: true })!, now = () => board.get(task.id)!;
  board.update(task.id, { status: "doing" }, "mia");
  assert.equal(receiptOf(now(), isAgent), undefined, "never waited: nothing to settle");
  board.update(task.id, { status: "blocked", note: "请你批准：给 214 位客户发续费通知\n为什么是你：以你的名义发出。", options: ["发出", "不发"] }, "mia");
  assert.equal(receiptOf(now(), isAgent), undefined, "waiting, unanswered");
  board.update(task.id, { note: "noted for the record" }, "host");
  board.update(task.id, { note: "I would not send it." }, "ada");
  assert.equal(receiptOf(now(), isAgent), undefined, "the host's bookkeeping and another agent's remark are not the person's word");
  board.update(task.id, { note: "不发：价目表还没定" }, "web");
  const answered = receiptOf(now(), isAgent)!;
  assert.deepEqual([answered.what, answered.title, answered.by, answered.text], ["answered", "给 214 位客户发续费通知", "web", "不发：价目表还没定"], "about the request by its own title, in the person's words");
  board.update(task.id, { status: "doing" }, "mia");
  assert.equal(receiptOf(now(), isAgent)?.what, "answered", "the member moving on does not unsay it");
  board.deliveryCommand(task.id, "submit", "mia", { note: "Result: drafted, not sent.\nNot done or limits: none" });
  assert.equal(receiptOf(now(), isAgent), undefined, "asked again: a card again, and the old line gives way");
  board.update(task.id, { note: "Looks thin." }, "web");
  board.update(task.id, { status: "doing", note: "Add the price table." }, "web");
  assert.deepEqual([receiptOf(now(), isAgent)!.what, receiptOf(now(), isAgent)!.text], ["returned", "Add the price table."], "the newest answer wins");
  assert.match(personWordLine(now(), receiptOf(now(), isAgent)!), /sent it back to you, saying:\nAdd the price table\./);
  assert.deepEqual(personWordsIn(personWordLine(now(), receiptOf(now(), isAgent)!)).map(said => [said.what, said.task, said.text]), [["returned", task.id, "Add the price table."]], "and read back as the person's words, for the conversation (INV-2379)");
  board.deliveryCommand(task.id, "submit", "mia", { note: "Result: table added.\nNot done or limits: none" });
  board.update(task.id, { status: "done" }, "web");
  assert.equal(receiptOf(now(), isAgent)!.what, "accepted");
  // Ended by the host with nobody's word: a line too, and it does not claim anybody decided.
  const quiet = board.create({ title: "Weekly digest", requester: "web", assigneeId: "mia" })!;
  board.update(quiet.id, { status: "review" }, "channel"); // a result in review: one a person was shown, as every result once was
  board.deliveryCommand(quiet.id, "submit", "mia", { note: "Result: sent." });
  board.update(quiet.id, { status: "done", note: "ended: nothing waited on a look", closed: "delivery" }, "settle");
  assert.deepEqual([receiptOf(board.get(quiet.id)!, isAgent)!.what, receiptOf(board.get(quiet.id)!, isAgent)!.text], ["closed", undefined]);
  // A word is told once, and only a word that asks something of the member.
  const heard: string[] = [], spoke: (string | undefined)[] = [];
  const again = new TaskStore(null);
  watchPersonWord(again, isAgent, (_task, text, by) => { heard.push(text); spoke.push(by); });
  const sent = again.create({ title: "Export", requester: "web", assigneeId: "mia", signOff: true })!;
  again.deliveryCommand(sent.id, "submit", "mia", { note: "Result: fixed." });
  again.update(sent.id, { status: "doing" }, "web");
  again.update(sent.id, { snoozeUntil: null }, "web");
  assert.equal(heard.length, 1, "sent back without a reason is still told, once");
  assert.match(heard[0]!, /without saying why/);
  // Who spoke, for a question asked beside the card (INV-2387): words are the person speaking; a press with none is nobody's.
  again.deliveryCommand(sent.id, "submit", "mia", { note: "Result: fixed again." });
  again.update(sent.id, { status: "doing", note: "Still off by one." }, "ann");
  assert.deepEqual(spoke, [undefined, "ann"], "a send-back without a reason names nobody; one with a reason names who gave it");
});

// INV-2384, INV-2491: which request a typed message answers. The scenario proves the whole episode; this is the choice among several.
test("a typed message answers the newest request waiting on whoever typed it, of any kind, and never a result or one put off", () => {
  const board = new TaskStore(null), told: string[] = [];
  watchPersonWord(board, () => false, (_task, text) => told.push(text));
  const ask = (title: string, note: string, at: string) => { const task = board.create({ title, requester: "chris", assigneeId: "mia" })!; board.update(task.id, { status: "blocked", note }, "mia", undefined, new Date(at)); return task.id; };
  const tell = ask("Name", "Please tell me: what to call it", "2026-11-30T09:00:00Z"), act = ask("Sign in", "请你做：登录供应商后台", "2026-11-30T10:00:00Z");
  const go = ask("Send", "Please approve: send the notices", "2026-11-30T11:00:00Z"), check = ask("Header", "Please check: the invoice header", "2026-11-30T11:30:00Z");
  const off = ask("Later", "Please tell me: the budget", "2026-11-30T12:00:00Z"); board.update(off, { snoozeUntil: "2999-01-01T00:00:00Z" }, "chris");
  const result = board.create({ title: "Export", requester: "chris", assigneeId: "mia" })!.id;
  board.deliveryCommand(result, "submit", "mia", { note: "Result: fixed.\nPlease check: the totals" });
  const typed = (text: string, more: Record<string, unknown> = {}) => answerTyped(board, "mia", { id: text, admissionKind: "person" as const, fromId: "user", fromName: "user", text, priority: false, receivedAt: "", principalId: "chris", ...more } as never);
  const said = (id: string) => receiptOf(board.get(id)!)?.text;
  typed("someone else speaking", { principalId: "dana" });
  // The request waits on a roster id; a sign-in that only looks like it, held by somebody else today, answers nothing (INV-3420).
  typed("a newcomer signed in under her old name", { principalId: "chris", personId: "p-dana" });
  typed("a press on a card", { steerable: false });
  typed("in another conversation", { conversation: "feishu-1" });
  assert.deepEqual([tell, act, go, check].map(said), [undefined, undefined, undefined, undefined], "nobody it waits on typed here: nothing settled");
  typed("the header is right", { principalId: "web:chris-on-the-page", personId: "chris" }); // the page's door names the sign-in; the person is the roster id it found
  assert.deepEqual([said(check), receiptOf(board.get(check)!)?.heard, said(go)], ["the header is right", true, undefined], "the newest request, and only it");
  typed("go ahead");
  typed("明白了，我上传到 /root 了");
  typed("call it Lumen");
  assert.deepEqual([go, act, tell].map(said), ["go ahead", "明白了，我上传到 /root 了", "call it Lumen"], "each next message answers the next newest: a go-ahead, a request to do something, a request for words");
  // Files with no words are the person speaking too (INV-2492): the newest request is answered by what they handed over.
  const binary = ask("Binary", "Please do: send me the acme binary", "2026-11-30T12:30:00Z");
  typed(handedFilesNote("", [{ path: "/home/box/work/chats/main/inbox/acme_0.2.0_linux_amd64", mimeType: "application/octet-stream", sizeBytes: 83886080 }]).trim());
  assert.match(said(binary) ?? "", /随这条消息收到的文件: \/home\/box\/work\/chats\/main\/inbox\/acme_0\.2\.0_linux_amd64/, "a message of files alone settles the request it answers");
  typed("and one more thing");
  assert.deepEqual([said(off), said(result)], [undefined, undefined], "one put off is not on show, and a result waiting to be accepted is accepted on its card");
  assert.ok(!told.some(text => /header|go ahead|root|Lumen/.test(text)), "and the member is not told the typed words a second time");
});

test("goal-gate, plan, and outbox bookkeeping notes never impersonate a person's answer or wake the agent", () => {
  const board = new TaskStore(null), told: string[] = [];
  const isAgent = (id: string) => id === "mia";
  watchPersonWord(board, isAgent, (_task, text) => told.push(text));
  const task = board.create({ title: "钉钉晨报为什么没跑啊", requester: "chris", assigneeId: "mia", conversation: "main" })!;
  board.update(task.id, { status: "blocked", note: "请你做：在钉钉里确认授权码 PSRZ-QPLP" }, "mia");
  // Attach an answer-completion pursuit and finish it via setPursuit (by = GOAL_GATE_ACTOR):
  // previously "goal-gate" was missing from BOOKKEEPERS, so "answered after 0 continuation(s)" was
  // rendered as a user bubble and delivered back to the agent as if the user had replied.
  board.setPursuit(task.id, current => ({ ...current, status: "active" }), "pursuit attached", GOAL_GATE_ACTOR, new Date(), {
    workId: "w-test", objective: task.title, status: "active", completion: "answer", checklist: [],
    limits: { continuations: 10, activeMs: 3_600_000, budget: 1_000_000 },
    spent: { cost: 0, continuations: 0, activeMs: 0, idleStreak: 0, rejections: 0 }, createdAt: new Date().toISOString(),
  });
  board.setPursuit(task.id, current => ({ ...current, status: "complete" }), "answered after 0 continuation(s)");
  // Even when a real person's principalId triggers a system note (/goal budget, level change), origin is "system":
  board.setPursuit(task.id, current => ({ ...current, limits: { ...current.limits, budget: 500_000 } }), "budget set by the person: 500000", "chris");
  board.update(task.id, { level: 3 }, "chris");
  board.update(task.id, { note: "plan item done: summary" }, PLAN_ACTOR);
  board.update(task.id, { note: "draft delivered" }, "outbox");
  assert.equal(receiptOf(board.get(task.id)!, isAgent), undefined, "system-origin notes (even with by=person) must never become a person's receipt");
  assert.deepEqual(told, [], "system-origin notes must never wake the agent via watchPersonWord");
  assert.equal(lastReport(board.get(task.id)!)?.by, "mia", "task board lastReport also ignores system-origin bookkeeping");
  assert.equal(board.get(task.id)!.history.at(-3)?.origin, "system", "level update synthesized note is stamped origin=system");
});

// INV-2831: a supervisor's flag is the host's line about the work, written under the supervisor's id. That id is no
// bookkeeper and no agent, so a line without an origin read as the person answering the request the flag was raised for.
test("a supervisor raising attention on a waiting request is not the person's answer: the member is not woken and the request still waits", () => {
  const board = new TaskStore(null), told: string[] = [], isAgent = (id: string) => id === "mia";
  watchPersonWord(board, isAgent, (_task, text) => told.push(text));
  const task = board.create({ title: "Renew the certificate", requester: "chris", assigneeId: "mia" })!;
  board.update(task.id, { status: "blocked", note: "Please tell me: which domain to renew" }, "mia");
  assert.equal(awaitsPerson(board.get(task.id)!, isAgent), true, "the request waits on the person");
  assert.equal(board.flag(task.id, "supervisor-1", "nobody has looked for an hour"), "raised");
  assert.deepEqual(told, [], "no person word is delivered to the member");
  assert.equal(receiptOf(board.get(task.id)!, isAgent), undefined, "the card does not collapse to an answered line");
  assert.equal(awaitsPerson(board.get(task.id)!, isAgent), true, "and the request still waits on the person");
  assert.equal(board.get(task.id)!.history.at(-1)?.origin, "system", "the flag's line is the host's bookkeeping");
  board.update(task.id, { note: "example.org" }, "chris");
  assert.equal(told.length, 1, "the person's own answer is still delivered");
  assert.match(told[0]!, /example\.org/);
});

// INV-2829: the once-per-word key was the answer's index in a history capped at 30 entries — always 29 once the cap was reached.
test("a person's word reaches the member on work whose history is full, every time and once each", () => {
  const board = new TaskStore(null), told: string[] = [];
  watchPersonWord(board, () => false, (_task, text) => told.push(text));
  watchPersonWord(board, () => false, () => {}); // a second listener: nothing about one watcher depends on being alone
  const task = board.create({ title: "Long work", requester: "chris", assigneeId: "mia" })!;
  const start = Date.parse("2026-12-07T09:00:00Z"), minute = (n: number) => new Date(start + n * 60_000);
  for (let round = 0; round < 24; round++) {
    board.update(task.id, { status: "blocked", note: `Please tell me: question ${round}` }, "mia", undefined, minute(2 * round));
    board.update(task.id, { note: `answer ${round}` }, "chris", undefined, minute(2 * round + 1));
  }
  assert.equal(board.get(task.id)!.history.length, 30, "the history is at its cap");
  assert.equal(told.length, 24, "every answer was delivered, also those written after the history filled");
  assert.deepEqual(told.map(text => /answer (\d+)/.exec(text)?.[1]), Array.from({ length: 24 }, (_, round) => String(round)), "each one once, in order");
  // Two words written in the same instant are two words.
  board.update(task.id, { status: "blocked", note: "Please tell me: one more" }, "mia", undefined, minute(48));
  board.update(task.id, { note: "first half" }, "chris", undefined, minute(49));
  board.update(task.id, { note: "second half" }, "chris", undefined, minute(49));
  assert.deepEqual(told.splice(24).map(text => /(first|second) half/.exec(text)?.[0]), ["first half", "second half"], "both are told");
  board.update(task.id, { snoozeUntil: null }, "chris", undefined, minute(50));
  assert.equal(told.length, 24, "a later change that is not a word says nothing again");
});

// INV-2815: "keep open" with words is the person answering. The line was written as the host's bookkeeping, so the words
// produced no receipt and never reached the member; a bare press and an agent objecting stay bookkeeping.
test("words written with keep open answer the waiting request and reach the member; a bare keep open does not", () => {
  const board = new TaskStore(null), told: string[] = [], isAgent = (id: string) => id === "mia" || id === "ada";
  board.agents = { has: isAgent }; // as the host wires the board
  watchPersonWord(board, isAgent, (_task, text) => told.push(text));
  const start = Date.now(), hour = (n: number) => new Date(start + n * 3_600_000); // a close proposal waits a day after the ask
  const ask = (title: string, reviewerId?: string) => {
    const task = board.create({ title, requester: "chris", assigneeId: "mia", ...(reviewerId !== undefined ? { reviewerId } : {}) })!;
    board.update(task.id, { status: "blocked", note: "Please tell me: which account should I sign in with?" }, "mia", undefined, hour(25));
    assert.ok("task" in board.proposeClose(task.id, "mia", "nobody answered", hour(26)));
    return task.id;
  };
  const worded = ask("Sign in");
  assert.ok("task" in board.opposeClose(worded, "chris", "use the staging account", hour(27)));
  assert.equal(board.get(worded)!.history.at(-1)!.origin, "person");
  assert.deepEqual([receiptOf(board.get(worded)!, isAgent)?.what, receiptOf(board.get(worded)!, isAgent)?.text], ["answered", "objected to closing: use the staging account"]);
  assert.equal(told.length, 1);
  assert.match(told[0]!, /use the staging account/);
  const bare = ask("Sign in again");
  board.opposeClose(bare, "chris", undefined, hour(27));
  const checked = ask("Sign in for a check", "ada");
  board.opposeClose(checked, "ada", "keep it, I am still checking", hour(27));
  assert.deepEqual([bare, checked].map(id => [receiptOf(board.get(id)!, isAgent), board.get(id)!.history.at(-1)!.origin]), [[undefined, "system"], [undefined, "agent"]]);
  assert.equal(told.length, 1, "a press with no words, and an agent's objection, are not the person's word");
});
