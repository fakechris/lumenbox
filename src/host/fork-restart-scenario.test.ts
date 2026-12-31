import type { TranscriptEntry } from "./transcript-entry.ts";
import { evidenceDigest } from "./review-dispatch.ts";
import { fixtureAdmission, fixturePrompt } from "../testing/admission.ts";
/**
 * Background forks across a restart of the host, on the real stack (INV-2644, docs/43).
 *
 * A background fork is work the parent told somebody is under way. A restart used to drop it: the
 * parent got a note and the work was gone; a fork a steer had started again was not in the ledger
 * at all, so it vanished without the note while its record went on reading "running"; and a fork
 * held by its agent's pause lived only in the process that held it.
 *
 * Each episode here is two or more orchestrators, one after another, over one home — the inbox, the
 * turn ledger, the fork ledger and the transcripts are the only things the second has of the first.
 * The process that "died" is made inert, as a dead process is. Every start runs the steps the server
 * runs, in its order.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import { AgentPauses } from "./agent-pause.ts";
import type { ForkChild } from "./fork-events.ts";
import { Orchestrator } from "./orchestrator.ts";
import { MAX_RESUMES } from "./resume.ts";
import { type FakeCall, fakeModel } from "./testing/fake-model.ts";
import { owedTo } from "./work-owed.ts";
import { conversationProgress } from "../web/work-attention.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function reply(content: unknown[], stop: Anthropic.Message["stop_reason"] = "end_turn"): Anthropic.Message {
  return {
    id: "m", type: "message", role: "assistant", model: "scenario", content, stop_reason: stop, stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as Anthropic.Message;
}
const say = (text: string) => reply([{ type: "text", text, citations: [] }]);
const call = (name: string, input: Record<string, unknown>, text?: string) =>
  reply([...(text !== undefined ? [{ type: "text", text, citations: [] }] : []), { type: "tool_use", id: `c${++calls}`, name, input }], "tool_use");
let calls = 0;
/** A model call that never returns: the process dies inside it. */
const never = () => new Promise<never>(() => {});

/** The line only a fork's turn is sent, in its system text or beside its newest message (`FORK_PROMPT_LINE`). */
const isFork = (request: FakeCall) => /# You are a fork/.test(JSON.stringify([request.params.system, request.params.messages]));
const seen = (request: FakeCall) => JSON.stringify(request.params.messages);
const count = (text: string, needle: string): number => text.split(needle).length - 1;

