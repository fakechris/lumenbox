/**
 * The exception list (INV-1741): five sources enter it, the same failure is one entry with a count,
 * each Retry goes down its own kind's path, and a resolved entry stays a week.
 */

import { test } from "node:test";
import { COMPLETED, failed } from "../agents/turn-outcome.ts";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { attentionFor, isDecision } from "./attention.ts";
import { ExceptionLedger, groupExceptions, KEEP_RESOLVED_MS, LEDGER_KIND, noteJobEnd, noteRoutineHelp, noteRoutineEnd, noteRoutineStall, noteTurnEnd, noteUrgentEvent, retryException, type RetryDeps } from "./exceptions.ts";
import type { NamedStall } from "./routine-stall.ts";
import { noteDelivery } from "../web/exception-routes.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function fixture(taskOf?: (agentId: string, conversation: string) => string | undefined) {
  const dir = tempDir("agentbox-exceptions-");
  let clock = new Date("2026-11-07T09:00:00Z");
  const ledger = new ExceptionLedger(join(dir, "exceptions.jsonl"), { now: () => clock, ...(taskOf !== undefined ? { taskOf } : {}) });
  return { dir, ledger, advance: (ms: number) => { clock = new Date(clock.getTime() + ms); }, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Records which path each Retry took; each answer can be set per test. */
function retryDeps(over: Partial<RetryDeps> = {}): { deps: RetryDeps; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      rerunTurn: async (agent, conversation, note) => { calls.push(`turn ${agent}/${conversation}: ${note.split("\n")[0]}`); },
      redeliver: async chatKey => { calls.push(`delivery ${chatKey}`); return { tried: 1, sent: 1 }; },
      runRoutine: async slug => { calls.push(`routine ${slug}`); return { ok: true }; },
      reconnectBox: async () => { calls.push("box"); return { connected: true, detail: "answering" }; },
      ...over,
    },
  };
}

test("a turn's failure is closed by a completed turn of the same task, not by whatever happens next in the conversation (INV-3423)", () => {
  let current = "t7";
  const f = fixture((agent, conversation) => (agent === "ada" && conversation === "c1" ? current : undefined));
  try {
    const open = () => f.ledger.list().filter(entry => entry.resolvedAt === undefined).map(entry => `${entry.kind}:${entry.task}`);
    noteTurnEnd(f.ledger, "ada", "c1", [{ lane: "user" }], failed(new Error("provider 500")));
    assert.deepEqual(open(), ["turn:t7"]);
    // Turns that ended without showing the failure is over: cut at a budget, stopped, waiting on a person, never started.
    for (const outcome of [{ how: "budget", which: "spend_limit" }, { how: "interrupted", by: "person" }, { how: "completed", as: "waiting_confirmation" }, { how: "completed", as: "empty_output" },
      { how: "not_started", code: "nothing-to-run", reason: "nothing" }] as const) {
      noteTurnEnd(f.ledger, "ada", "c1", [{ lane: "user" }], outcome);
      assert.deepEqual(open(), ["turn:t7"], JSON.stringify(outcome));
    }
    // A turn that completed for other work: said by the turn itself, or read from what the conversation is on now.
    noteTurnEnd(f.ledger, "ada", "c1", [{ lane: "user" }], COMPLETED, "t9");
    current = "t8";
    noteTurnEnd(f.ledger, "ada", "c1", [{ lane: "user" }], COMPLETED);
    assert.deepEqual(open(), ["turn:t7"], "another task completing a turn does not close it");
    noteTurnEnd(f.ledger, "ada", "c1", [{ lane: "user" }], COMPLETED, "t7");
    assert.deepEqual(open(), []);
    assert.equal(f.ledger.list()[0]?.resolution, "succeeded");
    // A Retry pressed on the entry runs as a message of its own, under a task of its own: completing, it is that failure tried again
    // and done. Cut short, it closes nothing.
    noteTurnEnd(f.ledger, "ada", "c1", [{ lane: "user" }], failed(new Error("provider 500")), "t7");
    noteTurnEnd(f.ledger, "ada", "c1", [{ lane: "user", origin: "host:retry" }], { how: "budget", which: "spend_limit" }, "t10");
    assert.deepEqual(open(), ["turn:t7"]);
    noteTurnEnd(f.ledger, "ada", "c1", [{ lane: "user", origin: "host:retry" }], COMPLETED, "t10");
    assert.deepEqual(open(), [], "the retried turn completed: the entry does not stay open behind a task id the retry never had");
  } finally {
    f.cleanup();
  }
});

