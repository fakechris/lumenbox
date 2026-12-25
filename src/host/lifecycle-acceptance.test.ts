/**
 * What a person's request may count on, whatever happens to the turns under it (INV-3529): episodes on the real stack
 * with a scripted model, read from the request's own record. One owner (Mia), one member (Zed), one thing asked.
 *
 * A scenario marked `todo` is a promise main does not keep yet. It runs and is reported, and names the defect that
 * owns it; the change that fixes the defect removes the mark. The others are what main already does and must keep
 * doing. Nothing here says how a turn must be built.
 *
 * Not here yet: a member acting after what it was asked has ended, a turn interrupted twice by restarts, a member
 * that cannot be started, and a job the computer says it does not have. The restart ones need the whole host.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixtureAdmission } from "../testing/admission.ts";
import { WorkAttention } from "../agents/work-attention.ts";
import type { AgentBus } from "../agents/bus.ts";
import { runEpisode, type ScriptContext, type ScriptedReply } from "./scenario.ts";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { JobWatch } from "./job-watch.ts";
import { PendingWork } from "./pending-work.ts";
import { PolicyGate } from "./policy.ts";
import { approvedCallNotice } from "./approval-notice.ts";
import { parentScope } from "./testing/recovery-owner.ts";

useTempDirCleanup();

const ASK: ScriptedReply = { call: "SendToAgent", input: { target_id: "Zed", message: "Verify the package" } };
type Step = ScriptedReply | undefined;

/**
 * A person has four different ways of stopping something, and they are not one act:
 * stopping what an agent is doing now (the request and what was asked under it stay), cancelling the whole request
 * (everything under it is closed and nothing late starts anyone), pausing a schedule, and no longer following a
 * background job (which says nothing about the job itself). The first two are told apart below.
 */
