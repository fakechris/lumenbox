import { isBareContinue } from "../channels/commands.ts";
import { afterPreemption, isSideWork, SIDE_LANE, SIDE_SPENT_REASON, sideBatch } from "./side-work.ts";
import { TurnCustody } from "./turn-custody.ts";
import { TurnExits, unfinishedNote, type StartedTurn } from "./turn-exit.ts";
import { settleLeftRunning } from "./unopened-turn.ts";
import { BEGIN_ATTEMPTS, causeOf, COMPLETED, failed, unhandled, type Delivery, type InterruptedBy, type NotStarted, type TurnOutcome } from "./turn-outcome.ts";
import { messageWorkId, WorkAttention, personMessage, peerWorkConversation, type WorkStamp } from "./work-attention.ts"; import { atRequest, lateResult, noticeOptions, unfinishedFor } from "./late-result.ts";
import { validateExecution, type Admission } from "./execution-ref.ts";
import { issuedHere } from "./principal-root.ts";
import type { Lane } from "./admission-options.ts";
import { recoverAdmission, type RecoveryStop } from "./recovery-identity.ts";
import { canShareTurn, samePerson, type InboundMessage } from "./admitted-message.ts";
import { requestInterrupt, type ActiveTurn, type CurrentTurn } from "./active-turn.ts";
import { InFlight, workerKey } from "./in-flight.ts";
export type { InboundMessage } from "./admitted-message.ts";
export type { Lane } from "./admission-options.ts";
/**
 * Agent-to-agent messaging.
 *
 * The model here is texting, not RPC: `send` delivers the message, wakes the
 * recipient, and returns an acknowledgement immediately. A reply, if there is
 * one, arrives later as its own inbound message that wakes the original sender on
 * a fresh turn. Nothing blocks waiting for a response, so two agents can never
 * deadlock on each other.
 *
 * Turns are serialized per agent and conversation by an exclusive-run queue: one turn at
 * a time in a conversation, so its transcript has a single writer; conversations run side by side.
 */
import { randomUUID } from "node:crypto";
import { afterCommit, onRollback, transaction } from "../host/control-store.ts";
import { batchLimitsFrom, boundBatch } from "./turn-batch.ts";
import type { Inbox } from "./inbox.ts";
import { readPause } from "./pause.ts";
import { SEND_NOW, TurnInterrupt } from "./step-interrupt.ts";
import type { BusEvent, PausedChain } from "./bus-event.ts";
export type { BusEvent, PausedChain } from "./bus-event.ts";
import { AgentNotFoundError, clampMessage, MAIN_CONVERSATION, type AgentRecord, type AgentRegistry } from "./registry.ts";
import { chooseLane, laneOf, SYSTEM_SENDER } from "./lanes.ts";
import { isolated, Notifier } from "../host/notifier.ts";
import { withdrawReceipt } from "./job-receipt.ts";
export const AGENT_MESSAGE_MAX_LENGTH = 8000;
/** How long an identical agent-to-agent message counts as a repeat. */
export const DUPLICATE_SEND_WINDOW_MS = 10 * 60_000;

export { AGENT_WAKE_CUE, chooseLane, laneOf, SYSTEM_SENDER } from "./lanes.ts";

/**
 * Teammate chain budget (INV-1277): the most turns a conversation may bounce between agents
 * with no person in it before the bus stops the next send. Three is one round trip and a
 * reply; the 2026-10-19 loop (38 messages, Bob at 370 tool calls) would have stopped at the
 * fourth. Overridable per installation.
 */
export function teammateHopBudget(): number {
  const raw = Number(process.env.AGENTBOX_TEAMMATE_HOPS ?? 3);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 3;
}

/**
 * Runs one turn for an agent, and returns how it ended (INV-2850): the bus decides what becomes of the turn's
 * messages from that value, and from nothing else: a runner always returns one. One that throws failed.
 */
export type TurnRunner = (
  agent: AgentRecord,
  inbound: readonly InboundMessage[],
  signal: AbortSignal,
  conversation: string,
  acknowledge: () => void,
  turn: Pick<StartedTurn, "turnId" | "executionId">
) => Promise<TurnOutcome>;

/**
 * The unit of serialization: one agent within one conversation.
 *
 * Turns for the *same* agent-and-conversation run one at a time (a conversation's
 * transcript has a single writer, always). Turns for the same agent in *different*
 * conversations run concurrently — that is the whole of what makes an agent's outside
 * chats not block its team-room work, and vice versa. A worker instance, in the
 * framework's terms, is one running turn keyed like this.
 */

/** The agent a worker key belongs to: everything before the NUL (INV-1551; the space it was read with was never there). */
/** A queue entry: the message as the record has it, and the admission it is found by. Nothing of an older copy survives. */
const queued = (message: InboundMessage, admission: number): InboundMessage & { admission: number } => ({ ...message, admission });
const readOnlyText = (fromName: string, text: string): string =>
  `From ${fromName}: a result kept for you to read. The work it belongs to is not yours to continue now — it ended, moved on, or your part in it was already given back — so nothing is asked of you and nothing runs under it.\n\n${text}`;
function agentOfKey(key: string): string {
  return key.slice(0, key.indexOf("\0"));
}

/** The work a person's message belongs to, prepared at admission: the message stamped, or the refusal of the work's own state. */
interface UserWork {
  prepare(agent: string, message: InboundMessage): { message: InboundMessage; duplicate?: boolean; admission?: number } | NotStarted;
  committed(message: InboundMessage, seq: number | undefined): void;
}

interface Unattended { told: boolean; took?: string[]; batch?: Set<string> }
/** What one pass through the exclusive section has got to: the messages it took, and the turn it started. */
interface OpeningTurn { inbound: InboundMessage[]; custody?: TurnCustody; started?: StartedTurn; /** The id it was opened under in the work attention. */ opened?: string }

/** A message a running turn may absorb at a round boundary: the user's, and not a kickoff. */
function isSteering(message: InboundMessage): boolean { return message.fromId === "user" && message.steerable !== false; }
export class AgentBus {
  /** Recent sends per sender→recipient, for the repeat check in `send`. */
  private readonly recentSends = new Map<string, { text: string; at: number; scope: string }[]>();
  /** Chains the budget stopped, keyed sender→recipient; cleared when a person-opened turn sends. */
  private readonly paused = new Map<string, PausedChain>();
  private readonly pending = new Map<string, InboundMessage[]>(); readonly batchLimits = batchLimitsFrom(); // how much one turn takes (INV-1572)
  /** Tail of each (agent, conversation) serialized turn chain, by workerKey. Never rejects. */
  private readonly chains = new Map<string, Promise<void>>();
  /** The turns in flight (in-flight.ts): written by `exits` alone, at a turn's start and at its one exit; read here by the key a turn is serialised on. */
  readonly flight = new InFlight();
  private get active(): ReadonlyMap<string, ActiveTurn> { return this.flight.byQueue; }
  /** Worker loops already running, by workerKey, so a burst collapses into one turn. */
  private readonly wakeScheduled = new Map<string, Set<string>>();
  /**
   * Who is waiting to hear that steering arrived, by workerKey.
   *
   * A running turn parked inside a long tool call — a fork join, most of all — cannot see
   * the queue it would read at its next round boundary. This is how it is woken instead
   * of waiting the join out (R8's second boundary condition).
   */
  private readonly steeringListeners = new Map<string, Notifier<void>>();
  private readonly exits: TurnExits;

  constructor(
    private readonly registry: AgentRegistry,
    private readonly runTurn: TurnRunner,
    private onEvent: (event: BusEvent) => void = () => {},
    /** Durable custody of accepted work until the turn ledger takes over. */
    private readonly inbox: Inbox<InboundMessage> | undefined = undefined,
    /** The runner acknowledges only after its recovery ledger has taken custody. */
    private readonly deferredStart = false,
    private readonly admitMessage?: (agentId: string, message: InboundMessage) => InboundMessage,
    readonly workAttention?: WorkAttention, private readonly userWork?: UserWork
  ) { this.onEvent = isolated(onEvent, error => console.error(`[bus] an event listener failed: ${String(error)}`)); this.exits = new TurnExits(this.onEvent, this.flight); if (workAttention && inbox) workAttention.retire = asks => this.retireAsks(asks);
    // A turn taking a message is one commit, made by the inbox: what the work attention records of it is written there (`WorkAttention.taken`).
    if (workAttention && inbox) inbox.onStart = (seq, turn, kept) => { const message = kept ?? this.taking.get(seq); this.taking.delete(seq); if (message) workAttention.taken(message, turn); }; } // told in isolation: a failing listener fails no turn (INV-2848)