test("each of the five sources enters the list under its task, and a success resolves it", () => {
  const f = fixture((agent, conversation) => (agent === "ada" && conversation === "c1" ? "t7" : undefined));
  try {
    assert.equal(LEDGER_KIND, "feed");
    noteTurnEnd(f.ledger, "ada", "c1", [{ lane: "user" }], failed(new Error("429 Too Many Requests: the plan ran out")));
    noteJobEnd(f.ledger, { agentId: "ada", conversation: "c1", jobId: "build-id", command: "npm run build" }, { exit_code: 2, tail: "compiling\nerror TS2304: Cannot find name" });
    noteDelivery(f.ledger, "failed", { chatKey: "feishu:oc_room", error: "socket hang up" }, chatKey => (chatKey === "feishu:oc_room" ? "t7" : undefined));
    noteRoutineEnd(f.ledger, "morning-brief", "ada", "failed", "its turn failed (network)");
    f.ledger.failed({ kind: "box", subject: "box-1", reason: "connect ECONNREFUSED" });

    const open = f.ledger.list();
    assert.deepEqual(open.map(entry => entry.kind).sort(), ["box", "delivery", "job", "routine", "turn"]);
    const job = open.find(entry => entry.kind === "job")!;
    assert.equal(job.task, "t7", "a job is its conversation's task's");
    assert.equal(job.reason, "exit code 2: error TS2304: Cannot find name", "the reason is the exit and the last line it printed");
    assert.equal(open.find(entry => entry.kind === "delivery")!.task, "t7");

    const groups = groupExceptions(open, id => (id === "t7" ? "Ship the build" : undefined));
    assert.equal(groups[0]!.title, "t7: Ship the build");
    assert.equal(groups[0]!.open, 3, "turn, job and delivery under the task; routine and box under their kinds");
    assert.deepEqual(groups.slice(1).map(group => group.title).sort(), ["box", "routine"]);

    // Each source's success resolves its own entry and nothing else.
    noteJobEnd(f.ledger, { agentId: "ada", conversation: "c1", jobId: "build-id", command: "npm run build" }, { exit_code: 0, tail: "" });
    noteTurnEnd(f.ledger, "ada", "c1", [{ lane: "user" }], COMPLETED);
    noteDelivery(f.ledger, "sent", { chatKey: "feishu:oc_room" }, () => undefined);
    noteRoutineEnd(f.ledger, "morning-brief", "ada", "partial", undefined);
    assert.equal(f.ledger.list().find(entry => entry.kind === "routine")?.resolution, undefined, "partial does not clear a historical routine exception (INV-2958)");
    noteRoutineEnd(f.ledger, "morning-brief", "ada", "done", undefined);
    f.ledger.succeeded({ kind: "box", subject: "box-1" });
    assert.ok(f.ledger.list().every(entry => entry.resolution === "succeeded"));
  } finally {
    f.cleanup();
  }
});

test("the same failure is one entry with a count; a new kind of reason or a break after a fix is a new one", () => {
  const f = fixture();
  try {
    const job = { agentId: "ada", conversation: "c1", jobId: "tests-id", command: "pytest" };
    noteJobEnd(f.ledger, job, { exit_code: 1, tail: "1 failed" });
    f.advance(60_000);
    noteJobEnd(f.ledger, job, { exit_code: 1, tail: "2 failed" });
    let entries = f.ledger.list();
    assert.equal(entries.length, 1, "not one line per failure");
    assert.equal(entries[0]!.attempt, 2);
    assert.equal(entries[0]!.reason, "exit code 1: 2 failed", "the latest reason");
    const first = entries[0]!.id;

    // Killed at the cap is a timeout, not a tool error: a different kind of reason, its own entry.
    noteJobEnd(f.ledger, job, { killed: true, tail: "" });
    assert.equal(f.ledger.list().length, 2);

    noteJobEnd(f.ledger, job, { exit_code: 0, tail: "" });
    noteJobEnd(f.ledger, job, { exit_code: 1, tail: "1 failed" });
    entries = f.ledger.list();
    const again = entries.find(entry => entry.resolvedAt === undefined)!;
    assert.notEqual(again.id, first, "broken again after it worked is a new episode");
    assert.equal(again.attempt, 1);
  } finally {
    f.cleanup();
  }
});

