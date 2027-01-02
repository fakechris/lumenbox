/**
 * What needs me (INV-543): the questions with my name on them, the closes I have not
 * objected to, the reviews I owe and the tasks of mine that have been nudged — and,
 * separately, what I am waiting on. Somebody else's items are not mine.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { TaskStore } from "./tasks.ts";
import { attentionFor } from "./attention.ts";
import { newPursuit } from "./goal-mode.ts";
import type { Task } from "./tasks.ts";
import type { WatchedQuestion } from "./question-expiry.ts";

const T0 = Date.parse("2026-09-15T09:00:00Z");
const task = (over: Partial<Task>): Task => ({
  id: "t1",
  title: "a task",
  status: "open",
  requester: "p-chris",
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
  history: [],
  ...over,
});
const question = (over: Partial<WatchedQuestion>): WatchedQuestion => ({
  id: "q1",
  agentId: "a1",
  agentName: "Ada",
  conversation: "feishu-oc_x",
  question: "Which account?",
  askedAt: T0,
  expiresAt: T0 + 3_600_000,
  ...over,
});
const nameOf = (id: string) => ({ "p-chris": "Chris", "p-mia": "Mia", bot: "Ada" })[id] ?? id;

test("two lists, soonest first, and somebody else's items are not mine", () => {
  const handoff = task({ status: "doing", assigneeId: "bot", workRoot: { automatic: true, state: {
    id: "w", owner: "bot", taskId: "t1", conversation: "main", epoch: 1, generation: 1, status: "waiting",
    wait: "handoff", messages: ["m"], peers: [], awaiting: [],
  } } });
  const responded = task({ ...handoff, kept: 1, status: "blocked", wait: {
    id: "ask", by: "bot", at: "t", for: "blocked", on: handoff.requester,
    answer: { id: "response", what: "answered", by: handoff.requester, at: "t2" },
  } });
  const after = attentionFor({ principalId: handoff.requester, identities: [], nameOf, questions: [], tasks: [responded] });
  assert.equal(after.mine.length, 0, "once answered, the task waits on its assignee");
  assert.deepEqual(after.theirs.map(item => item.ref), [handoff.id]);
  for (const principalId of ["p-chris", "p-mia"]) {
    const view = attentionFor({ principalId, identities: [], nameOf, questions: [], tasks: [handoff] });
    assert.deepEqual(view.mine, []);
    assert.deepEqual(view.theirs.map(item => [item.ref, item.requestWait]), principalId === handoff.requester ? [["t1", "handoff"]] : []);
  }
  const answer = attentionFor({
    principalId: "p-chris",
    identities: ["feishu:ou_chris"],
    nameOf,
    questions: [
      question({ asker: "feishu:ou_chris", fallback: "the work account", options: ["us", "eu"], turnId: "turn-1", toolUseId: "call-1" }),
      question({ id: "q2", asker: "feishu:ou_mia", question: "Mia's question" }),
      question({ id: "q-expired", asker: "feishu:ou_chris", question: "Expired question", expiresAt: T0 }),
    ],
    tasks: [
      task({ id: "t-close", title: "old thread", closeProposal: { by: "bot", at: "2026-09-14T09:00:00Z", reason: "superseded", decideBy: "2026-09-16T09:00:00Z" } }),
      task({ id: "t-review", title: "the delta", status: "review", reviewerId: "p-chris", assigneeId: "bot" }),
      task({ id: "t-nudged", title: "answer Q1-Q5", due: "2026-09-10T23:59:59.000Z", aging: { nudges: 2, lastNudgedAt: "2026-09-14T09:00:00Z", reason: "overdue" }, assigneeId: "bot" }),
      task({ id: "t-waiting", title: "supplier quote", waitingOn: "the supplier", assigneeId: "bot" }),
      task({ id: "t-hers", title: "Mia's task", requester: "p-mia" }),
      task({ id: "t-done", title: "finished", status: "done" }),
      // The work the question was asked in: one thing to answer, listed once as the question, not again as its work.
      task({ id: "t-asked", title: "pick a region", status: "doing", assigneeId: "a1", conversation: "feishu-oc_x" }),
    ],
    now: new Date(T0),
  });

  assert.deepEqual(answer.mine.map(item => [item.kind, item.ref]), [
    ["question", "feishu-oc_x"],
    ["review", "t-review"],
  ], "soonest deadline first; the review has no date so it is last");
  // A nudge and a close proposal carry a safe default: to read, not to decide (docs/121 §3).
  assert.deepEqual(answer.unread.map(item => [item.kind, item.ref]), [["nudged", "t-nudged"], ["close-proposal", "t-close"]]);
  assert.match(answer.mine.find(item => item.kind === "question")!.detail, /with no answer it goes with: the work account/);
  assert.deepEqual(answer.mine.find(item => item.kind === "question")!.answer, { agentId: "a1", conversation: "feishu-oc_x", options: ["us", "eu"], questionId: "q1" }, "choices and stable identity survive the pending projection");
  assert.equal(answer.mine.some(item => item.title === "Expired question"), false, "an expired watch is not still presented as pending");
  const close = answer.unread.find(item => item.kind === "close-proposal")!;
  assert.match(close.detail, /Say nothing and it closes/);
  assert.deepEqual(close.ignored, { code: "closes-at", at: "2026-09-16T09:00:00Z" });
  // Nudged twice: silence archives it one gap after the last nudge, and the row says so, and when (INV-2680).
  const nudged = answer.unread.find(item => item.kind === "nudged")!;
  assert.equal(nudged.archiveAt, "2026-09-16T09:00:00.000Z");
  assert.match(nudged.detail, /close it, move the date, or say carry on\. With no answer it is archived at 2026-09-16T09:00:00\.000Z\.$/);
  assert.deepEqual(answer.theirs.map(item => [item.ref, item.detail]), [["t-waiting", "waiting on the supplier"]]);

  // Mia's question and Mia's task are hers.
  assert.equal(answer.mine.some(item => item.title === "Mia's question"), false);
  assert.equal(answer.theirs.some(item => item.title === "Mia's task"), false);
});

test("the operator's own credential sees everything with a clock on it", () => {
  const answer = attentionFor({
    principalId: "",
    identities: [],
    all: true,
    nameOf,
    questions: [question({ asker: "feishu:ou_mia" })],
    tasks: [
      task({ id: "t-hers", requester: "p-mia", aging: { nudges: 1, lastNudgedAt: "2026-09-14T09:00:00Z", reason: "idle" } }),
      task({ id: "t-waits", requester: "p-mia", waitingOn: "the supplier", aging: { nudges: 2, lastNudgedAt: "2026-09-14T09:00:00Z", reason: "idle" } }),
      // A move since the last nudge keeps the record with its count at zero: answered, not waiting to be asked (INV-2868).
      task({ id: "t-answered", requester: "p-mia", aging: { nudges: 0, lastNudgedAt: "2026-09-14T10:00:00Z", reason: "idle" } }),
      task({ id: "t-snoozed", requester: "p-mia", snoozeUntil: "2026-09-22T09:00:00Z",
        aging: { nudges: 1, lastNudgedAt: "2026-09-14T09:00:00Z", reason: "idle" } }),
    ],
    now: new Date(T0),
  });
  assert.deepEqual([answer.mine.map(item => item.kind), answer.unread.map(item => item.kind)], [["question"], ["nudged", "nudged"]]);
  // Once more to ask, then a gap; waiting on somebody outside, it is never archived, and the row promises nothing (INV-2680).
  assert.deepEqual(answer.unread.map(item => [item.ref, item.archiveAt, item.ignored?.code]), [["t-hers", "2026-09-18T09:00:00.000Z", "archived-at"], ["t-waits", undefined, "stays-open"]]);
  assert.ok(!answer.unread.some(item => item.ref === "t-answered"), "a task the person moved after the last nudge is not asked about again (INV-2868)");
  assert.doesNotMatch(answer.unread.find(item => item.ref === "t-waits")!.detail, /archived/);
});

test("a paused teammate chain is everyone's to see, with either agent as the way back in (INV-1277)", () => {
  const answer = attentionFor({
    principalId: "p-mia",
    identities: [],
    tasks: [],
    questions: [],
    nameOf,
    paused: [{ fromId: "a1", fromName: "Ada", toName: "Bob", hops: 4, at: "2026-10-19T08:30:00.000Z" }],
    now: new Date(T0),
  });
  const row = answer.unread.find(item => item.kind === "paused");
  assert.ok(row !== undefined, "shown without being the operator");
  assert.equal(answer.mine.length, 0, "stopped is the safe state: to read, with the way to let them continue");
  assert.equal(row.ref, "a1");
  assert.match(row.title, /Ada ↔ Bob: paused after 4 turns with no person/);
  assert.match(row.detail, /message either of them/);
});

test("a task whose mandate went stale waits on the person whose word it was (INV-1457)", () => {
  const stale = task({ id: "t7", requester: "p-mia", assigneeId: "bot", mandate: { by: "p-chris", strength: "explicit", grantedAt: "2026-09-01T00:00:00.000Z", stale: { at: "2026-09-15T08:00:00.000Z", reasons: ["requester-cannot-drive"] } } });
  const mine = attentionFor({ principalId: "p-chris", identities: [], tasks: [stale], questions: [], nameOf, now: new Date(T0) }).mine;
  assert.equal(mine.length, 1);
  assert.deepEqual({ kind: mine[0]!.kind, ref: mine[0]!.ref, with: mine[0]!.with }, { kind: "reauthorize", ref: "t7", with: "Ada" });
  assert.match(mine[0]!.detail, /can no longer command/);
  assert.deepEqual(mine[0]!.reauthorization, { requesterName: "Chris", accessLost: true, automatic: false }, "name the grantor, not the task requester or assignee");
  assert.equal(attentionFor({ principalId: "p-mia", identities: [], tasks: [stale], questions: [], nameOf, now: new Date(T0) }).mine.length, 0, "not Mia's to re-authorise");
  const withdrawn = task({ ...stale, mandate: { ...stale.mandate!, withdrawn: { at: "t", by: "p-chris", reason: "stop" } } });
  assert.equal(attentionFor({ principalId: "p-chris", identities: [], tasks: [withdrawn], questions: [], nameOf, now: new Date(T0) }).mine.length, 0, "a withdrawn mandate asks nobody");
});

test("answered work asks for what it waits on, not for permission again (INV-3415)", () => {
  const at = new Date(T0).toISOString(), pursuit = newPursuit({ objective: "Look into it", workId: "w", completion: "answer" });
  const shown = (status: "active" | "complete") => attentionFor({ principalId: "p-chris", identities: [], questions: [], nameOf, now: new Date(T0), tasks: [task({
    id: "t8", requester: "p-chris", assigneeId: "bot", status: "blocked", pursuit: { ...pursuit, status },
    mandate: { by: "p-chris", strength: "explicit", grantedAt: at, stale: { at, reasons: ["requester-cannot-drive"] } },
    history: [{ at, by: "bot", status: "blocked", note: "Which one?", options: ["Go on", "Stop"] }],
  })] }).mine.map(item => item.kind);
  assert.deepEqual(shown("active"), ["reauthorize"]);
  assert.deepEqual(shown("complete"), ["question"]);
});

test("reauthorization distinguishes a goal's automatic retry from a reply in the original conversation", () => {
  const pursuit = newPursuit({ objective: "Finish the report", workId: "w", completion: "answer" });
  const access = "requester-cannot-drive";
  const recovery = (reasons: NonNullable<NonNullable<Task["mandate"]>["stale"]>["reasons"], over: Partial<Task> = {}) => {
    const goal = task({ assigneeId: "bot", conversation: "main", pursuit,
      mandate: { by: "p-chris", strength: "explicit", grantedAt: new Date(T0).toISOString(), stale: { at: new Date(T0).toISOString(), reasons } },
      ...over });
    return attentionFor({ principalId: "p-chris", identities: [], tasks: [goal], questions: [], nameOf, now: new Date(T0) }).mine[0]!.reauthorization;
  };
  assert.deepEqual(recovery([access]), { requesterName: "Chris", accessLost: true, automatic: true });
  assert.equal(recovery([access], { pursuit: { ...pursuit, status: "paused", pausedReason: "continuations" } })?.automatic, false);
  assert.equal(recovery([access], { requester: "p-mia" })?.automatic, true, "an otherwise valid mandate needs no grantor reply");
});

test("a message the host could not get into a chat after its retries is everyone's to see (INV-1460)", () => {
  const answer = attentionFor({ principalId: "p-mia", identities: [], tasks: [], questions: [], nameOf, now: new Date(T0), undeliverable: [{ id: "r1", chatKey: "feishu:oc_9", purpose: "attention under t3", attempts: 3, lastError: "ECONNRESET" }] });
  assert.equal(answer.mine.length, 1);
  assert.deepEqual({ kind: answer.mine[0]!.kind, ref: answer.mine[0]!.ref }, { kind: "undeliverable", ref: "feishu:oc_9" });
  assert.match(answer.mine[0]!.detail, /3 attempts; last: ECONNRESET/);
});

test("every live task has a stage by the table, a blocked task with options is a question for its requester, and the world is read for delivery and activity (INV-1464)", () => {
  const asks = task({ id: "t3", status: "blocked", assigneeId: "bot", conversation: "feishu-oc_1", history: [{ at: "t", by: "bot", status: "blocked", note: "us or eu?", options: ["us", "eu"] }] });
  const working = task({ id: "t4", status: "doing", assigneeId: "bot", conversation: "feishu-oc_2" });
  const stuck = task({ id: "t5", status: "doing", assigneeId: "bot", conversation: "feishu-oc_3" });
  const answer = attentionFor({
    principalId: "p-chris", identities: [], tasks: [asks, working, stuck], questions: [], nameOf, now: new Date(T0),
    undeliverable: [{ id: "r1", chatKey: "feishu:oc_3", purpose: "notice", attempts: 3 }],
    chatKeyOf: conversation => ({ "feishu-oc_3": "feishu:oc_3" })[conversation],
    active: t => t.id === "t4",
  });
  assert.deepEqual(answer.stages, { t3: "person/answer", t4: "working", t5: "person/delivery" });
  const question = answer.mine.find(item => item.ref === "t3");
  assert.deepEqual({ kind: question?.kind, stage: question?.stage, with: question?.with }, { kind: "question", stage: "person/answer", with: "Ada" });
  assert.deepEqual(question?.answer, { agentId: "bot", conversation: "feishu-oc_1", options: ["us", "eu"] }, "answerable where it is listed: to whom, where, and the choices (INV-1825)");
  assert.match(question?.detail ?? "", /us or eu\? — us \/ eu/);
  assert.equal(answer.theirs.find(item => item.ref === "t4")?.stage, "working");
  // INV-1923: a blocked task whose agent wrote what it needs of the person is listed as that request, in its words —
  // also when it offered no answers to choose from, which before was nobody's to act on. Put off, it is not asked again until then.
  const wrote = task({ id: "t6", status: "blocked", assigneeId: "bot", history: [{ at: "t", by: "bot", status: "blocked", note: "请你做：登录供应商后台\n为什么是你：验证码只发到你的手机\n我同时在做：九月的对账" }] });
  const pendingApproval = task({ id: "t8", status: "blocked", assigneeId: "bot",
    history: [{ at: "t", by: "bot", status: "blocked", note: "Please approve: Send the invoice" }],
    aging: { nudges: 1, lastNudgedAt: new Date(T0).toISOString(), reason: "idle" },
  });
  const parked = task({ id: "t7", status: "blocked", assigneeId: "bot", history: [{ at: "t", by: "channel", status: "blocked", note: "the turn failed" }] });
  const asked = attentionFor({ principalId: "p-chris", identities: [], tasks: [wrote, parked, pendingApproval], questions: [], nameOf, now: new Date(T0) });
  const item = asked.mine.find(row => row.ref === "t6");
  assert.deepEqual([item?.kind, item?.title, item?.detail, item?.ask?.kind, item?.with], ["question", "登录供应商后台", "验证码只发到你的手机。我同时在做：九月的对账。", "act", "Ada"]);
  assert.deepEqual(asked.mine.filter(row => row.ref === pendingApproval.id).map(row => [row.kind, row.ask?.kind]), [["question", "approve"]]);
  assert.ok(!asked.unread.some(row => row.ref === pendingApproval.id), "the pending approval takes precedence over the generic reminder");
  assert.ok(!asked.mine.some(row => row.ref === "t7") && asked.theirs.some(row => row.ref === "t7"), "work parked by a failure is still not a request");
  const later = attentionFor({ principalId: "p-chris", identities: [], tasks: [{ ...wrote, snoozeUntil: new Date(T0 + 3_600_000).toISOString() }], questions: [], nameOf, now: new Date(T0) });
  assert.equal(later.mine.length, 0);
});

test("a pending approval is mine, first on the strip, with the agent, what it asked and when (INV-1627)", async () => {
  const { urgencyOf } = await import("./attention.ts");
  const out = attentionFor({
    principalId: "p-chris", identities: [], tasks: [], nameOf,
    questions: [question({})],
    approvals: [{ id: "ap-1", agentId: "a2", agentName: "Vic", description: "bash — cd /home/box/work;\n  find . -name '.scratch*' | xargs rm", action: "run a command in the box", requestedAt: "2026-09-15T08:36:16.275Z" }],
    now: new Date(T0),
  });
  const approval = out.mine.find(item => item.kind === "approval");
  assert.ok(approval);
  assert.equal(approval.ref, "ap-1");
  assert.equal(approval.title, "Allow or refuse: Vic wants to run a command in the box");
  // The gate expires what waited an hour (approval-wait.ts): the item says so, and when. The code keeps its name for clients.
  assert.deepEqual([approval.deadline, approval.ignored], ["2026-09-15T09:36:16.275Z", { code: "refused-at", at: "2026-09-15T09:36:16.275Z" }]);
  // Asked a day ago or a minute ago, the line says how long in words, not a UTC clock slice (INV-2869).
  assert.match(approval.detail, /^bash — cd \/home\/box\/work; find \. -name '\.scratch\*' \| xargs rm · asked 24 min ago$/);
  assert.equal(approval.with, "Vic");
  assert.ok(urgencyOf("approval") < urgencyOf("question") && urgencyOf("question") < urgencyOf("spend-limit") && urgencyOf("spend-limit") < urgencyOf("review"));
});

test("a task an agent reviews is the team's, not mine, even for the operator; foreground items are decisions or notices (INV-1647, INV-2738)", async () => {
  const { isDecision } = await import("./attention.ts");
  const out = attentionFor({
    principalId: "", identities: [], all: true, nameOf,
    agentIds: new Set(["bot", "vic"]),
    questions: [],
    tasks: [
      task({ id: "t-team", title: "[临时·bob-audit] 判别臂B", status: "review", requester: "bot", assigneeId: "vic", reviewerId: "bot" }),
      task({ id: "t-mine", title: "the delta", status: "review", reviewerId: "p-chris", assigneeId: "bot" }),
    ],
    now: new Date(T0),
  });
  assert.deepEqual(out.mine.filter(item => item.kind === "review").map(item => item.ref), ["t-mine"]);
  assert.equal(out.stages["t-team"], "review");
  assert.equal(out.stages["t-mine"], "person/review");
  const decides = (kind: string) => isDecision({ kind: kind as never });
  assert.ok(["approval", "outbox", "secret", "handover", "credentials", "question", "review", "reauthorize", "routine-paused", "undeliverable", "team-memory"].every(decides));
  assert.ok(!["close-proposal", "nudged", "flagged", "paused", "unanswered", "verification", "org-knowledge", "box-update", "spend-limit", "provider-resting"].some(decides));
  assert.equal(isDecision({ kind: "exception", decision: false }), false, "what the source says of the one item wins over its kind");
});

test("an approval item carries the task's level and the agent's labelled case; a question item says what the agent leans to (INV-1651)", () => {
  const out = attentionFor({
    principalId: "p-chris", identities: [], tasks: [], nameOf,
    questions: [question({ asker: "p-chris", recommended: "the work account" })],
    approvals: [{ id: "ap-1", agentId: "a2", agentName: "Vic", description: "bash — rm -rf build", requestedAt: "2026-11-06T04:00:00.000Z", why: "the build is stale", taskLevel: 4 }],
    now: new Date(T0),
  });
  assert.match(out.mine.find(item => item.kind === "approval")!.detail, /· task L4 · Vic says \(its own words, not checked\): the build is stale$/);
  assert.match(out.mine.find(item => item.kind === "question")!.detail, /· Ada leans to: the work account$/);
});

test("an urgent event leads what needs a person, ahead of a question with a deadline, and so does the stall of an urgent routine (INV-2643)", () => {
  const skip = { name: "Disk watch", code: "member_paused", count: 2, since: "2026-12-03T04:00:00.000Z", reason: "Ada is paused" };
  const { mine, unread } = attentionFor({
    principalId: "", identities: [], all: true, tasks: [], nameOf: id => (id === "ada" ? "Ada" : id),
    questions: [{ id: "q1", agentId: "ada", agentName: "Ada", conversation: "main", question: "Which account?", askedAt: "2026-12-03T04:00:00.000Z", expiresAt: "2026-12-03T05:00:00.000Z" }] as never,
    routinesStalled: [{ id: "x1", subject: "queue-check", agent: "ada", skip: { ...skip, name: "Queue check" } }, { id: "x2", subject: "disk-watch", agent: "ada", skip, urgent: true }],
    urgentEvents: [{ id: "x3", reason: "Urgent: Disk alert — db-1 disk at 97%. Ada is on it, and its background work has made way.", attempt: 2, agent: "ada" }],
    // A notice no chat door could carry (INV-2680) is listed the same way, and does not lead.
    notices: [{ id: "x4", reason: "t9 \"file the receipts\" was archived", attempt: 1, agent: "ada" }],
  });
  // The urgent routine's stall needs a person; the urgent event itself is an urgent line to read, told at once (docs/121 §8a row 16).
  assert.deepEqual(mine.map(item => [item.ref, item.urgent]).slice(0, 1), [["x2", true]], "the urgent stall comes before everything else");
  assert.deepEqual(mine.slice(1).map(item => item.urgent), mine.slice(1).map(() => undefined), "and nothing else is marked");
  assert.deepEqual(unread.map(item => [item.ref, item.urgent]), [["x3", true], ["x4", undefined]], "the urgent event leads what is to read");
  const event = unread.find(item => item.ref === "x3")!;
  assert.equal(event.title, "Urgent: Disk alert — db-1 disk at 97%. Ada is on it, and its background work has made way.");
  assert.match(event.detail, /^2 such events since this was last dismissed; this is the latest\. Dismiss it once you have seen it\.$/);
  assert.deepEqual([event.kind, event.agentId, event.with], ["exception", "ada", "Ada"], "it is dismissed where a handed failure is");
  const notice = unread.find(item => item.ref === "x4")!;
  assert.deepEqual([notice.kind, notice.title, notice.detail, notice.urgent], ["exception", 't9 "file the receipts" was archived', "Dismiss it once you have seen it.", undefined]);
});

test("one box's paused routine hides its own stall and not another box's of the same slug (INV-2784)", () => {
  const skip = { name: "Daily report", code: "overlap_in_flight", count: 2, since: "2026-12-03T04:00:00.000Z", reason: "busy" };
  // A's routine is the own box's, keyed by its bare slug; B's is keyed `slug@box` (routine-ledger.ts), on its stall's entry as on its hold.
  const listed = (key: string) => attentionFor({
    principalId: "", identities: [], all: true, tasks: [], questions: [], nameOf: id => id,
    routinesHeld: [{ slug: "daily-report", key, name: "Daily report", at: "2026-12-03T04:00:00.000Z", by: "Chris", code: "paused", reason: "by hand" }],
    routinesStalled: [{ id: "x-a", subject: "daily-report", agent: "ada", skip }, { id: "x-b", subject: "daily-report@box-b", agent: "bob", skip }],
  });
  const rows = (key: string) => {
    const {mine, unread} = listed(key);
    return [mine.map(item => item.ref), unread.map(item => item.ref)];
  };
  assert.deepEqual(rows("daily-report"), [["daily-report"], ["x-b"]], "A paused: its stall is its pause's item, and B's stall is still said");
  assert.deepEqual(rows("daily-report@box-b"), [["daily-report@box-b"], ["x-a"]], "B paused: A's stall is still said");
});

test("a stalled routine whose way out is in Automations goes there, to the routine; one whose way out is elsewhere names no place (INV-2871)", () => {
  // Pressed with no place, it opened its agent's chat, which is where a person who pressed it in that chat already was: nothing happened.
  const stall = (code: string, extra: Record<string, unknown> = {}) => ({ name: "Watch", code, count: 2, since: "2026-12-03T04:00:00.000Z", reason: "why", ...extra });
  const { mine, unread } = attentionFor({
    principalId: "", identities: [], all: true, tasks: [], questions: [], nameOf: id => id,
    routinesStalled: [
      { id: "x1", subject: "watch", agent: "ada", skip: stall("check_untried") },
      { id: "x2", subject: "report@box-b", agent: "ada", skip: stall("routine_off") },
      { id: "x3", subject: "digest", agent: "ada", skip: stall("idle_owner") },
      { id: "x4", subject: "backup", agent: "ada", skip: stall("anything", { held: true }) },
      { id: "x5", subject: "queue", agent: "ada", skip: stall("member_paused", { by: "Chris" }) },
      { id: "x6", subject: "sync", agent: "ada", skip: stall("overlap_in_flight") },
      { id: "x7", subject: "notes", agent: "ada", skip: stall("mode_off") },
    ],
  });
  assert.ok(![...mine, ...unread].some(item => item.ref === "x3"), "automatic idle hold stays on the routine");
  const placeOf = (ref: string) => [...mine, ...unread].find(item => item.ref === ref)?.place;
  assert.deepEqual(["x1", "x2", "x4", "x6"].map(placeOf), [
    { view: "auto", routine: "watch" }, { view: "auto", routine: "report", boxId: "box-b" }, { view: "auto", routine: "backup" }, { view: "auto", routine: "sync" },
  ], "the check not tried, the routine off, a hold or an overlap: the routine in Automations, in its own box");
  assert.deepEqual(["x5", "x7"].map(placeOf), [undefined, undefined], "an agent to resume, a run to stop, a file to edit: no place of Automations's");
});

test("a routine the host paused says what ends it by its cause, and its skipped window is not a second item (INV-2646)", () => {
  const held = (code: string, reason: string) => ({ slug: `r-${code}`, name: code, at: "2026-12-03T04:00:00.000Z", by: "host", code, reason, agentId: "ada" });
  const { mine, unread } = attentionFor({
    principalId: "", identities: [], all: true, tasks: [], questions: [], nameOf: id => (id === "ada" ? "Ada" : id),
    routinesHeld: [held("idle_owner", "no message from a person for 8 days; it resumes when someone writes again"), held("consecutive_failures", "failed 3 times in a row; the last: 429"), held("missing_credentials", "its key is not in the vault")],
    routinesStalled: [
      { id: "x1", subject: "r-idle_owner", agent: "ada", skip: { name: "idle_owner", code: "idle_owner", count: 1, since: "2026-12-03T04:00:00.000Z", reason: "no message from a person for 8 days", held: true } },
      { id: "x2", subject: "watch", agent: "ada", skip: { name: "Watch", code: "overlap_in_flight", count: 3, since: "2026-12-03T04:00:00.000Z", reason: "the previous run has not finished" } },
    ],
  });
  const detail = (ref: string) => [...mine, ...unread].find(item => item.ref === ref)?.detail ?? "";
  assert.deepEqual(mine.map(item => item.ref), ["r-consecutive_failures", "r-missing_credentials"]);
  assert.deepEqual(unread.map(item => item.ref), ["x2"], "only repeated missed windows are news; an idle hold and its skip are neither news nor work");
  assert.match(detail("r-consecutive_failures"), /fix the cause, then resume it — its failure count starts again/);
  assert.match(detail("r-missing_credentials"), /Its key is not in the vault\. Fix the cause, then turn the routine on again in Automations\./);
  assert.match(`${unread[0]!.title} — ${detail("x2")}`, /Routine Watch: 3 windows skipped since 2026-12-03 04:00Z — Its previous run has not finished\. Stop that run if it is stuck/);
  assert.equal(unread[0]!.stall?.count, 3, "the facts travel whole, for a page that words them itself");

  assert.equal(unread[0]?.ignored?.code, "after-run");

  // The same for what holds a conversation with no routine behind it yet (INV-2676): a record nobody asked for that waits
  // there is listed, to be opened and stopped — and only that. One set aside for a later request, one that was answered,
  // one a person put off, and a person's own waiting request (which has its own entry) are not.
  const board = new TaskStore(null);
  const root = (id: string, status: "waiting" | "answered", wait?: "interrupted" | "focus") => ({ state: { id, owner: "ada", conversation: "ops", generation: 1, epoch: 0, status, ...(wait ? { wait } : {}), reason: "execution interrupted", messages: [], peers: [], awaiting: [] } });
  const record = (title: string, requester: string, workRoot: ReturnType<typeof root>) => board.create({ title, requester, assigneeId: "ada", conversation: "ops", origin: { kind: requester === "host" ? "internal" : "user" }, workRoot })!;
  const holding = record("Host work: w1", "host", root("w1", "waiting", "interrupted"));
  board.create({ title: "Probe hold", requester: "ada", assigneeId: "ada", conversation: "ops", temporary: true, origin: { kind: "internal" }, workRoot: root("w9", "waiting", "interrupted") });
  record("Host work: w2", "host", root("w2", "waiting", "focus")); record("Host work: w3", "host", root("w3", "answered")); record("Asked by a person", "chris", root("w5", "waiting", "interrupted"));
  board.update(record("Host work: w4", "host", root("w4", "waiting", "interrupted")).id, { snoozeUntil: "2099-01-01T00:00:00.000Z" }, "host");
  const waits = attentionFor({ principalId: "", identities: [], all: true, tasks: board.list(), questions: [], nameOf: id => (id === "ada" ? "Ada" : id), agentIds: new Set(["ada"]), personIds: new Set(["chris"]) }).mine.filter(item => item.holds !== undefined);
  assert.deepEqual(waits.map(item => [item.kind, item.ref, item.title, item.holds, item.agentId]), [["exception", holding.id, "Stop or keep: Host work: w1", { conversation: "ops", reason: "execution interrupted" }, "ada"]]);
});

test("every item says where a press lands: the message it is about, else the place that resolves it (INV-2739)", async () => {
  const { listedItem } = await import("./attention.ts");
  const moved = (over: Partial<Task>, run?: string) => task({ assigneeId: "bot", conversation: "c-1", history: [{ at: "t", by: "bot", status: over.status ?? "doing", ...(run !== undefined ? { run } : {}) }], ...over });
  const { mine, unread } = attentionFor({
    principalId: "", identities: [], all: true, nameOf, now: new Date(T0),
    questions: [question({ turnId: "turn-ask" })],
    tasks: [
      moved({ id: "t-review", status: "review", reviewerId: "p-chris", sourceMessageId: "m-open" }, "turn-delivered"),
      moved({ id: "t-asks", status: "blocked", history: [{ at: "t", by: "bot", status: "blocked", note: "Please do: sign in\nWhy you: the code goes to your phone", run: "turn-asked" }] }),
      moved({ id: "t-close", closeProposal: { by: "bot", at: "t", reason: "done elsewhere", decideBy: "2026-09-16T09:00:00Z" }, sourceMessageId: "m-close" }),
    ],
    approvals: [{ id: "ap-1", agentId: "a2", agentName: "Vic", description: "bash — ls", requestedAt: "2026-11-04T02:36:16.275Z", returnTo: { conversation: "c-2" } },
      { id: "ap-2", agentId: "a2", agentName: "Vic", description: "bash — ls", requestedAt: "2026-11-04T02:36:16.275Z", askedIn: "routine/nightly" },
      { id: "ap-3", agentId: "a2", agentName: "Vic", description: "bash — ls", requestedAt: "2026-11-04T02:36:16.275Z" }],
    outbox: [{ id: "d-1", agentId: "a2", agentName: "Vic", conversation: "c-3", kind: "email", target: "x@example.com", body: "hi", why: "asked", approvalId: "ap-9", createdAt: "t", status: "waiting" }] as never,
    paused: [{ fromId: "a1", fromName: "Ada", toName: "Bob", hops: 4, at: "t" }],
    routinesHeld: [{ slug: "nightly", name: "Nightly", at: "2026-12-03T04:00:00.000Z", by: "host", code: "consecutive_failures", reason: "failed 3 times" }],
    urgentEvents: [{ id: "x-urgent", reason: "Disk at 97%", attempt: 1 }],
    exceptionsHanded: [{ id: "x-handed", kind: "routine", subject: "nightly", reason: "429", attempt: 3 }],
    undeliverable: [{ id: "r1", chatKey: "feishu:oc_9", purpose: "a notice", attempts: 3 }],
  });
  const where = Object.fromEntries([...mine, ...unread].map(item => [item.ref, item.at ?? item.place]));
  assert.deepEqual(where, {
    "feishu-oc_x": { agentId: "a1", conversation: "feishu-oc_x", question: "q1" }, // AskUser: its call, as before
    "t-review": { agentId: "bot", conversation: "c-1", turn: "turn-delivered" }, // a result: the turn that delivered it
    "t-asks": { agentId: "bot", conversation: "c-1", turn: "turn-asked" }, // a request: the turn that wrote it
    "t-close": { agentId: "bot", conversation: "c-1", message: "m-close" }, // no move of the member's on record: the message that opened it
    "ap-1": { agentId: "a2", conversation: "c-2" }, "ap-2": { agentId: "a2", conversation: "routine/nightly" }, "ap-3": { agentId: "a2", conversation: "main" }, "d-1": { agentId: "a2", conversation: "c-3" }, a1: { agentId: "a1", conversation: "main" },
    nightly: { view: "auto", routine: "nightly" }, "x-urgent": { view: "system" }, "x-handed": { view: "system" }, "feishu:oc_9": { view: "settings", pane: "doors" },
  });
  // The items the page adds beside these go to their places too, never a row pressed for nothing.
  const added = [listedItem.boxUpdate({ expectedRef: "b" }), ...listedItem.spendLimits([{ agentId: "a1", day: "d" }], nameOf), listedItem.providerResting({ account: "k", label: "K", until: 0 }),
    listedItem.boundaryProbe({ agentId: "a1", agentName: "Ada", count: 1, detail: "x" }), listedItem.teamMemory("a1", "Ada", "x"),
    listedItem.verification({ id: "v1", agentName: "Ada", taskId: "t1", title: "x" }, { passed: 1, failed: 0, unchecked: 0 }), listedItem.orgKnowledge("o1", "x", { kind: "review-due" })];
  assert.deepEqual(added.map(item => item.place), [{ view: "settings", pane: "boxes" }, { view: "chat", agentId: "a1" }, { view: "settings", pane: "model" },
    { view: "chat", agentId: "a1" }, { view: "settings", pane: "team" }, { view: "report", id: "v1" }, { view: "settings", pane: "memory" }]);
});

test("only what needs the person is under \"Needs you\", with a consequence for each decision and no fabricated default for reports (docs/121 §8a, INV-2738)", async () => {
  const { fileItems, ignoredText, listedItem, IGNORED_WORDS } = await import("./attention.ts");
  const { UI_NEXT_IGNORED } = await import("../i18n/ui-next-ignored.ts");
  // The page says each in both languages, and its English is the API's: one sentence, two places it is read.
  for (const [code, words] of Object.entries(IGNORED_WORDS)) assert.equal(UI_NEXT_IGNORED[`ui.next.ignored.${code}`]?.[1], words, code);
  const board = new TaskStore(null);
  const root = { state: { id: "w1", owner: "bot", conversation: "ops", generation: 1, epoch: 0, status: "waiting" as const, wait: "interrupted" as const, messages: [], peers: [], awaiting: [] } };
  board.create({ title: "Host work: w1", requester: "host", assigneeId: "bot", conversation: "ops", origin: { kind: "internal" }, workRoot: root });
  const on = (over: Partial<Task>) => task({ requester: "p-chris", assigneeId: "bot", ...over });
  const found = attentionFor({
    principalId: "p-chris", identities: [], nameOf, now: new Date(T0), agentIds: new Set(["bot", "a1", "a2"]), personIds: new Set(["p-chris"]),
    questions: [question({ asker: "p-chris", fallback: "the work account" })],
    approvals: [{ id: "ap-1", agentId: "a2", agentName: "Vic", description: "curl example.com", requestedAt: "2026-09-15T08:00:00.000Z" }, { id: "ap-9", agentId: "a2", agentName: "Vic", description: "send", requestedAt: "2026-09-15T08:00:00.000Z" }],
    outbox: [{ id: "d-1", agentId: "a2", agentName: "Vic", conversation: "c-3", kind: "email", target: "x@example.com", body: "hi", why: "asked", approvalId: "ap-9", createdAt: "2026-09-15T08:00:00.000Z", status: "waiting" }] as never,
    secrets: [{ id: "GITHUB_TOKEN", agentId: "a2", agentName: "Vic", description: "to push", conversation: "c-4" }],
    handovers: [{ id: "h-1", agentId: "a2", agentName: "Vic", instruction: "Sign in to the bank", reason: "it needs your login", conversation: "c-5" }],
    tasks: [
      ...board.list(),
      on({ id: "t-creds", status: "blocked", waitingOn: "credentials: GITHUB_TOKEN (to push; needed by deploy)", history: [{ at: "t", by: "host", status: "blocked", note: "before this can start: GITHUB_TOKEN" }] }),
      on({ id: "t-ask", status: "blocked", history: [{ at: "t", by: "bot", status: "blocked", note: "Please do: sign in\nWhy you: the code goes to your phone" }] }),
      on({ id: "t-options", status: "blocked", history: [{ at: "t", by: "bot", status: "blocked", note: "us or eu?", options: ["us", "eu"] }] }),
      on({ id: "t-review", status: "review", reviewerId: "p-chris", history: [{ at: "2026-09-14T09:00:00.000Z", by: "bot", status: "review" }] }),
      on({ id: "t-stale", mandate: { by: "p-chris", strength: "explicit", grantedAt: "t", stale: { at: "t", reasons: ["requester-cannot-drive"] } } }),
      on({ id: "t-close", closeProposal: { by: "bot", at: "t", reason: "done elsewhere", decideBy: "2026-09-16T09:00:00Z" } }),
      on({ id: "t-nudged", aging: { nudges: 1, lastNudgedAt: "2026-09-14T09:00:00Z", reason: "idle" } }),
      on({ id: "t-flagged", flag: { at: "t", by: "a1", note: "check the totals" } }),
    ],
    paused: [{ fromId: "a1", fromName: "Ada", toName: "Bob", hops: 4, at: "t" }],
    routinesHeld: [{ slug: "nightly", name: "Nightly", at: "2026-09-15T04:00:00.000Z", by: "host", code: "consecutive_failures", reason: "failed 3 times" }],
    routinesStalled: [{ id: "x-stall", subject: "watch", agent: "a1", skip: { name: "Watch", code: "overlap_in_flight", count: 3, since: "2026-09-15T04:00:00.000Z", reason: "busy" } }],
    exceptionsHanded: [{ id: "x-handed", kind: "routine", subject: "nightly", reason: "429", attempt: 3 }],
    urgentEvents: [{ id: "x-urgent", reason: "Disk at 97%", attempt: 1 }],
    notices: [{ id: "x-notice", reason: "t9 was archived", attempt: 1 }],
    undeliverable: [{ id: "r1", chatKey: "feishu:oc_9", purpose: "a notice", attempts: 3 }],
    all: false,
  });
  fileItems(found, [listedItem.boxUpdate({ expectedRef: "b" }), ...listedItem.spendLimits([{ agentId: "a1", day: "d" }], nameOf), listedItem.providerResting({ account: "k", label: "K", until: T0 }),
    listedItem.boundaryProbe({ agentId: "a1", agentName: "Ada", count: 1, detail: "x" }), listedItem.boundaryProbe({ agentId: "a2", agentName: "Vic", count: 2, detail: "y" }),
    listedItem.teamMemory("a1", "Ada", "x"), listedItem.verification({ id: "v1", agentName: "Ada", taskId: "t1", title: "x" }, { passed: 1, failed: 0, unchecked: 0 }),
    listedItem.orgKnowledge("o1", "x", { kind: "review-due" })]);
  const source = (item: { kind: string; ref: string }) => `${item.kind} ${item.ref}`;
  // All sixteen sources that stay are here. A desktop handover and the credentials a stopped task lacks were the conversation's own card, and
  // so counted on its pill and not under "Needs you" (INV-2880).
  assert.deepEqual(found.mine.map(source).sort(), [
    "approval ap-1", "credentials t-creds", "exception t1", "exception x-handed", "handover h-1", "outbox d-1", "question feishu-oc_x", "question t-ask",
    "question t-options", "reauthorize t-stale", "review t-review", "routine-paused nightly", "secret GITHUB_TOKEN", "team-memory a1", "undeliverable feishu:oc_9",
  ]);
  // The thirteenth source that leaves, a result nobody set up to accept, ends on delivery and is listed nowhere (INV-2737).
  assert.deepEqual(found.unread.map(source).sort(), [
    "boundary-probe a1", "boundary-probe a2", "box-update box", "close-proposal t-close", "exception x-notice", "exception x-stall", "exception x-urgent", "flagged t-flagged", "nudged t-nudged", "org-knowledge o1", "paused a1",
    "provider-resting k", "spend-limit a1", "verification v1",
  ]);
  assert.ok([...found.mine, ...found.unread].every(item => item.decision === (found.mine.includes(item))), "each item says which it is");
  for (const item of [...found.mine, ...found.unread]) {
    if (["verification", "flagged", "unanswered"].includes(item.kind)) {
      assert.equal(item.ignored, undefined, "a report or flag proves no future progress");
      continue;
    }
    assert.ok(item.ignored !== undefined && ignoredText(item.ignored).trim() !== "", `${source(item)} says what happens if nobody acts`);
  }
  const before = [found.mine.length, found.unread.length];
  fileItems(found, [{kind: "waiting", ref: "internal", title: "progress", detail: "running"}]);
  assert.deepEqual([found.mine.length, found.unread.length], before, "progress from a secondary source cannot fall through into unread");
  const by = (ref: string) => found.mine.find(item => item.ref === ref)!;
  assert.deepEqual([by("d-1").deadline, ignoredText(by("d-1").ignored!)], ["2026-09-15T09:00:00.000Z", "With no answer it expires at 2026-09-15 09:00Z; nothing is done."], "a draft expires with its consent, an hour on: nobody refused it (INV-2849)");
  assert.equal(ignoredText(by("t-review").ignored!), "It closes unreviewed at 2026-09-21 09:00Z, not counted as accepted.");
  assert.equal(ignoredText(by("feishu-oc_x").ignored!), "With no answer by 2026-09-15 10:00Z it goes with: the work account.");
  assert.deepEqual([ignoredText(by("h-1").ignored!), ignoredText(by("t-creds").ignored!)], ["Vic stays where it is until you hand the desktop back.", "The work stays stopped until the credentials it needs are in place."]);
  assert.deepEqual([by("h-1").at, by("h-1").agentId, by("t-creds").agentId, by("t-creds").detail], [{ agentId: "a2", conversation: "c-5" }, "a2", "bot", "GITHUB_TOKEN (to push; needed by deploy)"], "each is the conversation's, with what it waits for said");
  // The title is what the person does, not what the item is.
  assert.deepEqual(["ap-1", "d-1", "GITHUB_TOKEN", "t-review", "t-stale", "nightly", "x-handed", "feishu:oc_9", "a1", "t1", "h-1", "t-creds"].map(ref => by(ref).title.split(/[:]/)[0]), [
    "Allow or refuse", "Approve or refuse", "Give Vic the secret GITHUB_TOKEN", "Confirm or send back", "Re-authorise or stop t-stale", "Resume the routine Nightly", "Retry or dismiss", "Check the door",
    "Approve or reject what Ada wants the team to remember", "Stop or keep", "Take over", "Give Ada the credentials its work needs",
  ]);
  // INV-2883: a title the host composed carries what it was composed from, so the page can word it; its English is those facts in words.
  const { titleText } = await import("./attention.ts");
  const everyItem = [...found.mine, ...found.unread];
  for (const item of everyItem) if (item.titleParts !== undefined) assert.equal(titleText(item.titleParts), item.title, `${source(item)}: the English title is its parts in words`);
  assert.deepEqual(everyItem.filter(item => item.titleParts === undefined).map(source).sort(), [
    "close-proposal t-close", "exception x-notice", "exception x-stall", "exception x-urgent", "flagged t-flagged", "nudged t-nudged", "question feishu-oc_x", "question t-ask",
  ], "only a title that is somebody's own words has no parts: a task's, an agent's question, a member's request, the host's sentence about an event, a stalled routine's (its own `stall`)");
});

test("every composed title has its words in both languages, and each fact it carries is the page's to put in (INV-2883)", async () => {
  const { TITLE_WORDS, titleText, attentionFor, listedItem } = await import("./attention.ts");
  const { UI_NEXT_TITLE } = await import("../i18n/ui-next-title.ts");
  const { DRAFT_KINDS } = await import("./outbox-drafts.ts");
  const { EXCEPTION_KINDS } = await import("./exceptions.ts");
  const blanks = (words: string) => new Set([...words.matchAll(/\{(\w+)\}/g)].map(hit => hit[1]));
  const chinese = /[㐀-鿿]/;
  // The page's English is the host's, so a client and the page say one sentence; two words of the host's are the glossary's deprecated synonyms
  // (docs/glossary.md), which the page does not write: a "door" is a channel and a "box" a sandbox.
  const glossary: Record<string, string> = { "door": "Check the channel: {where}: {what} not delivered", "box-update": "The sandbox can be updated" };
  const sample = { who: "W", to: "T", kind: "K", what: "X", where: "P", name: "N", id: "I", reason: "R", title: "L" };
  const fill = (words: string, vars: Record<string, unknown>) => words.replace(/\{(\w+)\}/g, (whole, name: string) => String(vars[name] ?? whole));
  for (const [code, english] of Object.entries(TITLE_WORDS)) {
    const [zh, en] = UI_NEXT_TITLE[`ui.next.title.${code}`] ?? ["", ""];
    assert.ok(chinese.test(zh), `${code} has Chinese words`);
    assert.ok([...blanks(zh)].every(name => blanks(english).has(name)), `${code}: the Chinese leaves no blank the facts do not fill`);
    if (english.includes("{s}")) {
      // A count's plural is English's: the host puts "s" on it, the page has a key for one of it and one for the rest.
      for (const n of [1, 3]) {
        const parts = { code: code as keyof typeof TITLE_WORDS, ...sample, n }, pair = UI_NEXT_TITLE[`ui.next.title.${code}${n === 1 ? "One" : ""}`];
        assert.equal(fill(pair?.[1] ?? "", parts), titleText(parts), `${code} with ${n}: the page's English is the API's`);
        assert.ok(chinese.test(pair?.[0] ?? ""), `${code} with ${n} has Chinese words`);
      }
    } else assert.equal(en, glossary[code] ?? english, `${code}: the page's English is the API's`);
  }
  // A closed kind a blank names is worded in both languages, its English the word the host says (a failure of a "box" is the sandbox's, in the glossary's word).
  for (const kind of [...DRAFT_KINDS, ...EXCEPTION_KINDS, "reopened", "dropped", "superseded", "canceled"]) {
    const [zh, en] = UI_NEXT_TITLE[`ui.next.title.kind.${kind}`] ?? ["", ""];
    assert.deepEqual([chinese.test(zh), en], [true, kind === "box" ? "sandbox" : kind], kind);
  }
  assert.equal(titleText({ code: "retry", kind: "job", n: 1, what: "s" }), "Retry or dismiss: job failed 1 time: s");
  assert.equal(titleText({ code: "retry", kind: "job", n: 3, what: "{who} $&" }), "Retry or dismiss: job failed 3 times: {who} $&", "the record's own words go in as written");

  // The sources the world above does not produce.
  const asked = "2026-09-15T08:00:00.000Z";
  const read = attentionFor({
    principalId: "p-chris", identities: [], nameOf, now: new Date(T0), questions: [], tasks: [], all: true,
    approvals: [
      { id: "ap-a", agentId: "a1", agentName: "Ada", description: "ls", action: "run a command in the box", phrase: { en: "Run a command: ls", zh: "运行命令：ls" }, requestedAt: asked },
      { id: "ap-b", agentId: "a1", agentName: "", description: "x", requestedAt: asked },
    ],
    secrets: [{ id: "MODE", agentId: "a1", agentName: "Ada", description: "which mode", kind: "value" }],
    exceptionsHanded: [{ id: "x-1", kind: "job", subject: "nightly", reason: "429", attempt: 1, task: "t-9" }],
    unanswered: [{ work: "t-77", agent: "Ada", detail: "d" }],
  });
  const parts = (ref: string) => [...read.mine, ...read.unread].find(item => item.ref === ref)?.titleParts; // "nobody answered" is for information: it is listed to read
  assert.deepEqual(parts("ap-a"), { code: "approval", who: "Ada", what: "run a command in the box", phrase: { en: "Run a command: ls", zh: "运行命令：ls" } }, "a consent says what it asks in the host's own phrase too");
  assert.deepEqual(parts("ap-b"), { code: "approval-consent", who: nameOf("a1") }, "one the ledger replays without its agent's name and without an action: the registry's name for it");
  assert.deepEqual(parts("MODE"), { code: "setting", who: "Ada", id: "MODE" });
  assert.deepEqual(parts("x-1"), { code: "retry-task", kind: "job", n: 1, what: "nightly", id: "t-9" });
  assert.deepEqual(parts("t-77"), { code: "unanswered", id: "t-77" });
  assert.equal(read.mine.find(item => item.ref === "x-1")?.title, "Retry or dismiss: t-9: job failed 1 time: nightly");
  assert.deepEqual([listedItem.teamMemory("a1", undefined, "x"), listedItem.teamMemory("a1", "Ada", "x")].map(item => [item.title, item.titleParts?.code]),
    [["Approve or reject what an agent wants the team to remember", "team-memory-agent"], ["Approve or reject what Ada wants the team to remember", "team-memory"]]);
  const stale = listedItem.orgKnowledge("o1", "x", { kind: "evidence", ref: "inv:INV-11", change: "canceled" });
  assert.deepEqual([stale.title, stale.titleParts], ["An organisation item you own is stale: inv:INV-11 was canceled (o1)", { code: "org-stale", what: "inv:INV-11", kind: "canceled", id: "o1" }]);
});

test("a desktop handed over and credentials a stopped task lacks are the person's; each is listed once, where it was asked (INV-2880)", () => {
  const handover = { id: "h-1", agentId: "a1", agentName: "Ada", instruction: "Sign in to the bank", reason: "", conversation: "feishu-oc_x" };
  const lacking = (over: Partial<Task>) => task({ id: "t-creds", status: "blocked", requester: "p-chris", assigneeId: "bot", conversation: "c-1", waitingOn: "credentials: STRIPE_KEY (to charge)", history: [{ at: "t", by: "host", status: "blocked", note: "before this can start: STRIPE_KEY" }], ...over });
  const read = (principalId: string, over: Partial<Task> = {}, all = false) => attentionFor({
    principalId, identities: [], nameOf, now: new Date(T0), questions: [], tasks: [lacking(over)], handovers: [handover], all, agentIds: new Set(["a1", "bot"]),
  });
  const mine = read("p-chris").mine;
  assert.deepEqual(mine.map(item => `${item.kind} ${item.ref}`).sort(), ["credentials t-creds", "handover h-1"], "both under \"Needs you\", where the sidebar counts them");
  assert.deepEqual(mine.every(item => item.decision), true, "decisions, so the count says them");
  const [creds, taken] = [mine.find(item => item.kind === "credentials")!, mine.find(item => item.kind === "handover")!];
  assert.deepEqual([taken.title, taken.agentId, taken.at], ["Take over: Ada handed you its desktop", "a1", { agentId: "a1", conversation: "feishu-oc_x" }], "a handover with no reason says none");
  assert.deepEqual([creds.agentId, creds.at?.conversation, creds.stage, creds.detail], ["bot", "c-1", "person/blocked", "STRIPE_KEY (to charge)"], "the work's own agent and conversation, and what is missing");
  assert.deepEqual(read("p-mia").mine, read("p-mia").mine.filter(item => item.kind === "handover"), "somebody else's work is not mine; a desktop handed over is whoever is looking's (as a secret is)");
  assert.deepEqual(read("p-chris", { snoozeUntil: "2026-09-16T09:00:00.000Z" }).mine.map(item => item.kind), ["handover"], "put off, it is not asked again until then");
  assert.deepEqual(read("p-chris", { waitingOn: "a call from Ada" }).mine.map(item => item.kind), ["handover"], "a task waiting on something else is not waiting on credentials");
  assert.deepEqual(read("p-mia", {}, true).mine.map(item => item.kind).sort(), ["credentials", "handover"], "the operator's own credential sees all of it");
});

test("a producer that puts a consent to the person with an action says it in both languages too (INV-2883)", () => {
  // The Needs you title and the consent card word an approval with its phrase in the reader's language; without one they show the English
  // action. A producer added later with an action and no phrase would put English into a Chinese sentence, so each one is held to it here.
  const src = fileURLToPath(new URL("../", import.meta.url));
  const bare: string[] = [];
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
    const text = readFileSync(join(src, file), "utf8");
    for (const hit of text.matchAll(/requestConfirmation\(\{/g)) {
      let depth = 0, end = hit.index + hit[0].length - 1;
      for (; end < text.length; end++) { if (text[end] === "{") depth++; else if (text[end] === "}" && --depth === 0) break; }
      const call = text.slice(hit.index, end + 1);
      if (/\baction:/.test(call) && !/\bphrase:/.test(call)) bare.push(file);
    }
  }
  // The Outbox tool's approval always has its draft (the ledger lists the draft, with its own kind and target words, never the approval).
  assert.deepEqual(bare, ["host/outbox-tool.ts"], "a requestConfirmation with an action also carries a { en, zh } phrase");
});

test("routine Outbox drafts and paused/stalled routines expose routine metadata for Needs you actions (INV-2960)", () => {
  const hash = "a".repeat(64);
  const { mine } = attentionFor({
    principalId: "chris", identities: [], all: true, tasks: [], questions: [], nameOf: id => id,
    approvals: [{ id: "ap-1", agentId: "a1", agentName: "Ada", description: "Outbox ob-1", requestedAt: "2026-12-10T08:00:00Z" }],
    outbox: [{
      id: "ob-1", agentId: "a1", agentName: "Ada", conversation: "routine/daily-brief", kind: "message",
      target: "feishu:oc_customer", body: "KPI report", why: "daily", approvalId: "ap-1",
      createdAt: "2026-12-10T08:00:00Z", status: "waiting", principalId: "chris",
      routine: {
        slug: "daily-brief", boxId: "box-1", contentHash: hash,
        declaration: { action: "send_message", channel: "feishu", target: "oc_customer" },
        reason: "no_grant",
      },
    }],
    routinesHeld: [{ slug: "nightly", key: "nightly@box-1", boxId: "box-1", name: "Nightly", at: "2026-12-10T07:00:00Z", by: "host", code: "consecutive_failures", reason: "3 consecutive failures" }],
  });
  const outboxItem = mine.find(item => item.kind === "outbox");
  assert.equal(outboxItem?.draft?.routine?.slug, "daily-brief");
  assert.equal(outboxItem?.draft?.routine?.reason, "no_grant");
  assert.deepEqual(outboxItem?.routine, { slug: "daily-brief", boxId: "box-1" });
  const pausedItem = mine.find(item => item.kind === "routine-paused");
  assert.deepEqual(pausedItem?.routine, { slug: "nightly", boxId: "box-1" });
});

test("a credential hold and its private reminder lead to one item for the same automation only", () => {
  const { mine } = attentionFor({
    principalId: "p", identities: [], tasks: [], questions: [], nameOf: id => id,
    routinesHeld: [{ slug: "sync", key: "sync@one", name: "Sync", at: "2026-12-03T04:00:00.000Z", by: "host", code: "missing_credentials", reason: "connect CRM" }],
    notices: ["one", "two"].map(box => ({ id: box, subject: "sync@" + box, reason: "credential", help: { kind: "credential" }, attempt: 1 })),
  });
  assert.equal(mine.length, 2);
  assert.deepEqual(mine.find(item => item.ref === "two")?.place, { view: "auto", routine: "sync", boxId: "two" });
});

test("duty context identifies its original run and keeps the operator's actual question", () => {
  const at = new Date(T0).toISOString();
  const { mine } = attentionFor({ principalId: "p", identities: [], tasks: [], questions: [], nameOf: id => id,
    notices: [{ id: "notice", subject: "watch@other", reason: "risk", attempt: 1, firstAt: at, help: { kind: "risk", owner: "p",
      origin: { runId: "r1" }, alertId: "A", duty: [{ action: "ask", at, by: "p", question: "Which item?" }] } }] });
  assert.deepEqual(mine[0]?.duty, { process: "watch", kind: "risk", alertId: "A", version: 1, runId: "r1", at, question: "Which item?" });
  assert.deepEqual(mine[0]?.place, { view: "auto", routine: "watch", boxId: "other" });
});

test("only definitively unsent drafts can be grouped for acknowledgment", () => {
  const shared = {
    agentId: "a", agentName: "Ada", conversation: "routine/watch", kind: "message" as const,
    target: "feishu:group", body: "report", why: "daily", approvalId: "ap",
    createdAt: new Date(T0).toISOString(), principalId: "p",
    routine: { slug: "watch", boxId: "box-1", contentHash: "a".repeat(64),
      declaration: { action: "send_message", channel: "feishu", target: "group" }, reason: "no_grant" } as const,
  };
  const { unread } = attentionFor({
    principalId: "p", identities: [], all: true, tasks: [], questions: [], nameOf: id => id,
    outbox: [{ ...shared, id: "expired", status: "expired" },
      { ...shared, id: "unknown", status: "approved", delivery: { delivered: false, uncertain: true, at: new Date(T0).toISOString() } }],
  });
  assert.equal(unread.length, 2);
  assert.equal(unread.find(x => x.ref === "expired")?.expired?.boxId, "box-1");
  assert.deepEqual(unread.filter(x => x.expired?.unsent).map(x => x.ref), ["expired"]);
});

test("only terminal information with a known timestamp retires after one day and remains readable", () => {
  const at = new Date(T0).toISOString();
  const notice = { firstAt: at, agent: "bot", reason: "ended", attempt: 2 };
  const draft = {
    agentId: "a", agentName: "Ada", conversation: "routine/watch", kind: "message" as const, status: "expired" as const,
    target: "feishu:group", body: "sensitive", why: "daily", approvalId: "ap",
    createdAt: new Date(T0 - 86400000).toISOString(), principalId: "p",
    routine: { slug: "watch", boxId: "box-1", contentHash: "a".repeat(64),
      declaration: { action: "send_message", channel: "feishu", target: "group" }, reason: "no_grant" } as const,
  };
  const read = (elapsed: number) => attentionFor({
    principalId: "p", identities: [], all: true, tasks: [task({ status: "done" }), task({ id: "t2", status: "blocked" })],
    questions: [], nameOf, now: new Date(T0 + elapsed),
    notices: [{ ...notice, id: "past", task: "t1" }, { ...notice, id: "active", task: "t2" },
      { ...notice, id: "missing", task: "gone" }, { ...notice, id: "duty", task: "t1", subject: "watch", help: { kind: "input", owner: "p" } }],
    urgentEvents: [{ ...notice, id: "urgent" }],
    outbox: [{ ...draft, id: "expired", decidedAt: at }, { ...draft, id: "missing-date" },
      { ...draft, id: "unknown", status: "approved", decidedAt: at, delivery: { delivered: false, uncertain: true, at } }],
  });
  assert.equal(read(86400000 - 1).history, undefined);
  assert.equal(read(86400000 - 1).retireInMs, 1);
  assert.equal(read(86400000).retireInMs, undefined);
  const reopened = attentionFor({
    principalId: "p", identities: [], all: true, questions: [], nameOf, now: new Date(T0 + 86400000),
    tasks: [task({ status: "done", updatedAt: new Date(T0 + 2000).toISOString() })],
    notices: [{ ...notice, id: "again", task: "t1" }],
  });
  assert.equal(reopened.retireInMs, 2000);
  assert.ok(reopened.unread.some(x => x.ref === "again"));
  for (const elapsed of [86400000, 90 * 86400000]) {
    const result = read(elapsed);
    assert.deepEqual(result.history?.map(x => x.ref), ["expired", "past"]);
    assert.equal(JSON.stringify(result.history).includes("sensitive"), false);
    assert.ok(result.mine.some(x => x.ref === "duty"));
    for (const id of ["active", "missing", "urgent", "missing-date", "unknown"]) assert.ok(result.unread.some(x => x.ref === id), id);
  }
});

test("a request kept under an id the roster folded into its person is still that person's (INV-3422)", () => {
  // Two records of one person were merged: the task's requester was rewritten, whom the request waits on was not.
  const asks = task({ id: "t-merged", status: "blocked", requester: "p-ada", assigneeId: "bot", kept: 1,
    history: [{ at: "t", by: "bot", status: "blocked", note: "us or eu?", options: ["us", "eu"] }],
    wait: { id: "w1", at: "t", by: "bot", for: "blocked", on: "p-ada-before", note: "us or eu?", options: ["us", "eu"] }, choice: { id: "w1", note: "us or eu?", options: ["us", "eu"] } });
  const mine = (identities: string[]) => attentionFor({ principalId: "p-ada", identities, tasks: [asks], questions: [], nameOf, now: new Date(T0) }).mine.map(item => `${item.kind} ${item.ref}`);
  assert.deepEqual(mine(["p-ada-before"]), ["question t-merged"], "the viewer's ids include what the roster folded in (decisions.ts viewerOf)");
  assert.deepEqual(mine([]), [], "and without them it is somebody else's");
});

import { itemPresentation, fileItems, type AttentionItem } from "./attention.ts";
import { presentation } from "./notification.ts";

test("notification intensity cannot settle a decision or manufacture one from wording (INV-4034)", () => {
  const rows = { mine: [] as AttentionItem[], unread: [] as AttentionItem[] };
  const approval = { kind: "approval", ref: "a", detail: "", title: "approve" } as const;
  const report = { kind: "exception", ref: "b", detail: "", title: "URGENT approve now", decision: false } as const;
  const urgent = { ...report, ref: "c", urgent: true } as const;
  const blocked = { ...approval, ref: "d", urgent: true } as const;
  const diagnostic = { ...report, kind: "waiting", ref: "e", urgent: true } as const;
  fileItems(rows, [approval, report, urgent, blocked, diagnostic]);
  assert.deepEqual(rows.mine.map(i => i.ref), ["a", "d"]);
  assert.deepEqual(rows.unread.map(i => i.ref), ["b", "c"]);
  assert.equal(itemPresentation(approval, true).decision, true);
  assert.equal(itemPresentation(urgent, false).decision, false);
  assert.deepEqual([itemPresentation(diagnostic), itemPresentation(report), presentation({ route: "digest" }),
    presentation({ route: "notice" }), itemPresentation(approval, true), itemPresentation(urgent), itemPresentation(blocked)].map(x => x.level), [0,1,2,3,4,5,5]);
});
