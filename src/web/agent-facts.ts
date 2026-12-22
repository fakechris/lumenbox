/**
 * The four facts a sidebar row is drawn from, per agent (INV-1625): when something last
 * happened, when the person last looked, how much they have not read, and whether the agent is
 * waiting on them. The conversation-state ledger keeps the first three; the fourth is the
 * person's own list — `decisionsFor(…).mine`, what the page's "waiting on you", `/api/v1/inbox`
 * and the phone's push read — so the row, the desktop's "needs you" and the inbox say the same
 * thing to the same person, and it clears the moment the thing is answered (INV-2350). An agent
 * that waits on somebody else says whom, and is not waiting on this person.
 *
 * A row is one agent, so its conversations are folded: unread adds up, the newest activity
 * wins, and any conversation waiting makes the agent waiting. The marker order is the one a
 * person needs: blocked over unread over working.
 */

import { activityOfInbound, type ConversationFacts, type ConversationState, rowMarker } from "../host/conversation-state.ts";
import { type AttentionItem, isDecision, urgencyOf } from "../host/attention.ts";
import { type DecisionWorld, decisionsFor, type Viewer } from "./decisions.ts";
import { apiError } from "./api-error.ts";
import { isForkChild } from "../host/pending-work.ts";
import { isRoutineConversation } from "../host/routine-session.ts";
import type { MemberNow } from "./member-now.ts";
import { activityPhrases, type Phrase } from "../host/activity-phrase.ts";

/** Internal conversation ids hidden by `registry.listConversations`, so nobody can open them to clear an unread count. */
const HIDDEN_CONVERSATION = /^(work|audit|peer)-[a-f0-9]{32}$/;

/** Whether a conversation is an internal thread the page never lists (forks, peer/work/audit threads, a routine's own conversation). */
export function isHiddenConversation(conversation: string): boolean {
  return isForkChild(conversation) || isRoutineConversation(conversation) || HIDDEN_CONVERSATION.test(conversation);
}

export interface AgentFactsDeps {
  /** Mid-turn right now. */
  working: (agentId: string) => boolean;
  /** What the agent says it is doing now, while that is still true (member-now.ts, INV-1926). */
  now?: (agentId: string) => MemberNow | undefined;
  /** Whom the turn running in a conversation answers, by roster id; undefined when it is nobody's. */
  person?: (agentId: string, conversation: string) => string | undefined;
}

export interface AgentRowFacts {
  lastActivityAt?: string;
  lastViewedAt?: string;
  unreadCount: number;
  /** What moves the row in one member's own list (INV-3381): their exchanges with the agent and what is nobody's. Absent where the list is one person's, and the facts above order it. */
  mine?: { at?: string; unread: boolean };
  /** Which conversations the unread are in, so the page can say where and go there. */
  unreadIn?: { conversation: string; count: number }[];
  /** The first of this person's decisions with the agent, by urgency: the row is blocked on them and the desktop says "needs you". */
  awaiting?: RowAwaiting;
  /** The agent waits on somebody else (a question put to them, their own work's close): said, never a needs-you. */
  waitingOn?: RowWaitingOn;
  marker?: "blocked" | "unread" | "working";
  /** The row's line in the agent's own words, when it has said what it is doing and is still doing it. */
  now?: MemberNow;
  /** The step its turn is on, as the working line says it (INV-2398): a page opened mid-turn says the same, not "working". */
  doing?: { conversation: string; phrase: Phrase };
}

/** What a row says the agent waits on this person for: the item's kind and its one line. */
export interface RowAwaiting { kind: AttentionItem["kind"]; reason: string }
/** Whom else it waits on, by name when they are a person on the roster, and for what kind of thing; never an account id. */
export interface RowWaitingOn { kind: AttentionItem["kind"]; name?: string }
/**
 * Every agent's waits for one person, read once per request (`agentWaits`) and handed to each row, and whose rows they are:
 * `reader` is the person's id, `""` for the operator (`AgentFacts.readerOf`).
 */
export interface AgentWaits { awaiting: ReadonlyMap<string, RowAwaiting>; waitingOn: ReadonlyMap<string, RowWaitingOn>; reader?: string }

/**
 * What each agent waits on this person for, from their decisions (decisions.ts), and — for a signed-in person — what it
 * waits on somebody else for, from everyone's, kept to the agents and work this person may see. What the server lists
 * beside the records (`DecisionWorld.listed`) counts as it does in the inbox. The world is read once however many projections are made of it, so a polled `/api/state` costs one read of the records, not one
 * per agent.
 */
