/**
 * What becomes of work a request started, and of what it brings back, when the person moves on (INV-3529, step 4):
 * episodes on the real stack with a scripted model. Ada starts a fork in the background; then the person switches to
 * something else, takes the request up again, presses Stop, or cancels the work, before the fork reports.
 *
 * | the person                 | work already started          | what it brings back                              |
 * | -------------------------- | ----------------------------- | ------------------------------------------------ |
 * | switches to something else | goes on                       | kept with its request; gives nothing to act with |
 * | takes the request up again | goes on                       | read under the request as it is now              |
 * | presses Stop               | ends, and nothing starts by itself | what is known of it can be read at their next word |
 * | cancels the work           | ends, and nothing starts      | nothing is started by it, then or later          |
 *
 * Keeping what came back never runs anybody: a turn with no tools is still a reply nobody asked for. And what a command
 * did is read off the box, not off what a model was shown.
 *
 * Whose a result is and what may run because of it are two questions. Stop is `stopAgent` (host/stop.ts) and cancel is
 * `WorkControl.cancel` (host/work-control.ts): the entries the page calls. Taking a request up again is
 * `WorkAttention.resumePlan`, which the work card's Resume reaches through the goal loop; that loop needs a paused
 * plan of its own and is not built here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { runEpisode, type Script } from "./scenario.ts";
import { PendingWork } from "./pending-work.ts";
import { ForkEvents } from "./fork-events.ts";
import { cancelForkById } from "./fork-tool.ts";
import { PolicyGate } from "./policy.ts";
import { JobWatch } from "./job-watch.ts";
import { stopAgent } from "./stop.ts";
import { WorkControl } from "./work-control.ts";
import { QuestionWatch } from "./question-expiry.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { fixtureAdmission } from "../testing/admission.ts";
import type { AgentBus } from "../agents/bus.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import type { CurrentWork } from "../agents/work-attention.ts";

useTempDirCleanup();

const RESULT = "FORK_RESULT: revenue was 1.2M.", MADE = "/home/box/work/numbers.txt";
async function until(done: () => boolean, ms = 4000): Promise<boolean> {
  for (const end = Date.now() + ms; !done() && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 10));
  return done();
}
const gate = () => new PolicyGate({ path: join(tempDir("return-policy-"), "policy.jsonl"), limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [], tierGate: "off" } });

/** The cancel a person confirms on a piece of work, as the page's route runs it: the real `WorkControl`, over this episode's bus and records. */
function cancelWork(bus: AgentBus, registry: AgentRegistry, pendingWork: PendingWork, policy: PolicyGate, agentId: string) {
  const none = { active: () => [], revoke() {} };
  const control = new WorkControl({
    host: { registry, bus, tasks: undefined, pendingWork, policy, jobWatch: { watchedJobs: () => [], stopWorkJob: async (id: string) => ({ kind: "job", id, agentId, state: "confirmed" }) }, acpDelegates: { get: () => undefined }, mcpFace: none, modelRelay: none, boxFor: () => undefined, receipts: { write() {} } } as never,
    questions: new QuestionWatch(), pauses: {} as never, native: { list: () => [], cancel() {} },
  });
  const target = { agentId, conversation: "main" };
  return control.cancel(target, control.preview(target).token!, "p-dee", "not needed any more");
}

interface Seen {
  /** Whether the fork's command had its effect in the box: the file it writes is there. Read off the box, not off what a model was shown. */
  ran: boolean;
  /** How many times Ada's model was called after the person's move and before they spoke again. */
  byItself: number;
  /** What the host opened turns of Ada's with after the person's move: the fork's report among them. */
  reports: InboundMessage[];
  /** The first request once all is quiet and before the person speaks again, and at the end. */
  quiet: CurrentWork | undefined;
  first: CurrentWork | undefined;
  /** Whether the conversation is still on the request the person switched to. */
  onTheOther: boolean;
  /** Everything Ada's model could read when the person spoke again (`after`). */
  readAfter: string;
  /** With the late Stop: how many reports were queued for Ada, unread, when the person pressed it, and whether the conversation then waits for them. */
  queued?: number;
  waits?: boolean;
}
type Move = "nothing" | "switches" | "switches and takes it up again" | "presses Stop" | "presses Stop once the report is queued" | "cancels the work";

