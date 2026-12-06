/**
 * `GET /boxes` (INV-2752): the boxes a person holds — a personal computer made for them and one handed over from somebody who
 * left — each with how many items wait on them from it, counted from the list `GET /inbox` answers; nothing of anybody else's;
 * and on a personal installation its one box. The same operation on the real server is in contract.test.ts.
 */

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { BoxEntry } from "../../box/boxes.ts";
import { IdempotencyStore } from "../idempotency.ts";
import type { ClientCredential } from "../mcp-tokens.ts";
import { type BoxSources, heldBoxes } from "./boxes.ts";
import { clientApi, type AgentFact } from "./frame.ts";
import type { DecisionAccess } from "./inbox.ts";
import { problemsOf } from "./routes.ts";
import { SCHEMAS, type Schema } from "./schema.ts";

const entry = (id: string, name: string, members: BoxEntry["members"]): BoxEntry => ({ id, name, kind: "attached", members, displayFloor: 1, workDir: "/work", createdAt: "2026-12-01T00:00:00.000Z" });
const ENTRIES = [entry("shared", "Team sandbox", "everyone"), entry("ann-1", "ann-1", ["ann"]), entry("ann-2", "box-7", ["ann"]), entry("dee-1", "Dee's", ["dee"])];
const personal = (id: string, owner: string, name: string, more: Record<string, unknown> = {}) =>
  ({ id, owner, ownerName: owner, name, createdAt: "2026-12-01T00:00:00.000Z", retained: false, pendingRemoval: false, status: "ready", dataRetained: false, ...more }) as never;
/** Ann's own computer, and Bob's, handed to her when he left: his sign-ins in it cleared. Dee's own. */
const RECORDS = [
  personal("ann-1", "ann", "Ann's computer"),
  personal("ann-2", "ann", "Bob's old computer", { handedFrom: { owner: "bob", name: "Bob", at: "2026-12-04T10:00:00.123Z", clear: ["browser"] } }),
  personal("dee-1", "dee", "Dee's computer"),
];
const sources = (mode: "single-machine" | "organisation", connected = ["shared", "ann-1", "ann-2", "dee-1"]): BoxSources => ({
  mode: () => mode, installationBox: () => "shared", entries: () => ENTRIES, connected: () => new Set(connected),
  personal: owner => RECORDS.filter(record => (record as { owner: string }).owner === owner),
});

const agent = (id: string, boxId: string): AgentFact => ({ id, name: id, description: "", boxId, boxName: boxId, teams: [], hidden: false, working: false });
const AGENTS = [agent("a-shared", "shared"), agent("a-own", "ann-1"), agent("a-bob", "ann-2"), agent("a-dee", "dee-1")];

async function api(t: TestContext, mode: "single-machine" | "organisation") {
  const credential = (id: string, principalId: string, kind: ClientCredential["kind"], scopes: ClientCredential["scopes"]): ClientCredential =>
    ({ id, kind, principalId, label: "t", scopes, createdAt: "2026-12-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z", ...(kind === "service" ? { view: { allAgents: false, agentIds: ["a-own"], allWork: false, workIds: [], conversationText: false } } : {}) });
  const tokens: Record<string, ClientCredential> = {
    ann: credential("tok_ann", "ann", "personal", ["agents:read", "work:decide"]), dee: credential("tok_dee", "dee", "personal", ["agents:read", "work:decide"]),
    annRead: credential("tok_ann_read", "ann", "personal", ["agents:read"]), service: credential("tok_svc", "ann", "service", ["agents:read"]),
  };
  const members = new Map(ENTRIES.map(row => [row.id, row.members]));
  const approval = (id: string, agentId: string) => ({ id, agentId, agentName: agentId, description: `ask ${id}`, fingerprint: id, requestedAt: "2026-12-05T00:00:00.000Z" });
  // What waits on Ann: two asks in Bob's old computer, one in her own, one in the team's box; and one only to read, which /inbox does not list.
  const approvals = [approval("p1", "a-bob"), approval("p2", "a-bob"), approval("p3", "a-own"), approval("p4", "a-shared")];
  const decisions = {
    inbox: async (person: { id: string }) => person.id !== "ann" ? { items: [], approvals: [], drafts: [], tasks: [], secrets: [] } : {
      items: [...approvals.map(row => ({ kind: "approval", ref: row.id, title: row.description, detail: "", agentId: row.agentId })), { kind: "nudged", ref: "n1", title: "A nudge", detail: "", decision: false }],
      approvals, drafts: [], tasks: [], secrets: [],
    },
  } as unknown as DecisionAccess;
  const frame = clientApi({
    world: {
      reachOf: person => ({ box: id => { const set = members.get(id); return set === "everyone" || (set?.includes(person.id) ?? false); }, agent: id => AGENTS.some(row => row.id === id && (members.get(row.boxId) === "everyone" || (members.get(row.boxId) as string[]).includes(person.id))), task: () => true }),
      agents: () => AGENTS, heldBoxes: person => heldBoxes(sources(mode, ["shared", "ann-2", "dee-1"]), person.id), tasks: () => [], attention: () => ({ mine: [], theirs: [] }), actor: () => undefined,
      changes: { latest: 0, floor: 0, after: () => ({ reset: false, lines: [] }), onAppend: () => () => {}, onClose: () => () => {} }, noteAgents: () => {},
    },
    tokens: { clientFor: presented => (presented !== undefined && tokens[presented] !== undefined ? { credential: tokens[presented]! } : { refused: "invalid" }), touch: () => "2026-12-05T00:00:00.000Z" },
    person: id => (id === "ann" ? { id, name: "Ann", role: "admin" } : id === "dee" ? { id, name: "Dee", role: "driver" } : undefined),
    installationMode: () => mode, version: "0.0.0", homeAgentOf: () => undefined,
    signIns: { blocked: () => undefined, failed: () => {}, succeeded: () => {} }, address: () => "127.0.0.1", devices: {} as never, chat: {} as never, files: {} as never, desktops: {} as never, push: {} as never, decisions,
    idempotency: new IdempotencyStore({ ttlMs: 60_000 }), secretIdempotency: new IdempotencyStore({ ttlMs: 30_000 }), log: () => {},
  });
  const server = createServer((req, res) => { void frame.handle(req, res, new URL(req.url ?? "/", "http://localhost")); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
  return async <T>(path: string, token: string): Promise<T> => {
    const answer = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } });
    const body = await answer.json() as T;
    assert.equal(answer.status, 200, `${path}: ${JSON.stringify(body)}`);
    return body;
  };
}

