import { afterPreemption, isSideWork, SIDE_LANE, SIDE_SPENT_REASON, sideBatch } from "./side-work.ts";
import { messageWorkId, WorkAttention, personMessage, peerWorkConversation, type WorkStamp } from "./work-attention.ts";
import type { Lane, SendFromUserOptions } from "./admission-options.ts";
import type { InboundMessage } from "./admitted-message.ts";
import { currentTurnOf, interruptActiveTurn, startActiveTurn, type ActiveTurn, type CurrentTurn } from "./active-turn.ts";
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
import { batchLimitsFrom, boundBatch } from "./turn-batch.ts";
import type { Inbox } from "./inbox.ts";
import { readPause } from "./pause.ts";
import { SEND_NOW, TurnInterrupt } from "./step-interrupt.ts";
import type { BusEvent, PausedChain } from "./bus-event.ts";
export type { BusEvent, PausedChain } from "./bus-event.ts";
import { AgentNotFoundError, clampMessage, MAIN_CONVERSATION, type AgentRecord, type AgentRegistry } from "./registry.ts";
import { SYSTEM_SENDER } from "./senders.ts";
import { isolated, Notifier } from "../host/notifier.ts";
import { withdrawReceipt } from "./job-receipt.ts";
export const AGENT_MESSAGE_MAX_LENGTH = 8000;
/** How long an identical agent-to-agent message counts as a repeat. */
export const DUPLICATE_SEND_WINDOW_MS = 10 * 60_000;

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

/** Prefix that marks a turn as woken by a teammate rather than the user. */
export const AGENT_WAKE_CUE = "[agent]";

export { SYSTEM_SENDER };

/** Ordered: `user` beats `agent` beats `background`, and the drain enforces exactly that. */
const LANE_ORDER: readonly Lane[] = ["user", "agent", "background"];

/** The lane a message belongs to, from what it declared or what it is. */
export function laneOf(message: InboundMessage): Lane {
  if (message.lane !== undefined) return message.lane;
  if (message.fromId === "user") return "user";
  if (message.fromId === SYSTEM_SENDER) return "background";
  return "agent";
}

/** User work wins regardless of how long background has waited. Fairness never grants authority. */
export function chooseLane(messages: readonly InboundMessage[], _now: number, _legacyWindow?: number): Lane | undefined {
  return LANE_ORDER.find(lane => messages.some(message => laneOf(message) === lane));
}

/** Runs one turn for an agent. Returns when the agent's turn is finished. */
export type TurnRunner = (
  agent: AgentRecord,
  inbound: readonly InboundMessage[],
  signal: AbortSignal,
  conversation: string,
  acknowledge: () => void
) => Promise<void>;

/**
 * The unit of serialization: one agent within one conversation.
 *
 * Turns for the *same* agent-and-conversation run one at a time (a conversation's
 * transcript has a single writer, always). Turns for the same agent in *different*
 * conversations run concurrently — that is the whole of what makes an agent's outside
 * chats not block its team-room work, and vice versa. A worker instance, in the
 * framework's terms, is one running turn keyed like this.
 */
function workerKey(agentId: string, conversation: string): string {
  return `${agentId}\0${conversation}`;
}

/** The agent a worker key belongs to: everything before the NUL (INV-1551; the space it was read with was never there). */
function agentOfKey(key: string): string {
  return key.slice(0, key.indexOf("\0"));
}

/** A message a running turn may absorb at a round boundary: the user's, and not a kickoff. */
function isSteering(message: InboundMessage): boolean {
  return message.fromId === "user" && message.steerable !== false;
}

export class AgentBus {
  /** Recent sends per sender→recipient, for the repeat check in `send`. */
  private readonly recentSends = new Map<string, { text: string; at: number }[]>();
  /** Chains the budget stopped, keyed sender→recipient; cleared when a person-opened turn sends. */
  private readonly paused = new Map<string, PausedChain>();
  private readonly pending = new Map<string, InboundMessage[]>(); readonly batchLimits = batchLimitsFrom(); // how much one turn takes (INV-1572)
  /** Tail of each (agent, conversation) serialized turn chain, by workerKey. Never rejects. */
  private readonly chains = new Map<string, Promise<void>>();
  /** In-flight turns, by workerKey — one per agent-and-conversation at most. */
  private readonly active = new Map<string, ActiveTurn>();
  /** Worker loops already running, by workerKey, so a burst collapses into one turn. */
  private readonly wakeScheduled = new Set<string>();
  /**
   * Who is waiting to hear that steering arrived, by workerKey.
   *
   * A running turn parked inside a long tool call — a fork join, most of all — cannot see
   * the queue it would read at its next round boundary. This is how it is woken instead
   * of waiting the join out (R8's second boundary condition).
   */
  private readonly steeringListeners = new Map<string, Notifier<void>>();

