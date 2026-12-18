import { fixtureAdmission } from "../testing/admission.ts";
/**
 * The bus tells its listener of a turn's start inside the turn and of its end while the turn is
 * being closed (INV-2848). A listener that throws there used to be the turn's failure: a start
 * that threw was a failed turn that never ran, and an end that threw replaced the turn's own
 * outcome. The listener is now told in isolation; the throw is logged and the turn goes on.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { AgentBus, type BusEvent } from "../agents/bus.ts";
import { AgentRegistry } from "../agents/registry.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

test("a listener that throws on a turn's start and end fails no turn: the turn runs, ends, and the next one runs too", async t => {
  const root = tempDir("agentbox-bus-listener-");
  try {
    const logged: string[] = [];
    t.mock.method(console, "error", (line: unknown) => { logged.push(String(line)); });
    const registry = new AgentRegistry(root);
    const vic = registry.create({ name: "Vic" });
    const turns: string[] = [];
    const heard: BusEvent["type"][] = [];
    const bus = new TestBus(registry, async (_agent, inbound) => { turns.push(inbound.map(message => message.text).join("|")); }, event => {
      heard.push(event.type);
      if (event.type === "turn_started" || event.type === "turn_finished") throw new Error(`listener broke on ${event.type}`);
    });

    bus.sendFromUser(vic.id, "first", fixtureAdmission());
    await bus.runExclusive(vic.id, { userDriven: true, conversation: "main" });
    assert.deepEqual(turns, ["first"], "the turn ran although its start could not be told");
    assert.deepEqual(heard.filter(type => type === "turn_started" || type === "turn_finished"), ["turn_started", "turn_finished"]);

    bus.sendFromUser(vic.id, "second", fixtureAdmission());
    await bus.runExclusive(vic.id, { userDriven: true, conversation: "main" });
    await bus.idle();
    assert.deepEqual(turns, ["first", "second"], "the conversation was left free for the next turn");
    assert.equal(logged.filter(line => /\[bus\] an event listener failed: Error: listener broke on turn_(started|finished)/.test(line)).length, 4, logged.join("\n"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an event emitted from inside the listener is told after the one under way", async () => {
  const root = tempDir("agentbox-bus-listener-");
  try {
    const registry = new AgentRegistry(root);
    const vic = registry.create({ name: "Vic" });
    const order: string[] = [];
    let probed = false;
    const bus: AgentBus = new TestBus(registry, async () => {}, event => {
      order.push(`in ${event.type}`);
      if (event.type === "turn_started" && !probed) {
        probed = true;
        bus.reportProbe(vic.id, { kind: "credentials", detail: "said from inside a listener" });
      }
      order.push(`out ${event.type}`);
    });
    bus.sendFromUser(vic.id, "hello", fixtureAdmission());
    await bus.runExclusive(vic.id, { userDriven: true, conversation: "main" }).catch(() => {});
    await bus.idle();
    const start = order.indexOf("in turn_started");
    assert.equal(order[start + 1], "out turn_started", order.join(", "));
    assert.equal(order[start + 2], "in boundary_probe", order.join(", "));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
