/**
 * The event ledger and routines' run history in `/api/v1` (INV-2712, INV-2711, INV-2695).
 *
 * Neither is read a second way here. An event is `eventView` (host/event-ledger.ts) — the projection the page's Events
 * view and `agentbox events` print — turned into the `LedgerEvent` resource field by field; a routine's runs are
 * `routineRunsFor` (web/routine-runs-routes.ts), the function the page's `GET /api/schedules/runs` answers with, its
 * stall the same fold of skipped windows the exception list keeps (routine-stall.ts, INV-2646).
 *
 * Who may read what: an event or a run is its agent's, and is read by whoever may read that agent (`sightOf`); a routine
 * lives in a box, and one in a box the person may not enter, or run by an agent they may not read, answers 404 as one
 * that does not exist. An event's words are what somebody outside sent: data, given only to a caller who may read
 * conversation text, with held values scrubbed — never something a client should act on.
 */

import { conversationIdFor } from "../../agents/registry.ts";
import type { EventRecord, EventSource } from "../../host/event-intake.ts";
import { type EventView, eventOfEntry, eventsFor, eventView } from "../../host/event-ledger.ts";
import type { Scheduler } from "../../host/schedule.ts";
import { conversationIdOf } from "./conversations.ts";
import type { AgentFact, Call } from "./frame.ts";
import { refuse } from "./frame.ts";
import { startOf } from "./start.ts";
import { apiTime } from "./times.ts";
import { decodeCursor, encodeCursor, limitOf, sightOf } from "./visibility.ts";
import { type ReadRun, type ReadStall, distinctRoutines, routineRunsFor, runLookup } from "../routine-runs-read.ts";
import { routineKeyIn, routineOfKey } from "../../host/routine-ledger.ts";

/** What the ledger operations read (mount.ts wires it to the orchestrator's own). */
export interface LedgerAccess {
  /** The intake's ledger now, oldest first (event-intake.ts `list`). */
  events(): readonly EventRecord[];
  /** Held values scrubbed from words on their way out (INV-1360). */
  redact(text: string): string;
  scheduler: Scheduler;
  registry: Parameters<typeof runLookup>[0] & { box: { id: string } };
  /** The exception list's entry an item under "Needs you" names (exceptions.ts). */
  entry(id: string): { agent?: string; subject: string; urgent?: true } | undefined;
}

const ledgersOf = (call: Call): LedgerAccess => call.deps.ledgers ?? refuse("api-not-found");

/** Conversation text, reply target, and run output require `chat:read` (and for service tokens, a view that allows text, INV-2795). */
const canReadChatText = (call: Call): boolean =>
  call.caller!.credential.scopes.includes("chat:read") && sightOf(call).text;

/** One event as v1 says it: built from the page's own projection, never the record. */
export function eventResource(call: Call, view: EventView) {
  const showText = canReadChatText(call), agent = call.deps.world.agents().find(fact => fact.id === view.agentId);
  const conversation = showText ? { conversationId: conversationIdOf(view.agentId, view.conversation) } : {};
  return {
    id: view.id, at: apiTime(view.at), agentId: view.agentId, ...(agent !== undefined ? { agentName: agent.name } : {}),
    source: { kind: view.source.kind, name: view.source.name }, urgency: view.urgency, ...(showText ? { words: view.words } : {}),
    replyTo: view.replyTo.kind === "chat" ? { kind: "chat", ...(showText ? { chat: view.replyTo.chat } : {}) } : { kind: "people" },
    disposition: view.disposition, open: view.open, ...conversation, ...(view.routine !== undefined ? { routineId: view.routine.slug, routineName: view.routine.name } : {}),
    steps: view.steps.map(step => ({
      how: step.how, at: apiTime(step.at), ...(step.detail !== undefined ? { detail: step.detail } : {}), ...(step.cause !== undefined ? { cause: step.cause } : {}),
      ...(step.since !== undefined && !Number.isNaN(Date.parse(step.since)) ? { since: apiTime(step.since) } : {}), ...(step.by !== undefined ? { by: step.by } : {}),
    })),
    background: view.background.map(work => ({ forkId: work.fork, state: work.state })),
  };
}

