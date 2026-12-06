/** `GET /agents` and `GET /agents/{id}` (docs/106 §4.2): an `Agent` built from what the registry and the bus know. */

import type { AgentFact, Call } from "./frame.ts";
import { refuse } from "./frame.ts";
import { conversationIdOf } from "./conversations.ts";
import { decodeCursor, encodeCursor, limitOf, sightOf } from "./visibility.ts";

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