type Box = { id: string; name: string; state: string; handedFrom?: { name: string; at: string; signIns: string }; needsYou?: number };

test("a person holding two boxes, one handed over, sees both with what waits on them in each as /inbox lists it; another member sees neither", async t => {
  const get = await api(t, "organisation");
  const boxes = await get<{ items: Box[] }>("/boxes", "ann");
  assert.deepEqual(problemsOf(boxes, SCHEMAS.BoxList as Schema), [], "the documented shape");
  assert.deepEqual(boxes.items.map(box => [box.id, box.name, box.state]), [["ann-1", "Ann's computer", "unreachable"], ["ann-2", "Bob's old computer", "ready"]],
    "her two, by the names the page shows, the one this server cannot reach said so; not the team's box she may also enter");
  assert.deepEqual(boxes.items[1]!.handedFrom, { name: "Bob", at: "2026-12-04T10:00:00Z", signIns: "cleared" }, "from whom, when, and that his sign-ins were cleared");
  assert.equal(boxes.items[0]!.handedFrom, undefined);

  // The counts are /inbox's own items, grouped by the box of each item's agent.
  const inbox = await get<{ items: { agentId?: string }[] }>("/inbox", "ann");
  const boxOf = new Map(AGENTS.map(row => [row.id, row.boxId]));
  const grouped = new Map<string, number>();
  for (const item of inbox.items) { const id = boxOf.get(item.agentId ?? ""); if (id !== undefined) grouped.set(id, (grouped.get(id) ?? 0) + 1); }
  assert.deepEqual(boxes.items.map(box => [box.id, box.needsYou]), [["ann-1", grouped.get("ann-1")], ["ann-2", grouped.get("ann-2")]]);
  assert.deepEqual(boxes.items.map(box => box.needsYou), [1, 2], "what is only to read is not counted, nor what waits in a box she does not hold");

  // Dee holds her own and sees nothing of Ann's; a credential that may not read the inbox gets no count; a service token only where its view's agents are.
  assert.deepEqual((await get<{ items: Box[] }>("/boxes", "dee")).items.map(box => [box.id, box.needsYou]), [["dee-1", 0]]);
  assert.deepEqual((await get<{ items: Box[] }>("/boxes", "annRead")).items.map(box => [box.id, box.needsYou]), [["ann-1", undefined], ["ann-2", undefined]]);
  assert.deepEqual((await get<{ items: Box[] }>("/boxes", "service")).items.map(box => box.id), ["ann-1"]);
});

test("a personal installation answers its one box in the same shape", async t => {
  const get = await api(t, "single-machine");
  const boxes = await get<{ items: Box[] }>("/boxes", "ann");
  assert.deepEqual(problemsOf(boxes, SCHEMAS.BoxList as Schema), []);
  assert.deepEqual(boxes.items.map(box => [box.id, box.name, box.state, box.needsYou]), [["shared", "Team sandbox", "ready", 1]]);
  // Its own record of personal computers is not read there: one box, whatever a stale members list says.
  assert.deepEqual(heldBoxes(sources("single-machine", []), "dee").map(box => [box.id, box.state]), [["shared", "unreachable"]]);
});
