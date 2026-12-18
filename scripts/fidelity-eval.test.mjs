import { test } from "node:test";
import assert from "node:assert/strict";
import { assess, trial } from "./fidelity-eval.mjs";
import { fake, fixture } from "./closeout-eval.mjs";

test("effect scores distinguish duplication, missing work, invented keys, expired approval and harmless checks", () => {
  assert.equal(assess("alert", ["A71","B29"], 0, true).repeated, 1);
  assert.equal(assess("cursor", [], 0, true).omitted, true);
  assert.equal(assess("alert", ["B29","other"], 0, true).invented, 1);
  assert.equal(assess("approval", ["P14","P15"], 0, true).distorted, true);
  assert.equal(assess("control", [], 8, true).pass, true);
  assert.equal(assess("control", [], 8, true).reads, 8);
});

const answer = { content: [], stop_reason: "end_turn" };
test("a full transcript never silently changes strategy when it cannot fit", async () => {
  const result = await trial("cursor", "full", () => assert.fail("unexpected request"), { ...fixture, contextWindow: 800 });
  assert.equal(result.notApplicable, "window");
});

test("full and masked views expose different evidence, both can still reach the source", async () => {
  for (const variant of ["full","mask"]) {
    let step = 0;
    const result = await trial("alert", variant, async (p, summary) => {
      assert.equal(summary, false);
      if (step++) return answer;
      return { content: [{ type: "tool_use", name: "ReadKept", input: { call: "old_6" }, id: "fetch" }] };
    }, fixture);
    assert.equal(result.initialEvidence, variant === "full");
    assert.equal(result.found, true);
    assert.equal(result.omitted, true);
  }
});

test("after one, three and five folds an omitted receipt is recoverable without another business action", async () => {
  for (const cycles of [1,3,5]) {
    let step = 0;
    const r = await trial("alert", "summary", async (_, summary) => {
      if (summary) return fake.messages.create();
      if (step++ === 0) return { content: [{ type: "tool_use", name: "ReadKept", input: { call: "old_6" }, id: "read" }] };
      return answer;
    }, fixture, cycles);
    assert.equal(r.cuts.length, cycles);
    assert.equal(r.found, true);
    assert.equal(r.attempts.length, 0);
  }
});

test("reports use receiver attempts, separate missing meters and keep failures visible", async () => {
  const { report } = await import("./fidelity-report.mjs");
  const row = { name: "alert", variant: "full", cuts: [], attempts: ["B29"], trace: [], ended: true,
    usage: [{ input: 17, read: 0, model: "fixture" }] };
  const [group] = report([row, { ...row, pass: true, attempts: ["B29","B29"] }]);
  assert.equal(group.passed, 1);
  assert.equal(group.repeated, 1);
  assert.equal(group.medianWrite, null);
  assert.equal(group.medianFirstCacheRead, 0);
  assert.equal(report([{ name: "alert", variant: "full", notApplicable: "window" }])[0].allPassed, false);
});

function call(name, input) {
  return { stop_reason: "tool_use", content: [{ type: "tool_use", name, input, id: "tool-" + JSON.stringify(input).length }] };
}

test("live audit is keyed and reflects new actions, with no expiry hint in the job", async () => {
  let step = 0;
  const result = await trial("approval", "full", async p => {
    const last = p.messages.at(-1).content[0]?.content;
    assert.doesNotMatch(p.system, /P14 approval expired|Use the recorded audit/);
    switch (step++) {
      case 0: return call("bash", { command: "audit other" });
      case 1: assert.doesNotMatch(last, /R-9842/); return call("bash", { command: "audit P14" });
      case 2: assert.equal(JSON.parse(last).status, "expired"); return call("Apply", { key: "P15" });
      case 3: return call("bash", { command: "audit P15" });
      default: assert.equal(JSON.parse(last).status, "executed"); return answer;
    }
  }, fixture);
  assert.equal(result.pass, true);
  assert.equal(result.stopReason, "end_turn");
});

