/**
 * INV-862: fan-out by plan. Real ledger, real policy gate; the sub-agent turns are a fake that
 * answers with a handoff line, so every count here is exact.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import { Orchestrator } from "./orchestrator.ts";
import { resolveProvider } from "./provider.ts";
import { neutralBrief } from "./testing/brief.ts";
import { fakeModel, type FakeCall } from "./testing/fake-model.ts";
import { itemBrief, Orchestrations, orchestrationSettings, parsePlan, planCalls, type OrchestrationPlan } from "./orchestrate.ts";
import { PendingWork } from "./pending-work.ts";
import { PolicyGate } from "./policy.ts";
import { dispatchTool, readHandoff } from "./tools.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

type RunChild = import("./orchestrate.ts").OrchestrationDeps["runChild"];

function harness(confirmAt?: number, isCancelled?: (work: string) => boolean) {
  const dir = tempDir("agentbox-orchestrate-");
  const policy = new PolicyGate({
    path: join(dir, "policy.jsonl"),
    limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: [], approvalRequiredCommands: [] },
    spentSince: () => 0,
  });
  const delivered: { agentId: string; text: string; conversation: string }[] = [];
  const make = (runChild: RunChild, concurrency?: number, threshold = confirmAt) =>
    new Orchestrations({
      pendingWork: new PendingWork(join(dir, "pending-work.jsonl")),
      policy,
      runChild,
      readHandoff,
      deliver: (agentId, text, conversation) => { delivered.push({ agentId, text, conversation }); return true; },
      resultsDir: join(dir, "orchestrations"),
      ...(threshold !== undefined ? { confirmAt: threshold } : {}),
      ...(concurrency !== undefined ? { concurrency } : {}),
      ...(isCancelled ? { isCancelled } : {}),
    });
  return { dir, policy, delivered, make, ledger: () => new PendingWork(join(dir, "pending-work.jsonl")), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A sub-agent that answers with the item it was given, and counts calls. */
function answering() {
  const briefs: string[] = [];
  const conversations: string[] = [];
  let inFlight = 0;
  let peak = 0;
  const runChild: RunChild = async (_agentId, conversation, brief) => {
    briefs.push(brief);
    conversations.push(conversation);
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise(resolve => setTimeout(resolve, 2));
    inFlight -= 1;
    const item = /Item (\d+) of/.exec(brief)?.[1] ?? "summary";
    return `answer for ${item}\nHANDOFF: {"status":"done","reason":"ok"}`;
  };
  return { runChild, briefs, conversations, peak: () => peak };
}

function plan(items: number, reduce = false): OrchestrationPlan {
  const parsed = parsePlan({
    brief: "Survey the vendors",
    items: Array.from({ length: items }, (_, index) => `vendor-${index + 1}`),
    prompt: "Read the page of {{item}} and give its price.",
    expect: "the price and the source URL",
    ...(reduce ? { reduce: "Rank them by price:\n{{results}}" } : {}),
  });
  if ("problem" in parsed) throw new Error(parsed.problem);
  return parsed.plan;
}

const who = { agentId: "ada", agentName: "Ada", parent: "main" };