export function listEventLedger(call: Call) {
  const ledgers = ledgersOf(call), sight = sightOf(call);
  const agentId = typeof call.params.agentId === "string" ? call.params.agentId : undefined;
  const source = typeof call.params.source === "string" ? call.params.source : undefined;
  const open = typeof call.params.open === "boolean" ? call.params.open : undefined;
  const filters = `event-ledger:${agentId ?? ""}:${source ?? ""}:${open ?? ""}`;
  const after = decodeCursor(call.params.cursor, filters, (value: unknown): value is string => typeof value === "string");
  const filter = { ...(agentId !== undefined ? { agentId } : {}), ...(source !== undefined ? { source: source as EventSource } : {}), ...(open !== undefined ? { open } : {}) };
  const events = ledgers.events();
  // The event a cursor stopped at fell off the feed: say so, rather than start again under the client's feet.
  if (after !== undefined && !events.some(record => record.id === after)) return refuse("api-cursor-invalid");
  const page = eventsFor(events, { sees: sight.agent, redact: text => ledgers.redact(text) }, { ...filter, limit: limitOf(call), ...(after !== undefined ? { after } : {}) });
  return { items: page.items.map(view => eventResource(call, view)), ...(page.more ? { nextCursor: encodeCursor(page.items.at(-1)!.id, filters) } : {}) };
}

export function getLedgerEvent(call: Call) {
  const ledgers = ledgersOf(call), id = String(call.params.id);
  const record = ledgers.events().find(row => row.id === id);
  if (record === undefined || !sightOf(call).agent(record.agentId)) return refuse("api-not-found");
  return eventResource(call, eventView(record, text => ledgers.redact(text)));
}

/** The event an item under "Needs you" stands for (an urgent event, an urgent routine's stall), when the caller may read it. */
export function inboxEventOf(call: Call, entryId: string) {
  const ledgers = call.deps.ledgers, entry = ledgers?.entry(entryId);
  if (ledgers === undefined || entry === undefined || entry.urgent !== true) return undefined;
  const record = eventOfEntry(ledgers.events(), entry);
  return record === undefined || !sightOf(call).agent(record.agentId) ? undefined : eventResource(call, eventView(record, text => ledgers.redact(text)));
}

// --- routines' runs ------------------------------------------------------------------------------

const NO_TURN: ReadonlySet<string> = new Set(["skipped", "unchanged", "ended", "observed"]);

function runConversationId(run: ReadRun) {
  if (NO_TURN.has(run.outcome) || run.agentId === undefined || run.conversation === undefined) return undefined;
  return conversationIdOf(run.agentId, run.conversation);
}

function runResource(call: Call, run: ReadRun, redact: (text: string) => string) {
  const showText = canReadChatText(call);
  const ended = run.ms !== undefined && run.outcome !== "running" ? { endedAt: apiTime(new Date(Date.parse(run.at) + run.ms).toISOString()) } : {};
  const conversationId = showText ? runConversationId(run) : undefined;
  const where = conversationId === undefined ? {} : { conversationId };
  const showReason = run.reason !== undefined && (run.outcome !== "unchanged" || showText);
  return {
    startedAt: apiTime(run.at), ...ended, outcome: run.outcome, ...(showReason ? { reason: redact(run.reason!) } : {}), ...(run.code !== undefined ? { code: run.code } : {}),
    ...(run.agentId !== undefined ? { agentId: run.agentId, agentName: run.agentName } : {}), ...where,
    ...(run.said !== undefined && showText ? { output: redact(run.said) } : {}), ...(run.manual === true ? { manual: true } : {}), ...(run.retry !== undefined ? { retry: run.retry } : {}),
    ...(run.check !== undefined ? { check: run.check } : {}), ...(run.checkSaid !== undefined && showText ? { checkSaid: redact(run.checkSaid) } : {}), ...(run.tokens !== undefined ? { tokens: run.tokens } : {}),
  };
}

const stallResource = (stall: ReadStall) => ({
  count: stall.count, since: apiTime(stall.since), latestAt: apiTime(stall.at), code: stall.code, reason: stall.reason, wayOut: stall.wayOut, held: stall.held === true,
  ...(stall.card !== undefined ? { card: { id: stall.card.id, ...(stall.card.title !== undefined ? { title: stall.card.title } : {}) } } : {}), ...(stall.by !== undefined ? { by: stall.by } : {}),
});

