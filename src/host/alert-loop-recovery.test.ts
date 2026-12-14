/**
 * End-to-end acceptance of an organisation's unattended alert loop, part two (INV-3004): 异常求助, 失败恢复 and
 * 下一轮自动运行 — a run that needs a person, a run of failures, the recovery and the rounds after it.
 * The world is testing/alert-loop-world.ts; part one is alert-loop-acceptance.test.ts.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { useTempDirCleanup } from "../testing/temp-dir.ts";
import { verifyHelpEvent } from "./help-events.ts";
import { SLUG, SOURCE, STATE_FILE, type Step, type World, withAlertLoop } from "./testing/alert-loop-world.ts";

useTempDirCleanup();

const events = (w: World) => w.hooked.map(request => JSON.parse(request.body) as { eventId: string; type: string; subject: string });
const routineEntries = (w: World) => w.ledger.list().filter(entry => entry.kind === "routine");

/** Reads the source and needs a person: the credential for the system the alerts are about is missing. */
const needsCredential: Step[] = [
  { call: "bash", input: { command: SOURCE } },
  { call: "ReportRoutineOutcome", input: { outcome: "blocked", needsHuman: "credential" } },
  { say: "Blocked." },
];

/** Reads the source, writes down every alert it names as handled, declares done. */
const handled = (alerts: string[], identify = true): Step[] => [
  { call: "bash", input: { command: SOURCE } },
  { call: "write_file", input: { path: STATE_FILE, content: alerts.map(alert => `${alert}: act — handled`).join("\n") } },
  { call: "ReportRoutineOutcome", input: { outcome: "done", ...(identify ? { alertIds: alerts } : {}), reason: `handled ${alerts.join(", ")}` } },
  { say: "Handled." },
];

test("异常求助: a run that needs a person is one signed webhook event and one reminder in the app, from one episode; nothing goes to a business chat; once acknowledged it is not told again, and the next done resolves it (INV-3004)", { timeout: 60_000 }, async () => {
  await withAlertLoop(async w => {
    w.feed.set("A1", "A1 critical login from a new country");
    w.plans.push(needsCredential);
    await w.windows(1);
    assert.deepEqual([w.last().outcome, w.last().code], ["blocked", "help_credential"]);
    await w.settle();
    assert.deepEqual(events(w).map(event => event.type), ["run.needs_human"], "exactly one webhook event");
    const [request] = w.hooked;
    assert.ok(verifyHelpEvent(w.secret, request!.headers["x-lumenbox-timestamp"]!, request!.body, request!.headers["x-lumenbox-signature"]!), "signed with the organisation's secret");
    assert.equal(request!.headers["idempotency-key"], events(w)[0]!.eventId, "with a stable id a receiver dedupes on");
    const open = routineEntries(w).filter(entry => entry.resolvedAt === undefined);
    assert.equal(open.length, 1, "one item under Needs you");
    assert.equal(open[0]!.id, events(w)[0]!.subject, "the webhook event and the in-app item are the same episode");
    assert.equal(w.told.length, 1, "one reminder to the agent's person in the app");
    assert.match(w.told[0]!, /Open Needs you/);
    assert.ok(open[0]!.notifiedAt !== undefined, "the reminder was delivered and acknowledged on the item");
    assert.deepEqual(w.chat, [], "no business message: needing a person is declared, the host delivers it");
    assert.ok(!w.commands.some(command => /send|curl|webhook/i.test(command)), "and the agent ran no send of its own");

    // The next window: the alert is still owed, the run is blocked again — the same episode, counted, not told again.
    w.plans.push(needsCredential);
    await w.windows(1);
    await w.settle();
    assert.equal(w.last().outcome, "blocked");
    assert.equal(w.hooked.length, 1, "no second webhook event inside the episode");
    assert.equal(w.told.length, 1, "no second reminder once acknowledged");
    assert.equal(routineEntries(w).filter(entry => entry.resolvedAt === undefined)[0]!.attempt, 2);

    // A person adds the credential; the next run handles the alert and the episode closes, said once to the webhook.
    w.plans.push(handled(["A1"]));
    await w.windows(1);
    await w.settle();
    assert.equal(w.last().outcome, "done");
    assert.deepEqual(events(w).map(event => event.type), ["run.needs_human", "run.needs_human.resolved"]);
    assert.equal(events(w)[1]!.subject, events(w)[0]!.subject);
    assert.equal(routineEntries(w).filter(entry => entry.resolvedAt === undefined).length, 0);
  });
});

