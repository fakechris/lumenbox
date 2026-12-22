/**
 * What the page is sent of a piece of work (task-board-record.ts). INV-2492: a reply with files and no words settled the
 * request, and its line in the conversation read as the note the agent is told — "[随这条消息收到的文件: /home/box/…]".
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { handedFilesNote } from "../channels/drop-files.ts";
import { TaskStore } from "../host/tasks.ts";
import { taskBoardRecord } from "./task-board-record.ts";

test("a request answered with files and no words is drawn as the files, not as the note the agent reads", () => {
  const board = new TaskStore(null), task = board.create({ title: "Binary", requester: "chris", assigneeId: "mia" })!;
  board.update(task.id, { status: "blocked", note: "Please do: send me the acme binary" }, "mia");
  const path = "/home/box/work/chats/main/inbox/acme_0.2.0_linux_amd64";
  board.update(task.id, { note: handedFilesNote("", [{ path, mimeType: "application/octet-stream", sizeBytes: 83886080 }]).trim(), heard: true }, "chris");
  const receipt = taskBoardRecord(board.get(task.id)!, undefined, id => id === "mia").receipt as { what: string; text: string; handed?: unknown[] };
  assert.deepEqual([receipt.what, receipt.text, receipt.handed], ["answered", "", [{ path, name: "acme_0.2.0_linux_amd64", mimeType: "application/octet-stream", sizeBytes: 83886080 }]]);
  // Words and ten files past the receipt's 600 characters (within the board's own 1500): the list is never cut mid-path.
  const many = Array.from({ length: 10 }, (_, n) => ({ path: `/home/box/work/chats/main/inbox/quarterly-report-${n}.pdf`, mimeType: "application/pdf", sizeBytes: 1000 + n }));
  board.update(task.id, { status: "blocked", note: "Please do: send me the reports" }, "mia");
  board.update(task.id, { note: handedFilesNote("These are the reports for the quarter.", many), heard: true }, "chris");
  const long = taskBoardRecord(board.get(task.id)!, undefined, id => id === "mia").receipt as { text: string; handed?: { name: string }[] };
  assert.deepEqual([long.text, long.handed?.length, long.handed?.at(-1)?.name], ["These are the reports for the quarter.", 10, "quarterly-report-9.pdf"]);
});

test("a list row says what is asked and of whom from the kept fields: a later line on the work takes neither away (INV-3422)", () => {
  const board = new TaskStore(null), task = board.create({ title: "Licence", requester: "ada", assigneeId: "mia" })!;
  board.update(task.id, { status: "blocked", note: "Which licence?", options: ["MIT", "Apache"] }, "mia");
  board.update(task.id, { note: "The subsidiary has one." }, "bo");
  const row = taskBoardRecord(board.get(task.id)!, undefined, id => id === "mia");
  assert.deepEqual([row.history[0]!.note, row.choice?.options, row.choice?.note, row.wait?.on, row.wait?.answer], ["The subsidiary has one.", ["MIT", "Apache"], "Which licence?", "ada", undefined]);
});
