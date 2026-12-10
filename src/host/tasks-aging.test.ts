/**
 * The board's ageing and close proposals (INV-527, INV-529): a due date is kept, an
 * overdue or idle task nudges twice and is archived on the third pass, any movement
 * resets the count, a close proposal closes by itself when nobody objects and stays open
 * when the requester says no — all on the history, all surviving a restart.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { attentionFor, nudgeListed } from "./attention.ts";
import { ExceptionLedger, noteForPeople } from "./exceptions.ts";
import { FollowUpBudget } from "./follow-up-budget.ts";
import { PendingWork } from "./pending-work.ts";
import { agentMaker, sweepTaskAging } from "./task-aging-sweep.ts";
import { TaskWakeMarks } from "./task-wakes.ts";
import { CLOSE_PROPOSAL_MS, GOAL_QUIET_FACTOR, TASK_IDLE_MS, TASK_NUDGE_GAP_MS, TaskStore, dueOf } from "./tasks.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const T0 = new Date("2026-09-01T09:00:00Z");
const plus = (ms: number) => new Date(T0.getTime() + ms);

/** What the host does after the line reached a person: the nudge counts (INV-530). */
const deliver = (store: TaskStore, events: readonly { kind: string; task: { id: string }; reason?: "overdue" | "idle" }[], now: Date): void => {
  for (const event of events) if (event.kind === "nudge") store.recordNudge(event.task.id, event.reason!, now);
};

test("a due date is stored as an instant, from a date or an instant", () => {
  assert.equal(dueOf("2026-09-19"), "2026-09-19T23:59:59.000Z");
  assert.equal(dueOf("2026-09-19T10:00:00Z"), "2026-09-19T10:00:00.000Z");
  assert.equal(dueOf("next week"), undefined);
  assert.equal(dueOf(""), undefined);
});

