import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Inbox } from "../agents/inbox.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { Orchestrator } from "./orchestrator.ts";
import { StepLedger, TurnLedger } from "./resume.ts";
import { recoveryTurns } from "./resume-shape.ts";
import { Scheduler, parseSchedule } from "./schedule.ts";

useTempDirCleanup();

for (const first of ["scheduler", "turns"]) test(`restart with ${first} first has a single recovery owner (INV-3121)`, async () => {
  const dir = tempDir("restart-owner-"), prior = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const agentId = registry.create({ name: "Ada" }).id;
    const parsed = parseSchedule("@every 30m");
    assert.ok("schedule" in parsed);
    let clock = new Date("2026-08-20T09:00:00Z");
    const path = join(dir, "schedules.jsonl");
    const scheduler = () => new Scheduler({
      due: async () => [{ slug: "watch", name: "Watch", path: "/p", schedule: parsed.schedule }],
      defaultAgent: () => agentId, now: () => clock, path, run: () => new Promise<void>(() => {}),
    });
    await scheduler().tick();
    const records = () => readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
    const { run: workId, conversation } = records().find(row => row.event === "started");
    assert.ok(workId && conversation);
    const turns = () => new TurnLedger(join(dir, "turns.jsonl"));
    const steps = () => new StepLedger(join(dir, "steps.jsonl"));
    const inbox = () => new Inbox<InboundMessage>(join(dir, "inbox.jsonl"));
    const old = turns();
    old.begin({ id: "old", workId, agentId, conversation, about: "old instructions" });
    steps().pending("old", "step", "write_file");
    if (first === "turns") old.markClean("old");
    // Another crash after the older host had durably queued a continuation.
    const base = { fromId: "user", fromName: "user", text: "old instructions", synthetic: true, priority: false, receivedAt: clock.toISOString(), conversation };
    const queue = inbox();
    queue.admit(agentId, { ...base, id: "queued", resumeOf: { id: "earlier", workId: "earlier-run", attempt: 1, continues: true } });
    queue.admit(agentId, { ...base, id: "trigger", routineRunId: "unstarted" });
    const host = new Orchestrator({ registry, useBox: false, inbox: inbox(), turns: turns(), steps: steps(), mcp: null, hooks: null, extensions: null });
    clock = new Date("2026-08-20T09:05:00Z");
    const successor = scheduler();
    if (first === "scheduler") await successor.tick();
    const replayed = host.bus.recover();
    const recovery = host.resumeInterrupted();
    if (first === "turns") await successor.tick();
    assert.deepEqual(records().filter(r => r.run === workId && r.event === "finished").map(r => r.code), ["interrupted"]);
    assert.equal(recovery.resumed, 0);
    assert.equal(replayed, 0);
    assert.equal(host.bus.pendingCount(agentId), 0);
    assert.deepEqual(inbox().pending(), []);
    assert.deepEqual(turns().interrupted(), []);
    assert.deepEqual(steps().stepsOf("old").open, []);
  } finally {
    if (prior === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = prior;
  }
});

test("step cleanup can retry without ever resuming the routine or losing ordinary turns", () => {
  const dir = tempDir("routine-close-"), path = join(dir, "steps"), saved = join(dir, "saved");
  const turns = () => new TurnLedger(join(dir, "turns"));
  const old = turns();
  for (const id of ["routine/watch", "main"]) old.begin({ id, conversation: id, agentId: "ada", about: "identical request" });
  old.begin({ id: "child", conversation: "other", agentId: "ada", routineRunId: "old", about: "identical request" });
  new StepLedger(path).pending("routine/watch", "tool", "write_file");
  renameSync(path, saved);
  mkdirSync(path);
  const retry = () => recoveryTurns(turns(), new StepLedger(path)).map(t => t.id);
  assert.deepEqual(retry(), ["main"]);
  assert.equal(turns().left().length, 3);
  rmdirSync(path);
  renameSync(saved, path);
  assert.deepEqual(retry(), ["main"]);
  assert.deepEqual(turns().left().map(t => t.id), ["main"]);
  assert.deepEqual(new StepLedger(path).stepsOf("routine/watch").open, []);
});

test("only the owning boot can finish a routine, and an attempted effect survives takeover (INV-3122)", async () => {
  const path = join(tempDir("routine-exec-"), "schedule.jsonl");
  const parsed = parseSchedule("@every 30m");
  assert.ok("schedule" in parsed);
  let release!: () => void, starts = 0;
  const scheduler = () => new Scheduler({
    path, defaultAgent: () => "ada", now: () => new Date("2026-11-10T12:00:00Z"),
    definition: async () => "digest",
    due: async () => [{ slug: "watch", name: "Watch", path: "/p", schedule: parsed.schedule, allowedTools: ["read_file"] }],
    run: async () => { starts++; await new Promise<void>(resolve => { release = resolve; }); },
  });
  const first = scheduler();
  await first.tick();
  const run = first.liveRunIn("routine/watch")!;
  const start = first.executions.result(run.id)!;
  assert.equal(start.definition, "digest");
  assert.equal(start.execution?.root, run.id);
  assert.equal(start.boot, first.executions.boot);
  assert.deepEqual(start.scope, run.toolScope);
  assert.ok(start.scope?.includes("read_file") && !start.scope.includes("bash"));
  assert.equal((await first.runNow("watch")).ok, false);
  const { dispatchTool } = await import("./tools.ts");
  const context = { routineRunId: run.id, conversation: "routine/watch", routineRunOf: () => first.liveRunIn("routine/watch", run.id) } as unknown as Parameters<typeof dispatchTool>[2];
  assert.equal((await dispatchTool("write_file", {}, context)).outcome, "refused");
  assert.equal(first.executions.write("watch", "finished", { run: run.id, boot: "other" }, () => assert.fail()), false);
  run.activity!({ kind: "attempt", id: "request", tool: "opaque" });
  const second = scheduler();
  assert.equal(second.executions.decision(run.id), "interrupted");
  assert.equal((await second.runNow("watch")).ok, false);
  await second.tick();
  assert.equal(second.executions.result(run.id)?.effect, "unknown");
  assert.equal(first.liveRunIn("routine/watch"), undefined);
  assert.equal((await dispatchTool("read_file", {}, context)).outcome, "refused");
  assert.throws(() => run.activity!({ kind: "attempt", id: "late", tool: "opaque" }));
  release();
  await new Promise(resolve => setImmediate(resolve));
  await scheduler().tick();
  assert.equal(starts, 1);
  const rows = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(rows.filter(row => row.event === "finished").map(row => [row.run, row.code, row.boot]), [[run.id, "interrupted", second.executions.boot]]);
});