async function settled(done: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`did not settle: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

/** A box that answers everything and holds nothing: these episodes are about the host. */
const box = new Proxy({
  health: async () => ({ ok: true, resolution: undefined }),
  exec: async () => ({ stdout: "", stderr: "", exit_code: 0 }),
  listDir: async (path: string) => ({ path, entries: [] }),
}, {
  get: (target, property) => (property in target ? target[property as keyof typeof target] : async () => ({})),
}) as unknown as BoxClient;

function home() {
  const root = tempDir("agentbox-fork-restart-");
  const before = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  const registry = new AgentRegistry(join(root, "agents"));
  const ada = registry.create({ name: "Ada" });
  const running: Orchestrator[] = [];
  /** What the parent's model was given, oldest first, by every process. */
  const parentSaw: string[] = [];
  return {
    registry,
    ada,
    parentSaw,
    /** A process over this home, started the way the server starts one: the last one is dead by then. */
    start: async (respond: (request: FakeCall) => Anthropic.Message | Promise<Anthropic.Message>) => {
      for (const dead of running.splice(0)) kill(dead);
      const orch = new Orchestrator({
        registry: new AgentRegistry(join(root, "agents")),
        useBox: true,
        boxClient: box,
        mcp: null,
        extensions: null,
        hooks: null,
        client: fakeModel(request => {
          if (!isFork(request)) parentSaw.push(seen(request));
          return respond(request);
        }),
      });
      running.push(orch);
      assert.equal((await orch.connectBox()).connected, true);
      await orch.sweepPendingWork();
      await orch.recoverEffects();
      orch.recoverOrchestrations();
      orch.bus.recover();
      orch.resumeInterrupted();
      orch.resumeForks();
      return orch;
    },
    cleanup: () => {
      for (const dead of running.splice(0)) kill(dead);
      if (before === undefined) delete process.env.AGENTBOX_HOME;
      else process.env.AGENTBOX_HOME = before;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** A dead process starts nothing and delivers nothing; what it wrote is all that is left of it. */
function kill(orch: Orchestrator): void {
  const bus = orch.bus as unknown as Record<string, unknown>;
  bus.runExclusive = () => new Promise<never>(() => {});
  bus.wake = async () => {};
  bus.deliverSystem = () => undefined;
  bus.sendFromUser = () => undefined;
  // And what it was holding through a pause is held for ever: its watch never sees the pause lift.
  bus.pauseOf = () => ({ by: "nobody", at: new Date(0).toISOString(), reason: "this process is dead" });
}

const forksOf = (orch: Orchestrator, agentId: string) => orch.pendingWork!.forks!.children(agentId);
const finishedNotes = (text: string, id: string) => count(text, `[fork ${id}] A fork you started has finished`);

/**
 * A fork's turn that somebody else ran — the bus, after a restart, a steer or a resume — failed: the
 * parent hears that it failed, why, and what the fork had said, in one note, and the record says the same.
 */
function toldOfFailure(parentSaw: readonly string[], record: ForkChild, id: string, error: string, said: string): void {
  const told = parentSaw.at(-1) ?? "";
  assert.equal(count(told, `fork ${id} FAILED`), 1, `the parent is told it failed, once: ${told.slice(-600)}`);
  assert.equal(count(told, error), 1, "with the error");
  assert.ok(told.includes(said), "and with what the fork had said before it failed");
  assert.equal(count(parentSaw.join("\n"), "(unstated)"), 0, "never as a fork that finished without a verdict");
  assert.equal(count(parentSaw.join("\n"), "(said nothing)"), 0, "nor as one that said nothing");
  assert.equal(record.status, "stuck", "its record shows it stopped");
  assert.equal(record.reason, `failed: ${error}`);
  assert.equal(record.steps.filter(step => step.event === "fork.reported").at(-1)?.status, "failed");
  assert.equal(record.steps.at(-1)?.event, "fork.merged", "and the ledger closed it");
  assert.equal(record.steps.at(-1)?.status, "failed", "as failed");
}

test("a background fork in the middle of its work when the host restarts goes on, and its parent receives the result exactly once (INV-2644)", async () => {
  const f = home();
  try {
    let forkRounds = 0;
    const first = await f.start(request => {
      if (isFork(request)) {
        forkRounds += 1;
        return forkRounds === 1 ? call("bash", { command: "grep -r alpha ." }, "Alpha is defined in two files; reading both.") : never();
      }
      return /Started 1 fork in the background/.test(seen(request)) ? say("On it.") : call("Fork", { briefs: ["look up alpha"], background: true });
    });
    void first.prompt(f.ada.id, "Look up alpha.", undefined, fixturePrompt(undefined, {}));
    await settled(() => forkRounds === 2 && first.bus.activeTurnsOf(f.ada.id) === 1, "the fork is in its second round and the parent's turn is over");
    const [fork] = forksOf(first, f.ada.id);
    assert.ok(fork, "the fork is on record");
    assert.equal(first.pendingWork!.open().filter(item => item.kind === "fork").length, 1, "and open in the ledger");

    // The host dies with the fork's turn running, and starts again.
    let afterRounds = 0;
    const second = await f.start(request => {
      if (isFork(request)) {
        afterRounds += 1;
        assert.match(seen(request), /reading both/, "it has what it did before the restart");
        return say('alpha is 42.\nHANDOFF: {"status":"done","reason":"found"}');
      }
      return say("Alpha is 42.");
    });
    await settled(() => second.pendingWork!.open().length === 0, "the fork settled after the restart");
    await second.settle(5_000);

    assert.equal(afterRounds, 1, "the fork took the one more round it needed, and was not started over");
    const record = forksOf(second, f.ada.id)[0]!;
    assert.equal(record.id, fork.id, "the same fork, not a new one");
    assert.equal(record.status, "done");
    assert.deepEqual(record.steps.filter(step => step.event === "fork.reported").map(step => step.status), ["done"]);
    assert.equal(finishedNotes(f.parentSaw.at(-1)!, fork.id), 1, "its parent was told once");
    assert.equal(count(f.parentSaw.at(-1)!, "alpha is 42."), 1);
    assert.equal(count(f.parentSaw.join("\n"), "dropped by a restart"), 0, "and never that it was dropped");

    // A third start finds nothing to do: nothing is told twice.
    const told = f.parentSaw.length;
    const third = await f.start(() => say("Nothing new."));
    await third.settle(5_000);
    assert.equal(f.parentSaw.length, told, "no further turn was opened for the parent");
    assert.equal(third.pendingWork!.open().length, 0);
  } finally {
    f.cleanup();
  }
});

test("a background fork that keeps taking the host down ends as partial with what it had, and its parent is told once (INV-2644)", async () => {
  const f = home();
  try {
    let forkRounds = 0;
    const dying = (request: FakeCall) => {
      if (isFork(request)) {
        forkRounds += 1;
        return forkRounds === 1 ? call("bash", { command: "grep -r beta ." }, "Beta appears in the build script; checking the release notes next.") : never();
      }
      return /Started 1 fork in the background/.test(seen(request)) ? say("On it.") : call("Fork", { briefs: ["look up beta"], background: true });
    };
    const first = await f.start(dying);
    void first.prompt(f.ada.id, "Look up beta.", undefined, fixturePrompt(undefined, {}));
    await settled(() => forkRounds === 2 && first.bus.activeTurnsOf(f.ada.id) === 1, "the fork is in its second round and the parent's turn is over");
    const fork = forksOf(first, f.ada.id)[0]!;
    first.pendingWork!.forks!.fenced(f.ada.id, fork.child, "SendToAgent", "fork"); // the host refused it a tool before the process went down (INV-3472)

    // The process ends inside the fork's turn every time it is started again, as often as a turn may be (its first run is attempt 1).
    for (let attempt = 1; attempt < MAX_RESUMES; attempt += 1) {
      const rounds = forkRounds;
      const again = await f.start(dying);
      await settled(() => forkRounds === rounds + 1, `the fork's turn was started again (${attempt})`);
      assert.equal(forksOf(again, f.ada.id)[0]!.status, "running");
      assert.equal(again.pendingWork!.open().filter(item => item.kind === "fork").length, 1);
    }
    assert.equal(count(f.parentSaw.join("\n"), fork.id), 1, "until then the parent has heard of it only where it was started");

    const rounds = forkRounds;
    const last = await f.start(request => (isFork(request) ? never() : say("Beta is only partly looked up; I will say so.")));
    await settled(() => last.pendingWork!.open().length === 0, "the fork was ended");
    await last.settle(5_000);

    assert.equal(forkRounds, rounds, "it was not started again");
    const told = f.parentSaw.at(-1)!;
    assert.equal(finishedNotes(told, fork.id), 1, "the parent is told once");
    assert.match(told, /partial: not continued after a restart/);
    assert.match(told, /checking the release notes next/, "with what the fork had said so far");
    assert.match(told, /\[host record: this fork was refused SendToAgent \(not offered to this fork\)\./, "and with what the host had recorded it being refused, read back from the ledger on disk");
    assert.match(told, /Fork\(\{ action: \\"steer\\"/, "and that the same fork can be steered on");
    const record = forksOf(last, f.ada.id)[0]!;
    assert.equal(record.status, "stuck", "its record shows it ended, not running");
    assert.match(record.reason ?? "", /^partial: not continued after a restart/);

    const turns = f.parentSaw.length;
    const after = await f.start(() => say("Nothing new."));
    await after.settle(5_000);
    assert.equal(f.parentSaw.length, turns, "and is not told again by the next start");
    assert.equal(forksOf(after, f.ada.id)[0]!.status, "stuck");
  } finally {
    f.cleanup();
  }
});

