/**
 * Structured routine outcome declaration, owed-work fork waiting via Run + work-owed,
 * and result-ledger recording when deliver is omitted (INV-2958).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { ExceptionLedger, noteRoutineEnd } from "./exceptions.ts";
import { PendingWork } from "./pending-work.ts";
import { RoutineResultLedger } from "./routine-resolve.ts";
import { runRoutine, type RoutineRunHost } from "./routine-run.ts";
import { ROUTINE_OUTCOME_TOOL, dispatchRoutineOutcome, routineOutcomeAfter, routineOutcomeToolDefinition } from "./routine-outcome.ts";
import { routineConversation } from "./routine-session.ts";
import { isRoutineSuccess } from "./run-result.ts";
import { Scheduler } from "./schedule.ts";
import { owedWorldOf, settleWork, workOfRun } from "./work-owed.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("ReportRoutineOutcome validates outcomes, requires reasons on blocked/failed, and refuses non-routine conversations", () => {
  const def = routineOutcomeToolDefinition();
  assert.equal(def.name, ROUTINE_OUTCOME_TOOL);

  assert.equal(dispatchRoutineOutcome({ outcome: "done" }, "main").isError, true, "refused outside a routine conversation");
  assert.equal(dispatchRoutineOutcome({ outcome: "done" }, "routine/daily").isError, undefined);
  assert.equal(dispatchRoutineOutcome({ outcome: "noop", reason: "nothing changed" }, "routine/daily").isError, undefined);
  assert.equal(dispatchRoutineOutcome({ outcome: "blocked", reason: "missing Feishu token" }, "routine/daily").isError, undefined);
  assert.equal(dispatchRoutineOutcome({ outcome: "failed", reason: "API returned 500" }, "routine/daily").isError, undefined);
  assert.equal(dispatchRoutineOutcome({ outcome: "blocked" }, "routine/daily").isError, true, "blocked requires a reason");
  assert.equal(dispatchRoutineOutcome({ outcome: "failed", reason: "  " }, "routine/daily").isError, true, "failed requires a non-empty reason");
  assert.equal(dispatchRoutineOutcome({ outcome: "partial" }, "routine/daily").isError, true, "unknown outcome refused");
});

test("routineOutcomeAfter reads the last valid non-error declaration in the slice", () => {
  const entries = [
    { role: "assistant", kind: "blocks", blocks: [{ type: "tool_use", id: "t1", name: ROUTINE_OUTCOME_TOOL, input: { outcome: "blocked" } }] },
    { role: "user", kind: "results", blocks: [{ type: "tool_result", tool_use_id: "t1", content: "error", is_error: true }] },
    { role: "assistant", kind: "blocks", blocks: [{ type: "tool_use", id: "t2", name: ROUTINE_OUTCOME_TOOL, input: { outcome: "blocked", reason: "auth expired" } }] },
    { role: "user", kind: "results", blocks: [{ type: "tool_result", tool_use_id: "t2", content: "recorded" }] },
  ];
  assert.deepEqual(routineOutcomeAfter(entries, 0), { outcome: "blocked", reason: "auth expired" });
  assert.equal(routineOutcomeAfter(entries, 0)?.outcome, "blocked");
  assert.equal(routineOutcomeAfter(entries.slice(0, 2), 0), undefined, "errored tool call is ignored");
});

test("runRoutine marks undeclared turns as unreported, honors structured outcomes, and writes routine-results.jsonl when deliver is omitted", async () => {
  const dir = tempDir("routine-outcome-");
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const mia = registry.create({ name: "Mia" });
    const results = new RoutineResultLedger(join(dir, "routine-results.jsonl"));
    const delivered: string[] = [];

    const makeHost = (onPrompt: (agent: string, conversation: string) => void): RoutineRunHost => ({
      registry,
      usage: { spentByTurns: () => 0 },
      bus: { workAttention: undefined, pauseOf: () => undefined, dropAdmissionsWhere: () => 0, isActive: () => false, heard: undefined } as never,
      prompt: async (agent, text, options) => {
        const conv = options.conversation ?? "main";
        registry.appendTranscript(agent, { role: "user", text, at: new Date().toISOString() }, conv);
        onPrompt(agent, conv);
      },
      settleIn: async () => {},
      delivery: () => ({
        ledger: results,
        recentChat: () => [],
        deliverToChat: async (chat, text) => { delivered.push(`${chat}: ${text}`); return { delivered: true }; },
      }),
    });

    // 1. Plain prose with NO ReportRoutineOutcome -> unreported (never done), and written to routine-results.jsonl even with deliver === undefined.
    const unreported = await runRoutine(
      makeHost((agent, conv) => {
        registry.appendTranscript(agent, { role: "assistant", text: "Blocked by missing credentials.", at: new Date().toISOString() }, conv);
      }),
      { agent: mia.id, prompt: "[scheduled] check alerts", slug: "alerts-check" }
    );
    assert.equal(unreported.result, "unreported");
    assert.deepEqual(delivered, [], "no external chat delivery when deliver is undefined");
    const unreportedRec = results.lastFor("alerts-check");
    assert.ok(unreportedRec !== undefined, "deliver === undefined still records in routine-results.jsonl");
    assert.equal(unreportedRec?.result, "unreported");
    assert.equal(unreportedRec?.verdict, "silent");
    assert.equal(unreportedRec?.text, "Blocked by missing credentials.");

    // 2. Explicit ReportRoutineOutcome(blocked) -> blocked with declared reason, recorded in routine-results.jsonl.
    const blocked = await runRoutine(
      makeHost((agent, conv) => {
        registry.appendTranscript(agent, {
          role: "assistant", kind: "blocks",
          blocks: [{ type: "tool_use", id: "o1", name: ROUTINE_OUTCOME_TOOL, input: { outcome: "blocked", reason: "Feishu token expired" } }],
          at: new Date().toISOString(),
        }, conv);
        registry.appendTranscript(agent, {
          role: "user", kind: "results",
          blocks: [{ type: "tool_result", tool_use_id: "o1", content: "Routine outcome recorded: blocked" }],
          at: new Date().toISOString(),
        }, conv);
        registry.appendTranscript(agent, { role: "assistant", text: "Cannot reach Feishu.", at: new Date().toISOString() }, conv);
      }),
      { agent: mia.id, prompt: "[scheduled] check alerts", slug: "alerts-check" }
    );
    assert.equal(blocked.result, "blocked");
    assert.equal(blocked.reason, "Feishu token expired");
    assert.equal(results.lastFor("alerts-check")?.result, "blocked");

    // 3. Explicit ReportRoutineOutcome(done) -> done.
    const done = await runRoutine(
      makeHost((agent, conv) => {
        registry.appendTranscript(agent, {
          role: "assistant", kind: "blocks",
          blocks: [{ type: "tool_use", id: "o2", name: ROUTINE_OUTCOME_TOOL, input: { outcome: "done", reason: "all 3 services healthy" } }],
          at: new Date().toISOString(),
        }, conv);
        registry.appendTranscript(agent, {
          role: "user", kind: "results",
          blocks: [{ type: "tool_result", tool_use_id: "o2", content: "Routine outcome recorded: done" }],
          at: new Date().toISOString(),
        }, conv);
        registry.appendTranscript(agent, { role: "assistant", text: "All green.", at: new Date().toISOString() }, conv);
      }),
      { agent: mia.id, prompt: "[scheduled] check alerts", slug: "alerts-check" }
    );
    assert.equal(done.result, "done");
    assert.equal(results.lastFor("alerts-check")?.result, "done");
    assert.deepEqual(delivered, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("noteRoutineEnd clears historical exceptions only on real success outcomes (done / noop)", () => {
  const dir = tempDir("routine-exc-");
  try {
    const ledger = new ExceptionLedger(join(dir, "exceptions.jsonl"));
    assert.equal(isRoutineSuccess("done"), true);
    assert.equal(isRoutineSuccess("noop"), true);
    for (const nonSuccess of ["unreported", "blocked", "partial", "failed", undefined]) {
      assert.equal(isRoutineSuccess(nonSuccess), false, `${String(nonSuccess)} is not a real success`);
    }

    noteRoutineEnd(ledger, "sync-job", "ada", "failed", "provider 503");
    assert.equal(ledger.list().filter(e => e.resolvedAt === undefined).length, 1);

    noteRoutineEnd(ledger, "sync-job", "ada", "unreported", "routine ended without calling ReportRoutineOutcome");
    assert.equal(ledger.list().filter(e => e.resolvedAt === undefined).length, 1, "unreported must not clear open exception");

    noteRoutineEnd(ledger, "sync-job", "ada", "partial", "turn budget");
    assert.equal(ledger.list().filter(e => e.resolvedAt === undefined).length, 1, "partial must not clear open exception");

    noteRoutineEnd(ledger, "sync-job", "ada", "blocked", "missing credential");
    assert.equal(ledger.list().filter(e => e.resolvedAt === undefined).length, 2, "blocked records an issue and leaves prior open");

    noteRoutineEnd(ledger, "sync-job", "ada", "noop", "nothing to sync");
    assert.equal(ledger.list().filter(e => e.resolvedAt === undefined).length, 0, "noop is a real success and resolves open routine exceptions");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a routine Run waits for its derived background Fork via work-owed before settling", async () => {
  const dir = tempDir("routine-fork-owed-");
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const mia = registry.create({ name: "Mia" });
    const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
    const results = new RoutineResultLedger(join(dir, "routine-results.jsonl"));

    let forkId: string | undefined;
    let settled = false;
    let wakeTurnDone = false;
    let activeWake: Promise<void> | undefined;

    const scheduler = new Scheduler({
      path: join(dir, "schedules.jsonl"),
      due: async () => [{ slug: "deep-check", name: "Deep Check", path: "/skills/deep-check/SKILL.md", schedule: { source: "0 * * * *", raw: "@hourly" }, agent: mia.id }],
      defaultAgent: () => mia.id,
      run: (agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, urgency, liveRun) => {
        assert.ok(liveRun !== undefined, "Scheduler passes the live Run object");
        assert.equal(liveRun.conversation, routineConversation("deep-check"));
        const host: RoutineRunHost = {
          registry,
          usage: { spentByTurns: () => 0 },
          bus: { workAttention: undefined, pauseOf: () => undefined, dropAdmissionsWhere: () => 0, isActive: () => false, heard: undefined } as never,
          owed: owedWorldOf({ pendingWork }),
          prompt: async (who, text, options) => {
            const conv = options.conversation ?? "main";
            assert.equal(options.routineRunId, liveRun.id, "routine prompt carries Run.id");
            registry.appendTranscript(who, { role: "user", text, at: new Date().toISOString() }, conv);
            // Turn 1 spawns a background fork tied to workId = Run.id and ends without reporting yet.
            forkId = pendingWork.prepare({
              agentId: who,
              kind: "fork",
              parent: conv,
              child: `fork/${conv}-1`,
              brief: "collect diagnostics",
              workId: options.routineRunId,
              data: { background: true },
            });
            registry.appendTranscript(who, { role: "assistant", text: "Dispatched background fork.", at: new Date().toISOString() }, conv);
          },
          settleIn: async () => { if (activeWake !== undefined) await activeWake; },
          delivery: () => ({ ledger: results, recentChat: () => [], deliverToChat: undefined }),
        };
        return runRoutine(host, { agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, urgency, run: liveRun }).then(end => {
          settled = true;
          return end;
        });
      },
    });

    const started = await scheduler.runNow("deep-check");
    assert.equal(started.ok, true);

    // Give turn 1 time to finish; the background fork is still open so the Run MUST NOT have settled yet.
    for (let i = 0; i < 40 && forkId === undefined; i++) await new Promise(r => setTimeout(r, 5));
    assert.ok(forkId !== undefined);
    await new Promise(r => setTimeout(r, 40));
    assert.equal(settled, false, "routine Run must stay open while derived background Fork is owed");
    assert.ok(scheduler.liveRunIn(routineConversation("deep-check")) !== undefined, "LiveRuns still holds the Run");

    // Now the background fork completes: it enqueues the wake turn (which declares ReportRoutineOutcome=done) BEFORE committing pendingWork.
    const conv = routineConversation("deep-check");
    activeWake = (async () => {
      await new Promise(r => setTimeout(r, 20));
      registry.appendTranscript(mia.id, {
        role: "assistant", kind: "blocks",
        blocks: [{ type: "tool_use", id: "o-final", name: ROUTINE_OUTCOME_TOOL, input: { outcome: "done", reason: "fork diagnostics complete" } }],
        at: new Date().toISOString(),
      }, conv);
      registry.appendTranscript(mia.id, {
        role: "user", kind: "results",
        blocks: [{ type: "tool_result", tool_use_id: "o-final", content: "Routine outcome recorded: done" }],
        at: new Date().toISOString(),
      }, conv);
      registry.appendTranscript(mia.id, { role: "assistant", text: "Diagnostics complete: 0 errors.", at: new Date().toISOString() }, conv);
      wakeTurnDone = true;
    })();
    pendingWork.commit([{ id: forkId!, how: "late" }]);

    for (let i = 0; i < 200 && !settled; i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(settled, true, "routine Run settles once derived Fork and its wake turn finish");
    assert.equal(wakeTurnDone, true);
    assert.equal(scheduler.liveRunIn(conv), undefined, "LiveRuns releases the Run after settlement");
    const last = results.lastFor("deep-check");
    assert.equal(last?.result, "done");
    assert.match(last?.text ?? "", /Diagnostics complete/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settleWork uses owedTo/owedCount to wait until owed ledger items settle", async () => {
  const dir = tempDir("settle-work-");
  try {
    const ledger = new PendingWork(join(dir, "pending-work.jsonl"));
    const id = ledger.prepare({ agentId: "mia", kind: "fork", parent: "routine/check", child: "fork/1", brief: "sub", workId: "run-42", data: { background: true } });
    const world = owedWorldOf({ pendingWork: ledger });
    let settles = 0;
    let done = false;
    const p = settleWork(world, workOfRun("run-42", "mia", "routine/check"), async () => { settles += 1; }, { onSettled: world.onSettled, pollMs: 15 }).then(() => { done = true; });
    await new Promise(r => setTimeout(r, 35));
    assert.equal(done, false);
    ledger.commit([{ id, how: "done" }]);
    await p;
    assert.equal(done, true);
    assert.ok(settles >= 2, "re-settles conversation after owed fork commits");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
