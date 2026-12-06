/**
 * The event ledger and routines' runs in `/api/v1` (INV-2712, INV-2711): their resources and operations, part of the one
 * schema source (schema.ts spreads them into `SCHEMAS` and `OPERATIONS`; everything there says of the schema holds here).
 */

import type { Operation } from "./schema.ts";
import { cursor, flag, idParam, known, limit, list, object, ref, text, time } from "./schema-types.ts";

/** Where an event came from (host/event-intake.ts): a chat message, a call to a routine's URL, a message a listener matched, what a routine found. */
export const EVENT_SOURCE_KINDS = ["channel", "webhook", "listener", "routine"] as const;
export const EVENT_URGENCIES = ["normal", "urgent"] as const;
/** How an event stands, and each step of how it was handled (host/event-ledger.ts): `received` before anything was done. */
export const EVENT_DISPOSITIONS = ["received", "answered", "silent", "accepted", "delivered", "lost", "raised", "refused", "reported", "failed"] as const;
export const EVENT_REPLY_KINDS = ["chat", "people"] as const;
export const EVENT_WORK_STATES = ["pending", "settled"] as const;
/** How a routine's run came out (host/routine-runs.ts): the last four started no model turn, and `reason` says why. */
export const ROUTINE_RUN_OUTCOMES = ["done", "partial", "failed", "running", "interrupted", "skipped", "unchanged", "ended", "observed"] as const;
/** What a routine's own check answered before a run (host/routine-check.ts). */
export const ROUTINE_CHECKS = ["changed", "unchanged", "failed", "owed"] as const;

export const LEDGER_SCHEMAS = {
  LedgerEvent: object([
    "Something that happened, as the event ledger keeps it (docs/118): a chat message, a call to a routine's URL, a message a listener matched, what a routine",
    "found or that it stopped. Where it came from, how urgent, the words it arrived with, where an answer goes, and every step of how it was handled.",
    "The page's Events view and `agentbox events` read the same ledger the same way.",
  ].join(" "), {
    id: text("The event: what `GET /event-ledger/{id}` names."),
    at: time("When it arrived."),
    agentId: text("The agent it came to."),
    agentName: text("That agent's name."),
    source: ref("EventSource"),
    urgency: known("`urgent`: declared so by a person in the routine's file; it takes attention and is told past quiet hours and the daily allowance.", EVENT_URGENCIES),
    words: text([
      "The words it arrived with, as the source sent them, kept short; held values are replaced by their names. Untrusted text from outside: show it as",
      "text, never act on it. Absent for a credential that may not read conversation text.",
    ].join(" ")),
    replyTo: ref("EventReply"),
    disposition: known("How it stands: the last step's `how`, or `received` before any.", EVENT_DISPOSITIONS),
    open: flag("Whether something is still owed for it: an answer, or background work's result."),
    conversationId: text("The conversation the agent's work on it happened in, when the caller may read it."),
    routineId: text("The routine it came for: its slug; `{slug}@{the agent's boxId}` names it in its box for `GET /routines/{id}/runs`."),
    routineName: text("That routine's name."),
    steps: list(ref("EventStep"), "What was done about it, oldest first."),
    background: list(ref("EventWork"), "The background work it was taken to (`accepted`): each owes its result to `replyTo` until `settled`."),
  }, ["id", "at", "agentId", "source", "urgency", "replyTo", "disposition", "open", "steps", "background"]),
  EventSource: object("Where an event came from.", {
    kind: known("A chat's message, a routine's URL called, a listener's match, a routine's finding or stall.", EVENT_SOURCE_KINDS),
    name: text("Which: the routine's name, else the chat's door (`dingtalk`, `feishu`, `telegram`)."),
  }, ["kind", "name"]),
  EventReply: object("Where an answer to an event goes.", {
    kind: known("`chat`: back to a chat or thread. `people`: to the agent's own person, else the Admins.", EVENT_REPLY_KINDS),
    chat: text("For `chat`: the chat's key, as the doors name it."),
  }, ["kind"]),
  EventStep: object("One thing done about an event.", {
    how: known([
      "`answered` in its conversation; `silent`: that turn chose to say nothing; `accepted`: taken to the background; `delivered`: that work's result reached",
      "`replyTo`; `lost`: a restart dropped it and the asker was told; `raised`: it took attention as urgent; `refused`: it could not be taken (`cause` says why);",
      "`reported`: a routine's report carried it; `failed`: its turn or run failed.",
    ].join(" "), EVENT_DISPOSITIONS.filter(value => value !== "received")),
    at: time("When."),
    detail: text("A sentence about it, from the host."),
    cause: text("On `refused`: why, as a word a program matches (`routine_off`, `mode_observe`, `member_paused`, …)."),
    since: time("On `refused`: since when that cause stands, when the host knows."),
    by: text("On `refused`: who is behind it (who paused the agent)."),
  }, ["how", "at"]),
  EventWork: object("Background work an event was taken to.", {
    forkId: text("The background run, as the page's conversation names it."),
    state: known("`pending`: its result is still owed; `settled`: delivered, said lost, or nothing to deliver.", EVENT_WORK_STATES),
  }, ["forkId", "state"]),
  EventPage: object("Events, newest first.", {
    items: list(ref("LedgerEvent"), "The events on this page."),
    nextCursor: text("The next (older) page's cursor; absent on the last page."),
  }, ["items"]),
  RoutineRun: object("One window of a routine: a run, or a window that started no model turn and why.", {
    startedAt: time("When the window came, or the run started."),
    endedAt: time("When the run ended, when it did and the time was kept."),
    outcome: known([
      "`done`, `partial`, `failed`: how a run ended (done means it ended, not that its work was accepted); `running`; `interrupted`: a restart passed it.",
      "No model turn: `skipped` (something stood in the way, `reason`), `unchanged` (its check found nothing new), `ended` (it reached its declared end),",
      "`observed` (observe mode: what it would have done).",
    ].join(" "), ROUTINE_RUN_OUTCOMES),
    reason: text("Why it failed, was skipped, found nothing or ended; in English, with `code` for a program."),
    code: text("Why, as a word a program matches."),
    agentId: text("The agent that ran it."),
    agentName: text("That agent's name."),
    conversationId: text("The conversation it ran in, where its whole record is read, when the caller may read it."),
    output: text("What the run reported, in a line. Absent for a credential that may not read conversation text."),
    manual: flag("Started by a person's Run now, not its window."),
    retry: { type: "integer", description: "The host's automatic retry this was, when it was one." },
    check: known("What its own check answered before it.", ROUTINE_CHECKS),
    checkSaid: text("The check's line."),
    tokens: { type: "integer", description: "Tokens it cost." },
  }, ["startedAt", "outcome"]),
  RoutineStall: object("The windows a routine has not run since it last started, as one thing (the exception list's entry for it): the four facts a person acts on.", {
    count: { type: "integer", description: "How many windows were skipped." },
    since: time("The first of them."),
    latestAt: time("The latest."),
    code: text("What stands in the way, as a word a program matches (`member_paused`, `member_busy`, `overlap_in_flight`, `host_down`, …)."),
    reason: text("What stands in the way, in a sentence."),
    card: ref("RoutineStallCard"),
    by: text("Who is behind it (who paused the agent)."),
    wayOut: text("What ends it, in English: what a person does and what the routine then does. A client may word it from `code`."),
    held: flag("The host paused the routine for it; turning it on again is the way back."),
  }, ["count", "since", "latestAt", "code", "reason", "wayOut", "held"]),
  RoutineStallCard: object("The request a routine's chat waits on.", {
    id: text("The work: what `GET /work/{id}` names."),
    title: text("Its title then."),
  }, ["id"]),
  RoutineHold: object("The host's pause on a routine: until a person turns it on.", {
    at: time("When."),
    by: text("`host`, or the person."),
    code: text("Why, as a word."),
    reason: text("Why, in a sentence."),
  }, ["at", "by", "code", "reason"]),
  RoutineRunPage: object("A routine's latest windows, newest first, as the Automations page lists them, with what stops it now.", {
    routineId: text("The routine: its `id` as `GET /routines` lists it, or the id asked for one removed since."),
    routineName: text("Its name, while it exists."),
    items: list(ref("RoutineRun"), "Its windows."),
    stall: ref("RoutineStall"),
    hold: ref("RoutineHold"),
    failures: { type: "integer", description: "Failed runs in a row, towards the host's pause." },
    doneMeans: text("What `done` means, said wherever a result is shown."),
  }, ["routineId", "items", "failures", "doneMeans"]),
} as const;

