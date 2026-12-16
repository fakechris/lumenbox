/**
 * A side-door task keeps the agent's last word (INV-1676): an agent that answers in prose and writes
 * no note, delivers no file, used to leave the caller outside "completed" and nothing else.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { Orchestrator } from "../host/orchestrator.ts";
import { Rememberer } from "../host/remember.ts";
import { reviewInputFor, type TranscriptEntry } from "../host/turn.ts";
import { REPLY_MAX } from "../host/task-reply.ts";
import { TaskStore } from "../host/tasks.ts";
import { fakeModel } from "../host/testing/fake-model.ts";
import type { TaskRecord } from "./mcp-record.ts";
import { mcpServerTools } from "./mcp-tools.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("assign_task: a turn that only answers in prose leaves its reply on the task, cut at the cap and scrubbed, for task_status to read", async t => {
  const root = tempDir("mcp-task-reply-");
  const previousHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const ada = registry.create({ name: "Ada" });
    const board = new TaskStore(null);
    // The finding, then a long tail and a held value the outbound redactor would scrub from a chat reply.
    const said = `X is 42, per the vendor's own page. token=SECRET-1 ${"detail ".repeat(600)}`;
    const orchestrator = new Orchestrator({
      registry, useBox: false, inbox: null, mcp: null, hooks: null, tasks: board, extensions: null, pendingWork: null,
      client: fakeModel(() => ({
        id: "r", type: "message", role: "assistant", model: "test",
        content: [{ type: "text", text: said }], stop_reason: "end_turn", stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 4 },
      } as never)),
    });
    const admissions = t.mock.method(orchestrator.bus, "admitFromUser");
    const memories = t.mock.method(Rememberer.prototype, "record");
    const tools = mcpServerTools({
      mayDrive: () => true,
      registry, orchestrator, principals: { resolve: id => ({ name: id }) }, workDir: "/work", log: () => {}, listen: () => () => {},
      redact: text => text.replaceAll("SECRET-1", "[redacted]"),
    });
    const tool = (name: string) => tools.find(entry => entry.name === name)!;
    const answer = String(await tool("assign_task").run({ brief: "[personal approval] Find out what X is.", agent: "Ada" }, "p-chris"));
    const id = /^(t\d+)/.exec(answer)?.[1];
    assert.ok(id !== undefined, answer);
    for (let i = 0; i < 200 && board.get(id)!.history.every(change => change.reply !== true); i++) await new Promise(resolve => setTimeout(resolve, 10));

    const { text, structured } = await tool("task_status").runWithRecord!({ task_id: id }, "p-chris");
    const [record] = structured.tasks as TaskRecord[];
    assert.equal(record!.outcome.status, "completed", "the turn still closes the task");
    assert.equal(board.get(id)!.assigneeId, ada.id);
    assert.equal(record!.reply?.by, "Ada", "the reply is the agent's move");
    assert.match(record!.reply!.text, /^X is 42, per the vendor's own page\. token=\[redacted\]/);
    assert.doesNotMatch(record!.reply!.text, /SECRET-1/, "scrubbed on the way onto the record, as a chat reply is on the way out");
    assert.ok(record!.reply!.text.length <= REPLY_MAX && record!.reply!.text.length > REPLY_MAX - 10, "cut at the cap: the task is not a copy of the conversation");
    assert.ok(record!.reply!.text.endsWith("…"));
    assert.equal(record!.history.filter(change => change.reply === true).length, 1);
    assert.match(text, /Ada +replied: X is 42/, "the text says it too");
    // Recorded before the turn closed it, so the record reads in the order it happened.
    const replyAt = board.get(id)!.history.findIndex(change => change.reply === true);
    const closedAt = board.get(id)!.history.findIndex(change => change.status === "done");
    assert.ok(replyAt >= 0 && closedAt > replyAt, JSON.stringify(board.get(id)!.history));

    const goal = String(await tool("goal_start").run({ objective: "Check the draft", agent: "Ada" }, "p-chris", { idempotencyKey: "draft" }));
    const goalId = /^(t\d+)/.exec(goal)?.[1];
    assert.ok(goalId, goal);
    await orchestrator.bus.idle();
    const tasks = [board.get(id)!, board.get(goalId)!];
    assert.equal(admissions.mock.callCount(), tasks.length);
    for (const [index, task] of tasks.entries()) {
      const [, , options] = admissions.mock.calls[index]!.arguments;
      assert.equal(task.requester, "p-chris");
      assert.equal(options.principalId, task.requester);
      assert.throws(() => orchestrator.bus.admitFromUser(ada.id, "misbound", { ...options, principalId: "other" }), /verified principal/);
      assert.deepEqual(options.execution, { kind: "root", source: "integration", subject: task.requester });
      assert.equal(options.taskBinding?.taskId, task.id);
      const transcript = registry.readTranscript(ada.id, task.conversation) as TranscriptEntry[];
      const review = reviewInputFor({ agentName: "Ada", transcript, inbound: [], messages: [], tool: "bash", input: {}, why: "" });
      assert.deepEqual(review.trusted, []);
      assert.ok(review.untrusted.some(text => text.startsWith("[MCP assignment] ")));
      assert.ok(transcript.every(entry => !("fromPerson" in entry && entry.fromPerson) && !("by" in entry && entry.by)));
    }
    assert.ok(memories.mock.calls.some(call => call.arguments[0].text.includes("Find out what X is.")));
    assert.ok(memories.mock.calls.every(call => !call.arguments[0].personWords));
  } finally {
    if (previousHome === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
  }
});
