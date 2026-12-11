/** Which run of the host began a turn is written on it, and a start resumes only what an earlier run left (INV-2852). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import { Orchestrator } from "./orchestrator.ts";
import { StepLedger, TurnLedger } from "./resume.ts";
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
  new TurnLedger(turnsPath).begin({ id: "t-old", agentId: ada.id, about: "an earlier request", conversation: "feishu-oc_room" });
  const answering = signal(), finish = signal();
  let calls = 0;
  const turns = new TurnLedger(turnsPath);
  const host = new Orchestrator({
    registry, useBox: false, inbox: null, turns, steps: new StepLedger(join(home, "turn-steps.jsonl")),
    client: fakeModel(async () => { calls += 1; if (calls === 1) { answering.resolve(); await finish.promise; } return say("ok"); }),
  });
  host.bus.sendFromUser(ada.id, "a new request");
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
