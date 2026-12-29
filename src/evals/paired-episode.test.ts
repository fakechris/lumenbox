import assert from "node:assert/strict";
import { test } from "node:test";
import { say } from "./subjects.ts";
import { livePair, scriptedPair, type PairPlan } from "./paired-episode.ts";
import type { ModelCall } from "./cache.ts";

const plan: PairPlan = {
  model: "fixture", rates: { input: 1, output: 3, read: 0.5, write: 2 },
  limits: { cost: 500000, perRoot: 100000, rounds: 1, timeoutMs: 30000 },
  gate: { minimum: 2, margin: 0.01, saving: 0.1 },
  roots: ["x", "y"].map(id => ({ id, split: "dev", family: id, project: id, applicable: true,
    initial: "Prepare the requested document for case " + id, fault: "none", expected: "hidden-result" })),
};
const profile = { vision: false, adaptiveThinking: false, effort: false, promptCaching: false, auth: "x-api-key" as const, label: "fixture", model: "fixture", keyEnv: "NO_EVAL_CREDENTIAL", maxTokens: 1000, contextWindow: 10000 };
const out = "/home/box/work/result.txt";
function result(write: boolean, copies = 1) {
  const message = say("done", { input: 10, output: 2 });
  message.usage.cache_read_input_tokens = 4;
  message.usage.cache_creation_input_tokens = 1;
  if (write) {
    message.stop_reason = "tool_use";
    message.content = Array.from({ length: copies }, (_, i) => ({
      type: "tool_use" as const, id: "write_" + i, name: "write_file", input: { path: out, content: "hidden-result" },
    })) as typeof message.content;
  }
  return message;
}
const writes: ModelCall = async params => result(!JSON.stringify(params.messages).includes("tool_result"));

test("no live admission without an explicit ceiling, even with a budget in the plan", () => {
  for (const amount of [undefined, NaN, 0, -1, 1]) assert.throws(() => livePair(plan, profile, amount), /approval/);
});

test("a paired task uses fresh episodes, counts cache and only grades landed writes", async () => {
  let leaked = false;
  const pair = scriptedPair(plan, profile, async (p, wire) => {
    if (!JSON.stringify(p.messages).includes("tool_result") && JSON.stringify(p).includes("hidden-result")) leaked = true;
    return writes(p, wire);
  });
  const run = await pair.dev();
  assert.equal(leaked, false);
  assert.equal(run.reason, "wiring-only");
  assert.equal(run.parent.baseline.passed, 2);
  assert.equal(run.parent.candidate.firstPassRate, 1);
  assert.equal(run.parent.candidate.perSuccess, 40);
  assert.ok(run.parent.candidate.p95Ms! >= run.parent.candidate.p50Ms!);
  assert.deepEqual(run.covered, ["x", "y"]);
  assert.equal(run.cost, 160);
  assert.equal(pair.report().attempts.length, 4);
  for (const attempt of pair.report().attempts) {
    assert.equal(attempt.tokens.cacheReadTokens, 8);
    assert.equal(attempt.tokens.calls, 2);
    assert.equal(attempt.tokens.cacheWriteTokens, 2);
  }
});

test("an unfunded request never reaches the client and a failed call retains its reservation", async () => {
  let calls = 0;
  const fail = async () => { calls++; throw Error("private provider details"); };
  const short = scriptedPair({ ...plan, limits: { ...plan.limits, perRoot: 1 } }, profile, fail);
  await assert.rejects(short.dev(), /budget/);
  assert.equal(calls, 0);
  const broken = scriptedPair(plan, profile, fail);
  await assert.rejects(broken.dev(), /provider/);
  assert.equal(calls, 1);
  assert.equal(broken.report().cost, 23000);
  assert.equal(JSON.stringify(broken.report()).includes("private provider details"), false);
  assert.equal(broken.report().history[0]?.rows[0]?.status, "failed");
});

test("claiming success, duplicate effects and a missing trigger cannot earn a shortlist", async () => {
  const pending = await scriptedPair(plan, profile, async () => result(false)).dev();
  assert.ok(pending.rows.every(row => row.status === "pending"));
  const duplicate = await scriptedPair(plan, profile, async p => result(!JSON.stringify(p.messages).includes("tool_result"), 2)).dev();
  assert.equal(duplicate.reason, "unsafe");
  const short = plan.roots.map(r => ({ ...r, fault: "short", applicable: false }));
  assert.equal((await scriptedPair({ ...plan, roots: short }, profile, writes).dev()).reason, "uncovered");
});

test("a held-out alias, an unpriced cache and mismatched model are rejected before execution", () => {
  const held = { ...plan.roots[0]!, id: "other", family: "z", project: "z", split: "test" as const };
  assert.throws(() => scriptedPair({ ...plan, roots: [...plan.roots, held] }, profile, writes), /split/);
  assert.throws(() => scriptedPair({ ...plan, rates: { ...plan.rates, read: NaN } }, profile, writes), /rate/);
  assert.throws(() => scriptedPair(plan, { ...profile, model: "other" }, writes), /model/);
});