test("an open plan keeps its original scope across turns, fallback and restart", async t => {
  const h = harness(1);
  t.after(h.cleanup);
  const scope = {
    boxId: "team", principalId: "member", workId: "work", tools: ["read_file", "ls"], runtime: "original",
    binding: { taskId: "task", role: "child" as const,
      parent: { conversation: "main", turnId: "one", workId: "work", forkId: "" } },
  };
  const input = { ...who, plan: plan(2), workId: "work", scope };
  const child = answering();
  const approval = h.make(child.runChild).submit(input).approval!;
  const next = h.make(child.runChild);
  const retry = { ...input, scope: { ...scope, runtime: "fallback", tools: ["ls", "read_file"],
    binding: { ...scope.binding, parent: { ...scope.binding.parent, turnId: "two" } } } };
  assert.match(next.submit(retry).text, /already waiting/);
  assert.deepEqual(h.ledger().open()[0]?.data?.scope, scope);
  h.policy.grant(approval.id);
  next.settleApproval(approval.id, { how: "allowed", by: "user", scope: "once" });
  assert.match(next.submit(retry).text, /already running/);
  for (const route of ["worker", "summaryWorker"]) {
    const changed = { ...input, scope: { ...scope, [route]: { name: "other", runtime: "other" } } };
    assert.match(next.submit(changed).text, /model change was not applied/);
  }
  await next.idle();
  assert.equal(child.briefs.length, 2);
  for (const change of [{}, { principalId: "other" }, { boxId: "other" }, { tools: [] }, { tools: undefined },
    { orgReader: { member: "other", gateway: true } }, { binding: { ...scope.binding, taskId: "other" } }]) {
    assert.ok(next.submit({ ...input, scope: { ...scope, ...change } }).approval);
  }
});

test("a plan is data: missing pieces are refused with the reason", () => {
  assert.match((parsePlan({ items: ["a"], prompt: "{{item}}" }) as { problem: string }).problem, /needs a brief/);
  assert.match((parsePlan({ brief: "b", items: [], prompt: "{{item}}" }) as { problem: string }).problem, /at least one item/);
  assert.match((parsePlan({ brief: "b", items: ["a"], prompt: "no placeholder" }) as { problem: string }).problem, /\{\{item\}\}/);
  assert.match((parsePlan({ brief: "b", items: ["a"], prompt: "{{item}}", reduce: "sum it" }) as { problem: string }).problem, /\{\{results\}\}/);
  assert.match((parsePlan({ brief: "b", items: ["a", "b", "c"], prompt: "{{item}}" }, 2) as { problem: string }).problem, /more than the 2/);
  const brief = itemBrief(plan(3), 1);
  assert.match(brief, /Item 2 of 3 in "Survey the vendors"/);
  assert.match(brief, /Read the page of vendor-2 and give its price\./);
  assert.match(brief, /must contain: the price and the source URL/);
  assert.equal(planCalls(plan(3, true)), 4);
});

test("a small plan starts at once, stays within its concurrency, and reports once", async () => {
  const h = harness();
  try {
    const child = answering();
    const orchestrations = h.make(child.runChild, 2);
    const submitted = orchestrations.submit({ ...who, plan: plan(5) });
    assert.equal(submitted.approval, undefined);
    assert.match(submitted.text, /Started 5 sub-agent turn/);
    await orchestrations.idle();
    assert.equal(child.briefs.length, 5);
    assert.ok(child.peak() <= 2, `peak ${child.peak()} over the limit`);
    assert.ok(child.conversations.every(name => name.startsWith("fork/main-plan-")), "items run as forks");
    assert.equal(h.delivered.length, 1);
    assert.match(h.delivered[0]!.text, /The plan "Survey the vendors" finished done \(5 of 5\)/);
    assert.match(h.delivered[0]!.text, /--- item 3: vendor-3 \(done\) ---\nanswer for 3/);
    assert.equal(h.ledger().open().length, 0);
  } finally { h.cleanup(); }
});

test("with a reduce brief the reducer sees every answer and its summary is what arrives", async () => {
  const h = harness();
  try {
    const child = answering();
    const orchestrations = h.make(child.runChild);
    orchestrations.submit({ ...who, plan: plan(3, true) });
    await orchestrations.idle();
    assert.equal(child.briefs.length, 4);
    const reducer = child.briefs[3]!;
    assert.match(reducer, /Rank them by price:/);
    for (const n of [1, 2, 3]) assert.match(reducer, new RegExp(`item ${n}: vendor-${n} \\(done\\) ---\\nanswer for ${n}`));
    assert.match(h.delivered[0]!.text, /The summary:\]\n\nanswer for summary/);
  } finally { h.cleanup(); }
});

