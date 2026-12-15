import { fixtureAdmission } from "../testing/admission.ts";
/**
 * A task that stops at a plan can still hand the plan in (INV-2399).
 *
 * At L1 and L2 the gate refuses every call that changes something. Reading the board, moving the task the turn is
 * doing and showing the person a card were refused with the rest, so the agent was told to hand back what it had
 * and had no way to do it. This walks an advice-only task: it keeps its plan as a file in the work folder
 * (INV-2407) and submits it on its own task. A routine file of its own and a shell command are still refused.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PolicyGate } from "./policy.ts";
import { runEpisode } from "./scenario.ts";
import { TaskStore } from "./tasks.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("at L2 the agent reads the board, keeps its plan as a file and submits it on its own task; a routine file, a shell command and a move of somebody else's task are still refused", async () => {
  const dir = tempDir("agentbox-hand-back-level-");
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
      if (step === 5) return { call: "write_file", input: { path: "/home/box/work/skills/nightly/SKILL.md", content: "---\nschedule: \"0 3 * * *\"\n---\n" } };
      if (step === 6) return { call: "bash", input: { command: "touch /home/box/work/made-by-shell" } };
      if (step === 4) return { call: "Tasks", input: { action: "submit", id: taskId, note: "Plan: warm the cache at start." } };
      return { say: "The plan is on the task." };
    },
    drive: async ({ bus, frontId }) => {
      otherId = tasks.create({ title: "Ship the release", requester: "chris" })!.id;
      const task = tasks.create({ title: "分析一下这份日志，给出改进建议", level: 2, requester: "chris", assigneeId: frontId })!;
      taskId = task.id;
      tasks.update(task.id, { status: "doing" }, frontId);
      bus.sendFromUser(frontId, task.title, fixtureAdmission({ taskBinding: { taskId: task.id, role: "executor" } }));
      await bus.wake(frontId);
      await bus.idle();
    },
  });
  try {
    assert.equal(tasks.get(taskId)?.level, 2);
    const refused = result.score.refusals.filter(line => /This task is at L2/.test(line));
    assert.equal(refused.length, 3, `the other task's move, the routine file and the shell command are refused for the level, nothing else: ${result.score.refusals.join(" | ")}`);
    assert.equal(tasks.get(taskId)?.status, "done", "its plan was submitted, which ends a person's request");
    assert.match(JSON.stringify(tasks.get(taskId)), /warm the cache at start/, "with its note");
    assert.doesNotMatch(JSON.stringify(tasks.get(otherId)), /not mine to move/);
    assert.equal(result.files.get("/home/box/work/plan.md"), "the plan\n", "its own notes are kept in the work folder (INV-2407)");
    assert.equal(result.files.has("/home/box/work/skills/nightly/SKILL.md"), false, "a routine of its own is not notes");
    assert.equal(result.files.has("/home/box/work/made-by-shell"), false);
  } finally {
    result.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("report writes and edits carry the authorized path only for restricted task levels", async () => {
  for (const level of [1, 2, 3] as const) {
    const tasks = new TaskStore(null);
    const path = "/home/box/work/report.md", seen: (string | undefined)[] = [];
    let step = 0;
    const episode = await runEpisode({
      team: [{ name: "Ada" }], says: [], tasks,
      script: () => ++step === 1 ? { call: "write_file", input: { path, content: "first" } }
        : step === 2 ? { call: "edit_file", input: { path, old: "first", new: "edited" } }
        : { say: "Report ready" },
      wrote: (target, _content, authorized) => { if (target === path) seen.push(authorized); },
      drive: async ({ bus, frontId }) => {
        const task = tasks.create({ title: "Prepare report", requester: "chris", assigneeId: frontId, level })!;
        tasks.update(task.id, { status: "doing" }, frontId);
        bus.sendFromUser(frontId, task.title, fixtureAdmission({ taskBinding: { taskId: task.id, role: "executor" } }));
        await bus.wake(frontId); await bus.idle();
      },
    });
    try {
      assert.deepEqual(seen, level < 3 ? [path, path] : [undefined, undefined]);
      assert.equal(episode.files.get(path), "edited");
    } finally { episode.cleanup(); }
  }
});
