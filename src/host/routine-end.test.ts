/**
 * A routine's declared end (INV-2654): read from its file, reached by the scheduler's own records,
 * said once, and never a failure.
 */

import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AgentRegistry } from "../agents/registry.ts";
import { attachedBox } from "../box/boxes.ts";
import { ExceptionLedger, noteRoutineEnded } from "./exceptions.ts";
import { Orchestrator } from "./orchestrator.ts";
import { TurnLedger } from "./resume.ts";
import { type NamedEnd, endReached } from "./routine-end.ts";
import { routinesOf } from "./routine-kinds.ts";
import { type Scheduled, Scheduler } from "./schedule.ts";
import { SkillProvenance } from "./skill-provenance.ts";
import { parseSkillFile, skillFrom } from "./skills.ts";
import { TaskStore } from "./tasks.ts";
import { dispatchTool } from "./tools.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const file = (lines: string, body = "Look, and say what changed.") => `---\nname: Nightly check\ndescription: Use when the nightly check is due.\n${lines}\n---\n${body}\n`;
/** A skill file as the scheduler is handed it: the real parse and the real reading into a routine. */
function read(content: string, slug = "nightly-check"): Scheduled {
  const skill = skillFrom(slug, parseSkillFile(content));
  assert.ok("skill" in skill, JSON.stringify(skill));
  return routinesOf("box-1", [skill.skill]).scheduled[0]!;
}
const routine = (lines: string, slug?: string): Scheduled => read(file(lines), slug);

/** A scheduler over one ledger file and a clock a test moves; every run ends done at once. */
function host(dir: string, routines: () => Scheduled[], more: { tasks?: Map<string, string> } = {}) {
  const clock = { now: new Date("2026-12-07T22:00:00Z") };
  const ran: string[] = [], ended: NamedEnd[] = [], told: NamedEnd[] = [];
  const start = () => {
    const scheduler = new Scheduler({
      due: async () => routines(),
      run: async (_agent, _prompt, _deliver, slug) => { ran.push(`${slug} ${clock.now.toISOString().slice(0, 10)}`); return { result: "done" as const }; },
      defaultAgent: () => "ada",
      ended: end => { ended.push(end); },
      taskOver: id => more.tasks?.get(id),
      now: () => clock.now,
      path: join(dir, "schedules.jsonl"),
    });
    scheduler.endExplain = end => { told.push(end); };
    return scheduler;
  };
  /** One tick at 22:00 on each of the next `days` days. */
  const nights = async (scheduler: Scheduler, days: number) => {
    for (let n = 0; n < days; n++) {
      await scheduler.tick();
      await new Promise(resolve => setImmediate(resolve));
      clock.now = new Date(clock.now.getTime() + 86_400_000);
    }
  };
  return { clock, ran, ended, told, start, nights };
}