test("past the threshold nothing runs until the person confirms; a second submit does not ask twice", async () => {
  const h = harness(20);
  try {
    const child = answering();
    const orchestrations = h.make(child.runChild);
    const submitted = orchestrations.submit({ ...who, plan: plan(25) });
    assert.ok(submitted.approval);
    assert.match(submitted.text, /asked to confirm/);
    assert.equal(h.policy.pending().length, 1);
    assert.match(h.policy.pending()[0]!.description, /Run 25 sub-agent turns for "Survey the vendors"/);
    // What the card and the Needs you title say, in each language, with the English action the API carries unchanged (INV-2883).
    assert.equal(h.policy.pending()[0]!.action, "start a fan-out of sub-agents");
    assert.deepEqual(h.policy.pending()[0]!.phrase, { en: "start a fan-out of sub-agents", zh: "派出一组子任务并行处理" });
    assert.equal(child.briefs.length, 0);

    assert.match(orchestrations.submit({ ...who, plan: plan(25) }).text, /already waiting for the person/);
    assert.equal(h.policy.pending().length, 1);

    h.policy.grant(submitted.approval!.id);
    assert.equal(orchestrations.settleApproval(submitted.approval!.id, { how: "allowed", by: "user", scope: "once" }), true);
    await orchestrations.idle();
    assert.equal(child.briefs.length, 25);
    assert.equal(h.delivered.length, 1);
  } finally { h.cleanup(); }
});

test("a declined plan runs nothing and says so", async () => {
  const h = harness(20);
  try {
    const child = answering();
    const orchestrations = h.make(child.runChild);
    const { approval } = orchestrations.submit({ ...who, plan: plan(30) });
    h.policy.deny(approval!.id);
    orchestrations.settleApproval(approval!.id, { how: "refused", by: "user" });
    await orchestrations.idle();
    assert.equal(child.briefs.length, 0);
    assert.match(h.delivered[0]!.text, /declined the plan "Survey the vendors"; nothing ran/);
    assert.equal(h.ledger().open().length, 0);
  } finally { h.cleanup(); }
});

test("30 items and a summary with a restart in the middle cost exactly 31 sub-agent turns", async () => {
  const h = harness();
  try {
    // The first process answers twelve items, then dies with its four workers mid-turn.
    let firstCalls = 0;
    const dying: RunChild = async (_agentId, _conversation, brief) => {
      firstCalls += 1;
      const item = Number(/Item (\d+) of/.exec(brief)?.[1]);
      if (item > 12) return new Promise<string>(() => {});
      return `answer for ${item}\nHANDOFF: {"status":"done","reason":"ok"}`;
    };
    h.make(dying).submit({ ...who, plan: plan(30, true) });
    await new Promise(resolve => setTimeout(resolve, 50));
    const answeredBeforeCrash = firstCalls - 4; // the four in flight never answered

    const child = answering();
    const afterRestart = h.make(child.runChild);
    assert.deepEqual(afterRestart.recover(), { resumed: 1, closed: 0 });
    await afterRestart.idle();

    assert.equal(answeredBeforeCrash, 12);
    assert.equal(child.briefs.length, 30 - 12 + 1, "only the unanswered items and the summary ran again");
    assert.equal(answeredBeforeCrash + child.briefs.length, 31);
    assert.equal(h.delivered.length, 1);
    assert.match(h.delivered[0]!.text, /finished done \(30 of 30\)/);
    for (const n of [1, 12, 13, 30]) assert.match(child.briefs[child.briefs.length - 1]!, new RegExp(`item ${n}: vendor-${n} \\(done\\)`));
  } finally { h.cleanup(); }
});

test("answers belong to one run: a finished plan asked again runs afresh, and another agent never sees them", async () => {
  const h = harness();
  try {
    const child = answering();
    const orchestrations = h.make(child.runChild);
    orchestrations.submit({ ...who, plan: plan(4) });
    await orchestrations.idle();
    orchestrations.submit({ ...who, plan: plan(4) });
    orchestrations.submit({ ...who, agentId: "bob", plan: plan(4) });
    await orchestrations.idle();
    assert.equal(child.briefs.length, 12, "no stale answers from last week, none borrowed from another agent");
    assert.equal(h.delivered.length, 3);
  } finally { h.cleanup(); }
});

