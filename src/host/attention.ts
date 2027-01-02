import { presentation, strength } from "./notification.ts";
import { canRetryException, type RoutineWork } from "./routine-retry-policy.ts";
import { UNREAD_SUBJECT, unreadNames } from "./skills-unread.ts";
import { handler } from "./routine-help.ts";
import { taskAudience } from "./task-audience.ts";
/**
 * What is waiting on me, and what I am waiting on (INV-543).
 *
 * Every surface we have answers "what does the system have": a board of everyone's tasks,
 * a list of every box, a transcript per agent. None of them answers the question a person
 * actually arrives with — *what needs me?* — and the four follow-through rails (INV-526…
 * 535) have been quietly assembling the answer: a question put to somebody with a clock
 * on it, a close proposal with a window, a task whose requester has been nudged twice, a
 * review nobody has accepted.
 *
 * This is the projection of those, per person, with the deadline each one carries. Two
 * lists, because they are two different feelings: **owed by me** is work that stops if I
 * do nothing, and **owed to me** is work I am waiting on somebody else for. Nothing here
 * decides anything or hides anything: it reads the same records the board and the watch
 * already keep, filtered to one principal.
 *
 * docs/51 §3.3 cut the "unified attention ledger" down to a routine's state projection,
 * because a per-turn injection of everything open is a prompt nobody reads. This is the
 * other half of that cut — the half for people, on demand.
 */

import { isLive, type Task } from "./tasks.ts";
import { questionFor, type WatchedQuestion } from "./question-expiry.ts"; import { agentCaseText, questionLeanText } from "./consent-case.ts";
import { describeStale, mandateHeld } from "./mandate.ts";
import { attentionFlag } from "./task-flag.ts"; import { answerStands, choiceOf, openWait } from "./task-meaning.ts";
import { claimedButNotDelivered } from "./task-deliverables.ts";
import { DOCKER_WORK } from "./box-paths.ts"; import { openBlockers } from "./task-deps.ts";
import { missedRoutineSend, type Draft } from "./outbox-drafts.ts";
import { askLines, askOf, type PersonAsk } from "./person-ask.ts"; import { receiptOf } from "./person-word.ts";
import { questionsOn, STAGE_LABEL, stageWorldOf, type TaskStage, taskStage } from "./task-stage.ts";
import { routineOfKey } from "./routine-ledger.ts";
import { endsInAutomations, routineAttention, type StallFacts, stallWords, wayOut } from "./routine-stall.ts";
import { dispatchablePursuit, requestWait } from "./request-settlement.ts";
import { holdsConversation } from "./task-attention.ts";
import { ageingArchiveAt } from "./task-aging-sweep.ts";
import { APPROVAL_MAX_AGE_MS, describeAge } from "./approval-wait.ts";
import { inReviewSince, REVIEW_LAPSE_MS } from "./review-settle.ts";
import { CREDENTIALS_WAITING_PREFIX } from "./credential-coverage.ts";
import { CredentialWaits } from "./credential-waits.ts";
import type { UnsentReply } from "./delivery-recovery.ts";
import type { Phrase } from "./activity-phrase.ts";

export interface AttentionItem {
  kind: "approval" | "verification" | "question" | "close-proposal" | "review" | "nudged" | "waiting" | "unanswered" | "paused" | "reauthorize" | "undeliverable" | "flagged" | "box-update"
    | "boundary-probe" | "provider-resting" | "team-memory" | "spend-limit" | "routine-paused" | "org-knowledge" | "exception" | "outbox" | "secret" | "handover" | "credentials";
  /** What to open: a task id, or the conversation a question was asked in. */
  ref: string;
  /** In English: what the client API and push carry. Where the host composed it, `titleParts` is what it was composed from. */
  title: string;
  /** The facts a host-composed title says (INV-2883), for the page to word in its own language. Absent where the title is somebody's own words: a task's, an agent's question. */
  titleParts?: TitleParts;
  /** One line a person can act on without opening anything. */
  detail: string;
  reauthorization?: { requesterName?: string; accessLost: boolean; automatic: boolean };
  /**
   * For a reply to a chat whose send was not confirmed (INV-2849): the owed reply's id, which sending it again or discarding it
   * names; when; and whether it is known not to have gone (`not-sent`) or may have arrived (`unknown`). `error`: the host's sentence.
   */
  reply?: { id: string; at: string; fate: "not-sent" | "unknown"; where: string; error: string; standing: UnsentStanding };
  /** On a wait nobody is recorded as asking for (member-waits.ts `waitOwner`, INV-2976): it fell to the Admin reading it, as the operator, and the row says so. */
  unowned?: true;
  /**
   * Whether it needs the person (docs/121 §3): silence is not safe — the work cannot go on without them, or what happens next leaves
   * the box, cannot be undone, costs money or changes a permission. Set here, at the source, for every item (`classify`); one that is
   * not can be recorded only or listed as information (`Attention.unread`), and counted under "Needs you" nowhere.
   */
  decision?: boolean;
  /** What happens if the person does nothing (docs/121 §4): for an item that needs them, the consequence; for information, its default. */
  ignored?: Ignored;
  /** When the clock runs out, if it does. */
  deadline?: string;
  /** Which agent or person this is with. */
  with?: string;
  /** The agent it waits with, by id: what an agent's row and the desktop's "needs you" are read from (INV-2350). */
  agentId?: string;
  /** The one person it waits on, when it is one person's: a question put to them, their own work's close or re-authorising (INV-2350). */
  for?: string;
  /** `for` is the chat account a question was put to, not a roster id: it is named by who holds that account now. */
  forAccount?: true;
  dutyView?: { snapshot: string; hidden: boolean };
  duty?: { kind: import("./routine-help.ts").HelpKind; version: number; process: string; alertId?: string; question?: string; asked?: string; at?: string; runId?: string };
  /** The task's stage by the table in task-stage.ts (INV-1464), on items that are about a task. */
  stage?: TaskStage;
  /** The request has no registered continuation and is back with its requester. */
  requestWait?: "handoff";
  /** For a question asked in a task's conversation: the work that waits on the person through it, which has no item of its own (INV-2750). */
  tasks?: string[];
  /** For a question: whom an answer goes to and the choices offered, so it can be answered where it is listed (INV-1825). */
  choice?: { id: string; question: string };
  resolution?: { kind: "expired" | "notice" | "task" | "inspect" | "resend" | "retry" | "unreported" | "help"; subject?: string; help?: string };
  answer?: { agentId: string; conversation: string; options?: string[]; questionId?: string }; // questionId: an AskUser question's own id, which a phone's answer names (INV-2214)
  /** An Outbox draft (INV-1739), whole: the page shows the words, the target, the background and the case. */
  /** The member's own request, read from its note (INV-1923): what is in the way, the action, the sentences. */
  ask?: PersonAsk;
  receiptCheck?: { routine: string; count: number; effectIds?: string[] };
  expired?: { target: string; at: string; boxId?: string; unsent?: true };
  draft?: Pick<Draft, "id" | "kind" | "target" | "body" | "why" | "background" | "taskId" | "level" | "agentName" | "createdAt" | "routine">;
  /** Routine identity when this item can rerun a missed/blocked routine window from Needs you (INV-2960). */
  routine?: { slug: string; boxId?: string; missed?: number; since?: string; /** The run a handed failure is about, so its row is marked among the routine's runs (INV-3240). */ run?: string };
  /** A routine's skipped windows (INV-2646), whole: the page words the count, the cause and the way out in its own language. */
  stall?: StallFacts;
  /** An urgent event, or an urgent routine's stall (INV-2643): listed before everything else. */
  urgent?: true;
  /** A record nobody asked for that holds a conversation (INV-2676): which one, and why it waits. The page words it. */
  holds?: { conversation: string; reason?: string };
  /** A nudged task the ageing sweep archives if nobody answers: when (INV-2680). The page words it. */
  archiveAt?: string;
  /** Where pressing it lands (INV-2739, docs/121 §4): its conversation and, where the record has one, the message it is about. */
  at?: ItemAnchor;
  /** Not about a message: the place that resolves it (INV-2739), so no row is pressed for nothing. */
  place?: ItemPlace;
}