test("an end that cannot be read, or has no schedule to stop, is refused where it is written", () => {
  const problem = (lines: string) => { const read = skillFrom("x", parseSkillFile(file(lines))); return "problem" in read ? read.problem : ""; };
  assert.match(problem('schedule: "@daily"\nuntil: next friday'), /until must be a day such as 2026-12-13 or an instant/);
  assert.match(problem('schedule: "@daily"\nmax_runs: 0'), /max_runs must be a whole number of runs, 1 or more/);
  assert.match(problem('schedule: "@daily"\nfor: the launch task'), /for must be one task's id/);
  assert.match(problem("trigger: webhook\nuntil: 2026-12-13"), /until says when a schedule stops, and this skill has no schedule/, "an end on a routine nothing would hold to it is not silently ignored");
  assert.deepEqual(routine('schedule: "0 22 * * *"\nuntil: 2026-12-16\nmax_runs: 10\nfor: t12').end, { until: "2026-12-16", maxRuns: 10, for: "t12" });
  assert.equal(routine('schedule: "0 22 * * *"').end, undefined, "a routine that declares none has none");
});

test("until a day means through that day in the routine's own zone; until an instant means that instant", () => {
  const world = (iso: string) => ({ now: new Date(iso), runs: 0 });
  const shanghai = { end: { until: "2026-12-16" }, timezone: "Asia/Shanghai" };
  assert.equal(endReached(shanghai, world("2026-12-16T15:59:00Z")), undefined, "23:59 on the 16th in Shanghai is still the 16th");
  assert.equal(endReached(shanghai, world("2026-12-16T16:00:00Z"))?.code, "until", "midnight there is the 17th, whatever the day is in UTC");
  const instant = { end: { until: "2026-12-16T18:00:00+08:00" } };
  assert.equal(endReached(instant, world("2026-12-16T10:00:00Z")), undefined);
  assert.equal(endReached(instant, world("2026-12-16T10:00:01Z"))?.code, "until");
});

test("a routine with until runs through its last day and not after: the end is one line on its run list, said once, and survives a restart", async () => {
  const dir = tempDir("agentbox-routine-end-");
  try {
    const nightly = routine('schedule: "0 22 * * *"\ntimezone: UTC\nuntil: 2026-12-09\ndeliver: feishu:oc_ops');
    const w = host(dir, () => [nightly]);
    let scheduler = w.start();
    await w.nights(scheduler, 5);
    assert.deepEqual(w.ran, ["nightly-check 2026-12-07", "nightly-check 2026-12-08", "nightly-check 2026-12-09"], "the 7th, 8th and 9th ran; the 10th and 11th did not");
    assert.deepEqual(w.ended.map(end => [end.slug, end.code, end.value, end.deliver, end.agent]), [["nightly-check", "until", "2026-12-09", "feishu:oc_ops", "ada"]], "the end was noted once, not at each later window");
    assert.equal(w.told.length, 1, "and a person was told once");
    const lines = readFileSync(join(dir, "schedules.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { event: string; code?: string; reason?: string });
    assert.deepEqual(lines.filter(line => line.event === "ended").map(line => [line.code, line.reason]), [["until", "it was to run until 2026-12-09"]]);
    assert.equal(lines.filter(line => line.event === "skipped").length, 0, "an ended routine's windows are not skipped windows: nothing is due");
    assert.deepEqual(scheduler.runs("nightly-check", 1).map(run => [run.outcome, run.reason]), [["ended", "it was to run until 2026-12-09"]], "the run list's newest line says it ended and why");
    const status = (await scheduler.status())[0]!;
    assert.deepEqual([status.ended?.code, status.nextRun, status.upcoming, status.paused], ["until", undefined, [], false], "the page is told it ended and that nothing is coming; it is not shown as paused");
    assert.match((await scheduler.runNow("nightly-check") as { reason: string }).reason, /Nightly check has ended: it was to run until 2026-12-09\. Change the end in its file/, "and a run by hand is refused with the way to have it back");

    scheduler = w.start();
    await w.nights(scheduler, 2);
    assert.deepEqual([w.ran.length, w.ended.length, w.told.length], [3, 1, 1], "a restarted host reads the end back from the ledger: nothing runs and nobody is told again");

    // A person moves the end forward: it is running again at its next window, and reaching the new end is said again.
    nightly.end = { until: "2026-12-14" };
    await w.nights(scheduler, 2);
    assert.deepEqual(w.ran.slice(3), ["nightly-check 2026-12-14"], "the 14th ran; the 15th did not");
    assert.deepEqual(w.ended.map(end => end.value), ["2026-12-09", "2026-12-14"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("max_runs counts timed runs — not one by hand, not an observed window — and the routine ends after the last of them", async () => {
  const dir = tempDir("agentbox-routine-end-");
  try {
    const counted = routine('schedule: "0 22 * * *"\ntimezone: UTC\nmax_runs: 3');
    const w = host(dir, () => [counted]);
    const scheduler = w.start();
    counted.mode = "observe";
    await w.nights(scheduler, 2);
    assert.deepEqual([w.ran.length, scheduler.ends.runsOf("nightly-check")], [0, 0], "two observed windows ran nothing and count for nothing");
    delete counted.mode;
    assert.deepEqual(await scheduler.runNow("nightly-check"), { ok: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(scheduler.ends.runsOf("nightly-check"), 0, "a run by hand is a rehearsal");
    await w.nights(scheduler, 6);
    assert.equal(w.ran.length, 1 + 3, "three timed runs after the rehearsal, and none on the three nights after that");
    assert.deepEqual(w.ended.map(end => [end.code, end.value, end.reason]), [["max_runs", "3", "it has run 3 times, and its max_runs is 3"]]);
    assert.deepEqual([(await scheduler.status())[0]!.runsCounted, (await w.start().status())[0]!.runsCounted], [3, 3], "the count is the ledger's, so a restart has it");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a routine created under the name of one that ended by its count runs its own count from zero; a rewrite, a box that was away and a restart do not start it again (INV-2689)", async () => {
  const dir = tempDir("agentbox-routine-end-");
  try {
    // The routines are the files in the box, written there by the agent's own write_file and seen by the host as it is.
    const path = "/home/box/work/skills/nightly-check/SKILL.md", files = new Map<string, string>();
    const box = {
      readFile: async (at: string) => { const content = files.get(at); if (content === undefined) throw new Error("no such file"); return { content }; },
      writeFile: async (at: string, content: string) => { files.set(at, content); return { path: at, bytes_written: content.length }; },
    };
    let away = false;
    const w = host(dir, () => (away ? [] : [...files.values()].map(content => read(content))));
    let scheduler = w.start();
    const seen = new SkillProvenance(null);
    seen.routineBorn = slug => scheduler.created(slug);
    const context = { agent: { id: "ada", profile: { name: "Ada" } }, registry: {} as never, bus: {} as never, box, skillProvenance: seen } as unknown as Parameters<typeof dispatchTool>[2];
    const counted = 'schedule: "0 22 * * *"\ntimezone: UTC\nmode: auto\nmax_runs: 3';
    const write = async (body?: string) => assert.match((await dispatchTool("write_file", { path, content: file(counted, body) }, context)).text, /^Wrote \d+ bytes/);

    await write();
    await w.nights(scheduler, 2);
    await write("Look twice, and say what changed.");
    assert.equal(scheduler.ends.runsOf("nightly-check"), 2, "the agent rewriting a routine that is there is the same routine: its two runs are still counted");
    away = true;
    await w.nights(scheduler, 1);
    away = false;
    assert.equal(scheduler.ends.runsOf("nightly-check"), 2, "nor is a routine whose box was away for a window a new one when it is back");
    await w.nights(scheduler, 3);
    assert.deepEqual([w.ran.length, w.ended.map(end => end.reason)], [3, ["it has run 3 times, and its max_runs is 3"]], "so it ran three times and ended");

    files.delete(path);
    await w.nights(scheduler, 1);
    await write();
    scheduler = w.start(); // and the host restarts before the new routine's first window
    await w.nights(scheduler, 5);
    assert.equal(w.ran.length, 3 + 3, "the routine written under the old one's name ran at its next three windows, and not at the two after");
    assert.deepEqual(w.ended.map(end => end.reason), Array(2).fill("it has run 3 times, and its max_runs is 3"), "it ended by its own count, which was said once more");
    assert.equal(scheduler.runs("nightly-check", 50).filter(run => run.outcome === "done").length, 6, "and the name's history is all still on the run list: the first routine's runs were not taken off the ledger");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the host joins the two itself: a write its record of skill writes saw make a routine is a created line on its scheduler's ledger, in its writer's box (INV-2689, INV-2784)", () => {
  const root = tempDir("agentbox-routine-end-"), was = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  try {
    const registry = new AgentRegistry(join(root, "agents")), tokenFile = join(root, "grok.token");
    writeFileSync(tokenFile, "t\n");
    const grok = registry.attachBox(attachedBox({ name: "grok", baseUrl: "http://127.0.0.1:1", tokenFile, displayFloor: 10 }));
    const vera = registry.create({ name: "Vera", boxId: grok.id });
    const host = new Orchestrator({ registry, useBox: false, inbox: null, tasks: new TaskStore(null), turns: new TurnLedger(join(root, "turns.jsonl")) });
    const wrote = { path: "/home/box/work/skills/nightly-check/SKILL.md", agentId: "ada", agentName: "Ada", tool: "write_file" };
    host.skillProvenance.noteWrite(wrote);
    host.skillProvenance.noteWrite({ ...wrote, born: true });
    // Another box's agent makes a routine of the same name in its own box: that box's routine starts its count, not the own box's.
    host.skillProvenance.noteWrite({ ...wrote, agentId: vera.id, agentName: "Vera", born: true });
    const lines = readFileSync(join(root, "schedules.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { slug: string; event: string; box?: string });
    assert.deepEqual(lines.map(line => [line.slug, line.event, line.box]), [["nightly-check", "created", undefined], ["nightly-check", "created", grok.id]],
      "one line for the write that made it and not for the one that only wrote it; the own box's names no box, as before, and the other box's names it");
  } finally {
    if (was === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = was;
    rmSync(root, { recursive: true, force: true });
  }
});

test("a routine that is for a task ends when the task is done or dropped, with the task named as the reason; an unknown or live task ends nothing", async () => {
  const dir = tempDir("agentbox-routine-end-");
  try {
    const tasks = new Map<string, string>();
    const w = host(dir, () => [routine('schedule: "0 22 * * *"\ntimezone: UTC\nfor: t12')], { tasks });
    const scheduler = w.start();
    await w.nights(scheduler, 2);
    assert.equal(w.ran.length, 2, "while the task is open — or not on the board at all — it runs");
    tasks.set("t12", "done");
    await w.nights(scheduler, 2);
    assert.equal(w.ran.length, 2, "once the task is done it does not");
    assert.deepEqual(w.ended.map(end => [end.code, end.value, end.reason]), [["for", "t12", "the task it was for, t12, is done"]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an ended routine is one closed line on the exception list — never open, never counted on a failed run's entry", () => {
  const dir = tempDir("agentbox-routine-end-");
  try {
    const ledger = new ExceptionLedger(join(dir, "exceptions.jsonl"));
    const failed = ledger.failed({ kind: "routine", agent: "ada", subject: "nightly-check", reason: "the run failed" });
    noteRoutineEnded(ledger, { slug: "nightly-check", name: "Nightly check", agent: "ada", code: "until", value: "2026-12-09", reason: "it was to run until 2026-12-09" });
    const entries = ledger.list();
    assert.equal(entries.length, 2, "its own entry");
    const ended = entries.find(entry => entry.id !== failed.id)!;
    assert.deepEqual([ended.resolution, ended.resolvedBy, ended.attempt], ["dismissed", "host", 1], "closed by the host as it is written: nothing for a person to do");
    assert.match(ended.reason, /^Routine Nightly check ended: it was to run until 2026-12-09\. It will not run again/);
    assert.deepEqual([ledger.get(failed.id)!.resolvedAt, ledger.get(failed.id)!.attempt], [undefined, 1], "and the failure that was open is still open, as it was");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
