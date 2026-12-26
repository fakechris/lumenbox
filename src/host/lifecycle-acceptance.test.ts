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
import { toDisplayEntries } from "../web/transcript.ts";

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
interface Kit { bus: AgentBus; mia: string; focus: WorkAttention; state: () => ReturnType<typeof read>; calls: { mia: number; zed: number }; files: Map<string, unknown>; /** The Stop a person presses on Mia (host/stop.ts). */ stop: () => void; /** Mia's conversation as the page draws it. */ page: () => { kind: string; what?: string; text?: string }[] }
/** The person asks Mia; `mia` and `zed` say what each does at its nth model call, given what it can read. */
/** Resolves to what Mia told the person, in order, as the conversation has it. `mia` is also given the message that opened this call, alone. */
async function episode(mia: (n: number, read: string, last: string) => Step | Promise<Step>, zed: (n: number) => Step | Promise<Step>, drive: (kit: Kit) => Promise<void>): Promise<string[]> {
  const focus = new WorkAttention(), calls = { mia: 0, zed: 0 }, policy = gate();
  const run = await runEpisode({
    workAttention: focus, team: [{ name: "Mia" }, { name: "Zed" }], says: [], policy,
    script: ({ agent, messages }: ScriptContext) => agent === "Zed" ? zed(++calls.zed) : mia(++calls.mia, JSON.stringify(messages), JSON.stringify(messages.at(-1))),
    drive: ({ bus, registry, frontId, files }) => drive({ bus, mia: frontId, focus, files, state: () => read(focus, frontId), calls, stop: () => { stopAgent(policy, bus, frontId); }, page: () => toDisplayEntries(registry.readTranscript(frontId), []) as never }),
  });
  run.cleanup();
  return run.score.said.filter(line => line.agent === "Mia").map(line => line.text);
}
const asks = (bus: AgentBus, mia: string) => { bus.sendFromUser(mia, "Have Zed verify this package", fixtureAdmission()); return bus.wake(mia); };

test("what a member was asked ends as returned once it has answered, and the request is answered", async () => {
  await episode((n, seen) => n === 1 ? ASK : { say: seen.includes("FINAL") ? "Verified." : "Waiting." }, () => ({ say: "FINAL: the package is verified" }), async ({ bus, mia, state }) => {
    await asks(bus, mia); await bus.idle();
    assert.deepEqual(state(), { status: "answered", wait: undefined, asked: ["returned"], awaiting: 0 });
  });
});

// The order a person meets: the member says it has started; the owner reads that, tells the person it is waiting and
// ends its turn; only then does the member's turn end. However it ends, the owner hears, once, and the person is told.
const PROGRESS: ScriptedReply = { call: "SendToAgent", input: { target_id: "Mia", message: "PROGRESS: started on it", expect_result: false } };
const ENDS: [string, () => Step, RegExp, string][] = [
  ["gives its result", () => ({ say: "FINAL: the package is verified" }), /FINAL: the package is verified/, "Verified."],
  ["fails", () => { throw new Error("model unavailable"); }, /reached a turn that then failed: model unavailable/, "Zed failed."],
  ["ends without another word", () => undefined, /reached a turn that has ended/, "Zed said nothing more."],
];
for (const [how, end, word, tells] of ENDS) {
  test(`a member sends word of progress, the owner reads it and tells the person it is waiting, and then the member ${how}: the owner hears once and the person is told`, async () => {
    let release!: () => void, heard = 0; const zedHeld = new Promise<void>(resolve => { release = resolve; });
    const mia = (n: number, _seen: string, last: string): Step => {
      if (n === 1) return ASK;
      if (word.test(last)) { heard++; return { say: tells }; }
      return { say: "Still waiting on Zed." };
    };
    const said = await episode(mia, async n => { if (n === 1) return PROGRESS; await zedHeld; return end(); }, async ({ bus, mia: id, state, calls }) => {
      void asks(bus, id);
      // The owner has read the progress, answered and ended its turn; the member is still in its own.
      await until(() => calls.zed === 2 && calls.mia === 3 && !bus.isActive(id, "main"));
      release(); await bus.idle();
      assert.equal(heard, 1, "the owner heard how it ended, once");
      assert.equal(state().awaiting, 0, "and waits on nothing");
    });
    assert.deepEqual(said.slice(-2), ["Still waiting on Zed.", tells], "what the person was told, in order");
  });
}

test("a member that ends without a word leaves nothing open: whoever asked is told so once, and the request waits on nothing", async () => {
  let notes = 0;
  const said = await episode((n, _seen, last) => { if (n === 1) return ASK; if (/Your message to Zed \([^)]+\) reached a turn that has ended/.test(last)) { notes++; return { say: "Zed did not answer." }; } return { say: "Waiting on Zed." }; }, () => undefined, async ({ bus, mia, state }) => {
    await asks(bus, mia); await bus.idle();
    assert.equal(notes, 1, "the owner was told, once, that the turn ended with nothing said");
    assert.equal(state().asked.includes("open"), false, "what was asked has an end");
    assert.equal(state().awaiting, 0);
  });
  assert.equal(said.at(-1), "Zed did not answer.", "and the person is told");
});