test("a background fork whose turn fails after the host restarts is reported to its parent as failed, with the error and what it had said, once (INV-2692)", async () => {
  const f = home();
  try {
    let forkRounds = 0;
    const first = await f.start(request => {
      if (isFork(request)) {
        forkRounds += 1;
        return forkRounds === 1 ? call("bash", { command: "grep -r delta ." }, "Delta is set in the build script; reading it.") : never();
      }
      return /Started 1 fork in the background/.test(seen(request)) ? say("On it.") : call("Fork", { briefs: ["look up delta"], background: true });
    });
    void first.prompt(f.ada.id, "Look up delta.", undefined, fixturePrompt(undefined, {}));
    await settled(() => forkRounds === 2 && first.bus.activeTurnsOf(f.ada.id) === 1, "the fork is in its second round and the parent's turn is over");
    const fork = forksOf(first, f.ada.id)[0]!;

    // The turn the restart continues fails: nobody who waits for the fork ran it, so nobody is thrown the error.
    const second = await f.start(request => {
      if (isFork(request)) throw new Error("the build index is unreadable");
      return say("Delta could not be looked up; I will say so.");
    });
    await settled(() => second.pendingWork!.open().length === 0, "the fork settled after the restart");
    await second.settle(5_000);
    toldOfFailure(f.parentSaw, forksOf(second, f.ada.id)[0]!, fork.id, "the build index is unreadable", "Delta is set in the build script; reading it.");

    const turns = f.parentSaw.length;
    const third = await f.start(() => say("Nothing new."));
    await third.settle(5_000);
    assert.equal(f.parentSaw.length, turns, "and the next start does not say it again");
  } finally {
    f.cleanup();
  }
});