/** Ada starts a fork that is still at work when the person makes `move`; then the fork is let go on. `after`: what the person says once all is quiet. */
async function forkEpisode(move: Move, after?: string): Promise<Seen> {
  const dir = tempDir("work-return-"), policy = gate();
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl")); pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  let open!: () => void, atWork = false, forked = false, rounds = 0, calls = 0, lastRead = "";
  const held = new Promise<void>(resolve => { open = resolve; }), opened: InboundMessage[][] = [];
  const seen: Seen = { ran: false, byItself: 0, reports: [], quiet: undefined, first: undefined, onTheOther: false, readAfter: "" };
  const script: Script = async ({ system, messages }) => {
    if (/You are a fork/.test(system)) {
      // Still at it when the person moves, and then it runs a command: what it was started for is still its to do.
      if (rounds++ === 0) { atWork = true; await held; return { call: "bash", input: { command: `echo 1.2M > ${MADE}` } }; }
      return { say: `${RESULT}\nHANDOFF: {"status":"done","reason":"compiled"}` };
    }
    calls++; lastRead = JSON.stringify(messages);
    if (!forked && lastRead.includes("Compile the numbers")) { forked = true; return { call: "Fork", input: { briefs: ["compile the numbers from the ledger"], background: true } }; }
    return { say: "Noted." };
  };
  const episode = await runEpisode({
    team: [{ name: "Ada" }], says: [], script, pendingWork, policy,
    turnOpening: async (_agent, messages) => { opened.push([...messages]); },
    drive: async ({ bus, frontId, registry, files }) => {
      const focus = bus.workAttention!;
      bus.sendFromUser(frontId, "Compile the numbers", fixtureAdmission({ conversation: "main", messageId: "first" }));
      await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
      assert.ok(await until(() => atWork), "the fork is at work");
      const first = focus.get(frontId, "main")!, fork = pendingWork.open().find(row => row.kind === "fork")!;
      assert.ok(fork, "the fork is on the ledger");
      if (move === "switches" || move === "switches and takes it up again") {
        bus.sendFromUser(frontId, "Something else entirely", fixtureAdmission({ conversation: "main", messageId: "second", workRelation: "new" }));
        await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
        assert.notEqual(focus.get(frontId, "main")!.id, first.id, "the conversation is on another request");
      }
      const other = focus.get(frontId, "main")!.id;
      if (move === "switches and takes it up again") assert.ok(focus.resumePlan(first), "taken up again");
      if (move === "presses Stop") stopAgent(policy, bus, frontId);
      if (move === "cancels the work") await cancelWork(bus, registry, pendingWork, policy, frontId);
      const before = opened.length, callsBefore = calls;
      if (move === "presses Stop once the report is queued") {
        // The other order: the fork is done and its report announced, Ada has not read it yet, and then the person stops.
        const announce = bus.deliverSystem.bind(bus);
        bus.deliverSystem = ((...args: Parameters<AgentBus["deliverSystem"]>) => {
          const out = announce(...args);
          if (args[7]?.forkReceipt === fork.id) { seen.queued = bus.queuedCount(frontId, "main"); stopAgent(policy, bus, frontId); seen.waits = policy.waitsForPerson(frontId, "main"); }
          return out;
        }) as AgentBus["deliverSystem"];
      }
      open();
      assert.ok(await until(() => !pendingWork.open().some(row => row.id === fork.id)), "the fork's record is closed");
      await bus.idle();
      seen.byItself = calls - callsBefore; seen.ran = files.has(MADE); seen.quiet = structuredClone(focus.byId(first.id));
      seen.reports = opened.slice(before).flat().filter(message => message.forkReceipt === fork.id || message.noticeOf === first.id);
      seen.onTheOther = focus.get(frontId, "main")?.id === other;
      if (after !== undefined) {
        if (move === "switches") assert.ok(focus.resumePlan(focus.byId(first.id)!), "taken up again, now that the other request is over");
        bus.sendFromUser(frontId, after, fixtureAdmission({ conversation: "main", messageId: "after" })); await bus.wake(frontId); await bus.idle();
        seen.readAfter = lastRead;
      }
      seen.first = focus.byId(first.id);
    },
  });
  episode.cleanup();
  return seen;
}

