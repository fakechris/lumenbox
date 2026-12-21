import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { CommentDelivery, anchorFits, type CommentDeliveryDeps } from "./comment-delivery.ts";
import { CommentLedger, commentMessage, parseAnchor, type CommentAnchor, type CommentTarget } from "./comments.ts";
import { commentsTool } from "./comments-tool.ts";
import { SurfaceLedger } from "./show-ui.ts";
import { TaskStore } from "./tasks.ts";

useTempDirCleanup();

const anchor = (raw: unknown) => parseAnchor(raw) as CommentAnchor;

function world(options: { assignee?: string; readers?: string[] } = {}) {
  const dir = tempDir("agentbox-comments-");
  const tasks = new TaskStore(join(dir, "tasks.jsonl"));
  const task = tasks.create({ title: "Q1 competitor review", requester: "lily", conversation: "topic-q1", ...(options.assignee ? { assigneeId: options.assignee } : {}) })!;
  const file = tasks.deliver(task.id, { name: "review.md", path: "/home/box/work/review.md", relativePath: "review.md", size: 40, sha256: "x", note: "review", at: "2026-12-21T02:00:00.000Z", by: "mia" })!;
  const surfaces = new SurfaceLedger(join(dir, "surfaces.jsonl"));
  surfaces.record({ agentId: "mia", agentName: "Mia", conversation: "main", surfaceId: "suppliers", messages: [
    { version: "v0.9", createSurface: { surfaceId: "suppliers", catalogId: "x" } },
    { version: "v0.9", updateComponents: { surfaceId: "suppliers", components: [{ id: "root", component: "Column" }, { id: "list", component: "Table", rowKey: "code" }, { id: "note", component: "Text" }] } },
  ] } as never);
  const comments = new CommentLedger(join(dir, "comments.jsonl"));
  const sent: { agentId: string; conversation: string; text: string; principal: string; messageId: string; taskId?: string; chatLine: string }[] = [];
  const readers = new Set(options.readers ?? ["lily", "wang"]);
  const deps: CommentDeliveryDeps = {
    comments, tasks, surfaces, has: id => ["mia", "ada"].includes(id), nameOf: by => by.startsWith("agent:") ? by.slice(6) : by[0]!.toUpperCase() + by.slice(1),
    mayReadTask: (_task, who) => readers.has(who), mayDrive: (_agent, who) => readers.has(who),
    submit: async input => { sent.push(input); return {}; }, log: () => {}, now: () => new Date("2026-12-21T02:05:00.000Z"),
  };
  const fileTarget: CommentTarget = { kind: "deliverable", taskId: task.id, deliveryId: file.id, name: "review.md" };
  const cardTarget: CommentTarget = { kind: "surface", agentId: "mia", conversation: "main", surfaceId: "suppliers" };
  return { dir, tasks, task, comments, deps, sent, fileTarget, cardTarget, delivery: new CommentDelivery(deps) };
}

test("each kind of anchor is checked, kept and read back as it was written", () => {
  const w = world({ assignee: "mia" });
  assert.equal(typeof parseAnchor({ kind: "lines", from: 0, to: 2 }), "string");
  assert.equal(typeof parseAnchor({ kind: "region", x: 0.8, y: 0, w: 0.5, h: 0.1 }), "string", "a region past the picture's edge");
  assert.equal(typeof parseAnchor({ kind: "component", componentId: "a b" }), "string");
  const lines = anchor({ kind: "lines", from: 3, to: 4, quote: "竞品 B 定价 299 元/年", column: "price" });
  const region = anchor({ kind: "region", x: 0.1, y: 0.2, w: 0.3, h: 0.25 });
  const row = anchor({ kind: "component", componentId: "list", row: "S07", quote: "Acme Ltd" });
  w.comments.open(w.fileTarget, lines, "lily", "价格是旧的，用 12 月新价");
  w.comments.open({ ...w.fileTarget, name: "chart.png" }, region, "lily", "label overlaps");
  w.comments.open(w.cardTarget, row, "lily", "去年交付延迟过，排除");
  const again = new CommentLedger(join(w.dir, "comments.jsonl"));
  assert.deepEqual(again.list().map(thread => thread.anchor), [lines, region, row]);
  assert.deepEqual(again.list().map(thread => thread.entries[0]!.by), ["lily", "lily", "lily"]);
});

