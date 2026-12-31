import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { AgentBus, type InboundMessage } from "../agents/bus.ts";
import { Inbox } from "../agents/inbox.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { WorkAttention } from "../agents/work-attention.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { ForkEvents } from "./fork-events.ts";
import { spentReports, withReports } from "./fork-report.ts";
import { PendingWork } from "./pending-work.ts";
import { crashAfterReceipt } from "./testing/report-replay.ts";
import { requestOutcome } from "./request-settlement.ts";
import { TaskStore } from "./tasks.ts";
import { outcomeOfEnd } from "./turn-end.ts";

useTempDirCleanup();

test("SIGKILL after a receipt: replay preserves approval, but a newer version can still use the old wake", async () => {
  const root = tempDir("fork-receipt-"), agents = join(root, "agents");
  const owner = new AgentRegistry(agents).create({ name: "Ada" }).id;
  const reminder = crashAfterReceipt(root, owner);
  const work = reminder.work!, id = reminder.forkReceipt!;
  const calls: string[][] = [];
  const recover = async () => {
    const registry = new AgentRegistry(agents);
    const tasks = new TaskStore(join(root, "tasks.jsonl"));
    const focus = new WorkAttention(undefined, (a, c) => registry.contextVersion(a, c), tasks.workRoots);
    const inbox = new Inbox<InboundMessage>(join(root, "inbox.jsonl"));
    const pendingWork = new PendingWork(join(root, "pending-work.jsonl"));
    pendingWork.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    const host = { registry, pendingWork };
    const bus = new AgentBus(registry, async (_, messages, signal, thread, accept) => {
      const opened = withReports(host, owner, thread, work, messages);
      calls.push(opened.map(m => m.text));
      registry.appendTranscript(owner, { role: "user", forkReceipts: opened.map(m => ({ id: m.forkReceipt, message: m.id })) });
      accept();
      const result = requestOutcome({ work, how: "done", now: Date.now(), confirmation: true, owed: false, unfinished: false, requested: false }, () => tasks.get(work.taskId!));
      focus.settle(work, result.status, result.reason, result.wait);
      return outcomeOfEnd({ how: "done" }, signal);
    }, () => {}, inbox, true, undefined, focus);
    bus.spentReports = spentReports(host);
    bus.recover();
    await bus.idle();
    assert.equal(new Inbox(join(root, "inbox.jsonl")).pending().length, 0);
    return { focus, inbox, forks: pendingWork.forks };
  };
  const first = await recover();
  assert.equal(first.focus.byId(work.id)?.wait, "confirmation");
  assert.deepEqual(calls, []);
  first.forks.handed(id, "revision", "Updated figures", work.id);
  first.inbox.admit(owner, reminder);
  assert.equal((await recover()).focus.byId(work.id)?.wait, "confirmation");
  assert.deepEqual(calls, [["Updated figures"]]);
  await recover();
  assert.equal(calls.length, 1);
});