test("nobody moves: the fork finishes, its report opens one turn under the request, and the request is answered", { timeout: 60_000 }, async () => {
  const seen = await forkEpisode("nothing");
  assert.equal(seen.ran, true, "the fork's command ran");
  assert.equal(seen.reports.length, 1);
  assert.match(seen.reports[0]!.text, /FORK_RESULT/);
  assert.equal(seen.first?.status, "answered");
});

test("the person switches to something else: the fork goes on, its result is kept with its request without starting Ada, and is read when the request is taken up again", { timeout: 60_000 }, async () => {
  const seen = await forkEpisode("switches", "Back to the numbers");
  assert.equal(seen.ran, true, "the fork's command ran: what it was started for is still its to do");
  assert.equal(seen.byItself, 0, "keeping what it brought back did not run Ada: no reply nobody asked for, nothing spent, the other topic left alone");
  assert.equal(seen.onTheOther, true, "the conversation stayed on what the person switched to");
  assert.equal(seen.quiet?.status, "waiting", "and the first request was still theirs to take up");
  assert.match(seen.readAfter, /FORK_RESULT/, "taken up again, what the fork found is there to read");
});

test("the person switches and then takes the request up again: the fork's report is read under the request as it is now", { timeout: 60_000 }, async () => {
  const seen = await forkEpisode("switches and takes it up again");
  assert.equal(seen.ran, true, "the fork's command ran");
  assert.equal(seen.reports.length, 1, "the report is not lost to the request having moved on a generation");
  assert.match(seen.reports[0]!.text, /FORK_RESULT/);
  assert.deepEqual([seen.reports[0]!.work?.id, seen.reports[0]!.work?.generation], [seen.first?.id, seen.first?.generation], "under the request as it is now");
});

test("the person presses Stop: the fork's command has no effect and nothing starts by itself; at their next word what became of the fork can be read, and the work may go on", { timeout: 60_000 }, async () => {
  const seen = await forkEpisode("presses Stop", "What became of the numbers?");
  // Before the person speaks again.
  assert.equal(seen.ran, false, "the fork's command had no effect in the box");
  assert.equal(seen.byItself, 0, "the fork's end did not start Ada again");
  assert.notEqual(seen.quiet?.status, "answered", "and did not answer the request on its own");
  // After: their word is theirs to give, and what it starts may finish the request.
  assert.match(seen.readAfter, /\[fork pw-/, "what became of the fork is there to read");
});

test("the person presses Stop when the fork's report is already queued and unread: it is kept and starts nothing; at their next word it can be read", { timeout: 60_000 }, async () => {
  const seen = await forkEpisode("presses Stop once the report is queued", "What became of the numbers?");
  assert.equal(seen.ran, true, "the fork had finished: its command ran");
  assert.equal(seen.queued, 1, "its report was queued and unread when the person stopped");
  assert.equal(seen.waits, true, "from then on the conversation waits for the person");
  assert.equal(seen.byItself, 0, "the queued report did not start Ada");
  assert.notEqual(seen.quiet?.status, "answered", "and did not answer the request on its own");
  assert.match(seen.readAfter, /FORK_RESULT/, "what the fork found is there to read at their next word");
});

test("the report is saved and the whole run queue is then emptied: it is still the request's, read once at the person's next word and not again", { timeout: 60_000 }, async () => {
  const dir = tempDir("work-return-emptied-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl")); pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  let forked = false, calls = 0, emptied = 0; const reads: string[] = [], opened: InboundMessage[][] = [];
  const script: Script = async ({ system, messages }) => {
    if (/You are a fork/.test(system)) return { say: `${RESULT}\nHANDOFF: {"status":"done","reason":"compiled"}` };
    calls++; reads.push(JSON.stringify(messages.at(-1)));
    if (!forked) { forked = true; return { call: "Fork", input: { briefs: ["compile the numbers from the ledger"], background: true } }; }
    return { say: "Noted." };
  };
  const episode = await runEpisode({
    team: [{ name: "Ada" }], says: [], script, pendingWork,
    turnOpening: async (_agent, messages) => { opened.push([...messages]); },
    drive: async ({ bus, frontId }) => {
      // Whatever is queued for Ada is thrown away the moment the report is announced: nothing of the run queue survives.
      const announce = bus.deliverSystem.bind(bus);
      bus.deliverSystem = ((...args: Parameters<AgentBus["deliverSystem"]>) => {
        const out = announce(...args);
        if (args[7]?.forkReceipt !== undefined) { emptied += bus.queuedCount(frontId, "main"); (bus as unknown as { pending: Map<string, unknown> }).pending.delete(frontId); }
        return out;
      }) as AgentBus["deliverSystem"];
      bus.sendFromUser(frontId, "Compile the numbers", fixtureAdmission({ conversation: "main", messageId: "first" }));
      await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
      assert.ok(await until(() => emptied > 0), "the report was announced, and the queue emptied");
      await bus.idle();
      const fork = pendingWork.forks!.children(frontId)[0]!, callsBefore = calls;
      assert.equal(bus.queuedCount(frontId, "main"), 0, "nothing is queued for Ada");
      assert.equal(pendingWork.open().some(row => row.id === fork.id), false, "the fork's own record is closed: it ended");
      assert.match(fork.handed?.text ?? "", /FORK_RESULT/, "and its report is on record, for the request it was started under");
      assert.equal(calls, callsBefore, "nobody was run for it");
      bus.sendFromUser(frontId, "What became of the numbers?", fixtureAdmission({ conversation: "main", messageId: "after" })); await bus.wake(frontId); await bus.idle();
      assert.equal(reads.at(-1)!.split("FORK_RESULT").length - 1, 1, "the turn their word opened read the report, once");
      assert.deepEqual(opened.at(-1)!.map(message => message.id), ["after"], "and nothing but their word was queued to open it");
      bus.sendFromUser(frontId, "And anything else?", fixtureAdmission({ conversation: "main", messageId: "again" })); await bus.wake(frontId); await bus.idle();
      assert.doesNotMatch(reads.at(-1)!, /FORK_RESULT/, "read once: the next turn is not handed it again");
    },
  });
  episode.cleanup();
});

