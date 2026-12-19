/**
 * What another legitimate event does to a piece of work at each point of its turn (INV-3282).
 *
 * A scenario that runs clean proves one order of events. The failures this file is for all came from a second event
 * arriving while a turn was between two of its own steps: a sweep, an acceptance, a person's "done", a stop, a card let
 * go. So each case runs the same turn on the real stack and injects one event at one point, and what must hold is said
 * once: the records agree when everything is quiet (the episode itself throws when they do not), the person hears
 * exactly one closing reply or none after a stop, and nothing is dispatched after a stop or a card let go.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureAdmission } from "../testing/admission.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { replyForMessage } from "./reply.ts";
import { runEpisode, type ScriptedReply } from "./scenario.ts";
import { settleDeliveredBy } from "./review-settle.ts";
import { TaskStore } from "./tasks.ts";

import { FINAL, LATE, turn } from "./testing/delivery-turn.ts";

useTempDirCleanup();



// A person's word that the work is finished, in either of its forms, does not cut the turn that is finishing it.
for (const event of ["accept", "done"] as const) for (const point of ["after-submit", "closing"] as const) {
  test(`${event} while the turn is ${point}: the turn ends as itself and the records agree`, async () => {
    const seen = await turn(point, event, { signOff: true });
    assert.equal(seen.happened === "applied", true, seen.happened);
    assert.deepEqual([seen.ends, seen.status, seen.reply], [["completed"], "done", FINAL]);
    assert.equal(seen.late, true, "what it was still doing under its own authority was done");
  });
}

// The board's sweep, now or long after, ends nothing under a running turn.
for (const point of ["after-submit", "closing"] as const) {
  test(`the sweep while the turn is ${point}: nothing ends under it`, async () => {
    const seen = await turn(point, "sweep");
    assert.deepEqual([seen.ends, seen.status, seen.closed, seen.reply], [["completed"], "done", "delivery", FINAL]);
  });
}

// A result sent back while its turn runs is work again, and the turn is not cut for it.
test("sent back while the turn is closing: the turn ends as itself and the work is live", async () => {
  const seen = await turn("closing", "send-back", { signOff: true });
  assert.equal(seen.ends[0], "completed");
  assert.notEqual(seen.status, "done");
});

// A stop, and a card let go, end the turn at once: nothing more is dispatched, and the records agree afterwards.
for (const event of ["stop", "drop"] as const) for (const point of ["before-submit", "after-submit"] as const) {
  test(`${event} while the turn is ${point}: nothing more is dispatched`, async () => {
    const seen = await turn(point, event);
    assert.notEqual(seen.ends[0], "completed", seen.ends.join(","));
    assert.equal(seen.late, false, "no call was dispatched after it");
    if (event === "drop") assert.equal(seen.status, "dropped");
  });
}

// Work given to someone else after it was submitted: the turn that delivered it has lost the task, and does not end it for
// its new owner. Given back at once, the old delivery does not stand again either: who holds the card now is not the question.
for (const event of ["reassign", "reassign-and-back"] as const) for (const point of ["after-submit", "closing"] as const) {
  test(`${event} while the turn is ${point}: what the old turn delivered does not end the work`, async () => {
    const seen = await turn(point, event);
    assert.equal(seen.happened, "applied");
    assert.notEqual(seen.status, "done", `ended as ${seen.closed} by a turn that ${seen.ends.join(",")}`);
    assert.notEqual(seen.ends[0], "completed", "the turn admitted under the old assignment is over");
    if (point === "after-submit") assert.equal(seen.late, false, "and dispatches nothing after the work was given away");
  });
}

// Work nobody asked to see first is not in review at any of these points (INV-3282): the submission is a fact, the task
// is still its agent's until the turn ends, and a person's "done" on it meanwhile is the same ending said sooner.
for (const event of ["accept", "done"] as const) for (const point of ["after-submit", "closing"] as const) {
  test(`${event} on work nobody asked to see, while the turn is ${point}: one ending, and the turn is not cut`, async () => {
    const seen = await turn(point, event);
    assert.deepEqual([seen.ends, seen.status, seen.reply, seen.late], [["completed"], "done", FINAL, true], seen.happened);
  });
}

test("the same result said again is not a second delivery: it is refused, moves nothing and ends nothing, from a turn or from none", () => {
  const tasks = new TaskStore(null);
  let running = true; tasks.turnRunning = id => running && id === "turn-1";
  tasks.create({ title: "Write the report", requester: "p-chris", assigneeId: "ada" });
  tasks.update("t1", { status: "doing" }, "ada");
  assert.equal(tasks.deliveryCommand("t1", "submit", "ada", { note: "Written." }, "turn-1")!.task.status, "doing");
  // Again from the same turn, from another turn, from no turn at all (the web door): each time nothing changes.
  // (Refused, not passed over in silence: the same words are what a result sent back gets when it comes again unchanged.)
  for (const run of ["turn-1", "turn-2", undefined]) {
    const again = tasks.deliveryCommand("t1", "submit", "ada", { note: "Written." }, run)!;
    assert.deepEqual([again.outcome, again.task.status, again.task.delivery?.deliveredTurn], ["refused", "doing", "turn-1"], `said again from ${run}`);
  }
  // New evidence from outside any turn, while the turn that delivered the first version runs: recorded, and still that turn's to end.
  const more = tasks.deliveryCommand("t1", "submit", "p-chris", { evidence: ["a second file"] })!;
  assert.deepEqual([more.outcome, more.task.status, more.task.delivery?.deliveredTurn], ["applied", "doing", "turn-1"]);
  // The host stopped under that turn. A restart takes the turn up again, and its end closes the card by the board's own
  // rule for a turn that ended (`turnFinished`, as turn.ts and the restart rescue call it): nobody has to say submit twice.
  running = false;
  const closed = tasks.turnFinished("t1")!.task;
  assert.deepEqual([closed.status, closed.history.at(-1)!.closed], ["done", "delivery"]);
  // Said outside any turn with no delivering turn behind it, there is no turn to wait for.
  tasks.create({ title: "File the note", requester: "p-chris", assigneeId: "ada" });
  const direct = tasks.deliveryCommand("t2", "submit", "ada", { note: "Filed." })!;
  assert.deepEqual([direct.task.status, direct.task.history.at(-1)!.closed], ["done", "delivery"]);
});

test("what a status move refused, a delivery refuses; and work said to be stuck, then delivered, ends with its turn", () => {
  const tasks = new TaskStore(null);
  tasks.agents = { has: id => id === "ada" };
  const proposal = tasks.create({ title: "Maybe this", requester: "p-chris", assigneeId: "ada", proposedBy: "ada" })!;
  const refused = tasks.deliveryCommand(proposal.id, "submit", "ada", { note: "Did it anyway." }, "turn-1")!;
  assert.equal(refused.outcome, "refused");
  assert.match(refused.coerced!, /proposal awaiting a person's commit/);
  assert.equal(tasks.get(proposal.id)!.delivery, undefined, "no submission is on a proposal nobody committed");
  const stuck = tasks.create({ title: "Stuck, then not", requester: "p-chris", assigneeId: "ada" })!;
  tasks.update(stuck.id, { status: "blocked", note: "waiting on the export" }, "ada");
  assert.equal(tasks.deliveryCommand(stuck.id, "submit", "ada", { note: "The export came; done." }, "turn-2")!.task.status, "blocked");
  const world = { board: tasks, isAgent: (id: string) => id === "ada", checking: () => false };
  settleDeliveredBy(tasks, "turn-2", world);
  assert.deepEqual([tasks.get(stuck.id)!.status, tasks.get(stuck.id)!.history.at(-1)!.closed], ["done", "delivery"]);
  // The other order is the opposite fact: submitted, and then found to be stuck. What was submitted does not end it.
  const found = tasks.create({ title: "Delivered, then not", requester: "p-chris", assigneeId: "ada" })!;
  tasks.create({ title: "Waits on it", requester: "p-chris", assigneeId: "ada", blockedBy: [found.id] });
  tasks.update(found.id, { status: "doing" }, "ada");
  tasks.deliveryCommand(found.id, "submit", "ada", { note: "Done." }, "turn-3");
  tasks.update(found.id, { status: "blocked", note: "The totals do not add up; I need the March ledger." }, "ada", "turn-3");
  settleDeliveredBy(tasks, "turn-3", world);
  assert.equal(tasks.get(found.id)!.status, "blocked", "still stuck after its turn: nothing waiting on it is told it finished");
  // Stuck, delivered, and stuck again on something else: the status is the same word and a new statement all the same.
  const twice = tasks.create({ title: "Stuck twice", requester: "p-chris", assigneeId: "ada" })!;
  tasks.update(twice.id, { status: "blocked", note: "waiting on the export" }, "ada");
  tasks.deliveryCommand(twice.id, "submit", "ada", { note: "The export came; done." }, "turn-5");
  tasks.update(twice.id, { status: "blocked", note: "The export is last year's; I need this year's." }, "ada", "turn-5");
  settleDeliveredBy(tasks, "turn-5", world);
  assert.equal(tasks.get(twice.id)!.status, "blocked");
  // A note alone, a file, a due date: nothing said of where the work stands. The delivery stands.
  const noted = tasks.create({ title: "Delivered, and a note", requester: "p-chris", assigneeId: "ada" })!;
  tasks.update(noted.id, { status: "doing" }, "ada");
  tasks.deliveryCommand(noted.id, "submit", "ada", { note: "Done." }, "turn-6");
  tasks.update(noted.id, { note: "One more figure added." }, "ada", "turn-6");
  settleDeliveredBy(tasks, "turn-6", world);
  assert.equal(tasks.get(noted.id)!.status, "done");
  // Sent back, or opened again: the earlier submission ends nothing at any later turn's end either.
  tasks.update(found.id, { status: "doing" }, "ada", "turn-4");
  settleDeliveredBy(tasks, "turn-3", world); settleDeliveredBy(tasks, "turn-4", world);
  assert.equal(tasks.get(found.id)!.status, "doing");
});

test("somebody asks to see the result after it was submitted and before its turn ends: it goes into review at the turn's end", () => {
  for (const [why, change] of [["a reviewer is named", { reviewerId: "bob" }], ["asked to see it first", { signOff: true as const }]] as const) {
    const tasks = new TaskStore(null);
    tasks.agents = { has: id => id === "ada" || id === "bob" };
    tasks.create({ title: "Write it", requester: "p-chris", assigneeId: "ada" });
    tasks.update("t1", { status: "doing" }, "ada");
    assert.equal(tasks.deliveryCommand("t1", "submit", "ada", { note: "Written." }, "turn-1")!.task.status, "doing");
    tasks.update("t1", change, "p-chris");
    settleDeliveredBy(tasks, "turn-1", { board: tasks, isAgent: id => id === "ada" || id === "bob", checking: () => false });
    assert.equal(tasks.get("t1")!.status, "review", `${why}: looked at, not ended and not left open`);
  }
});

// One answer to "does this go into review", whichever way the work comes to be delivered: said with submit, or by its
// turn ending without one. A person who allowed a check gets the check either way.
test("a check a person authorized is not passed over by a turn that ends without a submission", () => {
  for (const how of ["submit", "turn-end"] as const) {
    const tasks = new TaskStore(null);
    tasks.agents = { has: id => id === "ada" };
    tasks.resultChecks = { running: () => false, checked: () => false, authorized: () => true };
    tasks.create({ title: "Install the skill", requester: "p-chris", assigneeId: "ada" });
    tasks.update("t1", { status: "doing" }, "ada");
    if (how === "submit") tasks.deliveryCommand("t1", "submit", "ada", { note: "Installed." }, "turn-1"); else tasks.turnFinished("t1");
    assert.equal(tasks.get("t1")!.status, "review", how);
  }
});

// A piece handed to a teammate: nobody is asked to accept it. The one who waits on it is woken when it has ended, which
// is after the turn that delivered it is over, so what they read is that turn's last word on it and not a half-made result.
for (const meanwhile of ["nothing", "the same result said again from the web door", "new evidence from the web door"] as const) test(`a delegated piece ends with its turn and wakes whoever waits on it, with no person in between: ${meanwhile}`, async () => {
  const tasks = new TaskStore(join(tempDir("delivery-delegated-"), "tasks.jsonl"));
  const order: string[] = [], registryIds = { bob: "" };
  let bobCalls = 0, woken = "", seenAtWake = "";
  const episode = await runEpisode({
    team: [{ name: "Ada" }, { name: "Bob" }], says: [], tasks,
    onBusEvent: found => { if (found.type === "turn_ended") order.push(`ended:${found.agentId}`); },
    script: ({ agent, opened }) => {
      if (agent === "Ada") {
        if (woken === "") { woken = opened; order.push("ada-woken"); const piece = tasks.get("t2")!; seenAtWake = `${piece.status}|${piece.history.map(line => line.note ?? "").join("|")}`; }
        return { say: "Carrying on with the whole." };
      }
      // Between the first cut and the correction, somebody outside the turn speaks of the piece through the web door (no turn id).
      if (bobCalls === 1 && meanwhile !== "nothing") {
        const said = tasks.deliveryCommand("t2", "submit", registryIds.bob, meanwhile.startsWith("new") ? { evidence: ["a second file"] } : { note: "First cut." });
        assert.equal(tasks.get("t2")!.status, "doing", `${meanwhile} (${said?.outcome}) ended nothing under the running turn`);
        assert.equal(woken, "", "and woke nobody");
      }
      const steps: ScriptedReply[] = [
        { call: "Tasks", input: { action: "submit", id: "t2", note: "First cut." } },
        { call: "Tasks", input: { action: "update", id: "t2", note: "Final: totals corrected." }, saying: "One correction." },
        { say: "The piece is done." },
      ];
      return steps[Math.min(bobCalls++, steps.length - 1)]!;
    },
    drive: async ({ bus, registry }) => {
      const ada = registry.resolve("Ada").id, bob = registry.resolve("Bob").id; registryIds.bob = bob;
      tasks.create({ title: "The whole", requester: "p-chris", conversation: "main", assigneeId: ada });
      tasks.create({ title: "The piece", requester: ada, conversation: "main", assigneeId: bob });
      tasks.update("t1", { blockedBy: ["t2"] }, ada); tasks.update("t2", { status: "doing" }, bob);
      bus.sendFromUser(bob, "Please do the piece.", fixtureAdmission({ conversation: "main", messageId: "piece", principalId: "p-chris", taskBinding: { taskId: "t2", role: "executor" } }));
      await bus.wake(bob); await bus.idle();
      await new Promise<void>(resolve => setImmediate(resolve)); await bus.idle();
    },
  });
  try {
    const bob = episode.registry.resolve("Bob").id, piece = tasks.get("t2")!;
    assert.deepEqual([piece.status, piece.history.at(-1)!.closed], ["done", "delivery"]);
    assert.ok(!piece.history.some(line => line.status === "review"), "nobody was asked to accept it");
    assert.notEqual(woken, "", "the one waiting on it was woken");
    assert.ok(order.indexOf(`ended:${bob}`) >= 0 && order.indexOf(`ended:${bob}`) < order.indexOf("ada-woken"), `woken after the delivering turn ended: ${order.join(",")}`);
    assert.match(seenAtWake, /^done\|.*Final: totals corrected\./, "the piece had ended, with the turn's last word on it, when the one waiting was woken");
    // Not asserted, because it does not hold yet (INV-3289): what the one waiting can read of the piece. Its details are
    // its assignee's to read, and the wake says only that it finished.
  } finally { episode.cleanup(); }
});

// Work given to someone else while its turn runs is still wanted: the one it was given to takes it up under a request of
// their own, delivers, and the card ends as theirs. The request the first holder had is released, never cancelled.
for (const back of [false, true]) test(`given away${back ? " and back" : ""} while its turn runs: whoever holds it next takes it up and delivers`, async () => {
  const tasks = new TaskStore(join(tempDir("delivery-timing-"), "tasks.jsonl"));
  let calls = 0, give = () => {};
  const ends: string[] = [], roots: string[] = [];
  const root = () => { const held = tasks.get("t1")!.workRoot!; return `${held.state.id}:${held.state.generation}:${held.state.status}${held.cancellation ? ":cancelled" : ""}`; };
  const episode = await runEpisode({
    team: [{ name: "Ada" }, { name: "Bob" }], says: [], tasks,
    onBusEvent: found => { if (found.type === "turn_ended") ends.push(found.outcome.how); },
    script: async () => {
      const step = calls++;
      if (step === 0) return { call: "Tasks", input: { action: "submit", id: "t1", note: "Written." } };
      if (step === 1) { await new Promise<void>(resolve => setImmediate(resolve)); give(); return { call: "write_file", input: { path: LATE, content: "one more note" } }; }
      return step === 2 ? { call: "Tasks", input: { action: "submit", id: "t1", note: "Checked and finished.", evidence: ["final proof"] } } : { say: FINAL };
    },
    drive: async ({ bus, frontId, registry }) => {
      const bob = registry.resolve("Bob").id, next = back ? frontId : bob;
      const ask = (to: string, messageId: string) => bus.sendFromUser(to, "Please write the report.", fixtureAdmission({ conversation: "main", messageId, principalId: "p-chris", taskBinding: { taskId: "t1", role: "executor" } }));
      give = () => { roots.push(root()); tasks.update("t1", { assigneeId: bob }, "p-chris"); if (back) tasks.update("t1", { assigneeId: frontId }, "p-chris"); roots.push(root()); };
      tasks.create({ title: "Write the report", requester: "p-chris", conversation: "main", assigneeId: frontId });
      tasks.update("t1", { status: "doing" }, frontId);
      ask(frontId, "first"); await bus.wake(frontId); await bus.idle();
      assert.equal(tasks.get("t1")!.status, "doing", "still wanted, and not ended by the turn it was taken from");
      ask(next, "second"); await bus.wake(next); await bus.idle();
      await new Promise<void>(resolve => setImmediate(resolve));
      roots.push(root());
    },
  });
  try {
    const task = tasks.get("t1")!;
    assert.deepEqual([ends, task.status, task.history.at(-1)!.closed, episode.files.has(LATE)], [["interrupted", "completed"], "done", "delivery", false]);
    assert.match(roots[0]!, /:running$/); assert.match(roots[1]!, /:answered$/, "released on the write that took the card");
    assert.notEqual(roots[2]!.split(":").slice(0, 2).join(":"), roots[0]!.split(":").slice(0, 2).join(":"), "and the next holder's request is not the one released");
  } finally { episode.cleanup(); }
});

// Given away and given back, the turn let in on the first holding cannot earn the ending again by submitting something new;
// the holder's next turn, let in on the holding it has now, delivers as any turn does.
test("given away and back: the old turn submits nothing more, and a new turn on the task delivers", async () => {
  const old = await turn("after-submit", "reassign-and-back", { nextStep: "resubmit" });
  assert.deepEqual([old.ends[0] === "completed", old.status, old.closed], [false, "doing", undefined]);

  const tasks = new TaskStore(join(tempDir("delivery-timing-"), "tasks.jsonl"));
  let calls = 0, again = 0, back = () => {};
  const ends: string[] = [];
  const episode = await runEpisode({
    team: [{ name: "Ada" }, { name: "Bob" }], says: [], tasks,
    onBusEvent: found => { if (found.type === "turn_ended") ends.push(found.outcome.how); },
    script: async () => {
      if (calls++ === 0) return { call: "Tasks", input: { action: "submit", id: "t1", note: "Written." } };
      if (calls === 2) { await new Promise<void>(resolve => setImmediate(resolve)); back(); return { say: FINAL }; }
      return again++ === 0 ? { call: "Tasks", input: { action: "submit", id: "t1", note: "Checked again.", evidence: ["final proof"] } } : { say: FINAL };
    },
    drive: async ({ bus, frontId, registry }) => {
      const ask = (messageId: string) => bus.sendFromUser(frontId, "Please write the report.", fixtureAdmission({ conversation: "main", messageId, principalId: "p-chris", taskBinding: { taskId: "t1", role: "executor" } }));
      back = () => { tasks.update("t1", { assigneeId: registry.resolve("Bob").id }, "p-chris"); tasks.update("t1", { assigneeId: frontId }, "p-chris"); };
      tasks.create({ title: "Write the report", requester: "p-chris", conversation: "main", assigneeId: frontId });
      tasks.update("t1", { status: "doing" }, frontId);
      ask("first"); await bus.wake(frontId); await bus.idle();
      assert.equal(tasks.get("t1")!.status, "doing", "the first turn's delivery did not end work that was taken from it");
      ask("second"); await bus.wake(frontId); await bus.idle();
      await new Promise<void>(resolve => setImmediate(resolve));
    },
  });
  try {
    const task = tasks.get("t1")!;
    assert.deepEqual([ends.at(-1), task.status, task.history.at(-1)!.closed], ["completed", "done", "delivery"]);
  } finally { episode.cleanup(); }
});
