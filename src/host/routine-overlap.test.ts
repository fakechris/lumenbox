import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { Scheduler, parseSchedule, type Scheduled } from "./schedule.ts";
import { parseSkillFile, skillFrom } from "./skills.ts";
import { routinesOf } from "./routine-kinds.ts";
useTempDirCleanup();
const turn = () => new Promise(resolve => setImmediate(resolve));

test("a recurring skill can explicitly choose sampling; an unsupported policy cannot silently skip", () => {
  for (const overlap of ["skip", "coalesce", "ignore"]) {
    const result = skillFrom("sample", parseSkillFile("---\ndescription: Example\nschedule: 0 9 * * 1\noverlap: " + overlap + "\n---\nbody"));
    if (overlap === "ignore") assert.ok("problem" in result);
    else {
      if ("problem" in result) throw Error(result.problem);
      assert.equal(routinesOf("box", [result.skill]).scheduled[0]?.overlap, overlap);
    }
  }
});

test("two overlaps yield one follow-up after restart, respecting pause, ownership and explicit skip", async () => {
  for (const sample of [true, false]) {
    const parsed = parseSchedule("*/15 * * * *");
    if ("problem" in parsed) throw Error(parsed.problem);
    let clock = Date.parse("2026-12-01T13:30:00Z"), release = () => {}, agent = "ada";
    const skill: Scheduled = { slug: "work", name: "Work", path: "/p", schedule: parsed.schedule, ...(sample ? { overlap: "skip" } : {}) };
    const prompts: string[] = [], projected: string[] = [];
    const options = {
      due: async () => [skill], homeBox: () => "home", defaultAgent: () => agent, path: join(tempDir("timer-"), "runs.jsonl"),
      now: () => new Date(clock), run: async (...args: Parameters<import("./schedule.ts").SchedulerDeps["run"]>) => {
        projected.push(args[9]!.readFacts!(agent, "home")!);
        const prompt = args[1];
        prompts.push(prompt);
        if (prompts.length === 1) await new Promise<void>(r => { release = r; });
      },
    };
    const first = new Scheduler(options);
    await first.tick();
    for (let i = 0; i < 2; i++) { clock += 900_000; await first.tick(); }
    assert.equal(prompts.length, 1);
    first.liveRunIn("routine/work")!.activity!({ kind: "attempt", id: "00112233-4455-4677-8899-aabbccddeeff", tool: "bash" });
    const read = first.liveRunIn("routine/work")!.readFacts!;
    assert.ok(read("ada", "home")!.includes("buffered=" + (sample ? 0 : 2)));
    const current = first.liveRunIn("routine/work")!;
    current.window!.compactions++;
    assert.match(read("ada", "home")!, /Fixed cutoff for this run 2026-12-01T13:30:00.000Z.*1800s .*2.0 periods.*compactions=1.*Host-channel receipt recorded=no\. CLI sends are outside this record\..*declared=no/);
    assert.equal(read("ada", "home")!.includes("Later triggers are recorded"), !sample);
    clock += 180_000;
    release(); await turn();
    const next = new Scheduler(options);
    assert.deepEqual((await next.status())[0]?.windowTiming, { completed: 1, over: 1 });
    skill.paused = true;
    await next.tick();
    skill.paused = false;
    agent = "bob";
    await next.tick();
    assert.equal(prompts.length, 1);
    agent = "ada";
    await Promise.all([next.tick(), next.tick()]);
    await turn();
    if (!sample) {
      assert.match(projected[1]!, /00112233-4455-4677-8899-aabbccddeeff/);
      assert.match(projected[1]!, /coalesced into this run=2; buffered=0/);
      assert.match(projected[1]!, /Fixed cutoff for this run 2026-12-01T14:00:00.000Z/);
      assert.match(prompts[1]!, /Coalesced overlapping triggers: 2/);
      assert.doesNotMatch(prompts[1]!, /Nothing ran in that time|undefined/);
    }
    await new Scheduler(options).tick();
    assert.equal(prompts.length, sample ? 1 : 2);
  }
});