test("a background turn's failure is its source's to count, not a second line", () => {
  const f = fixture();
  try {
    noteTurnEnd(f.ledger, "ada", "main", [{ lane: "background" }], failed(new Error("provider overloaded")));
    assert.equal(f.ledger.list().length, 0);
    noteTurnEnd(f.ledger, "ada", "main", [{ lane: "user" }, { lane: "background" }], failed(new Error("provider overloaded")));
    assert.equal(f.ledger.list().length, 1, "a person's message in the turn makes it a turn failure");
  } finally {
    f.cleanup();
  }
});

test("Retry goes down each kind's own path and settles what it can know at once", async () => {
  const f = fixture();
  try {
    noteTurnEnd(f.ledger, "ada", "c1", [{ lane: "user" }], failed(new Error("tool exploded")));
    noteJobEnd(f.ledger, { agentId: "ada", conversation: "c1", command: "make" }, { exit_code: 2, tail: "" });
    noteDelivery(f.ledger, "failed", { chatKey: "dingtalk:cid", error: "timeout" }, () => undefined);
    noteRoutineEnd(f.ledger, "digest", "ada", "failed", "its turn failed (rate_limit)");
    f.ledger.failed({ kind: "box", subject: "box-1", reason: "ECONNREFUSED" });
    const { deps, calls } = retryDeps();
    const id = (kind: string) => f.ledger.list().find(entry => entry.kind === kind)!.id;

    const turn = await retryException(f.ledger, id("turn"), "Chris", deps);
    assert.equal(turn.ok, true);
    assert.equal(f.ledger.get(id("turn"))!.resolvedAt, undefined, "a turn is settled by how the new turn ends, not by starting it");
    assert.equal(f.ledger.get(id("turn"))!.retriedBy, "Chris");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls[0], "turn ada/c1: [host] Your last turn here failed (1 time): tool exploded");

    assert.equal((await retryException(f.ledger, id("job"), "Chris", deps)).ok, false);
    assert.deepEqual(await retryException(f.ledger, id("delivery"), "Chris", deps), { ok: true, detail: "1 message sent", resolved: true });
    assert.deepEqual(await retryException(f.ledger, id("routine"), "Chris", deps), { ok: true, detail: "the routine is running" });
    assert.deepEqual(await retryException(f.ledger, id("box"), "Chris", deps), { ok: true, detail: "answering", resolved: true });
    assert.deepEqual(calls.slice(1), ["delivery dingtalk:cid", "routine digest", "box"]);

    assert.deepEqual(await retryException(f.ledger, id("box"), "Chris", deps), { ok: false, detail: "already resolved" });

    // A task still blocked by another (INV-1740) is not started by a Retry: the turn is refused, the entry left as it was.
    noteTurnEnd(f.ledger, "ada", "c9", [{ lane: "user" }], failed(new Error("tool exploded")));
    const blockedTurn = f.ledger.list().find(entry => entry.kind === "turn" && entry.conversation === "c9")!.id;
    f.ledger.failed({ kind: "turn", agent: "ada", conversation: "c9", subject: "c9", task: "t9", reason: "tool exploded" });
    const onTask = f.ledger.list().find(entry => entry.task === "t9")!;
    const gated = retryDeps({ notReady: task => (task === "t9" ? "t9 is blocked by t5, which is not finished, so it has not started." : undefined) });
    assert.deepEqual(await retryException(f.ledger, onTask.id, "Chris", gated.deps), { ok: false, detail: "t9 is blocked by t5, which is not finished, so it has not started." });
    assert.deepEqual(gated.calls, [], "nothing was started");
    assert.equal(f.ledger.get(onTask.id)!.attempt, 1, "a refusal is not another failure");
    assert.equal((await retryException(f.ledger, blockedTurn, "Chris", gated.deps)).ok, true, "an entry with no blocked task retries as before");
  } finally {
    f.cleanup();
  }
});