  resourcePause: (agentId: string) => ReturnType<typeof readPause> = () => undefined;
  /** Who said each message a turn starts on, as the host knows it (heard-record.ts, INV-1845). */
  heard?: import("./heard-record.ts").HeardRecord;
  resourceAllowed: (message: InboundMessage) => boolean = () => true;
  snapshot() { return { running: [...this.active.entries()].map(([key, row]) => ({ agentId: agentOfKey(key), conversation: key.slice(key.indexOf("\0") + 1), workId: row.workId })), queued: [...this.pending.entries()].flatMap(([agentId, rows]) => rows.map(message => ({ agentId, message }))) }; }
  /** Part of a stop's unit of work: what is still waiting for the stopped request closes with it, found from the record.
   *  The queues let go of it once the stop has committed, by asking the record what is still waiting. */
  closeStopped(ended: { id: string; sourceMessages?: readonly string[] }): void {
    transaction(() => { this.inbox?.dropStopped(ended.id, ended.sourceMessages ?? [ended.id], message => !!this.workAttention?.cancelledMessage(message)); });
    afterCommit(() => this.syncQueues(), true);
  }
  discardRevoked(): void { for (const id of this.pending.keys()) this.dropStaleWork(id); }
  private ownFrom: number | undefined; // the first admission this process made
  /** Set by a host that is still recovering (start-gate.ts, INV-2852): no turn runs before it resolves, and what is admitted meanwhile stays queued. */ holdUntil?: Promise<unknown>;
  recoveryStopped?: RecoveryStop;
  private inboxReplayed = false;
  /** Requeue unstarted admissions once at startup, retaining their original owner. */
  recover(): number {
    const pending = this.inbox?.pending() ?? [];
    let restored = 0;
    for (const item of pending) {
      if (this.registry.tryGet(item.agentId) === undefined) continue;
      // What this process admitted is already in its hands — queued, or taken by a turn that has not acknowledged it yet (a note the startup sweep delivered): replayed, it would run twice.
      if (this.ownFrom !== undefined && item.seq >= this.ownFrom) continue;
      if(!this.resourceAllowed(item.message) || this.workAttention?.cancelledMessage(item.message)){this.inbox?.drop(item.seq);this.endNotices([item.message],"interrupted");continue;}
      const queue = this.pending.get(item.agentId) ?? [];
      const verified = recoverAdmission(item, this.inbox, this.workAttention, this.recoveryStopped);
      if (!verified) { this.endNotices([item.message], "interrupted"); continue; }
      this.workAttention?.kept(verified, item.agentId);
      if (verified.jobBatch && verified.work) for (const receipt of verified.jobBatch.receipts) this.workAttention?.job(verified.work, receipt.jobId, "receipt", verified.id); // kept before the process ended: what it asks or ends is recorded from it (delegations.ts)
      const prepared=this.userWork?.prepare(item.agentId,verified);
      if (prepared && "how" in prepared) { this.inbox?.drop(item.seq, prepared.code); continue; } // its work refuses it now: not replayed, and said why
      const message=prepared?.message??verified;
      this.userWork?.committed(message,item.seq);
      const twin = queue.findIndex(row => row.id === message.id); // one message, two rows: a requeue cut before its old row was dropped. The newer row is the message; the older is settled as that drop would have (INV-3511).
      if (twin >= 0) { this.inbox?.drop(queue[twin]!.admission, "requeued", item.seq); queue[twin] = { ...message, admission: item.seq }; continue; }
      queue.push({ ...message, admission: item.seq });
      this.pending.set(item.agentId, queue); restored += 1;
    }
    for (const agentId of this.pending.keys()) void this.wake(agentId);
    this.inboxReplayed = true;
    return restored;
  }

  /**
   * Delivers a message to another agent and wakes it.
   *
   * Returns the acknowledgement string the sending agent sees as its tool result.
   */
  /** The chains the budget stopped and nobody has cleared, oldest first. */
  pausedChains(): PausedChain[] {
    return [...this.paused.values()].sort((a, b) => a.at.localeCompare(b.at));
  }

  /** PROTOTYPE (INV-3508): membership, the kept message and the delegation record commit together when a control store is open. */
  send(input: Parameters<AgentBus["sendOnce"]>[0]): string {
    return transaction(() => {
      // One message that answers asks made under different delegations goes back once for each: each lot is kept, settled
      // and stood on apart, and none borrows another's standing.
      const lots = input.work ? this.workAttention?.returnGroups(input.work, input.fromId, input.toId, input.answering) ?? [] : [];
      if (lots.length < 2) return this.sendOnce(input);
      return lots.map(answering => this.sendOnce({ ...input, answering, only: true })).at(-1)!;
    });
  }
  sendOnce(input: {
    fromId: string;
    toId: string;
    text: string;
    priority?: boolean;
    work?: WorkStamp; expectResult?: boolean; childScope?: InboundMessage["childScope"];
    /** The sending turn was one somebody asked for (turn-standing.ts). */
    asked?: boolean;
    relayed?: boolean;
    answering?: readonly string[]; // the messages the sending turn was answering: what it sends back settles those delegations and no other (delegations.ts)
    /** `answering` is the whole of what this answers: the delegation the stamp names is not added to it (one lot of several, `send`). */
    only?: boolean;
    /** Chain budget (INV-1277). Zero for a person, otherwise one more than the inbound hop count. */
    hops?: number;
  }): string {
    const text = clampMessage(input.text ?? "", AGENT_MESSAGE_MAX_LENGTH);
    if (text.length === 0) return "Message was empty; nothing was sent.";
    if (input.toId === input.fromId) {
      return "An agent can't message itself. Reply to the user instead, or pick a different target id.";
    }

    const target = this.registry.tryGet(input.toId);
    if (!target) return `No agent found with id ${input.toId}.`;

    const sender = this.registry.tryGet(input.fromId);
    const fromName = sender?.profile.name ?? input.fromId;
    const priority = input.priority ?? false;

    // Duplicate suppression applies only within one admitted request and one delivery mode.
    const recentKey = `${input.fromId}→${input.toId}`;
    const now = Date.now();
    const recent = (this.recentSends.get(recentKey) ?? []).filter(entry => now - entry.at < DUPLICATE_SEND_WINDOW_MS);
    const scope = JSON.stringify([input.work?.id, input.work?.generation, input.work?.epoch, input.childScope, input.expectResult !== false, priority, input.relayed === true, input.answering]);
    const repeat = recent.find(entry => entry.text === text && entry.scope === scope);
    if (repeat !== undefined) {
      this.recentSends.set(recentKey, recent);
      return (
        `Not sent: you sent ${target.profile.name} this exact message ${Math.max(1, Math.round((now - repeat.at) / 60_000))} ` +
        `minute(s) ago and it is queued or delivered. Wait for their reply, or say something new.`
      );
    }

    // Hop count limits a relay. It says nothing about the author of a new admission.
    const hops = input.hops ?? 0;
    if (hops > teammateHopBudget()) {
      const record: PausedChain = { fromId: input.fromId, fromName, toId: target.id, toName: target.profile.name, hops, at: new Date().toISOString() };
      this.paused.set(recentKey, record);
      this.onEvent({ type: "chain_paused", ...record });
      return (
        `Not sent: this exchange has gone ${hops} turns between agents with no person in it, which is the limit. ` +
        `Stop here. Write what you have and what is undecided as your reply, so the person sees it; they will ` +
        `bring ${target.profile.name} back in if they want to. Do not message anyone else about it either.`
      );
    }

    const expectsResult = input.expectResult !== false;
    // What answers a delegation the request still has open is neither a new delegation nor a new wait, so it is asked first; set aside, the request is kept it as a notice (late-result.ts).
    const back = input.work ? this.workAttention?.returning(input.only ? { ...input.work, delegation: undefined } : input.work, input.fromId, target.id, input.answering) : undefined, late = back?.aside && back.work.owner === target.id ? back : undefined;
    const targetWork = back ? undefined : this.workAttention?.get(target.id, MAIN_CONVERSATION), id = randomUUID();
    if (expectsResult && targetWork && targetWork.status !== "answered" && targetWork.id !== input.work?.id && targetWork.awaiting.includes(input.fromId)) return "Not sent: that member is already waiting for your result. A return dependency would deadlock; finish or send the result without requesting another reply.";
    const work = late ? undefined : back ? back.work : input.work ? this.workAttention?.link(input.work, input.fromId, target.id, false) : undefined;
    if (input.work && !work && !late) return "Not sent: the originating user work is no longer current or this sender was not admitted to it.";
    // What the one asked stands on is this ask and no other: its stamp names it, here and in what its turn descends from.
    // Anything else carries the sender's own standing, so whoever reads it can still tell that the sender had one.
    const asking = !back && !late && !!work && work.owner !== target.id;
    const stamped = work && !back ? { ...work, ...(asking ? { delegation: id, ...(input.work?.delegation && input.fromId !== work.owner ? { parent: input.work.delegation } : {}) } : input.work?.delegation ? { delegation: input.work.delegation } : {}) } : work;
    const message: InboundMessage = late ? lateResult(late.work, id, SYSTEM_SENDER, late.settles, fromName, text) : {
      execution: { kind: "derived", source: "peer", id: work?.id ?? input.childScope?.routineParent?.runId ?? input.childScope?.lineage?.id ?? input.childScope?.workId ?? input.fromId },
      admissionKind: expectsResult ? "peer-request" : "peer-notice",
      ...(stamped ? { work: stamped } : {}), ...(!expectsResult ? {informational: true as const} : {}), ...(input.asked === true ? { asked: true as const } : {}),
      ...(work?.owner === target.id ? { conversation: work.conversation } : {}),
      ...(input.childScope ? { childScope: back ? atRequest(input.childScope, back.work) : stamped ? atRequest(input.childScope, stamped) : input.childScope, steerable: false } : {}), ...(back ? { settles: back.settles } : {}), ...(back?.progress ? { progress: back.progress } : {}),
      id,
      fromId: input.fromId,
      fromName,
      text,
      priority,
      receivedAt: new Date().toISOString(),
      ...(input.relayed === true || !expectsResult ? { relayed: true } : {}),
      ...(hops > 0 ? { hops } : {}),
    };

    this.enqueue(input.toId, message);
    this.workAttention?.kept(message, target.id); // kept: only now is a delegation owed, or one no longer owed
    // PROTOTYPE (INV-3508): said only once it is committed — the record that this was sent (which refuses a repeat), the event, the wake.
    // What this unit of work itself goes by — that this was sent, which refuses a repeat — is so at once, and put back if
    // it does not commit. What others are told waits for the commit.
    const sentBefore = this.recentSends.get(recentKey);
    recent.push({ text, at: now, scope });
    this.recentSends.set(recentKey, recent.slice(-20));
    onRollback(() => { if (sentBefore) this.recentSends.set(recentKey, sentBefore); else this.recentSends.delete(recentKey); });
    afterCommit(() => {
      this.onEvent({ type: "message_sent", fromId: input.fromId, fromName, toId: target.id, toName: target.profile.name, priority, text });
    });
    // Fire-and-forget: waking the recipient must not block the sender's turn. It has to happen: the pending message is the record of it.
    afterCommit(() => void this.wake(target.id), true);

    // What this acknowledgement actually promises, said rather than implied.
    //
    // "Sent" reads like "received and understood", and it never meant that: it means the message is
    // recorded and queued. An acknowledgement that cannot be told apart from agreement is where a
    // team of agents starts holding conversations to build the ack layer it does not have — "you
    // sure?" / "sure" / "ok starting" — which costs a turn each and confirms nothing.
    const paused = this.pauseOf(target.id);
    if (paused !== undefined) {
      // Said, so a teammate stops waiting on an answer that will not come until a person resumes them (INV-1554).
      return `Recorded and queued for ${target.profile.name}, as message ${message.id}, but ${target.profile.name} is paused` +
        ` (by ${paused.by}${paused.reason ? `: ${paused.reason}` : ""}). Nothing will read it until a person resumes them; do not wait on it.`;
    }
    const promise =
      `Recorded and queued for ${target.profile.name}, as message ${message.id}. That is the whole ` +
      `of what this guarantees: it is written down and it will be delivered. It does not mean ` +
      `${target.profile.name} has read it, agrees with it, or is doing it. You will hear again only ` +
      `if they reply, or if their turn fails — asking them to confirm receipt buys nothing this ` +
      `line has not already told you.`;

    if (this.workAttention && !this.workAttention.eligible(target.id, message.conversation ?? MAIN_CONVERSATION, message) && !isSideWork(this.workAttention, target.id, message)) return `${promise} Held while their current user work is unfinished; priority does not interrupt it. Do not poll or ask for receipt.`;
    if (!expectsResult) return `${promise} This is informational; no result is awaited and no acknowledgement reply is requested.`;
    return priority
      ? `${promise} Marked priority. Work serving a person is not interrupted.`
      : promise;
  }

