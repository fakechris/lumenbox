import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { SCOPE_NAMES } from "./schema.ts";
import { server } from "./testing/contract-world.test.ts";

const { sendHeaders } = createRequire(import.meta.url)("../../../electron/ui-auth.cjs");
const header = "X-LumenBox-Send-Trace";

test("desktop retries and authenticated v1 replays count receipts, not additional agent executions", async t => {
  type Span = { name: string; traceId: string; spanId: string; links?: { traceId: string; spanId: string }[] };
  const spans: Span[] = [];
  const collector = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    spans.push(...JSON.parse(body).resourceSpans[0].scopeSpans[0].spans);
    res.end();
  });
  await new Promise<void>(resolve => collector.listen(0, "127.0.0.1", resolve));
  t.after(() => { collector.close(); });
  const address = collector.address();
  assert.ok(address && typeof address === "object");
  const previous = process.env.AGENTBOX_TRACE_URL;
  process.env.AGENTBOX_TRACE_URL = "http://127.0.0.1:" + address.port;
  t.after(() => {
    if (previous) process.env.AGENTBOX_TRACE_URL = previous;
    else delete process.env.AGENTBOX_TRACE_URL;
  });
  const box = await server(t);
  const token = (await box.mint({ principalId: "dee", label: "phone", scopes: SCOPE_NAMES })).token;
  const trace = sendHeaders(box.base, true);
  const details = { method: "POST", url: box.base + "/api/prompt", id: 21 };
  const desktop: Record<string, string> = {}, retry = {}, disabled = {};
  trace(details, desktop);
  trace(details, retry);
  assert.deepEqual(retry, desktop);
  sendHeaders(box.base, false)(details, disabled);
  trace({ ...details, url: "https://other.invalid/api/prompt" }, disabled);
  assert.deepEqual(disabled, {});
  const text = "Check the private unicorn.";
  const post = (headers: Record<string, string>, messageId: string) => fetch(details.url, {
    method: "POST", headers: { ...box.operator, ...headers },
    body: JSON.stringify({ agent: box.ids.writer, text, messageId }),
  });
  assert.equal((await post(disabled, "disabled")).status, 202);
  await box.quiet(token);
  assert.equal((await post(desktop, "private-desktop-id")).status, 202);
  await box.quiet(token);
  const ios = "v1:ios:" + randomUUID().replaceAll("-", "") + ":" + Date.now();
  const body = { clientMessageId: "private-mobile-id", agentId: box.ids.writer, text };
  const refused = await box.call(box.op("startConversation"), { token, body: { ...body, agentId: box.ids.patBot }, headers: { [header]: ios } });
  assert.equal(refused.status, 404);
  const start = (key: string) => box.call(box.op("startConversation"), { token, body, headers: { [header]: ios, "idempotency-key": key } });
  // Cut the client connection after the host commits the first send but before the caller gets its reply.
  let accepted: number | undefined;
  const drop = createServer(async (_, res) => {
    accepted = (await start("retry-key")).status;
    res.destroy();
  });
  await new Promise<void>(resolve => drop.listen(0, "127.0.0.1", resolve));
  t.after(() => { drop.close(); });
  const proxy = drop.address();
  assert.ok(proxy && typeof proxy === "object");
  await assert.rejects(fetch("http://127.0.0.1:" + proxy.port, { method: "POST" }), TypeError);
  assert.equal(accepted, 200);
  for (const key of ["retry-key", "fresh-key"]) assert.equal((await start(key)).status, 200);
  await box.quiet(token);
  const android = "v1:android-gms:" + randomUUID().replaceAll("-", "") + ":" + Date.now();
  const follow = await box.call(box.op("sendMessage"), { token, body: { clientMessageId: "another-mobile-id", text }, headers: { [header]: android } });
  assert.equal(follow.status, 200);
  await box.quiet(token);
  const id = (value: string) => value.split(":")[2]!;
  for (let i = 0; i < 150 && !spans.some(s => s.name === "chat agentbox" && spans.some(m => m.traceId === id(android) && m.links?.[0]?.spanId === s.spanId)); i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  for (const value of [desktop[header]!, ios, android]) {
    const stages = spans.filter(span => span.traceId === id(value));
    assert.equal(stages.filter(s => s.name === "send.received").length, value === ios ? 3 : 1);
    assert.equal(stages.filter(s => s.name === "send.queued").length, 1);
    assert.equal(stages.filter(s => s.name === "send.execution").length, 1);
    const link = stages.find(s => s.name === "send.model")?.links?.[0];
    assert.ok(link && spans.some(s => s.name === "chat agentbox" && s.traceId === link.traceId && s.spanId === link.spanId));
  }
  assert.equal(spans.filter(s => s.name === "send.received").length, 5);
  assert.doesNotMatch(JSON.stringify(spans), /private unicorn|private-mobile-id|retry-key/);
  assert.doesNotMatch(JSON.stringify(spans.filter(s => s.name.startsWith("send."))), /private-desktop-id|agentbox.work_id/);
  assert.ok(!JSON.stringify(box.model.requests).includes(id(ios)));
});
