import { test } from "node:test";
import assert from "node:assert/strict";
import { executionSends, receiveSend } from "./send-trace.ts";
import { otlpTracer } from "./trace.ts";

test("invalid, disabled and expired sends stay uncorrelated; a retry of the model is not another execution", async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const spans: { name: string; traceId: string; attributes: { key: string; value: { stringValue: string } }[] }[] = [];
  const tracer = otlpTracer("http://collector", { fetchImpl: async (_, init) => {
    spans.push(...JSON.parse(String(init?.body)).resourceSpans[0].scopeSpans[0].spans);
    return new Response();
  } });
  const id = "123e4567e89b42d3a456426614174000";
  const header = (at: number, platform = "android") => ({ "x-lumenbox-send-trace": "v1:" + platform + ":" + id + ":" + at });
  assert.equal(receiveSend(undefined, header(now)), undefined);
  for (const bad of [header(now + 1), header(now - 900000), header(now, "path"), { "x-lumenbox-send-trace": "raw error" }]) {
    assert.equal(receiveSend(tracer, bad), undefined);
  }
  const message = {};
  const admit = receiveSend(tracer, header(now - 2500))!;
  t.mock.timers.tick(25);
  admit(message);
  t.mock.timers.tick(150);
  assert.equal(JSON.stringify(message), "{}");
  const sends = executionSends(tracer, "one", [{ ...message }]);
  sends.join([message]);
  sends.model(id, { spanId: "1111111111111111" });
  sends.model(id, { spanId: "2222222222222222" });
  await tracer.flush();
  assert.deepEqual(spans.map(s => s.name), ["send.received", "send.queued", "send.execution", "send.model", "send.model"]);
  const field = (index: number, key: string) => spans[index]?.attributes.find(a => a.key === key)?.value.stringValue;
  assert.equal(field(0, "send.submit_to_receive"), "<10s");
  assert.equal(field(1, "send.admission"), "<100ms");
  assert.equal(field(2, "send.queue_wait"), "<1s");
  receiveSend(tracer, header(now));
  t.mock.timers.tick(900000);
  sends.model(id, { spanId: "3333333333333333" });
  executionSends(tracer, "two", [message]);
  await tracer.flush();
  assert.equal(spans.length, 5);
});
