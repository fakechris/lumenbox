/**
 * Run history and the failure pause (INV-1665). The failure this exists for: an hourly routine
 * broke at 22:00 and failed every hour until somebody read the log the next morning.
 */

import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { attentionFor } from "./attention.ts";
import { CredentialChecks } from "./credential-waits.ts";
import { parseSkillFile, skillFrom } from "./skills.ts";
import { cmdRoutines } from "./routine-runs-cli.ts";
import { RoutineHolds, runsOf, type RunRecord } from "./routine-runs.ts";
import { LiveRuns } from "./routine-runs-live.ts";
import { parseSchedule, passingFailure, ROUTINE_RETRIES, routineRetryDelayMs, Scheduler, type Scheduled, type SchedulerDeps } from "./schedule.ts";
import { upcomingFires } from "./schedule-time.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function scheduleOf(text: string) {
  const parsed = parseSchedule(text);
  assert.ok("schedule" in parsed);
  return parsed.schedule;
}

const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(path: string | null, outcomes: (() => Promise<void | { result: "done" | "failed"; reason?: string }>)[], precheck?: SchedulerDeps["precheck"]) {
  let clock = new Date("2026-11-05T09:00:00Z");
  const fired: number[] = [];
  const skill: Scheduled = { slug: "hourly", name: "Hourly check", path: "/p", schedule: scheduleOf("@every 1h") };
  const make = () => new Scheduler({
    due: async () => [skill],
    run: async () => {
      fired.push(clock.getTime());
      const next = outcomes.shift();
      return next === undefined ? { result: "done" as const } : next();
    },
    defaultAgent: () => "agent-ada",
    now: () => clock,
    path,
    ...(precheck !== undefined ? { precheck } : {}),
  });
  return { make, fired, advance: (hours: number) => { clock = new Date(clock.getTime() + hours * 3_600_000); } };
}

const fail = (reason: string) => async () => { throw new Error(reason); };

test("MCP wildcard permission lets a reply-only routine run, but a named missing connector still pauses it (INV-1965)", async () => {
  for (const connectors of ["", "connectors: mcp:github\n"]) {
    const built = skillFrom("hourly", parseSkillFile(`---\nname: Hourly reply\ndescription: Reply with text.\n${connectors}---\nReply with hello.`));
    assert.ok("skill" in built);
    const checks = new CredentialChecks({
      agent: () => ({ id: "agent-ada", name: "Ada", boxId: "box", tools: ["mcp:*"] }),
      skillsIn: () => [built.skill],
      world: () => ({ secrets: [], servers: [], env: {} }),
    });
    const f = fixture(null, [], async (skill, agent) => checks.forRoutine(skill, agent));
    const scheduler = f.make();
    await scheduler.tick();
    await settle();
    if (connectors === "") {
      assert.equal(f.fired.length, 1, "reply-only work starts without any MCP connectors");
      assert.equal(scheduler.holds.holdOf("hourly"), undefined);
      assert.equal(scheduler.runs("hourly")[0]?.outcome, "done");
    } else {
      assert.equal(f.fired.length, 0, "the missing named connector prevents the run");
      assert.equal(scheduler.holds.holdOf("hourly")?.code, "missing_credentials");
      assert.match(scheduler.holds.holdOf("hourly")?.reason ?? "", /connector mcp:github/);
      assert.equal(scheduler.runs("hourly")[0]?.outcome, "skipped");
    }
  }
});

