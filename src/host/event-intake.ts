/**
 * One intake for what happens (INV-2643, docs/117 §3.3).
 *
 * A question in a group, a call to a routine's URL, a message a listener matched, what a routine found
 * or that it stopped running: each is something that happened, from a source, about something, with
 * somewhere an answer goes and an urgency. Each used to have its own pipe and its own rules. Here they
 * are one thing — an event — taken by one function (`take`), written to one ledger, and handled one
 * of three ways:
 *
 *   1. **Answered now**, in the conversation it belongs to. Nothing here stands in its way; the door
 *      waits on that conversation alone (agents/conversation-idle.ts).
 *   2. **Taken to the background.** The turn that answers hands the work to a fork and ends; what it
 *      says is the acknowledgement, and if it says nothing the host says it. The host — not the model
 *      — remembers where the event came from: when the fork's findings reach the agent, what the agent
 *      says of them is delivered to that same chat or thread. The memory is this ledger, so a restart
 *      keeps it; a fork the restart dropped is said to the asker as lost.
 *   3. **Raised.** An urgent event takes the agent's attention (`raise`): its background work is cut
 *      off until the event's own work is over, the person is told at once past the quiet window and the
 *      daily allowance, and it is listed first under "Needs you".
 *
 * Which of the three is decided by what is declared and by what the answering turn does, never by a
 * second model call: urgency is the source's own word (`urgency:` in a routine's file — the one place
 * it is read is `urgencyOf`, event-urgency.ts), and "taken to the background" is the agent forking with `background`.
 *
 * What an urgent event may cut off, and what it never does (`mayCutOff`, and the bus's own guard):
 *
 *   - a routine's run in its own conversation, and a fork whose parent turn is over (background work);
 *   - never a turn a person opened (the bus refuses, as it does for a priority message) — that person
 *     is told instead; never a fork whose parent turn is still running, which is part of that turn;
 *     never a conversation waiting on a person's approval or answer; never the event's own conversation.
 *
 * A fork that was cut off goes on when the urgent work ends (urgent-hold.ts); a routine's run that was
 * cut off is written down as having made way (`SUPERSEDED`), is not counted as the routine failing, and
 * runs at its next window.
 *
 * An event its routine could not take — switched off, held, `mode: off` or observe, its agent paused — is `refused`
 * with why, and starts nothing. An urgent one is said to a person at the first of a cause and counted after that
 * (`undeliverable`; event-undelivered.ts has the rule and the fold). docs/118 is the long form.
 *
 * An event that started a run is closed by how that run ended, which the run says as a value (`WorkEnd`): `answered`
 * when it was done, `failed` with why when it was not (INV-2845). An urgent one whose turn never started, or which made
 * way for another urgent event, was taken by nobody after its person was told the agent was on it: the person is told
 * that it was not, and it is counted with the events its routine could not take.
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import { type MissedEvents, type Refused, UndeliveredEvents, type Undelivered, undeliveredNote } from "./event-undelivered.ts";
import { SUPERSEDED, type Urgency } from "./event-urgency.ts";
import { readHandoff } from "./fork-handoff.ts";
import { appendLine, type LedgerKind } from "./jsonl.ts";
import { CUT_BY_RESTART, INTERRUPTED, tookNothing } from "./routine-runs.ts";
import { wayOut } from "./routine-stall.ts";

export { type Urgency, urgencyOf } from "./event-urgency.ts";
export { SUPERSEDED };

export type EventSource = "channel" | "webhook" | "listener" | "routine";

/**
 * How an event was handled. `accepted` and `raised` are on the way; the rest close it.
 * `answered` in its own conversation; `silent` when that turn chose to say nothing; `accepted` to the background;
 * `delivered` when the background result reached where it was asked; `lost` when a restart dropped that work and the
 * asker was told; `raised` when it took attention; `refused` when it could not be taken, by its routine or by its agent; `reported` when a
 * routine's own report carried it; `failed` when its turn or run failed.
 */
export type Disposition = "answered" | "silent" | "accepted" | "delivered" | "lost" | "raised" | "refused" | "reported" | "failed";
const CLOSING: readonly Disposition[] = ["answered", "silent", "delivered", "lost", "refused", "reported", "failed"];