/**
 * The message an item is about (INV-2739): an AskUser question by its id; else the turn that asked or delivered,
 * whose last words to the person are the message; else the person's message that opened the work. With none of the
 * three, the conversation itself. The transcript read centres its window on it (web/request-thread.ts `anchorAt`).
 */
export interface ItemAnchor { agentId: string; conversation: string; question?: string; turn?: string; message?: string }
/** A place on the page: a Settings pane, a routine in Automations, what went wrong, an agent, a verification report. */
export type ItemPlace = { view: "settings"; pane: string } | { view: "auto"; routine: string; boxId?: string } | { view: "system" } | { view: "chat"; agentId: string } | { view: "report"; id: string };

/** A task's item lands on the latest move its member made on it, else on the message that opened it (INV-2739). */
export function taskAnchor(task: Task): ItemAnchor | undefined {
  if (task.assigneeId === undefined) return undefined;
  const turn = task.history.findLast(change => change.run !== undefined && change.by === task.assigneeId)?.run;
  const where = { agentId: task.assigneeId, conversation: task.conversation ?? "main" };
  return turn !== undefined ? { ...where, turn } : task.sourceMessageId !== undefined ? { ...where, message: task.sourceMessageId } : where;
}

export interface Attention {
  /** Every live task's stage by the table (INV-1464), whoever it is with. */
  stages: Record<string, TaskStage>;
  /** Needs me (docs/121 §3): nothing moves, or nothing safe happens, until I answer. Only these are counted anywhere. */
  mine: AttentionItem[];
  /** For my information (docs/121 §3): what I may read, each with the default that applies if I do nothing. Never counted under "Needs you". */
  unread: AttentionItem[];
  /** Past information, still readable. Never an approval, outstanding question or uncertain delivery. */
  history?: AttentionItem[];
  /** Relative to the host clock so an idle client can ask again without trusting its own clock. */
  retireInMs?: number;
  /** Waiting on somebody else, for me. */
  theirs: AttentionItem[];
}

export interface AttentionInput {
  principalId: string;
  /** Every identity this person speaks from, so a question asked in Feishu is theirs on the web. */
  identities: readonly string[];
  /**
   * Whether a name a task kept (who asked, whom it waits on) is this person, by the roster and never by who holds a sign-in
   * today (web/goal-resume.ts `taskListedFor`). It narrows what `identities` lists and adds nothing: a name no member holds
   * is on nobody's list, and an Admin closes that work from its own panel (INV-3434). Absent: by `identities` alone.
   */
  owns?: (kept: string) => boolean;
  tasks: readonly Task[];
  questions: readonly WatchedQuestion[];
  nameOf: (id: string) => string;
  /**
   * Questions put to one of our agents on a work item that got no answer (INV-556). Shown
   * to the operator only: the person who asked is an actor over there, and mapping them
   * onto a principal here is INV-575. Until then, "somebody asked and nobody answered" is
   * the installation's problem, and hiding it from the one caller who can act on it would
   * be a strange kind of privacy.
   */
  unanswered?: readonly { work: string; agent: string; detail: string; deadline?: string }[];
  /** The work directory of an agent's box (`workDir`, box-paths.ts): where the files its submission names are (INV-1737). The image's when not given. */
  workOf?: (agentId: string) => string;
  /** The agents (INV-1647): a task an agent reviews is the team's to settle, not the person's. */
  agentIds?: ReadonlySet<string>; personIds?: ReadonlySet<string>;
  /** Pending approvals, the most common block (INV-1622/1627): one item each, answered from the strip. */
  approvals?: readonly { unowned?: true; id: string; agentId: string; agentName: string; description: string; action?: string; phrase?: Phrase; requestedAt: string;
    why?: string; taskLevel?: number; returnTo?: { conversation: string }; askedIn?: string }[];
  /** Secrets and settings an agent asked for with AskSecret (web/secret-requests.ts): only the person has them (docs/121 §8a row 3). */
  secrets?: readonly (SecretAsked & { unowned?: true })[];
  /** Desktops an agent handed to the person (HandOverDesktop, INV-2880): the agent waits, mid-task, until they hand it back. */
  handovers?: readonly { unowned?: true; id: string; agentId: string; agentName: string; instruction: string; reason: string; conversation?: string }[];
  /** Outbox drafts waiting for a person (INV-1739); each is listed once, as itself, never again as its consent record. */
  outbox?: readonly (Draft & { unowned?: true })[];
  /** Teammate chains the bus stopped (INV-1277): no person is in them, so anyone who reaches either agent may restart one (web/decisions.ts filters by reach). */
  paused?: readonly { fromName: string; toName: string; hops: number; at: string; fromId: string }[];
  /** Failures a person took on with Hand to me (INV-1741): theirs to settle — retry, fix or dismiss — from the Issues view. */
  exceptionsHanded?: readonly { work?: RoutineWork; outcome?: string; id: string; kind: string; subject: string; reason: string; attempt: number; task?: string; handedBy?: string; agent?: string }[];
  /** Routines the host stopped (INV-1665): failing K times in a row is one reason. Everyone's, since a person must turn it back on. */
  routinesHeld?: readonly { slug: string; name: string; at: string; by: string; code: string; reason: string; agentId?: string; boxId?: string; key?: string }[];
  /** Routines whose windows keep being skipped (INV-2646): the exception list's open entries of that sort, one each however many windows. */
  routinesStalled?: readonly { id: string; subject: string; agent?: string; skip: StallFacts; urgent?: true }[];
  /** Urgent events nobody has dismissed (exceptions.ts `noteUrgentEvent`, INV-2643): the host's own sentence about each. */
  urgentEvents?: readonly { id: string; reason: string; attempt: number; agent?: string }[];
  /** Notices no chat door could carry to a person (exceptions.ts `noteForPeople`, INV-2680): the host's sentence about each, until dismissed. */
  notices?: readonly { dutyView?: AttentionItem["dutyView"]; firstAt?: string; task?: string; id: string; reason: string; attempt: number; agent?: string; subject?: string; help?: import("./routine-help.ts").RoutineHelp }[];
  /**
   * No person: the installation's own credential, which is the operator. They get
   * everything with a clock on it rather than nothing — an empty page for the one caller
   * who can act on all of it would be a strange kind of privacy.
   */
  /** Messages the host could not get into a chat after its retries (INV-1460): everyone's, since no person is in them yet. */
  undeliverable?: readonly { id: string; chatKey: string; purpose: string; attempts: number; uncertain?: boolean; lastError?: string }[];
  /** Replies to a chat whose send was not confirmed and that are still owed (delivery-recovery.ts `unsent`, INV-2849). */
  unsentReplies?: readonly (UnsentReply & { standing?: UnsentStanding; ownerId?: string })[];
  /** The chat a task's conversation delivers to, so an undeliverable message is matched to its task (INV-1464). */
  chatKeyOf?: (conversation: string) => string | undefined;
  /** Whether something of this task runs right now: the assignee's turn in its conversation, or a command it let go of. */
  active?: (task: Task) => boolean; checkPending?: (task: Task) => boolean;
  all?: boolean;
  now?: Date;
}


/** Each new source must choose a destination. A negative answer to "does
 * someone have to decide?" alone never earns a place in the inbox. */
const destinations = {
  approval: "decision", outbox: "decision", secret: "decision", handover: "decision",
  credentials: "decision", question: "decision", review: "decision", reauthorize: "decision",
  "routine-paused": "decision", exception: "decision", undeliverable: "decision", "team-memory": "decision",
  "boundary-probe": "decision", // an already refused probe explicitly carries decision: false
  verification: "information", "close-proposal": "information", nudged: "information", unanswered: "information",
  paused: "information", flagged: "information", "box-update": "information", "provider-resting": "information",
  "spend-limit": "information", "org-knowledge": "information", waiting: "record",
} satisfies Record<AttentionItem["kind"], "decision" | "information" | "record">;

function attentionRoute(item: Pick<AttentionItem, "kind" | "decision" | "stall">) {
  if (item.stall) {
    const route = routineAttention(item.stall.code, !!item.stall.held, item.stall.count);
    return route === "decision" && item.decision === false ? "information" : route;
  }
  const route = destinations[item.kind] ?? "record";
  if (route === "record" || item.decision === undefined) return route;
  return item.decision ? "decision" : "information";
}

