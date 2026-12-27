/**
 * What the real-server tests (conversations.test.ts, contract.test.ts) cannot make happen from outside (INV-2214): a sandbox
 * that is not running when a file is uploaded, a chain the bus paused (it lives in the bus's memory), and the change records
 * and live events made from the page's events, event by event.
 */

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { IdempotencyStore } from "../idempotency.ts";
import type { ClientCredential } from "../mcp-tokens.ts";
import type { DisplayEntry } from "../transcript.ts";
import { ChangeLedger } from "./change-ledger.ts";
import { chatAccess } from "./chat-access.ts";
import { type ChatAccess, type LiveEvent, conversationIdOf } from "./conversations.ts";
import { observeExecution } from "../../host/execution-observer.ts";
import { clientApi } from "./frame.ts";
import type { DecisionAccess } from "./inbox.ts";

const credential: ClientCredential = { id: "tok_dee", kind: "personal", principalId: "dee", label: "t", scopes: ["chat:read", "chat:write", "work:decide"], createdAt: "2026-11-28T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z" };

async function api(t: TestContext, chat: Partial<ChatAccess>, decisions: Partial<DecisionAccess> = {}, hidden = false) {
  const frame = clientApi({
    world: {
      // Dee reaches a2 and not a1.
      reachOf: () => ({ box: () => true, agent: id => id !== "a1", task: () => true }),
      agents: () => [{ id: "a2", name: "Writer", description: "", boxId: "b", boxName: "Box", teams: [], hidden, working: false }], tasks: () => [], attention: () => ({ mine: [], theirs: [] }), actor: () => undefined,
      changes: { latest: 0, floor: 0, after: () => ({ reset: false, lines: [] }), onAppend: () => () => {}, onClose: () => () => {} }, noteAgents: () => {},
    },
    tokens: { clientFor: presented => (presented === "lbxp_dee" ? { credential } : { refused: "invalid" }), touch: () => "2026-11-28T00:00:00.000Z" },
    person: id => (id === "dee" ? { id, name: "Dee", role: "driver" } : undefined),
    installationMode: () => "organisation", version: "0.0.0", homeAgentOf: () => undefined,
    signIns: { blocked: () => undefined, failed: () => {}, succeeded: () => {} }, address: () => "127.0.0.1", devices: {} as never,
    chat: { conversations: () => [{ id: "main" }], kindOf: () => "main", activeTurnId: () => null, ...chat } as ChatAccess, decisions: decisions as DecisionAccess, files: {} as never, desktops: {} as never, push: {} as never,
    idempotency: new IdempotencyStore({ ttlMs: 60_000 }), secretIdempotency: new IdempotencyStore({ ttlMs: 30_000 }), log: () => {},
  });
  const server = createServer((req, res) => { void frame.handle(req, res, new URL(req.url ?? "/", "http://localhost")); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
  return (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, { ...init, headers: { authorization: "Bearer lbxp_dee", ...init.headers } });
}

test("an upload to a conversation whose sandbox is not running is refused with box-not-running, and nothing is named", async t => {
  const call = await api(t, { store: async () => "no-box", uploads: { put: () => { throw new Error("nothing to name"); }, get: () => undefined } });
  const answer = await call(`/uploads?conversationId=${encodeURIComponent(conversationIdOf("a2", "main"))}&name=notes.txt`, { method: "POST", headers: { "content-type": "text/plain" }, body: "hello" });
  assert.deepEqual([answer.status, ((await answer.json()) as { code: string }).code], [503, "box-not-running"]);
});

test("a paused chain is answered by a message, to whichever of its two agents the person reaches", async t => {
  const said: unknown[] = [];
  const call = await api(t, {}, {
    inbox: async () => ({
      items: [{ kind: "paused", ref: "a1", title: "A ↔ Writer: paused after 9 turns with no person", detail: "message either of them to decide", with: "A" }],
      approvals: [], drafts: [], tasks: [], secrets: [], paused: [{ fromId: "a1", toId: "a2" }],
    }),
    say: async (person, agentId, conversation, text) => { said.push([person.id, agentId, conversation, text]); },
  });
  // Stopped is the safe state, so it is only to read (docs/121 §8a row 13): not under what needs the person, listed with what is to read.
  assert.deepEqual(((await (await call("/inbox")).json()) as { items: unknown[] }).items, []);
  const listed = await (await call("/inbox?include=information")).json() as { items: { id: string; actions: string[]; agentId?: string; conversationId?: string; decision: boolean }[] };
  assert.deepEqual(listed.items.map(item => [item.id, item.actions, item.agentId, item.conversationId, item.decision]), [["paused:a1", ["answer"], "a2", conversationIdOf("a2", "main"), false]]);
  const answered = await call("/inbox/paused%3Aa1/answer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "answer", text: "Stop arguing; Writer decides." }) });
  assert.equal(answered.status, 200, await answered.text());
  assert.deepEqual(said, [["dee", "a2", "main", "Stop arguing; Writer decides."]]);
});

test("the page's events become a conversation's live stream and its change records: named once, then a record per new message, never the words", t => {
  const entries: DisplayEntry[] = [{ kind: "text", role: "user", text: "Old words." }];
  const ledger = new ChangeLedger(undefined);
  let runtimeActive = false;
  let ownerTurn: { turnId: string; state: "running" } | null = null;
  const chat = chatAccess({
    send: async () => ({ failed: "unused" }), stop: () => {}, sendNow: () => false, active: () => runtimeActive,
    currentTurn: (_agentId, conversation) => conversation === "main" ? ownerTurn : null,
    unread: () => [], display: () => entries, chatKeyFor: () => undefined,
    boxOf: () => { throw new Error("unused"); }, receiveFiles: async () => undefined, record: () => {},
  }, { contextMode: () => "normal", contextVersion: () => 0,
    listConversations: () => [{ id: "main" }], conversationFirstLine: () => undefined, contextStore: () => ({ current: () => ({ epoch: 0 }) }) as never, transcriptPathFor: () => "/nonexistent" }, ledger, () => {});
  t.after(chat.close);
  const heard: LiveEvent[] = [];
  const unwatch = chat.access.watch("a2", "main", event => heard.push(event));
  // A message taken: the conversation is named at once, as it was before the message's own entries.
  chat.live({ type: "prompt", agentId: "a2", messageId: "m-1", conversation: "main" });
  runtimeActive = true;
  const firstTurnId = "turn-main-first";
  ownerTurn = { turnId: firstTurnId, state: "running" };
  chat.live({ type: "turn_started", agentId: "a2", conversation: "main", turnId: firstTurnId });
  assert.equal(chat.access.activeTurnId("a2", "main"), firstTurnId);
  const execution = { turnId: "execution-observer-turn", executionId: "execution-1", attempt: 1, workId: "work-1", agentId: "a2", boxId: "b", conversation: "main", contextEpoch: 0 };
  const observedText = observeExecution({ type: "text", agentId: "a2", agentName: "Writer", delta: "Do" }, execution);
  assert.equal(observedText.turnId, execution.turnId);
  chat.live(observedText);
  chat.live(observeExecution({ type: "tool_start", agentId: "a2", agentName: "Writer", tool: "bash", input: { command: "ls -la /secret" }, toolUseId: "tu-1" }, execution));
  assert.equal(chat.access.activeTurnId("a2", "main"), firstTurnId, "intermediate stream and durable activity keeps the same turn id");
  chat.live({ type: "turn_failed", agentId: "a2" });
  assert.equal(chat.access.activeTurnId("a2", "main"), firstTurnId, "a desktop tool error without owner identity is not a terminal turn event");
  assert.equal(heard.some(event => event.kind === "turn" && event.state === "failed"), false);
  entries.push({ kind: "text", role: "user", text: "New words." }, { kind: "text", role: "assistant", text: "Done." });
  runtimeActive = false;
  ownerTurn = null;
  chat.live({ type: "turn_finished", agentId: "a2", conversation: "main", turnId: firstTurnId });
  chat.access.note();
  const id = conversationIdOf("a2", "main");
  const lines = ledger.after(0);
  assert.ok(!lines.reset);
  assert.deepEqual(lines.lines.map(line => [line.type, line.op, line.assigneeId, line.conversationId ?? "-"]), [
    ["conversation", "upsert", "a2", "-"], ["message", "upsert", "a2", id], ["message", "upsert", "a2", id], ["conversation", "upsert", "a2", "-"],
  ], "named, then the two new messages, then the conversation again");
  assert.ok(!JSON.stringify(lines.lines).includes("words"), "never the words");
  assert.deepEqual(heard.map(event => event.kind === "step" ? [event.kind, event.state, event.tool] : event.kind === "turn" ? [event.kind, event.state] : [event.kind]), [
    ["sent"], ["turn", "started"], ["text"], ["step", "started", "bash"], ["turn", "ended"],
  ], "an unowned desktop error does not end the stream, and the owner terminal event does");
  assert.equal(heard.find((event): event is Extract<LiveEvent, { kind: "text" }> => event.kind === "text")?.turnId, firstTurnId);
  assert.equal(heard.find((event): event is Extract<LiveEvent, { kind: "step" }> => event.kind === "step")?.turnId, firstTurnId);
  assert.equal(chat.access.activeTurnId("a2", "main"), null, "the authoritative runtime says the old turn is no longer active");
  chat.access.note();
  assert.equal(ledger.latest, 4, "nothing new: nothing written");
  runtimeActive = true;
  ownerTurn = { turnId: "turn-main-second", state: "running" };
  chat.live({ type: "turn_started", agentId: "a2", conversation: "main", turnId: ownerTurn.turnId });
  assert.notEqual(chat.access.activeTurnId("a2", "main"), firstTurnId, "a new owner turn gets a new identity");
  unwatch();
});

test("an already active runtime turn seeds a stable stream identity", t => {
  const ledger = new ChangeLedger(undefined);
  const activeTurn = { turnId: "turn-peer-existing", state: "running" as const };
  const chat = chatAccess({
    send: async () => ({ failed: "unused" }), stop: () => {}, sendNow: () => false, active: (_agentId, conversation) => conversation === "main",
    currentTurn: (_agentId, conversation) => conversation === "peer-thread" ? activeTurn : null,
    unread: () => [], display: () => [], chatKeyFor: () => undefined,
    boxOf: () => { throw new Error("unused"); }, receiveFiles: async () => undefined, record: () => {},
  }, { contextMode: () => "normal", contextVersion: () => 0,
    listConversations: () => [{ id: "main" }], conversationFirstLine: () => undefined, contextStore: () => ({ current: () => ({ epoch: 0 }) }) as never, transcriptPathFor: () => "/nonexistent" }, ledger, () => {});
  t.after(chat.close);
  const first = chat.access.activeTurnId("a2", "peer-thread");
  assert.equal(first, activeTurn.turnId, "the owner answers even though its start event predates this subscriber");
  assert.equal(chat.access.activeTurnId("a2", "main"), null, "a busy main worker does not imply an active main-conversation turn");
  assert.equal(chat.access.activeTurnId("a2", "peer-thread"), first);
  const heard: LiveEvent[] = [];
  const unwatch = chat.access.watch("a2", "peer-thread", event => heard.push(event));
  chat.live({ type: "text", agentId: "a2", conversation: "peer-thread", delta: "continuing" });
  assert.equal(heard[0]?.kind === "text" ? heard[0].turnId : undefined, first);
  unwatch();
});

test("a failure or interruption ends only its owner conversation turn identity", t => {
  const ledger = new ChangeLedger(undefined);
  const activeTurns = new Map([
    ["main", { turnId: "turn-main", state: "running" as const }],
    ["peer-thread", { turnId: "turn-peer", state: "running" as const }],
  ]);
  const chat = chatAccess({
    send: async () => ({ failed: "unused" }), stop: () => {}, sendNow: () => false, active: () => true,
    currentTurn: (_agentId, conversation) => activeTurns.get(conversation) ?? null,
    unread: () => [], display: () => [], chatKeyFor: () => undefined,
    boxOf: () => { throw new Error("unused"); }, receiveFiles: async () => undefined, record: () => {},
  }, { contextMode: () => "normal", contextVersion: () => 0,
    listConversations: () => [{ id: "main" }], conversationFirstLine: () => undefined, contextStore: () => ({ current: () => ({ epoch: 0 }) }) as never, transcriptPathFor: () => "/nonexistent" }, ledger, () => {});
  t.after(chat.close);
  chat.live({ type: "turn_started", agentId: "a2", conversation: "main", turnId: "turn-main" });
  chat.live({ type: "turn_started", agentId: "a2", conversation: "peer-thread", turnId: "turn-peer" });
  const mainTurnId = chat.access.activeTurnId("a2", "main");
  const peerTurnId = chat.access.activeTurnId("a2", "peer-thread");
  assert.ok(mainTurnId && peerTurnId);
  const mainEvents: LiveEvent[] = [], peerEvents: LiveEvent[] = [];
  const unwatchMain = chat.access.watch("a2", "main", event => mainEvents.push(event));
  const unwatchPeer = chat.access.watch("a2", "peer-thread", event => peerEvents.push(event));

  activeTurns.delete("main");
  chat.live({ type: "turn_finished", agentId: "a2", conversation: "main", turnId: mainTurnId, outcome: "failed" });
  assert.deepEqual(mainEvents, [{ kind: "turn", state: "failed", turnId: mainTurnId }], "the failed finish is the public terminal outcome");
  chat.live({ type: "turn_failed", agentId: "a2", conversation: "main", turnId: mainTurnId });
  assert.equal(chat.access.activeTurnId("a2", "main"), null);
  assert.equal(chat.access.activeTurnId("a2", "peer-thread"), peerTurnId);
  assert.deepEqual(mainEvents, [{ kind: "turn", state: "failed", turnId: mainTurnId }], "the queued diagnostic does not emit a second terminal");

  activeTurns.delete("peer-thread");
  chat.live({ type: "turn_interrupted", agentId: "a2", conversation: "peer-thread", turnId: peerTurnId });

  assert.equal(chat.access.activeTurnId("a2", "main"), null);
  assert.equal(chat.access.activeTurnId("a2", "peer-thread"), null);
  assert.deepEqual(mainEvents, [{ kind: "turn", state: "failed", turnId: mainTurnId }]);
  assert.deepEqual(peerEvents, [{ kind: "turn", state: "stopped", turnId: peerTurnId }]);
  unwatchMain();
  unwatchPeer();
});

test("a readable hidden conversation stream snapshots before buffered events", async t => {
  const call = await api(t, {
    activeTurnId: () => "turn-current",
    watch: (_agentId, _conversation, listener) => {
      listener({ kind: "text", delta: "stale", turnId: "turn-old" });
      return () => {};
    },
  }, {}, true);
  const response = await call(`/conversations/${encodeURIComponent(conversationIdOf("a2", "main"))}/stream`);
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  let seen = "";
  while (!seen.includes("event: text\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += Buffer.from(value).toString("utf8");
  }
  const snapshotAt = seen.indexOf("event: turn_snapshot\n");
  const bufferedAt = seen.indexOf("event: text\n");
  assert.ok(snapshotAt >= 0 && bufferedAt > snapshotAt, seen);
  assert.match(seen, /"turnSnapshot":\{"activeTurnId":"turn-current"\}/);
  assert.match(seen, /"delta":"stale","turnId":"turn-old"/);
  await reader.cancel();
});
