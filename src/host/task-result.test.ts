/**
 * What a task delivered, read back by whoever created it (INV-3289), and by nobody else. Each case pairs a reader who may
 * with one who may not, or a result that stands with one that does not.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { BoxClient } from "../box/client.ts";
import { DOCKER_WORK } from "./box-paths.ts";
import { deliverFileTool } from "./deliver-file-tool.ts";
import { RECEIVED_DIR, taskResultTool } from "./task-result.ts";
import { TaskStore } from "./tasks.ts";
import type { ToolContext } from "./tools.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const ADA = "a-ada", BOB = "a-bob", CAROL = "a-carol", DAN = "a-dan";

/** A box of files in a Map: one per agent, so what Bob's box holds is not in Ada's. */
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

function world(file = join(tempDir("task-result-"), "tasks.jsonl")) {
  const tasks = new TaskStore(file), boxes = new Map<string, Map<string, Buffer>>();
  const as = (agent: string, taskId?: string) => {
    if (!boxes.has(agent)) boxes.set(agent, new Map());
    return { agent: { id: agent }, tasks, box: box(boxes.get(agent)!), conversation: "main", turnId: `turn-${agent}`, ...(taskId ? { taskBinding: { taskId, role: "executor" } } : {}) } as unknown as ToolContext;
  };
  const result = (agent: string, id: string, deliverable?: string) => taskResultTool(tasks, { action: "result", id, ...(deliverable ? { deliverable } : {}) }, as(agent));
  /** Ada asks Bob for a piece; Bob writes it in his box, delivers it and submits; the piece ends as delivered. */
  const delegate = async (note = "Totals for Q3: 1,204.") => {
    const piece = tasks.create({ title: "Q3 totals", description: "Use the connection token in the vault.", requester: ADA, assigneeId: BOB, conversation: "main" })!;
    tasks.update(piece.id, { status: "doing" }, BOB);
    boxes.set(BOB, boxes.get(BOB) ?? new Map()); boxes.get(BOB)!.set(`${DOCKER_WORK}/totals.csv`, Buffer.from("q,total\nQ3,1204\n"));
    await deliverFileTool(as(BOB, piece.id), { path: `${DOCKER_WORK}/totals.csv`, note: "The totals" });
    tasks.deliveryCommand(piece.id, "submit", BOB, { note, evidence: [`${DOCKER_WORK}/totals.csv — the totals`] });
    return piece;
  };
  return { tasks, boxes, as, result, delegate, file };
}

test("whoever created a task reads what it delivered, its files included, and nothing else of it", async () => {
  const { tasks, boxes, result, delegate } = world();
  const piece = await delegate();
  assert.equal(tasks.get(piece.id)!.status, "done", "delivered outside a turn: it ends as it is submitted");
  const read = await result(ADA, piece.id);
  assert.ok(!read.isError, read.text);
  assert.match(read.text, /Totals for Q3: 1,204\./);
  assert.match(read.text, /totals\.csv — the totals/);
  assert.match(read.text, /d1 totals\.csv/);
  assert.doesNotMatch(read.text, /connection token/, "the description is not the result: it may carry the task's own credentials");
  // The file is the host's copy, put in Ada's own box: nothing of Bob's box is read, and nothing of it is reached.
  boxes.get(BOB)!.set(`${DOCKER_WORK}/totals.csv`, Buffer.from("overwritten"));
  const file = await result(ADA, piece.id, "d1");
  assert.ok(!file.isError, file.text);
  const where = `${DOCKER_WORK}/${RECEIVED_DIR}/${piece.id}/totals.csv`;
  assert.match(file.text, new RegExp(where.replaceAll("/", "\\/")));
  assert.equal(boxes.get(ADA)!.get(where)?.toString(), "q,total\nQ3,1204\n", "byte for byte what was delivered, in the reader's box");
});

test("waiting on a task, or knowing its id, reads nothing of it; a piece of a piece is its own requester's", async () => {
  const { tasks, result, delegate, boxes } = world();
  const piece = await delegate();
  // Carol's work waits on the piece: a dependency is when to start, not what to read.
  const mine = tasks.create({ title: "Carol's report", requester: "p-chris", assigneeId: CAROL, conversation: "main", blockedBy: [piece.id] })!;
  assert.ok(tasks.get(mine.id)!.blockedBy?.includes(piece.id));
  for (const reader of [CAROL, DAN]) {
    for (const file of [undefined, "d1"]) {
      const read = await result(reader, piece.id, file);
      assert.ok(read.isError, `${reader} ${file ?? ""}`);
      assert.doesNotMatch(read.text, /1,204|totals/i);
    }
    assert.equal(boxes.get(reader)?.size ?? 0, 0, "and nothing was put in their box");
  }
  // Bob hands part of the piece to Dan: Ada created the piece, not Dan's part.
  const part = tasks.create({ title: "Q3 raw export", requester: BOB, assigneeId: DAN, conversation: "main" })!;
  tasks.deliveryCommand(part.id, "submit", DAN, { note: "Raw rows: internal ledger dump." });
  assert.ok((await result(ADA, part.id)).isError, "what Bob asked Dan for is Bob's to read");
  assert.match((await result(BOB, part.id)).text, /Raw rows/);
  // Unknown and not yours answer alike.
  assert.equal((await result(CAROL, piece.id)).text, (await result(CAROL, "t999")).text);
});