for (const detail of ["", " Bulletin 17 checked 2026-02-08. Other entries unverified."])
test((detail ? "Sourced" : "Plain") + " fork report saved before notification waits across restart and is read once on the next message (INV-3603)", async () => {
  const f = home();
  try {
    const first = await f.start(request => {
      if (isFork(request)) return say('EAST_RESULT: it is B.' + detail + '\nHANDOFF: {"status":"done","reason":"chosen"}');
      return /Started 1 fork in the background/.test(seen(request)) ? say("On it.") : call("Fork", { briefs: ["pick a candidate"], background: true });
    });
    // The reminder cannot be kept, as when the process dies between the report going on record and the message being queued.
    let refused = 0;
    first.bus.deliverSystem = (() => { refused++; throw new Error("the process is going down"); }) as never;
    void first.prompt(f.ada.id, "Pick a candidate.", undefined, fixturePrompt(undefined, {}));
    await settled(() => refused > 0 && first.pendingWork!.open().filter(item => item.kind === "fork").length === 0, "the fork reported and nobody could be told");
    const fork = forksOf(first, f.ada.id)[0]!, request = first.bus.workAttention!.get(f.ada.id, "main")!;
    assert.match(fork.handed?.text ?? "", /EAST_RESULT/, "the report is on record");

    const before = f.parentSaw.length;
    const second = await f.start(request => say(isFork(request) ? "unexpected" : "B it is."));
    await second.settle(2_000);
    assert.equal(f.parentSaw.length, before, "nothing was run for it by the restart");
    assert.deepEqual([second.bus.workAttention!.byId(request.id)?.status, second.bus.queuedCount(f.ada.id, "main")], ["waiting", 0], "the request still waits, with nothing queued for it");
    assert.match(forksOf(second, f.ada.id)[0]!.handed?.text ?? "", /EAST_RESULT/, "and its report is still on record");
    // What the page is given for the conversation: the request was interrupted, which report is unread, and what there is to do.
    const page = () => conversationProgress(second, f.ada.id, "main").attention;
    assert.deepEqual([page()?.status, page()?.wait], ["waiting", "interrupted"], "the page shows it where it shows an interrupted request");
    assert.match(page()?.said ?? "", new RegExp(`A fork's report \\(${fork.id}\\) for this request is on record and has not been read\\. Say something here`));

    await second.prompt(f.ada.id, "Which one was it?", undefined, fixturePrompt(undefined, {}));
    await second.settle(5_000);
    assert.equal(count(f.parentSaw.at(-1)!, "EAST_RESULT"), 1, "their next word reads the report, once");
    assert.ok(f.parentSaw.at(-1)!.includes("EAST_RESULT: it is B." + detail));
    assert.equal(page()?.said, undefined, "and once it is read the page no longer says so");
  } finally {
    f.cleanup();
  }
});

