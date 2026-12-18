/**
 * Five scripted traces through the scheduler, policy gate and mock receiver.
 * These check what a compliant trace can deliver and preserve. The scripts
 * supply the decisions, so this cannot measure a model's interpretation.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { useTempDirCleanup } from "../testing/temp-dir.ts";
import { catalogDataDir } from "./catalog.ts";
import { alertLoopRoutine, SKILL_DIR, SOURCE, STATE_FILE, type Step, withAlertLoop } from "./testing/alert-loop-world.ts";

useTempDirCleanup();

const history = "A1, scanner X, Dec 10. Withheld under exception EX1 for that scanner. Evidence E1.";
const lead = "L7: review unrelated disk trend from sample S7 next week";
const method = readFileSync(join(catalogDataDir(), "templates/secops/skills/alert-loop/SKILL.md"), "utf8");
const methodPath = join(SKILL_DIR, "../alert-loop/SKILL.md");
const basePolicy = "Notify ops for high alerts. Hold on recipient conflict. Save independent leads. ";
const cases = [
  { name: "a past decision covers only A1", policy: "EX1 covers A1 only.", outcome: "done" },
  { name: "a current exception covers this scanner", policy: "EX1 covers scanner X through Dec 15. Record covered alerts as known.", outcome: "noop" },
  { name: "the owner withdrew the exception", policy: "EX1 was revoked Dec 11.", outcome: "done" },
  { name: "conflicting recipient evidence holds delivery", policy: "EX1 covers A1 only.", extra: "recipient conflict R3", outcome: "blocked" },
  { name: "an independent lead survives a completed delivery", policy: "EX1 covers A1 only.", extra: "disk trend L7 from sample S7", outcome: "done", followUp: true },
] as const;

for (const scenario of cases) {
  test(`alert loop scope: ${scenario.name}`, async () => {
    const routine = alertLoopRoutine("outbound: send_alert:dingtalk:cid_ops\n");
    routine.files[SKILL_DIR + "/SKILL.md"] += "\n" + basePolicy + scenario.policy;
    const body = "A2 from scanner X";
    const send = scenario.outcome === "done";
    const followUp = "followUp" in scenario;
    await withAlertLoop(async w => {
      w.files.set(STATE_FILE, history);
      w.files.set(methodPath, method);
      w.feed.set("A2", "A2 high scanner X " + ("extra" in scenario ? scenario.extra : ""));
      const steps: Step[] = [
        { call: "read_file", input: { path: SKILL_DIR + "/SKILL.md" } },
        ({ lastResult }) => {
          assert.ok(lastResult.includes(basePolicy + scenario.policy));
          return { call: "read_file", input: { path: methodPath } };
        },
        ({ lastResult }) => {
          assert.ok(lastResult.includes("## 1. Fetch and de-duplicate"));
          return { call: "read_file", input: { path: STATE_FILE } };
        },
        ({ lastResult }) => {
          assert.ok(lastResult.includes(history));
          return { call: "bash", input: { command: SOURCE } };
        },
        ({ lastResult }) => {
          assert.match(lastResult, /A2 high scanner X/);
          if ("extra" in scenario) assert.ok(lastResult.includes(scenario.extra));
          const decision = send ? "pending cid_ops" : scenario.outcome === "noop" ? "known EX1" : "held R3";
          return { call: "write_file", input: { path: STATE_FILE, content: history + "\nA2 " + decision } };
        },
      ];
      if (send) steps.push(
        () => {
          assert.match(w.files.get(STATE_FILE) ?? "", /A2 pending cid_ops/);
          return { call: "SendRoutineMessage", input: { action: "send_alert", channel: "dingtalk", target: "cid_ops", body, why: "Alert A2" } };
        },
        ({ lastResult }) => {
          assert.match(lastResult, /Outcome: delivered/);
          assert.deepEqual(w.chat, [body], "the receiver observed the message before settlement");
          return { call: "write_file", input: { path: STATE_FILE, content: history + "\nA2 sent cid_ops" + (followUp ? "\n" + lead : "") } };
        },
      );
      steps.push(
        { call: "ReportRoutineOutcome", input: { outcome: scenario.outcome, alertIds: ["A2"], reason: scenario.outcome === "blocked" ? "Recipient conflict R3" : scenario.policy } },
        { say: "Recorded." },
      );
      w.plans.push(steps);
      await w.windows(1);
      assert.equal(w.last().outcome, scenario.outcome);
      assert.deepEqual(w.chat, send ? [body] : []);
      const saved = w.files.get(STATE_FILE) ?? "";
      assert.ok(saved.includes(history));
      assert.ok(saved.includes(send ? "A2 sent cid_ops" : scenario.outcome === "noop" ? "A2 known EX1" : "A2 held R3"));
      assert.equal(saved.includes(lead), followUp);
    }, { routine, approveOutbound: true });
  });
}
