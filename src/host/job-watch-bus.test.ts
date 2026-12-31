import { fixtureAdmission } from "../testing/admission.ts";
/**
 * The 2026-11-04 shape, on the real bus (INV-1613): one agent lets twenty short commands run on
 * past their window, two of them fail. Before, that was twenty turns; now the two failures share
 * a wake and the eighteen that passed are one note in the next turn.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { AgentBus, type InboundMessage } from "../agents/bus.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { recordedEndsNote } from "./job-end.ts";
import { JobWatch, type JobWatchBox } from "./job-watch.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

test("twenty jobs, two failures: the agent is woken at most three times, and the next turn sees the rest as one note", async () => {
  const root = tempDir("agentbox-jobwatch-");
  try {
    const registry = new AgentRegistry(root);
    const vic = registry.create({ name: "Vic" });
    // The model's place: every turn the bus opens is counted, with what woke it.
    const turns: InboundMessage[][] = [];
    const bus = new TestBus(registry, async (_agent, inbound) => { turns.push([...inbound]); });
    // A box whose jobs end as soon as they are asked after: job-7 and job-13 fail, the rest exit 0.
    const box: JobWatchBox = {
      async waitForJob(request) {
        const n = Number(request.job_id.slice("job-".length));
        return { running: false, exit_code: n === 7 || n === 13 ? 1 : 0, log_path: `/jobs/${request.job_id}.log`, tail: n === 7 || n === 13 ? "FAILED" : "ok", reason: "exited" };
      },
      async killJob() {},
    };
    const watch = new JobWatch({
      box: () => box,
      log: () => {},
      pollMs: 5,
      mergeMs: 40,
      // The orchestrator's wiring: a host message on the background lane, then the agent's turn.
      wake: async (agentId, conversation, text) => {
        bus.sendFromUser(agentId, text, fixtureAdmission({ conversation, steerable: false, lane: "background", synthetic: true, origin: "host:jobs" }));
        await bus.runExclusive(agentId, { userDriven: true, conversation });
      },
    });
    for (let i = 0; i < 20; i++) {
      watch.watch({ agentId: vic.id, conversation: "main", jobId: `job-${i}`, command: `sleep 20; curl -s http://host/api/tasks?page=${i}` });
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    await new Promise(resolve => setTimeout(resolve, 120));
    await bus.idle();

    assert.ok(turns.length <= 3, `woken ${turns.length} times`);
    assert.ok(turns.length >= 1, "the failures did wake it");
    const text = turns.flat().map(message => message.text).join("\n");
    assert.match(text, /job-7/);
    assert.match(text, /job-13/);
    assert.doesNotMatch(text, /job-0\b/);
    for (const message of turns.flat()) {
      assert.equal(message.lane, "background");
      assert.equal(message.origin, "host:jobs");
    }
    // What the next turn opens with: the eighteen that passed, one line each, no turn spent on any of them.
    const recorded = watch.takeRecorded(vic.id, "main");
    assert.equal(recorded.length, 18);
    assert.ok(recorded.every(end => end.exit_code === 0));
    assert.match(recordedEndsNote(recorded)!, /^\[host\] Since your last turn, 18 commands you started ended/);
    assert.deepEqual(watch.takeRecorded(vic.id, "main"), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a mixed receipt loses only a result read by its owning work, including on inbox replay", async () => {
  const { Inbox } = await import("../agents/inbox.ts");
  const root = tempDir("job-receipt-");
  const inboxPath = join(root, "inbox.jsonl");
  const registry = new AgentRegistry(root);
  const agent = registry.create({ name: "Tester" });
  const other = registry.create({ name: "Observer" });
  const bus = new TestBus(registry, async () => {}, undefined, new Inbox<InboundMessage>(inboxPath));
  const work = { id: "fixture-work", owner: agent.id, conversation: "export", generation: 1, epoch: 0 };
  const receipts = [{ jobId: "export", note: "Export finished" }, { jobId: "verify", note: "Verification failed" }];
  bus.sendFromUser(agent.id, "Both steps ended", fixtureAdmission({ conversation: "export", work, origin: "host:jobs", jobBatch: { receipts, work } }));
  bus.withdrawJobReceipt(other.id, "export", "export", work);
  bus.withdrawJobReceipt(agent.id, "another-chat", "export", work);
  bus.withdrawJobReceipt(agent.id, "export", "export", { ...work, generation: 2 });
  assert.equal(bus.snapshot().queued[0]?.message.jobBatch?.receipts.length, 2);

  bus.withdrawJobReceipt(agent.id, "export", "export", work);
  const replayed = new Inbox<InboundMessage>(inboxPath).pending();
  assert.deepEqual(replayed.map(item => item.message.text), ["Verification failed"]);
  assert.deepEqual(bus.snapshot().queued.map(item => item.message.text), ["Verification failed"]);
  bus.withdrawJobReceipt(agent.id, "export", "verify", work);
  assert.deepEqual(bus.drain(agent.id, "export"), []);
  assert.deepEqual(new Inbox<InboundMessage>(inboxPath).pending(), []);
});

test("an early recovery turn withdraws a result from the default conversation before inbox replay", async () => {
  const { Inbox } = await import("../agents/inbox.ts");
  const root = tempDir("early-receipt-");
  const path = join(root, "inbox.jsonl");
  const registry = new AgentRegistry(root);
  const agent = registry.create({ name: "Tester" });
  const previous = new TestBus(registry, async () => {}, undefined, new Inbox<InboundMessage>(path));
  const receipts = [{ jobId: "export", note: "Export finished" }, { jobId: "verify", note: "Verification failed" }];
  previous.sendFromUser(agent.id, "Both steps ended", fixtureAdmission({ origin: "host:jobs", jobBatch: { receipts } }));
  previous.sendFromUser(agent.id, "Another request", fixtureAdmission());
  const restored: string[] = [];
  const bus = new TestBus(registry, async (_agent, messages) => { restored.push(...messages.map(m => m.text)); }, undefined, new Inbox<InboundMessage>(path));
  bus.withdrawJobReceipt(agent.id, "main", "export");
  assert.deepEqual(new Inbox<InboundMessage>(path).pending().map(row => row.message.text), ["Verification failed", "Another request"]);
  assert.equal(bus.recover(), 2);
  await bus.idle();
  assert.deepEqual(restored.sort(), ["Another request", "Verification failed"]);
  const again = new TestBus(registry, async () => assert.fail("an acknowledged batch ran again"), undefined, new Inbox<InboundMessage>(path));
  again.withdrawJobReceipt(agent.id, "main", "export");
  assert.equal(again.recover(), 0);
  await again.idle();
  assert.deepEqual(new Inbox(path).pending(), []);
});
