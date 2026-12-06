/**
 * What became of what waited on a person (INV-2707), against a real server: an answer from a phone, the page, a chat and the
 * host each reads in `/api/v1` as the Mac's dock reads it — the consent lines of the conversation (`GET /api/transcript`) and a
 * card's settled line (`GET /api/tasks/list`) — seen by those who reach it and nobody else, the person's words only with
 * conversation text, and paged by `since` with nothing twice and nothing skipped, a receipt recorded late included.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { problemsOf } from "./routes.ts";
import { SCHEMAS, SCOPE_NAMES, type Schema } from "./schema.ts";
import { server, assertRefusal } from "./testing/contract-world.test.ts";

type Receipt = {
  id: string; itemId: string; kind: string; outcome: string; at: string; workId?: string; agentId?: string; title?: string; text?: string; files?: { name: string }[];
  by: { kind: string; name?: string; you?: boolean; door?: string; deviceId?: string };
  approval?: { id: string; decision: string; detail?: string; reason?: string };
};
type Page = { items: Receipt[]; durableSeq: number; hasMore: boolean; reset: boolean };
const second = (at: string) => new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");

async function world(t: Parameters<typeof server>[0]) {
  const box = await server(t);
  const page = async (token: string, since = 0, limit?: number): Promise<Page> => {
    const answer = await box.call(box.op("listInboxReceipts"), { token, query: `?since=${since}${limit !== undefined ? `&limit=${limit}` : ""}` });
    const body = await answer.json() as Page;
    assert.equal(answer.status, 200, JSON.stringify(body));
    assert.deepEqual(problemsOf(body, SCHEMAS.InboxReceiptPage as Schema), [], "the documented shape, and nothing else");
    return body;
  };
  const all = async (token: string) => (await page(token, 0, 100)).items;
  /** Writes into the gate's own record, as a chat door's answer and the host's expiry write it (approval-answer.ts, approval-wait.ts). */
  const gate = (...lines: Record<string, unknown>[]) => appendFileSync(join(box.home, "policy.jsonl"), lines.map(line => `${JSON.stringify(line)}\n`).join(""));
  const asked = (id: string, description: string, at = new Date()) => ({ at: at.toISOString(), kind: "approval-requested", id, fingerprint: `fp-${id}`, agentId: box.ids.writer, description });
  return { box, page, all, gate, asked };
}