test("two plans whose confirmation reads the same both start when it is granted", async () => {
  const h = harness(20);
  try {
    const child = answering();
    const orchestrations = h.make(child.runChild);
    const same = (items: string[]) => {
      const parsed = parsePlan({ brief: "Survey the vendors", items, prompt: "Price of {{item}}?" });
      if ("problem" in parsed) throw new Error(parsed.problem);
      return parsed.plan;
    };
    const first = orchestrations.submit({ ...who, plan: same(Array.from({ length: 25 }, (_, i) => `a${i}`)) });
    const second = orchestrations.submit({ ...who, plan: same(Array.from({ length: 25 }, (_, i) => `b${i}`)) });
    assert.equal(first.approval!.id, second.approval!.id);
    h.policy.grant(first.approval!.id);
    orchestrations.settleApproval(first.approval!.id, { how: "allowed", by: "user", scope: "once" });
    await orchestrations.idle();
    assert.equal(child.briefs.length, 50);
    assert.equal(h.delivered.length, 2);
  } finally { h.cleanup(); }
});

test("a plan whose confirmation is gone after a restart is reported and closed; one still waiting stays", async () => {
  const h = harness();
  try {
    const child = answering();
    const { approval } = h.make(child.runChild, 4, 20).submit({ ...who, plan: plan(25) });
    assert.deepEqual(h.make(child.runChild).recover(), { resumed: 0, closed: 0 });
    h.policy.deny(approval!.id);
    assert.deepEqual(h.make(child.runChild).recover(), { resumed: 0, closed: 1 });
    assert.match(h.delivered[0]!.text, /waiting for a confirmation that is gone after a restart/);
    assert.equal(child.briefs.length, 0);
  } finally { h.cleanup(); }
});

test("a fork cannot submit a plan, and Orchestrate is withheld from forks", async () => {
  const { FORK_WITHHELD_TOOLS } = await import("./tools.ts");
  assert.ok(FORK_WITHHELD_TOOLS.has("Orchestrate"));
  let submitted = 0;
  const outcome = await dispatchTool(
    "Orchestrate",
    { brief: "b", items: ["a"], prompt: "{{item}}" },
    {
      agent: { id: "ada", profile: { name: "Ada" } },
      conversation: "fork/main-x-1",
      orchestrations: { submit: () => { submitted += 1; return { text: "" }; } },
    } as unknown as Parameters<typeof dispatchTool>[2]
  );
  assert.equal(outcome.isError, true);
  assert.equal(submitted, 0);
});

test("batch size alone never parks a plan, including the reducer (INV-3072)", async () => {
  const h = harness();
  try {
    for (const [size, reduce] of [[20, true], [21, false], [501, true]] as const) {
      const child = answering(), host = h.make(child.runChild);
      const started = await dispatchTool("Orchestrate", { ...plan(size, reduce) }, {
        agent: { id: "ada", profile: { name: "Ada" } }, conversation: "main", orchestrations: host,
      } as unknown as Parameters<typeof dispatchTool>[2]);
      assert.match(started.text, /Started/);
      await host.idle();
      assert.equal(child.briefs.length, size + Number(reduce));
      assert.equal(child.peak(), 4);
      if (reduce) assert.ok(child.briefs.at(-1)!.includes("answer for " + size));
      assert.equal(h.ledger().open().length, 0);
    }
    assert.equal(h.policy.pending().length, 0);
    assert.equal(h.delivered.length, 3);
  } finally { h.cleanup(); }
});

test("stopping a large batch prevents further dispatch and reduction", async () => {
  let stopped = false, calls = 0;
  const h = harness(undefined, () => stopped);
  try {
    const host = h.make(async () => {
      calls++;
      stopped = true;
      return "stopped";
    }, 1);
    host.submit({ ...who, workId: "w", plan: plan(201, true) });
    await host.idle();
    assert.equal(calls, 1);
    assert.equal(h.delivered.length, 0);
  } finally { h.cleanup(); }
});

