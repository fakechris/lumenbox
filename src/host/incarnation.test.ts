import { fixtureAdmission } from "../testing/admission.ts";
/** Which run of the host began a turn is written on it, and a start resumes only what an earlier run left (INV-2852). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import { Orchestrator } from "./orchestrator.ts";
import { rescueStuck, willBeFinished } from "./rescue.ts";
import { StepLedger, TurnLedger } from "./resume.ts";
import { StartGate } from "./start-gate.ts";
import { inHandFor, recoverThenOpen, type Recovered } from "./start-recovery.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const say = (text: string) => ({
  id: "m", type: "message", role: "assistant", model: "scenario", content: [{ type: "text", text, citations: [] }],
  stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
}) as unknown as Anthropic.Message;

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("a ledger tells the turns an earlier run left from the ones this run began", () => {
  const path = join(tempDir("agentbox-incarnation-ledger-"), "turns.jsonl");
  const earlier = new TurnLedger(path), now = new TurnLedger(path);
  assert.notEqual(earlier.boot, now.boot);
  earlier.begin({ id: "t-old", agentId: "ada", about: "left by the earlier run" });
  now.begin({ id: "t-own", agentId: "ada", about: "begun by this run" });
  // A record from before the field: no running host began it.
  appendFileSync(path, `${JSON.stringify({ id: "t-before", event: "begin", agentId: "ada", at: new Date().toISOString(), attempt: 1, about: "from before the field" })}\n`);

  assert.deepEqual(now.interrupted().map(turn => turn.id).sort(), ["t-before", "t-old", "t-own"], "all three are open");
  assert.deepEqual(now.left().map(turn => turn.id).sort(), ["t-before", "t-old"], "this run's own is not something it was left");
  assert.equal(now.interrupted().find(turn => turn.id === "t-old")!.boot, earlier.boot);
});

test("a turn this host is running is not resumed as if an earlier run had left it", async () => {
  const home = tempDir("agentbox-incarnation-host-");
  process.env.AGENTBOX_HOME = home;
  const registry = new AgentRegistry(join(home, "agents"));
  const ada = registry.create({ name: "Ada" });
  const turnsPath = join(home, "turns.jsonl");
  // An earlier run left one turn open; this run has one of its own in flight when it reads the ledger.
  new TurnLedger(turnsPath).begin({ recoveryOwner: { kind: "person" }, id: "t-old", agentId: ada.id, about: "an earlier request", conversation: "feishu-oc_room" });
  const answering = signal(), finish = signal();
  let calls = 0;
  const turns = new TurnLedger(turnsPath);
  const host = new Orchestrator({
    registry, useBox: false, inbox: null, turns, steps: new StepLedger(join(home, "turn-steps.jsonl")),
    client: fakeModel(async () => { calls += 1; if (calls === 1) { answering.resolve(); await finish.promise; } return say("ok"); }),
  });
  host.bus.sendFromUser(ada.id, "a new request", fixtureAdmission());
  const running = host.bus.wake(ada.id);
  await answering.promise; // its turn has begun and is waiting on the model
  assert.equal(turns.interrupted().length, 2, "both are open in the ledger");

  const picked = host.resumeInterrupted();

  assert.deepEqual(picked, { resumed: 1, abandoned: 0 }, "the earlier run's turn only");
  finish.resolve();
  await running;
  await host.settle();
  assert.equal(calls, 2, "one answer for the new request, one for the turn that was left — the live turn was not run again");
  assert.deepEqual(turns.interrupted(), []);
});

test("a stop asked for while a turn is in flight: the next start continues that turn once, for free, and it answers once", async () => {
  const home = tempDir("agentbox-incarnation-stop-");
  process.env.AGENTBOX_HOME = home;
  const registry = new AgentRegistry(join(home, "agents"));
  const ada = registry.create({ name: "Ada" });
  const turnsPath = join(home, "turns.jsonl"), stepsPath = join(home, "turn-steps.jsonl");
  const begins = () => readFileSync(turnsPath, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { event: string; id: string; attempt?: number; boot?: string }).filter(row => row.event === "begin");

  // The run that is stopped: its turn has begun and is waiting on the model when the signal arrives. What the signal
  // handler does is write the clean-stop record (clean-exit.ts); the process then ends, and this model never answers.
  const asked = signal();
  const stoppedTurns = new TurnLedger(turnsPath);
  const stopping = new Orchestrator({
    registry, useBox: false, inbox: null, turns: stoppedTurns, steps: new StepLedger(stepsPath),
    client: fakeModel(() => { asked.resolve(); return new Promise<never>(() => {}); }),
  });
  stopping.bus.sendFromUser(ada.id, "summarise the release notes", fixtureAdmission({ messageId: "m1" }));
  void stopping.bus.wake(ada.id);
  await asked.promise;
  assert.equal(stopping.noteCleanShutdown(), 1, "the one open turn is marked as stopped on purpose");

  // The next run, through the start's own recovery.
  let calls = 0;
  const turns = new TurnLedger(turnsPath);
  const host = new Orchestrator({ registry, useBox: false, inbox: null, turns, steps: new StepLedger(stepsPath), client: fakeModel(() => { calls += 1; return say("Here is the summary."); }) });
  const gate = new StartGate<Recovered>();
  host.bus.holdUntil = gate.opened;
  const recovered = await recoverThenOpen({ host, gate, inHand: inHandFor(host, () => []), log: () => {}, rescue: behind => rescueStuck(host.tasks!, task => willBeFinished(task, behind)) });
  await host.settle();

  assert.deepEqual(recovered.turns, { resumed: 1, abandoned: 0 });
  assert.equal(calls, 1, "the model is asked once more, by the run that continues the turn");
  const [first, second, ...more] = begins();
  assert.deepEqual(more, [], "one turn, begun twice: by the run that was stopped and by the one that continued it");
  assert.equal(second!.id, first!.id, "under the id it began with, so its answer still answers the request");
  assert.equal(second!.attempt, 1, "a stop on purpose is not an attempt spent");
  assert.notEqual(second!.boot, first!.boot);
  assert.deepEqual(turns.interrupted({ includeForks: true }), [], "and it is closed");
  const said = (registry.readTranscript(ada.id) as { role?: string; kind?: string; text?: string }[]).filter(entry => entry.role === "assistant" && entry.kind === undefined).map(entry => entry.text);
  assert.deepEqual(said, ["Here is the summary."], "the request is answered once");
});