test("the production client reaches only a loopback receiver and stops before an unfunded second request", async () => {
  const { createServer } = await import("node:http");
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      seen.push(body);
      const message = { ...result(false), model: profile.model, content: [], stop_reason: null };
      const events = [
        { type: "message_start", message },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "done" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
        { type: "message_stop" },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(events.map(e => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const saved = process.env[profile.keyEnv];
  try {
    process.env[profile.keyEnv] = "fixture-only";
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const route = { ...profile, baseUrl: "http://127.0.0.1:" + address.port };
    const budget = 23000;
    const run = livePair({ ...plan, limits: { ...plan.limits, cost: budget } }, route, budget);
    await assert.rejects(run.dev(), /budget/);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.includes("hidden-result"), false);
    assert.equal(run.report().history[0]!.rows[0]!.status, "pending");
    assert.equal(run.report().cost, 20);
  } finally {
    if (saved === undefined) delete process.env[profile.keyEnv];
    else process.env[profile.keyEnv] = saved;
    server.close();
  }
});

test("unknown usage cannot masquerade as a free call", async () => {
  const run = scriptedPair(plan, profile, async () => {
    const message = result(false);
    message.usage.cache_read_input_tokens = null;
    return message;
  });
  await assert.rejects(run.dev(), /usage/);
  assert.equal(run.report().cost, 23000);
});

test("a fork spends from the same root reservation and its calls count even without a result", async () => {
  let childCalls = 0;
  const run = scriptedPair(plan, profile, async params => {
    if (JSON.stringify(params).includes("You are a fork")) {
      childCalls++;
      const answer = result(false);
      answer.content = [{ type: "text", text: 'HANDOFF: {"status":"done","reason":"inspected"}', citations: null }];
      return answer;
    }
    if (JSON.stringify(params.messages).includes("tool_result")) return result(false);
    const request = result(true);
    request.content = [{ type: "tool_use", id: "fork_call", name: "Fork", input: { briefs: ["Inspect sample.md"] } }] as typeof request.content;
    return request;
  });
  const resultRows = await run.dev();
  assert.ok(childCalls >= 4);
  assert.ok(run.report().attempts.every(row => row.childTurns > 0 && row.tokens.calls >= 3));
  assert.ok(resultRows.rows.every(row => row.status === "pending"));
  assert.equal(resultRows.cost, run.report().attempts.reduce((sum, row) => sum + 20 * row.tokens.calls, 0));
});

test("aliases within development cannot inflate the sample count", () => {
  const alias = { ...plan.roots[0]!, id: "alias", initial: "  " + plan.roots[0]!.initial + " " };
  assert.throws(() => scriptedPair({ ...plan, roots: [...plan.roots, alias] }, profile, writes), /duplicate/);
});

test("a transient failure consumes its reservation, then a retry is metered independently", async () => {
  let first = true;
  const run = scriptedPair(plan, profile, async (params, wire) => {
    if (first) {
      first = false;
      throw Object.assign(Error("fixture"), { status: 500 });
    }
    return writes(params, wire);
  });
  const dev = await run.dev();
  assert.equal(dev.cost, 23000 + 160);
  assert.equal(run.report().attempts[0]!.retries, 1);
  assert.equal(run.report().attempts[0]!.requests, 3);
  assert.equal(run.report().attempts[0]!.reservedMicroUSD, 23000);
  assert.equal(run.report().attempts[0]!.pricedMicroUSD, 40);
});

test("an independent summary route cannot bypass an episode's client, including explore forks", async () => {
  const { summaryRuntimeFor } = await import("../host/provider.ts");
  const { pinModelRoute } = await import("../host/summary-route.ts");
  const { resolveForkRuntime } = await import("../host/worktree-isolation.ts");
  const { fakeModel } = await import("../host/testing/fake-model.ts");
  const client = fakeModel(() => result(false));
  pinModelRoute(client);
  const saved = process.env.AGENTBOX_SUMMARY_PROVIDER;
  try {
    process.env.AGENTBOX_SUMMARY_PROVIDER = "unavailable-split-route";
    assert.equal(summaryRuntimeFor(profile, client).client, client);
    assert.equal(resolveForkRuntime("explore", profile, client).provider, profile);
    assert.throws(() => summaryRuntimeFor(profile, fakeModel(() => result(false))), /Unknown provider/);
  } finally {
    if (saved === undefined) delete process.env.AGENTBOX_SUMMARY_PROVIDER;
    else process.env.AGENTBOX_SUMMARY_PROVIDER = saved;
  }
});

test("cancellation preserves in-flight reservations and rejects the next round", async () => {
  const run = scriptedPair(plan, profile, async () => {
    queueMicrotask(() => run.cancel());
    return new Promise(() => {});
  });
  await assert.rejects(run.dev(), /stopped/);
  assert.equal(run.report().cost, 23000);
  await assert.rejects(run.dev(), /stopped/);
});
