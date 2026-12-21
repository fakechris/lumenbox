import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { ModelCalls } from "./model-calls.ts";
useTempDirCleanup();

const scope = { agentId: "A", conversation: "chat", turnId: "T", workId: "W", executionId: "E",
  attempt: 1, round: 0, continuation: 0, model: "example", provider: "test" };
test("interleaved calls keep their execution identity after restart and an absent end stays unknown", () => {
  const path = join(tempDir("model-calls-"), "calls");
  const log = new ModelCalls(path);
  const first = log.start(scope);
  log.start({ ...scope, executionId: "restart" });
  log.start({ ...scope, conversation: "other" });
  log.start({ ...scope, agentId: "B" });
  log.start({ ...scope, turnId: "next" });
  first.end({ status: "cancelled", output: 0 });
  first.end({ status: "completed" });
  const { calls } = new ModelCalls(path).read("A", "chat", "T");
  assert.deepEqual(calls.map(row => [row.executionId, row.result?.status, row.result?.input, row.result?.output]),
    [["E", "cancelled", undefined, 0], ["restart", undefined, undefined, undefined]]);
});
test("a bounded feed rotates, survives a torn tail and never requires a writable destination", () => {
  const root = tempDir("model-calls-"), path = join(root, "calls");
  writeFileSync(path, "{");
  const log = new ModelCalls(path, 500);
  const first = log.start(scope);
  assert.equal(log.read("A", "chat", "T").partial, true);
  for (let i = 0; i < 12; i++) log.start(scope).end({ status: "failed", failure: "timeout" });
  assert.ok(!log.read("A", "chat", "T").calls.some(row => row.id === first.id));
  assert.ok(readFileSync(path).length < 1024);
  const broken = new ModelCalls(join(path, "child"));
  broken.start(scope).end({ status: "completed" });
  assert.equal(broken.read("A", "chat", "T").partial, true);
});

test("interleaved children match their issuing work and turn across restart; receiving is a separate fact", () => {
  const path = join(tempDir("parallel-calls-"), "index");
  const log = new ModelCalls(path);
  const parent = log.start(scope);
  const child = (fork: string, workId: string, turnId: string) =>
    log.start({ ...scope, turnId: fork, conversation: "child/" + fork, links: {
      fork, parent: { conversation: scope.conversation, workId, turnId, forkId: fork },
    } });
  const one = child("first", "W", "T");
  child("wrong-work", "else", "T");
  const two = child("second", "W", "T");
  child("wrong-turn", "W", "old");
  two.end({ status: "completed" });
  parent.end({ status: "completed" });
  one.end({ status: "completed" });
  log.start({ ...scope, turnId: "later", links: { receipts: ["second"] } });
  const restarted = new ModelCalls(path);
  const access = { agent: (id: string) => id === "A", task: () => undefined };
  const at = (turn: string) => restarted.read("A", "chat", turn, undefined, access);
  assert.deepEqual(at("T").children?.map(c => [c.fork, c.direct, c.received]), [["first", true, false], ["second", true, false]]);
  assert.deepEqual(at("later").children?.map(c => [c.fork, c.direct, c.received]), [["second", false, true]]);
  assert.equal(at("first").children?.length, 0);
  assert.ok(!JSON.stringify(at("T")).includes("wrong"));
});

test("a dropped start or end affects only its own turn and conversation", () => {
  const log = new ModelCalls(join(tempDir("model-gaps-"), "calls"));
  log.start({ ...scope, model: "x".repeat(9000) }).end({ status: "completed" });
  log.start({ ...scope, turnId: "other" }).end({ status: "completed" });
  assert.equal(log.read("A", "chat", "T").partial, true);
  assert.equal(log.read("A", "other", "T").partial, false);
  assert.equal(log.read("B", "chat", "T").partial, false);
  assert.equal(log.read("A", "chat", "other").partial, false);
  log.start({ ...scope, turnId: "end" }).end({ status: "failed", failure: "x".repeat(9000) });
  assert.equal(log.read("A", "chat", "end").partial, true);
  assert.equal(log.read("A", "chat", "other").partial, false);
});
