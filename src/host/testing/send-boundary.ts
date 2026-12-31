/** A separate file stands in for a remote recipient. The recovery owner never reads it. */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { Deliveries } from "../deliveries.ts";
import { DeliveryRecovery } from "../delivery-recovery.ts";
import { Outbox } from "../outbox.ts";
import { TaskStore } from "../tasks.ts";

export function sendBoundary(root: string, cut?: "before" | "after") {
  const tasks = new TaskStore(join(root, "tasks.jsonl"));
  const deliveries = new Deliveries(join(root, "deliveries.jsonl"));
  const open = (id: string) => {
    const task = tasks.create({ title: "Deliver " + id, requester: "person", assigneeId: "agent", sourceMessageId: id,
      workRoot: { state: { id, owner: "agent", conversation: "main", generation: 1, epoch: 0, status: "answered", messages: [id], peers: [], awaiting: [] } } })!;
    deliveries.open({ id, recoveryVersion: 1, messageId: id, kind: "request", agentId: "agent", conversation: "main",
      chatKey: "feishu:room", at: new Date().toISOString(), taskId: task.id, before: 0 });
  };
  const recovery = new DeliveryRecovery({
    deliveries, outbox: new Outbox(join(root, "outbox.jsonl")), decisionsPath: join(root, "decisions.jsonl"),
    task: id => tasks.get(id), reply: row => "reply " + row.id, isWorking: () => false,
    send: async row => {
      if (cut === "before") process.kill(process.pid, "SIGKILL");
      appendFileSync(join(root, "recipient"), row.id + "\n");
      if (cut === "after") process.kill(process.pid, "SIGKILL");
    },
  });
  return { open, recovery };
}