export const isDecision = (item: Pick<AttentionItem, "kind" | "decision">): boolean => attentionRoute(item) === "decision";

export function itemPresentation(item: Pick<AttentionItem, "kind" | "decision" | "stall" | "urgent">, seen?: boolean) {
  return presentation({ route: attentionRoute(item), urgent: item.urgent === true, ...(seen !== undefined ? { seen } : {}) });
}

export function classify<T extends AttentionItem>(items: readonly T[]): T[] {
  return items.filter(item => {
    const shown = itemPresentation(item);
    if (shown.level === strength.silent) return false;
    item.decision = shown.decision;
    return true;
  });
}
/** Files listed items beside the others: what needs the person under `mine`, the rest under `unread`. */
export function fileItems(into: Pick<Attention, "mine" | "unread">, items: readonly AttentionItem[]): void {
  for (const item of classify(items)) (item.decision === true ? into.mine : into.unread).push(item);
}

/**
 * What happens if the person does nothing (docs/121 §4), as a fact the page words in its own language (`ui.next.ignored.<code>`)
 * and the client API in English (`ignoredText`). `at`: when it happens, where that is known; `who`: the agent; `value`: a default answer.
 */
export interface Ignored { code: IgnoredCode; at?: string; who?: string; value?: string }
export const IGNORED_WORDS = {
  "refused-at": "With no answer it expires at {at}; nothing is done.", // the code keeps its name for clients; an expiry is not a refusal (INV-2849)
  "fallback": "With no answer by {at} it goes with: {value}.",
  "agent-decides": "With no answer by {at}, {who} decides and says which way.",
  "secret-waits": "{who} goes on without it; nothing is saved until you do.",
  "handover-waits": "{who} stays where it is until you hand the desktop back.",
  "credentials-wait": "The work stays stopped until the credentials it needs are in place.",
  "work-waits": "The work stays stopped until the question is answered.",
  "stays-stopped": "It stays stopped; nothing runs on the old authority.",
  "review-lapses": "It closes unreviewed at {at}, not counted as accepted.",
  "review-waits": "Other work waits on it, so it waits for your word.",
  "routine-stays": "The routine stays paused; nothing else is affected.",
  "after-run": "The schedule can run again after the current run ends. Check coverage before repeating work.",
  "routine-skips": "Its windows keep being skipped until that changes.",
  "failure-stays": "It stays failed; nothing retries it.",
  "held": "The conversation stays held and its routines keep being skipped.",
  "undelivered": "The message stays pending.",
  "reply-waits": "It is not sent again by itself: send it again or discard it.",
  "reply-channel": "The person it answers sends it again or discards it; the channel is yours to check.",
  "not-remembered": "Nothing is remembered until you approve it.",
  "closes-at": "It closes at {at}.",
  "archived-at": "It is archived at {at}.",
  "stays-open": "It stays open as it is.",
  "chain-stopped": "They stay stopped; nothing else is affected.",
  "marked-stale": "Agents keep seeing it marked stale.",
  "box-stays": "The sandbox keeps running its current image.",
  "resumes-tomorrow": "It resumes tomorrow by itself.",
  "waits-until": "Every agent on it waits until {at}.",
  "nothing": "Nothing more happens.",
} as const;
export type IgnoredCode = keyof typeof IGNORED_WORDS;
/** The sentence, in English: what the client API and push carry (`ifIgnored`). */
export function ignoredText(ignored: Ignored): string {
  const at = ignored.at === undefined ? "" : `${ignored.at.slice(0, 16).replace("T", " ")}Z`;
  return IGNORED_WORDS[ignored.code].replace("{at}", at).replace("{who}", () => ignored.who ?? "its agent").replace("{value}", () => ignored.value ?? ""); // the words as written, "$&" and all
}
const plus = (from: string, ms: number): string | undefined => (Number.isNaN(Date.parse(from)) ? undefined : new Date(Date.parse(from) + ms).toISOString());

/**
 * What a title the host composed says (INV-2883), as the facts it is made of, the way `ignored` says what silence does: the host
 * does not know the page's language, so it gives the code and the facts and the page words them (`ui.next.title.<code>`,
 * `ui.next.title.kind.<kind>`). Its own English — the item's `title`, which the client API and push carry — is always these words
 * filled in (`titleText`), so the two cannot drift. `{s}` is "s" unless `n` is 1.
 */
export const TITLE_WORDS = {
  "outbox": "Approve or refuse: {who}'s {kind} to {where}",
  "approval": "Allow or refuse: {who} wants to {what}",
  "approval-consent": "Allow or refuse: {who} needs your consent",
  "secret": "Give {who} the secret {id}",
  "setting": "Give {who} the setting {id}",
  "handover": "Take over: {who} handed you its desktop",
  "handover-reason": "Take over: {who} handed you its desktop ({reason})",
  "credentials": "Give {who} the credentials its work needs: {title}",
  "chain-paused": "{who} ↔ {to}: paused after {n} turns with no person",
  "routine-paused": "Resume the routine {name}: paused, {reason}",
  "stop-or-keep": "Stop or keep: {title}",
  "retry": "Retry or dismiss: {kind} failed {n} time{s}: {what}",
  "retry-task": "Retry or dismiss: {id}: {kind} failed {n} time{s}: {what}",
  "door": "Check the door: {where}: {what} not delivered",
  "reply-unsent": "Not delivered: {who}'s reply to {where}",
  "unanswered": "{id}: nobody answered",
  "reauthorize": "Re-authorise or stop {id}: {title}",
  "review": "Confirm or send back: {title}",
  "choose": "Choose how to go on: {title}",
  "box-update": "The box can be updated",
  "spend-limit": "{who} is paused: its daily spend line was reached",
  "provider-resting": "{name} is out of usage",
  "probe": "A command from {who} matched a credential or access warning",
  "team-memory": "Approve or reject what {who} wants the team to remember",
  "team-memory-agent": "Approve or reject what an agent wants the team to remember",
  "verification": "{who} verified {id}: {title}",
  "org-review": "An organisation item you own is due for review ({id})",
  "org-stale": "An organisation item you own is stale: {what} was {kind} ({id})",
  "skills-unread": "Files of skills or automations could not be read: {what}",
} as const;
export type TitleCode = keyof typeof TITLE_WORDS;
/**
 * The blanks of `TITLE_WORDS`. `who`/`to`: agents by name. `kind`: one of a closed set the page has words for (a draft's, a failure's,
 * what happened to an item's evidence). `what`, `where`, `name`, `id`, `reason`, `title`: the record's own words, shown as they are.
 * `phrase`: the host's own sentence about a consent in both languages, which the page uses where it words an action (consent-phrase).
 */
export interface TitleParts { code: TitleCode; who?: string; to?: string; kind?: string; what?: string; where?: string; name?: string; id?: string; n?: number; reason?: string; title?: string; phrase?: Phrase }
/** The title in English: the words of `parts.code` with each blank filled, the record's own words put in as written. */
export function titleText(parts: TitleParts): string {
  const blanks: Record<string, unknown> = { ...parts, s: parts.n === 1 ? "" : "s" };
  return TITLE_WORDS[parts.code].replace(/\{(\w+)\}/g, (whole, name: string) => (blanks[name] === undefined ? whole : String(blanks[name])));
}
/** A title and the facts it says, to spread into an item: `title` is the English, so a site cannot give one without the other. */
const said = (code: TitleCode, facts: Omit<TitleParts, "code"> = {}): { title: string; titleParts: TitleParts } => {
  const parts: TitleParts = { code, ...facts };
  return { title: titleText(parts), titleParts: parts };
};

/** What goes first: a parked command and a question with a clock, then the rest (INV-1627). */
export function urgencyOf(kind: AttentionItem["kind"]): number {
  return kind === "approval" || kind === "outbox" ? 0 : kind === "question" || kind === "secret" || kind === "handover" || kind === "credentials" ? 1 : kind === "spend-limit" || kind === "paused" || kind === "routine-paused" ? 2 : 3;
}

/**
 * A secret or a setting an agent asked for, as it is listed. `listedAs`: what the item is named by, fixed when it was
 * asked — the secret's name, as a client has always known it, unless another agent's request for that name was already
 * waiting, and then the request's own id: two requests are two items, and neither answers for the other (INV-2849).
 */
