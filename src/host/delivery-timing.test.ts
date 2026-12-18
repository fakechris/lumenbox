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
import { TaskStore } from "./tasks.ts";

useTempDirCleanup();

const LATE = "/home/box/work/after.txt", FINAL = "The report is ready.";
type Point = "before-submit" | "after-submit" | "closing";
type Event = "accept" | "done" | "send-back" | "sweep" | "stop" | "drop";

/** One turn: a file, a submission, one more call, a closing reply. `event` happens once, as the model call at `point` is in flight. */
async function turn(point: Point, event: Event, options: { signOff?: boolean } = {}) {
  const tasks = new TaskStore(join(tempDir("delivery-timing-"), "tasks.jsonl"));
  const steps: ScriptedReply[] = [
    { call: "write_file", input: { path: "/home/box/work/report.md", content: "# Report" } },
    { call: "Tasks", input: { action: "submit", id: "t1", note: "Written." } },
    { call: "write_file", input: { path: LATE, content: "one more note" }, saying: "One more note." },
    { say: FINAL },
  ];
  const at = { "before-submit": 1, "after-submit": 2, closing: 3 }[point];
  let calls = 0, happened = "";
  const ends: string[] = [];
  let inject: () => string = () => "";
  const episode = await runEpisode({
    team: [{ name: "Ada" }], says: [], tasks,
    onBusEvent: found => { if (found.type === "turn_ended") ends.push(found.outcome.how); },
    script: async () => {
      const step = calls++;
      if (step === at) { await new Promise<void>(resolve => setImmediate(resolve)); happened = inject(); }
      return steps[Math.min(step, steps.length - 1)]!;
    },
    drive: async ({ bus, frontId, sweep }) => {
      inject = () => {
        if (event === "accept") return tasks.deliveryCommand("t1", "accept", "p-chris")?.outcome ?? "none";
        if (event === "done") return tasks.update("t1", { status: "done" }, "p-chris")?.coerced ?? "applied";
        if (event === "send-back") return tasks.update("t1", { status: "doing", note: "Add the totals." }, "p-chris")?.coerced ?? "applied";
        if (event === "drop") return tasks.update("t1", { status: "dropped" }, "p-chris")?.coerced ?? "applied";
        if (event === "sweep") { sweep(); sweep(new Date(Date.now() + 30 * 86_400_000)); return "swept"; }
        const running = bus.flight.runningIn(frontId, "main")!;
        return String(bus.flight.stopTurn(frontId, "main", running.turnId, running.executionId));
      };
      tasks.create({ title: "Write the report", requester: "p-chris", conversation: "main", assigneeId: frontId, ...(options.signOff ? { signOff: true } : {}) });
      tasks.update("t1", { status: "doing" }, frontId);
      bus.sendFromUser(frontId, "Please write the report.", fixtureAdmission({ conversation: "main", messageId: "ask", principalId: "p-chris", taskBinding: { taskId: "t1", role: "executor" } }));
      await bus.wake(frontId); await bus.idle();
      await new Promise<void>(resolve => setImmediate(resolve));
    },
  });
  const transcript = episode.registry.readTranscript(episode.registry.resolve("Ada").id, "main");
  const seen = { happened, ends, status: tasks.get("t1")!.status, closed: tasks.get("t1")!.history.at(-1)?.closed, reply: replyForMessage(transcript, "ask"), late: episode.files.has(LATE) };
  episode.cleanup();
  return seen;
}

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

// Work nobody asked to see first is not in review at any of these points (INV-3282): the submission is a fact, the task
// is still its agent's until the turn ends, and a person's "done" on it meanwhile is the same ending said sooner.
for (const event of ["accept", "done"] as const) for (const point of ["after-submit", "closing"] as const) {
  test(`${event} on work nobody asked to see, while the turn is ${point}: one ending, and the turn is not cut`, async () => {
    const seen = await turn(point, event);
    assert.deepEqual([seen.ends, seen.status, seen.reply, seen.late], [["completed"], "done", FINAL, true], seen.happened);
  });
}

test("a submission whose turn never reached its end is ended by saying it again; within one turn a repeat is a repeat", () => {
  const tasks = new TaskStore(null);
  tasks.create({ title: "Write the report", requester: "p-chris", assigneeId: "ada" });
  tasks.update("t1", { status: "doing" }, "ada");
  assert.equal(tasks.deliveryCommand("t1", "submit", "ada", { note: "Written." }, "turn-1")!.task.status, "doing");
  assert.equal(tasks.deliveryCommand("t1", "submit", "ada", { note: "Written." }, "turn-1")!.outcome, "refused", "the same turn saying it twice");
  // The host stopped under turn-1: no end of that turn ever comes. Its agent, woken for work still open, says it again.
  const again = tasks.deliveryCommand("t1", "submit", "ada", {}, "turn-2")!;
  assert.deepEqual([again.outcome, again.task.status, again.task.delivery?.deliveredTurn], ["applied", "doing", "turn-2"], "taken, and now this turn's to end");
  // Said outside any turn, there is no turn to wait for.
  tasks.create({ title: "File the note", requester: "p-chris", assigneeId: "ada" });
  const direct = tasks.deliveryCommand("t2", "submit", "ada", { note: "Filed." })!;
  assert.deepEqual([direct.task.status, direct.task.history.at(-1)!.closed], ["done", "delivery"]);
});

// A piece handed to a teammate: nobody is asked to accept it. The one who waits on it is woken when it has ended, which
// is after the turn that delivered it is over, so what they read is that turn's last word on it and not a half-made result.
test("a delegated piece ends with its turn and wakes whoever waits on it, with no person in between", async () => {
  const tasks = new TaskStore(join(tempDir("delivery-delegated-"), "tasks.jsonl"));
  const order: string[] = [];
  let bobCalls = 0, woken = "", seenAtWake = "";
  const episode = await runEpisode({
    team: [{ name: "Ada" }, { name: "Bob" }], says: [], tasks,
    onBusEvent: found => { if (found.type === "turn_ended") order.push(`ended:${found.agentId}`); },
    script: ({ agent, opened }) => {
      if (agent === "Ada") {
        if (woken === "") { woken = opened; order.push("ada-woken"); const piece = tasks.get("t2")!; seenAtWake = `${piece.status}|${piece.history.filter(line => line.note).at(-1)?.note}`; }
        return { say: "Carrying on with the whole." };
      }
      const steps: ScriptedReply[] = [
        { call: "Tasks", input: { action: "submit", id: "t2", note: "First cut." } },
        { call: "Tasks", input: { action: "update", id: "t2", note: "Final: totals corrected." }, saying: "One correction." },
        { say: "The piece is done." },
      ];
      return steps[Math.min(bobCalls++, steps.length - 1)]!;
    },
    drive: async ({ bus, registry }) => {
      const ada = registry.resolve("Ada").id, bob = registry.resolve("Bob").id;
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
    assert.equal(seenAtWake, "done|" + piece.history.filter(line => line.note).at(-1)!.note, "and reads the piece as that turn left it");
    assert.ok(piece.history.some(line => line.note === "Final: totals corrected."), "what the turn said of it after submitting is on it");
  } finally { episode.cleanup(); }
});