test("job summaries cannot be replayed, unknown exits stay open and delivery retries report partial failures", async () => {
  const f = fixture();
  try {
    noteJobEnd(f.ledger, { agentId: "ada", conversation: "c1", command: "make" }, { exit_code: 2, tail: "" });
    const id = f.ledger.list()[0]!.id;
    const legacy = retryDeps();
    assert.equal((await retryException(f.ledger, id, "Chris", legacy.deps)).ok, false);
    assert.deepEqual(legacy.calls, []);
    const command = "x".repeat(510);
    const job = { agentId: "ada", conversation: "c1", command, jobId: "original" };
    noteJobEnd(f.ledger, job, { tail: "" });
    noteJobEnd(f.ledger, { ...job, jobId: "different" }, { exit_code: 0, tail: "" });
    const open = f.ledger.list().find(entry => entry.subject.includes("original"))!;
    assert.equal(open.reason, "exit unknown");
    assert.equal(open.resolvedAt, undefined);
    assert.equal((await retryException(f.ledger, open.id, "Chris", legacy.deps)).ok, false);
    assert.equal(f.ledger.get(open.id)!.retriedBy, undefined);

    noteDelivery(f.ledger, "failed", { chatKey: "dingtalk:cid", error: "timeout" }, () => undefined);
    const delivery = f.ledger.list().find(entry => entry.kind === "delivery")!.id;
    const halfSent = retryDeps({ redeliver: async () => ({ tried: 2, sent: 1 }) });
    assert.deepEqual(await retryException(f.ledger, delivery, "Chris", halfSent.deps), { ok: false, detail: "1 of 2 still not sent" });
  } finally {
    f.cleanup();
  }
});

test("Hand to me makes it a decision on the attention strip; Dismiss resolves it", () => {
  const f = fixture();
  try {
    noteRoutineEnd(f.ledger, "digest", "ada", "failed", "its turn failed (auth)");
    const entry = f.ledger.list()[0]!;
    f.ledger.hand(entry.id, "Chris");
    const handed = f.ledger.list().filter(item => item.handedAt !== undefined && item.resolvedAt === undefined);
    const attention = attentionFor({ principalId: "p1", identities: [], tasks: [], questions: [], nameOf: id => id, exceptionsHanded: handed });
    const item = attention.mine.find(candidate => candidate.kind === "exception");
    assert.equal(item?.ref, entry.id);
    assert.match(item?.title ?? "", /routine failed 1 time: digest/);
    assert.equal(isDecision(item!), true, "counted with the decisions, not a row of its own");

    f.ledger.dismiss(entry.id, "Chris");
    assert.equal(f.ledger.get(entry.id)!.resolution, "dismissed");
    assert.equal(f.ledger.get(entry.id)!.resolvedBy, "Chris");
  } finally {
    f.cleanup();
  }
});

test("a resolved entry stays a week, and a compaction keeps every count and decision", () => {
  const f = fixture();
  try {
    f.ledger.failed({ kind: "box", subject: "box-1", reason: "ECONNREFUSED" });
    f.ledger.succeeded({ kind: "box", subject: "box-1" });
    noteJobEnd(f.ledger, { agentId: "ada", conversation: "c1", command: "make" }, { exit_code: 2, tail: "" });
    noteJobEnd(f.ledger, { agentId: "ada", conversation: "c1", command: "make" }, { exit_code: 2, tail: "" });
    const job = f.ledger.list().find(entry => entry.kind === "job")!;
    f.ledger.hand(job.id, "Chris");

    f.advance(KEEP_RESOLVED_MS - 60_000);
    assert.equal(f.ledger.list().length, 2, "six days later the resolved one is still history");
    f.advance(120_000);
    assert.deepEqual(f.ledger.list().map(entry => entry.kind), ["job"], "past a week it is gone; the open one stays");

    f.ledger.compact();
    const after = f.ledger.get(job.id)!;
    assert.equal(after.attempt, 2);
    assert.equal(after.handedBy, "Chris");
    assert.ok(!readFileSync(join(f.dir, "exceptions.jsonl"), "utf8").includes("box-1"), "the expired entry left the file");
  } finally {
    f.cleanup();
  }
});

