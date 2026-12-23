/**
 * A fork's report reaches the request that started it, whatever became of the focus meanwhile (INV-3505, docs/134).
 *
 * The whole path, on the real stack with a scripted model: Ada starts a fork in the background, the person starts another
 * request, and the first is then set aside, or taken up again, or stopped, before the fork reports. Whose the report is does
 * not depend on the request's generation; what may run because of it depends on the request as it is now.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { runEpisode, type Script } from "./scenario.ts";
import { PendingWork } from "./pending-work.ts";
import { ForkEvents } from "./fork-events.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { fixtureAdmission } from "../testing/admission.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";

useTempDirCleanup();

async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(done(), what);
}

for (const then of ["taken up again", "set aside", "stopped", "untouched"] as const) {
  test(`a fork reports after its request was ${then}`, { timeout: 60_000 }, async () => {
    const dir = tempDir("agentbox-fork-return-");
    const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
    pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
    let open!: () => void, forkAtWork = false, forked = false, forkRounds = 0, ranInBox = "";
    const held = new Promise<void>(resolve => { open = resolve; });
    const opened: InboundMessage[][] = [];
    const script: Script = async ({ system, messages }) => {
      if (/You are a fork/.test(system)) {
        // Still at it when the focus moves, and then it runs a command in the box: what it was started for is still its to do.
        if (forkRounds++ === 0) { forkAtWork = true; await held; return { call: "bash", input: { command: "date" } }; }
        ranInBox = JSON.stringify(messages.at(-1)?.content);
        return { say: 'FORK_RESULT: revenue was 1.2M.\nHANDOFF: {"status":"done","reason":"compiled"}' };
      }
      if (!forked && JSON.stringify(messages).includes("Compile the numbers")) { forked = true; return { call: "Fork", input: { briefs: ["compile the numbers from the ledger"], background: true } }; }
      return { say: "Noted." };
    };
    const episode = await runEpisode({
      team: [{ name: "Ada" }], says: [], script, pendingWork,
      turnOpening: async (_agent, messages) => { opened.push([...messages]); },
      drive: async ({ bus, frontId }) => {
        const focus = bus.workAttention!;
        bus.sendFromUser(frontId, "Compile the numbers", fixtureAdmission({ conversation: "main", messageId: "first" }));
        await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
        await until(() => forkAtWork, "the fork is at work");
        const first = focus.get(frontId, "main")!, fork = pendingWork.open().find(row => row.kind === "fork")!;
        assert.ok(fork, "the fork is on the ledger");

        if (then !== "untouched") {
          bus.sendFromUser(frontId, "Something else entirely", fixtureAdmission({ conversation: "main", messageId: "second", workRelation: "new" }));
          await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
          assert.notEqual(focus.get(frontId, "main")!.id, first.id, "the conversation is on another request");
        }
        if (then === "taken up again") {
          assert.ok(focus.resumePlan(first));
          assert.ok(focus.byId(first.id)!.generation > first.generation, "the same request, at a later generation");
        }
        if (then === "stopped") focus.cancel(focus.byId(first.id)! && { ...first, generation: focus.byId(first.id)!.generation }, "user", "the person stopped it");

        const before = opened.length;
        open();
        await until(() => !pendingWork.open().some(row => row.id === fork.id), "the fork's record is closed");
        await bus.idle();
        const reports = opened.slice(before).flat().filter(message => message.forkReceipt === fork.id);
        const now = focus.byId(first.id)!;
        if (then === "stopped") assert.doesNotMatch(ranInBox, /2025|2026/, "a stopped request's fork runs nothing more");
        else assert.doesNotMatch(ranInBox, /cancelled or superseded/, "the fork's command ran");
        if (then === "taken up again" || then === "untouched") {
          assert.equal(reports.length, 1, "the report opens one turn");
          assert.match(reports[0]!.text, /FORK_RESULT/);
          assert.deepEqual([reports[0]!.work?.id, reports[0]!.work?.generation], [first.id, now.generation], "under the request as it is now");
          assert.equal(reports[0]!.toolScope, undefined, "a turn of the request's, with what the request may do");
        } else if (then === "set aside") {
          assert.equal(reports.length, 1, "kept under the request, read as a notice");
          assert.match(reports[0]!.text, /FORK_RESULT/, "the fork went on with what it was started for");
          assert.deepEqual([reports[0]!.noticeOf, reports[0]!.work, reports[0]!.toolScope], [first.id, undefined, []], "nothing to act with");
        } else {
          assert.equal(reports.length, 0, "a stopped request starts nothing, whatever comes back");
        }
      },
    });
    episode.cleanup();
  });
}
