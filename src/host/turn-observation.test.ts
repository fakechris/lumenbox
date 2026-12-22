/** What a turn leaves in the model-call index about its tools, its history, its cause and its threshold (INV-3405). */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import type { InboundMessage } from "../agents/admitted-message.ts";
import { TestBus } from "../agents/testing/bus.ts";
import type { BoxClient } from "../box/client.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { estimateMessageTokens, type HistoryEntry } from "./compaction.ts";
import { decidePolicy } from "./compaction-policy.ts";
import { noteContextWindow } from "./context-window.ts";
import { HistorySources } from "./history-parts.ts";
import { ModelCalls } from "./model-calls.ts";
import { PolicyGate } from "./policy.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { type Capture, fixture, message, textBlock } from "./testing/turn-fixture.ts";
import { turnCause } from "./turn-cause.ts";
import { historyToMessages, runTurn, type TranscriptEntry } from "./turn.ts";
import { UsageLog } from "./usage.ts";

useTempDirCleanup();

const said = (text: string, more: Partial<InboundMessage> = {}): InboundMessage =>
  ({ id: "m1", fromId: "user", fromName: "user", text, priority: false, receivedAt: "", admissionKind: "person", ...more });
const use = (id: string, name: string, input: unknown = {}) => ({ type: "tool_use", id, name, input }) as Anthropic.ContentBlock;
const sum = (parts: object) => Object.values(parts).reduce((total: number, part: number) => total + part, 0);
const PATH = "/home/box/private-plan.md", COMMAND = "cat private-notes";

/** One turn over a box whose shell fails, with `rounds` as the model's successive answers. */
async function turn(rounds: Anthropic.ContentBlock[][], options: { observed?: boolean; ask?: string[]; history?: TranscriptEntry[]; exec?: () => Promise<unknown> } = {}) {
  const { registry, cleanup } = fixture();
  const root = tempDir("turn-observation-"), capture: Capture = { params: [] };
  try {
    const ada = registry.create({ name: "Ada" });
    for (const entry of options.history ?? []) registry.appendTranscript(ada.id, entry);
    const usage = new UsageLog(join(root, "usage.jsonl"));
    const policy = new PolicyGate({ path: join(root, "policy.jsonl"), spentSince: () => 0,
      limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: options.ask ?? [], approvalRequiredCommands: [] } });
    policy.settlements.on(({ approval, ending }) => usage.calls.answered(approval, ending.how));
    const box = {
      exec: options.exec ?? (async () => ({ stdout: "", stderr: "no such file", exit_code: 1, timed_out: false })),
      readFile: async (path: string) => ({ path, content: "private body", size: 12, truncated: false }),
    } as unknown as BoxClient;
    await runTurn(ada, [said("please look at the plan")], new AbortController().signal, {
      client: fakeModel(({ index }) => rounds[index] ? message(rounds[index]!, "tool_use") : message([textBlock("done")]), { capture }),
      registry, bus: new TestBus(registry, async () => {}), box, resolution: undefined, displayIndex: 1, policy,
      ...(options.observed === false ? {} : { usage }),
    });
    const index = join(root, "usage.jsonl.calls.jsonl");
    const text = options.observed === false ? "" : readFileSync(index, "utf8");
    const id = text && (JSON.parse(text.split("\n")[0]!) as { turnId: string }).turnId;
    return { capture, text, policy, read: () => new ModelCalls(index).read(ada.id, "main", id).calls };
  } finally { cleanup(); }
}

test("every tool call is found under the model call that asked for it, with its state and its size", async () => {
  const { read, text } = await turn([
    [use("one", "read_file", { path: PATH }), use("two", "read_file", { path: PATH })],
    [use("three", "bash", { command: COMMAND }), use("four", "please delete everything", {})],
  ]);
  const [first, second, last] = read();
  assert.deepEqual(first!.tools!.map(tool => [tool.use, tool.name, tool.status]), [["one", "read_file", "ok"], ["two", "read_file", "ok"]]);
  for (const tool of first!.tools!) assert.ok(tool.ms! >= 0 && tool.chars! > 0 && tool.images === 0 && tool.waitedMs === undefined);
  assert.deepEqual(second!.tools!.map(tool => [tool.use, tool.name, tool.status]), [["three", "bash", second!.tools![0]!.status], ["four", undefined, "refused"]]);
  assert.notEqual(second!.tools![0]!.status, "ok", "a command that failed is not a success");
  assert.equal(last!.tools, undefined);
  assert.doesNotMatch(text, /private|delete everything|please look/, "numbers, categories and ids only");
});

