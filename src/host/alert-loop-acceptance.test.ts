/**
 * End-to-end acceptance of an organisation's unattended alert loop, part one (INV-3004, after INV-2999..3003):
 * continuous monitoring, judgment, programming in the box, review of the fix, and the next round.
 *
 * The person's acceptance: 持续监控、复杂判断、编程处理、结果复核、异常求助、失败恢复和下一轮自动运行. This file holds
 * 持续监控, 复杂判断, 编程处理 and 结果复核; alert-loop-recovery.test.ts holds 异常求助, 失败恢复 and 下一轮自动运行;
 * alert-loop-incident.test.ts holds the 2026-12-11 incident's shapes and the long program run. The world they share is
 * testing/alert-loop-world.ts: the real host loop, a scripted model and a file for an alert source.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { useTempDirCleanup } from "../testing/temp-dir.ts";
import type { ScriptedReply } from "./scenario.ts";
import { PROGRAMS, SOURCE, STATE_FILE, type Step, type World, withAlertLoop } from "./testing/alert-loop-world.ts";

useTempDirCleanup();

const FIX = `${PROGRAMS}/free-disk.sh`;

/** The run the agent makes for a window with real alerts it can fix: read, judge, write the program, run it, check it held, declare. */
function fixRun(fixed: string[], noise: string[], declared: (rechecked: string) => ScriptedReply): Step[] {
  let rechecked = "";
  return [
    { call: "bash", input: { command: SOURCE } },
    { call: "write_file", input: { path: FIX, content: "#!/bin/sh\n# Frees the disk an alert names: old logs rotated and compressed.\nlogrotate -f /etc/logrotate.d/app\n" } },
    ...fixed.map(alert => ({ call: "bash", input: { command: `sh ${FIX} ${alert}` } }) as Step),
    { call: "bash", input: { command: SOURCE } },
    ({ lastResult }) => {
      rechecked = lastResult; // what the source says after the fix: the only thing the outcome is decided on
      return { call: "write_file", input: { path: STATE_FILE, content: [...fixed.map(alert => `${alert}: act — ran free-disk.sh; ${rechecked.includes(alert) ? "still open" : "gone after the fix"}`), ...noise.map(alert => `${alert}: noise — scanner`)].join("\n") } };
    },
    () => declared(rechecked),
    { say: "Handled." },
  ];
}

/** Declares done only when the source no longer shows the fixed alerts: what the fix is checked against. */
const doneIfGone = (fixed: string[]) => (rechecked: string): ScriptedReply =>
  fixed.some(alert => rechecked.includes(alert))
    ? { call: "ReportRoutineOutcome", input: { outcome: "blocked", reason: `the fix did not hold: ${fixed.filter(alert => rechecked.includes(alert)).join(", ")} still open` } }
    : { call: "ReportRoutineOutcome", input: { outcome: "done", reason: `fixed ${fixed.join(", ")}` } };

const noopRun = (alerts: string[]): Step[] => [
  { call: "bash", input: { command: SOURCE } },
  { call: "write_file", input: { path: STATE_FILE, content: alerts.map(alert => `${alert}: noise — known scanner`).join("\n") } },
  { call: "ReportRoutineOutcome", input: { outcome: "noop", reason: `only noise: ${alerts.join(", ")}` } },
  { say: "Nothing to act on." },
];

const outcomes = (w: World) => w.runs().map(run => run.outcome);

test("持续监控 · 复杂判断 · 编程处理 · 结果复核: windows run back to back, the cursor moves only on done or noop, a missed window is caught up, and a fix that does not hold is never done (INV-3004)", { timeout: 60_000 }, async () => {
  await withAlertLoop(async w => {
    // 复杂判断 + 编程处理: a window with one real alert and one noise alert. The agent writes a program in its box and runs it.
    w.feed.set("A1", "A1 high disk full on web-1");
    w.feed.set("A2", "A2 low port scan from 203.0.113.7");
    w.plans.push(fixRun(["A1"], ["A2"], doneIfGone(["A1"])));
    await w.windows(1);
    assert.match(w.openings[0]!, /found something new\. It said: 2 new alerts: A1 A2/, "the host's check told the run what is new");
    assert.deepEqual([w.last().outcome, w.last().check], ["done", "changed"]);
    assert.ok(w.files.get(FIX)?.includes("logrotate"), "the program the agent wrote is in its box");
    assert.ok(w.commands.includes(`sh ${FIX} A1`), "and it ran it on the real alert only");
    assert.ok(!w.commands.includes(`sh ${FIX} A2`), "the noise alert was judged, not acted on");
    assert.match(w.files.get(STATE_FILE) ?? "", /A1: act .* gone after the fix\nA2: noise/);
    assert.equal(w.feed.has("A1"), false);

    // 持续监控: nothing new for three windows — no turn, one "unchanged" line each.
    await w.windows(3);
    assert.deepEqual(outcomes(w).slice(-3), ["unchanged", "unchanged", "unchanged"]);
    assert.equal(w.openings.length, 1);

    // 复杂判断: only noise this window — the run says so as noop.
    w.feed.set("A3", "A3 low port scan from 198.51.100.9");
    w.plans.push(noopRun(["A3"]));
    await w.windows(1);
    assert.equal(w.last().outcome, "noop");

    // 结果复核: a real alert whose fix does not hold. The agent checks, sees it still open, and does not declare done.
    w.fixHolds.value = false;
    w.feed.set("A4", "A4 high disk full on db-1");
    w.plans.push(fixRun(["A4"], [], doneIfGone(["A4"])));
    await w.windows(1);
    assert.equal(w.last().outcome, "blocked", "a fix that did not hold is not done");
    assert.match(w.last().reason ?? "", /did not hold: A4 still open/);
    assert.equal(w.feed.has("A4"), true);

    // The cursor did not move past A4: the next window runs although the check finds nothing new, and is told A4 is still owed.
    w.fixHolds.value = true;
    w.plans.push(fixRun(["A4"], [], doneIfGone(["A4"])));
    await w.windows(1);
    assert.match(w.openings.at(-1)!, /An earlier run of this routine was started because its check found something new \(it said: 1 new alerts: A4\), and that run did not finish/);
    assert.equal(w.last().outcome, "done");
    await w.windows(1);
    assert.equal(w.last().outcome, "unchanged", "done moves the cursor: the window after it is quiet");

    // 持续监控: the host is down for an hour and two alerts arrive meanwhile. The windows it missed are said, as one line on the
    // run list, and the next window's check finds both alerts: the script's cursor is where the last handled run left it.
    w.down(60 * 60_000);
    w.feed.set("A5", "A5 high disk full on web-2");
    w.feed.set("A6", "A6 low port scan from 192.0.2.4");
    await w.windows(1, 60_000);
    assert.deepEqual([w.last().outcome, w.last().code], ["skipped", "host_down"]);
    assert.match(w.last().reason ?? "", /4 windows passed since 2026-12-11 02:15Z and were not run/);
    w.plans.push(fixRun(["A5"], ["A6"], doneIfGone(["A5"])));
    await w.windows(1, 14 * 60_000);
    assert.match(w.openings.at(-1)!, /It said: 2 new alerts: A5 A6/, "caught up: both alerts that arrived while it was down");
    assert.equal(w.last().outcome, "done");
    assert.equal(w.ledger.list().filter(entry => entry.kind === "routine" && entry.resolvedAt === undefined).length, 0, "nothing is left on the exception list");
  });
});
