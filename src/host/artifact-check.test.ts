import { createHash } from "node:crypto";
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

test("two commands compare selected values across formats, with distinct calls and stable inputs", async () => {
  const tasks = new TaskStore(null);
  const task = tasks.create({ title: "check", requester: "web", assigneeId: "agent" })!;
  const output = "/home/box/work/report.html", source = "/home/box/work/rows.csv";
  const files = new Map([[output, "<p>total 42</p>"], [source, "21,21"]]);
  let call = 0;
  const run = async (mode: string, command: string, stdout: string) => {
    const context = { tasks, agent: { id: "agent" }, taskBinding: { taskId: task.id }, turnId: "t", toolUseId: String(++call),
      box: { downloadFile: async (file: string) => {
        const bytes = Buffer.from(files.get(file)!);
        return { size: bytes.length, base64: bytes.toString("base64") };
      } } } as unknown as ToolContext;
    const finish = await beginComparison([mode, output, source], context, command);
    assert.ok(typeof finish === "function");
    await finish({ stdout, stderr: "", timed_out: false, exit_code: 0 });
    return tasks.get(task.id)!.comparisons!.at(-1)!;
  };
  const reference = () => run("reference", "compute", "42");
  const extract = (value = "42") => run("extract", "read", value);
  assert.equal((await extract()).status, "changed");
  assert.equal((await reference()).status, "pending");
  assert.equal((await run("extract", "compute", "42")).status, "changed");
  await reference();
  files.set(source, "20,22");
  assert.equal((await extract()).status, "changed");
  await reference();
  assert.equal((await extract("43")).status, "different");
  const ref = await reference();
  const match = await extract();
  assert.equal(match.status, "equal");
  assert.equal(match.reference?.call, ref.call);
  assert.equal(match.expectedDigest, ref.stdoutDigest);
  assert.equal((await run("reference", "compute", "  ")).status, "failed");
  assert.equal((await extract()).status, "changed");
});

test("a renewed request cannot inherit comparisons even for identical files or accept a late reference", async () => {
  const tasks = new TaskStore(null);
  const fields = requestControls("[independent-check]\nCheck").fields;
  const task = tasks.create({ ...fields, title: "Check", requester: "web", assigneeId: "agent" })!;
  const path = "/home/box/work/file";
  const context = { tasks, agent: { id: "agent" }, taskBinding: { taskId: task.id }, turnId: "t", toolUseId: "a",
    box: { downloadFile: async () => ({ size: 2, base64: Buffer.from("42").toString("base64") }) } } as unknown as ToolContext;
  const start = () => beginComparison([path, "/home/box/work/data"], context, "compute");
  const result = { stdout: "42", stderr: "", exit_code: 0, timed_out: false };
  const first = await start();
  assert.ok(typeof first === "function");
  await first(result);
  const late = await start();
  assert.ok(typeof late === "function");
  const before = tasks.get(task.id)!;
  const row = before.comparisons![0]!;
  const renewed = { ...before, brief: { ...before.brief!, requests: ["new"] } };
  assert.equal(checksFor(renewed, path, row.artifact.sha256).length, 0);
  const original = tasks.get.bind(tasks);
  tasks.get = id => id === task.id ? renewed : original(id);
  assert.match(await late(result), /No comparison recorded/);
  assert.equal(original(task.id)?.comparisons?.length, 1);
});

test("a live review or handoff can gain evidence without changing status, closed tasks cannot", async () => {
  for (const status of ["review", "blocked", "done", "dropped"] as const) {
    const tasks = new TaskStore(null);
    const task = tasks.create({ title: "check", requester: "web", assigneeId: "agent" })!;
    const context = { tasks, agent: { id: "agent" }, taskBinding: { taskId: task.id }, turnId: "t", toolUseId: "a",
      box: { downloadFile: async () => ({ size: 2, base64: Buffer.from("42").toString("base64") }) } } as unknown as ToolContext;
    const finish = await beginComparison(["/home/box/work/file", "/home/box/work/data"], context, "compute");
    assert.ok(typeof finish === "function");
    const get = tasks.get.bind(tasks);
    tasks.get = id => ({ ...get(id)!, status });
    await finish({ stdout: "42", stderr: "", exit_code: 0, timed_out: false });
    const live = status === "review" || status === "blocked";
    assert.equal(get(task.id)?.comparisons?.length ?? 0, live ? 1 : 0);
    if (live) assert.equal(get(task.id)?.status, status);
  }
});

test("comparison feedback locates a bad argument and the first differing byte without quoting data", async () => {
  const tasks = new TaskStore(null);
  const task = tasks.create({ title: "check", requester: "web", assigneeId: "agent" })!;
  const path = "/home/box/work/output", source = "/home/box/work/source";
  const text = "甲\nprivate-value\n";
  tasks.relocate([], [{ ...task, ...requestControls("[independent-check]\nCheck").fields, deliverables: [{
    path, id: "d1", by: "agent", name: "output", note: "result", at: task.createdAt,
    size: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex"),
  }] }]);
  const context = { tasks, agent: { id: "agent" }, taskBinding: { taskId: task.id }, turnId: "turn", toolUseId: "call",
    box: { downloadFile: async (file: string) => {
      if (file !== path && file !== source) throw new Error("private-error");
      return { size: Buffer.byteLength(text), base64: Buffer.from(text).toString("base64") };
    } } } as unknown as ToolContext;
  const start = (target = path, input = source) => beginComparison([target, input], context, "recompute");
  assert.match(String(await start("/tmp/scratch")), /output.*\/home\/box\/work/);
  const missing = String(await start(path, source + "2"));
  assert.match(missing, /input 1.*read/i);
  assert.doesNotMatch(missing, /private/);
  assert.match(String(await start(path, path)), /distinct/);
  assert.equal(tasks.get(task.id)!.comparisons, undefined);
  const compare = await start();
  assert.ok(typeof compare === "function");
  const result = { stdout: "甲\nother\n", stderr: "", timed_out: false, exit_code: 0 };
  const difference = await compare(result);
  assert.match(difference, /byte offset 4/);
  assert.doesNotMatch(difference, /private|other/);
  assert.equal(tasks.deliveryCommand(task.id, "submit", "agent")!.outcome, "refused");
  context.toolUseId = "retry";
  const retry = await start();
  assert.ok(typeof retry === "function");
  assert.match(await retry({ ...result, stdout: text }), /Comparison: equal/);
  assert.equal(tasks.deliveryCommand(task.id, "submit", "agent")!.outcome, "applied");
});
