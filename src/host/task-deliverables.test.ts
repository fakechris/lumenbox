import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import type { BoxClient } from "../box/client.ts";
import { deliverableRoute } from "../web/deliverable-routes.ts";
import { attentionFor } from "./attention.ts";
import { deliverFileTool } from "./deliver-file-tool.ts";
import { inlineTypeOf, deliverablesDir } from "./task-deliverables.ts";
import { DOCKER_WORK } from "./box-paths.ts";
import { deliveredFiles } from "./delivered-files.ts";
import { TaskStore } from "./tasks.ts";
import type { ToolContext } from "./tools.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const AGENT = "a-ada";

/** A box of files in a Map, enough for DeliverFile: read a file, take an upload, make a directory. */
function box(files: Map<string, Buffer>): BoxClient {
  return {
    downloadFile: async (path: string) => {
      const bytes = files.get(path);
      if (bytes === undefined) throw new Error(`${path} does not exist`);
      return { path, size: bytes.length, media_type: "application/octet-stream", base64: bytes.toString("base64") };
    },
    uploadFile: async (path: string, base64: string) => { files.set(path, Buffer.from(base64, "base64")); return { path, bytes: 0 }; },
    exec: async () => ({ exit_code: 0, stdout: "", stderr: "" }),
  } as unknown as BoxClient;
}

function setup(conversation = "main") {
  const tasks = new TaskStore(join(tempDir("agentbox-deliver-"), "tasks.jsonl"));
  const task = tasks.create({ title: "Quarterly report", requester: "p-chris", assigneeId: AGENT, conversation })!;
  tasks.update(task.id, { status: "doing" }, AGENT);
  const files = new Map<string, Buffer>();
  const context = { agent: { id: AGENT }, tasks, taskBinding:{taskId:task.id,role:"executor"}, box: box(files), conversation, turnId: "turn-1" } as unknown as ToolContext;
  return { tasks, task, files, context };
}

