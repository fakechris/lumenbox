import { fixtureAdmission } from "../testing/admission.ts";
/**
 * The one intake for events, on the real stack with a scripted model (INV-2643, docs/117 §3.3, docs/43).
 *
 * One agent with a routine that runs every ten minutes, a group that asks it things, and an alert that calls a
 * routine's URL. The bus, the registry, the scheduler, a routine's run, the Fork tool and its ledger are the real
 * ones; the chat door and the model are recorded stand-ins. What is asserted is what a person in the group sees
 * and when — and what the ledger says was done about each event.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentBus, BusEvent } from "../agents/bus.ts";
import { conversationIdle } from "../agents/conversation-idle.ts";
import { clearPause, writePause } from "../agents/pause.ts";
import { type AgentRegistry, conversationIdFor } from "../agents/registry.ts";
import type { Locale } from "../i18n/locale.ts";
import { type IntakeHost, wireEventIntake } from "../web/event-intake-wiring.ts";
import { answerEvent, EventIntake, SUPERSEDED } from "./event-intake.ts";
import { ExceptionLedger } from "./exceptions.ts";
import { ForkEvents } from "./fork-events.ts";
import type { OutboundPurpose } from "./outbound.ts";
import { isForkChild, PendingWork } from "./pending-work.ts";
import { PUSHES_PER_DAY, PushBudget } from "./push-budget.ts";
import { replyForMessage } from "./reply.ts";
import { routineConversation } from "./routine-session.ts";
import { routineBusy } from "./routine-start.ts";
import { runEpisode, type Script } from "./scenario.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const GROUP = "feishu:oc_ops", OTHER = "feishu:oc_finance";

async function until(done: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`did not happen: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

/** A promise a script waits on, and the hand that lets it go. */
function gate(): { held: Promise<void>; open: () => void } {
  let open = (): void => {};
  const held = new Promise<void>(resolve => { open = resolve; });
  return { held, open };
}

interface Pushed { chat: string; text: string; purpose?: OutboundPurpose; reply?: true }

/**
 * A host process over an episode's bus and registry: the scheduler and a routine's run as the orchestrator wires
 * them, the intake as the web server wires it, and a chat door that records what the group was sent. `fresh` is a
 * second process over the same files — nothing in memory carried over — and the first one's doors go dead.
 */
