import { fixtureAdmission } from "../testing/admission.ts";
/**
 * "Not read yet" is the bus's queue (INV-2386): a person's message is unread from the moment it is admitted until a
 * turn takes it — as steering into the turn already running, or by opening the next one — and it stays unread while
 * the bus holds it for another reason, across a restart of the process that holds it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "./registry.ts";
import { AgentBus, type BusEvent, type InboundMessage } from "./bus.ts";
import { Inbox } from "./inbox.ts";
import { clearPause, writePause } from "./pause.ts";
import { notReadYet } from "./not-read-yet.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "./testing/bus.ts";

useTempDirCleanup();

const tick = () => new Promise(resolve => setImmediate(resolve));

function world() {
  const root = tempDir("agentbox-unread-");
  const registry = new AgentRegistry(root), ada = registry.create({ name: "Ada" });
  const gates: (() => void)[] = [], events: BusEvent[] = [];
  const runner = async (_agent: unknown, _inbound: readonly InboundMessage[]) => { await new Promise<void>(resolve => gates.push(resolve)); };
  const busOn = (inbox?: Inbox<InboundMessage>) => new TestBus(registry, runner, event => events.push(event), inbox);
  const unread = (bus: AgentBus, conversation = "main") => notReadYet(bus.snapshot().queued, ada.id, conversation).map(row => row.text);
  return { root, registry, ada, gates, events, busOn, unread, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("a message sent while a turn runs is unread until the turn takes it as steering, and the bus says when", async () => {
  const w = world();
  try {
    const bus = w.busOn();
    bus.sendFromUser(w.ada.id, "long task", fixtureAdmission()); void bus.wake(w.ada.id); await tick();
    assert.deepEqual(w.unread(bus), [], "an idle agent takes a message before anyone could ask");
    let queuedAt: string | undefined;
    bus.sendFromUser(w.ada.id, "also do X", fixtureAdmission({ messageId: "m-x", onQueued: (_id, at) => { queuedAt = at; } }));
    bus.sendFromUser(w.ada.id, "and Y", fixtureAdmission());
    assert.deepEqual(w.unread(bus), ["also do X", "and Y"], "each one sent while the turn runs is unread");
    const pending = notReadYet(bus.snapshot().queued, w.ada.id, "main")[0]!;
    assert.equal(pending.messageId, "m-x", "by the id the transcript's causedBy will name");
    assert.equal(pending.at, queuedAt, "the UI's admission event and unread queue share one host timestamp");
    assert.deepEqual(w.unread(bus, "telegram-1"), [], "and only in its own conversation");
    bus.takeSteering(w.ada.id, "main");
    assert.deepEqual(w.unread(bus), []);
    const steered = w.events.find(event => event.type === "steered");
    assert.deepEqual(steered && steered.type === "steered" ? steered.messageIds.length : 0, 2, "the page hears that it was taken in");
    for (const release of w.gates.splice(0)) release(); await bus.idle();
  } finally { w.cleanup(); }
});

test("a message queued behind the running turn is unread until the next turn opens on it", async () => {
  const w = world();
  try {
    const bus = w.busOn();
    bus.sendFromUser(w.ada.id, "first", fixtureAdmission()); void bus.wake(w.ada.id); await tick();
    bus.sendFromUser(w.ada.id, "next one", fixtureAdmission({ steerable: false })); void bus.wake(w.ada.id); // a kickoff: never steering
    assert.deepEqual(w.unread(bus), ["next one"]);
    w.gates.shift()!(); await tick(); await tick();
    assert.equal(w.gates.length, 1, "the next turn is running");
    assert.deepEqual(w.unread(bus), [], "and it took the message when it opened");
    w.gates.shift()!(); await bus.idle();
  } finally { w.cleanup(); }
});

test("a message the bus holds stays unread, across a restart, until it is delivered", async () => {
  const w = world();
  try {
    const inbox = () => new Inbox<InboundMessage>(join(w.root, "inbox.jsonl"));
    writePause(w.registry.dirFor(w.ada.id), { by: "Chris", at: new Date().toISOString(), reason: "hold on" });
    const before = w.busOn(inbox());
    before.sendFromUser(w.ada.id, "while you are paused", fixtureAdmission()); await tick();
    assert.deepEqual(w.unread(before), ["while you are paused"], "held for the pause, it has not been read");
    const after = w.busOn(inbox()); after.recover(); await tick(); // the process restarted; the page reloads
    assert.deepEqual(w.unread(after), ["while you are paused"], "the record says the same after a restart");
    clearPause(w.registry.dirFor(w.ada.id)); void after.wake(w.ada.id); await tick();
    assert.deepEqual(w.unread(after), [], "delivered once the pause is lifted");
    for (const release of w.gates.splice(0)) release(); await after.idle();
  } finally { w.cleanup(); }
});
