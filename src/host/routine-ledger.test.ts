/**
 * Two boxes, each with a routine of the same slug (INV-2756): the scheduler keeps them apart — the host's pause and
 * turning it back on, the last run, running now, the run list and the ledger on disk — and an installation's history
 * from before, whose lines name no box, stays its own box's.
 */

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseSchedule, Scheduler, type Scheduled } from "./schedule.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const every30 = (() => {
  const parsed = parseSchedule("@every 30m");
  assert.ok("schedule" in parsed);
  return parsed.schedule;
})();

const routineIn = (boxId: string): Scheduled => ({ slug: "daily-report", name: `Daily report (${boxId})`, path: "/p", schedule: every30, boxId });
const settle = () => new Promise(resolve => setImmediate(resolve));

test("two boxes' routines of one slug are two routines: pause, turn on, last run, run now and run list each their own", async () => {
  const dir = tempDir("agentbox-routine-ledger-"), path = join(dir, "schedules.jsonl");
  // The ledger as an installation with one box wrote it: no line names a box. Its routine failed and the host paused it.
  writeFileSync(path, [
    { slug: "daily-report", at: "2026-08-20T08:00:00.000Z", event: "started", agent: "ada" },
    { slug: "daily-report", at: "2026-08-20T08:01:00.000Z", event: "finished", agent: "ada", result: "failed", reason: "no data" },
    { slug: "daily-report", at: "2026-08-20T08:01:00.000Z", event: "held", by: "host", code: "consecutive_failures", reason: "failed 3 times in a row" },
  ].map(line => JSON.stringify(line)).join("\n") + "\n");

  let clock = new Date("2026-08-20T09:00:00Z");
  const ran: string[] = [];
  const make = () => new Scheduler({
    homeBox: () => "box-a",
    due: async () => [routineIn("box-a"), routineIn("box-b")],
    run: async agent => {
      ran.push(agent);
      if (agent === "bob") throw new Error("the report template is broken");
    },
    defaultAgent: boxId => (boxId === "box-b" ? "bob" : "ada"),
    now: () => clock,
    path,
  });
  const scheduler = make();
  const a = scheduler.keyOf({ slug: "daily-report", boxId: "box-a" }), b = scheduler.keyOf({ slug: "daily-report", boxId: "box-b" });
  assert.equal(a, "daily-report", "the own box's routine keeps its bare slug, so its history reads as before");
  assert.notEqual(b, a);
  const row = async (boxId: string) => (await scheduler.status()).find(entry => entry.boxId === boxId)!;

  // The pause from before the upgrade is the own box's; the other box's routine of that slug is not paused by it.
  assert.equal((await row("box-a")).hold?.code, "consecutive_failures");
  assert.equal((await row("box-a")).lastRun, "2026-08-20T08:00:00.000Z");
  assert.equal((await row("box-b")).hold, undefined);
  assert.equal((await row("box-b")).paused, false);
  assert.equal((await row("box-b")).lastRun, undefined, "each its own last run");

  // Turning on B lifts nothing of A's.
  assert.equal(scheduler.resume(b, "Bob"), false);
  assert.equal((await row("box-a")).hold?.code, "consecutive_failures");

  // A window: A is held and does not run; B runs as its own box's agent, and fails.
  await scheduler.tick();
  await settle();
  assert.deepEqual(ran, ["bob"]);
  assert.equal((await row("box-b")).lastRun, clock.toISOString());
  assert.equal((await row("box-a")).lastRun, "2026-08-20T08:00:00.000Z");

  // Run now: which of the two, unsaid, is refused; said, it is that box's routine.
  const unsaid = await scheduler.runNow("daily-report");
  assert.equal(unsaid.ok, false);
  assert.match(unsaid.ok ? "" : unsaid.reason, /More than one box/);
  const held = await scheduler.runNow("daily-report", "box-a");
  assert.match(held.ok ? "" : held.reason, /paused/, "A is the one held");
  assert.deepEqual(await scheduler.runNow("daily-report", "box-b"), { ok: true });
  await settle();
  assert.deepEqual(ran, ["bob", "bob"]);

  // A third failure in a row pauses B — B's streak, not A's.
  clock = new Date("2026-08-20T09:31:00Z");
  await scheduler.tick();
  await settle();
  assert.equal((await row("box-b")).hold?.code, "consecutive_failures");
  assert.equal((await row("box-b")).failures, 3);

  // Turning on A lifts A's pause only; A then runs at its window, and B, held, does not.
  assert.equal(scheduler.resume(a, "Ada"), true);
  assert.equal((await row("box-a")).hold, undefined);
  assert.equal((await row("box-b")).hold?.code, "consecutive_failures");
  clock = new Date("2026-08-20T10:05:00Z");
  await scheduler.tick();
  await settle();
  assert.deepEqual(ran, ["bob", "bob", "bob", "ada"]);

  // Each run list is its own routine's.
  assert.deepEqual(new Set(scheduler.runs(a).flatMap(run => (run.agent !== undefined ? [run.agent] : []))), new Set(["ada"]));
  assert.deepEqual(new Set(scheduler.runs(b).flatMap(run => (run.agent !== undefined ? [run.agent] : []))), new Set(["bob"]));
  assert.equal(scheduler.runs(b).length, 3);

  // On disk, B's lines name its box and A's lines name none, as before.
  const lines = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line) as { slug: string; box?: string; agent?: string });
  assert.ok(lines.every(line => line.slug === "daily-report"));
  assert.ok(lines.filter(line => line.agent === "bob").every(line => line.box === "box-b"));
  assert.ok(lines.filter(line => line.agent === "ada").every(line => line.box === undefined));

  // After a restart, each pause and last run is still its own routine's.
  const again = make();
  const after = await again.status();
  assert.equal(after.find(entry => entry.boxId === "box-b")?.hold?.code, "consecutive_failures");
  assert.equal(after.find(entry => entry.boxId === "box-a")?.hold, undefined);
  assert.equal(after.find(entry => entry.boxId === "box-a")?.lastRun, "2026-08-20T10:05:00.000Z");
  assert.equal(after.find(entry => entry.boxId === "box-b")?.lastRun, "2026-08-20T09:31:00.000Z");
});
