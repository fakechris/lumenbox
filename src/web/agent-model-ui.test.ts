import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeEl, pageFunctions, type Fake } from "./testing/first-screen-page.ts";

test("agent settings keep an ordered backup list, exclude the primary and restore inheritance (INV-3323)", () => {
  const presets = ["alpha", "beta", "gamma"].map(name => ({ name, label: name, models: [] }));
  const page = pageFunctions(["modelFields", "field", "modelPicker", "modelKeySource", "labelled"], {
    getJson: async () => ({ scopes: [] }), el: fakeEl, t: (key: string) => key, agentConfig: { presets, defaultProvider: "alpha" },
  });
  const form = page.modelFields!({ model: "one", fallbackProviders: ["beta"] });
  const change = (node: Fake, value: string) => { Object.assign(node, { value }); node.press!(); };
  const [primary, , order] = form.models;
  assert.equal(form.value().fallbackProviders, undefined);
  const picks = order.kids.slice(2).map((label: Fake) => label.kids[0]);
  assert.equal(picks.length, 3);
  assert.deepEqual(picks[1].kids.map((entry: { value: string }) => entry.value), ["", "gamma"]);
  change(picks[1], "gamma");
  assert.deepEqual(Array.from(form.value().fallbackProviders), ["beta", "gamma"]);
  change(primary.kids[0], "beta");
  assert.equal(form.value().model, "");
  assert.deepEqual(Array.from(form.value().fallbackProviders), ["gamma"]);
  change(picks[0], "");
  assert.deepEqual(Array.from(form.value().fallbackProviders), []);
});