test("an anchor must fit what it is on: lines on text, a component the card defines, a row only on a Table", () => {
  const w = world({ assignee: "mia" });
  assert.equal(anchorFits(w.deps, w.fileTarget, anchor({ kind: "lines", from: 1, to: 1, quote: "x" })), undefined);
  assert.match(anchorFits(w.deps, w.fileTarget, anchor({ kind: "region", x: 0, y: 0, w: 1, h: 1 }))!, /picture/);
  assert.equal(anchorFits(w.deps, w.cardTarget, anchor({ kind: "component", componentId: "list", row: "S07", quote: "" })), undefined);
  assert.match(anchorFits(w.deps, w.cardTarget, anchor({ kind: "component", componentId: "missing", quote: "" }))!, /no component/);
  assert.match(anchorFits(w.deps, w.cardTarget, anchor({ kind: "component", componentId: "note", row: "1", quote: "" }))!, /Table/);
});

test("a card redrawn with its rows in another order keeps the comment on the same row: the anchor is the row's key", () => {
  const w = world({ assignee: "mia" });
  const thread = w.comments.open(w.cardTarget, anchor({ kind: "component", componentId: "list", row: "S07", quote: "Acme Ltd" }), "lily", "排除");
  const surfaces = w.deps.surfaces, card = surfaces.get("mia", "main", "suppliers")!;
  surfaces.record({ ...card, messages: [...card.messages, { version: "v0.9", updateDataModel: { surfaceId: "suppliers", path: "/rows", value: [{ code: "S09" }, { code: "S07" }] } }] });
  assert.equal(anchorFits(w.deps, w.cardTarget, thread.anchor), undefined);
  assert.deepEqual(w.comments.get(thread.id)!.anchor, { kind: "component", componentId: "list", row: "S07", quote: "Acme Ltd" });
});

test("sent comments reach the task's assignee in the task's conversation with where, what it quotes and who wrote it", async () => {
  const w = world({ assignee: "mia" });
  const a = w.comments.open(w.fileTarget, anchor({ kind: "lines", from: 3, to: 3, quote: "竞品 B 定价 299 元/年" }), "lily", "价格是旧的，用 12 月新价");
  const b = w.comments.open(w.fileTarget, anchor({ kind: "lines", from: 9, to: 9, quote: "渠道", column: "渠道" }), "wang", "加上抖音渠道");
  const outcome = await w.delivery.send([a.id, b.id], "lily");
  assert.deepEqual(outcome, { outcome: "sent", agentId: "mia", conversation: "topic-q1" });
  assert.equal(w.sent.length, 1);
  const [message] = w.sent;
  assert.equal(message!.principal, "lily");
  assert.equal(message!.taskId, w.task.id);
  assert.match(message!.text, /^\[对《review\.md》的 2 条评论，来自 Lily，2026-12-21T02:05:00\.000Z\]（任务 t\d+）/);
  assert.match(message!.text, new RegExp(`${a.id} · 第 3 行 · 引文 "竞品 B 定价 299 元/年"\\n   Lily: 价格是旧的`));
  assert.match(message!.text, new RegExp(`${b.id} · 第 9 行 · 列 渠道`));
  assert.match(message!.text, /   Wang: 加上抖音渠道/);
  assert.equal(message!.chatLine, "〔控制台〕Lily 对《review.md》留了 2 条评论待处理，请在网页上查看", "an outside chat gets a count, not the anchors");
  assert.equal(w.comments.get(a.id)!.sent?.agentId, "mia");
});

test("a person who may not read the work can neither send nor see it go; the sender's own right is what counts", async () => {
  const w = world({ assignee: "mia", readers: ["lily"] });
  const thread = w.comments.open(w.fileTarget, anchor({ kind: "lines", from: 1, to: 1, quote: "" }), "lily", "fix");
  assert.deepEqual(await w.delivery.send([thread.id], "eve"), { outcome: "refused", error: "comment-unknown", status: 404 });
  assert.equal(w.sent.length, 0);
  assert.equal((await w.delivery.send([thread.id], "lily")).outcome, "sent");
});

