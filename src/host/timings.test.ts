/** Times kept as counts: they add up exactly, and what is read off them is near what was measured (docs/136). */

import assert from "node:assert/strict";
import { test } from "node:test";
import { addTime, addTimings, spreadOf, type Timings } from "./timings.ts";

const kept = (times: readonly number[]) => { const into: Timings = {}; for (const ms of times) addTime(into, ms); return into; };

test("typical and slowest tenth are within 4.5% of the measured ones, over five orders of magnitude", () => {
  // Uneven on purpose: most are short, a few very long, as turns are.
  const times = Array.from({ length: 2_000 }, (_, i) => Math.round(40 * 1.006 ** i)).sort((a, b) => a - b);
  const { n, typical, slow } = spreadOf(kept(times));
  assert.equal(n, 2_000);
  for (const [got, want] of [[typical!, times[999]!], [slow!, times[1_800]!]] as const) assert.ok(Math.abs(got / want - 1) < 0.045, `${got} for ${want}`);
});

test("days added together answer as if they had been one", () => {
  const all = Array.from({ length: 300 }, (_, i) => 100 + (i * 7919) % 50_000), whole = kept(all), parts = kept(all.slice(0, 40));
  addTimings(parts, kept(all.slice(40)));
  assert.deepEqual(spreadOf(parts), spreadOf(whole));
});

test("nothing timed has no typical time, and a handful has no slowest tenth", () => {
  assert.deepEqual(spreadOf({}), { n: 0 });
  assert.equal(spreadOf(kept([5, 5, 5, 5, 5, 5, 5, 5, 5])).slow, undefined);
  const ten = spreadOf(kept([10, 10, 10, 10, 10, 10, 10, 10, 10, 9_000]));
  assert.ok(ten.typical! < 11 && ten.slow! > 8_000);
  assert.deepEqual(spreadOf(kept([Number.NaN, -1])), { n: 0 });
});