export async function agentWaits(world: DecisionWorld, viewer: Viewer): Promise<AgentWaits> {
  const read = readOnce(world), reader = viewer.all ? "" : viewer.principalId;
  const awaiting = new Map<string, RowAwaiting>(), waitingOn = new Map<string, RowWaitingOn>();
  const mine = [...(await decisionsFor(read, viewer)).mine].sort((a, b) => urgencyOf(a.kind) - urgencyOf(b.kind));
  for (const item of mine) {
    if (item.agentId !== undefined && isDecision(item) && !awaiting.has(item.agentId)) awaiting.set(item.agentId, { kind: item.kind, reason: item.title.replace(/\s+/g, " ").slice(0, 120) });
  }
  if (viewer.all) return { awaiting, waitingOn, reader }; // the operator: everything is theirs
  const tasks = new Map(read.tasks().map(task => [task.id, task]));
  for (const item of (await decisionsFor({ ...read, listed: undefined }, { ...viewer, all: true })).mine) { // what the server lists is nobody's in particular
    const other = item.for;
    if (item.agentId === undefined || other === undefined || !isDecision(item) || awaiting.has(item.agentId) || waitingOn.has(item.agentId)) continue;
    if (other === viewer.principalId || viewer.identities.includes(other) || !viewer.sees.agent(item.agentId)) continue;
    const task = item.stage !== undefined ? tasks.get(item.ref) : undefined;
    if (task !== undefined && !viewer.sees.task(task)) continue; // somebody's work this person may not see says nothing about them
    // A chat identity nobody on the roster answers to reads back as itself ("feishu:ou_…"): an account id on a row the whole
    // sandbox sees is a disclosure, and unreadable besides. Then the row says only that it waits on somebody else.
    const name = item.forAccount ? read.holderName?.(other) ?? other : read.nameOf(other);
    waitingOn.set(item.agentId, { kind: item.kind, ...(name !== other ? { name } : {}) });
  }
  return { awaiting, waitingOn, reader };
}

/** The world with each record read at most once: two projections of one request see the same records. */
function readOnce(world: DecisionWorld): DecisionWorld {
  const memo = <T>(read: () => T): (() => T) => {
    let kept: { value: T } | undefined;
    return () => {
      kept ??= { value: read() };
      return kept.value;
    };
  };
  return {
    ...world, tasks: memo(() => world.tasks()), questions: memo(() => world.questions()), approvals: memo(() => world.approvals()), drafts: memo(() => world.drafts()),
    paused: memo(() => world.paused()), exceptions: memo(() => world.exceptions()), routinesHeld: memo(() => world.routinesHeld()), undeliverable: memo(() => world.undeliverable()),
    unanswered: memo(() => world.unanswered()), personIds: memo(() => world.personIds()), agentIds: memo(() => world.agentIds()),
  };
}

export class AgentFacts {
  /** Conversations the agent has spoken in since its turn began, so a streamed reply counts once. */
  private readonly spoke = new Set<string>();
  /** The step each running turn is on, by agent and conversation, until that turn ends; the newest last (INV-2850). */
  private readonly doing = new Map<string, { agentId: string; conversation: string; phrase: Phrase }>();

  /** The installation's one Admin, whom the operator's credential stands for (INV-1681); wired by the client API, which knows the roster. */
  soleAdmin?: () => string | undefined;
  /** Whether several people share this installation; wired with the above. On one person's own, everything that moves is theirs. */
  organisation?: () => boolean;

  constructor(readonly state: ConversationState, private readonly deps: AgentFactsDeps) {}

  /**
   * Whose unread a look or a row is (INV-2708): a person's roster id. The operator — the page with nobody signed in, `""` — and the
   * installation's one Admin are one reader, as a token minted with nobody signed in is that Admin's, so the page and that Admin's
   * phone clear each other's count.
   */
  readerOf(principalId: string): string {
    return principalId === "" || principalId === this.soleAdmin?.() ? "" : principalId;
  }

  /** One conversation's facts as this reader sees them; a hidden thread counts nothing. */
  forConversation(agentId: string, conversation: string, principalId: string): ConversationFacts {
    return isHiddenConversation(conversation) ? { agentId, conversation, unreadCount: 0 } : this.state.summary(agentId, conversation, this.readerOf(principalId));
  }

  /** This reader looked: the page's own write (`POST /api/agents/viewed`), for a reader the client API names. A hidden thread keeps nothing. */
  markRead(agentId: string, conversation: string, principalId: string): ConversationFacts {
    if (isHiddenConversation(conversation)) return this.forConversation(agentId, conversation, principalId);
    return this.state.viewed(agentId, conversation, undefined, this.readerOf(principalId));
  }

  /**
   * A turn's events: the first prose of a turn in a conversation is the agent speaking; the turn's end resets that
   * conversation and no other (INV-2850). Turns of one agent run side by side, so the end of a fork's or a chat thread's
   * turn used to clear what the main turn had said and was doing, and a streamed reply was counted unread again. A
   * request to interrupt is not an end: only `turn_ended` is.
   */
  noteTurnEvent(event: { type: string; agentId?: string; conversation?: string; tool?: string; input?: unknown }): void {
    if (event.agentId === undefined) return;
    const conversation = event.conversation ?? "main";
    const key = `${event.agentId}\u0000${conversation}`;
    if (event.type === "tool_start" && event.tool !== undefined) {
      this.doing.delete(key);
      this.doing.set(key, { agentId: event.agentId, conversation, phrase: activityPhrases(event.tool, event.input) });
    }
    else if (event.type === "text") {
      if (this.spoke.has(key) || isHiddenConversation(conversation)) return;
      this.spoke.add(key);
      const person = this.deps.person?.(event.agentId, conversation);
      this.state.note({ kind: "agentSaid", agentId: event.agentId, conversation, ...(person !== undefined ? { person } : {}) });
    } else if (event.type === "turn_ended") {
      this.spoke.delete(key);
      this.doing.delete(key);
    }
  }

