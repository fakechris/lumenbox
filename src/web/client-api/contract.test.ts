/**
 * The client API's contract, run against a real server (docs/106 §7, INV-2213): the OpenAPI
 * document is read, and for every operation in it the server answers the documented resource —
 * nothing more, nothing missing — with `ETag` and 304. Every error code the document lists is
 * provoked on its operation in contract-errors.test.ts; the world both read is
 * testing/contract-world.test.ts.
 *
 * The server runs at the private level (an `https://` public address, a wider bind), where sign-in
 * limits are on: the deployment the API is for. Each provocation that trips a limit comes from an
 * address of its own (`X-Forwarded-For`, believed with no trusted-proxy list), so one does not
 * block the next.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PersonWaits } from "../../host/person-waits.ts";
import type { SecretRequest } from "../secret-requests.ts";
import { ChangeLedger } from "./change-ledger.ts";
import { openApiDocument } from "./openapi.ts";
import { problemsOf } from "./routes.ts";
import { OPERATIONS, SCHEMAS, SCOPE_NAMES, type Operation, type Schema } from "./schema.ts";
import type { AttentionItem } from "../../host/attention.ts";
import { itemIdOf } from "./inbox.ts";
import { nextLogic } from "../next-logic-ui.ts";
import { server, APP_LINK, REDIRECT, SUCCEED, WELL_FORMED, assertRefusal, capture, wokenPhone, type Doc } from "./testing/contract-world.test.ts";

test("every operation in the document answers its resource — every field documented, none missing — with ETag, 304 and a request id", async t => {
  const box = await server(t, { door: true, replies: true });
  const all = await box.mint({ principalId: "dee", label: "script", scopes: SCOPE_NAMES });
  const doc = openApiDocument() as Doc;
  const inDoc = Object.values(doc.paths).flatMap(methods => Object.values(methods).map(operation => operation.operationId)).sort();
  assert.deepEqual(inDoc, OPERATIONS.map(operation => operation.operationId).sort(), "the document is the schema's operations, all of them");
  for (const operation of OPERATIONS as readonly Operation[]) {
    let token = operation.auth === "none" ? undefined : all.token;
    if (operation.download === true) {
      // A file's bytes, by the link its record gave (`getDeliverable`, `getAttachment`): no credential, no ETag, the digest in a header.
      const record = box.op(operation.operationId.replace(/^download/, "get"));
      const { url, sha256 } = await (await box.call(record, { token: all.token })).json() as { url: string; sha256: string };
      const file = await fetch(`${box.base}${url}`);
      assert.equal(file.status, 200);
      assert.equal(file.headers.get("x-content-sha256"), sha256);
      // The type it is sent as is one the document names: a generated client refuses any other.
      const documented = Object.keys((doc.paths[`/api/v1${operation.path}`]!.get as unknown as { responses: { 200: { content: Record<string, unknown> } } }).responses[200].content);
      assert.ok(documented.includes((file.headers.get("content-type") ?? "").split(";")[0]!), `${file.headers.get("content-type")} is in ${documented.join(", ")}`);
      assert.match(file.headers.get("x-request-id") ?? "", /^[0-9a-f-]{36}$/);
      assert.equal(file.headers.get("etag"), null);
      await file.body?.cancel();
      continue;
    }
    if (operation.stream === true) {
      // A stream is not JSON and has no ETag: what it says is the next test's.
      const opened = await box.call(operation, { token: token! });
      assert.equal(opened.status, 200);
      assert.match(opened.headers.get("content-type") ?? "", /^text\/event-stream/);
      assert.match(opened.headers.get("x-request-id") ?? "", /^[0-9a-f-]{36}$/);
      await opened.body?.cancel();
      continue;
    }
    if (operation.method !== "GET") {
      // What changes something is made to work for real, once: a phone signed in, a code exchanged, a device ended.
      const answer = await SUCCEED[operation.operationId]!(box, all.token);
      const body = await answer.json();
      assert.equal(answer.status, 200, `${operation.operationId}: ${JSON.stringify(body)}`);
      assert.deepEqual(problemsOf(body, SCHEMAS[operation.response] as Schema), [], `${operation.operationId} answers exactly its documented ${operation.response}`);
      capture("response", operation.operationId, body);
      assert.match(answer.headers.get("x-request-id") ?? "", /^[0-9a-f-]{36}$/);
      assert.equal(answer.headers.get("etag"), null, `${operation.operationId} changes something: no validator`);
      if (operation.secret === true) assert.equal(answer.headers.get("cache-control"), "no-store", `${operation.operationId} holds a token: stored nowhere on the way`);
      continue;
    }
    const required = operation.operationId === "getChanges" ? "?since=0" : operation.operationId === "listSkills" ? `?agentId=${box.ids.writer}` : "";
    // What a turn writes in a conversation would change the answer between two reads.
    if (operation.path.startsWith("/conversations")) await box.quiet(all.token);
    // A notification names the change record of something waiting on the caller.
    const seq = operation.operationId === "getNotification" ? { id: String(await box.inboxSeq(all.token, "outbox:dr-1")) } : {};
    // A device's diagnostics are its own: a phone that asked to be woken, and woke itself once.
    if (operation.operationId === "getPushDiagnostics") { token = await wokenPhone(box); await (await box.call(box.op("testDevicePush"), { token })).body?.cancel(); }
    const answer = await box.call(operation, { ...(token === undefined ? {} : { token }), query: required, ...seq });
    const body = await answer.json();
    assert.equal(answer.status, 200, `${operation.operationId}: ${JSON.stringify(body)}`);
    assert.deepEqual(problemsOf(body, SCHEMAS[operation.response] as Schema), [], `${operation.operationId} answers exactly its documented ${operation.response}`);
    capture("response", operation.operationId, body);
    assert.match(answer.headers.get("x-request-id") ?? "", /^[0-9a-f-]{36}$/);
    if (operation.secret === true) {
      assert.equal(answer.headers.get("cache-control"), "no-store");
      assert.equal(answer.headers.get("etag"), null);
      continue;
    }
    const etag = answer.headers.get("etag");
    assert.match(etag ?? "", /^"[A-Za-z0-9_-]{32}"$/, `${operation.operationId} carries a validator`);
    let again = await box.call(operation, { ...(token === undefined ? {} : { token }), query: required, ...seq, headers: { "if-none-match": etag! } });
    // `me` names the minute of its last use: across a minute's turn the body did change, and once more settles it.
    if (again.status === 200 && operation.operationId === "getMe") { const turned = again.headers.get("etag")!; await again.body?.cancel(); again = await box.call(operation, { token: token!, headers: { "if-none-match": turned } }); }
    assert.equal(again.status, 304, `${operation.operationId}: unchanged is 304`);
    assert.equal(await again.text(), "", "with no body");
    assert.match(again.headers.get("etag") ?? "", /^"[A-Za-z0-9_-]{32}"$/);
  }
});

test("what meta and me say: the revision, the stable operations, the person, the credential and never the token", async t => {
  const box = await server(t);
  type Meta = { api: string; capabilities: string[]; preview: string[]; installation: { mode: string; id: string; name: string } };
  const meta = await (await box.call(OPERATIONS[0])).json() as Meta;
  assert.match(meta.api, /^1\.\d+$/);
  assert.deepEqual(meta.capabilities, OPERATIONS.filter(operation => operation.tier === "stable").map(operation => operation.operationId));
  assert.deepEqual(meta.preview, []);
  // Which installation (INV-2751): an organisation is its own box's id, called by its public address until an Admin names it.
  const own = JSON.parse(readFileSync(join(box.home, "agents", "box.json"), "utf8")) as { id: string };
  assert.deepEqual(meta.installation, { mode: "organisation", id: own.id, name: "box.example.test" });
  const renamed = await fetch(`${box.base}/api/installation/name`, { method: "POST", headers: box.operator, body: JSON.stringify({ name: "Acme LumenBox" }) });
  assert.equal(renamed.status, 200);
  await box.restart();
  const after = await (await box.call(OPERATIONS[0])).json() as Meta;
  assert.deepEqual(after.installation, { mode: "organisation", id: own.id, name: "Acme LumenBox" }, "a new name, the same id, after a restart too");
  const getMe = OPERATIONS.find(operation => operation.operationId === "getMe")!;

  const personal = await box.mint({ principalId: "vic", label: "my script", scopes: ["work:read"] });
  const me = await (await box.call(getMe, { token: personal.token })).json() as Record<string, unknown> & { credential: Record<string, unknown> };
  assert.equal(me.id, "vic");
  assert.equal(me.role, "viewer", "a viewer mints a token, and it reads as a viewer: a token never raises anything");
  assert.equal(me.credential.kind, "personal");
  assert.deepEqual(me.credential.scopes, ["work:read"]);
  assert.equal(me.credential.label, "my script");
  assert.equal(me.credential.view, undefined, "only a service token has a view");
  assert.ok(!JSON.stringify(me).includes(personal.token), "never the token");

  const service = await box.mint({ kind: "service", principalId: "ann", label: "Acme board", scopes: ["work:read", "agents:read"], view: { agentIds: ["a1"] } });
  const read = await (await box.call(getMe, { token: service.token })).json() as { id: string; credential: { kind: string; view: unknown } };
  assert.equal(read.id, "ann", "a service token reads for the Admin who minted it");
  assert.equal(read.credential.kind, "service");
  assert.deepEqual(read.credential.view, { allAgents: false, agentIds: ["a1"], allWork: false, workIds: [], conversationText: false }, "nothing is visible that the view does not name");

  // Last use is noted, to the minute, and is in the next answer.
  const later = await (await box.call(getMe, { token: personal.token })).json() as { credential: { lastUsedAt?: string } };
  assert.match(later.credential.lastUsedAt ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/, "to the minute, written to the second");

  // An Admin demoted: the integration they minted stops, with the code a client drops its cache on.
  const people = new box.Principals();
  people.save(box.roster.map(person => (person.id === "ann" ? { ...person, role: "driver" as const } : person)));
  await assertRefusal(await box.call(getMe, { token: service.token }), "access-removed", "a service token of an Admin who is no longer one");
  // In the reader's language.
  const zh = await assertRefusal(await box.call(getMe, { headers: { "accept-language": "zh-CN" } }), "api-credential-needed", "no credential, in Chinese");
  assert.match(String(zh.error), /令牌/);
});

test("tokens: a viewer mints their own, only an Admin mints a service token and only with read scopes, a holder revokes theirs, all of it on the record without a secret", async t => {
  const box = await server(t);
  const post = (path: string, body: unknown) => fetch(`${box.base}${path}`, { method: "POST", headers: box.operator, body: JSON.stringify(body) });
  // The operator mints for a person it names; refusals say why, with a stable code.
  assert.equal((await post("/api/client-tokens", { principalId: "dee", scopes: ["work:write"] })).status, 400, "a scope that does not exist");
  assert.equal((await post("/api/client-tokens", { principalId: "dee", scopes: [] })).status, 400, "no scope at all");
  assert.equal((await post("/api/client-tokens", { principalId: "dee", scopes: ["work:read"], expiresInDays: 366 })).status, 400, "longer than a year");
  assert.equal((await post("/api/client-tokens", { principalId: "dee", scopes: ["work:read"], view: { allAgents: true } })).status, 400, "a view on a personal token");
  const asDriver = await post("/api/client-tokens", { kind: "service", principalId: "dee", scopes: ["work:read"] });
  assert.equal(asDriver.status, 403, "a service token reads for an Admin");
  assert.equal((await post("/api/client-tokens", { kind: "service", principalId: "ann", scopes: ["chat:write"] })).status, 400, "a service token reads; it does not write");

  const minted = await box.mint({ principalId: "vic", label: "mine", scopes: ["agents:read"] });
  assert.match(minted.token, /^lbxp_[0-9a-f]{48}$/, "a prefix a leak scan finds");
  const service = await box.mint({ kind: "service", principalId: "ann", label: "Acme", scopes: ["work:read"] });
  assert.match(service.token, /^lbxs_[0-9a-f]{48}$/);
  const listed = await (await fetch(`${box.base}/api/client-tokens`, { headers: box.operator })).json() as { tokens: { id: string; kind: string; principalId: string }[] };
  assert.deepEqual(listed.tokens.map(token => [token.kind, token.principalId]), [["personal", "dee"], ["personal", "vic"], ["service", "ann"]], "the expired one is still listed until revoked; the refused mints left nothing");
  const stored = readFileSync(join(box.home, "mcp-tokens.json"), "utf8");
  assert.ok(!stored.includes(minted.token) && !stored.includes(service.token), "the store keeps hashes, never a token");

  // The side door does not take a client token, and the side door's list does not show one.
  const mcp = await (await fetch(`${box.base}/api/mcp`, { headers: box.operator })).json() as { tokens: unknown[] };
  assert.deepEqual(mcp.tokens, []);

  assert.equal((await post("/api/client-tokens/revoke", { id: minted.credential.id })).status, 200);
  await assertRefusal(await box.call(OPERATIONS.find(operation => operation.operationId === "getMe")!, { token: minted.token }), "api-credential-invalid", "a revoked token");
  assert.equal((await post("/api/client-tokens/revoke", { id: minted.credential.id })).status, 404, "revoked once");

  const ledger = readFileSync(join(box.home, "tokens.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(ledger.filter(line => line.kind === "personal" && line.for === "vic").map(line => [line.event, line.id, line.by]), [["minted", minted.credential.id, "operator"], ["revoked", minted.credential.id, "operator"]]);
  const serviceLine = ledger.find(line => line.kind === "service")!;
  assert.deepEqual([serviceLine.event, serviceLine.for, serviceLine.label, serviceLine.scopes], ["minted", "ann", "Acme", ["work:read"]]);
  assert.deepEqual(serviceLine.view, { allAgents: false, agentIds: [], allWork: false, workIds: [], conversationText: false }, "the view as minted: nothing named, nothing seen");
  const written = readFileSync(join(box.home, "tokens.jsonl"), "utf8");
  assert.ok(!written.includes(minted.token) && !written.includes(service.token), "never a token on the record");
  assert.ok(existsSync(join(box.home, "tokens.jsonl")));
});

test("agents, work and the board show what the page shows this person: their boxes' agents and work, 404 for the rest, the page's waiting mark and order, and a service token only its view", async t => {
  const box = await server(t);
  const { ids } = box;
  const op = (id: string) => OPERATIONS.find(operation => operation.operationId === id) as Operation;
  const read = async <T>(operationId: string, token: string, init: { query?: string; id?: string; headers?: Record<string, string> } = {}): Promise<T> => {
    const answer = await box.call(op(operationId), { token, ...init });
    const body = await answer.json() as T;
    assert.equal(answer.status, 200, `${operationId}: ${JSON.stringify(body)}`);
    assert.deepEqual(problemsOf(body, SCHEMAS[op(operationId).response] as Schema), [], `${operationId} answers its documented shape`);
    return body;
  };
  type Page<T> = { items: T[]; nextCursor?: string };
  type Work = { id: string; state: string; topLevelId: string; parentId?: string; agentId?: string; waitsOnMe: boolean; waitKind?: string; description?: string; summary?: string; conversationId?: string };
  const dee = (await box.mint({ principalId: "dee", label: "dee", scopes: SCOPE_NAMES })).token;

  // Agents: the boxes Dee is in; the hidden one is not listed and still readable; Pat's is not there at all.
  const agents = await read<Page<{ id: string; name: string; teams: string[]; status: string }>>("listAgents", dee);
  assert.deepEqual(agents.items.map(agent => agent.name), ["Writer"]);
  assert.deepEqual(agents.items[0]!.teams, ["media"]);
  assert.equal(agents.items[0]!.status, "idle");
  assert.equal((await read<{ name: string }>("getAgent", dee, { id: ids.hidden })).name, "Quiet");
  await assertRefusal(await box.call(op("getAgent"), { token: dee, id: ids.patBot }), "api-not-found", "an agent in a box Dee is not in");
  await assertRefusal(await box.call(op("getAgent"), { token: dee, id: "nobody" }), "api-not-found", "and one that does not exist: the same answer");
  // Boxes (INV-2752): the one each holds, with what waits on them in it as their /inbox lists it — Pat's ask in his, nothing in Dee's.
  type Held = { items: { id: string; name: string; state: string; needsYou?: number }[] };
  assert.deepEqual((await read<Held>("listBoxes", dee)).items, [{ id: "dee-box", name: "Dee's sandbox", state: "unreachable", needsYou: 0 }], "Dee's own; not Pat's, not everyone's");
  const pat = (await box.mint({ principalId: "pat", label: "pat", scopes: SCOPE_NAMES })).token;
  const patInbox = await read<Page<{ agentId?: string }>>("listInbox", pat);
  const inPats = patInbox.items.filter(item => item.agentId === ids.patBot).length;
  assert.ok(inPats > 0, JSON.stringify(patInbox.items));
  assert.deepEqual((await read<Held>("listBoxes", pat)).items.map(held => [held.id, held.needsYou]), [["pat-box", inPats]]);

  // Work: what Dee's boxes hold and what Dee asked for; Pat's errand and Vic's note are not there.
  const work = await read<Page<Work>>("listWork", dee);
  assert.deepEqual(work.items.map(item => item.id).sort(), [ids.t1, ids.t2, ids.t4].sort());
  for (const hiddenWork of [ids.t3, ids.t5]) await assertRefusal(await box.call(op("getWork"), { token: dee, id: hiddenWork }), "api-not-found", `work ${hiddenWork} Dee may not read`);
  const child = work.items.find(item => item.id === ids.t2)!;
  assert.deepEqual([child.state, child.topLevelId, child.parentId, child.agentId, child.summary], ["blocked", ids.t1, ids.t1, ids.writer, "Halfway through the draft."]);
  const planned = work.items.find(item => item.id === ids.t1)!;
  // The writer proposes closing what Dee asked for: it closes by itself if she says nothing, so it is hers to read, not to decide (docs/121 §3).
  // What waits on her is the Writer's question in the plan's conversation, as the page's row says (INV-2750).
  assert.deepEqual([planned.waitsOnMe, planned.waitKind], [true, "question"], "the question waits on Dee, not the close proposal");
  assert.equal(planned.description, "Draft the plan for the December issue.");
  // The conversation it was asked in, as the id `/conversations/{id}` takes (INV-2328): it opens.
  assert.ok(planned.conversationId?.startsWith("c_"), String(planned.conversationId));
  assert.equal((await box.call(op("listMessages"), { token: dee, id: planned.conversationId! })).status, 200, "the work's conversation opens");
  // Filters, each against what it names.
  const only = async (query: string) => (await read<Page<Work>>("listWork", dee, { query })).items.map(item => item.id).sort();
  assert.deepEqual(await only("?state=blocked"), [ids.t2]);
  assert.deepEqual(await only(`?agentId=${ids.writer}`), [ids.t1, ids.t2].sort());
  assert.deepEqual(await only(`?topLevelId=${ids.t1}`), [ids.t1, ids.t2].sort());
  assert.deepEqual([await only("?waitsOnMe=true"), await only("?waitsOnMe=false")], [[ids.t1], [ids.t2, ids.t4].sort()]);
  assert.deepEqual(await only(`?agentId=${ids.patBot}`), [], "an agent Dee cannot reach holds nothing Dee sees");
  // Pages: one at a time, every item once, and a cursor is for the filters it was given with.
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page: Page<Work> & { counts: Record<string, number> } = await read<Page<Work> & { counts: Record<string, number> }>(
      "listWork", dee, { query: `?includeCounts=true&limit=1${cursor !== undefined ? `&cursor=${cursor}` : ""}` });
    const { waitsOnMe, ...activities } = page.counts;
    assert.equal(waitsOnMe, 1, "the caller's attention is counted independently on every page");
    assert.equal(Object.values(activities).reduce((a, b) => a + b, 0), 3, "counts exclude both private tasks, even on later pages");
    seen.push(...page.items.map(item => item.id));
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  assert.deepEqual(seen.sort(), [ids.t1, ids.t2, ids.t4].sort());
  const first = await read<Page<Work>>("listWork", dee, { query: "?limit=1" });
  await assertRefusal(await box.call(op("listWork"), { token: dee, query: `?state=open&cursor=${first.nextCursor}` }), "api-cursor-invalid", "a cursor given for other filters");
  // History, oldest first, with who and what.
  const history = await read<Page<{ byKind: string; byName?: string; state?: string; note?: string }>>("listWorkHistory", dee, { id: ids.t2 });
  assert.ok(history.items.some(change => change.byKind === "agent" && change.byName === "Writer" && change.state === "blocked" && change.note === "Halfway through the draft."), JSON.stringify(history.items));
  // The board: a column per state, what waits on Dee first in its column; titles in the reader's language.
  const board = await read<{ columns: { id: string; title: string; total: number; cards: Work[] }[] }>("getBoard", dee, { headers: { "accept-language": "zh-CN" } });
  assert.deepEqual(board.columns.map(column => column.id), ["open", "doing", "blocked", "review", "done", "dropped"]);
  const open = board.columns[0]!;
  assert.equal(open.title, "待开始");
  assert.deepEqual([open.total, open.cards[0]!.id], [2, ids.t1], "the card waiting on Dee is first");

  // A service token: Ann's reach (Pat's box is closed to Admins too), and only what its view names.
  const service = async (view: Record<string, unknown>) => (await box.mint({ kind: "service", principalId: "ann", label: "Acme", scopes: ["agents:read", "work:read", "chat:read"], view })).token;
  const none = await service({});
  assert.deepEqual((await read<Page<unknown>>("listAgents", none)).items, [], "a view that names nothing shows nothing");
  assert.deepEqual((await read<Page<unknown>>("listWork", none)).items, []);
  const everything = await service({ allAgents: true, allWork: true });
  assert.deepEqual((await read<Page<{ name: string }>>("listAgents", everything)).items.map(agent => agent.name), ["Writer"], "every agent Ann may reach: not Pat's");
  const held = await read<Page<Work>>("listWork", everything);
  assert.deepEqual(held.items.map(item => item.id).sort(), [ids.t1, ids.t2].sort(), "all work the view's agents hold: none nobody holds, none in Pat's box");
  assert.ok(held.items.every(item => item.description === undefined && item.conversationId === undefined), "no conversation text, nor a conversation to open, unless the view says so");
  assert.ok((await read<Page<{ note?: string }>>("listWorkHistory", everything, { id: ids.t2 })).items.every(change => change.note === undefined));
  const named = await service({ workIds: [ids.t1] });
  const namedWork = await read<Page<Work>>("listWork", named);
  assert.deepEqual(namedWork.items.map(item => item.id).sort(), [ids.t1, ids.t2].sort(), "named work comes with the work made for it");
  assert.ok(namedWork.items.every(item => item.agentId === undefined), "and without naming an agent its view does not");
  await assertRefusal(await box.call(op("getWork"), { token: named, id: ids.t4 }), "api-not-found", "work outside the view");
  const withText = await service({ allAgents: true, allWork: true, conversationText: true });
  const textual = await read<Work>("getWork", withText, { id: ids.t1 });
  assert.equal(textual.description, "Draft the plan for the December issue.");
  assert.equal((await box.call(op("listMessages"), { token: withText, id: textual.conversationId! })).status, 200, "with the text, its conversation opens");
});

/** Reads a server-sent event stream until `ready`, and gives each event's name, id and data. */
async function eventsUntilReady(answer: Response): Promise<{ event: string; id?: string; data: Record<string, unknown> }[]> {
  assert.equal(answer.status, 200);
  const reader = answer.body!.getReader();
  let text = "";
  while (!/event: ready\n/.test(text)) {
    const { done, value } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  await reader.cancel();
  return text.split("\n\n").filter(block => /^(id|event|data):/m.test(block)).map(block => {
    const field = (name: string) => new RegExp(`^${name}: (.*)$`, "m").exec(block)?.[1];
    return { event: field("event") ?? "message", ...(field("id") !== undefined ? { id: field("id")! } : {}), data: JSON.parse(field("data") ?? "{}") as Record<string, unknown> };
  });
}

test("credential sync keeps names with the request owner in a shared box, including replay of the old ledger", async t => {
  const box = await server(t);
  const tokenFor = async (principalId: string) => (await box.mint({ principalId, label: "fixture", scopes: ["work:decide"] })).token;
  const dee = await tokenFor("dee"), ivy = await tokenFor("ivy"), ann = await tokenFor("ann");
  const personal = "secret:FIXTURE_PRIVATE", unowned = "secret:FIXTURE_UNCLAIMED", retired = "secret:FIXTURE_RETIRED";
  type SyncItem = { id: string; seq: number; op: string };
  const secretItems = (items: SyncItem[]) => items.filter(item => item.id.startsWith("secret:"));
  const changes = async (token: string, since = 0) => {
    const response = await box.call(box.op("getChanges"), { token, query: `?since=${since}` });
    assert.equal(response.status, 200);
    const body = await response.json() as { items: SyncItem[]; reset: boolean };
    assert.equal(body.reset, false);
    return secretItems(body.items);
  };
  await changes(dee);
  const ledger = new ChangeLedger(join(box.home, "changes.jsonl"));
  const old = ledger.append({ type: "inbox", op: "upsert", id: personal, assigneeId: box.ids.writer });
  ledger.append({ type: "inbox", op: "delete", id: retired, assigneeId: box.ids.writer });
  const pending = new PersonWaits<SecretRequest>(join(box.home, "secret-requests.jsonl"));
  const request = { agentId: box.ids.writer, agentName: "Writer", description: "synthetic request", at: new Date().toISOString(), group: "fixture" };
  pending.ask({ ...request, waitId: "sr-private", id: "FIXTURE_PRIVATE", ...{ principalId: "ding:dee-staff", personId: "dee" } }); // asked in Dee's turn: the name it came under, and her roster id beside it
  pending.ask({ ...request, waitId: "sr-unclaimed", id: "FIXTURE_UNCLAIMED" });
  await box.restart();

  for (const [token, expected] of [[dee, [personal]], [ivy, []], [ann, [unowned]]] as const) {
    const listed = await changes(token);
    assert.deepEqual(listed.map(item => item.id), expected);
    assert.ok(listed.every(item => item.seq > old.seq), "an old record with no ownership proof is never shown");
    const replay = await eventsUntilReady(await box.call(box.op("streamEvents"), { token, headers: { "last-event-id": "0" } }));
    assert.deepEqual(replay.filter(item => item.event === "change" && String(item.data.id).startsWith("secret:")).map(item => item.data.id), expected);
  }
  const [current] = await changes(dee);
  const notification = (token: string, seq: number) => box.call(box.op("getNotification"), { token, id: String(seq) });
  assert.equal((await notification(dee, current!.seq)).status, 200);
  assert.equal((await notification(dee, old.seq)).status, 404, "an old sequence cannot resolve to the new request with the same name");
  for (const token of [ivy, ann]) assert.equal((await notification(token, current!.seq)).status, 404);

  const stream = await fetch(`${box.url()}/api/v1/events`, {
    headers: { authorization: `Bearer ${ann}` }, signal: AbortSignal.timeout(10_000),
  });
  const reader = stream.body!.getReader();
  let opening = "";
  while (!opening.includes("event: ready")) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false, "the Admin's stream opens");
    opening += new TextDecoder().decode(chunk.value);
  }
  new box.Principals().save(box.roster.map(person => person.id === "ann" ? { ...person, role: "driver" } : person));

  const dismissed = await box.call(box.op("answerInboxItem"), { token: dee, id: personal, body: { action: "dismiss" } });
  assert.equal(dismissed.status, 200, await dismissed.text());
  assert.deepEqual((await changes(dee, current!.seq)).map(item => [item.id, item.op]), [[personal, "delete"]]);
  assert.deepEqual(await changes(ivy, current!.seq), []);
  assert.ok((await reader.read()).done, "demotion closes the open stream before the next event");
  assert.deepEqual(await changes(ann), [], "the former Admin no longer sees unclaimed requests");
});

