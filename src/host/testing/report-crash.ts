/** Leave a consumed reminder in the inbox on disk, for both the restart sweep and the browser walk. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { AgentBus, type InboundMessage } from "../../agents/bus.ts";
import { Inbox } from "../../agents/inbox.ts";
import { AgentRegistry } from "../../agents/registry.ts";
import { WorkAttention } from "../../agents/work-attention.ts";
import { ForkEvents } from "../fork-events.ts";
import { TaskStore } from "../tasks.ts";

const [root, owner, cut] = process.argv.slice(2);
if (!root || !owner || root !== process.env.AGENTBOX_HOME) throw Error("Expected a disposable home and its agent");
const registry = new AgentRegistry(join(root, "agents"));
const tasks = new TaskStore(join(root, "tasks.jsonl"));
const focus = new WorkAttention(undefined, (agent, thread) => registry.contextVersion(agent, thread), tasks.workRoots);
const inbox = new Inbox<InboundMessage>(join(root, "inbox.jsonl"));
const bus = new AgentBus(registry, async () => assert.fail("the child must die before dispatch"), () => {}, inbox, true, undefined, focus);
bus.holdUntil = new Promise<void>(() => {});
const now = new Date(), at = now.toISOString();
const prepared = tasks.workRoots.prepare(owner, { id: "check-report", fromId: "user", fromName: "Chris", admissionKind: "person",
  principalId: "web:chris", personId: "chris", text: "Verify the report", receivedAt: at, priority: false }, focus);
assert.ok("message" in prepared);
const work = focus.begin(owner, "main", [prepared.message])!;
const forks = new ForkEvents(join(root, "fork-events.jsonl"));
const id = "pw-walk-report", child = "fork/walk-report", message = "walk-receipt", text = "Internal report reminder";
forks.spawned({ id, agentId: owner, parent: "main", child, title: "Verify report figures", brief: "Count the items in the original report." }, now);
forks.reported(id, "done", undefined, now);
registry.appendTranscript(owner, { role: "assistant", text: "All 120 items were counted.", at }, child);
assert.ok(forks.handed(id, message, text, work.id, now));
bus.deliverSystem(owner, text, "main", work, undefined, undefined, undefined, { id: message, forkReceipt: id });
assert.equal(inbox.pending().length, 1);
if (cut === "before-reply") {
  const { Orchestrator } = await import("../orchestrator.ts");
  const { fakeModel } = await import("./fake-model.ts");
  focus.settle(work, "waiting", "Waiting for the report", "dependency");
  const host = new Orchestrator({
    registry, tasks, useBox: false, mcp: null, hooks: null, extensions: null,
    client: fakeModel(({ params }) => {
      assert.match(JSON.stringify(params.messages), /Internal report reminder/);
      process.kill(process.pid, "SIGKILL");
      throw Error("SIGKILL failed");
    }),
  });
  host.bus.recover();
  await host.bus.idle();
  throw Error("No model call after reporting");
}
focus.hold(work, "process-local-watcher");
registry.appendTranscript(owner, { role: "user", text: "[agent] Notices:\n" + text, forkReceipts: [{ id, message }], at });
focus.settle(work, "waiting", "Confirm publication", "confirmation");
process.kill(process.pid, "SIGKILL");