  constructor(
    private readonly registry: AgentRegistry,
    private readonly runTurn: TurnRunner,
    private onEvent: (event: BusEvent) => void = () => {},
    /**
     * Where accepted-but-unstarted work is recorded.
     *
     * Injected rather than defaulted, so nothing acquires a file by accident: production wires one
     * in the orchestrator and a test gets none unless it asks. Without it, a request answered with
     * 202 and an inter-agent message answered with "Sent to Bob" existed only in the map above —
     * accepted, acknowledged, and gone if the process died a millisecond later.
     */
    private readonly inbox: Inbox<InboundMessage> | undefined = undefined,
    /** The runner acknowledges only after its recovery ledger has taken custody. */
    private readonly deferredStart = false,
    private readonly admitMessage?: (agentId: string, message: InboundMessage) => InboundMessage,
    readonly workAttention?: WorkAttention, private readonly userWork?: {prepare(agent:string,message:InboundMessage):{message:InboundMessage;duplicate?:boolean;admission?:number};committed(message:InboundMessage,seq:number|undefined):void}
  ) { this.onEvent = isolated(onEvent, error => console.error(`[bus] an event listener failed: ${String(error)}`)); } // told in isolation: a listener that throws is logged and fails no turn (INV-2848)

  /**
   * Re-queues work that was accepted but never begun, and says what it found.
   *
   * Called once at startup. Only unstarted messages are here — a turn marks its messages started
   * before anything runs — so nothing replayed has executed anything, and re-queueing it cannot
   * duplicate a side effect.
   */
  resourcePause: (agentId: string) => ReturnType<typeof readPause> = () => undefined;
  /** Who said each message a turn starts on, as the host knows it (heard-record.ts, INV-1845). */
  heard?: import("./heard-record.ts").HeardRecord;
  resourceAllowed: (message: InboundMessage) => boolean = () => true;
  snapshot() { return { running: [...this.active.entries()].map(([key, row]) => ({ agentId: agentOfKey(key), conversation: key.slice(key.indexOf("\0") + 1), workId: row.workId })), queued: [...this.pending.entries()].flatMap(([agentId, rows]) => rows.map(message => ({ agentId, message }))) }; }
  discardRevoked(): void { for (const id of this.pending.keys()) this.dropStaleWork(id); }
  private ownFrom: number | undefined; // the first admission this process made
  private inboxReplayed = false;
  recover(): number {
    const pending = this.inbox?.pending() ?? [];
    let restored = 0;
    for (const item of pending) {
      if (this.registry.tryGet(item.agentId) === undefined) continue;
      // What this process admitted is already in its hands — queued, or taken by a turn that has not acknowledged it yet (a note the startup sweep delivered): replayed, it would run twice.
      if (this.ownFrom !== undefined && item.seq >= this.ownFrom) continue;
      if(!this.resourceAllowed(item.message) || this.workAttention?.cancelledMessage(item.message)){this.inbox?.drop(item.seq);continue;}
      const queue = this.pending.get(item.agentId) ?? [];
      const prepared=this.userWork?.prepare(item.agentId,item.message);
      const message=prepared?.message??item.message;
      this.userWork?.committed(message,item.seq);
      if(queue.some(row=>row.id===message.id))continue;
      queue.push({ ...message, admission: item.seq });
      this.pending.set(item.agentId, queue);
      restored += 1;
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

  send(input: {
    fromId: string;
    toId: string;
    text: string;
    priority?: boolean;
    work?: WorkStamp; expectResult?: boolean;
    /** The sending turn was one somebody asked for (turn-standing.ts). */
    asked?: boolean;
    relayed?: boolean;
  /**
   * How many turns this message is from a person (INV-1277): 0 when the sending turn was
   * opened by a person, else one more than the inbound that woke the sender. The bus refuses a
   * send past the budget, so two agents correcting each other's numbers stop and wait for
   * someone instead of running until their context is cut.
   */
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

    // The same words to the same teammate within a few minutes is a repeat, not news: two
    // days of a Grok team showed dozens of turns whose only output was "duplicate FYI,
    // staying quiet" — each a wake, a prompt and a bill. Refused here with the reason, so
    // the sender learns the rule instead of the recipient paying for it.
    const recentKey = `${input.fromId}→${input.toId}`;
    const now = Date.now();
    const recent = (this.recentSends.get(recentKey) ?? []).filter(entry => now - entry.at < DUPLICATE_SEND_WINDOW_MS);
    const repeat = recent.find(entry => entry.text === text);
    if (repeat !== undefined) {
      this.recentSends.set(recentKey, recent);
      return (
        `Not sent: you sent ${target.profile.name} this exact message ${Math.max(1, Math.round((now - repeat.at) / 60_000))} ` +
        `minute(s) ago and it is queued or delivered. Wait for their reply, or say something new.`
      );
    }

    // The chain budget (INV-1277). Checked here rather than in the SendToAgent tool so the
    // prose relay and the host's own notices are covered too; a send from a person-opened turn
    // (hops 0) clears what this pair had paused, because the person is back in the loop.
    const hops = input.hops ?? 0;
    if (hops === 0) {
      for (const key of [...this.paused.keys()]) if (key.startsWith(`${input.fromId}→`) || key.endsWith(`→${input.fromId}`)) this.paused.delete(key);
    } else if (hops > teammateHopBudget()) {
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
    const targetWork = this.workAttention?.get(target.id, MAIN_CONVERSATION);
    if (expectsResult && targetWork && targetWork.status !== "answered" && targetWork.id !== input.work?.id && targetWork.awaiting.includes(input.fromId)) return "Not sent: that member is already waiting for your result. A return dependency would deadlock; finish or send the result without requesting another reply.";
    const work = input.work ? this.workAttention?.link(input.work, input.fromId, target.id, expectsResult) : undefined;
    if (input.work && !work) return "Not sent: the originating user work is no longer current or this sender was not admitted to it.";
    const message: InboundMessage = {
      ...(work ? { work } : {}), ...(!expectsResult ? {informational: true as const} : {}), ...(input.asked === true ? { asked: true as const } : {}),
      ...(work?.owner === target.id ? { conversation: work.conversation } : {}),
      id: randomUUID(),
      fromId: input.fromId,
      fromName,
      text,
      priority,
      receivedAt: new Date().toISOString(),
      ...(input.relayed === true || !expectsResult ? { relayed: true } : {}),
      ...(hops > 0 ? { hops } : {}),
    };

    this.enqueue(input.toId, message);
    recent.push({ text, at: now });
    this.recentSends.set(recentKey, recent.slice(-20));
    this.onEvent({
      type: "message_sent",
      fromId: input.fromId,
      fromName,
      toId: target.id,
      toName: target.profile.name,
      priority,
      text,
    });

    // Fire-and-forget: waking the recipient must not block the sender's turn.
    void this.wake(target.id);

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
      ? `${promise} Marked priority, so it interrupts their current non-user work and wakes them now.`
      : promise;
  }

  /** Queues an interrupted side turn's messages again, however the runner ended it — returning or throwing (INV-2830). False when it was not interrupted for the person. */
  private requeuePreempted(key: string, agent: AgentRecord, inbound: readonly InboundMessage[], acknowledge: () => void, error?: unknown): boolean {
    if (!this.active.get(key)?.preempted) return false;
    const { again, spent } = afterPreemption(inbound);
    this.pending.set(agent.id, [...again.map(message => ({ ...message, admission: this.inbox?.admit(agent.id, message) })), ...this.pending.get(agent.id) ?? []]); // ahead of what arrived meanwhile, in the order sent
    acknowledge(); // this attempt's admissions are settled: each retry was admitted afresh above
    if (spent.length > 0) this.notifySenders(agent, spent, error ?? new Error(SIDE_SPENT_REASON)); // only what will not be tried again
    return true;
  }

  /**
   * Tells whoever sent a message that the turn it reached did not finish.
   *
   * Only agents, and only about their own messages: the user watches turns fail in the UI, and a
   * notification about a notification is how a failing agent turns into a broadcast storm. Sent as
   * `system` for the same reason — nothing generated here can generate more of itself.
   */
  private notifySenders(
    agent: AgentRecord,
    inbound: readonly InboundMessage[],
    error: unknown
  ): void {
    const reason = error instanceof Error ? error.message : String(error);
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
      const work = inbound.find(message => message.fromId === senderId)?.work;
      if (work) this.workAttention?.link(work, agent.id, senderId);
      this.enqueue(senderId, {
        ...(work ? { work, conversation: work.conversation } : {}),
        id: randomUUID(),
        fromId: SYSTEM_SENDER,
        fromName: SYSTEM_SENDER,
        text:
          `Your message${theirs.length === 1 ? "" : "s"} to ${agent.profile.name} ` +
          `(${theirs.join(", ")}) reached a turn that then failed: ${reason}. It was delivered and ` +
          `not acted on. Nothing has been retried. Decide whether this still needs doing — and if ` +
          `it does, whether ${agent.profile.name} is the one to do it.`,
        priority: false,
        receivedAt: new Date().toISOString(),
      });
      void this.wake(senderId);
    }
  }

  /** Queues an inbound message and interrupts the recipient if it is priority. */
  private enqueue(
    agentId: string,
    message: InboundMessage,
    onQueued?: (id: string, receivedAt: string) => void,
    onAdmitted?: (id: string, receivedAt: string) => void,
  ): number | undefined {
    // Recorded before it is queued, and before the sender is told anything. The other order would
    // acknowledge work that is not yet written down, which is the whole failure being fixed.
    if (!this.resourceAllowed(message)) throw Error("This resource was stopped by the operator.");
    const prepared=this.userWork?.prepare(agentId,message);message=prepared?.message??message;
    if(prepared?.duplicate)return prepared.admission;
    const retained=this.inbox?.pending().find(row=>row.agentId===agentId && row.message.id===message.id);
    message = retained?.message ?? this.admitMessage?.(agentId, message) ?? message;
    const admission = retained?.seq ?? this.inbox?.admit(agentId, message);
    if (retained === undefined) this.ownFrom ??= admission;
    this.userWork?.committed(message,admission);
    if (this.workAttention?.cancelledMessage(message)) { this.inbox?.drop(admission); return admission; }
    const queue = this.pending.get(agentId) ?? [];
    queue.push({ ...message, admission });
    this.pending.set(agentId, queue);
    onAdmitted?.(message.id, message.receivedAt);

    if (isSteering(message)) {
      const key = workerKey(agentId, message.conversation ?? MAIN_CONVERSATION);
      if (message.principalId === this.active.get(key)?.principalId) {
        this.steeringListeners.get(key)?.notify();
      }
    }

    if (onQueued) { onQueued(message.id, message.receivedAt); return admission; }
    if (!message.priority && !personMessage(message)) return admission;
    if (this.workAttention && !this.workAttention.eligible(agentId, message.conversation ?? MAIN_CONVERSATION, message)) return admission;

    // Priority supersedes background work but never interrupts the user's own turn:
    // the user is watching that one, and yanking it out from under them is worse
    // than a few seconds of delay. It interrupts only the worker for *this* message's
    // conversation — a priority note in the team room does not abort a Telegram task.
    const key = workerKey(agentId, message.conversation ?? MAIN_CONVERSATION);
    const running = this.active.get(key);
    if (running && !running.userDriven) {
      this.onEvent({ type: "turn_interrupted", agentId, conversation: running.conversation ?? message.conversation ?? MAIN_CONVERSATION, ...(running.turnId ? { turnId: running.turnId } : {}), reason: "priority_message" });
      running.controller.preempt();
    }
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

  /** Whether a durable, unstarted message in this conversation contains the text. */
  hasQueuedText(agentId: string, conversation: string, needle: string): boolean {
    return (this.inbox?.pending() ?? []).some(
      item =>
        item.agentId === agentId &&
        (item.message.conversation ?? MAIN_CONVERSATION) === conversation &&
        item.message.text.includes(needle)
    );
  }

  /**
   * Injects a message from the user (or an operator) into an agent's queue. Returns the
   * durable inbox sequence when there is an inbox, so a caller that must record where its
   * message went (the fork ledger) can.
   */
  sendFromUser(
    agentId: string,
    text: string,
    options: SendFromUserOptions = {}
  ): number | undefined {
    return this.enqueue(agentId, {
      id: options.messageId ?? randomUUID(),
      ...(options.work ? {work: options.work} : {}), ...(options.workRelation?{workRelation:options.workRelation}:{}),
      ...(options.audit !== undefined ? { audit: options.audit } : {}),
      ...(options.resumeOf !== undefined ? { resumeOf: options.resumeOf } : {}),
      ...(options.principalId !== undefined ? { principalId: options.principalId } : {}),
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
      ...(options.toolScope !== undefined ? { toolScope: options.toolScope } : {}),
      ...(options.goal !== undefined ? { goal: options.goal } : {}),
      ...(options.taskBinding !== undefined ? { taskBinding: options.taskBinding } : {}),
    }, options.onQueued, options.onAdmitted);
  }

  /**
   * Takes the queued messages for one conversation, leaving the others queued.
   *
   * One turn reads one conversation — a turn that mixed a Telegram group's question
   * with the team room's instructions would answer both into the wrong context. What
   * stays queued wakes a follow-up turn of its own.
   */
  drain(
    agentId: string,
    conversation: string = MAIN_CONVERSATION,
    now: number = Date.now()
  ): InboundMessage[] {
    this.dropStaleWork(agentId);
    const queue = this.pending.get(agentId) ?? [];
    if (conversation === SIDE_LANE) {
      const taken = boundBatch(sideBatch(this.sideReady(agentId)), this.batchLimits);
      this.pending.set(agentId, queue.filter(message => !taken.includes(message)));
      return taken.map(message => ({ ...message, side: true as const }));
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
    // Different principals must never share the authority of a batched turn.
    const otherPrincipal = inLane.findIndex(message => message.principalId !== inLane[0]?.principalId);
    const sameAuthority = inLane.findIndex(message => message.work?.id !== inLane[0]?.work?.id || message.work?.generation !== inLane[0]?.work?.generation || message.fromId !== inLane[0]?.fromId && chosen === "agent");
    const boundary = Math.min(otherPrincipal < 0 ? inLane.length : otherPrincipal, sameAuthority < 0 ? inLane.length : sameAuthority);
    const samePrincipal = inLane.slice(0, boundary);
    const firstKickoff = samePrincipal.findIndex(message => message.steerable === false);
    const taken = boundBatch( // and at most so many, so much: the rest is the next turn's (INV-1572)
      firstKickoff === 0 ? samePrincipal.slice(0, 1) : firstKickoff > 0 ? samePrincipal.slice(0, firstKickoff) : samePrincipal, this.batchLimits);
    const work = this.workAttention?.begin(agentId, conversation, taken);
    const left = queue.filter(message => !taken.includes(message));
    if (left.length === 0) this.pending.delete(agentId);
    else this.pending.set(agentId, left);
    return work ? taken.map(message => ({ ...message, work })) : taken;
  }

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
  takeSteering(agentId: string, conversation: string = MAIN_CONVERSATION, record?: (messages: readonly InboundMessage[]) => void): InboundMessage[] {
    const queue = this.pending.get(agentId) ?? [];
    const taken = queue.filter(
      message =>
        (message.conversation ?? MAIN_CONVERSATION) === conversation && (
          (this.active.has(workerKey(agentId, conversation)) && message.fromId !== SYSTEM_SENDER && this.registry.has(message.fromId) &&
            this.workAttention?.awaitedResult(agentId, conversation, message) === true) || (isSteering(message) &&
        (!this.userWork || message.work?.id===this.active.get(workerKey(agentId,conversation))?.workId) &&
        message.principalId === this.active.get(workerKey(agentId, conversation))?.principalId))
    );
    if (taken.length === 0) return [];
    const work = this.workAttention?.begin(agentId, conversation, taken);
    if (work) for (const message of taken) message.work = work;
    this.heard?.note(agentId, conversation, taken, id => this.registry.has(id));
    record?.(taken);
    const left = queue.filter(message => !taken.includes(message));
    if (left.length === 0) this.pending.delete(agentId);
    else this.pending.set(agentId, left);
    this.inbox?.start(taken.map(message => message.admission)); this.onEvent({ type: "steered", agentId, conversation, messageIds: taken.map(message => message.id) }); // read now (INV-2386)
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
        message.principalId === this.active.get(workerKey(agentId, conversation))?.principalId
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
  deliverSystem(agentId: string, text: string, conversation: string = MAIN_CONVERSATION, related?: WorkStamp | string, asked?: boolean, wordOf?: string): number | undefined {
    const work = typeof related === "string" ? this.workAttention?.forId(agentId, conversation, related) : related;
    if (related && this.workAttention && (!work || !this.workAttention.valid(work, agentId))) {
      // Retain a late result for diagnosis, consume it once, and never reinterpret it as new work.
      const seq = this.inbox?.admit(agentId, {id: randomUUID(), fromId: SYSTEM_SENDER, fromName: SYSTEM_SENDER, text: clampMessage(text, AGENT_MESSAGE_MAX_LENGTH), priority: false, receivedAt: new Date().toISOString(), conversation, origin: "host:superseded-result", ...(work ? {work} : {})});
      this.inbox?.drop(seq); return seq;
    }
    const seq = this.enqueue(agentId, {
      ...(work ? {work} : {}),
      id: randomUUID(),
      fromId: SYSTEM_SENDER,
      fromName: SYSTEM_SENDER,
      text: clampMessage(text, AGENT_MESSAGE_MAX_LENGTH),
      priority: false,
      receivedAt: new Date().toISOString(),
      ...(conversation !== MAIN_CONVERSATION ? { conversation } : {}), ...(asked === true ? { asked: true as const } : {}), // the card's standing (INV-1844)
      ...(wordOf !== undefined ? { wordOf } : {}), // whose words these are, when a person's (INV-2387)
    });
    void this.wake(agentId);
    return seq;
  }

  /**
   * The person's messages for this conversation that arrived after `since` and are still queued,
   * read without taking them (INV-1189). A turn about to deliver uses this to notice it is
   * answering something already overtaken; the messages keep their own turn regardless.
   * Only the person driving this turn counts: a teammate or another person is new work.
   */
  newerFromPerson(agentId: string, conversation: string, since: string): readonly { text: string; receivedAt: string }[] {
    const driver = this.active.get(workerKey(agentId, conversation))?.principalId;
    return (this.pending.get(agentId) ?? [])
      .filter(message =>
        (message.conversation ?? MAIN_CONVERSATION) === conversation &&
        message.fromId === "user" && message.synthetic !== true &&
        // Only what steering will not take: a channel request (steerable false) keeps its own
        // turn and so is never seen by this one. A steerable message is steering's, and while a
        // turn is finishing R8 leaves it for the next turn on purpose.
        message.steerable === false &&
        // Inclusive: a message stamped in the same millisecond the request went out was not in it.
        message.receivedAt >= since &&
        (driver === undefined || message.principalId === driver))
      .map(message => ({ text: message.text, receivedAt: message.receivedAt }));
  }

  queuedCount(agentId: string, conversation: string = MAIN_CONVERSATION): number {
    const queue = this.pending.get(agentId);
    if (queue === undefined) return 0;
    return queue.filter(m => (m.conversation ?? MAIN_CONVERSATION) === conversation).length;
  }

  private dropStaleWork(agentId: string): void {
    const queue = this.pending.get(agentId) ?? [];
    const kept = queue.filter(message => {
      if (!this.resourceAllowed(message) || this.workAttention?.cancelledMessage(message)) { this.inbox?.drop(message.admission); return false; }
      if (!this.workAttention || message.informational || !message.work || this.workAttention.admittedPerson(agentId,message.conversation??MAIN_CONVERSATION,message) || this.workAttention!.valid(message.work, agentId)) return true;
      this.inbox?.drop(message.admission); return false;
    });
    if (kept.length === 0) this.pending.delete(agentId); else this.pending.set(agentId, kept);
  }
  /** A colleague's errands that may run now: the person's work is waiting and none of their turns is running (docs/99 §5). */
  private sideReady(agentId: string): InboundMessage[] {
    for (const [key, turn] of this.active) if (agentOfKey(key) === agentId && (turn.forPerson || turn.userDriven)) return [];
    return (this.pending.get(agentId) ?? []).filter(message => isSideWork(this.workAttention, agentId, message));
  }
  private readyCount(agentId: string, conversation: string): number {
    if (conversation === SIDE_LANE) return this.sideReady(agentId).length;
    return (this.pending.get(agentId) ?? []).filter(message => (message.conversation ?? MAIN_CONVERSATION) === conversation && (this.workAttention?.eligible(agentId, conversation, message) ?? true)).length;
  }
  heldCount(agentId: string, conversation = MAIN_CONVERSATION): number { return this.queuedCount(agentId, conversation) - this.readyCount(agentId, conversation); }
  relatedPending(agentId: string, stamp: WorkStamp): number { return (this.pending.get(agentId) ?? []).filter(message => message.work?.id === stamp.id && message.work.generation === stamp.generation).length; }

  /** Whether a turn is in flight for this agent and conversation. */
  isActive(agentId: string, conversation: string = MAIN_CONVERSATION): boolean {
    return this.active.has(workerKey(agentId, conversation));
  }

  currentTurn(agentId: string, conversation: string): CurrentTurn | null { return currentTurnOf(this.active, agentId, conversation); }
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
  supersede(agentId: string, select: (conversation: string) => boolean, until: Promise<unknown>): string[] {
    const stopped: string[] = [];
    for (const [key, running] of this.active) {
      const conversation = running.conversation ?? key.slice(key.indexOf("\0") + 1);
      if (agentOfKey(key) !== agentId || running.userDriven || !select(conversation)) continue;
      this.cutOff.set(key, until);
      void until.then(() => { if (this.cutOff.get(key) === until) this.cutOff.delete(key); });
      this.onEvent({ type: "turn_interrupted", agentId, conversation, ...(running.turnId ? { turnId: running.turnId } : {}), reason: "urgent_event" });
      running.controller.abort();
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

  /** Stops every turn these agents have in flight, saying why (INV-1550). */
  interruptAgents(agentIds: readonly string[], reason: string): string[] {
    const stopped = new Set<string>();
    for (const [key, running] of this.active) {
      const agentId = agentOfKey(key);
      if (!agentIds.includes(agentId)) continue;
      this.onEvent({ type: "turn_interrupted", agentId, conversation: running.conversation ?? key.slice(agentId.length + 1), ...(running.turnId ? { turnId: running.turnId } : {}), reason });
      running.controller.abort();
      stopped.add(agentId);
    }
    return [...stopped];
  }

  sendNow(agentId: string, conversation: string, messageId: string, principalId: string | undefined, principalOf?: (id: string) => string): boolean {
    const messages = this.pending.get(agentId)?.filter(row => personMessage(row) && (row.conversation ?? MAIN_CONVERSATION) === conversation) ?? [];
    const message = messages.find(row => row.id === messageId && (row.principalId === principalId ||
      (principalId !== undefined && row.principalId !== undefined && principalOf !== undefined && principalOf(row.principalId) === principalOf(principalId))));
    const eligible = (row: InboundMessage) => this.workAttention?.eligible(agentId, conversation, row) !== false;
    if (!message || !eligible(message)) return false;
    const running = this.active.get(workerKey(agentId, conversation));
    if (running?.controller.canSendNow) {
      const steer = running.userDriven && messages.filter(eligible).every(row => isSteering(row) && row.principalId === running.principalId &&
        (!this.userWork || row.work?.id === running.workId));
      running.controller.abort(steer ? "steer" : "yield");
      this.onEvent({ type: "step_interrupted", agentId, conversation, reason: SEND_NOW });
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
    for (const run of this.active.values()) if (run.workId === workId) run.controller.abort();
    for (const agentId of this.pending.keys()) this.dropStaleWork(agentId);
  }

  steerConversation(agentId: string, conversation: string, text: string, work?: WorkStamp): "delivered" | "idle" {
    const running = this.active.get(workerKey(agentId, conversation));
    if (running === undefined) return "idle";
    this.sendFromUser(agentId, text, { conversation, ...(work ? { work } : {}), ...(running.principalId ? { principalId: running.principalId } : {}), steerable: true, origin: "host:fork" });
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
    if (running !== undefined) { running.controller.abort(); return true; }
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

  /**
   * Runs a turn for an agent, serialized against any turn already in flight.
   *
   * `userDriven` turns are protected from priority interrupts.
   */
  async runExclusive(
    agentId: string,
    options: { userDriven?: boolean; conversation?: string; onFailure?: (turn: { conversation: string; turnId?: string }) => void } = {}
  ): Promise<void> {
    const agent = this.registry.tryGet(agentId);
    if (!agent) throw new AgentNotFoundError(agentId);
    const conversation = options.conversation ?? MAIN_CONVERSATION;
    const key = workerKey(agentId, conversation);

    // Every caller chains onto the current tail *for this conversation*, so turns for
    // one agent-and-conversation run in arrival order and exactly one is ever in
    // flight — while a different conversation of the same agent runs concurrently.
    const previous = this.chains.get(key) ?? Promise.resolve();

    const run = (async () => {
      await previous;
      if (this.pauseOf(agentId) !== undefined) return; // paused: its messages stay queued until a person resumes it (INV-1554)

      const controller = new TurnInterrupt();
      this.active.set(key, {
        controller,
        userDriven: options.userDriven ?? false,
        conversation,
      });

      let inbound: InboundMessage[] = [];
      let executionConversation = conversation;
      let turnId: string | undefined;
      let started = false, failed = false, acknowledged = false;
      const acknowledge = () => {
        if (acknowledged) return;
        this.inbox?.start(inbound.map(message => message.admission));
        acknowledged = true;
      };
      try {
        // Drain inside the exclusive section, so messages that arrived while we
        // were queued are picked up by this turn instead of spawning another —
        // this conversation's messages only; the rest wake their own turns.
        inbound = this.drain(agentId, conversation);
        // An empty drain is a turn with nothing to say and no reason to say it: the
        // messages that queued this call were consumed by a running turn's steering
        // while this call waited on the chain. Burning a model call on an empty
        // prompt would answer a question nobody is still asking.
        if (inbound.length === 0) return;
        this.active.get(key)!.workId = inbound[0] ? messageWorkId(inbound[0]) : undefined;
        if (this.workAttention && (inbound[0]?.work?.owner !== agentId || !this.workAttention.valid(inbound[0].work, agentId))) executionConversation = peerWorkConversation(inbound, conversation);
        turnId = startActiveTurn(this.active.get(key)!, executionConversation, randomUUID());
        if (inbound[0]?.work) this.workAttention?.execution(inbound[0].work, agentId, executionConversation);
        this.active.get(key)!.principalId = inbound[0]?.principalId; this.active.get(key)!.userDriven = inbound.some(personMessage);
        // The person's work is moving: a colleague's errand in flight yields, and is tried again after.
        const ownWork = inbound.some(message => message.work?.owner === agentId && this.workAttention?.valid(message.work, agentId) === true); // a result its work was waiting for
        if (key !== workerKey(agentId, SIDE_LANE) && (ownWork || inbound.some(personMessage) || inbound.some(message => message.goal !== undefined || message.resumeOf !== undefined))) {
          this.active.get(key)!.forPerson = true;
          const side = this.active.get(workerKey(agentId, SIDE_LANE));
          interruptActiveTurn(side, agentId, "user_work", this.onEvent);
        }
        if (!this.deferredStart) acknowledge();
        this.heard?.note(agentId, executionConversation, inbound, id => this.registry.has(id));
        this.onEvent({ type: "turn_started", agentId, conversation: executionConversation, turnId, inboundCount: inbound.length });
        started = true; this.failures.delete(key);
        await this.runTurn(agent, inbound, controller.signal, executionConversation, acknowledge);
        // Consumed, as is a rejected goal wake that opened no turn — unless the turn was interrupted for the person and only returned (INV-2830).
        if (!this.requeuePreempted(key, agent, inbound, acknowledge)) acknowledge();
      } catch (error) {
        if (this.requeuePreempted(key, agent, inbound, acknowledge, error)) return;
        failed = true; this.failures.set(key, error instanceof Error ? error.message : String(error));
        const activeTurn = this.active.get(key);
        options.onFailure?.({ conversation: executionConversation, ...(activeTurn?.turnId ? { turnId: activeTurn.turnId } : {}) });
        // The senders are told. Their acknowledgement said the message would be delivered, and it
        // was — into a turn that then failed, which they would otherwise wait on forever. This is
        // the one case where silence turns that acknowledgement into a lie.
        this.notifySenders(agent, inbound, error);
        throw error;
      } finally {
        if (this.active.get(key)?.controller === controller) {
          this.active.delete(key);
        }
        // After the active flag is cleared, not before (INV-770): "finished" is read by the goal
        // loop as "this conversation is free", and it used to fire while the turn still held it.
        if (started && turnId !== undefined) this.onEvent({ type: "turn_finished", agentId, conversation: executionConversation, turnId, ...(failed ? { outcome: "failed" } : {}) });
      }
    })();

    // The stored tail must never reject, or an unrelated later turn would
    // inherit this one's failure. The caller still sees it via `await run`.
    // A settled tail is left in place: there is at most one per workerKey, and
    // awaiting an already-resolved promise costs a microtask.
    this.chains.set(key, run.catch(() => {}));

    await run;

    // Anything that landed for this conversation during the turn — or the priority
    // message that cut it short — deserves a follow-up. When this call came from a
    // worker loop, that loop handles it and the guard makes this a no-op.
    if (this.readyCount(agentId, conversation) > 0 || this.readyCount(agentId, SIDE_LANE) > 0) {
      void this.wake(agentId);
    }
  }

  /**
   * Drives turns for an agent, one worker loop per conversation, concurrently.
   *
   * Each conversation with queued messages gets its own loop that drains that
   * conversation until it is empty — so a long team-room task and a quick Telegram
   * question progress at the same time rather than one waiting on the other. A loop
   * is guarded by its workerKey, so a burst in one conversation still collapses into
   * a single turn there, and the loop is what makes a priority interrupt safe: it
   * re-runs after the aborted turn unwinds without dropping the message that caused it.
   */
  async wake(agentId: string): Promise<void> {
    this.dropStaleWork(agentId);
    const loops: Promise<void>[] = [];
    for (const conversation of this.pendingConversations(agentId)) {
      const key = workerKey(agentId, conversation);
      if (this.wakeScheduled.has(key)) continue;
      this.wakeScheduled.add(key);

      loops.push(
        (async () => {
          try {
            // A paused agent's queue waits for a person, not for this loop (INV-1554): spinning on it would never end.
            while (this.readyCount(agentId, conversation) > 0 && this.pauseOf(agentId) === undefined) {
              let failedTurn: { conversation: string; turnId?: string } | undefined;
              try {
                await this.runExclusive(agentId, { userDriven: false, conversation, onFailure: turn => { failedTurn = turn; } });
              } catch (error) {
                // Stop this conversation's loop, keep its queue. Anything still here arrived *after*
                // the failed turn started — the message that turn was given was taken off the queue
                // before it ran — so draining discarded work whose sender had already been told
                // "Sent". The loop stops because a turn that fails without consuming anything would
                // otherwise retry forever; stopping and forgetting are not the same thing.
                this.onEvent({
                  type: "turn_failed",
                  agentId,
                  ...(failedTurn ? { conversation: failedTurn.conversation, ...(failedTurn.turnId ? { turnId: failedTurn.turnId } : {}) } : {}),
                  error: error instanceof Error ? error.message : String(error),
                  waiting: this.queuedCount(agentId, conversation),
                });
                return;
              }
            }
          } finally {
            this.wakeScheduled.delete(key);
          }
        })()
      );
    }
    // Await the conversation loops this call started, so `await wake()` still means
    // "this agent's queued work has drained" — while different conversations drained
    // concurrently. A loop already running for a conversation (guarded above) is not
    // awaited here; whoever started it awaits it.
    await Promise.all(loops);
  }

  /**
   * Resolves once no agent has a turn in flight and no message is queued.
   *
   * Loops rather than awaiting once, because a finishing turn can send a message
   * that wakes another agent, which is the whole point of the system.
   */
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
    for (const agentId of this.pending.keys()) for (const conversation of this.pendingConversations(agentId)) total += this.readyCount(agentId, conversation);
    return total;
  }
}
