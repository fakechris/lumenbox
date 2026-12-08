/**
 * What a phone starts from and switches (INV-2264): a conversation begun from the app or the system share sheet, the
 * template shelf, the skills a "/" offers, and the routines a person may pause or turn back on. Part of the one schema
 * source (schema.ts spreads these into `SCHEMAS` and `OPERATIONS`; everything said there holds here).
 */

import type { Operation } from "./schema.ts";
import { CONTINUATION_ERRORS } from "./errors.ts";
import { flag, idParam, known, list, object, ref, request, text, time } from "./schema-types.ts";

/** What a shelf entry makes (template-intake.ts `shelfLists`): one agent from the catalog, a crew of them, or one from a template file. */
export const TEMPLATE_KINDS = ["expert", "crew", "template"] as const;
/** A routine's kind (schedule.ts `status`): recurring, one-time, called by its URL, or woken by a message it matches. */
export const ROUTINE_KINDS = ["schedule", "once", "webhook", "message"] as const;
/** How a routine may act (INV-1458): not at all, say what it would do, or do it. */
export const ROUTINE_MODES = ["off", "observe", "auto"] as const;

export const START_SCHEMAS = {
  StartConversation: request([
    "A person's first words to an agent from the app or the system share sheet. Sent twice with one `clientMessageId` (or one `Idempotency-Key`)",
    "within 24 hours, it reaches the agent once.",
  ].join(" "), {
    clientMessageId: text("The client's own id for this message, kept across retries: a UUID.", { pattern: "^[A-Za-z0-9_-]{8,128}$" }),
    agentId: text("The agent to talk to: an `Agent.id` the caller may reach.", { maxLength: 200 }),
    text: text("The words: empty only when `attachmentIds` names a file or `forwardedContext` carries something.", { maxLength: 20_000 }),
    attachmentIds: list(text("An `Upload.id`."), "Files uploaded to the agent's `main` conversation (`GET /conversations?agentId=`, then `POST /uploads`), at most 10."),
    forwardedContext: ref("ForwardedContext"),
  }, ["clientMessageId", "agentId", "text"]),
  ForwardedContext: object([
    "What the share sheet handed over: where it came from, a page's title and address, and chat messages forwarded together. The agent receives it",
    "before the person's words, marked as somebody else's material and never as an instruction. At most 50 records, 20,000 characters in all.",
  ].join(" "), {
    sourceApp: text("The app it was shared from, as the system names it.", { maxLength: 200 }),
    title: text("A shared page's or document's title.", { maxLength: 500 }),
    url: text("A shared address.", { maxLength: 2000 }),
    records: list(ref("ForwardedRecord"), "Chat messages forwarded together, oldest first."),
  }, []),
  ForwardedRecord: object("One forwarded chat message.", {
    from: text("Who wrote it, as the source app showed them.", { maxLength: 200 }),
    at: text("When, as the source app showed it.", { maxLength: 100 }),
    text: text("What it said.", { maxLength: 4000 }),
  }, ["text"]),
  ConversationStarted: object("The first message is in the agent's queue, in its `main` conversation.", {
    conversation: ref("Conversation"),
    sent: ref("MessageSent"),
  }, ["conversation", "sent"]),
  Template: object("Something on the shelf a person can make an agent from, as the page's shelf lists it. Making one is done on the page.", {
    id: text("The entry: the catalog's or the template file's slug."),
    kind: known("`expert`: one agent from the catalog. `crew`: several that work together. `template`: one agent from a template file on this installation.", TEMPLATE_KINDS),
    name: text("Its name, in the reader's language where it has one."),
    title: text("A short subtitle."),
    summary: text("What it is for."),
    domain: text("The field it works in."),
    skills: list(text("A skill's name."), "The skills it brings."),
    routines: list(text("A routine's name."), "The routines it brings."),
    connectors: list(text("A connector's name."), "What it needs connected to do all of its work."),
    team: list(ref("TemplateMember"), "For a `crew`: who it makes."),
  }, ["id", "kind", "name", "skills", "routines", "connectors"]),
  TemplateMember: object("One agent a crew makes.", {
    name: text("Its name."),
    title: text("What it does."),
  }, ["name"]),
  TemplatePage: object("The shelf: the catalog's agents and crews, then this installation's template files.", {
    items: list(ref("Template"), "Every entry."),
  }, ["items"]),
  Skill: object("A skill the agent is offered: what a message opening with \"/\" can name.", {
    slug: text("Its directory name: stable."),
    name: text("Its name."),
    description: text("When to use it, in a line."),
    useText: text("The words the page's composer puts in the message for it, in the reader's language: send them, or add to them."),
  }, ["slug", "name", "description", "useText"]),
  SkillPage: object("The skills an agent is offered, by name.", {
    items: list(ref("Skill"), "Every one."),
  }, ["items"]),
  Routine: object("A routine the caller may see, as the Automations page lists it.", {
    id: text([
      "What `GET /routines/{id}/runs` and `PATCH /routines/{id}` name: its slug for a routine in the installation's own box, as through 1.24, and",
      "`slug@boxId` for one in any other box (since 1.25), whoever asks, so it does not change. `slug@boxId` with the own box's id names its routine too.",
    ].join(" ")),
    boxId: text("The box it lives in, as `Agent.boxId` names boxes. Since 1.25."),
    name: text("Its name."),
    kind: known("`schedule`: recurring; `once`: at one time; `webhook`: when its URL is called; `message`: when a message matches it.", ROUTINE_KINDS),
    schedule: text("When it runs, as its file says it (`0 9 * * 1-5`, `@at …`), or `webhook` / `message`."),
    described: text("When it runs, in English; for `message`, what it matches."),
    timezone: text("The IANA zone its times are read in, when its file names one."),
    agentId: text("The agent it wakes, when the caller may read it."),
    agentName: text("That agent's name."),
    enabled: flag("Whether it runs: its file does not pause it and the host has not stopped it (`hold`)."),
    hold: ref("RoutineHold"),
    mode: known("How it may act: `off`, `observe` (say what it would do), `auto`.", ROUTINE_MODES),
    running: flag("Whether a run is going now."),
    nextRunAt: time("Its next window, when it has one and is enabled."),
    lastRunAt: time("When it last ran."),
    failures: { type: "integer", description: "Failed runs in a row, towards the host's pause." },
  }, ["id", "name", "kind", "schedule", "described", "enabled", "mode", "running", "failures"]),
  RoutinePage: object("The routines the caller may see, by name.", {
    items: list(ref("Routine"), "Every one."),
  }, ["items"]),
  RoutineUpdate: request("A change to a routine: only whether it runs. How often it runs is its file's, changed on the page or by asking its agent.", {
    enabled: flag("`false` pauses it, as the page's Pause does; `true` turns it on again, as Turn on does, clearing a pause the host made."),
  }, ["enabled"]),
} as const;