test("a fork a steer started again survives a restart: it goes on and reports once, instead of vanishing while its record reads running (INV-2644)", async () => {
  const f = home();
  try {
    let forkRounds = 0;
    let steered = false;
    const first = await f.start(request => {
      const text = seen(request);
      if (isFork(request)) {
        forkRounds += 1;
        return forkRounds === 1 ? say('Two candidates, A and B; which one?\nHANDOFF: {"status":"blocked","reason":"needs a choice"}') : never();
      }
      const id = /\[fork (pw-[0-9a-f-]+)\] A fork you started has finished/.exec(text)?.[1];
      if (id !== undefined && !steered) {
        steered = true;
        return call("Fork", { action: "steer", fork_id: id, message: "Take candidate B." });
      }
      if (steered) return say("Told it to take B.");
      return /Started 1 fork in the background/.test(text) ? say("On it.") : call("Fork", { briefs: ["pick a candidate"], background: true });
    });
    void first.prompt(f.ada.id, "Pick a candidate.", undefined, fixturePrompt(undefined, {}));
    await settled(() => forkRounds === 2 && first.bus.activeTurnsOf(f.ada.id) === 1, "the steered fork is at work again and the parent's turn is over");
    const fork = forksOf(first, f.ada.id)[0]!;
    assert.equal(fork.status, "running");
    assert.deepEqual(first.pendingWork!.open().filter(item => item.kind === "fork").map(item => item.id), [fork.id], "a fork started again is in the ledger again");

    const second = await f.start(request => {
      if (isFork(request)) {
        assert.match(seen(request), /Take candidate B\./, "it has the steer it was given");
        return say('Took B; it works.\nHANDOFF: {"status":"done","reason":"chosen"}');
      }
      return say("B it is.");
    });
    await settled(() => second.pendingWork!.open().length === 0, "the steered fork settled after the restart");
    await second.settle(5_000);

    const record = forksOf(second, f.ada.id)[0]!;
    assert.equal(record.status, "done", "its record does not go on reading running");
    assert.equal(count(f.parentSaw.at(-1)!, "Took B; it works."), 1, "its result reached the parent");
    assert.equal(finishedNotes(f.parentSaw.at(-1)!, fork.id), 2, "one note for its first, blocked report and one for this — no more");
  } finally {
    f.cleanup();
  }
});

