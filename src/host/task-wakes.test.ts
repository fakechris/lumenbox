/** A task's date wakes its assignee once, and waiting on something outside needs a date (INV-2652). The paused case runs on the real bus in scenario.test.ts. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Effects } from "./effects.ts";
import { PendingWork } from "./pending-work.ts";
import { pendingReminders } from "./reminders.ts";
import { sweepTaskWakes, TaskWakeMarks, waitingNeedsReview } from "./task-wakes.ts";
import type { Task } from "./tasks.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const NOW = new Date("2026-12-05T09:00:00Z");
const task = (more: Partial<Task>): Task => ({ id: "t1", title: "Renew the supplier contract", status: "doing", requester: "user", assigneeId: "a1", conversation: "feishu-oc_1", history: [], createdAt: "", updatedAt: "", ...more }) as Task;

test("a due date or a snooze that has come is written down for the assignee once per date, across a restart; a moved date arms it again; a person's task, a finished one and one in review are left alone", () => {
  const dir = tempDir("agentbox-task-wakes-");
  try {
    const ledgerPath = join(dir, "pending-work.jsonl"), marksPath = join(dir, "task-wakes.json");
    const pass = (tasks: Task[], now = NOW) => sweepTaskWakes({ tasks, ledger: new PendingWork(ledgerPath), marks: new TaskWakeMarks(marksPath), isAgent: id => id.startsWith("a") }, now);
    const due = task({ due: "2026-12-05T00:00:00Z", waitingOn: "the supplier's legal team" });
    const board = [
      due,
      task({ id: "t2", due: "2026-12-09T00:00:00Z" }),
      task({ id: "t3", due: "2026-12-01T00:00:00Z", status: "done" }),
      task({ id: "t4", due: "2026-12-01T00:00:00Z", status: "review" }),
      task({ id: "t5", due: "2026-12-01T00:00:00Z", assigneeId: "user" }),
      task({ id: "t6", due: "2026-12-01T00:00:00Z", snoozeUntil: "2026-12-08T00:00:00Z" }),
    ];
    assert.equal(pass(board), 1);
    const open = new PendingWork(ledgerPath).open();
    assert.deepEqual(open.map(row => [row.kind, row.agentId, row.parent, row.child]), [["reminder", "a1", "feishu-oc_1", "task-due"]]);
    assert.match(String(open[0]!.data?.text), /Task t1 "Renew the supplier contract" is due now.*It is waiting on the supplier's legal team: look at how that stands now/);
    assert.equal(open[0]!.data?.verbatim, true, "the host's words, not a note the member wrote itself");
    assert.deepEqual(pendingReminders(new PendingWork(ledgerPath), "a1"), [], "not one of the member's own twenty");
    assert.equal(pass(board), 0, "a new process over the same files does not wake it again for the same date");

    assert.equal(pass([{ ...due, due: "2026-12-07T00:00:00Z" }]), 0, "moved ahead: quiet until then");
    assert.equal(pass([{ ...due, due: "2026-12-07T00:00:00Z" }], new Date("2026-12-07T00:01:00Z")), 1, "and woken for the new date");
    // A request in front of a person, put off by them ("remind me later"): when that time comes the card returns to the
    // person, and the agent that asked is not woken to ask again. Once they have answered, or when the task names
    // something outside it waits on, the date is the agent's again.
    const asked = { at: "2026-12-01T00:00:00Z", by: "a1", status: "blocked" as const, note: "Please do: take the contract to legal" };
    const putOff = { at: "2026-12-02T00:00:00Z", by: "user", note: "not now", putOff: true as const };
    const request = task({ id: "t7", status: "blocked", snoozeUntil: "2026-12-04T00:00:00Z", history: [asked, putOff] });
    assert.equal(pass([request]), 0, "the person's move, and the person's date");
    assert.equal(pass([{ ...request, id: "t8", waitingOn: "legal's stamp" }]), 1, "waiting on something outside is the agent's to look at");
    assert.equal(pass([{ ...request, id: "t9", status: "doing", history: [asked, putOff, { at: "2026-12-03T00:00:00Z", by: "user", note: "Stamped, go ahead." }] }]), 1, "answered before the date: it is the agent's again, and so is the date");
    // Answered after the time came: their answer already gave the agent its turn, and the date that passed meanwhile does not give it a second.
    const answeredAfter = { ...request, id: "t10", status: "doing" as const, history: [asked, putOff, { at: "2026-12-04T08:00:00Z", by: "user", note: "Stamped, go ahead." }] };
    assert.equal(pass([answeredAfter]), 0);
    assert.equal(pass([answeredAfter]), 0, "spent, not owed: it is not reconsidered");
    assert.equal(pass([task({ id: "t11", due: "2026-12-05T00:00:00Z", history: [{ at: "2026-12-05T06:00:00Z", by: "aging", note: "nudge 1/2: overdue" }] })]), 1, "the ageing sweep's own nudge is not somebody moving it");
    const snoozed = board.find(candidate => candidate.id === "t6")!;
    assert.equal(pass([snoozed], new Date("2026-12-08T00:01:00Z")), 1, "the end of a snooze wakes the assignee as well");
    assert.match(String(new PendingWork(ledgerPath).open().at(-1)!.data?.text), /was put off until 2026-12-08T00:00:00Z, and that time has come/);

    // A restart between the board sweep and the inbox cannot assign yesterday's note to today's request.
    for (const field of ["generation", "epoch"] as const) {
      const ledger = () => new PendingWork(join(dir, field + ".jsonl"));
      const stamp = { id: "w", owner: "a1", taskId: due.id, conversation: "feishu-oc_1", epoch: 1, generation: 1 };
      const fresh = { ...stamp, [field]: 2 };
      const sweep = (work: typeof stamp) => sweepTaskWakes({
        tasks: [due], ledger: ledger(), marks: new TaskWakeMarks(join(dir, field + "-marks.json")),
        workOf: () => work, isAgent: () => true,
      }, NOW);
      const delivered: unknown[] = [];
      const deliver = () => new Effects({
        pendingWork: ledger(), now: () => NOW, mcp: () => undefined,
        policy: { pending: () => [], requestConfirmation: () => assert.fail() },
        returnFor: () => ({ work: fresh, conversation: fresh.conversation }),
        deliver: (_agent, _text, _parent, work) => { delivered.push(work); return true; },
      }).deliverDue();
      assert.equal(sweep(stamp), 1);
      assert.equal(deliver(), 0);
      assert.deepEqual(ledger().open(), []);
      assert.equal(sweep(fresh), 1);
      assert.equal(deliver(), 1);
      assert.equal(sweep(fresh), 0);
      assert.deepEqual(delivered, [fresh]);

      // Pre-upgrade state: the board marked the date but the host stopped before the inbox took the note.
      const marks = new TaskWakeMarks(join(dir, field + "-marks.json"));
      marks.set(due.id, due.due + "|", new Set([due.id]));
      assert.equal(sweep(fresh), 0, "old mark alone has already been delivered");
      ledger().prepare({ kind: "reminder", child: "task-due", parent: stamp.conversation, agentId: stamp.owner,
        workId: stamp.id, brief: "legacy", data: { at: NOW.toISOString(), taskId: due.id, text: "stale", verbatim: true }, now: NOW });
      assert.equal(deliver(), 0, "the delivery loop cannot mint a stamp");
      const parked = { ...due, workRoot: { state: { ...stamp, status: "waiting" as const, wait: "scheduled" as const, messages: [], peers: [], awaiting: [] } } };
      for (let i = 0; i < 2; i++) {
        assert.equal(sweepTaskWakes({ tasks: [parked], ledger: ledger(), marks, isAgent: () => true }, NOW), 0);
        assert.deepEqual(ledger().open(), [], "an unfocused request leaves no unbound reminder open");
      }
      assert.equal(sweep(fresh), 1);
      assert.match(String(ledger().open()[0]?.data?.text), /is due now/);
      assert.equal(sweep(fresh), 0);
      assert.equal(deliver(), 1);
      assert.equal(deliver(), 0);
      assert.deepEqual(delivered, [fresh, fresh]);

      marks.set(due.id, due.due + "|", new Set([due.id]));
      ledger().prepare({ kind: "reminder", child: "task-due", parent: stamp.conversation, agentId: stamp.owner,
        workId: "former-parent", brief: "legacy", data: { at: NOW.toISOString(), taskId: due.id }, now: NOW });
      const detached = () => sweepTaskWakes({ tasks: [due], ledger: ledger(), marks, isAgent: () => true }, NOW);
      assert.equal(detached(), 1, "an independent task retains its own wake");
      assert.equal(deliver(), 1);
      assert.equal(delivered.at(-1), undefined, "no inherited authority");
      assert.equal(detached(), 0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("waiting on something outside is refused without a date ahead, in words that say what to add", () => {
  const now = NOW.getTime();
  assert.match(waitingNeedsReview(task({}), { waitingOn: "the supplier" }, now)!, /needs a time to look again.*Send the same update with `due`/);
  assert.match(waitingNeedsReview(task({ due: "2026-12-01T00:00:00Z" }), { waitingOn: "the supplier" }, now)!, /no due date ahead/, "a date already past is nobody looking");
  assert.equal(waitingNeedsReview(task({}), { waitingOn: "the supplier", due: "2026-12-09" }, now), undefined);
  assert.equal(waitingNeedsReview(task({ due: "2026-12-09T00:00:00Z" }), { waitingOn: "the supplier" }, now), undefined);
  assert.equal(waitingNeedsReview(task({}), { waitingOn: "the supplier", snoozeUntil: "2026-12-09" }, now), undefined);
  assert.equal(waitingNeedsReview(task({}), { waitingOn: "" }, now), undefined, "clearing it needs nothing");
  assert.equal(waitingNeedsReview(task({}), { due: "2026-12-01" }, now), undefined, "nor does an update that is not about waiting");
});