type RoutineEntry = Awaited<ReturnType<Scheduler["status"]>>[number];

/**
 * Whether the caller may see a routine: it is its box's and its agent's, and one in a box the person may not enter, or that
 * wakes an agent they may not read, is no routine at all to them — as one that is not there. One rule for the list, the
 * runs and the switch.
 */
function routineSeen(call: Call, ledgers: LedgerAccess, entry: RoutineEntry): { seen: boolean; agent?: { id: string; name: string } } {
  const runner = entry.runnerId ?? entry.agent;
  const agent = runner !== undefined ? runLookup(ledgers.registry).agentOf(runner, entry.boxId ?? ledgers.registry.box.id) : undefined;
  const seen = call.deps.world.reachOf(call.caller!.person).box(entry.boxId ?? ledgers.registry.box.id) && (runner === undefined || (agent !== undefined && sightOf(call).agent(agent.id)));
  return { seen, ...(agent !== undefined ? { agent } : {}) };
}

const routinesNow = async (ledgers: LedgerAccess) => distinctRoutines(await ledgers.scheduler.status({ includeListeners: true }), row => routineId(row, ledgers.registry.box.id));

/**
 * A routine's v1 id (INV-2758): the scheduler's own key (host/routine-ledger.ts) — its slug in the installation's own box,
 * as through 1.24, and `slug@boxId` in any other, whoever asks. So it never changes with what else exists or who looks,
 * and is the key a paused routine's inbox item names.
 */
const routineId = (entry: RoutineEntry, own: string) => routineKeyIn(entry.slug, entry.boxId, own);

/** The routines an id names: their id, or `slug@boxId` for the own box's, which names it too. */
const routinesNamed = (entries: readonly RoutineEntry[], own: string, id: string) =>
  entries.filter(entry => routineId(entry, own) === id || `${entry.slug}@${entry.boxId ?? own}` === id);

const routinesSeen = async (call: Call, ledgers: LedgerAccess) => (await routinesNow(ledgers)).filter(entry => routineSeen(call, ledgers, entry).seen);

function routineResource(entry: RoutineEntry, agent: { id: string; name: string } | undefined, id: string, own: string) {
  const at = (value: string | undefined) => (value !== undefined && !Number.isNaN(Date.parse(value)) ? apiTime(value) : undefined);
  const nextRunAt = at(entry.nextRun), lastRunAt = at(entry.lastRun);
  return {
    id, boxId: entry.boxId ?? own, name: entry.name, kind: entry.kind, schedule: entry.schedule, described: entry.described, ...(entry.timezone !== undefined ? { timezone: entry.timezone } : {}),
    ...(agent !== undefined ? { agentId: agent.id, agentName: agent.name } : {}), enabled: !entry.paused,
    ...(entry.hold !== undefined ? { hold: { at: apiTime(entry.hold.at), by: entry.hold.by, code: entry.hold.code, reason: entry.hold.reason } } : {}),
    mode: entry.mode, running: entry.running, ...(nextRunAt !== undefined ? { nextRunAt } : {}), ...(lastRunAt !== undefined ? { lastRunAt } : {}), failures: entry.failures,
  };
}

export async function listRoutines(call: Call) {
  const ledgers = ledgersOf(call), own = ledgers.registry.box.id;
  const items = (await routinesSeen(call, ledgers)).map(entry => routineResource(entry, routineSeen(call, ledgers, entry).agent, routineId(entry, own), own));
  return { items: items.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)) };
}

