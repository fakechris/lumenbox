/**
 * A colleague's turn that is cut short tells whoever asked (INV-3483).
 *
 * A turn that failed told its senders; a turn that was interrupted — which is not tried again either — told nobody. The
 * request that had asked went on waiting for an answer that could not come. With its card counted done while the colleague
 * was still at it (the host stops what runs under a done card), that was a conversation held for good behind a card with no Stop.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { runEpisode } from "./scenario.ts";
import { TaskStore } from "./tasks.ts";
import { holdsConversation } from "./task-attention.ts";
import { fixtureAdmission } from "../testing/admission.ts";

for (const ending of ["card counted done", "stopped by a person", "answers"] as const) {
  test(`Ada asks Bo and waits; Bo's turn: ${ending}`, async () => {
    const tasks = new TaskStore(null);
    let adaCalls = 0, release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const toAda: string[] = [];
    const episode = await runEpisode({
      team: [{ name: "Ada" }, { name: "Bo" }], says: [], tasks,
      script: async ({ agent, messages }) => {
        if (agent === "Bo") { await gate; return { say: "BO_RESULT: the quotes are in" }; }
        if (adaCalls++ === 0) return { call: "SendToAgent", input: { target_id: "Bo", message: "Collect the quotes" } };
        toAda.push(JSON.stringify(messages.at(-1)?.content));
        return { say: "Noted." };
      },
      drive: async ({ bus, frontId, registry }) => {
        const focus = bus.workAttention!, bo = registry.resolve("Bo").id;
        bus.sendFromUser(frontId, "Collect the quotes with Bo", fixtureAdmission({ conversation: "main", messageId: "first" }));
        await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
        const first = focus.get(frontId, "main")!, card = tasks.list().find(task => task.sourceMessageId === "first")!;
        assert.deepEqual([first.status, first.wait, first.awaiting], ["waiting", "dependency", [bo]]);
        if (ending === "card counted done") {
          tasks.update(card.id, { status: "done" }, card.requester!);
          assert.deepEqual([tasks.get(card.id)?.status, focus.byId(first.id)?.status], ["done", "waiting"], "still owed Bo's answer");
        }
        if (ending === "stopped by a person") bus.interruptAgents([bo], "stop", "person");
        release();
        await bus.idle();
        const after = focus.byId(first.id)!;
        assert.deepEqual(after.awaiting, [], "the request is no longer owed an answer, whichever way Bo's turn ended");
        const told = toAda.filter(text => text.includes("was then stopped before it finished"));
        if (ending === "answers") {
          assert.equal(told.length, 0, "a turn that answered says so itself");
          assert.ok(toAda.some(text => text.includes("BO_RESULT")));
          return;
        }
        assert.equal(told.length, 1, "Ada is told once that Bo's turn was cut short");
        assert.ok(!toAda.some(text => text.includes("BO_RESULT")));
        if (ending === "card counted done") {
          assert.equal(after.status, "answered", "nothing owed and its card done: the request is over");
          assert.equal(holdsConversation(tasks.get(card.id)!), false, "and nothing is held behind the done card");
        } else {
          assert.equal(after.status, "answered", "Ada had a turn with the note, and her request ended the way her own reply ends it");
        }
      },
    });
    episode.cleanup();
  });
}
