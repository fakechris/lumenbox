import { RoutineChecks } from "./routine-check.ts";
import { routineRunsRoute } from "../web/routine-runs-routes.ts";
import { ForkEvents } from "./fork-events.ts";
import { ExceptionLedger, noteRoutineEnd, noteRoutineHelp } from "./exceptions.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { Scheduler } from "./schedule.ts";
import { routineConversation } from "./routine-session.ts";
import { dispatchRoutineOutcome } from "./routine-outcome.ts";

useTempDirCleanup();

test("a retry reuses the original child result and send receipt after a restart, a different alert does not", async () => {
  const path = join(tempDir("incident-"), "runs.jsonl");
  const hook = { slug: "watch", name: "Watch", path: "/p", webhook: true };
  let sends = 0, attempts = 0, first = "";
  const make = () => new Scheduler({
    path, due: async () => [], hooked: async () => [hook], defaultAgent: () => "ada", log: () => {},
    runAndSay: async (_agent, prompt, _scope, _slug, run) => {
      attempts++;
      assert.ok(run?.incident);
      if (attempts === 1) first = run.id;
      if (attempts === 2) assert.match(prompt, /disk recovered/);
      if (attempts === 3) assert.doesNotMatch(prompt, /disk recovered/);
      const sent = await run.incident.send("channel", "hello", async () => { sends++; return { delivered: true }; });
      assert.ok(sent.delivered);
      return { result: attempts === 1 ? "failed" : attempts === 3 ? "noop" : "done", said: "processed" };
    }, run: async () => {}
  });
  const call = (s: Scheduler, alertId: string) => s.fireWebhook(hook, JSON.stringify({ alertId }), undefined, { wait: true });
  await call(make(), "A");
  const restarted = make();
  restarted.incidents.child(first, "fork-1", "done", "disk recovered");
  await call(restarted, "A");
  await call(make(), "A");
  await call(make(), "B");
  await call(make(), "B");
  const checks = new RoutineChecks(() => ({
    due: async () => [], runner: () => ({}), key: () => "watch", pauseAfter: () => 0,
    handled: (key, id) => restarted.incidents.done(key, id), run: async () => ({ verdict: "changed", said: "2 new alerts: A C" }),
    record: () => {}, hold: () => {}, skip: () => {}, log: () => {}
  }));
  for (const check of ["changed", "unchanged"] as const) checks.note({ event: "tried", slug: "watch", check, at: new Date().toISOString() });
  const next = await checks.before({ ...hook, check: "check.sh" }, "ada", undefined);
  assert.ok("started" in next);
  assert.equal(next.started.checkSaid, "1 new alerts: C");
  assert.equal(attempts, 3);
  assert.equal(sends, 2);
  const runs = make().runs("watch");
  assert.deepEqual(runs.map(r => r.alertIds), [["B"], ["A"], ["A"]]);
  assert.equal(runs[2]?.receipts?.find(r => r.kind === "child")?.id, "fork-1");
  assert.ok(!runs[1]?.receipts?.some(r => r.kind === "child"));
});

test("one alert cannot declare a different alert handled or ask for help on its behalf", () => {
  const conv = routineConversation("watch");
  let helps = 0;
  const run = { state: "taken" as const, alertIds: ["B"], requestHelp: () => { helps++; } };
  for (const input of [{ outcome: "done" }, { outcome: "blocked", needsHuman: "risk" }]) {
    assert.equal(dispatchRoutineOutcome({ ...input, alertIds: ["A"] }, conv, () => run).isError, true);
  }
  assert.equal(helps, 0);
});

