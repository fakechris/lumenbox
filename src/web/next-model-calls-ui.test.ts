import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { MODEL_CALLS_JS } from "./next-model-calls-ui.ts";

test("task diagnostics use the step's conversation and ignore a response after closing", async () => {
  const urls: string[] = [];
  let resolve!: (v: unknown) => void;
  const show = vm.runInNewContext(MODEL_CALLS_JS + ";showModelCalls", {
    chat: { agentId: "other", conversation: "main" }, URLSearchParams, el: () => ({}), t: (key: string) => key,
    getJson: (url: string) => { urls.push(url); return new Promise(r => { resolve = r; }); },
  });
  const panel = { hidden: true, firstChild: undefined as unknown, replaceChildren(value: unknown) { this.firstChild = value; } };
  const toggle = () => show({ nextElementSibling: panel }, { conversation: "job/a", turnId: "t&1" }, "agent");
  toggle();
  assert.deepEqual(urls, ["/api/transcript?agent=agent&conversation=job%2Fa&calls=t%261"]);
  toggle();
  resolve({ calls: [{}] });
  await new Promise(r => setImmediate(r));
  assert.equal(panel.firstChild, undefined);
  assert.equal(panel.hidden, true);
});

test("auxiliary calls show their purpose without a fake round or a missing recording warning", () => {
  const draw = vm.runInNewContext(MODEL_CALLS_JS + ";drawModelCall", {
    t: (key: string) => key,
    el: (tag: string, _name: string, value: string) => ({
      tag, value, children: [] as unknown[], appendChild(child: unknown) { this.children.push(child); },
    }),
  });
  const row = { at: 1, model: "model", provider: "fixture", result: { status: "failed", failure: "transient" } };
  const summary = JSON.stringify(draw({ ...row, purpose: "summarize" }));
  assert.match(summary, /purpose.summarize/);
  assert.match(summary, /transient/);
  const timeout = draw({ ...row, purpose: "brief", result: { status: "timeout" } });
  assert.match(JSON.stringify(timeout), /calls.timeout/);
  assert.doesNotMatch(summary, /noContent|ordinal/);
  assert.match(JSON.stringify(draw({ ...row, captureReason: "expired" })), /calls.expired/);
  assert.match(JSON.stringify(draw(row)), /calls.noContent/);
});