async function hostOver(world: { bus: AgentBus; registry: AgentRegistry; frontId: string }, dir: string, pendingWork: PendingWork, routines: () => { scheduled: readonly Record<string, unknown>[]; hooked: readonly Record<string, unknown>[] }) {
  const { Scheduler } = await import("./schedule.ts");
  const { runRoutine } = await import("./scenario-routine.ts");
  const { RoutineResultLedger } = await import("./routine-resolve.ts");
  const { bus, registry, frontId } = world;
  const sent: Pushed[] = [], told: { to: string; text: string }[] = [], pending: Promise<unknown>[] = [];
  const pushBudget = new PushBudget(join(dir, "push-budget.jsonl")), exceptions = new ExceptionLedger(join(dir, "exceptions.jsonl"));
  const results = new RoutineResultLedger(join(dir, "routine-results.jsonl"));
  const replyFor = (agentId: string, messageId: string, conversation = "main") =>
    replyForMessage(registry.readTranscript(agentId, conversation), messageId, bus.heard === undefined ? undefined : turn => bus.heard!.saidIn(agentId, turn));

  const process = (work: PendingWork) => {
    const life = { alive: true };
    const scheduler = new Scheduler({
      due: async () => routines().scheduled as never,
      hooked: async () => routines().hooked as never,
      run: (agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, urgency, token) => {
        const run = runRoutine({
          registry, bus, usage: { spentByTurns: () => 0 },
          prompt: (who, text, options) => registry.withContext(who, options.conversation ?? "main", async () => {
            bus.sendFromUser(who, text, fixtureAdmission(options));
            await bus.runExclusive(who, { conversation: options.conversation ?? "main" });
          }),
          settleIn: (agentId, conversation) => conversationIdle(bus, agentId, conversation),
          delivery: () => ({
            ledger: results, recentChat: () => [],
            // The web server's door for a routine's report: past the allowance it is held for the digest unless it needs a person.
            deliverToChat: async (chat, text, from, exempt) => {
              if (pushBudget.admit({ agentId: from ?? frontId, chatKey: chat, text, exempt: exempt === true }) === "hold") return { delivered: true, why: "held for today's digest" };
              sent.push({ chat, text, purpose: { kind: "notice", about: "report", urgent: exempt === true } });
              return { delivered: true };
            },
          }),
        }, { agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin, urgency, run: token });
        pending.push(run.catch(() => {}));
        return run;
      },
      // Why the agent cannot take a routine's turn now — paused, or its own conversation waiting — as the orchestrator asks.
      busy: routineBusy(bus, registry, () => undefined),
      defaultAgent: () => frontId,
      path: join(dir, "schedules.jsonl"),
    });
    const host: IntakeHost = {
      bus, registry, pendingWork: work, exceptions, scheduler,
      settleIn: (agentId, conversation) => conversationIdle(bus, agentId, conversation),
      replyForMessage: replyFor,
    };
    const intake = wireEventIntake(host, {
      path: join(dir, "events.jsonl"), pushBudget, log: () => {}, broadcast: () => {},
      channels: { tryPushToChat: async (chat: string, text: string, purpose: OutboundPurpose) => { if (!life.alive) return { delivered: false, why: "this process is gone" }; sent.push({ chat, text, purpose }); return { delivered: true }; } },
      toPeople: async (agentId: string | undefined, text: (locale: Locale) => string) => { if (life.alive) told.push({ to: agentId ?? "admins", text: text("en") }); return { delivered: life.alive }; },
    });
    /** The chat door's `ask`, as web/server.ts has it: the event, the turn, the wait on its own conversation, its own reply. */
    const ask = async (chat: string, messageId: string, text: string): Promise<void> => {
      const conversation = conversationIdFor(chat);
      const reply = await answerEvent(intake, { agentId: frontId, subject: text, conversation, replyTo: chat, messageId }, async () => {
        bus.sendFromUser(frontId, text, fixtureAdmission({ conversation, steerable: false, messageId }));
        await bus.runExclusive(frontId, { userDriven: true, conversation });
        await conversationIdle(bus, frontId, conversation);
        return replyFor(frontId, messageId, conversation);
      });
      if (typeof reply === "string" && reply.trim() !== "") sent.push({ chat, text: reply, reply: true });
    };
    return { scheduler, intake, ask, die: () => { life.alive = false; } };
  };
  /** Everything a tick or a call started has ended and is on the run list. */
  const settled = async () => { while (pending.length > 0) await Promise.all(pending.splice(0)); await new Promise(resolve => setImmediate(resolve)); };
  return { process, settled, sent, told, pushBudget, exceptions, ledger: () => new EventIntake({ path: join(dir, "events.jsonl") } as never).list() };
}

const every10 = async () => { const { parseSchedule } = await import("./schedule.ts"); const parsed = parseSchedule("@every 10m"); assert.ok("schedule" in parsed); return parsed.schedule; };
const SKILLS = "/home/box/work/skills";

// ── 2026-12-03: one agent, routines every few minutes, and a group that asks it things (docs/117 §1) ─────────────
//
// A question in the group, a call to a routine's URL and what a routine found each had a pipe of its own. A group's
// answer waited behind a routine; work the agent took to the background had no way back to the group that asked; an
// alert was a routine like any other, queued and counted against the day's allowance.

