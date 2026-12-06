/**
 * The inbox, narrowed and answered in a batch (INV-2535), on a real server (testing/contract-world.test.ts): filters a client
 * that sends none never notices, a cursor good only for the filters it came with, and low-risk approvals allowed together —
 * each named with what the client was shown, each refused on its own, each its own line in the gate's record.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OPERATIONS, SCOPE_NAMES, type Operation } from "./schema.ts";
import { assertRefusal, server } from "./testing/contract-world.test.ts";

const op = (id: string) => OPERATIONS.find(operation => operation.operationId === id) as Operation;
type Item = { id: string; kind: string; title: string; decision: boolean; agentId?: string; approval?: { fingerprint: string } };
type Page = { items: Item[]; nextCursor?: string };

test("GET /inbox narrowed by agent, kind, decision and words; with none, the list and its cursor are what they were", async t => {
  const box = await server(t);
  const dee = (await box.mint({ principalId: "dee", label: "dee", scopes: SCOPE_NAMES })).token;
  const page = async (query: string): Promise<Page> => {
    const answer = await box.call(op("listInbox"), { token: dee, query });
    const body = await answer.json() as Page;
    assert.equal(answer.status, 200, JSON.stringify(body));
    return body;
  };
  const ids = (found: Page) => found.items.map(item => item.id);
  const all = await page("?include=information");
  assert.deepEqual(ids(await page("?kind=approval")), all.items.filter(item => item.kind === "approval").map(item => item.id));
  assert.deepEqual(ids(await page(`?agentId=${box.ids.writer}&kind=outbox`)), ["outbox:dr-1"]);
  assert.deepEqual(ids(await page("?agentId=no-such-agent")), []);
  assert.deepEqual(ids(await page("?decision=false")), all.items.filter(item => !item.decision).map(item => item.id), "only what is to read, `include` or not");
  assert.ok((await page("?decision=false")).items.length > 0, "Dee has something only to read: the close proposal");
  assert.deepEqual(ids(await page("?decision=true&include=information")), all.items.filter(item => item.decision).map(item => item.id));
  assert.deepEqual(ids(await page("?q=NEWSLETTER")).sort(), ["approval:ap-reach", "outbox:dr-1"], "words, in any case: the draft's title, the approval's detail");
  await assertRefusal(await box.call(op("listInbox"), { token: dee, query: "?kind=not-a-kind" }), "api-param-invalid", "a kind this server does not list");

  // Pages under one filter go on from where they stopped; a cursor from another filter, or none, is refused.
  const first = await page("?kind=approval&limit=1");
  assert.ok(first.nextCursor !== undefined);
  assert.deepEqual([...ids(first), ...ids(await page(`?kind=approval&limit=1&cursor=${first.nextCursor}`))], ids(await page("?kind=approval")));
  await assertRefusal(await box.call(op("listInbox"), { token: dee, query: `?limit=1&cursor=${first.nextCursor}` }), "api-cursor-invalid", "a filtered cursor, unfiltered");
  // With no filter the cursor is the one an older client holds.
  const plain = await page("?limit=1");
  assert.equal(JSON.parse(Buffer.from(plain.nextCursor!, "base64url").toString("utf8")).f, "inbox");
  await assertRefusal(await box.call(op("listInbox"), { token: dee, query: `?kind=approval&cursor=${plain.nextCursor}` }), "api-cursor-invalid", "an unfiltered cursor, filtered");
});

test("POST /inbox/allow allows each named low-risk approval the client was shown, and refuses each other one on its own", async t => {
  const box = await server(t);
  const token = async (principalId: string) => (await box.mint({ principalId, label: principalId, scopes: SCOPE_NAMES })).token;
  const [dee, vic] = [await token("dee"), await token("vic")];
  const allow = (who: string, items: unknown[]) => box.call(op("allowInboxItems"), { token: who, body: { items } });
  type Result = { results: { id: string; outcome: string; refusal?: string }[] };
  const answered = async (answer: Response) => { const body = await answer.json() as Result; assert.equal(answer.status, 200, JSON.stringify(body)); return body.results; };
  const inbox = (await (await box.call(op("listInbox"), { token: dee })).json() as Page).items;
  const self = inbox.find(item => item.id === "approval:ap-self")!, reach = inbox.find(item => item.id === "approval:ap-reach")!;

  await assertRefusal(await allow(vic, [{ id: self.id, fingerprint: self.approval!.fingerprint }]), "api-role-needed", "a viewer allows nothing");
  await assertRefusal(await allow(dee, []), "api-param-invalid", "nothing named: no batch by filter");
  await assertRefusal(await allow(dee, [{ id: self.id }]), "api-param-invalid", "each with what was shown of it");
  await assertRefusal(await allow(dee, [{ id: self.id, fingerprint: "x" }, { id: self.id, fingerprint: "x" }]), "api-param-invalid", "no id twice");

  // Refused one by one, with nothing done: changed since it was shown, `always`, a scope it does not offer.
  assert.deepEqual(await answered(await allow(dee, [{ id: self.id, fingerprint: "fp-something-else" }])), [{ id: self.id, outcome: "refused", refusal: "changed" }]);
  assert.deepEqual(await answered(await allow(dee, [{ id: self.id, fingerprint: self.approval!.fingerprint, scope: "always" }])), [{ id: self.id, outcome: "refused", refusal: "always-refused" }]);
  assert.deepEqual(await answered(await allow(dee, [{ id: self.id, fingerprint: self.approval!.fingerprint, scope: "forever" }])), [{ id: self.id, outcome: "refused", refusal: "scope-invalid" }]);

  // Mixed: what needs a step-up and Pat's (not Dee's to know of) are refused, and the low-risk one is allowed all the same.
  assert.deepEqual(await answered(await allow(dee, [
    { id: reach.id, fingerprint: reach.approval!.fingerprint }, { id: "approval:ap-pat", fingerprint: "fp-ap-pat" }, { id: self.id, fingerprint: self.approval!.fingerprint },
  ])), [
    { id: reach.id, outcome: "refused", refusal: "step-up-required" }, { id: "approval:ap-pat", outcome: "refused", refusal: "not-found" }, { id: self.id, outcome: "allowed" },
  ]);
  assert.deepEqual(await answered(await allow(dee, [{ id: self.id, fingerprint: self.approval!.fingerprint }])), [{ id: self.id, outcome: "refused", refusal: "not-found" }], "allowed once");

  // The gate's record: one line for the one allowed, naming Dee and her credential; nothing for the others.
  const policy = readFileSync(join(box.home, "policy.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
  const lines = policy.filter(line => typeof line.kind === "string" && /^approval-(granted|denied)/.test(line.kind) && line.id !== "ap-done");
  assert.deepEqual(lines.map(line => line.id), ["ap-self"]);
  assert.match(String(lines[0]!.by), /^user:dee token:tok_/);
});
