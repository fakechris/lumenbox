/**
 * Conversations through `/api/v1` on a real server (INV-2214): what a person reads is what the page draws, never a tool's
 * input; a message reaches the agent once however often it is sent; a file goes into the conversation's inbox in the
 * agent's sandbox (a fake box daemon here) and is named to the agent; the live stream says a message was taken and ends
 * when the device does; and what changed is in `/changes` for those who may read it.
 *
 * Most tests pause the agents (work control), so a message is admitted and queued and no model is called. One runs turns for
 * real against a model on this machine's loopback that answers from a script (`model`): how many turns a repeated message makes
 * is then counted where it is made, and a card's press reaches live work.
 */

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { problemsOf } from "./routes.ts";
import { OPERATIONS, SCHEMAS, SCOPE_NAMES, type Operation, type Schema } from "./schema.ts";
import { conversationIdOf, conversationOfId } from "./conversations.ts";
import { fakeBox, scriptedModel } from "./testing/fakes.ts";
import { capture } from "./testing/contract-world.test.ts";

import { tempDir, useTempDirCleanup } from "../../testing/temp-dir.ts";

useTempDirCleanup();

const KEYS = ["AGENTBOX_HOME", "AGENTBOX_PUBLIC_URL", "ANTHROPIC_API_KEY", "AGENTBOX_BASE_URL", "AGENTBOX_API_KEY", "AGENTBOX_PROVIDER", "AGENTBOX_EXPOSURE", "AGENTBOX_TRUSTED_PROXIES", "AGENTBOX_UI_TOKEN", "AGENTBOX_NO_TOKEN"] as const;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

