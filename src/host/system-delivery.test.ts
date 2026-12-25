/**
 * A fork ending and its report being handed over are two things (INV-3529): the second failing does not rewrite the first.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { handOver, SUPERSEDED_WHY, UNDELIVERED_WHY } from "./system-delivery.ts";
import { PendingWork } from "./pending-work.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function ledger() {
  const pendingWork = new PendingWork(join(tempDir("hand-over-"), "pending-work.jsonl"));
  const id = pendingWork.prepare({ kind: "fork", agentId: "ada", workId: "w1", parent: "main", child: "fork/east", brief: "east" });
  return { pendingWork, fork: { id, agentId: "ada", parent: "main", child: "fork/east" } };
}
const closed = (pendingWork: PendingWork): { how?: string; why?: string }[] =>
  (pendingWork as unknown as { read(): { event: string; how?: string; why?: string }[] }).read().filter(row => row.event === "committed").map(({ how, why }) => ({ how, why }));

test("delivered: the record closes as it did before, and nothing is written into the conversation", () => {
  const { pendingWork, fork } = ledger(), written: unknown[] = [];
  handOver({ registry: { appendTranscript: (...args) => { written.push(args); } }, pendingWork }, { ...fork, status: "done" }, () => ({ how: "queued", seq: 1 }), () => {});
  assert.deepEqual([pendingWork.open().length, closed(pendingWork), written], [0, [{ how: "late", why: undefined }], []]);
});

test("its work is no longer anybody's: closed with that said, as before", () => {
  const { pendingWork, fork } = ledger();
  handOver({ registry: { appendTranscript() {} }, pendingWork }, { ...fork, status: "failed" }, () => ({ how: "superseded" }), () => {});
  assert.deepEqual(closed(pendingWork), [{ how: "failed", why: SUPERSEDED_WHY }]);
});

for (const [status, said] of [["done", /This fork finished, but its report could not be delivered: inbox full\./], ["partial", /This fork ended \(partial\), but its report could not be delivered/], ["failed", /This fork ended without finishing, but its report could not be delivered/]] as const) {
  test(`the report of a fork that ended ${status} cannot be kept: nothing is thrown, the conversation it was for says which fork, how it ended and where what it wrote is, and the record closes as ${status === "failed" ? "failed" : "it ended"}`, () => {
    const { pendingWork, fork } = ledger(), written: { agent: string; entry: { role: string; host?: boolean; text: string }; conversation: string }[] = [], logged: string[] = [];
    handOver({ registry: { appendTranscript: (agent, entry, conversation) => { written.push({ agent, entry: entry as never, conversation: conversation! }); } }, pendingWork }, { ...fork, status },
      () => { throw new Error("inbox full"); }, line => logged.push(line));
    assert.equal(written.length, 1, "said once");
    assert.deepEqual([written[0]!.agent, written[0]!.conversation, written[0]!.entry.role, written[0]!.entry.host], ["ada", "main", "assistant", true], "the host's own line, where the report was going");
    assert.match(written[0]!.entry.text, said);
    assert.match(written[0]!.entry.text, new RegExp(`\\[fork ${fork.id}\\]`), "the fork is named");
    assert.match(written[0]!.entry.text, /its own conversation \(fork\/east\)/, "and where what it wrote can be found");
    assert.match(written[0]!.entry.text, /not run again, and nothing will retry by itself/);
    assert.deepEqual(closed(pendingWork), [{ how: status === "failed" ? "failed" : "late", why: `${UNDELIVERED_WHY}: inbox full` }], "how it ended is not rewritten into a failure by the delivery");
    assert.equal(logged.length, 1);
  });
}

test("neither the note nor the line can be written: nothing is thrown and the record stays open, for the next start to say what became of it", () => {
  const { pendingWork, fork } = ledger();
  handOver({ registry: { appendTranscript() { throw new Error("disk full"); } }, pendingWork }, { ...fork, status: "done" }, () => { throw new Error("inbox full"); }, () => {});
  assert.deepEqual([pendingWork.open().map(row => row.id), closed(pendingWork)], [[fork.id], []]);
});
