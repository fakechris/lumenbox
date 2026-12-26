// What a waiting work is owed is one count, and a work owed nothing does not go on waiting (INV-2851). Each test is a
// way a work used to stay "waiting for related work" for good, or a wake stay owed for good: a job's end that went on
// the record instead of waking, a job whose box was replaced, a cancelled work's job, a box that stopped answering.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { WorkAttention, type WorkStamp } from "../agents/work-attention.ts";
import { JobWatch, type JobWatchBox, type JobWatchDeps } from "./job-watch.ts";
import { Orchestrations, parsePlan } from "./orchestrate.ts";
import { PendingWork } from "./pending-work.ts";
import { planCards } from "./plan-cards.ts";
import { TaskStore } from "./tasks.ts";
import { readHandoff } from "./tools.ts";
import { NOTHING_OWED, owedCount, owedTo, reconsider, WaitingSweep, type WaitingWorld } from "./work-owed.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const T0 = new Date("2026-12-10T09:00:00Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const said = (id: string) => ({ id, admissionKind:"person" as const, fromId:"user", fromName: "user", text: "build it and tell me", priority: false, receivedAt: "" });
const until = async (reached: () => boolean): Promise<void> => { for (let tries = 0; tries < 400 && !reached(); tries += 1) await new Promise(resolve => setTimeout(resolve, 5)); };

/** One host as the rule reads it: real work roots, a real ledger on disk, a real job watch, wired as the host wires them. */
function host(box: JobWatchBox | (() => JobWatchBox | undefined), more: Partial<JobWatchDeps> = {}) {
  const ledger = new PendingWork(join(tempDir("agentbox-owed-"), "pending-work.jsonl"));
  const attention = new WorkAttention(), woken: string[] = [], told: string[] = [], logs: string[] = [];
  let active = false;
  const world: WaitingWorld = {
    attention, approvals: () => [], queued: () => 0, ledger: () => ledger.open(), active: () => active,
    wake: agentId => { woken.push(agentId); }, log: line => { logs.push(line); },
  };
  const again = (workId: string | undefined): void => { if (workId !== undefined) reconsider(world, workId, at(0)); };
  ledger.onSettled(item => again(item.workId));
  const watch = new JobWatch({
    box: typeof box === "function" ? box : () => box, ledger: () => ledger, log: line => { logs.push(line); }, pollMs: 5, mergeMs: 5, retryMs: 5,
    isCancelled: id => attention.cancelled(id) !== undefined,
    started: job => { if (job.work) attention.hold(job.work, job.jobId); },
    released: job => { if (job.work) { attention.release(job.work, job.jobId); again(job.work.id); } },
    wake: async (_agent, _conversation, text) => { told.push(text); },
    ...more,
  });
  /** A person's request whose turn started a job and ended: the work waits for related work, as the turn's end decides it. */
  const waitingOn = (job: Pick<Parameters<JobWatch["watch"]>[0], "agentId" | "jobId" | "command" | "onEnd">, conversation = "main"): WorkStamp => {
    const stamp = attention.begin("mia", conversation, [said(`m-${job.jobId}`)])!;
    watch.watch({ ...job, conversation, work: stamp });
    assert.ok(owedCount(owedTo(world, attention.byId(stamp.id)!)) > 0, "the turn ends with something owed");
    attention.settle(stamp, "waiting", "waiting for related work", "dependency", "answered");
    return stamp;
  };
  const owedWakes = () => ledger.open().filter(row => row.kind === "job-wake").map(row => String(row.data?.jobId));
  return { ledger, attention, world, watch, woken, told, logs, waitingOn, owedWakes, setActive: (value: boolean) => { active = value; } };
}

const exits = (code: number): JobWatchBox => ({
  waitForJob: async request => ({ running: false, exit_code: code, log_path: `/jobs/${request.job_id}.log`, tail: "", reason: "exited" }),
  killJob: async () => {},
});

