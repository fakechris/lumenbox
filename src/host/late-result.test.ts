/**
 * A colleague's result reaches the request that asked for it after the person has moved on to another (INV-3482).
 *
 * The whole path, on the real stack with a scripted model: Ada asks Bo, the person starts another request with Ada while
 * Bo is still working, Bo goes on with what it was asked and answers. Before, moving the focus ended Bo's turn at its
 * next step, its answer was refused, and Ada's first request waited for it for good.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { runEpisode } from "./scenario.ts";
import { TaskStore } from "./tasks.ts";
import { owedWorldOf, reconsider, WaitingSweep } from "./work-owed.ts";
import { WorkAttention } from "../agents/work-attention.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

useTempDirCleanup();
import { fixtureAdmission } from "../testing/admission.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";

for (const cardDone of [false, true]) {
  test(`asked a colleague, set aside for a newer request, the colleague answers (${cardDone ? "its card already counted done" : "its card still open"})`, async () => {
    const tasks = new TaskStore(null);
    let adaCalls = 0, boRounds = 0, release!: () => void, resumedPrompt = "", boTool = "";
    const gate = new Promise<void>(resolve => { release = resolve; });
    const opened: { agent: string; messages: readonly InboundMessage[] }[] = [];
    const episode = await runEpisode({
      team: [{ name: "Ada" }, { name: "Bo" }], says: [], tasks,
      turnOpening: async (agent, messages) => { opened.push({ agent, messages }); },
      script: async ({ agent, messages }) => {
        const last = JSON.stringify(messages.at(-1)?.content);
        if (agent === "Bo") {
          // Bo is still at it when the focus moves, and then uses a tool: what it was asked to do is still its to do.
          if (boRounds++ === 0) { await gate; return { call: "SetTodos", input: { todos: [{ text: "Collect the quotes", status: "done" }] } }; }
          boTool = last;
          return { say: "BO_RESULT: the quotes are in" };
        }
        if (last.includes("Take the quotes up again")) resumedPrompt = JSON.stringify(messages);
        if (adaCalls++ === 0) return { call: "SendToAgent", input: { target_id: "Bo", message: "Collect the quotes" } };
        return { say: "Noted." };
      },
      drive: async ({ bus, frontId, registry }) => {
        const focus = bus.workAttention!, bo = registry.resolve("Bo").id;
        bus.sendFromUser(frontId, "Collect the quotes with Bo", fixtureAdmission({ conversation: "main", messageId: "first" }));
        await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
        const first = focus.get(frontId, "main")!;
        assert.deepEqual([first.status, first.wait, first.awaiting], ["waiting", "dependency", [bo]]);
        const card = tasks.list().find(task => task.sourceMessageId === "first")!;

        bus.sendFromUser(frontId, "Something else entirely", fixtureAdmission({ conversation: "main", messageId: "second", workRelation: "new" }));
        await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
        const second = focus.get(frontId, "main")!;
        assert.notEqual(second.id, first.id);
        assert.deepEqual([focus.byId(first.id)?.status, focus.byId(first.id)?.wait, focus.byId(first.id)?.awaiting], ["waiting", "focus", [bo]], "set aside, and still owed Bo's answer");
        if (cardDone) {
          tasks.update(card.id, { status: "done" }, card.requester!);
          assert.equal(tasks.get(card.id)?.status, "done");
          assert.equal(focus.byId(first.id)?.status, "waiting", "a done card's request still waits for what it is owed");
        }
        // A note of the host's for the request set aside is kept under it too, not dropped as if the request were over.
        assert.equal(bus.deliverSystem(frontId, "HOST_NOTE: a check finished", "main", first).how, "queued");

        release();
        await bus.idle();
        const after = focus.byId(first.id)!;
        assert.deepEqual(after.awaiting, [], "Bo's answer came back and the request is no longer owed it");
        // With its card still open Bo goes on and answers. Under a card counted done the host stops what still runs for it (as it
        // always has), and Ada is told that instead: either way the word is kept with the request, and the debt is cleared.
        if (!cardDone) assert.match(boTool, /Collect the quotes/, "Bo's own step after the focus moved was carried out, not refused");
        const word = cardDone ? "was then stopped before it finished" : "BO_RESULT: the quotes are in";
        const kept = opened.filter(turn => turn.agent === frontId).flatMap(turn => turn.messages).filter(message => message.noticeOf === first.id);
        assert.deepEqual(kept.map(message => [message.fromId, message.text.startsWith("HOST_NOTE") || (message.text.startsWith("From Bo, for a request of yours that was set aside") && message.text.includes(word)), message.work, message.toolScope]),
          [["system", true, undefined, []], ["system", true, undefined, []]], "both are kept as notices of the first request, saying whose they are, with nothing to act with");
        assert.deepEqual([focus.get(frontId, "main")?.id, focus.byId(second.id)?.awaiting, focus.byId(second.id)?.messages], [second.id, [], second.messages], "the newer request is as it was");
        // Returned once: saying it again would be kept and read, and settles nothing.
        assert.deepEqual(focus.returning(first, bo, frontId)?.settles.delegations, []);

        const world = { attention: focus, active: (agent: string, conversation: string) => bus.isActive(agent, conversation), tasks, wake: () => {}, log: () => {}, ...owedWorldOf({ bus }) };
        if (cardDone) {
          assert.equal(reconsider(world, first.id), "ended", "nothing owed and its card done: the request ends, found by its id");
          assert.equal(focus.byId(first.id)?.status, "answered");
          assert.equal(bus.deliverSystem(frontId, "HOST_NOTE: too late", "main", first).how, "superseded", "a request that is over takes nothing more");
          return;
        }
        assert.equal(reconsider(world, first.id), "not-waiting");
        assert.deepEqual([after.status, after.wait], ["waiting", "focus"], "its card is open: the result waits for Ada, and is not the work being done");
        assert.ok(focus.resumePlan(first), "taken up again once the newer request is over");
        bus.deliverSystem(frontId, "Take the quotes up again", "main", focus.get(frontId, "main")!);
        await bus.idle();
        assert.equal(resumedPrompt.split("BO_RESULT: the quotes are in").length, 2, "and there Ada reads Bo's answer, once");
      },
    });
    episode.cleanup();
  });
}

test("the same colleague is asked by the newer request too, and then answers the earlier one", async () => {
  const tasks = new TaskStore(null);
  let adaCalls = 0, boRounds = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const opened: { agent: string; messages: readonly InboundMessage[] }[] = [];
  const episode = await runEpisode({
    team: [{ name: "Ada" }, { name: "Bo" }], says: [], tasks,
    turnOpening: async (agent, messages) => { opened.push({ agent, messages }); },
    script: async ({ agent, messages }) => {
      const last = JSON.stringify(messages.at(-1)?.content);
      if (agent === "Bo") { if (boRounds++ === 0) await gate; return { say: last.includes("new quotes") ? "BO_SECOND: the new quotes are in" : "BO_RESULT: the quotes are in" }; }
      if (last.includes("Something else entirely")) return { call: "SendToAgent", input: { target_id: "Bo", message: "Collect the new quotes" } };
      if (adaCalls++ === 0) return { call: "SendToAgent", input: { target_id: "Bo", message: "Collect the quotes" } };
      return { say: "Noted." };
    },
    drive: async ({ bus, frontId, registry }) => {
      const focus = bus.workAttention!, bo = registry.resolve("Bo").id;
      bus.sendFromUser(frontId, "Collect the quotes with Bo", fixtureAdmission({ conversation: "main", messageId: "first" }));
      await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
      const first = focus.get(frontId, "main")!;
      bus.sendFromUser(frontId, "Something else entirely", fixtureAdmission({ conversation: "main", messageId: "second", workRelation: "new" }));
      await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
      const second = focus.get(frontId, "main")!;
      assert.notEqual(second.id, first.id);
      assert.deepEqual([focus.byId(first.id)?.awaiting, second.awaiting], [[bo], [bo]], "both requests are owed an answer by Bo");
      release();
      await bus.idle();
      assert.deepEqual(focus.byId(first.id)?.awaiting, [], "Bo's answer to the earlier request came back: giving a result back is not a new wait on Ada");
      const kept = opened.filter(turn => turn.agent === frontId).flatMap(turn => turn.messages).filter(message => message.noticeOf === first.id);
      assert.deepEqual(kept.map(message => [message.settles?.request, /^From Bo,/.test(message.text) && message.text.includes("BO_RESULT: the quotes are in")]), [[first.id, true]], "kept under the earlier request, from Bo");
      assert.deepEqual(focus.byId(second.id)?.awaiting, [], "and its answer to the newer request reached that one in the ordinary way");
    },
  });
  episode.cleanup();
});

test("resume the original request before its colleague finishes", async () => {
    const tasks = new TaskStore(null);
    let adaCalls = 0, boRounds = 0, release!: () => void, resumedPrompt = "", boTool = "";
    const gate = new Promise<void>(resolve => { release = resolve; });
    const opened: { agent: string; messages: readonly InboundMessage[] }[] = [];
    const episode = await runEpisode({
      team: [{ name: "Ada" }, { name: "Bo" }], says: [], tasks,
      turnOpening: async (agent, messages) => { opened.push({ agent, messages }); },
      script: async ({ agent, messages }) => {
        const last = JSON.stringify(messages.at(-1)?.content);
        if (agent === "Bo") {
          // Bo is still at it when the focus moves, and then uses a tool: what it was asked to do is still its to do.
          if (boRounds++ === 0) { await gate; return { call: "SetTodos", input: { todos: [{ text: "Collect the quotes", status: "done" }] } }; }
          boTool = last;
          return { say: "BO_RESULT: the quotes are in" };
        }
        if (last.includes("Take the quotes up again")) resumedPrompt = JSON.stringify(messages);
        if (adaCalls++ === 0) return { call: "SendToAgent", input: { target_id: "Bo", message: "Collect the quotes" } };
        return { say: "Noted." };
      },
      drive: async ({ bus, frontId, registry }) => {
        const focus = bus.workAttention!, bo = registry.resolve("Bo").id;
        bus.sendFromUser(frontId, "Collect the quotes with Bo", fixtureAdmission({ conversation: "main", messageId: "first" }));
        await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
        const first = focus.get(frontId, "main")!;
        assert.deepEqual([first.status, first.wait, first.awaiting], ["waiting", "dependency", [bo]]);
        const card = tasks.list().find(task => task.sourceMessageId === "first")!;

        bus.sendFromUser(frontId, "Something else entirely", fixtureAdmission({ conversation: "main", messageId: "second", workRelation: "new" }));
        await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
        const second = focus.get(frontId, "main")!;
        assert.notEqual(second.id, first.id);
        assert.deepEqual([focus.byId(first.id)?.status, focus.byId(first.id)?.wait, focus.byId(first.id)?.awaiting], ["waiting", "focus", [bo]], "set aside, and still owed Bo's answer");

        assert.ok(focus.resumePlan(first));
        release();
        await bus.idle();
        assert.deepEqual(focus.byId(first.id)?.awaiting, [], "resuming must not strand Bo");
        assert.match(boTool, /Collect the quotes/);
        assert.ok(opened.some(turn => turn.agent === frontId && turn.messages.some(m => m.text.includes("BO_RESULT"))));
      },
    });
    episode.cleanup();
});
test("distinct delegations with identical answers both settle",async()=>{
  let calls=0,release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve});
  const episode=await runEpisode({
    team:[{name:"Ada"},{name:"Bo"}],says:[],tasks:new TaskStore(null),
    script:async({agent})=>{
      if(agent==="Bo"){await gate;return {say:"All checks passed."};}
      if(calls++<2)return {call:"SendToAgent",input:{target_id:"Bo",message:"Check item "+calls}};
      return {say:"Noted."};
    },
    drive:async({bus,frontId})=>{
      bus.sendFromUser(frontId,"Check both items",fixtureAdmission({conversation:"main",messageId:"first"}));
      await bus.runExclusive(frontId,{userDriven:true,conversation:"main"});
      const focus=bus.workAttention!,first=focus.get(frontId,"main")!;
      release();
      await bus.idle();
      const after=focus.byId(first.id)!;
      assert.equal(after.delegations?.length,2);
      assert.deepEqual(after.awaiting,[]);
    },
  });episode.cleanup();
});

test("upgrade: a request that waited on a bare name does not stay waiting — the sweep hands it back to its owner", () => {
  const path = join(tempDir("agentbox-late-upgrade-"), "work.json");
  writeFileSync(path, JSON.stringify({ schema: 1, cancellations: [], records: [{ id: "m1", owner: "ada", conversation: "main", generation: 1, epoch: 0, isolated: true, status: "waiting", wait: "dependency", messages: ["m1"], peers: ["bo"], awaiting: ["bo"] }] }));
  const attention = new WorkAttention(path), woken: string[] = [];
  const sweep = new WaitingSweep({ attention, active: () => false, wake: agent => { woken.push(agent); }, log: () => {}, approvals: () => [], queued: () => 0, ledger: () => [] }, 0);
  sweep.pass(new Date(0)); sweep.pass(new Date(1));
  const after = attention.byId("m1")!;
  assert.deepEqual([after.awaiting, after.wait === "dependency", woken], [[], false, ["ada"]], "nothing holds it, and its owner is given it to decide what is still to do");
  assert.equal(after.delegations?.[0]?.settled?.why, "interrupted", "the delegation is on record as cut short, not as answered");
});
