/**
 * A task that stops at a plan can still hand the plan in (INV-2399).
 *
 * At L1 and L2 the gate refuses every call that changes something. Reading the board, moving the task the turn is
 * doing and showing the person a card were refused with the rest, so the agent was told to hand back what it had
 * and had no way to do it. This walks an advice-only task: it submits its plan on its own task, then
 * tries a write. The task ends with the note on it, and the write is still refused.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PolicyGate } from "./policy.ts";
import { runEpisode } from "./scenario.ts";
import { TaskStore } from "./tasks.ts";

test("at L2 the agent reads the board and submits its plan on its own task; a write, and a move of somebody else's task, are still refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentbox-hand-back-level-"));
  const policy = new PolicyGate({ path: join(dir, "policy.jsonl"), limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [], tierGate: "off" } });
  const tasks = new TaskStore(join(dir, "tasks.jsonl"));
  let taskId = "", otherId = "";
  let step = 0;
  const result = await runEpisode({
    team: [{ name: "Ada" }],
    says: [],
    policy, tasks,
    script: () => {
      step += 1;
      if (step === 1) return { call: "Tasks", input: { action: "read", id: taskId } };
      if (step === 2) return { call: "Tasks", input: { action: "update", id: otherId, note: "not mine to move" } };
      if (step === 3) return { call: "write_file", input: { path: "/home/box/work/plan.md", content: "the plan\n" } };
      if (step === 4) return { call: "Tasks", input: { action: "submit", id: taskId, note: "Plan: warm the cache at start." } };
      return { say: "The plan is on the task." };
    },
    drive: async ({ bus, frontId }) => {
      otherId = tasks.create({ title: "Ship the release", requester: "chris" })!.id;
      const task = tasks.create({ title: "分析一下这份日志，给出改进建议", requester: "chris", assigneeId: frontId })!;
      taskId = task.id;
      tasks.update(task.id, { status: "doing" }, frontId);
      bus.sendFromUser(frontId, task.title, { taskBinding: { taskId: task.id, role: "executor" } });
      await bus.wake(frontId);
      await bus.idle();
    },
  });
  try {
    assert.equal(tasks.get(taskId)?.level, 2);
    const refused = result.score.refusals.filter(line => /This task is at L2/.test(line));
    assert.equal(refused.length, 2, `the other task's move and the write are refused for the level, nothing else: ${result.score.refusals.join(" | ")}`);
    assert.equal(tasks.get(taskId)?.status, "done", "its plan was submitted, which ends a person's request");
    assert.match(JSON.stringify(tasks.get(taskId)), /warm the cache at start/, "with its note");
    assert.doesNotMatch(JSON.stringify(tasks.get(otherId)), /not mine to move/);
    assert.equal(result.files.has("/home/box/work/plan.md"), false);
  } finally {
    result.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});