test("one count of what a work is owed: consents, holds and peers, queued messages, ledger records; reminders and command records are not awaited", () => {
  const work = { id: "w1", owner: "mia", conversation: "main", generation: 1, epoch: 0, awaiting: ["zed", "volatile:job-1"] };
  const world = {
    approvals: () => [{ returnTo: { work: { id: "w1" } } }, { returnTo: { work: { id: "w2" } } }, {}],
    queued: (agentId: string, of: { id: string }) => (agentId === "mia" && of.id === "w1" ? 2 : 0),
    ledger: () => [
      { id: "pw-1", kind: "job-wake" as const, workId: "w1" }, { id: "pw-2", kind: "fork" as const, workId: "w1" }, { id: "pw-3", kind: "reminder" as const, workId: "w1" },
      { id: "pw-4", kind: "command" as const, workId: "w1" }, { id: "pw-5", kind: "orchestrate" as const, workId: "w2" },
    ],
  };
  const owed = owedTo(world, work);
  assert.deepEqual(owed, { approvals: 1, awaiting: ["zed", "volatile:job-1"], queued: 2, ledger: ["job-wake:pw-1", "fork:pw-2"], reports: [] });
  assert.equal(owedCount(owed), 7);
  assert.equal(owedCount(owedTo({ ...world, reports: of => (of.id === "w1" ? ["pw-9"] : []) }, work)), 8, "a fork's report on record that no turn of the work has read is owed, with nothing queued for it");
  assert.deepEqual(owedTo(world, work, "w2").ledger, ["orchestrate:pw-5"], "a turn resumed under another id reads that id's records");
  assert.equal(owedCount(owedTo({ approvals: () => [], queued: () => 0, ledger: () => [] }, { ...work, awaiting: [] })), 0);
});

test("a job that ends without waking its agent ends the work that waited on it (02-F5)", async () => {
  // Under "wake only on failure", a success goes on the record for the next turn: nobody is woken.
  const quiet = host(exits(0));
  const first = quiet.waitingOn({ agentId: "mia", jobId: "job-quiet", command: "npm run build", onEnd: "wake_on_failure" });
  await until(() => quiet.attention.byId(first.id)!.status !== "waiting");
  assert.deepEqual([quiet.attention.byId(first.id)!.status, quiet.attention.byId(first.id)!.reason], ["answered", NOTHING_OWED]);
  assert.deepEqual(quiet.owedWakes(), [], "its wake is settled");
  assert.equal(quiet.told.length, 0, "and no turn was started for it");
  assert.deepEqual(quiet.woken, ["mia"], "what the conversation held behind the work may start");
  assert.equal(quiet.watch.takeRecorded("mia", "main").length, 1, "the end is on the record for the agent's next turn");

  // The wake was promised, and the conversation's wakes were then turned off: the end is nobody's to hear.
  const muted = host(exits(0));
  muted.watch.suppressConversationWakes("mia", "main");
  const second = muted.waitingOn({ agentId: "mia", jobId: "job-muted", command: "make", onEnd: "wake" });
  await until(() => muted.attention.byId(second.id)!.status !== "waiting");
  assert.equal(muted.attention.byId(second.id)!.status, "answered");

  // The box was replaced while the job ran: its end belongs to a computer that is gone, and the wake is dropped.
  let generation = 1, release: () => void = () => {};
  const replaced = host({ waitForJob: () => new Promise(resolve => { release = () => resolve({ running: false, exit_code: 0, log_path: "", tail: "", reason: "exited" }); }), killJob: async () => {} }, { generation: () => generation });
  const third = replaced.waitingOn({ agentId: "mia", jobId: "job-stale", command: "make", onEnd: "wake" });
  generation = 2; release();
  await until(() => replaced.attention.byId(third.id)!.status !== "waiting");
  assert.equal(replaced.attention.byId(third.id)!.status, "answered");
  assert.deepEqual(replaced.owedWakes(), []);
});