test("while a routine is mid-run a simple group question is answered at once; a long one is acknowledged at once and its result arrives in the same group — from a host that restarted in between (INV-2643)", { timeout: 60_000 }, async () => {
  const dir = tempDir("agentbox-intake-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const routine = gate(), fork = gate();
  let routineAtWork = false, forkAtWork = false, forked = false;
  const script: Script = async ({ system, messages, opened }) => {
    const seen = JSON.stringify(messages);
    if (/You are a fork/.test(system)) { forkAtWork = true; await fork.held; return { say: 'Q3 revenue was 1.2M, up 8%.\nHANDOFF: {"status":"done","reason":"compiled"}' }; }
    if (opened.includes("Queue check")) { routineAtWork = true; await routine.held; return { say: "Queue is empty." }; }
    if (seen.includes("A fork you started has finished")) return { say: "Here are the Q3 numbers: revenue 1.2M, up 8% on Q2." };
    if (seen.includes("Compile the Q3 numbers")) {
      if (forked) return { say: "On it — I will post the numbers here when they are compiled." };
      forked = true;
      return { call: "Fork", input: { briefs: ["compile the Q3 numbers from the ledger"], background: true } };
    }
    return { say: "The March export is in the ops folder." };
  };
  const episode = await runEpisode({
    team: [{ name: "Nova" }], says: [], script, pendingWork,
    drive: async ({ bus, registry, frontId }) => {
      const schedule = await every10();
      const world = await hostOver({ bus, registry, frontId }, dir, pendingWork, () => ({ scheduled: [{ slug: "queue-check", name: "Queue check", path: `${SKILLS}/queue-check/SKILL.md`, schedule, whenIdle: "run" }], hooked: [] }));
      let host = world.process(pendingWork);
      const inGroup = () => world.sent.filter(row => row.chat === GROUP).map(row => row.text);

      await host.scheduler.tick();
      await until(() => routineAtWork, "the routine is mid-run");

      // A simple question: answered now, by a turn that waits for nothing else.
      await host.ask(GROUP, "q1", "Where is the March export?");
      assert.deepEqual(inGroup(), ["The March export is in the ops folder."]);
      assert.equal(bus.isActive(frontId, routineConversation("queue-check")), true, "the routine was still mid-run when the group was answered");

      // A long one: the agent takes it to the background, and the group hears at once that it is being done.
      await host.ask(GROUP, "q2", "Compile the Q3 numbers for the board.");
      assert.deepEqual(inGroup().slice(1), ["On it — I will post the numbers here when they are compiled."], "acknowledged while the work has not finished");
      await until(() => forkAtWork, "the fork is at work");
      assert.equal(host.intake.list().at(-1)?.steps.at(-1)?.how, "accepted");

      // The host restarts with that work still out: where to deliver it was written down, not remembered.
      host.die();
      host = world.process(pendingWork);
      fork.open();
      await until(() => inGroup().length === 3, "the result reached the group");
      assert.equal(inGroup()[2], "Here are the Q3 numbers: revenue 1.2M, up 8% on Q2.", "what the agent made of the findings, in the group that asked");
      const purpose = world.sent.findLast(row => row.chat === GROUP)!.purpose;
      assert.equal(purpose?.kind === "notice" && purpose.urgent === true && purpose.from === frontId, true, "owed to whoever asked: it does not wait for a quiet conversation");
      assert.equal(world.pushBudget.counts(frontId).sent + world.pushBudget.counts(frontId).exempt, 0, "and is not counted as something said unprompted");
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(inGroup().length, 3, "once");

      routine.open();
      await world.settled();
      await bus.idle();

      assert.ok(!world.ledger().some(event => /Queue is empty/.test(event.subject)), "old owner cannot publish a late result");
      await host.scheduler.tick();
      assert.ok((await host.scheduler.runNow("queue-check")).ok);
      await until(() => world.ledger().some(event => /Queue is empty/.test(event.subject)), "a new execution reports its result");

      // The ledger, as a third process would read it: each event and what was done about it.
      const events = world.ledger();
      const steps = (subject: RegExp) => events.find(event => subject.test(event.subject))?.steps.map(step => step.how);
      assert.deepEqual(steps(/March export/), ["answered"]);
      assert.deepEqual(steps(/Q3 numbers/), ["accepted", "delivered", "delivered"]);
      assert.deepEqual(events.filter(event => event.open), [], "nothing is left owed");
      assert.deepEqual(steps(/Queue is empty/), ["reported"], "what the routine found went through the same intake");
      assert.deepEqual(events.map(event => [event.source, event.replyTo, event.urgency]), [["channel", GROUP, "normal"], ["channel", GROUP, "normal"], ["routine", undefined, "normal"]]);
    },
  });
  try {
    assert.equal(episode.score.refusals.length, 0, episode.score.refusals.join("; "));
  } finally { episode.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});

test("work taken to the background that a restart dropped is said to the group that asked, by the host, and what the agent then says of it follows (INV-2643)", { timeout: 60_000 }, async () => {
  const dir = tempDir("agentbox-intake-lost-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const fork = gate();
  let forkAtWork = false, forked = false;
  const script: Script = async ({ system, messages }) => {
    const seen = JSON.stringify(messages);
    if (/You are a fork/.test(system)) { forkAtWork = true; await fork.held; return { say: "Too late." }; }
    if (seen.includes("was dropped by a restart")) return { say: "The Q3 compilation was lost in a restart. Ask me again and I will redo it." };
    if (seen.includes("A fork you started has finished")) return { say: "Noted." };
    if (forked) return { say: "On it." };
    forked = true;
    return { call: "Fork", input: { briefs: ["compile the Q3 numbers from the ledger"], background: true } };
  };
  const episode = await runEpisode({
    team: [{ name: "Nova" }], says: [], script, pendingWork,
    drive: async ({ bus, registry, frontId }) => {
      const world = await hostOver({ bus, registry, frontId }, dir, pendingWork, () => ({ scheduled: [], hooked: [] }));
      const first = world.process(pendingWork);
      await first.ask(GROUP, "q1", "Compile the Q3 numbers for the board.");
      await until(() => forkAtWork, "the fork is at work");
      first.die();

      // A new process: its own fork ledger over the same files, the startup sweep (pending-work.ts), then the intake.
      const reborn = new PendingWork(join(dir, "pending-work.jsonl"));
      reborn.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
      const second = world.process(reborn);
      const dropped = await reborn.sweep({
        dropForkAdmissions: () => bus.dropAdmissionsWhere(isForkChild), endForkTurns: () => 0, agentExists: () => true, jobStatus: async () => undefined,
        lastWordsOf: () => undefined, keep(fork, text, settle) { this.deliver(fork.agentId, text, fork.parent, fork.workId, fork.id); settle(); },
        deliver: (agentId, text, conversation, workId, forkReceipt) => bus.deliverSystem(agentId, text, conversation, workId, undefined, undefined, undefined, { forkReceipt }) !== undefined || bus.inboxless,
      });
      assert.equal(dropped.length, 1, "the restart dropped the fork");
      const inGroup = () => world.sent.filter(row => row.chat === GROUP).map(row => row.text);
      await until(() => inGroup().length === 3, "the group was told, and then heard from the agent");
      assert.deepEqual(inGroup()[0], "On it.");
      assert.match(inGroup()[1]!, /后台处理的这件事（“Compile the Q3 numbers for the board\.”）因为主机重启而中断/, "the host says it was lost, in the door's language, naming what was asked");
      assert.equal(inGroup()[2], "The Q3 compilation was lost in a restart. Ask me again and I will redo it.");
      assert.deepEqual(second.intake.list()[0]!.steps.map(step => step.how), ["accepted", "lost", "delivered", "delivered"]);
      assert.equal(second.intake.list()[0]!.open, false);

      // The first process's fork is still held by the scripted model; let it end so the episode can.
      const child = pendingWork.forks!.children(frontId)[0]!.child;
      bus.cancelConversation(frontId, child);
      fork.open();
      await bus.idle();
      assert.equal(inGroup().length, 3, "and nothing more is said to the group for it");
    },
  });
  try { assert.ok(episode); } finally { episode.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});

test("an urgent call while a routine is mid-run: the run makes way within one round, the person is told at once past a spent allowance, a person being answered keeps their turn and is told, and the work cut off goes on afterwards (INV-2643)", { timeout: 60_000 }, async () => {
  const dir = tempDir("agentbox-intake-urgent-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const routine = gate(), person = gate(), alert = gate(), fork = gate();
  const interrupted: string[] = [];
  let routineRounds = 0, personAtWork = false, alertAtWork = false, forkRounds = 0, forked = false;
  const script: Script = async ({ system, messages, opened }) => {
    const seen = JSON.stringify(messages);
    if (/You are a fork/.test(system)) {
      forkRounds += 1;
      if (!seen.includes("something urgent took the agent")) { await fork.held; return { call: "bash", input: { command: "echo auditing" } }; }
      return { say: 'The audit found 3 stale invoices.\nHANDOFF: {"status":"done","reason":"audited"}' };
    }
    if (opened.includes("Disk alert")) { alertAtWork = true; await alert.held;
      if (!JSON.stringify(messages.at(-1)).includes("Routine outcome recorded")) return { call: "ReportRoutineOutcome", input: { outcome: "done" } };
      return { say: "db-1 was at 97%. I cleared the temp files; it is at 61% now." }; }
    if (opened.includes("Queue check")) {
      routineRounds += 1;
      if (routineRounds === 1) return { call: "read_file", input: { path: "/home/box/work/queue" } };
      await routine.held;
      return { say: "Queue is empty." };
    }
    if (seen.includes("A fork you started has finished")) return { say: "The invoice audit is done: 3 stale invoices." };
    if (opened.includes("Audit the invoices")) {
      if (forked) return { say: "On it." };
      forked = true;
      return { call: "Fork", input: { briefs: ["audit the invoices"], background: true } };
    }
    if (opened.includes("Draft the board memo")) { personAtWork = true; await person.held; return { say: "The memo is drafted." }; }
    return { say: "?" };
  };
  const onBusEvent = (event: BusEvent) => { if (event.type === "turn_interrupted") interrupted.push(`${event.conversation}: ${event.reason}`); };
  const episode = await runEpisode({
    team: [{ name: "Nova" }], says: [], script, pendingWork, onBusEvent,
    drive: async ({ bus, registry, frontId }) => {
      const schedule = await every10();
      const queue = { slug: "queue-check", name: "Queue check", path: `${SKILLS}/queue-check/SKILL.md`, schedule, whenIdle: "run" };
      const disk = { slug: "disk-alert", name: "Disk alert", path: `${SKILLS}/disk-alert/SKILL.md`, deliver: GROUP, deliverWhen: "always", urgency: "urgent" };
      const world = await hostOver({ bus, registry, frontId }, dir, pendingWork, () => ({ scheduled: [queue], hooked: [disk] }));
      const host = world.process(pendingWork);
      const inGroup = () => world.sent.filter(row => row.chat === GROUP);

      // The day's allowance of unprompted messages is already spent.
      for (let n = 0; n < PUSHES_PER_DAY; n++) world.pushBudget.admit({ agentId: frontId, chatKey: GROUP, text: "report" });
      // Background work for an earlier request in the group, a routine mid-run, and a person being answered in another chat.
      await host.ask(GROUP, "q1", "Audit the invoices.");
      const child = pendingWork.forks!.children(frontId)[0]!.child;
      await until(() => forkRounds === 1, "the fork is at work");
      await host.scheduler.tick();
      await until(() => routineRounds === 2, "the routine is mid-run, past its first round");
      const asking = host.ask(OTHER, "q2", "Draft the board memo.");
      await until(() => personAtWork, "a person is being answered");
      const before = world.sent.length;

      const fired = await host.scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 97%", "monitor");
      assert.deepEqual(fired, { ok: true });
      await until(() => alertAtWork, "the urgent run started beside everything else");

      // Within one round: the routine's run and the background fork are cut off; the person's turn is not.
      assert.deepEqual(interrupted.sort(), [`${child}: urgent_event`, `${routineConversation("queue-check")}: urgent_event`].sort());
      assert.equal(bus.isActive(frontId, conversationIdFor(OTHER)), true, "the turn that answers a person goes on");
      // The person is told before the urgent work has said anything, past the spent allowance, and so is whoever is being answered.
      await until(() => world.sent.length >= before + 2, "the urgent event was said");
      const said = world.sent.slice(before);
      assert.match(said.find(row => row.chat === GROUP)!.text, /紧急：Disk alert——db-1 disk at 97%。Nova ?正在处理/);
      assert.deepEqual(said.find(row => row.chat === GROUP)!.purpose, { kind: "notice", about: "urgent event: disk-alert", urgent: true, from: frontId }, "not kept waiting for a quiet conversation");
      const other = said.find(row => row.chat === OTHER)!;
      assert.match(other.text, /Nova ?同时在处理一件紧急的事，你这边的回答不受影响/);
      assert.doesNotMatch(JSON.stringify(other), /Disk alert|disk-alert|db-1 disk/);
      assert.equal(alertAtWork && world.sent.every(row => !row.text.includes("cleared the temp files")), true, "all of that before the agent's own turn on it ended");
      const listed = world.exceptions.list().filter(entry => entry.urgent === true && entry.resolvedAt === undefined);
      assert.deepEqual(listed.map(entry => [entry.subject, entry.agent]), [["disk-alert", frontId]], "and it is listed as needing a person");

      // The routine's run ends at its next round and is written down as having made way, not as the routine failing.
      routine.open();
      await until(() => host.scheduler.runs("queue-check", 1)[0]?.outcome !== "running", "the routine's run ended");
      const run = host.scheduler.runs("queue-check", 1)[0]!;
      assert.equal(run.code, SUPERSEDED);
      assert.deepEqual(host.scheduler.held(), [], "nothing is counted toward pausing it");
      assert.equal(world.exceptions.list().some(entry => entry.urgent !== true && entry.subject === "queue-check"), false, "and it is not on the exception list");
      // The fork is held, not read: its record says what it waits on, and nothing is reported for it.
      fork.open();
      await until(() => pendingWork.forks!.children(frontId)[0]!.status === "waiting", "the fork is held");
      assert.equal(pendingWork.forks!.children(frontId)[0]!.waitingFor, "an urgent event took the agent's attention");
      assert.equal(pendingWork.open().length, 1);

      // The urgent work ends: its report goes to the group though the allowance is spent, and the fork goes on from where it was.
      alert.open();
      await world.settled();
      assert.deepEqual(inGroup().at(-1)!.purpose, { kind: "notice", about: "report", urgent: true }, "the urgent routine's own report is what needs a person: not held for the digest");
      assert.match(inGroup().at(-1)!.text, /cleared the temp files/);
      await until(() => inGroup().some(row => row.text === "The invoice audit is done: 3 stale invoices."), "the fork's result reached the group after all");
      assert.equal(forkRounds, 2, "the fork took one more turn, and only one");
      assert.deepEqual(pendingWork.forks!.children(frontId)[0]!.steps.filter(step => step.event === "fork.reported").map(step => step.status), ["done"], "and reported once, as done");

      person.open();
      await asking;
      assert.equal(world.sent.find(row => row.chat === OTHER && row.reply === true)?.text, "The memo is drafted.", "the person's answer arrived whole");
      await bus.idle();

      const events = host.intake.list();
      const alertEvent = events.find(event => event.source === "webhook")!;
      assert.deepEqual([alertEvent.urgency, alertEvent.routine?.slug, alertEvent.replyTo, alertEvent.open], ["urgent", "disk-alert", GROUP, false]);
      assert.deepEqual(alertEvent.steps.map(step => step.how), ["raised", "answered"]);
      assert.match(alertEvent.steps[0]!.detail ?? "", /cut off: .*left running for a person: /);
      assert.equal(world.pushBudget.counts(frontId).held, 0, "nothing about it was put aside for the digest");
    },
  });
  try { assert.ok(episode); } finally { episode.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});

// ── 2026-12-04: an agent paused at its spend line, and the alerts that arrived meanwhile (INV-2694) ───────────────
//
// The situation unattended work started from: the agent is stopped, and that is when its monitor fires. Each call got a
// conflict; with the routine itself switched off or held, not even a line on the record. Nothing told the routine's next
// run that it had missed anything.

test("urgent alerts while the agent is paused at its spend line: each is on the record and its caller is told so, the group is told once past the spent allowance, resuming replays nothing — from a host that restarted in between — and the next alert's run is told what it missed (INV-2694)", { timeout: 60_000 }, async () => {
  const dir = tempDir("agentbox-intake-paused-");
  const pendingWork = new PendingWork(join(dir, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(dir, "fork-events.jsonl"));
  const alertRuns: string[] = [];
  const script: Script = async ({ opened, messages }) => {
    // What the run was sent: the newest thing in its conversation, which keeps the runs before it.
    const sent = messages.findLast(message => message.role === "user")?.content ?? "";
    if (opened.includes("Disk alert")) { if (JSON.stringify(sent).includes("Routine outcome recorded")) return { say: "db-1 is at 61% now. Nothing to clear." };
      alertRuns.push(typeof sent === "string" ? sent : JSON.stringify(sent)); return { call: "ReportRoutineOutcome", input: { outcome: "done" } }; }
    return { say: "?" };
  };
  const episode = await runEpisode({
    team: [{ name: "Nova" }], says: [], script, pendingWork,
    drive: async ({ bus, registry, frontId }) => {
      const disk = { slug: "disk-alert", name: "Disk alert", path: `${SKILLS}/disk-alert/SKILL.md`, deliver: GROUP, deliverWhen: "always", urgency: "urgent" };
      const world = await hostOver({ bus, registry, frontId }, dir, pendingWork, () => ({ scheduled: [], hooked: [disk] }));
      let host = world.process(pendingWork);
      const inGroup = () => world.sent.filter(row => row.chat === GROUP);

      // The day's allowance is spent, and the agent is stopped at its spend line.
      for (let n = 0; n < PUSHES_PER_DAY; n++) world.pushBudget.admit({ agentId: frontId, chatKey: GROUP, text: "report" });
      writePause(registry.dirFor(frontId), { by: "LumenBox (spend limit)", at: new Date().toISOString(), reason: "reached its daily spend line" });

      const calls = [await host.scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 97%", "monitor"), await host.scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 98%", "monitor")];
      for (const call of calls) {
        assert.deepEqual([call.ok, "recorded" in call && call.recorded], [false, true], "a conflict still, and one that says the call is on the record");
        assert.match(!call.ok ? call.reason : "", /^Disk alert did not run: its agent is paused; send it again later\. This call was recorded and nothing ran; it is not run later\.$/);
      }
      await until(() => inGroup().length >= 1, "the group was told");
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(inGroup().length, 1, "once for the two alerts");
      assert.match(inGroup()[0]!.text, /^紧急：Disk alert——db-1 disk at 97%。这件事已经记录，但没有运行；.*怎样恢复： ?Nova is paused by LumenBox \(spend limit\)\. Resume Nova and it takes the next event\.$/);
      assert.deepEqual(inGroup()[0]!.purpose, { kind: "notice", about: "urgent event: disk-alert", urgent: true, from: frontId }, "as what needs a person: not kept waiting for a quiet conversation");
      assert.deepEqual([world.pushBudget.counts(frontId).exempt, world.pushBudget.counts(frontId).held], [1, 0], "past the spent allowance, and not put aside for the digest");
      const listed = () => world.exceptions.list().filter(entry => entry.urgent === true && entry.resolvedAt === undefined);
      assert.deepEqual(listed().map(entry => [entry.subject, entry.agent, entry.attempt]), [["disk-alert", frontId, 2]], "one entry under Needs you for both");
      assert.equal(alertRuns.length, 0, "nothing ran");

      // The host restarts, and a person resumes the agent. Nothing is replayed, and the new process says nothing again.
      host.die();
      host = world.process(pendingWork);
      clearPause(registry.dirFor(frontId));
      await host.scheduler.tick();
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(alertRuns.length, 0, "the alerts it missed start no run: what they said hours ago may not be true now");
      assert.equal(inGroup().length, 1);
      assert.equal(listed().length, 1, "the entry stays until a person dismisses it");

      // The next alert runs, and its run is told — in the host's words, once — how many it missed and why.
      assert.deepEqual(await host.scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 61%", "monitor"), { ok: true });
      await world.settled();
      await bus.idle();
      const runFor = (body: string) => alertRuns.find(opened => opened.includes(body)) ?? "";
      assert.equal(alertRuns.length > 0 && alertRuns.every(opened => opened.includes("db-1 disk at 61%")), true, "the one run is the new alert's");
      assert.match(runFor("61%"), /\[host\] While this routine could not run, 2 urgent events for it arrived, the first at \d{4}-\d\d-\d\d \d\d:\d\dZ: 2 because you were paused by LumenBox \(spend limit\)\./);
      assert.match(runFor("61%"), /none was run then and none is replayed now/);
      assert.doesNotMatch(runFor("61%"), /9[78]%/, "what the missed calls said is not in the run's prompt");
      assert.match(inGroup().at(-1)!.text, /db-1 is at 61% now/);
      assert.deepEqual(await host.scheduler.fireWebhook({ slug: "disk-alert" }, "db-1 disk at 60%", "monitor"), { ok: true });
      await world.settled();
      await bus.idle();
      assert.match(runFor("60%"), /db-1 disk at 60%/);
      assert.doesNotMatch(runFor("60%"), /While this routine could not run/, "a run that follows a run is told nothing");

      // The ledger, as another process reads it.
      const events = world.ledger().filter(event => event.source === "webhook");
      assert.deepEqual(events.map(event => [event.subject, event.steps.map(step => step.how), event.steps.at(-1)!.cause, event.open]), [
        ["db-1 disk at 97%", ["raised", "refused"], "member_paused", false], ["db-1 disk at 98%", ["refused"], "member_paused", false],
        ["db-1 disk at 61%", ["raised", "answered"], undefined, false], ["db-1 disk at 60%", ["raised", "answered"], undefined, false],
      ]);
    },
  });
  try {
    assert.equal(episode.score.refusals.length, 0, episode.score.refusals.join("; "));
  } finally { episode.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});