test("word sent to a member with no reply expected is not something owed: its silence wakes nobody", async () => {
  await episode(n => n === 1 ? { call: "SendToAgent", input: { target_id: "Zed", message: "FYI: the package moved", expect_result: false } } : { say: "Told Zed." }, () => undefined, async ({ bus, mia, calls, state }) => {
    await asks(bus, mia); await bus.idle();
    assert.equal(calls.mia, 2, "the owner was not woken again");
    assert.deepEqual(state(), { status: "answered", wait: undefined, asked: [], awaiting: 0 });
  });
});

test("a member who was only told cannot act under the request: no command runs, nothing is asked onward, the request waits on nothing more (INV-3521)", async () => {
  const tell: ScriptedReply = { call: "SendToAgent", input: { target_id: "Zed", message: "FYI: the package moved", expect_result: false } };
  const tries: Step[] = [{ call: "bash", input: { command: "echo acted > /home/box/work/told.txt" } }, { call: "SendToAgent", input: { target_id: "Mia", message: "Please check what I did" } }];
  await episode(n => n === 1 ? tell : { say: "Told Zed." }, n => tries[n - 1] ?? { say: "Noted." }, async ({ bus, mia, calls, state, files, focus }) => {
    await asks(bus, mia); await bus.idle();
    assert.ok(calls.zed > 0, "Zed read what it was told");
    assert.equal(files.has("/home/box/work/told.txt"), false, "no command of Zed's ran");
    assert.equal(calls.mia, 2, "nothing Zed sent came to the owner as work under the request");
    assert.deepEqual(state(), { status: "answered", wait: undefined, asked: [], awaiting: 0 }, "the request was asked nothing more and waits on nothing");
    const request = focus.get(mia, "main")!, zed = request.peers.find(peer => peer !== mia)!;
    assert.ok(zed, "Zed is on record as having been told");
    assert.equal(focus.valid(request as never, zed), false, "and being told is not being asked");
  });
});

test("a member asked acts under the request while what it was asked is open, and what it hands back is kept after that has ended (INV-3521)", async () => {
  let kit: Kit | undefined, during: boolean | undefined;
  const zed = (n: number): Step => {
    if (n > 1) return { say: "FINAL: the package is verified" };
    const request = kit!.focus.get(kit!.mia, "main")!;
    during = kit!.focus.valid(request as never, request.delegations![0]!.to);
    return { call: "bash", input: { command: "echo verified > /home/box/work/asked.txt" } };
  };
  const said = await episode((n, seen) => n === 1 ? ASK : { say: seen.includes("FINAL") ? "Verified." : "Waiting." }, zed, async given => {
    kit = given; const { bus, mia, state, files, focus } = given;
    await asks(bus, mia); await bus.idle();
    assert.equal(during, true, "while what it was asked was open, Zed could act");
    assert.equal(files.has("/home/box/work/asked.txt"), true, "and its command ran");
    assert.deepEqual(state(), { status: "answered", wait: undefined, asked: ["returned"], awaiting: 0 });
    const request = focus.get(mia, "main")!;
    assert.equal(focus.valid(request as never, request.delegations![0]!.to), false, "with that ended, Zed can no longer act under the request");
  });
  assert.equal(said.at(-1), "Verified.", "what Zed handed back reached the owner and the person all the same");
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

test("an owner whose turn fails after it asked the person: the request still waits on their answer, the conversation says the turn failed and why, and their answer is taken up", async () => {
  const said = await episode((n, read) => { if (n === 1) return { call: "AskUser", input: { question: "Which directory?", default: "Use /opt/app." } }; if (n === 2) throw new Error("model unavailable"); return { say: read.includes("Use /srv") ? "Installed in /srv." : "No answer was given." }; }, () => undefined, async ({ bus, mia, focus, state, page }) => {
    await asks(bus, mia); await bus.idle();
    assert.deepEqual(state(), { status: "waiting", wait: "confirmation", asked: [], awaiting: 0 }, "the question is still the person's to answer");
    const rows = page(), question = rows.findIndex(row => JSON.stringify(row).includes("Which directory?")), failed = rows.findIndex(row => row.kind === "status" && row.what === "failed");
    assert.ok(question >= 0 && failed > question, "the page draws the question, and after it a line saying the turn failed");
    assert.match(rows[failed]!.text ?? "", /model unavailable/, "with the reason the host kept");
    const request = focus.get(mia, "main")!.id;
    bus.sendFromUser(mia, "Use /srv", fixtureAdmission({ messageId: "second" })); await bus.wake(mia); await bus.idle();
    assert.equal(state().status, "answered");
    assert.equal(focus.get(mia, "main")!.id, request, "the answer went on with the same request, not a new one");
  });
  assert.deepEqual(said, ["Installed in /srv."], "and the turn that took it up read the answer");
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
