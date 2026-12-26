/**
 * A fork's report is a record before it is a message (INV-3603): telling its starter may fail or be skipped and loses nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type { InboundMessage } from "../agents/admitted-message.ts";
import type { WorkStamp } from "../agents/work-attention.ts";
import { ForkEvents } from "./fork-events.ts";
import { keepReport, REPORT_CHARS, withReports } from "./fork-report.ts";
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
  // Every report here is written in the same millisecond: which was read is told by its id, never by a clock.
  const at = new Date("2026-01-01T00:00:01.000Z"), opened = (report: string) => w.transcript.push({ role: "user", at: at.toISOString(), forkReceipts: [{ id: fork.id, message: report }] });
  w.pendingWork.forks!.handed(fork.id, "r1", "EAST_RESULT", "w1", at);
  const other = { ...WORK, id: "w2" } as WorkStamp;
  assert.deepEqual(withReports(host, "ada", "main", other, [person]).map(message => message.id), ["m2"], "another request's turn is not handed it");
  assert.deepEqual(withReports(host, "ada", "side", WORK, [person]).map(message => message.id), ["m2"], "nor a turn in another conversation");
  const read = withReports(host, "ada", "main", WORK, [person]);
  assert.deepEqual(read.map(message => [message.id, message.forkReceipt, message.text, message.work?.id]), [["m2", undefined, "And the numbers?", "w1"], ["r1", fork.id, "EAST_RESULT", "w1"]], "carried under the report's own id");
  const reminder = read[1]!;
  assert.deepEqual(withReports(host, "ada", "main", WORK, [reminder]).map(message => message.id), ["r1"], "announced by its reminder, it is read through it and not added twice");
  opened("r1"); // the turn that read it says so in its opening entry
  assert.deepEqual(withReports(host, "ada", "main", WORK, [person]).map(message => message.id), ["m2"], "read once");
  assert.deepEqual(withReports(host, "ada", "main", WORK, [reminder]), [], "a reminder that arrives after it was read opens nothing");
  // Steered, it reports again in the same instant: a new report, not the one that was read.
  w.pendingWork.forks!.handed(fork.id, "r2", "EAST_AGAIN", "w1", at);
  assert.deepEqual(withReports(host, "ada", "main", WORK, [person]).map(message => [message.id, message.text]), [["m2", "And the numbers?"], ["r2", "EAST_AGAIN"]], "the new report is not taken for the one already read");
  assert.deepEqual(withReports(host, "ada", "main", WORK, [reminder]).map(message => message.id), ["r2"], "and a late reminder of the report it replaced does not stand in for it");
  opened("r2");
  // And a third before the second's reminder is read: only the newest is the fork's report.
  w.pendingWork.forks!.handed(fork.id, "r3", "EAST_THIRD", "w1", at);
  assert.deepEqual(withReports(host, "ada", "main", WORK, [{ ...reminder, id: "r2", text: "EAST_AGAIN" }, { ...reminder, id: "r3", text: "EAST_THIRD" }]).map(message => message.id), ["r3"]);
});

test("a report too long to keep whole says so, how much is missing and where the whole of it is; it is never cut in silence", () => {
  const w = world(), fork = w.spawn("fork/east"); let reminded = "";
  const long = `HEAD ${"x".repeat(REPORT_CHARS + 500)} TAIL`;
  keepReport({ bus: w.bus, pendingWork: w.pendingWork }, { ...fork, status: "done" }, long, WORK, text => { reminded = text; return { how: "queued", seq: 1 }; });
  const kept = w.pendingWork.forks!.get(fork.id)!.handed!.text;
  assert.equal(kept, reminded, "what is on record is exactly what was handed over");
  assert.ok(kept.length <= 8000, "and fits a message whole, so nothing cuts it a second time");
  assert.match(kept, new RegExp(`^HEAD x+\\n\\n\\[This report was cut here: ${long.length - REPORT_CHARS} more characters are not in it\\. The whole of what the fork wrote is in its own conversation \\(fork/east\\)\\.\\]$`));
  keepReport({ bus: w.bus, pendingWork: w.pendingWork }, { ...fork, status: "done" }, "SHORT", WORK, () => ({ how: "queued", seq: 2 }));
  assert.equal(w.pendingWork.forks!.get(fork.id)!.handed!.text, "SHORT", "one that fits is kept as it is");
});

test("the report outlives the event file being read again", () => {
  const w = world(), fork = w.spawn("fork/east");
  w.pendingWork.forks!.handed(fork.id, "r1", "EAST_RESULT", "w1");
  assert.deepEqual(new ForkEvents(join(w.dir, "fork-events.jsonl")).handedIn("ada", "main").map(row => [row.id, row.handed.id, row.handed.text, row.handed.work]), [[fork.id, "r1", "EAST_RESULT", "w1"]]);
});