export interface EventInput {
  runId?: string;
  source: EventSource;
  agentId: string;
  /** What it is about, in the source's words: the message, the call's body, the finding. Kept short. */
  subject: string;
  /** The conversation the agent's work on it happens in. */
  conversation: string;
  /** Where an answer goes: a chat or a thread key. Absent: the agent's own person, or the admins. */
  replyTo?: string;
  urgency?: Urgency;
  /** The message that carries it to the agent, when it has one: how its own turn is told from later ones. */
  messageId?: string;
  /** The routine it belongs to. */
  routine?: { slug: string; name: string };
  /** Why it could not be taken, when it could not: nothing started for it (event-undelivered.ts). */
  refused?: Refused;
  /** Its words already go to `replyTo` by the source's own path (a routine's report, a stall's notice): raising it does not say them twice. */
  carried?: true;
  /** It is under "Needs you" by an entry of its own (a stall): raising it does not list it twice. */
  listed?: true;
}

export interface IntakeEvent extends Omit<EventInput, "refused" | "carried" | "listed"> {
  id: string;
  at: string;
  urgency: Urgency;
}

/**
 * How the work an event started ended, in the run's own words (schedule.ts `launch`). That path resolves with this
 * whatever happened and never rejects, so the end is read from the value: a run that failed says `result: "failed"`.
 */
export interface WorkEnd { result?: string; code?: string; reason?: string }

/** Reads a run's end off what its promise resolved with. A runner that says nothing ended without failing. */
function workEnd(value: unknown): WorkEnd {
  const said = typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
  const word = (key: string): string | undefined => { const raw = said[key]; return typeof raw === "string" && raw !== "" ? raw : undefined; };
  const result = word("result"), code = word("code"), reason = word("reason");
  return { ...(result !== undefined ? { result } : {}), ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) };
}

/** One thing done about an event. `closes`: nothing more is owed for it. */
export interface EventStep {
  how: Disposition; at: string; detail?: string; forks?: string[]; closes?: true;
  /** On `refused`: the cause as a machine word, since when it stands if the host knows, and who is behind it. On `failed`: the run's own code, when it gave one. */
  cause?: string; from?: string; by?: string;
}

/** An event as the ledger has it: what arrived, every step of how it was handled, and whether it is still open. */
export interface EventRecord extends IntakeEvent {
  steps: EventStep[];
  /** Forks started while it was being answered, and whether each still owes its result to `replyTo`. */
  forks: Record<string, "pending" | "settled">;
  open: boolean;
}

type Line = ({ e: "received" } & IntakeEvent) | ({ e: "step"; id: string } & EventStep) | { e: "fork"; id: string; fork: string; state: "pending" | "settled"; at: string }
  // A routine's undelivered urgent events (event-undelivered.ts): a run that started was told of them, `left` being the ones that
  // arrived after it read; or — in a compacted file — where the count stands.
  | { e: "caught-up"; key: string; at: string; left?: Undelivered } | { e: "undelivered"; fold: Undelivered };

/** What an undelivered urgent event is counted under: its routine. */
export const routineKey = (event: Pick<IntakeEvent, "routine" | "source">): string => event.routine?.slug ?? event.source;

/** The newest events are kept whole and the oldest closed ones fall off; an open event is never dropped. */
export const LEDGER_KIND: LedgerKind = "feed";
const KEEP_CLOSED = 300;
const COMPACT_AT = 3000;
const SUBJECT_CHARS = 300;

type Sent = { delivered: boolean; why?: string };

/** A fork as the intake needs to see it: where it runs, whose turn started it, and how it stands. */
export interface ForkSeen { id: string; agentId: string; parent: string; child: string; status: string }