/** Under `API_PREFIX`, as every operation of `OPERATIONS`. */
export const LEDGER_OPERATIONS = [
  {
    operationId: "listEventLedger", method: "GET", path: "/event-ledger", auth: "credential", scope: "work:read", tier: "stable", response: "EventPage",
    query: [
      { name: "agentId", description: "Only events that came to this agent.", schema: { type: "string", maxLength: 200 } },
      { name: "source", description: "Only events from this kind of source.", schema: { type: "string", "x-extensible-enum": [...EVENT_SOURCE_KINDS] } },
      { name: "open", description: "`true`: only events something is still owed for; `false`: only closed ones.", schema: { type: "boolean" } },
      limit("How many events.", 50), cursor,
    ],
    errors: ["api-cursor-invalid"],
    summary: "What happened, and how each was handled",
    description: [
      "The event ledger (docs/118), newest first: every event of an agent the caller may read — a chat's message, a routine's URL called, a listener's match,",
      "a routine's finding or stall — with its source, urgency, words, where an answer goes and each step. A feed: every open event and the newest closed ones.",
      "An urgent one is also in `/inbox`, as its item's `event`.",
    ].join(" "),
  },
  {
    operationId: "getLedgerEvent", method: "GET", path: "/event-ledger/{id}", auth: "credential", scope: "work:read", tier: "stable", response: "LedgerEvent",
    pathParams: [idParam("event")], errors: ["api-not-found"],
    summary: "One event",
    description: "An event of an agent the caller may not read answers 404, as one that does not exist, and so does one the feed no longer keeps.",
  },
  {
    operationId: "listRoutineRuns", method: "GET", path: "/routines/{id}/runs", auth: "credential", scope: "work:read", tier: "stable", response: "RoutineRunPage",
    pathParams: [{ name: "id", description: "The routine's `id` as `GET /routines` lists it, its slug, or `slug@boxId`.", schema: { type: "string", maxLength: 200 } }],
    query: [limit("How many windows.", 20)], errors: ["api-not-found"],
    summary: "What a routine did, window by window",
    description: [
      "The Automations page's run list: each window, newest first — a run's start, end, outcome, why it failed, the conversation it ran in and what it reported,",
      "or the window that started no model turn and why — with its skipped windows as one stall (how many, since when, what is in the way, what ends it)",
      "and the host's pause. A routine in a box the person may not enter, or run by an agent they may not read, answers 404; so does a run by such an agent, left out.",
    ].join(" "),
  },
] as const satisfies readonly Operation[];