  /**
   * What becomes of a closing turn's messages, decided from how it ended and from nothing else (INV-2850).
   * Called before the conversation is free, on every exit: no message leaves a turn without a fate.
   */
  /** The turn that read these is over: what among them asked for nothing back ends here, and its member stands on it no longer. */
  /** Chosen for a turn and not yet its own, by admission, as each was queued: what a store that keeps no rows is asked for at the start. */
  private readonly taking = new Map<number, InboundMessage>();
  /** A bus with no inbox: the turn has these all the same, and what that makes true is said without a start to say it in. Read-only forms carry no stamp and say nothing. */
  private unkept(messages: readonly InboundMessage[], turn: string | undefined): void { for (const message of messages) this.workAttention?.taken(message, turn); }
  private choose(messages: readonly InboundMessage[]): void { for (const message of messages) if (message.admission !== undefined) this.taking.set(message.admission, message); }
  private endNotices(inbound: readonly InboundMessage[], why: "returned" | "failed" | "interrupted"): void {
    for (const message of inbound) if (message.work?.delegation === message.id) this.workAttention?.finished(message.work, [message.id], why);
  }
  private settle(agent: AgentRecord, inbound: readonly InboundMessage[], custody: TurnCustody, outcome: TurnOutcome): void {
    switch (outcome.how) {
      case "completed": case "budget": custody.consume(); this.endNotices(inbound, "returned"); return;
      case "interrupted":
        this.endNotices(inbound, "interrupted");
        // Cut short and not tried again: whoever asked is told, as for a failure, or their request waits for an answer that cannot come (INV-3483).
        custody.consume(); this.notifySenders(agent, inbound, outcome.reason ?? `stopped by ${outcome.by}`, true); return;
      case "not_started": custody.drop(outcome.code); this.endNotices(inbound, "interrupted"); return;
      case "preempted": {
        // Tried again ahead of what arrived meanwhile, in the order sent; only what is out of retries is told to its sender.
        const { again, spent } = afterPreemption(inbound);
        // PROTOTYPE (INV-3508): the new admission and the close of the old one commit together; the queue in memory follows the commit.
        const queued = transaction(() => {
          const rows = again.map(message => ({ ...message, admission: this.inbox?.admit(agent.id, message) }));
          for (const message of rows) { custody.requeue(message.id, message.admission); this.workAttention?.requeued(message); }
          custody.drop(SIDE_SPENT_REASON); return rows;
        });
        this.pending.set(agent.id, [...queued, ...this.pending.get(agent.id) ?? []]);
        this.endNotices(spent, "interrupted");
        if (spent.length > 0) this.notifySenders(agent, spent, SIDE_SPENT_REASON);
        return;
      }
      case "failed": {
        // Failed while opening: nothing was done with the messages, so they are kept for the next start, counted; one that
        // failed to begin too often is dropped and its sender told once. Failed later: the senders are told, or they wait for ever.
        const told = outcome.phase === "opening" ? custody.keep(outcome.class, BEGIN_ATTEMPTS) : inbound;
        this.endNotices(told, "failed");
        if (told.length > 0) this.notifySenders(agent, told, outcome.phase === "opening" ? `${outcome.error} — it never started, after ${BEGIN_ATTEMPTS} tries, and was given up` : outcome.error);
        return;
      }
      default:
        unhandled(outcome);
    }
  }

  /**
   * Tells whoever sent a message that the turn it reached did not finish.
   *
   * Only agents, and only about their own messages: the user watches turns fail in the UI, and a
   * notification about a notification is how a failing agent turns into a broadcast storm. Sent as
   * `system` for the same reason — nothing generated here can generate more of itself.
   */
  private notifySenders(agent: AgentRecord, inbound: readonly InboundMessage[], reason: string, stopped = false): void {
    const senders = new Set(
      inbound
        .filter(message => message.fromId !== "user" && message.fromId !== SYSTEM_SENDER)
        .map(message => message.fromId)
    );

    for (const senderId of senders) {
      if (this.registry.tryGet(senderId) === undefined) continue;
      const theirs = inbound
        .filter(message => message.fromId === senderId)
        .map(message => message.id);
      const work = inbound.find(message => message.fromId === senderId)?.work, note = unfinishedNote(agent.profile.name, theirs, reason, stopped);
      // Every ask of theirs this turn was on has had its answer: nothing of theirs is unfinished, whatever became of the rest of the turn.
      if (work && this.workAttention?.returned(work, theirs)) continue;
      // The delegations that turn was answering end here, once the note is kept; for a request set aside meanwhile it is kept under it, as the result would have been (late-result.ts).
      const message = unfinishedFor(work ? this.workAttention?.returning(work, agent.id, senderId, theirs) : undefined, randomUUID(), SYSTEM_SENDER, senderId, agent.profile.name, note, work, stopped);
      this.enqueue(senderId, message);
      if (message.settles) this.workAttention!.settled(message.settles, message.id);
      void this.wake(senderId);
    }
  }

  /** `admit`, for a message no work's state can refuse, or a caller that only wants it queued: a refusal is an error with its reason. */
  private enqueue(agentId: string, message: InboundMessage, ...told: ((id: string, receivedAt: string) => void)[]): number | undefined {
    const admitted = this.admit(agentId, message, ...told);
    if (typeof admitted === "object") throw new Error(admitted.reason);
    return admitted;
  }