export interface EventIntakeDeps {
  canYield?(conversation: string, runId: string): boolean;
  executions?: import("./routine-execution.ts").RoutineExecutions;
  /** Where the ledger is kept. Absent: in memory, which is what a unit test wants. */
  path?: string;
  bus: {
    /** Stops this agent's turns the caller selects, never one a person opened; they stay cut off until `until` settles. */
    supersede(agentId: string, select: (conversation: string, runId?: string, origin?: string) => boolean, until: Promise<unknown>): string[];
    isActive(agentId: string, conversation: string): boolean;
    /** The conversations where a person's own turn is in flight. */
    personTurnsOf(agentId: string): string[];
  };
  /** Every fork an agent started (fork-events.ts). */
  forks: (agentId: string) => readonly ForkSeen[];
  /** Resolves once nothing runs or is ready in that conversation. */
  settleIn: (agentId: string, conversation: string) => Promise<void>;
  readTranscript: (agentId: string, conversation: string) => readonly unknown[];
  /** What the agent said in the turns one message opened (reply.ts). */
  replyFor: (agentId: string, messageId: string, conversation: string) => string;
  /** Whether the agent itself told the chat something (Tell) in the turns one message opened: the host does not say it a second time. */
  toldIn?: (agentId: string, messageId: string, conversation: string) => boolean;
  /** A conversation waiting on a person — an approval, a question: never cut off. */
  parked: (agentId: string, conversation: string) => boolean;
  /**
   * Into a chat. `owed`: somebody asked and is waiting — not counted, never held. `urgent`: past the quiet window and
   * the daily allowance, counted as what needs a person.
   */
  toChat: (chatKey: string, text: string, how: { agentId: string; owed?: true; urgent?: true; about: string; eventReceipt?: string }) => Promise<Sent>;
  /** The agent's own person, or the admins, each in their own language, as what needs a person. */
  toPeople: (agentId: string, text: (locale: Locale) => string, about: string) => Promise<Sent>;
  /** Lists an urgent event under "Needs you". `again`: an event already listed, in new words — it is not one more event. */
  needsPerson?: (event: IntakeEvent, text: string, again?: true) => void;
  /** The open page: the same sentence, so what waits is drawn again. */
  onPage?: (event: IntakeEvent, text: string) => void;
  localeOf: (chatKey: string) => Locale;
  nameOf: (agentId: string) => string;
  now?: () => Date;
  log?: (line: string) => void;
}

const cut = (text: string, n = SUBJECT_CHARS): string => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat; };

export class EventIntake {
  private readonly events = new Map<string, EventRecord>();
  /** Channel events whose own turn is still being answered: their forks are not judged until it is over. */
  private readonly answering = new Set<string>();
  /** One settle at a time per event, so a result is delivered once. */
  private readonly settling = new Map<string, Promise<void>>();
  /** The urgent events each routine could not take since it last ran, folded from the ledger's own lines. */
  private readonly undelivered = new UndeliveredEvents();
  private lines = 0;

  constructor(private readonly deps: EventIntakeDeps) {
    if (deps.path !== undefined) this.lines = replay(deps.path, line => this.apply(line));
  }

  private now(): string { return (this.deps.now?.() ?? new Date()).toISOString(); }

  /**
   * The one way in. Writes the event down; an urgent one is raised. `work` is the agent's own work on it, when the
   * source started some — a routine's run — and is what "until the urgent work is over" means. It resolves with how
   * that run ended (`WorkEnd`), and the event is closed by that.
   */
  take(input: EventInput, work?: Promise<unknown>): IntakeEvent {
    const { refused, carried, listed, ...rest } = input;
    const event: IntakeEvent = { ...rest, id: `ev-${randomUUID().slice(0, 12)}`, at: this.now(), subject: cut(input.subject), urgency: input.urgency ?? "normal" };
    this.write({ e: "received", ...event });
    if (refused !== undefined) { this.undeliverable(event, refused); return event; }
    if (event.urgency === "urgent") {
      void this.raise(event, { ...(work !== undefined ? { work } : {}), ...(carried === true ? { carried } : {}), ...(listed === true ? { listed } : {}) })
        .catch(error => this.deps.log?.(`event ${event.id}: ${error instanceof Error ? error.message : String(error)}`));
    }
    if (carried === true) this.step(event.id, "reported");
    else if (work !== undefined) void work.then(workEnd, error => ({ result: "failed", reason: error instanceof Error ? error.message : String(error) })).then(end => this.ended(event, end));
    // What a routine found and reports to no chat is on its own run list, as it was: recorded here, said to nobody.
    else if (event.source !== "channel" && event.urgency !== "urgent") this.step(event.id, "reported", { detail: "on the routine's run list; it reports to no chat" });
    return event;
  }