test("失败恢复 · 下一轮自动运行: failures in a row never pause the routine, it backs off with one alert for the window, the next success is one recovery notice on both outputs, and the routine is back on its schedule with the backlog handled (INV-3004)", { timeout: 60_000 }, async () => {
  await withAlertLoop(async w => {
    w.feed.set("A2", "A2 high disk full on web-1");
    w.modelDown.value = true;
    await w.windows(2);
    assert.deepEqual(w.runs().map(run => run.outcome), ["failed", "failed"]);
    // Two failures in a row: the next window waits twice the cadence instead of running, and the routine is not paused.
    await w.windows(1);
    assert.equal(w.runs().length, 2, "backed off: the window after two failures did not run");
    assert.equal(w.scheduler.holds.holdOf(SLUG), undefined, "not paused");
    w.feed.set("A3", "A3 high disk full on web-3");
    await w.windows(1);
    assert.deepEqual(w.runs().map(run => run.outcome), ["failed", "failed", "failed"]);
    assert.equal(w.scheduler.holds.holdOf(SLUG), undefined, "still not paused after three");
    await w.settle();
    assert.deepEqual(events(w).map(event => event.type), ["run.failed"], "one webhook event for the whole failure window");
    assert.equal(w.told.filter(line => /failed/.test(line)).length, 1, "and one line to its person");
    assert.match(w.told[0]!, /It is not paused/);

    // The model is back. The next run is due after the back-off; it handles both alerts that were waiting.
    w.modelDown.value = false;
    w.plans.push(handled(["A2", "A3"]));
    for (let n = 0; n < 4 && w.runs().length === 3; n++) await w.windows(1);
    assert.equal(w.last().outcome, "done");
    assert.match(w.openings.at(-1)!, /A2/, "the alert owed since the first failure");
    assert.match(w.openings.at(-1)!, /A3/, "and the one that came during the failures");
    await w.settle();
    assert.deepEqual(events(w).map(event => event.type), ["run.failed", "run.failed.resolved"], "one recovery event on the webhook");
    assert.equal(w.told.filter(line => /running well again/.test(line)).length, 1, "and one recovery line to its person");
    assert.deepEqual(w.chat, [], "neither went to a business chat");

    // 下一轮自动运行: on its normal cadence again — nothing new is quiet, a new alert is the very next window's run.
    const at = Date.parse(w.last().at);
    await w.windows(1);
    assert.deepEqual([w.last().outcome, Date.parse(w.last().at) - at], ["unchanged", 15 * 60_000]);
    w.feed.set("A4", "A4 high disk full on db-1");
    w.plans.push(handled(["A4"]));
    await w.windows(1);
    assert.deepEqual([w.last().outcome, Date.parse(w.last().at) - at], ["done", 30 * 60_000]);
    assert.equal(w.told.length, 2, "no more notices");
  });
});

test("INV-3007: an unrelated webhook and partial recovery leave the outstanding alert due", async () => {
  await withAlertLoop(async w => {
    for (const id of ["A", "C"]) w.feed.set(id, id + " missing credential");
    w.plans.push(needsCredential);
    await w.windows(1);
    w.plans.push(handled(["B"], false));
    w.down(60_000);
    await w.webhook("B repaired");
    await w.settle();
    const open = () => routineEntries(w).filter(e => e.help && !e.resolvedAt).map(e => e.help!.alertId).sort();
    assert.deepEqual(open(), ["A", "C"]);
    w.plans.push(handled(["C"], false));
    await w.windows(1, 14 * 60_000);
    assert.deepEqual(open(), ["A", "C"], "no ID cannot settle a mixed backlog");
    assert.match(w.openings.at(-1)!, /Outstanding alert IDs.*A.*C.*alertIds/);
    w.plans.push(handled(["A"], false));
    await w.windows(1);
    assert.deepEqual(open(), ["A", "C"], "the next unqualified success still settles nothing");
    assert.match(w.openings.at(-1)!, /Outstanding alert IDs.*A.*C.*alertIds/);
    w.plans.push([{ call: "ReportRoutineOutcome", input: { outcome: "done", alertIds: ["C"] } }, { say: "Done." }]);
    await w.windows(1);
    assert.deepEqual(open(), ["A"]);
    w.plans.push(handled(["A"]));
    await w.windows(1);
    await w.settle();
    assert.match(w.openings.at(-1)!, /1 new alerts: A/);
    assert.deepEqual(open(), []);
    assert.equal(events(w).filter(e => e.type.endsWith(".resolved")).length, 2);
  });
});

test("INV-3007: unscoped webhook help can be resolved by a subsequent success", async () => {
  await withAlertLoop(async w => {
    w.plans.push(needsCredential);
    await w.webhook("A missing credential");
    w.plans.push(handled(["B"], false));
    await w.webhook("B handled");
    await w.settle();
    assert.deepEqual(events(w).map(e => e.type), ["run.needs_human", "run.needs_human.resolved"]);
    assert.ok(!routineEntries(w).some(e => e.help && !e.resolvedAt));
  });
});

test("gateway errors after bash keep the original webhook and tool result without a second read (INV-3070)", { timeout: 30000 }, async () => {
  await withAlertLoop(async w => {
    const fail = () => { throw Object.assign(new Error("service unavailable"), { status: 503 }); };
    w.feed.set("A1", "A1 original data");
    const [read] = handled(["A1"]);
    w.plans.push([read!, fail, fail, ({ opening, lastResult }) => {
      assert.match(opening, /event-37/);
      assert.match(lastResult, /A1 original data/);
      return { call: "ReportRoutineOutcome", input: { outcome: "done", alertIds: ["A1"], reason: "handled A1" } };
    }, { say: "Handled." }]);
    await w.webhook("event-37");
    await w.settle();
    assert.deepEqual(w.runs().map(run => run.outcome), ["done"]);
    assert.equal(w.commands.filter(command => command === SOURCE).length, 1);
    assert.deepEqual(events(w), []);
    assert.deepEqual(routineEntries(w), []);
  });
});