test("a fork a steer started again whose turn then fails is reported to its parent as failed, with the error, once (INV-2692)", async () => {
  const f = home();
  try {
    let forkRounds = 0;
    let steered = false;
    const orch = await f.start(request => {
      const text = seen(request);
      if (isFork(request)) {
        forkRounds += 1;
        if (forkRounds === 1) return say('Two readings, C and D; which one?\nHANDOFF: {"status":"blocked","reason":"needs a choice"}');
        throw new Error("the readings file is unreadable");
      }
      const id = /\[fork (pw-[0-9a-f-]+)\] A fork you started has finished/.exec(text)?.[1];
      if (id !== undefined && !steered) {
        steered = true;
        return call("Fork", { action: "steer", fork_id: id, message: "Take reading D." });
      }
      if (steered) return say("Reading D could not be taken; I will say so.");
      return /Started 1 fork in the background/.test(text) ? say("On it.") : call("Fork", { briefs: ["pick a reading"], background: true });
    });
    void orch.prompt(f.ada.id, "Pick a reading.", undefined, fixturePrompt(undefined, {}));
    const reports = () => forksOf(orch, f.ada.id)[0]?.steps.filter(step => step.event === "fork.reported").length ?? 0;
    await settled(() => reports() === 2 && orch.pendingWork!.open().length === 0, "the steered fork reported a second time");
    await orch.settle(5_000);

    assert.equal(forkRounds, 2, "the steered turn ran once and was not tried again");
    const record = forksOf(orch, f.ada.id)[0]!;
    toldOfFailure(f.parentSaw, record, record.id, "the readings file is unreadable", "Two readings, C and D; which one?");
    assert.equal(finishedNotes(f.parentSaw.at(-1)!, record.id), 2, "one note for its blocked report and one for the failure — no more");
  } finally {
    f.cleanup();
  }
});

for (const pausedWhen of ["before the fork starts", "in the middle of the fork's turn"] as const) {
  test(`agent paused ${pausedWhen}, host restarted while it is paused: the fork runs again after the resume and reports once (INV-2644)`, async () => {
    const f = home();
    try {
      const midTurn = pausedWhen === "in the middle of the fork's turn";
      const pausesOf = (orch: Orchestrator) => new AgentPauses({
        dirFor: id => orch.registry.dirFor(id),
        interrupt: (ids, why) => orch.bus.interruptAgents(ids, why),
        box: () => undefined,
        tell: async (id, text) => { orch.bus.sendFromUser(id, text, fixtureAdmission({ synthetic: true, steerable: false })); },
        wake: id => { void orch.bus.wake(id); },
        receipt: () => {},
        log: () => {},
      });
      let forkRounds = 0;
      let pauseNow = (): void => {};
      const first = await f.start(async request => {
        if (isFork(request)) {
          forkRounds += 1;
          return never();
        }
        if (/Started 1 fork in the background/.test(seen(request))) return say("On it.");
        if (!midTurn) pauseNow();
        return call("Fork", { briefs: ["look up gamma"], background: true });
      });
      const pauses = pausesOf(first);
      pauseNow = () => pauses.barrier([f.ada.id], "Chris", "hold on");
      void first.prompt(f.ada.id, "Look up gamma.", undefined, fixturePrompt(undefined, {}));
      if (midTurn) {
        await settled(() => forkRounds === 1, "the fork is at work");
        await pauses.pause(f.ada.id, "Chris", "hold on");
      }
      await settled(() => forksOf(first, f.ada.id)[0]?.status === "waiting", "the fork is held by the pause");
      const fork = forksOf(first, f.ada.id)[0]!;
      assert.equal(forkRounds, midTurn ? 1 : 0);

      // Restarted while paused: nothing runs, nothing is reported, and the fork is still owed.
      const second = await f.start(request => {
        if (isFork(request)) {
          forkRounds += 1;
          return say('gamma is 7.\nHANDOFF: {"status":"done","reason":"found"}');
        }
        return say("Gamma is 7.");
      });
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.ok(second.bus.pauseOf(f.ada.id) !== undefined, "the agent is still paused");
      assert.equal(forkRounds, midTurn ? 1 : 0, "a paused agent's fork does not run");
      assert.deepEqual(second.pendingWork!.open().filter(item => item.kind === "fork").map(item => item.id), [fork.id], "the ledger still holds it");
      assert.equal(forksOf(second, f.ada.id)[0]!.status, "waiting");
      assert.equal(count(f.parentSaw.join("\n"), "A fork you started"), 0, "and the parent has been handed nothing");
      // Only the parent's own debt survives the restart.
      const owner = second.bus.workAttention?.get(f.ada.id, "main");
      assert.ok(owner);
      const debt = owedTo({ approvals: () => [], queued: () => 0, ledger: () => second.pendingWork!.open() }, owner);
      assert.deepEqual(debt.ledger, ["fork:" + fork.id]);

      assert.equal(await pausesOf(second).resume(f.ada.id, "Chris"), true);
      await settled(() => second.pendingWork!.open().length === 0, "the fork settled after the resume", 15_000);
      await second.settle(5_000);

      assert.equal(forkRounds, midTurn ? 2 : 1, "the fork ran after the resume");
      assert.equal(forksOf(second, f.ada.id)[0]!.status, "done");
      assert.equal(finishedNotes(f.parentSaw.at(-1)!, fork.id), 1, "and its parent was told once");
      assert.equal(count(f.parentSaw.at(-1)!, "gamma is 7."), 1);
      assert.equal(count(f.parentSaw.join("\n"), "said nothing"), 0);
    } finally {
      f.cleanup();
    }
  });
}

