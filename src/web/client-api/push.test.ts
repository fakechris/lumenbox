/**
 * Wake-only push on a real server (docs/110 §5, INV-2326), with a stand-in gateway on loopback: a phone asks to be woken,
 * something comes to wait on its person or work they asked for ends, and the gateway is sent `{ to, connId, seq }` and
 * nothing else — only for phones whose person it concerns, by their level and quiet hours, which hold back completions
 * only (INV-2705). The words come from `GET /notifications/{seq}` while it still concerns them, with what the inbox says
 * to act on it (INV-2704). A capability the gateway says is gone, a device removed and a person who left are woken no more;
 * each phone can read what became of its wakes, and wake itself as a test (INV-2706).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { server, assertRefusal, REPLY_ID, REPLY_TEXT, UNOWNED_REPLY_ID } from "./testing/contract-world.test.ts";
import { ChannelManager } from "../../channels/manager.ts";

const tokenOf = (letter: string) => `LumenPushToken[${letter.repeat(22)}]`;

test("an undelivered reply wakes its owner once and never puts their reply on the lock screen", async t => {
  const sent: string[] = [];
  let markStarted!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  const held = new Promise<void>(resolve => { finish = resolve; });
  t.mock.method(ChannelManager.prototype, "tryPushToChat", async (where: string, text: string) => {
    if (where === "feishu:oc_fixture") {
      sent.push(text);
      markStarted();
      await held;
    }
    return { delivered: true };
  });
  const box = await server(t, { door: true, replies: "deferred" });
  const { call, op, gateway } = box;
  const dee = (await box.phone()).tokens.accessToken, ann = (await box.phone("union-ann")).tokens.accessToken;
  const ivy = (await box.phone("union-ivy")).tokens.accessToken;
  const changes = async (token: string) => (await (await call(op("getChanges"), { token, query: "?since=0&limit=1000" })).json())
    .items as { seq: number; id: string; type: string; op: string }[];
  await changes(dee);
  for (const [token, letter] of [[dee, "D"], [ann, "N"], [ivy, "I"]] as const) {
    const ready = await call(op("setDevicePush"), { token, body: { pushToken: tokenOf(letter), connId: `conn_${letter}` } });
    assert.equal(ready.status, 200);
    await ready.body?.cancel();
  }
  box.seedReplies();
  const seq = await box.inboxSeq(dee, REPLY_ID), otherSeq = await box.inboxSeq(ann, UNOWNED_REPLY_ID);
  const adminInbox = await (await call(op("listInbox"), { token: ann, query: "?include=information" })).json();
  const operational = adminInbox.items.find((item: { id: string }) => item.id === REPLY_ID);
  assert.deepEqual(operational?.actions, ["open-on-page"], "admins see the operational row, not the reply preview");
  assert.ok((await changes(ann)).some(line => line.id === REPLY_ID && line.op === "upsert"));
  const wakes = () => (gateway.sent as { seq: number; to: string; connId: string }[][]).flat();
  for (let n = 0; n < 100 && !wakes().some(wake => wake.seq === otherSeq); n += 1) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(wakes().filter(wake => wake.seq === seq), [{ seq, to: tokenOf("D"), connId: "conn_D" }]);
  const notice = await call(op("getNotification"), { token: dee, id: String(seq), headers: { "accept-language": "en" } });
  assert.equal(notice.status, 200);
  const words = await notice.json();
  assert.equal(words.title, "Undelivered reply");
  assert.equal(words.body, "Open Needs you to review this reply.");
  assert.ok(!JSON.stringify(words).includes(REPLY_TEXT));
  await assertRefusal(await call(op("getNotification"), { token: ann, id: String(seq) }), "api-not-found", "an admin does not get another person's push");
  await assertRefusal(await call(op("getInboxReply"), { token: ivy, id: REPLY_ID }), "api-not-found", "another driver cannot read it");
  await assertRefusal(await call(op("getInboxReply"), { token: ann, id: REPLY_ID }), "api-not-found", "another admin cannot read it");
  const preview = await call(op("getInboxReply"), { token: dee, id: REPLY_ID });
  assert.equal(preview.headers.get("cache-control"), "no-store");
  const reply = await preview.json();
  assert.equal(reply.content, REPLY_TEXT);
  const body = { action: "resend", recoveryToken: reply.recoveryToken };
  const act = { id: REPLY_ID, body, token: dee };
  await assertRefusal(await call(op("recoverInboxReply"), act), "api-idempotency-key-invalid", "a resend needs a key");
  const headers = { "idempotency-key": "fixture-resend-1" };
  const inFlight = call(op("recoverInboxReply"), { ...act, headers });
  try {
    await Promise.race([started, inFlight.then(() => assert.fail("resend never reached the channel"))]);
    const during = await (await call(op("getInboxReply"), { token: dee, id: REPLY_ID })).json();
    assert.deepEqual([during.canResend, during.canDiscard], [false, false], "wait for the active send before acting again");
    await assertRefusal(await call(op("recoverInboxReply"), { ...act, headers: { "idempotency-key": "fixture-race-1" },
      body: { action: "discard", recoveryToken: during.recoveryToken } }), "reply-recovery-refused", "cannot recall an active send");
  } finally {
    finish();
  }
  const first = await inFlight;
  assert.equal(first.status, 200);
  const ack = await first.json();
  assert.equal(ack.outcome, "sent");
  const replay = await call(op("recoverInboxReply"), { ...act, headers });
  assert.equal(replay.headers.get("idempotent-replayed"), "true");
  assert.deepEqual(await replay.json(), ack);
  await assertRefusal(await call(op("recoverInboxReply"), { ...act, body: { ...body, action: "discard" }, headers }),
    "api-idempotency-conflict", "the same key cannot change the action");
  assert.deepEqual(sent, [REPLY_TEXT]);
  assert.deepEqual((await changes(dee)).filter(line => line.id === REPLY_ID).map(line => line.op), ["delete"]);
  assert.deepEqual((await changes(ann)).filter(line => line.id === REPLY_ID).map(line => line.op), ["delete"],
    "admins also remove the operational row");
  assert.ok(!(await changes(ivy)).some(line => line.id === REPLY_ID), "the change remains private to the owner and operational admins");
  assert.equal(wakes().filter(wake => wake.seq === seq).length, 1);
  assert.equal((await (await call(op("listInbox"), { token: dee })).text()).includes(REPLY_ID), false);
  const unowned = await (await call(op("getInboxReply"), { token: ann, id: UNOWNED_REPLY_ID })).json();
  assert.equal(unowned.content, REPLY_TEXT);
  const discarded = await call(op("recoverInboxReply"), { token: ann, id: UNOWNED_REPLY_ID, headers: { "idempotency-key": "fixture-discard-2" },
    body: { action: "discard", recoveryToken: unowned.recoveryToken } });
  assert.equal((await discarded.json()).outcome, "discarded");
  assert.match(readFileSync(join(box.home, "administration.jsonl"), "utf8"), /"act":"delivery.discard"/);
  assert.equal((await (await call(op("listInbox"), { token: ann })).text()).includes(UNOWNED_REPLY_ID), false);
});
/** Quiet hours that hold now, in UTC: an hour either side. */
const quietNow = () => {
  const clock = (offset: number) => new Date(Date.now() + offset).toISOString().slice(11, 16);
  return { quietFrom: clock(-3_600_000), quietUntil: clock(3_600_000), timeZone: "UTC" };
};

