import { fixtureAdmission } from "../testing/admission.ts";
/**
 * A pause while forks are out, on the real stack (INV-2639, docs/43).
 *
 * The bus starts no turn for a paused agent and a pause ends the turns in flight (INV-1554). The
 * Fork tool read "the child's turn call returned" as "the child reported": a fork whose brief was
 * still queued, or whose turn the pause cut off, came back as "(said nothing)" and its record was
 * closed, while the work itself waited in the queue for a turn nobody would read. Here the agent
 * is paused with two forks out — before either starts, and in the middle of both — joined and in
 * the background. While it is paused neither fork is reported and the parent is handed no empty
 * result; once it is resumed each fork goes on and reports exactly once.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { writePause } from "../agents/pause.ts";
import { AgentPauses } from "./agent-pause.ts";
import { ForkEvents } from "./fork-events.ts";
import { PendingWork } from "./pending-work.ts";
import { runEpisode, type Script } from "./scenario.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

async function settled(done: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`did not settle: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

const count = (text: string, needle: string): number => text.split(needle).length - 1;

for (const background of [false, true]) {
  for (const pausedWhen of ["before either fork starts", "in the middle of both forks"] as const) {
    const how = background ? "background forks" : "joined forks";
    test(`${how}, agent paused ${pausedWhen}: neither is reported while it is paused, and each reports once after the resume (INV-2639)`, async () => {
      const dir = tempDir("agentbox-fork-pause-ep-");
      const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
      pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
      const midTurn = pausedWhen === "in the middle of both forks";

      /** Every context the parent's model was given, oldest first. */
      const parentSaw: string[] = [];
      /** Which fork made each model call. */
      const forkRounds: string[] = [];
      let forked = false;
      let pauseBeforeStart = (): void => {};
      let started = 0;
      let release = (): void => {};
      const released = new Promise<void>(resolve => { release = resolve; });

      const script: Script = async ({ system, messages }) => {
        const seen = JSON.stringify(messages);
        if (/You are a fork/.test(system)) {
          const which = /look up alpha/.test(seen) ? "alpha" : "beta";
          forkRounds.push(which);
          if (midTurn && !/has been resumed/.test(seen)) {
            // The first turn: at work when the pause lands, and never reaching an answer.
            started += 1;
            await released;
            return { call: "bash", input: { command: `echo looking up ${which}` } };
          }
          return { say: `${which} is 42.\nHANDOFF: {"status":"done","reason":"found"}` };
        }
        parentSaw.push(seen);
        if (!forked) {
          forked = true;
          if (!midTurn) pauseBeforeStart();
          return { call: "Fork", input: { briefs: ["look up alpha", "look up beta"], ...(background ? { background: true } : {}) } };
        }
        return { say: "Noted." };
      };

      const parentExits: string[] = [];
      const episode = await runEpisode({
        onBusEvent: event => {
          if (event.type === "turn_ended" && event.conversation === "main") parentExits.push(event.outcome.how);
        },
        team: [{ name: "Ada" }],
        says: [],
        pendingWork,
        script,
        drive: async ({ bus, registry, frontId }) => {
          const pauses = new AgentPauses({
            dirFor: id => registry.dirFor(id),
            interrupt: (ids, why) => bus.interruptAgents(ids, why),
            box: () => undefined,
            tell: async (id, text) => { bus.sendFromUser(id, text, fixtureAdmission({ synthetic: true, steerable: false })); },
            wake: id => { void bus.wake(id); },
            receipt: () => {},
            log: () => {},
          });
          // The record alone, as the barrier of a pause is written before its turns are stopped.
          pauseBeforeStart = () => writePause(registry.dirFor(frontId), { by: "Chris", at: new Date().toISOString(), reason: "hold on" });
          const children = () => pendingWork.forks!.children(frontId);

          bus.sendFromUser(frontId, "Look up alpha and beta.", fixtureAdmission());
          void bus.wake(frontId);
          if (midTurn) {
            await settled(() => started === 2, "both forks at work");
            await pauses.pause(frontId, "Chris", "hold on");
            release();
          }
          await settled(() => children().length === 2 && bus.activeTurnsOf(frontId) === 0, "the turns in flight ended");
          await new Promise(resolve => setTimeout(resolve, 200)); // idle() waits for an empty queue, and a paused agent's queue stays full on purpose

          // Paused: nothing is a result yet.
          assert.ok(pauses.pauseOf(frontId) !== undefined, "the agent is paused");
          assert.deepEqual(children().map(fork => fork.steps.filter(step => step.event === "fork.reported").map(step => step.status)), [[], []], "neither fork is recorded as reported");
          assert.deepEqual(children().map(fork => fork.status), ["waiting", "waiting"], "both are held, and say so");
          for (const fork of children()) assert.match(fork.waitingFor ?? "", /paused by Chris: hold on/);
          assert.equal(pendingWork.open().length, 2, "the ledger keeps both open");
          assert.equal(count(parentSaw.join("\n"), "said nothing"), 0, "the parent is handed no empty result");
          assert.equal(count(parentSaw.join("\n"), "A fork you started has finished"), 0);
          const roundsWhilePaused = forkRounds.length;
          assert.equal(roundsWhilePaused, midTurn ? 2 : 0);
          if (!midTurn) {
            for (const fork of children()) assert.equal(bus.queuedCount(frontId, fork.child), 1, "its brief waits in the queue");
            // A joined parent whose turn went on is told why its forks have nothing for it.
            if (!background) assert.match(parentSaw.at(-1)!, /paused \(by Chris: hold on\)[^"]*forks 1, 2 have not reported/);
          }

          assert.equal(await pauses.resume(frontId, "Chris"), true);
          await settled(() => pendingWork.open().length === 0, "both forks settled after the resume");
          await bus.idle();

          // Resumed: each fork ran to its answer and reported it, once.
          assert.deepEqual(children().map(fork => fork.steps.filter(step => step.event === "fork.reported").map(step => step.status)), [["done"], ["done"]]);
          assert.deepEqual(children().map(fork => fork.status), ["done", "done"]);
          assert.deepEqual(forkRounds.slice(roundsWhilePaused).sort(), ["alpha", "beta"], "each fork took one more turn, and only one");
          assert.ok(!parentExits.includes("not_started"), "a consumed report must not open an empty parent turn");
          assert.equal(bus.workAttention?.get(frontId, "main")?.status, "answered", "after both reports, the reply stands");
          const last = parentSaw.at(-1)!;
          for (const [index, fork] of children().entries()) {
            assert.equal(count(last, `[fork ${fork.id}] A fork you started has finished`), 1, `fork ${index + 1} reached the parent once`);
          }
          assert.equal(count(last, "alpha is 42."), 1);
          assert.equal(count(last, "beta is 42."), 1);
          assert.equal(count(parentSaw.join("\n"), "said nothing"), 0, "and no empty result was ever handed over");
        },
      });
      try {
        assert.equal(episode.score.refusals.length, 0, episode.score.refusals.join("; "));
      } finally {
        episode.cleanup();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}

test("a background fork whose turn fails once its agent is resumed is reported as failed, with the error and what it had said, once (INV-2692)", async () => {
  const dir = tempDir("agentbox-fork-pause-ep-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const parentSaw: string[] = [];
  let forked = false;
  let forkRounds = 0;
  let release = (): void => {};
  const released = new Promise<void>(resolve => { release = resolve; });

  const script: Script = async ({ system, messages }) => {
    const seen = JSON.stringify(messages);
    if (/You are a fork/.test(system)) {
      // The turn the resume starts fails. The bus's own wake runs it, so whoever waits for the fork is thrown nothing.
      if (/has been resumed/.test(seen)) throw new Error("the config store is unreadable");
      forkRounds += 1;
      if (forkRounds === 1) return { call: "bash", input: { command: "echo looking up epsilon" }, saying: "Epsilon is set in the config; reading it." };
      await released; // at work when the pause lands
      return { call: "bash", input: { command: "echo still looking" } };
    }
    parentSaw.push(seen);
    if (forked) return { say: "Noted." };
    forked = true;
    return { call: "Fork", input: { briefs: ["look up epsilon"], background: true } };
  };

  const episode = await runEpisode({
    team: [{ name: "Ada" }],
    says: [],
    pendingWork,
    script,
    drive: async ({ bus, registry, frontId }) => {
      const pauses = new AgentPauses({
        dirFor: id => registry.dirFor(id),
        interrupt: (ids, why) => bus.interruptAgents(ids, why),
        box: () => undefined,
        tell: async (id, text) => { bus.sendFromUser(id, text, fixtureAdmission({ synthetic: true, steerable: false })); },
        wake: id => { void bus.wake(id); },
        receipt: () => {},
        log: () => {},
      });
      const fork = () => pendingWork.forks!.children(frontId)[0];

      bus.sendFromUser(frontId, "Look up epsilon.", fixtureAdmission());
      void bus.wake(frontId);
      await settled(() => forkRounds === 2, "the fork is at work");
      await pauses.pause(frontId, "Chris", "hold on");
      release();
      await settled(() => fork()?.status === "waiting", "the fork is held by the pause");

      assert.equal(await pauses.resume(frontId, "Chris"), true);
      await settled(() => pendingWork.open().length === 0, "the fork settled after the resume");
      await bus.idle();

      const told = parentSaw.at(-1)!;
      assert.equal(count(told, `[fork ${fork()!.id}] A fork you started has finished`), 1, "the parent is told once");
      assert.equal(count(told, "--- fork 1 FAILED ---"), 1, "and that it failed");
      assert.equal(count(told, "the config store is unreadable"), 1, "with the error");
      assert.match(told, /Epsilon is set in the config; reading it\./, "and with what the fork had said before it failed");
      assert.equal(count(parentSaw.join("\n"), "(unstated)"), 0, "never as a fork that finished without a verdict");
      assert.equal(count(parentSaw.join("\n"), "(said nothing)"), 0, "nor as one that said nothing");
      assert.equal(fork()!.status, "stuck", "its record shows it stopped");
      assert.equal(fork()!.reason, "failed: the config store is unreadable");
      assert.deepEqual(fork()!.steps.filter(step => step.event === "fork.reported").map(step => step.status), ["failed"]);
      assert.deepEqual([fork()!.steps.at(-1)?.event, fork()!.steps.at(-1)?.status], ["fork.merged", "failed"], "and the ledger closed it as failed");
    },
  });
  episode.cleanup();
});
