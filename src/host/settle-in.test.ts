import { fixtureAdmission, fixturePrompt } from "../testing/admission.ts";
/**
 * INV-2638: whoever waits on one reply waits on that reply's conversation, not on everybody.
 *
 * The real orchestrator and bus with a scripted model. One turn is held open in the member's main
 * conversation by a gate the test owns, which is "a routine or a background job running somewhere";
 * what is asserted is what reaches the chat, and what is still running at that moment.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { clearPause, writePause } from "../agents/pause.ts";
import { AgentRegistry, conversationIdFor } from "../agents/registry.ts";
import { personMessage } from "../web/person-actions.ts";
import { sendMessage, type SendMessageDeps } from "../web/send-message.ts";
import { Orchestrator } from "./orchestrator.ts";
import { PendingWork } from "./pending-work.ts";
import { reminderTool } from "./reminders.ts";
import { fakeModel } from "./testing/fake-model.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const LONG = "Reconcile the whole quarter.";
const CHAT = "feishu:oc_ops";

function gate<T = void>() {
  let open!: (value: T) => void;
  const passed = new Promise<T>(resolve => { open = resolve; });
  return { open, passed };
}

const says = (text: string) => ({ id: "r", type: "message", role: "assistant", model: "test", content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 4 } }) as unknown as Anthropic.Message;

/** What the model was last told, as text: which turn a scripted reply is for. */
const asked = (params: Anthropic.MessageCreateParams) => JSON.stringify(params.messages.at(-1)?.content ?? "");

/** Resolves with what `event` brings, or fails the test saying what was still holding it. */
async function within<T>(event: Promise<T>, why: string, ms = 5_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([event, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(why)), ms); })]);
  } finally { clearTimeout(timer); }
}

