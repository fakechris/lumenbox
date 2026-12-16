import { parentScope } from "./testing/recovery-owner.ts";
// The host's own wiring of the job watch (INV-2851): a settled record or a released hold has its work looked at again,
// at once; the minute's look sweeps and takes up owed wakes nobody watches; a job whose computer cannot be asked is
// not read as running; and a work that ends because nothing is owed to it reads that way everywhere a person looks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { WorkAttention, type WorkStamp } from "../agents/work-attention.ts";
import { ExceptionLedger } from "./exceptions.ts";
import { COMPUTER_OUT_OF_REACH, createJobWatch } from "./job-watch-host.ts";
import type { JobWatchBox } from "./job-watch.ts";
import { PendingWork } from "./pending-work.ts";
import { taskStage } from "./task-stage.ts";
import { TaskStore } from "./tasks.ts";
import { NOTHING_OWED } from "./work-owed.ts";
import { workWait } from "./work-reading.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const T0 = new Date("2026-12-10T09:00:00Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const until = async (reached: () => boolean): Promise<void> => { for (let tries = 0; tries < 400 && !reached(); tries += 1) await new Promise(resolve => setTimeout(resolve, 5)); };
const PERSON = "principal-chris";

/** A host as `createJobWatch` is given one: the real board, work roots kept on it, the real ledger; a bus that records what it is asked. */
function host(box: () => JobWatchBox | undefined, scheduler?: Parameters<typeof createJobWatch>[0]["scheduler"]) {
  const dir = tempDir("agentbox-watch-host-");
  const tasks = new TaskStore(null), attention = new WorkAttention(undefined, undefined, tasks.workRoots), ledger = new PendingWork(join(dir, "pending-work.jsonl"));
  const woken: string[] = [], sent: string[] = [];
  let active = false, minute: (now: Date) => void = () => {};
  const bus = {
    workAttention: attention, relatedPending: () => 0, isActive: () => active, wake: async (agentId: string) => { woken.push(agentId); }, withdrawJobReceipt: () => {},
    sendFromUser: (_agent: string, text: string) => { sent.push(text); }, runExclusive: async () => {},
  };
  const watch = createJobWatch({
    ...(scheduler ? { scheduler } : {}),
    bus: bus as never, exceptions: new ExceptionLedger(join(dir, "exceptions.jsonl")), pendingWork: ledger, generations: { current: () => 1 },
    registry: { boxOf: () => ({ id: "box-1" }), withContext: async (_agent: string, _conversation: string, run: () => Promise<void>) => run() } as never,
    policy: { pending: () => [] }, tasks,
  }, box, () => false, run => { minute = run; }, { retryMs: 5, pollMs: 5, mergeMs: 5 });
  /** A person's request admitted as the host admits one: a card, and its root running. */
  const request = (id: string, conversation = "main"): { stamp: WorkStamp; card: string } => {
    const message = { id, fromId: "user", fromName: "user", text: "build it and tell me", priority: false, receivedAt: T0.toISOString(), conversation, principalId: PERSON };
    const stamp = attention.begin("mia", conversation, [(tasks.workRoots.prepare("mia", message as never, attention) as { message: never }).message])!;
    return { stamp, card: stamp.taskId! };
  };
  /** The turn ends with the job still running: the work waits for related work. */
  const waits = (stamp: WorkStamp) => attention.settle(stamp, "waiting", "waiting for related work", "dependency", "answered");
  /** A message that is not part of the work: a routine's run, a teammate's note. The conversation holds these behind a work that waits. */
  const next = (id: string, conversation = "main") => ({ id, fromId: "system", fromName: "host", text: "the daily digest is due", priority: false, receivedAt: T0.toISOString(), conversation });
  return { tasks, attention, ledger, watch, woken, sent, request, waits, next, tick: (now: Date) => minute(now), setActive: (value: boolean) => { active = value; } };
}

const exits = (code: number): JobWatchBox => ({
  waitForJob: async request => ({ running: false, exit_code: code, log_path: `/jobs/${request.job_id}.log`, tail: "", reason: "exited" }),
  killJob: async () => {},
});