export interface SecretAsked { id: string; listedAs?: string; agentId: string; agentName: string; description: string; kind?: "secret" | "value"; conversation?: string; principalId?: string; work?: import("../agents/work-attention.ts").WorkStamp }
export const secretRefOf = (request: SecretAsked): string => request.listedAs ?? request.id;

/** Where the viewer stands on a reply that did not go out (web/reply-owner.ts `ReplyStanding`, without "none": such a viewer is not shown it). */
export type UnsentStanding = "owner" | "unowned" | "operational";

export function attentionFor(input: AttentionInput): Attention {
  const now = (input.now ?? new Date()).getTime();
  const mine: AttentionItem[] = [], history: AttentionItem[] = [];
  // Presentation only. The terminal record must exist and its timestamp must be known.
  let nextRetirement = Infinity;
  const noticesAt = (at?: string) => {
    const remaining = Date.parse(at ?? "") + 24 * 60 * 60_000 - now;
    if (!Number.isFinite(remaining)) return mine;
    if (remaining <= 0) return history;
    nextRetirement = Math.min(nextRetirement, remaining);
    return mine;
  };
  const theirs: AttentionItem[] = [];
  const isMe = (id: string | undefined): boolean =>
    input.all === true || (id !== undefined && (id === input.principalId || input.identities.includes(id)));
  // A task's names are roster ids: a sign-in handed to somebody else brings them none of the first person's work (INV-3436).
  // So what was listed stays listed only where the roster agrees that the name is this person.
  const owns = (id: string | undefined): boolean => isMe(id) && (input.owns === undefined || input.all === true || id === undefined || input.owns(id));

  // What an agent drafted to send, held in the Outbox (INV-1739); then a command waiting for consent. Both stop the work until a person answers, so they go first.
  const drafted = new Set((input.outbox ?? []).map(draft => draft.approvalId));
  const asked = new Map((input.approvals ?? []).map(approval => [approval.id, approval.requestedAt]));
  for (const draft of input.outbox ?? []) {
    if (draft.status !== "waiting") {
      if (draft.routine && missedRoutineSend(draft)) {
        const { slug, reason } = draft.routine;
        const failed = draft.delivery?.delivered === false;
        const destination = draft.status === "expired" && !draft.delivery ? noticesAt(draft.decidedAt) : mine;
        destination.push({ kind: "exception", decision: false, ref: draft.id, agentId: draft.agentId, with: draft.agentName,
          ...(draft.unowned ? { unowned: true as const } : {}), ignored: { code: "nothing" },
          title: slug + (failed ? " delivery unconfirmed to " : " was not sent to ") + draft.target,
          detail: failed ? "Delivery unconfirmed. Verify the original sender and group before retrying." : "Approval expired. Nothing was sent.",
          resolution: { kind: "expired", subject: slug, help: failed ? "unconfirmed" : reason },
          expired: { target: draft.target, at: draft.delivery?.at ?? draft.createdAt,
            ...(draft.status === "expired" && !draft.delivery ? { unsent: true as const, ...(draft.routine.boxId ? { boxId: draft.routine.boxId } : {}) } : {}) } });
      }
      continue;
    }
    // A draft is its approval's consent, so it expires with it (approval-wait.ts).
    const refusedAt = plus(asked.get(draft.approvalId) ?? draft.createdAt, APPROVAL_MAX_AGE_MS);
    mine.push({
      kind: "outbox",
      ref: draft.id,
      ...said("outbox", { who: draft.agentName || input.nameOf(draft.agentId), kind: draft.kind, where: draft.target }),
      ...(refusedAt !== undefined ? { deadline: refusedAt, ignored: { code: "refused-at" as const, at: refusedAt } } : {}),
      detail: `${draft.body.replace(/\s+/g, " ").slice(0, 120)}${draft.level !== undefined ? ` · task L${draft.level}` : ""}${draft.routine !== undefined ? ` · routine ${draft.routine.slug} (${draft.routine.reason})` : ""}`,
      with: draft.agentName || input.nameOf(draft.agentId), agentId: draft.agentId, ...(draft.unowned ? { unowned: true as const } : {}),
      at: { agentId: draft.agentId, conversation: draft.conversation },
      ...(draft.routine !== undefined ? { routine: { slug: draft.routine.slug, ...(draft.routine.boxId !== undefined ? { boxId: draft.routine.boxId } : {}) } } : {}),
      draft: { id: draft.id, kind: draft.kind, target: draft.target, body: draft.body, why: draft.why, agentName: draft.agentName, createdAt: draft.createdAt, ...(draft.background !== undefined ? { background: draft.background } : {}), ...(draft.taskId !== undefined ? { taskId: draft.taskId } : {}), ...(draft.level !== undefined ? { level: draft.level } : {}), ...(draft.routine !== undefined ? { routine: draft.routine } : {}) },
    });
  }
  for (const approval of input.approvals ?? []) {
    if (drafted.has(approval.id)) continue; // the draft above is this consent, with its words
    const refusedAt = plus(approval.requestedAt, APPROVAL_MAX_AGE_MS); // the sweep expires what waited that long (approval-owners.ts)
    mine.push({
      kind: "approval",
      ref: approval.id,
      // the ledger replays one without its agent's name
      ...(approval.action !== undefined
        ? said("approval", { who: approval.agentName || input.nameOf(approval.agentId), what: approval.action, ...(approval.phrase !== undefined ? { phrase: approval.phrase } : {}) })
        : said("approval-consent", { who: approval.agentName || input.nameOf(approval.agentId) })),
      ...(refusedAt !== undefined ? { deadline: refusedAt, ignored: { code: "refused-at" as const, at: refusedAt } } : {}),
      detail: `${approval.description.replace(/\s+/g, " ").slice(0, 160)} · asked ${describeAge(approval.requestedAt, now)}${approval.taskLevel !== undefined ? ` · task L${approval.taskLevel}` : ""}${agentCaseText(approval.agentName || input.nameOf(approval.agentId), approval.why) !== undefined ? ` · ${agentCaseText(approval.agentName || input.nameOf(approval.agentId), approval.why)}` : ""}`, // the background and the agent's claim (INV-1651)
      with: approval.agentName || input.nameOf(approval.agentId), agentId: approval.agentId, ...(approval.unowned ? { unowned: true as const } : {}),
      at: { agentId: approval.agentId, conversation: approval.returnTo?.conversation ?? approval.askedIn ?? "main" },
    });
  }

  // A secret or a setting an agent asked for: nobody else has it. It waits in the conversation it was asked in, on its card.
  for (const request of input.secrets ?? []) {
    mine.push({
      kind: "secret", ref: secretRefOf(request), ...(request.unowned ? { unowned: true as const } : {}), ...said(request.kind === "value" ? "setting" : "secret", { who: request.agentName, id: request.id }), detail: request.description,
      with: request.agentName, agentId: request.agentId, at: { agentId: request.agentId, conversation: request.conversation ?? "main" }, ignored: { code: "secret-waits", who: request.agentName },
    });
  }

  // A desktop an agent handed over (INV-2880): it is mid-task and stays there until the person hands it back, so it is theirs to
  // answer where it was asked, on its card. Until it was listed here the page held the card, and said 1 where the sidebar said 0.
  for (const handover of input.handovers ?? []) {
    mine.push({
      kind: "handover", ref: handover.id, ...(handover.reason !== "" ? said("handover-reason", { who: handover.agentName, reason: handover.reason }) : said("handover", { who: handover.agentName })), detail: handover.instruction,
      with: handover.agentName, agentId: handover.agentId, ...(handover.unowned ? { unowned: true as const } : {}),
      at: { agentId: handover.agentId, conversation: handover.conversation ?? "main" }, ignored: { code: "handover-waits", who: handover.agentName },
    });
  }

  // A question with my name on it. The default and the deadline travel with it, because
  // "answer this or it decides for you" is the whole point of the clock (INV-526/533). Put to
  // somebody — the identity a chat reached, or the person whose turn asked — it waits on them
  // alone; the others in the sandbox still read it in the conversation (INV-2329). Put to
  // nobody in particular, it waits on everyone who reaches its agent (web/decisions.ts).
  for (const question of input.questions) {
    if (question.expiresAt <= now) continue;
    const putTo = questionFor(question);
    if (putTo !== undefined && !isMe(putTo)) continue;
    mine.push({
      kind: "question",
      ref: question.conversation,
      title: question.question,
      detail:
        (question.fallback !== undefined
          ? `${question.agentName} is waiting; with no answer it goes with: ${question.fallback}`
          : `${question.agentName} is waiting; with no answer it decides and says which way`) + (questionLeanText(question.agentName, question.recommended) !== undefined ? ` · ${questionLeanText(question.agentName, question.recommended)}` : ""), // INV-1651
      deadline: new Date(question.expiresAt).toISOString(),
      ignored: question.fallback !== undefined ? { code: "fallback", at: new Date(question.expiresAt).toISOString(), value: question.fallback }
        : { code: "agent-decides", at: new Date(question.expiresAt).toISOString(), who: question.agentName },
      with: question.agentName, agentId: question.agentId, ...(putTo !== undefined ? { for: putTo, ...(question.asker !== undefined ? { forAccount: true as const } : {}) } : {}),
      answer: { agentId: question.agentId, conversation: question.conversation, ...(question.options !== undefined ? { options: question.options } : {}), questionId: question.id },
      at: { agentId: question.agentId, conversation: question.conversation, question: question.id },
    });
  }

  // A chain the budget stopped: two agents were talking past the limit with nobody in the
  // loop. Anyone can bring a person back in by speaking to either of them.
  for (const chain of input.paused ?? []) {
    mine.push({
      kind: "paused",
      ref: chain.fromId,
      ...said("chain-paused", { who: chain.fromName, to: chain.toName, n: chain.hops }),
      detail: `${chain.fromName} wanted to message ${chain.toName} again; message either of them to let them continue`, ignored: { code: "chain-stopped" },
      with: chain.fromName, agentId: chain.fromId, at: { agentId: chain.fromId, conversation: "main" },
    });
  }

  // Keep idle holds on the routine itself. Their keys still cover the matching skip below.
  for (const held of input.routinesHeld ?? []) {
    if (routineAttention(held.code, true) === "record") continue;
    const when = `Paused ${held.at.slice(0, 16).replace("T", " ")}Z`, who = held.agentId !== undefined ? input.nameOf(held.agentId) : "its agent";
    mine.push({
      kind: "routine-paused", ref: held.key ?? held.slug, ...said("routine-paused", { name: held.name, reason: held.reason }), ignored: { code: "routine-stays" },
      // What ends it is the cause's own (INV-2646): nobody writing is not a failure to fix, and its count is not a failure count.
      detail: held.code === "consecutive_failures" ? `${when}; fix the cause, then resume it — its failure count starts again.` : `${when}. ${wayOut({ ...held, held: true }, who)}`,
      // Its box goes with it, so Turn on reaches this routine and not another box's of the slug (INV-2756).
      ...(held.agentId !== undefined ? { agentId: held.agentId } : {}), routine: { slug: held.slug, ...(held.boxId !== undefined ? { boxId: held.boxId } : {}) }, place: { view: "auto", routine: held.slug, ...(held.boxId !== undefined ? { boxId: held.boxId } : {}) },
    });
  }

  // A routine whose windows keep being skipped (INV-2646): one item however many windows, saying what is in the way and
  // what ends it. One the host paused for the same cause is the item above, which has the button that resumes it. Both are
  // named by the scheduler's key, so another box's paused routine of the slug hides nothing here (INV-2784).
  const heldKeys = new Set((input.routinesHeld ?? []).map(held => held.key ?? held.slug));
  for (const entry of input.routinesStalled ?? []) {
    if (heldKeys.has(entry.subject)) continue;
    const who = entry.agent !== undefined ? input.nameOf(entry.agent) : "its agent";
    // Where the sentence says it is ended — Automations, on the routine — the item goes there (INV-2871): without a place it opened its
    // agent's chat, which is where a person who pressed it already was, and nothing happened.
    const routine = routineOfKey(entry.subject);
    mine.push({ kind: "exception", ref: entry.id, ...stallWords(entry.skip, who), stall: entry.skip,
      ignored: { code: routineAttention(entry.skip.code, !!entry.skip.held, entry.skip.count) === "information" ? "after-run" : "routine-skips" },
      routine: { slug: routine.slug, ...(routine.boxId !== undefined ? { boxId: routine.boxId } : {}), missed: entry.skip.count, since: entry.skip.since },
      ...(entry.agent !== undefined ? { agentId: entry.agent, with: who } : {}), ...(entry.urgent === true ? { urgent: true as const } : {}),
      ...(endsInAutomations(entry.skip) ? { place: { view: "auto" as const, routine: routine.slug, ...(routine.boxId !== undefined ? { boxId: routine.boxId } : {}) } } : {}) });
  }

  // An urgent event (INV-2643), and a notice no door could carry (INV-2680): the host's sentence about it, until a person dismisses it.
  // Information, not something to decide (docs/121 §8a rows 16-17): an urgent one is told at once, past quiet hours; what the event's
  // own work asks of the person is listed as that ask.
  const urgent = new Set(input.urgentEvents ?? []);
  const messages: NonNullable<AttentionInput["notices"]> = [...urgent, ...(input.notices ?? [])];
  for (const entry of messages) {
    const task = entry.task && input.tasks.find(t => t.id === entry.task);
    const key = entry.help ? entry.subject : undefined;
    if (key && !entry.help?.owner && entry.help?.kind === "credential" && input.routinesHeld?.some(h => (h.key ?? h.slug) === key && h.code === "missing_credentials")) continue;
    const routine = key ? routineOfKey(key) : undefined;
    const who = entry.agent !== undefined ? input.nameOf(entry.agent) : undefined;
    // Repeated notices cannot keep a task in the inbox. Give a newly closed
    // (including reopened then closed) task a full day from its latest update.
    let destination = mine;
    if (!entry.help && !urgent.has(entry) && task && !isLive(task.status)) {
      destination = noticesAt(Date.parse(task.updatedAt) > Date.parse(entry.firstAt ?? "") ? task.updatedAt : entry.firstAt);
    }
    if (entry.dutyView?.hidden) destination = history;
    destination.push({
      ...(entry.dutyView ? { dutyView: entry.dutyView } : {}),
      kind: "exception", ref: entry.id, ...(entry.subject?.startsWith(UNREAD_SUBJECT) ? said("skills-unread", { what: unreadNames(entry.reason) }) : { title: entry.reason }),
      ...(urgent.has(entry) ? { urgent: true as const } : {}), decision: !!entry.help, ignored: entry.help ? { code: "failure-stays" } : { code: "nothing" },
      ...(!entry.help ? { resolution: entry.task ? { kind: "task" as const, subject: task && task.title || entry.task } : { kind: "notice" as const } } :
        !entry.help.owner ? { resolution: { kind: "help" as const, subject: routine?.slug, help: entry.help.kind } } : {}),
      ...(entry.help?.owner ? { for: handler(entry.help)!, duty: { process: entry.help.origin?.process ?? routine?.slug ?? entry.subject ?? "", kind: entry.help.kind, version: entry.help.duty?.length ?? 0,
        ...(entry.firstAt ? { at: entry.firstAt } : {}), ...(entry.help.origin?.runId ? { runId: entry.help.origin.runId } : {}),
        ...(entry.help.duty?.at(-1)?.question ? { question: entry.help.duty.at(-1)!.question } : {}),
        ...(entry.help.asked ? { asked: entry.help.asked } : {}),
        ...(entry.help.alertId ? { alertId: entry.help.alertId } : {}) } } : {}),
      place: routine ? { view: "auto", routine: routine.slug, ...(routine.boxId ? { boxId: routine.boxId } : {}) } : { view: "system" },
      detail: entry.help ? entry.help.duty?.at(-1)?.question ?? entry.help.asked ?? "Review the routine in Automations. Retry when ready. Dismissing this message does not approve any action."
        : `${entry.attempt > 1 ? `${entry.attempt} such events since this was last dismissed; this is the latest. ` : ""}Dismiss it once you have seen it.`,
      ...(entry.agent !== undefined ? { agentId: entry.agent, with: who! } : {}),
    });
  }

  // A failure handed to a person (INV-1741): one decision each, retried or dismissed from where it is listed.
  for (const entry of input.exceptionsHanded ?? []) {
    const routine = entry.kind === "routine" ? routineOfKey(entry.subject) : undefined;
    mine.push({ kind: "exception", ref: entry.id, ignored: { code: "failure-stays" },
      ...said(entry.task !== undefined ? "retry-task" : "retry", { kind: entry.kind, n: entry.attempt, what: entry.subject.slice(0, 80), ...(entry.task !== undefined ? { id: entry.task } : {}) }), detail: `${entry.reason}${entry.handedBy !== undefined ? ` · handed to ${entry.handedBy}` : ""}; retry it or dismiss it in Issues`,
      ...(routine !== undefined ? { resolution: { subject: routine.slug,
        kind: entry.outcome === "unreported" ? "unreported" as const : canRetryException(entry) ? "retry" as const : entry.work?.event ? "resend" as const : "inspect" as const },
        routine: { slug: routine.slug, ...(routine.boxId !== undefined ? { boxId: routine.boxId } : {}), ...(entry.work?.run !== undefined ? { run: entry.work.run } : {}) } } : {}),
      ...(entry.agent !== undefined ? { agentId: entry.agent } : {}), place: { view: "system" } });
  }

  for (const receipt of input.undeliverable ?? []) {
    mine.push({
      kind: "undeliverable",
      ref: receipt.chatKey,
      ...said("door", { where: receipt.chatKey, what: receipt.purpose }), ignored: { code: "undelivered" },
      detail: receipt.uncertain
        ? `Delivery unconfirmed (${receipt.id}). Check the destination before retrying.`
        : `${receipt.attempts} attempts${receipt.lastError !== undefined ? `; last: ${receipt.lastError}` : ""}; check the door, or the message stays pending`,
      place: { view: "settings", pane: "doors" },
    });
  }

  // A reply that did not go out, or may not have (INV-2849): the person in the chat is still waiting for it, and nothing sends it
  // again by itself. It is listed in the conversation it answers, with what is known of the send, until it is sent or discarded.
  for (const reply of input.unsentReplies ?? []) {
    // Whose it is decides what the row is (web/reply-owner.ts): the person it answers settles it; an Admin who is not that person
    // is shown that the channel failed; one that is nobody's the roster can name falls to an Admin, and says so.
    const who = input.nameOf(reply.agentId), fate = reply.fateKnown ? "It was not sent" : "It may or may not have arrived", standing = reply.standing ?? "owner";
    mine.push({
      kind: "undeliverable", ref: `reply:${reply.id}`, ...said("reply-unsent", { who, where: reply.chatKey }), ignored: { code: standing === "operational" ? "reply-channel" : "reply-waits" },
      detail: `${fate} (${describeAge(reply.at, now)}). ${reply.reason}${standing === "unowned" ? " It answers nobody the roster can name, so it is an Admin's to settle." : ""}`,
      with: who, agentId: reply.agentId, ...(standing === "owner" && reply.ownerId !== undefined ? { for: reply.ownerId } : {}),
      // A press lands on the message it answers, with the reply and its mark under it (INV-2739).
      ...(standing === "operational" ? {} : { at: { agentId: reply.agentId, conversation: reply.conversation, ...(reply.messageId !== undefined ? { message: reply.messageId } : {}) } }),
      reply: { id: reply.id, at: reply.at, fate: reply.fateKnown ? "not-sent" : "unknown", where: reply.chatKey, error: reply.reason, standing },
    });
  }

  for (const entry of input.all === true ? (input.unanswered ?? []) : []) {
    mine.push({
      kind: "unanswered",
      ref: entry.work,
      ...said("unanswered", { id: entry.work }),
      detail: entry.detail,
      ...(entry.deadline !== undefined ? { deadline: entry.deadline } : {}),
      with: entry.agent,
    });
  }

  // The stage of every live task, by the one table (INV-1464): what each item below says is
  // worded from it, and the first screen counts the person/* rows.
  const stages: Record<string, TaskStage> = {};
  const undeliverableChats = new Set((input.undeliverable ?? []).map(receipt => receipt.chatKey)); const byId = new Map(input.tasks.map(task => [task.id, task])); // byId: the blockers a waiting row names (INV-1740)
  for (const task of input.tasks) {
    if (!isLive(task.status)) continue;
    stages[task.id] = taskStage(task, stageWorldOf(task, { undeliverableChats, questions: input.questions, ...(input.agentIds !== undefined ? { agentIds: input.agentIds } : {}), ...(input.chatKeyOf !== undefined ? { chatKeyOf: input.chatKeyOf } : {}), ...(input.active !== undefined ? { active: input.active } : {}), ...(input.checkPending ? { checkPending: input.checkPending } : {}) }));
  }
  const blocking = new Set(input.tasks.filter(task => isLive(task.status)).flatMap(task => openBlockers(task, byId))); // a result other work waits on does not lapse
  for (const task of input.tasks) {
    // A record nobody asked for that waits and holds its conversation (INV-2676): nothing is let in behind it, a routine
    // there is skipped at every window, and no person is its requester — so it is listed for whoever can reach it, to
    // open and stop. Only that: the host's other records hold nothing and stay off the list. A temporary card is not listed. Put off, it is not said again.
    const nobodys = isLive(task.status) && !task.temporary && input.agentIds !== undefined && taskAudience(task, input.agentIds, input.personIds) !== "user";
    if (nobodys && holdsConversation(task) && !(task.snoozeUntil !== undefined && Date.parse(task.snoozeUntil) > now)) {
      const who = task.assigneeId !== undefined ? input.nameOf(task.assigneeId) : "its agent";
      mine.push({
        kind: "exception", ref: task.id, ...said("stop-or-keep", { title: task.title }), ignored: { code: "held" },
        detail: `A conversation with ${who} is waiting behind this record, which nobody asked for; routines there are skipped. Open it and stop it.`,
        holds: { conversation: task.conversation ?? "main", ...(task.workRoot?.state.reason !== undefined ? { reason: task.workRoot.state.reason } : {}) },
        ...(task.assigneeId !== undefined ? { agentId: task.assigneeId, with: who } : {}),
      });
    }
    if (!isLive(task.status) || input.agentIds && taskAudience(task,input.agentIds,input.personIds) !== "user") continue;
    // A wake the mandate refused (INV-1457): the work waits for the person whose word it was.
    const stale = mandateHeld(task);
    const grantor = task.mandate?.by ?? task.requester;
    if (stale !== undefined && owns(grantor)) {
      const requesterName = input.nameOf(grantor);
      // Held for one reason only: its person cannot command work now (INV-3431). A goal that can be dispatched tries again by itself.
      const accessLost = stale.reasons.includes("requester-cannot-drive");
      const automatic = task.assigneeId !== undefined && task.conversation !== undefined && dispatchablePursuit(task);
      mine.push({
        kind: "reauthorize",
        ref: task.id, stage: stages[task.id],
        ...said("reauthorize", { id: task.id, title: task.title }), ignored: { code: "stays-stopped" },
        detail: `${describeStale(stale.reasons)}; reply on it to continue, or stop it`,
        reauthorization: { ...(requesterName && requesterName !== grantor ? { requesterName } : {}), accessLost, automatic },
        ...(task.assigneeId !== undefined ? { with: input.nameOf(task.assigneeId) } : {}),
      });
    }
    // A supervisor said a person should look (INV-1509): the requester's, and the one who raised it sees it too.
    const flag = attentionFlag(task);
    if (flag !== undefined && (owns(task.requester) || owns(flag.by))) {
      mine.push({
        kind: "flagged",
        ref: task.id, stage: stages[task.id],
        title: `${task.id}: ${task.title}`,
        detail: `${input.nameOf(flag.by)} flagged it: ${flag.note}`,
        ...(task.assigneeId !== undefined ? { with: input.nameOf(task.assigneeId) } : {}),
      });
    }
    const proposal = task.closeProposal;
    if (proposal !== undefined && owns(task.requester)) {
      mine.push({
        kind: "close-proposal",
        ref: task.id, stage: stages[task.id],
        title: task.title,
        detail: `${input.nameOf(proposal.by)} proposes closing it: ${proposal.reason}. Say nothing and it closes.`,
        deadline: proposal.decideBy, ignored: { code: "closes-at", at: proposal.decideBy },
        with: input.nameOf(proposal.by),
      });
      continue;
    }
    // What the member wrote for the person (INV-1923, person-ask.ts) is what the item says, in its words; one the person put off is not asked again until then.
    const later = task.snoozeUntil !== undefined && Date.parse(task.snoozeUntil) > now, ask = askOf(task);
    // Whom its request waits on, as the wait recorded it when the member asked (INV-3422); work that asked nothing waits on whoever asked for it.
    const waitsFor = openWait(task)?.on ?? task.requester;
    // Credentials the work needs and the vault lacks (INV-2880): the task was stopped before it started, and it starts by itself when
    // they are given (credential-waits.ts `recheck`). They are the requester's to give; the page keeps the card that says which.
    if (CredentialWaits.waiting(task) && !later && owns(task.requester)) {
      const who = task.assigneeId !== undefined ? input.nameOf(task.assigneeId) : "its agent";
      mine.push({
        kind: "credentials", ref: task.id, stage: stages[task.id], ...said("credentials", { who, title: task.title }),
        detail: (task.waitingOn ?? "").slice(CREDENTIALS_WAITING_PREFIX.length).trim(), ignored: { code: "credentials-wait" },
        ...(task.assigneeId !== undefined ? { with: who } : {}),
      });
      continue;
    }
    if (task.status === "review" && !later && (owns(task.reviewerId) || input.checkPending !== undefined && owns(task.requester)) && stages[task.id] === "person/review") { // an agent reviewer settles it by the record (INV-1614/1647)
      mine.push({
        kind: "review",
        ref: task.id, stage: stages[task.id],
        ...said("review", { title: ask?.title ?? task.title }), ...(ask !== undefined ? { ask } : {}), ignored: reviewIgnored(task, blocking),
        detail: `${input.nameOf(task.assigneeId ?? "somebody")} says it is done and is waiting for your word.${undelivered(task, input.workOf?.(task.assigneeId ?? "") ?? DOCKER_WORK)}`,
        ...(task.due !== undefined ? { deadline: task.due } : {}),
        with: input.nameOf(task.assigneeId ?? ""),
      });
      continue;
    }
    // A blocked task whose member wrote a request is that request, also when it offered no answers; the card draws its buttons from what is in the way.
    if (ask !== undefined && later) continue;
    // An answered card handed back by the request has no new question, even on old records without turn receipts.
    const answer = task.status === "blocked" ? answerStands(task) : undefined;
    const settled = answer === "taken" || (answer === "given" && stages[task.id] === "person/blocked");
    if (!settled && ask !== undefined && task.status === "blocked" && stages[task.id]?.startsWith("person/") === true && stale === undefined && owns(waitsFor)) {
      const to = task.assigneeId !== undefined ? { with: input.nameOf(task.assigneeId), answer: { agentId: task.assigneeId, conversation: task.conversation ?? "main" } } : {};
      mine.push({ kind: "question", ref: task.id, stage: stages[task.id], title: ask.title, detail: askLines(ask).slice(1).join(" · "), ask, ignored: { code: "work-waits" }, ...to });
      continue;
    }
    // The work waits on whoever its open question was put to: a question somebody else in the sandbox was asked is not mine to answer (INV-2329).
    const open = questionsOn(task, input.questions), asked = choiceOf(task), asksMe = asked !== undefined;
    const askedElsewhere = !asksMe && open.length > 0 && open.every(question => { const to = questionFor(question); return to !== undefined && !isMe(to); });
    // Put off is put off for a request with answers to pick too, as for one written out above: listed again when the day comes.
    if (!settled && !askedElsewhere && !later && stages[task.id] === "person/answer" && stale === undefined && owns(waitsFor)) {
      if (!asksMe && open.length > 0) continue; // the question it waits on is listed above as itself: one thing to answer, counted once
      mine.push({ kind: "question", ref: task.id, stage: stages[task.id], ...said("choose", { title: task.title }), ignored: { code: "work-waits" },
        ...(asked ? { choice: { id: asked.id, question: asked.note || task.title } } : {}),
        detail: `${asked?.note ?? "a question is pending"}${asked?.options !== undefined ? ` — ${asked.options.join(" / ")}` : ""}`, ...(task.assigneeId !== undefined ? { with: input.nameOf(task.assigneeId), answer: { agentId: task.assigneeId, conversation: task.conversation ?? "main", ...(asked?.options !== undefined ? { options: asked.options } : {}) } } : {}) });
      continue;
    }
    // A move resets the count but keeps the record (aging.nudges = 0): that is a task answered since the last nudge,
    // not one waiting to be asked. Listing it put the same card back on the screen after the answer (INV-2868).
    if (!later && task.aging !== undefined && task.aging.nudges > 0 && owns(task.requester)) {
      const archiveAt = ageingArchiveAt(task, now), archived = archiveAt !== undefined ? ` With no answer it is archived at ${archiveAt}.` : "";
      mine.push({
        kind: "nudged",
        ref: task.id, stage: stages[task.id],
        title: task.title,
        detail:
          task.aging.reason === "overdue"
            ? `Overdue, and asked about ${task.aging.nudges} time(s): close it, move the date, or say carry on.${archived}`
            : `Nothing has moved for a week, asked about ${task.aging.nudges} time(s): close it or say carry on.${archived}`,
        ...(archiveAt !== undefined ? { archiveAt } : {}), ignored: archiveAt !== undefined ? { code: "archived-at", at: archiveAt } : { code: "stays-open" },
        ...(task.due !== undefined ? { deadline: task.due } : {}),
        ...(task.assigneeId !== undefined ? { with: input.nameOf(task.assigneeId) } : {}),
      });
      continue;
    }
    if (owns(task.requester)) {
      // Stopped with nothing scheduled to carry it on: on record in the work's progress, with why. It asks nothing specific of the
      // person, so it is not put before them again — also after they answered and the turn given the answer stopped (INV-3423).
      if (!later && stages[task.id] === "person/blocked" && requestWait(task) === "handoff") {
        theirs.push({
          kind: "waiting", requestWait: "handoff", ref: task.id, stage: stages[task.id], title: task.title,
          detail: "No continuation is scheduled. Open the original conversation to continue this request.",
          ignored: { code: "stays-stopped" },
          ...(task.assigneeId ? { with: input.nameOf(task.assigneeId) } : {}),
        });
        continue;
      }
      theirs.push({
        kind: "waiting",
        ref: task.id, stage: stages[task.id],
        title: task.title,
        detail:
          task.waitingOn !== undefined
            ? `waiting on ${task.waitingOn}`
            : openBlockers(task, byId).length > 0 ? `blocked by ${openBlockers(task, byId).join(", ")}` : task.status === "blocked"
              ? "blocked"
              : task.assigneeId === undefined
                ? "nobody has taken it"
                : `${input.nameOf(task.assigneeId)} has it (${STAGE_LABEL[stages[task.id]!]})`,
        ...(task.due !== undefined ? { deadline: task.due } : {}),
        ...(task.assigneeId !== undefined ? { with: input.nameOf(task.assigneeId) } : {}),
      });
    }
  }
  // A question listed as itself names the live work it was asked on (questionsOn, the stage's own match), so a reader with a row
  // for that work — `/api/v1`'s `Work` — marks it as waiting on the person, as the page's row is marked (INV-2750).
  for (const item of mine) {
    if (item.kind !== "question" || item.answer?.questionId === undefined) continue;
    const on = input.tasks.filter(task => isLive(task.status) && questionsOn(task, input.questions).some(question => question.id === item.answer!.questionId));
    if (on.length > 0) item.tasks = on.map(task => task.id);
  }

  // An item about a task waits with the task's member, and a decision on it waits on the person whose work it is (INV-2350):
  // said once here, so no item above forgets it and no reader works it out again.
  const admitted = classify(mine);
  for (const item of admitted) {
    const task = item.stage !== undefined ? byId.get(item.ref) : undefined;
    if (task === undefined) continue;
    if (item.agentId === undefined && task.assigneeId !== undefined) item.agentId = task.assigneeId;
    item.at ??= taskAnchor(task);
    if (item.for === undefined && isDecision(item)) item.for = item.kind === "reauthorize" ? task.mandate?.by ?? task.requester : item.kind === "question" ? openWait(task)?.on ?? task.requester : task.requester;
  }

  // Soonest deadline first, because that is the order a person would choose; anything
  // without one goes last, in the order the board has it.
  const byDeadline = (a: AttentionItem, b: AttentionItem): number => {
    if (a.deadline === undefined && b.deadline === undefined) return 0;
    if (a.deadline === undefined) return 1;
    if (b.deadline === undefined) return -1;
    return Date.parse(a.deadline) - Date.parse(b.deadline);
  };
  // What is urgent leads (INV-2643); the rest keep the order above.
  const urgentFirst = (a: AttentionItem, b: AttentionItem): number => Number(itemPresentation(b).urgent) - Number(itemPresentation(a).urgent) || byDeadline(a, b);
  const sorted = admitted.sort(urgentFirst);
  return { stages, ...(history.length ? { history } : {}), ...(Number.isFinite(nextRetirement) ? { retireInMs: nextRetirement } : {}),
    mine: sorted.filter(isDecision), unread: sorted.filter(item => !isDecision(item)), theirs: theirs.sort(byDeadline) };
}

