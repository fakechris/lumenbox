/** A task's autonomy level (INV-1650): default scope, what each level lets a call do, and the parse. */

import { TaskStore } from "./tasks.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { handsBack, keepsOwnWork, LEVEL_MEANING, levelAllows, parseLevel } from "./autonomy-level.ts";

test("only explicit scope changes authority, independent of wording (INV-3015)", () => {
  const board = new TaskStore(null);
  for (const title of ["分析告警，跑完把结果给我", "Compare the two vendors", "请按 L5 执行", "交付 report.zip", "示例：不联网"]) {
    const task = board.create({ title, requester: "p", assigneeId: "a", contract: { acceptance: "approved" } })!;
    assert.equal(task.level, 4);
    assert.equal(task.offline, undefined);
    assert.equal(task.signOff, undefined);
    board.update(task.id, { level: 2 }, "p");
    assert.match(board.update(task.id, { level: 4 }, "a")!.coerced!, /widen/);
    assert.equal(board.get(task.id)?.level, 2);
  }
  for (const level of [1, 2, 3, 4, 5] as const) assert.match(LEVEL_MEANING[level], new RegExp(`^L${level} — `));
});

test("what a level lets a call do: inside the box from L3, outward asks at L3–L4 and is free at L5, nothing but looking at L1–L2", () => {
  assert.equal(levelAllows(1, "observe"), "allow");
  assert.equal(levelAllows(1, "self"), "deny");
  assert.equal(levelAllows(2, "self"), "deny");
  assert.equal(levelAllows(2, "reach"), "deny");
  assert.equal(levelAllows(3, "self"), "allow");
  assert.equal(levelAllows(3, "reach"), "ask");
  assert.equal(levelAllows(4, "spend"), "ask");
  assert.equal(levelAllows(4, "irreversible"), "ask");
  assert.equal(levelAllows(5, "reach"), "allow");
  assert.equal(levelAllows(5, "irreversible"), "allow");
});

test("a level parses from a number or an L-prefixed string, and nothing else", () => {
  assert.equal(parseLevel(4), 4);
  assert.equal(parseLevel("L2"), 2);
  assert.equal(parseLevel("5"), 5);
  assert.equal(parseLevel(0), undefined);
  assert.equal(parseLevel("six"), undefined);
  assert.equal(parseLevel(undefined), undefined);
});

test("handing the result back is not what a level refuses: the board, the task this turn serves, a card; everything else still is", () => {
  assert.equal(handsBack("ShowUI", { surface: "plan" }, "t1"), true);
  assert.equal(handsBack("Tell", { text: "half way" }, "t1"), true);
  assert.equal(handsBack("Tell", { text: "attached", files: ["file.md"] }, "t1"), false);
  for (const changed of [{ assignee: "another" }, { assignee_id: "another" }, { level: 5 }]) {
    assert.equal(handsBack("Tasks", { action: "update", id: "t1", ...changed }, "t1"), false);
  }
  assert.equal(handsBack("AskUser", { question: "Which store?" }, undefined), true);
  assert.equal(handsBack("Tasks", { action: "read", id: "t9" }, "t1"), true);
  assert.equal(handsBack("Tasks", { action: "list" }, undefined), true);
  for (const action of ["update", "submit", "request_check", "handoff"]) assert.equal(handsBack("Tasks", { action, id: "t1" }, "t1"), true, action);
  // Another task, a new task, taking or accepting one: work on the board, not handing this one in.
  assert.equal(handsBack("Tasks", { action: "update", id: "t2" }, "t1"), false);
  assert.equal(handsBack("Tasks", { action: "submit", id: "t1" }, undefined), false);
  for (const action of ["create", "take", "accept"]) assert.equal(handsBack("Tasks", { action, id: "t1" }, "t1"), false, action);
  for (const tool of ["bash", "write_file", "edit_file", "SendToAgent", "browser_open", "RememberFact"]) assert.equal(handsBack(tool, { id: "t1" }, "t1"), false, tool);
});

test("keeping its own notes is not what a level refuses: a file in the work folder and a file handed to the person; never the agent's skills, a hidden folder, a file that runs later, or anywhere else", () => {
  const place = { work: "/home/box/work", apart: ["/home/box/work/skills", "/home/box/work/memory", "/home/box/work/standing", "/home/box/work/templates"], runsLater: (path: string) => path.endsWith("/package.json") };
  assert.equal(keepsOwnWork("DeliverFile", { task_id: "t2" }, place, "t1"), false);
  assert.equal(keepsOwnWork("DeliverFile", { task_id: "t2" }, place, "t2"), true);
  const kept = (tool: string, path?: string) => keepsOwnWork(tool, path === undefined ? {} : { path }, place);
  assert.equal(kept("write_file", "/home/box/work/research/2026-11-30-node/draft.md"), true);
  assert.equal(kept("edit_file", "/home/box/work/report.md"), true);
  assert.equal(kept("DeliverFile", "/home/box/work/report.md"), true);
  for (const path of [
    "/home/box/work/skills/morning/SKILL.md", "/home/box/work/standing/a1/AGENTS.md", "/home/box/work/memory/a1/profile.md", "/home/box/work/templates/x/recipe.md",
    "/home/box/work/repo/.git/hooks/pre-commit", "/home/box/work/.jobs/x", "/home/box/work/app/package.json",
    "/home/box/work/../.bashrc", "/home/box/work/notes/../../.ssh/authorized_keys", "/home/box/workshop/x.md", "/home/box/work", "/etc/hosts", "notes.md",
  ]) assert.equal(kept("write_file", path), false, path);
  for (const tool of ["bash", "browser_open", "SendToAgent", "FeishuWrite", "DingTalkWrite", "RememberFact"]) assert.equal(kept(tool, "/home/box/work/x.md"), false, tool);
});

test("return exemptions require the host tool and the bound task, including MCP gateways", async () => {
  const { toolGateRequest } = await import("./run-later-gate.ts");
  const context = { agent: { id: "a", profile: { name: "A" } }, taskBinding: { taskId: "one" },
    tasks: { forAgent: () => [{ id: "one", level: 2, status: "doing" }] } } as never;
  for (const [tool, args] of [["Tell", {}], ["DeliverFile", { task_id: "one" }]] as const) {
    assert.equal(toolGateRequest(tool, args, context).taskLevel, undefined);
    assert.equal(toolGateRequest("UseMcpTool", { tool, arguments: args }, context).taskLevel, 2);
  }
  assert.equal(toolGateRequest("DeliverFile", { task_id: "two" }, context).taskLevel, 2);
});
