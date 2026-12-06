/**
 * Pausing and resuming an agent from a phone (INV-2535), on a real server (testing/contract-world.test.ts): the page's own
 * pause, taken by an Admin as on the page, out of sight 404, recorded with the person and the credential; resuming is signed,
 * and an inbox item about an agent LumenBox paused offers it to whoever may take it, and goes when it is taken.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dayOf } from "../../host/spend-limits.ts";
import { OPERATIONS, SCOPE_NAMES, type Operation } from "./schema.ts";
import { assertRefusal, server } from "./testing/contract-world.test.ts";

const op = (id: string) => OPERATIONS.find(operation => operation.operationId === id) as Operation;
type Ack = { agentId: string; outcome: string; paused: boolean; pause?: { by: string; reason?: string; at?: string } };
type Item = { id: string; kind: string; actions: string[]; stepUpRequired: boolean; agentId?: string };

test("an Admin pauses and resumes an agent they reach, signed and on the record; nobody else does, and one out of sight is not there", async t => {
  const box = await server(t);
  const read = async <T>(answer: Promise<Response>): Promise<T> => { const response = await answer; const body = await response.json() as T; assert.equal(response.status, 200, JSON.stringify(body)); return body; };
  const token = async (principalId: string) => (await box.mint({ principalId, label: principalId, scopes: SCOPE_NAMES })).token;
  const [ann, dee, vic, pat] = [await token("ann"), await token("dee"), await token("vic"), await token("pat")];
  const pause = (who: string, id = box.ids.writer, headers: Record<string, string> = {}) => box.call(op("pauseAgent"), { token: who, id, body: { reason: "too many messages" }, headers });

  // Not an Admin: refused, and nothing is paused. An agent in Pat's own box is nobody else's to know of — an Admin's neither.
  await assertRefusal(await pause(dee), "api-role-needed", "a driver");
  await assertRefusal(await pause(vic), "api-role-needed", "a viewer");
  await assertRefusal(await pause(pat, box.ids.patBot), "api-role-needed", "Pat drives her own agent, and is no Admin");
  await assertRefusal(await pause(ann, box.ids.patBot), "api-not-found", "Pat's agent, to an Admin");
  await assertRefusal(await pause(ann, "no-such-agent"), "api-not-found", "no such agent");

  const changesSince = (since: number) => read<{ items: { type: string; id: string }[]; durableSeq: number }>(box.call(op("getChanges"), { token: dee, query: `?since=${since}&limit=1000` }));
  const before = (await changesSince(0)).durableSeq;

  // Paused, once: a retry with the same key answers the first answer; asked again without one, it was paused already.
  const first = await pause(ann, box.ids.writer, { "idempotency-key": "pause-writer-1" });
  const paused = await first.json() as Ack;
  assert.equal(first.status, 200, JSON.stringify(paused));
  assert.deepEqual([paused.outcome, paused.paused, paused.pause?.by, paused.pause?.reason], ["paused", true, "Ann", "too many messages"]);
  const replay = await pause(ann, box.ids.writer, { "idempotency-key": "pause-writer-1" });
  assert.equal(replay.headers.get("idempotent-replayed"), "true");
  assert.deepEqual((await replay.json() as Ack).outcome, "paused");
  assert.equal((await read<Ack>(pause(ann))).outcome, "unchanged");
  assert.ok(JSON.parse(readFileSync(join(box.home, "agents", box.ids.writer, "paused.json"), "utf8")).by === "Ann", "the page's own pause record");

  // The pause is said to an Admin, as the page says it; and the agent's change is told at once.
  assert.equal((await read<{ pause?: { by: string } }>(box.call(op("getAgent"), { token: ann }))).pause?.by, "Ann");
  assert.equal((await read<{ pause?: unknown }>(box.call(op("getAgent"), { token: dee }))).pause, undefined, "a driver is not told who paused it, as on the page");
  assert.ok((await changesSince(before)).items.some(item => item.type === "agent" && item.id === box.ids.writer), "an agent change after the pause");

  // Resuming lets it spend again: an Admin's token with no step-up key cannot; a proof for another agent is not this one's.
  const resume = (who: string, body: Record<string, unknown> = {}) => box.call(op("resumeAgent"), { token: who, body });
  await assertRefusal(await resume(dee), "api-role-needed", "a driver");
  await assertRefusal(await resume(ann), "step-up-required", "an Admin's script");
  const phone = await box.keyedPhone("ding:ann-staff");
  await assertRefusal(await resume(phone.token, { stepUp: phone.proof(box.ids.hidden, "resume") }), "step-up-invalid", "signed for another agent");
  const resumed = await read<Ack>(resume(phone.token, { stepUp: phone.proof(box.ids.writer, "resume") }));
  assert.deepEqual([resumed.outcome, resumed.paused, resumed.pause], ["resumed", false, undefined]);
  assert.equal((await read<Ack>(resume(phone.token))).outcome, "unchanged", "not paused: nothing to sign");

  // On the administration ledger: the act, the person and the credential, before it took effect.
  const acts = readFileSync(join(box.home, "administration.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>)
    .filter(line => line.act === "agent.pause" || line.act === "agent.resume");
  assert.deepEqual(acts.map(line => [line.act, line.subject, line.by, line.role, line.device]), [
    ["agent.pause", box.ids.writer, "ann", "admin", (await read<{ credential: { id: string } }>(box.call(op("getMe"), { token: ann }))).credential.id],
    ["agent.resume", box.ids.writer, "ann", "admin", phone.deviceId],
  ]);
});

test("an agent at its daily spend line: an Admin's inbox offers resume, signed; resumed, the item goes and the pause with it", async t => {
  const box = await server(t);
  // What SpendLimits writes when it pauses an agent at its daily line, and the pause it takes (host/spend-limits.ts): read at start.
  const today = dayOf(new Date());
  writeFileSync(join(box.home, "spend-limits.jsonl"), `${JSON.stringify({ kind: "paused", at: new Date().toISOString(), agentId: box.ids.writer, day: today })}\n`);
  mkdirSync(join(box.home, "agents", box.ids.writer), { recursive: true });
  writeFileSync(join(box.home, "agents", box.ids.writer, "paused.json"), JSON.stringify({ by: "LumenBox (spend limit)", at: new Date().toISOString(), reason: `spend limit: 20.00 of 20.00 reached on ${today}` }));
  await box.restart();
  const phone = await box.keyedPhone("ding:ann-staff");
  const dee = (await box.mint({ principalId: "dee", label: "dee", scopes: SCOPE_NAMES })).token;
  const inbox = async (token: string, query = "?include=information") => (await (await box.call(op("listInbox"), { token, query })).json() as { items: Item[] }).items;
  const spend = (await inbox(phone.token)).find(item => item.kind === "spend-limit");
  assert.deepEqual([spend?.actions, spend?.stepUpRequired, spend?.agentId], [["resume"], true, box.ids.writer], "resumed here, signed");
  assert.equal((await inbox(dee)).find(item => item.kind === "spend-limit"), undefined, "an Admin's item, as on the page");
  const answer = await box.call(op("resumeAgent"), { token: phone.token, body: { stepUp: phone.proof(box.ids.writer, "resume") } });
  assert.equal((await answer.json() as Ack).outcome, "resumed");
  assert.equal((await inbox(phone.token)).find(item => item.kind === "spend-limit"), undefined, "resumed: no longer said to be paused");
});