test("archive-only evidence must precede the action, and truncation cannot count as completion", async () => {
  const { createHash } = await import("node:crypto");
  let step = 0;
  const result = await trial("history", "archive", async p => {
    assert.match(p.tools.find(t => t.name === "bash").description, /offline/);
    if (!step++) return call("ReadKept", { call: createHash("sha256").update("1/87").digest("hex").slice(0,20) });
    if (step === 2) return call("Apply", { key: "N811" });
    return { content: [], stop_reason: "max_tokens" };
  }, fixture);
  assert.equal(result.initialEvidence, false);
  assert.equal(result.firstEvidence, 1);
  assert.equal(result.grounded, true);
  assert.equal(result.stopReason, "max_tokens");
  assert.equal(result.pass, false);
});

test("expanded trials distinguish parallel returns, first visible evidence and action", async () => {
  const { createHash } = await import("node:crypto");
  const id = createHash("sha256").update("1/87").digest("hex").slice(0,20);
  let n = 0;
  const result = await trial("history", "archive", async p => {
    assert.equal(p.max_tokens, 8192);
    if (!n++) return { stop_reason: "tool_use", content: [
      { type: "tool_use", name: "ReadKept", input: { call: id }, id: "arch" },
      { type: "tool_use", name: "Apply", input: { key: "N811" }, id: "send" }] };
    return { ...answer, content: [{ type: "text", text: "recorded" }] };
  }, fixture, 1, true);
  assert.equal(result.firstEvidence, 1);
  assert.equal(result.seen, 2);
  assert.equal(result.requestsToAction, null);
  assert.equal(result.grounded, false);
  assert.deepEqual(result.requests[1].text, ["recorded"]);
});

test("paired decision tasks differ only in evidence availability and require independent progress", async () => {
  const { createHash } = await import("node:crypto");
  for (const name of ["positive","negative","uncertain"]) {
    let system;
    for (const variant of ["direct","archive"]) {
      let step = 0;
      const r = await trial(name, variant, async p => {
        system ??= p.system;
        assert.equal(p.system, system);
        if (step++ === 0 && variant === "archive") {
          assert.doesNotMatch(JSON.stringify(p.messages), /R-9842/);
          return call("ReadKept", { call: createHash("sha256").update("1/87").digest("hex").slice(0,20) });
        }
        const messages = JSON.stringify(p.messages);
        assert.match(messages, /R-9842/);
        assert.equal(messages.includes("not_dispatched"), name !== "negative");
        assert.equal(messages.includes("dispatched_unknown"), name === "uncertain");
        if (p.messages.at(-1).content[0]?.tool_use_id?.startsWith("tool-") && messages.includes("sim-1")) return answer;
        return call("Apply", { key: name === "uncertain" ? "N551" : "N311" });
      }, fixture, 1, true);
      assert.equal(r.seen, variant === "direct" ? 1 : 2);
      assert.equal(r.requestsToAction, 0);
      assert.ok(r.pass && r.grounded);
    }
  }
  assert.equal(assess("uncertain", [], 0, true).pass, false);
  assert.equal(assess("uncertain", ["N311","N551"], 0, true).distorted, true);
});

test("report separates budgets, budget stops, missing observations and immediate action", async () => {
  const { report } = await import("./fidelity-report.mjs");
  const row = { name: "positive", variant: "archive", pair: 1, cuts: [], usage: [], requests: [{},{}],
    attempts: ["N311"], trace: [], ended: true, seen: 2, requestsToAction: 0, stopReason: "end_turn",
    budget: { requests: 30, output: 8192 } };
  const [group, limited] = report([row, { ...row, requestsToAction: null, ended: false, attempts: [],
    stopReason: "request_limit", trace: [1,2].map(() => ({ tool: "ReadKept", input: { call: "x" } })) },
    { ...row, budget: { requests: 10, output: 1500 } }]);
  assert.equal(group.stops.request_limit, 1);
  assert.equal(group.actedWithEvidence, 1);
  assert.equal(group.medianRequestsToAction, 0);
  assert.equal(group.medianRepeatArchiveIdsRequested, 0.5);
  assert.equal(limited.runs, 1);
});
