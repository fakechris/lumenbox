/**
 * A restart asked for in the app is the process leaving on purpose (INV-2842).
 *
 * The route used to end the process without the clean-shutdown record a Ctrl-C writes, so
 * the next start counted it as a crash under every open turn, and the second such restart
 * gave a healthy long turn up.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { startWebServer, RESTART_EXIT_CODE } from "./server.ts";
import { exitOnPurpose } from "./clean-exit.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { Orchestrator } from "../host/orchestrator.ts";
import { MAX_RESUMES, TurnLedger, turnLedgerPath } from "../host/resume.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("POST /api/restart records a clean shutdown under every open turn before it exits", async t => {
  const home = tempDir("agentbox-restart-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  const exits: unknown[] = [];
  t.mock.method(process, "exit", (code?: unknown) => { exits.push(code); });
  let stop: (() => void) | undefined;
  try {
    let base = "";
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "t0k", useBox: false, onLog: () => {}, onReady: url => { base = url; } });
    // A turn that begins after the start and is still running when the restart is pressed.
    const ledger = new TurnLedger(turnLedgerPath());
    ledger.begin({ recoveryOwner: { kind: "person" }, id: "long-turn", agentId: "ada", about: "a long piece of work" });
    assert.equal(ledger.interrupted()[0]?.cleanExit, undefined);

    const reply = await fetch(`${base}/api/restart`, { method: "POST", headers: { authorization: "Bearer t0k", "content-type": "application/json" }, body: "{}" });
    assert.equal(reply.status, 202);
    for (let waited = 0; exits.length === 0 && waited < 3_000; waited += 25) await new Promise(resolve => setTimeout(resolve, 25));

    assert.deepEqual(exits, [RESTART_EXIT_CODE]);
    assert.equal(ledger.interrupted().find(turn => turn.id === "long-turn")?.cleanExit, true, "the open turn carries the clean-shutdown record");
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
  }
});

test("two restarts from the app in a row still resume the interrupted turn", () => {
  const home = tempDir("agentbox-restart-twice-");
  process.env.AGENTBOX_HOME = home; // the orchestrator opens its other ledgers under the home
  const registry = new AgentRegistry(join(home, "agents"));
  const ada = registry.create({ name: "Ada" });
  const ledgerPath = join(home, "turns.jsonl");
  const start = () => new Orchestrator({ registry, useBox: false, inbox: null, turns: new TurnLedger(ledgerPath) });
  const restart = (orchestrator: Orchestrator) => exitOnPurpose(orchestrator, () => {}, RESTART_EXIT_CODE, () => {});
  new TurnLedger(ledgerPath).begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "a long piece of work" });

  let running = start();
  for (let pressed = 0; pressed < MAX_RESUMES + 1; pressed++) {
    restart(running);
    running = start();
    assert.deepEqual(running.resumeInterrupted(), { resumed: 1, abandoned: 0 }, `restart ${pressed + 1} resumes the turn`);
    // The resumed turn is running again when the next restart is pressed.
    const queued = running.bus.drain(ada.id, "main")[0]?.resumeOf;
    assert.ok(queued, "the resumption is queued");
    new TurnLedger(ledgerPath).begin({ recoveryOwner: { kind: "person" }, id: `t1-r${pressed}`, agentId: ada.id, about: "a long piece of work", resumeOf: queued.id, attempt: queued.attempt });
  }
});

test("the same restarts without the record are counted as crashes and give the turn up", () => {
  const home = tempDir("agentbox-crash-twice-");
  process.env.AGENTBOX_HOME = home; // the orchestrator opens its other ledgers under the home
  const registry = new AgentRegistry(join(home, "agents"));
  const ada = registry.create({ name: "Ada" });
  const ledgerPath = join(home, "turns.jsonl");
  const start = () => new Orchestrator({ registry, useBox: false, inbox: null, turns: new TurnLedger(ledgerPath) });
  new TurnLedger(ledgerPath).begin({ recoveryOwner: { kind: "person" }, id: "t1", agentId: ada.id, about: "a long piece of work" });

  const first = start();
  assert.equal(first.resumeInterrupted().resumed, 1);
  const queued = first.bus.drain(ada.id, "main")[0]!.resumeOf!;
  assert.equal(queued.attempt, 2);
  new TurnLedger(ledgerPath).begin({ recoveryOwner: { kind: "person" }, id: "t1-r0", agentId: ada.id, about: "a long piece of work", resumeOf: queued.id, attempt: queued.attempt });
  assert.deepEqual(start().resumeInterrupted(), { resumed: 0, abandoned: 1 });
});
