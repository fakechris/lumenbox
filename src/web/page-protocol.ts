/**
 * What the server tells an open page, and what names the thing each event is about (INV-2853).
 *
 * The page keeps what it shows by id: an agent, a conversation, a turn, a task, a wait. An event that left one of
 * those out used to be filtered by convention on the page ("no conversation means main", "a failure with no
 * conversation is followed by one that has it"). Here every event's ids are part of its type, so a `broadcast` that
 * leaves one out does not compile, and the same list is data (`PAGE_EVENT_IDS`) for whoever has to check an event it
 * did not build: the server before it sends one, and the page's own store.
 *
 * Three kinds of event:
 *   - a turn's: it names `agentId`, `conversation` and `turnId` (host/turn-events.ts `InTurnEvent`, and the bus's);
 *   - a conversation's with no turn: it says so itself with `scope: "conversation"` — a notice the host wrote, a
 *     message that waited for the conversation to go quiet, a failure to start any turn (which names the messages
 *     it could not be started on) — and an agent's with no
 *     conversation says `scope: "agent"`;
 *   - a thing's: a task, a wait, a card, a computer, by that thing's own id.
 *
 * `reset` and `checkpoint` are not here: they are the transport's own frames (sse-replay.ts), about the stream itself.
 */
import type { BusEvent } from "../agents/bus-event.ts";
import type { ReplyMarkEvent } from "../host/delivery-recovery.ts";
import type { RunLaterFinding } from "../host/run-later-paths.ts";
import type { A2uiMessage } from "../host/show-ui.ts";
import type { HostTurnEvent, InTurnEvent } from "../host/turn-events.ts";
import type { WorkReading } from "../host/work-reading.ts";
import type { ApprovalSettledEvent } from "./approval-broadcast.ts";
import type { CredentialEvent } from "./credential-routes.ts";
import type { ForkUpdateEvent } from "./fork-routes.ts";
import type { HandoverPendingEvent } from "./handover-requests.ts";
import type { EditDiff } from "./line-diff.ts";
import type { SecretRequestedEvent } from "./secret-routes.ts";
import type { QuestionExpiredEvent, WaitSettledEvent } from "./wait-events.ts";

/** A tool call as the page shows it: with its plain-language line in both languages, and an edit's diff (INV-112, INV-783). */
export type ToolStartForPage = Extract<InTurnEvent, { type: "tool_start" }> & { phrase: { en: string; zh: string }; diff?: EditDiff };

/** A person's message, admitted to a conversation's queue. */
export interface PromptEvent { type: "prompt"; agentId: string; conversation: string; messageId: string; text: string; userId?: string; at?: string; handed?: unknown[] }

/** An agent asked the person something; the page shows a card with the answers as buttons. `questionId` is the wait's own id. */
export interface QuestionEvent {
  type: "question"; agentId: string; agentName: string; conversation: string; questionId: string;
  question: string; options?: string[]; fallback?: string; recommended?: string;
}

/**
 * An agent drew or updated a card (docs/79); `messages` are the A2UI messages the page's processor takes: what this call
 * adds. `toolUseId` names the ShowUI call, as the record names it, so the page takes each call once (04-F19); a card a
 * run's report shows was drawn by no call and has none.
 */
export interface SurfaceEvent { type: "surface"; agentId: string; agentName: string; conversation: string; surfaceId: string; title?: string; messages: A2uiMessage[]; toolUseId?: string }

/** An approval was just created; the desktop shell turns this into a notification. `id` is the approval's. */
export interface ApprovalPendingEvent {
  type: "approval_pending"; id: string; agentId: string; agentName: string; description: string;
  action?: string; runLater?: RunLaterFinding; why?: string; taskLevel?: number;
}

/** A notice from the host. It is about an agent, a computer or a task, and names at least one of them. */
export type NoticeEvent = { type: "error"; message: string; adminOnly?: true } & (
  | { agentId: string; boxId?: string; taskId?: string }
  | { agentId?: string; boxId: string; taskId?: string }
  | { agentId?: string; boxId?: string; taskId: string }
);

/** Anything pushed to the browser. */
export type PageEvent =
  | HostTurnEvent
  | ToolStartForPage
  | BusEvent
  | PromptEvent
  | NoticeEvent
  | QuestionEvent
  | QuestionExpiredEvent
  | WaitSettledEvent
  | ReplyMarkEvent
  | SurfaceEvent
  | { type: "task_execution"; taskId: string; revision: string }
  | ForkUpdateEvent
  | { type: "roster_changed"; boxId: string }
  | { type: "task_changed"; taskId: string; revision: string }
  /** A comment thread on a delivered file or a card changed (INV-3346): the page reads it again, through its own access. */
  | { type: "comments_changed"; id: string; taskId?: string; agentId?: string; conversation?: string }
  | { type: "task_aging"; taskId: string; title: string; kind: "nudge" | "archived" | "closed"; text: string }
  /** A reaction set or cleared on one message of one thread (INV-111), so every open page shows it. */
  | { type: "reaction"; agentId: string; conversation: string; index: number; emoji: string | null; by: string }
  /** One line of docker output while the box is brought up from the page: the installation's, about no one thing. */
  | { type: "box_setup"; line: string; done?: boolean; ok?: boolean }
  | { type: "box_status"; boxId: string }
  | ApprovalPendingEvent
  /** An approval was answered, here or in a chat; the card in the thread settles. */
  | ApprovalSettledEvent
  /** An agent asked the person for a secret by name; the page shows a card. */
  | SecretRequestedEvent
  /** A start that waits on a credential, and its release (INV-1666); `key` names the card both settle. */
  | CredentialEvent
  /** An agent handed its desktop to the person; the page shows the instruction and a hand-back. */
  | HandoverPendingEvent
  /** An imported bot's setup turn ended; `summary` says what landed (docs/29 §5.4). */
  | { type: "template_import"; agentId: string; agentName: string; summary: string; complete: boolean }
  /** The boxes' progress moved (INV-2220): re-read it. The installation's, about no one thing. */
  | { type: "activation_progress" }
  /** A bot staged a version of its template; the chat shows a card with what it carries. */
  | { type: "template_staged"; agentId: string; agentName: string; id: string; version: number; name: string; description: string; counts: string };

