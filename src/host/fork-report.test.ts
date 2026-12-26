/**
 * A fork's report is a record before it is a message (INV-3603): telling its starter may fail or be skipped and loses nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type { InboundMessage } from "../agents/admitted-message.ts";
import type { WorkStamp } from "../agents/work-attention.ts";
import { ForkEvents } from "./fork-events.ts";
import { keepReport, withReports } from "./fork-report.ts";
import { PendingWork } from "./pending-work.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const WORK = { id: "w1", owner: "ada", conversation: "main", generation: 1, epoch: 1 } as unknown as WorkStamp;
function world(standing: "focus" | "aside" | "over" = "focus") {
  const dir = tempDir("fork-report-"), pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const spawn = (child: string, over: { routineRunId?: string } = {}) => {
    const id = pendingWork.prepare({ kind: "fork", agentId: "ada", workId: "w1", parent: "main", child, brief: "east", data: { background: true } });
    pendingWork.forks!.spawned({ id, agentId: "ada", parent: "main", child, brief: "east", ...over });
    return { id, agentId: "ada", parent: "main" };
  };
  const bus = { workAttention: { noteOf: () => standing === "over" ? undefined : { work: WORK, aside: standing === "aside" } } } as never;
  const transcript: unknown[] = [];
  return { dir, pendingWork, spawn, bus, transcript, registry: { readTranscript: () => transcript } };
}
const closed = (pendingWork: PendingWork): (string | undefined)[] =>
  (pendingWork as unknown as { read(): { event: string; how?: string }[] }).read().filter(row => row.event === "committed").map(row => row.how);
const person: InboundMessage = { id: "m2", fromId: "user", fromName: "Mia", text: "And the numbers?", priority: false, receivedAt: "2026-01-01T00:00:00.000Z", work: WORK };

for (const status of ["done", "partial", "failed"]) {
  test(`a fork that ended ${status}, whose starter could not be told: nothing is thrown, its record closes as it ended, and the report is on record for its request`, () => {
    const w = world(), fork = w.spawn("fork/east"), logged: string[] = [];
    keepReport({ bus: w.bus, pendingWork: w.pendingWork }, { ...fork, status }, "[fork] EAST_RESULT", WORK, () => { throw new Error("inbox full"); }, line => logged.push(line));
    assert.deepEqual([w.pendingWork.open().length, closed(w.pendingWork)], [0, [status === "failed" ? "failed" : "late"]], "how it ended is not rewritten by the telling");
    assert.deepEqual([w.pendingWork.forks!.get(fork.id)!.handed?.text, w.pendingWork.forks!.get(fork.id)!.handed?.work], ["[fork] EAST_RESULT", "w1"]);
    assert.equal(logged.length, 1, "and the log says once that nobody was reminded");
    assert.match(withReports({ registry: w.registry, pendingWork: w.pendingWork }, "ada", "main", WORK, [person]).map(message => message.text).join("|"), /EAST_RESULT/, "a turn of the request reads it");
  });
}

test("the request has the focus: its starter is reminded. Set aside, or over: nobody is sent anything, and the report is on record all the same", () => {
  for (const [standing, reminded] of [["focus", 1], ["aside", 0], ["over", 0]] as const) {
    const w = world(standing), fork = w.spawn("fork/east"); let sent = 0;
    keepReport({ bus: w.bus, pendingWork: w.pendingWork }, { ...fork, status: "done" }, "EAST_RESULT", WORK, () => { sent++; return { how: "queued", seq: 1 }; });
    assert.deepEqual([sent, w.pendingWork.forks!.get(fork.id)!.handed?.text], [reminded, "EAST_RESULT"], standing);
  }
});

test("a turn reads what its request has not read: once, only its own request's, and a reminder of what was read opens nothing", () => {
  const w = world(), fork = w.spawn("fork/east"), host = { registry: w.registry, pendingWork: w.pendingWork };
  w.pendingWork.forks!.handed(fork.id, "EAST_RESULT", "w1", new Date("2026-01-01T00:00:01.000Z"));
  const other = { ...WORK, id: "w2" } as WorkStamp;
  assert.deepEqual(withReports(host, "ada", "main", other, [person]).map(message => message.id), ["m2"], "another request's turn is not handed it");
  assert.deepEqual(withReports(host, "ada", "side", WORK, [person]).map(message => message.id), ["m2"], "nor a turn in another conversation");
  const read = withReports(host, "ada", "main", WORK, [person]);
  assert.deepEqual(read.map(message => [message.forkReceipt, message.text, message.work?.id]), [[undefined, "And the numbers?", "w1"], [fork.id, "EAST_RESULT", "w1"]]);
  const reminder: InboundMessage = { ...read[1]!, id: "r1" };
  assert.deepEqual(withReports(host, "ada", "main", WORK, [reminder]).map(message => message.id), ["r1"], "announced by a reminder, it is read through it and not added twice");
  // The turn that read it says so in its opening entry; from then on it is read.
  w.transcript.push({ role: "user", at: "2026-01-01T00:00:02.000Z", forkReceipts: [{ id: fork.id, message: read[1]!.id }] });
  assert.deepEqual(withReports(host, "ada", "main", WORK, [person]).map(message => message.id), ["m2"], "read once");
  assert.deepEqual(withReports(host, "ada", "main", WORK, [reminder]), [], "a reminder that arrives after it was read opens nothing");
  // Steered and reporting again, it has something new to read.
  w.pendingWork.forks!.handed(fork.id, "EAST_AGAIN", "w1", new Date("2026-01-01T00:00:03.000Z"));
  assert.deepEqual(withReports(host, "ada", "main", WORK, [person]).map(message => message.text), ["And the numbers?", "EAST_AGAIN"]);
});

test("the report outlives the event file being read again", () => {
  const w = world(), fork = w.spawn("fork/east");
  w.pendingWork.forks!.handed(fork.id, "EAST_RESULT", "w1");
  assert.deepEqual(new ForkEvents(join(w.dir, "fork-events.jsonl")).handedIn("ada", "main").map(row => [row.id, row.handed.text, row.handed.work]), [[fork.id, "EAST_RESULT", "w1"]]);
});
