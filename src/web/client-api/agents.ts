/**
 * `GET /agents` and `GET /agents/{id}` (docs/106 §4.2): an `Agent` built from what the registry and the bus know. And pausing
 * and resuming one (INV-2535): the page's own pause (host/agent-pause.ts, INV-1554), taken by an Admin as on the page.
 */

import type { AdminAct } from "../../host/admin-ledger.ts";
import type { Pause } from "../../agents/pause.ts";
import type { AgentFact, Call } from "./frame.ts";
import { refuse } from "./frame.ts";
import { conversationIdOf } from "./conversations.ts";
import { deciderOf, stepUp } from "./inbox.ts";
import { apiTime } from "./times.ts";
import { decodeCursor, encodeCursor, limitOf, sightOf } from "./visibility.ts";

/** What pausing reads and does: the server's `AgentPauses`, and the administration ledger the page's Pause writes to. */
export interface AgentPauseAccess {
  pauseOf(agentId: string): Pause | undefined;
  pause(agentId: string, by: string, reason: string): Promise<unknown>;
  resume(agentId: string, by: string): Promise<boolean>;
  /** Writes the act before it takes effect (docs/111 §7); throws when it cannot be written. */
  record(act: AdminAct): void;
}

/** A pause as `AgentPause` says it; `at` only when the record has a time. */
function pauseResource(pause: Pause) {
  return { ...(pause.at !== "" && !Number.isNaN(Date.parse(pause.at)) ? { at: apiTime(pause.at) } : {}), by: pause.by, ...(pause.reason !== "" ? { reason: pause.reason } : {}) };
}

/** The agent's pause, said to an Admin as the page says it to one (agent-pause-routes.ts). */
function pauseFor(call: Call, agentId: string) {
  const pause = call.caller!.person.role === "admin" ? call.deps.pauses?.pauseOf(agentId) : undefined;
  return pause === undefined ? {} : { pause: pauseResource(pause) };
}

/** The person's unread with the agent: the page's row (`AgentRowFacts`), read for them (INV-2708). A service token is nobody's reader. */
function unreadWith(call: Call, agentId: string) {
  const { credential, person } = call.caller!;
  const row = credential.kind === "service" ? undefined : call.deps.unread?.forAgent(agentId, { awaiting: new Map(), waitingOn: new Map(), reader: person.id });
  if (row === undefined) return {};
  return { unreadCount: row.unreadCount, ...(row.unreadIn !== undefined ? { unreadIn: row.unreadIn.map(entry => ({ conversationId: conversationIdOf(agentId, entry.conversation), count: entry.count })) } : {}) };
}

function agentOf(call: Call, fact: AgentFact, home: string | undefined) {
  return {
    id: fact.id,
    name: fact.name,
    ...(fact.title !== undefined && fact.title !== "" ? { title: fact.title } : {}),
    ...(fact.description !== "" ? { description: fact.description } : {}),
    boxId: fact.boxId,
    boxName: fact.boxName,
    teams: [...fact.teams],
    status: fact.working ? "working" : "idle",
    isHome: fact.id === home,
    ...(fact.hasDesktop !== undefined ? { hasDesktop: fact.hasDesktop } : {}),
    ...unreadWith(call, fact.id),
    ...pauseFor(call, fact.id),
  };
}

const position = (value: unknown): value is [string, string] => Array.isArray(value) && value.length === 2 && value.every(part => typeof part === "string");
const before = (a: readonly [string, string], b: readonly [string, string]): boolean => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

export function listAgents(call: Call) {
  const sight = sightOf(call);
  const home = call.deps.homeAgentOf(call.caller!.person.id);
  const rows = call.deps.world.agents().filter(fact => !fact.hidden && sight.agent(fact.id))
    .map(fact => ({ fact, key: [fact.name, fact.id] as [string, string] })).sort((a, b) => (before(a.key, b.key) ? -1 : 1));
  const after = decodeCursor(call.params.cursor, "agents", position);
  const rest = after === undefined ? rows : rows.filter(row => before(after, row.key));
  const page = rest.slice(0, limitOf(call));
  return {
    items: page.map(row => agentOf(call, row.fact, home)),
    ...(rest.length > page.length ? { nextCursor: encodeCursor(page.at(-1)!.key, "agents") } : {}),
  };
}

export function getAgent(call: Call) {
  const id = String(call.params.id);
  const fact = call.deps.world.agents().find(agent => agent.id === id);
  if (fact === undefined || !sightOf(call).agent(id)) return refuse("api-not-found");
  return agentOf(call, fact, call.deps.homeAgentOf(call.caller!.person.id));
}

/** The agent to pause or resume: one the caller reaches (else 404, as one that does not exist), by an Admin. */
function pausable(call: Call) {
  const pauses = call.deps.pauses ?? refuse("api-not-found"), id = String(call.params.id);
  if (!call.deps.world.agents().some(agent => agent.id === id) || !sightOf(call).agent(id)) return refuse("api-not-found");
  if (call.caller!.person.role !== "admin") return refuse("api-role-needed");
  return { pauses, id };
}

/** The act on the administration ledger, before it takes effect: who, at which role, with which credential. */
function record(call: Call, pauses: AgentPauseAccess, act: AdminAct): void {
  const { person, credential } = call.caller!;
  try { pauses.record({ by: person.id, role: person.role, door: "client-api", device: credential.id, ...act }); } catch { refuse("admin-ledger-failed"); }
}

/** What happened, and the pause as it is now; the agent's change record is written now rather than at the next sweep. */
function acknowledged(call: Call, pauses: AgentPauseAccess, id: string, outcome: "paused" | "resumed" | "unchanged") {
  call.deps.world.noteAgents();
  void call.deps.decisions.noteInbox();
  const pause = pauses.pauseOf(id);
  return { agentId: id, outcome, paused: pause !== undefined, ...(pause !== undefined ? { pause: pauseResource(pause) } : {}), at: apiTime(new Date().toISOString()) };
}

export async function pauseAgent(call: Call) {
  const { pauses, id } = pausable(call);
  if (pauses.pauseOf(id) !== undefined) return acknowledged(call, pauses, id, "unchanged");
  const reason = String(call.body.reason ?? "").trim().slice(0, 200);
  record(call, pauses, { act: "agent.pause", subject: id, ...(reason !== "" ? { reason } : {}) });
  // The pause names the person, as the page's does: it is shown on the page and told to the agent. The ledger has the credential.
  await pauses.pause(id, call.caller!.person.name, reason);
  call.deps.log(`client api ${call.requestId}: ${deciderOf(call)} paused agent ${id}`);
  return acknowledged(call, pauses, id, "paused");
}

export async function resumeAgent(call: Call) {
  const { pauses, id } = pausable(call);
  if (pauses.pauseOf(id) === undefined) return acknowledged(call, pauses, id, "unchanged");
  // Resumed, it may spend again — past its daily line, for the rest of the day: a stolen fifteen-minute token must not do that.
  stepUp(call, id, "resume", "-");
  record(call, pauses, { act: "agent.resume", subject: id });
  await pauses.resume(id, call.caller!.person.name);
  call.deps.log(`client api ${call.requestId}: ${deciderOf(call)} resumed agent ${id}`);
  return acknowledged(call, pauses, id, "resumed");
}