test("a phone away for more than the page's 512 live events, and across a restart, catches up exactly: what changed, once each, only what it may read, and no reset", async t => {
  const box = await server(t);
  const { ids } = box;
  const op = (id: string) => OPERATIONS.find(operation => operation.operationId === id) as Operation;
  // Without `chat:read` or `files:read`: the agents' own turns (a note on their work wakes them) write in their conversations, and the
  // plan handed over for t1 is told once t1 changes; neither is this test's.
  const dee = (await box.mint({ principalId: "dee", label: "phone", scopes: SCOPE_NAMES.filter(scope => scope !== "chat:read" && scope !== "files:read") })).token;
  type Changes = { items: { seq: number; type: string; id: string; op: string }[]; durableSeq: number; hasMore: boolean; reset: boolean };
  const changes = async (since: number, limit?: number): Promise<Changes> => {
    const answer = await box.call(op("getChanges"), { token: dee, query: `?since=${since}${limit !== undefined ? `&limit=${limit}` : ""}` });
    const body = await answer.json() as Changes;
    assert.equal(answer.status, 200, JSON.stringify(body));
    assert.deepEqual(problemsOf(body, SCHEMAS.Changes as Schema), [], "the documented shape: no title, no text, nothing but that it changed");
    return body;
  };
  /** Everything after `since`, page by page, as a phone would: each thing once (its newest change), and where to go on from. */
  const catchUp = async (since: number) => {
    const seen = new Map<string, number>();
    let at = since, pages = 0;
    for (;;) {
      const page = await changes(at, 2);
      assert.equal(page.reset, false, "no reset: the ledger still holds the gap");
      for (const item of page.items) seen.set(`${item.type}:${item.id}`, item.seq);
      assert.ok(page.durableSeq >= at);
      at = page.durableSeq; pages += 1;
      if (!page.hasMore) return { seen, at, pages };
    }
  };

  // The phone is up to date, then goes to sleep.
  const asleep = (await changes(0)).durableSeq;
  assert.ok(asleep > 0, "the agents and the seeded work are on the ledger");
  // The page's own cursor now: its 512-frame live ring is what is about to wrap.
  const pageCursor = (await fetch(`${box.url()}/api/me`, { headers: box.operator })).headers.get("x-lumen-event-cursor")!;

  // 600 changes while it sleeps: notes on Dee's two pieces of work, and on Pat's errand, which Dee may not read.
  const touched = [ids.t1, ids.t2, ids.t3];
  for (let n = 0; n < 600; n += 1) {
    const answer = await fetch(`${box.url()}/api/tasks/update`, { method: "POST", headers: box.operator, body: JSON.stringify({ id: touched[n % 3], note: `step ${n}` }) });
    assert.equal(answer.status, 200, await answer.text());
  }
  // The page's live replay has lost the gap: proof the phone could not have caught up from it.
  const page = await eventsUntilReadyOrReset(await fetch(`${box.url()}/api/events`, { headers: { ...box.operator, "last-event-id": pageCursor } }));
  assert.ok(page.includes('"type":"reset"'), "the page's 512-frame ring was wrapped");

  // The notes woke the agents, and their turns are part of what happened while the phone slept: every word written on work that
  // waits reaches its agent, however long its history (INV-2851). The server restarts once they have ended. A turn cut off by a
  // restart is taken up again afterwards as work of the host's own, which Dee may read too and which is not this test's.
  let still = 0;
  for (let tries = 0, asked = -1; tries < 1200 && still < 8; tries += 1) {
    const listed = await (await fetch(`${box.url()}/api/state`, { headers: box.operator })).json() as { agents: { running: boolean }[] };
    still = !listed.agents.some(agent => agent.running) && box.model.requests.length === asked ? still + 1 : 0;
    asked = box.model.requests.length;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(still >= 8, "the agents' turns ended before the restart");
  // The server restarts; the phone wakes after it.
  await box.restart();
  const fresh = await box.mint({ principalId: "dee", label: "after", scopes: ["work:read"] }); // the store came back too
  assert.ok(fresh.token.startsWith("lbxp_"));
  const after = await catchUp(asleep);
  assert.deepEqual([...after.seen.keys()].sort(), [`work:${ids.t1}`, `work:${ids.t2}`].sort(), "the two pieces of work Dee may read, once each; nothing of Pat's errand");
  assert.ok(after.pages > 1, "and it came in pages");
  // Work made after the restart follows on from where the phone now is, with a sequence that kept rising.
  const made = await fetch(`${box.url()}/api/tasks`, { method: "POST", headers: box.operator, body: JSON.stringify({ title: "After the restart", assigneeId: ids.writer }) }); // held by an agent in Dee's box, so Dee may read it
  const madeId = ((await made.json()) as { task?: { id: string }; id?: string }).task?.id;
  const next = await changes(after.at);
  assert.ok(next.items.some(item => item.type === "work" && item.id === madeId && item.seq > after.at), JSON.stringify(next.items));
  assert.deepEqual((await changes(next.durableSeq)).items, [], "and then nothing more");

  // The stream resumes from the same ledger: from where the phone slept, the same set, then ready at the newest position.
  const replay = await eventsUntilReady(await box.call(op("streamEvents"), { token: dee, headers: { "last-event-id": String(asleep) } }));
  const replayed = replay.filter(entry => entry.event === "change").map(entry => `${entry.data.type}:${entry.data.id}`);
  assert.deepEqual(new Set(replayed), new Set([`work:${ids.t1}`, `work:${ids.t2}`, `work:${madeId}`]));
  assert.equal(replayed.length, new Set(replayed).size, "each thing once");
  assert.ok(replay.every(entry => entry.event !== "change" || entry.id === String(entry.data.seq)), "an event's id is its record's seq");
  const ready = replay.at(-1)!;
  assert.deepEqual([ready.event, Number(ready.id)], ["ready", next.durableSeq]);

  // A position the ledger does not hold — from another installation, or past what is kept — is a reset, said the same way on both.
  const beyond = await changes(next.durableSeq + 1000);
  assert.deepEqual([beyond.reset, beyond.items.length, beyond.durableSeq], [true, 0, next.durableSeq]);
  const resetStream = await eventsUntilReady(await box.call(op("streamEvents"), { token: dee, headers: { "last-event-id": String(next.durableSeq + 1000) } }));
  assert.deepEqual(resetStream[0], { event: "reset", data: { durableSeq: next.durableSeq } });

  // Live: a change made while the stream is open arrives as it happens; one Dee may not read does not.
  const live = await box.call(op("streamEvents"), { token: dee });
  const reader = live.body!.getReader();
  let text = "";
  const until = async (pattern: RegExp) => { while (!pattern.test(text)) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); } };
  await until(/event: ready\n/);
  for (const id of [ids.t3, ids.t1]) await (await fetch(`${box.url()}/api/tasks/update`, { method: "POST", headers: box.operator, body: JSON.stringify({ id, note: "live" }) })).body?.cancel();
  await until(new RegExp(`"id":"${ids.t1}"`));
  await reader.cancel();
  assert.ok(!text.includes(`"id":"${ids.t3}"`), "Pat's errand changed and Dee was not told");
  // On disk: a sequence and the routing, never a title or a note.
  const ledger = readFileSync(join(box.home, "changes.jsonl"), "utf8");
  assert.ok(!ledger.includes("step ") && !ledger.includes("Plan the issue"), "no words of the work in the ledger");
});