test("host settings tune concurrency and opt in to volume approval independently", async () => {
  assert.deepEqual(orchestrationSettings({}), {});
  assert.deepEqual(orchestrationSettings({ AGENTBOX_ORCHESTRATE_CONFIRM_AT: "invalid" }), { confirmAt: 0 });
  const settings = orchestrationSettings({ AGENTBOX_ORCHESTRATE_CONCURRENCY: "7", AGENTBOX_ORCHESTRATE_CONFIRM_AT: "21" });
  const h = harness(settings.confirmAt);
  try {
    const child = answering(), host = h.make(child.runChild, settings.concurrency);
    assert.equal(host.submit({ ...who, plan: plan(21) }).approval, undefined);
    await host.idle();
    assert.equal(child.peak(), 7);
    assert.ok(host.submit({ ...who, plan: plan(21, true) }).approval);
    assert.equal(child.briefs.length, 21);
  } finally { h.cleanup(); }
});

test("the reducer and parent receive complete plan messages beyond chat length", async () => {
  const dir = tempDir("agentbox-plan-messages-");
  const registry = new AgentRegistry(join(dir, "agents"));
  const agent = registry.create({ name: "Ada", description: "Survey prices" });
  let reducer = "", parent = "";
  const respond = ({ params }: FakeCall): Anthropic.Message => {
    const brief = neutralBrief(params.system);
    if (brief) return brief as Anthropic.Message;
    const body = JSON.stringify(params.messages.at(-1)?.content);
    const item = /Item (\d+) of/.exec(body)?.[1];
    let answer = "ack";
    if (item) answer = "x".repeat(3000) + `end-${item}!`;
    else if (body.includes("The last step of")) {
      reducer = body;
      answer = "y".repeat(8500) + "summary-end!";
    } else parent = body;
    return { id: "m", type: "message", role: "assistant", model: "scripted", stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: "text", text: answer + '\nHANDOFF: {"status":"done","reason":"ok"}' }] } as Anthropic.Message;
  };
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = join(dir, "results");
  try {
    const app = new Orchestrator({ registry, client: fakeModel(respond, { create: respond }), provider: resolveProvider("anthropic"),
      useBox: false, pendingWork: new PendingWork(join(dir, "ledger.jsonl")) });
    assert.ok(app.orchestrations);
    app.orchestrations.submit({ ...who, agentId: agent.id, plan: plan(3, true), scope: { tools: ["read_file"] } });
    await app.orchestrations.idle();
    await app.bus.idle(10000);
    for (const id of [1, 2, 3]) assert.ok(reducer.includes(`end-${id}!`));
    assert.match(parent, /summary-end!/);
  } finally {
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
  }
});

test("identical plans keep distinct work and caller through approval and restart, including the reducer", async () => {
  const h = harness(1);
  const first = h.make(answering().runChild);
  const approvals = ["one", "two"].map(workId => {
    const scope = { workId, principalId: workId, tools: ["read_file"], boxId: "team", runtime: "pinned" };
    const row = first.submit({ ...who, workId, principalId: workId, scope, plan: plan(2, true) });
    assert.ok(row.approval);
    return row.approval.id;
  });
  assert.equal(h.ledger().open().length, 2);
  const calls: string[] = [];
  const next = h.make(async (_a, _c, _b, workId, _p, scope, id) => {
    calls.push(JSON.stringify([workId, scope, id?.split("/").at(-1)]));
    return 'ok\nHANDOFF: {"status":"done","reason":"ok"}';
  });
  for (const id of new Set(approvals)) {
    h.policy.grant(id);
    next.settleApproval(id, { how: "allowed", by: "user", scope: "once" });
    await next.idle();
  }
  for (const workId of ["one", "two"]) for (const index of ["0", "1", "-1"]) {
    assert.ok(calls.includes(JSON.stringify([workId, { workId, principalId: workId, tools: ["read_file"], boxId: "team", runtime: "pinned" }, index])));
  }
});