/** The page's Pause and Turn on (routine-switch.ts), on the routine the caller may see, in the box it lives in (INV-2754). */
export async function updateRoutine(call: Call) {
  const ledgers = ledgersOf(call), start = startOf(call), id = String(call.params.id), own = ledgers.registry.box.id;
  const seen = await routinesSeen(call, ledgers);
  // The routine its id names (INV-2758): one per box, so the switch never picks one of two.
  const named = routinesNamed(seen, own, id);
  if (named.length !== 1) return refuse("api-not-found");
  const before = named[0]!, slug = before.slug, boxId = before.boxId ?? own, listed = routineId(before, own);
  const here = (entry: RoutineEntry) => entry.slug === slug && (entry.boxId ?? own) === boxId;
  const { person } = call.caller!;
  if (person.role === "viewer") return refuse("api-role-needed");
  const switched = await start.switchRoutine({ slug, boxId }, { paused: call.body.enabled !== true }, person.name);
  if (!switched.ok) {
    if (switched.code === "skill-placeholders") return refuse("skill-placeholders", switched.vars ?? {});
    if (switched.code === "no-box") return refuse("box-not-running");
    return refuse("api-not-found");
  }
  call.deps.log(`client api ${call.requestId}: ${switched.paused === true ? "paused" : "resumed"} routine ${slug} in ${boxId} for ${person.id}`);
  const after = (await routinesNow(ledgers)).find(here) ?? before;
  return routineResource(after, routineSeen(call, ledgers, after).agent, listed, own);
}

async function visibleHistory(call: Call, id: string, limit: number) {
  const ledgers = ledgersOf(call), sight = sightOf(call), own = ledgers.registry.box.id;
  const reach = call.deps.world.reachOf(call.caller!.person);
  const look = { ...runLookup(ledgers.registry), mayReadAgent: sight.agent, mayReadBox: (box: string | undefined) => reach.box(box ?? own), conversationOf: conversationIdFor };
  // `slug@boxId` names the box; a bare id is a slug (a slug never holds `@`).
  const at = id.indexOf("@"), slug = at < 0 ? id : id.slice(0, at), asked = at < 0 ? undefined : id.slice(at + 1);
  const all = await routinesNow(ledgers), seen = all.filter(entry => routineSeen(call, ledgers, entry).seen);
  // Each box's routine has its own runs (INV-2756), each by its own id (INV-2758): one the id names that the caller may not
  // see is no routine to them; a bare slug names the own box's alone, so another box's routine of it is never read by it,
  // even when the own box has none (INV-2787) — the box is always said to the reading, which refuses one out of reach.
  const named = routinesNamed(seen, own, id);
  if (named.length !== 1 && routinesNamed(all, own, id).length > 0) return refuse("api-not-found");
  const known = named.length === 1 ? named[0] : undefined;
  const read = await routineRunsFor(ledgers.scheduler, slug, limit, look, known !== undefined ? known.boxId ?? own : asked ?? own);
  if (read === undefined) return refuse("api-not-found");
  // One removed since is known by its history: what of it the caller may read.
  if (known === undefined && read.runs.length === 0) return refuse("api-not-found");
  return { ledgers, known, own, slug, asked, read };
}

// Only the messages endpoint follows a routine link. A guessed thread name is not a grant.
export async function requireRunLink(call: Call, agent: AgentFact, conversation: string) {
  if (!call.caller!.credential.scopes.includes("work:read")) return refuse("api-not-found");
  // Thread names normalize slugs. Resolve the original key from recorded starts, never by reversing the name.
  const { scheduler, registry } = ledgersOf(call);
  const keys = [...scheduler.keysForConversation(conversation)].filter(key => (routineOfKey(key).boxId ?? registry.box.id) === agent.boxId);
  if (keys.length !== 1) return refuse("api-not-found");
  const id = keys[0]!;
  // Check the full range offered by GET /routines/{id}/runs, independent of message pagination.
  const { read } = await visibleHistory(call, id, 100);
  const target = conversationIdOf(agent.id, conversation);
  if (!read.runs.some(run => runConversationId(run) === target)) return refuse("api-not-found");
}

export async function listRoutineRuns(call: Call) {
  const { ledgers, known, own, slug, asked, read } = await visibleHistory(call, String(call.params.id), limitOf(call, 20));
  return {
    routineId: known !== undefined ? routineId(known, own) : routineKeyIn(slug, asked, own), ...(known !== undefined ? { routineName: known.name } : {}), items: read.runs.map(run => runResource(call, run, text => ledgers.redact(text))),
    ...(read.stall !== null ? { stall: stallResource(read.stall) } : {}), ...(read.hold !== null ? { hold: { at: apiTime(read.hold.at), by: read.hold.by, code: read.hold.code, reason: read.hold.reason } } : {}),
    failures: read.failures, doneMeans: read.doneMeans,
  };
}
