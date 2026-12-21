import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { ServerResponse } from "node:http";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { CommentDelivery } from "../host/comment-delivery.ts";
import { CommentLedger } from "../host/comments.ts";
import { SurfaceLedger } from "../host/show-ui.ts";
import { TaskStore } from "../host/tasks.ts";
import { commentRoute } from "./comment-routes.ts";

useTempDirCleanup();

function server() {
  const dir = tempDir("agentbox-comment-routes-"), tasks = new TaskStore(join(dir, "tasks.jsonl"));
  const task = tasks.create({ title: "Report", requester: "lily", assigneeId: "mia" })!;
  tasks.deliver(task.id, { name: "report.md", path: "/home/box/work/report.md", relativePath: "report.md", size: 9, sha256: "x", note: "r", at: "2026-12-21T02:00:00.000Z", by: "mia" });
  const comments = new CommentLedger(join(dir, "comments.jsonl")), surfaces = new SurfaceLedger(null);
  const world = { tasks, surfaces, nameOf: (by: string) => by, mayReadTask: () => true, mayDrive: () => true };
  const delivery = new CommentDelivery({ ...world, comments, has: () => true, log: () => {}, submit: async () => ({}) });
  const call = async (route: string, body: Record<string, unknown>, as: { by?: string; viewer?: boolean; reads?: boolean } = {}) => {
    let got: { status: number; body: any } = { status: 0, body: undefined };
    const res = {} as ServerResponse, reads = as.reads ?? true;
    await commentRoute(route, new URL(`http://x/api/comments?task=${task.id}&delivery=d1`), {} as never, res, {
      comments, delivery, by: as.by ?? "lily", viewer: as.viewer ?? false, world: { ...world, mayReadTask: () => reads }, readJson: async () => body,
      send: (_res, status, sent) => { got = { status, body: sent }; },
    });
    return got;
  };
  return { call, task, comments };
}

test("a reader adds a comment where it points; a viewer, an unreadable work and an anchor that does not fit are refused", async () => {
  const s = server(), target = { kind: "deliverable", taskId: s.task.id, deliveryId: "d1" };
  const made = await s.call("POST /api/comments", { target, anchor: { kind: "lines", from: 3, to: 3, quote: "x" }, text: "fix line 3" });
  assert.equal(made.status, 200);
  assert.equal(made.body.thread.entries[0].name, "lily");
  assert.equal((await s.call("POST /api/comments", { target, anchor: { kind: "lines", from: 1 }, text: "no" }, { viewer: true })).status, 403);
  assert.equal((await s.call("POST /api/comments", { target, anchor: { kind: "lines", from: 1 }, text: "no" }, { reads: false })).status, 404);
  assert.equal((await s.call("GET /api/comments", {}, { reads: false })).status, 404, "out of reach reads as no such thing");
  assert.equal((await s.call("POST /api/comments", { target, anchor: { kind: "region", x: 0, y: 0, w: 1, h: 1 }, text: "no" })).status, 400, "a region on a text file");
  const listed = await s.call("GET /api/comments", {});
  assert.deepEqual(listed.body.threads.map((t: { anchor: { from: number } }) => t.anchor.from), [3]);
});
