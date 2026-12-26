import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { AgentBus } from "../agents/bus.ts";
import { WorkAttention, workStateConversation } from "../agents/work-attention.ts";
import { conversationProgress, unreadReportSaid } from "./work-attention.ts";
import { requestOutcome } from "../host/request-settlement.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

test("the progress read model shows the foreground plan, preserves legacy records and cannot show work from an older context", () => {
  const dir = tempDir("attention-progress-");
  try {
    const registry = new AgentRegistry(dir); const agent = registry.create({ name: "Mia" });
    const attention = new WorkAttention(undefined, (id, conversation) => registry.contextVersion(id, conversation));
    const bus = new TestBus(registry, async () => {}, () => {}, undefined, false, undefined, attention);
    registry.writeTodos(agent.id, [{ text: "Old audit", status: "doing" }]);
    const work = attention.begin(agent.id, "main", [{ id: "request", admissionKind:"person" as const, fromId:"user", fromName: "Chris", text: "Install", priority: false, receivedAt: new Date().toISOString() }])!;
    registry.writeTodos(agent.id, [{ text: "Install", status: "blocked" }], workStateConversation(work, "main"));
    attention.settle(work, "waiting", "computer offline");
    const shown = conversationProgress({ registry, bus }, agent.id, "main");
    assert.equal(shown.todos![0]!.text, "Install"); assert.equal(shown.attention!.status, "waiting");
    assert.equal(registry.readDurableState(agent.id).todos![0]!.text, "Old audit");
    assert.equal(registry.listConversations(agent.id).some(item => item.id.startsWith("work-")), false, "internal execution stores are not user conversation choices");
    attention.begin(agent.id, "private", [{id:"older-private",admissionKind:"person" as const, fromId:"user",fromName:"Chris",text:"Old private work",priority:false,receivedAt:new Date().toISOString()}]);
    registry.contextStore(agent.id, "private").advance("new", 0, "normal");
    assert.equal(conversationProgress({ registry, bus }, agent.id, "private").attention, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an interrupted request shows what was written about it in particular, and nothing extra for the host's own words for a restart or a stopped turn", () => {
  const dir = tempDir("attention-interrupted-");
  try {
    const registry = new AgentRegistry(dir), agent = registry.create({ name: "Ada" }), path = join(dir, "work.json");
    const person = { id: "request", admissionKind: "person" as const, fromId: "user", fromName: "Dee", text: "Verify", priority: false, receivedAt: new Date().toISOString() };
    const shown = (attention: WorkAttention) => conversationProgress({ registry, bus: new TestBus(registry, async () => {}, () => {}, undefined, false, undefined, attention) }, agent.id, "main").attention!;
    let attention = new WorkAttention(path);
    const work = attention.begin(agent.id, "main", [person])!;
    // A restart finds it running: the host's own word, which the page already has a sentence for.
    attention = new WorkAttention(path);
    assert.deepEqual([shown(attention).wait, shown(attention).said], ["interrupted", undefined]);
    // A turn that was stopped, as the settlement at its end words it.
    const stopped = requestOutcome({ work, how: "aborted", now: 0, confirmation: false, owed: false, unfinished: false, requested: false }, () => undefined);
    attention.settle(work, "waiting", stopped.reason!, stopped.wait);
    assert.deepEqual([shown(attention).wait, shown(attention).said], ["interrupted", undefined]);
    // Written about this one: who did not finish, why, and that whoever asked could not be told.
    const written = "Bo did not finish what it was asked: it was not picked up again after a restart (gave up). Whoever asked could not be told (inbox refused the write).";
    attention.settle(work, "waiting", written, "interrupted");
    assert.equal(shown(attention).said, written);
    attention.settle(work, "waiting", "x".repeat(900), "interrupted");
    assert.equal(shown(attention).said!.length, 300, "however long it was written, the banner gets a bounded line");
    // Only an interruption: any other wait keeps the page's own words alone.
    attention.settle(work, "waiting", "waiting for related work", "dependency");
    assert.equal(shown(attention).said, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a request waiting only on a fork's report it has not read, with nothing queued or running for it, is shown as interrupted with what there is to do; queued, running or read, it is not", () => {
  const work = { id: "w1", owner: "ada", conversation: "main", status: "waiting", wait: "dependency" };
  const bus = (queued: number, active: boolean) => ({ relatedPending: () => queued, isActive: () => active });
  assert.match(unreadReportSaid(bus(0, false), work, ["pw-1"]) ?? "", /^A fork's report \(pw-1\) for this request is on record and has not been read\. Nothing is running for it and nothing will start by itself\. Say something here to have it read and go on, or stop the request\.$/);
  assert.match(unreadReportSaid(bus(0, false), work, ["pw-1", "pw-2"]) ?? "", /^2 forks' reports \(pw-1, pw-2\) for this request are on record and have not been read\./);
  assert.equal(unreadReportSaid(bus(1, false), work, ["pw-1"]), undefined, "its reminder is queued: a turn is on its way");
  assert.equal(unreadReportSaid(bus(0, true), work, ["pw-1"]), undefined, "a turn is running there");
  assert.equal(unreadReportSaid(bus(0, false), work, []), undefined, "nothing unread");
  assert.equal(unreadReportSaid(bus(0, false), { ...work, status: "running", wait: undefined as never }, ["pw-1"]), undefined, "the request is at work");
  assert.equal(unreadReportSaid(bus(0, false), { ...work, wait: "person" }, ["pw-1"]), undefined, "it waits on the person for something else, and says that");
});
