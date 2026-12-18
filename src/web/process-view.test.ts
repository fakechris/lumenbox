import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { routinesOf } from "../host/routine-kinds.ts";
import { processFields } from "../host/routine-process.ts";
import { recordRoutineResult, RoutineResultLedger } from "../host/routine-resolve.ts";
import { Scheduler } from "../host/schedule.ts";
import { parseSkillFile, skillFrom } from "../host/skills.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { scheduleRows, selectedHook, visibleResults } from "./process-view.ts";

useTempDirCleanup();

function step(slug: string, role: string, instruction: string) {
  const fields = processFields({ process: "Alerts", process_owners: "Ada，Max,Ada", process_role: role });
  const parsed = parseSkillFile("---\nname: " + slug + "\ndescription: Check current alerts.\nschedule: 0 8 * * *\n" + fields + "---\n" + instruction);
  const found = skillFrom(slug, parsed);
  assert.ok("skill" in found);
  return found.skill;
}

test("two runs keep the input, instruction version and outcome they started with through restart", async () => {
  let instruction = "Collect yesterday's alerts.";
  const path = join(tempDir("process-"), "schedule.jsonl");
  const make = () => new Scheduler({
    path, homeBox: () => "home", defaultAgent: () => "ada", log: () => {},
    due: async () => routinesOf("home", [step("collect", "Collector", instruction), step("judge", "Analyst", "Rank risks.")]).scheduled,
    run: async (...args) => {
      const run = args[9]!;
      assert.ok(run.source?.messageId);
      return { result: "done", said: instruction };
    }
  });
  const scheduler = make(), rows = await scheduler.status();
  assert.deepEqual(rows.map(row => row.process?.role), ["Collector", "Analyst"]);
  assert.deepEqual(rows[0]?.process?.owners, ["Ada", "Max"]);
  assert.equal((await scheduler.runNow("collect")).ok, true);
  await setImmediate();
  instruction = "Collect today's alerts.";
  assert.equal((await scheduler.runNow("collect")).ok, true);
  await setImmediate();
  const runs = make().runs("collect", 10);
  assert.deepEqual(runs.map(row => row.said), [instruction, "Collect yesterday's alerts."]);
  assert.equal(runs[1]?.process?.revision, rows[0]?.process?.revision);
  assert.notEqual(runs[0]?.process?.revision, runs[1]?.process?.revision);
  assert.notEqual(runs[0]?.source?.messageId, runs[1]?.source?.messageId);
  for (const row of runs) {
    assert.ok(row.run);
    assert.equal(row.source?.runId, row.run);
    assert.equal(row.trigger, "manual");
  }
  assert.doesNotMatch(processFields({ process: "Alerts\nagent: Max" }), /\nagent:/);
});

test("the latest result, delivery comparison and hook selection respect the routine's sandbox", () => {
  const ledger = new RoutineResultLedger(join(tempDir("process-"), "results.jsonl"));
  const rows = ["home", "east"].map(boxId => ({ slug: "watch", boxId }));
  for (const key of ["watch", "watch@east"]) {
    recordRoutineResult(ledger, { slug: "watch", said: key, agentId: key, source: { key, runId: key, messageId: key, inputDigest: "test" } });
  }
  recordRoutineResult(ledger, { slug: "watch", said: "legacy", agentId: "watch" });
  const access = { home: "home", mayReadAgent: () => true, mayReadBox: () => true };
  const visible = scheduleRows(rows, ledger.list(), access);
  assert.deepEqual(visible.map(row => (row as { lastResult?: { text: string } }).lastResult?.text), ["watch", "watch@east"]);
  assert.equal(ledger.lastFor("watch", { key: "watch" })?.text, "watch");
  assert.equal(scheduleRows(rows, ledger.list(), { ...access, mayReadBox: id => id === "home" }).length, 1);
  assert.deepEqual(scheduleRows(rows, ledger.list(), { ...access, mayReadAgent: () => false }), rows);
  assert.equal(selectedHook(rows, "watch", undefined, () => true), undefined);
  assert.equal(selectedHook(rows, "watch", "east", id => id === "home"), undefined);
  assert.equal(selectedHook(rows, "watch", "east", () => true)?.boxId, "east");
});

