import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { ExecutionNotice } from "./tool-outcome.ts";
import { TaskStore } from "./tasks.ts";
import { dispatchTool, type ToolContext } from "./tools.ts";
import { taskCommand } from "./offline-task.ts";

useTempDirCleanup();

test("offline is scoped to the commissioned task, survives reload and follows a fork (INV-3015)", async () => {
  const path = join(tempDir("offline-task-"), "tasks.jsonl");
  const board = new TaskStore(path);
  const task = board.create({ title: "任意任务", offline: true, requester: "web", assigneeId: "a" })!;
  const normal = board.create({ title: "分析网络数据", requester: "web", assigneeId: "a" })!;
  const tasks = new TaskStore(path);
  for (const role of ["executor", "child"] as const) {
    const context = { tasks, taskBinding: { taskId: task.id, role } } as ToolContext;
    for (const [tool, args] of [["connector_request", { method: "GET" }], ["WebFetch", {}], ["UseMcpTool", { name: "external" }], ["RunOnHost", {}],
      ["Tasks", { action: "take", id: normal.id }], ["bash", { command: "app", desktop: true }]] as const) {
      const result = await dispatchTool(tool, args, context);
      assert.equal(result.outcome, "refused", tool);
    }
    assert.notEqual(taskCommand("python3 job.py", context), "python3 job.py");
  }
  assert.equal(taskCommand("ls", { tasks, taskBinding: { taskId: normal.id, role: "executor" } }), "ls");
});

test("unrelated successes cannot make a blocked action look active (INV-3015)", () => {
  const facts = new ExecutionNotice();
  const extract = { command: "unzip data.zip" };
  facts.record("bash", extract, { text: "", isError: true, outcome: "refused" });
  facts.record("bash", { command: "pwd" }, { text: "ok" });
  assert.match(facts.suffix(true, false), /refused/);
  facts.record("bash", extract, { text: "ok" });
  assert.equal(facts.suffix(false, false), "");
  const update = { action: "update", id: "t1", due: "2099-01-01T10:30:00Z", note: "private note" };
  facts.record("Tasks", update, { text: "paused", isError: true });
  facts.record("Tasks", { ...update, id: "t2" }, { text: "ok" });
  assert.match(facts.suffix(false, true), /任务日期更新失败/);
  assert.doesNotMatch(facts.suffix(false, true), /private note|t1|2099/);
  facts.record("Tasks", { ...update, due: "2099-01-01T11:00:00Z" }, { text: "ok" });
  assert.equal(facts.suffix(false, true), "", "a corrected date for that same task clears the notice");
  facts.record("alerts__close", {}, { text: "", isError: true, approval: { id: "ap1" } });
  assert.match(facts.suffix(false, false), /awaiting approval/);
});