test("an answer from a phone, the page, a chat and the host reads as the dock reads it", async t => {
  const { box, all, gate, asked } = await world(t);
  const { ids } = box;
  const phone = await box.keyedPhone("ding:dee-staff");
  const dee = `${box.session("ding:dee-staff")}`;

  // A phone allows one, the page refuses another with a reason, a chat allows one for the session, the host lets one lapse.
  const allowed = await box.call(box.op("decideApproval"), { token: phone.token, id: "ap-reach", body: { decision: "allow", scope: "once", stepUp: phone.proof("ap-reach", "allow:once") } });
  assert.equal(allowed.status, 200, await allowed.text());
  const refused = await fetch(`${box.base}/api/deny`, { method: "POST", headers: { cookie: dee, "content-type": "application/json" }, body: JSON.stringify({ id: "ap-self", reason: "Keep the old name." }) });
  assert.equal(refused.status, 200, await refused.text());
  gate(asked("ap-chat", "post the cover to the team"), { at: new Date().toISOString(), kind: "approval-granted-session", id: "ap-chat", by: "user:dee channel:feishu:ou_dee" });
  gate(asked("ap-late", "rename the folder"), { at: new Date().toISOString(), kind: "approval-expired", id: "ap-late", by: "host", reason: "nobody answered in time" });
  // On work: the Writer's request on t2, answered on the page in words, then counted as done from the phone.
  const said = await fetch(`${box.base}/api/tasks/update`, { method: "POST", headers: { cookie: dee, "content-type": "application/json" }, body: JSON.stringify({ id: ids.t2, note: "Use the stock photos." }) });
  assert.equal(said.status, 200, await said.text());
  const board = async () => ((await (await fetch(`${box.base}/api/tasks/list?ids=${ids.t2}`, { headers: { cookie: dee } })).json()) as { tasks: { id: string; receipt?: { what: string; by: string; at: string; text?: string } }[] }).tasks;
  const rows = await board(); assert.ok(rows.some(row => row.id === ids.t2), JSON.stringify(rows.map(row => [row.id, row.receipt])));
  const answeredCard = rows.find(row => row.id === ids.t2)!.receipt!;

  const receipts = await all(phone.token);
  const ofWork = receipts.filter(receipt => receipt.workId === ids.t2);
  assert.deepEqual(ofWork.map(receipt => [receipt.kind, receipt.itemId, receipt.outcome, receipt.at, receipt.text, receipt.by]), [
    ["question", `question:task:${ids.t2}`, "answered", second(answeredCard.at), answeredCard.text, { kind: "person", name: "Dee", you: true }],
  ], "the card's own line: answered, by Dee, at the card's time, in her words — and no door its record does not name");
  const done = await box.call(box.op("decideWork"), { token: phone.token, id: ids.t2, body: { decision: "done" } });
  assert.equal(done.status, 200, await done.text());
  const doneCard = (await board()).find(row => row.id === ids.t2)!.receipt!;
  assert.equal(doneCard.what, "accepted");
  const later = (await all(phone.token)).filter(receipt => receipt.workId === ids.t2);
  assert.deepEqual(later.map(receipt => [receipt.outcome, receipt.at]), [["answered", second(answeredCard.at)], ["done", second(doneCard.at)]], "each answer its own receipt; the newest is the card's");
  assert.equal(later[0]!.id, ofWork[0]!.id, "an answer's receipt keeps its id");

  // Approvals: what the conversation's consent lines say, for the same reader.
  const thread = await (await fetch(`${box.base}/api/transcript?sent=1&requests=1&agent=${ids.writer}&conversation=main`, { headers: { cookie: dee } })).json() as { kind: string; id: string; at: string; decision: string; detail: string; by: { door: string; name?: string; you?: true } }[];
  const lines = thread.filter(entry => entry.kind === "consent");
  assert.deepEqual(lines.map(line => line.id).sort(), ["ap-chat", "ap-late", "ap-reach", "ap-self"]);
  const byApproval = new Map((await all(phone.token)).filter(receipt => receipt.approval !== undefined).map(receipt => [receipt.approval!.id, receipt]));
  for (const line of lines) {
    const receipt = byApproval.get(line.id)!;
    assert.equal(receipt.approval!.decision, line.decision, line.id);
    assert.equal(receipt.approval!.detail, line.detail, line.id);
    assert.equal(receipt.at, second(line.at), line.id);
    const { kind: _kind, deviceId: _device, ...by } = receipt.by;
    assert.deepEqual(by, line.by, `${line.id}: who and through which door, as the line says it`);
  }
  assert.deepEqual([byApproval.get("ap-reach")!.outcome, byApproval.get("ap-reach")!.by], ["allowed", { kind: "person", door: "phone", name: "Dee", you: true, deviceId: phone.deviceId }]);
  assert.deepEqual([byApproval.get("ap-self")!.outcome, byApproval.get("ap-self")!.by.door, byApproval.get("ap-self")!.approval!.reason], ["denied", "web", "Keep the old name."]);
  assert.deepEqual([byApproval.get("ap-chat")!.outcome, byApproval.get("ap-chat")!.approval!.decision, byApproval.get("ap-chat")!.by.door], ["allowed", "session", "feishu"]);
  assert.deepEqual([byApproval.get("ap-late")!.outcome, byApproval.get("ap-late")!.by], ["expired", { kind: "host", door: "host" }]);
  assert.deepEqual(byApproval.get("ap-reach")!.itemId, "approval:ap-reach", "the item `GET /inbox` listed");

  // One by its id, as the list has it; and `/changes` says each came, with its work.
  const one = await box.call(box.op("getInboxReceipt"), { token: phone.token, id: later[1]!.id });
  assert.deepEqual(await one.json(), later[1]);
  const changes = await (await box.call(box.op("getChanges"), { token: phone.token, query: "?since=0&limit=1000" })).json() as { items: { type: string; id: string; workId?: string }[] };
  const told = changes.items.filter(item => item.type === "receipt");
  assert.deepEqual(told.map(item => item.id).sort(), (await all(phone.token)).map(receipt => receipt.id).sort());
  assert.equal(told.find(item => item.id === later[1]!.id)!.workId, ids.t2);
});