test("a fork picked up after a restart reports to its request after that request was set aside and taken up again", async () => {
  const f = home();
  try {
    let forkRounds = 0;
    const first = await f.start(request => {
      if (isFork(request)) {
        forkRounds += 1;
        return forkRounds === 1 ? call("bash", { command: "grep -r alpha ." }, "Alpha is defined in two files; reading both.") : never();
      }
      return /Started 1 fork in the background/.test(seen(request)) ? say("On it.") : call("Fork", { briefs: ["look up alpha"], background: true });
    });
    void first.prompt(f.ada.id, "Look up alpha.", undefined, fixturePrompt(undefined, {}));
    await settled(() => forkRounds === 2 && first.bus.activeTurnsOf(f.ada.id) === 1, "the fork is in its second round and the parent's turn is over");
    const [fork] = forksOf(first, f.ada.id);
    assert.ok(fork, "the fork is on record");

    // After the restart the fork reports by message. Before it does, the person starts something else and then the first
    // request is taken up again: the same request at a later generation, and the fork's report is still its own.
    let release!: () => void, forkBack = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const second = await f.start(async request => {
      if (isFork(request)) { forkBack = true; await gate; return say('alpha is 42.\nHANDOFF: {"status":"done","reason":"found"}'); }
      return say("Noted.");
    });
    await settled(() => forkBack, "the fork is running again");
    const focus = second.bus.workAttention!, before = focus.get(f.ada.id, "main")!;
    await second.prompt(f.ada.id, "Something else entirely.", undefined, fixturePrompt(undefined, { workRelation: "new" }));
    assert.notEqual(focus.get(f.ada.id, "main")!.id, before.id, "the conversation is on another request");
    assert.ok(focus.resumePlan(before));
    assert.ok(focus.byId(before.id)!.generation > before.generation, "the same request, at a later generation");
    release();
    await settled(() => second.pendingWork!.open().length === 0, "the fork settled");
    await second.settle(5_000);

    assert.equal(forksOf(second, f.ada.id)[0]!.status, "done");
    assert.equal(finishedNotes(f.parentSaw.at(-1)!, fork.id), 1, "its parent was told once, under the request as it is now");
    assert.equal(count(f.parentSaw.at(-1)!, "alpha is 42."), 1);
  } finally {
    f.cleanup();
  }
});

