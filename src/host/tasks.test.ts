/**
 * Tests for the task board.
 *
 * The claims that matter: the review gate holds against self-acceptance (the one
 * enforced rule), the board survives a restart, ids are never reused after
 * compaction lets a task go, and history records who moved what in which run.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { archivePathFor } from "./jsonl.ts";
import { taskAudience } from "./task-audience.ts";
import { taskStage } from "./task-stage.ts";
import { COMPACT_BYTES, TEMPORARY_TTL_MS } from "./task-temporary.ts";
import { DESCRIPTION_LIMIT, TaskStore, describeTask } from "./tasks.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function tempStore(): { path: string; store: TaskStore; reopen: () => TaskStore; cleanup: () => void } {
  const dir = tempDir("agentbox-tasks-");
  const path = join(dir, "tasks.jsonl");
  return {
    path,
    store: new TaskStore(path),
    reopen: () => new TaskStore(path),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("a task moves through its life, and every move is on the record", () => {
  const { store, cleanup } = tempStore();
  try {
    const task = store.create({ title: "  Fix   the flaky test  ", requester: "web" })!;
    assert.equal(task.id, "t1");
    assert.equal(task.title, "Fix the flaky test", "whitespace collapsed");
    assert.equal(task.status, "open");

    store.update("t1", { assigneeId: "ada", status: "doing", note: "on it" }, "ada", "turn-9");
    store.update("t1", { status: "done" }, "ada", "turn-9");
    const done = store.get("t1")!;
    assert.equal(done.status, "done", "no reviewer, so the assignee may finish it");
    const moves = done.history.map(h => `${h.by}:${h.status ?? "-"}`);
    assert.deepEqual(moves, ["web:open", "ada:doing", "ada:done"]);
    assert.equal(done.history[1]!.run, "turn-9", "the run is on the change");
  } finally {
    cleanup();
  }
});

test("the review gate: a named reviewer means the assignee cannot self-accept", () => {
  const { store, cleanup } = tempStore();
  try {
    store.create({ title: "Ship the release", requester: "web", assigneeId: "ada", reviewerId: "bob" });
    const attempt = store.update("t1", { status: "done" }, "ada")!;
    assert.equal(attempt.task.status, "open", "a refusal is not submission");
    assert.match(attempt.coerced ?? "", /cannot mark it done/);

    // The reviewer accepting is what done means.
    const accepted = store.update("t1", { status: "done" }, "bob")!;
    assert.equal(accepted.task.status, "done");
    assert.equal(accepted.coerced, undefined);

    // And a reviewer sending it back works like anything else.
    store.create({ title: "Another", requester: "web", assigneeId: "ada", reviewerId: "bob" });
    store.deliveryCommand("t2", "submit", "ada");
    const back = store.update("t2", { status: "doing", note: "the header is wrong" }, "bob")!;
    assert.equal(back.task.status, "doing");
  } finally {
    cleanup();
  }
});

test("somebody the task is not about cannot end it", () => {
  // Found by review. Chat acceptance is keyed by *conversation*: in a shared room, any
  // authorised person typing 可以 reached board.accept for whatever task was last there,
  // and the store allowed it because it only ever refused the assignee. A colleague could
  // close work they had never seen — and the audit prompt asking a reviewer to leave a
  // task in review was prose, not a gate.
  const { store, cleanup } = tempStore();
  try {
    store.create({ title: "整理报表", requester: "feishu:chris", assigneeId: "ada", signOff: true }); // asked to see it first: what is delivered waits in review (INV-3282)
    store.deliveryCommand("t1", "submit", "ada");

    const outsider = store.update("t1", { status: "done", note: "看着挺好" }, "feishu:dana")!;
    assert.equal(outsider.task.status, "review", "refused, and not nudged somewhere else");
    assert.match(outsider.coerced ?? "", /Only feishu:chris can accept/);
    assert.match(outsider.coerced ?? "", /a remark/);

    // The requester's word still closes it.
    const accepted = store.update("t1", { status: "done" }, "feishu:chris")!;
    assert.equal(accepted.task.status, "done");
    assert.equal(accepted.coerced, undefined);
  } finally {
    cleanup();
  }
});

test("a person may close what an agent made when nobody is named to check it", () => {
  // INV-2906. An agent made this task in a turn somebody asked for, so the page draws the confirm button
  // (its stage is person/review) — yet requester, assignee and reviewer are none of them a person, and a
  // gate reading only those three refused whoever pressed it, every time, until the card lapsed unreviewed.
  const { store, cleanup } = tempStore();
  try {
    store.agents = { has: id => id === "ada" || id === "bob" };
    store.create({ title: "补齐缺档", requester: "ada", assigneeId: "ada", origin: { kind: "user", asked: true }, due: "2026-12-07T23:59:59Z", signOff: true });
    store.deliveryCommand("t1", "submit", "ada");
    const held = store.get("t1")!;
    assert.equal(held.status, "review");
    assert.equal(taskStage(held, { undelivered: false, questionPending: false, active: false }), "person/review", "the stage that draws the button");

    // Not an agent that has nothing to do with it, and not the host's own bookkeeping: those still may not.
    assert.equal(store.deliveryCommand("t1", "accept", "bob")?.outcome, "refused");
    assert.match(store.update("t1", { status: "done" }, "aging")?.coerced ?? "", /can accept this task/);
    assert.equal(store.get("t1")?.status, "review");

    // The person it was put to: both doors the page and a chat use, and the record says who.
    const accepted = store.deliveryCommand("t1", "accept", "feishu:chris", { note: "验收通过" })!;
    assert.equal(accepted.outcome, "applied");
    assert.equal(accepted.task.status, "done");
    assert.equal(accepted.task.delivery?.by, "feishu:chris");
    assert.equal(accepted.task.history.at(-1)?.by, "feishu:chris");

    store.create({ title: "同类", requester: "ada", assigneeId: "ada", due: "2026-12-07T23:59:59Z" });
    store.deliveryCommand("t2", "submit", "ada");
    assert.equal(store.update("t2", { status: "done" }, "feishu:chris")?.task.status, "done", "the status door agrees");

    // A reviewer who is named keeps the word, and a person's own task still answers to that person alone.
    store.create({ title: "有人复核", requester: "ada", assigneeId: "ada", reviewerId: "bob" });
    store.deliveryCommand("t3", "submit", "ada");
    assert.match(store.update("t3", { status: "done" }, "feishu:chris")?.coerced ?? "", /Only ada or bob can accept/);
    store.create({ title: "整理报表", requester: "feishu:chris", assigneeId: "ada" });
    store.deliveryCommand("t4", "submit", "ada");
    assert.match(store.update("t4", { status: "done" }, "feishu:dana")?.coerced ?? "", /Only feishu:chris can accept/);
  } finally {
    cleanup();
  }
});

test("the harness may still close work on the assignee's behalf", () => {
  // The rule is about people the task is not about, not about the machinery. Refusing
  // "channel" would break the ordinary case the board exists for: a one-shot ask from a
  // chat, where nobody watches the board and an open row forever is its own wrong answer.
  const { store, cleanup } = tempStore();
  try {
    store.create({ title: "say hello", requester: "feishu:ou_1", assigneeId: "ada" });
    store.update("t1", { status: "doing" }, "channel");
    assert.equal(store.turnFinished("t1")?.task.status, "done");
  } finally {
    cleanup();
  }
});

test("a request too long to keep says so where it was cut", () => {
  // The cut is real; the silence was the bug. A 4,200-character request whose last line
  // is "do not deduplicate the invoice rows" persisted without it, and every later reader
  // — a person scanning the board, an auditor told to re-derive the constraints from the
  // original request — saw a complete-looking request that was not complete.
  const { store, cleanup } = tempStore();
  try {
    const long = `${"报表要求。".repeat(900)}最后一句:不要对发票行去重。`;
    assert.ok(long.length > DESCRIPTION_LIMIT);
    const task = store.create({ title: "整理", description: long, requester: "chris" })!;
    assert.ok(task.description!.length <= DESCRIPTION_LIMIT);
    assert.match(task.description!, /\[截断:原文 \d+ 字/, "the reader is told, in their own line of sight");
    // A request that fits is untouched — no marker, no padding.
    const short = store.create({ title: "短", description: "两行就够了", requester: "chris" })!;
    assert.equal(short.description, "两行就够了");
  } finally {
    cleanup();
  }
});

test("a refused delivery is audited without changing the task or notifying business listeners", () => {
  const { store, reopen, cleanup } = tempStore();
  try {
    const task = store.create({ title: "Ship it", requester: "web", assigneeId: "ada", reviewerId: "bob" })!;
    let changes = 0; store.onChange(() => changes++);
    const before = JSON.stringify(task);
    const refused = store.update(task.id, { status: "done", title: "must not rename", note: "must not publish" }, "ada")!;
    assert.match(refused.coerced!, /Use submit/);
    assert.equal(JSON.stringify(reopen().get(task.id)), before);
    assert.equal(changes, 0);
    assert.equal(store.deliveryCommand(task.id, "submit", "ada", { evidence: ["verified artifact"] })!.outcome, "applied");
    assert.equal(changes, 1);
  } finally { cleanup(); }
});

test("the board survives a restart; a torn last line costs one snapshot, not the board", () => {
  const { path, store, reopen, cleanup } = tempStore();
  try {
    store.create({ title: "First", requester: "web" });
    store.create({ title: "Second", requester: "web", assigneeId: "ada" });
    store.update("t2", { status: "doing" }, "ada");

    appendFileSync(path, '{"kind":"task","task":{"id":"t3"');

    const later = reopen();
    assert.equal(later.list().length, 2);
    assert.equal(later.get("t2")!.status, "doing");
    assert.deepEqual(later.forAgent("ada").map(t => t.id), ["t2"]);
  } finally {
    cleanup();
  }
});

test("ids are never reused: the counter marker outlives the tasks it counted", () => {
  const { store, reopen, cleanup } = tempStore();
  try {
    // Old, closed work far past retention…
    store.create({ title: "Ancient", requester: "web", now: new Date("2020-01-01T00:00:00Z") });
    store.update("t1", { status: "done" }, "web", undefined, new Date("2020-01-02T00:00:00Z"));
    // …then enough churn to trip the (module-constant) compaction threshold.
    for (let i = 0; i < 6000; i++) store.update("t1", { note: `n${i}` }, "web");
    // Compaction ran inside update; the ancient task may be gone. A new task must not be t1.
    const fresh = reopen();
    const created = fresh.create({ title: "New work", requester: "web" })!;
    assert.notEqual(created.id, "t1", "an id from a dropped task is never reused");
  } finally {
    cleanup();
  }
});

test("describeTask reads like a board row", () => {
  const { store, cleanup } = tempStore();
  try {
    store.create({ title: "Write the brief", requester: "web", assigneeId: "a1", reviewerId: "b2" });
    const line = describeTask(store.get("t1")!, id => (id === "a1" ? "Ada" : "Bob"));
    assert.match(line, /^t1 \[open\] @Ada Write the brief · review by Bob · L4 /);
    assert.match(line, /authorization.*Outbox/);
  } finally {
    cleanup();
  }
});

test("every onChange listener fires after a recorded change, with the task as it now stands", () => {
  const store = new TaskStore(null);
  const seen: string[] = [];
  store.onChange(task => seen.push(`audit ${task.id}:${task.status}`));
  // A second subscriber must not unseat the first: the auto-audit and the channel's
  // blocked-ping are wired at different times by different modules.
  store.onChange(task => seen.push(`channel ${task.id}:${task.status}`));
  const task = store.create({ title: "audit me", requester: "chris", assigneeId: "a1", reviewerId: "v1" })!;
  store.deliveryCommand(task.id, "submit", "a1"); // an explicit submission notifies business listeners
  assert.deepEqual(
    seen,
    [`audit ${task.id}:review`, `channel ${task.id}:review`],
    "create does not fire; explicit submission reaches both listeners"
  );
});

test("a finished turn does not overrule a status the agent chose", () => {
  // Found in production, task t51. The agent read the box's memory, produced the answer,
  // moved the task to review and said in the chat "waiting for your next step". Five
  // seconds later the channel marked it done, because the turn had ended. The card said
  // Done while the agent said it was waiting — two surfaces contradicting each other about
  // the same task, and the one the person looks at was the wrong one.
  const { store, cleanup } = tempStore();
  try {
    // Work the person asked to see first: delivered, it waits in review, and the turn ending does not count it done.
    // (Work nobody asked to see ends with the turn that delivered it, INV-3282: the case below.)
    const task = store.create({ title: "size the local models", requester: "feishu:ou_1", assigneeId: "ada", signOff: true })!;
    store.deliveryCommand(task.id, "submit", "ada", { note: "16GB, here is what fits" });

    store.turnFinished(task.id);

    assert.equal(
      store.get(task.id)?.status,
      "review",
      "the turn ending is not the work being done, and the agent said which one this was"
    );
  } finally {
    cleanup();
  }
});

test("a finished turn still closes work the agent said nothing about", () => {
  const { store, cleanup } = tempStore();
  try {
    const task = store.create({ title: "say hello", requester: "feishu:ou_1", assigneeId: "ada" })!;
    store.update(task.id, { status: "doing" }, "channel");
    // The ordinary case, and the reason this path exists: a one-shot ask from a chat, where
    // nobody is watching the board and leaving it open forever answers "what needs somebody"
    // wrong in the other direction.
    store.turnFinished(task.id);
    assert.equal(store.get(task.id)?.status, "done");
  } finally {
    cleanup();
  }
});

test("a finished turn holds a task with a date, a dependency or acceptance criteria in review (INV-817)", () => {
  // Stopped is not verified. Each of these was written down because somebody will check it,
  // and the turn ending is not that check; the one-shot ask with none of them still closes.
  const { store, cleanup } = tempStore();
  try {
    // Held for somebody's look: acceptance criteria were written, or the person asked to see it first.
    const held: [string, Parameters<typeof store.create>[0]][] = [
      ["it has acceptance criteria", { title: "ship the report", requester: "feishu:ou_1", assigneeId: "ada", contract: { acceptance: "the vendor confirms receipt" } }],
      ["the person asked to see it first", { title: "draft the notice", requester: "feishu:ou_1", assigneeId: "ada", signOff: true }],
    ];
    for (const [why, input] of held) {
      const task = store.create(input)!;
      store.update(task.id, { status: "doing" }, "channel");
      const settled = store.turnFinished(task.id);
      assert.equal(settled?.task.status, "review", why);
      assert.match(settled!.task.history[settled!.task.history.length - 1]!.note ?? "", /stopped, not verified/);
    }
    // A date or an outside wait is not a look somebody asked for: the result is on record as submitted and the task ends with
    // its turn, as the settle rule has ended it a moment after delivery since INV-1904. No review in between (INV-3282).
    const ordinary: [string, Parameters<typeof store.create>[0], Parameters<typeof store.update>[1]][] = [
      ["it is due", { title: "renew the cert", requester: "feishu:ou_1", assigneeId: "ada", due: "2026-10-31" }, { status: "doing" }],
      ["it is waiting on", { title: "chase the quote", requester: "feishu:ou_1", assigneeId: "ada" }, { status: "doing", waitingOn: "the supplier" }],
    ];
    for (const [why, input, start] of ordinary) {
      const task = store.create(input)!;
      store.update(task.id, start, "channel");
      const settled = store.turnFinished(task.id);
      assert.equal(settled?.task.status, "done", why);
      assert.equal(settled!.task.delivery?.submitted, true, `${why}: the submission is on record`);
      assert.ok(!settled!.task.history.some(line => line.status === "review"), `${why}: it was never in review`);
    }
    const oneShot = store.create({ title: "say hello", requester: "feishu:ou_1", assigneeId: "ada" })!;
    store.update(oneShot.id, { status: "doing" }, "channel");
    assert.equal(store.turnFinished(oneShot.id)?.task.status, "done", "a one-shot ask still closes (docs/16)");
  } finally {
    cleanup();
  }
});

test("a held task is accepted by the requester, not by the turn ending (INV-817)", () => {
  // The scenario end to end at the store: the executor stops, the task waits in review, the
  // person's word closes it — and the assignee's own word does not.
  const { store, cleanup } = tempStore();
  try {
    const task = store.create({ title: "ship the report", requester: "feishu:ou_1", assigneeId: "ada", contract: { acceptance: "the vendor confirms receipt" } })!;
    store.update(task.id, { status: "doing" }, "channel");
    store.turnFinished(task.id);
    assert.equal(store.get(task.id)?.status, "review");
    store.turnFinished(task.id);
    assert.equal(store.get(task.id)?.status, "review", "a second turn ending changes nothing");
    assert.equal(store.update(task.id, { status: "done" }, "feishu:ou_1")?.task.status, "done", "the requester accepts");
  } finally {
    cleanup();
  }
});

test("a finished turn goes through the review gate like everyone else", () => {
  const { store, cleanup } = tempStore();
  try {
    const task = store.create({
      title: "ship it",
      requester: "feishu:ou_1",
      assigneeId: "ada",
      reviewerId: "bob",
    })!;
    // The gate is described in this file as "the one enforced rule", and the channel walked
    // past it for every chat-initiated task simply by moving the task as "channel" rather
    // than as the assignee. An agent could not accept its own work; the harness could.
    store.turnFinished(task.id);
    assert.equal(
      store.get(task.id)?.status,
      "review",
      "a named reviewer accepting it is what done means, whoever is asking"
    );
  } finally {
    cleanup();
  }
});

test("a blocked move keeps its answer options; any other move drops them", () => {
  const { store, cleanup } = tempStore();
  try {
    store.create({ title: "Pick a region", requester: "web", assigneeId: "ada" });
    store.update("t1", { status: "blocked", note: "which region?", options: [" us-east ", "eu-west", "", "x".repeat(200)] }, "ada");
    const blocked = store.get("t1")!;
    assert.deepEqual(blocked.history.at(-1)?.options, ["us-east", "eu-west", "x".repeat(80)]);
    store.update("t1", { status: "doing", note: "going with eu-west", options: ["a", "b"] }, "ada");
    assert.equal(store.get("t1")!.history.at(-1)?.options, undefined, "options belong to a question");
    store.update("t1", { status: "blocked", options: ["a"] }, "ada");
    assert.equal(store.get("t1")!.history.at(-1)?.options, undefined, "no note, nothing to answer");
  } finally {
    cleanup();
  }
});

test("a reviewer's acceptance records what it checked; other moves carry nothing", () => {
  const { store, cleanup } = tempStore();
  try {
    store.create({ title: "Ship it", requester: "web", assigneeId: "ada", reviewerId: "bob" });
    store.deliveryCommand("t1", "submit", "ada");
    store.update("t1", { status: "done", checked: ["read_file src/app.ts", "bash npm test"] }, "bob");
    assert.deepEqual(store.get("t1")!.history.at(-1)?.checked, ["read_file src/app.ts", "bash npm test"]);
    store.update("t1", { status: "doing", checked: ["x"] }, "ada");
    assert.equal(store.get("t1")!.history.at(-1)?.checked, undefined);
  } finally {
    cleanup();
  }
});

test("a proposal carries its contract and waits for a person's commit before anyone may start it", () => {
  const { store, cleanup } = tempStore();
  try {
    const task = store.create({
      title: "Add a retry to the fetch",
      requester: "ada",
      proposedBy: "ada",
      contract: { outcome: "fetch retries twice", acceptance: "the flaky test passes 10/10", verification: "npm test" },
    })!;
    assert.equal(task.proposedBy, "ada");
    assert.equal(task.contract?.acceptance, "the flaky test passes 10/10");
    assert.match(describeTask(task, id => id), /proposed/);
    // An agent cannot start it.
    const tried = store.update("t1", { status: "doing", assigneeId: "ada" }, "ada")!;
    assert.equal(tried.task.status, "open");
    assert.match(tried.coerced ?? "", /awaiting a person's commit/);
    // A person commits; then it is ordinary work.
    assert.equal(store.commit("t1", "web"), true);
    assert.equal(store.get("t1")!.proposedBy, undefined);
    assert.equal(store.commit("t1", "web"), false, "nothing left to commit");
    assert.equal(store.commit("t99", "web"), undefined);
    const taken = store.update("t1", { status: "doing" }, "ada")!;
    assert.equal(taken.task.status, "doing");
    assert.equal(taken.coerced, undefined);
  } finally {
    cleanup();
  }
});

test("a submission for review carries its evidence lines, bounded", () => {
  const { store, cleanup } = tempStore();
  try {
    store.create({ title: "Fix the fetch", requester: "web", assigneeId: "ada", reviewerId: "bob" });
    store.deliveryCommand("t1", "submit", "ada", { evidence: ["https://github.com/x/y/pull/9 — the diff", "npm test → 12 passed", "", "x".repeat(400)] });
    const last = store.get("t1")!.history.at(-1)!;
    assert.equal(last.evidence?.length, 3);
    assert.equal(last.evidence?.[2]?.length, 300);
  } finally {
    cleanup();
  }
});

test("a recovery attempt has one monotonic lifecycle on the original task", () => {
  const { store, cleanup } = tempStore();
  try {
    store.create({ title: "Answer the original request", requester: "web", assigneeId: "ada" });
    const prepared = store.prepareRecovery("t1", "message-1", 3, "web")!;
    assert.equal(prepared.attempt, 1);
    assert.equal(store.prepareRecovery("t1", "message-1", 3, "web")?.attempt, 1, "same command is idempotent");
    assert.equal(store.setRecoveryStatus("t1", "message-1", "completed", "channel"), undefined, "prepared cannot skip running");
    assert.equal(store.setRecoveryStatus("t1", "message-1", "running", "channel")?.status, "running");
    assert.equal(store.setRecoveryStatus("t1", "message-1", "completed", "channel")?.status, "completed");
    assert.equal(store.setRecoveryStatus("t1", "message-1", "running", "channel"), undefined, "terminal attempts cannot regress");
    assert.equal(store.get("t1")?.recoveries?.[0]?.status, "completed");
  } finally {
    cleanup();
  }
});

test("a task's mandate: granted with the request, stale when the world moved, re-authorised by its person, withdrawn by a stop (INV-1457)", () => {
  const { store, reopen, cleanup } = tempStore();
  try {
    const task = store.create({ title: "Sum the reports", requester: "p-chris", mandate: { rulesHash: "r1" } })!;
    assert.deepEqual({ by: task.mandate?.by, strength: task.mandate?.strength, rulesHash: task.mandate?.rulesHash }, { by: "p-chris", strength: "explicit", rulesHash: "r1" });
    assert.equal(store.create({ title: "Tidy", requester: "p-chris", proposedBy: "ada" })!.mandate?.strength, "inferred");

    const driver = { mayDrive: (id: string) => id === "p-chris", rulesHash: "r1" };
    assert.deepEqual(store.revalidate("t1", "p-chris", driver), { status: "ok" });

    // The rules changed: a wake by somebody else waits for the person; the person's own word settles it.
    const rulesMoved = { ...driver, rulesHash: "r2" };
    assert.deepEqual(store.revalidate("t1", "p-mia", rulesMoved), { status: "stale", reasons: ["rules-changed"] });
    assert.deepEqual(store.get("t1")!.mandate?.stale?.reasons, ["rules-changed"]);
    assert.deepEqual(store.revalidate("t1", "p-chris", rulesMoved), { status: "ok", reauthorised: ["rules-changed"] });
    assert.equal(store.get("t1")!.mandate?.stale, undefined);
    assert.equal(store.get("t1")!.mandate?.rulesHash, "r2", "re-authorised under the rules as they are now");

    // The requester lost the driver role: not even their own word brings the work back.
    const demoted = { mayDrive: () => false, rulesHash: "r2" };
    assert.deepEqual(store.revalidate("t1", "p-chris", demoted), { status: "stale", reasons: ["requester-cannot-drive"] });
    assert.equal(reopen().get("t1")!.mandate?.stale?.reasons[0], "requester-cannot-drive", "stale survives a restart");

    // A stop withdraws it for good: dropped, and no later check reopens it.
    store.withdraw("t1", "p-mia", "stopped from the chat");
    assert.equal(store.get("t1")!.status, "dropped");
    assert.equal(store.get("t1")!.mandate?.withdrawn?.by, "p-mia");
    assert.deepEqual(store.revalidate("t1", "p-chris", driver), { status: "withdrawn" });
    assert.deepEqual(store.revalidate("nope", "p-chris", driver), { status: "unknown" });
  } finally {
    cleanup();
  }
});

test("a task from before mandates is read as the requester's explicit word and checked the same way", () => {
  const { store, cleanup } = tempStore();
  try {
    const created = store.create({ title: "old", requester: "p-chris" })!;
    // Simulate a pre-mandate record: strip the field as an older file would lack it.
    (store as unknown as { tasks: Map<string, unknown> }).tasks.set(created.id, { ...created, mandate: undefined });
    assert.deepEqual(store.revalidate(created.id, "p-chris", { mayDrive: () => true }), { status: "ok" });
    assert.equal(store.get(created.id)!.mandate?.strength, "explicit");
    assert.deepEqual(store.revalidate(created.id, "p-mia", { mayDrive: () => false }), { status: "stale", reasons: ["requester-cannot-drive"] });
  } finally {
    cleanup();
  }
});

test("a thread follow-up is noted on its task and handed back once (INV-1462)", () => {
  const { store, cleanup } = tempStore();
  try {
    const created = store.create({ title: "Sum", requester: "p-chris" })!;
    assert.equal(store.handBack(created.id, "ada", "nothing here"), "none");
    store.followUpDelivered(created.id, "m1");
    assert.equal(store.get(created.id)!.followUp?.messageId, "m1");
    assert.equal(store.handBack(created.id, "ada", "it asks for a different report"), "handed");
    assert.equal(store.get(created.id)!.followUp?.handedBack?.reason, "it asks for a different report");
    assert.equal(store.get(created.id)!.history.at(-1)?.note, "handed back: it asks for a different report");
    assert.equal(store.handBack(created.id, "ada", "again"), "already");
    store.followUpDelivered(created.id, "m2");
    assert.equal(store.get(created.id)!.followUp?.handedBack, undefined, "a new follow-up can be handed back again");
  } finally { cleanup(); }
});

test("a task starts with the default scope, says why, and a person may set it, which is recorded (INV-1650)", () => {
  const store = new TaskStore(null);
  const tidy = store.create({ title: "整理本周会议记录，输出摘要", requester: "p-chris" })!;
  assert.equal(tidy.level, 4);
  assert.equal(tidy.levelBy, "rule");
  assert.match(tidy.history[0]!.note!, /created · L4 by rule: sandbox work allowed/);
  const send = store.create({ title: "Email the report to the board", requester: "p-chris", contract: { acceptance: "the board has it" } })!;
  assert.equal(send.level, 4);
  assert.match(send.history[0]!.note!, /L4 by rule: .*reaches outside/);
  const chosen = store.create({ title: "Email the report to the board", requester: "p-chris", level: 2 })!;
  assert.equal(chosen.level, 2);
  assert.equal(chosen.levelBy, "p-chris");
  assert.match(chosen.history[0]!.note!, /L2 set by the requester/);
  const moved = store.update(tidy.id, { level: 3 }, "p-chris")!.task;
  assert.equal(moved.level, 3);
  assert.equal(moved.levelBy, "p-chris");
  assert.equal(moved.history.at(-1)!.note, "level L4 → L3, set by p-chris");
});

test("turnFinished clears a stale channel failure-blocked status on subsequent success, while preserving agent-blocked work", () => {
  const store = new TaskStore(null);
  const timedOut = store.create({ title: "Setup routines", requester: "chris", assigneeId: "mia" })!;
  store.turnFailed(timedOut.id, "Request timed out."); // the failure is the block's reason, said by the one that writes it (INV-2851)
  assert.equal(store.get(timedOut.id)!.status, "blocked");
  assert.equal(store.turnFinished(timedOut.id)!.task.status, "done", "a subsequent successful turn clears a stale channel timeout block");

  const agentBlocked = store.create({ title: "Need auth", requester: "chris", assigneeId: "mia" })!;
  store.update(agentBlocked.id, { status: "blocked", note: "请你做：在钉钉里确认授权" }, "mia");
  assert.equal(store.turnFinished(agentBlocked.id)!.task.status, "blocked", "an agent-chosen blocked state survives turnFinished");
  store.turnFailed(agentBlocked.id, "Request timed out."); // INV-2815: a failure on a card already blocked does not take over its reason
  assert.equal(store.turnFinished(agentBlocked.id)!.task.status, "blocked", "and survives a failed turn followed by a successful one");

  store.setPursuit(agentBlocked.id, p => ({ ...p, status: "complete" }), "answered after 0 continuation(s)", undefined, undefined, {
    workId: "w-1", objective: agentBlocked.title, status: "active", completion: "answer", checklist: [],
    limits: { continuations: 10, activeMs: 3_600_000 },
    spent: { cost: 0, continuations: 0, activeMs: 0, idleStreak: 0, rejections: 0 }, createdAt: new Date().toISOString(),
  });
  assert.equal(store.get(agentBlocked.id)!.status, "blocked", "answer-pursuit completion must not overwrite blocked status");
});

test("fifty temporary cards leave All work unchanged (INV-2827)", () => {
  const store = new TaskStore(null);
  store.create({ title: "Real work", requester: "web" });
  const ids = Array.from({ length: 50 }, (_, i) => store.create({ title: `probe ${i}`, requester: "ada", temporary: true })!.id);
  const agents = new Set<string>();
  const count = (kind: "user" | "internal") => store.list().filter(task => taskAudience(task, agents) === kind).length;
  assert.equal(count("user"), 1);
  assert.equal(count("internal"), 50);
  assert.equal(store.list().length, 51, "an agent listing the board still sees the probes");
  const titled = store.create({ title: "[临时· not a stored probe", requester: "web" })!;
  assert.equal(titled.temporary, undefined);
  assert.equal(taskAudience(titled, agents), "user", "a title is not a probe");
  for (const id of ids) {
    const moved = store.update(id, { status: "done" }, "ada")!;
    assert.equal(moved.coerced, undefined);
    assert.equal(moved.task.status, "dropped");
  }
  assert.equal(count("user"), 2);
  assert.equal(count("internal"), 50);
});

test("the creator of a temporary card can close it past a reviewer; a real card cannot (INV-2827)", () => {
  const store = new TaskStore(null);
  const probe = store.create({ title: "probe", requester: "ada", assigneeId: "ada", reviewerId: "bob", temporary: true })!;
  const dropped = store.update(probe.id, { status: "done" }, "ada")!;
  assert.equal(dropped.coerced, undefined);
  assert.equal(dropped.task.status, "dropped");
  assert.equal(dropped.task.createdBy, "ada");
  const real = store.create({ title: "Ship the release", requester: "ada", assigneeId: "ada", reviewerId: "bob" })!;
  const refused = store.update(real.id, { status: "done" }, "ada")!;
  assert.equal(refused.task.status, "open");
  assert.match(refused.coerced ?? "", /cannot mark it done/);
  const reviewed = store.create({ title: "checked probe", requester: "ada", assigneeId: "ada", reviewerId: "bob", temporary: true })!;
  const accepted = store.update(reviewed.id, { status: "done" }, "bob")!;
  assert.equal(accepted.coerced, undefined);
  assert.equal(accepted.task.status, "done", "the reviewer still accepts; only the creator drops past the gate");
});

test("a live temporary card past its hours is dropped and archived (INV-2827)", () => {
  const { path, store, cleanup } = tempStore();
  try {
    const at = new Date("2026-12-07T00:00:00.000Z");
    const real = store.create({ title: "Real work", requester: "web", now: at })!;
    for (let i = 0; i < 50; i++) store.create({ title: `probe ${i}`, requester: "ada", temporary: true, now: at });
    const fresh = store.create({ title: "fresh", requester: "ada", temporary: true, now: new Date(at.getTime() + 60_000) })!;
    const later = new Date(at.getTime() + TEMPORARY_TTL_MS + 1);
    assert.equal(store.expireTemporary(later), 50);
    assert.deepEqual(store.list().map(task => task.id).sort(), [real.id, fresh.id].sort());
    const archive = readFileSync(archivePathFor(path, later), "utf8");
    assert.equal([...archive.matchAll(/"temporary":true/g)].length, 50);
    assert.doesNotMatch(archive, new RegExp(`"id":"${fresh.id}"`));
    assert.doesNotMatch(archive, new RegExp(`"id":"${real.id}"`));
  } finally {
    cleanup();
  }
});

test("a tasks file over the byte threshold compacts without losing an open task (INV-2827)", () => {
  const { path, store, reopen, cleanup } = tempStore();
  try {
    const open = store.create({ title: "Keep me", requester: "web" })!;
    const probe = store.create({ title: "probe", requester: "ada", temporary: true })!;
    store.update(probe.id, { status: "dropped" }, "ada");
    const pad = `{"kind":"pad"}\n`;
    const need = COMPACT_BYTES + 1 - statSync(path).size;
    appendFileSync(path, pad.repeat(Math.ceil(need / pad.length)));
    assert.ok(statSync(path).size > COMPACT_BYTES);
    const before = readFileSync(path, "utf8").split("\n").filter(line => line.trim() !== "").length;
    const again = reopen();
    again.update(open.id, { note: "still here" }, "web");
    const after = readFileSync(path, "utf8").split("\n").filter(line => line.trim() !== "").length;
    assert.ok(after < before);
    assert.ok(after < 10, `compacted to ${after} lines`);
    const kept = again.get(open.id)!;
    assert.equal(kept.status, "open");
    assert.match(kept.history.at(-1)?.note ?? "", /still here/);
    assert.equal(again.get(probe.id), undefined);
    const archive = readFileSync(archivePathFor(path, new Date()), "utf8");
    assert.match(archive, new RegExp(`"id":"${probe.id}"`));
    assert.doesNotMatch(archive, new RegExp(`"id":"${open.id}"`));
  } finally {
    cleanup();
  }
});

test("a temporary goal stays, and a closed probe keeps a work root (INV-2827)", () => {
  const { path, store, cleanup } = tempStore();
  try {
    const at = new Date("2026-12-07T00:00:00.000Z");
    const goal = store.create({ title: "Run", requester: "ada", temporary: true, goal: { area: "fitness" }, now: at })!;
    const probe = store.create({ title: "probe", requester: "ada", temporary: true, now: at })!;
    const rooted = store.create({
      title: "Probe hold", requester: "ada", temporary: true,
      workRoot: { state: { id: "w9", owner: "ada", conversation: "ops", generation: 1, epoch: 0, status: "waiting", wait: "interrupted", reason: "execution interrupted", messages: [], peers: [], awaiting: [] } },
    })!;
    store.update(rooted.id, { status: "dropped" }, "ada");
    assert.equal(store.expireTemporary(new Date(at.getTime() + TEMPORARY_TTL_MS + 1)), 1);
    assert.equal(store.get(goal.id)?.status, "open");
    assert.equal(store.get(probe.id), undefined);
    assert.equal(store.get(rooted.id)?.status, "dropped");
    const marked = store.update(goal.id, { status: "done" }, "ada");
    assert.equal(marked?.task.status, "done");
    const archive = readFileSync(archivePathFor(path, new Date()), "utf8");
    assert.match(archive, new RegExp(`"id":"${probe.id}"`));
    assert.doesNotMatch(archive, new RegExp(`"id":"${rooted.id}"`));
    assert.doesNotMatch(archive, new RegExp(`"id":"${goal.id}"`));
  } finally {
    cleanup();
  }
});

test("a running board compacts when the file grows past the byte threshold (INV-2827)", () => {
  const { path, store, cleanup } = tempStore();
  try {
    const open = store.create({ title: "Keep me", requester: "web" })!;
    const probe = store.create({ title: "probe", requester: "ada", temporary: true })!;
    store.update(probe.id, { status: "dropped" }, "ada");
    const pad = `{"kind":"pad"}\n`;
    const need = COMPACT_BYTES + 1 - statSync(path).size;
    appendFileSync(path, pad.repeat(Math.ceil(need / pad.length)));
    const before = readFileSync(path, "utf8").split("\n").filter(line => line.trim() !== "").length;
    store.update(open.id, { note: "still here" }, "web");
    const after = readFileSync(path, "utf8").split("\n").filter(line => line.trim() !== "").length;
    assert.ok(after < before);
    assert.doesNotMatch(readFileSync(path, "utf8"), /"kind":"pad"/);
    assert.equal(store.get(open.id)?.status, "open");
    assert.equal(store.get(probe.id), undefined);
    const archive = readFileSync(archivePathFor(path, new Date()), "utf8");
    assert.match(archive, new RegExp(`"id":"${probe.id}"`));
    assert.doesNotMatch(archive, new RegExp(`"id":"${open.id}"`));
    const again = COMPACT_BYTES + 1 - statSync(path).size;
    assert.ok(again > 0);
    appendFileSync(path, pad.repeat(Math.ceil(again / pad.length)));
    store.update(open.id, { note: "once was enough" }, "web");
    assert.match(readFileSync(path, "utf8"), /"kind":"pad"/);
    assert.match(store.get(open.id)?.history.at(-1)?.note ?? "", /once was enough/);
  } finally {
    cleanup();
  }
});