/** Cancelling the whole request, as the host's cancel does it: the revocation is recorded first, then its executors are interrupted. */
function cancel(bus: AgentBus, focus: WorkAttention, owner: string): void {
  const request = focus.get(owner, "main")!;
  focus.cancel(request, "person", "cancelled by the person");
  bus.interruptWork(request.id);
}
/** The request as its record has it: where it stands and how each thing asked under it ended ("open": it has not). */
function read(focus: WorkAttention, owner: string) {
  const request = focus.get(owner, "main");
  return { status: request?.status, wait: request?.wait, asked: (request?.delegations ?? []).map(item => item.settled?.why ?? "open"), awaiting: request?.awaiting.length ?? 0 };
}
async function until(what: () => boolean, ms = 3_000): Promise<void> {
  for (const end = Date.now() + ms; !what() && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(what(), "the episode did not get there");
}
/** The person asks Mia; `mia` and `zed` say what each does at its nth model call, given what it can read. */
async function episode(mia: (n: number, read: string) => Step | Promise<Step>, zed: (n: number) => Step | Promise<Step>, drive: (kit: { bus: AgentBus; mia: string; focus: WorkAttention; state: () => ReturnType<typeof read>; calls: { mia: number; zed: number } }) => Promise<void>): Promise<void> {
  const focus = new WorkAttention(), calls = { mia: 0, zed: 0 };
  const run = await runEpisode({
    workAttention: focus, team: [{ name: "Mia" }, { name: "Zed" }], says: [],
    script: ({ agent, messages }: ScriptContext) => agent === "Zed" ? zed(++calls.zed) : mia(++calls.mia, JSON.stringify(messages)),
    drive: ({ bus, frontId }) => drive({ bus, mia: frontId, focus, state: () => read(focus, frontId), calls }),
  });
  run.cleanup();
}
const asks = (bus: AgentBus, mia: string) => { bus.sendFromUser(mia, "Have Zed verify this package", fixtureAdmission()); return bus.wake(mia); };

test("what a member was asked ends as returned once it has answered, and the request is answered", async () => {
  await episode((n, seen) => n === 1 ? ASK : { say: seen.includes("FINAL") ? "Verified." : "Waiting." }, () => ({ say: "FINAL: the package is verified" }), async ({ bus, mia, state }) => {
    await asks(bus, mia); await bus.idle();
    assert.deepEqual(state(), { status: "answered", wait: undefined, asked: ["returned"], awaiting: 0 });
  });
});

test("a word of progress from a member does not end what it was asked; its turn's end does, and the owner reads the result", { todo: "INV-3574" }, async () => {
  let midway: ReturnType<typeof read> | undefined, heard = "";
  await episode((n, seen) => { heard += seen; return n === 1 ? ASK : { say: seen.includes("FINAL") ? "Verified." : "Waiting." }; }, n => n === 1 ? { call: "SendToAgent", input: { target_id: "Mia", message: "PROGRESS: started on it", expect_result: false } } : { say: "FINAL: the package is verified" }, async kit => {
    const { bus, mia, state } = kit;
    void asks(bus, mia); await until(() => kit.calls.zed >= 2); midway = state(); await bus.idle();
    assert.deepEqual(midway.asked, ["open"], "still the member's while its turn runs");
    assert.deepEqual(state().asked, ["returned"]);
    assert.match(heard, /FINAL/, "the owner read the result, not only the word of progress");
  });
});

test("a member that ends without a word leaves nothing open: whoever asked is told, and the request waits on nothing", { todo: "INV-3572" }, async () => {
  await episode(n => n === 1 ? ASK : { say: "Zed did not answer." }, () => undefined, async ({ bus, mia, state, calls }) => {
    await asks(bus, mia); await bus.idle();
    assert.equal(state().asked.includes("open"), false, "what was asked has an end");
    assert.equal(state().awaiting, 0);
    assert.ok(calls.mia >= 3, "the owner was told and ran again");
  });
});

test("a member whose turn fails hands back what it was asked, and the owner goes on", async () => {
  let told = "";
  await episode((n, seen) => { told = seen; return n === 1 ? ASK : { say: "Zed could not do it." }; }, () => { throw new Error("model unavailable"); }, async ({ bus, mia, state }) => {
    await asks(bus, mia); await bus.idle();
    assert.deepEqual(state(), { status: "answered", wait: undefined, asked: ["failed"], awaiting: 0 });
    assert.match(told, /reached a turn that then failed: model unavailable/);
  });
});

test("stopping what the owner is doing now does not cancel the request: what was asked stays the member's, and its result is kept", async () => {
  let release!: () => void, letGo!: () => void; const zedHeld = new Promise<void>(resolve => { release = resolve; }), miaHeld = new Promise<void>(resolve => { letGo = resolve; });
  await episode(async n => { if (n === 1) return ASK; if (n === 2) await miaHeld; return { say: "Verified." }; }, async () => { await zedHeld; return { say: "FINAL: the package is verified" }; }, async ({ bus, mia, state, calls }) => {
    void asks(bus, mia); await until(() => calls.mia === 2 && calls.zed === 1);
    bus.interruptAgents([mia], "stopped", "person"); letGo(); // what the Stop on an agent does to its turn (host/stop.ts)
    await until(() => state().status !== "running");
    assert.deepEqual(state(), { status: "waiting", wait: "dependency", asked: ["open"], awaiting: 1 }, "not cancelled, and it says what it waits on");
    release(); await bus.idle(); await new Promise(resolve => setTimeout(resolve, 100)); await bus.idle();
    assert.deepEqual(state().asked, ["returned"], "the result was taken in, not dropped");
    // Whether that result may start the owner again by itself after such a stop is not ruled yet; nothing here says either way.
  });
});

test("cancelling the whole request closes what was asked under it, and a member's later result starts nobody", async () => {
  let release!: () => void; const zedHeld = new Promise<void>(resolve => { release = resolve; });
  await episode(n => n === 1 ? ASK : { say: "Waiting." }, async () => { await zedHeld; return { say: "FINAL: the package is verified" }; }, async ({ bus, mia, focus, state, calls }) => {
    void asks(bus, mia); await until(() => calls.zed === 1 && state().status === "waiting");
    cancel(bus, focus, mia);
    assert.deepEqual(state(), { status: "cancelled", wait: "dependency", asked: ["request-cancelled"], awaiting: 0 });
    const ran = calls.mia;
    release(); await bus.idle(); await new Promise(resolve => setTimeout(resolve, 100)); await bus.idle();
    assert.equal(calls.mia, ran, "the late result did not start the owner");
    assert.equal(state().status, "cancelled");
  });
});

test("an owner whose turn fails leaves the request saying so, and the person's next word takes it up", async () => {
  await episode(n => { if (n === 1) throw new Error("model unavailable"); return { say: "Here it is." }; }, () => undefined, async ({ bus, mia, state }) => {
    await asks(bus, mia); await bus.idle();
    assert.deepEqual(state(), { status: "waiting", wait: "failed", asked: [], awaiting: 0 });
    bus.sendFromUser(mia, "continue", fixtureAdmission({ messageId: "second" })); await bus.wake(mia); await bus.idle();
    assert.equal(state().status, "answered");
  });
});


test("an owner whose turn fails while a member still has what it asked: the request says the execution failed, the member keeps its work, and its result is taken up", async () => {
  let release!: () => void; const zedHeld = new Promise<void>(resolve => { release = resolve; });
  await episode((n, seen) => { if (n === 1) return ASK; if (n === 2) throw new Error("model unavailable"); return { say: seen.includes("FINAL") ? "Verified." : "Waiting." }; }, async () => { await zedHeld; return { say: "FINAL: the package is verified" }; }, async ({ bus, mia, state, calls }) => {
    void asks(bus, mia); await until(() => calls.zed === 1 && state().status === "waiting");
    assert.deepEqual(state(), { status: "waiting", wait: "failed", asked: ["open"], awaiting: 1 });
    release(); await bus.idle();
    assert.deepEqual(state(), { status: "answered", wait: undefined, asked: ["returned"], awaiting: 0 });
  });
});

test("an owner whose turn fails after it asked the person: the request still waits on the person, and says the execution failed", { todo: "INV-3575" }, async () => {
  await episode(n => { if (n === 1) return { call: "AskUser", input: { question: "Which directory?", default: "Use /opt/app." } }; throw new Error("model unavailable"); }, () => undefined, async ({ bus, mia, focus, state }) => {
    await asks(bus, mia); await bus.idle();
    assert.equal(state().status, "waiting");
    assert.equal(state().wait, "confirmation", "the question is still the person's to answer");
    assert.match(JSON.stringify(focus.get(mia, "main")), /fail/i, "somewhere on the request's own record: the latest execution failed");
  });
});

test("continued after a failure and it fails again: the request says so again, and the person can still go on with it or cancel it", async () => {
  for (const then of ["continue", "cancel"] as const)
    await episode(n => { if (n <= 2) throw new Error(`model unavailable (${n})`); return { say: "Here it is." }; }, () => undefined, async ({ bus, mia, focus, state }) => {
      await asks(bus, mia); await bus.idle();
      assert.deepEqual(state(), { status: "waiting", wait: "failed", asked: [], awaiting: 0 });
      bus.sendFromUser(mia, "continue", fixtureAdmission({ messageId: "second" })); await bus.wake(mia); await bus.idle();
      assert.deepEqual(state(), { status: "waiting", wait: "failed", asked: [], awaiting: 0 }, "failed again, and it says so");
      if (then === "cancel") { cancel(bus, focus, mia); assert.equal(state().status, "cancelled"); return; }
      bus.sendFromUser(mia, "continue", fixtureAdmission({ messageId: "third" })); await bus.wake(mia); await bus.idle();
      assert.equal(state().status, "answered");
    });
});

test("a call the person approved is not carried out once they cancel the request before it runs", async () => {
  const policy = new PolicyGate({ path: join(tempDir("lifecycle-approval-"), "policy.jsonl"), limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [], tierGate: "off" } });
  const focus = new WorkAttention(), command = "echo sent > /home/box/work/sent.txt"; let tried = 0;
  const run = await runEpisode({
    workAttention: focus, team: [{ name: "Mia", toolPermissions: { tools: { bash: "ask" } } }], says: [], policy,
    script: ({ messages }: ScriptContext) => JSON.stringify(messages.at(-1)).includes("NOT executed") || tried === 0 ? (tried++, { call: "bash", input: { command } }) : { say: "Waiting for approval." },
    drive: async ({ bus, frontId, files }) => {
      bus.sendFromUser(frontId, "Send it.", fixtureAdmission()); await bus.wake(frontId); await bus.idle();
      const [waiting] = policy.pending(); assert.ok(waiting, "the call waits for the person");
      assert.equal(policy.grant(waiting.id, "user", "once"), true);
      cancel(bus, focus, frontId); // the person changes their mind: the approval is given, the call has not run
      bus.deliverSystem(frontId, approvedCallNotice(waiting.description, "once"), waiting.returnTo?.conversation ?? "main", waiting.returnTo?.work);
      await bus.idle();
      assert.equal(files.has("/home/box/work/sent.txt"), false, "nothing was carried out under the cancelled request");
      assert.equal(focus.get(frontId, "main")?.status, "cancelled");
    },
  });
  run.cleanup();
});

