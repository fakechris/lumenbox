import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { MODEL_CALLS_JS } from "./next-model-calls-ui.ts";
import { NEXT_FOLD_JS } from "./next-fold-ui.ts";

function fakeEl(tag: string, cls?: string, value?: unknown) {
  return {
    tag,
    cls,
    value,
    style: {} as Record<string, string>,
    classList: { add(_c: string) {} },
    children: [] as unknown[],
    appendChild(child: unknown) { this.children.push(child); },
  };
}

function fakeT(key: string, data?: Record<string, unknown>) {
  return data ? `${key}:${JSON.stringify(data)}` : key;
}

test("task diagnostics use the step's conversation and ignore a response after closing", async () => {
  const urls: string[] = [];
  let resolve!: (v: unknown) => void;
  const show = vm.runInNewContext(`${MODEL_CALLS_JS};showModelCalls`, {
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

test("auxiliary calls show their purpose without a fake round, first-text dash, or missing recording warning", () => {
  const draw = vm.runInNewContext(`${MODEL_CALLS_JS};drawModelCall`, { t: fakeT, el: fakeEl });
  const row = { at: 1, model: "model", provider: "fixture", result: { status: "failed", failure: "transient" } };
  const summary = JSON.stringify(draw({ ...row, purpose: "summarize" }));
  assert.match(summary, /purpose.summarize/);
  assert.match(summary, /transient/);
  assert.doesNotMatch(summary, /noContent|ordinal|metricFirst|toolsOnly|noText|—/);
  const brief = JSON.stringify(draw({
    ...row,
    purpose: "brief",
    result: { status: "completed", durationMs: 3427, input: 314, output: 83, cacheRead: 0, cacheWrite: 0 },
  }));
  assert.match(brief, /metricInput/);
  assert.doesNotMatch(brief, /metricFirst|toolsOnly|noText|—/);
  const timeout = draw({ ...row, purpose: "brief", result: { status: "timeout" } });
  assert.match(JSON.stringify(timeout), /calls.timeout/);
  assert.match(JSON.stringify(draw({ ...row, captureReason: "expired" })), /calls.expired/);
  assert.match(JSON.stringify(draw(row)), /calls.noContent/);
});

test("tool-only stops say toolsOnly, non-tool stops say noText, and measured zero stays distinct from absent", () => {
  const draw = vm.runInNewContext(`${MODEL_CALLS_JS};drawModelCall`, { t: fakeT, el: fakeEl });
  const render = (metrics: object) => JSON.stringify(draw({ at: 1, round: 0, attempt: 1, result: { status: "completed", stop: "tool_use", ...metrics } }));
  assert.match(render({}), /calls.toolsOnly/);
  assert.doesNotMatch(render({}), /calls.noText/);
  assert.match(render({}), /calls.unreported/);
  assert.match(render({ firstTextMs: 0, cacheWrite: 0 }), /metricFirst:\{\\"value\\":\\"0 ms\\"\}/);
  assert.match(render({ firstTextMs: 0, cacheWrite: 0 }), /metricCacheWrite:\{\\"value\\":\\"0\\"\}/);
  assert.match(render({ firstTextMs: 125 }), /metricFirst:\{\\"value\\":\\"125 ms\\"\}/);
  const noTextEndTurn = JSON.stringify(draw({ at: 1, round: 0, attempt: 1, result: { status: "completed", stop: "end_turn" } }));
  assert.match(noTextEndTurn, /calls.noText/);
  assert.doesNotMatch(noTextEndTurn, /calls.toolsOnly/);
});

test("context view omits dash placeholders when settings are unchanged or excluded count is absent", () => {
  const draw = vm.runInNewContext(`${MODEL_CALLS_JS};drawModelCall`, { t: fakeT, el: fakeEl });
  const card = JSON.stringify(draw({
    at: 1,
    round: 1,
    attempt: 1,
    result: { status: "completed", stop: "tool_use", durationMs: 100 },
    context: {
      estimates: { instructions: 10, tools: 20, history: 30 },
      trigger: 60000,
      personal: { body: 2, index: 1 },
      shared: { body: 1, index: 0, excluded: 4 },
      change: { system: false, tools: false, model: false, messageDelta: 2 },
      reductions: [],
    },
  }));
  assert.match(card, /memoryBasic/);
  assert.match(card, /deltaUnchanged/);
  assert.doesNotMatch(card, /—/);
});

test("showModelCalls files what each call said and asked for under it by id, whatever the clock says, and lists the rest as not linked", async () => {
  const t0 = Date.parse("2026-12-22T01:45:20.191Z");
  const t1 = Date.parse("2026-12-22T01:45:23.628Z");
  const t2 = Date.parse("2026-12-22T01:45:27.979Z");
  const t3 = Date.parse("2026-12-22T01:45:32.189Z");
  const t4 = Date.parse("2026-12-22T01:45:36.364Z");
  const calls = [
    { id: "brief-1", purpose: "brief", provider: "OpenAI", model: "gpt-6.1-terra", at: t0, executionId: "e1",
      result: { status: "completed", stop: "end_turn", durationMs: 3427, input: 314, output: 83, cacheRead: 0, cacheWrite: 0 } },
    { id: "r0-fail", round: 0, attempt: 1, provider: "OpenAI", model: "gpt-6.1-terra", at: t1, executionId: "e1",
      result: { status: "failed", failure: "transient", durationMs: 200 } },
    { id: "r0", round: 0, attempt: 2, provider: "OpenAI", model: "gpt-6.1-terra", at: t1, executionId: "e1",
      result: { status: "completed", stop: "tool_use", durationMs: 4315, firstTextMs: 3139, input: 24195, output: 108, cacheRead: 0, cacheWrite: 0 } },
    { id: "r1", round: 1, attempt: 1, provider: "OpenAI", model: "gpt-6.1-terra", at: t1, executionId: "e1",
      result: { status: "completed", stop: "tool_use", durationMs: 4202, input: 135, output: 22, cacheRead: 24192, cacheWrite: 0 } },
    { id: "r2", round: 2, attempt: 1, provider: "OpenAI", model: "gpt-6.1-terra", at: t0, executionId: "e1", tools: [{ use: "u3", name: "Tasks" }],
      result: { status: "completed", stop: "tool_use", durationMs: 4157, input: 231, output: 132, cacheRead: 24324, cacheWrite: 0 } },
    { id: "r3", round: 3, attempt: 1, provider: "OpenAI", model: "gpt-6.1-terra", at: t1, executionId: "e1",
      result: { status: "completed", stop: "end_turn", durationMs: 3435, firstTextMs: 2753, input: 174, output: 61, cacheRead: 24552, cacheWrite: 0 } },
  ];
  const entries = [
    { kind: "text", role: "user", turnId: "turn-1", text: "王广峰每天写日报", at: "2026-12-22T01:45:20.168Z" },
    { kind: "text", role: "assistant", opening: true, turnId: "turn-1", executionId: "e1", callId: "r0", text: "明白了，我记下这个情况。", at: "2026-12-22T01:45:27.951Z" },
    { kind: "tools", at: "2026-12-22T01:45:27.951Z", tools: [
      { turnId: "turn-1", executionId: "e1", toolUseId: "u1", callId: "r0", name: "RememberFact", phrase: { zh: "记住一件事", en: "remembering a fact" }, detail: "王广峰每天写日报", result: "Kept." },
    ] },
    { kind: "tools", at: "2026-12-22T01:45:32.182Z", tools: [
      { turnId: "turn-1", executionId: "e1", toolUseId: "u2", callId: "r1", name: "Tasks", phrase: { zh: "查看任务板", en: "checking the task board" }, detail: "read", result: "t1946" },
      { turnId: "turn-1", executionId: "e1", toolUseId: "u2b", callId: "r1", name: "Tasks", phrase: { zh: "查看任务板", en: "checking the task board" }, detail: "history", result: "three entries" },
    ] },
    { kind: "tools", at: "2026-12-22T01:45:36.349Z", tools: [
      { turnId: "turn-1", executionId: "e1", toolUseId: "u3", name: "Tasks", phrase: { zh: "查看任务板", en: "checking the task board" }, detail: "submit", result: "submitted" },
    ] },
    { kind: "text", role: "assistant", turnId: "turn-1", executionId: "e1", callId: "r3", text: "记下了：王广峰每天都写日报。", at: "2026-12-22T01:45:19.000Z" },
    // Written before entries named their call, and one whose call is no longer on record: shown, and filed under none.
    { kind: "text", role: "assistant", turnId: "turn-1", executionId: "e1", text: "an older line", at: "2026-12-22T01:45:24.000Z" },
    { kind: "tools", at: "2026-12-22T01:45:24.000Z", tools: [{ turnId: "turn-1", executionId: "e1", toolUseId: "u7", callId: "gone", name: "Bash", detail: "echo kept" }] },
    { kind: "tools", at: "2026-12-22T01:45:32.182Z", tools: [
      { turnId: "other-turn", executionId: "e9", toolUseId: "u9", name: "Bash", detail: "echo wrong" },
    ] },
  ];
  const children: unknown[] = [];
  const panel = {
    hidden: true,
    firstChild: undefined as unknown,
    replaceChildren(node?: unknown) { children.length = 0; if (node) children.push(node); this.firstChild = node; },
    appendChild(node: unknown) { children.push(node); },
  };
  const show = vm.runInNewContext(`${MODEL_CALLS_JS.replaceAll("{{@locale}}", "zh")};showModelCalls`, {
    chat: { agentId: "a1", conversation: "routine/brief", entries },
    URLSearchParams,
    el: fakeEl,
    t: fakeT,
    next: { agents: { bob: {} } }, agentName: (id: string) => `name of ${id}`,
    getJson: () => Promise.resolve({ calls, partial: false, received: [{ execution: "f-0", id: "at:a1/fork/f-0" }], children: [
      { id: "at:bob/dm/a1", parent: "at:a1/routine/brief", depth: 0, role: "colleague", agent: "bob", conversation: "dm/a1", started: [{ execution: "d-1", turn: "turn-1" }], at: 1000, until: 3000, calls: 2, tokens: 90 },
      { id: "job:j-1", parent: "at:bob/dm/a1", depth: 1, role: "delegate", agent: "bob", engine: "pi", started: [{ execution: "j-1" }], unplaced: true, at: 2000, until: 2500, calls: 1, tokens: 12 },
      { id: "(hidden)", parent: "at:a1/routine/brief", depth: 0, role: "colleague", agent: "(hidden)", started: [], at: null, until: null, calls: 0, tokens: 7 },
    ] }),
  });
  show({ nextElementSibling: panel }, { conversation: "routine/brief", turnId: "turn-1" }, "a1");
  await new Promise(r => setImmediate(r));
  // What ran under the turn (INV-3591): each execution once, a second level indented under its parent, a hidden one with no name, and what the turn was handed.
  const below = (children[0] as { children: { value?: string; style: Record<string, string> }[] }).children, lines = below.map(line => [line.value, line.style.marginLeft]);
  assert.deepEqual(lines.slice(0, 4), [['ui.next.calls.children:{"count":3}', undefined], ["name of bob · ui.usage.role.colleague · dm/a1", "0px"], ["name of bob · ui.usage.role.delegate · pi", "16px"], ["ui.usage.hidden · ui.usage.role.colleague", "0px"]]);
  assert.match(JSON.stringify(below[2]), /j-1 · ui\.next\.calls\.unplaced/);
  assert.match(JSON.stringify(below[3]), /ui\.next\.calls\.noCalls/);
  assert.equal(below.at(-1)?.value, "ui.next.calls.received f-0");

  // children[0] is modelChildren, then 6 call cards in order, then what is linked to none
  const cards = children.slice(1).map(c => JSON.stringify(c));
  assert.equal(cards.length, 7);
  // The brief and the attempt that failed take nothing, though they began at the same instant as the attempt that answered.
  assert.doesNotMatch(cards[0]!, /RememberFact|明白了/);
  assert.doesNotMatch(cards[1]!, /RememberFact|明白了/);
  // round 0 gets opening text + RememberFact
  assert.match(cards[2]!, /记住一件事 王广峰每天写日报/);
  assert.match(cards[2]!, /明白了，我记下这个情况。/);
  assert.match(cards[2]!, /Kept\./);
  // round 1 asked for two steps side by side, and has both
  assert.match(cards[3]!, /roundSteps:\{\\"first\\":\\"查看任务板\\",\\"count\\":2\}/);
  assert.match(cards[3]!, /t1946/);
  assert.match(cards[3]!, /three entries/);
  // round 2 gets Tasks submit: its entry names no call, and the call recorded that step's own id
  assert.match(cards[4]!, /查看任务板 submit/);
  assert.match(cards[4]!, /submitted/);
  // round 3 gets final reply
  assert.match(cards[5]!, /记下了：王广峰每天都写日报。/);
  assert.doesNotMatch(cards[5]!, /an older line|echo kept/);
  assert.match(cards[6]!, /otherActivity:\{\\"count\\":2\}/);
  assert.match(cards[6]!, /an older line/);
  assert.match(cards[6]!, /echo kept/);
  // other turn's tool never leaks
  assert.doesNotMatch(JSON.stringify(children), /echo wrong/);
});

test("diagnostics view for another conversation never attaches chat.entries, and entries that name no call are all listed as not linked", async () => {
  const show = vm.runInNewContext(`${MODEL_CALLS_JS.replaceAll("{{@locale}}", "en")};showModelCalls`, {
    chat: {
      agentId: "a1",
      conversation: "main",
      entries: [
        { kind: "tools", at: "2026-12-22T01:45:25.000Z", tools: [{ turnId: "t1", executionId: "e1", toolUseId: "u1", name: "Tasks", detail: "read" }] },
        { kind: "text", role: "assistant", turnId: "t1", executionId: "e1", text: "late reply", at: "2026-12-22T01:45:40.000Z" },
      ],
    },
    URLSearchParams,
    el: fakeEl,
    t: fakeT,
    getJson: () => Promise.resolve({
      partial: true,
      children: [],
      calls: [
        { id: "r0", round: 0, attempt: 1, provider: "OpenAI", model: "m", at: Date.parse("2026-12-22T01:45:24.000Z"), executionId: "e1",
          result: { status: "completed", stop: "tool_use", durationMs: 900 } },
      ],
    }),
  });

  // Different conversation: must not attach anything from chat.entries
  const otherChildren: unknown[] = [];
  const otherPanel = {
    hidden: true, firstChild: undefined as unknown,
    replaceChildren(node?: unknown) { otherChildren.length = 0; if (node) otherChildren.push(node); this.firstChild = node; },
    appendChild(node: unknown) { otherChildren.push(node); },
  };
  show({ nextElementSibling: otherPanel }, { conversation: "other", turnId: "t1" }, "a1");
  await new Promise(r => setImmediate(r));
  assert.doesNotMatch(JSON.stringify(otherChildren), /Tasks|late reply|otherActivity/);

  // Same conversation: neither entry names a call, so neither is placed under r0 by when it was written, and both are still shown
  const sameChildren: unknown[] = [];
  const samePanel = {
    hidden: true, firstChild: undefined as unknown,
    replaceChildren(node?: unknown) { sameChildren.length = 0; if (node) sameChildren.push(node); this.firstChild = node; },
    appendChild(node: unknown) { sameChildren.push(node); },
  };
  show({ nextElementSibling: samePanel }, { conversation: "main", turnId: "t1" }, "a1");
  await new Promise(r => setImmediate(r));
  const serialized = JSON.stringify(sameChildren);
  assert.match(serialized, /otherActivity:\{\\"count\\":2\}/);
  assert.match(JSON.stringify(sameChildren.at(-1)), /Tasks.*late reply|late reply.*Tasks/s);
  assert.doesNotMatch(JSON.stringify(sameChildren.slice(0, -1)), /Tasks|late reply/);
});

test("when NEXT_FOLD_JS is loaded, paired tool steps render via stepLine with expandable results", async () => {
  const children: unknown[] = [];
  const panel = {
    hidden: true, firstChild: undefined as unknown,
    replaceChildren(node?: unknown) { children.length = 0; if (node) children.push(node); this.firstChild = node; },
    appendChild(node: unknown) { children.push(node); },
  };
  const context = vm.createContext({
    chat: {
      agentId: "a1",
      conversation: "main",
      entries: [
        { kind: "tools", at: "2026-12-22T01:45:27.951Z", tools: [
          { turnId: "t1", executionId: "e1", toolUseId: "u1", callId: "c1", name: "Tasks", phrase: { zh: "查看任务板", en: "checking the task board" }, detail: "read", result: "t1946 [doing]" },
        ] },
      ],
    },
    URLSearchParams,
    el: (tag: string, cls?: string, value?: unknown) => ({ ...fakeEl(tag, cls, value), dataset: {} as Record<string, string> }),
    t: fakeT,
    clip: (s: string, n: number) => s.slice(0, n),
    clock: () => "05:45 PM",
    getJson: () => Promise.resolve({
      partial: false,
      children: [],
      calls: [
        { id: "c1", round: 0, attempt: 1, provider: "OpenAI", model: "m", at: Date.parse("2026-12-22T01:45:23.628Z"), executionId: "e1",
          result: { status: "completed", stop: "tool_use", durationMs: 4315 } },
      ],
    }),
  });
  vm.runInContext(NEXT_FOLD_JS.replaceAll("{{@locale}}", "zh"), context);
  vm.runInContext(MODEL_CALLS_JS.replaceAll("{{@locale}}", "zh"), context);
  context.showModelCalls({ nextElementSibling: panel }, { conversation: "main", turnId: "t1" }, "a1");
  await new Promise(r => setImmediate(r));
  const serialized = JSON.stringify(children);
  assert.match(serialized, /call-step:c1:u1/);
  assert.match(serialized, /05:45 PM/);
  assert.match(serialized, /t1946 \[doing\]/);
});

test("context title distinguishes comparison, preparation and actual changes, including older records", () => {
  const draw = vm.runInNewContext(`${MODEL_CALLS_JS};drawCallContext`, { t: fakeT, el: fakeEl });
  const show = (extra: object) => draw({
    estimates: { instructions: 10, tools: 20, history: 53910 }, personal: {}, shared: {},
    compared: 43870, trigger: 200000, reductions: [], ...extra,
  });
  const title = (extra: object) => show(extra).children[0].value;
  assert.match(title({}), /43,870 \/ 200,000/);
  assert.equal(title({ compared: undefined }), "ui.next.calls.context");
  assert.match(title({ preparing: true }), /preparing/);
  const summary = { outcome: "summary", covers: 8, tokensBefore: 2500, tokensAfter: 180,
    check: { entries: 321, maxEntries: 320, tokens: 3200, threshold: 200000 } };
  assert.match(title({ reductions: [summary] }), /summary.*2,500 → 180/);
  assert.match(JSON.stringify(show({ reductions: [summary] })), /calls.before.*321/);
  assert.match(title({ reductions: [{ ...summary, outcome: "trim" }] }), /trim/);
  const failed = title({ reductions: [{ ...summary, outcome: "notSaved" }] });
  assert.match(failed, /notSaved/);
  assert.doesNotMatch(failed, /→/);
});

test("prefix changes appear without recordings or known cache counts, old calls still render", () => {
  const draw = vm.runInNewContext(`${MODEL_CALLS_JS};drawModelCall`, { t: fakeT, el: fakeEl });
  const row = { at: 1, round: 0, model: "fixture", provider: "test", result: { status: "completed" } };
  assert.doesNotMatch(JSON.stringify(draw(row)), /prefix\./);
  const prefix = { state: "compared", changes: ["toolSet", "history"], added: 1, removed: 2, common: 3, before: 4, after: 6, gapMs: 1000, sameTurn: false };
  const shown = JSON.stringify(draw({ ...row, result: { ...row.result, prefix } }));
  for (const key of ["prefix.across", "prefix.toolSet", "prefix.history", "prefix.notice", "unreported"]) assert.ok(shown.includes(key), key);
  const line = vm.runInNewContext(`${MODEL_CALLS_JS};prefixLine`, { t: fakeT });
  const detail = line({ ...prefix, annotationAt: 1, message: { index: 4, block: 2, from: "toolResult", to: "toolResult", shorterResult: true } });
  assert.match(detail, /prefix.annotation.*prefix.block.*prefix.kind.toolResult.*prefix.shorter/);
  assert.doesNotMatch(line({ ...prefix, annotationAt: 1, changes: [] }), /prefix.same|prefix.history/);
});