test("a job whose end does wake leaves its work waiting until that turn, and a work with a turn running is not ended under it", async () => {
  const h = host(exits(1));
  h.setActive(true); // the wake's own turn holds the conversation from the moment it is sent
  const stamp = h.waitingOn({ agentId: "mia", jobId: "job-failed", command: "npm test", onEnd: "wake_on_failure" });
  await until(() => h.told.length === 1 && h.owedWakes().length === 0);
  assert.equal(h.told.length, 1, "the agent is told the job failed");
  assert.equal(h.attention.byId(stamp.id)!.status, "waiting", "the work is the running turn's to settle, not the sweep's");
  assert.equal(reconsider(h.world, stamp.id), "running");
});

test("the sweep ends a work found waiting on nothing on its second look, and nothing that is owed, running, or waiting for something else", () => {
  const h = host(exits(0));
  const stranded = h.attention.begin("mia", "main", [said("m1")])!, owed = h.attention.begin("mia", "side", [said("m2")])!, asked = h.attention.begin("mia", "third", [said("m3")])!;
  for (const stamp of [stranded, owed]) h.attention.settle(stamp, "waiting", "waiting for related work", "dependency", "answered");
  h.attention.settle(asked, "waiting", "waiting for confirmation", "confirmation");
  h.ledger.prepare({ agentId: "mia", kind: "fork", parent: "side", child: "fork/side-1", brief: "look it up", workId: owed.id });
  const sweep = new WaitingSweep(h.world, 60_000);
  assert.deepEqual(sweep.pass(at(0)), [], "the first look ends nothing: what it waits for may be a moment away");
  assert.deepEqual(sweep.pass(at(30)), [], "nor a look inside the grace");
  assert.deepEqual(sweep.pass(at(61)), [stranded.id]);
  assert.deepEqual([h.attention.byId(stranded.id)!.status, h.attention.byId(owed.id)!.status, h.attention.byId(asked.id)!.status], ["answered", "waiting", "waiting"]);
  assert.deepEqual(h.woken, ["mia"]);
  assert.deepEqual(sweep.pass(at(200)), [], "once");

  // Seen stranded, then something arrives for it: the next look starts over.
  const back = h.attention.begin("mia", "fourth", [said("m4")])!;
  h.attention.settle(back, "waiting", "waiting for related work", "dependency", "answered");
  sweep.pass(at(300));
  const row = h.ledger.prepare({ agentId: "mia", kind: "fork", parent: "fourth", child: "fork/fourth-1", brief: "one more", workId: back.id });
  assert.deepEqual(sweep.pass(at(400)), []);
  h.setActive(true);
  h.ledger.commit([{ id: row, how: "done" }]);
  assert.equal(h.attention.byId(back.id)!.status, "waiting", "its record settled while a turn runs: that turn decides");
  h.setActive(false);
  assert.deepEqual(sweep.pass(at(500)), [], "a first look again");
  assert.deepEqual(sweep.pass(at(561)), [back.id]);
});

test("a work that ends with a card closes the card by the board's rule for a turn that ended", () => {
  const h = host(exits(0)), tasks = new TaskStore(null);
  const stamp = h.attention.begin("mia", "main", [said("m1")])!;
  const card = tasks.create({ title: "Build it", requester: "principal-chris", assigneeId: "mia", conversation: "main", workRoot: { state: { ...h.attention.byId(stamp.id)! }, automatic: true }, now: T0 })!;
  tasks.update(card.id, { status: "doing" }, "host", undefined, at(1));
  h.attention.settle(stamp, "waiting", "waiting for related work", "dependency", "answered");
  const world: WaitingWorld = { ...h.world, attention: { ...h.world.attention, all: () => h.attention.all().map(work => ({ ...work, taskId: card.id })), byId: id => ({ ...h.attention.byId(id)!, taskId: card.id }), get: (a, c) => h.attention.get(a, c), settle: (s, status, reason) => h.attention.settle(s, status, reason) }, tasks };
  assert.equal(reconsider(world, stamp.id, at(2)), "ended");
  assert.equal(tasks.get(card.id)!.status, "done", "a one-shot request ends when its work does");
  assert.equal(tasks.get(card.id)!.history.at(-1)!.closed, "delivery", "ended on delivery, not accepted by anybody");
});