test("delivery timing uses the original trigger and the same run's transport evidence, never its end or a manual decision", async () => {
  const { runsOf } = await import("./routine-runs.ts");
  const start = { slug: "timer", at: "2026-12-01T00:01:00Z", event: "started", run: "one", receivedAt: "2026-12-01T00:00:00Z" } as const;
  const finished = { ...start, event: "finished", ms: 12 } as const;
  const delivered = { ...start, event: "receipt", at: "2026-12-01T00:03:00Z", receipt: { kind: "send", status: "delivered", id: "t1" } } as const;
  const records = [start, finished, { ...delivered, run: "other" }, { ...delivered, receipt: { ...delivered.receipt, by: "owner" } }];
  assert.equal(runsOf(records, "timer")[0]?.lastDeliveryMs, undefined);
  assert.equal(runsOf([...records, delivered], "timer")[0]?.lastDeliveryMs, 180000);
});

test("INV-3236: only a conclusive admission retires its own prefix, including on replay", async () => {
  const { RoutineOverlap, timerFacts } = await import("./routine-overlap.ts");
  const parsed = parseSchedule("@every 15m");
  if ("problem" in parsed) throw Error(parsed.problem);
  const skill: Scheduled = { slug: "poll", name: "Poll", path: "/p", schedule: parsed.schedule };
  for (const count of [1, 30, 100]) {
    for (const result of ["done", "noop", "partial", "failed", "blocked", "unreported", "interrupted"] as const) {
      const rows: import("./routine-runs.ts").RunRecord[] = [];
      let projection = new RoutineOverlap();
      const at = () => new Date(1800000000000 + rows.length * 900000);
      const add = (entry: Omit<(typeof rows)[number], "slug" | "at">) => {
        const row = { slug: skill.slug, at: at().toISOString(), ...entry };
        projection.note(row);
        rows.push(row);
      };
      const defer = () => add({ event: "skipped", ...projection.defer(skill, skill.slug, at(), "ada") });
      const owed = () => projection.owed(skill, skill.slug, "ada");
      const restart = () => {
        const before = owed();
        projection = new RoutineOverlap();
        for (const row of rows) projection.note(row);
        assert.deepEqual(owed(), before);
      };
      for (let i = 0; i < count; i++) defer();
      const initial = owed()!;
      add({ event: "started", run: "a", trigger: "window", ...timerFacts(skill, at(), initial).started });
      restart();
      assert.equal(owed()?.count, count);
      add({ event: "finished", run: "wrong", result: "done" });
      assert.equal(owed()?.count, count);
      const later = at().toISOString();
      defer();
      defer();
      assert.equal(projection.countFor(skill.slug, "ada", skill), 2);
      add({ event: "finished", run: "a", ...(result === "interrupted" ? { result: "failed", code: result } : { result }) });
      restart();
      const success = result === "done" || result === "noop";
      assert.equal(owed()?.count, success ? 2 : count + 2);
      assert.equal(owed()?.first, success ? later : initial.first);
      assert.equal(projection.ready(owed()!), success);
      add({ event: "started", run: "b", trigger: "window", ...timerFacts(skill, at(), owed()).started });
      add({ event: "finished", run: "b", result: "done" });
      restart();
      assert.equal(owed(), undefined);
    }
  }
});

for (const missing of [true, false]) test("a catch-up with " + (missing ? "no result" : "a failure") +
    " waits for the next due window across restarts", async () => {
  const parsed = parseSchedule("@every 15m");
  if ("problem" in parsed) throw Error(parsed.problem);
  const skill = { slug: "check", name: "Check", path: "/p", schedule: parsed.schedule };
  let clock = Date.parse("2026-12-01T13:30:00Z"), release = () => {};
  const prompts: string[] = [];
  const options = {
    due: async () => [skill], defaultAgent: () => "ada", path: join(tempDir("catchup-"), "runs.jsonl"),
    now: () => new Date(clock), run: async (_agent: string, prompt: string) => {
      prompts.push(prompt);
      if (prompts.length === 1) await new Promise<void>(r => { release = r; });
      if (prompts.length === 2) return missing ? undefined : { result: "failed" as const, code: "quota_hold" };
      return { result: "noop" as const };
    },
  };
  const s = new Scheduler(options);
  await s.tick();
  for (let i = 0; i < 30; i++) { clock += 900000; await s.tick(); }
  release(); await turn();
  await s.tick(); await turn();
  const next = new Scheduler(options);
  for (let i = 0; i < 4; i++) { clock += 30000; await next.tick(); }
  assert.equal(prompts.length, 2);
  assert.equal((await next.status())[0]?.bufferedWindows, 30);
  clock += 900000;
  await next.tick(); await turn();
  assert.equal(prompts.length, 3);
  assert.match(prompts[2]!, /Coalesced overlapping triggers: 30/);
  assert.equal((await new Scheduler(options).status())[0]?.bufferedWindows, undefined);
});

