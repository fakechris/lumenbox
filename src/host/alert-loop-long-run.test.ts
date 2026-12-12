/**
 * End-to-end acceptance of an organisation's unattended alert loop, part four (INV-3004): 编程处理 at length. The agent
 * writes a program in its box and runs it over many parts as one routine run; the run goes past the call budget (60)
 * and past one turn's round limit (400) into a fresh turn, because every round brings something new, and ends done.
 * The world is testing/alert-loop-world.ts; on a personal installation the same run stops at the budget (turn.test.ts).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { useTempDirCleanup } from "../testing/temp-dir.ts";
import { PROGRAMS, SOURCE, type Step, withAlertLoop } from "./testing/alert-loop-world.ts";

useTempDirCleanup();

const PARTS = 450;
const SCAN = `${PROGRAMS}/scan-logs.sh`;

test("编程处理: a routine run that writes a program and runs it over 450 log parts is not cut at 60 calls or 400 rounds while it makes progress, and ends done after the check (INV-3004)", { timeout: 120_000 }, async () => {
  await withAlertLoop(async w => {
    w.feed.set("A1", "A1 high suspicious process on web-1");
    const plan: Step[] = [
      { call: "bash", input: { command: SOURCE } },
      { call: "write_file", input: { path: SCAN, content: "#!/bin/sh\n# Scans one part of the logs for the process the alert names, and kills it where found.\ngrep -n \"$1\" /var/log/app/*.log\n" } },
      ...Array.from({ length: PARTS }, (_, n) => ({ call: "bash", input: { command: `sh ${SCAN} part-${n}` } }) as Step),
      { call: "bash", input: { command: `sh ${SCAN} A1` } },
      { call: "bash", input: { command: SOURCE } },
      ({ lastResult }) => lastResult.includes("A1")
        ? { call: "ReportRoutineOutcome", input: { outcome: "blocked", reason: "A1 still open after the scan" } }
        : { call: "ReportRoutineOutcome", input: { outcome: "done", reason: `scanned ${PARTS} parts and stopped A1` } },
      { say: "Done." },
    ];
    w.plans.push(plan);
    await w.windows(1);
    assert.equal(w.last().outcome, "done", `the run ended done: ${w.last().reason ?? ""}`);
    const ran = w.commands.filter(command => command.startsWith(`sh ${SCAN} part-`)).length;
    assert.equal(ran, PARTS, "every part was scanned by the agent's own program: past 60 calls and past 400 rounds");
    const transcript = JSON.stringify(w.registry.readTranscript(w.frontId, "routine/alert-loop-watch"));
    assert.match(transcript, /continuing in a fresh turn \(continuation 1\)/, "past the round limit as a fresh turn");
    assert.doesNotMatch(transcript, /call budget|Stopped after/i, "and never cut for its count");
    assert.equal(w.feed.has("A1"), false);
  });
});
