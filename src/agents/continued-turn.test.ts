import { fixtureAdmission } from "../testing/admission.ts";
/**
 * A turn continued after a restart is the person's own work, and their next message does not end it (INV-2950).
 *
 * The continuation is a message the host writes, so the turn it opened was not counted as the person's: a second
 * message from them in the same chat cut it short as background work. Nothing continues a continuation, so the first
 * request was never answered — its card stayed "working" and its owed reply had nothing to send.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { AgentRegistry } from "./registry.ts";
import type { InboundMessage } from "./bus.ts";
import { TestBus } from "./testing/bus.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function world(root: string) {
  const registry = new AgentRegistry(root);
  const ada = registry.create({ name: "Ada" });
  const begun = signal(), finish = signal();
  const turns: { texts: string[]; cut: boolean }[] = [];
  const bus = new TestBus(registry, (async (_agent: unknown, inbound: readonly InboundMessage[], abort: AbortSignal) => {
    const turn = { texts: inbound.map(message => message.text), cut: false };
    turns.push(turn);
    if (turns.length > 1) return;
    begun.resolve();
    await finish.promise; // the first turn is still working when the person writes again
    turn.cut = abort.aborted;
  }) as never);
  return { ada, bus, turns, begun, finish };
}

const CHAT = "feishu-oc_room";

test("a person's next message waits for the continued turn instead of cutting it", async () => {
  const root = tempDir("agentbox-continued-turn-");
  try {
    const w = world(root);
    w.bus.sendFromUser(w.ada.id, "[resumed] carry on", fixtureAdmission({ conversation: CHAT, synthetic: true, steerable: false, resumeOf: { id: "t1", attempt: 2, continues: true } }));
    const woken = w.bus.wake(w.ada.id);
    await w.begun.promise;
    w.bus.sendFromUser(w.ada.id, "what time is it", fixtureAdmission({ conversation: CHAT, steerable: false }));
    w.finish.resolve();
    await woken;
    await w.bus.idle();
    assert.deepEqual(w.turns, [{ texts: ["[resumed] carry on"], cut: false }, { texts: ["what time is it"], cut: false }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a goal's continuation still makes way for the person", async () => {
  const root = tempDir("agentbox-continued-goal-");
  try {
    const w = world(root);
    w.bus.sendFromUser(w.ada.id, "Continue working toward goal t7", fixtureAdmission({ conversation: CHAT, synthetic: true, steerable: false, goal: { taskId: "t7", seq: 1, personSeq: 0 } as never, resumeOf: { id: "t1", attempt: 2 } }));
    const woken = w.bus.wake(w.ada.id);
    await w.begun.promise;
    w.bus.sendFromUser(w.ada.id, "stop and look at this", fixtureAdmission({ conversation: CHAT, steerable: false }));
    w.finish.resolve();
    await woken;
    await w.bus.idle();
    assert.equal(w.turns[0]!.cut, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
