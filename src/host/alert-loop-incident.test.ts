/**
 * End-to-end acceptance of an organisation's unattended alert loop, part three (INV-3004): the shapes of the
 * 2026-12-11 incident cannot come back. A run that ends in prose is unreported and reaches the owner; a send the
 * host refuses blocks the run and a later `done` does not overwrite it; empty tool arguments fail the run as a
 * protocol error. Every one of them keeps the alert owed, so the run after it is for that alert too.
 * The world is testing/alert-loop-world.ts.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { useTempDirCleanup } from "../testing/temp-dir.ts";
import { classifyFailure } from "./failure-taxonomy.ts";
import { alertLoopRoutine, SOURCE, STATE_FILE, type World, withAlertLoop } from "./testing/alert-loop-world.ts";

useTempDirCleanup();

const SEND = "dws chat message send --cid cid_ops --text 'A1 disk full on web-1'";
const events = (w: World) => w.hooked.map(request => (JSON.parse(request.body) as { type: string }).type);

test("the incident's shapes: prose without a declaration is unreported and reaches the owner, a refused shell send blocks the run whatever it declares after, and empty tool arguments fail it as a protocol error (INV-3004)", { timeout: 60_000 }, async () => {
  // The organisation chose `act` and declared the ops chat as the routine's one outbound target; nobody has approved it yet.
  const routine = alertLoopRoutine("outbound: send_alert:dingtalk:cid_ops\n");
  await withAlertLoop(async w => {
    w.feed.set("A1", "A1 high disk full on web-1");

    // Stage 2 and 5 of the incident: the run looked, decided not to send, and ended in prose.
    w.plans.push([{ call: "bash", input: { command: SOURCE } }, { say: "Found A1. I did not send anything because nobody confirmed it." }]);
    await w.windows(1);
    await w.settle();
    assert.equal(w.last().outcome, "unreported", "never done");
    const unreported = w.ledger.list().find(entry => entry.outcome === "unreported");
    assert.ok(unreported?.handedAt !== undefined, "on the owner's list as a decision, not only a line in a log");
    assert.deepEqual(events(w), ["run.unreported"]);

    // The incident's send: a bare shell command to the declared chat. Refused before it reaches the box; the run is blocked
    // on the spot, and the `done` it declares afterwards does not change that.
    w.plans.push([
      { call: "bash", input: { command: SEND, network: true } },
      { call: "ReportRoutineOutcome", input: { outcome: "done", reason: "sent A1" } },
      { say: "Sent." },
    ]);
    await w.windows(1);
    await w.settle();
    assert.equal(w.last().outcome, "blocked", "a later done cannot overwrite the refusal");
    assert.match(w.last().reason ?? "", /not been approved by a person/);
    assert.doesNotMatch(w.last().reason ?? "", /SendRoutineMessage/, "a refusal must not prescribe a replacement sender");
    assert.ok(!w.commands.some(command => command.includes("dws chat")), "nothing reached the box's shell");
    assert.deepEqual(w.chat, [], "and nothing reached the chat");
    assert.match(w.openings.at(-1)!, /An earlier run .* did not finish/, "the unreported run did not move the cursor");

    // Stage 3B: the arguments of every call arrive empty. The second in a row fails the run as a protocol error.
    w.plans.push([{ call: "bash", input: {} }, { call: "read_file", input: {} }]);
    await w.windows(1);
    await w.settle();
    assert.equal(w.last().outcome, "failed");
    assert.match(w.last().reason ?? "", /Wire protocol error: 2 consecutive tool calls arrived with empty arguments/);
    assert.equal(classifyFailure(w.last().reason ?? ""), "wire_protocol_error", "a protocol error, not a tool error the model apologises for");
    assert.ok(!w.commands.includes(""), "neither empty call ran");

    // Mended: the next run handles the alert all three were for, and declares it.
    w.plans.push([
      { call: "bash", input: { command: SOURCE } },
      { call: "write_file", input: { path: STATE_FILE, content: "A1: act — recommended to the ops chat once its send is approved" } },
      { call: "ReportRoutineOutcome", input: { outcome: "done", reason: "A1 handled; the ops chat send waits for approval" } },
      { say: "Done." },
    ]);
    await w.windows(2);
    assert.equal(w.runs().filter(run => run.outcome === "done").length, 1);
    assert.equal(w.last().outcome, "unchanged", "and the window after it is quiet");
  }, { routine });
});