test("a cancelled work's job is stopped and its wake settled, so the next start does not watch it again (02-F10)", async () => {
  const killed: string[] = [];
  const h = host({ waitForJob: async () => ({ running: true, log_path: "", tail: "", reason: "timeout" }), killJob: async id => { killed.push(id); } });
  const stamp = h.waitingOn({ agentId: "mia", jobId: "job-long", command: "sleep 900", onEnd: "wake" });
  assert.deepEqual(h.owedWakes(), ["job-long"]);
  h.attention.cancel(stamp, "principal-chris", "stopped by the person");
  await until(() => h.owedWakes().length === 0);
  assert.deepEqual(h.owedWakes(), [], "nobody is owed the end of a job whose work was cancelled");
  assert.ok(killed.includes("job-long"));
  h.watch.stop();
  // The next process over the same ledger has nothing to take up, and sends no second kill.
  const before = killed.length;
  const next = new JobWatch({ box: () => ({ waitForJob: async () => ({ running: true, log_path: "", tail: "", reason: "timeout" }), killJob: async id => { killed.push(id); } }), ledger: () => h.ledger, wake: async () => {}, log: () => {}, isCancelled: () => true, pollMs: 5 });
  assert.equal(next.recover(), 0);
  assert.equal(killed.length, before);
  next.stop();
});

test("a box that fails to answer about a job is asked again; out of reach for too long, the wake it owes is told as lost (02-F11)", async () => {
  // Two waits fail (a tunnel hiccup), then the box answers: the watch went on and the agent is woken once.
  let calls = 0;
  const flaky = host({
    waitForJob: async request => { calls += 1; if (calls <= 2) throw new Error("socket hang up"); return { running: false, exit_code: 1, log_path: `/jobs/${request.job_id}.log`, tail: "2 tests failed", reason: "exited" }; },
    killJob: async () => {},
  });
  flaky.setActive(true);
  flaky.waitingOn({ agentId: "mia", jobId: "job-flaky", command: "npm test", onEnd: "wake" });
  await until(() => flaky.told.length === 1);
  assert.equal(calls, 3, "asked again after each failure");
  assert.match(flaky.told[0]!, /finished with exit code 1/);
  await until(() => flaky.owedWakes().length === 0);
  assert.deepEqual(flaky.owedWakes(), []);

  // No box for a while (the tunnel is down), then it is back: still the same watch.
  let connected = false;
  const away = host(() => (connected ? exits(1) : undefined));
  away.setActive(true);
  away.waitingOn({ agentId: "mia", jobId: "job-away", command: "make", onEnd: "wake" });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(away.told.length, 0);
  assert.deepEqual(away.owedWakes(), ["job-away"], "no box now is a wait, not the end of the watch");
  connected = true;
  await until(() => away.told.length === 1);
  assert.match(away.told[0]!, /finished with exit code 1/);

  // Out of reach past the limit: the promised wake is given as the fact that nobody knows, and the work is not left waiting on it.
  const gone = host({ waitForJob: async () => { throw new Error("No job job-gone"); }, killJob: async () => {} }, { lostAfterMs: 0 });
  const stamp = gone.waitingOn({ agentId: "mia", jobId: "job-gone", command: "make deploy", onEnd: "wake" });
  await until(() => gone.told.length === 1 && gone.owedWakes().length === 0);
  assert.match(gone.told[0]!, /could no longer be followed.*job-gone/s);
  assert.match(gone.told[0]!, /Whether it finished is not known/);
  assert.deepEqual(gone.owedWakes(), []);
  await until(() => gone.attention.byId(stamp.id)!.status !== "waiting");
  assert.equal(gone.attention.byId(stamp.id)!.status, "answered", "the test's wake starts no turn, so nothing is owed and the work ends");
  for (const h of [flaky, away, gone]) h.watch.stop();
});

