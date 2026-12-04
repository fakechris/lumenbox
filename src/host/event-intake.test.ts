/**
 * The one intake for events (INV-2643): what an urgent event may cut off and what it never does, what is done about
 * an event that could not be taken, and what the ledger keeps. The three ways an event is handled are shown on the
 * real stack in event-intake-scenario.test.ts; these are the rules that episode does not reach.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AgentBus } from "../agents/bus.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { EventIntake, type EventIntakeDeps, type ForkSeen, urgencyOf } from "./event-intake.ts";
import { forkTag } from "./pending-work.ts";
import { routineConversation } from "./routine-session.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

interface World {
  active: Set<string>;
  personTurns: string[];
  forks: ForkSeen[];
  parked: Set<string>;
  transcripts: Map<string, unknown[]>;
  replies: Map<string, string>;
  supersedes: { select: (conversation: string) => boolean; until: Promise<unknown> }[];
  chat: { chat: string; text: string; how: { owed?: true; urgent?: true; about: string } }[];
  people: { agentId: string; text: string }[];
  listed: string[];
  toldItself?: true;
}

function intakeOver(path?: string, world: World = { active: new Set(), personTurns: [], forks: [], parked: new Set(), transcripts: new Map(), replies: new Map(), supersedes: [], chat: [], people: [], listed: [] }) {
  const deps: EventIntakeDeps = {
    ...(path !== undefined ? { path } : {}),
    bus: {
      supersede: (_agentId, select, until) => { world.supersedes.push({ select, until }); return [...world.active].filter(select); },
      isActive: (_agentId, conversation) => world.active.has(conversation),
      personTurnsOf: () => world.personTurns,
    },
    forks: () => world.forks,
    settleIn: async () => {},
    readTranscript: (_agentId, conversation) => world.transcripts.get(conversation) ?? [],
    replyFor: (_agentId, messageId) => world.replies.get(messageId) ?? "",
    parked: (_agentId, conversation) => world.parked.has(conversation),
    toldIn: () => world.toldItself === true,
    toChat: async (chat, text, how) => { world.chat.push({ chat, text, how }); return { delivered: true }; },
    toPeople: async (agentId, text) => { world.people.push({ agentId, text: text("en") }); return { delivered: true }; },
    needsPerson: (_event, text) => { world.listed.push(text); },
    localeOf: () => "en",
    nameOf: () => "Nova",
  };
  return { intake: new EventIntake(deps), world };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test("an urgency is one of two words, however it was typed, and anything else is not one", () => {
  assert.deepEqual(["urgent", " Urgent ", "normal", "NORMAL"].map(urgencyOf), ["urgent", "urgent", "normal", "normal"]);
  assert.deepEqual(["high", "", "true", undefined, 1].map(urgencyOf), [undefined, undefined, undefined, undefined, undefined]);
});

test("what an urgent event may cut off: a routine's run and a fork whose parent turn is over — never its own conversation, a chat or main, a fork still joined to a running turn, or anything waiting on a person", () => {
  const { intake, world } = intakeOver();
  const event = { agentId: "nova", conversation: routineConversation("disk-alert") };
  world.forks = [
    { id: "pw-1", agentId: "nova", parent: "feishu-oc_ops", child: "fork/feishu-oc_ops-1", status: "running" },
    { id: "pw-2", agentId: "nova", parent: "main", child: "fork/main-2", status: "running" },
  ];
  world.active = new Set(["main"]); // the turn that started pw-2 is still running: pw-2 is part of it
  assert.equal(intake.mayCutOff(event, routineConversation("queue-check")), true, "another routine's run");
  assert.equal(intake.mayCutOff(event, "fork/feishu-oc_ops-1"), true, "work the agent took to the background");
  assert.equal(intake.mayCutOff(event, "fork/main-2"), false, "a fork a running turn is waiting on is that turn's");
  assert.equal(intake.mayCutOff(event, "fork/unknown-3"), false, "a fork nothing is known about is left alone");
  assert.equal(intake.mayCutOff(event, routineConversation("disk-alert")), false, "its own conversation");
  assert.equal(intake.mayCutOff(event, "main"), false);
  assert.equal(intake.mayCutOff(event, "feishu-oc_ops"), false, "a chat's conversation");
  world.parked.add(routineConversation("queue-check"));
  assert.equal(intake.mayCutOff(event, routineConversation("queue-check")), false, "a routine's run that is waiting on a person's approval or answer");
});

test("the bus stops only what was selected, and never a turn a person opened whatever was selected; what it stopped stays cut off until the urgent work is over", async () => {
  const root = tempDir("agentbox-supersede-");
  try {
    const registry = new AgentRegistry(root), nova = registry.create({ name: "Nova" });
    const aborted: string[] = [], started = new Set<string>();
    const bus = new AgentBus(registry, async (_agent, _inbound, signal, conversation) => {
      started.add(conversation);
      for (let i = 0; i < 200 && !signal.aborted; i++) await new Promise(resolve => setTimeout(resolve, 5));
      if (signal.aborted) aborted.push(conversation);
    });
    const routine = routineConversation("queue-check"), other = routineConversation("left-alone");
    bus.sendFromUser(nova.id, "a person's question", { conversation: "feishu-oc_ops" });
    bus.sendFromUser(nova.id, "[scheduled] check the queue", { conversation: routine, synthetic: true, lane: "background", steerable: false });
    bus.sendFromUser(nova.id, "[scheduled] another", { conversation: other, synthetic: true, lane: "background", steerable: false });
    const turns = [bus.runExclusive(nova.id, { userDriven: true, conversation: "feishu-oc_ops" }), bus.runExclusive(nova.id, { conversation: routine }), bus.runExclusive(nova.id, { conversation: other })];
    while (started.size < 3) await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(bus.personTurnsOf(nova.id), ["feishu-oc_ops"]);

    let over = (): void => {};
    const stopped = bus.supersede(nova.id, conversation => conversation !== other, new Promise<void>(resolve => { over = resolve; }));
    assert.deepEqual(stopped, [routine], "the person's turn was selected too, and is not stopped; the one not selected is not either");
    await turns[1];
    assert.deepEqual(aborted, [routine]);
    assert.ok(bus.cutOffUntil(nova.id, routine) !== undefined, "cut off while the urgent work goes on");
    assert.equal(bus.cutOffUntil(nova.id, "feishu-oc_ops"), undefined);
    over();
    await tick();
    assert.equal(bus.cutOffUntil(nova.id, routine), undefined, "and free once it is over");
    bus.interruptAgents([nova.id], "test over");
    await Promise.allSettled(turns);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("an urgent event the agent could not take cuts nothing off, and the person is told it needs them; one that is not urgent is only written down", async () => {
  const { intake, world } = intakeOver();
  world.active = new Set([routineConversation("queue-check")]);
  const routine = { slug: "disk-alert", name: "Disk alert" }, conversation = routineConversation("disk-alert");
  const refused = intake.take({ source: "webhook", agentId: "nova", subject: "db-1 disk at 97%", conversation, routine, urgency: "urgent", refused: "Nova is paused; resume them, then run this again" });
  await tick();
  assert.deepEqual(world.supersedes, [], "no work started, so nothing makes way");
  assert.deepEqual(world.people.map(row => row.text), ["Urgent: Disk alert — db-1 disk at 97%. Nova cannot take it now: Nova is paused; resume them, then run this again. This needs you."]);
  assert.equal(world.listed.length, 1, "and it is under Needs you");
  assert.deepEqual(intake.get(refused.id)!.steps.map(step => step.how), ["raised", "refused"]);
  assert.equal(intake.get(refused.id)!.open, false);

  const ordinary = intake.take({ source: "listener", agentId: "nova", subject: "deploy failed", conversation, routine, replyTo: "feishu:oc_ops", refused: "busy" });
  await tick();
  assert.deepEqual(intake.get(ordinary.id)!.steps.map(step => step.how), ["refused"]);
  assert.equal(world.people.length + world.chat.length, 1, "nobody is told anything more");
});

test("an urgent event that starts work is said to its chat before that work ends, and background work makes way until it does", async () => {
  const { intake, world } = intakeOver();
  world.active = new Set([routineConversation("queue-check"), "feishu-oc_finance"]);
  let finish = (): void => {};
  const work = new Promise<void>(resolve => { finish = resolve; });
  const event = intake.take({ source: "webhook", agentId: "nova", subject: "db-1 disk at 97%", conversation: routineConversation("disk-alert"), routine: { slug: "disk-alert", name: "Disk alert" }, replyTo: "feishu:oc_ops", urgency: "urgent" }, work);
  await tick();
  assert.deepEqual([...world.active].filter(world.supersedes[0]!.select), [routineConversation("queue-check")], "the routine's run, and not the chat's conversation");
  assert.deepEqual(world.chat.map(row => [row.chat, row.how.urgent, row.how.owed]), [["feishu:oc_ops", true, undefined]]);
  assert.deepEqual(intake.get(event.id)!.steps.map(step => step.how), ["raised"], "still open: the work has not ended");
  finish();
  await tick();
  assert.deepEqual(intake.get(event.id)!.steps.map(step => step.how), ["raised", "answered"]);
});

test("a turn that joined its forks is answered, not taken to the background; one that left a fork at work and said nothing is given the host's acknowledgement", async () => {
  const { intake, world } = intakeOver();
  const fork = (id: string, status: string): ForkSeen => ({ id, agentId: "nova", parent: "feishu-oc_ops", child: `fork/${id}`, status });
  const input = { agentId: "nova", conversation: "feishu-oc_ops", replyTo: "feishu:oc_ops" };

  const joined = await intake.answer({ ...input, subject: "compare the two quotes", messageId: "m1" }, async () => {
    world.forks = [fork("pw-1", "done")];
    intake.forkEvent({ event: "fork.spawned", id: "pw-1" }, world.forks[0]!);
    return "Quote B is cheaper.";
  });
  assert.equal(joined, "Quote B is cheaper.");
  assert.deepEqual(intake.list()[0]!.steps.map(step => step.how), ["answered"], "its findings were in the reply");

  const silent = await intake.answer({ ...input, subject: "compile the Q3 numbers", messageId: "m2" }, async () => {
    world.forks = [fork("pw-1", "done"), fork("pw-2", "running")];
    intake.forkEvent({ event: "fork.spawned", id: "pw-2" }, world.forks[1]!);
    return "";
  });
  assert.equal(silent, "Got it. Nova is working on this in the background, and the result will come back here.");
  assert.deepEqual(intake.list()[1]!.steps.map(step => [step.how, step.forks]), [["accepted", ["pw-2"]]]);

  // The fork lands: what the agent says of its findings is the result; saying nothing, the fork's own findings are.
  world.forks = [fork("pw-1", "done"), fork("pw-2", "done")];
  world.transcripts.set("feishu-oc_ops", [{ role: "user", text: `${forkTag("pw-2")} A fork you started has finished`, causedBy: ["wake-1"] }]);
  world.transcripts.set("fork/pw-2", [{ role: "assistant", text: 'Q3 revenue was 1.2M.\nHANDOFF: {"status":"done","reason":"compiled"}' }]);
  intake.forkEvent({ event: "fork.merged", id: "pw-2" }, world.forks[1]!);
  await tick(); await tick();
  assert.deepEqual(world.chat.map(row => [row.chat, row.text, row.how.owed]), [["feishu:oc_ops", "Q3 revenue was 1.2M.", true]]);
  assert.equal(intake.list()[1]!.open, false);
});

test("a result the agent carried to the chat by its own hand is not said a second time by the host", async () => {
  const { intake, world } = intakeOver();
  const fork: ForkSeen = { id: "pw-4", agentId: "nova", parent: "feishu-oc_ops", child: "fork/pw-4", status: "running" };
  await intake.answer({ agentId: "nova", conversation: "feishu-oc_ops", replyTo: "feishu:oc_ops", subject: "audit the invoices", messageId: "m1" }, async () => {
    world.forks = [fork];
    intake.forkEvent({ event: "fork.spawned", id: "pw-4" }, fork);
    return "On it.";
  });
  world.forks = [{ ...fork, status: "done" }];
  world.transcripts.set("feishu-oc_ops", [{ role: "user", text: `${forkTag("pw-4")} A fork you started has finished`, causedBy: ["wake-4"] }]);
  world.replies.set("wake-4", "Told them.");
  world.toldItself = true;
  intake.forkEvent({ event: "fork.merged", id: "pw-4" }, world.forks[0]!);
  await tick(); await tick();
  assert.deepEqual(world.chat, [], "the group has it once, from the agent");
  assert.deepEqual(intake.list()[0]!.steps.map(step => [step.how, step.detail]).slice(1, 2), [["delivered", "the agent told the chat itself"]]);
  assert.equal(intake.list()[0]!.open, false);
});

test("the ledger is what a new process reads: an event, where its answer goes and what is still owed for it", async () => {
  const dir = tempDir("agentbox-events-");
  try {
    const path = join(dir, "events.jsonl"), first = intakeOver(path);
    await first.intake.answer({ agentId: "nova", subject: "compile the Q3 numbers", conversation: "feishu-oc_ops/topic-9", replyTo: "feishu:oc_ops/topic-9", messageId: "m1" }, async () => {
      first.world.forks = [{ id: "pw-7", agentId: "nova", parent: "feishu-oc_ops/topic-9", child: "fork/pw-7", status: "running" }];
      first.intake.forkEvent({ event: "fork.spawned", id: "pw-7" }, first.world.forks[0]!);
      return "On it.";
    });
    const second = intakeOver(path);
    const kept = second.intake.list()[0]!;
    assert.deepEqual([kept.replyTo, kept.open, kept.forks, kept.steps.map(step => step.how)], ["feishu:oc_ops/topic-9", true, { "pw-7": "pending" }, ["accepted"]], "the thread it was asked in, not just the room");
    assert.equal(second.intake.chatOf("nova", "feishu-oc_ops/topic-9"), "feishu:oc_ops/topic-9");

    // The fork did not survive the restart: the asker is told by the host, in the thread, and the event is closed.
    second.world.forks = [{ id: "pw-7", agentId: "nova", parent: "feishu-oc_ops/topic-9", child: "fork/pw-7", status: "dropped" }];
    await second.intake.recover();
    assert.deepEqual(second.world.chat.map(row => [row.chat, row.how.owed]), [["feishu:oc_ops/topic-9", true]]);
    assert.match(second.world.chat[0]!.text, /The background work on this \("compile the Q3 numbers"\) was cut off when the host restarted/);
    assert.deepEqual(intakeOver(path).intake.list()[0]!.steps.map(step => step.how), ["accepted", "lost", "lost"]);
    const third = intakeOver(path);
    await third.intake.recover();
    assert.deepEqual(third.world.chat, [], "a third start says nothing again");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
