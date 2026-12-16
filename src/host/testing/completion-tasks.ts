import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as flush } from "node:timers/promises";
import { DOCKER_WORK } from "../box-paths.ts";
import { GoalGate } from "../goal-gate.ts";
import { GoalLoop } from "../goal-loop.ts";
import { newPursuit, type GoalMarker } from "../goal-mode.ts";
import { parseSchedule, Scheduler } from "../schedule.ts";
import { TaskStore } from "../tasks.ts";
import { expectDispatch, type Interruption } from "./completion-workloads.ts";

const path = join(DOCKER_WORK, "net.txt");
const evidence = [{ id: "c1", evidence: path }];
const account = { decisions: ["net in cents"], unchecked: ["tax"] };
function board(dir: string) {
  const tasks = new TaskStore(join(dir, "tasks.jsonl"));
  const artifact = join(dir, "net.txt");
  const review: GoalMarker[] = [];
  const gate = new GoalGate({
    tasks, registry: { readDurableState: () => ({ todos: [] }) as never, readTranscript: () => [] },
    bus: { sendFromUser: (_a, _text, options) => { review.push(options.goal!); return 1; }, wake: async () => {} },
    manifest: async () => existsSync(artifact) ? new Map([[path, readFileSync(artifact, "utf8")]]) : new Map(),
    notify: async () => {}, log() {},
  });
  const verify = async () => {
    assert.equal(review.length, 1);
    const correct = readFileSync(artifact, "utf8") === "374";
    const finalText = correct
      ? "Status: complete\nIntegrity: clean\nContract audit: aligned\nItem c1: proven — net 374\nNext action: none\nDecisions: consistent — checked cents"
      : "Status: incomplete\nIntegrity: clean\nContract audit: aligned\nItem c1: contradicted — wrong net\nNext action: recalculate net";
    await gate.verifierEnded({ marker: review.shift()!, how: "done", worked: true, finalText });
  };
  return { tasks, gate, verify, artifact };
}

async function goal(dir: string, cut: Interruption, phase: "unfinished" | "verifying" | "rework") {
  const first = board(dir);
  const task = first.tasks.create({ title: "net", requester: "p", assigneeId: "ada", conversation: "main",
    pursuit: { ...newPursuit({ objective: "calculate net", workId: "work" }),
      checklist: [{ id: "c1", text: "net total", check: { kind: "artifact", path } }] } })!;
  if (phase !== "unfinished") writeFileSync(first.artifact, phase === "verifying" ? "374" : "375");
  const image = await cut("host/tasks.ts", async () => {
    const claim = await first.gate.claim(task.id, "ada", evidence, account);
    assert.equal(claim.accepted, phase !== "unfinished");
    if (phase === "rework") await first.verify();
  });
  const next = board(image);
  await next.gate.rearm();
  const timers = new Set<() => void>(), wakes: GoalMarker[] = [];
  const loop = new GoalLoop({
    tasks: next.tasks, agentName: () => "Ada", busy: () => [], wakeGate: () => ({ allowed: true }),
    bus: { isActive: () => false, queuedCount: () => 0,
      sendFromUser: (_a, _text, options) => { wakes.push(options.goal!); return 1; }, wake: async () => {} },
    durableState: () => ({ plan: "net", todos: [] }), notify: async () => {}, log() {},
    schedule: fn => { timers.add(fn); return { cancel: () => timers.delete(fn) }; },
  });
  loop.rearm();
  for (const fire of [...timers]) fire();
  await flush();
  expectDispatch(wakes.length);
  assert.deepEqual(wakes.map(w => w.taskId), [task.id]);
  assert.equal(wakes[0]!.workId, "work");
  if (phase !== "verifying") writeFileSync(next.artifact, String(401 - 27));
  assert.ok((await next.gate.claim(task.id, "ada", evidence, account)).accepted);
  await next.verify();
  const last = board(image);
  assert.equal(await last.gate.rearm(), 0);
  const done = last.tasks.get(task.id)!;
  assert.equal(done.pursuit?.status, "complete");
  assert.equal(done.pursuit.lastVerdict?.passed, true);
  assert.equal(done.status, "review");
}

async function scheduled(dir: string, cut: Interruption, once: boolean) {
  const parsed = parseSchedule(once ? "@at 2026-12-08T09:00:00Z" : "@every 30m");
  assert.ok("schedule" in parsed);
  const skill = { slug: "net", name: "Net", path: "/p", schedule: parsed.schedule };
  let now = new Date("2026-12-08T09:00:10Z");
  const ran: string[] = [];
  const start = (root: string, initial = false) => new Scheduler({
    path: join(root, "runs.jsonl"), due: async () => [skill], now: () => now, defaultAgent: () => "ada", log() {},
    busy: () => once && initial ? { code: "member_paused", text: "paused" } : undefined,
    run: async () => {
      if (initial) return new Promise<void>(() => {});
      ran.push(now.toISOString());
      return { result: "done" };
    },
  });
  const image = await cut("host/routine-ledger.ts", async () => {
    const first = start(dir, true);
    await first.tick();
    now = new Date("2026-12-08T09:02:10Z");
    await first.tick();
  });
  const next = start(image);
  now = new Date("2026-12-08T09:05:10Z");
  await next.tick();
  await flush();
  assert.equal(ran.length, once ? 1 : 0);
  now = new Date("2026-12-08T09:35:10Z");
  await next.tick();
  await flush();
  expectDispatch(ran.length);
  await start(image).tick();
  await flush();
  assert.equal(ran.length, 1);
  assert.ok(next.runs("net", 10).some(r => r.outcome === "done"));
}

async function webhook(dir: string, cut: Interruption) {
  const hook = { slug: "watch", name: "Watch", path: "/p", webhook: true };
  let deliveries = 0, turns = 0, first = "";
  const open = (root: string) => new Scheduler({
    path: join(root, "runs.jsonl"), due: async () => [], hooked: async () => [hook], defaultAgent: () => "ada", log() {},
    run: async () => {}, runAndSay: async (_a, prompt, _scope, _slug, run) => {
      assert.ok(run?.incident);
      if (++turns === 1) first = run.id;
      else assert.match(prompt, /net 374/);
      const sent = await run.incident.send("target", "net", "progress", async () => { deliveries++; return { delivered: true }; });
      assert.ok(sent.delivered);
      return { result: turns === 1 ? "failed" : "done", said: "processed" };
    },
  });
  const request = (s: Scheduler) => s.fireWebhook(hook, JSON.stringify({ alertId: "A" }), undefined, { wait: true });
  const initial = open(dir);
  await request(initial);
  const image = await cut("host/routine-ledger.ts", async () => {
    initial.incidents.child(first, "audit", "done", "net 374");
    initial.incidents.child(first, "tax", "done", "tax 27");
  });
  await request(open(image));
  expectDispatch(turns - 1);
  await request(open(image));
  assert.equal(turns, 2);
  assert.equal(deliveries, 1);
}

export const tasks = {
  "missing artifact": (dir: string, cut: Interruption) => goal(dir, cut, "unfinished"),
  "interrupted verifier": (dir: string, cut: Interruption) => goal(dir, cut, "verifying"),
  "rejected total": (dir: string, cut: Interruption) => goal(dir, cut, "rework"),
  "paused one-shot": (dir: string, cut: Interruption) => scheduled(dir, cut, true),
  "next interval": (dir: string, cut: Interruption) => scheduled(dir, cut, false),
  "webhook retry": webhook,
};
