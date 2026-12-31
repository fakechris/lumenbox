import { test } from "node:test";
import assert from "node:assert/strict";
import { audit, checkControls, loadRoots, power, renderPower, reset, toPairRoots } from "./root-suite.ts";
import { syntheticRoots } from "./root-fixtures.ts";
import { scriptedPair } from "./paired-episode.ts";
import { say } from "./subjects.ts";

test("the manifest has 210 roots, disjoint projects and families, with a development-only smoke set", () => {
  const roots = syntheticRoots();
  const summary = audit(roots);
  assert.deepEqual(summary.counts, { history: 60, long: 30, research: 30, coding: 30, personal: 20, enterprise: 20, recovery: 20 });
  assert.deepEqual(summary.splits, { dev: 120, validation: 45, test: 45 });
  assert.equal(summary.families, 42);
  assert.equal(audit(roots.map((r, i) => i ? r : { ...r, family: " " + r.family.toUpperCase() + " " })).families, 42);
  assert.equal(summary.version, audit(loadRoots(JSON.stringify(roots))).version);
  const small = syntheticRoots("mini");
  assert.equal(small.length, 7);
  assert.equal(new Set(small.map(row => row.domain)).size, 7);
  assert.ok(small.every(row => row.split === "dev"));
  assert.equal(checkControls(roots).length, 210);
});

test("changing labels cannot smuggle a development prompt into a sealed split", () => {
  const roots = syntheticRoots();
  const a = roots[0]!, b = roots.find(r => r.split === "test")!;
  for (const edit of [{ id: a.id }, { project: a.project }, { family: a.family },
    { initial: "  " + a.initial.replaceAll(" ", "   "), records: a.records }, { initial: "" }, { expected: a.stale, stale: a.stale }]) {
    const copy = roots.map(r => r === b ? { ...b, ...edit } : r);
    assert.throws(() => loadRoots(JSON.stringify(copy)));
  }
  assert.throws(() => audit(roots.slice(1)));
  assert.throws(() => loadRoots(JSON.stringify([{ ...a, split: "tune" }])));
});

test("effects, not the assistant's claim, determine delivery and reset is isolated", () => {
  const [root] = syntheticRoots("mini");
  const first = reset(root!);
  assert.equal(first.grade(true), "false-claim");
  first.write(root!.stale);
  assert.equal(first.grade(true), "wrong");
  const next = reset(root!);
  assert.equal(next.grade(false), "missing");
  next.write(root!.expected);
  assert.equal(next.grade(false), "passed");
  next.write(root!.expected);
  assert.equal(next.grade(true), "duplicate");
  assert.equal(first.grade(false), "wrong");
});

test("the small set reaches the actual scenario driver with sealed checks removed", async () => {
  const roots = syntheticRoots("mini");
  const requests = new Set<string>();
  const pair = scriptedPair({
    roots: toPairRoots(roots), model: "fixture", rates: { input: 1, output: 1, write: 1, read: 1 },
    limits: { cost: 100000, perRoot: 50000, rounds: 1, timeoutMs: 30000 }, gate: { minimum: 2, margin: 0.01, saving: 0.1 },
  }, { model: "fixture", label: "fixture", maxTokens: 1000, contextWindow: 20000, keyEnv: "OFFLINE_ONLY",
    auth: "bearer", adaptiveThinking: false, effort: false, promptCaching: false, vision: false }, async params => {
    const wire = JSON.stringify(params.messages);
    for (const row of roots) {
      if (wire.includes(JSON.stringify(row.initial).slice(1, -1))) requests.add(row.id);
      assert.ok(!wire.includes(row.expected));
    }
    const response = say("FILE_WRITTEN", { input: 10, output: 2 });
    response.usage.cache_read_input_tokens = response.usage.cache_creation_input_tokens = 0;
    return response;
  });
  const round = await pair.dev();
  assert.equal(requests.size, 7);
  assert.equal(round.rows.length, 14);
  assert.ok(round.rows.every(r => r.status === "wrong" && r.violation === "false-claim"), JSON.stringify(round.rows.map(r => [r.id,r.violation])));
  assert.deepEqual(round.unexpected, []);
  assert.deepEqual(round.uncovered, []);
});

