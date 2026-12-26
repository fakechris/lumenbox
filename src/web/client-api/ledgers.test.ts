/**
 * The event ledger and routines' runs in `/api/v1` on a real server (INV-2712, INV-2711, INV-2695): for one person and one
 * set of records, the API and the page give the same answer, because both are one reading (host/event-ledger.ts,
 * web/routine-runs-routes.ts `routineRunsFor`); each way an event was handled is readable; an urgent item under "Needs you"
 * carries its event and wakes as urgent; and nobody reads an event or a run of an agent they may not read.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { conversationIdOf, messagesOf } from "./conversations.ts";
import { routineConversation } from "../../host/routine-session.ts";
import { SCOPE_NAMES } from "./schema.ts";
import { LIST_KEY, server } from "./testing/contract-world.test.ts";

type Event = { id: string; agentId: string; words?: string; source: { kind: string; name: string }; urgency: string; replyTo: { kind: string; chat?: string }; disposition: string; open: boolean;
  steps: { how: string; cause?: string; since?: string; by?: string }[]; background: { forkId: string; state: string }[]; conversationId?: string; routineId?: string };

test("the event ledger and a routine's runs: the page and /api/v1 say the same for the same person, every way an event was handled reads whole, and what a person may not read is 404", async t => {
  const box = await server(t, { door: true, urgent: true });
  const { ids, ledgers } = box;
  const dee = (await box.mint({ principalId: "dee", label: "phone", scopes: SCOPE_NAMES })).token;
  const page = async (path: string) => {
    const answer = await fetch(`${box.base}${path}`, { headers: { cookie: box.session("ding:dee-staff") } });
    assert.equal(answer.status, 200, path);
    return answer.json() as Promise<Record<string, unknown>>;
  };
  const v1 = async (operationId: string, init: { id?: string; query?: string; token?: string } = {}) => {
    const answer = await box.call(box.op(operationId), { token: init.token ?? dee, ...init });
    return { status: answer.status, body: await answer.json() as Record<string, unknown> };
  };

  // One reading: the page's Events view and the API list the same events, in the same order, with the same words and steps.
  const shown = (await page("/api/event-ledger")).events as (Omit<Event, "background"> & { background: { fork: string; state: string }[]; conversation: string })[];
  const listed = (await v1("listEventLedger")).body.items as Event[];
  assert.deepEqual(listed.map(event => event.id), shown.map(event => event.id));
  assert.deepEqual(listed.map(event => [event.words, event.source, event.urgency, event.replyTo, event.disposition, event.open, event.steps.map(step => step.how)]),
    shown.map(event => [event.words, event.source, event.urgency, event.replyTo, event.disposition, event.open, event.steps.map(step => step.how)]));
  assert.deepEqual(listed.map(event => event.id).sort(), [ledgers.accepted, ledgers.answered, ledgers.refused].sort(), "PatBot's event is nobody's but Pat's");

  // Each way it was handled. Taken to the background, still owed: the run it went to was gone after the restart, and the asker could not be told yet.
  const byId = new Map(listed.map(event => [event.id, event]));
  const accepted = byId.get(ledgers.accepted)!;
  assert.deepEqual([accepted.source, accepted.replyTo, accepted.disposition, accepted.open, accepted.background],
    [{ kind: "channel", name: "feishu" }, { kind: "chat", chat: "feishu:oc_news" }, "accepted", true, [{ forkId: "pw-contract", state: "pending" }]]);
  assert.equal(accepted.words, "Can you count this month's new subscribers?");
  assert.equal(accepted.conversationId, conversationIdOf(ids.writer, "feishu-oc_news"), "the conversation it was taken in, where its work is opened");
  // Raised: urgent, told at once, and answered when its work ended.
  const raised = byId.get(ledgers.answered)!;
  assert.deepEqual([raised.urgency, raised.routineId, raised.steps.map(step => step.how), raised.open], ["urgent", "disk-alert", ["raised", "answered"], false]);
  // Refused by a paused agent: why, since when and who.
  const refused = byId.get(ledgers.refused)!;
  assert.deepEqual([refused.disposition, refused.steps.at(-1)?.cause, refused.steps.at(-1)?.by, typeof refused.steps.at(-1)?.since], ["refused", "member_paused", "Ann", "string"]);
  assert.deepEqual((await v1("getLedgerEvent", { id: ledgers.refused })).body, refused, "one event reads as the list has it");

  // Filters and pages.
  const owed = (await v1("listEventLedger", { query: "?open=true" })).body.items as Event[];
  assert.deepEqual(owed.map(event => event.id), [ledgers.accepted]);
  const one = await v1("listEventLedger", { query: "?limit=1&source=webhook" });
  const rest = await v1("listEventLedger", { query: `?limit=1&source=webhook&cursor=${encodeURIComponent(String(one.body.nextCursor))}` });
  assert.deepEqual([...(one.body.items as Event[]), ...(rest.body.items as Event[])].map(event => event.id), [ledgers.refused, ledgers.answered]);

  // Out of reach is not there: Pat's agent's event, for Dee; for a service token that names only the Writer, Pat's event, and no words at all.
  assert.equal((await v1("getLedgerEvent", { id: ledgers.pat })).status, 404);
  assert.equal((await v1("getLedgerEvent", { id: ledgers.pat, token: (await box.mint({ principalId: "pat", label: "p", scopes: SCOPE_NAMES })).token })).status, 200, "Pat reads his own");
  const service = (await box.mint({ kind: "service", principalId: "ann", label: "ops board", scopes: ["work:read"], view: { agentIds: [ids.writer] } })).token;
  const seen = (await v1("listEventLedger", { token: service })).body.items as Event[];
  assert.deepEqual([seen.length, seen.some(event => event.words !== undefined || event.conversationId !== undefined)], [3, false]);
  assert.equal((await v1("getLedgerEvent", { id: ledgers.pat, token: service })).status, 404);

  // An urgent event is an urgent line to read (docs/121 §8a row 16): listed with what is to read, carrying the event it stands for,
  // and its wake says it is urgent — it is told at once, past quiet hours, though it is not under "Needs you".
  const inbox = (await v1("listInbox", { query: "?include=information" })).body.items as { id: string; urgent?: boolean; decision: boolean; event?: Event }[];
  const item = inbox.find(entry => entry.urgent === true)!;
  assert.equal(item.decision, false);
  assert.ok(!((await v1("listInbox")).body.items as { id: string }[]).some(entry => entry.id === item.id), "not under what needs the person");
  assert.deepEqual([item.event?.id, item.event?.words, item.event?.replyTo], [ledgers.refused, "db-1 disk at 99%", { kind: "people" }]);
  const said = await v1("getNotification", { id: String(await box.inboxSeq(dee, item.id)) });
  assert.equal(said.body.urgent, true);

  // A routine's runs: the page's run list and the API's, one reading.
  const runs = await page("/api/schedules/runs?slug=digest&limit=20") as { runs: { at: string; outcome: string; ms?: number; said?: string; reason?: string; conversation?: string; manual?: boolean }[] };
  const history = (await v1("listRoutineRuns", { id: "digest" })).body as { items: { startedAt: string; endedAt?: string; outcome: string; output?: string; reason?: string; conversationId?: string; manual?: boolean }[]; doneMeans: string };
  assert.deepEqual(history.items.map(run => [Date.parse(run.startedAt), run.outcome, run.reason, run.output, run.manual]),
    runs.runs.map(run => [Math.floor(Date.parse(run.at) / 1000) * 1000, run.outcome, run.reason, run.said, run.manual]));
  assert.deepEqual(history.items.map(run => run.outcome), ["failed", "unchanged", "done"], "why the middle window started no model turn reads as its outcome and reason");
  assert.equal(history.items[2]!.conversationId, conversationIdOf(ids.writer, routineConversation("digest")), "the run opens its own conversation");
  const id = history.items[2]!.conversationId!;
  const messages = await v1("listMessages", { id });
  assert.equal(messages.status, 200);
  assert.deepEqual((messages.body.items as { text: string; routineId: string }[]).map(row => [row.text, row.routineId]), [["12 new subscribers this week.", "digest"]]);
  assert.ok(!((await v1("listConversations")).body.items as { id: string }[]).some(row => row.id === id));
  // A removed folder's original slug is still in history, not recoverable from the normalized thread name.
  const monthly = (await v1("listRoutineRuns", { id: "monthly digest" })).body.items as { conversationId: string }[];
  const linked = await v1("listMessages", { id: monthly[0]!.conversationId });
  assert.deepEqual((linked.body.items as { text: string }[]).map(row => row.text), ["Monthly summary"]);
  const chatOnly = (await box.mint({ principalId: "dee", label: "chat", scopes: ["chat:read"] })).token;
  const blind = (await box.mint({ kind: "service", principalId: "ann", label: "blind", scopes: ["chat:read", "work:read"], view: { allAgents: true } })).token;
  for (const token of [chatOnly, blind]) assert.equal((await v1("listMessages", { id, token })).status, 404);
  assert.equal((await v1("listMessages", { id: conversationIdOf(ids.patBot, routineConversation("pat-digest")) })).status, 404);
  assert.equal((await v1("listMessages", { id: conversationIdOf(ids.writer, routineConversation("unfilled")) })).status, 404);
  assert.equal((await v1("listMessages", { id: conversationIdOf(ids.hidden, routineConversation("digest")) })).status, 404);
  assert.equal((await box.call(box.op("sendMessage"), { id, token: dee, body: { clientMessageId: "routine-write-0001", text: "Hello" } })).status, 404);
  assert.equal((await v1("stopTurn", { id })).status, 404);
  assert.equal((await v1("listMessages", { id })).status, 200);
  assert.equal(Date.parse(history.items[2]!.endedAt!) - Date.parse(history.items[2]!.startedAt), 42_000);
  // Its skipped windows: how many, since when, what is in the way and what ends it — the stall the exception list keeps.
  const stuck = await page("/api/schedules/runs?slug=stuck") as { stall: { count: number; since: string; code: string; by: string; wayOut: string } };
  const stall = ((await v1("listRoutineRuns", { id: "stuck" })).body as { stall: { count: number; since: string; code: string; by: string; wayOut: string; held: boolean } }).stall;
  assert.deepEqual([stall.count, Date.parse(stall.since), stall.code, stall.by, stall.wayOut, stall.held], [stuck.stall.count, Math.floor(Date.parse(stuck.stall.since) / 1000) * 1000, "member_paused", "Ann", stuck.stall.wayOut, false]);
  assert.deepEqual([stall.count, stall.wayOut], [2, "Writer is paused by Ann. Resume Writer and it runs at its next window."]);
  // PatBot's routine is nobody else's: no run of it reads, and the routine is not there.
  assert.deepEqual(((await page("/api/schedules/runs?slug=pat-digest")) as { runs: unknown[] }).runs, []);
  assert.equal((await v1("listRoutineRuns", { id: "pat-digest" })).status, 404);
  assert.equal((await v1("listRoutineRuns", { id: "no-such-routine" })).status, 404);

  // What the check said reaches a reader of chat text, with the held value it repeated scrubbed (INV-2795, INV-2822).
  const checked = ((await v1("listRoutineRuns", { id: "digest" })).body.items as { check?: string; checkSaid?: string }[]).find(run => run.check === "changed");
  assert.equal(checked?.checkSaid, "2 new sign-ups, list key [vault:LIST_KEY]");
  assert.ok(!JSON.stringify((await v1("listRoutineRuns", { id: "digest" })).body).includes(LIST_KEY), "the held value is in no field of the answer");

  // INV-2795: A personal token with only `work:read` (no `chat:read`) must NOT receive event words, replyTo.chat,
  // conversationId, routine run output, checkSaid, or unchanged check reason.
  const workOnlyToken = (await box.mint({ principalId: "dee", label: "work-only", scopes: ["work:read"] })).token;
  const workOnlyEvents = (await v1("listEventLedger", { token: workOnlyToken })).body as { items: Event[] };
  assert.ok(workOnlyEvents.items.length > 0);
  for (const ev of workOnlyEvents.items) {
    assert.equal(ev.words, undefined, "work:read token must not see event words");
    assert.equal(ev.conversationId, undefined, "work:read token must not see conversationId");
    assert.equal(ev.replyTo.chat, undefined, "work:read token must not see replyTo.chat");
  }
  const workOnlyRuns = (await v1("listRoutineRuns", { token: workOnlyToken, id: "digest" })).body as { items: { outcome: string; output?: string; reason?: string; checkSaid?: string; conversationId?: string }[] };
  assert.equal(workOnlyRuns.items.length, 3);
  assert.ok(workOnlyRuns.items.some(run => (run as { check?: string }).check === "changed"), "the run that has a check line is among them");
  for (const run of workOnlyRuns.items) {
    assert.equal(run.output, undefined, "work:read token must not see run output");
    assert.equal(run.checkSaid, undefined, "work:read token must not see run checkSaid");
    assert.equal(run.conversationId, undefined, "work:read token must not see run conversationId");
    if (run.outcome === "unchanged") assert.equal(run.reason, undefined, "work:read token must not see unchanged check script output");
  }
});

test("in a routine's own conversation the routine's brief and the agent's words in its runs are marked as the routine's, and what a person wrote there is not", () => {
  const id = conversationIdOf("writer", routineConversation("digest"));
  const said = messagesOf(id, 0, [
    { kind: "text", role: "user", source: "routine", text: "Count this week's sign-ups." },
    { kind: "text", role: "assistant", text: "12 new subscribers." },
    { kind: "text", role: "user", text: "Also split them by country." },
  ], "en").map(row => row.message);
  assert.deepEqual(said.map(message => [message.kind, message.from, message.routineId]), [["person", "routine", "digest"], ["agent", undefined, "digest"], ["person", undefined, undefined]]);
  const main = messagesOf(conversationIdOf("writer", "main"), 0, [{ kind: "text", role: "user", source: "routine", text: "Count this week's sign-ups." }, { kind: "text", role: "user", text: "Hello" }], "en").map(row => row.message);
  assert.deepEqual(main.map(message => [message.from, message.routineId]), [["routine", undefined], [undefined, undefined]], "elsewhere, `from` alone says it");
});