test("a revised result is read as revised; one not finished, blocked or let go is said as such, never as a result", async () => {
  const { tasks, result, delegate } = world();
  // Revised: Bob submits again with new evidence. The newest submission is the result.
  const piece = await delegate();
  tasks.update(piece.id, { status: "doing", note: "Totals are off by one region." }, ADA);
  tasks.deliveryCommand(piece.id, "submit", BOB, { note: "Corrected totals for Q3: 1,317.", evidence: ["the corrected sheet"] });
  const revised = await result(ADA, piece.id);
  assert.match(revised.text, /Corrected totals for Q3: 1,317\./);
  assert.doesNotMatch(revised.text, /1,204/, "the earlier submission is not read as the result");

  // Blocked: Ada learns where it actually stands, in Bob's words.
  const stuck = tasks.create({ title: "Q4 forecast", requester: ADA, assigneeId: BOB, conversation: "main" })!;
  tasks.update(stuck.id, { status: "blocked", note: "No access to the forecast sheet." }, BOB);
  const blocked = await result(ADA, stuck.id);
  assert.ok(!blocked.isError);
  assert.match(blocked.text, /blocked/);
  assert.match(blocked.text, /No access to the forecast sheet/);
  assert.ok((await result(ADA, stuck.id, "d1")).isError, "and no file of it is a result");

  // Submitted, then let go: the draft is not handed over as a result.
  const dropped = tasks.create({ title: "Q2 recap", requester: ADA, assigneeId: BOB, conversation: "main" })!;
  tasks.update(dropped.id, { status: "doing" }, BOB);
  tasks.deliveryCommand(dropped.id, "submit", BOB, { note: "Draft recap." }, "turn-still-running");
  const live = await result(ADA, dropped.id);
  assert.match(live.text, /has not ended/);
  assert.doesNotMatch(live.text, /Draft recap/, "a draft its turn is still on is not read as what came back");
  tasks.update(dropped.id, { status: "dropped" }, ADA);
  const gone = await result(ADA, dropped.id);
  assert.match(gone.text, /let go/);
  assert.doesNotMatch(gone.text, /Draft recap/);
});

test("a long result is read whole: the note as written, the file as delivered", async () => {
  const { tasks, result, boxes, as } = world();
  const piece = tasks.create({ title: "Long memo", requester: ADA, assigneeId: BOB, conversation: "main" })!;
  tasks.update(piece.id, { status: "doing" }, BOB);
  const note = `Summary. ${"word ".repeat(250)}End of summary.`; // past 1,200 characters, within what a note keeps
  const memo = `# Memo\n${"line of the memo\n".repeat(400)}THE LAST LINE\n`; // 6,800 characters
  boxes.set(BOB, new Map([[`${DOCKER_WORK}/memo.md`, Buffer.from(memo)]]));
  await deliverFileTool(as(BOB, piece.id), { path: `${DOCKER_WORK}/memo.md`, note: "The memo" });
  tasks.deliveryCommand(piece.id, "submit", BOB, { note });
  assert.match((await result(ADA, piece.id)).text, /End of summary\./);
  await result(ADA, piece.id, "memo.md");
  assert.equal(boxes.get(ADA)!.get(`${DOCKER_WORK}/${RECEIVED_DIR}/${piece.id}/memo.md`)?.toString(), memo);
});

// A note past what a note keeps is said to its writer, so nothing is cut short without anyone knowing.
test("submitting a note longer than a note keeps says so, and says where the whole of it goes", async () => {
  const { tasks } = world();
  const piece = tasks.create({ title: "Essay", requester: ADA, assigneeId: BOB, conversation: "main" })!;
  const { deliveryTool } = await import("./task-delivery-tools.ts");
  const said = deliveryTool(tasks, { action: "submit", id: piece.id, note: "x".repeat(2400) }, { agent: { id: BOB } });
  assert.match(said.text, /2400 characters and only the first 1500 are kept/);
  assert.match(said.text, /DeliverFile/);
  assert.doesNotMatch(deliveryTool(tasks, { action: "submit", id: piece.id, note: "short", evidence: ["e"] }, { agent: { id: BOB } }).text, /are kept/);
});

test("read again after a restart: the same reader, the same version", async () => {
  const first = world();
  const piece = await first.delegate();
  const before = await first.result(ADA, piece.id);
  const again = world(first.file);
  const after = await again.result(ADA, piece.id);
  assert.equal(after.text, before.text);
  assert.ok((await again.result(CAROL, piece.id)).isError, "nothing granted on the way in survives as a grant");
  await again.result(ADA, piece.id, "d1");
  assert.equal(again.boxes.get(ADA)!.get(`${DOCKER_WORK}/${RECEIVED_DIR}/${piece.id}/totals.csv`)?.toString(), "q,total\nQ3,1204\n");
});

test("the requester is who created the task, and a proposal nobody committed has no result", () => {
  const { tasks } = world();
  const proposed = tasks.create({ title: "Maybe", requester: ADA, assigneeId: BOB, conversation: "main", proposedBy: BOB })!;
  return taskResultTool(tasks, { action: "result", id: proposed.id }, { agent: { id: ADA } } as ToolContext).then(read => assert.ok(read.isError));
});