test("a job that ends quietly ends the work that waited on it, at once, and a person reads that everywhere: the work, the conversation, the card", async () => {
  let release: () => void = () => {};
  const h = host(() => ({ waitForJob: () => new Promise(resolve => { release = () => resolve({ running: false, exit_code: 0, log_path: "/jobs/job-1.log", tail: "", reason: "exited" }); }), killJob: async () => {} }));
  const { stamp, card } = h.request("m1");
  h.watch.watch({ agentId: "mia", conversation: "main", jobId: "job-1", command: "npm run build", onEnd: "wake_on_failure", work: stamp });
  h.waits(stamp);
  assert.equal(h.attention.byId(stamp.id)!.status, "waiting");
  assert.equal(h.attention.eligible("mia", "main", h.next("m2") as never), false, "the conversation is held for the work: a routine's run or a teammate's note waits behind it");
  assert.equal(workWait(h.tasks.get(card)!, { questionPending: false })?.kind, "dependency");

  release();
  await until(() => h.attention.byId(stamp.id)!.status !== "waiting");
  // The work: no longer waiting, and it says why.
  assert.deepEqual([h.attention.byId(stamp.id)!.status, h.attention.byId(stamp.id)!.reason], ["answered", NOTHING_OWED]);
  // The conversation: released. What it held may start, and the bus is asked to start it.
  assert.equal(h.attention.eligible("mia", "main", h.next("m2") as never), true, "what waited behind it is let in");
  assert.deepEqual(h.woken, ["mia"]);
  // The card, which the work panel and the feed are drawn from: its root says answered with the reason, its history has the line, and it is closed as a turn's end closes it.
  const shown = h.tasks.get(card)!;
  assert.deepEqual([shown.workRoot!.state.status, shown.workRoot!.state.reason], ["answered", NOTHING_OWED]);
  assert.equal(workWait(shown, { questionPending: false }), undefined, "nothing reads it as waiting");
  assert.ok(shown.history.some(line => line.note === `ended: ${NOTHING_OWED}` && line.by === "host" && line.origin === "system"), "the reason is a line on the card");
  assert.deepEqual([shown.status, shown.history.at(-1)!.closed], ["done", "delivery"]);
  assert.equal(taskStage(shown, { undelivered: false, questionPending: false, active: false }), "ended");
  assert.equal(h.sent.length, 0, "no turn was started for an end nobody was to be woken for");
  h.watch.stop();
});

test("a record of the work settled on the ledger has the work looked at again, with no wait; a turn running or anything still owed keeps it", () => {
  const h = host(() => exits(0));
  const { stamp } = h.request("m1");
  const first = h.ledger.prepare({ data: { scope: parentScope("mia", "side") }, agentId: "mia", kind: "fork", parent: "main", child: "fork/main-1", brief: "look it up", workId: stamp.id });
  const second = h.ledger.prepare({ data: { scope: parentScope("mia", "side") }, agentId: "mia", kind: "fork", parent: "main", child: "fork/main-2", brief: "and this", workId: stamp.id });
  h.watch.recover(); // the watch reads the ledger: from here its settled records are heard
  h.waits(stamp);
  h.ledger.commit([{ id: first, how: "late" }]);
  assert.equal(h.attention.byId(stamp.id)!.status, "waiting", "one record is still open");
  h.setActive(true);
  h.ledger.commit([{ id: second, how: "late" }]);
  assert.equal(h.attention.byId(stamp.id)!.status, "waiting", "the turn its note started is running: that turn settles the work");
  h.setActive(false);
  const third = h.ledger.prepare({ data: { scope: parentScope("mia", "side") }, agentId: "mia", kind: "fork", parent: "main", child: "fork/main-3", brief: "last", workId: stamp.id });
  h.ledger.dropped(third, "cancelled");
  assert.equal(h.attention.byId(stamp.id)!.status, "answered", "settled in the same call that dropped the record");
  h.watch.stop();
});

test("the minute's look ends a work found waiting on nothing the second time, and watches again a job whose owed wake nobody is watching", async () => {
  const asked: string[] = [];
  const h = host(() => ({ waitForJob: async request => { asked.push(request.job_id); return { running: true, log_path: "", tail: "", reason: "timeout" }; }, killJob: async () => {} }));
  const { stamp } = h.request("m1");
  h.waits(stamp); // made by hand: waiting for related work with nothing owed, and no event to say so
  h.tick(at(0));
  assert.equal(h.attention.byId(stamp.id)!.status, "waiting", "the first look ends nothing");
  h.tick(at(60));
  assert.equal(h.attention.byId(stamp.id)!.status, "answered");

  // A wake written down by a process that is gone, for a job nobody here watches.
  h.ledger.prepare({ agentId: "mia", kind: "job-wake", parent: "side", child: "wake:job-left", brief: "make", data: { scope: parentScope("mia", "side"), jobId: "job-left", command: "make", startedAt: at(0).getTime(), onEnd: "wake" } });
  assert.equal(h.watch.snapshot().length, 0);
  h.tick(at(120));
  await until(() => asked.includes("job-left"));
  assert.deepEqual(h.watch.snapshot().map(job => job.jobId), ["job-left"], "taken up again, as at a start");
  h.watch.stop();
});