/** The page's stream, read until its first data line: a reset, or a replay. */
async function eventsUntilReadyOrReset(answer: Response): Promise<string> {
  const reader = answer.body!.getReader();
  let text = "";
  while (!/data: /.test(text)) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); }
  await reader.cancel();
  return text;
}

test("a phone signs in through the organisation's door with PKCE or a page's pairing code, rotates its refresh token, and is ended — by reuse, by its person, by an Admin — with its stream closed at once and every step on the record without a token (INV-2214)", async t => {
  const box = await server(t, { door: true });
  const { op } = box;
  const post = (id: string, body: unknown, init: { token?: string; headers?: Record<string, string> } = {}) => box.call(op(id), { body, ...init });
  const json = async <T>(answer: Promise<Response> | Response, status = 200): Promise<T> => {
    const response = await answer, body = await response.json() as T;
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  };
  type Tokens = { deviceId: string; accessToken: string; refreshToken: string; scopes: string[] };
  const dee = (await box.mint({ principalId: "dee", label: "script", scopes: SCOPE_NAMES })).token;

  // The channels, named in the reader's language.
  assert.deepEqual((await json<{ items: unknown[] }>(box.call(op("listAuthProviders"), { headers: { "accept-language": "en" } }))).items, [{ id: "ding", type: "dingtalk", displayName: "DingTalk" }]);
  assert.deepEqual((await json<{ items: { displayName: string }[] }>(box.call(op("listAuthProviders"), { headers: { "accept-language": "zh-CN" } }))).items[0]!.displayName, "钉钉");

  // PKCE: the address the app opens is this server's door, and the browser comes back to the app with a code and the app's state.
  const first = await box.doorCode("union-dee");
  assert.equal(new URL(first.authorizationUrl).origin, "https://box.example.test");
  assert.deepEqual([first.location.protocol, first.location.searchParams.get("state")], ["lumenbox:", "app-state"]);
  const exchange = (code: string | undefined, codeVerifier: string, redirectUri: string | "omit" = REDIRECT) =>
    post("exchangeOAuthCode", { code, codeVerifier, ...(redirectUri !== "omit" ? { redirectUri } : {}), deviceName: "Dee's phone", platform: "ios" });
  // The redirectUri the sign-in started with must come back, exactly (RFC 6749 §4.1.3): absent is refused before the code is looked at.
  await assertRefusal(await exchange(first.code, first.verifier, "omit"), "api-param-invalid", "no redirectUri");
  const other = await box.doorCode("union-dee");
  await assertRefusal(await exchange(other.code, other.verifier, "lumenbox://oauth/elsewhere"), "auth-code-invalid", "another redirectUri spends the code and gets nothing");
  await assertRefusal(await exchange(first.code, randomBytes(32).toString("base64url")), "auth-code-invalid", "a verifier that is not the challenge's");
  await assertRefusal(await exchange(first.code, first.verifier), "auth-code-invalid", "and the code is spent by the wrong try: it works once");
  // A registered https app link is sent the code as the scheme is, and only it exchanges it; an unregistered one is refused at the start.
  const linked = await box.doorCode("union-dee", { redirectUri: APP_LINK });
  assert.deepEqual([linked.location.origin + linked.location.pathname, linked.location.searchParams.get("state")], [APP_LINK, "app-state"]);
  await assertRefusal(await exchange(linked.code, linked.verifier, REDIRECT), "auth-code-invalid", "the scheme's address does not exchange an app link's code");
  const relinked = await box.doorCode("union-dee", { redirectUri: APP_LINK });
  const viaLink = await json<{ tokens: Tokens }>(exchange(relinked.code, relinked.verifier, APP_LINK));
  await json(box.call(op("signOutDevice"), { token: viaLink.tokens.accessToken }));
  for (const redirectUri of [`${APP_LINK}/`, APP_LINK.replace("https://app.", "https://sub.app."), APP_LINK.replace("https:", "http:")]) {
    await assertRefusal(await post("startOAuth", { ...WELL_FORMED.startOAuth, redirectUri }), "auth-redirect-invalid", redirectUri);
  }
  assert.ok(box.logs.some(line => line.includes("AGENTBOX_APP_REDIRECTS: not an address is left out")), "the entry left out is named when the server starts");
  const opened = await fetch(`${box.base}${new URL(first.authorizationUrl).pathname}${new URL(first.authorizationUrl).search}`, { redirect: "manual" });
  assert.equal(opened.status, 400, "the start's address works once too");
  await opened.body?.cancel();

  const signedIn = await box.phone();
  assert.equal(signedIn.status, "authenticated");
  assert.match(signedIn.tokens.accessToken, /^lbxd_[0-9a-f]{64}$/);
  assert.match(signedIn.tokens.refreshToken, /^lbxr_[0-9a-f]{64}$/);
  assert.deepEqual(signedIn.tokens.scopes, SCOPE_NAMES.filter(scope => scope !== "desktop:control"), "everything but driving a desktop (docs/110 §4)");
  assert.deepEqual([signedIn.me.id, signedIn.me.credential.kind, signedIn.me.credential.id], ["dee", "device", signedIn.tokens.deviceId]);
  assert.equal((await json<{ credential: { kind: string } }>(box.call(op("getMe"), { token: signedIn.tokens.accessToken }))).credential.kind, "device");

  // Somebody the organisation has not let in: their request goes to the Admins, and no credential comes back.
  const bob = await box.doorCode("union-bob");
  const asked = await json<{ status: string; tokens?: unknown; message: string }>(exchange(bob.code, bob.verifier));
  assert.deepEqual([asked.status, asked.tokens], ["asked_to_join", undefined]);
  assert.match(asked.message, /管理员/, "in the reader's language");
  // Somebody outside the organisation: the app is told why, with no code at all.
  const outsider = await box.doorCode("union-zed");
  assert.deepEqual([outsider.code, outsider.location.searchParams.get("error"), outsider.location.searchParams.get("error_description")], [undefined, "access_denied", "not-a-member"]);

  // A refresh rotates: a new pair; the spent token again within 30 seconds ends nothing; a retry with its Idempotency-Key gets the same pair.
  const refresh = (refreshToken: string, key?: string) => post("refreshDeviceToken", { refreshToken }, key !== undefined ? { headers: { "idempotency-key": key } } : {});
  const rotated = await json<Tokens>(refresh(signedIn.tokens.refreshToken, "refresh-0001"));
  assert.notEqual(rotated.refreshToken, signedIn.tokens.refreshToken);
  assert.deepEqual(await json<Tokens>(refresh(signedIn.tokens.refreshToken, "refresh-0001")), rotated, "a lost answer, asked again with its key: the same pair");
  await assertRefusal(await refresh(signedIn.tokens.refreshToken), "refresh-superseded", "the other process lost the race");
  assert.equal((await box.call(op("getMe"), { token: rotated.accessToken })).status, 200, "and nothing ended");

  // A spent refresh token presented past those 30 seconds: two holders of one token. The device ends, for both of them.
  await assertRefusal(await refresh(box.reused.spent), "access-removed", "the copy");
  await assertRefusal(await refresh(box.reused.current), "access-removed", "and the device's own current token");
  await assertRefusal(await box.call(op("getMe"), { token: box.reused.access }), "access-removed", "and its access token, at once");

  // Pairing: a QR code on Dee's signed-in page; the code signs in once.
  const shown = await box.pairingCode();
  assert.match(shown.qrSvg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.match(shown.link, /^lumenbox:\/\/pair#server=https%3A%2F%2Fbox\.example\.test&code=[A-Za-z0-9_-]{43}$/);
  assert.ok(Date.parse(shown.expiresAt) - Date.now() <= 120_000, "two minutes");
  // What a scanned code is, before the person confirms: asked twice, it still works; then why it does not.
  type Described = { status: string; installation?: { mode: string; id: string; name: string }; account?: { name: string }; expiresInSeconds?: number; expiresAt?: string };
  const describe = (code: string) => json<Described>(post("describePairingCode", { code }));
  const here = (await json<{ installation: Described["installation"] }>(box.call(op("getMeta")))).installation;
  for (const time of ["first", "again"]) {
    const ready = await describe(shown.code);
    assert.deepEqual(ready, { status: "ready", installation: here, account: { name: "Dee" }, expiresInSeconds: ready.expiresInSeconds, expiresAt: shown.expiresAt.replace(/\.\d{3}Z$/, "Z") }, time);
    assert.ok(ready.expiresInSeconds! > 60 && ready.expiresInSeconds! <= 120, String(ready.expiresInSeconds));
  }
  const paired = await json<{ tokens: Tokens }>(post("pairDevice", { code: shown.code, deviceName: "Dee's tablet", platform: "ios" }));
  await assertRefusal(await post("pairDevice", { code: shown.code, deviceName: "again", platform: "ios" }), "pairing-code-invalid", "once");
  assert.deepEqual(await describe(shown.code), { status: "used" }, "a code that is over names neither the organisation nor the account");
  assert.deepEqual(await describe("never-shown-here"), { status: "unknown" });

  // Dee's devices; the one asking is marked.
  const listed = await json<{ items: { id: string; signInMethod: string; current: boolean }[] }>(box.call(op("listDevices"), { token: paired.tokens.accessToken }));
  assert.deepEqual(listed.items.map(device => [device.id, device.signInMethod, device.current]).slice(0, 2), [[paired.tokens.deviceId, "pairing", true], [signedIn.tokens.deviceId, "oauth", false]]);

  // A device deleted: its open stream ends at once (not at the next ping), and it is told to wipe what it kept.
  const stream = await box.call(op("streamEvents"), { token: rotated.accessToken });
  const reader = stream.body!.getReader();
  let text = "";
  while (!/event: ready\n/.test(text)) text += new TextDecoder().decode((await reader.read()).value);
  const deleted = Date.now();
  await json(box.call(op("deleteDevice"), { token: dee, id: signedIn.tokens.deviceId }));
  for (;;) { const { done } = await reader.read(); if (done) break; }
  assert.ok(Date.now() - deleted < 5_000, "the stream closed when the device ended");
  await assertRefusal(await box.call(op("getMe"), { token: rotated.accessToken }), "access-removed", "a deleted device");
  await assertRefusal(await refresh(rotated.refreshToken), "access-removed", "and its refresh token");
  await assertRefusal(await box.call(op("deleteDevice"), { token: dee, id: signedIn.tokens.deviceId }), "api-not-found", "deleted once");

  // A device signs itself out.
  const third = await box.phone();
  await json(box.call(op("signOutDevice"), { token: third.tokens.accessToken }));
  await assertRefusal(await box.call(op("getMe"), { token: third.tokens.accessToken }), "access-removed", "signed out");
  // An Admin takes the DingTalk sign-in from Dee: the device paired from it ends, and its open stream closes at once.
  const pairedStream = (await box.call(op("streamEvents"), { token: paired.tokens.accessToken })).body!.getReader();
  for (let seen = ""; !/event: ready\n/.test(seen);) seen += new TextDecoder().decode((await pairedStream.read()).value);
  const revoked = Date.now();
  assert.equal((await fetch(`${box.base}/api/principals/revoke-sign-in`, { method: "POST", headers: box.operator, body: JSON.stringify({ principalId: "dee", identity: "ding:dee-staff" }) })).status, 200);
  for (;;) { const { done } = await pairedStream.read(); if (done) break; }
  assert.ok(Date.now() - revoked < 5_000, "the stream closed when the sign-in was taken");
  await assertRefusal(await box.call(op("getMe"), { token: paired.tokens.accessToken }), "access-removed", "a device of a sign-in taken away");
  // A roster saved without one of Dee's sign-ins ends the devices made from it, as taking it does.
  const fifth = await json<{ tokens: Tokens }>(post("pairDevice", { code: (await box.pairingCode("feishu:ou_dee2")).code, deviceName: "Dee's tablet", platform: "android" }));
  const roster = new box.Principals().list().map(person => (person.id === "dee" ? { ...person, identities: person.identities.filter(identity => identity !== "feishu:ou_dee2") } : person));
  assert.equal((await fetch(`${box.base}/api/principals`, { method: "POST", headers: box.operator, body: JSON.stringify({ principals: roster }) })).status, 200);
  await assertRefusal(await box.call(op("getMe"), { token: fifth.tokens.accessToken }), "access-removed", "a device of a sign-in a roster save dropped");
  // Then an Admin removes Dee, and her last device — paired from her other sign-in — ends with her, as does a code shown a moment before.
  const fourth = await json<{ tokens: Tokens }>(post("pairDevice", { code: (await box.pairingCode("feishu:ou_dee")).code, deviceName: "Dee's laptop", platform: "macos" }));
  const shownBefore = await box.pairingCode("feishu:ou_dee");
  assert.equal((await fetch(`${box.base}/api/principals/remove`, { method: "POST", headers: box.operator, body: JSON.stringify({ principalId: "dee" }) })).status, 200);
  await assertRefusal(await box.call(op("getMe"), { token: fourth.tokens.accessToken }), "access-removed", "a removed person's device");
  await assertRefusal(await post("pairDevice", { code: shownBefore.code, deviceName: "late", platform: "ios" }), "pairing-code-invalid", "a code shown before the removal makes no device after it");
  assert.deepEqual(await describe(shownBefore.code), { status: "expired" }, "and says it is over, not whose it was or where");

  // On the record: who signed in which device, each rotation, each end and why — and no token anywhere.
  const ledger = readFileSync(join(box.home, "tokens.jsonl"), "utf8"), lines = ledger.trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
  const of = (id: string) => lines.filter(line => line.kind === "device" && line.id === id).map(line => [line.event, line.reason ?? line.method, line.by]);
  assert.deepEqual(of(signedIn.tokens.deviceId), [["minted", "oauth", "ding:dee-staff"], ["rotated", undefined, "dee"], ["revoked", "removed", "dee"]]);
  assert.deepEqual(of(box.reused.deviceId), [["revoked", "refresh-reuse", "refresh-reuse"]], "the family ended for a reuse");
  assert.deepEqual(of(third.tokens.deviceId).at(-1), ["revoked", "signed-out", "dee"]);
  assert.deepEqual(of(paired.tokens.deviceId), [["minted", "pairing", "dee"], ["revoked", "access-ended", "operator"]]);
  assert.deepEqual(of(fourth.tokens.deviceId), [["minted", "pairing", "dee"], ["revoked", "access-ended", "operator"]]);
  assert.deepEqual(of(fifth.tokens.deviceId), [["minted", "pairing", "dee"], ["revoked", "access-ended", "operator"]]);
  assert.ok(lines.some(line => line.event === "pairing-shown" && line.for === "dee" && line.by === "ding:dee-staff" && typeof line.signedInAt === "string"));
  const stored = readFileSync(join(box.home, "devices.json"), "utf8");
  for (const token of [signedIn.tokens.accessToken, signedIn.tokens.refreshToken, rotated.refreshToken, paired.tokens.accessToken, shown.code]) {
    assert.ok(!ledger.includes(token) && !stored.includes(token), "never a token or a code on disk");
  }
  assert.ok(!readFileSync(join(box.home, "client-api-idempotency.jsonl"), { encoding: "utf8", flag: "a+" }).includes("lbxr_"), "a replayed pair is kept in memory, never in the file");
  assert.match(readFileSync(join(box.home, "sign-ins.jsonl"), "utf8"), /"door":"client-api","outcome":"failed"[^\n]*"reason":"auth-code"/, "a code that did not work is a sign-in try");
});

test("minting a token or showing a pairing code needs a sign-in in the last ten minutes; an older session or one from before the field still reads the page (INV-2318)", async t => {
  const box = await server(t, { door: true });
  const { sessionKey, SESSION_COOKIE } = await import("../session.ts");
  const post = (path: string, cookie: string, body: unknown) => fetch(`${box.base}${path}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const mints: [string, unknown][] = [["/api/client-tokens", { scopes: ["work:read"] }], ["/api/mcp/tokens", { label: "ide" }], ["/api/devices/pairing", {}]];
  // A cookie from before the sign-in time was signed into it: `identity|epoch`, as the server signed one before.
  const payload = "ding:dee-staff|0";
  const legacy = `${SESSION_COOKIE}=${encodeURIComponent(`${payload}.${createHmac("sha256", sessionKey("t0k")).update(payload).digest("hex").slice(0, 32)}`)}`;
  for (const [cookie, what] of [[legacy, "a cookie with no sign-in time"], [box.session("ding:dee-staff", 11 * 60_000), "a sign-in eleven minutes ago"]] as const) {
    assert.equal((await fetch(`${box.base}/api/me`, { headers: { cookie } })).status, 200, `${what} reads the page`);
    for (const [path, body] of mints) {
      const refused = await post(path, cookie, body);
      const answer = await refused.json() as { code: string; error: string; signIn?: { href: string; channel?: string }[] };
      assert.deepEqual([refused.status, answer.code], [403, "sign-in-again"], `${what} mints nothing at ${path}`);
      // The panel that asked is told where to sign in as the same person and be back at it.
      if (path === "/api/devices/pairing") assert.deepEqual(answer.signIn, [{ href: "/auth/ding?next=%2F%3Fconnect%3Dphone", channel: answer.signIn?.[0]?.channel }]);
      assert.match(answer.error, /10/, "and says how recent");
    }
  }
  // An Admin whose sign-in is stale cannot launder it through an invite: an invite is a credential too, so making one
  // needs the same recent sign-in — for themselves, and for a new Admin — and so does a box's connection code.
  const staleAnn = box.session("ding:ann-staff", 11 * 60_000);
  assert.equal((await post("/api/client-tokens", staleAnn, { scopes: ["work:read"] })).status, 403);
  for (const body of [{ principalId: "ann" }, { role: "admin" }]) {
    const invite = await post("/api/channels/invite", staleAnn, body);
    const answer = await invite.json() as { code: string };
    assert.deepEqual([invite.status, answer.code], [403, "sign-in-again"], `an invite ${JSON.stringify(body)} from a stale sign-in`);
  }
  const connect = await post("/api/boxes/connect-codes", staleAnn, {});
  assert.deepEqual([connect.status, ((await connect.json()) as { code: string }).code], [403, "sign-in-again"], "a box's connection code from a stale sign-in");
  // Fresh, the invite works, and redeeming it is a sign-in of its own; what it was made with is on the record.
  assert.equal((await post("/api/people/invite-policy", staleAnn, { enabled: true })).status, 403);
  assert.equal((await post("/api/people/invite-policy", box.session("ding:ann-staff"), { enabled: true })).status, 200);
  const freshInvite = await post("/api/channels/invite", box.session("ding:ann-staff"), { principalId: "ann" });
  assert.equal(freshInvite.status, 200);
  const inviteLine = readFileSync(join(box.home, "tokens.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>).find(line => line.kind === "invite")!;
  assert.deepEqual([inviteLine.for, inviteLine.by, typeof inviteLine.signedInAt], ["ann", "ding:ann-staff", "string"], "the invite on the record, with the sign-in it relied on");
  const inviteCode = ((await freshInvite.json()) as { code: string }).code;
  assert.ok(!JSON.stringify(inviteLine).includes(inviteCode), "never the code");
  // Nor may a stale sign-in read a live invite's code off the people list: it would redeem into a fresh session.
  const listed = async (cookie: string) => JSON.stringify(await (await fetch(`${box.base}/api/people`, { headers: { cookie } })).json());
  assert.ok(!(await listed(staleAnn)).includes(inviteCode), "a stale sign-in sees the invite, not its code");
  const recent = box.session("ding:ann-staff");
  assert.ok(!(await listed(recent)).includes(inviteCode), "even a recent session cannot read back an admin code");
  const memberInvite = await post("/api/channels/invite", recent, { role: "viewer" });
  assert.equal(memberInvite.status, 200);
  const memberCode = ((await memberInvite.json()) as { code: string }).code;
  assert.ok(!(await listed(staleAnn)).includes(memberCode));
  assert.ok((await listed(recent)).includes(memberCode), "a recent session sees the ordinary member code");

  // Signed in again through the door: the new cookie carries the time, and the mint names it on the record.
  const entry = await fetch(`${box.base}/auth/ding?next=%2F%3Fconnect%3Dphone`, { redirect: "manual" });
  const state = new URL(entry.headers.get("location")!).searchParams.get("state")!;
  const back = await fetch(`${box.base}/auth/ding/callback?state=${state}&code=union-dee`, { redirect: "manual", headers: { cookie: entry.headers.getSetCookie()[0]!.split(";")[0]! } });
  assert.equal(back.headers.get("location"), "/?connect=phone", "back where the code is shown");
  const cookie = back.headers.getSetCookie()[0]!.split(";")[0]!;
  for (const [path, body] of mints) assert.equal((await post(path, cookie, body)).status, 200, `a fresh sign-in mints at ${path}`);
  const minted = readFileSync(join(box.home, "tokens.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { event: string; kind: string; by: string; signedInAt?: string }).filter(line => line.by === "ding:dee-staff");
  assert.deepEqual(minted.map(line => [line.event, line.kind]), [["minted", "personal"], ["minted", "side-door"], ["pairing-shown", "device"]]);
  assert.ok(minted.every(line => line.signedInAt !== undefined && Date.now() - Date.parse(line.signedInAt) < 60_000), "each names the sign-in it relied on");
  // The installation's own credential is not asked: the operator is the token holder, not a cookie somebody copied.
  assert.equal((await fetch(`${box.base}/api/client-tokens`, { method: "POST", headers: box.operator, body: JSON.stringify({ principalId: "dee", scopes: ["work:read"] }) })).status, 200);
});


test("decisions from a phone: the page's own inbox, an outside action allowed only with the device's step-up proof and never `always`, a draft edited and sent, a question answered, a close kept open, each recorded with the person and the device, and a wake-only push's words while the item still waits (INV-2214)", async t => {
  const box = await server(t, { door: true });
  const { op } = box;
  const read = async <T>(answer: Promise<Response>, status = 200): Promise<T> => { const response = await answer, body = await response.json() as T; assert.equal(response.status, status, JSON.stringify(body)); return body; };
  type Item = { id: string; kind: string; actions: string[]; stepUpRequired: boolean; approval?: { scopes: string[]; tier?: string }; question?: { conversation: string } };
  const inbox = async (token: string) => (await read<{ items: Item[] }>(box.call(op("listInbox"), { token }))).items;
  const phone = await box.keyedPhone();
  const script = (await box.mint({ principalId: "dee", label: "script", scopes: SCOPE_NAMES })).token;
  const viewer = (await box.mint({ principalId: "vic", label: "v", scopes: SCOPE_NAMES })).token;

  // What waits on Dee, as the page lists it: Pat's approval is in a box she may not enter, and the draft's consent is the draft.
  const items = await inbox(phone.token);
  assert.deepEqual(items.map(item => item.id).sort(), ["approval:ap-reach", "approval:ap-self", "outbox:dr-1", `question:${box.questionId}`].sort());
  const reach = items.find(item => item.id === "approval:ap-reach")!, self = items.find(item => item.id === "approval:ap-self")!;
  assert.deepEqual([reach.stepUpRequired, reach.approval?.tier, self.stepUpRequired, self.approval?.tier], [true, "reach", false, "self"], "the gate's own tiers decide the step-up");
  assert.deepEqual(items.find(item => item.kind === "outbox")!.stepUpRequired, true, "a draft goes outside the box");
  // Paging: a cursor names the item it stopped at; answered meanwhile, the cursor is refused rather than the list restarting.
  const first = await read<{ items: Item[]; nextCursor?: string }>(box.call(op("listInbox"), { token: phone.token, query: "?limit=1" }));
  assert.equal(first.items[0]!.id, "outbox:dr-1", "what stops work comes first");
  assert.deepEqual(await inbox(viewer), [], "the decision inbox asks nothing of read-only viewers");
  // A push's words carry what the inbox says to act on the item and where it opens, field for field and absent where the inbox's
  // is, for each caller (INV-2704): the phone needs no second request. Pat's item is no more Dee's here than there.
  const acting = ["actions", "stepUpRequired", "agentId", "agentName", "conversationId", "workId"] as const;
  for (const item of items) {
    const words = await read<Record<string, unknown>>(box.call(op("getNotification"), { token: phone.token, id: String(await box.inboxSeq(phone.token, item.id)) }));
    const listed = item as unknown as Record<string, unknown>;
    assert.deepEqual(acting.map(field => words[field]), acting.map(field => listed[field]), `${item.id}: as the inbox says`);
  }

  // An outside action: a script cannot allow it, `always` is never granted, a wrong proof is refused, the right one allows it.
  const allow = (token: string, body: Record<string, unknown>) => box.call(op("decideApproval"), { token, id: "ap-reach", body: { decision: "allow", ...body } });
  await assertRefusal(await allow(script, { scope: "once" }), "step-up-required", "a token with no step-up key");
  await assertRefusal(await allow(phone.token, { scope: "always", stepUp: phone.proof("ap-reach", "allow:always") }), "approval-always-refused", "always, even with a proof");
  await assertRefusal(await allow(phone.token, { scope: "session", stepUp: phone.proof("ap-reach", "allow:once") }), "step-up-invalid", "a proof for another decision");
  await assertRefusal(await allow(phone.token, { scope: "once", stepUp: { keyId: "key-2", signature: phone.proof("ap-reach", "allow:once").signature } }), "step-up-invalid", "another key's name");
  assert.deepEqual((await read<{ outcome: string }>(allow(phone.token, { scope: "session", stepUp: phone.proof("ap-reach", "allow:session") }))).outcome, "allowed");
  await assertRefusal(await allow(phone.token, { scope: "session", stepUp: phone.proof("ap-reach", "allow:session") }), "api-not-found", "answered once: the same proof again is nothing");
  // An action that stays in the box needs no proof; refusing never does.
  assert.equal((await read<{ outcome: string }>(box.call(op("decideApproval"), { token: script, id: "ap-self", body: { decision: "deny", reason: "wrong file" } }))).outcome, "denied");
  await assertRefusal(await box.call(op("decideApproval"), { token: phone.token, id: "ap-pat", body: { decision: "deny" } }), "api-not-found", "Pat's approval is not Dee's to know of");

  // The draft, edited: the proof covers the words that will go.
  const words = "The December issue is out — with the blue cover.";
  const digest = createHash("sha256").update(words).digest("base64url");
  await assertRefusal(await box.call(op("answerInboxItem"), { token: phone.token, id: "outbox:dr-1", body: { action: "edit", body: words, stepUp: phone.proof("outbox:dr-1", "edit", createHash("sha256").update("other words").digest("base64url")) } }), "step-up-invalid", "a proof for other words");
  // A wake-only push for the draft, while it waits: its words come from here, for Dee.
  const seq = await box.inboxSeq(phone.token, "outbox:dr-1");
  const pushed = await read<{ itemId: string; kind: string; title: string; actions?: string[]; stepUpRequired?: boolean }>(box.call(op("getNotification"), { token: phone.token, id: String(seq) }));
  assert.deepEqual([pushed.itemId, pushed.kind, pushed.actions, pushed.stepUpRequired], ["outbox:dr-1", "outbox", ["approve", "edit", "reject"], true]);
  // Pat's approval, in Pat's own box: Dee is not told of its change, and its seq gives Dee no words.
  const patSeq = await box.inboxSeq((await box.mint({ principalId: "pat", label: "pat", scopes: SCOPE_NAMES })).token, "approval:ap-pat");
  const deeChanges = await read<{ items: { type: string; id: string }[] }>(box.call(op("getChanges"), { token: phone.token, query: "?since=0&limit=1000" }));
  assert.ok(!deeChanges.items.some(item => item.id === "approval:ap-pat"), "not in Dee's changes");
  await assertRefusal(await box.call(op("getNotification"), { token: phone.token, id: String(patSeq) }), "api-not-found", "a seq for what does not wait on Dee: no words");
  assert.equal((await read<{ outcome: string }>(box.call(op("answerInboxItem"), { token: phone.token, id: "outbox:dr-1", body: { action: "edit", body: words, stepUp: phone.proof("outbox:dr-1", "edit", digest) } }))).outcome, "edited");
  await assertRefusal(await box.call(op("getNotification"), { token: phone.token, id: String(seq) }), "api-not-found", "answered: the push says nothing more");
  await assertRefusal(await box.call(op("listInbox"), { token: phone.token, query: `?limit=1&cursor=${first.nextCursor}` }), "api-cursor-invalid", "the cursor's item was answered");

  // The question, answered in words: it no longer waits on Dee.
  assert.equal((await read<{ outcome: string }>(box.call(op("answerInboxItem"), { token: phone.token, id: `question:${box.questionId}`, body: { action: "answer", text: "The blue one." } }))).outcome, "answered");
  // The close proposal, refused.
  assert.equal((await read<{ outcome: string }>(box.call(op("decideWork"), { token: phone.token, id: box.ids.t1, body: { decision: "keep-open", note: "The photographs are missing." } }))).outcome, "kept-open");
  assert.deepEqual((await inbox(phone.token)).map(item => item.id), [], "nothing waits on Dee now");

  // On the record: who answered, with which device; the edited words on the draft.
  const policy = readFileSync(join(box.home, "policy.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
  const granted = policy.find(line => line.kind === "approval-granted-session" && line.id === "ap-reach")!;
  assert.equal(granted.by, `user:dee device:${phone.deviceId}`, "for this session, by Dee, from this device");
  assert.match(String(policy.find(line => line.kind === "approval-denied" && line.id === "ap-self")?.by), /^user:dee token:tok_/);
  assert.match(String(policy.find(line => line.kind === "approval-granted" && line.id === "ap-draft")?.by), new RegExp(`^user:dee device:${phone.deviceId}$`));
  assert.match(readFileSync(join(box.home, "outbox-drafts.jsonl"), "utf8"), /"decision":"approved"[^\n]*"body":"The December issue is out — with the blue cover."/);
});

test("the page's Needs you and /api/v1/inbox are one list for the same person: only what needs them, each saying what silence does; the rest is to read on both (INV-2738)", async t => {
  const box = await server(t, { door: true });
  type Listed = AttentionItem & { decision: boolean };
  // A driver and an Admin, each signed in on the page and holding a token: what the server lists beside the board counts for both.
  for (const [principalId, identity] of [["dee", "ding:dee-staff"], ["ann", "ding:ann-staff"]] as const) {
    const token = (await box.mint({ principalId, label: "parity", scopes: SCOPE_NAMES })).token;
    const { mine, unread } = await (await fetch(`${box.base}/api/attention`, { headers: { cookie: box.session(identity) } })).json() as { mine: Listed[]; unread: Listed[] };
    const list = async (query = "") => ((await (await box.call(box.op("listInbox"), { token, query })).json()) as { items: { id: string; decision: boolean; ifIgnored?: string }[] }).items;
    const needs = await list(), everything = await list("?include=information");
    assert.deepEqual(needs.map(item => item.id).sort(), mine.map(itemIdOf).sort(), `${principalId}: the same items need them on the page and on a phone`);
    assert.deepEqual(everything.map(item => item.id).sort(), [...mine, ...unread].map(itemIdOf).sort(), `${principalId}: and the same are to read`);
    assert.ok(mine.length > 0 && mine.every(item => item.decision === true && item.ignored !== undefined), `${principalId}: each says what happens if they do nothing`);
    assert.ok(needs.every(item => item.decision && (item.ifIgnored ?? "").trim() !== ""), `${principalId}: on the phone too`);
    assert.ok(unread.every(item => item.decision === false) && everything.filter(item => !item.decision).length === unread.length);
  }
  // Dee's close proposal closes by itself: hers to read, with its default, never under what needs her.
  const dee = (await box.mint({ principalId: "dee", label: "check", scopes: SCOPE_NAMES })).token;
  const told = ((await (await box.call(box.op("listInbox"), { token: dee, query: "?include=information" })).json()) as { items: { id: string; decision: boolean; ifIgnored?: string }[] }).items;
  assert.deepEqual(told.filter(item => !item.decision).map(item => [item.id, /^It closes at /.test(item.ifIgnored ?? "")]), [[`close-proposal:${box.ids.t1}`, true]]);
});

test("the page and /api/v1 say the same of where each piece of work stands, for the same person: its stage, why it waits and what ends that, how its wait ended, and whether it waits on them (INV-2709, INV-2750)", async t => {
  const box = await server(t);
  type PageTask = { id: string; stage?: string; reading?: { displayState?: string; activity?: string; blocker?: { kind: string; endsWhen: string } }; receipt?: { what: string } };
  type Standing = { id: string; displayState?: string; activity?: string; stage?: string; needsPerson?: boolean; waitReason?: string; waitEndsWhen?: string; settled?: string; waitsOnMe: boolean; waitKind?: string };
  const owedTo: Record<string, string[]> = {}, pageGroups: Record<string, { you: string[]; others: string[] }> = {};
  for (const [principalId, identity] of [["dee", "ding:dee-staff"], ["ann", "ding:ann-staff"]] as const) {
    const token = (await box.mint({ principalId, label: "stage", scopes: SCOPE_NAMES })).token;
    const page = new Map(((await (await fetch(`${box.base}/api/tasks`, { headers: { cookie: box.session(identity) } })).json()) as { tasks: PageTask[] }).tasks.map(task => [task.id, task]));
    // The page's "waiting on you" for this person: an item on the work's row, or a question listed as itself naming the work it was asked on.
    const { mine } = await (await fetch(`${box.base}/api/attention`, { headers: { cookie: box.session(identity) } })).json() as { mine: { kind: string; ref: string; tasks?: string[] }[] };
    const marked = new Map(mine.flatMap(item => (item.tasks ?? []).map(ref => [ref, item.kind] as const)).concat(mine.map(item => [item.ref, item.kind] as const)));
    const work = ((await (await box.call(box.op("listWork"), { token })).json()) as { items: Standing[] }).items;
    assert.ok(work.length > 0, principalId);
    for (const item of work) {
      const shown = page.get(item.id);
      assert.ok(shown !== undefined, `${principalId}: ${item.id} is on the page too`);
      assert.ok(item.displayState && item.activity);
      assert.deepEqual([item.displayState, item.activity], [shown.reading?.displayState, shown.reading?.activity]);
      assert.deepEqual([item.stage, item.waitReason, item.waitEndsWhen, item.settled], [shown.stage, shown.reading?.blocker?.kind, shown.reading?.blocker?.endsWhen, shown.receipt?.what], `${principalId}: ${item.id}`);
      assert.equal(item.needsPerson, item.stage!.startsWith("person/"));
      assert.deepEqual([item.waitsOnMe, item.waitKind], [marked.has(item.id), marked.get(item.id)], `${principalId}: ${item.id} waits on them on both, for the same thing`);
    }
    owedTo[principalId] = work.filter(item => item.waitsOnMe).map(item => `${item.id}:${item.waitKind}`);
    // The work view's sections, as the page draws them for this person from what it loads (next-views-ui.ts), in All work and in
    // System work: "Waiting on you" is `?waitsOnMe=true`, exactly; work that needs somebody else is "Not waiting on you" (INV-2773).
    const section: Record<string, string[]> = { you: [], others: [] };
    for (const records of ["user", "internal"]) {
      const rows = ((await (await fetch(`${box.base}/api/tasks/list?records=${records}&limit=100`, { headers: { cookie: box.session(identity) } })).json()) as { tasks: { id: string; status: string; reading?: { phase: string } }[] }).tasks;
      const groups = nextLogic.nextWorkGroups(rows, mine);
      for (const name of ["you", "others"]) section[name]!.push(...groups[name]!.map(row => row.id));
    }
    const owed = ((await (await box.call(box.op("listWork"), { token, query: "?waitsOnMe=true" })).json()) as { items: Standing[] }).items.map(item => item.id);
    assert.deepEqual(section.you!.sort(), owed.sort(), `${principalId}: the page's "Waiting on you" is what /api/v1 says waits on them`);
    pageGroups[principalId] = { you: section.you!, others: section.others!.sort() };
  }
  // The Writer's open question in the plan's conversation was put to Dee: the plan waits on her, on both, and on nobody else (INV-2750).
  assert.deepEqual(owedTo, { dee: [`${box.ids.t1}:question`], ann: [] });
  // The lead story is blocked with nothing to choose: it needs somebody, and is under nobody's "Waiting on you"; the plan is not Ann's.
  assert.deepEqual(pageGroups, { dee: { you: [box.ids.t1], others: [box.ids.t2] }, ann: { you: [], others: [box.ids.t1, box.ids.t2].sort() } });
  // Dee's three: a question waits on the plan, the lead story is blocked with nothing to choose, nobody has started the photographer.
  const dee = (await box.mint({ principalId: "dee", label: "stages", scopes: SCOPE_NAMES })).token;
  const stages = ((await (await box.call(box.op("listWork"), { token: dee })).json()) as { items: Standing[] }).items.map(item => [item.id, item.stage]).sort();
  assert.deepEqual(stages, [[box.ids.t1, "person/answer"], [box.ids.t2, "person/blocked"], [box.ids.t4, "working/queued"]].sort());
  const inbox = async (query = "") => (await (await box.call(box.op("listInbox"), { token: dee, query })).json() as { items: { id: string; decision: boolean; actions: string[] }[] }).items;
  const question = `question:${box.questionId}`;
  assert.ok((await inbox()).some(item => item.id === question), "the driver can answer the same question from their inbox");
  const seq = await box.inboxSeq(dee, question);
  new box.Principals().save(box.roster.map(person => person.id === "dee" ? { ...person, role: "viewer" } : person));
  const downgraded = await (await fetch(`${box.base}/api/attention`, { headers: { cookie: box.session("ding:dee-staff") } })).json() as { mine: AttentionItem[]; unread: AttentionItem[] };
  assert.deepEqual(downgraded.mine, [], "the same question no longer asks a read-only requester to act");
  const owedToViewer = await (await box.call(box.op("listWork"), { token: dee, query: "?waitsOnMe=true" })).json() as { items: Standing[] };
  assert.deepEqual(owedToViewer.items, []);
  assert.deepEqual(await inbox(), [], "the viewer is not asked to decide in the client inbox either");
  const info = (await inbox("?include=information")).find(item => item.id === question);
  assert.deepEqual([info?.decision, info?.actions], [false, []], "the existing question is still readable, not answerable");
  assert.equal(downgraded.unread.find(item => itemIdOf(item) === question)?.decision, false);
  const notice = await (await box.call(box.op("getNotification"), { token: dee, id: String(seq) })).json() as { itemId: string; actions: string[] };
  assert.deepEqual([notice.itemId, notice.actions], [question, []], "existing notifications still open without answer actions");
  const viewerWork = (await (await box.call(box.op("listWork"), { token: dee })).json() as { items: Standing[] }).items.find(item => item.id === box.ids.t1);
  assert.deepEqual([viewerWork?.stage, viewerWork?.waitsOnMe, viewerWork?.waitKind], ["person/answer", false, undefined], "the underlying wait is still readable");
});