/** What a result set up to be accepted does with no word (review-settle.ts): it lapses, unless other work waits on it. */
function reviewIgnored(task: Task, blocking: ReadonlySet<string>): Ignored {
  const since = inReviewSince(task), at = Number.isNaN(since) ? undefined : new Date(since + REVIEW_LAPSE_MS).toISOString();
  return blocking.has(task.id) || at === undefined ? { code: "review-waits" } : { code: "review-lapses", at };
}

/** The review item's warning when the submission names files and none was marked as a deliverable (INV-1663). */
function undelivered(task: Task, work: string): string {
  const named = claimedButNotDelivered(task, work);
  if (named.length === 0) return "";
  const names = named.slice(0, 3).map(path => path.split("/").pop()).join(", ");
  return ` No deliverable was marked: the submission names ${names}, but the task has no file to open.`;
}

/**
 * Whether a nudge counted now leaves a "nudged" row somebody is listed (INV-2658). For work that came from no chat
 * that row is the asking, so the ageing sweep counts a nudge only when this says yes. It asks the list itself, as the
 * installation sees it — everybody's rows — so who is shown a nudged task is decided above and nowhere else.
 */
export function nudgeListed(task: Task, reason: "overdue" | "idle", world: Omit<AttentionInput, "principalId" | "identities" | "all">): boolean {
  const asked: Task = { ...task, aging: { nudges: (task.aging?.nudges ?? 0) + 1, lastNudgedAt: (world.now ?? new Date()).toISOString(), reason } };
  const list = attentionFor({ ...world, principalId: "", identities: [], all: true, tasks: world.tasks.map(other => (other.id === task.id ? asked : other)) });
  return list.unread.some(item => item.kind === "nudged" && item.ref === task.id);
}