/** The download route, served for real, so the test reads what a browser would get. */
async function download(tasks: TaskStore, taskId: string, id: string, more = ""): Promise<{ status: number; bytes: Buffer; disposition: string | null; type: string | null }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!deliverableRoute(`${req.method} ${url.pathname}`, url, res, { tasks, mayReadTask: () => true, mayReadAgent: () => true, send: (r, status, body) => { r.writeHead(status); r.end(JSON.stringify(body)); } })) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/api/tasks/deliverable?task=${taskId}&id=${id}${more}`);
    return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), disposition: response.headers.get("content-disposition"), type: response.headers.get("content-type") };
  } finally { server.close(); }
}

test("DeliverFile keeps a snapshot and a record; the box changing afterwards does not change what downloads", async () => {
  const { tasks, task, files, context } = setup();
  const original = Buffer.from("# Q3\n\nRevenue grew 12%.\n");
  files.set("/home/box/work/report.md", original);
  const result = await deliverFileTool(context, { path: "/home/box/work/report.md", note: "The Q3 report" });
  assert.equal(result.isError, undefined, result.text);
  assert.match(result.text, /report\.md .* is d1 on t1/);

  const recorded = tasks.get(task.id)!.deliverables!;
  assert.equal(recorded.length, 1);
  assert.deepEqual({ ...recorded[0], at: "" }, { id: "d1", name: "report.md", path: "/home/box/work/report.md", relativePath: "report.md", size: original.length, sha256: recorded[0]!.sha256, note: "The Q3 report", at: "", by: AGENT, run: "turn-1" });
  assert.match(tasks.get(task.id)!.history.at(-1)!.note!, /delivered report\.md — The Q3 report/);
  // It survives a restart: the record is on the board's file, the copy beside it, read-only.
  assert.equal(new TaskStore(tasks.path).get(task.id)!.deliverables![0]!.sha256, recorded[0]!.sha256);
  const kept = join(deliverablesDir(tasks.path!), task.id, recorded[0]!.sha256);
  assert.deepEqual(readFileSync(kept), original);
  assert.equal(statSync(kept).mode & 0o222, 0, "the snapshot is not writable");

  files.set("/home/box/work/report.md", Buffer.from("rewritten the next morning"));
  const got = await download(tasks, task.id, "d1");
  assert.equal(got.status, 200);
  assert.deepEqual(got.bytes, original, "the download is the bytes delivered, not the box's current file");
  assert.match(got.disposition!, /attachment; filename="report\.md"/);
  // Opened where the card stands (INV-1923): a text is shown as text and nothing else, so what an agent wrote is never run as a page.
  const shown = await download(tasks, task.id, "d1", "&inline=1");
  assert.deepEqual([shown.type, shown.disposition!.split(";")[0], shown.bytes.equals(original)], ["text/plain; charset=utf-8", "inline", true]);
  files.set("/home/box/work/page.html", Buffer.from("<script>1</script>"));
  await deliverFileTool(context, { path: "/home/box/work/page.html", note: "A page" });
  const page = await download(tasks, task.id, "d2", "&inline=1");
  assert.deepEqual([page.type, page.disposition!.split(";")[0]], ["application/octet-stream", "attachment"], "a page is downloaded, whatever was asked");

  // A revision is a second delivery and a retried call is not; the first bytes again, after the revision, are the newest
  // version once more (INV-2740) — kept under the one snapshot they already have.
  assert.match((await deliverFileTool(context, { path: "/home/box/work/report.md", note: "again" })).text, /d3 on t1/);
  assert.match((await deliverFileTool(context, { path: "/home/box/work/report.md", note: "again" })).text, /Already delivered: report\.md is d3/);
  files.set("/home/box/work/report.md", original);
  assert.match((await deliverFileTool(context, { path: "/home/box/work/report.md", note: "back to the first" })).text, /d4 on t1/);
  assert.equal(tasks.get(task.id)!.deliverables!.length, 4);
  assert.equal(readdirSync(join(deliverablesDir(tasks.path!), task.id)).length, 3);
  assert.equal((await download(tasks, task.id, "d9")).status, 404);
});

test("DeliverFile refuses a broken file, a path outside the work tree, and somebody else's task", async () => {
  const { tasks, task, files, context } = setup();
  files.set("/home/box/work/deck.pptx", Buffer.from("# not really a deck"));
  const broken = await deliverFileTool(context, { path: "/home/box/work/deck.pptx", note: "The deck" });
  assert.equal(broken.isError, true);
  assert.match(broken.text, /cannot be opened as its name says/);
  assert.match((await deliverFileTool(context, { path: "/etc/passwd", note: "x" })).text, /under \/home\/box\/work/);
  assert.match((await deliverFileTool(context, { path: "/home/box/work/../x.md", note: "x" })).text, /under \/home\/box\/work/);
  const theirs = tasks.create({ title: "Somebody else's", requester: task.requester, conversation: task.conversation, assigneeId: "a-bob" })!;
  files.set("/home/box/work/a.md", Buffer.from("a"));
  assert.match((await deliverFileTool(context, { path: "/home/box/work/a.md", note: "x", task_id: theirs.id })).text, /assigned to someone else/);
  assert.equal(tasks.get(theirs.id)!.deliverables, undefined);
});

test("in an outside chat the delivered file goes into the chat's outbox, where the channel push picks it up", async () => {
  const { files, context } = setup("feishu-oc_room");
  files.set("/home/box/work/out/summary.md", Buffer.from("summary"));
  const result = await deliverFileTool(context, { path: "/home/box/work/out/summary.md", note: "Summary" });
  assert.match(result.text, /in this chat's outbox/);
  assert.deepEqual(files.get("/home/box/work/chats/feishu-oc_room/outbox/summary.md"), Buffer.from("summary"));
});

test("a task in review that names a file and marked no deliverable says so on the reviewer's card", async () => {
  const { tasks, task, files, context } = setup();
  tasks.update(task.id, { reviewerId: "p-chris" }, "p-chris");
  tasks.deliveryCommand(task.id, "submit", AGENT, { note: "Done", evidence: ["/home/box/work/report.docx — the report"] });
  const card = () => attentionFor({ principalId: "p-chris", identities: [], tasks: tasks.list(), questions: [], nameOf: id => id }).mine.find(item => item.kind === "review")!;
  assert.match(card().detail, /No deliverable was marked: the submission names report\.docx/);
  files.set("/home/box/work/report.md", Buffer.from("r"));
  await deliverFileTool(context, { path: "/home/box/work/report.md", note: "r", task_id: task.id });
  assert.doesNotMatch(card().detail, /No deliverable/);
});

test("on a host box a deliverable is a file under its own work directory, and the review card reads the submission there (INV-1737)", async () => {
  const work = "/Users/ada/lumenbox";
  const { tasks, task, files, context } = setup();
  const host = { ...context, boxKind: "host", boxWorkDir: work } as ToolContext;
  files.set("/home/box/work/report.md", Buffer.from("r"));
  assert.match((await deliverFileTool(host, { path: "/home/box/work/report.md", note: "r" })).text, new RegExp(`must be a file under ${work}/`));
  tasks.update(task.id, { reviewerId: "p-chris" }, AGENT); tasks.deliveryCommand(task.id, "submit", AGENT, { note: "Done", evidence: [`${work}/out/q3.md — the report`] });
  const card = () => attentionFor({ principalId: "p-chris", identities: [], tasks: tasks.list(), questions: [], nameOf: id => id, workOf: () => work }).mine.find(item => item.kind === "review")!;
  assert.match(card().detail, /the submission names q3\.md/);
  files.set(`${work}/out/q3.md`, Buffer.from("# Q3\n"));
  const delivered = await deliverFileTool(host, { path: `${work}/out/q3.md`, note: "r", task_id: task.id });
  assert.equal(tasks.get(task.id)!.deliverables?.[0]?.path, `${work}/out/q3.md`, delivered.text);
  // Shown relative to that work directory, and the submission's line about it is under it rather than a file of its own (INV-2740).
  const shown = deliveredFiles(tasks.get(task.id)!.deliverables!, [`${work}/out/q3.md — the report`], DOCKER_WORK);
  assert.deepEqual(shown.files.map(file => [file.where, file.said]), [["out/q3.md", ["out/q3.md — the report"]]]);
  assert.deepEqual(shown.evidence, []);
});

test("two deliveries of one path are one file with two versions; evidence about it folds in, the rest is text without the work directory (INV-2740)", async () => {
  const { tasks, task, files, context } = setup();
  files.set("/home/box/work/notes.md", Buffer.from("# Notes v1\n"));
  await deliverFileTool(context, { path: "/home/box/work/notes.md", note: "first draft" });
  files.set("/home/box/work/out/notes.md", Buffer.from("# Elsewhere\n"));
  await deliverFileTool(context, { path: "/home/box/work/out/notes.md", note: "another file of the same name" });
  files.set("/home/box/work/notes.md", Buffer.from("# Notes v2\n"));
  await deliverFileTool(context, { path: "/home/box/work/notes.md", note: "with the version" });
  const recorded = tasks.get(task.id)!.deliverables!;
  assert.equal(recorded.length, 3, "every delivery is kept");
  const evidence = ["/home/box/work/notes.md: the release notes", "ran /home/box/work/check.sh, 0 failures", "notes.mdx is a draft"];
  const shown = deliveredFiles(recorded, evidence, DOCKER_WORK);
  const notes = shown.files.find(file => file.where === "notes.md")!;
  assert.deepEqual([notes.newest.id, notes.versions.map(version => version.id), notes.newest.note], ["d3", ["d1"], "with the version"], "the newest is the entry, the first its version");
  assert.deepEqual(shown.files.map(file => file.where).sort(), ["notes.md", "out/notes.md"], "the same name in another folder is another file");
  assert.deepEqual(notes.said, ["notes.md: the release notes"]);
  assert.deepEqual(shown.evidence, ["ran check.sh, 0 failures", "notes.mdx is a draft"], "a line about no delivered file is text, its paths in the work directory");
  // An older record, with no relative path, is read from its path.
  const { relativePath: _gone, ...old } = recorded[0]!;
  assert.equal(deliveredFiles([old], [], DOCKER_WORK).files[0]!.where, "notes.md");
});

test("a deliverable is shown inline only under a type of the table's own: a name ending in an object's property is a download", () => {
  assert.equal(inlineTypeOf("cover.PNG"), "image/png");
  assert.equal(inlineTypeOf("notes.md"), "text/plain; charset=utf-8");
  for (const name of ["page.html", "logo.svg", "report.constructor", "report.__proto__", "report.toString", "noextension"]) assert.equal(inlineTypeOf(name), undefined, name);
});

test("identical content from a previous request gets a fresh delivery for a later comparison", async () => {
  const { tasks, context, files } = setup();
  const task = tasks.create({ title: "New request", requester: "p-chris", assigneeId: AGENT,
    brief: { independent: true, requests: ["new"], offline: false, adviceOnly: false, signOff: false, fileDelivery: false } })!;
  const path = "/home/box/work/report.md";
  files.set(path, Buffer.from("42"));
  const ctx = { ...context, taskBinding: { taskId: task.id, role: "executor" as const } };
  const send = () => deliverFileTool(ctx, { path, note: "Check" });
  await send();
  const first = tasks.get(task.id)!.deliverables![0]!;
  tasks.deliver(task.id, { ...first, request: "old" });
  await send();
  await send();
  assert.deepEqual(tasks.get(task.id)!.deliverables!.map(d => d.request), ["new", "old", "new"]);
});
