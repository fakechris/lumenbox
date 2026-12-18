import assert from "node:assert/strict";
import { test } from "node:test";
import { RefreshPressure } from "./refresh-pressure.ts";
import { policyForModel } from "./compaction.ts";

test("restored evidence cannot trigger a fold by itself but new input and reduced capacity still count", () => {
  const p = { model: "pressure-probe", baseUrl: "never-log-this-endpoint", label: "fixture", maxTokens: 500 };
  const events: object[] = [];
  const pressure = new RefreshPressure(row => events.push(row));
  pressure.observe(p, {});
  pressure.observe(p, { context_window: 10000 });
  const { triggerTokens, maxEntries } = policyForModel(p);
  const size = { floor: 500, total: triggerTokens + 700 };
  assert.ok(pressure.needed(p, size, 2));
  pressure.refreshed(p, size, 500, "history");
  for (let i = 1; i <= 5; i++) {
    assert.equal(pressure.needed(p, { ...size, total: size.total + 20 * i }, 2 + i), false);
  }
  assert.ok(pressure.needed(p, { ...size, total: size.total + 301 }, 9));
  assert.ok(pressure.needed(p, size, maxEntries));
  const other = { ...p, baseUrl: "other" };
  assert.equal(policyForModel(other).triggerTokens, 60000);
  pressure.observe(other, { context_window: 10000 });
  assert.ok(pressure.needed(other, size, 3));
  assert.ok(pressure.needed(p, { ...size, floor: 600 }, 3));
  pressure.observe(p, { context_window: 9900 });
  assert.ok(pressure.needed(p, size, 2));
  assert.doesNotMatch(JSON.stringify(events), /never-log/);
  assert.match(JSON.stringify(events), /usage.context_window/);
});

test("the output reserve and retry relief cannot be discounted", () => {
  const p = { model: "capacity-probe", label: "fixture", maxTokens: 3500 };
  const pressure = new RefreshPressure(() => {});
  pressure.observe(p, { context_window: 10000 });
  const size = { floor: 100, total: 6800 };
  pressure.refreshed(p, size, 500, "history");
  assert.ok(pressure.needed(p, size, 2));
  pressure.reset("truncated-response");
  assert.ok(pressure.needed(p, size, 2));
});

test("valid observed limits outrank the configured window even on subsequent responses", () => {
  const p = { label: "probe", model: "source-test", maxTokens: 100, contextWindow: 100000, windowSource: "configured" as const };
  const events: object[] = [];
  const pressure = new RefreshPressure(row => events.push(row));
  pressure.observe(p, {});
  pressure.observe(p, { max_tokens: -1, context_window: 50000 });
  pressure.observe(p, {});
  assert.deepEqual(events.map(row => Reflect.get(row, "source")), ["configured", "usage.context_window", "usage.cached"]);
  assert.equal(policyForModel(p).triggerTokens, 32500);
});