test("a schedule row exposes its resolved runner only if the viewer can read that agent", () => {
  const rows = [{ slug: "default", runnerId: "ada" }, { slug: "private", runnerId: "mia" }];
  const access = { home: "home", mayReadBox: () => true, mayReadAgent: (id: string) => id === "ada" };
  assert.deepEqual(scheduleRows(rows, [], access), [{ slug: "default", runnerId: "ada" }, { slug: "private" }]);
});

test("run result lookup matches the routine's box and exact execution, never an adjacent or unlinked result", () => {
  const ledger = new RoutineResultLedger(join(tempDir("process-"), "results.jsonl"));
  const write = (slug: string, key: string, runId: string, said: string) =>
    recordRoutineResult(ledger, { slug, agentId: key, said, source: { key, runId, messageId: runId, inputDigest: "test" } });
  write("watch", "watch", "first", "Home earlier");
  write("watch", "watch", "second", "Home later");
  write("watch", "watch@east", "first", "East earlier");
  recordRoutineResult(ledger, { slug: "watch", agentId: "watch", said: "Legacy with no execution reference" });
  const access = { home: "home", mayReadAgent: () => true, mayReadBox: () => true };
  const query = (args: string, as: Parameters<typeof visibleResults>[2] = access) =>
    visibleResults(new URL("http://localhost/api/schedules/results?" + args), ledger, as).results.map(entry => entry.text);
  assert.deepEqual(query("slug=watch&boxId=home&run=first&limit=1"), ["Home earlier"]);
  assert.deepEqual(query("slug=watch&boxId=east&run=first&limit=1"), ["East earlier"]);
  assert.deepEqual(query("slug=watch&run=missing"), []);
  assert.deepEqual(query("slug=watch&run="), []);
  assert.deepEqual(query("slug=other&run=first"), []);
  assert.deepEqual(query("slug=watch&boxId=east&run=first", { ...access, mayReadBox: box => box === "home" }), []);
  assert.deepEqual(query("slug=watch&run=first", { ...access, mayReadAgent: () => false }), []);
  assert.deepEqual(query("slug=watch&limit=1"), ["Legacy with no execution reference"]);
});

test("a synchronous webhook keeps a bounded result in the process history", async () => {
  const process = step("triage", "Analyst", "Check risk.").process!;
  const scheduler = new Scheduler({
    path: join(tempDir("process-event-"), "runs.jsonl"), due: async () => [],
    hooked: async () => [{ slug: "triage", name: "Triage", path: "/p", webhook: true, process }],
    defaultAgent: () => "ada", log: () => {}, run: async () => {},
    runAndSay: async () => ({ result: "done", said: "Risk\nassessed." })
  });
  const reply = await scheduler.fireWebhook({ slug: "triage" }, "event", undefined, { wait: true });
  assert.deepEqual(reply, { ok: true, said: "Risk\nassessed." });
  const row = scheduler.runs("triage")[0]!;
  assert.equal(row.trigger, "event");
  assert.equal(row.said, "Risk assessed.");
});

test("a process interrupted before the agent answers retains its original input reference", async () => {
  const path = join(tempDir("process-interrupt-"), "runs.jsonl");
  let messageId: string | undefined;
  const make = () => new Scheduler({
    path, homeBox: () => "home", defaultAgent: () => "ada", log: () => {},
    due: async () => routinesOf("home", [step("collect", "Collector", "Find alerts.")]).scheduled,
    run: async (...args) => {
      messageId = args[9]?.source?.messageId;
      await new Promise<void>(() => {});
    }
  });
  assert.ok((await make().runNow("collect")).ok);
  assert.ok(messageId);
  const row = make().runs("collect")[0]!;
  assert.equal(row.source?.messageId, messageId);
  assert.equal(row.source?.runId, row.run);
  assert.ok(row.process?.revision);
});
