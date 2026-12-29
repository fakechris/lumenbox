/**
 * What waits on a person, read once for the page and the client API (INV-2214, docs/106 §4.2).
 *
 * The page's "waiting on you" (`GET /api/attention`) and `GET /api/v1/inbox` are one projection:
 * `attentionFor` (host/attention.ts) over the same records — approvals, Outbox drafts, questions,
 * the board's close proposals, reviews and requests, chains the bus paused, routines the host held,
 * failures handed to a person, secrets agents asked for — each filtered by what the person may reach,
 * and what the server lists beside them (`listed`: a box update, a spend line, a verification…). This
 * is where those records are gathered and filtered, so the two surfaces cannot drift apart; what needs
 * the person and what is information is decided once, in attention.ts (`classify`, docs/121 §3).
 */

import type { PausedChain } from "../agents/bus.ts";
import { type Attention, type AttentionItem, type SecretAsked, type UnsentStanding, attentionFor, fileItems, listedItem } from "../host/attention.ts";
import { maySeeHelp } from "../host/routine-help.ts";
import { dutyDisplayFilter, dutySnapshot } from "../host/duty-display.ts";
import type { ExceptionEntry } from "../host/exceptions.ts";
import { HOST_DOWN } from "../host/routine-stall.ts";
import { routineKeyIn, routineOfKey } from "../host/routine-ledger.ts";
import type { UnsentReply } from "../host/delivery-recovery.ts";
import type { Draft } from "../host/outbox-drafts.ts";
import type { Principals, Role } from "../host/principals.ts";
import type { PendingApproval } from "../host/policy.ts";
import type { WatchedQuestion } from "../host/question-expiry.ts";
import type { Task } from "../host/tasks.ts";
import type { Reach } from "./reach.ts";
import { mayReadWait, type MemberWait, type WaitStanding } from "./member-waits.ts";

/** The records decisions are made from, as the server has them now. */
export interface DecisionWorld {
  tasks(): readonly Task[];
  /** Whether a name a task kept is listed for this viewer (goal-resume.ts `taskListedFor`). */
  taskIsOf?(kept: string, viewer: Pick<Viewer, "principalId">): boolean;
  questions(): readonly WatchedQuestion[];
  approvals(): readonly PendingApproval[];
  drafts(): readonly Draft[];
  paused(): readonly PausedChain[];
  exceptions(): readonly ExceptionEntry[];
  dutyFilter?(): ReturnType<typeof dutyDisplayFilter>;
  receiptReviews?(viewer: Viewer): AttentionItem[];
  /** Routines the host stopped, with the box each runs in (undefined: the installation's own). */
  routinesHeld(): Promise<readonly { slug: string; name: string; at: string; by: string; code: string; reason: string; boxId?: string; agentId?: string }[]>;
  undeliverable(): readonly { id: string; chatKey: string; purpose: string; attempts: number; lastError?: string }[];
  /** Replies to a chat whose send was not confirmed and that are still owed (INV-2849). */
  unsentReplies?(principalId: string, role?: Role): readonly (UnsentReply & { standing: UnsentStanding; ownerId?: string })[];
  /** Questions put to an agent on outside work that nobody answered: the operator's alone. */
  unanswered(): readonly { work: string; agent: string; detail: string; deadline?: string }[];
  nameOf(id: string): string;
  /** The name of whoever holds a chat account now; absent or undefined, the account is shown as nobody in particular. */
  holderName?(account: string): string | undefined;
  personIds(): ReadonlySet<string>;
  agentIds(): ReadonlySet<string>;
  chatKeyOf(conversation: string): string | undefined;
  active(task: Task): boolean;
  checkPending(task: Task): boolean;
  workOf(agentId: string): string;
  /** The installation's own box, where a routine with no box runs. */
  defaultBoxId(): string;
  /** Secrets and settings agents asked for and nobody has answered (secret-requests.ts). */
  secrets?(): readonly SecretAsked[];
  /** Desktops agents handed to a person and nobody has taken back (INV-2880). */
  handovers?(): readonly (MemberWait & { id: string; agentName: string; instruction: string; reason: string; conversation?: string })[];
  waitStanding?(wait: MemberWait, viewer: Viewer): WaitStanding;
  /** What the server lists for this viewer from its own ledgers (listed-items.ts): filed by attention.ts like every other item. */
  listed?(viewer: Viewer): readonly AttentionItem[];
}

/**
 * `DecisionWorld.nameOf`: an agent's name, else the name of the roster person a roster id is, else the id itself, which a
 * row never shows (agent-facts.ts). A question put to a chat account is named by `holderName`, who holds it now (INV-2360).
 */
