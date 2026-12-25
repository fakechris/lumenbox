/**
 * What a person's request may count on, whatever happens to the turns under it (INV-3529): episodes on the real stack
 * with a scripted model. One owner (Mia), one member (Zed), one thing asked.
 *
 * A scenario marked `todo` is a promise main does not keep yet. It runs and is reported, and names the defect that
 * owns it; the change that fixes the defect removes the mark. The others are what main already does and must keep
 * doing. Nothing here says how a turn must be built.
 *
 * About a person's Stop only what the person can tell is asserted: nothing goes on by itself afterwards, what was
 * obtained is still there, and their next word goes on with it. What the records under the request look like in
 * between is not: they may be closed at once or later. Cancelling a whole piece of work through its own entry is
 * covered where that entry is built (work-control.test.ts).
 *
 * Kept elsewhere and not repeated here: a turn cut off by restarts, more than once, and what it may run again
 * (resume-integration.test.ts); a member whose turn began and is then given up (abandoned-turn.test.ts); a member
 * whose turn fails to begin: tried again at the next start, and after three whoever asked is told once
 * (agents/turn-exit.test.ts); a job the computer says it does not have, and one end told once across a restart
 * (job-watch.test.ts).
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
import { stopAgent } from "./stop.ts";
import { approvedCallNotice } from "./approval-notice.ts";
import { parentScope } from "./testing/recovery-owner.ts";

useTempDirCleanup();

const ASK: ScriptedReply = { call: "SendToAgent", input: { target_id: "Zed", message: "Verify the package" } };
type Step = ScriptedReply | undefined;

/** The request as its record has it: where it stands and how each thing asked under it ended ("open": it has not). */
function read(focus: WorkAttention, owner: string) {
  const request = focus.get(owner, "main");
  return { status: request?.status, wait: request?.wait, asked: (request?.delegations ?? []).map(item => item.settled?.why ?? "open"), awaiting: request?.awaiting.length ?? 0 };
}
async function until(what: () => boolean, ms = 3_000): Promise<void> {
  for (const end = Date.now() + ms; !what() && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(what(), "the episode did not get there");
}
const gate = () => new PolicyGate({ path: join(tempDir("lifecycle-policy-"), "policy.jsonl"), limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [], tierGate: "off" } });
interface Kit { bus: AgentBus; mia: string; focus: WorkAttention; state: () => ReturnType<typeof read>; calls: { mia: number; zed: number }; files: Map<string, unknown>; /** The Stop a person presses on Mia (host/stop.ts). */ stop: () => void }
/** The person asks Mia; `mia` and `zed` say what each does at its nth model call, given what it can read. */
async function episode(mia: (n: number, read: string) => Step | Promise<Step>, zed: (n: number) => Step | Promise<Step>, drive: (kit: Kit) => Promise<void>): Promise<void> {
  const focus = new WorkAttention(), calls = { mia: 0, zed: 0 }, policy = gate();
  const run = await runEpisode({
    workAttention: focus, team: [{ name: "Mia" }, { name: "Zed" }], says: [], policy,
    script: ({ agent, messages }: ScriptContext) => agent === "Zed" ? zed(++calls.zed) : mia(++calls.mia, JSON.stringify(messages)),
    drive: ({ bus, frontId, files }) => drive({ bus, mia: frontId, focus, files, state: () => read(focus, frontId), calls, stop: () => { stopAgent(policy, bus, frontId); } }),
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

test("a member that sends word of progress and then ends its turn: the owner reads both, and the person gets the result", async () => {
  let heard = "", said = "";
  const zed = (n: number): Step => n === 1 ? { call: "SendToAgent", input: { target_id: "Mia", message: "PROGRESS: started on it", expect_result: false } } : { say: "FINAL: the package is verified" };
  await episode((n, seen) => { heard += seen; if (n === 1) return ASK; said = seen.includes("FINAL") ? "Verified." : "Waiting."; return { say: said }; }, zed, async ({ bus, mia, state }) => {
    await asks(bus, mia); await bus.idle();
    assert.match(heard, /PROGRESS/); assert.match(heard, /FINAL/, "the owner read the result, not only the word of progress");
    assert.equal(said, "Verified.", "the last thing the person was told is the result");
    assert.deepEqual(state(), { status: "answered", wait: undefined, asked: ["returned"], awaiting: 0 });
  });
});

test("a member that sends word of progress and then fails: the owner is told it failed", async () => {
  let heard = "";
  const zed = (n: number): Step => { if (n === 1) return { call: "SendToAgent", input: { target_id: "Mia", message: "PROGRESS: started on it", expect_result: false } }; throw new Error("model unavailable"); };
  await episode((n, seen) => { heard += seen; return n === 1 ? ASK : { say: "Noted." }; }, zed, async ({ bus, mia, state }) => {
    await asks(bus, mia); await bus.idle();
    assert.match(heard, /PROGRESS/); assert.match(heard, /reached a turn that then failed: model unavailable/);
    assert.equal(state().awaiting, 0);
  });
});

test("a member that ends without a word leaves nothing open: whoever asked is told about that very message, and the request waits on nothing", async () => {
  let told = "";
  await episode((n, seen) => { if (n > 2) told += seen.slice(seen.lastIndexOf("Recorded and queued for Zed")); return n === 1 ? ASK : { say: "Zed did not answer." }; }, () => undefined, async ({ bus, mia, focus, state }) => {
    await asks(bus, mia); await bus.idle();
    const asked = focus.get(mia, "main")?.delegations?.[0]?.id;
    assert.ok(asked, "the request has what was asked on record");
    assert.equal(state().asked.includes("open"), false, "what was asked has an end");
    assert.equal(state().awaiting, 0);
    assert.ok(told.includes(asked), "after asking, the owner read word from the host naming the message it had sent");
  });
});

test("word sent to a member with no reply expected is not something owed: its silence wakes nobody", async () => {
  await episode(n => n === 1 ? { call: "SendToAgent", input: { target_id: "Zed", message: "FYI: the package moved", expect_result: false } } : { say: "Told Zed." }, () => undefined, async ({ bus, mia, calls, state }) => {
    await asks(bus, mia); await bus.idle();
    assert.equal(calls.mia, 2, "the owner was not woken again");
    assert.deepEqual(state(), { status: "answered", wait: undefined, asked: [], awaiting: 0 });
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

test("after a person's Stop nothing goes on by itself: word of what became of its member's work does not start the owner", async () => {
  let release!: () => void, letGo!: () => void; const zedHeld = new Promise<void>(resolve => { release = resolve; }), miaHeld = new Promise<void>(resolve => { letGo = resolve; });
  await episode(async n => { if (n === 1) return ASK; if (n === 2) await miaHeld; return { say: "Verified." }; }, async () => { await zedHeld; return { say: "FINAL: the package is verified" }; }, async ({ bus, mia, state, calls, stop }) => {
    void asks(bus, mia); await until(() => calls.mia === 2 && calls.zed === 1);
    const ran = calls.mia; // counted before the stop: a start that follows it at once is not missed
    stop(); letGo(); await until(() => state().status !== "running");
    release(); await bus.idle();
    assert.equal(calls.mia, ran, "the owner did not run again until the person said so");
  });
});

for (const stopped of [false, true]) {
  test(`a member still at work when the person stops the owner ${stopped ? "carries out nothing more of it" : "— and, not stopped, carries it out"}`, async () => {
    let release!: () => void; const zedHeld = new Promise<void>(resolve => { release = resolve; });
    const zed = async (n: number): Promise<Step> => { if (n === 1) { await zedHeld; return { call: "bash", input: { command: "echo sent > /home/box/work/sent.txt" } }; } return { say: "FINAL: sent" }; };
    await episode(n => n === 1 ? ASK : { say: "Noted." }, zed, async ({ bus, mia, calls, files, stop }) => {
      void asks(bus, mia); await until(() => calls.zed === 1);
      if (stopped) stop();
      release(); await bus.idle();
      assert.equal(files.has("/home/box/work/sent.txt"), !stopped);
    });
  });
}

test("after a person's Stop what was there is still there, and their next word goes on with it", async () => {
  let letGo!: () => void, last = ""; const miaHeld = new Promise<void>(resolve => { letGo = resolve; });
  await episode(async (n, seen) => { last = seen; if (n === 1) return { say: "The package has two parts: PART-A and PART-B." }; if (n === 2) { await miaHeld; return { say: "Never said." }; } return { say: "Done." }; }, () => undefined, async ({ bus, mia, state, calls, stop }) => {
    await asks(bus, mia); await bus.idle();
    bus.sendFromUser(mia, "Now install it", fixtureAdmission({ messageId: "second" })); void bus.wake(mia); await until(() => calls.mia === 2);
    stop(); letGo(); await bus.idle();
    const ran = calls.mia;
    bus.sendFromUser(mia, "go on", fixtureAdmission({ messageId: "third" })); await bus.wake(mia); await bus.idle();
    assert.equal(calls.mia, ran + 1, "the person's word starts it again");
    assert.match(last, /PART-A and PART-B/, "what was done before the stop can be read");
    assert.match(last, /Now install it/, "and so can what was asked");
    assert.equal(state().status, "answered");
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

test("continued after a failure and it fails again: the request says so again, and the person can still go on with it", async () => {
  await episode(n => { if (n <= 2) throw new Error(`model unavailable (${n})`); return { say: "Here it is." }; }, () => undefined, async ({ bus, mia, state }) => {
    await asks(bus, mia); await bus.idle();
    assert.deepEqual(state(), { status: "waiting", wait: "failed", asked: [], awaiting: 0 });
    bus.sendFromUser(mia, "continue", fixtureAdmission({ messageId: "second" })); await bus.wake(mia); await bus.idle();
    assert.deepEqual(state(), { status: "waiting", wait: "failed", asked: [], awaiting: 0 }, "failed again, and it says so");
    bus.sendFromUser(mia, "continue", fixtureAdmission({ messageId: "third" })); await bus.wake(mia); await bus.idle();
    assert.equal(state().status, "answered");
  });
});

test("a call the person approved before their Stop is not carried out after it: not when the host wakes the agent, not when the person speaks again", async () => {
  const policy = gate(), focus = new WorkAttention(), command = "echo sent > /home/box/work/sent.txt"; let tries = 0;
  const run = await runEpisode({
    workAttention: focus, team: [{ name: "Mia", toolPermissions: { tools: { bash: "ask" } } }], says: [], policy,
    // Mia tries the same call whenever she is told it was approved, and again when the person asks where things stand.
    script: ({ messages }: ScriptContext) => {
      const last = JSON.stringify(messages.at(-1));
      if (tries > 0 && !/NOT executed|Where did you get to/.test(last)) return { say: "Waiting for approval." };
      tries++; return { call: "bash", input: { command } };
    },
    drive: async ({ bus, frontId, files }) => {
      bus.sendFromUser(frontId, "Send it.", fixtureAdmission()); await bus.wake(frontId); await bus.idle();
      const [waiting] = policy.pending(); assert.ok(waiting, "the call waits for the person");
      assert.equal(policy.grant(waiting.id, "user", "once"), true);
      stopAgent(policy, bus, frontId); // the person changes their mind: the approval is given, the call has not run
      bus.deliverSystem(frontId, approvedCallNotice(waiting.description, "once"), waiting.returnTo?.conversation ?? "main", waiting.returnTo?.work);
      await bus.idle();
      assert.equal(files.has("/home/box/work/sent.txt"), false, "nothing was carried out when the host woke the agent");
      const before = tries;
      bus.sendFromUser(frontId, "Where did you get to?", fixtureAdmission({ messageId: "second" })); await bus.wake(frontId); await bus.idle();
      assert.ok(tries > before, "the person's word starts the agent, and it tries the call again");
      assert.equal(files.has("/home/box/work/sent.txt"), false, "the old approval does not carry the call");
      assert.equal(policy.pending().length, 1, "it is asked for again");
    },
  });
  run.cleanup();
});

test("a person's Stop while the agent is also on a scheduled run leaves the schedule alone: the next run starts", async () => {
  const policy = gate(), patrols: string[] = []; let chatting = 0, letChat!: () => void, letPatrol!: () => void;
  const chatHeld = new Promise<void>(resolve => { letChat = resolve; }), patrolHeld = new Promise<void>(resolve => { letPatrol = resolve; });
  const run = await runEpisode({
    workAttention: new WorkAttention(), team: [{ name: "Mia" }], says: [], policy,
    script: async ({ opened }: ScriptContext) => {
      if (!opened.includes("PATROL")) { chatting++; await chatHeld; return { say: "Hello." }; }
      patrols.push(opened); if (patrols.length === 1) await patrolHeld;
      return { say: "All quiet." };
    },
    drive: async ({ bus, frontId }) => {
      const patrol = (run: string) => { bus.sendFromUser(frontId, `PATROL ${run}`, fixtureAdmission({ messageId: run, conversation: "routine:patrol", synthetic: true })); return bus.wake(frontId); };
      bus.sendFromUser(frontId, "Hello", fixtureAdmission()); void bus.wake(frontId); void patrol("run-1");
      await until(() => chatting === 1 && patrols.length === 1);
      stopAgent(policy, bus, frontId); letChat(); letPatrol(); await bus.idle();
      await patrol("run-2"); await bus.idle();
      assert.equal(patrols.length, 2, "the next scheduled run started");
      assert.equal(policy.waitsForPerson(frontId, "routine:patrol"), false);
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
  watch.stop();
  assert.equal(woken.length, 1, "told once");
  assert.match(woken[0]!, /could no longer be followed/); assert.match(woken[0]!, /not known/i);
  assert.doesNotMatch(woken[0]!, /host restarted/);
  assert.ok(asked >= 10, "it kept asking for the whole ten minutes before saying so");
  assert.deepEqual(killed, [], "not knowing is not a reason to stop it");
});
