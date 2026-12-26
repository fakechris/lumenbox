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
import type { ProviderProfile } from "./provider.ts";
import { accountFor } from "./provider.ts";
import { canAnswer } from "./provider-fallback.ts";
import { gateClient, ProviderRests } from "./provider-rest.ts";
import { fakeModel } from "./testing/fake-model.ts";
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
  const woken: string[] = [], sent: string[] = [], noted: { agent: string; text: string; conversation: string; request: string | undefined }[] = [];
  let active = false, minute: (now: Date) => void = () => {};
  const bus = {
    workAttention: attention, relatedPending: () => 0, isActive: () => active, wake: async (agentId: string) => { woken.push(agentId); }, withdrawJobReceipt: () => {},
    sendFromUser: (_agent: string, text: string) => { sent.push(text); }, runExclusive: async () => {},
    deliverSystem: (agent: string, text: string, conversation: string, related?: WorkStamp | string) => { noted.push({ agent, text, conversation, request: typeof related === "string" ? related : related?.id }); return { how: "queued" }; },
  };
  const watch = createJobWatch({
    ...(scheduler ? { scheduler } : {}),
    bus: bus as never, exceptions: new ExceptionLedger(join(dir, "exceptions.jsonl")), pendingWork: ledger, generations: { current: () => 1 },
    registry: { boxOf: () => ({ id: "box-1" }), tryGet: (id: string) => ({ id, profile: { name: id === "zed" ? "Zed" : "Mia" } }), withContext: async (_agent: string, _conversation: string, run: () => Promise<void>) => run() } as never,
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
  return { tasks, attention, ledger, watch, woken, sent, noted, request, waits, next, tick: (now: Date) => minute(now), setActive: (value: boolean) => { active = value; } };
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

test("a job a member left running ends after what the member was asked has ended, the request still before its owner: having taken part once does not start the member again, the owner is told (INV-3521)", async () => {
  let release: () => void = () => {};
  const h = host(() => ({ waitForJob: () => new Promise(resolve => { release = () => resolve({ running: false, exit_code: 0, log_path: "/jobs/job-4.log", tail: "", reason: "exited" }); }), killJob: async () => {} }));
  const { stamp } = h.request("m1");
  const asked = h.attention.link(stamp, "mia", "zed", true, "ask-1")!;
  h.watch.watch({ agentId: "zed", conversation: "peer", jobId: "job-4", command: "build", onEnd: "wake", work: asked });
  assert.equal(h.attention.valid(asked, "zed"), true, "while what Zed was asked is open, Zed may act under the request");
  h.attention.settled({ request: stamp.id, delegations: ["ask-1"], why: "ended" }, "note-1");
  h.waits(stamp);
  assert.equal(h.attention.get("mia", "main")?.id, stamp.id, "the request is still the one before its owner");
  assert.deepEqual([h.attention.valid(asked, "zed"), h.attention.member(asked, "zed")], [false, true], "Zed took part and that stays on record; it no longer lets Zed act");

  release();
  await until(() => h.noted.length > 0 || h.sent.length > 0);
  assert.deepEqual(h.sent, [], "Zed is not started again");
  assert.deepEqual(h.noted.map(note => [note.agent, note.conversation, note.request]), [["mia", "main", stamp.id]], "the end has somewhere to go: the owner, under the request");
  assert.ok(h.woken.includes("mia") && !h.woken.includes("zed"), "and the owner, nobody else, is woken for it");
  h.watch.stop();
});

test("a job a member left running ends while what the member was asked is still open: the member is the one started on it (INV-3521)", async () => {
  let release: () => void = () => {};
  const h = host(() => ({ waitForJob: () => new Promise(resolve => { release = () => resolve({ running: false, exit_code: 0, log_path: "/jobs/job-5.log", tail: "", reason: "exited" }); }), killJob: async () => {} }));
  const { stamp } = h.request("m1");
  const asked = h.attention.link(stamp, "mia", "zed", true, "ask-1")!;
  h.watch.watch({ agentId: "zed", conversation: "peer", jobId: "job-5", command: "build", onEnd: "wake", work: asked });
  h.waits(stamp);

  release();
  await until(() => h.noted.length > 0 || h.sent.length > 0);
  assert.equal(h.sent.length, 1, "Zed is started on the end of its own job");
  assert.deepEqual(h.noted, [], "nothing is handed to the owner in Zed's place");
  h.watch.stop();
});

test("a job a member left running ends after what the member was asked has ended and the request was set aside: the owner is told under that request that it ended and how, with nothing of what it ran or printed, and the member is not started on it", async () => {
  let release: () => void = () => {};
  const h = host(() => ({ waitForJob: () => new Promise(resolve => { release = () => resolve({ running: false, exit_code: 3, log_path: "/jobs/MARK-PATH/job-9.log", tail: "token=MARK-OUTPUT", reason: "exited" }); }), killJob: async () => {} }));
  const { stamp } = h.request("m1");
  const asked = h.attention.link(stamp, "mia", "zed", true, "ask-1")!;
  h.watch.watch({ agentId: "zed", conversation: "peer", jobId: "job-9", command: "deploy --key MARK-COMMAND", onEnd: "wake", work: asked });
  h.attention.settled({ request: stamp.id, delegations: ["ask-1"], why: "ended" }, "note-1"); // Zed's turn ended with nothing said
  h.waits(stamp);
  h.attention.begin("mia", "main", [{ id: "m2", admissionKind: "person", fromId: "user", fromName: "user", text: "something else first", priority: false, receivedAt: T0.toISOString(), conversation: "main", principalId: PERSON, workRelation: "new", steerable: false } as never]);
  assert.notEqual(h.attention.get("mia", "main")?.id, stamp.id, "the person moved the conversation to another request");
  assert.equal(h.attention.valid(asked, "zed"), false, "and Zed is no longer at the first one");

  release();
  await until(() => h.noted.length > 0 || h.sent.length > 0);
  assert.deepEqual(h.sent, [], "Zed is not started on a request it is no longer at");
  assert.deepEqual(h.noted.map(note => [note.agent, note.conversation, note.request]), [["mia", "main", stamp.id]], "the owner is told, once, under the request the job was started for");
  const told = h.noted[0]!.text;
  assert.match(told, /Zed/); assert.match(told, /job-9: exit 3/, "who, which job, and how it ended");
  // Written for Zed, the full note holds what was Zed's: none of it crosses to another agent, nor the order to go on with the work.
  assert.doesNotMatch(told, /MARK-|deploy|\/jobs\/|Last output|Continue any unfinished work/);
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

/** One host process over a ledger that outlives it: its own watch and its own memory of the account; every turn it opens is one model call. */
function deliveringHost(path: string, world: { clock: number; answer: () => void; box: JobWatchBox; turns: string[]; calls: number }) {
  const provider = { label: "Fixture plan", model: "fixture", baseUrl: "https://model.example", keyEnv: "FIXTURE_PLAN_KEY" } as ProviderProfile;
  const rests = new ProviderRests({ now: () => world.clock });
  const call = () => { world.calls += 1; world.answer(); return {} as never; };
  const client = gateClient(fakeModel(call, { create: call }), accountFor(provider), provider.label, rests, () => undefined);
  const ask = () => client.messages.create({ model: "fixture", max_tokens: 1, messages: [] });
  const ledger = new PendingWork(path);
  let minute: (now: Date) => void = () => {}, queued = "";
  const watch = createJobWatch({
    bus: { workAttention: new WorkAttention(), relatedPending: () => 0, isActive: () => false, wake: async () => {}, withdrawJobReceipt: () => {},
      sendFromUser: (_agent: string, text: string) => { queued = text; }, runExclusive: async () => { world.turns.push(queued); await ask(); } } as never,
    exceptions: new ExceptionLedger(`${path}.exceptions`), pendingWork: ledger, generations: { current: () => 1 },
    registry: { boxOf: () => ({ id: "box-1" }), tryGet: (id: string) => ({ id, profile: { name: id === "zed" ? "Zed" : "Mia" } }), withContext: async (_agent: string, _conversation: string, run: () => Promise<void>) => run() } as never,
    modelReady: () => canAnswer([provider], rests, ask, () => undefined),
  }, () => world.box, () => false, run => { minute = run; }, { retryMs: 5, pollMs: 5, mergeMs: 1, now: () => world.clock });
  // No fixed pause: a minute is over when no notice is on its way, however loaded the machine is.
  const idle = () => until(() => watch.snapshot().length === 0 && (watch as unknown as { delivering: Map<string, unknown> }).delivering.size === 0);
  return { watch, idle, owed: () => ledger.open().filter(row => row.kind === "job-wake"),
    minutes: async (count: number) => { for (let i = 0; i < count; i += 1) { world.clock += 60_000; minute(new Date(world.clock)); await idle(); } } };
}

test("a finished job's notice waits out an exhausted plan without opening turns, across the 30-minute mark and a restart, and is delivered once with the job's own exit (INV-3403)", async () => {
  const path = join(tempDir("agentbox-job-quota-"), "pending-work.jsonl");
  const killed: string[] = []; let asked = 0;
  const world = { clock: T0.getTime(), turns: [] as string[], calls: 0,
    answer: (): void => { throw Object.assign(new Error("Token Plan (2056)"), { status: 429 }); },
    box: { waitForJob: async request => { asked += 1; return { running: false, exit_code: 0, log_path: `/jobs/${request.job_id}.log`, tail: "built", reason: "exited" }; }, killJob: async id => { killed.push(id); } } as JobWatchBox };
  const first = deliveringHost(path, world);
  first.watch.watch({ scope: parentScope("mia", "main"), agentId: "mia", conversation: "main", jobId: "job-build", command: "make", onEnd: "wake" });
  await first.idle();
  await first.minutes(45);
  assert.equal(world.turns.length, 1, "only the turn that found the plan exhausted");
  assert.equal(world.calls, 2, "and one short call when the first rest was over");
  assert.equal(first.owed().length, 1, "still owed");
  first.watch.stop();

  // The host restarts, and the box has forgotten the job since: what is known is on the ledger.
  world.box = { waitForJob: async () => { asked += 1; throw new Error("No job job-build"); }, killJob: world.box.killJob };
  const second = deliveringHost(path, world);
  await second.minutes(5);
  assert.equal(world.turns.length, 2, "a new process finds the plan exhausted once");
  world.answer = () => {};
  await second.minutes(30);
  assert.equal(world.turns.length, 3, "told once when the plan is back, and never again");
  assert.match(world.turns[2]!, /finished with exit code 0: job-build[\s\S]*built/);
  assert.ok(world.turns.every(text => text === world.turns[0]), "the same fact each time");
  assert.deepEqual(second.owed(), []);
  assert.equal(asked, 1, "the box is asked once");
  assert.deepEqual(killed, []);
  second.watch.stop();
});

test("a wake that keeps failing for any other reason is tried less and less often; the result read through Jobs meanwhile settles it (INV-3403)", async () => {
  const world = { clock: T0.getTime(), turns: [] as string[], calls: 0, answer: (): void => { throw Object.assign(new Error("invalid request"), { status: 400 }); }, box: exits(3) };
  const h = deliveringHost(join(tempDir("agentbox-job-backoff-"), "pending-work.jsonl"), world);
  h.watch.watch({ scope: parentScope("mia", "main"), agentId: "mia", conversation: "main", jobId: "job-lint", command: "make lint", onEnd: "wake" });
  await h.idle();
  await h.minutes(60);
  assert.equal(world.turns.length, 6, "after 1, 3, 7, 15 and 31 minutes, not 60 times");
  await h.watch.received("mia", "main", undefined, "job-lint", { exit_code: 3, log_path: "", tail: "" });
  assert.deepEqual(h.owed(), []);
  h.watch.stop();
});