export function decisionNames(agentName: (id: string) => string | undefined, people: Pick<Principals, "byId">): (id: string) => string {
  return id => agentName(id) ?? people.byId(id)?.name ?? id;
}

/** Who is looking, and what they may reach (reach.ts). `all`: the installation's own credential, the operator. */
export interface Viewer {
  principalId: string;
  identities: readonly string[];
  all: boolean;
  role?: Role | undefined;
  sees: { agent(agentId: string): boolean; box(boxId: string): boolean; task(task: Task): boolean };
}

/** The viewer a page request is for: the signed-in person and their reach, or — nobody signed in — the operator, who sees all. */
export function viewerOf(person: { id: string; identities: readonly string[]; aliases?: readonly string[] } | undefined, reach: Reach, role?: Role): Viewer {
  // The ids the roster folded into this person are theirs too: a record kept under one (whom a request waits on) is not rewritten by the merge.
  return { principalId: person?.id ?? "", identities: [...(person?.identities ?? []), ...(person?.aliases ?? [])], all: person === undefined, role, sees: { agent: reach.agent, box: reach.box, task: reach.task } };
}

/**
 * The open questions a viewer is asked: a question is its agent's, so nobody outside that agent's boxes is asked it. One put to
 * a person (`asker`, `forPerson`) waits on that person alone, which attentionFor decides for every surface (INV-2329). The page's
 * attention and `/api/v1`'s work read this one list, so a row and a `Work` say the same of what waits on them (INV-2750).
 */
export function questionsFor(world: Pick<DecisionWorld, "questions">, viewer: Pick<Viewer, "all" | "sees">): WatchedQuestion[] {
  return world.questions().filter(question => viewer.all || question.agentId === undefined || viewer.sees.agent(question.agentId));
}

/**
 * The work that waits on a person, read off what needs them (`Attention.mine`): each item as it is, then the work a question listed as
 * itself was asked on (`tasks`, INV-2750), which has no item of its own; an item of the work's own comes first. `/api/v1`'s `waitsOnMe`
 * and the page's "Waiting on you" both read this, so the two cannot differ (INV-2773). Plain: the page runs it as its own source.
 */
export function owedWork<T extends { ref: string; tasks?: readonly string[] }>(mine: readonly T[]): T[] {
  const own = new Set(mine.map(item => item.ref));
  return [...mine, ...mine.flatMap(item => (item.tasks ?? []).filter(ref => !own.has(ref)).map(ref => ({ ...item, ref })))];
}

/** A readable wait does not ask a viewer to act. */
export function mayActOnAttention(role?: Role): boolean {
  return role !== "viewer";
}

export function seesWait(world: DecisionWorld, viewer: Viewer, wait: MemberWait): boolean {
  return world.waitStanding ? mayReadWait(world.waitStanding(wait, viewer)) : viewer.all || viewer.sees.agent(wait.agentId);
}

/** The waits a viewer reads, each nobody is recorded as asking for marked so: it fell to them as the operator (INV-2976). */
function waitsSeen<T extends MemberWait>(world: DecisionWorld, viewer: Viewer, waits: readonly T[]): (T & { unowned?: true })[] {
  return waits.filter(wait => seesWait(world, viewer, wait)).map(wait => (world.waitStanding?.(wait, viewer) === "unowned" ? { ...wait, unowned: true as const } : wait));
}