test("overdue and idle tasks nudge twice then archive; movement resets; the history says why", () => {
  const dir = tempDir("agentbox-tasks-aging-");
  try {
    const store = new TaskStore(join(dir, "tasks.jsonl"));
    const overdue = store.create({ title: "TEAM.md v2 — answer Q1-Q5", requester: "chris", assigneeId: "bot", due: "2026-09-05", now: T0 })!;
    const idle = store.create({ title: "review t74", requester: "chris", now: T0 })!;
    const fresh = store.create({ title: "fresh", requester: "chris", due: "2026-12-01", now: plus(5 * 86_400_000) })!;
    const proposal = store.create({ title: "only a proposal", requester: "chris", proposedBy: "bot", due: "2026-09-02", now: T0 })!;
    assert.equal(overdue.due, "2026-09-05T23:59:59.000Z");

    assert.deepEqual(store.age(plus(86_400_000)), [], "nothing is due on day one");
    // Day 6: the overdue one is nudged; the idle one is not yet idle; the proposal is never aged.
    const first = store.age(plus(6 * 86_400_000));
    assert.deepEqual(first.map(e => [e.kind, e.task.id]), [["nudge", overdue.id]]);
    assert.equal(store.get(overdue.id)?.aging, undefined, "a proposed nudge is not a delivered one");
    deliver(store, first, plus(6 * 86_400_000));
    assert.match(first[0]!.text, /overdue \(due 2026-09-05T23:59:59\.000Z\) — nudge 1 of 2\. close \/ downgrade \/ continue\?/);
    assert.equal(store.get(overdue.id)?.aging?.nudges, 1);
    assert.deepEqual(store.age(plus(6 * 86_400_000 + 3_600_000)), [], "not nudged again within the gap");

    // Day 8: idle joins; overdue gets its second nudge (48h gap passed).
    const second = store.age(plus(8 * 86_400_000 + 1));
    assert.deepEqual(second.map(e => [e.kind, e.task.id, (e as { nudge?: number }).nudge]).sort(), [["nudge", idle.id, 1], ["nudge", overdue.id, 2]].sort());
    deliver(store, second, plus(8 * 86_400_000 + 1));
    assert.match(second.find(e => e.task.id === idle.id)!.text, /idle: nothing has moved for 8 days/);

    // The person moves the idle one: its count resets, and so does the clock — the next
    // sweep an hour later does not ask them again (INV-535).
    store.update(idle.id, { status: "doing", assigneeId: "bot" }, "chris", undefined, plus(8 * 86_400_000 + 2));
    assert.deepEqual(store.get(idle.id)?.aging, { nudges: 0, lastNudgedAt: plus(8 * 86_400_000 + 2).toISOString(), reason: "idle" });
    assert.deepEqual(store.age(plus(8 * 86_400_000 + 3_600_000)).filter(e => e.task.id === idle.id), [], "answered an hour ago; not asked again");

    // Day 10: the overdue one, twice nudged and untouched, is archived; the idle one is fresh again.
    const third = store.age(plus(10 * 86_400_000 + 2));
    assert.deepEqual(third.map(e => [e.kind, e.task.id]), [["archived", overdue.id]]);
    assert.equal(store.get(overdue.id)?.status, "dropped");
    assert.match(store.get(overdue.id)!.history.at(-1)!.note ?? "", /archived by ageing: overdue, no answer to 2 nudges/);
    assert.equal(store.get(fresh.id)?.aging, undefined);
    assert.equal(store.get(proposal.id)?.aging, undefined, "a proposal awaiting commit is not nudged");

    // Survives a restart.
    const again = new TaskStore(join(dir, "tasks.jsonl"));
    assert.equal(again.get(overdue.id)?.status, "dropped");
    assert.equal(again.get(fresh.id)?.due, "2026-12-01T23:59:59.000Z");
    void TASK_IDLE_MS;
    void TASK_NUDGE_GAP_MS;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a close proposal closes by itself after the window, stays open when the requester objects, and the requester cannot propose", () => {
  const dir = tempDir("agentbox-tasks-close-");
  try {
    const store = new TaskStore(join(dir, "tasks.jsonl"));
    // A day must pass before an assignee may put a 48-hour clock on a request (INV-531).
    const P = plus(25 * 3_600_000);
    const after = (ms: number) => new Date(P.getTime() + ms);
    const t12 = store.create({ title: "t12 — old thread", requester: "chris", assigneeId: "bot", now: T0 })!;
    const t13 = store.create({ title: "t13", requester: "chris", assigneeId: "bot", now: T0 })!;
    assert.deepEqual(store.proposeClose(t12.id, "chris", "done with it", P), { refused: `${t12.id} is your own request; drop it directly instead of proposing.` });
    assert.deepEqual(store.proposeClose(t12.id, "mia", "looks stale to me", P), { refused: `${t12.id} is bot's work; only whoever is doing it can propose closing it.` });
    assert.deepEqual(store.proposeClose(t12.id, "bot", "superseded", T0), { refused: `${t12.id} was only asked for 1 minutes ago; say what you found and let chris answer before proposing to close it.` });
    assert.deepEqual(store.proposeClose(t12.id, "bot", "   ", P), { refused: "A close proposal needs a reason the requester can read." });
    const proposed = store.proposeClose(t12.id, "bot", "superseded by t77; nothing left to do", P);
    assert.ok("task" in proposed && proposed.task.closeProposal?.decideBy === new Date(P.getTime() + CLOSE_PROPOSAL_MS).toISOString());
    assert.match(store.get(t12.id)!.history.at(-1)!.note ?? "", /proposed to close: superseded by t77/);
    store.proposeClose(t13.id, "bot", "duplicate of t12", P);

    // Before the window: nothing closes.
    assert.deepEqual(store.settleCloseProposals(after(3_600_000)), []);
    // The requester objects to t13: it stays, the proposal is gone.
    assert.deepEqual(store.opposeClose(t13.id, "mia"), { refused: "Only chris can object to closing t2." });
    const kept = store.opposeClose(t13.id, "chris", "still needed", after(7_200_000));
    assert.ok("task" in kept && kept.task.closeProposal === undefined && kept.task.status === "open");
    assert.match(store.get(t13.id)!.history.at(-1)!.note ?? "", /objected to closing: still needed/);

    // After the window: t12 closes as proposed, and says whose proposal it was.
    const closed = store.settleCloseProposals(after(CLOSE_PROPOSAL_MS + 1));
    assert.deepEqual(closed.map(e => [e.kind, e.task.id]), [["closed", t12.id]]);
    assert.equal(store.get(t12.id)?.status, "dropped");
    assert.equal(store.get(t12.id)?.closeProposal, undefined);
    assert.match(closed[0]!.text, /closed as bot proposed: superseded by t77/);
    assert.deepEqual(store.settleCloseProposals(after(CLOSE_PROPOSAL_MS * 2)), [], "nothing closes twice");
    // A move by the requester while a proposal is open is their answer to it.
    const t14 = store.create({ title: "t14", requester: "chris", assigneeId: "bot", now: T0 })!;
    store.proposeClose(t14.id, "bot", "r", P);
    store.update(t14.id, { status: "doing" }, "chris", undefined, after(1));
    assert.equal(store.get(t14.id)?.closeProposal, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dropping is ending the work: only the requester or reviewer may, and a proposal about a task that changed does not settle (INV-531)", () => {
  const dir = tempDir("agentbox-tasks-terminal-");
  try {
    const store = new TaskStore(join(dir, "tasks.jsonl"));
    const P = plus(25 * 3_600_000);
    const task = store.create({ title: "ship the delta", requester: "chris", assigneeId: "bot", reviewerId: "mia", now: T0 })!;

    // An agent the task is not about cannot drop it; neither can the one doing it.
    const byStranger = store.update(task.id, { status: "dropped" }, "enzo", undefined, P);
    assert.equal(byStranger?.task.status, "open");
    assert.match(byStranger?.coerced ?? "", /Only chris or mia can drop this task/);
    assert.match(byStranger?.coerced ?? "", /propose it with a reason/);
    assert.equal(store.update(task.id, { status: "dropped" }, "bot", undefined, P)?.task.status, "open");
    // The requester, the reviewer, the board and the ageing sweep may.
    assert.equal(store.update(task.id, { status: "dropped" }, "mia", undefined, P)?.task.status, "dropped");

    // A proposal is about the task as it stood: a reviewer moving the due date answers it.
    const other = store.create({ title: "answer Q1-Q5", requester: "chris", assigneeId: "bot", reviewerId: "mia", now: T0 })!;
    store.proposeClose(other.id, "bot", "nobody replied in four weeks", P);
    store.update(other.id, { due: "2026-10-31" }, "mia", undefined, new Date(P.getTime() + 3_600_000));
    assert.ok(store.get(other.id)?.closeProposal !== undefined, "a reviewer's edit does not clear it outright");
    assert.deepEqual(store.settleCloseProposals(new Date(P.getTime() + CLOSE_PROPOSAL_MS + 1)), [], "but it does not close on the old clock either");
    assert.equal(store.get(other.id)?.status, "open");
    assert.equal(store.get(other.id)?.closeProposal, undefined);
    assert.match(store.get(other.id)!.history.at(-1)!.note ?? "", /close proposal dropped: .* changed after bot proposed it/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a nudge nobody received is not counted, and cannot archive the work (INV-530)", () => {
  const dir = tempDir("agentbox-tasks-undelivered-");
  try {
    const store = new TaskStore(join(dir, "tasks.jsonl"));
    // The room it came from is a Feishu group whose address the host could not resolve.
    const task = store.create({ title: "answer Q1-Q5", requester: "chris", assigneeId: "bot", conversation: "feishu-oc_x-om_y", due: "2026-09-05", now: T0 })!;

    // Six sweeps over twelve days. Every one proposes a nudge; the host delivers none.
    for (let day = 6; day <= 16; day += 2) {
      const events = store.age(plus(day * 86_400_000));
      assert.deepEqual(events.map(e => [e.kind, (e as { nudge?: number }).nudge]), [["nudge", 1]], `day ${day} still proposes the first nudge`);
    }
    assert.equal(store.get(task.id)?.status, "open", "undeliverable is not unanswered");
    assert.equal(store.get(task.id)?.aging, undefined);

    // The room becomes reachable: now it counts, and the ordinary two-then-archive runs.
    deliver(store, store.age(plus(18 * 86_400_000)), plus(18 * 86_400_000));
    assert.equal(store.get(task.id)?.aging?.nudges, 1);
    deliver(store, store.age(plus(20 * 86_400_000)), plus(20 * 86_400_000));
    assert.equal(store.get(task.id)?.aging?.nudges, 2);
    assert.deepEqual(store.age(plus(22 * 86_400_000)).map(e => e.kind), ["archived"]);
    assert.equal(store.get(task.id)?.status, "dropped");

    // A double delivery of the same nudge is one nudge.
    const other = store.create({ title: "second", requester: "chris", due: "2026-09-05", now: T0 })!;
    const events = store.age(plus(6 * 86_400_000));
    deliver(store, events, plus(6 * 86_400_000));
    deliver(store, events, plus(6 * 86_400_000));
    assert.equal(store.get(other.id)?.aging?.nudges, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("waiting is not abandonment: blocked, in review, waiting on somebody, or snoozed, a task is asked about but never archived (INV-532)", () => {
  const dir = tempDir("agentbox-tasks-waiting-");
  try {
    const store = new TaskStore(join(dir, "tasks.jsonl"));
    const blocked = store.create({ title: "invoice approval", requester: "chris", assigneeId: "bot", due: "2026-09-05", now: T0 })!;
    store.update(blocked.id, { status: "blocked", note: "waiting for finance" }, "bot", undefined, T0);
    const inReview = store.create({ title: "the delta", requester: "chris", assigneeId: "bot", reviewerId: "mia", due: "2026-09-05", now: T0 })!;
    store.deliveryCommand(inReview.id, "submit", "bot", {}, undefined, T0);
    const waiting = store.create({ title: "supplier quote", requester: "chris", assigneeId: "bot", due: "2026-09-05", now: T0 })!;
    store.update(waiting.id, { waitingOn: "the supplier, who answers at month end" }, "bot", undefined, T0);
    const later = store.create({ title: "next month's migration", requester: "chris", assigneeId: "bot", due: "2026-10-31", now: T0 })!;
    const ordinary = store.create({ title: "answer Q1-Q5", requester: "chris", assigneeId: "bot", due: "2026-09-05", now: T0 })!;

    // Six sweeps, every delivery landing. The ordinary one runs its course; the rest do not.
    for (let day = 6; day <= 16; day += 2) deliver(store, store.age(plus(day * 86_400_000)), plus(day * 86_400_000));
    assert.equal(store.get(ordinary.id)?.status, "dropped");
    for (const task of [blocked, inReview, waiting, later]) {
      assert.notEqual(store.get(task.id)?.status, "dropped", `${store.get(task.id)?.title} was archived`);
      assert.equal(store.get(task.id)?.aging?.nudges, 2, "asked about twice, then quiet");
    }
    assert.match(store.get(waiting.id)!.history.find(h => h.note?.startsWith("waiting on"))?.note ?? "", /waiting on the supplier/);

    // A snooze answers the nudge with a date, and the board goes quiet until it.
    const snoozed = store.create({ title: "the thing chris is away for", requester: "chris", assigneeId: "bot", due: "2026-09-05", now: T0 })!;
    store.update(snoozed.id, { snoozeUntil: "2026-09-30" }, "chris", undefined, plus(6 * 86_400_000));
    for (let day = 8; day <= 20; day += 2) assert.deepEqual(store.age(plus(day * 86_400_000)).filter(e => e.task.id === snoozed.id), [], `day ${day} is inside the snooze`);
    assert.equal(store.get(snoozed.id)?.status, "open");
    const awake = store.age(new Date(Date.parse("2026-10-02T09:00:00Z")));
    assert.deepEqual(awake.filter(e => e.task.id === snoozed.id).map(e => e.kind), ["nudge"], "and speaks again after it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("putting off a delivered inactivity nudge brings it back before the task can age out", () => {
  const store = new TaskStore(join(tempDir("returning-nudge-"), "tasks.jsonl"));
  const work = store.create({ title: "Idle work", requester: "chris", now: T0 })!;
  const fileWork = store.create({ title: "Work with a late delivery", requester: "chris", assigneeId: "ada", now: T0 })!;
  const first = plus(TASK_IDLE_MS), second = plus(TASK_IDLE_MS + TASK_NUDGE_GAP_MS);
  const wake = plus(TASK_IDLE_MS + 3 * TASK_NUDGE_GAP_MS);
  for (const { id } of [work, fileWork]) {
    store.recordNudge(id, "idle", first);
    store.recordNudge(id, "idle", second);
    store.update(id, { snoozeUntil: wake.toISOString() }, "chris", undefined, second);
  }
  store.deliver(fileWork.id, { name: "draft.md", path: "/work/draft.md", size: 4, sha256: "draft", note: "",
    at: new Date(wake.getTime() - 3_600_000).toISOString(), by: "ada" });
  assert.equal(store.get(work.id)?.updatedAt, second.toISOString(), "the snooze is a recent edit without resetting inactivity");
  const inbox = (now: Date) => attentionFor({ principalId: "chris", identities: [], tasks: store.list(), questions: [], nameOf: id => id, now }).unread;
  assert.equal(inbox(new Date(wake.getTime() - 1)).some(item => item.ref === work.id), false);
  assert.deepEqual(store.age(wake), [], "the sweep gives the returned reminder its answer window");
  assert.deepEqual(inbox(wake).filter(item => item.ref === work.id).map(item => [item.kind, item.ref, item.archiveAt]),
    [["nudged", work.id, new Date(wake.getTime() + TASK_NUDGE_GAP_MS).toISOString()]]);
  const swept = store.age(new Date(wake.getTime() + TASK_NUDGE_GAP_MS));
  assert.deepEqual(swept.map(event => [event.task.id, event.kind]), [[work.id, "archived"]], "a fresh delivery beats the idle age inferred from the snooze");
});

// INV-768: a goal the person stated (INV-757) is overdue by nature and unanswered for weeks at a
// time. The sweep read that as abandonment and archived it after two nudges — the opposite of
// "set up once, then followed". A goal is asked about, less often past the cap, and closed only
// on the person's word; a close proposal on it expires rather than closing it by silence.
test("a goal is checked in on and never archived for silence; a close proposal on it expires instead of closing it", () => {
  const dir = tempDir("agentbox-tasks-aging-");
  try {
    const store = new TaskStore(join(dir, "tasks.jsonl"));
    const day = 86_400_000;
    const goal = store.create({ title: "跑步：每周三次", requester: "chris", assigneeId: "bot", due: "2026-09-05", goal: { area: "health", commitment: "run 3 times a week" }, now: T0 })!;
    const plain = store.create({ title: "plain overdue", requester: "chris", assigneeId: "bot", due: "2026-09-05", now: T0 })!;

    // Two check-ins, at the ordinary gap, worded as a check-in rather than a countdown.
    const first = store.age(plus(6 * day));
    assert.deepEqual(first.map(e => [e.kind, e.task.id]).sort(), [["nudge", goal.id], ["nudge", plain.id]].sort());
    const goalLine = first.find(e => e.task.id === goal.id)!.text;
    assert.match(goalLine, /check-in 1\. How is it going\? A goal stays open until you say it is done or let it go/);
    assert.doesNotMatch(goalLine, /archived after the next nudge/);
    deliver(store, first, plus(6 * day));
    const second = store.age(plus(8 * day + 1));
    assert.deepEqual(second.map(e => [e.kind, e.task.id]).sort(), [["nudge", goal.id], ["nudge", plain.id]].sort());
    deliver(store, second, plus(8 * day + 1));

    // One gap later the plain task is archived; the goal is neither archived nor asked yet.
    const third = store.age(plus(10 * day + 2));
    assert.deepEqual(third.map(e => [e.kind, e.task.id]), [["archived", plain.id]]);
    assert.equal(store.get(goal.id)?.status, "open");

    // GOAL_QUIET_FACTOR gaps after its last check-in, the goal is asked again — still open.
    const quiet = store.age(plus(8 * day + 1 + GOAL_QUIET_FACTOR * TASK_NUDGE_GAP_MS + 1));
    assert.deepEqual(quiet.map(e => [e.kind, e.task.id, (e as { nudge?: number }).nudge]), [["nudge", goal.id, 3]]);
    assert.match(quiet[0]!.text, /check-in 3\./);
    assert.equal(store.get(goal.id)?.status, "open");

    // A close proposal on a goal expires when its window passes; the goal stays, the history says why.
    const proposedAt = plus(20 * day);
    const proposed = store.proposeClose(goal.id, "bot", "no progress reported for weeks", proposedAt);
    assert.ok("task" in proposed, JSON.stringify(proposed));
    const settled = store.settleCloseProposals(new Date(proposedAt.getTime() + CLOSE_PROPOSAL_MS + 1));
    assert.deepEqual(settled, [], "nothing closed");
    const after = store.get(goal.id)!;
    assert.equal(after.status, "open");
    assert.equal(after.closeProposal, undefined);
    assert.match(after.history[after.history.length - 1]!.note ?? "", /close proposal by bot expired: a goal closes only on chris's word/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("work from no chat is asked about by its row in the list, or of the agent that noted it; chats are as before (INV-2658, INV-2680)", async () => {
  const dir = tempDir("agentbox-tasks-sweep-");
  try {
    const store = new TaskStore(join(dir, "tasks.jsonl"));
    const agentIds = new Set(["bot", "zed", "eve"]);
    // What an agent noted for itself in the app's own conversation: no person is listed it anywhere.
    const own = store.create({ title: "tidy the notes", requester: "bot", origin: { kind: "internal" }, assigneeId: "bot", conversation: "main", due: "2026-09-05", now: T0 })!;
    // The same, by an agent a person pauses after it has been asked twice, and resumes a while later.
    const held = store.create({ title: "rotate the logs", requester: "zed", origin: { kind: "internal" }, assigneeId: "zed", due: "2026-09-05", now: T0 })!;
    // What a person asked for there, and what one asked for in a chat that is reached and in one that is not.
    const asked = store.create({ title: "the Q3 summary", requester: "p-chris", origin: { kind: "user" }, assigneeId: "bot", conversation: "main", due: "2026-09-05", now: T0 })!;
    // A person's request to an agent whose person has no chat door (the desktop app alone).
    const deskOnly = store.create({ title: "file the receipts", requester: "p-chris", origin: { kind: "user" }, assigneeId: "eve", conversation: "main", due: "2026-09-05", now: T0 })!;
    const inChat = store.create({ title: "answer Q1-Q5", requester: "p-chris", assigneeId: "bot", conversation: "feishu-oc_x", due: "2026-09-05", now: T0 })!;
    const unreached = store.create({ title: "book the room", requester: "p-chris", assigneeId: "bot", conversation: "feishu-oc_gone", due: "2026-09-05", now: T0 })!;

    const pushed: string[] = [], told: string[] = [], announced: string[] = [], paused = new Set<string>();
    const ledger = new PendingWork(join(dir, "pending-work.jsonl")), exceptions = new ExceptionLedger(join(dir, "exceptions.jsonl"));
    const world = (now: Date) => ({ tasks: store.list(), questions: [], nameOf: (id: string) => id, agentIds, now });
    const listedFor = (person: string, now: Date) => attentionFor({ ...world(now), principalId: person, identities: [] }).unread.filter(item => item.kind === "nudged").map(item => item.ref);
    const asks = (taskId: string) => ledger.open().filter(row => row.child === "task-ageing" && row.data?.taskId === taskId);
    const sweep = (now: Date) => sweepTaskAging({
      board: store, followUps: new FollowUpBudget(), log: () => {}, announce: event => announced.push(event.task.id),
      chatKeyFor: conversation => `feishu:${conversation.slice("feishu-".length)}`,
      push: async (chatKey, text) => { if (chatKey === "feishu:oc_gone") return { delivered: false, why: "the bot was removed" }; pushed.push(text); return { delivered: true }; },
      listed: (task, reason) => nudgeListed(task, reason, world(now)),
      tellOwner: async (agentId, text) => {
        if (agentId === "eve") return { delivered: false, why: "no chat door" };
        told.push(`${agentId}: ${text}`);
        return { delivered: true };
      },
      makers: { makerOf: task => agentMaker(task, agentIds), paused: id => paused.has(id), ledger, marks: new TaskWakeMarks(join(dir, "task-ageing.json")) },
      leaveNotice: (task, text) => noteForPeople(exceptions, task, text),
    }, now);

    // Passes a gap apart, and nobody moves anything; one an hour after the first.
    await sweep(plus(6 * 86_400_000));
    assert.deepEqual(listedFor("p-chris", plus(6 * 86_400_000)).sort(), [asked.id, deskOnly.id, inChat.id].sort(), "the person is listed what was counted, and nothing else was");
    assert.equal(store.get(asked.id)?.aging?.nudges, 1, "the row under waiting-on-you is the asking");
    // The agent that noted it is asked instead, through the reminder ledger, once a gap and not every hour.
    assert.equal(asks(own.id).length, 1);
    assert.deepEqual([asks(own.id)[0]!.agentId, asks(own.id)[0]!.parent, asks(own.id)[0]!.kind], ["bot", "main", "reminder"]);
    assert.match(String(asks(own.id)[0]!.data?.text), new RegExp(`^\\[Task ${own.id} "tidy the notes" is overdue .*nobody wrote this.*Finish it, update it .* or drop it.*archived at 2026-09-11T09:00:00.000Z`));
    assert.equal(store.get(own.id)?.aging?.nudges, 1, "an ask written down is an ask counted");
    await sweep(plus(6 * 86_400_000 + 3_600_000));
    assert.equal(asks(own.id).length, 1, "an hour later: not asked again");
    assert.equal(announced.filter(id => id === own.id).length, 1, "and nothing proposed, so nothing written to the log");
    await sweep(plus(8 * 86_400_000));
    assert.equal(asks(own.id).length, 2);
    // Paused after its second ask: nothing is asked or archived for the hours it is paused, and nothing is said of it.
    paused.add("zed");
    for (let hour = 0; hour < 96; hour += 1) await sweep(plus(9 * 86_400_000 + hour * 3_600_000));
    assert.equal(store.get(own.id)?.status, "dropped", "asked twice and silent, the agent's own note is archived");
    assert.match(store.get(own.id)!.history.at(-1)!.note ?? "", /archived by ageing: overdue, no answer to 2 nudges/, "with the reason on the card");
    assert.deepEqual([store.get(held.id)?.status, asks(held.id).length, store.get(held.id)?.aging?.nudges], ["open", 2, 2], "a paused agent's note is neither asked about nor archived");
    const heldAnnounced = announced.filter(id => id === held.id).length;
    paused.delete("zed");
    await sweep(plus(13 * 86_400_000));
    await sweep(plus(13 * 86_400_000 + 3_600_000));
    assert.equal(asks(held.id).length, 3, "resumed: asked once, not once per missed hour");
    assert.equal(announced.filter(id => id === held.id).length, heldAnnounced, "and the hours it was paused wrote nothing to the log");
    await sweep(plus(15 * 86_400_000 + 1));
    assert.equal(store.get(held.id)?.status, "dropped", "silent after that ask too, it is archived");

    assert.equal(store.get(unreached.id)?.status, "open", "a chat that was not reached is as before: uncounted (INV-530)");
    assert.equal(store.get(asked.id)?.status, "dropped", "listed twice and unanswered, it is archived as any asked-about work is");
    assert.equal(store.get(inChat.id)?.status, "dropped", "a chat told twice is as before");
    assert.equal(pushed.filter(text => text.includes(inChat.id)).length, 3, "two nudges and the archive notice reached the chat");
    assert.equal(pushed.some(text => [own.id, asked.id, deskOnly.id].some(id => text.includes(id))), false, "work from no chat is pushed to no chat");
    // The archive of a person's work from no chat is said to the agent's own person; an agent's own note is the agent's.
    assert.deepEqual(told.map(line => line.split(":")[0]), ["bot"]);
    assert.match(told[0]!, new RegExp(`^bot: ${asked.id} "the Q3 summary" was archived`));
    // With no chat door to say it through, it is left to read — never under "Needs you" (docs/121 §8a row 17) — until somebody dismisses it.
    const notices = () => exceptions.list().filter(entry => entry.notice === true && entry.resolvedAt === undefined);
    const needs = attentionFor({ ...world(plus(16 * 86_400_000)), principalId: "p-chris", identities: [], notices: notices() }).unread.filter(item => item.kind === "exception");
    assert.deepEqual(needs.map(item => [item.agentId, item.title.startsWith(`${deskOnly.id} "file the receipts" was archived`)]), [["eve", true]]);
    exceptions.dismiss(needs[0]!.ref, "p-chris");
    assert.deepEqual(notices(), [], "dismissed, it is gone");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
