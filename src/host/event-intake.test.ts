import { fixtureAdmission } from "../testing/admission.ts";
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
import { type IntakeHost, wireEventIntake } from "../web/event-intake-wiring.ts";
import { EventIntake, type EventIntakeDeps, type ForkSeen, SUPERSEDED, urgencyOf } from "./event-intake.ts";
import { ExceptionLedger } from "./exceptions.ts";
import { PUSHES_PER_DAY, PushBudget } from "./push-budget.ts";
import { NOT_STARTED, type RoutineReason } from "./routine-runs.ts";
import { routineConversation } from "./routine-session.ts";
import { Scheduler } from "./schedule.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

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
    canYield: (c, id) => c === routineConversation("queue-check") && id === "queue",
    bus: {
      supersede: (_agentId, choose, until) => {
        const select = (c: string) => choose(c, c === routineConversation("queue-check") ? "queue" : undefined, "host:fork");
        world.supersedes.push({ select, until }); return [...world.active].filter(select);
      },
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
  return { intake: new EventIntake(deps), world, deps };
}

const tick = () => new Promise(resolve => setImmediate(resolve));
/** What a run that started is told of the events before it: read, then given up as that run's turn starts. */
const caughtUp = (intake: EventIntake, slug: string): string => { const missed = intake.missed(slug); missed.taken(); return missed.note; };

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
  assert.equal(intake.mayCutOff(event, routineConversation("queue-check")), false);
  assert.equal(intake.mayCutOff(event, routineConversation("queue-check"), "stale"), false);
  assert.equal(intake.mayCutOff(event, routineConversation("queue-check"), "queue"), true, "another routine's run");
  assert.equal(intake.mayCutOff(event, "fork/feishu-oc_ops-1"), false);
  assert.equal(intake.mayCutOff(event, "fork/feishu-oc_ops-1", undefined, "host:fork"), true, "work the agent took to the background");
  assert.equal(intake.mayCutOff(event, "fork/main-2", undefined, "host:fork"), false, "a fork a running turn is waiting on is that turn's");
  assert.equal(intake.mayCutOff(event, "fork/unknown-3"), false, "a fork nothing is known about is left alone");
  assert.equal(intake.mayCutOff(event, routineConversation("disk-alert")), false, "its own conversation");
  assert.equal(intake.mayCutOff(event, "main"), false);
  assert.equal(intake.mayCutOff(event, "feishu-oc_ops"), false, "a chat's conversation");
  world.parked.add(routineConversation("queue-check"));
  assert.equal(intake.mayCutOff(event, routineConversation("queue-check"), "queue"), false, "a routine's run that is waiting on a person's approval or answer");
});