test("a fork picked up after a restart runs in its own conversation, and its record is found by that conversation", async () => {
  // Which fork a turn is: started in this process its opening message carries the fork's id; picked up after a restart it
  // carries the id of the turn it goes on from. The conversation it runs in is the fork's own on both paths.
  const f = home();
  try {
    let forkRounds = 0;
    const first = await f.start(request => {
      if (isFork(request)) { forkRounds += 1; return forkRounds === 1 ? call("bash", { command: "grep -r alpha ." }, "Reading.") : never(); }
      return /Started 1 fork in the background/.test(seen(request)) ? say("On it.") : call("Fork", { briefs: ["look up alpha"], background: true });
    });
    void first.prompt(f.ada.id, "Look up alpha.", undefined, fixturePrompt(undefined, {}));
    await settled(() => forkRounds === 2 && first.bus.activeTurnsOf(f.ada.id) === 1, "the fork is in its second round and the parent's turn is over");
    const [fork] = forksOf(first, f.ada.id);
    assert.ok(fork, "the fork is on record");
    let forkBack = false;
    const second = await f.start(request => { if (isFork(request)) { forkBack = true; return never(); } return say("Noted."); });
    await settled(() => forkBack, "the fork is running again");
    assert.equal(second.bus.isActive(f.ada.id, fork.child), true, "in the conversation its record names");
    assert.equal(second.pendingWork!.forks!.byChildConversation(f.ada.id, fork.child)?.id, fork.id, "and that conversation finds this fork, no other");
  } finally {
    f.cleanup();
  }
});

for (const order of ["plain", "before submit", "after turn"] as const)
test(`two returns, second arrives ${order}: the owner reads both once before the automatic card ends`, async () => {
  const f = home();
  try {
    let submitted = false, children = 0, releaseOne = false, releaseTwo = false, answering = false, finish = false;
    const host = await f.start(async req => {
      if (isFork(req)) {
        const n = ++children;
        await settled(() => n === 1 ? releaseOne : releaseTwo, "child ready");
        return say('RESULT_' + n + '\nHANDOFF: {"status":"done","reason":"chosen"}');
      }
      if (f.parentSaw.length === 1) return call("Fork", { briefs: ["check east", "check west"], background: true });
      if (seen(req).includes("RESULT_1") && !seen(req).includes("RESULT_2")) {
        answering = true;
        await settled(() => finish, "second report handed in");
        if (order !== "plain" && !submitted) {
          submitted = true;
          const task = host.tasks!.get(host.bus.workAttention!.get(f.ada.id, "main")!.taskId!)!;
          return call("Tasks", { action: "submit", id: task.id, expected_version: evidenceDigest(task), note: "East is clear." });
        }
      }
      return say("Here is the result.");
    });
    await host.prompt(f.ada.id, "Check both locations.", undefined, fixturePrompt(undefined, {}));
    await settled(() => children === 2, "both forks running");
    releaseOne = true;
    await settled(() => answering, "owner answering");
    const ownerId = host.bus.workAttention!.get(f.ada.id, "main")!.taskId!;
    const task = () => host.tasks!.get(ownerId)!;
    if (order === "after turn") {
      finish = true;
      await settled(() => submitted && host.bus.activeTurnsOf(f.ada.id) === 1, "owner finished, child still working");
      assert.notEqual(task().status, "done");
    }
    releaseTwo = true;
    await settled(() => forksOf(host, f.ada.id).filter(x => x.handed).length === 2, "both returns");
    finish = true;
    await host.settle(5000);
    const entries = host.registry.readTranscript(f.ada.id, "main") as TranscriptEntry[];
    const receipts = entries.flatMap(e => e.role === "user" && "forkReceipts" in e ? e.forkReceipts ?? [] : []);
    for (const child of forksOf(host, f.ada.id)) {
      assert.equal(receipts.filter(r => r.message === child.handed!.id).length, 1);
    }
    assert.ok(f.parentSaw.at(-1)?.includes("RESULT_2"));
    assert.deepEqual([task().status, task().workRoot?.state.status], ["done", "answered"]);
    if (order !== "plain") assert.ok(task().delivery?.submitted);
  } finally { f.cleanup(); }
});