async function server(t: TestContext, options: { model?: string } = {}) {
  const { Principals } = await import("../../host/principals.ts");
  const { AgentRegistry } = await import("../../agents/registry.ts");
  const { AttachedBoxProvisioner } = await import("../../box/provisioner.ts");
  const { startWebServer } = await import("../server.ts");
  const home = tempDir("client-api-chat-");
  const previous = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  // A model credential that is never used (the agents are paused): ready as far as a send is concerned. Or the scripted model.
  Object.assign(process.env, { AGENTBOX_HOME: home, AGENTBOX_PUBLIC_URL: "https://box.example.test", ANTHROPIC_API_KEY: "fixture-not-real" },
    options.model !== undefined ? { AGENTBOX_PROVIDER: "custom", AGENTBOX_BASE_URL: options.model, AGENTBOX_API_KEY: "fixture-not-real" } : {});
  mkdirSync(join(home, "agents"), { recursive: true });
  new Principals().save([
    { id: "dee", name: "Dee", role: "driver", identities: ["ding:dee-staff"] },
    { id: "vic", name: "Vic", role: "viewer", identities: [] },
    { id: "ann", name: "Ann", role: "admin", identities: ["ding:ann-staff"] },
    { id: "pat", name: "Pat", role: "driver", identities: [] },
  ]);
  const registry = new AgentRegistry(join(home, "agents"));
  registry.attachBox({ id: "pat-box", name: "Pat's sandbox", kind: "attached", members: ["pat"], displayFloor: 1, workDir: "/work", createdAt: new Date().toISOString() });
  const writer = registry.create({ name: "Writer" });
  const patBot = registry.create({ name: "PatBot", boxId: "pat-box" });
  // An agent whose model has no credential here: a message to it is refused before it is taken.
  const unset = registry.create({ name: "Unset", provider: "deepseek" });
  // What the page would draw: a person's request, a step, a card, a question, and the answer. The step's command carries a secret.
  const at = "2026-11-28T10:00:00.000Z";
  registry.appendTranscript(writer.id, { role: "user", text: "Make the cover.", fromPerson: true, at });
  registry.appendTranscript(writer.id, { role: "assistant", kind: "blocks", at, turnId: "turn-1", blocks: [
    { type: "text", text: "On it." },
    { type: "tool_use", id: "tu-1", name: "bash", input: { command: "curl -H 'Authorization: sk-live-SECRET' https://example.test" } },
    { type: "tool_use", id: "tu-2", name: "ShowUI", input: { surface: "cover", title: "Pick a cover", components: [{ id: "root", component: "Text", text: "Red or blue?" }] } },
    { type: "tool_use", id: "tu-3", name: "AskUser", input: { question: "Which cover?", options: ["red", "blue"] } },
  ] });
  registry.appendTranscript(writer.id, { role: "user", kind: "results", at, blocks: [{ type: "tool_result", tool_use_id: "tu-1", content: "ok" }, { type: "tool_result", tool_use_id: "tu-2", content: "shown" }, { type: "tool_result", tool_use_id: "tu-3", content: "asked" }] });
  registry.appendTranscript(writer.id, { role: "assistant", text: "The blue cover is ready.", at });
  // The sandbox: a box daemon that keeps what is uploaded to it.
  const { uploads, parts, port } = await fakeBox(t);
  let base = "", stop: () => void = () => {};
  const operator = { authorization: "Bearer t0k", "content-type": "application/json" };
  t.after(async () => {
    if (base !== "") await cancelAll();
    stop();
    for (const key of KEYS) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    rmSync(home, { recursive: true, force: true });
  });
  const start = () => startWebServer({ port: 0, host: "0.0.0.0", token: "t0k", onLog: () => {}, boxProvisioner: new AttachedBoxProvisioner({ baseUrl: `http://127.0.0.1:${port}`, token: "daemon" }), onReady: url => { base = url.replace("0.0.0.0", "127.0.0.1"); } });
  stop = await start();
  const pause = async () => options.model !== undefined || assert.equal((await fetch(`${base}/api/work-control/pause-members`, { method: "POST", headers: operator, body: JSON.stringify({ agents: [writer.id, unset.id] }) })).status, 200);
  await pause();
  const mint = async (body: Record<string, unknown>) => {
    const answer = await fetch(`${base}/api/client-tokens`, { method: "POST", headers: operator, body: JSON.stringify({ expiresInDays: 30, label: "t", ...body }) });
    const json = await answer.json() as { token: string; credential: { id: string } };
    assert.equal(answer.status, 200, JSON.stringify(json));
    return json.token;
  };
  const op = (id: string) => OPERATIONS.find(operation => operation.operationId === id) as Operation;
  let from = 0;
  const call = (operationId: string, init: { token: string; id?: string; messageId?: string; query?: string; body?: unknown; bytes?: Buffer; type?: string; headers?: Record<string, string> }) => {
    const operation = op(operationId);
    from += 1;
    const path = operation.path.replace("{id}", encodeURIComponent(init.id ?? "")).replace("{messageId}", encodeURIComponent(init.messageId ?? ""));
    return fetch(`${base}/api/v1${path}${init.query ?? ""}`, {
      method: operation.method,
      headers: { authorization: `Bearer ${init.token}`, "x-forwarded-for": `198.51.100.${from % 250}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...(init.type !== undefined ? { "content-type": init.type } : {}), ...init.headers },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : init.bytes !== undefined ? { body: new Uint8Array(init.bytes) } : {}),
    });
  };
  /** A 200 answer, checked against its documented resource. */
  const read = async <T>(operationId: string, init: Parameters<typeof call>[1]): Promise<T> => {
    const answer = await call(operationId, init);
    const body = await answer.json() as T;
    assert.equal(answer.status, 200, `${operationId}: ${JSON.stringify(body)}`);
    assert.deepEqual(problemsOf(body, SCHEMAS[op(operationId).response] as Schema), [], `${operationId} answers its documented shape`);
    return body;
  };
  const { makeSession, sessionKey, SESSION_COOKIE } = await import("../session.ts");
  /** A phone paired for Dee: its access token and id. */
  const phone = async () => {
    const shown = await fetch(`${base}/api/devices/pairing`, { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(makeSession("ding:dee-staff", sessionKey("t0k"), 0, Math.floor(Date.now() / 1000)))}`, "content-type": "application/json" }, body: "{}" });
    const { link } = await shown.json() as { link: string };
    const code = new URLSearchParams(new URL(link).hash.slice(1)).get("code")!;
    const paired = await fetch(`${base}/api/v1/auth/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, deviceName: "Dee's phone", platform: "ios" }) });
    const { tokens } = await paired.json() as { tokens: { accessToken: string; deviceId: string } };
    return tokens;
  };
  // What was sent waits in the paused agents' queues, and the bus waits for it to settle even after a stop: cancelled, as the
  // page's work control does, before this server stops.
  async function cancelAll() {
    const { TaskStore } = await import("../../host/tasks.ts");
    for (const task of new TaskStore(join(home, "tasks.jsonl")).list()) {
      const preview = await (await fetch(`${base}/api/work-control/preview?taskId=${task.id}`, { headers: operator })).json() as { token?: string };
      if (preview.token !== undefined) await (await fetch(`${base}/api/work-control/cancel`, { method: "POST", headers: operator, body: JSON.stringify({ taskId: task.id, token: preview.token }) })).body?.cancel();
    }
  }
  const restart = async () => { await cancelAll(); stop(); stop = await start(); await pause(); };
  return { home, base: () => base, writer, patBot, unset, mint, call, read, uploads, parts, phone, restart, operator };
}

type Page<T> = { items: T[]; nextCursor?: string };
type Conversation = { id: string; agentId: string; kind: string; title: string; canWrite: boolean };
type Message = { id: string; kind: string; text?: string; steps?: string[]; card?: { surfaceId: string; a2ui: string }; question?: { question: string; options?: string[] } };

test("a person reads the conversations of agents they may reach, as the page draws them and never a tool's input; a viewer reads and writes nothing; a service token reads only with conversation text", async t => {
  const box = await server(t);
  const dee = await box.mint({ principalId: "dee", scopes: SCOPE_NAMES });
  const main = conversationIdOf(box.writer.id, "main");
  const listed = await box.read<Page<Conversation>>("listConversations", { token: dee });
  assert.ok(listed.items.some(row => row.id === main && row.kind === "main" && row.title === "Writer" && row.canWrite));
  assert.ok(!listed.items.some(row => row.agentId === box.patBot.id), "Pat's own sandbox's agent is not Dee's to read");
  const vic = await box.mint({ principalId: "vic", scopes: SCOPE_NAMES });
  assert.equal((await box.read<Page<Conversation>>("listConversations", { token: vic })).items.find(row => row.id === main)?.canWrite, false, "a viewer reads and cannot write");

  const messages = await box.read<Page<Message>>("listMessages", { token: dee, id: main });
  assert.deepEqual(messages.items.map(message => message.kind), ["person", "agent", "steps", "card", "question", "agent"]);
  assert.equal(messages.items[0]!.text, "Make the cover.");
  assert.deepEqual(messages.items[3]!.card?.surfaceId, "cover");
  assert.deepEqual(JSON.parse(messages.items[3]!.card!.a2ui)[0].createSurface?.surfaceId ?? "cover", "cover");
  assert.deepEqual(messages.items[4]!.question, { question: "Which cover?", options: ["red", "blue"] });
  assert.ok(!JSON.stringify(messages).includes("SECRET") && !JSON.stringify(messages).includes("curl -H"), "a step shows the program, never the command");
  // Older ones by the cursor; what came after one by `after`.
  const newest = await box.read<Page<Message>>("listMessages", { token: dee, id: main, query: "?limit=2" });
  assert.deepEqual(newest.items.map(message => message.id), messages.items.slice(-2).map(message => message.id));
  const older = await box.read<Page<Message>>("listMessages", { token: dee, id: main, query: `?limit=2&cursor=${newest.nextCursor}` });
  assert.deepEqual(older.items.map(message => message.id), messages.items.slice(2, 4).map(message => message.id));
  const later = await box.read<Page<Message>>("listMessages", { token: dee, id: main, query: `?after=${messages.items[3]!.id}` });
  assert.deepEqual(later.items.map(message => message.id), messages.items.slice(4).map(message => message.id));

  assert.equal((await box.call("listMessages", { token: dee, id: conversationIdOf(box.patBot.id, "main") })).status, 404, "out of reach is not found");
  assert.equal((await box.call("sendMessage", { token: vic, id: main, body: { clientMessageId: "vic-0001", text: "hi" } })).status, 403, "a viewer instructs nobody");

  const blind = await box.mint({ kind: "service", principalId: "ann", scopes: ["chat:read"], view: { allAgents: true } });
  assert.deepEqual((await box.read<Page<Conversation>>("listConversations", { token: blind })).items, [], "no conversation text in the view: no conversations");
  assert.equal((await box.call("listMessages", { token: blind, id: main })).status, 404);
  const reader = await box.mint({ kind: "service", principalId: "ann", scopes: ["chat:read"], view: { allAgents: true, conversationText: true } });
  assert.equal((await box.read<Page<Message>>("listMessages", { token: reader, id: main })).items.length, 6);
});

test("each person's unread is the page's own: Agent and Conversation agree with the row, a look on the page or the phone clears it on both, another member's look clears nothing, an internal thread counts nothing (INV-2708)", async t => {
  const box = await server(t);
  const { AgentRegistry } = await import("../../agents/registry.ts");
  new AgentRegistry(join(box.home, "agents")).appendTranscript(box.writer.id, { role: "assistant", text: "A second topic.", at: "2026-11-28T11:00:00.000Z" }, "topic-1");
  // What arrived, in the ledger the page's rows read: two in main, one in topic-1, one in a thread between agents nobody opens.
  const said = (conversation: string, at: string) => JSON.stringify({ kind: "activity", agentId: box.writer.id, conversation, at, unread: true });
  writeFileSync(join(box.home, "conversation-state.jsonl"), `${[said("main", "2026-11-28T10:00:00.000Z"), said("main", "2026-11-28T10:01:00.000Z"), said("topic-1", "2026-11-28T11:00:00.000Z"), said("peer-0123456789abcdef0123456789abcdef", "2026-11-28T11:00:00.000Z")].join("\n")}\n`);
  await box.restart();
  const main = conversationIdOf(box.writer.id, "main"), topic = conversationIdOf(box.writer.id, "topic-1");
  const { makeSession, sessionKey, SESSION_COOKIE } = await import("../session.ts");
  // The page as the operator (the installation's token), or as a person signed in on it.
  const page = (identity?: string): Record<string, string> => (identity === undefined ? box.operator
    : { "content-type": "application/json", cookie: `${SESSION_COOKIE}=${encodeURIComponent(makeSession(identity, sessionKey("t0k"), 0, Math.floor(Date.now() / 1000)))}` });
  type Row = { unreadCount: number; unreadIn?: { conversation: string; count: number }[] };
  const row = async (identity?: string): Promise<Row> => ((await (await fetch(`${box.base()}/api/state`, { headers: page(identity) })).json()) as { agents: { id: string; facts: Row }[] }).agents.find(agent => agent.id === box.writer.id)!.facts;
  const look = async (conversation: string, identity?: string) => assert.equal((await fetch(`${box.base()}/api/agents/viewed`, { method: "POST", headers: page(identity), body: JSON.stringify({ id: box.writer.id, conversation }) })).status, 200);
  type Agent = { unreadCount?: number; unreadIn?: { conversationId: string; count: number }[] };
  type Reading = Conversation & { hasUnread?: boolean; unreadCount?: number; lastActivityAt?: string; latest?: { messageId: string; kind: string; from?: string; at?: string; summary?: string } };
  const phone = (await box.phone()).accessToken, ann = await box.mint({ principalId: "ann", scopes: SCOPE_NAMES });
  /** What the phone says of the Writer, and whether it agrees with the page's row for the same person. */
  const agrees = async (token: string, identity?: string) => {
    const agent = await box.read<Agent>("getAgent", { token, id: box.writer.id }), facts = await row(identity);
    assert.deepEqual([agent.unreadCount, agent.unreadIn], [facts.unreadCount, facts.unreadIn?.map(entry => ({ conversationId: conversationIdOf(box.writer.id, entry.conversation), count: entry.count }))], "Agent is the page's row");
    const listed = (await box.read<Page<Reading>>("listConversations", { token, query: `?agentId=${box.writer.id}` })).items;
    for (const entry of listed) assert.equal(entry.unreadCount, agent.unreadIn?.find(where => where.conversationId === entry.id)?.count ?? 0, `${entry.id} agrees with unreadIn`);
    return { count: agent.unreadCount, main: listed.find(entry => entry.id === main)!, topic: listed.find(entry => entry.id === topic)! };
  };
  const first = await agrees(phone, "ding:dee-staff");
  assert.equal(first.count, 3, "the thread between agents is not counted");
  assert.deepEqual([first.main.hasUnread, first.main.unreadCount, first.main.lastActivityAt], [true, 2, "2026-11-28T10:01:00Z"]);
  const last = (await box.read<Page<Message>>("listMessages", { token: phone, id: main })).items.at(-1)!;
  assert.deepEqual(first.main.latest, { messageId: last.id, kind: "agent", at: "2026-11-28T10:00:00Z", summary: "回复了" }, "the agent said the latest, and the line says so without its words, in the request's language");

  // Ann reads main on her phone: Dee's count stands, and the operator's page — Ann is the one Admin — reads it read too.
  assert.equal((await box.read<Reading>("markConversationRead", { token: ann, id: main })).unreadCount, 0);
  assert.equal((await agrees(phone, "ding:dee-staff")).main.unreadCount, 2, "another member's look clears nothing of Dee's");
  assert.equal((await row()).unreadIn?.find(entry => entry.conversation === "main"), undefined, "the operator and the one Admin are one reader");
  await agrees(ann);
  // Dee looks at main on the page: her phone reads 0 there. She marks topic-1 read on the phone: the page reads 0 for her.
  await look("main", "ding:dee-staff");
  assert.deepEqual([(await agrees(phone, "ding:dee-staff")).main.unreadCount, (await row("ding:dee-staff")).unreadCount], [0, 1]);
  await box.read<Reading>("markConversationRead", { token: phone, id: topic });
  assert.equal((await row("ding:dee-staff")).unreadCount, 0, "the phone's look is the page's");
  assert.equal((await agrees(ann)).count, 1, "and Dee's looks clear nothing of Ann's");

  // Out of reach is not found; a service token is nobody's reader — it reads who said the latest and marks nothing.
  assert.equal((await box.call("markConversationRead", { token: phone, id: conversationIdOf(box.patBot.id, "main") })).status, 404);
  const reader = await box.mint({ kind: "service", principalId: "ann", scopes: ["agents:read", "chat:read"], view: { allAgents: true, conversationText: true } });
  assert.equal((await box.call("markConversationRead", { token: reader, id: main })).status, 404);
  const seen = (await box.read<Page<Reading>>("listConversations", { token: reader, headers: { "accept-language": "en" } })).items.find(entry => entry.id === main)!;
  assert.deepEqual([seen.unreadCount, seen.hasUnread, seen.latest?.summary], [undefined, undefined, "Replied"]);
  assert.equal((await box.read<Agent>("getAgent", { token: reader, id: box.writer.id })).unreadCount, undefined);
});

test("a message sent again — the same Idempotency-Key, the same clientMessageId with another key, after a restart — reaches the agent once, through the page's path", async t => {
  const box = await server(t);
  const dee = await box.mint({ principalId: "dee", scopes: SCOPE_NAMES });
  const main = conversationIdOf(box.writer.id, "main");
  const body = { clientMessageId: "0b6f3c1e-9d2a-4f61-8a55-2f7f4c1e9a01", text: "Make it blue, please." };
  const first = await box.read<{ messageId: string; clientMessageId: string }>("sendMessage", { token: dee, id: main, body, headers: { "idempotency-key": "send-key-0001" } });
  const again = await box.call("sendMessage", { token: dee, id: main, body, headers: { "idempotency-key": "send-key-0001" } });
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.deepEqual(await again.json(), first);
  assert.deepEqual(await box.read("sendMessage", { token: dee, id: main, body, headers: { "idempotency-key": "send-key-0002" } }), first, "the clientMessageId names the message");
  assert.deepEqual(await box.read("sendMessage", { token: dee, id: main, body }), first, "with no key at all");
  await box.restart();
  assert.deepEqual(await box.read("sendMessage", { token: dee, id: main, body }), first, "across a restart");
  const changed = await box.call("sendMessage", { token: dee, id: main, body: { ...body, text: "Make it red." } });
  assert.equal(changed.status, 409, "one clientMessageId, other words: a conflict, not a second message");
  // One request on the board for it, and one message in the agent's queue: one turn.
  const { TaskStore } = await import("../../host/tasks.ts");
  const tasks = new TaskStore(join(box.home, "tasks.jsonl")).list();
  assert.equal(tasks.filter(task => task.sourceMessageId === first.messageId).length, 1, JSON.stringify(tasks.map(task => [task.id, task.sourceMessageId])));
  const queued = readFileSync(join(box.home, "inbox.jsonl"), "utf8").split("\n").filter(line => line.includes(first.messageId) && line.includes("\"admit\""));
  assert.ok(queued.length <= 1, `admitted once: ${queued.length}`);
  // A model with no credential here is said, before anything is taken.
  const refused = await box.call("sendMessage", { token: dee, id: conversationIdOf(box.unset.id, "main"), body: { clientMessageId: "unset-0001", text: "hello" } });
  assert.equal((await refused.json() as { code: string }).code, "model-not-configured");
  // A card whose work is gone: the press does nothing and makes no work.
  const press = await box.call("sendCardAction", { token: dee, id: main, body: { clientMessageId: "press-0001", surfaceId: "cover", action: "pick", contextJson: "{\"color\":\"blue\"}" } });
  assert.equal((await press.json() as { code: string }).code, "surface-work-unavailable");
  const stop = await box.read<{ stopped: boolean }>("stopTurn", { token: dee, id: main });
  assert.equal(stop.stopped, false, "nothing ran in it");
});

test("a file goes into the conversation's inbox in the agent's sandbox, checked by type and size, and a message names where it is — from a phone and from the page's composer alike (INV-2492)", async t => {
  const box = await server(t);
  const dee = await box.mint({ principalId: "dee", scopes: SCOPE_NAMES });
  const main = conversationIdOf(box.writer.id, "main");
  const query = (name: string) => `?conversationId=${encodeURIComponent(main)}&name=${encodeURIComponent(name)}`;
  const up = await box.read<{ id: string; name: string; kind: string; sizeBytes: number }>("uploadFile", { token: dee, query: query("cover.png"), bytes: PNG, type: "image/png" });
  assert.deepEqual([up.name, up.kind, up.sizeBytes], ["cover.png", "image", PNG.length]);
  const stored = [...box.uploads.keys()].find(path => path.endsWith("/chats/main/inbox/cover.png"));
  assert.ok(stored !== undefined && box.uploads.get(stored)!.equals(PNG), [...box.uploads.keys()].join(", "));
  const second = await box.read<{ name: string }>("uploadFile", { token: dee, query: query("cover.png"), bytes: PNG, type: "image/png" });
  assert.equal(second.name, "cover-2.png", "a second file of one name never overwrites the first");
  assert.equal((await box.call("uploadFile", { token: dee, query: query("x.png"), bytes: Buffer.from("not an image"), type: "image/png" })).status, 415, "an image is what it says");
  assert.equal((await box.call("uploadFile", { token: dee, query: query("x.svg"), bytes: Buffer.from("<svg/>"), type: "image/svg+xml" })).status, 415);
  assert.equal((await box.call("uploadFile", { token: dee, query: query("big.png"), bytes: Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]), type: "image/png" })).status, 413);
  const vic = await box.mint({ principalId: "vic", scopes: SCOPE_NAMES });
  assert.equal((await box.call("uploadFile", { token: vic, query: query("v.txt"), bytes: Buffer.from("hi"), type: "text/plain" })).status, 403);
  assert.equal((await box.call("uploadFile", { token: dee, query: `?conversationId=${encodeURIComponent(conversationIdOf(box.patBot.id, "main"))}&name=a.txt`, bytes: Buffer.from("hi"), type: "text/plain" })).status, 404);

  const sent = await box.read<{ messageId: string }>("sendMessage", { token: dee, id: main, body: { clientMessageId: "with-file-0001", text: "Use this one.", attachmentIds: [up.id] } });
  const board = readFileSync(join(box.home, "tasks.jsonl"), "utf8");
  assert.ok(board.includes(sent.messageId));
  // A phone may send files alone too (INV-2492): `text` may be empty when `attachmentIds` names a file, and only then.
  const second2 = await box.read<{ id: string }>("uploadFile", { token: dee, query: query("only.txt"), bytes: Buffer.from("only"), type: "text/plain" });
  assert.ok((await box.read<{ messageId: string }>("sendMessage", { token: dee, id: main, body: { clientMessageId: "files-only-0001", text: "", attachmentIds: [second2.id] } })).messageId);
  const empty = await box.call("sendMessage", { token: dee, id: main, body: { clientMessageId: "files-only-0002", text: "" } });
  assert.deepEqual([empty.status, (await empty.json() as { code: string }).code], [400, "api-param-invalid"], "no words and no files is no message");
  const unknown = await box.call("sendMessage", { token: dee, id: main, body: { clientMessageId: "with-file-0002", text: "And this.", attachmentIds: ["up_nope"] } });
  assert.equal((await unknown.json() as { code: string }).code, "upload-unknown");
  const ann = await box.mint({ principalId: "ann", scopes: SCOPE_NAMES });
  const theirs = await box.call("sendMessage", { token: ann, id: main, body: { clientMessageId: "with-file-0003", text: "Mine now.", attachmentIds: [up.id] } });
  assert.equal((await theirs.json() as { code: string }).code, "upload-unknown", "an upload is its person's");
  const queuedText = () => readFileSync(join(box.home, "inbox.jsonl"), "utf8");
  assert.ok(queuedText().includes(`[随这条消息收到的文件: ${stored} (image/png, ${PNG.length} bytes)]`), "the agent is told where, what and how big");

  // The page's composer (INV-2492): the same store under the same rules, as the person signed in on the page.
  const { makeSession, sessionKey, SESSION_COOKIE } = await import("../session.ts");
  const cookie = (identity: string) => `${SESSION_COOKIE}=${encodeURIComponent(makeSession(identity, sessionKey("t0k"), 0, Math.floor(Date.now() / 1000)))}`;
  const page = (path: string, init: { as?: string; type?: string; body?: string | Buffer } = {}) => fetch(`${box.base()}${path}`, {
    method: init.body === undefined ? "GET" : "POST", headers: { cookie: cookie(init.as ?? "ding:dee-staff"), ...(init.type !== undefined ? { "content-type": init.type } : {}) },
    ...(init.body !== undefined ? { body: typeof init.body === "string" ? init.body : new Uint8Array(init.body) } : {}),
  });
  const pageUp = (agent: string, name: string, body: string | Buffer, type = "text/plain", as?: string) =>
    page(`/api/upload?agent=${agent}&conversation=main&name=${encodeURIComponent(name)}`, { body, type, ...(as !== undefined ? { as } : {}) });
  const given = await pageUp(box.writer.id, "../.plan\u200B\u202Es.txt", "steps");
  const file = await given.json() as { id: string; name: string; path: string; mimeType: string; sizeBytes: number };
  assert.equal(given.status, 200, JSON.stringify(file));
  const audit = readFileSync(join(box.home, "administration.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const receipt = audit.find(entry => entry.act === "file.upload" && entry.fileId === file.id);
  assert.equal(receipt?.agentId, box.writer.id);
  assert.equal(receipt.by, "dee");
  assert.deepEqual(audit.filter(entry => entry.requestId === receipt.requestId).map(entry => entry.phase), ["requested", "completed"]);
  assert.doesNotMatch(JSON.stringify(receipt), /plans.txt|steps/);
  assert.deepEqual([file.name, file.mimeType, file.sizeBytes], ["_.plans.txt", "text/plain", 5], "no path, no hidden name, no invisible characters; never another folder");
  assert.ok(file.path.endsWith("/chats/main/inbox/_.plans.txt") && box.parts.get(file.path)?.size === 5, file.path);
  assert.equal((await pageUp(box.patBot.id, "a.txt", "hi")).status, 403, "never into another member's sandbox");
  assert.equal([...box.uploads.keys(), ...box.parts.keys()].some(path => path.includes("pat")), false, "nothing landed there");
  // From the page any type is a file; something that claims to be a picture still has to be one.
  assert.deepEqual(await (await pageUp(box.writer.id, "x.svg", "<svg/>", "image/svg+xml")).json().then(up => (up as { kind: string }).kind), "file");
  assert.equal((await pageUp(box.writer.id, "x.png", "not a picture", "image/png")).status, 415, "a picture is what it says");
  const prompt = (body: Record<string, unknown>, as?: string) => page("/api/prompt", { body: JSON.stringify({ agent: box.writer.id, conversation: "main", ...body }), type: "application/json", ...(as !== undefined ? { as } : {}) });
  assert.equal((await prompt({ text: "", attachments: [file.id] }, "ding:ann-staff")).status, 400, "an upload is its person's, on the page too");
  assert.equal((await prompt({ text: "", attachments: Array.from({ length: 11 }, () => file.id) })).status, 400, "at most ten with one message");
  // Files and no words: a message, admitted as any other — the agent is paused, so it waits and is "not read yet" (INV-2386).
  assert.equal((await prompt({ text: "", attachments: [file.id], messageId: "page-file-0001" })).status, 202);
  assert.ok(queuedText().includes(`[随这条消息收到的文件: ${file.path} (text/plain, 5 bytes)]`), "the agent is told the file's path, type and size");
  const thread = await (await page(`/api/transcript?unread=1&agent=${box.writer.id}`)).json() as { text: string; unread?: true; causedBy?: string[]; handed?: unknown[] }[];
  const mine = thread.find(entry => entry.causedBy?.includes("page-file-0001"));
  assert.deepEqual([mine?.unread, mine?.text, mine?.handed], [true, "", [{ path: file.path, name: "_.plans.txt", mimeType: "text/plain", sizeBytes: 5 }]], "the bubble draws the file, not the note");
  // Reply on a card, with a file (INV-2492): the reply carries it, by the path a typed reply takes; another's upload does not go.
  const card = await (await page("/api/tasks", { body: JSON.stringify({ title: "Send the binary", assigneeId: box.writer.id }), type: "application/json" })).json() as { task?: { id: string }; id?: string };
  const cardId = card.task?.id ?? card.id ?? "";
  const binary = await (await pageUp(box.writer.id, "acme", Buffer.from("\x7fELF"), "")).json() as { id: string; path: string };
  const reply = (body: Record<string, unknown>, as?: string) => page("/api/tasks/update", { body: JSON.stringify({ id: cardId, note: "", conversation: "main", ...body }), type: "application/json", ...(as !== undefined ? { as } : {}) });
  assert.equal((await reply({ attachments: [binary.id] }, "ding:ann-staff")).status, 400, "an upload is its person's");
  const answered = await reply({ attachments: [binary.id] });
  assert.equal(answered.status, 200, await answered.text());
  const { TaskStore } = await import("../../host/tasks.ts");
  const noted = new TaskStore(join(box.home, "tasks.jsonl")).get(cardId)?.history.at(-1)?.note ?? "";
  assert.match(noted, new RegExp(`\\[随这条消息收到的文件: ${binary.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(application/octet-stream, 4 bytes\\)\\]`), noted);
});

// INV-2492: the owner wanted to hand an agent a Linux binary (`acme_0.2.0_linux_amd64`, a Go executable, no type, 30–100 MB)
// and the page took 20 MB at most, held whole in memory. Any type, up to 200 MB, streamed through the host's disk.
test("a 150 MB file of no type goes from the page into the sandbox in parts, through the host's disk and never whole in memory; over the cap, cancelled or done, nothing stays on the host", async t => {
  const box = await server(t);
  const { makeSession, sessionKey, SESSION_COOKIE } = await import("../session.ts");
  const cookie = `${SESSION_COOKIE}=${encodeURIComponent(makeSession("ding:dee-staff", sessionKey("t0k"), 0, Math.floor(Date.now() / 1000)))}`;
  const spool = join(box.home, "uploads");
  const { request } = await import("node:http");
  const { createHash } = await import("node:crypto");
  /** A body of `size` bytes made as it is sent (never held): a 1 MB pattern, numbered so the digest catches a lost or doubled part. */
  const send = (size: number, opts: { declare?: number; stopAt?: number } = {}) => new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const url = new URL(`${box.base()}/api/upload?agent=${box.writer.id}&conversation=main&name=acme_0.2.0_linux_amd64`);
    const req = request(url, { method: "POST", headers: { cookie, "content-type": "application/octet-stream", ...(opts.declare !== undefined ? { "content-length": String(opts.declare) } : { "transfer-encoding": "chunked" }) } }, res => {
      let text = ""; res.on("data", chunk => { text += chunk; }); res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : {} }));
    });
    req.on("error", error => (opts.stopAt !== undefined ? resolve({ status: 0, body: {} }) : reject(error)));
    let sent = 0;
    const pump = () => {
      while (sent < size) {
        if (opts.stopAt !== undefined && sent >= opts.stopAt) { req.destroy(); resolve({ status: 0, body: {} }); return; }
        const n = Math.min(1024 * 1024, size - sent), part = Buffer.alloc(n, sent / (1024 * 1024) % 251);
        hash.update(part); sent += n;
        if (!req.write(part)) { req.once("drain", pump); return; }
      }
      req.end();
    };
    const hash = createHash("sha256");
    (send as unknown as { last: typeof hash }).last = hash;
    pump();
  });
  const SIZE = 150 * 1024 * 1024;
  // What is still held while it goes, garbage collected first, against before: the body is 150 MB, the route holds a part at a
  // time. (Sender, server and sandbox share this process, so what one part leaves behind is counted until it is collected.)
  const { setFlagsFromString } = await import("node:v8"), { runInNewContext } = await import("node:vm");
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const held = () => { gc(); const use = process.memoryUsage(); return use.arrayBuffers + use.heapUsed; };
  const before = held();
  let peak = before;
  const sample = setInterval(() => { peak = Math.max(peak, held()); }, 100);
  t.after(() => clearInterval(sample)); // and if the upload throws, the sampling stops with the test
  const up = await send(SIZE, { declare: SIZE });
  clearInterval(sample);
  const digest = (send as unknown as { last: ReturnType<typeof createHash> }).last.digest("hex");
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.deepEqual([up.body.name, up.body.mimeType, up.body.kind, up.body.sizeBytes], ["acme_0.2.0_linux_amd64", "application/octet-stream", "file", SIZE], "any type is a file");
  const landed = box.parts.get(String(up.body.path));
  assert.ok(String(up.body.path).endsWith("/chats/main/inbox/acme_0.2.0_linux_amd64"), String(up.body.path));
  assert.deepEqual([landed?.size, landed?.sha256], [SIZE, digest], "every byte, once, in order");
  assert.ok(landed!.largest <= 8 * 1024 * 1024, `the sandbox was sent parts of at most 8 MB, not ${landed!.largest}`);
  assert.ok(peak - before < 100 * 1024 * 1024, `memory held grew ${Math.round((peak - before) / 1048576)} MB for a 150 MB body: the route held it whole`);
  assert.deepEqual(readdirSync(spool), [], "the host's copy is gone once the file is in the sandbox");
  // Over the cap: refused before a byte is read when the length says so, and cut while streaming when it does not.
  const declared = await send(1024, { declare: 200 * 1024 * 1024 + 1 });
  assert.equal(declared.status, 413);
  // Sent whole, with no length (a browser always sends one for a file): the server cuts it at 200 MB. Which refusal the sender then
  // reads — 413, or its connection closed while it was still writing — is the platform's timing; that it is refused and
  // nothing of it is kept, below, is the rule.
  const undeclared = await send(201 * 1024 * 1024).catch(() => ({ status: 0 }));
  assert.ok([0, 413].includes(undeclared.status), `refused at the cap: ${undeclared.status}`);
  // Cancelled halfway: the partial copy goes.
  await send(64 * 1024 * 1024, { declare: 64 * 1024 * 1024, stopAt: 20 * 1024 * 1024 });
  for (let n = 0; n < 50 && readdirSync(spool).length > 0; n++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(readdirSync(spool), [], "nothing is left on the host after a cut or a cancel");
  assert.equal([...box.parts.keys()].length, 1, "and nothing half-written was named in the sandbox");
});

test("the live stream says a message was taken, and ends when the device does; what changed is in /changes for those who may read it", async t => {
  const box = await server(t);
  const tokens = await box.phone();
  const main = conversationIdOf(box.writer.id, "main");
  const opened = await box.call("streamConversation", { token: tokens.accessToken, id: main });
  assert.equal(opened.status, 200);
  const reader = opened.body!.getReader();
  let seen = "";
  const until = async (pattern: RegExp) => {
    while (!pattern.test(seen)) {
      const { value, done } = await reader.read();
      if (done) return false;
      seen += Buffer.from(value).toString("utf8");
    }
    return true;
  };
  const sent = await box.read<{ messageId: string }>("sendMessage", { token: tokens.accessToken, id: main, body: { clientMessageId: "stream-0001", text: "Are you there?" } });
  assert.ok(await until(new RegExp(`event: sent\\ndata: \\{"kind":"sent","sent":\\{"id":"${sent.messageId}"\\}\\}`)), seen);
  // The record of what was sent says which device sent it; the board and the transcript keep the person.
  const record = readFileSync(join(box.home, "messages.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>).find(line => line.id === sent.messageId);
  assert.deepEqual([record?.channel, record?.identity, record?.channelMessageId, record?.via], ["client-api", "dee", "stream-0001", `device:${tokens.deviceId}`]);
  // The agent is paused, so the message waits in its queue: the conversation says it has not been read (INV-2386).
  const listed = await box.read<{ items: { id: string; unreadSentIds?: string[] }[] }>("listConversations", { token: tokens.accessToken });
  assert.deepEqual(listed.items.find(item => item.id === main)?.unreadSentIds, [sent.messageId], "not read yet, by the id the message will be answered under");
  const own = { token: tokens.accessToken, id: main, messageId: sent.messageId };
  assert.deepEqual(await box.read("sendNow", own), { messageId: sent.messageId, conversationId: main });
  const pat = await box.mint({ principalId: "pat", scopes: SCOPE_NAMES });
  assert.equal((await box.call("sendNow", { ...own, token: pat })).status, 404, "someone else's queued message is not actionable");
  const { makeSession, sessionKey, SESSION_COOKIE } = await import("../session.ts");
  const webMessage = "queued-in-web";
  const queued = await fetch(`${box.base()}/api/prompt`, {
    method: "POST", headers: { cookie: `${SESSION_COOKIE}=${makeSession("ding:dee-staff", sessionKey("t0k"))}`, "content-type": "application/json" },
    body: JSON.stringify({ agent: box.writer.id, text: "Read this too.", messageId: webMessage }),
  });
  assert.equal(queued.status, 202);
  await queued.body?.cancel();
  assert.deepEqual(await box.read("sendNow", { ...own, messageId: webMessage }), { messageId: webMessage, conversationId: main });
  assert.equal((await box.call("sendNow", { ...own, messageId: webMessage, token: pat })).status, 404);

  const dee = await box.mint({ principalId: "dee", scopes: SCOPE_NAMES });
  const changes = await box.read<{ items: { type: string; id: string }[] }>("getChanges", { token: dee, query: "?since=0" });
  assert.ok(changes.items.some(item => item.type === "conversation" && item.id === main), JSON.stringify(changes.items));
  const narrow = await box.mint({ principalId: "dee", scopes: ["work:read"] });
  assert.ok(!(await box.read<{ items: { type: string }[] }>("getChanges", { token: narrow, query: "?since=0" })).items.some(item => item.type === "conversation"), "chat:read is needed");
  const blind = await box.mint({ kind: "service", principalId: "ann", scopes: ["chat:read"], view: { allAgents: true } });
  assert.ok(!(await box.read<{ items: { type: string }[] }>("getChanges", { token: blind, query: "?since=0" })).items.some(item => item.type === "conversation"), "nor to a view without conversation text");

  // The device is removed on the page: its stream ends at once.
  assert.equal((await fetch(`${box.base()}/api/devices/remove`, { method: "POST", headers: box.operator, body: JSON.stringify({ id: tokens.deviceId }) })).status, 200);
  assert.equal(await until(/$^/), false, "the stream ended");
});

test("a paired phone branches once, follows up and reopens from main without replaying later or hidden content", async t => {
  const model = await scriptedModel(t);
  const box = await server(t, { model: model.url });
  const token = (await box.phone()).accessToken, main = conversationIdOf(box.writer.id, "main");
  type Row = Message & { sidePoint?: string; sidechats?: { conversationId: string; title: string }[] };
  const messages = async (id: string) => (await box.read<Page<Row>>("listMessages", { token, id })).items;
  const rows = await messages(main);
  assert.ok(rows[0]?.sidePoint && rows.at(-1)?.sidePoint);
  assert.ok(rows.filter(row => row.kind !== "person" && row.kind !== "agent").every(row => !row.sidePoint));
  const body = { clientMessageId: "branch-once-01", text: "How long?", sidePoint: rows[0].sidePoint };
  const start = { id: main, token, body };
  const viewer = await box.mint({ principalId: "vic", scopes: SCOPE_NAMES });
  assert.equal((await box.call("startSidechat", { ...start, token: viewer })).status, 403);
  assert.equal((await box.call("startSidechat", { ...start, id: conversationIdOf(box.patBot.id, "main") })).status, 404);
  assert.equal((await box.call("startSidechat", { ...start, body: { ...body, clientMessageId: "stale-0001", sidePoint: "0".repeat(32) } })).status, 404);
  const send = () => box.read<{ conversationId: string; messageId: string }>("startSidechat", start);
  const [first, retry] = await Promise.all([send(), send()]);
  assert.deepEqual(first, retry);
  const side = first.conversationId;
  assert.notEqual(side, main);
  assert.equal((await box.call("startSidechat", { ...start, body: { ...body, sidePoint: rows.at(-1)!.sidePoint } })).status, 409);
  async function answered(count: number) {
    for (let i = 0; i < 150; i++) {
      const result = await box.call("listMessages", { token, id: side });
      const page = await result.json() as Page<Row>;
      if (page.items?.filter(row => row.text === "Done.").length === count) return page.items;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return assert.fail("no side chat reply");
  }
  const thread = await answered(1);
  assert.deepEqual(thread.map(row => row.text), ["How long?", "Done."]);
  assert.ok(thread.every(row => !row.sidePoint));
  const turns = model.requests.filter(request => request.tools && request.last.includes(body.text));
  assert.equal(turns.length, 1);
  assert.match(turns[0]!.history, /Make the cover/);
  assert.doesNotMatch(turns[0]!.history, /blue cover|SECRET|Which cover/);
  assert.equal((await box.call("startSidechat", { ...start, id: side })).status, 404);
  await box.read("sendMessage", { token, id: side, body: { clientMessageId: "branch-next-01", text: "And cost?" } });
  await answered(2);
  await box.restart();
  assert.deepEqual(await send(), first);
  const reopened = await messages(main);
  assert.deepEqual(reopened.map(row => row.id), rows.map(row => row.id));
  assert.deepEqual(reopened[0]?.sidechats, [{ conversationId: side, title: body.text }]);
  assert.ok(!reopened.at(-1)?.sidechats);
  const list = await box.read<Page<Conversation & { mainConversationId?: string; sidePoint?: string }>>("listConversations", { token });
  const link = list.items.find(item => item.id === side);
  assert.equal(link?.mainConversationId, main);
  assert.equal(link?.sidePoint, body.sidePoint);
  assert.equal((await messages(side)).length, 4);
  const usage = readFileSync(join(box.home, "usage.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as import("../../host/usage.ts").UsageRecord);
  const billed = usage.filter(row => row.conversation === conversationOfId(side)?.conversation && row.kind === "turn");
  assert.deepEqual(billed.map(row => [row.inputTokens, row.outputTokens, row.cacheReadTokens]), [[1, 1, 0], [1, 1, 0]]);
});

test("with a model that answers, a repeated message makes one turn; the stream carries the turn as it happens; each new message is a change record; and a press on the agent's card reaches its live work", async t => {
  const model = await scriptedModel(t);
  const box = await server(t, { model: model.url });
  const dee = await box.mint({ principalId: "dee", scopes: SCOPE_NAMES });
  const main = conversationIdOf(box.writer.id, "main");
  const opened = await box.call("streamConversation", { token: dee, id: main });
  const reader = opened.body!.getReader();
  let seen = "";
  const until = async (pattern: RegExp) => { while (!pattern.test(seen)) { const { value, done } = await reader.read(); if (done) return false; seen += Buffer.from(value).toString("utf8"); } return true; };
  const before = (await box.read<{ durableSeq: number }>("getChanges", { token: dee, query: "?since=0" })).durableSeq;

  const body = { clientMessageId: "turn-once-0001", text: "Make it blue." };
  const sends = await Promise.all([1, 2, 3].map(n => box.read<{ messageId: string }>("sendMessage", { token: dee, id: main, body, headers: { "idempotency-key": `turn-once-key-${n}` } })));
  assert.equal(new Set(sends.map(sent => sent.messageId)).size, 1, "three sends, one message");
  assert.ok(await until(/event: turn\ndata: \{"kind":"turn","turn":\{"state":"ended","turnId":"[^"]+"\}\}/), seen);
  assert.match(seen, /event: text\ndata: \{"kind":"text","text":\{"delta":"Done\.","turnId":"[^"]+"\}\}/, "the words as they came");
  const turns = model.requests.filter(request => request.tools > 0 && request.last.includes("Make it blue."));
  assert.equal(turns.length, 1, `one turn for the message: ${JSON.stringify(model.requests.map(request => request.last.slice(0, 60)))}`);
  // Kept: the person's words and the answer, each with a change record and a `message` event.
  assert.ok(await until(/event: message\n/), seen);
  // The contract package's examples of the live stream (scripts/contract-package.mjs --capture): the first event of each kind, as sent.
  for (const [, kind, data] of seen.matchAll(/event: ([a-z_]+)\ndata: (\{[^\n]*\})\n/g)) capture("event", `streamConversation.${kind}`, JSON.parse(data!));
  const after = await box.read<{ items: { type: string; id: string; conversationId?: string }[] }>("getChanges", { token: dee, query: `?since=${before}` });
  const kept = after.items.filter(item => item.type === "message");
  assert.ok(kept.length >= 2 && kept.every(item => item.conversationId === main), JSON.stringify(after.items));
  const messages = await box.read<{ items: { id: string; kind: string; text?: string; sentIds?: string[] }[] }>("listMessages", { token: dee, id: main, query: `?after=${kept[0]!.id}` });
  assert.ok((await box.read<{ items: { id: string; kind: string; sentIds?: string[] }[] }>("listMessages", { token: dee, id: main })).items.some(message => message.kind === "person" && message.sentIds?.includes(sends[0]!.messageId)), "the person's message names what was sent");
  assert.ok(messages.items.some(message => message.kind === "agent" && message.text === "Done."));

  // A card drawn in a turn that is still open: its press reaches the agent as the page's does, and continues that work.
  await box.read("sendMessage", { token: dee, id: main, body: { clientMessageId: "card-turn-0001", text: "Draw a card." } });
  for (let tries = 0; tries < 100 && !model.requests.some(request => /"tu-card"/.test(request.last)); tries += 1) await new Promise(resolve => setTimeout(resolve, 50));
  const card = (await box.read<{ items: { kind: string; card?: { surfaceId: string } }[] }>("listMessages", { token: dee, id: main })).items.filter(message => message.kind === "card").at(-1);
  assert.equal(card?.card?.surfaceId, "pick");
  const press = await box.read<{ messageId: string }>("sendCardAction", { token: dee, id: main, body: { clientMessageId: "press-live-0001", surfaceId: "pick", action: "pick", contextJson: "{\"choice\":\"blue\"}" } });
  assert.match(press.messageId, /^v1-/);
  model.release();
  assert.ok(await until(/"sent":\{"id":"v1-/), seen);
  await reader.cancel();
});

test("mobile clients read a shorthand choice as A2UI v0.9 and return the selected event to the same work", async t => {
  const model = await scriptedModel(t);
  const box = await server(t, { model: model.url });
  const token = await box.mint({ principalId: "dee", scopes: SCOPE_NAMES });
  const id = conversationIdOf(box.writer.id, "main");
  const read = async () => (await box.read<Page<Message>>("listMessages", { token, id })).items.find(item => item.card?.surfaceId === "colours")?.card;
  try {
    await box.read("sendMessage", { token, id, body: { clientMessageId: "choices-0001", text: "Show the colour choices." } });
    for (let i = 0; i < 100 && !model.requests.some(request => request.last.includes('"tu-card"')); i++) await new Promise(resolve => setTimeout(resolve, 50));
    const card = await read();
    assert.ok(card);
    assert.deepEqual(await read(), card);
    type Node = { id: string; component: string; text?: string; child?: string; action?: { event: { name: string } } };
    const messages = JSON.parse(card.a2ui) as { version: string; updateComponents?: { components: Node[] } }[];
    assert.ok(messages.every(message => message.version === "v0.9"));
    const nodes = messages.find(message => message.updateComponents)?.updateComponents?.components;
    const blue = nodes?.find(node => node.component === "Button" && nodes.some(label => label.id === node.child && label.text === "Blue"));
    assert.equal(blue?.action?.event.name, "pick_blue");
    const body = { surfaceId: card.surfaceId, action: blue.action.event.name, clientMessageId: "choices-0002" };
    const press = () => box.read<{ messageId: string }>("sendCardAction", { token, id, body });
    const [first, again] = await Promise.all([press(), press()]);
    assert.match(first.messageId, /^v1-/);
    assert.deepEqual(again, first);
    const conflict = await box.call("sendCardAction", { token, id, body: { ...body, action: "pick_red" } });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json() as { code: string }).code, "api-idempotency-conflict");
    assert.deepEqual(await press(), first);
  } finally { model.release(); }
  for (let i = 0; i < 100; i++) {
    const page = await box.read<Page<Message>>("listMessages", { token, id });
    if (page.items.some(item => item.kind === "agent" && item.text === "Blue selected.")) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail("the answer to the selected event did not reach the conversation");
});

test("in an organisation what one member and the agent say moves that member's row on the page and nobody else's, though it counts on both (INV-3381)", async t => {
  const box = await server(t);
  writeFileSync(join(box.home, "conversation-state.jsonl"), `${JSON.stringify({ kind: "activity", agentId: box.writer.id, conversation: "main", at: "2026-11-28T10:00:00.000Z", unread: true, person: "dee" })}\n`);
  await box.restart();
  const { makeSession, sessionKey, SESSION_COOKIE } = await import("../session.ts");
  const page = (identity: string) => ({ "content-type": "application/json", cookie: `${SESSION_COOKIE}=${encodeURIComponent(makeSession(identity, sessionKey("t0k"), 0, Math.floor(Date.now() / 1000)))}` });
  type Row = { unreadCount: number; lastActivityAt?: string; mine?: { at?: string; unread: boolean } };
  const row = async (identity: string): Promise<Row> => ((await (await fetch(`${box.base()}/api/state`, { headers: page(identity) })).json()) as { agents: { id: string; facts: Row }[] }).agents.find(agent => agent.id === box.writer.id)!.facts;
  const before = { at: "2026-11-28T10:00:00.000Z", unread: true };
  assert.deepEqual([(await row("ding:dee-staff")).mine, (await row("ding:ann-staff")).mine], [before, { unread: false }]);
  const sent = await fetch(`${box.base()}/api/prompt`, { method: "POST", headers: page("ding:ann-staff"), body: JSON.stringify({ agent: box.writer.id, conversation: "main", text: "What is left to do?" }) });
  assert.ok(sent.ok, `${sent.status}`);
  let ann = await row("ding:ann-staff");
  for (let tries = 0; ann.unreadCount < 2 && tries < 100; tries++) { await new Promise(resolve => setTimeout(resolve, 50)); ann = await row("ding:ann-staff"); }
  assert.deepEqual([ann.unreadCount, ann.mine?.unread, ann.mine?.at === ann.lastActivityAt], [2, true, true], "Ann spoke and was answered: her row moved with it");
  const dee = await row("ding:dee-staff");
  assert.deepEqual([dee.unreadCount, dee.lastActivityAt === ann.lastActivityAt, dee.mine], [2, true, before], "Dee's counts the answer and stays where it was");
});

test("an image is a fresh device read of exactly the selected speech, never a replay after revocation", async t => {
  const box = await server(t);
  const { exportMessages } = await import("../message-export.ts");
  const long = "季度报告 Q4 👩‍💻".repeat(3000);
  const safe = exportMessages("main", 1, [
    { kind: "text", role: "user", text: long + "\nname@example.org\npassword: hidden\n-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----" },
    { kind: "text", role: "assistant", text: "step", aside: true },
    { kind: "text", role: "assistant", text: "audit", background: true },
  ]);
  assert.deepEqual(safe?.items.map(row => row.text), [long + "\n•••\n•••\n•••"]);
  const { accessToken: token, deviceId } = await box.phone();
  const id = conversationIdOf(box.writer.id, "main");
  const { items } = await box.read<Page<Message>>("listMessages", { token, id });
  const first = items[0]!.id, last = items.at(-1)!.id;
  const headers = { "idempotency-key": "same-selection" };
  const body = { messageIds: [last, first] };
  const select = (ids: string[], credential = token) => box.call("exportMessages", { token: credential, id, headers, body: { messageIds: ids } });
  const preview = await select(body.messageIds);
  assert.equal(preview.headers.get("cache-control"), "no-store");
  assert.deepEqual(await preview.json(), { items: [
    { id: first, kind: "person", text: "Make the cover." },
    { id: last, kind: "agent", text: "The blue cover is ready." },
  ] });
  assert.equal((await select([first, first])).status, 400);
  assert.equal((await select([first, items[2]!.id])).status, 404);
  assert.equal((await select([first, "missing"])).status, 404);
  assert.equal((await select([first], await box.mint({ principalId: "dee", scopes: ["chat:read"] }))).status, 403);
  assert.equal((await box.call("exportMessages", { token, id: conversationIdOf(box.patBot.id, "main"), body })).status, 404);
  assert.equal((await fetch(`${box.base()}/api/devices/remove`, { method: "POST", headers: box.operator, body: JSON.stringify({ id: deviceId }) })).status, 200);
  assert.equal((await select(body.messageIds)).status, 401);
  const fresh = await box.phone();
  assert.equal((await box.read<Page<Message>>("exportMessages", { token: fresh.accessToken, id, body })).items.length, 2);
});
