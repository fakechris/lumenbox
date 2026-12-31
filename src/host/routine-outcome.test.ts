/**
 * Structured routine outcome declaration, owed-work fork waiting via Run + work-owed,
 * and result-ledger recording when deliver is omitted (INV-2958).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { routinePolicy, historicalState, historicalRecall, runBoundary } from "./routine-authority.ts";
import { RoutineGrantLedger, routineContentHash } from "./routine-grants.ts";
import { ExceptionLedger, noteRoutineEnd } from "./exceptions.ts";
import { PendingWork } from "./pending-work.ts";
import { RoutineResultLedger } from "./routine-resolve.ts";
import { runRoutine, type RoutineRunHost } from "./routine-run.ts";
import { hostExtrasForTurn } from "./routine-outbound.ts";
import { quietRoutineEnd, resolveTurnWorkId, ROUTINE_OUTCOME_TOOL, type RoutineRunMarks, dispatchRoutineOutcome, routineOutcomeToolDefinition } from "./routine-outcome.ts";
import { routineConversation } from "./routine-session.ts";
import { isRoutineSuccess } from "./run-result.ts";
import { Scheduler } from "./schedule.ts";
import { owedWorldOf, settleWork, workOfRun } from "./work-owed.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("a resumed routine rebuilds only its own history and marks memory without changing the stored fact", () => {
  const entries = [
    { role: "user" as const, text: "old instruction", at: "", turnId: "past", routineRunId: "old" },
    { role: "user" as const, text: "trigger", at: "", turnId: "parent", routineRunId: "current" },
    { role: "assistant" as const, text: "parent evidence", at: "", turnId: "parent" },
    { role: "user" as const, text: "fork result", at: "", turnId: "wake", routineRunId: "current" },
  ];
  assert.deepEqual(entries.slice(runBoundary(entries, "current")).map(e => e.text), ["trigger", "parent evidence", "fork result"]);
  assert.equal(runBoundary(entries, "new"), entries.length);
  const fact = { at: "", kind: "fact" as const, text: "Use the old relay", policyGeneration: "v1" };
  const sources = [{ policyGeneration: "v2" }, { policyGeneration: "v1" }, {}];
  const records = sources.map(s => ({ text: fact.text, at: "", kind: fact.kind, ...s }));
  const projection = historicalRecall({ records, omitted: 0, excluded: 0, method: "empty" }, "v2");
  const notes = sources.map(s => ({ name: "cursor", value: "000123", at: "", partial: false, ...s }));
  const checkpoints = historicalState({ checkpoints: notes }, "v2").checkpoints!;
  for (const rows of [projection.records, checkpoints]) {
    assert.equal(rows[0]!.policyLabel, undefined);
    assert.match(rows[1]!.policyLabel!, /prior policy v1/);
    assert.match(rows[2]!.policyLabel!, /prior policy legacy/);
  }
  assert.ok(checkpoints.every(c => c.value === "000123" && c.name === "cursor"));
  assert.ok(projection.records.every(r => r.text === fact.text));
  assert.equal(fact.text, "Use the old relay");
});

test("policy inspection returns the offered snapshot without declaring an outcome, and grants change its generation", async () => {
  const slug = "daily", agentId = "agent-a", boxId = "box-a";
  const dir = tempDir("policy-");
  const ledger = new RoutineGrantLedger({ path: join(dir, "grants.jsonl") });
  const files = { "SKILL.md": "daily" }, contentHash = routineContentHash(files);
  const declared = [{ action: "post_update" as const, channel: "feishu", target: "ops" }];
  const run: RoutineRunMarks = { state: "taken", hostOutbound: true, routineSlug: slug };
  const read = async (tool = "read_file") => (await routinePolicy(run, agentId, boxId, {
    routineOutbound: { declared: async () => declared, resolve: async () => ({ slug, boxId, contentHash, declared, dir, files }) },
    policy: { checkRoutineOutbound: check => ledger.verify(check) },
  })).describe([{ name: ROUTINE_OUTCOME_TOOL }, { name: tool }]);
  const initial = await read();
  assert.match(initial.text, /requires owner approval/);
  run.previousAuthority = { ...initial.stamp, host: "different build" };
  const disconnected = await read("UseMcpTool");
  assert.equal(disconnected.stamp.generation, initial.stamp.generation);
  assert.doesNotMatch(disconnected.text, /Permissions changed/);
  assert.match(disconnected.text, /UseMcpTool/);
  run.toolScope = ["read_file"];
  assert.notEqual((await read()).stamp.generation, initial.stamp.generation);
  delete run.toolScope;
  ledger.approve({ agentId, slug, grants: declared, contentHash, by: "user:owner" });
  run.authority = await read();
  assert.notEqual(run.authority.stamp.generation, initial.stamp.generation);
  assert.match(run.authority.text, /Permissions changed since the previous run: routes/);
  assert.match(run.authority.text, /"ops"\] approved/);
  assert.doesNotMatch(run.authority.text, /\bbash\b/);
  const inspect = () => dispatchRoutineOutcome({ outcome: "inspect" }, routineConversation(slug), () => run);
  assert.deepEqual(inspect(), { text: run.authority.text });
  assert.equal(run.declared, undefined);
  run.state = "ended";
  assert.ok(inspect().isError);

  // Grant records that cannot be read are said as such, never as an approval a person could give (INV-3117).
  const corrupt = join(dir, "corrupt.jsonl");
  writeFileSync(corrupt, "{\"kind\":\"routine-grant-appr\n");
  const unreadable = new RoutineGrantLedger({ path: corrupt });
  const view = (await routinePolicy({ state: "taken", hostOutbound: true, routineSlug: slug }, agentId, boxId, {
    routineOutbound: { declared: async () => declared, resolve: async () => ({ slug, boxId, contentHash, declared, dir, files }) },
    policy: { checkRoutineOutbound: check => unreadable.verify(check) },
  })).describe([{ name: ROUTINE_OUTCOME_TOOL }]);
  assert.match(view.text, /"ops"\] cannot be verified/);
  assert.match(view.text, /grant records cannot be verified/);
  assert.doesNotMatch(view.text, /requires owner approval|require approval/);
  assert.notEqual(view.stamp.generation, initial.stamp.generation, "a different fact from 'not yet approved'");
});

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

test("the last valid declaration made while the run is going is the one its Run keeps; a refused call records nothing (INV-2973)", () => {
  const run: RoutineRunMarks = { state: "taken" };
  const runOf = () => run;
  assert.equal(dispatchRoutineOutcome({ outcome: "blocked" }, "routine/daily", runOf).isError, true);
  assert.equal(run.declared, undefined, "a refused call is no declaration");
  assert.equal(quietRoutineEnd(run), false);
  dispatchRoutineOutcome({ outcome: "noop", reason: "No changes" }, "routine/daily", runOf);
  assert.equal(quietRoutineEnd(run), true);
  assert.equal(quietRoutineEnd({ ...run, deliveryHolds: new Map([["notice", "unconfirmed"]]) }), false);
  assert.equal(quietRoutineEnd({ ...run, parked: { draftId: "draft", reason: "Approval required" } }), false);
  assert.equal(quietRoutineEnd({ ...run, failedDeliveries: new Map([["notice", "Not sent"]]) }), false);
  assert.equal(quietRoutineEnd({ ...run, state: "ended" }), false);
  dispatchRoutineOutcome({ outcome: "blocked", reason: "auth expired" }, "routine/daily", runOf);
  assert.deepEqual(run.declared, { outcome: "blocked", reason: "auth expired" });
  assert.equal(quietRoutineEnd(run), false);
  run.state = "ended";
  const late = dispatchRoutineOutcome({ outcome: "done" }, "routine/daily", runOf);
  assert.match(late.text, /counts for no run/);
  assert.deepEqual(run.declared, { outcome: "blocked", reason: "auth expired" }, "a run that ended keeps its ending");
});

test("runRoutine marks undeclared turns as unreported, honors structured outcomes, and writes routine-results.jsonl when deliver is omitted", async () => {
  const dir = tempDir("routine-outcome-");
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const mia = registry.create({ name: "Mia" });
    const results = new RoutineResultLedger(join(dir, "routine-results.jsonl"));
    const delivered: string[] = [];

    let live: RoutineRunMarks = { state: "taken" };
    const fresh = () => { live = Object.assign({ state: "taken" as const }, { id: "run-42", key: "alerts-check" }); return live as never; };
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
      { agent: mia.id, prompt: "[scheduled] check alerts", slug: "alerts-check", run: fresh() }
    );
    assert.equal(unreported.result, "unreported");
    assert.deepEqual(delivered, [], "no external chat delivery when deliver is undefined");
    const unreportedRec = results.lastFor("alerts-check");
    assert.ok(unreportedRec !== undefined, "deliver === undefined still records in routine-results.jsonl");
    assert.equal(unreportedRec.source?.runId, "run-42");
    assert.match(unreportedRec.source?.inputDigest ?? "", /^[a-f0-9]{64}$/);
    assert.ok(unreportedRec.source?.messageId);
    assert.equal(unreportedRec?.result, "unreported");
    assert.equal(unreportedRec?.verdict, "silent");
    assert.equal(unreportedRec?.text, "Blocked by missing credentials.");

    // 2. Explicit ReportRoutineOutcome(blocked) -> blocked with declared reason, recorded in routine-results.jsonl.
    const blocked = await runRoutine(
      makeHost((agent, conv) => {
        dispatchRoutineOutcome({ outcome: "blocked", reason: "Feishu token expired" }, conv, () => live);
        registry.appendTranscript(agent, { role: "assistant", text: "Cannot reach Feishu.", at: new Date().toISOString() }, conv);
      }),
      { agent: mia.id, prompt: "[scheduled] check alerts", slug: "alerts-check", run: fresh() }
    );
    assert.equal(blocked.result, "blocked");
    assert.equal(blocked.reason, "Feishu token expired");
    assert.equal(results.lastFor("alerts-check")?.result, "blocked");

    // 3. Explicit ReportRoutineOutcome(done) -> done.
    const done = await runRoutine(
      makeHost((agent, conv) => {
        dispatchRoutineOutcome({ outcome: "done", reason: "all 3 services healthy" }, conv, () => live);
        registry.appendTranscript(agent, { role: "assistant", text: "All green.", at: new Date().toISOString() }, conv);
      }),
      { agent: mia.id, prompt: "[scheduled] check alerts", slug: "alerts-check", run: fresh() }
    );
    assert.equal(done.result, "done");
    assert.equal(results.lastFor("alerts-check")?.result, "done");
    assert.deepEqual(delivered, []);

    // Only a scheduled always-to-main run may replace a missing report with a host status.
    const notices: string[] = [];
    const runWindow = (deliver: string, deliverWhen: "always" | "changed", how: "unreported" | "help" | "done" | "empty" | "failed") => {
      const host = makeHost((agent, conv) => {
        if (how === "help") live.declared = { outcome: "blocked", needsHuman: "input" };
        if (how === "failed") live.declared = { outcome: "failed", reason: "private failure" };
        if (how === "done" || how === "empty") live.declared = { outcome: "done" };
        if (how !== "empty") registry.appendTranscript(agent, { role: "assistant", text: how === "done" ? "report" : "private draft", at: new Date().toISOString() }, conv);
      });
      host.mainReport = (_, text) => { notices.push(text); return { delivered: true }; };
      return runRoutine(host, { agent: mia.id, prompt: "[scheduled] run", slug: "brief", deliver, deliverWhen,
        run: Object.assign(fresh() as object, { trigger: "window",
          ...(how !== "done" ? { incident: { send: () => assert.fail("status reserved a report") } } : {}),
        }) as never });
    };
    assert.equal((await runWindow("main", "always", "help")).code, "help_input");
    assert.equal((await runWindow("main", "always", "unreported")).result, "unreported");
    assert.equal((await runWindow("main", "always", "failed")).result, "failed");
    assert.equal((await runWindow("main", "always", "empty")).result, "done");
    assert.equal(live.reconcile, undefined, "the status must not disable retries");
    assert.equal(results.lastFor("brief")?.ownerStatus, true);
    assert.equal(results.lastFor("brief")?.delivered, true);
    assert.equal(results.lastFor("brief", { deliveredOnly: true }), undefined);
    await runWindow("main", "changed", "help");
    await runWindow("group", "always", "failed");
    assert.deepEqual(delivered, []);
    assert.equal(notices.length, 4);
    for (const notice of notices) {
      assert.match(notice, /brief/);
      assert.doesNotMatch(notice, /private/);
    }
    await runWindow("main", "always", "done");
    assert.equal(notices[4], "report");
    assert.equal(results.lastFor("brief", { deliveredOnly: true })?.text, "report");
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

    // Unreported is the owner's to look at too (INV-2973): its own entry, and it clears nothing.
    noteRoutineEnd(ledger, "sync-job", "ada", "unreported", "routine ended without calling ReportRoutineOutcome");
    assert.equal(ledger.list().filter(e => e.resolvedAt === undefined).length, 2, "unreported must not clear open exception");

    noteRoutineEnd(ledger, "sync-job", "ada", "partial", "turn budget");
    assert.equal(ledger.list().filter(e => e.resolvedAt === undefined).length, 2, "partial must not clear open exception");

    noteRoutineEnd(ledger, "sync-job", "ada", "blocked", "missing credential");
    assert.equal(ledger.list().filter(e => e.resolvedAt === undefined).length, 3, "blocked records an issue and leaves prior open");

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
      dispatchRoutineOutcome({ outcome: "done", reason: "fork diagnostics complete" }, conv, c => scheduler.liveRunIn(c));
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
    const p = settleWork(world, workOfRun("run-42", "mia", "routine/check"), async () => { settles += 1; }, { ...(world.onSettled !== undefined ? { onSettled: world.onSettled } : {}) }).then(() => { done = true; });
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


test("a shared conversation cannot attach an unbound turn to a run", () => {
  const run = { id: "a" };
  const deps = { resumeOf: undefined, routineRunOf: (_conversation: string) => run };
  for (const id of [undefined, "a", "b"]) {
    const workId = resolveTurnWorkId(deps, [{ routineRunId: id }], undefined, undefined, undefined, () => "fresh");
    assert.equal(workId, id ?? "fresh");
    const extras = hostExtrasForTurn(deps, false, workId);
    assert.equal(extras.routineRunOf?.("routine/shared"), id === "a" ? run : undefined);
  }
  assert.equal(hostExtrasForTurn(deps, false).routineRunOf?.("routine/shared"), undefined);
});