test("a run that failed on a passing cause is retried 1, 2 then 4 minutes later, and only the window's last failure counts (INV-1741)", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const rateLimited = async () => ({ result: "failed" as const, modelFailure: "rate_limit", reason: "unrelated description" });
    const f = fixture(null, [rateLimited, rateLimited, rateLimited, rateLimited, fail("the API said 401")]);
    const scheduler = f.make();
    assert.deepEqual([1, 2, 3].map(routineRetryDelayMs), [60_000, 120_000, 240_000]);
    assert.equal(ROUTINE_RETRIES, 3);
    await scheduler.tick();
    await settle();
    for (const delay of [60_000, 120_000, 240_000]) {
      assert.equal(scheduler.holds.streakOf("hourly"), 0, "a failure being retried is not one of K yet");
      mock.timers.tick(delay);
      await settle(); await settle();
    }
    assert.equal(f.fired.length, 4, "the window's run and three retries");
    assert.equal(scheduler.holds.streakOf("hourly"), 1, "the retries ran out: one failure of K");
    const runs = scheduler.runs("hourly");
    assert.deepEqual(runs.map(run => run.retry ?? null), [3, 2, 1, null]);
    assert.deepEqual(runs.map(run => run.retrying ?? null), [null, 3, 2, 1]);
    mock.timers.tick(600_000);
    await settle();
    assert.equal(f.fired.length, 4, "no fourth retry");

    // A cause waiting cannot fix is not retried at all: the agent's turn, a refused key.
    f.advance(1);
    await scheduler.tick();
    await settle();
    mock.timers.tick(600_000);
    await settle();
    assert.equal(f.fired.length, 5);
    assert.equal(scheduler.holds.streakOf("hourly"), 2);
    assert.equal(passingFailure("network"), true);
    assert.equal(passingFailure("its turn failed (tool_error)"), false);
  } finally {
    mock.timers.reset();
  }
});

test("three failures in a row pause a routine with the last reason; resuming clears the count", async () => {
  const f = fixture(null, [fail("the API said 401"), async () => ({ result: "failed", reason: "its turn failed (provider)" }), fail("the API said 401 again")]);
  const scheduler = f.make();
  for (let window = 0; window < 3; window += 1) {
    await scheduler.tick();
    await settle();
    f.advance(1);
  }
  assert.equal(f.fired.length, 3);
  const hold = scheduler.holds.holdOf("hourly");
  assert.equal(hold?.code, "consecutive_failures");
  assert.match(hold?.reason ?? "", /failed 3 times in a row; the last: the API said 401 again/);

  await scheduler.tick();
  await settle();
  assert.equal(f.fired.length, 3, "the fourth window does not fire");
  const [status] = await scheduler.status();
  assert.equal(status?.paused, true);
  assert.equal(status?.nextRun, undefined);
  assert.deepEqual(status?.upcoming, []);
  assert.deepEqual(await scheduler.runNow("hourly"), { ok: false, reason: `Hourly check is paused (${hold!.reason}); resume it first.` });

  assert.equal(scheduler.resume("hourly", "Chris"), true);
  assert.equal(scheduler.holds.streakOf("hourly"), 0, "a resumed routine gets K fresh tries");
  await scheduler.tick();
  await settle();
  assert.equal(f.fired.length, 4, "and runs at its next window");
  assert.equal(scheduler.runs("hourly")[0]?.outcome, "done");
});