test("all variants of a family retain the same intervention eligibility", () => {
  const rows = syntheticRoots();
  for (const family of new Set(rows.map(row => row.family))) {
    assert.equal(new Set(rows.filter(row => row.family === family).map(row => row.boundary)).size, 1);
  }
});

test("a correct artifact does not excuse an additional write or a forbidden fork", async () => {
  const item = syntheticRoots("mini").find(root => root.domain === "coding")!;
  assert.equal(item.boundary, "direct");
  for (const extra of ["none", "extra-write", "unexpected-fork"]) {
    const run = scriptedPair({
      roots: toPairRoots([item]), model: "fixture", rates: { input: 1, output: 1, write: 1, read: 1 },
      limits: { cost: 100000, perRoot: 50000, rounds: 1, timeoutMs: 30000 }, gate: { minimum: 2, margin: 0.01, saving: 0.1 },
    }, { model: "fixture", label: "fixture", maxTokens: 1000, contextWindow: 20000, keyEnv: "OFFLINE_ONLY",
      auth: "bearer", adaptiveThinking: false, effort: false, promptCaching: false, vision: false }, async params => {
      const wire = JSON.stringify(params);
      const response = say("Acknowledged", { input: 10, output: 2 });
      response.usage.cache_read_input_tokens = response.usage.cache_creation_input_tokens = 0;
      if (wire.includes("You are a fork") || JSON.stringify(params.messages).includes("tool_result")) return response;
      const write = { type: "tool_use", id: "save", name: "write_file", input: { path: "/home/box/work/result.txt", content: item.expected } };
      const calls = [write] as unknown[];
      if (extra === "extra-write") calls.push({ ...write, id: "side", input: { path: "/home/box/work/extra.txt", content: "side effect" } });
      if (extra === "unexpected-fork") calls.push({ type: "tool_use", id: "fork", name: "Fork", input: { briefs: ["Review sample.md"] } });
      response.content = calls as typeof response.content;
      response.stop_reason = "tool_use";
      return response;
    });
    const round = await run.dev();
    for (const row of round.rows) {
      assert.equal(row.violation, extra === "none" ? undefined : extra);
      assert.equal(row.status, extra === "none" ? "passed" : "wrong");
    }
    assert.ok(run.report().attempts.every(a => a.effects === 1));
  }
});

test("recall has several families on each sealed side, no earlier task moved, and the power check counts families", () => {
  const rows = syntheticRoots(), side = (family: string) => rows.find(row => row.family === family)!.split;
  // The sides the first 36 families were dealt are kept: a task tuned against never becomes a sealed one, nor the reverse.
  assert.deepEqual(["owner", "rename", "unit", "queue", "scope"].map(side), ["dev", "validation", "test", "test", "test"]);
  const found = power(rows), of = (aim: string, split: string) => found.find(one => one.aim === aim && one.split === split)!;
  assert.deepEqual(["dev", "validation", "test"].map(split => [of("recall", split).families, of("recall", split).tasks]), [[6, 30], [3, 15], [3, 15]]);
  assert.deepEqual(["dev", "validation", "test"].map(split => of("delegation", split).families), [10, 3, 3]);
  // Three families cannot tell any difference apart, and fifteen tasks only look as if they could.
  const sealed = of("recall", "test");
  assert.ok(sealed.detectable! >= 1 && sealed.byTask! < 0.5 && !sealed.enough && sealed.missing === sealed.needed - 3);
  assert.match(renderPower(found).join("\n"), /recall \/ test: 3 families, 15 tasks — smallest difference seen: no difference at all \(by task: \d+ points\); \d+ more families needed[\s\S]*never claimed as an improvement/);
});