test("a receipt is seen by whoever reaches its item, and the person's words only with conversation text", async t => {
  const { box, all } = await world(t);
  const { ids } = box;
  // Pat refuses PatBot's deploy with a reason; Dee refuses the Writer's rename with one.
  const pat = (await box.mint({ principalId: "pat", label: "pat", scopes: SCOPE_NAMES })).token;
  const dee = (await box.mint({ principalId: "dee", label: "dee", scopes: SCOPE_NAMES })).token;
  for (const [token, id] of [[pat, "ap-pat"], [dee, "ap-self"]] as const) {
    const answer = await box.call(box.op("decideApproval"), { token, id, body: { decision: "deny", reason: "Not this week." } });
    assert.equal(answer.status, 200, await answer.text());
  }
  const idOf = async (approval: string) => (await all(pat)).concat(await all(dee)).find(receipt => receipt.approval?.id === approval)!.id;
  const pats = await idOf("ap-pat"), dees = await idOf("ap-self");

  assert.ok((await all(pat)).some(receipt => receipt.id === pats), "Pat reads his own");
  assert.ok(!(await all(dee)).some(receipt => receipt.id === pats), "another member does not list it");
  await assertRefusal(await box.call(box.op("getInboxReceipt"), { token: dee, id: pats }), "api-not-found", "nor read it: as one that does not exist");
  // A viewer reads what is in reach — the Writer's, in everyone's box — and not Pat's.
  const vic = (await box.mint({ principalId: "vic", label: "vic", scopes: ["work:read", "chat:read"] })).token;
  assert.ok((await all(vic)).some(receipt => receipt.id === dees));
  await assertRefusal(await box.call(box.op("getInboxReceipt"), { token: vic, id: pats }), "api-not-found", "a viewer, out of reach");
  // Without `work:read`, nothing.
  const chatOnly = (await box.mint({ principalId: "dee", label: "chat", scopes: ["chat:read"] })).token;
  await assertRefusal(await box.call(box.op("listInboxReceipts"), { token: chatOnly }), "api-scope-needed", "receipts are read with work:read");

  // Words: with chat:read, the reason and the exact text; without it, or for a view without conversation text, neither.
  const full = (await all(dee)).find(receipt => receipt.id === dees)!;
  assert.deepEqual([full.approval!.reason, full.approval!.detail], ["Not this week.", "rename draft.md to issue.md"]);
  const workOnly = (await box.mint({ principalId: "dee", label: "work", scopes: ["work:read"] })).token;
  const blind = await box.mint({ kind: "service", principalId: "ann", label: "board", scopes: ["work:read", "chat:read"], view: { allAgents: true, allWork: true } });
  const reading = await box.mint({ kind: "service", principalId: "ann", label: "reader", scopes: ["work:read", "chat:read"], view: { allAgents: true, allWork: true, conversationText: true } });
  for (const [token, what] of [[workOnly, "without chat:read"], [blind.token, "a service token whose view has no conversation text"]] as const) {
    const seen = (await all(token)).find(receipt => receipt.id === dees)!;
    assert.ok(seen !== undefined, what);
    assert.deepEqual([seen.outcome, seen.approval!.decision, seen.approval!.reason, seen.approval!.detail, seen.text], ["denied", "refused", undefined, undefined, undefined], what);
  }
  assert.equal((await all(reading.token)).find(receipt => receipt.id === dees)!.approval!.reason, "Not this week.", "a view with the text reads the words");
  // A service token's view narrows: one naming only the hidden agent reads its receipt and not the Writer's.
  const narrow = (await box.mint({ kind: "service", principalId: "ann", label: "quiet", scopes: ["work:read"], view: { agentIds: [ids.hidden] } })).token;
  assert.deepEqual((await all(narrow)).map(receipt => receipt.approval?.id), ["ap-done"]);
});

test("since pages each receipt once, and one recorded late with an earlier time comes after what was read", async t => {
  const { box, page, gate, asked } = await world(t);
  const dee = (await box.mint({ principalId: "dee", label: "dee", scopes: SCOPE_NAMES })).token;
  for (const id of ["ap-reach", "ap-self"]) {
    const answer = await box.call(box.op("decideApproval"), { token: dee, id, body: { decision: "deny", reason: "No." } });
    assert.equal(answer.status, 200, await answer.text());
  }
  /** Everything after `since`, one at a time, as a phone pages. */
  const catchUp = async (since: number) => {
    const seen: string[] = [];
    let at = since;
    for (;;) {
      const next = await page(dee, at, 1);
      assert.equal(next.reset, false);
      assert.ok(next.items.length <= 1 && next.durableSeq >= at);
      seen.push(...next.items.map(item => item.approval!.id));
      at = next.durableSeq;
      if (!next.hasMore) return { seen, at };
    }
  };
  const first = await catchUp(0);
  assert.deepEqual(first.seen, ["ap-done", "ap-reach", "ap-self"], "each once, in the order recorded");
  assert.deepEqual((await page(dee, first.at)).items, [], "nothing again");
  // Answered now, but its time is an hour ago: by time it would sort before all three and a time cursor would skip it.
  const hourAgo = new Date(Date.now() - 3_600_000);
  gate(asked("ap-old", "archive last year's issues", hourAgo), { at: hourAgo.toISOString(), kind: "approval-denied", id: "ap-old", by: "user:dee", reason: "Keep them." });
  const then = await catchUp(first.at);
  assert.deepEqual(then.seen, ["ap-old"], "the late one, and only it");
  // The same position read again answers the same; a position from another installation's history starts again from now.
  assert.deepEqual((await page(dee, first.at)).items.map(item => item.approval!.id), ["ap-old"]);
  const elsewhere = await page(dee, then.at + 1_000_000);
  assert.deepEqual([elsewhere.items, elsewhere.reset], [[], true]);
  assert.ok(elsewhere.durableSeq >= then.at && elsewhere.durableSeq < then.at + 1_000_000);
  // And across a restart: the same ids, nothing told twice.
  await box.restart();
  assert.deepEqual((await page(dee, then.at)).items, []);
  assert.deepEqual((await page(dee, 0, 100)).items.map(item => item.approval!.id), ["ap-done", "ap-reach", "ap-self", "ap-old"]);
});