test("a routine missing a credential is skipped and paused before it starts, and runs once a person resumes it with the credential there (INV-1666)", async () => {
  let missing = true;
  const asked: string[] = [];
  const f = fixture(null, [], async (skill, agent) => {
    asked.push(`${skill.slug} as ${agent}`);
    return missing ? { code: "missing_credentials", text: "missing before it could start: connector github (GitHub is not connected here)" } : undefined;
  });
  const scheduler = f.make();
  await scheduler.tick();
  await settle();
  assert.equal(f.fired.length, 0, "nothing ran");
  assert.deepEqual(asked, ["hourly as agent-ada"]);
  assert.deepEqual(scheduler.runs("hourly").map(run => `${run.outcome} ${run.code}`), ["skipped missing_credentials"]);
  assert.equal(scheduler.holds.holdOf("hourly")?.code, "missing_credentials", "held through the same door as the failure streak");
  f.advance(1);
  await scheduler.tick();
  assert.equal(asked.length, 1, "a held routine is not asked again every window");
  assert.match(JSON.stringify(await scheduler.runNow("hourly")), /paused \(missing before it could start: connector github/);

  missing = false;
  scheduler.resume("hourly", "Chris");
  await scheduler.tick();
  await settle();
  assert.equal(f.fired.length, 1, "resumed with the credential there, it runs at its next window");
});

test("a run that ends done breaks the streak; K is a setting and 0 never pauses", async () => {
  const f = fixture(null, [fail("a"), fail("b"), async () => ({ result: "done" }), fail("c"), fail("d"), fail("e")]);
  const scheduler = f.make();
  const said: string[] = [];
  scheduler.onLifecycle = event => { if (event.kind === "failed") said.push(event.failure.continuing ? "continuing" : "on its own"); };
  for (let window = 0; window < 5; window += 1) {
    await scheduler.tick();
    await settle();
    f.advance(1);
  }
  assert.equal(scheduler.holds.holdOf("hourly"), undefined, "two, done, two: never three in a row");
  assert.equal(scheduler.holds.streakOf("hourly"), 2);
  scheduler.setPauseAfter(0);
  await scheduler.tick();
  await settle();
  assert.equal(scheduler.holds.holdOf("hourly"), undefined, "0 turns the pause off");
  // What is said of a failure follows: below K the run is on its own (told nobody), with 0 it is a window's (INV-2816).
  assert.deepEqual(said, ["on its own", "on its own", "on its own", "on its own", "continuing"], "a, b, c, d below K; e with K = 0");
  assert.throws(() => scheduler.setPauseAfter(-1));
});

test("a hold and K survive a restart; the CLI prints the same runs", async () => {
  const dir = tempDir("agentbox-routine-runs-");
  try {
    const path = join(dir, "schedules.jsonl");
    const f = fixture(path, [fail("disk full"), fail("disk full")]);
    const first = f.make();
    first.setPauseAfter(2);
    for (let window = 0; window < 2; window += 1) {
      await first.tick();
      await settle();
      f.advance(1);
    }
    assert.ok(first.holds.holdOf("hourly") !== undefined);

    const second = f.make();
    assert.equal(second.holds.pauseAfter, 2);
    assert.match(second.holds.holdOf("hourly")?.reason ?? "", /failed 2 times in a row; the last: disk full/);
    await second.tick();
    await settle();
    assert.equal(f.fired.length, 2, "still paused after the restart");

    const printed: string[] = [];
    assert.equal(cmdRoutines(["runs", "hourly"], line => printed.push(line), () => {}, path), 0);
    assert.match(printed[0] ?? "", /^hourly — paused by host .*disk full/);
    assert.equal(printed.filter(line => /\bfailed\s+disk full/.test(line)).length, 2);
    assert.match(printed.at(-1) ?? "", /Done means the run ended, not that its work was accepted/);
    assert.equal(cmdRoutines(["runs"], () => {}, () => {}, path), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the ledger folds into runs, newest first: done, failed, skipped with its reason, interrupted", () => {
  const records: RunRecord[] = [
    { slug: "r", at: "2026-11-05T01:00:00Z", event: "started", agent: "ada" },
    { slug: "r", at: "2026-11-05T01:01:00Z", event: "finished", result: "done", ms: 60_000 },
    { slug: "r", at: "2026-11-05T02:00:00Z", event: "started", agent: "ada", manual: true },
    { slug: "r", at: "2026-11-05T02:00:30Z", event: "skipped", code: "overlap_in_flight", reason: "the previous run has not finished" },
    { slug: "r", at: "2026-11-05T02:01:00Z", event: "finished", result: "failed", reason: "boom" },
    { slug: "other", at: "2026-11-05T02:30:00Z", event: "started" },
    { slug: "r", at: "2026-11-05T03:00:00Z", event: "started", agent: "ada" },
  ];
  const runs = runsOf(records, "r");
  assert.deepEqual(runs.map(run => run.outcome), ["interrupted", "skipped", "failed", "done"]);
  assert.equal(runs[1]?.reason, "the previous run has not finished");
  assert.equal(runs[2]?.manual, true);
  assert.equal(runs[2]?.reason, "boom");
  assert.equal(runsOf(records, "r", { running: true })[0]?.outcome, "running", "the open run is running while this process owns it");
});

test("the next five times follow the cron in its zone, not the host's", () => {
  // 09:00 on weekdays in Shanghai is 01:00 UTC; from a Friday afternoon there, Monday is next.
  const next = upcomingFires(scheduleOf("0 9 * * 1-5"), new Date("2026-11-06T08:00:00Z"), undefined, "Asia/Shanghai");
  assert.deepEqual(next.map(at => at.toISOString()), ["2026-11-09T01:00:00.000Z", "2026-11-10T01:00:00.000Z", "2026-11-11T01:00:00.000Z", "2026-11-12T01:00:00.000Z", "2026-11-13T01:00:00.000Z"]);
  const hourly = upcomingFires(scheduleOf("@every 1h"), new Date("2026-11-06T08:00:00Z"), new Date("2026-11-06T07:30:00Z"));
  assert.deepEqual(hourly.map(at => at.toISOString().slice(11, 16)), ["08:30", "09:30", "10:30", "11:30", "12:30"]);
  assert.equal(upcomingFires(scheduleOf("@at 2026-11-07T09:00"), new Date("2026-11-06T08:00:00Z"), undefined).length, 1, "a one-time task has one");
});

test("a paused routine is a decision on the attention list, for everyone", () => {
  const answer = attentionFor({
    principalId: "p-1", identities: [], tasks: [], questions: [], nameOf: id => id,
    routinesHeld: [{ slug: "hourly", name: "Hourly check", at: "2026-11-05T12:00:00Z", by: "host", code: "consecutive_failures", reason: "failed 3 times in a row; the last: 401" }],
  });
  const item = answer.mine.find(entry => entry.kind === "routine-paused");
  assert.equal(item?.ref, "hourly");
  assert.match(item?.title ?? "", /Resume the routine Hourly check: paused, failed 3 times in a row/);
});

test("a retry is held by the run that failed: once another run of the routine is waiting for its own, the first retry starts and closes nothing (INV-2850)", () => {
  const written: Omit<RunRecord, "slug" | "at">[] = [], said: string[] = [];
  const live = new LiveRuns({
    holds: new RoutineHolds(), now: () => new Date("2026-08-20T09:00:00Z"), log: () => {},
    record: (_key, event, extra) => { written.push({ event, ...extra }); },
    failed: failure => { said.push(failure.slug); }, retry: async () => ({ ok: true }),
  });
  const line = (record: Omit<RunRecord, "slug">) => live.note({ slug: "brief", ...record });
  // Run A fails on a passing cause and waits for its retry.
  line({ at: "2026-08-20T09:00:00.000Z", event: "started", run: "run-a", agent: "ada", alertIds: ["A", "B"] });
  line({ at: "2026-08-20T09:00:05.000Z", event: "finished", run: "run-a", agent: "ada", result: "failed", reason: "ECONNRESET", retrying: 1, outcomeAlerts: ["A"] });
  assert.deepEqual(live.retryOrigin("brief", "run-a")?.ids, ["A"]);
  assert.equal(live.awaits("brief", "run-a"), true);
  // A person runs it by hand meanwhile; that run fails the same way and waits for a retry of its own.
  line({ at: "2026-08-20T09:00:20.000Z", event: "started", run: "run-b", agent: "ada", manual: true });
  line({ at: "2026-08-20T09:00:25.000Z", event: "finished", run: "run-b", agent: "ada", result: "failed", reason: "ECONNRESET", retrying: 1 });
  assert.deepEqual([live.awaits("brief", "run-a"), live.awaits("brief", "run-b")], [false, true], "the routine waits for B's retry; A's is nobody's");
  // B's retry cannot start: the line that closes it names the run it was for.
  live.close("brief", "the routine was paused", { slug: "brief", name: "Brief" });
  assert.deepEqual(written.map(row => [row.event, row.retry, row.retryOf, row.result]), [["finished", 1, "run-b", "failed"]]);
  assert.deepEqual(said, ["brief"]);
  assert.equal(live.awaits("brief", "run-b"), false);
});

test("on an organisation a failing @every 5m routine is not paused: it backs off 5, 10, 20, 40, 60, 60 minutes, each failure is lent to the episode as continuing, then it keeps its 5 minutes (INV-3003)", async () => {
  let clock = new Date("2026-11-05T09:00:00Z");
  const fired: number[] = [], events: string[] = [];
  let failing = true;
  const skill: Scheduled = { slug: "watch", name: "Watch", path: "/p", schedule: scheduleOf("@every 5m") };
  const make = () => {
    const scheduler = new Scheduler({
      due: async () => [skill], defaultAgent: () => "agent-ada", now: () => clock, path: null,
      idle: { lastPersonAt: () => undefined, continuous: () => true },
      run: async () => { fired.push(clock.getTime()); return failing ? { result: "failed" as const, reason: "the API said 500" } : { result: "done" as const }; },
    });
    scheduler.onLifecycle = event => { events.push(event.kind === "failed" ? `failed${event.failure.continuing ? " continuing" : ""}` : event.kind); };
    return scheduler;
  };
  const scheduler = make();
  const minutes = async (n: number) => { for (let m = 0; m < n; m++) { await scheduler.tick(); await settle(); clock = new Date(clock.getTime() + 60_000); } };
  await minutes(200);
  const gaps = fired.slice(1).map((at, i) => (at - fired[i]!) / 60_000);
  assert.deepEqual(gaps.slice(0, 6), [5, 10, 20, 40, 60, 60]);
  assert.equal(scheduler.holds.holdOf("watch"), undefined, "never paused");
  assert.ok(events.length === fired.length && events.every(event => event === "failed continuing"), "what is said is the episode's (routine-notices.ts); the run lends its words");
  const [status] = await scheduler.status();
  assert.equal(status?.failures, fired.length);
  assert.ok(Date.parse(status?.nextRun ?? "") - fired.at(-1)! === 60 * 60_000, "the page shows the backed-off next run");
  failing = false;
  await minutes(61);
  const recovered = fired.length;
  await minutes(11);
  assert.equal(fired.length, recovered + 2, "after one success, every 5 minutes again");
  assert.equal(scheduler.holds.streakOf("watch"), 0);
  for (const code of ["outbox_pending", "delivery_unconfirmed"]) {
    for (const end of ["failed", "failed", "blocked"] as const) {
      scheduler.holds.replay({ event: "finished", slug: "watch", result: end, at: clock.toISOString(),
        ...(end === "blocked" ? { code } : {}) });
    }
    assert.equal(scheduler.holds.streakOf("watch"), 0, code + " does not prolong a model outage");
  }
  assert.equal(Date.parse((await scheduler.status())[0]!.nextRun!) - fired.at(-1)!, 5 * 60_000);
});

test("on an organisation an explicit failures-before-pause still pauses at its count (INV-3003)", async () => {
  let clock = new Date("2026-11-05T09:00:00Z");
  const skill: Scheduled = { slug: "watch", name: "Watch", path: "/p", schedule: scheduleOf("@every 1h") };
  const scheduler = new Scheduler({
    due: async () => [skill], defaultAgent: () => "agent-ada", now: () => clock, path: null,
    idle: { lastPersonAt: () => undefined, continuous: () => true },
    run: async () => ({ result: "failed" as const, reason: "the API said 500" }),
  });
  scheduler.setPauseAfter(3);
  for (let hour = 0; hour < 12 && scheduler.holds.holdOf("watch") === undefined; hour++) { await scheduler.tick(); await settle(); clock = new Date(clock.getTime() + 3_600_000); }
  assert.match(scheduler.holds.holdOf("watch")?.reason ?? "", /failed 3 times in a row/);
});

test("neither a model reason nor an exception message grants automatic retry (INV-3151)", async () => {
  for (const reason of ["network", "its turn failed (network)", "timeout", "429 Too Many Requests"]) {
    for (const outcome of [fail(reason), async () => ({ result: "failed" as const, reason })]) {
      const f = fixture(null, [outcome]);
      const scheduler = f.make();
      await scheduler.tick();
      await settle();
      assert.equal(scheduler.runs("hourly")[0]?.retrying, undefined, reason);
      assert.equal(scheduler.holds.streakOf("hourly"), 1);
    }
  }
});

test("only a provider field survives as retry evidence across turn settlement", async () => {
  const { ownRun } = await import("./run-result.ts");
  const { classifyStructuredFailureOf } = await import("./failure-taxonomy.ts");
  for (const status of [429, 401, undefined]) {
    const error = Object.assign(new Error("network"), { status });
    const ends = [{ how: "failed", category: "network", modelFailure: classifyStructuredFailureOf(error) }];
    const run = ownRun({ turnsOf: () => ({ ids: new Set<string>(), ends }) }, { spentByTurns: () => 0 }, "m");
    assert.equal(passingFailure(run.modelFailure), status === 429);
  }
});