  /** Queues an inbound message and interrupts the recipient if it is priority. A person's message its work refuses is not queued: the refusal is returned (INV-2850). */
  /** PROTOTYPE (INV-3508): the card and root, the kept message and its admission number commit together. */
  private admit(...args: Parameters<AgentBus["admitOnce"]>): number | undefined | NotStarted { return transaction(() => this.admitOnce(...args)); }
  private admitOnce(
    agentId: string,
    message: InboundMessage,
    onQueued?: (id: string, receivedAt: string) => void,
    onAdmitted?: (id: string, receivedAt: string) => void,
  ): number | undefined | NotStarted {
    // Persist before queueing or acknowledging. Only a fresh human admission can unpause a chain.
    if (!this.resourceAllowed(message)) throw Error("This resource was stopped by the operator.");
    if (personMessage(message) && !message.workRelation && isBareContinue(message.text)) message = { ...message, continuationCommand: true };
    const prepared=this.userWork?.prepare(agentId,message);
    if (prepared && "how" in prepared) return prepared;
    message=prepared?.message??message;
    if(prepared?.duplicate)return prepared.admission;
    const retained=this.inbox?.pending().find(row=>row.agentId===agentId && row.message.id===message.id);
    message = retained?.message ?? this.admitMessage?.(agentId, message) ?? message;
    const admission = retained?.seq ?? this.inbox?.admit(agentId, message);
    if (retained === undefined) this.ownFrom ??= admission;
    this.userWork?.committed(message,admission);
    // What came of a job a delegation started has been kept for its member: said of each job, by this message's id.
    if (message.jobBatch && message.work) for (const receipt of message.jobBatch.receipts) this.workAttention?.job(message.work, receipt.jobId, "receipt", message.id);
    if (this.workAttention?.cancelledMessage(message)) { this.inbox?.drop(admission); return admission; }
    // PROTOTYPE (INV-3508): everything from here is said to the rest of the host — the queue in memory, the callbacks, the
    // interrupt — and waits for the commit. Kept and not committed, the message is in no queue and nobody was told.
    const kept = message; let tried = false;
    // After the commit, each on its own: one that fails does not keep the next from happening.
    // The queue has to follow the row: a failure here is kept and tried again, and a restart rebuilds it from the row.
    afterCommit(() => {
      if (kept.admissionKind === "person" && !retained) {
        for (const [key, chain] of this.paused) if (chain.fromId === agentId || chain.toId === agentId) this.paused.delete(key);
      }
      // The first time, one look at the record for this one. Tried again after a failure, nothing is assumed of the first
      // try or of what happened since: the whole queue is read again.
      const again = tried; tried = true;
      this.syncQueued(agentId, { ...kept, admission }, again);
    }, true);
    if (onAdmitted) afterCommit(() => onAdmitted(kept.id, kept.receivedAt));
    afterCommit(() => {
      if (!isSteering(kept)) return;
      const key = workerKey(agentId, kept.conversation ?? MAIN_CONVERSATION);
      if (canShareTurn(kept, this.active.get(key))) this.steeringListeners.get(key)?.notify();
    });
    if (onQueued) afterCommit(() => onQueued(kept.id, kept.receivedAt), true);
    else afterCommit(() => {
      const message = kept;
      if (!message.priority && !personMessage(message)) return;
      if (this.workAttention && !this.workAttention.eligible(agentId, message.conversation ?? MAIN_CONVERSATION, message)) return;
      // Priority supersedes background work but never interrupts the user's own turn:
      // the user is watching that one, and yanking it out from under them is worse
      // than a few seconds of delay. It interrupts only the worker for *this* message's
      // conversation — a priority note in the team room does not abort a Telegram task.
      const key = workerKey(agentId, message.conversation ?? MAIN_CONVERSATION);
      const running = this.active.get(key);
      if (running && !running.userDriven && (!running.forPerson || personMessage(message))) requestInterrupt(running, { by: "priority_message", reason: "priority_message" });
    });
    return admission;
  }

  /**
   * Cancels an admitted-but-unstarted message in the durable inbox, so a replay after a
   * restart never runs it. For the fork ledger's sweep (docs/32 §1); no other caller.
   */
  dropAdmission(seq: number | undefined): void {
    this.inbox?.drop(seq);
  }

  /** The fork sweep drops unstarted messages from both disk and memory, even when a crash
   * interrupted the fork ledger append. Returns the number dropped. */
  dropAdmissionsWhere(select: (conversation: string, message: InboundMessage, agentId: string) => boolean): number {
    let dropped = this.inbox?.dropWhere(item => select(item.message.conversation ?? MAIN_CONVERSATION, item.message, item.agentId)) ?? 0;
    for (const [agentId, queue] of this.pending) {
      const kept = queue.filter(message => !select(message.conversation ?? MAIN_CONVERSATION, message, agentId));
      if (kept.length === 0) this.pending.delete(agentId);
      else if (kept.length !== queue.length) this.pending.set(agentId, kept);
      if (this.inbox === undefined) dropped += queue.length - kept.length;
    }
    return dropped;
  }

  withdrawJobReceipt(agentId: string, conversation: string, jobId: string, work?: WorkStamp): void {
    const unreplayed = this.inboxReplayed ? [] : this.inbox?.pending().filter(item => this.ownFrom === undefined || item.seq < this.ownFrom) ?? [];
    withdrawReceipt(this.pending, this.inbox, agentId, conversation, jobId, work, AGENT_MESSAGE_MAX_LENGTH, unreplayed);
  }

  /** True when there is no durable inbox at all: a queued note is then as delivered as it gets. */
  get inboxless(): boolean {
    return this.inbox === undefined;
  }

  hasQueuedFork(agentId: string, conversation: string, ref: { inboxSeq: number } | { forkReceipt: string }): boolean {
    return !!this.inbox?.pending().some(row => row.agentId === agentId &&
      (row.message.conversation ?? MAIN_CONVERSATION) === conversation &&
      ("inboxSeq" in ref ? row.seq === ref.inboxSeq : row.message.forkReceipt === ref.forkReceipt));
  }

  /**
   * Injects a message from the user (or an operator) into an agent's queue. Returns the
   * durable inbox sequence when there is an inbox, so a caller that must record where its
   * message went (the fork ledger) can. A refusal by the work's state is thrown as an error with its reason.
   */
  sendFromUser(agentId: string, text: string, options: Admission): number | undefined {
    const admitted = this.admitFromUser(agentId, text, options);
    if (typeof admitted === "object") throw new Error(admitted.reason);
    return admitted;
  }

  /** The same, with a refusal by the work's state returned as the not-started outcome it is, for a caller that answers with its code. */
  admitFromUser(agentId: string, text: string, options: Admission): number | undefined | NotStarted {
    if (!options || !validateExecution(options) || (options.execution.source === "person" && !issuedHere(options.execution)))
      throw new Error("Admission requires a verified principal or a matching execution reference.");
    const { execution } = options;
    return this.admit(agentId, {
      execution, admissionKind: execution.source === "person" ? "person" : "host",
      id: options.messageId ?? randomUUID(),
      ...(options.solo ? { solo: true } : {}),
      ...(options.chatModel ? { chatModel: options.chatModel } : {}), ...(options.work ? {work: options.work} : {}), ...(options.workRelation?{workRelation:options.workRelation}:{}),
      ...(options.audit !== undefined ? { audit: options.audit } : {}),
      ...(options.resumeOf !== undefined ? { resumeOf: options.resumeOf } : {}),
      ...(options.principalId !== undefined ? { principalId: options.principalId, ...(options.orgReader ? { orgReader: options.orgReader } : {}), ...(options.personId !== undefined ? { personId: options.personId } : {}) } : {}),
      fromId: "user",
      fromName: "user",
      ...(options.synthetic === true || options.origin !== undefined ? { synthetic: true } : {}), ...(options.origin !== undefined ? { origin: options.origin } : {}),
      ...(options.addressed === false ? { addressed: false as const } : {}),
      ...(options.jobBatch ? { jobBatch: options.jobBatch } : {}),
      text: clampMessage(text, options.maxTextLength ?? AGENT_MESSAGE_MAX_LENGTH),
      priority: false,
      receivedAt: new Date().toISOString(),
      ...(options.conversation !== undefined ? { conversation: options.conversation } : {}),
      ...(options.steerable === false ? { steerable: false } : {}),
      ...(options.lane !== undefined ? { lane: options.lane } : {}),
      ...(execution.kind === "host" ? { toolScope: [], steerable: false } : options.toolScope !== undefined ? { toolScope: options.toolScope } : {}), ...(options.routineRunId !== undefined ? { routineRunId: options.routineRunId } : {}),
      ...(options.goal !== undefined ? { goal: options.goal } : {}),
      ...(options.childScope ? { childScope: options.childScope } : {}), ...(options.taskBinding !== undefined ? { taskBinding: options.taskBinding } : {}),
    }, options.onQueued, options.onAdmitted);
  }