test("an interrupted webhook retains fork evidence and an owner can settle an uncertain delivery once", async () => {
  const dir = tempDir("alert-restart-"), path = join(dir, "runs.jsonl");
  const hook = { slug: "collect", name: "Collect", path: "/p", webhook: true };
  const original = { id: "", send: "", deliveries: 0 };
  const fire = (scheduler: Scheduler, alertId = "A") => scheduler.fireWebhook(hook, JSON.stringify({ alertId }), undefined, { wait: true });
  const make = (stop: boolean) => {
    const forks = new ForkEvents(join(dir, "forks.jsonl"));
    const exceptions = new ExceptionLedger(join(dir, "exceptions.jsonl"));
    const scheduler = new Scheduler({
      path, due: async () => [], hooked: async () => [hook], defaultAgent: () => "ada", log: () => {},
      run: async () => {},
      requestHelp: (key, agent, kind, ids) => noteRoutineHelp(exceptions, key, agent, kind, "owner", ids),
      finished: (skill, agent, result, reason, code, ids) => noteRoutineEnd(exceptions, skill.slug, agent, result, reason, code, ids),
      runAndSay: async (_agent, _prompt, _tools, _slug, run) => {
        if (stop) {
          original.id = run!.id;
          for (const id of ["part1", "part2"]) forks.spawned({ id, agentId: "ada", parent: "routine/collect", child: "fork/" + id, brief: "measure", routineRunId: run!.id });
          forks.reported("part1", "done", undefined, new Date(), undefined, "first finding");
        }
        if (run?.alertIds?.includes("A")) {
          await run.incident!.send("room", "fix", async () => {
            original.deliveries++;
            throw new Error("connection closed without receipt");
          });
        }
        if (stop) await new Promise<void>(() => {});
        return { result: "done", said: "processed" };
      }
    });
    scheduler.incidents.watch(forks, exceptions);
    return { scheduler, forks, exceptions };
  };
  const first = make(true);
  void fire(first.scheduler);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(original.id);
  await fire(first.scheduler);
  assert.equal(original.deliveries, 1);
  const { scheduler, forks, exceptions } = make(false);
  await fire(scheduler, "B");
  forks.reported("part2", "done", undefined, new Date(), undefined, "late finding");
  const old = scheduler.runs("collect").find(row => row.run === original.id)!;
  assert.deepEqual(old.receipts?.filter(r => r.kind === "child" && r.status === "done").map(r => r.detail), ["first finding", "late finding"]);
  original.send = old.receipts!.find(r => r.status === "pending")!.id;
  const confirm = (who: string) => routineRunsRoute("POST /api/schedules/receipt", new URL("http://localhost/"), scheduler, {
    readJson: async () => ({ slug: "collect", run: original.id, id: original.send, delivered: true }),
    refused: () => false, by: () => who, owner: () => "owner", mayReadBox: () => true, mayReadAgent: () => true,
    agentOf: id => ({ id, name: id }), conversationOf: () => "main"
  });
  for (let i = 0; i < 11; i++) await fire(scheduler, "other-" + i);
  assert.ok(!scheduler.runs("collect", 10).some(row => row.run === original.id));
  assert.equal(scheduler.incidents.waiting("collect")[0]?.receipt.destination, "room");
  await fire(scheduler);
  assert.equal(scheduler.runs("collect")[0]?.outcome, "blocked");
  assert.equal(exceptions.list().filter(row => row.help?.alertId === "A" && !row.resolvedAt).length, 1);
  assert.equal((await confirm("other"))?.status, 409);
  assert.equal((await confirm("owner"))?.status, 200);
  assert.deepEqual(scheduler.incidents.waiting("collect"), []);
  assert.equal((await confirm("owner"))?.status, 409);
  const after = make(false);
  await fire(after.scheduler);
  await fire(after.scheduler);
  assert.equal(original.deliveries, 1);
  assert.equal(after.exceptions.list().filter(row => row.help?.alertId === "A" && !row.resolvedAt).length, 0);
  const events = after.scheduler.runs("collect").flatMap(row => row.receipts ?? []).filter(r => r.kind === "notification");
  assert.deepEqual(events.map(event => event.status).sort(), ["opened", "resolved"]);
  assert.ok(events.every(r => r.id.startsWith("evt_")));
});
