import { parentScope } from "./testing/recovery-owner.ts";
/** Seeded fault schedules over the existing ledgers, not a second runtime scheduler. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PendingWork, type SweepDeps } from "./pending-work.ts";
import { ForkEvents } from "./fork-events.ts";
import { keepReport } from "./fork-report.ts";
import { StepLedger } from "./resume.ts";
import { Deliveries } from "./deliveries.ts";
import { DeliveryRecovery } from "./delivery-recovery.ts";
import { appendLineDurably, readRecords } from "./jsonl.ts";
import { Outbox } from "./outbox.ts";
import { ResultChecks } from "./result-check-policy.ts";
import { TaskStore } from "./tasks.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function schedule(seed: number): string[] {
  const windows = ["refuse-delivery", "throw-before-delivery", "crash-after-delivery", "settled"];
  let state = seed >>> 0;
  for (let i = windows.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [windows[i], windows[j]] = [windows[j]!, windows[i]!];
  }
  return windows;
}

test("fixed seed gives a reproducible fault order", () => {
  assert.deepEqual(schedule(884), ["refuse-delivery", "throw-before-delivery", "crash-after-delivery", "settled"]);
});

test("dispatch refuses to proceed when its step checkpoint cannot be stored", () => {
  const root = tempDir("step-write-fault-");
  try {
    assert.throws(() => new StepLedger(root).pending("turn-1", "call-1", "bash"), /EISDIR/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const seed of [884, 42, 1, 65535]) {
  test(`seed ${seed}: across each crash window a restart-dropped fork leaves exactly one report on record, its row settled, and nothing depends on its starter being told`, async () => {
    const root = tempDir("ledger-faults-");
    try {
      for (const point of schedule(seed)) {
        const path = join(root, `${point}-work.jsonl`), events = join(root, `${point}-forks.jsonl`);
        const open = () => { const ledger = new PendingWork(path); ledger.forks = new ForkEvents(events); return ledger; };
        const ledger = open();
        const id = ledger.prepare({ data: { scope: parentScope("ada", "main") }, agentId: "ada", workId: "w1", parent: "main", child: "fork/one", brief: "source check" });
        ledger.forks!.spawned({ id, agentId: "ada", parent: "main", child: "fork/one", brief: "source check" });
        ledger.admitted(id, 1);
        const reminders: string[] = [];
        const deps = (of: PendingWork, fault: string): SweepDeps => ({
          dropForkAdmissions: () => 0, endForkTurns: () => 0, lastWordsOf: () => undefined, agentExists: () => true, jobStatus: async () => undefined, deliver: () => true,
          keep: (fork, text, settle) => keepReport({ bus: { workAttention: undefined }, pendingWork: of }, { id: fork.id, agentId: fork.agentId, parent: fork.parent, child: fork.child, status: "partial" }, text, fork.workId, (_kept, report) => {
            if (fault === "refuse-delivery" || fault === "throw-before-delivery") throw new Error("the reminder could not be kept");
            reminders.push(report);
            return { how: "queued", seq: 1 };
          }, () => {}, () => { if (fault === "crash-after-delivery") throw new Error("injected between the record and the settlement"); settle(); }),
        });
        // The window: the reminder is refused or throws, or the process dies with the report on record and the row still open.
        if (point === "crash-after-delivery") await assert.rejects(ledger.sweep(deps(ledger, point)), /injected/);
        else await ledger.sweep(deps(ledger, point));
        assert.equal(open().forks!.handedIn("ada", "main").length, 1, `${point}: the report is on record whatever became of the reminder`);
        assert.equal(open().open().length, point === "crash-after-delivery" ? 1 : 0, `${point}: a reminder that failed does not hold the row open`);
        // Fresh instances stand in for the restart.
        const again = open(), before = again.forks!.get(id)!.handed!.id;
        await again.sweep(deps(again, "settled"));
        assert.deepEqual([open().open().length, open().forks!.get(id)!.handed!.id], [0, before], `${point}: settled, and the report is the one already on record, not a second`);
        assert.ok(reminders.length <= 1, `${point}: at most one reminder`);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test("cancellation is terminal: a delayed delegation result cannot revive or overwrite it", () => {
  const root = tempDir("ledger-cancel-");
  try {
    const path = join(root, "work.jsonl");
    const ledger = new PendingWork(path);
    ledger.prepare({ data: { scope: parentScope("ada", "main") }, kind: "delegate", agentId: "ada", parent: "main", child: "job-1", brief: "source check" });
    assert.equal(ledger.commitDelegate("job-1", "aborted"), true);
    const restart = new PendingWork(path);
    assert.equal(restart.commitDelegate("job-1", "done"), false);
    assert.equal(restart.commitDelegate("job-1", "failed"), false);
    assert.deepEqual(restart.open(), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// INV-2848: every ledger tolerates a line torn by a stop in the middle of an append, except that two readers parsed
// without a try. One such line in result-checks.jsonl failed `new Orchestrator`, so the host did not start; one in
// delivery-dispositions.jsonl held every reply recovery.
test("readRecords skips a line that does not parse, says which, and reads the records around it", () => {
  const root = tempDir("ledger-torn-");
  try {
    const path = join(root, "ledger.jsonl");
    const bad: string[] = [];
    assert.deepEqual(readRecords(path, line => bad.push(String(line))), [], "no file, no records");
    appendLineDurably(path, JSON.stringify({ n: 1 }));
    appendFileSync(path, '{"n":2,"half'); // the stop: no closing brace, no newline
    appendLineDurably(path, JSON.stringify({ n: 3 })); // the next writer starts its own line
    appendFileSync(path, '{"n":4'); // and a torn tail
    assert.deepEqual(readRecords<{ n: number }>(path, (line, detail) => bad.push(`${line}: ${detail.length > 0}`)), [{ n: 1 }, { n: 3 }]);
    assert.deepEqual(bad, ["2: true", "4: true"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("result checks: a torn line is skipped with a warning and the accounts around it are kept; a line that parses and is no account still refuses", () => {
  const root = tempDir("ledger-torn-");
  try {
    const path = join(root, "result-checks.jsonl"), tasks = new TaskStore(null);
    const created = tasks.create({ title: "Install the skill", requester: "person", assigneeId: "worker", reviewerId: "reviewer", contract: { acceptance: "The approved skill is installed" } })!;
    const task = tasks.deliveryCommand(created.id, "submit", "worker", { evidence: ["/work/SKILL.md: installed"] })!.task;
    const rates = () => ({ test: { inputPerM: 1, outputPerM: 2 } });
    const checks = new ResultChecks(path, () => Date.now(), rates);
    checks.grant(task, { mode: "model", reason: "Confirm the artifact", acceptance: "The approved skill is installed", paths: [], reviewers: 1, maxRounds: 2, maxDispatches: 2, maxCalls: 3, maxMs: 60_000, maxCost: 1 }, "operator");
    const whole = readFileSync(path, "utf8");
    writeFileSync(path, `${whole}${whole.trimEnd().slice(0, 40)}\n${whole}`); // a whole record, half of one, a whole record
    const warned: string[] = [];
    const restarted = new ResultChecks(path, () => Date.now(), rates, message => warned.push(message));
    assert.ok(restarted.begin(task, ["reviewer"]).plan, "the authority granted before the torn line is still there");
    assert.equal(warned.length, 1);
    assert.match(warned[0]!, /^result-checks: line 2 of .*result-checks\.jsonl is unreadable and was skipped/);

    writeFileSync(path, `${JSON.stringify({ schema: "something-else", account: {} })}\n`);
    assert.throws(() => new ResultChecks(path, () => Date.now(), rates, () => {}), /Invalid result-check authority/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("reply recovery: a torn decision line is skipped and said once; a line that parses and is no decision still holds recovery", t => {
  const root = tempDir("ledger-torn-");
  try {
    const said: string[] = [];
    t.mock.method(console, "error", (line: unknown) => { said.push(String(line)); });
    const decisionsPath = join(root, "delivery-dispositions.jsonl");
    const at = "2026-12-10T00:00:00.000Z";
    const decision = { schema: "delivery-disposition/v1", id: "owed", phase: "discarded", delivery: { id: "owed", recoveryVersion: 1, messageId: "source", kind: "request", agentId: "agent", conversation: "main", chatKey: "feishu:room", at, before: 0 }, by: "person", at };
    writeFileSync(decisionsPath, `${JSON.stringify(decision)}\n{"schema":"delivery-disposition/v1","id":"ow\n`);
    const recovery = new DeliveryRecovery({ deliveries: new Deliveries(join(root, "deliveries.jsonl")), outbox: new Outbox(join(root, "outbox.jsonl")), decisionsPath, task: () => undefined, reply: () => "", isWorking: () => false, send: async () => {} });
    assert.doesNotThrow(() => recovery.list());
    assert.doesNotThrow(() => recovery.list());
    assert.equal(said.length, 1, said.join("\n"));
    assert.match(said[0]!, /^\[delivery\] line 2 of .*delivery-dispositions\.jsonl is unreadable and was skipped/);

    appendLineDurably(decisionsPath, JSON.stringify({ ...decision, phase: "invented" }));
    assert.throws(() => recovery.list(), /Invalid delivery disposition/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
