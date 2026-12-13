import assert from "node:assert/strict";
import { test } from "node:test";
import { beginComparison, checksFor } from "./artifact-check.ts";
import { TaskStore } from "./tasks.ts";
import type { ToolContext } from "./tools.ts";
import { writeZip } from "./template-zip.ts";
import { requestControls } from "./request-controls.ts";

test("only explicit initial directives narrow admission, never text or quoted material", () => {
  assert.deepEqual(requestControls("Explain this:\n[offline]").fields, {});
  assert.deepEqual(requestControls("> [advice-only]\nanswer").fields, {});
  const fields = requestControls("[advice-only]\r\n[sign-off]\r\nExplain").fields;
  assert.equal(fields.level, 2);
  assert.equal(fields.signOff, true);
  const task = new TaskStore(null).create({ title: "prior", requester: "web", level: 1, offline: true })!;
  const next = requestControls("[advice-only]\nNew input", task);
  assert.equal(({ ...task, ...next.fields }).level, 1);
  assert.equal(next.fields.offline, true);
});

test("a ZIP entry comparison binds bytes, inputs and successful exit to the same invocation", async () => {
  const tasks = new TaskStore(null);
  const task = tasks.create({ title: "check", requester: "web", assigneeId: "agent" })!;
  const path = "/home/box/work/report.zip", source = "/home/box/work/data";
  const files = new Map([[path, writeZip(new Map([["data.txt", Buffer.from("42\n")]]), "out")], [source, Buffer.from("21 21")]]);
  const context = { tasks, agent: { id: "agent" }, taskBinding: { taskId: task.id }, turnId: "turn", toolUseId: "call",
    box: { downloadFile: async (file: string) => {
      const bytes = files.get(file)!;
      return { size: bytes.length, base64: bytes.toString("base64") };
    } } } as unknown as ToolContext;
  const start = () => beginComparison([path + "#out/data.txt", source], context, "python3 independent.py");
  const ok = { stdout: "42\n", stderr: "", timed_out: false, exit_code: 0 };
  const compare = await start();
  assert.ok(typeof compare === "function");
  await compare(ok);
  const first = tasks.get(task.id)!.comparisons![0]!;
  assert.equal(first.status, "equal");
  assert.equal(first.entry, "out/data.txt");
  assert.equal(first.sources[0]?.path, source);
  const failed = await start();
  assert.ok(typeof failed === "function");
  await failed({ ...ok, exit_code: 1 });
  assert.equal(checksFor(tasks.get(task.id)!, path, first.artifact.sha256)[0]?.status, "failed");
  const changing = await start();
  assert.ok(typeof changing === "function");
  files.set(source, Buffer.from("21 20"));
  await changing(ok);
  assert.equal(tasks.get(task.id)!.comparisons!.at(-1)?.status, "changed");
  assert.deepEqual(checksFor(tasks.get(task.id)!, path, "new version"), []);
  assert.equal(typeof await beginComparison([path, "/etc/passwd"], context, "check"), "string");
});