/** `now`: the moment the list is read at; the clock's, unless a caller that must not depend on it (a test) says. */
export async function decisionsFor(world: DecisionWorld, viewer: Viewer, now?: Date): Promise<Attention & { readOnly?: true }> {
  const { sees, all } = viewer;
  const agentOk = (agentId: string | undefined) => all || agentId === undefined || sees.agent(agentId);
  const eligible = world.dutyFilter?.();
  const found = attentionFor({
    principalId: viewer.principalId,
    identities: viewer.identities, ...(world.taskIsOf ? { owns: (kept: string) => world.taskIsOf!(kept, viewer) } : {}),
    tasks: world.tasks().filter(task => all || sees.task(task)),
    questions: questionsFor(world, viewer),
    nameOf: world.nameOf,
    unanswered: world.unanswered(),
    workOf: world.workOf,
    personIds: world.personIds(),
    // A chain is shown to whoever reaches either of its two agents: names and turns of agents nobody may see stay unseen.
    paused: world.paused().filter(chain => all || sees.agent(chain.fromId) || sees.agent(chain.toId)),
    agentIds: world.agentIds(),
    approvals: waitsSeen(world, viewer, world.approvals()),
    secrets: waitsSeen(world, viewer, world.secrets?.() ?? []),
    handovers: waitsSeen(world, viewer, world.handovers?.() ?? []),
    outbox: waitsSeen(world, viewer, world.drafts()),
    undeliverable: world.undeliverable(),
    unsentReplies: world.unsentReplies?.(viewer.principalId, viewer.role) ?? [],
    exceptionsHanded: world.exceptions().filter(entry => entry.handedAt !== undefined && entry.skip === undefined && entry.urgent !== true && entry.notice !== true && entry.resolvedAt === undefined && agentOk(entry.agent)),
    // A notice no chat door could carry (INV-2680): it waits on a person from the moment it is left, until dismissed.
    notices: world.exceptions().filter(entry => entry.notice === true && maySeeHelp(entry.help, viewer.principalId, viewer.role === "admin" || all) && entry.resolvedAt === undefined && agentOk(entry.agent))
      .map(entry => {
        const snapshot = eligible && entry.help && dutySnapshot(entry, viewer.principalId);
        if (!snapshot || !eligible?.(entry) || !viewer.sees.box(routineOfKey(entry.subject).boxId ?? world.defaultBoxId())) return entry;
        return { ...entry, dutyView: { snapshot, hidden: entry.display?.hidden === true } };
      }),
    // An urgent event waits on a person from the moment it arrives (INV-2643), and leads the list.
    urgentEvents: world.exceptions().filter(entry => entry.urgent === true && entry.skip === undefined && entry.resolvedAt === undefined && agentOk(entry.agent)),
    // A routine's skipped windows wait on a person without anybody handing them over (INV-2646); the host having been down asks for nothing.
    routinesStalled: world.exceptions().flatMap(entry => (entry.skip !== undefined && entry.skip.code !== HOST_DOWN && entry.resolvedAt === undefined && agentOk(entry.agent) ? [{ ...entry, skip: entry.skip }] : [])),
    routinesHeld: (await world.routinesHeld()).filter(entry => sees.box(entry.boxId ?? world.defaultBoxId()))
      // Its key tells two boxes' routines of one slug apart: the item's ref, so its v1 id is one routine's (INV-2758).
      .map(({ slug, name, at, by, code, reason, agentId, boxId }) => ({ slug, name, at, by, code, reason, key: routineKeyIn(slug, boxId, world.defaultBoxId()),
        ...(agentId !== undefined ? { agentId } : {}), ...(boxId !== undefined ? { boxId } : {}) })),
    chatKeyOf: world.chatKeyOf,
    active: world.active,
    checkPending: world.checkPending,
    ...(all ? { all: true } : {}), ...(now !== undefined ? { now } : {}),
  });
  fileItems(found, world.listed?.(viewer) ?? []);
  fileItems(found, world.receiptReviews?.(viewer) ?? []);
  if (!all && !mayActOnAttention(viewer.role)) return {
    ...found, readOnly: true, mine: [], unread: [...found.unread, ...found.mine.map(item => ({ ...item, decision: false }))],
  };
  return found;
}

/** Use the same pending receipts as Automations, independently of dismissed or expired notices. */
export function routineAttention(
  scheduler: Pick<import("../host/schedule.ts").Scheduler, "holds" | "executions" | "incidents" | "status">,
  owner: (agent: string) => string | undefined, home: () => string, agentOf: (id: string) => { id: string; name: string } | undefined
): Pick<DecisionWorld, "routinesHeld" | "receiptReviews" | "dutyFilter"> {
  return {
    dutyFilter: () => dutyDisplayFilter(scheduler),
    routinesHeld: async () => (await scheduler.status({ includeListeners: true })).flatMap(entry => entry.hold && !entry.leftOff ? [{ // switched off by hand as well: nobody is waiting for it (INV-3416)
      slug: entry.slug, name: entry.name, ...entry.hold, ...(entry.boxId ? { boxId: entry.boxId } : {}), ...(entry.agent ? { agentId: entry.agent } : {}),
    }] : []),
    receiptReviews: viewer => scheduler.incidents.reviewCounts().flatMap(({ key, agent, count, effectIds }) => {
      const { boxId } = routineOfKey(key), member = agentOf(agent);
      if (!member || !viewer.sees.box(boxId ?? home()) || !viewer.sees.agent(member.id)) return [];
      const responsible = owner(member.id);
      if (!viewer.all && (responsible ? viewer.principalId !== responsible : viewer.role !== "admin")) return [];
      const effectsOnly = effectIds.length === count;
      const item = listedItem.receiptReview(key, member, count, effectsOnly);
      if (effectsOnly && responsible && responsible === viewer.principalId && mayActOnAttention(viewer.role) && item.receiptCheck) {
        item.receiptCheck.effectIds = effectIds;
      }
      return [item];
    }),
  };
}