test("a background job whose computer stops answering while the host stays up: after a while whoever started it is told nobody knows, once, and nothing is started again", async () => {
  const ledger = new PendingWork(join(tempDir("lifecycle-job-"), "pending-work.jsonl")), woken: string[] = [], killed: string[] = [];
  let clock = 0, asked = 0;
  const watch = new JobWatch({
    box: () => ({ waitForJob: async () => { asked++; clock += 60_000; throw new Error("socket hang up"); }, killJob: async id => { killed.push(id); } }),
    ledger: () => ledger, wake: async (_agent, _conversation, text) => { woken.push(text); }, log: () => {}, now: () => clock, retryMs: 1, mergeMs: 1, lostAfterMs: 600_000,
  });
  watch.watch({ scope: parentScope("a1", "main"), agentId: "a1", conversation: "main", jobId: "job-build", command: "npm run build", onEnd: "wake" });
  await until(() => woken.length > 0);
  await new Promise(resolve => setTimeout(resolve, 50));
  watch.stop();
  assert.equal(woken.length, 1, "told once");
  assert.match(woken[0]!, /could no longer be followed/); assert.match(woken[0]!, /not known/i);
  assert.doesNotMatch(woken[0]!, /host restarted/);
  assert.ok(asked >= 10, "it kept asking for the whole ten minutes before saying so");
  assert.deepEqual(killed, [], "not knowing is not a reason to stop it");
});