/** A member whose main conversation is mid-turn until `finish()`; `respond` scripts every other turn. */
async function busyElsewhere(respond: (text: string) => Anthropic.Message | Promise<Anthropic.Message>) {
  const root = tempDir("agentbox-settle-in-"), previousHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  const registry = new AgentRegistry(join(root, "agents")), ada = registry.create({ name: "Ada" });
  const started = gate(), release = gate(), sent: string[] = [], delivered = gate();
  const orch = new Orchestrator({
    registry, useBox: false, inbox: null, mcp: null, hooks: null, tasks: null, extensions: null, pendingWork: new PendingWork(join(root, "pending-work.jsonl")),
    deliverToChat: async (_chatKey, text) => { sent.push(text); delivered.open(); return { delivered: true }; },
    client: fakeModel(async ({ params }) => {
      if (!asked(params).includes(LONG)) return respond(asked(params));
      started.open();
      await release.passed;
      return says("Reconciled.");
    }),
  });
  const long = orch.prompt(ada.id, LONG, undefined, fixturePrompt(undefined, { steerable: false, lane: "background", synthetic: true }));
  await within(started.passed, "the long turn never reached the model");
  /** The long turn ends: nothing is in flight in the main conversation after this. */
  const endLong = async () => { release.open(); await long.catch(() => {}); };
  return {
    orch, registry, ada, sent, delivered: delivered.passed, endLong,
    finish: async () => {
      await endLong();
      await orch.settle();
      if (previousHome === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previousHome;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Everybody quiet is still false, so a wait on everybody would not have come back yet. */
const stillBusy = (orch: Orchestrator, agentId: string) => assert.equal(orch.bus.isActive(agentId, "main"), true, "the long turn is still in flight");

test("a routine's report reaches its chat when its own turn ends, while the member's main conversation is still mid-turn", async () => {
  const world = await busyElsewhere(() => says("The March export landed at 08:40."));
  try {
    const { orch, ada } = world;
    // Set an hour ago for half an hour later: due now, and delivered by the routine's report door.
    const set = reminderTool({ agent: ada, conversation: "main", pendingWork: orch.pendingWork }, { action: "set", message: "Say whether the March export landed.", due: "30m", chat: CHAT }, new Date(Date.now() - 3_600_000));
    assert.equal(set.isError, undefined, set.text);
    assert.equal(orch.effects!.deliverDue(), 1);
    await within(world.delivered, "the report was held back by a turn in another conversation");
    assert.deepEqual(world.sent, ["The March export landed at 08:40."]);
    stillBusy(orch, ada.id);
    // The run writes its own record after the door took it; read here so the episode is whole before its files go.
    const slug = `reminder:${/Reminder (pw-\S+) set/.exec(set.text)![1]!}`;
    for (let waited = 0; orch.routineResults.lastFor(slug)?.delivered !== true && waited < 500; waited++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(orch.routineResults.lastFor(slug)?.delivered, true);
  } finally { await world.finish(); }
});

test("a chat question is answered when its own turn ends, while the member's main conversation is still mid-turn", async () => {
  const world = await busyElsewhere(() => says("It is in the ops folder."));
  try {
    const { orch, ada } = world;
    const conversation = conversationIdFor(CHAT), messageId = randomUUID();
    // The channel path's own three steps (web/server.ts `ask`): the turn, the wait, the reply read back by message.
    const answered = (async () => {
      await orch.prompt(ada.id, "Where is the March export?", { userId: "feishu:ou_lin" }, fixturePrompt({ userId: "feishu:ou_lin" }, { conversation, steerable: false, messageId }));
      await orch.settleIn(ada.id, conversation);
      return orch.replyForMessage(ada.id, messageId, conversation);
    })();
    assert.equal(await within(answered, "the answer was held back by a turn in another conversation"), "It is in the ops folder.");
    stillBusy(orch, ada.id);
  } finally { await world.finish(); }
});

test("the wait still covers the same conversation: a turn opened there by what arrived mid-turn finishes first", async () => {
  const first = gate(), firstStarted = gate(), second = gate(), secondStarted = gate();
  const world = await busyElsewhere(async text => {
    if (text.includes("late result")) { secondStarted.open(); await second.passed; return says("The late result changes the answer."); }
    firstStarted.open();
    await first.passed;
    return says("Looking.");
  });
  try {
    const { orch, ada } = world;
    const conversation = conversationIdFor(CHAT), order: string[] = [];
    const asking = orch.prompt(ada.id, "Where is the March export?", { userId: "feishu:ou_lin" }, fixturePrompt({ userId: "feishu:ou_lin" }, { conversation, steerable: false, messageId: randomUUID() }));
    await within(firstStarted.passed, "the question's turn never reached the model");
    // Lands for this conversation while its turn runs and is never steering: it opens a turn of its own after.
    orch.bus.deliverSystem(ada.id, "A late result for this chat.", conversation);
    first.open();
    await within(asking, "the question's turn never ended");
    const waited = orch.settleIn(ada.id, conversation).then(() => { order.push("settled"); });
    await within(secondStarted.passed, "the follow-up turn never started");
    order.push("follow-up running");
    second.open();
    await within(waited, "the conversation never went quiet");
    assert.deepEqual(order, ["follow-up running", "settled"]);
    stillBusy(orch, ada.id);
  } finally { await world.finish(); }
});

test("an installation that never goes quiet does not fail the answer: a paused colleague with a message waiting", async () => {
  const world = await busyElsewhere(() => says("It is in the ops folder."));
  const { orch, registry, ada } = world, lin = registry.create({ name: "Lin" });
  try {
    await world.endLong();
    // Paused with something queued: no turn starts for it and its message stays ready, for as long as the pause lasts.
    writePause(registry.dirFor(lin.id), { by: "test", at: new Date().toISOString(), reason: "held" });
    orch.bus.sendFromUser(lin.id, "An errand from before the pause.", fixtureAdmission({ synthetic: true }));
    await assert.rejects(orch.settle(40), /did not settle/, "a wait on everybody ends as an error here");
    const conversation = conversationIdFor(CHAT), messageId = randomUUID();
    const answered = (async () => {
      await orch.prompt(ada.id, "Where is the March export?", { userId: "feishu:ou_lin" }, fixturePrompt({ userId: "feishu:ou_lin" }, { conversation, steerable: false, messageId }));
      await orch.settleIn(ada.id, conversation);
      return orch.replyForMessage(ada.id, messageId, conversation);
    })();
    assert.equal(await within(answered, "the answer waited on a paused colleague"), "It is in the ops folder.");
    assert.equal(orch.bus.queuedCount(lin.id, "main"), 1, "the colleague's message is still waiting");
  } finally {
    clearPause(registry.dirFor(lin.id));
    await orch.bus.wake(lin.id);
    await world.finish();
  }
});

/** The page's send (`POST /api/prompt`, web/send-message.ts) wired to the orchestrator as web/server.ts wires it, to a chat's conversation. */
function pageSend(orch: Orchestrator, pushed: string[], failed: string[]): SendMessageDeps {
  return {
    has: () => true, modelReady: async () => true, surfaceWork: () => undefined, admitted: () => {}, log: () => {},
    chatKeyFor: () => CHAT, pushToChat: (_chatKey, text, about) => { if (about === "console reply") pushed.push(text); },
    turn: (...args) => orch.submit(...args), transcriptLength: (id, conversation) => orch.registry.readTranscript(id, conversation).length,
    replySince: (id, from, conversation) => orch.replySince(id, from, conversation),
    settleIn: (id, conversation) => orch.settleIn(id, conversation),
    failed: (_agentId, message) => failed.push(message),
  };
}

test("INV-2674: a message from the page reaches its chat with the whole reply, while the member's main conversation is still mid-turn", async () => {
  const first = gate(), firstStarted = gate(), pushedOnce = gate();
  const world = await busyElsewhere(async text => {
    if (text.includes("late result")) return says("The late result changes the answer.");
    firstStarted.open();
    await first.passed;
    return says("Looking.");
  });
  try {
    const { orch, ada } = world, pushed: string[] = [], failed: string[] = [];
    const deps = pageSend(orch, pushed, failed), conversation = conversationIdFor(CHAT);
    const push = deps.pushToChat;
    deps.pushToChat = (...args) => { push(...args); if (args[2] === "console reply") pushedOnce.open(); };
    const sent = await sendMessage(deps, { agentId: ada.id, conversation, messageId: randomUUID(), text: "Where is the March export?", userId: "web:chris" });
    assert.equal("admitted" in sent, true);
    await within(firstStarted.passed, "the page's turn never reached the model");
    // Lands for this conversation while its turn runs: what it opens there is part of what the chat is owed.
    orch.bus.deliverSystem(ada.id, "A late result for this chat.", conversation);
    first.open();
    await within(pushedOnce.passed, "the reply to the chat was held back by a turn in another conversation");
    assert.equal(pushed.length, 1);
    assert.match(pushed[0]!, /Looking\./);
    assert.match(pushed[0]!, /late result changes the answer/);
    assert.deepEqual(failed, []);
    stillBusy(orch, ada.id);
  } finally { await world.finish(); }
});

test("INV-2674: an answer sent from a phone settles when its own turn ends, while the member's main conversation is still mid-turn", async () => {
  const world = await busyElsewhere(() => says("Europe it is."));
  try {
    const { orch, ada } = world;
    let admitted = false;
    await within(personMessage(orch)(ada.id, "Europe", "chris", conversationIdFor(CHAT), () => { admitted = true; }), "the phone's answer waited on a turn in another conversation");
    assert.equal(admitted, true);
    assert.equal(orch.replySince(ada.id, 0, conversationIdFor(CHAT)), "Europe it is.");
    stillBusy(orch, ada.id);
  } finally { await world.finish(); }
});