  /**
   * A message somebody sent the agent, around the turn that answers it. What the turn says goes back by the door as
   * before. If it left work in the background, the event stays open and the host owes its result to the same place;
   * a turn that started such work and said nothing is given the host's own acknowledgement to send.
   */
  async answer<Reply extends string | object>(input: Omit<EventInput, "source">, turn: () => Promise<Reply>): Promise<Reply | string> {
    const event = this.take({ ...input, source: "channel" });
    this.answering.add(event.id);
    let reply: Reply;
    try {
      reply = await turn();
    } catch (error) {
      this.answering.delete(event.id);
      this.step(event.id, "failed", { detail: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    this.answering.delete(event.id);
    const record = this.events.get(event.id)!;
    const running = this.judge(record), pending = Object.keys(record.forks).filter(id => record.forks[id] === "pending");
    if (pending.length === 0) {
      this.step(event.id, typeof reply === "string" ? "answered" : "silent");
      return reply;
    }
    this.step(event.id, "accepted", { forks: pending });
    // After the door has taken the acknowledgement: a fork that already landed must not overtake it.
    if (pending.length > running.length) setImmediate(() => void this.settle(event.id));
    if (typeof reply === "string" && reply.trim() !== "") return reply;
    return input.replyTo !== undefined ? tr("event.accepted", this.deps.localeOf(input.replyTo), { agent: this.deps.nameOf(event.agentId) }) : reply;
  }

  /** A fork's life, as fork-events.ts tells it: only an actual cause can attach a fork, and one that ended owes its result. */
  forkEvent(step: { event: string; id: string; causes?: import("./fork-events.ts").ForkEvent["causes"] }, fork: ForkSeen): void {
    if (step.event === "fork.spawned") {
      const matches = [...this.events.values()].filter(row => row.open && row.source === "channel" && row.agentId === fork.agentId &&
        row.conversation === fork.parent && step.causes?.some(cause => cause.id === row.messageId || (cause.forkReceipt && row.forks[cause.forkReceipt] === "pending")));
      const event = matches[0];
      if (matches.length === 1 && event !== undefined) this.write({ e: "fork", id: event.id, fork: fork.id, state: "pending", at: this.now() });
      return;
    }
    if (step.event !== "fork.merged" && step.event !== "fork.dropped" && step.event !== "fork.cancelled") return;
    const event = [...this.events.values()].find(row => row.open && row.forks[fork.id] === "pending");
    if (event !== undefined && !this.answering.has(event.id)) void this.settle(event.id);
  }

  /**
   * After a restart: every open event is looked at again. A fork the restart dropped is said to the asker as lost, a
   * result that landed while nobody was delivering is delivered, and an event whose own turn was cut off by the
   * restart is closed — its reply is the door's to recover (deliveries.ts), not a second answer from here.
   */
  async recover(): Promise<void> {
    for (const event of [...this.events.values()].filter(row => row.open)) {
      // Its run was cut by the restart: the same ending the run has on its own record (INV-2850). The scheduler says it, once, as that run's failure.
      if (event.source !== "channel") {
        const authority = this.deps.executions;
        const decision = authority?.decision(event.runId);
        if (decision === "active") continue;
        if (decision === "finished" && event.runId) this.ended(event, workEnd(authority?.result(event.runId)));
        else this.step(event.id, "failed", { detail: CUT_BY_RESTART, cause: INTERRUPTED });
        continue;
      }
      if (event.steps.every(step => step.how !== "accepted")) {
        this.judge(event);
        if (Object.values(event.forks).every(state => state === "settled")) { this.step(event.id, "answered", { detail: "its turn ended with a restart" }); continue; }
        this.step(event.id, "accepted", { forks: Object.keys(event.forks).filter(id => event.forks[id] === "pending") });
      }
      await this.settle(event.id).catch(error => this.deps.log?.(`event ${event.id}: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  /**
   * An event that could not be taken (event-undelivered.ts): written down as refused with why, and nothing starts or makes
   * way for it. An urgent one is one of the events its routine could not take since it last ran: a person is told at the
   * first of a cause, with the way out, and each one after updates the entry under "Needs you" and is said to nobody.
   */
  private undeliverable(event: IntakeEvent, why: Refused): void {
    const { deps } = this, urgent = event.urgency === "urgent", key = routineKey(event);
    const first = urgent && !this.undelivered.standing(key, why.code, why.since);
    if (first) this.step(event.id, "raised", {}, false);
    const cause = { cause: why.code, ...(why.since !== undefined ? { from: why.since } : {}), ...(why.by !== undefined ? { by: why.by } : {}) };
    // No `raised` before it: one of a run of them, and a person was told at the first.
    this.step(event.id, "refused", { detail: why.text, ...cause });
    if (!urgent) return;
    const who = deps.nameOf(event.agentId), what = event.routine?.name ?? who, about = `urgent event: ${key}`;
    const way = wayOut({ code: why.code, reason: why.text, ...(why.card !== undefined ? { card: why.card } : {}), ...(why.by !== undefined ? { by: why.by } : {}), ...(why.held === true ? { held: true } : {}) }, who, "takes the next event");
    const text = (locale: Locale): string => tr("event.urgent.undelivered", locale, { what, subject: event.subject, way });
    try { deps.needsPerson?.(event, text("en")); if (first) deps.onPage?.(event, text("en")); } catch (error) { deps.log?.(`event ${event.id}: ${error instanceof Error ? error.message : String(error)}`); }
    if (first) void this.say(event, text, about);
  }

  /**
   * The run an event started is over (INV-2845): `answered` only when the run does not say it failed, else `failed` with
   * why and the run's code. A run that failed is the scheduler's to say (schedule.ts). One that took nothing — its turn
   * never started, or it made way — is said by nobody there, so for an urgent event it is said here, once for a cause as
   * `undeliverable` does, in place of "is on it" under "Needs you", and counted for the routine's next run.
   */
  private ended(event: IntakeEvent, end: WorkEnd): void {
    if (end.result !== "failed") { this.step(event.id, "answered"); return; }
    const why = end.code === SUPERSEDED ? "another urgent event took the agent's attention before it was done" : end.reason ?? "its run failed";
    const unanswered = event.urgency === "urgent" && tookNothing(end.code), key = routineKey(event);
    const first = unanswered && !this.undelivered.standing(key, end.code!, undefined);
    this.step(event.id, "failed", { detail: why, ...(end.code !== undefined ? { cause: end.code } : {}) });
    if (!unanswered) return;
    const { deps } = this, who = deps.nameOf(event.agentId);
    const text = (locale: Locale): string => tr("event.urgent.unanswered", locale, { what: event.routine?.name ?? who, agent: who, subject: event.subject, why });
    // Listed when it was raised as "is on it": the same event in the words that are true now, not a second one (INV-2855).
    try { deps.needsPerson?.(event, text("en"), true); if (first) deps.onPage?.(event, text("en")); } catch (error) { deps.log?.(`event ${event.id}: ${error instanceof Error ? error.message : String(error)}`); }
    if (first) void this.say(event, text, `urgent event: ${key}`);
  }

  /**
   * What a routine's run is told of the urgent events it could not take, read as that run is prepared: empty when there
   * were none. Reading clears nothing (INV-2855). The run calls `taken` once its turn has started, and only then are they
   * counted from nothing — less the ones that arrived after it read, which its prompt did not have.
   */
  missed(slug: string): MissedEvents {
    const reading = this.undelivered.read(slug);
    return {
      note: undeliveredNote(reading?.told),
      taken: () => {
        if (reading === undefined || !this.undelivered.taken(reading)) return;
        this.write({ e: "caught-up", key: slug, at: this.now(), ...(reading.later !== undefined ? { left: reading.later } : {}) });
      },
    };
  }

  /** An urgent event, said now: to its chat, else its agent's own person or the admins — as what needs a person, never held. */
  private async say(event: IntakeEvent, text: (locale: Locale) => string, about: string): Promise<void> {
    const { deps } = this;
    const sent = await (event.replyTo !== undefined ? deps.toChat(event.replyTo, text(deps.localeOf(event.replyTo)), { agentId: event.agentId, urgent: true, about }) : deps.toPeople(event.agentId, text, about))
      .catch((error: unknown) => ({ delivered: false, why: error instanceof Error ? error.message : String(error) }));
    if (!sent.delivered) deps.log?.(`event ${event.id}: urgent, and nobody was told (${sent.why ?? "no reason given"})`);
  }

  /** The ledger: every event still known and how it was handled, newest last. */
  list(): EventRecord[] { return [...this.events.values()]; }
  get(id: string): EventRecord | undefined { return this.events.get(id); }

  /** The chat an agent's conversation answers to, as the last message taken from it said. */
  chatOf(agentId: string, conversation: string): string | undefined {
    return [...this.events.values()].findLast(row => row.source === "channel" && row.agentId === agentId && row.conversation === conversation)?.replyTo;
  }

  /** Whether an urgent event may cut off the turn in flight in this conversation. The bus adds its own rule: never a turn a person opened. */
  mayCutOff(event: Pick<IntakeEvent, "agentId" | "conversation">, conversation: string, runId?: string, origin?: string): boolean {
    if (conversation === event.conversation || this.deps.parked(event.agentId, conversation)) return false;
    if (runId) return this.deps.canYield?.(conversation, runId) === true;
    if (origin !== "host:fork") return false;
    // A fork is background work once the turn that started it is over; while that turn runs, the fork is part of it.
    const fork = this.deps.forks(event.agentId).find(row => row.child === conversation && row.status === "running");
    return fork !== undefined && !this.deps.bus.isActive(event.agentId, fork.parent);
  }

  /**
   * The third way: the event takes the agent's attention, and the person's. Background work makes way for the work the
   * event started; the person is told now, past the quiet window and the daily allowance, and it is listed under "Needs
   * you" — unless the source says it and lists it itself (`carried`, `listed`). A person the agent is answering
   * elsewhere keeps their turn and is told why the agent is also busy.
   */
  private async raise(event: IntakeEvent, with_: { work?: Promise<unknown>; carried?: true; listed?: true }): Promise<void> {
    const { deps } = this, who = deps.nameOf(event.agentId), what = event.routine?.name ?? who;
    // Nothing is cut off for an event the agent starts no work on: there is nothing to make way for.
    const stopped = with_.work === undefined ? [] : deps.bus.supersede(event.agentId, (conversation, id, origin) => this.mayCutOff(event, conversation, id, origin), with_.work.catch(() => {}));
    const answering = with_.work === undefined ? [] : deps.bus.personTurnsOf(event.agentId).filter(conversation => conversation !== event.conversation);
    const detail = [stopped.length > 0 ? `cut off: ${stopped.join(", ")}` : "", answering.length > 0 ? `left running for a person: ${answering.join(", ")}` : ""].filter(Boolean).join("; ");
    // An event nothing else will close — nothing started or reported for it — is over once it is said.
    this.step(event.id, "raised", { detail }, with_.work === undefined && with_.carried !== true);
    const text = (locale: Locale): string => tr(with_.work !== undefined ? "event.urgent" : "event.urgent.said", locale, { what, agent: who, subject: event.subject });
    const about = `urgent event: ${event.routine?.slug ?? event.source}`;
    if (with_.listed !== true) {
      try { deps.needsPerson?.(event, text("en")); deps.onPage?.(event, text("en")); } catch (error) { deps.log?.(`event ${event.id}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (with_.carried !== true) await this.say(event, text, about);
    for (const chat of new Set(answering.map(conversation => this.chatOf(event.agentId, conversation)))) {
      if (chat === undefined || chat === event.replyTo) continue;
      const meanwhile = tr("event.urgent.meanwhile", deps.localeOf(chat), { agent: who });
      await deps.toChat(chat, meanwhile, { agentId: event.agentId, urgent: true, about: "concurrent work" }).catch(() => undefined);
    }
  }

  /** Which of an event's forks are still at work. One that ended inside the answering turn — joined, its findings in the reply — owes nothing. */
  private judge(event: EventRecord): string[] {
    const forks = this.deps.forks(event.agentId), running: string[] = [];
    for (const id of Object.keys(event.forks)) {
      if (event.forks[id] !== "pending") continue;
      const fork = forks.find(row => row.id === id);
      if (fork !== undefined && (fork.status === "running" || fork.status === "waiting")) { running.push(id); continue; }
      if (fork !== undefined && (fork.status !== "dropped" && this.wakeTurns(event, id).length === 0)) this.write({ e: "fork", id: event.id, fork: id, state: "settled", at: this.now() });
    }
    return running;
  }

  /** The messages that told the agent about a fork after the turn that started it: its findings arriving late, or word that it was dropped. */
  private wakeTurns(event: EventRecord, forkId: string): string[] {
    return (this.deps.readTranscript(event.agentId, event.conversation) as { role?: string; causedBy?: readonly string[]; forkReceipts?: { id: string; message: string }[] }[])
      .flatMap(entry => entry.role === "user" ? (entry.forkReceipts ?? []).flatMap(r =>
        r.id === forkId && r.message !== event.messageId && entry.causedBy?.includes(r.message) ? [r.message] : []) : []);
  }

  /** Delivers what an event's finished forks came to, each once, to where the event came from. */
  private settle(id: string): Promise<void> {
    const run = (this.settling.get(id) ?? Promise.resolve()).then(() => this.settleNow(id)).catch(error => this.deps.log?.(`event ${id}: ${error instanceof Error ? error.message : String(error)}`));
    this.settling.set(id, run);
    return run;
  }

  private async settleNow(id: string): Promise<void> {
    const event = this.events.get(id), { deps } = this;
    if (event === undefined || !event.open) return;
    const who = deps.nameOf(event.agentId);
    const send = (text: string, about: string, forkId: string, kind: "lost" | "result"): Promise<Sent> =>
      (event.replyTo !== undefined ? deps.toChat(event.replyTo, text, { agentId: event.agentId, owed: true, about, eventReceipt: JSON.stringify([event.id, forkId, kind]) }) : deps.toPeople(event.agentId, () => text, about))
        .catch((error: unknown) => ({ delivered: false, why: error instanceof Error ? error.message : String(error) }));
    const locale = event.replyTo !== undefined ? deps.localeOf(event.replyTo) : "en";
    for (const forkId of Object.keys(event.forks)) {
      if (event.forks[forkId] !== "pending") continue;
      if (event.steps.some(step => step.how === "delivered" && step.forks?.includes(forkId))) {
        this.write({ e: "fork", id, fork: forkId, state: "settled", at: this.now() });
        continue;
      }
      const fork = deps.forks(event.agentId).find(row => row.id === forkId);
      if (fork !== undefined && (fork.status === "running" || fork.status === "waiting")) continue;
      const dropped = fork === undefined || fork.status === "dropped";
      // Said before the agent's own turn on it: the fact is the host's, whatever the agent then makes of it.
      if (dropped && !event.steps.some(step => step.how === "lost" && step.forks?.includes(forkId))) {
        const sent = await send(tr("event.lost", locale, { agent: who, subject: event.subject }), `lost work: ${event.id}`, forkId, "lost");
        if (!sent.delivered) { deps.log?.(`event ${id}: its work was lost and the asker could not be told (${sent.why ?? "no reason given"}); kept for the next start`); continue; }
        this.step(id, "lost", { forks: [forkId] }, false);
      }
      // What the agent says of the findings is the result: wait for the turn they opened.
      await deps.settleIn(event.agentId, event.conversation);
      const wake = this.wakeTurns(event, forkId);
      // The agent carried the result to the chat by its own hand in that turn: delivered, and not said twice.
      if (wake.some(messageId => deps.toldIn?.(event.agentId, messageId, event.conversation) === true)) {
        this.step(id, "delivered", { forks: [forkId], detail: "the agent told the chat itself" }, false);
        this.write({ e: "fork", id, fork: forkId, state: "settled", at: this.now() });
        continue;
      }
      const said = wake.map(messageId => deps.replyFor(event.agentId, messageId, event.conversation).trim()).filter(Boolean).join("\n\n");
      const fallback = (): string => {
        if (dropped || fork === undefined || fork.status === "cancelled") return "";
        const said = deps.readTranscript(event.agentId, fork.child) as { role?: string; kind?: string; text?: string }[];
        return readHandoff(said.findLast(entry => entry.role === "assistant" && entry.kind === undefined && typeof entry.text === "string")?.text ?? "").body.trim();
      };
      const result = said !== "" ? said : fallback();
      if (result !== "") {
        const sent = await send(result, `result: ${event.id}`, forkId, "result");
        if (!sent.delivered) { deps.log?.(`event ${id}: its result did not reach ${event.replyTo ?? "anybody"} (${sent.why ?? "no reason given"}); kept for the next start`); continue; }
        this.step(id, "delivered", { forks: [forkId] }, false);
      }
      this.write({ e: "fork", id, fork: forkId, state: "settled", at: this.now() });
    }
    // Work the agent started while reading those findings is this event's too, and keeps it open.
    if (Object.values(event.forks).every(state => state === "settled")) {
      const last = event.steps.findLast(step => step.how === "delivered" || step.how === "lost");
      this.step(id, last?.how ?? "answered", { detail: last === undefined ? "its background work ended with nothing to deliver" : "all of its background work is accounted for" }, true);
    }
  }

  private step(id: string, how: Disposition, more: Pick<EventStep, "detail" | "forks" | "cause" | "from" | "by"> = {}, closes = CLOSING.includes(how)): void {
    const event = this.events.get(id);
    if (event === undefined || !event.open) return;
    const { detail: said, ...rest } = more, detail = said !== undefined && said !== "" ? { detail: cut(said) } : {};
    this.write({ e: "step", id, how, at: this.now(), ...detail, ...rest, ...(closes ? { closes: true as const } : {}) });
  }

  private apply(line: Line): void {
    if (line.e === "caught-up") { this.undelivered.end(line.key, line.left); return; }
    if (line.e === "undelivered") { this.undelivered.restore(line.fold); return; }
    const event = applyLine(this.events, line);
    if (event === undefined || line.e !== "step") return;
    // What its routine could not take, and what a run started for it never took: both are events nobody acted on.
    if ((line.how === "refused" || (line.how === "failed" && tookNothing(line.cause))) && line.cause !== undefined && event.urgency === "urgent") {
      this.undelivered.note(routineKey(event), { at: line.at, code: line.cause, reason: line.detail ?? "", ...(line.from !== undefined ? { from: line.from } : {}), ...(line.by !== undefined ? { by: line.by } : {}) });
    }
  }

  private write(line: Line): void {
    this.apply(line);
    if (this.deps.path === undefined) return;
    try {
      mkdirSync(dirname(this.deps.path), { recursive: true });
      appendLine(this.deps.path, JSON.stringify(line));
      this.lines += 1;
      if (this.lines > COMPACT_AT) this.compact();
    } catch (error) {
      this.deps.log?.(`events: cannot write ${this.deps.path} (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  /** Keeps every open event and the newest closed ones, each whole: a step without its event would be unreadable. */
  private compact(): void {
    const all = [...this.events.values()], closed = all.filter(event => !event.open).slice(-KEEP_CLOSED);
    const kept = all.filter(event => event.open || closed.includes(event));
    this.events.clear();
    const lines: string[] = [];
    for (const { steps, forks, open, ...event } of kept) {
      this.events.set(event.id, { ...event, steps, forks, open });
      lines.push(JSON.stringify({ e: "received", ...event }));
      for (const [fork, state] of Object.entries(forks)) lines.push(JSON.stringify({ e: "fork", id: event.id, fork, state, at: event.at }));
      for (const step of steps) lines.push(JSON.stringify({ e: "step", id: event.id, ...step }));
    }
    // The count of what each routine could not take is its own line: the events it was folded from may have fallen off,
    // and the ones kept must not be counted a second time when this file is read back.
    for (const key of new Set(kept.filter(event => event.urgency === "urgent" && event.steps.some(step => step.cause !== undefined)).map(routineKey))) lines.push(JSON.stringify({ e: "caught-up", key, at: this.now() }));
    for (const fold of this.undelivered.all()) lines.push(JSON.stringify({ e: "undelivered", fold }));
    const temp = `${this.deps.path!}.${process.pid}.tmp`;
    writeFileSync(temp, lines.length > 0 ? `${lines.join("\n")}\n` : "", "utf8");
    renameSync(temp, this.deps.path!);
    this.lines = lines.length;
  }
}

/** An event's line onto the events it belongs to; the event it touched. */
function applyLine(events: Map<string, EventRecord>, line: Exclude<Line, { e: "caught-up" | "undelivered" }>): EventRecord | undefined {
  if (line.e === "received") { const { e: _e, ...event } = line, record = { ...event, steps: [], forks: {}, open: true }; events.set(event.id, record); return record; }
  const event = events.get(line.id);
  if (event === undefined) return undefined;
  if (line.e === "fork") { event.forks[line.fork] = line.state; return event; }
  const { e: _e, id: _id, ...step } = line;
  event.steps.push(step);
  if (step.closes === true) event.open = false;
  return event;
}

/** Each line of a ledger file, in order; how many there were. A torn line costs one step, never the event. */
function replay(path: string, apply: (line: Line) => void): number {
  if (!existsSync(path)) return 0;
  let lines = 0;
  for (const text of readFileSync(path, "utf8").split("\n")) {
    if (text.trim() === "") continue;
    lines += 1;
    try { apply(JSON.parse(text) as Line); } catch { /* a torn line: one step lost, the event stays */ }
  }
  return lines;
}

/** The ledger as its file holds it, by the rules the intake replays it with: for a reader with no running host (`agentbox events`). */
export function readEventLedger(path: string): EventRecord[] {
  const events = new Map<string, EventRecord>();
  replay(path, line => { if (line.e !== "caught-up" && line.e !== "undelivered") applyLine(events, line); });
  return [...events.values()];
}

/** A channel message through the intake when the host has one, and straight to its turn when it has none (a test, a host with no doors yet). */
export function answerEvent<Reply extends string | object>(
  intake: Pick<EventIntake, "answer"> | undefined,
  asked: Omit<EventInput, "source" | "messageId"> & { messageId?: string | undefined },
  turn: () => Promise<Reply>
): Promise<Reply | string> {
  if (intake === undefined) return turn();
  const { messageId, ...input } = asked;
  return intake.answer({ ...input, ...(messageId !== undefined ? { messageId } : {}) }, turn);
}