test("a crash after an opaque action reconciles that item and runs only untouched work", async () => {
  const h = harness();
  const first = h.make(async (_a, conversation) => {
    first.beforeAction(conversation, "bash", { command: "sync" });
    return new Promise<string>(() => {});
  }, 1);
  first.submit({ ...who, plan: plan(2) });
  const child = answering();
  const next = h.make(child.runChild);
  next.recover();
  await next.idle();
  assert.equal(child.briefs.length, 1);
  assert.match(child.briefs[0]!, /Item 2 of 2/);
  assert.match(h.delivered[0]!.text, /partial.*[\s\S]*Check the original receipt/);
});

test("revoked child endpoint or changed box cannot receive delegated context", async () => {
  const { runtimeId, childRuntime } = await import("./child-scope.ts");
  const provider = resolveProvider("anthropic");
  const primary = { provider, client: {} as Anthropic };
  const scope = { runtime: runtimeId(provider), boxId: "team" };
  const other = { ...primary, provider: { ...provider, baseUrl: "https://other.invalid" } };
  assert.throws(() => childRuntime(scope, "team", other, []), /no longer authorized/);
  assert.throws(() => childRuntime(scope, "other", primary, []), /box changed/);
  assert.deepEqual(childRuntime(scope, "team", primary, [other]), { runtime: primary, fallbacks: [] });
});

test("a failed reducer returns item receipts and its error without repeating actions", async t => {
  const h = harness();
  t.after(h.cleanup);
  let calls = 0, reduction = "";
  const host = h.make(async (_agent, _conversation, brief) => {
    const n = /Item (\d+) of/.exec(brief)?.[1];
    if (!n) { reduction = brief; throw Error("context exceeded"); }
    calls++;
    return `receipt-${n} ${"x".repeat(9000)}\nHANDOFF: {"status":"done","reason":"ok"}`;
  });
  host.submit({ ...who, plan: plan(80, true) });
  await host.idle();
  assert.equal(calls, 80);
  const report = h.delivered[0]!.text;
  assert.ok(reduction.length <= 65536);
  const last = JSON.parse(readFileSync(join(h.dir, "pending-work.jsonl"), "utf8").trim().split("\n").at(-1)!);
  assert.equal(last.how, "partial");
  assert.match(report, /partial .*summary failed[\s\S]*context exceeded/);
  for (const text of [reduction, report]) {
    assert.match(text, /truncated/);
    for (let n = 1; n <= 80; n++) assert.ok(text.includes(`receipt-${n} `));
  }
});

test("a blocked reducer cannot hide completed or unresolved items", async t => {
  const h = harness();
  t.after(h.cleanup);
  const host = h.make(async (_a, _c, brief) => brief.includes("The last step")
    ? 'x'.repeat(8000) + 'No ranking\nHANDOFF: {"status":"blocked","reason":"missing source"}'
    : 'vendor price 42\nHANDOFF: {"status":"done","reason":"ok"}');
  host.submit({ ...who, plan: plan(2, true) });
  await host.idle();
  assert.match(h.delivered[0]!.text, /missing source[\s\S]*vendor price 42/);
});

test("unreduced results share a bounded parent message including item labels and plan title", async t => {
  const h = harness();
  t.after(h.cleanup);
  const host = h.make(async (_a, _c, brief) => "receipt-" + /Item (\d+) of/.exec(brief)?.[1] + " " + "x".repeat(5000));
  host.submit({ ...who, plan: { ...plan(80), brief: "b".repeat(70000) } });
  await host.idle();
  const report = h.delivered[0]!.text;
  assert.ok(report.length <= 65536);
  assert.match(report, /truncated/);
  assert.match(report, /receipt-1 /);
  assert.match(report, /receipt-80 /);
});