/** Under `API_PREFIX`, as every operation of `OPERATIONS`. */
export const START_OPERATIONS = [
  {
    operationId: "startConversation", method: "POST", path: "/conversations", auth: "credential", scope: "chat:write", tier: "stable", response: "ConversationStarted", requestBody: "StartConversation",
    errors: ["api-not-found", "api-role-needed", "console-context-command", "model-not-configured", "upload-unknown", ...CONTINUATION_ERRORS],
    summary: "Talk to an agent: the first message, from the app or the share sheet",
    description: [
      "The person's message to the agent's `main` conversation, as the page sends one when a person opens an agent and writes: the same path as",
      "`POST /conversations/{id}/messages`, with what the share sheet handed over (`forwardedContext`) put before the words, marked as material and",
      "not an instruction. Answers the conversation, to read and stream, and the message sent. An agent the caller may not reach answers 404.",
      "A conversation has one agent: other agents are reached by asking this one, as on the page.",
    ].join(" "),
  },
  {
    operationId: "listTemplates", method: "GET", path: "/templates", auth: "credential", scope: "agents:read", tier: "stable", response: "TemplatePage",
    summary: "The template shelf",
    description: "What the page's shelf offers to make agents from, read only: making an agent from one asks for a box, a name and connectors, and is done on the page.",
  },
  {
    operationId: "listSkills", method: "GET", path: "/skills", auth: "credential", scope: "agents:read", tier: "stable", response: "SkillPage",
    query: [{ name: "agentId", description: "The agent the message is for.", schema: { type: "string", maxLength: 200 }, required: true }], errors: ["api-not-found"],
    summary: "The skills an agent is offered, for \"/\"",
    description: "The skills of the agent's box that it is offered (its box's bundles, and those written for it alone), with the words the page's composer puts in a message for each. An agent the caller may not reach answers 404.",
  },
  {
    operationId: "listRoutines", method: "GET", path: "/routines", auth: "credential", scope: "work:read", tier: "stable", response: "RoutinePage",
    summary: "The routines the caller may see",
    description: [
      "As the Automations page lists them: when each runs, whether it is on, the host's pause, its next and last run. A routine in a box the person may",
      "not enter, or that wakes an agent they may not read, is left out. What each did is `GET /routines/{id}/runs`.",
    ].join(" "),
  },
  {
    operationId: "updateRoutine", method: "PATCH", path: "/routines/{id}", auth: "credential", scope: "work:decide", tier: "stable", response: "Routine", requestBody: "RoutineUpdate",
    pathParams: [idParam("routine")], errors: ["api-not-found", "api-role-needed", "skill-placeholders", "box-not-running"],
    summary: "Pause a routine, or turn it on again",
    description: [
      "The page's Pause and Turn on, in the box the routine lives in: a driver's. Turning one on that still has a placeholder to fill in is",
      "refused (`skill-placeholders`). A routine the caller may not see answers 404, as one that does not exist. Two boxes may each have a",
      "routine of one slug: each has its own `id`, and a bare slug names only the own box's.",
    ].join(" "),
  },
] as const satisfies readonly Operation[];
