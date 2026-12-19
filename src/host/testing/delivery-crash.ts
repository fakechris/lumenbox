/**
 * A host child that delivers a task and is killed before the delivery ends it (INV-3284): after the submission while its
 * turn still runs (`after-submit`), or after the turn's end is on the ledger but before that end is told to the settle
 * rule (`end-before-settle`), or after a person's withdrawal is saved and before the request it stops is cancelled
 * (`withdrawn-before-cancel`). Only test code terminates the process, never the runtime.
 */
import { join } from "node:path";
import { AgentRegistry } from "../../agents/registry.ts";
import { Inbox } from "../../agents/inbox.ts";
import type { InboundMessage } from "../../agents/bus.ts";
import { fixturePrompt } from "../../testing/admission.ts";
import { Orchestrator } from "../orchestrator.ts";
import { TurnLedger } from "../resume.ts";
import { TaskStore } from "../tasks.ts";
import { fakeModel } from "./fake-model.ts";

const [root, point] = process.argv.slice(2);
if (root === undefined || (point !== "after-submit" && point !== "end-before-settle" && point !== "withdrawn-before-cancel")) throw new Error("root and failpoint required");
process.env.AGENTBOX_HOME = root;
const crash = (): never => { process.kill(process.pid, "SIGKILL"); throw new Error("SIGKILL failed"); };
const registry = new AgentRegistry(join(root, "agents"));
const agent = registry.list()[0] ?? registry.create({ name: "Ada", boxId: registry.box.id });
const tasks = new TaskStore(join(root, "tasks.jsonl"));
// Heard before the host's own listeners: the withdrawal is on disk, and the request it should cancel is not yet.
if (point === "withdrawn-before-cancel") tasks.onChange(task => { if (task.mandate?.withdrawn) crash(); });
const turns = new TurnLedger(join(root, "turns.jsonl"));
let calls = 0;
const reply = (content: unknown[], stop: string) => ({ id: `m${calls}`, type: "message", role: "assistant", model: "test", content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 2 } } as never);
const orch = new Orchestrator({
  registry, useBox: false, inbox: new Inbox<InboundMessage>(join(root, "inbox.jsonl")), turns,
  mcp: null, hooks: null, tasks, extensions: null, pendingWork: null,
  client: fakeModel(() => {
    const step = calls++;
    if (step === 0) return reply([{ type: "tool_use", id: "submit-1", name: "Tasks", input: { action: "submit", id: "t1", note: "Written." } }], "tool_use");
    if (point === "after-submit") return crash();
    if (point === "withdrawn-before-cancel") { tasks.withdraw("t1", "alice", "not needed any more"); throw new Error("the withdrawal did not stop the process"); }
    return reply([{ type: "text", text: "The report is written." }], "end_turn");
  }),
});
// The turn's end is written to the ledger, and the process dies before the settle rule hears of it.
if (point === "end-before-settle") turns.onEnd = () => crash();
tasks.create({ title: "Write the report", requester: "alice", conversation: "main", assigneeId: agent.id });
tasks.update("t1", { status: "doing" }, agent.id);
await orch.prompt(agent.id, "Please write the report.", { userId: "alice" }, fixturePrompt({ userId: "alice" }, { messageId: "report-request", taskBinding: { taskId: "t1", role: "executor" } }));
await orch.settle();
throw new Error("failpoint not reached");