test("old ledgers keep work without a result and only a matching window can acknowledge it", async () => {
  const { RoutineOverlap } = await import("./routine-overlap.ts");
  const parsed = parseSchedule("@every 15m");
  if ("problem" in parsed) throw Error(parsed.problem);
  const skill = { slug: "poll", name: "Poll", path: "/p", schedule: parsed.schedule };
  const p = new RoutineOverlap(), at = "2026-12-01T13:30:00Z", slug = skill.slug;
  const first = p.defer(skill, slug, new Date(at), "ada").deferredWindow!;
  p.note({ slug, at, event: "skipped", deferredWindow: first });
  const start = { slug, at, event: "started", run: "a", trigger: "window", receivedAt: first.first } as const;
  p.note(start);
  p.note({ slug, at, event: "receipt", run: "other", receipt: { kind: "send", status: "delivered", id: "a" } });
  assert.equal(p.delivered(slug, "a"), false);
  p.note({ slug, at, event: "receipt", run: "a", receipt: { kind: "send", status: "delivered", id: "b" } });
  assert.equal(p.delivered(slug, "a"), true);
  p.note({ slug, at, event: "finished", run: "a" });
  assert.deepEqual(p.owed(skill, slug, "ada"), first);
  for (const props of [{ manual: true }, { retry: 1 }, { trigger: "event" }, { receivedAt: at }]) {
    p.note({ ...start, ...props, run: "b" });
    p.note({ slug, at, event: "finished", run: "b", result: "done" });
    assert.deepEqual(p.owed(skill, slug, "ada"), first);
  }
  p.note({ ...start, run: "c" });
  p.note({ slug, at, event: "finished", run: "c", result: "blocked", declaredBlocked: true });
  assert.equal(p.owed(skill, slug, "ada"), undefined);
});

for (const quiet of [false, true]) test("windows arriving during preflight survive restart, quiet=" + quiet, async () => {
  const parsed = parseSchedule("@every 15m");
  if ("problem" in parsed) throw Error(parsed.problem);
  let clock = Date.parse("2026-12-01T13:30:00Z"), release = () => {}, resume = () => {}, checking = () => {};
  const entered = new Promise<void>(r => { checking = r; });
  const skill = { slug: "check", name: "Check", path: "/p", schedule: parsed.schedule, check: "probe" };
  const prompts: string[] = [];
  let probes = 0;
  const options = {
    due: async () => [skill], defaultAgent: () => "ada", path: join(tempDir("during-"), "runs.jsonl"),
    now: () => new Date(clock), check: async () => {
      if (++probes === 2) {
        checking(); await new Promise<void>(r => { resume = r; });
        if (quiet) return { verdict: "unchanged" as const };
      }
      return { verdict: "changed" as const };
    },
    run: async (_agent: string, prompt: string) => {
      prompts.push(prompt);
      if (prompts.length === 1) await new Promise<void>(r => { release = r; });
      return { result: "done" as const };
    },
  };
  const s = new Scheduler(options);
  for (const check of ["changed", "unchanged"] as const) s.checks.note({ slug: skill.slug, event: "tried", check, at: new Date(clock).toISOString() });
  await s.tick();
  clock += 900000; await s.tick();
  release(); await turn();
  const waiting = s.tick(); await entered;
  for (let n = 0; n < 2; n++) { clock += 900000; await s.tick(); }
  resume(); await waiting; await turn();
  if (quiet) assert.equal(prompts.length, 1);
  else assert.match(prompts[1]!, /Coalesced overlapping triggers: 1/);
  assert.equal((await s.status())[0]?.bufferedWindows, 2);
  const restored = new Scheduler(options);
  assert.equal((await restored.status())[0]?.bufferedWindows, 2);
  for (const check of ["changed", "unchanged"] as const) restored.checks.note({ slug: skill.slug, event: "tried", check, at: new Date(clock).toISOString() });
  await restored.tick(); await turn();
  assert.match(prompts[quiet ? 1 : 2]!, /2 \(2026-12-01T14:00:00.000Z through 2026-12-01T14:15:00.000Z\)/);
});