test("a phone is woken with { to, connId, seq } and nothing else, for what concerns its person, by its level, and through quiet hours for what needs them; the words while it still concerns them; dead, removed and departed phones are woken no more", async t => {
  const box = await server(t, { door: true });
  const { gateway, op, call } = box;
  const register = async (token: string, body: Record<string, unknown>) => {
    const answer = await call(op("setDevicePush"), { token, body });
    const json = await answer.json() as Record<string, unknown>;
    assert.equal(answer.status, 200, JSON.stringify(json));
    assert.ok(!JSON.stringify(json).includes("LumenPushToken"), "the answer never repeats the capability");
    return json;
  };
  // Dee: a phone for everything, one for what needs her, one in quiet hours. Ivy: a phone of her own.
  const [all, needs, quiet] = [await box.phone(), await box.phone(), await box.phone()];
  const ivy = await box.phone("union-ivy");
  /** What waits on people, brought up to date: the server looks every few seconds, and at once when a client reads its changes. */
  const look = () => call(op("getChanges"), { token: all.tokens.accessToken, query: "?since=0&limit=1000" }).then(answer => answer.body?.cancel());
  // What already waits when the phones ask to be woken is on the record first: it is not news to them.
  await look();
  const first = await register(all.tokens.accessToken, { pushToken: tokenOf("A"), connId: "conn_all", level: "needs-you-and-completions" });
  assert.deepEqual([first.deviceId, first.connId, first.level], [all.tokens.deviceId, "conn_all", "needs-you-and-completions"]);
  await register(needs.tokens.accessToken, { pushToken: tokenOf("B"), connId: "conn_needs" });
  assert.equal((await register(quiet.tokens.accessToken, { pushToken: tokenOf("C"), connId: "conn_quiet", level: "needs-you-and-completions", ...quietNow() })).timeZone, "UTC");
  await register(ivy.tokens.accessToken, { pushToken: tokenOf("I"), connId: "conn_ivy", level: "needs-you-and-completions" });
  const refused = await call(op("setDevicePush"), { token: needs.tokens.accessToken, body: { pushToken: tokenOf("B"), connId: "conn_needs", quietFrom: "22:00" } });
  assert.equal(refused.status, 400, "quiet hours come whole: from, until and their zone");
  await refused.body?.cancel();

  const dee = all.tokens.accessToken;
  /** The bodies the gateway was sent from here on, once `count` of them have come. */
  const next = async (count: number, from: number) => {
    for (let tries = 0; tries < 200 && gateway.sent.length < from + count; tries += 1) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(gateway.sent.length, from + count, `the gateway was sent ${gateway.sent.length - from} wake(s), not ${count}: ${JSON.stringify(gateway.sent.slice(from))}`);
    return gateway.sent.slice(from) as { to: string; connId: string; seq: number }[][];
  };
  const operator = (body: Record<string, unknown>) => fetch(`${box.base}/api/tasks/update`, { method: "POST", headers: box.operator, body: JSON.stringify(body) }).then(answer => answer.body?.cancel());

  // Something new waits on Dee: she asks the Writer, and the Writer asks her back.
  let from = gateway.sent.length;
  await (await call(op("sendMessage"), { token: dee, body: { clientMessageId: "push-ask-0001", text: "Ask me about the font." } })).body?.cancel();
  for (let tries = 0; tries < 100 && !box.model.requests.some(request => /"tu-ask"/.test(request.last)); tries += 1) await new Promise(resolve => setTimeout(resolve, 50));
  await look();
  // One thing now waits, as the page's "waiting on you" lists it: the Writer's question, put to Dee because her turn asked it — the
  // work Dee's message made waits on that same question and is not a second thing to answer. It is Dee's alone: Ivy shares the
  // sandbox and reads the exchange in the conversation, but it does not wait on her and does not wake her (INV-2329).
  const [question] = await next(1, from);
  const seq = question![0]!.seq;
  assert.deepEqual(question, [{ to: tokenOf("A"), connId: "conn_all", seq }, { to: tokenOf("B"), connId: "conn_needs", seq }, { to: tokenOf("C"), connId: "conn_quiet", seq }],
    "Dee's three phones, the one in quiet hours too: it needs her; not Ivy's, whom it does not concern");
  assert.deepEqual(Object.keys(question![0]!).sort(), ["connId", "seq", "to"], "no title, no text, no address: only who and which change");
  // The words, on the phone, while it waits on her; to anybody else it is not there.
  const words = await call(op("getNotification"), { token: dee, id: String(seq) });
  const said = await words.json() as { kind: string; title: string };
  assert.equal(words.status, 200, JSON.stringify(said));
  assert.deepEqual([said.kind, said.title], ["question", "Which font, serif or sans?"]);
  const hushed = await (await call(op("getNotification"), { token: quiet.tokens.accessToken, id: String(seq) })).json() as { silent?: boolean };
  assert.deepEqual([(said as { silent?: boolean }).silent, hushed.silent], [false, true], "shown without sound on the phone in its quiet hours");
  assert.equal((await call(op("getNotification"), { token: ivy.tokens.accessToken, id: String(seq) })).status, 404, "Dee's question is not Ivy's to read on her lock screen");
  const inboxOf = async (token: string) => ((await (await call(op("listInbox"), { token })).json()) as { items: { kind: string; title: string }[] }).items.filter(item => item.kind === "question").map(item => item.title);
  assert.deepEqual(await inboxOf(dee), ["Which font, serif or sans?"], "her inbox lists the one question, as her phone was woken for one");
  assert.ok(!(await inboxOf(ivy.tokens.accessToken)).includes("Which font, serif or sans?"), "nor in Ivy's inbox");

  // A turn nobody signed in to — the installation's own credential drove it — is its one Admin's, as GET /api/me (INV-2343). With
  // two Admins (Ann and Ada) there is no one, and its question is nobody's in particular: it waits on everyone in the sandbox.
  from = gateway.sent.length;
  const prompted = await fetch(`${box.base}/api/prompt`, { method: "POST", headers: box.operator, body: JSON.stringify({ agent: box.ids.writer, conversation: "anyone", text: "Ask me about the font." }) });
  assert.equal(prompted.status, 202, await prompted.text());
  for (let tries = 0; tries < 100 && box.model.requests.filter(request => /"tu-ask"/.test(request.last)).length < 2; tries += 1) await new Promise(resolve => setTimeout(resolve, 50));
  await look();
  const shared = (await next(1, from))[0]!;
  assert.deepEqual(shared.map(wake => wake.to), [tokenOf("A"), tokenOf("B"), tokenOf("C"), tokenOf("I")], "Dee's phones and Ivy's");
  assert.equal((await call(op("getNotification"), { token: ivy.tokens.accessToken, id: String(shared[0]!.seq) })).status, 200);
  assert.equal((await inboxOf(ivy.tokens.accessToken)).filter(title => title === "Which font, serif or sans?").length, 1, "Ivy may answer it");

  // Ada leaves and Ann is the one Admin: the same kind of turn now asks Ann, and wakes Ann's phone alone.
  const ann = await box.phone("union-ann");
  await register(ann.tokens.accessToken, { pushToken: tokenOf("N"), connId: "conn_ann" });
  const gone = await fetch(`${box.base}/api/principals/remove`, { method: "POST", headers: box.operator, body: JSON.stringify({ principalId: "ada" }) });
  assert.equal(gone.status, 200, await gone.text());
  from = gateway.sent.length;
  const asAdmin = await fetch(`${box.base}/api/prompt`, { method: "POST", headers: box.operator, body: JSON.stringify({ agent: box.ids.writer, conversation: "admin", text: "Ask me about the font." }) });
  assert.equal(asAdmin.status, 202, await asAdmin.text());
  for (let tries = 0; tries < 100 && box.model.requests.filter(request => /"tu-ask"/.test(request.last)).length < 3; tries += 1) await new Promise(resolve => setTimeout(resolve, 50));
  await look();
  const toAnn = (await next(1, from))[0]!;
  assert.deepEqual(toAnn.map(wake => wake.to), [tokenOf("N")], "Ann's phone, not Dee's or Ivy's");
  assert.equal((await call(op("getNotification"), { token: ivy.tokens.accessToken, id: String(toAnn[0]!.seq) })).status, 404);
  assert.equal((await call(op("getNotification"), { token: ann.tokens.accessToken, id: String(toAnn[0]!.seq) })).status, 200);
  assert.equal((await inboxOf(ivy.tokens.accessToken)).filter(title => title === "Which font, serif or sans?").length, 1, "Ivy still has only the question to everyone");

  // Work Dee asked for ends: only the phone that asked for completions, and the words name the work while it stays ended.
  from = gateway.sent.length;
  await operator({ id: box.ids.t4, status: "done" });
  const [ended] = await next(1, from);
  const endSeq = ended![0]!.seq;
  assert.deepEqual(ended, [{ to: tokenOf("A"), connId: "conn_all", seq: endSeq }], "a completion: not the phone that asked only for what needs her, nor the one in quiet hours");
  const done = await (await call(op("getNotification"), { token: dee, id: String(endSeq) })).json() as Record<string, unknown>;
  assert.deepEqual([done.kind, done.itemId, done.title, done.work], ["work", box.ids.t4, "Find a photographer", { id: box.ids.t4, state: "done" }]);
  assert.deepEqual(["actions", "stepUpRequired", "agentId", "agentName", "conversationId", "workId"].filter(field => field in done), [], "nothing to act on in a completion");
  // Each phone can say why: sent, held back for its level, held back for quiet hours — and only its own.
  const latest = async (token: string) => ((await (await call(op("getPushDiagnostics"), { token })).json()) as { items: { seq?: number; kind?: string; outcome: string; reason: string }[] }).items[0];
  const sent = await latest(dee);
  assert.deepEqual([sent?.seq, sent?.kind, sent?.outcome], [endSeq, "work", "sent"]);
  assert.match(sent?.reason ?? "", /\S/, "with a sentence for a person");
  assert.deepEqual([(await latest(needs.tokens.accessToken))?.outcome, (await latest(quiet.tokens.accessToken))?.outcome], ["level", "quiet-hours"]);
  assert.equal((await latest(ivy.tokens.accessToken))?.seq, shared[0]!.seq, "Ivy's phone was not told of Dee's work, and says nothing of it");
  await operator({ id: box.ids.t4, status: "open" });
  assert.equal((await call(op("getNotification"), { token: dee, id: String(endSeq) })).status, 404, "reopened: it no longer concerns her as ended work");

  // The gateway says the app is gone from the first phone: it is woken no more, and Dee's device list says so.
  gateway.gone.add(tokenOf("A"));
  from = gateway.sent.length;
  await operator({ id: box.ids.t4, status: "done" });
  await next(1, from);
  const pushOf = async () => {
    const page = await (await call(op("listDevices"), { token: needs.tokens.accessToken })).json() as { items: { id: string; push?: boolean }[] };
    return Object.fromEntries(page.items.map(device => [device.id, device.push]));
  };
  for (let tries = 0; tries < 100 && (await pushOf())[all.tokens.deviceId] !== false; tries += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal((await pushOf())[all.tokens.deviceId], false, "DeviceNotRegistered: the capability is forgotten");
  assert.equal((await pushOf())[needs.tokens.deviceId], true);
  assert.equal((await latest(dee))?.outcome, "device-not-registered", "and the phone that was gone can read why it went quiet");

  // A phone that says stop, one removed, and one whose person left: none of their capabilities is kept.
  const stopped = await (await call(op("clearDevicePush"), { token: quiet.tokens.accessToken })).json();
  assert.deepEqual(stopped, { deviceId: quiet.tokens.deviceId, removed: true });
  assert.deepEqual(await (await call(op("clearDevicePush"), { token: quiet.tokens.accessToken })).json(), { deviceId: quiet.tokens.deviceId, removed: false });
  await (await call(op("deleteDevice"), { token: dee, id: needs.tokens.deviceId })).body?.cancel();
  const left = await fetch(`${box.base}/api/principals/remove`, { method: "POST", headers: box.operator, body: JSON.stringify({ principalId: "ivy" }) });
  assert.equal(left.status, 200, await left.text());
  const kept = readFileSync(join(box.home, "devices.json"), "utf8");
  for (const letter of ["A", "B", "C", "I"]) assert.ok(!kept.includes(tokenOf(letter)), `capability ${letter} is gone from devices.json`);

  // Dee answers her own question from her inbox (INV-2340): her answer settles it at once — it was hers — and the
  // question to everyone, which she did not answer, still waits.
  type Row = { id: string; kind: string; question?: { conversation: string } };
  const rows = async () => ((await (await call(op("listInbox"), { token: dee })).json()) as { items: Row[] }).items.filter(item => item.kind === "question" && item.question !== undefined);
  const mine = (await rows()).find(item => item.question!.conversation === "main")!;
  const answered = await call(op("answerInboxItem"), { token: dee, id: mine.id, body: { action: "answer", text: "Serif." } });
  assert.equal(answered.status, 200, await answered.text());
  assert.deepEqual((await rows()).map(item => item.question!.conversation), ["anyone"], "answered by the person it was put to: gone at once");
});

test("a phone wakes itself as a test through the same path, and reads what became of its own recent wakes — sent, held back, refused, unreachable, gone, unregistered — never a token, the words or the gateway's address (INV-2706)", async t => {
  const box = await server(t, { door: true });
  const { gateway, op, call } = box;
  const phone = async (unionId?: string) => (await box.phone(unionId)).tokens;
  const [mine, other, ivy] = [await phone(), await phone(), await phone("union-ivy")];
  const register = async (token: string, letter: string, extra: Record<string, unknown> = {}) => {
    const answer = await call(op("setDevicePush"), { token, body: { pushToken: tokenOf(letter), connId: `conn_${letter}`, ...extra } });
    assert.equal(answer.status, 200, await answer.text());
  };
  type Dispatch = { seq?: number; kind?: string; outcome: string; gatewayError?: string; reason: string };
  const test = async (token: string) => { const answer = await call(op("testDevicePush"), { token }); assert.equal(answer.status, 200); return await answer.json() as Dispatch; };
  const diagnostics = async (token: string) => { const answer = await call(op("getPushDiagnostics"), { token }); assert.equal(answer.status, 200); return await answer.json() as Record<string, unknown> & { items: Dispatch[] }; };

  // Not registered yet: nothing goes to the gateway, and the phone is told why.
  const before = gateway.sent.length;
  assert.equal((await test(mine.accessToken)).outcome, "not-registered");
  assert.equal(gateway.sent.length, before, "nothing sent for a phone with no token here");

  // Registered, in quiet hours that hold now: a test is never held back, goes as any wake goes, and its words are this phone's alone.
  await register(mine.accessToken, "M", { level: "needs-you-and-completions", ...quietNow() });
  await register(ivy.accessToken, "V");
  const woke = await test(mine.accessToken);
  assert.deepEqual([woke.kind, woke.outcome], ["test", "sent"]);
  assert.deepEqual(gateway.sent.at(-1), [{ to: tokenOf("M"), connId: "conn_M", seq: woke.seq }], "{ to, connId, seq } and nothing else, to this phone only");
  const words = await (await call(op("getNotification"), { token: mine.accessToken, id: String(woke.seq) })).json() as Record<string, unknown>;
  assert.deepEqual([words.kind, words.itemId, words.silent], ["test", `test:${woke.seq}`, true], "a test, shown silently in quiet hours");
  assert.ok(typeof words.title === "string" && words.title !== "" && typeof words.body === "string" && words.body !== "");
  for (const token of [other.accessToken, ivy.accessToken]) assert.equal((await call(op("getNotification"), { token, id: String(woke.seq) })).status, 404, "another phone's test is not this one's to read");
  const changes = await (await call(op("getChanges"), { token: mine.accessToken, query: `?since=${woke.seq! - 1}` })).json() as { items: { seq: number }[]; durableSeq: number };
  assert.ok(!changes.items.some(item => item.seq === woke.seq) && changes.durableSeq >= woke.seq!, "nobody is told of a test as a change, and the cursor still moves past it");

  // The gateway refuses it, then cannot be reached, then says the app is gone: each said, and the last forgets the token.
  gateway.refused.add(tokenOf("M"));
  assert.deepEqual([(await test(mine.accessToken)).outcome, (await diagnostics(mine.accessToken)).items[0]?.gatewayError], ["gateway-refused", "InvalidCredentials"]);
  gateway.refused.clear();
  gateway.state.down = true;
  assert.equal((await test(mine.accessToken)).outcome, "gateway-unreachable");
  gateway.state.down = false;
  gateway.gone.add(tokenOf("M"));
  assert.equal((await test(mine.accessToken)).outcome, "device-not-registered");
  const seen = await diagnostics(mine.accessToken);
  // What waits on Dee woke this phone too, as the tests went on; its tests, newest first:
  assert.deepEqual(seen.items.filter(item => item.kind === "test").map(item => item.outcome), ["device-not-registered", "gateway-unreachable", "gateway-refused", "sent", "not-registered"]);
  assert.deepEqual([seen.registered, seen.pushOn], [false, true], "the token is forgotten; push itself is on");
  assert.ok(seen.items.every(item => typeof item.reason === "string" && item.reason !== ""));
  assert.equal((await test(mine.accessToken)).outcome, "not-registered", "and a test now says so");

  // Only this phone's own: another of Dee's phones and Ivy's say nothing of it.
  assert.deepEqual((await diagnostics(other.accessToken)).items, []);
  assert.deepEqual((await diagnostics(ivy.accessToken)).items.filter(item => item.kind === "test"), [], "Ivy's phone has its own wakes, none of Dee's tests");
  // Nothing in it a thief could use or a bystander should read: no token, no gateway address, no title.
  const said = JSON.stringify(seen);
  for (const secret of ["LumenPushToken", tokenOf("M"), new URL(box.url()).host, "127.0.0.1", String(words.title), "the provider said no"]) assert.ok(!said.includes(secret), `not ${secret}`);
  // Every request the gateway was ever sent here: { to, connId, seq } and nothing else.
  for (const batch of gateway.sent as Record<string, unknown>[][]) for (const wake of batch) assert.deepEqual(Object.keys(wake).sort(), ["connId", "seq", "to"]);
});
