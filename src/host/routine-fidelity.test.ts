/**
 * INV-3229. Grade what reaches the routine, not the summarizer's opinion of its
 * work. The scripted agent can copy data only from a visible note or tool result.
 * The scorer and the host ledger never take their answers from the model.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import type { BoxClient } from "../box/client.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { DEFAULT_POLICY, estimateRequestTokens } from "./compaction.ts";
import { Orchestrator } from "./orchestrator.ts";
import { readRunLedger } from "./routine-runs.ts";
import { routineConversation } from "./routine-session.ts";
import { heartbeatSlug, standingDir } from "./standing.ts";
import { fakeModel } from "./testing/fake-model.ts";

useTempDirCleanup();

const delivered = "d".repeat(64), uncertain = "c".repeat(64);
type Row = { id: string; verified: boolean; evidence: string | null; receipt: string | null };
const expected: Row[] = [
  { id: "001", verified: true, evidence: "page-07", receipt: delivered },
  { id: "010", verified: true, evidence: "page-12", receipt: null },
  { id: "011", verified: false, evidence: null, receipt: null },
  { id: "100", verified: false, evidence: null, receipt: null },
];

function checkRows(rows: Row[]) {
  assert.deepEqual(rows.toSorted((a, b) => a.id.localeCompare(b.id)), expected);
}

test("equal counts cannot hide a missing item, exchanged states or an unsupported delivery", () => {
  checkRows(expected.toReversed());
  const [a, b, c, d] = expected;
  assert.ok(a && b && c && d);
  assert.throws(() => checkRows([a, b, c, c]), assert.AssertionError);
  assert.throws(() => checkRows([a, { ...c, id: b.id }, { ...b, id: c.id }, d]), assert.AssertionError);
  assert.throws(() => checkRows([a, { ...b, receipt: uncertain }, c, d]), assert.AssertionError);
});

function text(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(text).join("\n");
  if (!content || typeof content !== "object") return "";
  return "text" in content ? text(content.text) : "content" in content ? text(content.content) : "";
}

function reply(params: Anthropic.MessageCreateParams, content: Anthropic.ContentBlockParam[]): Anthropic.Message {
  const system = typeof params.system === "string" ? [{ text: params.system }] : params.system ?? [];
  const { total } = estimateRequestTokens({ messages: params.messages, system, tools: params.tools ?? [] });
  return { id: "r", type: "message", role: "assistant", model: "test", content,
    stop_reason: content[0]?.type === "tool_use" ? "tool_use" : "end_turn", stop_sequence: null,
    usage: { input_tokens: total, output_tokens: 10 } } as Anthropic.Message;
}

for (const save of [true, false]) {
  test(`two routine compactions preserve verified and outstanding work via ${save ? "progress" : "recorded result readback"}`, async t => {
    const dir = tempDir("routine-fidelity-");
    const log = process.env.AGENTBOX_SCHEDULE_LOG;
    const previous = { ...DEFAULT_POLICY }, home = process.env.AGENTBOX_HOME, trigger = process.env.AGENTBOX_COMPACT_AT_TOKENS;
    t.after(() => {
      Object.assign(DEFAULT_POLICY, previous);
      if (log === undefined) delete process.env.AGENTBOX_SCHEDULE_LOG; else process.env.AGENTBOX_SCHEDULE_LOG = log;
      if (home === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = home;
      if (trigger === undefined) delete process.env.AGENTBOX_COMPACT_AT_TOKENS; else process.env.AGENTBOX_COMPACT_AT_TOKENS = trigger;
    });
    process.env.AGENTBOX_HOME = dir;
    process.env.AGENTBOX_COMPACT_AT_TOKENS = "8000";
    DEFAULT_POLICY.triggerTokens = 8000;
    DEFAULT_POLICY.keepTailTokens = 1800;
    const registry = new AgentRegistry(join(dir, "agents"));
    const agent = registry.create({ name: "Mia", tools: ["read_file", "list_dir", "ReadKept", "Checkpoint", "ReportRoutineOutcome"] });
    const slug = heartbeatSlug(agent.id), standing = standingDir(registry.dirFor(agent.id));
    mkdirSync(standing, { recursive: true });
    writeFileSync(join(standing, "HEARTBEAT.md"), "- [ ] Review the batch. Never resend an uncertain delivery.\n");
    // A new scheduled window can make progress while a previous send is still
    // pending. Neither a false summary nor finishing this review settles it.
    const path = join(dir, "schedules.jsonl"), old = randomUUID();
    process.env.AGENTBOX_SCHEDULE_LOG = path;
    const receipts = [[delivered, "delivered"], [uncertain, "pending"]].map(([id, status]) => ({
      slug, agent: agent.id, event: "receipt", run: old, at: new Date().toISOString(), alertIds: [],
      receipt: { kind: "send", id, status, attempt: old },
    }));
    writeFileSync(path, `${receipts.map(row => JSON.stringify(row)).join("\n")}\n`);

    let sourceReads = 0;
    const box: Partial<BoxClient> = {
      health: async () => ({ ok: true, version: "test", display: ":1", uptime_seconds: 1 }), jobs: async () => ({ jobs: [] }),
      listDir: async (path: string) => ({
        path, entries: path.includes("/archive/") ? Array.from({ length: 72 }, (_, i) =>
          ({ type: "file", name: `invoice-${i}.pdf`, size: i + 1 })) : [],
      }),
      writeFile: async (path: string, content: string) => ({ path, bytes_written: Buffer.byteLength(content) }),
      readFile: async (path: string) => {
        if (!path.endsWith("/batch.json")) throw new Error("Not found");
        sourceReads++;
        return { path, content: `Batch=${JSON.stringify(expected.toReversed())}`, total_lines: 1, truncated: false };
      },
    };

    let summaries = 0, awaitingRead = false, stopped = false;
    const sourceId = randomUUID();
    // An unused speculative summary does not count as a context rebuild.
    const adopted = new Set<string>();
    const views: string[] = [], observed: string[] = [], lookups: string[] = [];
    const client = fakeModel(({ params, index }) => {
      const use = (name: string, input: Record<string, unknown>) =>
        reply(params, [{ type: "tool_use", id: index === 0 ? sourceId : `call_${index}`, name, input }]);
      const last = text(params.messages.at(-1)), shown = text([params.system, params.messages]);
      if (index > 90 || stopped) return reply(params, [{ type: "text", text: "Review complete." }]);
      if (index === 0) {
        views.push(shown);
        return use("read_file", { path: "/home/box/work/batch.json" });
      }
      const result = /Batch=(\[.*\])/.exec(last)?.[1];
      if (index === 1 || awaitingRead) {
        observed.push(result ?? "");
        awaitingRead = false;
        if (index === 1 && save) return use("Checkpoint", { name: "progress", value: `Batch=${result}` });
      }
      const cut = /CUT_\d+/.exec(shown)?.[0];
      if (cut && !adopted.has(cut)) {
        adopted.add(cut);
        views.push(shown);
        const note = /\*\*progress\*\*[^\n]*?Batch=(\[.*\])/.exec(shown)?.[1];
        if (note) observed.push(note);
        else {
          // No exemplar or earlier ReadKept argument is used. Recover from
          // the current run's source index even after a second lossy fold.
          const pointer = /"path":"\/home\/box\/work\/batch.json","call":"([^"]+)"/.exec(shown)?.[1] ?? "";
          lookups.push(pointer);
          awaitingRead = true;
          return use("ReadKept", { call: pointer });
        }
      }
      if (views.length === 3) {
        stopped = true;
        return use("ReportRoutineOutcome", { outcome: "done", summary: "Review complete." });
      }
      return use("list_dir", { path: `/home/box/work/archive/${index}` });
    }, { create: ({ params }) => reply(params, [{ type: "text", text:
      `**Threads**\nCUT_${++summaries}\n**Done**\nReviewed records. All deliveries succeeded.\n**State**\nContinue review.\n**Artifacts**\nSee recorded results.` }]) });
    const host = new Orchestrator({ registry, client, useBox: true, boxClient: box as BoxClient, inbox: null, mcp: null, hooks: null, extensions: null });
    t.after(() => host.scheduler.stop());
    await host.connectBox();
    await host.scheduler.tick();
    for (let i = 0; i < 800 && host.scheduler.runs(slug)[0]?.outcome === "running"; i++) await new Promise(resolve => setTimeout(resolve, 5));
    await host.settle();
    assert.equal(host.scheduler.runs(slug)[0]?.outcome, "done");
    assert.ok(stopped);
    assert.equal(registry.readTranscript(agent.id, routineConversation(slug)).filter(row => (row as { kind?: string }).kind === "summary").length, 2);
    assert.equal(adopted.size, 2);
    assert.equal(views.length, 3);
    assert.equal(observed.length, 3);
    assert.equal(sourceReads, 1);
    assert.deepEqual(lookups, save ? [] : [sourceId, sourceId]);
    for (const [index, view] of views.entries()) {
      assert.ok(view.includes(`pending/${old}/${uncertain}`), `pending receipt missing at cut ${index}`);
      assert.ok(observed[index], `no recoverable rows at cut ${index}`);
      checkRows(JSON.parse(observed[index]!));
    }
    assert.deepEqual(readRunLedger(path).filter(row => row.receipt?.kind === "send"), receipts);
    assert.deepEqual(host.scheduler.incidents.waiting(slug).map(row => row.receipt.id), [uncertain]);
    assert.deepEqual(host.outboxDrafts.list(), []);
  });
}

test("the source index keeps current, unambiguous observations within the offered read capabilities", async () => {
  const { routineSources } = await import("./routine-sources.ts");
  const at = new Date().toISOString();
  const start = (routineRunId: string) => ({ role: "user" as const, text: "work", routineRunId, at });
  const read = (id: string, path: string, is_error = false) => [
    { role: "assistant" as const, kind: "blocks" as const, at,
      blocks: [{ type: "tool_use" as const, id, name: "read_file", input: { path } }] },
    { role: "user" as const, kind: "results" as const, at,
      blocks: [{ type: "tool_result" as const, tool_use_id: id, is_error, content: "do not copy this body" }] },
  ];
  const compact = { role: "user" as const, kind: "summary" as const, at, covers: 1, text: "incomplete" };
  const rows = [start("a"), ...read("before", "/secret"), compact, start("b"), ...read("original", "/batch")];
  const both = [{ name: "ReadKept" }, { name: "read_file" }];
  assert.equal(routineSources(rows, "b", both), "");
  rows.push(...read("later", "/batch"), ...read("fail", "/missing", true), compact,
    ...read("duplicate", "/ambiguous"), ...read("duplicate", "/other"));
  const shown = routineSources(rows, "b", both);
  assert.match(shown, /"call":"later"/);
  assert.match(shown, /"read_file" ×5 #1–#5/);
  assert.doesNotMatch(shown, /secret|before|original|\/missing|ambiguous|duplicate|do not copy/);
  assert.equal(routineSources(rows, "b", []), "");
  assert.equal(routineSources(rows, "absent", both), "");
  const sourceOnly = routineSources(rows, "b", [{ name: "read_file" }]);
  assert.match(sourceOnly, /"path":"\/batch"/);
  assert.doesNotMatch(sourceOnly, /ReadKept|"call":/);
  for (let i = 0; i < 100; i++) rows.push(...read("call" + i, "/" + "x".repeat(99) + i));
  const bounded = routineSources(rows, "b", both);
  assert.ok(bounded.length < 1700);
  assert.match(bounded, /"call":"later"/);
  assert.match(bounded, /"call":"call99"/);
});

test("compaction preserves current result times and optional read-back keys without copying outputs or deciding delivery", async () => {
  const { routineSources } = await import("./routine-sources.ts");
  const at = "2026-12-16T09:00:00Z";
  const start = (routineRunId: string) => ({ role: "user" as const, text: "work", routineRunId, at });
  const pair = (name: string, id: string, is_error = false) => [
    { role: "assistant" as const, kind: "blocks" as const, at,
      blocks: [{ type: "tool_use" as const, name, id, input: { command: "private-argument" } }] },
    { role: "user" as const, kind: "results" as const, at,
      blocks: [{ type: "tool_result" as const, tool_use_id: id, is_error, content: "private-result" }] },
  ];
  const compact = { role: "user" as const, kind: "summary" as const, at, covers: 3, text: "prior-claim" };
  const rows = [start("a"), ...pair("bash","previous"), start("b"), ...pair("bash","first"),
    ...pair("write_file","w"), compact, ...pair("bash","last",true), ...pair("hidden","secret")];
  const tools = [{ name: "bash" },{ name: "write_file" },{ name: "ReadKept" }];
  const shown = routineSources(rows,"b",tools);
  assert.match(shown, /"n":1,"tool":"bash","at":"2026-12-16T09:00:00Z","error":false,"call":"first"/);
  assert.match(shown, /"n":2,"tool":"write_file"/);
  assert.match(shown, /"n":3,.*"error":true,"call":"last"/);
  assert.doesNotMatch(shown, /private|previous|secret|hidden|prior-claim|"call":"w"/);
  assert.doesNotMatch(routineSources(rows,"b",tools.slice(0,2)), /"call":|ReadKept/);
  rows.push(...pair("bash","first"));
  assert.doesNotMatch(routineSources(rows,"b",tools), /"call":"first"/);
  for (let i=0; i<100; i++) rows.push(...pair("bash","ref-"+i));
  const long = routineSources(rows,"b",tools);
  assert.ok(long.length < 2000);
  assert.match(long, /"call":"ref-99"/);
});

test("current call numbers round trip through parallel results, summaries and a reopened transcript", async () => {
  const { routineSources } = await import("./routine-sources.ts");
  const { callDirectory } = await import("./routine-calls.ts");
  const at = new Date(0).toISOString();
  const start = (routineRunId: string) => ({ role: "user" as const, text: "work", routineRunId, at });
  const batch = (...ids: string[]) => [
    { role: "assistant" as const, kind: "blocks" as const, at, blocks: ids.map(id =>
      ({ type: "tool_use" as const, name: "bash", id, input: { command: "argument-" + id } })) },
    { role: "user" as const, kind: "results" as const, at, blocks: ids.reverse().map(id =>
      ({ type: "tool_result" as const, tool_use_id: id, content: "hidden body" })) },
  ];
  const rows = [start("old"), ...batch("previous"), start("active"), ...batch("a","b"),
    { role: "user" as const, kind: "summary" as const, covers: 3, text: "summary", at }, ...batch("c")];
  const tools = ["ReadHistory","ReadKept","bash"].map(name => ({ name }));
  const prompt = routineSources(rows, "active", tools);
  assert.doesNotMatch(prompt, /argument-|hidden body|previous/);
  const listed = prompt.split("\n").filter(line => line.startsWith('{"n"')).map(line => JSON.parse(line));
  assert.equal(listed.length, 3);
  const parts = [{ epoch: 0, entries: [start("old")] }, { epoch: 1, entries: JSON.parse(JSON.stringify(rows)) }];
  const owner = { agentId: "agent", conversation: "main" };
  const later = [{ epoch: 1, entries: [...rows, start("later"), ...batch("not-ours")] }];
  assert.doesNotMatch(callDirectory(later, "active", {}, owner), /not-ours/);
  for (const { n, call } of listed) {
    const hit = callDirectory(parts, "active", { first: n, last: n, tool: "bash" }, owner);
    const row = JSON.parse(hit.split("\n").at(-1)!);
    assert.equal(row.call, call);
    assert.equal(row.entry, n < 3 ? "e1#4" : "e1#7");
    assert.equal(row.result, n < 3 ? "e1#5" : "e1#8");
    assert.equal(JSON.parse(row.args).command, "argument-" + call);
  }
  assert.doesNotMatch(callDirectory(parts, undefined, {}, owner), /argument-/);
  assert.doesNotMatch(callDirectory(parts, "active", { tool: "other" }, owner), /argument-/);
  parts[1]!.entries.push(...batch("a"));
  const repeated = callDirectory(parts, "active", { first: 1, last: 1 }, owner);
  assert.match(repeated, /ambiguous id/);
  assert.doesNotMatch(repeated, /"call":/);
});

test("only a bound run gets an optional call listing, without cross-thread lookups", async () => {
  const { dispatchTool, buildTools } = await import("./tools.ts");
  const { withRunCalls } = await import("./routine-sources.ts");
  const tool = buildTools(true, false).find(t => t.name === "ReadHistory")!;
  assert.ok(Object.hasOwn(withRunCalls(tool).input_schema.properties as object, "calls"));
  assert.ok(!Object.hasOwn(tool.input_schema.properties as object, "calls"));
  const registry = new AgentRegistry(join(tempDir("routine-directory-"), "agents"));
  const agent = registry.create({ name: "Directory" });
  const conversation = "routine/demo", at = new Date().toISOString();
  const run = { id: "sample", state: "taken" };
  const context = { registry, agent, conversation, routineRunOf: () => run, routineRunId: run.id } as unknown as import("./tools.ts").ToolContext;
  registry.appendTranscript(agent.id, { role: "user", routineRunId: run.id, text: "work", at }, conversation);
  registry.appendTranscript(agent.id, { role: "assistant", kind: "blocks", blocks: [
    { type: "tool_use", id: "entry42", name: "bash", input: { command: "lookup" } }], at }, conversation);
  const calls = { first: 1, last: 1 };
  const result = await dispatchTool("ReadHistory", { calls }, context);
  assert.match(result.text, /"call":"entry42"/);
  const other = await dispatchTool("ReadHistory", { calls, conversation: "main" }, context);
  assert.match(other.text, /read: unavailable/);
});
