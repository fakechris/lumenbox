import { fixtureAdmission, fixturePrompt } from "../testing/admission.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Inbox } from "../agents/inbox.ts";
import type { InboundMessage } from "../agents/bus.ts";
import { TaskStore } from "./tasks.ts";
import { newPursuit } from "./goal-mode.ts";
import { TurnLedger } from "./resume.ts";
import { deferred, fixture } from "./testing/admission-handoff-kit.ts";

// The in-process cuts. The cuts that kill a host child are in admission-handoff-kill,
// admission-handoff-kill-turn and admission-handoff-resume-kill (INV-3005: see the kit).

test("scenario: accepted request remains recoverable while turn setup waits on skills", async t => {
  const f = fixture();
  const entered = deferred();
  const release = deferred();
  t.mock.method(f.orch.skills, "refresh", async () => {
    entered.resolve();
    await release.promise;
    return { skills: [] };
  });
  const running = f.orch.prompt(f.agent.id, "hello", undefined, fixturePrompt(undefined, { messageId: "request-a" }));
  try {
    await entered.promise;
    assert.deepEqual(new Inbox<InboundMessage>(f.inboxPath).pending().map(x => x.message.id), ["request-a"]);
    assert.equal(new TurnLedger(f.turnsPath).interrupted().length, 0);
  } finally {
    release.resolve();
    await running;
    f.cleanup();
  }
});

test("recovery admission failure leaves the old turn open for a later retry", async t => {
  const f = fixture();
  try {
    new TurnLedger(f.turnsPath).begin({ recoveryOwner: { kind: "person" }, id: "old", agentId: f.agent.id, about: "hello", principalId: "alice" });
    const failure = t.mock.method(f.inbox, "admit", () => { throw new Error("injected disk failure"); });
    assert.throws(() => f.orch.resumeInterrupted(), /injected disk failure/);
    assert.deepEqual(new TurnLedger(f.turnsPath).interrupted().map(x => x.id), ["old"]);
    failure.mock.restore();
    assert.equal(f.orch.resumeInterrupted().resumed, 1);
    await f.orch.settle();
    assert.deepEqual(new TurnLedger(f.turnsPath).interrupted(), []);
  } finally { f.cleanup(); }
});

test("a failed turn begin leaves admission recoverable and runs no model", async () => {
  const f = fixture();
  try {
    mkdirSync(f.turnsPath);
    await assert.rejects(f.orch.prompt(f.agent.id, "hello", undefined, fixturePrompt(undefined, { messageId: "disk-error" })), /EISDIR/);
    assert.deepEqual(new Inbox<InboundMessage>(f.inboxPath).pending().map(x => x.message.id), ["disk-error"]);
    assert.equal(f.registry.readTranscript(f.agent.id).filter(x => (x as { role?: string }).role === "assistant").length, 0);
  } finally { f.cleanup(); }
});

test("a queued anonymous task does not inherit the preceding human principal", async () => {
  const f = fixture();
  try {
    await f.orch.prompt(f.agent.id, "hello", { userId: "alice" }, fixturePrompt({ userId: "alice" }, {}));
    f.orch.bus.sendFromUser(f.agent.id, "hello again", fixtureAdmission({ synthetic: true, steerable: false, origin: "host:jobs" }));
    await f.orch.bus.runExclusive(f.agent.id);
    const rows = readFileSync(join(f.root, "usage.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(rows.filter(row => row.kind === "turn").map(row => row.principal), ["alice", undefined]);
  } finally { f.cleanup(); }
});

test("scenario: concurrent conversations keep the principal that admitted each request", async t => {
  const f = fixture();
  const entered = deferred();
  const release = deferred();
  t.mock.method(f.orch.skills, "refresh", async () => {
    entered.resolve();
    await release.promise;
    return { skills: [] };
  });
  const a = f.orch.prompt(f.agent.id, "hello Alice", { userId: "alice" }, fixturePrompt({ userId: "alice" }, { conversation: "chat/a" }));
  await entered.promise;
  const b = f.orch.prompt(f.agent.id, "hello Bob", { userId: "bob" }, fixturePrompt({ userId: "bob" }, { conversation: "chat/b" }));
  release.resolve();
  try {
    await Promise.all([a, b]);
    const rows = readFileSync(join(f.root, "usage.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    const turns = rows.filter(row => row.kind === "turn");
    assert.equal(turns.find(row => row.conversation === "chat/a")?.principal, "alice");
    assert.equal(turns.find(row => row.conversation === "chat/b")?.principal, "bob");
  } finally { f.cleanup(); }
});


test("a real startup resumption retains Goal accounting rather than becoming an ordinary turn", async () => {
  const root = mkdtempSync(join(tmpdir(), "goal-admission-resume-"));
  const tasks = new TaskStore(join(root, "tasks.jsonl"));
  const f = fixture(root, tasks);
  const task = tasks.create({ title: "bounded goal", requester: "alice", assigneeId: f.agent.id, conversation: "main", pursuit: newPursuit({ objective: "Finish the bounded task", workId: "resumed-goal-work" }) })!;
  try {
    new TurnLedger(f.turnsPath).begin({ recoveryOwner: { kind: "person" }, id: "old-goal", agentId: f.agent.id, about: "Goal continuation", workId: "resumed-goal-work" });
    assert.equal(f.orch.resumeInterrupted().resumed, 1);
    await f.orch.settle();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tasks.get(task.id)!.pursuit!.spent.cost, 18, "the resumed model's known input/output belongs to the same Goal");
  } finally {
    tasks.setPursuit(task.id, p => ({ ...p, status: "paused", pausedReason: "person" }), "test cleanup");
    f.cleanup();
  }
});
