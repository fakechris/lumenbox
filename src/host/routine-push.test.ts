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
});

test("pending webhook holds its original owner and destination; independent inputs drain in order after recovery", async () => {
  const d = deps();
  const first = new Scheduler(d);
  await first.fireWebhook(hook, "start");
  for (const id of ["A", "A", "B"]) assert.deepEqual(await first.fireWebhook(hook, JSON.stringify({ alertId: id }), undefined, { wait: true }), { ok: true, pending: true });
  const seen: string[] = [];
  let agent = "other", changed = true;
  const next = new Scheduler({ ...d, defaultAgent: () => agent, hooked: async () => [changed ? { ...hook, deliver: "elsewhere" } : hook],
    run: async (_, input) => { seen.push(JSON.parse(input.match(/\{"alertId":"."\}/)![0]).alertId); } });
  await next.tick();
  agent = "agent";
  await next.tick();
  assert.equal(seen.length, 0);
  assert.equal((await next.status())[0]?.pendingPushes, 2);
  changed = false;
  await next.tick();
  await tick();
  assert.deepEqual(seen, ["A", "B"]);
  assert.equal((await next.status())[0]?.pendingPushes, undefined);
  await new Scheduler({ ...d, run: async () => { seen.push("duplicate"); } }).tick();
  assert.equal(seen.length, 2);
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