  /** A message on its way to the agent: the person's own words are activity; the host's and a teammate's are not. */
  noteInbound(agentId: string, conversation: string, message: { fromId: string; synthetic?: boolean; origin?: string; messageId?: string }, person?: string): void {
    if (isHiddenConversation(conversation)) return;
    this.state.note({ kind: activityOfInbound(message), agentId, conversation, ...(person !== undefined ? { person } : {}) });
  }

  /**
   * The row's facts: the agent's conversations folded, and the marker. Hidden internal threads (forks, peer/work/audit
   * threads hidden by `registry.listConversations`) are not counted: nobody can open them from the page to clear an
   * unread badge, so counting them leaves a permanent unread count on the row. `waits`: what the agents wait on the
   * person the request is for (`agentWaits`), and who they are; none given, nothing waits, and the unread are as somebody who
   * never looked on their own reads them.
   */
  forAgent(agentId: string, waits?: AgentWaits): AgentRowFacts {
    const own = this.state.all(waits?.reader === undefined ? undefined : this.readerOf(waits.reader)).filter(facts => facts.agentId === agentId && !isHiddenConversation(facts.conversation));
    const latest = (pick: (facts: ConversationFacts) => string | undefined): string | undefined =>
      own.map(pick).filter((at): at is string => at !== undefined).sort().at(-1);
    const member = waits?.reader !== undefined && waits.reader !== "" && this.organisation?.() === true ? waits.reader : undefined;
    const moved = member === undefined ? undefined : own.map(facts => this.state.movedFor(agentId, facts.conversation, member, this.readerOf(member)));
    const mineAt = moved?.map(one => one.at).filter(at => at !== undefined).sort().at(-1);
    const unreadCount = own.reduce((sum, facts) => sum + facts.unreadCount, 0);
    const awaiting = waits?.awaiting.get(agentId), waitingOn = awaiting === undefined ? waits?.waitingOn.get(agentId) : undefined;
    const marker = awaiting !== undefined ? "blocked" : rowMarker({ unreadCount }, this.deps.working(agentId));
    const now = this.deps.now?.(agentId), step = this.deps.working(agentId) ? [...this.doing.values()].filter(at => at.agentId === agentId).at(-1) : undefined, // read only where a turn is running, so an idle agent has none
      doing = step === undefined ? undefined : { conversation: step.conversation, phrase: step.phrase };
    return {
      ...(now !== undefined ? { now } : {}), ...(doing !== undefined ? { doing } : {}),
      ...(latest(f => f.lastActivityAt) !== undefined ? { lastActivityAt: latest(f => f.lastActivityAt) } : {}),
      ...(latest(f => f.lastViewedAt) !== undefined ? { lastViewedAt: latest(f => f.lastViewedAt) } : {}),
      unreadCount,
      ...(moved !== undefined ? { mine: { ...(mineAt !== undefined ? { at: mineAt } : {}), unread: moved.some(one => one.unread) } } : {}),
      ...(unreadCount > 0 ? { unreadIn: own.filter(facts => facts.unreadCount > 0).map(facts => ({ conversation: facts.conversation, count: facts.unreadCount })) } : {}),
      ...(awaiting !== undefined ? { awaiting } : {}),
      ...(waitingOn !== undefined ? { waitingOn } : {}),
      ...(marker !== undefined ? { marker } : {}),
    };
  }
}

/** The page's two writes: it looked at a conversation, or asked to be reminded of one — each for the person looking (`reader`, as `agentWaits` names them). */
export async function agentFactsRoute(
  route: string,
  facts: AgentFacts,
  deps: { readJson: () => Promise<Record<string, unknown>>; refused: () => boolean; hasAgent: (id: string) => boolean; reader: string }
): Promise<{ status: number; body: unknown } | undefined> {
  if (route !== "POST /api/agents/viewed" && route !== "POST /api/agents/unread") return undefined;
  if (deps.refused()) return { status: 0, body: null };
  const body = await deps.readJson();
  const id = String(body.id ?? "");
  if (!deps.hasAgent(id)) return { status: 404, body: apiError("agent-unknown", { agent: id }) };
  const conversation = String(body.conversation ?? "main") || "main";
  const reader = facts.readerOf(deps.reader);
  return { status: 200, body: route === "POST /api/agents/viewed" ? facts.state.viewed(id, conversation, undefined, reader) : facts.state.markUnread(id, conversation, reader) };
}