test("while its computer cannot be asked, a job is not read as running: the work says it lacks its computer, and waits for related work again when the box answers", async () => {
  let mode: "hold" | "fail" | "running" = "hold", release: () => void = () => {};
  const box: JobWatchBox = {
    waitForJob: () => {
      if (mode === "fail") return Promise.reject(new Error("socket hang up"));
      if (mode === "running") { mode = "hold"; return Promise.resolve({ running: true, log_path: "", tail: "", reason: "timeout" }); }
      return new Promise((_resolve, reject) => { release = () => reject(new Error("socket hang up")); });
    },
    killJob: async () => {},
  };
  const h = host(() => box);
  const { stamp, card } = h.request("m1");
  h.watch.watch({ agentId: "mia", conversation: "main", jobId: "job-1", command: "npm test", onEnd: "wake", work: stamp });
  h.attention.settle(stamp, "waiting", "waiting for related work", "dependency", "continue");
  assert.equal(h.watch.workJobs(stamp.id).length, 1, "running, as far as anybody can tell");

  // The tunnel drops: the wait under way fails, and so does the next.
  mode = "fail"; release();
  await until(() => h.attention.byId(stamp.id)!.wait === "capability");
  const away = h.tasks.get(card)!;
  assert.deepEqual([away.workRoot!.state.status, away.workRoot!.state.reason], ["waiting", COMPUTER_OUT_OF_REACH]);
  assert.deepEqual(workWait(away, { questionPending: false }), { kind: "capability", tools: ["Bash"], endsWhen: "tool-available" }, "what the page and the client API say: it lacks its computer, and goes on when that is back");
  assert.deepEqual(h.watch.workJobs(stamp.id), [], "nothing of the work is counted as running, so its stage is not \"working\"");
  assert.deepEqual(h.watch.watchedJobs(stamp.id).map(job => job.jobId), ["job-1"], "a stop still finds the job to stop");
  h.tick(at(0)); h.tick(at(61));
  assert.equal(h.attention.byId(stamp.id)!.status, "waiting", "waiting for its computer is not waiting on nothing: the sweep leaves it");

  // The box answers again: the job is still running.
  h.attention.settle(stamp, "waiting", "translated or revised status", "capability");
  mode = "running";
  await until(() => h.attention.byId(stamp.id)!.wait === "dependency");
  const back = h.tasks.get(card)!;
  assert.equal(back.workRoot!.state.onDrain, "continue", "a temporary disconnect cannot consume a continuation");
  assert.deepEqual([back.workRoot!.state.reason, back.workRoot!.state.unavailable], ["waiting for related work", undefined]);
  assert.equal(h.watch.workJobs(stamp.id).length, 1);
  h.watch.stop();
});

test("a job started while no box is connected marks its work as lacking its computer, for the turn's end to read", async () => {
  const h = host(() => undefined);
  const { stamp, card } = h.request("m1");
  h.watch.watch({ agentId: "mia", conversation: "main", jobId: "job-1", command: "npm test", onEnd: "wake", work: stamp });
  await until(() => h.watch.unreachableJobs().length === 1);
  assert.deepEqual(h.tasks.get(card)!.workRoot!.state.unavailable, [{ participant: "mia", tool: "Bash" }], "the turn that ends now settles as waiting for a missing tool or computer (whyWaiting)");
  assert.deepEqual(h.watch.workJobs(stamp.id), []);
  assert.equal(h.ledger.open().filter(row => row.kind === "job-wake").length, 1, "and the wake stays owed");
  h.watch.stop();
});

test("a current routine's recorded end forwards the actual client and receipt without a wake", async () => {
  const got: unknown[] = [];
  const receipt = { job_id: "job-1", running: false, pid: 41, exit_code: 0, log_path: "/jobs/job-1.log", tail: "", reason: "exited" };
  const box = { waitForJob: async () => receipt, killJob: async () => {} };
  const h = host(() => box, { liveRunIn: (conversation, root) => {
    assert.equal(root, "run");
    assert.equal(conversation, "routine/x");
    return { state: "taken", execution: { boot: "current" }, resources: { observeExits: (...args: unknown[]) => got.push(...args) } } as never;
  } });
  try {
    h.watch.watch({ agentId: "mia", conversation: "routine/x", execution: { root: "run", id: "child", boot: "current" }, jobId: "job-1", command: "build", onEnd: "record" });
    await until(() => got.length > 0);
    assert.equal(got[0], box);
    assert.deepEqual(got[1], [receipt]);
    assert.equal(h.sent.length, 0);
  } finally { h.watch.stop(); }
});