test("a call that ends on an approval waits apart from its own time, and says how it was answered", async () => {
  const { read, policy } = await turn([[use("asks", "bash", { command: COMMAND })]], { ask: ["bash"] });
  const tool = () => read()[0]!.tools![0]!;
  assert.equal(tool().status, "waiting");
  assert.equal(tool().answer, undefined, "nobody has answered: unknown, not zero");
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(policy.deny(policy.pending()[0]!.id, "user:owner"), true);
  assert.equal(tool().answer!.how, "refused");
  assert.ok(tool().answer!.waitedMs >= 25);
  assert.equal(tool().waitedMs, undefined);
});

test("a tool the host went down under, and a row from before any of this, have no numbers at all", () => {
  const path = join(tempDir("torn-tool-"), "calls"), log = new ModelCalls(path);
  const scope = { agentId: "A", conversation: "chat", turnId: "T", workId: "W", executionId: "E", attempt: 1, round: 0, continuation: 0, model: "example", provider: "test" };
  log.start(scope).tool({ use: "cut", name: "bash", at: 5 });
  log.start(scope).end({ status: "completed" });
  const [cut, old] = new ModelCalls(path).read("A", "chat", "T").calls;
  assert.deepEqual(cut!.tools, [{ use: "cut", name: "bash", at: 5, answer: undefined }]);
  assert.equal(old!.tools, undefined);
  assert.equal(old!.context, undefined);
  assert.equal(old!.cause, undefined);
  const broken = new ModelCalls(join(path, "child")), call = broken.start(scope);
  assert.doesNotThrow(() => { call.tool({ use: "x", status: "ok" }); broken.answered({ id: "a", requestedAt: "2026-01-01T00:00:00Z" }, "allowed"); });
});

test("the request is the same bytes whether or not the turn is observed, and its parts sum to the estimate", async () => {
  const history = [
    { role: "user", text: "an earlier question", at: "2026-01-01T00:00:00Z", fromPerson: true, personRanges: [[0, 19]] },
    { role: "assistant", text: "an earlier answer", at: "2026-01-01T00:00:01Z" },
  ] as TranscriptEntry[];
  const rounds = [[use("one", "read_file", { path: PATH })]];
  const seen = await turn(rounds, { history }), unseen = await turn(rounds, { history, observed: false });
  // The two homes and the clock differ; nothing else may.
  const plain = (capture: Capture) => JSON.stringify(capture.params.map(params => params.messages))
    .replace(/[^"\\\s]*agentbox-turn-[^"\\\s/]*/g, "HOME").replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?Z?)?/g, "TIME").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID");
  assert.equal(plain(seen.capture), plain(unseen.capture));
  for (const [at, call] of seen.read().entries()) {
    const { parts, estimates, window, triggerSource } = call.context!;
    assert.equal(sum(parts), estimates.history);
    assert.equal(estimates.history, estimateMessageTokens(seen.capture.params[at]!.messages));
    assert.ok(parts.person > 0 && parts.assistant > 0);
    assert.equal(parts.results > 0, at === 1);
    assert.equal(window === undefined, triggerSource === "default");
    assert.deepEqual(call.cause, { kind: "person", id: "m1" });
  }
});

