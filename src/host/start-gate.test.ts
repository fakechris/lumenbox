import { fixtureAdmission } from "../testing/admission.ts";
/** The start gate, and the bus's hold on it (INV-2852): what arrives while a host recovers is kept, and run once the recovery has ended. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { AgentRegistry } from "../agents/registry.ts";
import type { InboundMessage } from "../agents/bus.ts";
import { TestBus } from "../agents/testing/bus.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { StartGate } from "./start-gate.ts";

useTempDirCleanup();

/** One round of the event loop: every promise continuation queued so far has run. */
const loopRound = () => new Promise(resolve => setImmediate(resolve));

test("requests kept at the gate run when it opens, in the order they arrived, each with its own result", async () => {
  const gate = new StartGate<string>();
  const ran: string[] = [];
  const first = gate.admit(() => { ran.push("first"); return 1; });
  const second = gate.admit(async () => { ran.push("second"); return 2; });
  assert.equal(gate.phase, "recovering");
  assert.equal(gate.held, 2);
  await loopRound();
  assert.deepEqual(ran, [], "nothing runs while the host recovers");

  gate.open("recovered");
  assert.equal(await gate.opened, "recovered", "whoever waits is given the recovery's conclusion");
  assert.deepEqual([await first, await second], [1, 2]);
  assert.deepEqual(ran, ["first", "second"]);
  assert.equal(gate.held, 0);
  assert.equal(await gate.admit(() => "at once"), "at once", "an open gate keeps nothing");
});

test("a gate opens once, and a recovery that failed refuses what it kept with the reason", async () => {
  const opened = new StartGate();
  opened.open();
  assert.throws(() => opened.open(), /already open/);

  const failed = new StartGate();
  let ran = false;
  const kept = failed.admit(() => { ran = true; });
  failed.fail(new Error("the turn ledger is unreadable"));
  await assert.rejects(kept, /the turn ledger is unreadable/);
  assert.equal(ran, false, "a request is not run on a host that did not recover");
  assert.equal(failed.phase, "recovering");
});

test("a bus held by the gate admits and queues but runs no turn until it opens, then runs each message once", async () => {
  const root = tempDir("agentbox-start-gate-bus-");
  try {
    const registry = new AgentRegistry(root);
    const ada = registry.create({ name: "Ada" });
    const turns: { conversation: string; texts: string[] }[] = [];
    const bus = new TestBus(registry, (async (_agent: unknown, inbound: readonly InboundMessage[], _signal: AbortSignal, conversation: string) => { turns.push({ conversation, texts: inbound.map(m => m.text) }); }) as never);
    const gate = new StartGate();
    bus.holdUntil = gate.opened;

    // Two doors: a wake for what is queued, and a caller that waits for its own turn.
    bus.sendFromUser(ada.id, "queued before the recovery ended", fixtureAdmission());
    const woken = bus.wake(ada.id);
    bus.sendFromUser(ada.id, "asked in a chat", fixtureAdmission({ conversation: "feishu-chat-1", steerable: false }));
    const asked = bus.runExclusive(ada.id, { userDriven: true, conversation: "feishu-chat-1" });
    for (let round = 0; round < 20; round++) await loopRound();
    assert.equal(turns.length, 0, "no turn while the host recovers");
    assert.equal(bus.pendingCount(ada.id), 2, "both messages are admitted and wait");
    assert.equal(bus.isActive(ada.id, "main"), false);

    gate.open();
    await Promise.all([woken, asked]);
    await bus.idle();
    assert.deepEqual(turns.map(turn => turn.texts).flat().sort(), ["asked in a chat", "queued before the recovery ended"], "each runs once");
    assert.equal(bus.pendingCount(ada.id), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
