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
