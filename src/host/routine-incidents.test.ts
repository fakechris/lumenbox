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
      const sent = await run.incident.send("channel", "hello", attempts === 2 ? "recovered" : "progress", async () => { sends++; return { delivered: true }; });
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
  assert.equal(sends, 3);
  const history = make().runs("watch");
  assert.equal(history.filter(r => r.code === "alert-done").length, 2);
  const runs = history.filter(r => r.outcome !== "skipped");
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
          await run.incident!.send("room", "fix", "fixed", async () => {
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
  const confirm = (who: string, owned = true) => routineRunsRoute("POST /api/schedules/receipt", new URL("http://localhost/"), scheduler, {
    readJson: async () => ({ slug: "collect", run: original.id, id: original.send, delivered: true }),
    refused: () => false, by: () => who, owner: () => owned ? "owner" : undefined, operator: () => who === "admin", mayReadBox: () => true, mayReadAgent: () => true,
    agentOf: id => ({ id, name: id }), conversationOf: () => "main"
  });
  for (let i = 0; i < 11; i++) await fire(scheduler, "other-" + i);
  assert.ok(!scheduler.runs("collect", 10).some(row => row.run === original.id));
  assert.equal(scheduler.incidents.waiting("collect")[0]?.receipt.destination, "room");
  assert.equal((await fire(scheduler)).ok, false, "an unresolved receipt cannot report completion");
  assert.equal(scheduler.runs("collect")[0]?.code, "awaiting-receipt");
  assert.equal(exceptions.list().filter(row => row.help?.alertId === "A" && !row.resolvedAt).length, 1);
  assert.equal((await confirm("other"))?.status, 409);
  assert.equal((await confirm("admin"))?.status, 409);
  assert.equal((await confirm("other", false))?.status, 409);
  assert.equal((await confirm("admin", false))?.status, 200);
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

import { OutboxSender } from "../channels/outbox-sender.ts";
import { Outbox } from "./outbox.ts";
import { PushBudget } from "./push-budget.ts";
import type { Run } from "./routine-runs-live.ts";

function deliveryFixture() {
  const dir = tempDir("delivery-");
  return (id: string, alerts = ["A"]) => {
    const { incidents } = new Scheduler({ path: join(dir, "runs.jsonl"), due: async () => [], defaultAgent: () => "ada", run: async () => {} });
    const outbox = new Outbox(join(dir, "outbox.jsonl"));
    const budget = new PushBudget(join(dir, "budget.jsonl"));
    incidents.connect(outbox, budget);
    const run: Run = { id, key: "watch", trigger: "event", state: "taken" };
    incidents.bind(run, "ada", alerts);
    return { incidents, outbox, budget, action: run.incident! };
  };
}

test("an uncertain incident has one retry owner across restarts", async () => {
  const start = deliveryFixture();
  const first = start("first");
  let attempts = 0;
  const adapter = { sendToChat: async () => { attempts++; throw new Error("no acknowledgement"); } };
  const sender = new OutboxSender(first.outbox, () => {}, async () => {});
  await first.action.send("chat", "alert", "alert", incident => sender.send({ adapter, chatKey: "chat", text: "alert", purpose: { kind: "notice", incident } }));
  const next = start("second");
  const resumed = new OutboxSender(next.outbox, () => {}, async () => {});
  assert.equal(next.outbox.pending().length, 1);
  assert.equal(await resumed.resume(() => adapter), 0);
  assert.deepEqual(await resumed.retry("chat", adapter), { tried: 0, sent: 0 });
  const row = next.incidents.waiting("watch")[0]!;
  assert.ok(next.incidents.confirm("watch", "first", row.receipt.id, true, "owner", () => true));
  assert.equal(start("third").outbox.pending().length, 0);
  assert.equal(attempts, 1);
});

test("a known refusal permits retry and a released digest survives restart", async () => {
  const start = deliveryFixture();
  const first = start("first");
  await first.action.send("chat", "alert", "alert", async () => ({ delivered: false, notSent: true }));
  assert.deepEqual(first.incidents.waiting("watch"), []);
  const next = start("second");
  next.budget.setPerDay("ada", 0);
  const held = await next.action.send("chat", "alert", "alert", async incident => {
    assert.equal(next.budget.admit({ agentId: "ada", chatKey: "chat", text: "alert", incident }), "hold");
    return { delivered: false, queued: true };
  });
  assert.ok(held.queued);
  const budget = start("third").budget;
  budget.release("chat", 1);
  const last = start("fourth");
  assert.ok((await last.action.send("chat", "alert", "alert", async () => assert.fail("duplicate"))).delivered);
});

test("resuming one alert preserves its earlier batch delivery without suppressing unrelated work", async () => {
  const start = deliveryFixture();
  let sent = 0;
  const deliver = async () => { sent++; return { delivered: true }; };
  await start("batch", ["A", "B"]).action.send("chat", "alert", "alert", deliver);
  await start("shift", ["A"]).action.send("chat", "alert", "alert", deliver);
  assert.equal(sent, 1);
  await start("unrelated", ["C"]).action.send("chat", "alert", "alert", deliver);
  assert.equal(sent, 2);
});

test("closing A settles that occurrence across restart without closing B", async () => {
  const dir = tempDir("close-"), path = join(dir, "runs");
  const ledger = new ExceptionLedger(join(dir, "exceptions"));
  const hook = { slug: "watch", name: "Watch", path: "/watch", webhook: true };
  let starts = 0;
  const make = () => {
    const scheduler = new Scheduler({
      path, due: async () => [], hooked: async () => [hook], defaultAgent: () => "ada", run: async () => {},
      runAndSay: async (_agent, _prompt, _tools, _slug, run) => {
        starts++;
        if (run?.alertIds?.includes("A")) await run.incident!.send("room", "notify", "A", async () => { throw new Error("lost confirmation"); });
        noteRoutineHelp(ledger, "watch", "ada", "risk", "alice", run!.alertIds);
        return { result: "blocked", code: "help_input", said: "" };
      },
    });
    scheduler.incidents.watch(undefined, ledger);
    return scheduler;
  };
  const fire = (scheduler: Scheduler, alertId: string) => scheduler.fireWebhook(hook, JSON.stringify({ alertId }), undefined, { wait: true });
  const first = make();
  await fire(first, "A");
  await fire(first, "B");
  assert.equal(first.incidents.waiting("watch").length, 1);
  ledger.dismiss(ledger.list().find(e => e.help?.alertId === "A")!.id, "alice");
  const next = make();
  await fire(next, "A");
  assert.equal(starts, 2);
  assert.deepEqual(next.incidents.waiting("watch"), []);
  assert.equal(next.incidents.done("watch", "A"), true);
  assert.equal(next.incidents.done("watch", "B"), false);
});

test("unknown CLI actions remain visible only to their owning routine (INV-3127)", async () => {
  const { RoutineIncidents } = await import("./routine-incidents.ts");
  const rows: import("./routine-runs.ts").RunRecord[] = [];
  const base = { slug: "watch", agent: "ada", run: "old", at: new Date().toISOString() };
  rows.push({ ...base, event: "started", alertIds: ["a", "b"] }, { ...base, event: "finished", result: "failed", code: "interrupted", effect: "unknown" });
  const read = () => {
    const ledger = new RoutineIncidents((origin, receipt) => rows.push({ ...base, event: "receipt", alertIds: origin.ids, receipt }));
    for (const row of rows) ledger.note(row);
    return ledger;
  };
  const first = read();
  assert.deepEqual(first.waiting("other"), []);
  assert.equal(first.ignored("watch", "c"), undefined);
  const [hold] = first.waiting("watch");
  assert.deepEqual(hold?.ids, ["a", "b"]);
  assert.ok(first.confirm("watch", "old", hold!.receipt.id, true, "owner", () => true));
  assert.equal(read().ignored("watch", "b"), undefined);
  assert.deepEqual(read().waiting("watch"), []);
});

test("verifying an opaque action and a pending transport are independent in either order", async () => {
  const { RoutineIncidents } = await import("./routine-incidents.ts");
  for (const effectFirst of [true, false]) {
    const base = { slug: "watch", agent: "ada", run: "old", at: new Date().toISOString(), alertIds: ["a"] };
    const ledger = new RoutineIncidents((_, receipt) => ledger.note({ ...base, event: "receipt", receipt }));
    ledger.note({ ...base, event: "started" });
    ledger.note({ ...base, event: "execution", activity: { kind: "attempt", tool: "bash", id: "a" } });
    ledger.note({ ...base, event: "receipt", receipt: { kind: "send", id: "s", status: "pending", attempt: "old" } });
    ledger.note({ ...base, event: "finished", effect: "unknown" });
    const opaque = ledger.waiting("watch").find(x => x.receipt.kind === "effect")?.receipt.id;
    assert.ok(opaque);
    const order = effectFirst ? [opaque, "s"] : ["s", opaque];
    for (const id of order) {
      assert.ok(ledger.waiting("watch").some(row => row.receipt.id === id));
      assert.ok(ledger.confirm("watch", "old", id, true, "owner", () => true));
    }
    assert.deepEqual(ledger.waiting("watch"), []);
  }
});

test("a queued report cannot lend queue status to a later payload", async () => {
  const { RoutineIncidents } = await import("./routine-incidents.ts");
  const ledger = new RoutineIncidents((origin, receipt) => ledger.note({
    slug: origin.key, agent: origin.agent, run: origin.run, alertIds: [], at: new Date().toISOString(), event: "receipt", receipt,
  }));
  const send = async (id: string, body: string) => {
    const run: import("./routine-runs-live.ts").Run = { id, state: "taken", trigger: "window", key: "watch" };
    ledger.bind(run, "ada", []);
    return run.incident!.send("chat", "report", body, async () => {
      assert.equal(id, "first");
      return { delivered: false, queued: true };
    });
  };
  assert.ok((await send("first", "A")).queued);
  const next = await send("second", "B");
  assert.ok(next.notSent && !next.queued);
  const other: import("./routine-runs-live.ts").Run = { id: "independent", state: "taken", trigger: "window", key: "watch" };
  ledger.bind(other, "ada", []);
  assert.ok((await other.incident!.send("other", "report", "B", async () => ({ delivered: true }))).delivered);
});

test("waiting webhooks expose only settled success and keep failure detail private (INV-3138)", async () => {
  const hook = { slug: "wait", name: "Wait", path: "/p", webhook: true };
  for (const result of ["blocked", "partial", "unreported", "failed", "noop", "done"] as const) {
    const scheduler = new Scheduler({
      path: join(tempDir("hook-"), "runs.jsonl"), due: async () => [], hooked: async () => [hook],
      defaultAgent: () => "ada", log: () => {}, run: async () => {},
      runAndSay: async () => ({ result, reason: "private", said: "reply", ...(result === "failed" ? { code: "interrupted" } : {}) }),
    });
    const answer = await scheduler.fireWebhook(hook, "payload", undefined, { wait: true });
    if (result === "noop" || result === "done") assert.deepEqual(answer, { ok: true, said: "reply" });
    else {
      assert.ok(!answer.ok && answer.accepted);
      assert.doesNotMatch(JSON.stringify(answer), /private|reply|busy/);
      if (result === "failed") assert.match(answer.reason, /interrupted/);
    }
  }
});

test("restart reconciles a routine transport before dispatch but preserves a lost acknowledgement", async () => {
  for (const dispatched of [false, true]) {
    const start = deliveryFixture(), first = start("first");
    let id = "";
    await first.action.send("chat", "alert", "report", async transport => {
      id = transport;
      first.outbox.enqueue({ id, incident: true, chatKey: "chat", purpose: "notice", text: "report" });
      if (dispatched) assert.ok(first.outbox.dispatch(id));
      throw Error("interrupted");
    });
    const next = start("second");
    assert.equal(next.incidents.waiting("watch").length, dispatched ? 1 : 0);
    assert.equal(next.outbox.get(id)?.status, dispatched ? "pending" : "dropped");
    assert.equal(start("third").incidents.unresolved("watch", ["A"]), dispatched);
  }
});

test("an independent transport receipt repairs a lost return, but discarding a pending dispatch proves nothing", async () => {
  for (const proof of ["sent", "discard", "rejected"]) {
    const start = deliveryFixture(), first = start("first");
    const outcome = await first.action.send("chat", "alert", "report", async id => {
      first.outbox.enqueue({ id, incident: true, chatKey: "chat", purpose: "notice", text: "report" });
      assert.ok(first.outbox.dispatch(id));
      if (proof === "sent") first.outbox.sent(id);
      else first.outbox.dropped(id, "closed", proof === "rejected" ? "rejected" : undefined);
      throw Error("caller lost the result");
    });
    assert.equal(outcome.delivered, proof === "sent");
    assert.equal(!!outcome.notSent, proof === "rejected");
    const after = start("second");
    assert.equal(after.incidents.unresolved("watch", ["A"]), proof === "discard");
    if (proof === "sent") assert.ok((await after.action.send("chat", "alert", "report", async () => assert.fail("duplicate"))).delivered);
  }
});

test("own history keeps an earlier refusal visible after later successful sends and restart", async () => {
  const path = join(tempDir("receipt-history-"), "runs.jsonl");
  const hook = { slug: "watch", name: "Watch", path: "/p", webhook: true };
  let calls = 0;
  const make = () => new Scheduler({
    path, due: async () => [], hooked: async () => [hook], defaultAgent: () => "ada", log: () => {},
    runAndSay: async (_agent, _prompt, _scope, _slug, run) => {
      assert.ok(run?.incident);
      for (let i = 0; i < 5; i++) {
        await run.incident.send("private-target-" + i, "post", "private-body", async () => {
          calls++;
          return i === 0 ? { delivered: false, notSent: true } : { delivered: true };
        });
      }
      return { result: "done", said: "processed" };
    }, run: async () => {},
  });
  await make().fireWebhook(hook, JSON.stringify({ alertId: "A" }), undefined, { wait: true });
  const history = make().turnReads("ada", undefined as never, {} as never).ownRuns("watch");
  assert.doesNotMatch(history, /private-/);
  const [run] = JSON.parse(history.split("\n")[1]!);
  assert.deepEqual(run.earlierReceipts, [["send", "pending", 1], ["send", "not-delivered", 1]]);
  assert.deepEqual(run.sendStatuses, ["not-delivered", "delivered", "delivered", "delivered", "delivered"]);
  assert.equal(run.receipts.length, 8);
  assert.equal(calls, 5);
});
