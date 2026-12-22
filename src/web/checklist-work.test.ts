/** A checklist line keeps the work it was written about, by the record of what waited on a person at that moment (INV-2565). */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Task } from "../host/tasks.ts";
import { checklistWork } from "./checklist-work.ts";
import { toDisplayEntries } from "./transcript.ts";

const at = (minute: number) => `2026-12-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
type Line = Task["history"][number];
const task = (id: string, title: string, status: Task["status"], history: Line[], over: Partial<Task> = {}): Task =>
  ({ id, title, status, history, requester: "web:ada", assigneeId: "bot", conversation: "main", createdAt: at(0), updatedAt: at(0), ...over }) as Task;
const move = (minute: number, status: Task["status"], note?: string, by = "bot"): Line => ({ at: at(minute), by, status, ...(note !== undefined ? { note } : {}) }) as Line;

const said = "你需要处理两件事：\n- [ ] 写一份发布说明\n- [ ] 登录供应商后台";
const lines = (tasks: Task[], text = said, minute = 5) => {
  const entries = checklistWork(toDisplayEntries([{ role: "user", text: "还有什么要我处理？", fromPerson: true, at: at(4) }, { role: "assistant", text, at: at(minute) }], []), tasks, "bot", "main");
  const reply = entries.find(entry => entry.kind === "text" && entry.role === "assistant");
  assert.ok(reply?.kind === "text");
  return (reply.decisions ?? []).map(line => [line.task, line.addressed, line.done === true]);
};
const notes = (...more: Line[]) => task("t1", "写一份发布说明，先给我看", more.at(-1)?.status ?? "review", [move(2, "review", "Ready"), ...more]);
const login = (...more: Line[]) => task("t2", "十月对账推进一下", more.at(-1)?.status ?? "blocked", [move(1, "doing"), move(3, "blocked", "Please do: 登录供应商后台，下载十月发票\nWhy you: 验证码发到你手机上"), ...more]);

test("a line matched by what was asked keeps its work when that work is done under another title", () => {
  assert.deepEqual(lines([notes(), login()]), [["t1", false, false], ["t2", false, false]], "both wait");
  const accepted = move(6, "done", undefined, "web:ada");
  assert.deepEqual(lines([notes(accepted), login()]), [["t1", false, true], ["t2", false, false]], "one done: one struck");
  assert.deepEqual(lines([notes(accepted), login(move(7, "doing"), move(8, "done"))]), [["t1", false, true], ["t2", false, true]], "all done");
});

test("what is done later, asked later or renamed does not change which work a line is about", () => {
  const renamed = { ...login(move(7, "doing"), move(8, "done")), title: "十月对账（已完成）" };
  const later = task("t3", "登录供应商后台", "blocked", [move(9, "blocked", "Please do: 登录供应商后台")]);
  assert.deepEqual(lines([notes(), renamed, later]), [["t1", false, false], ["t2", false, true]]);
});

test("work that asked, was answered and then handed over a result keeps the line it asked under, though its newest wait is the result's", () => {
  const handed = login(move(7, "doing"), move(8, "review", "October is reconciled"));
  assert.deepEqual(lines([notes(), handed])[1], ["t2", false, false], "handed over, not accepted yet");
  assert.deepEqual(lines([notes(), login(move(7, "doing"), move(8, "review", "October is reconciled"), move(9, "done", undefined, "web:ada"))])[1], ["t2", false, true]);
});

test("two that fit, another agent's, another conversation's, or work that was not waiting then: the line is as the agent wrote it", () => {
  const twin = task("t9", "登录供应商后台", "blocked", [move(3, "blocked", "Please do: 登录供应商后台")]);
  assert.deepEqual(lines([login(move(6, "done")), twin])[1], [undefined, false, false]);
  assert.deepEqual(lines([{ ...login(move(6, "done")), assigneeId: "other" }])[1], [undefined, false, false]);
  assert.deepEqual(lines([{ ...login(move(6, "done")), conversation: "c-2" }])[1], [undefined, false, false]);
  assert.deepEqual(lines([login(move(4, "done"))])[1], [undefined, false, false], "done before the message was written");
  assert.deepEqual(lines([login()], "- [x] 登录供应商后台"), [["t2", true, false]], "the agent's own mark stays its own");
});