test("the person cancels the work: the fork runs nothing more, and nothing is started by it, then or at their next word", { timeout: 60_000 }, async () => {
  const seen = await forkEpisode("cancels the work", "Something new");
  assert.equal(seen.ran, false, "the fork's command had no effect in the box");
  assert.equal(seen.byItself, 0);
  assert.deepEqual(seen.reports, [], "nothing of it is queued for anybody");
  assert.equal(seen.first?.status, "cancelled");
  assert.doesNotMatch(seen.readAfter, /FORK_RESULT/);
});

test("two forks of one agent, the person stops one: that one runs nothing more, and the other goes on and reports", { timeout: 60_000 }, async () => {
  const dir = tempDir("work-return-two-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl")); pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  let open!: () => void, forked = false; const atWork = new Set<string>(), rounds = new Map<string, number>(), openedIn = new Map<string, string | undefined>();
  const held = new Promise<void>(resolve => { open = resolve; }), opened: InboundMessage[] = [];
  const script: Script = async ({ system, messages }) => {
    if (/You are a fork/.test(system)) {
      const which = /the east ledger/.test(system + JSON.stringify(messages)) ? "east" : "west", round = rounds.get(which) ?? 0;
      rounds.set(which, round + 1);
      if (round === 0) { atWork.add(which); await held; return { call: "bash", input: { command: `echo compiled > /home/box/work/${which}.txt` } }; }
      return { say: `FORK_RESULT: ${which} is compiled.\nHANDOFF: {"status":"done","reason":"compiled"}` };
    }
    if (!forked) { forked = true; return { call: "Fork", input: { briefs: ["compile the numbers from the east ledger", "compile the numbers from the west ledger"], background: true } }; }
    return { say: "Noted." };
  };
  let runtime: { box: NonNullable<Parameters<typeof cancelForkById>[0]["box"]>; jobWatch: JobWatch } | undefined;
  const episode = await runEpisode({
    team: [{ name: "Ada" }], says: [], script, pendingWork,
    jobWatch: ({ box }) => { const jobWatch = new JobWatch({ box: () => box, wake: async () => {}, log: () => {} }); runtime = { box, jobWatch }; return jobWatch; },
    turnOpening: async (_agent, messages) => { opened.push(...messages); for (const message of messages) if (message.conversation?.startsWith("fork/") && message.execution?.kind === "derived") openedIn.set(message.conversation, message.execution.id); },
    drive: async ({ bus, frontId, registry, files }) => {
      bus.sendFromUser(frontId, "Compile the numbers", fixtureAdmission({ conversation: "main", messageId: "first" }));
      await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
      assert.ok(await until(() => atWork.size === 2), "both forks are at work");
      const east = pendingWork.open().find(row => row.kind === "fork" && /east/.test(row.brief ?? ""))!, west = pendingWork.open().find(row => row.kind === "fork" && /west/.test(row.brief ?? ""))!;
      assert.ok(east && west, "both are on the ledger");
      // Which fork a turn is: each ran in its own conversation, opened by a message that carries its own id. What they inherit
      // from Ada's turn is the same for both and tells them apart from nothing.
      assert.notEqual(east.child, west.child);
      assert.deepEqual([openedIn.get(east.child), openedIn.get(west.child)], [east.id, west.id], "each fork's turn names that fork");
      // The Stop on one fork's row (web/fork-read.ts `stopFork`).
      const stopped = await cancelForkById({ agent: registry.get(frontId), bus, pendingWork, ...runtime! }, east.id, "not this one");
      assert.equal(stopped.ok, true, JSON.stringify(stopped));
      open();
      assert.ok(await until(() => pendingWork.open().every(row => row.kind !== "fork")), "both records are closed");
      await bus.idle();
      assert.deepEqual([files.has("/home/box/work/east.txt"), files.has("/home/box/work/west.txt")], [false, true], "the stopped fork's command had no effect in the box; the other's did");
      assert.equal(pendingWork.forks!.get(east.id)?.status, "cancelled");
      assert.equal(opened.filter(message => /FORK_RESULT: west/.test(message.text)).length, 1, "the other's report came home once");
      assert.equal(opened.some(message => /FORK_RESULT: east/.test(message.text)), false, "and nothing came of the one that was stopped");
    },
  });
  episode.cleanup();
});