/**
 * The items a person's list gets from outside attentionFor: what the page adds for Admins (a box that can be updated,
 * INV-1538; an agent at its spend line, INV-1615; a provider out of usage, INV-1577; an agent that reached for this
 * machine's credentials, INV-1553; something an agent wants the team to remember, INV-1581) and the two read from their
 * own ledgers (a finished verification, INV-1925; an organisation item its owner must look at again, INV-1731).
 * Built here beside every other item, so one file says what an item that waits on a person is (INV-2350): the page,
 * the inbox and an agent's row cannot each word one their own way (architecture-guard.test.ts).
 */
export const listedItem = {
  receiptReview: (key: string, member: { id: string; name: string }, count: number, effectsOnly = false): AttentionItem => {
    const { slug, boxId } = routineOfKey(key);
    return {
      kind: "exception", decision: !effectsOnly, ref: "verify:" + JSON.stringify([key, member.id]), agentId: member.id, with: member.name, ignored: { code: "stays-open" },
      title: slug + " has unverified actions (" + count + ")",
      detail: effectsOnly ? "Review these actions together in Automations or leave their outcome unknown. Manual reruns wait for review."
        : "Check the original records in Automations and confirm the outcome. Manual reruns wait for verification.",
      place: { view: "auto", routine: slug, ...(boxId ? { boxId } : {}) }, receiptCheck: { routine: slug, count },
    };
  },
  boxUpdate: (update: { runningRef?: string | undefined; expectedRef?: string | undefined }): AttentionItem =>
    ({ place: { view: "settings", pane: "boxes" },
      kind: "box-update", ref: "box", ignored: { code: "box-stays" },
        ...said("box-update"), detail: `It runs ${update.runningRef ?? "an older image"}; this app expects ${update.expectedRef}. Settings → Boxes → Apply update.` }),
  spendLimits: (paused: readonly { agentId: string; day: string }[], nameOf: (id: string) => string): AttentionItem[] => paused.map(({ agentId, day }) =>
    ({ kind: "spend-limit", ref: agentId, agentId, place: { view: "chat", agentId }, ignored: { code: "resumes-tomorrow" },
      ...said("spend-limit", { who: nameOf(agentId) }),
      detail: `Reached on ${day}; it resumes tomorrow by itself. Resume it now or raise the line in Settings → Team → Agents.` })),
  providerResting: (rest: { account: string; label: string; until: string | number }): AttentionItem =>
    ({ place: { view: "settings", pane: "model" },
      kind: "provider-resting", ref: rest.account, ignored: { code: "waits-until", at: new Date(rest.until).toISOString() },
        ...said("provider-resting", { name: rest.label }), detail: `Every agent on it waits until ${new Date(rest.until).toLocaleString()}; top up the plan or Retry now in Settings → Model.` }),
  boundaryProbe: (probe: { agentId: string; agentName: string; count: number; detail: string }): AttentionItem => ({
    kind: "boundary-probe", ref: probe.agentId, agentId: probe.agentId, place: { view: "chat", agentId: probe.agentId },
    // Refused, the reach changed nothing, and the host pauses nobody for it: it is something to know (docs/121 §8a row 27).
    decision: false, ignored: { code: "nothing" },
    ...said("probe", { who: probe.agentName }),
    detail: `${probe.count} attempt${probe.count === 1 ? "" : "s"} in the last hour, refused. The latest matched a pattern for code that ${probe.detail}.`,
  }),
  teamMemory: (writer: string, writerName: string | undefined, text: string): AttentionItem =>
    ({ place: { view: "settings", pane: "team" },
      kind: "team-memory", ref: writer, agentId: writer, ignored: { code: "not-remembered" },
        ...(writerName !== undefined ? said("team-memory", { who: writerName }) : said("team-memory-agent")), detail: `"${text.slice(0, 140)}" — approve or reject in Settings → Team → Team memory.` }),
  verification: (report: { id: string; agentName: string; taskId: string; title: string; conclusion?: string | undefined }, counts: { passed: number; failed: number; unchecked: number }): AttentionItem => ({
    kind: "verification", ref: report.id, with: report.agentName, place: { view: "report", id: report.id },
    ...said("verification", { who: report.agentName, id: report.taskId, title: report.title }),
    detail: `${counts.passed} passed · ${counts.failed} failed${counts.unchecked ? ` · ${counts.unchecked} not checked` : ""} — ${report.conclusion ?? ""}`.slice(0, 300),
  }),
  orgKnowledge: (id: string, text: string, staleness: { kind: "review-due" } | { kind: "evidence"; ref: string; change: string }): AttentionItem => ({
    kind: "org-knowledge",
    ref: id, place: { view: "settings", pane: "memory" }, ignored: { code: "marked-stale" },
    ...(staleness.kind === "review-due" ? said("org-review", { id }) : said("org-stale", { what: staleness.ref, kind: staleness.change, id })),
    detail: `"${text.slice(0, 140)}" — ${staleness.kind === "review-due" ? "re-verify it, supersede it or retract it" : "supersede it with an item that cites current evidence, or retract it"}.`
      + ` Until then agents see it marked ${staleness.kind === "review-due" ? "review due" : "stale"}, after everything current.`,
  }),
};