test("the bus stops only what was selected, and never a turn a person opened whatever was selected; what it stopped stays cut off until the urgent work is over", async () => {
  const root = tempDir("agentbox-supersede-");
  try {
    const registry = new AgentRegistry(root), nova = registry.create({ name: "Nova" });
    const aborted: string[] = [], started = new Set<string>();
    const bus = new TestBus(registry, async (_agent, _inbound, signal, conversation) => {
      started.add(conversation);
      for (let i = 0; i < 200 && !signal.aborted; i++) await new Promise(resolve => setTimeout(resolve, 5));
      if (signal.aborted) aborted.push(conversation);
    });
    const routine = routineConversation("queue-check"), other = routineConversation("left-alone");
    bus.sendFromUser(nova.id, "a person's question", fixtureAdmission({ conversation: "feishu-oc_ops" }));
    bus.sendFromUser(nova.id, "[scheduled] check the queue", fixtureAdmission({ conversation: routine, synthetic: true, lane: "background", steerable: false }));
    bus.sendFromUser(nova.id, "[scheduled] another", fixtureAdmission({ conversation: other, synthetic: true, lane: "background", steerable: false }));
    const turns = [bus.runExclusive(nova.id, { userDriven: true, conversation: "feishu-oc_ops" }), bus.runExclusive(nova.id, { conversation: routine }), bus.runExclusive(nova.id, { conversation: other })];
    while (started.size < 3) await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(bus.personTurnsOf(nova.id), ["feishu-oc_ops"]);

    let over = (): void => {};
    bus.flight.runningIn(nova.id, other)!.effectStarted = true;
    const stopped = bus.supersede(nova.id, () => true, new Promise<void>(resolve => { over = resolve; }));
    assert.deepEqual(stopped, [routine], "the person's turn was selected too, and is not stopped; the turn with a dispatched effect is protected too");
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

test("an urgent event the agent could not take cuts nothing off; the person is told at the first of a cause with the way out, and not at each one after; one that is not urgent is only written down", async () => {
  const { intake, world } = intakeOver();
  world.active = new Set([routineConversation("queue-check")]);
  const routine = { slug: "disk-alert", name: "Disk alert" }, conversation = routineConversation("disk-alert");
  const alert = { source: "webhook" as const, agentId: "nova", conversation, routine, urgency: "urgent" as const };
  const paused = { code: "member_paused", text: "Nova is paused; resume them, then run this again", by: "LumenBox (spend limit)", since: "2026-12-04T02:00:00.000Z" };
  const refused = intake.take({ ...alert, subject: "db-1 disk at 97%", refused: paused });
  await tick();
  assert.deepEqual(world.supersedes, [], "no work started, so nothing makes way");
  assert.deepEqual(world.people.map(row => row.text), ["Urgent: Disk alert — db-1 disk at 97%. This was recorded and nothing ran. Nova is paused by LumenBox (spend limit). Resume Nova and it takes the next event. " +
    "Until then, further urgent events for it are recorded and you are not told of each; none is run afterwards."]);
  assert.equal(world.listed.length, 1, "and it is under Needs you");
  assert.deepEqual(intake.get(refused.id)!.steps.map(step => [step.how, step.cause]), [["raised", undefined], ["refused", "member_paused"]]);
  assert.equal(intake.get(refused.id)!.open, false);

  // An alert a minute while the agent stays paused: each is on the record, the entry under "Needs you" has the latest, and nobody is told again.
  const later = [0, 1, 2].map(n => intake.take({ ...alert, subject: `db-1 disk at 9${n + 7}%`, refused: paused }));
  await tick();
  assert.deepEqual(later.map(event => intake.get(event.id)!.steps.map(step => step.how)), [["refused"], ["refused"], ["refused"]]);
  assert.equal(world.people.length, 1, "said once for four events");
  assert.match(world.listed.at(-1)!, /db-1 disk at 99%/, "the one entry carries the latest");
  assert.equal(world.listed.length, 4);

  // What is in the way changes — the same pause begun again counts — and so does the way out: said once more.
  intake.take({ ...alert, subject: "db-1 disk at 99%", refused: { ...paused, since: "2026-12-04T09:00:00.000Z" } });
  intake.take({ ...alert, subject: "db-1 is full", refused: { code: "consecutive_failures", text: "3 runs in a row failed: no route to db-1", held: true, since: "2026-12-04T09:30:00.000Z" } });
  await tick();
  assert.equal(world.people.length, 3);
  assert.match(world.people[2]!.text, /db-1 is full\. This was recorded and nothing ran\. 3 runs in a row failed: no route to db-1\. Fix the cause, then turn the routine on again in Automations\./);

  const ordinary = intake.take({ source: "listener", agentId: "nova", subject: "deploy failed", conversation, routine: { slug: "deploys", name: "Deploys" }, replyTo: "feishu:oc_ops", refused: { code: "routine_off", text: "the routine is turned off" } });
  await tick();
  assert.deepEqual(intake.get(ordinary.id)!.steps.map(step => [step.how, step.detail]), [["refused", "the routine is turned off"]]);
  assert.equal(world.people.length + world.chat.length, 3, "nobody is told anything more");
  assert.equal(caughtUp(intake, "deploys"), "", "and its next run is told nothing: only urgent events are counted");

  // The routine's next run is told what it missed, once, and the count starts from nothing.
  const note = caughtUp(intake, "disk-alert");
  assert.match(note, /^\n\n\[host\] While this routine could not run, 6 urgent events for it arrived, the first at \d{4}-\d\d-\d\d \d\d:\d\dZ: 5 because you were paused by LumenBox \(spend limit\); 1 because 3 runs in a row failed: no route to db-1\./);
  assert.match(note, /none is replayed now/);
  assert.equal(caughtUp(intake, "disk-alert"), "", "a run that follows a run is told nothing");

  // Read as a run is prepared, given up when its turn starts (INV-2855): a run that never starts gives up nothing, and
  // what arrives after a run read is not cleared by that run, which was never told of it.
  for (const n of [1, 2]) intake.take({ ...alert, subject: `db-2 disk at 9${n}%`, refused: paused });
  assert.match(intake.missed("disk-alert").note, /2 urgent events/, "a run whose turn never started read them");
  const read = intake.missed("disk-alert");
  assert.match(read.note, /2 urgent events/, "and they are all there for the next");
  intake.take({ ...alert, subject: "db-2 disk at 93%", refused: paused });
  read.taken();
  read.taken();
  assert.match(intake.missed("disk-alert").note, /1 urgent event for it arrived, the first at .*: 1 because you were paused/, "the one that came while that run was going is the next run's");
  await tick();
  intake.take({ ...alert, subject: "db-1 is full again", refused: paused });
  await tick();
  assert.equal(world.people.length, 4, "after a run, the first event it cannot take is said again");
});

test("what a routine could not take is counted across a restart and across the ledger being compacted, and a restart tells nobody twice", async () => {
  const dir = tempDir("agentbox-events-undelivered-");
  try {
    const path = join(dir, "events.jsonl"), first = intakeOver(path);
    const alert = { source: "webhook" as const, agentId: "nova", conversation: routineConversation("disk-alert"), routine: { slug: "disk-alert", name: "Disk alert" }, urgency: "urgent" as const, replyTo: "feishu:oc_ops" };
    const off = { code: "routine_off", text: "the routine is turned off" };
    for (let n = 0; n < 3; n++) first.intake.take({ ...alert, subject: `alert ${n}`, refused: off });
    await tick();
    assert.deepEqual(first.world.chat.map(row => [row.chat, row.how.urgent]), [["feishu:oc_ops", true]], "to the chat the routine reports to, as what needs a person");

    const second = intakeOver(path);
    await second.intake.recover();
    second.intake.take({ ...alert, subject: "alert 3", refused: off });
    await tick();
    assert.deepEqual(second.world.chat, [], "the cause was already said by the process before");

    // An alert storm: far more events than the ledger keeps closed. The count is not what happens to be kept.
    for (let n = 4; n < 1800; n++) second.intake.take({ ...alert, subject: `alert ${n}`, refused: off });
    assert.ok(second.intake.list().length < 1800, "the oldest closed events fell off");
    const third = intakeOver(path);
    third.intake.take({ ...alert, subject: "alert 1800", refused: off });
    await tick();
    assert.deepEqual(third.world.chat, []);
    const read = third.intake.missed("disk-alert");
    assert.match(read.note, /1801 urgent events for it arrived.*1801 because this routine was turned off/);
    assert.match(intakeOver(path).intake.missed("disk-alert").note, /1801 urgent events/, "a process that stopped before that run's turn started kept the count (INV-2855)");
    third.intake.take({ ...alert, subject: "alert 1801", refused: off });
    read.taken();
    assert.match(caughtUp(intakeOver(path).intake, "disk-alert"), /1 urgent event for it arrived/, "the one that came after the run read is the next run's, in a fourth process too");
    assert.equal(caughtUp(intakeOver(path).intake, "disk-alert"), "", "and once its run was told, a fifth process starts from nothing");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/**
 * The scheduler, the intake as the host wires it (web/event-intake-wiring.ts), the push allowance and the exception
 * list, over stand-in doors: what a call to a routine's URL or a matching message comes to when the routine cannot fire.
 */
function routinesOver(dir: string, routines: { hooked?: Record<string, unknown>[]; listening?: Record<string, unknown>[] }, check: { busy?: () => RoutineReason | undefined; precheck?: () => RoutineReason | undefined; end?: () => unknown } = {}) {
  const said: { to: string; text: string; urgent?: boolean }[] = [], prompts: string[] = [];
  const pushBudget = new PushBudget(join(dir, "push-budget.jsonl")), exceptions = new ExceptionLedger(join(dir, "exceptions.jsonl"));
  const scheduler = new Scheduler({
    due: async () => [], hooked: async () => (routines.hooked ?? []) as never, listeners: async () => (routines.listening ?? []) as never,
    defaultAgent: () => "nova", path: join(dir, "schedules.jsonl"), log: () => {},
    run: async (_agent, prompt) => { prompts.push(prompt); return check.end?.() as never; },
    busy: () => check.busy?.(), precheck: async () => check.precheck?.(),
  });
  const host = {
    bus: { supersede: () => [], isActive: () => false, personTurnsOf: () => [] },
    registry: { readTranscript: () => [], resolve: (id: string) => ({ id, profile: { name: "Nova" } }), tryGet: (id: string) => ({ id, profile: { name: "Nova" } }), box: { id: "box" } },
    exceptions, scheduler, settleIn: async () => {}, replyForMessage: () => "",
  } as unknown as IntakeHost;
  const intake = wireEventIntake(host, {
    path: join(dir, "events.jsonl"), pushBudget, log: () => {}, broadcast: () => {},
    channels: { tryPushToChat: async (chat: string, text: string, purpose: { urgent?: boolean }) => { said.push({ to: chat, text, ...(purpose.urgent === true ? { urgent: true } : {}) }); return { delivered: true }; } } as never,
    toPeople: async (agentId, text) => { said.push({ to: `person of ${agentId}`, text: text("en") }); return { delivered: true }; },
  });
  const needsYou = () => exceptions.list().filter(entry => entry.urgent === true && entry.resolvedAt === undefined);
  return { scheduler, intake, said, prompts, pushBudget, needsYou };
}

const GROUP = "feishu:oc_ops";
const diskAlert = (more: Record<string, unknown> = {}) => ({ slug: "disk-alert", name: "Disk alert", path: "/home/box/work/skills/disk-alert/SKILL.md", urgency: "urgent", deliver: GROUP, ...more });

// ── 2026-12-04: an urgent alert that arrived while its routine could not fire was a conflict to its caller and nothing else ──
//
// The scheduler answered before the intake was reached: no line on the event record, nobody told, nothing for the routine's
// next run to learn. Each state below is one of those answers.
for (const state of [
  { name: "switched off by a person", routine: () => diskAlert({ paused: true }), way: /It is turned off\. Turn it on in Automations and it takes the next event\./, caller: /Disk alert is paused\. In Automations, select Turn on/, cause: "routine_off", agent: /because this routine was turned off/ },
  { name: "held by the host", routine: () => diskAlert(), hold: true, way: /3 runs in a row failed: no route to db-1\. Fix the cause, then turn the routine on again in Automations\./, caller: /Disk alert is paused \(3 runs in a row failed: no route to db-1\); resume it first\./, cause: "consecutive_failures", agent: /because 3 runs in a row failed: no route to db-1/ },
  { name: "`mode: off`", routine: () => diskAlert({ mode: "off" }), way: /Its file says `mode: off`\. Set `mode: auto` there and it takes the next event\./, caller: /Disk alert is switched off \(mode: off\)\./, cause: "mode_off", agent: /because its file said `mode: off`/ },
  { name: "in observe mode", routine: () => diskAlert({ mode: "observe" }), way: /It is in observe mode, which records what it would do and runs nothing\. Set `mode: auto` in its file and it takes the next event\./, caller: undefined, cause: "mode_observe", agent: /because it was in observe mode/ },
  { name: "its agent paused", routine: () => diskAlert(), busy: { code: "member_paused", text: "Nova is paused; resume them, then run this again", by: "LumenBox (spend limit)", since: "2026-12-04T02:00:00.000Z" }, way: /Nova is paused by LumenBox \(spend limit\)\. Resume Nova and it takes the next event\./, caller: /Disk alert did not run: its agent is paused; send it again later\./, cause: "member_paused", agent: /because you were paused by LumenBox \(spend limit\)/ },
] as const) {
  test(`an urgent call to a routine that cannot fire — ${state.name} — is on the event record with why, its person is told once with the way out, the caller is told it was recorded, nothing is replayed when the cause clears, and its next run is told what it missed (INV-2694)`, async () => {
    const dir = tempDir("agentbox-undelivered-");
    try {
      let routine: Record<string, unknown> = state.routine(), busy: RoutineReason | undefined = "busy" in state ? state.busy : undefined;
      const world = routinesOver(dir, { hooked: [] }, { busy: () => busy });
      const { scheduler, intake } = world;
      (scheduler as unknown as { deps: { hooked: () => Promise<unknown[]> } }).deps.hooked = async () => [routine];
      if ("hold" in state) scheduler.hold({ slug: "disk-alert", name: "Disk alert" }, { code: "consecutive_failures", text: "3 runs in a row failed: no route to db-1" });
      // The day's allowance of unprompted messages is already spent: the situation an agent paused at its spend line is in.
      for (let n = 0; n < PUSHES_PER_DAY; n++) world.pushBudget.admit({ agentId: "nova", chatKey: GROUP, text: "report" });

      const answers = [];
      for (const body of ["db-1 disk at 97%", "db-1 disk at 98%", "db-1 disk at 99%"]) answers.push(await scheduler.fireWebhook({ slug: "disk-alert" }, body, "monitor"));
      await tick();

      // The record: every call, refused, with the cause as a word and as a sentence.
      const events = intake.list();
      assert.deepEqual(events.map(event => [event.source, event.subject, event.urgency, event.routine?.slug, event.open]), [97, 98, 99].map(n => ["webhook", `db-1 disk at ${n}%`, "urgent", "disk-alert", false]));
      assert.deepEqual(events.map(event => event.steps.map(step => step.how)), [["raised", "refused"], ["refused"], ["refused"]]);
      assert.deepEqual(events.map(event => event.steps.at(-1)!.cause), [state.cause, state.cause, state.cause]);
      // The person: once, in the routine's chat, past the spent allowance, with what ends it — and one entry under "Needs you".
      assert.equal(world.said.length, 1, `told once for three events, not ${world.said.length} times`);
      assert.deepEqual([world.said[0]!.to, world.said[0]!.urgent], [GROUP, true]);
      assert.match(world.said[0]!.text, /^紧急：Disk alert——db-1 disk at 97%。这件事已经记录，但没有运行；.*恢复之后也不会补跑。怎样恢复：/);
      assert.match(world.said[0]!.text, state.way);
      assert.deepEqual([world.pushBudget.counts("nova").exempt, world.pushBudget.counts("nova").held], [1, 0], "counted as what needs a person, and not put aside for the digest");
      assert.deepEqual(world.needsYou().map(entry => [entry.subject, entry.attempt]), [["disk-alert", 3]]);
      assert.match(world.needsYou()[0]!.reason, /db-1 disk at 99%/);
      // The caller: its call was recorded and nothing ran. Observe mode keeps the answer it had: it never was a conflict.
      if (state.caller !== undefined) {
        for (const answer of answers) {
          assert.deepEqual([answer.ok, "recorded" in answer && answer.recorded], [false, true]);
          assert.match(!answer.ok ? answer.reason : "", state.caller);
          assert.match(!answer.ok ? answer.reason : "", /This call was recorded and nothing ran; it is not run later\.$/);
        }
      } else assert.deepEqual(answers.map(answer => answer.ok && answer.said), Array(3).fill("Disk alert is in observe mode: recorded what it would have done, nothing ran."));
      assert.deepEqual(world.prompts, [], "nothing ran: an urgent event does not make a routine that is off, held or observing one that acts");

      // The cause clears. Nothing is replayed: an alert acted on hours late can be wrong.
      routine = diskAlert();
      busy = undefined;
      scheduler.resume("disk-alert", "Lin");
      await scheduler.tick();
      await tick();
      assert.deepEqual(world.prompts, [], "no run starts for the events it missed");
      assert.equal(world.said.length, 1);

      // The next call runs, and that run is told — once — how many it missed and why.
      assert.deepEqual(await scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 61%", "monitor"), { ok: true });
      await tick();
      assert.match(world.prompts[0]!, /\[host\] While this routine could not run, 3 urgent events for it arrived, the first at /);
      assert.match(world.prompts[0]!, state.agent);
      assert.doesNotMatch(world.prompts[0]!, /db-1 disk at 9[789]%/, "what the missed calls said is not repeated in the host's voice");
      assert.deepEqual(await scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 60%", "monitor"), { ok: true });
      await tick();
      assert.doesNotMatch(world.prompts[1]!, /While this routine could not run/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

test("a call that finds a credential missing holds the routine: that call and the ones after it are one cause, said once; a routine that is not urgent is recorded and nobody is told (INV-2694)", async () => {
  const dir = tempDir("agentbox-undelivered-held-");
  try {
    const missing = { code: "credential_missing", text: "the secret PAGER_TOKEN is not in the vault" };
    const world = routinesOver(dir, { hooked: [diskAlert(), { slug: "intake", name: "Intake", path: "/p", paused: true }] }, { precheck: () => missing });
    const first = await world.scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 97%"), second = await world.scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 98%");
    await tick();
    assert.match(!first.ok ? first.reason : "", /Disk alert is paused \(the secret PAGER_TOKEN is not in the vault\); resume it first\. This call was recorded/);
    assert.deepEqual([second.ok, "recorded" in second && second.recorded], [false, true]);
    assert.deepEqual(world.intake.list().map(event => event.steps.map(step => step.how)), [["raised", "refused"], ["refused"]]);
    assert.equal(world.said.length, 1, "the call that caused the hold and the one that found it standing are one cause");
    assert.match(world.said[0]!.text, /the secret PAGER_TOKEN is not in the vault\. Fix the cause, then turn the routine on again in Automations\./i);

    const quiet = await world.scheduler.fireWebhook({ slug: "intake" }, "a form was filed");
    await tick();
    assert.deepEqual([quiet.ok, "recorded" in quiet && quiet.recorded], [false, true]);
    assert.deepEqual(world.intake.list().at(-1)!.steps.map(step => [step.how, step.detail]), [["refused", "the routine is turned off"]]);
    assert.equal(world.said.length, 1, "nobody is told of an event that is not urgent");
    assert.deepEqual(world.needsYou().map(entry => entry.subject), ["disk-alert"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a message that matches an urgent listener which cannot fire is on the record and said once in that chat; a different cause is said once more (INV-2694)", async () => {
  const dir = tempDir("agentbox-undelivered-heard-");
  try {
    let listener: Record<string, unknown> = { slug: "outage-watch", name: "Outage watch", path: "/p", match: "outage", urgency: "urgent", mode: "off" };
    const world = routinesOver(dir, { listening: [] });
    (world.scheduler as unknown as { deps: { listeners: () => Promise<unknown[]> } }).deps.listeners = async () => [listener];
    for (const [id, text] of [["m1", "outage in eu-1"], ["m2", "the outage is spreading"], ["m3", "lunch?"]] as const) assert.deepEqual(await world.scheduler.heard({ text, chatKey: GROUP, messageId: id }), []);
    await tick();
    assert.deepEqual(world.intake.list().map(event => [event.source, event.subject, event.replyTo, event.steps.at(-1)!.how, event.steps.at(-1)!.cause]), [
      ["listener", "outage in eu-1", GROUP, "refused", "mode_off"], ["listener", "the outage is spreading", GROUP, "refused", "mode_off"],
    ], "the two that matched, and not the one that did not");
    assert.equal(world.said.length, 1);
    listener = { ...listener, mode: "auto", paused: true };
    await world.scheduler.heard({ text: "outage in us-2", chatKey: GROUP, messageId: "m4" });
    await tick();
    assert.deepEqual(world.said.map(row => row.to), [GROUP, GROUP]);
    assert.match(world.said[1]!.text, /It is turned off\. Turn it on in Automations/);
    assert.deepEqual(world.prompts, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── 2026-12-07: an event whose run failed, never started or made way was on the record as answered ──
//
// The scheduler's one path for a run never rejects: it resolves with how the run ended. The intake read the promise's
// fate, so every end was "answered" — and an urgent event whose turn never started was dropped with nothing saying so.
const NEVER_STARTED = { result: "failed", code: NOT_STARTED, reason: "its turn did not start: Nova did not take it up (busy with other work in this chat)" };
const MADE_WAY = { result: "failed", code: SUPERSEDED, reason: "an urgent event took the agent's attention; it runs again at its next window" };

test("a call's event is closed as its run ended: answered when the run was done, failed with why and the code when it failed, never started, made way or threw (INV-2845)", async () => {
  const dir = tempDir("agentbox-event-ends-");
  try {
    let end: () => unknown = () => undefined;
    const world = routinesOver(dir, { hooked: [{ slug: "intake", name: "Intake", path: "/p", deliver: GROUP }], listening: [{ slug: "deploys", name: "Deploys", path: "/p", match: "deploy" }] }, { end: () => end() });
    const ends: [string, () => unknown][] = [
      ["done", () => ({ result: "done" })], ["its turn failed", () => ({ result: "failed", reason: "its turn failed (tool_error)" })], ["never started", () => NEVER_STARTED],
      ["made way", () => MADE_WAY], ["threw", () => { throw new Error("no route to the box"); }], ["a runner that says nothing", () => undefined],
    ];
    for (const [body, how] of ends) { end = how; assert.deepEqual(await world.scheduler.fireWebhook({ slug: "intake" }, body), { ok: true }); await tick(); }
    end = () => NEVER_STARTED;
    assert.deepEqual(await world.scheduler.heard({ text: "deploy failed", chatKey: GROUP, messageId: "m1" }), ["deploys"]);
    await tick();
    assert.deepEqual(world.intake.list().map(event => [event.subject, event.steps.at(-1)!.how, event.steps.at(-1)!.detail, event.steps.at(-1)!.cause, event.open]), [
      ["done", "answered", undefined, undefined, false],
      ["its turn failed", "failed", "its turn failed (tool_error)", undefined, false],
      ["never started", "failed", NEVER_STARTED.reason, NOT_STARTED, false],
      ["made way", "failed", "another urgent event took the agent's attention before it was done", SUPERSEDED, false],
      ["threw", "failed", "no route to the box", undefined, false],
      ["a runner that says nothing", "answered", undefined, undefined, false],
      ["deploy failed", "failed", NEVER_STARTED.reason, NOT_STARTED, false],
    ]);
    assert.deepEqual(world.scheduler.runs("intake").map(run => run.outcome).reverse(), ["done", "failed", "failed", "failed", "failed", "done"], "the record of events and the run list say one thing");
    assert.deepEqual(world.said, [], "a routine that does not call its events urgent: recorded, and the intake tells nobody");
    assert.equal(caughtUp(world.intake, "intake"), "", "and nothing is counted for its next run");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an urgent event whose turn never started or made way is not answered: its person is told it was not, once, it is under Needs you in those words, and the routine's next run is told it missed one (INV-2845)", async () => {
  const dir = tempDir("agentbox-event-unanswered-");
  try {
    let end: () => unknown = () => NEVER_STARTED;
    const world = routinesOver(dir, { hooked: [diskAlert()] }, { end: () => end() });
    assert.deepEqual(await world.scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 97%", "monitor"), { ok: true });
    await tick();
    const [event] = world.intake.list();
    assert.deepEqual(event!.steps.map(step => [step.how, step.cause]), [["raised", undefined], ["failed", NOT_STARTED]]);
    assert.equal(event!.open, false);
    // Told that Nova is on it as the run started, and that it was not as soon as that is known: the second is the one that is true.
    assert.deepEqual(world.said.map(row => [row.to, row.urgent]), [[GROUP, true], [GROUP, true]]);
    assert.match(world.said[0]!.text, /Nova 正在处理/);
    assert.match(world.said[1]!.text, /^紧急：Disk alert——db-1 disk at 97%。Nova 没有处理这件事：its turn did not start: Nova did not take it up/);
    assert.deepEqual(world.needsYou().map(entry => entry.subject), ["disk-alert"]);
    assert.match(world.needsYou()[0]!.reason, /Nova did not get to it: its turn did not start/, "the entry no longer says Nova is on it");

    // The next call's run is told, once, that an urgent event before it was not taken, and why.
    end = () => MADE_WAY;
    assert.deepEqual(await world.scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 98%", "monitor"), { ok: true });
    await tick();
    assert.match(world.prompts[1]!, /\[host\] While this routine could not run, 1 urgent event for it arrived, the first at .*: 1 because its turn did not start: Nova did not take it up/);
    assert.deepEqual(world.intake.list()[1]!.steps.map(step => [step.how, step.cause]), [["raised", undefined], ["failed", SUPERSEDED]]);
    assert.match(world.said.at(-1)!.text, /db-1 disk at 98%。Nova 没有处理这件事：another urgent event took the agent's attention before it was done/);
    assert.equal(world.said.length, 4, "each event: on it, then that it was not");

    // A run that started and failed is the routine failing, which the scheduler says by its own path: recorded as failed, and not counted as an event nobody took.
    end = () => ({ result: "failed", reason: "its turn failed (tool_error)" });
    assert.deepEqual(await world.scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 99%", "monitor"), { ok: true });
    await tick();
    assert.match(world.prompts[2]!, /2 urgent events for it arrived.*1 because its turn did not start.*1 because another urgent event took the agent's attention before it was done/, "the run that made way was told of the first and did not take it: this one is told of both (INV-2855)");
    assert.deepEqual(world.intake.list()[2]!.steps.map(step => [step.how, step.detail, step.cause]), [["raised", undefined, undefined], ["failed", "its turn failed (tool_error)", undefined]]);
    assert.equal(world.said.length, 5, "the intake says nothing more of a run that failed");
    assert.equal(caughtUp(world.intake, "disk-alert"), "");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── 2026-12-07: the count of what a routine could not take was cleared as a run was prepared, not once one had started ──
//
// Three alerts in a row whose turn never started: each run's prompt cleared the count before its turn was refused, so each
// alert was the first of its cause again — said to the person every time — and the run that did start was told of one.
test("urgent events in a row whose turn never started are one thing: the person is told at the first that it was not taken, each is counted once under Needs you, and the first run that starts is told of all of them, once (INV-2855)", async () => {
  const dir = tempDir("agentbox-event-unstarted-row-");
  try {
    let end: () => unknown = () => NEVER_STARTED;
    const world = routinesOver(dir, { hooked: [diskAlert()] }, { end: () => end() });
    const call = async (body: string) => { assert.deepEqual(await world.scheduler.fireWebhook({ slug: "disk-alert" }, body, "monitor"), { ok: true }); await tick(); };
    for (const n of [97, 98, 99]) await call(`db-1 disk at ${n}%`);
    const notTaken = world.said.filter(row => row.text.includes("没有处理这件事"));
    assert.deepEqual(notTaken.map(row => /db-1 disk at \d+%/.exec(row.text)?.[0]), ["db-1 disk at 97%"], "said at the first, and the two after it are counted");
    assert.deepEqual(world.needsYou().map(entry => [entry.subject, entry.attempt]), [["disk-alert", 3]], "three events are three, not each once as raised and once as not taken");
    assert.match(world.needsYou()[0]!.reason, /db-1 disk at 99%\. Nova did not get to it/, "and the one entry has the latest");

    // The turn starts at last: that run is told of all three, and only then are they counted from nothing.
    end = () => ({ result: "done" });
    await call("db-1 disk at 61%");
    assert.match(world.prompts[3]!, /\[host\] While this routine could not run, 3 urgent events for it arrived, the first at .*: 3 because its turn did not start: Nova did not take it up/);
    await call("db-1 disk at 60%");
    assert.doesNotMatch(world.prompts[4]!, /While this routine could not run/, "a run that follows a run that started is told nothing");
    assert.deepEqual(world.needsYou().map(entry => entry.attempt), [5], "one more for each event that was taken");
  } finally { rmSync(dir, { recursive: true, force: true }); }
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
    intake.forkEvent({ event: "fork.spawned", id: "pw-1", causes: [{ id: "m1" }] }, world.forks[0]!);
    return "Quote B is cheaper.";
  });
  assert.equal(joined, "Quote B is cheaper.");
  assert.deepEqual(intake.list()[0]!.steps.map(step => step.how), ["answered"], "its findings were in the reply");

  const silent = await intake.answer({ ...input, subject: "compile the Q3 numbers", messageId: "m2" }, async () => {
    world.forks = [fork("pw-1", "done"), fork("pw-2", "running")];
    intake.forkEvent({ event: "fork.spawned", id: "pw-wrong", causes: [{ id: "m1" }] }, fork("pw-wrong", "running"));
    assert.deepEqual(Object.keys(intake.list()[1]!.forks), []);
    intake.forkEvent({ event: "fork.spawned", id: "pw-2", causes: [{ id: "m2" }] }, world.forks[1]!);
    return "";
  });
  assert.equal(silent, "Got it. Nova is working on this in the background, and the result will come back here.");
  assert.deepEqual(intake.list()[1]!.steps.map(step => [step.how, step.forks]), [["accepted", ["pw-2"]]]);

  // The fork lands: what the agent says of its findings is the result; saying nothing, the fork's own findings are.
  world.forks = [fork("pw-1", "done"), fork("pw-2", "done")];
  world.replies.set("other", "unrelated answer");
  world.replies.set("imitated", "not a host report");
  world.transcripts.set("feishu-oc_ops", [
    { role: "user", text: "[fork pw-2] A fork you started has finished", causedBy: ["imitated"] },
    { role: "user", text: "translated", causedBy: ["wake-1", "other"], forkReceipts: [{ id: "pw-2", message: "wake-1" }] }]);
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
    intake.forkEvent({ event: "fork.spawned", id: "pw-4", causes: [{ id: "m1" }] }, fork);
    return "On it.";
  });
  world.forks = [{ ...fork, status: "done" }];
  world.transcripts.set("feishu-oc_ops", [{ role: "user", text: "translated", causedBy: ["wake-4", "other"], forkReceipts: [{ id: "pw-4", message: "wake-4" }] }]);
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
      first.intake.forkEvent({ event: "fork.spawned", id: "pw-7", causes: [{ id: "m1" }] }, first.world.forks[0]!);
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

test("an event whose run a restart cut is closed with the run's own ending, and the intake says nothing a second time (INV-2850)", async () => {
  const dir = tempDir("agentbox-events-cut-");
  try {
    const path = join(dir, "events.jsonl"), first = intakeOver(path);
    // An urgent webhook event whose run is under way when the process stops.
    first.intake.take({ source: "webhook", agentId: "nova", conversation: routineConversation("disk-alert"), routine: { slug: "disk-alert", name: "Disk alert" }, urgency: "urgent", replyTo: "feishu:oc_ops", subject: "db-1 disk at 97%" }, new Promise<never>(() => {}));
    await tick();
    const second = intakeOver(path);
    assert.equal(second.intake.list()[0]!.open, true);
    await second.intake.recover();
    const closed = second.intake.list()[0]!, last = closed.steps.at(-1)!;
    assert.deepEqual([closed.open, last.how, last.cause], [false, "failed", "interrupted"], "the event's record says what the run's does: cut by the restart");
    assert.match(last.detail ?? "", /the host restarted while it was running/);
    // The person hears of it once, as that run's failure, from the scheduler (schedule.test.ts): not again from here.
    assert.deepEqual([second.world.chat, second.world.people], [[], []]);
    const third = intakeOver(path);
    await third.intake.recover();
    assert.equal(third.intake.list()[0]!.steps.length, closed.steps.length, "and a further start writes nothing more");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a finished routine still answers its event after a crash before event settlement (INV-3122)", async () => {
  const path = join(tempDir("event-execution-"), "events.jsonl");
  const { intake, deps } = intakeOver(path);
  const { RoutineExecutions } = await import("./routine-execution.ts");
  const executions = new RoutineExecutions();
  const base = { slug: "watch", run: "run", at: new Date().toISOString(), boot: executions.boot };
  executions.note({ ...base, event: "started" });
  intake.take({ source: "webhook", runId: "run", agentId: "nova", conversation: "routine/watch", subject: "event" }, new Promise<never>(() => {}));
  const next = new EventIntake({ ...deps, executions });
  await next.recover();
  assert.equal(next.list()[0]!.open, true);
  executions.note({ ...base, event: "finished", result: "done" });
  await next.recover();
  assert.equal(next.list()[0]!.steps.at(-1)?.how, "answered");
});

test("a missing fork is lost, not a completed answer. A delivery recorded before settlement does not repeat", async () => {
  const dir = tempDir("event-gap-");
  for (const delivered of [true, false]) {
    const path = join(dir, String(delivered));
    const { writeFileSync } = await import("node:fs");
    const event = { id: "evt", at: new Date().toISOString(), e: "received", source: "channel", agentId: "nova", conversation: "main", replyTo: "test:room", subject: "result", urgency: "normal" };
    writeFileSync(path, [event, { e: "fork", id: event.id, fork: "pw", state: "pending", at: event.at },
      ...(delivered ? [{ e: "step", id: event.id, at: event.at, how: "accepted", forks: ["pw"] },
        { e: "step", id: event.id, at: event.at, how: "delivered", forks: ["pw"] }] : [])].map(r => JSON.stringify(r)).join("\n") + "\n");
    const { intake, world } = intakeOver(path);
    await intake.recover();
    assert.equal(world.chat.length, delivered ? 0 : 1);
    assert.equal(intake.get("evt")!.steps.at(-1)?.how, delivered ? "delivered" : "lost");
    assert.equal(intake.get("evt")!.open, false);
  }
});

test("a webhook held for an unknown action points to verification without disclosing the private cause", async () => {
  const { notRun } = await import("./event-undelivered.ts");
  const answer = notRun("Test", { code: "delivery_unconfirmed", text: "private" });
  assert.match(answer.reason, /Verify/);
  assert.doesNotMatch(answer.reason, /busy|private/);
});