test("a routine's skipped windows are one entry whatever stood in the way of each; it survives a compaction as two lines, and a Retry that is still refused says why (INV-2646)", async () => {
  const f = fixture();
  try {
    const stall = (count: number, more: Partial<NamedStall>): NamedStall => ({ slug: "watch", name: "Watch", agent: "ada", since: "2026-11-07T09:00:00.000Z", at: "2026-11-07T09:00:00.000Z", count, code: "member_paused", reason: "Ada is paused; resume them, then run this again", causes: {}, streak: count, ...more });
    noteRoutineEnd(f.ledger, "watch", "ada", "failed", "the model refused");
    for (let n = 1; n <= 40; n++) noteRoutineStall(f.ledger, stall(n, { by: "Chris" }), () => "Ada");
    noteRoutineStall(f.ledger, stall(41, { code: "member_busy", reason: "Ada is waiting on an earlier request in this chat (unfinished plan)", card: { id: "t12", title: "Host work: 39b1a312" } }), () => "Ada");
    const skipped = f.ledger.list().filter(entry => entry.skip !== undefined);
    assert.equal(skipped.length, 1, "paused, then busy: still the one entry, saying where it stands now");
    assert.deepEqual([skipped[0]!.attempt, skipped[0]!.skip?.code, skipped[0]!.skip?.card?.id], [41, "member_busy", "t12"]);
    assert.match(skipped[0]!.reason, /41 windows skipped since 2026-11-07 09:00Z\. Ada is waiting on t12 "Host work: 39b1a312" in the routine's chat\. Answer it or stop it/);
    assert.equal(f.ledger.list().length, 2, "the failed run is its own entry");

    f.ledger.compact();
    assert.equal(readFileSync(join(f.dir, "exceptions.jsonl"), "utf8").trim().split("\n").length, 3, "41 windows are two lines after a compaction, not 41");
    assert.deepEqual([f.ledger.get(skipped[0]!.id)?.attempt, f.ledger.get(skipped[0]!.id)?.skip?.card?.title], [41, "Host work: 39b1a312"]);

    const { deps } = retryDeps({ runRoutine: async () => ({ ok: false, reason: "Watch did not run: Ada is waiting on an earlier request in this chat (unfinished plan); answer or stop it there, then run this again" }) });
    assert.match((await retryException(f.ledger, skipped[0]!.id, "Chris", deps)).detail, /answer or stop it there/, "Retry while it is still in the way is refused with the reason");
    assert.equal(f.ledger.get(skipped[0]!.id)?.attempt, 41, "and is not a 42nd window");

    // A run starts: the skipped windows close; the failure waits for a run that works.
    noteRoutineStall(f.ledger, stall(41, { code: "member_busy" }), () => "Ada", "started");
    assert.deepEqual(f.ledger.list().map(entry => [entry.skip !== undefined, entry.resolvedAt !== undefined]).sort(), [[false, false], [true, true]]);

    // Stalled again, and the routine is switched off: nothing is due, so the entry goes without anybody running anything.
    f.advance(600_000);
    noteRoutineStall(f.ledger, stall(2, {}), () => "Ada");
    noteRoutineStall(f.ledger, stall(2, {}), () => "Ada", "off");
    assert.deepEqual(f.ledger.list().filter(entry => entry.skip !== undefined).map(entry => [entry.resolution, entry.resolvedBy ?? null]).sort(), [["dismissed", "host"], ["succeeded", null]]);

    // A one-time routine's stall whose day of grace is over (INV-2854): closed too, and no longer saying it will run.
    f.advance(600_000);
    const once = { ...stall(3, { by: "Chris" }), slug: "remind", name: "Remind" };
    noteRoutineStall(f.ledger, once, () => "Ada");
    assert.match(f.ledger.list().find(entry => entry.subject === "remind")!.reason, /Resume Ada and it runs at its next window/);
    noteRoutineStall(f.ledger, once, () => "Ada", "missed");
    const missed = f.ledger.list().find(entry => entry.subject === "remind")!;
    assert.deepEqual([missed.resolution, missed.resolvedBy], ["dismissed", "host"]);
    assert.equal(missed.reason, "Routine Remind did not run: every try since 2026-11-07 09:00Z was skipped (Ada is paused; resume them, then run this again), and the day it had to run in is over. It was missed and will not run. Run it by hand in Automations, or give it a new time in its file.");
  } finally {
    f.cleanup();
  }
});

test("an urgent event is one entry for its routine that only a person closes: a later good run of the routine leaves it, a second event counts on it (INV-2643)", () => {
  const dir = tempDir("agentbox-exceptions-urgent-");
  try {
    const ledger = new ExceptionLedger(join(dir, "exceptions.jsonl"));
    const event = { agentId: "ada", source: "webhook", routine: { slug: "disk-alert" } };
    noteUrgentEvent(ledger, event, "Urgent: Disk alert — db-1 disk at 97%. Ada is on it, and its background work has made way.");
    noteRoutineEnd(ledger, "disk-alert", "ada", "failed", "its turn failed: 529");
    assert.equal(ledger.list().filter(entry => entry.resolvedAt === undefined).length, 2, "the event and a failed run of the same routine are two things");
    noteRoutineEnd(ledger, "disk-alert", "ada", "done", undefined);
    const open = ledger.list().filter(entry => entry.resolvedAt === undefined);
    assert.deepEqual(open.map(entry => [entry.urgent, entry.subject, entry.attempt]), [[true, "disk-alert", 1]], "the run that then went well closes the failure, and not what a person has yet to see");
    noteUrgentEvent(ledger, event, "Urgent: Disk alert — db-1 disk at 99%. Ada is on it, and its background work has made way.");
    const again = new ExceptionLedger(join(dir, "exceptions.jsonl")).list().filter(entry => entry.resolvedAt === undefined);
    assert.deepEqual(again.map(entry => [entry.urgent, entry.attempt, /99%/.test(entry.reason)]), [[true, 2, true]], "read back from the file: still one entry, with the latest words and the count");
    ledger.dismiss(again[0]!.id, "chris");
    assert.deepEqual(ledger.list().filter(entry => entry.resolvedAt === undefined), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("ordinary routine recovery belongs to the covered alerts across restart and compaction (INV-3062)", () => {
  for (const result of ["unreported", "failed", "blocked"]) {
    const { ledger, dir } = fixture();
    noteRoutineEnd(ledger, "watch", "ada", result, "missing", undefined, ["A", "B"], "original");
    noteRoutineEnd(ledger, "watch", "ada", result, "missing", undefined, ["A"], "again");
    ledger.compact();
    const restarted = new ExceptionLedger(join(dir, "exceptions.jsonl"));
    const pending = () => restarted.list().filter(e => !e.resolvedAt).flatMap(e => e.work?.alertIds ?? []).sort();
    noteRoutineEnd(restarted, "watch", "ada", "noop", undefined, undefined, ["C"]);
    noteRoutineEnd(restarted, "watch", "ada", "done", undefined, undefined, []);
    assert.deepEqual(pending(), ["A", "B"]);
    const a = restarted.list().find(e => e.work?.alertIds?.includes("A"))!;
    assert.equal(a.work?.run, "original");
    assert.equal(a.attempt, 2);
    noteRoutineHelp(restarted, "watch", "ada", "input", "chris", ["B"]);
    noteRoutineEnd(restarted, "watch", "ada", "noop", undefined, undefined, ["B"]);
    assert.equal(restarted.list().some(e => e.help?.alertId === "B" && !e.resolvedAt), true);
    restarted.compact();
    assert.deepEqual(pending(), ["A"]);
    noteRoutineEnd(restarted, "watch", "ada", "done", undefined, undefined, ["A"]);
    assert.deepEqual(pending(), []);
  }
});

test("a no-op settles a covered failure after bash but is not a delivery receipt (INV-3071)", () => {
  const { ledger, dir } = fixture();
  noteRoutineEnd(ledger, "watch", "ada", "failed", "timeout", undefined, ["A"], "read", true);
  noteRoutineEnd(ledger, "watch", "ada", "blocked", "timeout", "delivery_unconfirmed", ["A"], "send", true);
  ledger.compact();
  const reopened = new ExceptionLedger(join(dir, "exceptions.jsonl"));
  noteRoutineEnd(reopened, "watch", "ada", "noop", undefined, undefined, ["A"]);
  assert.deepEqual(reopened.list().filter(e => !e.resolvedAt).map(e => e.work?.run), ["send"]);
});

test("the host refuses name-only retries of uncertain or scoped work before recording a retry (INV-3063)", async () => {
  const { ledger } = fixture(), { deps, calls } = retryDeps();
  noteRoutineEnd(ledger, "unknown", "ada", "unreported", "missing");
  noteRoutineEnd(ledger, "incident", "ada", "failed", "timeout", undefined, ["A"], "r");
  noteRoutineEnd(ledger, "delivery", "ada", "blocked", "timeout", "delivery_unconfirmed");
  noteRoutineEnd(ledger, "external", "ada", "failed", "timeout", undefined, [], "r2", true);
  noteRoutineEnd(ledger, "external", "ada", "done", undefined);
  noteRoutineEnd(ledger, "delivery", "ada", "noop", undefined);
  assert.equal(ledger.list().filter(e => !e.resolvedAt).length, 4);
  ledger.compact();
  for (const e of ledger.list()) {
    assert.equal((await retryException(ledger, e.id, "Chris", deps)).ok, false);
    assert.equal(ledger.get(e.id)?.retriedAt, undefined);
  }
  assert.deepEqual(calls, []);
});

test("reading a connector preserves retry eligibility, writing requires reconciliation", async () => {
  const { noteRoutineAction, preserveRoutineRun } = await import("./routine-retry-policy.ts");
  const run: import("./routine-outcome.ts").RoutineRunMarks = { state: "taken" };
  assert.equal(preserveRoutineRun({ ...run, trigger: "event" }), true);
  assert.equal(preserveRoutineRun(run), false);
  for (const name of ["bash", "browser_act", "DeliverFile"]) {
    const taken = { ...run };
    noteRoutineAction(taken, name, {});
    assert.equal(preserveRoutineRun(taken), true);
  }
  noteRoutineAction(run, "computer", { actions: [{ action: "screenshot" }] });
  for (const name of ["computer", "RunOnHost", "local_run", "local_copy"]) {
    const other = { ...run };
    noteRoutineAction(other, name, { actions: [{ action: "click" }] });
    assert.equal(other.reconcile, true, name);
  }
  noteRoutineAction(run, "connector_request", { method: "GET" });
  assert.equal(run.reconcile, undefined);
  noteRoutineAction(run, "connector_request", { method: "POST" });
  assert.equal(run.reconcile, true);
});

test("one command groups failures for display but only a matching job can discharge its own failure", () => {
  const f = fixture();
  try {
    const report = (jobId: string, exit_code: number) => noteJobEnd(f.ledger,
      { agentId: "ada", conversation: "c1", command: "make", jobId }, { exit_code, tail: "" });
    report("a", 1); report("b", 1);
    report("other", 0);
    const [entry] = f.ledger.list();
    assert.equal(entry?.attempt, 2);
    assert.equal(entry?.resolvedAt, undefined);
    f.ledger.compact();
    report("a", 0);
    assert.deepEqual(f.ledger.get(entry!.id)?.jobIds, ["b"]);
    f.ledger.compact();
    assert.equal(f.ledger.get(entry!.id)?.resolvedAt, undefined);
    report("b", 0);
    assert.equal(f.ledger.get(entry!.id)?.resolution, "succeeded");
    f.advance(60_000);
    noteJobEnd(f.ledger, { agentId: "ada", conversation: "c1", command: "make" }, { exit_code: 1, tail: "" });
    report("new", 0);
    assert.equal(f.ledger.list().filter(row => !row.resolvedAt).length, 1);
  } finally { f.cleanup(); }
});

test("a later explanation fills only the matching empty risk request across restart", () => {
  const { ledger, dir } = fixture();
  noteRoutineHelp(ledger, "check", "ada", "risk", "owner", ["A", "B"], { runId: "original" });
  noteRoutineHelp(ledger, "check", "ada", "risk", "owner", ["A"], { runId: "original" }, "Which address is correct?");
  noteRoutineHelp(ledger, "check", "ada", "risk", "owner", ["B"], { runId: "other" }, "Other request");
  noteRoutineHelp(ledger, "check", "ada", "risk", "owner", ["C"]);
  noteRoutineHelp(ledger, "check", "ada", "risk", "owner", ["C"], undefined, "Unknown origin");
  const reopened = new ExceptionLedger(join(dir, "exceptions.jsonl")).list();
  assert.equal(reopened.length, 3);
  assert.equal(reopened.find(row => row.help?.alertId === "C")?.help?.asked, undefined);
  assert.equal(reopened.find(row => row.help?.alertId === "A")?.help?.asked, "Which address is correct?");
  assert.equal(reopened.find(row => row.help?.alertId === "B")?.help?.asked, undefined);
});

test("an event-started failure is its own entry, so it keeps who can repeat it beside a window's failure of the same cause (INV-2098)", () => {
  const { ledger } = fixture();
  noteRoutineEnd(ledger, "intake", "ada", "failed", "timeout", undefined, [], "window-run", true);
  noteRoutineEnd(ledger, "intake", "ada", "failed", "timeout", undefined, [], "event-run", "event");
  ledger.compact();
  const open = ledger.list().filter(entry => entry.resolvedAt === undefined);
  assert.deepEqual(open.map(entry => [entry.work?.run, entry.work?.event === true]).sort(), [["event-run", true], ["window-run", false]]);
});