export type PageEventType = PageEvent["type"];

/** The keys every event of one type is certain to carry: required in each of its shapes. */
type CertainKeys<E> = { [K in keyof E]-?: object extends Pick<E, K> ? never : K }[keyof E];
type EveryShape<T extends PageEventType> = Extract<PageEvent, { type: T }>;
/** Keys some shape of the type carries: what `oneOf` may list. */
type SomeKeys<E> = E extends unknown ? keyof E : never;

/** What an event of one type always names (`ids`), and, where it is one of several things' (`oneOf`), the fields of which it carries at least one. */
type IdsOf<T extends PageEventType> = { ids: readonly Exclude<CertainKeys<EveryShape<T>>, "type">[]; oneOf?: readonly SomeKeys<EveryShape<T>>[] };

const turn = { ids: ["agentId", "conversation", "turnId"] } as const;
/** A turn's, or a conversation's that says it has no turn. */
const turnOrConversation = { ids: ["agentId", "conversation"], oneOf: ["turnId", "scope"] } as const;

/**
 * Every event type with the ids it names. The type checks it both ways: a type missing here does not compile, and
 * neither does an id listed for a type whose events are not certain to carry it.
 */
export const PAGE_EVENT_IDS = {
  text: turn, interim: turn, tool_start: turn, tool_end: turn, round: turn, compacted: turn, aborted: turn, stuck: turn,
  turn_budget_hit: turn, retrying: turn, usage: turn,
  told: turnOrConversation, delegate_call: turnOrConversation,
  turn_started: turn, turn_ended: turn, turn_finished: turn, turn_interrupted: turn, step_interrupted: turn,
  // A failure names its turn; with no turn it is the conversation's or the agent's, and says which (bus-event.ts `FailedWhere`).
  turn_failed: { ids: ["agentId"], oneOf: ["turnId", "scope"] },
  // Messages a running turn read: the conversation's. The turn is whichever is in flight there.
  steered: { ids: ["agentId", "conversation"] },
  message_sent: { ids: ["fromId", "toId"] }, chain_paused: { ids: ["fromId", "toId"] }, boundary_probe: { ids: ["agentId"] },
  prompt: { ids: ["agentId", "conversation", "messageId"] },
  error: { ids: [], oneOf: ["agentId", "boxId", "taskId"] },
  question: { ids: ["agentId", "conversation", "questionId"] },
  question_expired: { ids: ["agentId", "conversation", "questionId"] },
  // A secret request or a handover may have been asked where no conversation is known; its wait id is what names it.
  wait_settled: { ids: ["agentId", "id"] },
  reply_mark: { ids: ["agentId", "conversation", "id"] },
  surface: { ids: ["agentId", "conversation", "surfaceId"] },
  task_execution: { ids: ["taskId"] }, task_changed: { ids: ["taskId"] }, comments_changed: { ids: ["id"], oneOf: ["taskId", "agentId"] }, task_aging: { ids: ["taskId"] },
  fork_update: { ids: ["agentId", "conversation"] },
  reaction: { ids: ["agentId", "conversation"] },
  box_setup: { ids: [] }, activation_progress: { ids: [] },
  roster_changed: { ids: ["boxId"] },
  box_status: { ids: ["boxId"] },
  approval_pending: { ids: ["agentId", "id"] }, approval_settled: { ids: ["agentId", "id"] },
  secret_requested: { ids: ["agentId", "waitId"] },
  credentials_needed: { ids: ["agentId", "key"] }, credentials_covered: { ids: ["agentId", "key"] },
  handover_pending: { ids: ["agentId", "id"] },
  template_import: { ids: ["agentId"] }, template_staged: { ids: ["agentId", "id"] },
} as const satisfies { [T in PageEventType]: IdsOf<T> };

const present = (value: unknown): boolean => value !== undefined && value !== null && value !== "";

/**
 * The ids an event should name and does not; empty when it names them all. An event of a type not listed is said to
 * be missing its `type`. For what was not built against the types: an event relayed from elsewhere, and the page's side.
 */
export function missingIds(event: PageEvent | ({ type: string } & Record<string, unknown>)): string[] {
  const named = event as Record<string, unknown>;
  const rule: { ids: readonly string[]; oneOf?: readonly string[] } | undefined = Object.hasOwn(PAGE_EVENT_IDS, event.type) ? PAGE_EVENT_IDS[event.type as PageEventType] : undefined;
  if (rule === undefined) return ["type"];
  const missing = rule.ids.filter(id => !present(named[id]));
  if (rule.oneOf !== undefined && !rule.oneOf.some(id => present(named[id]))) missing.push(rule.oneOf.join("|"));
  return missing;
}

/**
 * A piece of work as the page reads it: part of what the page is told, like the events above. `pausedReason` is why
 * its goal is paused, and `resumable` the one thing that depends on who is reading — whether this person can pick it
 * up again, decided by the rule the press itself is held to (goal-loop.ts `resumeProblem`, goal-resume.ts). The page
 * chooses words from these and holds no copy of that rule (next-logic-ui.ts, next-panel-ui.ts).
 */
export type WorkReadingForPage = Pick<WorkReading, "displayState" | "activity" | "phase" | "blocker" | "pausedReason" | "resumable">;
