import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, renameSync } from "node:fs";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { Scheduler, type SchedulerDeps } from "./schedule.ts";
useTempDirCleanup();
const tick = () => new Promise(resolve => setImmediate(resolve));
const hook = { slug: "receive", name: "Receive", path: "/p" };
const listen = { ...hook, match: "notice" };
const message = (id: string) => ({ text: "notice-" + id, messageId: id, chatKey: "room" });
const never = () => new Promise<void>(() => {});
function deps(): SchedulerDeps {
  return { defaultAgent: () => "agent", path: join(tempDir("push-"), "schedule.jsonl"), due: async () => [],
    hooked: async () => [hook], listeners: async () => [listen], run: never };
}

test("queued messages survive restart and pause; admission consumes only the matched listener, once", async () => {
  const d = deps();
  const first = new Scheduler(d);
  await first.heard(message("1"));
  first.liveRunIn("routine/receive")!.activity!({ kind: "attempt", id: "opaque-1", tool: "bash" });
  for (const id of ["2", "2", "3"]) await first.heard(message(id));
  const seen: string[] = [];
  let paused = true;
  const next = new Scheduler({ ...d, listeners: async () => [{ ...listen, paused }, { ...listen, slug: "another" }],
    run: async (_, input) => { seen.push(input.match(/notice-\d/)![0]); } });
  await next.tick();
  assert.equal(seen.length, 0);
  paused = false;
  await Promise.all([next.tick(), next.tick()]);
  await tick();
  assert.deepEqual(seen, ["notice-2", "notice-3"]);
  const last = new Scheduler({ ...d, run: async () => { seen.push("duplicate"); } });
  await last.tick();
  await last.heard(message("3"));
  assert.equal(seen.length, 2);
  assert.deepEqual(last.incidents.waiting("receive").map(item => item.receipt.detail), ["opaque-1"]);
});

test("catalog outages keep webhook inputs in order, including their original wait time", async () => {
  const d = deps();
  let now = Date.parse("2026-12-16T10:00:00Z");
  d.now = () => new Date(now);
  const first = new Scheduler(d);
  await first.fireWebhook(hook, "start");
  for (const id of ["A", "A", "B"]) {
    if (id === "B") now -= 30_000; // older arrival admitted last
    assert.deepEqual(await first.fireWebhook(hook, JSON.stringify({ alertId: id }), undefined, { wait: true }), { ok: true, pending: true });
  }
  const seen: string[] = [];
  let offline = true;
  const next = new Scheduler({ ...d, hooked: async () => { if (offline) throw Error("offline"); return [hook]; },
    run: async (_, input) => { seen.push(JSON.parse(input.match(/\{"alertId":"."\}/)![0]).alertId); } });
  await next.tick();
  assert.equal(seen.length, 0);
  offline = false;
  now += 90_000;
  const [status] = await next.status();
  assert.equal(status?.pendingPushes, 2);
  assert.equal(status?.oldestPushMs, 90_000);
  await next.tick();
  await tick();
  assert.deepEqual(seen, ["A", "B"]);
  assert.equal((await next.status())[0]?.pendingPushes, undefined);
  await new Scheduler({ ...d, run: async () => { seen.push("duplicate"); } }).tick();
  assert.equal(seen.length, 2);
});

test("changing webhook subscription retires the old input durably without starting it or blocking the next", async () => {
  for (const change of ["runner", "deliver", "path", "observe"]) {
    const d = deps(), first = new Scheduler(d);
    await first.fireWebhook(hook, "start");
    await first.fireWebhook(hook, "stale-body");
    const seen: string[] = [];
    let observe = change === "observe";
    const next = new Scheduler({ ...d, defaultAgent: () => change === "runner" ? "bob" : "agent",
      hooked: async () => [{ ...hook, ...(change === "deliver" ? { deliver: "elsewhere" } : {}),
        ...(change === "path" ? { path: "/new" } : {}), ...(observe ? { mode: "observe" as const } : {}) }],
      run: async (_, input) => { seen.push(input); } });
    if (observe) { await next.tick(); observe = false; }
    await next.fireWebhook(hook, "new-body");
    await next.tick();
    await tick();
    assert.equal(seen.length, 1, change);
    assert.match(seen[0]!, /new-body/);
    assert.doesNotMatch(seen[0]!, /stale-body/);
    const reboot = new Scheduler({ ...d, run: async () => { seen.push("unexpected"); } });
    await reboot.tick();
    assert.equal(seen.length, 1);
    assert.equal(reboot.runs(hook.slug).filter(row => row.code === "subscription_changed").length, 1);
    assert.equal(reboot.stalls.of(hook.slug), undefined);
  }
});

test("a failed enqueue cannot return accepted or run the event later", async () => {
  const d = deps(), scheduler = new Scheduler(d);
  await scheduler.fireWebhook(hook, "start");
  renameSync(d.path!, d.path + ".saved");
  mkdirSync(d.path!);
  assert.equal((await scheduler.fireWebhook(hook, "next")).ok, false);
  assert.equal((await scheduler.status())[0]?.pendingPushes, undefined);
});

test("a queued webhook with a direct reply never falls through to chat delivery", async () => {
  const d = deps(), delivered: string[] = [];
  d.hooked = async () => [{ ...hook, deliver: "chat" }];
  d.runAndSay = async () => "direct";
  const first = new Scheduler(d);
  await first.fireWebhook(hook, "first");
  assert.deepEqual(await first.fireWebhook(hook, "second", undefined, { wait: true }), { ok: true, pending: true });
  const { runAndSay: _direct, ...offline } = d;
  const unavailable = new Scheduler({ ...offline, run: async () => { delivered.push("chat"); } });
  await unavailable.tick();
  assert.equal((await unavailable.status())[0]?.pendingPushes, 1);
  const next = new Scheduler({ ...d, run: async () => { delivered.push("chat"); }, runAndSay: async () => { delivered.push("direct"); return "done"; } });
  await next.tick();
  await tick();
  assert.deepEqual(delivered, ["direct"]);
});

test("editing a listener before a restart retires only the stale input; a later match still runs", async () => {
  const d = deps(), first = new Scheduler(d);
  await first.heard(message("first"));
  await first.heard(message("old"));
  const seen: string[] = [];
  const next = new Scheduler({ ...d, listeners: async () => [{ ...listen, match: "new" }], run: async (_, input) => { seen.push(input); } });
  await next.heard(message("new"));
  await next.tick();
  await tick();
  assert.equal(seen.length, 1);
  assert.match(seen[0]!, /notice-new/);
  assert.equal(next.runs(hook.slug).filter(r => r.code === "subscription_changed").length, 1);
});

test("retiring a stale input requires a successful journal write", async () => {
  const d = deps(), first = new Scheduler(d);
  await first.heard(message("first"));
  await first.heard(message("old"));
  const next = new Scheduler({ ...d, listeners: async () => [{ ...listen, chat: "new-room" }] });
  const saved = d.path + ".saved";
  renameSync(d.path!, saved);
  mkdirSync(d.path!);
  await next.tick();
  assert.equal((await next.status({ includeListeners: true })).find(s => s.kind === "message")?.pendingPushes, 1);
  assert.equal(next.runs(hook.slug).some(r => r.code === "subscription_changed"), false);
  renameSync(d.path!, d.path + ".unavailable");
  renameSync(saved, d.path!);
  await next.tick();
  assert.equal(next.runs(hook.slug).filter(r => r.code === "subscription_changed").length, 1);
});