  /**
   * Takes the queued messages for one conversation, leaving the others queued.
   *
   * One turn reads one conversation — a turn that mixed a Telegram group's question
   * with the team room's instructions would answer both into the wrong context. What
   * stays queued wakes a follow-up turn of its own.
   */
  drain(agentId: string, conversation: string, now: number = Date.now()): InboundMessage[] {
    this.dropStaleWork(agentId);
    const queue = this.pending.get(agentId) ?? [];
    if (conversation === SIDE_LANE) {
      const taken = boundBatch(sideBatch(this.sideReady(agentId)), this.batchLimits);
      this.pending.set(agentId, queue.filter(message => !taken.includes(message))); this.choose(taken);
      return taken.map(message => ({ ...this.handed(agentId, message), side: true as const }));
    }
    const mine = queue.filter(
      message => (message.conversation ?? MAIN_CONVERSATION) === conversation && (this.workAttention?.eligible(agentId, conversation, message) ?? true)
    );
    if (mine.length === 0) return [];

    // One lane per turn — so a person's question is never batched into the same turn
    // as a nightly digest, and never queues behind one either.
    const chosen = chooseLane(mine, now);
    if (chosen === undefined) return [];

    const inLane = mine.filter(message => laneOf(message) === chosen);
    // A kickoff — a message flagged steerable:false — is one piece of work with its own
    // card and board row, and it gets a turn of its own: the first one alone when it is
    // at the head, and otherwise everything ahead of it. Chat messages still batch (R1a):
    // two lines typed in quick succession are one thought, and a turn per line would
    // answer each with half the context. Before this, three links queued behind a
    // running turn were drained into one turn together, and the three cards that
    // promised three answers all showed the same one.
    // Different principals must never share the authority of a batched turn. Nor do two delegations: messages may share a
    // turn, never what each lets its reader do — a turn runs under one delegation, and the next one's message waits for its own.
    const otherPrincipal = inLane.findIndex((message, i) => i > 0 && !canShareTurn(message, inLane[0]));
    const sameAuthority = inLane.findIndex(message => message.work?.id !== inLane[0]?.work?.id || message.work?.generation !== inLane[0]?.work?.generation || message.work?.delegation !== inLane[0]?.work?.delegation || message.fromId !== inLane[0]?.fromId && chosen === "agent");
    const boundary = Math.min(otherPrincipal < 0 ? inLane.length : otherPrincipal, sameAuthority < 0 ? inLane.length : sameAuthority);
    const samePrincipal = inLane.slice(0, boundary);
    const firstKickoff = samePrincipal.findIndex(message => message.steerable === false);
    const taken = boundBatch( // and at most so many, so much: the rest is the next turn's (INV-1572)
      firstKickoff === 0 ? samePrincipal.slice(0, 1) : firstKickoff > 0 ? samePrincipal.slice(0, firstKickoff) : samePrincipal, this.batchLimits);
    const work = this.workAttention?.begin(agentId, conversation, taken);
    const left = queue.filter(message => !taken.includes(message));
    if (left.length === 0) this.pending.delete(agentId);
    else this.pending.set(agentId, left);
    this.choose(taken);
    return work ? taken.map(message => ({ ...this.handed(agentId, message), work })) : taken.map(message => this.handed(agentId, message));
  }

  /** Whether a turn with this id, or one that resumes it, is running now. */
  runsTurn(turnId: string): boolean { return [...this.active.values()].some(turn => turn.turnId === turnId || turn.resumes === turnId); }
  hasPendingResume(turnId: string): boolean {
    return [...this.pending.values()].some(queue => queue.some(message => message.resumeOf?.id === turnId));
  }

  pendingCount(agentId: string): number {
    return this.pending.get(agentId)?.length ?? 0;
  }

  /**
   * Mid-turn steering: the *user's* messages queued for one conversation, taken by
   * its running turn at a round boundary.
   *
   * User messages only, deliberately. A teammate's message is new work that deserves
   * its own turn and its own causal record — that behaviour is pinned by the race
   * catalog — while the user talking to a turn already in flight is steering it.
   * The one teammate message it does take is a result for the very work it is running
   * (`WorkAttention.awaitedResult`, INV-2037): the answer the turn waits on, not new work.
   * Taken messages are marked started in the durable inbox exactly as a drain marks
   * them: whoever consumes a message owns that bookkeeping.
   */
  takeSteering(agentId: string, conversation: string, record?: (messages: readonly InboundMessage[]) => void): InboundMessage[] {
    const queue = this.pending.get(agentId) ?? [];
    const taken = queue.filter(
      message =>
        (message.conversation ?? MAIN_CONVERSATION) === conversation && (
          (this.active.has(workerKey(agentId, conversation)) && message.fromId !== SYSTEM_SENDER && this.registry.has(message.fromId) &&
            this.workAttention?.awaitedResult(agentId, conversation, message) === true && message.work?.delegation === this.active.get(workerKey(agentId, conversation))?.delegation) || (isSteering(message) &&
        (!this.userWork || message.work?.id===this.active.get(workerKey(agentId,conversation))?.workId) && message.work?.delegation === this.active.get(workerKey(agentId, conversation))?.delegation &&
        canShareTurn(message, this.active.get(workerKey(agentId, conversation)))))
    );
    if (taken.length === 0) return [];
    const work = this.workAttention?.begin(agentId, conversation, taken);
    if (work) for (const message of taken) message.work = work;
    this.heard?.note(agentId, conversation, taken, id => this.registry.has(id));
    record?.(taken);
    const left = queue.filter(message => !taken.includes(message));
    if (left.length === 0) this.pending.delete(agentId);
    else this.pending.set(agentId, left);
    this.choose(taken); const into = this.active.get(workerKey(agentId, conversation))?.turnId;
    if (this.inbox) this.inbox.start(taken.map(message => message.admission), into); else this.unkept(taken, into); this.onEvent({ type: "steered", agentId, conversation, messageIds: taken.map(message => message.id) }); // read now (INV-2386)
    return taken;
  }

  /**
   * Queued messages for one of an agent's conversations.
   *
   * Public alongside `isActive` for whoever owes an acknowledgement: a channel
   * telling a chat "N ahead of you" reads the number from here rather than guessing.
   */
  /**
   * Calls `listener` when a steering message is queued for this conversation — at once if
   * one already is. Returns the unsubscribe. The listener is a wake-up, not a delivery:
   * the turn still takes the messages at its next round boundary, exactly as before.
   */
  onSteering(agentId: string, conversation: string, listener: () => void): () => void {
    const key = workerKey(agentId, conversation);
    const listeners = this.steeringListeners.get(key) ?? new Notifier<void>(error => console.error(`[bus] a steering listener failed: ${String(error)}`));
    const off = listeners.on(listener);
    this.steeringListeners.set(key, listeners);
    const queued = (this.pending.get(agentId) ?? []).some(
      message =>
        (message.conversation ?? MAIN_CONVERSATION) === conversation && isSteering(message) &&
        canShareTurn(message, this.active.get(workerKey(agentId, conversation)))
    );
    if (queued) listener();
    return () => {
      off();
      if (listeners.size === 0) this.steeringListeners.delete(key);
    };
  }

  /**
   * Queues a system message into one of an agent's conversations and wakes it.
   *
   * For findings that finish after the turn that asked for them was woken away — a fork's
   * result landing after its join was interrupted. Never steering (system messages are not),
   * so it opens a turn of its own once the conversation is free, where the agent reads it
   * as what it is: a late report, not an instruction.
   */
  deliverSystem(agentId: string, text: string, conversation: string = MAIN_CONVERSATION, related?: WorkStamp | string, asked?: boolean, wordOf?: string, principalId?: string, options?: SystemOptions): Delivery {
    // Set aside and still that request: the note is kept under it, a notice with nothing to act with (INV-3482).
    const aside = related ? this.workAttention?.asideOf(related, agentId, conversation) : undefined;
    // It keeps the identity a restart finds it by (`forkReceipt`), and nothing that would let it act.
    // Known only by its request, for a member: whose it is can be said, which delegation it came from cannot. It is kept
    // under that request to be read, and gives nothing to act with; no delegation the member holds now is taken for its own.
    const unnamed = !aside && typeof related === "string" && options?.delegation === undefined && this.workAttention?.tookPart(related, agentId) ? related : undefined;
    const notice = aside?.id ?? unnamed;
    if (notice !== undefined) { related = undefined; asked = undefined; options = noticeOptions(notice, options); }
    const work = typeof related === "string" ? this.workAttention?.forId(agentId, conversation, related, options?.delegation) : related;
    if (related && this.workAttention && (!work || !this.workAttention.valid(work, agentId))) {
      // A late result for work that ended, was stopped or was replaced: retained for diagnosis, dropped at once, never reinterpreted as new work. Said as what it is: no sequence (INV-2850).
      transaction(() => { // PROTOTYPE (INV-3508): the trace and its drop are one fact
        const seq = this.inbox?.admit(agentId, {id: randomUUID(), fromId: SYSTEM_SENDER, fromName: SYSTEM_SENDER, text: clampMessage(text, AGENT_MESSAGE_MAX_LENGTH), priority: false, receivedAt: new Date().toISOString(), conversation, origin: "host:superseded-result", ...(work ? {work} : {})});
      this.inbox?.drop(seq, "superseded"); }); return { how: "superseded" };
    }
    const seq = this.enqueue(agentId, {
      ...(options?.chatModel ? { chatModel: options.chatModel } : {}), ...(options?.taskBinding ? { taskBinding: options.taskBinding } : {}), ...(options?.answers ? { answers: options.answers } : {}),
      ...(options?.childScope ? { childScope: options.childScope } : {}),
      execution: options?.routineRunId ? {kind:"derived", source:"routine", id: options.routineRunId}
        : work ? {kind:"derived", source:"work", id: work.id}
        : options?.taskBinding ? {kind:"derived", source:"task", id: options.taskBinding.taskId}
        : options?.forkReceipt && notice === undefined ? {kind:"derived", source:"child", id: options.forkReceipt}
        : options?.childScope?.lineage?.id ? {kind:"derived", source:"child", id:options.childScope.lineage.id}
        : {kind:"host", source:"notice"},
      ...(notice !== undefined || (!work && !options?.childScope?.lineage?.id && !options?.routineRunId && !options?.taskBinding && !options?.forkReceipt) ? { toolScope: [] } : {}), steerable: false,
      ...(work ? {work} : {}),
      id: randomUUID(),
      fromId: SYSTEM_SENDER,
      fromName: SYSTEM_SENDER,
      ...(options?.routineRunId ? { routineRunId: options.routineRunId } : {}),
      ...(options?.forkReceipt ? { forkReceipt: options.forkReceipt } : {}),
      ...(options?.noticeOf ? { noticeOf: options.noticeOf } : {}), ...(options?.sourcesOf ? { sourcesOf: options.sourcesOf } : {}),
      text: clampMessage(text, options?.maxTextLength ?? AGENT_MESSAGE_MAX_LENGTH),
      priority: false,
      receivedAt: new Date().toISOString(),
      ...(conversation !== MAIN_CONVERSATION ? { conversation } : {}), ...(asked === true ? { asked: true as const } : {}), // the card's standing (INV-1844)
      ...(wordOf !== undefined ? { wordOf } : {}),
      ...(principalId !== undefined ? { principalId, ...(options?.orgReader ? { orgReader: options.orgReader } : {}), ...(options?.personId !== undefined ? { personId: options.personId } : {}) } : {}),
    });
    void this.wake(agentId);
    return { how: "queued", seq };
  }