test("with nobody on the task the comments wait, and go once to the next assignee saying why they waited and when they were sent", async () => {
  const w = world();
  const thread = w.comments.open(w.fileTarget, anchor({ kind: "lines", from: 2, to: 2, quote: "q" }), "lily", "改一下");
  assert.deepEqual(await w.delivery.send([thread.id], "lily"), { outcome: "queued", reason: "no-assignee" });
  assert.equal(w.sent.length, 0);
  assert.equal(w.comments.get(thread.id)!.queued?.at, "2026-12-21T02:05:00.000Z");
  w.tasks.update(w.task.id, { assigneeId: "ada" }, "lily");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0]!.agentId, "ada");
  assert.match(w.sent[0]!.text, /这些评论在 2026-12-21T02:05:00\.000Z 发出，当时这项工作没有负责的 agent/);
  assert.match(w.sent[0]!.text, /这份文件由 mia 交付，现在由你负责/);
  w.tasks.update(w.task.id, { title: "Q1 competitor review v2" }, "lily");
  await new Promise(resolve => setImmediate(resolve));
  const restarted = new CommentDelivery({ ...w.deps, comments: new CommentLedger(join(w.dir, "comments.jsonl")) });
  await restarted.sweep();
  assert.equal(w.sent.length, 1, "sent once: neither the next change nor a restart sends it again");
});

test("stopped work keeps its comments until it is taken up again, then they go once with why they waited", async () => {
  const w = world({ assignee: "mia" });
  w.tasks.update(w.task.id, { status: "dropped" }, "lily");
  const thread = w.comments.open(w.fileTarget, anchor({ kind: "lines", from: 2, to: 2, quote: "q" }), "lily", "这里还要改");
  assert.deepEqual(await w.delivery.send([thread.id], "lily"), { outcome: "queued", reason: "work-stopped" });
  assert.equal(w.sent.length, 0, "the stopped agent is not restarted by a comment");
  w.tasks.update(w.task.id, { status: "open" }, "lily");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0]!.text, /当时这项工作已停下/);
});

test("the agent lists only its own threads, answers one and resolves it; another agent cannot touch it", () => {
  const w = world({ assignee: "mia" });
  const thread = w.comments.open(w.fileTarget, anchor({ kind: "lines", from: 3, to: 3, quote: "299" }), "lily", "旧价格");
  const ctx = (id: string) => ({ comments: w.comments, tasks: w.tasks, agent: { id } });
  const told: string[] = [];
  w.comments.onChange(changed => told.push(`${changed.id}:${changed.status}:${changed.entries.length}`));
  assert.match(commentsTool(ctx("mia"), { action: "list" }).text, new RegExp(`${thread.id} · review\\.md \\(task t\\d+\\) · line 3 · quote "299"`));
  assert.match(commentsTool(ctx("ada"), { action: "list" }).text, /No open comments/);
  assert.equal(commentsTool(ctx("ada"), { action: "resolve", id: thread.id }).isError, true);
  commentsTool(ctx("mia"), { action: "reply", id: thread.id, text: "已按 12 月官网价改为 329" });
  commentsTool(ctx("mia"), { action: "resolve", id: thread.id });
  const after = w.comments.get(thread.id)!;
  assert.equal(after.status, "resolved");
  assert.equal(after.resolvedBy, "agent:mia");
  assert.deepEqual(after.entries.map(entry => entry.by), ["lily", "agent:mia"]);
  assert.deepEqual(told, [`${thread.id}:open:2`, `${thread.id}:resolved:2`], "the page is told of the agent's answer as of a person's");
});

test("the message names a region by where it is, and quotes nothing for a picture", () => {
  const text = commentMessage({ threads: [{ id: "c-1", target: { kind: "deliverable", taskId: "t1", deliveryId: "d1", name: "chart.png" },
    anchor: { kind: "region", x: 0.1, y: 0.2, w: 0.3, h: 0.25 }, entries: [{ id: "e", by: "lily", text: "label overlaps", at: "" }], status: "open" }],
  what: "chart.png", from: "Lily", sentAt: "2026-12-21T02:05:00.000Z", nameOf: by => by });
  assert.match(text, /c-1 · region of the picture \(left 10%, top 20%, 30% wide, 25% high\)\n   lily: label overlaps/);
});