test("a compacted history with pictures is told apart, and still sums", () => {
  const picture = { type: "image", source: { type: "base64", media_type: "image/png", data: "x" } } as const;
  const history = [
    { role: "user", text: "covered", at: "2026-01-01T00:00:00Z", fromPerson: true },
    { role: "user", kind: "summary", text: "S".repeat(1000), covers: 1, at: "2026-01-01T00:00:01Z",
      personWords: [{ source: "#1", at: "2026-01-01T00:00:00Z", text: "P".repeat(500) }] },
    { role: "assistant", kind: "blocks", blocks: [{ type: "tool_use", id: "t", name: "computer", input: {} }], at: "2026-01-01T00:00:02Z" },
    { role: "user", kind: "results", blocks: [{ type: "tool_result", tool_use_id: "t", content: [{ type: "text", text: "R".repeat(100) }, picture] }], at: "2026-01-01T00:00:03Z" },
    { role: "user", text: "[host] carry on", at: "2026-01-01T00:00:04Z", host: true },
  ] as unknown as HistoryEntry[];
  const sources = new HistorySources();
  const opener = `from the host${"Q".repeat(250)}`;
  sources.said({ text: opener, personRanges: [[13, 263]] });
  const messages = [...historyToMessages(history as TranscriptEntry[]), { role: "user" as const, content: `${opener}\n\n${"H".repeat(250)}` }];
  const before = JSON.stringify(messages), parts = sources.parts(messages, history);
  assert.equal(JSON.stringify(messages), before);
  assert.equal(sum(parts), estimateMessageTokens(messages));
  assert.equal(parts.images, 1600);
  assert.ok(Math.abs(parts.person - 300) <= 11, `both the carried words and the new ones: ${parts.person}`);
  assert.ok(parts.summary >= 400 && parts.host >= 100 && parts.results >= 40 && parts.assistant > 0);
});

test("the threshold names whose number it is", () => {
  const before = process.env.AGENTBOX_COMPACT_AT_TOKENS;
  const route = (label: string, more = {}) => ({ model: "m", label, ...more });
  const of = (model: Parameters<typeof decidePolicy>[0]) => { const { policy, source, held } = decidePolicy(model); return [policy.triggerTokens, source, held]; };
  try {
    delete process.env.AGENTBOX_COMPACT_AT_TOKENS;
    assert.deepEqual(of(route("none")), [60_000, "default", false]);
    assert.deepEqual(of(route("window", { contextWindow: 100_000 })), [65_000, "window", false]);
    assert.deepEqual(of(route("own", { contextWindow: 100_000, compactAtTokens: 95_000 })), [90_000, "endpoint", true]);
    process.env.AGENTBOX_COMPACT_AT_TOKENS = "200000";
    assert.deepEqual(of(route("none")), [200_000, "setting", false]);
    noteContextWindow(route("reports"), 128_000);
    assert.deepEqual(of(route("reports")), [115_200, "setting", true]);
  } finally {
    if (before === undefined) delete process.env.AGENTBOX_COMPACT_AT_TOKENS; else process.env.AGENTBOX_COMPACT_AT_TOKENS = before;
  }
});

test("a turn is named for what set it off", () => {
  const host = { admissionKind: "host" as const, synthetic: true };
  const job = said("ended", { ...host, origin: "host:jobs", jobBatch: { receipts: [{ jobId: "job-1", note: "private" }] } });
  assert.deepEqual(turnCause([job]), { kind: "job", id: "job-1" });
  assert.deepEqual(turnCause([job, said("hello")]), { kind: "person", id: "m1", others: 1 });
  assert.deepEqual(turnCause([said("fork", { ...host, fromId: "system", forkReceipt: "f1", routineRunId: "r1" })]), { kind: "job", id: "f1" });
  assert.deepEqual(turnCause([said("daily", { ...host, routineRunId: "r1" })]), { kind: "schedule", id: "r1" });
  assert.deepEqual(turnCause([said("note", { admissionKind: "peer-request", fromId: "bob" })]), { kind: "teammate", id: "bob" });
  assert.deepEqual(turnCause([said("go on")], { id: "T0", attempt: 2 }), { kind: "resume", id: "T0" });
  assert.deepEqual(turnCause([said("audit", { ...host, origin: "host:audit" })]), { kind: "host", id: "host:audit" });
  assert.equal(turnCause([]), undefined);
});