test("a fork that finished, whose report could not be handed over: it stays finished and is not run again; the person can learn it was not delivered, and what it found can still be read", { timeout: 60_000 }, async () => {
  const dir = tempDir("work-return-undelivered-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl")); pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  let forked = false, rounds = 0, refused = 0, lastRead = ""; const told: string[] = [];
  const script: Script = async ({ system, messages }) => {
    if (/You are a fork/.test(system)) { rounds++; return { say: `${RESULT}\nHANDOFF: {"status":"done","reason":"compiled"}` }; }
    lastRead = JSON.stringify(messages);
    if (!forked) { forked = true; return { call: "Fork", input: { briefs: ["compile the numbers from the ledger"], background: true } }; }
    return { say: "Noted." };
  };
  const episode = await runEpisode({
    team: [{ name: "Ada" }], says: [], script, pendingWork,
    drive: async ({ bus, frontId, registry }) => {
      // Keeping the fork's report fails, as a full or unwritable inbox makes it fail, for as long as the host tries by itself.
      const keep = bus.deliverSystem.bind(bus); let failing = true;
      bus.deliverSystem = ((...args: Parameters<AgentBus["deliverSystem"]>) => {
        if (/\[fork pw-/.test(args[1])) { told.push(args[1]); if (failing) { refused++; throw new Error("the note could not be kept"); } }
        return keep(...args);
      }) as AgentBus["deliverSystem"];
      bus.sendFromUser(frontId, "Compile the numbers", fixtureAdmission({ conversation: "main", messageId: "first" }));
      await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
      assert.ok(await until(() => refused > 0), "the report was refused");
      await bus.idle();
      const fork = pendingWork.forks!.children(frontId)[0]!;
      assert.equal(rounds, 1, "the fork was not run again");
      assert.equal(refused, 1, "and the host tried to hand the report over once, not again and again by itself");
      assert.equal(fork.status, "done", "what it did is still on record as done, not failed");
      assert.match(JSON.stringify(registry.readTranscript(frontId, fork.child)), /FORK_RESULT/, "and what it found is still where it wrote it: its own conversation, which its record names");
      assert.equal(told.some(text => /FAILED/.test(text)), false, "nobody is told it failed");
      // The person asks: the inbox works again, and what Ada reads says the fork finished and its report had not reached it.
      failing = false;
      bus.sendFromUser(frontId, "What became of the numbers?", fixtureAdmission({ conversation: "main", messageId: "after" })); await bus.wake(frontId); await bus.idle();
      assert.match(lastRead, new RegExp(`fork ${fork.id}`), "the fork is named in what Ada can read");
      assert.match(lastRead, /FORK_RESULT/, "and what it found: the report is read from its record, though the message announcing it was never kept");
    },
  });
  episode.cleanup();
});
