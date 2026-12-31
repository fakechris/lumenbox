import assert from "node:assert/strict";
import { routinesOf } from "./routine-kinds.ts";
import { test } from "node:test";
import { useTempDirCleanup } from "../testing/temp-dir.ts";
import { alertLoopRoutine, SKILL_DIR, withAlertLoop } from "./testing/alert-loop-world.ts";

useTempDirCleanup();

test("INV-3008: a read-only run can ask for help but cannot execute, write, delegate or send", async () => {
  const routine = alertLoopRoutine("", "read-only");
  const projection = routinesOf("box", [routine.skill]);
  assert.equal(projection.scheduled[0]!.handling, "read-only");
  assert.deepEqual(projection.hooked[0]!.allowedTools, routine.skill.allowedTools);
  routine.files[SKILL_DIR + "/source.sh"] = "printf 'A from the installed command\\n'";
  await withAlertLoop(async w => {
    w.feed.set("A", "A high");
    const rejected: string[] = [];
    w.plans.push([
      { call: "read_file", input: { path: "/home/box/work/.lumenbox/routine-state/alert-loop-watch/current" } },
      ({ lastResult }) => { assert.match(lastResult, /A from the installed command/); return { call: "bash", input: { command: "echo marker" } }; },
      ({ lastResult }) => { rejected.push(lastResult); return { call: "write_file", input: { path: SKILL_DIR + "/proof", content: "marker" } }; },
      ({ lastResult }) => { rejected.push(lastResult); return { call: "Fork", input: { task: "write a file" } }; },
      ({ lastResult }) => { rejected.push(lastResult); return { call: "SendRoutineMessage", input: { text: "marker" } }; },
      ({ lastResult }) => { rejected.push(lastResult); return { call: "ReportRoutineOutcome", input: { outcome: "blocked", needsHuman: "risk", question: "The destination changed. Is the replacement correct?" } }; },
      { say: "Blocked." },
    ]);
    await w.windows(1);
    assert.equal(w.last().code, "help_risk");
    assert.equal(rejected.length, 4);
    for (const response of rejected) assert.match(response, /unavailable|outside the tools this run was started with/);
    // bash is in this routine's `allowed-tools`; read-only handling left it out. The refusal must not say the routine did not declare it.
    assert.doesNotMatch(rejected[0]!, /declares/);
    assert.match(rejected[0]!, /bash is outside the tools this run was started with .*`handling: read-only` leaves out/);
    assert.ok(!w.commands.some(command => command.includes("echo marker")));
    assert.ok(!w.files.has(SKILL_DIR + "/proof"));
  }, { routine });
});

test("INV-3009: a cold trial never consumes a real alert, even with the trial ID", async () => {
  await withAlertLoop(async w => {
    await w.windows(1);
    w.feed.set("trial-only", "trial-only first real alert");
    w.plans.push([{ call: "ReportRoutineOutcome", input: { outcome: "done" } }, { say: "Done." }]);
    await w.windows(2);
    assert.deepEqual(w.runs().map(run => run.outcome), ["unchanged", "done", "unchanged"]);
  });
});

test("a scheduled task can follow its own instructions without file access (INV-3980)", async () => {
  const routine = alertLoopRoutine("", "read-only");
  routine.skill.allowedTools = ["ReportRoutineOutcome"];
  await withAlertLoop(async w => {
    w.feed.set("A", "A high");
    w.plans.push([
      { call: "read_file", input: { path: SKILL_DIR + "/source.sh" } },
      ({ lastResult }) => {
        assert.match(lastResult, /unavailable|outside the tools this run was started with/);
        return { call: "ReportRoutineOutcome", input: { outcome: "done", reason: "Reviewed A", alertIds: ["A"] } };
      },
      { say: "Reviewed A." },
    ]);
    await w.windows(1);
    assert.match(w.openings[0]!, /Look at what is open and deal with what is new/);
    assert.doesNotMatch(w.openings[0]!, /Read .+SKILL\.md/);
    assert.equal(w.last().outcome, "done");
  }, { routine });
});
