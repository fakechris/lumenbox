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
  new StepLedger(path).pending("routine/watch", "tool", "write_file");
  renameSync(path, saved);
  mkdirSync(path);
  const retry = () => recoveryTurns(turns(), new StepLedger(path)).map(t => t.id);
  assert.deepEqual(retry(), ["main"]);
  assert.equal(turns().left().length, 2);
  rmdirSync(path);
  renameSync(saved, path);
  assert.deepEqual(retry(), ["main"]);
  assert.deepEqual(turns().left().map(t => t.id), ["main"]);
  assert.deepEqual(new StepLedger(path).stepsOf("routine/watch").open, []);
});