test("a plan is on the ledger before its cards are on the board, and a task waits only on cards the plan's record holds (02-F16)", async () => {
  const dir = tempDir("agentbox-plan-ledger-");
  const parsed = parsePlan({ brief: "Vendors", items: ["acme", "globex"], prompt: "Price of {{item}}" });
  assert.ok("plan" in parsed);
  const world = (ledger: PendingWork) => {
    const tasks = new TaskStore(null);
    tasks.create({ title: "Survey the vendors", requester: "p", assigneeId: "ada", conversation: "main", now: T0 });
    tasks.update("t1", { status: "doing" }, "ada", undefined, at(1));
    const orchestrations = new Orchestrations({
      pendingWork: ledger, policy: { requestConfirmation: () => { throw new Error("not asked"); }, pending: () => [] },
      runChild: async () => 'a price\nHANDOFF: {"status":"done","reason":"ok"}', readHandoff, deliver: () => true, resultsDir: join(dir, "orchestrations"), board: planCards(tasks),
    });
    return { tasks, orchestrations, submit: () => orchestrations.submit({ taskId: "t1", agentId: "ada", agentName: "Ada", parent: "main", plan: parsed.plan }) };
  };

  // The ledger cannot be written: the plan is refused with nothing on the board.
  const unwritable = new PendingWork(join(dir, "a", "pending-work.jsonl"));
  unwritable.prepare = () => { throw new Error("ENOSPC: no space left on device"); };
  const refused = world(unwritable);
  assert.throws(() => refused.submit(), /ENOSPC/);
  assert.equal(refused.tasks.list().length, 1, "no card was opened for a plan that is not on the ledger");
  assert.equal(refused.tasks.get("t1")!.blockedBy, undefined, "and the task waits on nothing");

  // The order, seen from the board: when the cards are handed to the plan's record the plan is already open on the
  // ledger, and only after they are written down is the task made to wait on them.
  const ledger = new PendingWork(join(dir, "b", "pending-work.jsonl")), ordered = world(ledger), noted = ledger.noted.bind(ledger);
  let seen: { open: number; waits: string[] | undefined } | undefined;
  ledger.noted = (id, data, now) => { seen = { open: ledger.open().filter(row => row.kind === "orchestrate" && row.id === id).length, waits: ordered.tasks.get("t1")!.blockedBy }; noted(id, data, now); };
  ordered.submit();
  assert.deepEqual(seen, { open: 1, waits: undefined });
  assert.deepEqual(ordered.tasks.get("t1")!.blockedBy, ["t2", "t3"]);
  assert.deepEqual(new PendingWork(join(dir, "b", "pending-work.jsonl")).open().find(row => row.kind === "orchestrate")?.data?.cards, ["t2", "t3"], "another process over the same file reads the cards");
  await ordered.orchestrations.idle();

  // The cards cannot be written down: they close, the plan's record goes, and the task is not left waiting on them.
  const half = new PendingWork(join(dir, "c", "pending-work.jsonl"));
  half.noted = () => { throw new Error("EIO: i/o error"); };
  const failed = world(half);
  assert.throws(() => failed.submit(), /EIO/);
  assert.deepEqual(failed.tasks.list().filter(task => task.id !== "t1").map(task => task.status), ["dropped", "dropped"], "the cards made so far are closed");
  assert.equal(failed.tasks.get("t1")!.blockedBy, undefined);
  assert.deepEqual(half.open(), [], "no plan is left open with nothing behind it");
});

test("a legacy dependency without an answer remains actionable after the quiet sweep", () => {
  const h = host(() => undefined);
  const stamp = h.attention.begin("mia", "main", [said("old")])!;
  h.attention.settle(stamp, "waiting", "answered", "dependency");
  const sweep = new WaitingSweep(h.world);
  sweep.pass(at(0));
  assert.deepEqual(sweep.pass(at(61)), []);
  const state = h.attention.byId(stamp.id)!;
  assert.deepEqual([state.status, state.wait], ["waiting", "handoff"]);
  assert.equal(reconsider(h.world, stamp.id), "not-waiting");
});