  /**
   * The person's messages for this conversation that arrived after `since` and are still queued,
   * read without taking them (INV-1189). A turn about to deliver uses this to notice it is
   * answering something already overtaken; the messages keep their own turn regardless.
   * Only the person driving this turn counts: a teammate or another person is new work.
   */
  newerFromPerson(agentId: string, conversation: string, since: string): readonly { text: string; receivedAt: string }[] {
    const driver = this.active.get(workerKey(agentId, conversation));
    return (this.pending.get(agentId) ?? [])
      .filter(message =>
        (message.conversation ?? MAIN_CONVERSATION) === conversation &&
        message.fromId === "user" && message.synthetic !== true &&
        // Only channel requests queued for their own turn. Steering owns steerable messages.
        message.steerable === false &&
        // Inclusive: a message stamped in the same millisecond the request went out was not in it.
        message.receivedAt >= since &&
        (driver?.principalId === undefined || samePerson(message, driver)))
      .map(message => ({ text: message.text, receivedAt: message.receivedAt }));
  }

  queuedCount(agentId: string, conversation: string): number {
    const queue = this.pending.get(agentId);
    if (queue === undefined) return 0;
    return queue.filter(m => (m.conversation ?? MAIN_CONVERSATION) === conversation).length;
  }

  /**
   * Makes one agent's queue say what the record says, whatever was done to it before: each admission that is still waiting
   * is queued exactly once, as the record has it now and in the record's order; one started, dropped or replaced since is
   * not queued. `add` is an admission the queue may not have heard of yet; a first telling of one (`whole` false) looks only at
   * that one, so a hundred admissions are a hundred looks and not five thousand. Safe to run again after a failure part way, and
   * it is the only way the queue is told of an admission, its withdrawal or its retry.
   */
  private syncQueued(agentId: string, add?: InboundMessage & { admission?: number }, whole = true): void {
    const queue = this.pending.get(agentId) ?? [];
    // One more admission is one look at the record, for that one: placed where its sequence puts it, unless it is there already.
    if (!whole && add && add.admission !== undefined && this.inbox !== undefined) {
      if (queue.some(entry => entry.admission === add.admission)) return;
      const row = this.inbox.waiting(add.admission);
      if (!row) return;
      let at = queue.length;
      while (at > 0 && queue[at - 1]!.admission !== undefined && queue[at - 1]!.admission! > add.admission) at -= 1;
      this.pending.set(agentId, [...queue.slice(0, at), queued(row.message, add.admission), ...queue.slice(at)]);
      return;
    }
    // Otherwise the whole queue is read again, with one query for everything of this agent's that waits.
    const waiting = this.inbox?.waitingOf(agentId), seen = new Set<number>(), next: (InboundMessage & { admission?: number })[] = [];
    for (const entry of add ? [...queue, add] : queue) {
      if (entry.admission === undefined || waiting === undefined) { if (!next.some(row => row.id === entry.id)) next.push(entry); continue; }
      if (seen.has(entry.admission)) continue;
      const message = waiting.get(entry.admission);
      if (!message) continue;
      seen.add(entry.admission);
      next.push(queued(message, entry.admission));
    }
    if (next.every(row => row.admission !== undefined)) next.sort((a, b) => a.admission! - b.admission!);
    if (next.length === 0) this.pending.delete(agentId); else this.pending.set(agentId, next);
  }
  /**
   * What is handed to a turn. A kept result whose reader may not act under its request is handed over to be read and no more
   * (`WorkAttention.readOnly`). Choosing writes nothing: that a turn has the message is said once, when it is marked started.
   */
  private handed<T extends InboundMessage>(agentId: string, message: T): T {
    if (!this.workAttention?.readOnly(message, agentId)) return message;
    const { work, childScope: _scope, asked: _asked, ...rest } = message;
    return { ...rest, execution: { kind: "host", source: "notice" }, noticeOf: work!.id, informational: true, toolScope: [], steerable: false, text: readOnlyText(message.fromName, message.text) } as unknown as T;
  }
  private syncQueues(): void { for (const agentId of [...this.pending.keys()]) this.syncQueued(agentId); }
  /** Part of ending a request: the asks it made that nobody has started on close with it. A result already kept stays. */
  private retireAsks(asks: readonly string[]): void {
    transaction(() => { this.inbox?.dropMessages(asks, "request ended"); });
    afterCommit(() => this.syncQueues(), true);
  }
  private dropStaleWork(agentId: string): void {
    const queue = this.pending.get(agentId) ?? [];
    const stale = queue.filter(message => {
      if (!this.resourceAllowed(message) || this.workAttention?.cancelledMessage(message)) return true;
      return !(!this.workAttention || (message.informational && message.work?.delegation !== message.id) || !message.work || message.settles !== undefined || this.workAttention.admittedPerson(agentId,message.conversation??MAIN_CONVERSATION,message) || this.workAttention!.valid(message.work, agentId));
    });
    if (stale.length === 0) return;
    // The rows close in the unit of work under way, if there is one; the queue lets go once that has committed.
    // A notice closed unread ends what it gave its reader, in the same unit.
    transaction(() => { for (const message of stale) this.inbox?.drop(message.admission); this.endNotices(stale, "interrupted"); });
    afterCommit(() => {
      const kept = (this.pending.get(agentId) ?? []).filter(message => !stale.includes(message));
      if (kept.length === 0) this.pending.delete(agentId); else this.pending.set(agentId, kept);
    }, true);
  }
  /** A colleague's errands that may run now: the person's work is waiting and none of their turns is running (docs/99 §5). */
  private sideReady(agentId: string): InboundMessage[] {
    for (const [key, turn] of this.active) if (agentOfKey(key) === agentId && (turn.forPerson || turn.userDriven)) return [];
    return (this.pending.get(agentId) ?? []).filter(message => isSideWork(this.workAttention, agentId, message));
  }
  private ready(agentId: string, conversation: string): InboundMessage[] {
    if (conversation === SIDE_LANE) return this.sideReady(agentId);
    return (this.pending.get(agentId) ?? []).filter(message => (message.conversation ?? MAIN_CONVERSATION) === conversation && (this.workAttention?.eligible(agentId, conversation, message) ?? true));
  }
  heldCount(agentId: string, conversation: string): number { return this.queuedCount(agentId, conversation) - this.ready(agentId, conversation).length; }
  relatedPending(agentId: string, stamp: WorkStamp): number { return (this.pending.get(agentId) ?? []).filter(message => message.work?.id === stamp.id && message.work.generation === stamp.generation).length; }

  /** Whether a turn holds this conversation: taken from its queue or running in it, so nothing else may start here. The conversation is always named (INV-2850). */
  isActive(agentId: string, conversation: string): boolean { return this.flight.occupying(agentId, conversation) !== undefined; }
  /** Whether a turn is writing in this conversation: what a page showing it draws as live. */
  runningIn(agentId: string, conversation: string): boolean { return this.flight.runningIn(agentId, conversation) !== undefined; }
  /** Whether the agent has a turn in flight in any of its conversations: what "is this agent working" means. */
  anyTurnOf(agentId: string): boolean { return this.flight.of(agentId).length > 0; }

