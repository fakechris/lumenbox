import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { ModelCalls } from "./model-calls.ts";
import { runEpisode } from "./scenario.ts";
import { UsageLog } from "./usage.ts";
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
  assert.ok(log.read("A", "chat", "T").calls.some(row => row.id === first.id), "what rotation set aside is still read, call by call (INV-3589)");
  assert.ok(readFileSync(path).length < 1024, "and the file being written stays small");
  const broken = new ModelCalls(join(path, "child"));
  broken.start(scope).end({ status: "completed" });
  assert.equal(broken.read("A", "chat", "T").partial, true);
});

test("a result handed to a turn is a fact of that turn, also after a restart; who ran under a turn is not worked out here (INV-3591)", () => {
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
  assert.deepEqual([at("T").receipts, at("later").receipts, at("first").receipts], [[], ["second"], []]);
  // The usage record says what ran under a turn (usage-report.ts belowTurn): a second answer here could disagree with it.
  assert.ok(!("children" in at("T")));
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

test("a real turn files what the model said and asked for under the call that produced it, and what the host wrote under none", async () => {
  const usage = new UsageLog(join(tempDir("model-calls-"), "usage.jsonl"));
  let round = 0;
  // One call asks for two steps side by side; the next answers.
  const episode = await runEpisode({ team: [{ name: "Ada" }], says: ["Write both notes."], usage,
    script: () => round++ === 0 ? { calls: [{ call: "bash", input: { command: "echo one > /work/a.txt" } }, { call: "bash", input: { command: "echo two > /work/b.txt" } }] } : { say: "Both written." } });
  try {
    const ada = episode.registry.list()[0]!, calls = usage.calls.read(ada.id, "main", undefined).calls.filter(call => !("purpose" in call && call.purpose));
    type Entry = { role: string; kind?: string; text?: string; callId?: string; blocks?: { type: string; id?: string }[] };
    const entries = episode.registry.readTranscript(ada.id) as Entry[];
    const asked = entries.find(entry => entry.kind === "blocks")!, said = entries.find(entry => entry.role === "assistant" && entry.text === "Both written.")!;
    assert.equal(calls.length, 2);
    assert.deepEqual([asked.callId, said.callId], [calls[0]!.id, calls[1]!.id]);
    // The entry's own tool calls are the ones that call recorded: the same ids, read from two records.
    assert.deepEqual(asked.blocks!.filter(block => block.type === "tool_use").map(block => block.id).sort(), calls[0]!.tools!.map(tool => tool.use).sort());
    assert.equal(asked.blocks!.filter(block => block.type === "tool_use").length, 2);
    assert.ok(entries.filter(entry => entry !== asked && entry !== said).every(entry => entry.callId === undefined), "the person's words and the tools' results are no call's output");
  } finally { episode.cleanup(); }
});