  currentTurn(agentId: string, conversation: string): CurrentTurn | null { const turn = this.flight.runningIn(agentId, conversation); return turn ? { turnId: turn.turnId, state: "running" } : null; }
  private readonly failures = new Map<string, string>();
  /** Why a conversation's last turn failed, once, until its next one starts: a caller queued behind a turn it did not run is thrown nothing (INV-2692). */
  takeFailure(agentId: string, conversation: string): string | undefined { const key = workerKey(agentId, conversation), why = this.failures.get(key); this.failures.delete(key); return why; }

  /** Says an agent's command reached for this machine's credentials or past the box (INV-1553); the host decides what follows. */
  reportProbe(agentId: string, probe: { kind: string; detail: string }): void {
    this.onEvent({ type: "boundary_probe", agentId, kind: probe.kind, detail: probe.detail });
  }

  /** Whether a person paused this agent, and why (INV-1554). */
  pauseOf(agentId: string): ReturnType<typeof readPause> {
    return this.resourcePause(agentId) ?? (this.registry.has(agentId) ? readPause(this.registry.dirFor(agentId)) : undefined);
  }

  /** Conversations an urgent event cut off, by workerKey, each until that event's own work is over (host/event-intake.ts, INV-2643). */
  private readonly cutOff = new Map<string, Promise<unknown>>();
  /** An urgent event takes this agent's attention: the turns in flight the caller selects are stopped, and stay cut off until `until` settles. Never a turn a person opened. */
  supersede(agentId: string, select: (conversation: string, runId?: string, origin?: string) => boolean, until: Promise<unknown>): string[] {
    const stopped: string[] = [];
    for (const [key, running] of this.active) {
      const conversation = running.conversation;
      if (agentOfKey(key) !== agentId || running.userDriven || running.effectStarted || !select(conversation, running.routineRunId, running.origin)) continue;
      this.cutOff.set(key, until);
      void until.then(() => { if (this.cutOff.get(key) === until) this.cutOff.delete(key); });
      requestInterrupt(running, { by: "urgent_event", reason: "urgent_event" });
      stopped.push(conversation);
    }
    return stopped;
  }
  /** What a conversation an urgent event cut off waits on before it goes on; undefined when none did. */
  cutOffUntil(agentId: string, conversation: string): Promise<unknown> | undefined { return this.cutOff.get(workerKey(agentId, conversation)); }
  /** The conversations where a person's own turn is in flight: what an urgent event leaves alone. */
  personTurnsOf(agentId: string): string[] { return this.activeConversationsOf(agentId).filter(conversation => this.active.get(workerKey(agentId, conversation))?.userDriven === true); }

  /** How many turns are in flight across every agent (INV-1538). */
  activeCount(): number {
    return this.active.size;
  }

  /** How many of one agent's conversations have a turn in flight (INV-1559 diagnostics). */
  activeTurnsOf(agentId: string): number { let n = 0; for (const key of this.active.keys()) if (agentOfKey(key) === agentId) n++; return n; }
  /** Which of one agent's conversations have a turn in flight: where what it says it is doing now can be true (INV-1926). */
  activeConversationsOf(agentId: string): string[] { return [...this.active.keys()].filter(key => agentOfKey(key) === agentId).map(key => key.slice(agentId.length + 1)); }

  /** Stops every turn these agents have in flight, saying why and for whom (INV-1550): a person's Stop, or the host's own reason. */
  interruptAgents(agentIds: readonly string[], reason: string, by: InterruptedBy = "host"): string[] {
    const stopped = new Set<string>();
    for (const [key, running] of this.active) {
      const agentId = agentOfKey(key);
      if (!agentIds.includes(agentId)) continue;
      requestInterrupt(running, { by, reason });
      stopped.add(agentId);
    }
    return [...stopped];
  }

  sendNow(agentId: string, conversation: string, messageId: string, principalId: string | undefined, personId?: string): boolean {
    const messages = this.pending.get(agentId)?.filter(row => personMessage(row) && (row.conversation ?? MAIN_CONVERSATION) === conversation) ?? [];
    const message = messages.find(row => row.id === messageId && (row.principalId === principalId || (personId !== undefined && row.personId === personId)));
    const eligible = (row: InboundMessage) => this.workAttention?.eligible(agentId, conversation, row) !== false;
    if (!message || !eligible(message)) return false;
    const running = this.active.get(workerKey(agentId, conversation));
    if (running?.controller.canSendNow) {
      const steer = running.userDriven && messages.filter(eligible).every(row => isSteering(row) && canShareTurn(row, running) &&
        (!this.userWork || row.work?.id === running.workId));
      running.controller.abort(steer ? "steer" : "yield");
      this.onEvent({ type: "step_interrupted", agentId, conversation, turnId: running.turnId, reason: SEND_NOW });
    }
    return true;
  }
  workQueue(workId: string): {id:string;agentId:string}[] {
    return [...this.pending.entries()].flatMap(([agentId,rows])=>rows.filter(message=>messageWorkId(message)===workId).map(message=>({id:message.id,agentId})));
  }
  workExecutions(workId: string): { agentId: string; conversation: string }[] {
    return [...this.active.entries()].filter(([, run]) => run.workId === workId).map(([key]) => ({ agentId: agentOfKey(key), conversation: key.slice(key.indexOf("\0") + 1) }));
  }
  interruptWork(workId: string): void {
    for (const run of this.active.values()) if (run.workId === workId) requestInterrupt(run, { by: "work_cancelled", reason: "work_cancelled" });
    for (const agentId of this.pending.keys()) this.dropStaleWork(agentId);
  }

  steerConversation(agentId: string, conversation: string, text: string, work?: WorkStamp): "delivered" | "idle" {
    const running = this.active.get(workerKey(agentId, conversation));
    if (running === undefined) return "idle";
    const who = running.principalId ? { principalId: running.principalId, ...(running.personId !== undefined ? { personId: running.personId } : {}) } : {};
    this.sendFromUser(agentId, text, { execution: {kind: "derived", source: "steer", id: running.turnId}, conversation, ...(work ? { work } : {}), ...who, steerable: true, origin: "host:fork" });
    return "delivered";
  }
  cancelConversation(agentId: string, conversation: string): boolean {
    const queue = this.pending.get(agentId); let dropped = false;
    if (queue !== undefined) {
      const kept = queue.filter(m => (m.conversation ?? MAIN_CONVERSATION) !== conversation);
      for (const m of queue) if ((m.conversation ?? MAIN_CONVERSATION) === conversation) this.inbox?.drop(m.admission);
      dropped = kept.length < queue.length;
      if (kept.length === 0) this.pending.delete(agentId); else this.pending.set(agentId, kept);
    }
    const running = this.active.get(workerKey(agentId, conversation));
    if (running !== undefined) { requestInterrupt(running, { by: "host", reason: "conversation_cancelled" }); return true; }
    return dropped;
  }

  /** The distinct conversations an agent currently has messages queued for. */
  private pendingConversations(agentId: string): string[] {
    const queue = this.pending.get(agentId);
    if (queue === undefined) return [];
    const seen = new Set<string>();
    const order: string[] = [];
    for (const message of queue) {
      const conversation = message.conversation ?? MAIN_CONVERSATION;
      if (!seen.has(conversation)) {
        seen.add(conversation);
        order.push(conversation);
      }
    }
    if (this.sideReady(agentId).length > 0) order.push(SIDE_LANE);
    return order;
  }

  /** Opens and runs one turn inside the exclusive section, filling `turn` as it goes: the messages it took, then that it started. */
  private async runOne(agent: AgentRecord, key: string, conversation: string, turn: OpeningTurn): Promise<TurnOutcome> {
    const agentId = agent.id;
    // Drained inside the exclusive section, so what arrived while this call was queued is taken by this turn
    // instead of spawning another: this conversation's messages only; the rest wake their own turns.
    const inbound = this.drain(agentId, conversation);
    // An empty drain is a turn with nothing to say: the messages that queued this call were taken by a running
    // turn's steering while it waited on the chain. A model call on an empty prompt would answer nobody.
    if (inbound.length === 0) return COMPLETED;
    let turnId: string | undefined;
    const custody = new TurnCustody(this.inbox, inbound, () => turnId, (messages, id) => this.unkept(messages, id));
    turn.inbound = inbound; turn.custody = custody;
    const first = inbound[0]!, side = key === workerKey(agentId, SIDE_LANE);
    const elsewhere = this.workAttention && (first.work?.owner !== agentId || !this.workAttention.valid(first.work, agentId));
    const executionConversation = elsewhere ? peerWorkConversation(inbound, conversation) : conversation;
    const person = inbound.some(personMessage), continued = inbound.some(message => message.goal !== undefined || message.resumeOf !== undefined);
    // The person's work is moving: a colleague's errand in flight yields, and is tried again after. A turn continued after a restart is the person's too (INV-2950).
    const ownWork = inbound.some(message => message.work?.owner === agentId && this.workAttention?.valid(message.work, agentId) === true); // a result its work was waiting for
    const started: StartedTurn = {
      agentId, conversation: executionConversation, queueConversation: conversation, executionId: randomUUID(), inboundCount: inbound.length,
      // One id for the turn (INV-2850): a turn continued in place keeps the id it began under, and the turn ledger is handed this one.
      turnId: first.resumeOf?.continues === true ? first.resumeOf.id : randomUUID(), startedAt: new Date().toISOString(),
      for: side ? "errand" : inbound.some(message => message.goal !== undefined) ? "goal" : first.resumeOf !== undefined ? "resume" : person ? "person" : this.registry.has(first.fromId) ? "colleague" : "host",
      ...(first.origin !== undefined ? { origin: first.origin } : {}), workId: messageWorkId(first), principalId: first.principalId, chatModel: first.chatModel, solo: first.solo,
      ...(first.personId !== undefined ? { personId: first.personId } : {}), ...(first.work?.delegation !== undefined ? { delegation: first.work.delegation } : {}), ...(first.resumeOf !== undefined ? { resumes: first.resumeOf.id } : {}),
      ...(first.routineRunId ? { routineRunId: first.routineRunId } : {}),
      controller: new TurnInterrupt(), userDriven: person || (first.resumeOf !== undefined && first.goal === undefined), ...(!side && (ownWork || person || continued) ? { forPerson: true } : {}),
    };
    turnId = started.turnId; this.workAttention?.turnOpen(started.turnId, first.resumeOf?.id); turn.opened = started.turnId;
    if (first.work) this.workAttention?.execution(first.work, agentId, executionConversation);
    if (started.forPerson) requestInterrupt(this.active.get(workerKey(agentId, SIDE_LANE)), { by: "user_work", reason: "user_work" });
    if (!this.deferredStart) custody.consume();
    this.heard?.note(agentId, executionConversation, inbound, id => this.registry.has(id));
    this.exits.started(started); turn.started = started;
    this.failures.delete(key);
    return await this.runTurn(agent, inbound, started.controller.signal, executionConversation, () => custody.consume(), started);
  }

  /**
   * Runs a turn for an agent, serialized against any turn already in flight.
   *
   * `userDriven` turns are protected from priority interrupts.
   */
  async runExclusive(
    agentId: string,
    options: { userDriven?: boolean; conversation?: string; unattended?: Unattended } = {}
  ): Promise<void> {
    const agent = this.registry.tryGet(agentId);
    if (!agent) throw new AgentNotFoundError(agentId);
    const conversation = options.conversation ?? MAIN_CONVERSATION;
    const key = workerKey(agentId, conversation);

    // Every caller chains onto the current tail *for this conversation*: turns for one agent-and-conversation run in
    // arrival order, exactly one in flight, while a different conversation of the same agent runs concurrently.
    const previous = this.chains.get(key) ?? this.holdUntil ?? Promise.resolve();

    const run = (async () => {
      await previous;
      if (this.pauseOf(agentId) !== undefined) return; // paused: its messages stay queued until a person resumes it (INV-1554)

      const wake = options.unattended;
      if (wake) wake.batch ??= new Set(this.ready(agentId, conversation).map(message => message.id));
      const turn: OpeningTurn = { inbound: [] };
      // How it ended is the value the runner returned; a throw from anywhere in the turn, its opening included, is a failure (INV-2850).
      let outcome = await this.runOne(agent, key, conversation, turn).catch(failed);
      const cause = outcome.how === "failed" ? causeOf(outcome) : undefined;
      if (outcome.how === "failed") outcome = { ...outcome, phase: turn.custody?.consumed === false ? "opening" : "running" };
      // Closing, in order: each message gets its fate; the conversation is free; then the one terminal event, after the
      // active flag is cleared (INV-770). A fate that cannot be written fails the turn: its messages stay admitted.
      try { if (turn.custody !== undefined) this.settle(agent, turn.inbound, turn.custody, outcome); } catch (error) { outcome = failed(error); }
      // The turn is over here whatever it had taken: what a resumed turn carried for the one it resumed ends as it did; one to be tried again keeps it.
      if (turn.opened !== undefined) this.workAttention?.turnOver(turn.opened, turn.inbound[0]?.resumeOf?.id, messageWorkId(turn.inbound[0]!),
        outcome.how === "completed" || outcome.how === "budget" ? "returned" : outcome.how === "preempted" || (outcome.how === "failed" && outcome.phase === "opening") ? "again" : outcome.how === "failed" ? "failed" : "interrupted");
      for (const message of turn.inbound) if (message.admission !== undefined) this.taking.delete(message.admission);
      if (turn.started !== undefined) outcome = settleLeftRunning(this.workAttention, agentId, turn.inbound[0]?.work, outcome);
      if (outcome.how === "failed") this.failures.set(key, outcome.error);
      if (turn.started !== undefined) this.exits.ended(turn.started, outcome, turn.custody!.settled(), options.unattended ? this.queuedCount(agentId, conversation) : undefined);
      if (outcome.how !== "failed") return;
      if (options.unattended) { options.unattended.told = turn.started !== undefined; options.unattended.took = turn.inbound.map(message => message.id); }
      throw cause ?? causeOf(outcome);
    })();

    // The stored tail must never reject, or an unrelated later turn would
    // inherit this one's failure. The caller still sees it via `await run`.
    // A settled tail is left in place: there is at most one per workerKey, and
    // awaiting an already-resolved promise costs a microtask.
    this.chains.set(key, run.catch(() => {}));

    await run;

    // Follow up on arrivals and priority interrupts. Existing workers coalesce the wake.
    if (this.ready(agentId, conversation).length > 0 || this.ready(agentId, SIDE_LANE).length > 0) {
      void this.wake(agentId);
    }
  }

  // One worker per conversation. Coalesce wakes without losing new root work.
  async wake(agentId: string): Promise<void> {
    this.dropStaleWork(agentId);
    const loops: Promise<void>[] = [];
    for (const conversation of this.pendingConversations(agentId)) {
      const key = workerKey(agentId, conversation);
      const pendingWake = this.wakeScheduled.get(key);
      if (pendingWake) {
        // A concurrent wake for a fresh root survives failure. Derived messages
        // from the failing turn cannot perpetually schedule their own retries.
        for (const m of this.ready(agentId, conversation)) if (m.execution?.kind === "root") pendingWake.add(m.id);
        continue;
      }
      const roots = new Set<string>();
      this.wakeScheduled.set(key, roots);

      loops.push(
        (async () => {
          try {
            // A failure can advance through existing admissions but cannot renew its own batch.
            let remaining: Set<string> | undefined;
            while (this.pauseOf(agentId) === undefined) {
              const ready = this.ready(agentId, conversation);
              const batch = remaining;
              if (!ready.length || (batch && !ready.some(message => batch.has(message.id)))) return;
              const unattended: Unattended = { told: false, batch };
              try {
                await this.runExclusive(agentId, { userDriven: false, conversation, unattended });
                remaining = undefined;
                roots.clear();
              } catch (error) {
                // A started turn reports its own failure (turn-exit.ts).
                const said = error instanceof Error ? error.message : String(error); // of no turn: the conversation's own failure, and it says so (INV-2853)
                if (!unattended.told) this.onEvent({ type: "turn_failed", agentId, conversation, scope: "conversation", messageIds: unattended.took ?? [], error: said, waiting: this.queuedCount(agentId, conversation) });
                const left = unattended.batch;
                if (!left || !unattended.took?.some(id => left.has(id))) return;
                for (const id of roots) left.add(id);
                roots.clear();
                for (const id of unattended.took) left.delete(id);
                remaining = left;
              }
            }
          } finally {
            this.wakeScheduled.delete(key);
          }
        })()
      );
    }
    // Await only loops started here. Concurrent callers await their own loops.
    await Promise.all(loops);
  }

  /** Wait for turns and their queued follow-ups to drain. An idle bus is not evidence of an answered request. */
  async idle(timeoutMs = 10 * 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await Promise.allSettled([...this.chains.values()]);
      if (this.active.size === 0 && this.totalPending() === 0) return;
      // Give a just-scheduled wake a chance to register in `chains`.
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`Agents did not settle within ${timeoutMs / 1000}s`);
  }

  /** Ids of agents with at least one turn in flight (any conversation). For status. */
  activeAgentIds(): string[] {
    const ids = new Set<string>();
    for (const key of this.active.keys()) ids.add(agentOfKey(key));
    return [...ids];
  }

  private totalPending(): number {
    let total = 0;
    for (const agentId of this.pending.keys()) for (const conversation of this.pendingConversations(agentId)) total += this.ready(agentId, conversation).length;
    return total;
  }
}
type SystemOptions = { /** The delegation a member's note came from, when whoever sends it wrote that down. */ delegation?: string; personId?: string | undefined; chatModel?: string; answers?: InboundMessage["answers"]; taskBinding?: InboundMessage["taskBinding"]; childScope?: InboundMessage["childScope"];
  forkReceipt?: string; routineRunId?: string; maxTextLength?: number; orgReader?: InboundMessage["orgReader"]; noticeOf?: string; sourcesOf?: string };
