/** The health page as a reader meets it (docs/136): what it says of what is known, what is not, and what was asked for last. */

import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { PAGE_READ_JS } from "./page-read.ts";
import { MESSAGES } from "../i18n/messages.ts";
import { NEXT_CONTEXT_VIEW_JS } from "./next-context-view-ui.ts";
import { NEXT_HEALTH_JS } from "./next-health-ui.ts";
import { NEXT_SPEND_JS } from "./next-spend-ui.ts";

class Node {
  kids: Node[] = []; attributes: Record<string, string> = {}; dataset: Record<string, string> = {}; heard: Record<string, ((event?: object) => void)[]> = {}; id = ""; value = "";
  props: Record<string, string> = {};
  style = { setProperty: (name: string, value: string) => { this.props[name] = value; } } as Record<string, unknown>;
  classList = { add: (name: string) => { this.cls += ` ${name}`; } };
  tag: string; cls: string; text: string;
  constructor(tag: string, cls = "", text = "") { this.tag = tag; this.cls = cls; this.text = text; }
  get textContent(): string { return [this.text, ...this.kids.map(kid => kid.textContent)].filter(Boolean).join(" "); }
  get lastChild() { return this.kids.at(-1); }
  get children() { return this.kids; }
  get all(): Node[] { return [this, ...this.kids.flatMap(kid => kid.all)]; }
  appendChild(kid: Node) { this.kids.push(kid); return kid; }
  insertBefore(kid: Node, before: Node) { this.kids.splice(this.kids.indexOf(before), 0, kid); }
  replaceChildren(...kids: Node[]) { this.kids = kids; }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  removeAttribute() {}
  contains() { return false; }
  remove() {}
  addEventListener(name: string, run: () => void) { this.heard[name] = [...(this.heard[name] ?? []), run]; }
  fire(name: string, event?: object) { for (const run of this.heard[name] ?? []) run(event); }
}

const none = { n: 0 }, timed = (typical: number, slow?: number) => ({ n: 40, typical, ...(slow ? { slow } : {}) });
const point = (at: string, more = {}) => ({ at, finished: 0, stopped: 0, failed: 0, unknown: 0, turn: none, firstText: none, ...more });
const report = (more = {}) => ({
  turns: { total: 12, finished: 9, stopped: 1, failed: 1, unknown: 1, running: 0, time: timed(42_000, 180_000) }, why: [{ end: "failed", why: "timeout", n: 1 }, { end: "stopped", why: "a_later_word", n: 1 }],
  calls: { calls: 30, failed: 1, cancelled: 0, unknown: 2, rate: 1 / 28, firstText: timed(1_800), took: timed(6_000, 20_000) },
  trend: { step: "day", points: [point("2026-12-20", { finished: 5, turn: timed(40_000, 90_000), firstText: timed(1_500) }), point("2026-12-21"), point("2026-12-22", { finished: 4, stopped: 1, failed: 1, unknown: 1, turn: timed(50_000, 180_000) })] },
  models: { rows: [{ provider: "p", model: "m-1", calls: 30, rate: 1 / 28, firstText: timed(1_800), took: timed(6_000, 20_000) }], rest: { n: 0, count: 0 } },
  tools: { all: { calls: 5, failed: 0, unknown: 1, rate: undefined }, rows: [{ tool: "(hidden)", calls: 5, failed: 0, refused: 1, asked: 2, notRun: 1, unknown: 1, took: none }], rest: { n: 3, count: 14 } },
  waits: { all: { total: 0, expired: 0, time: none }, rows: [] },
  routines: { all: { runs: 2, done: 1, partial: 1, failed: 0 }, rows: [{ routine: "ada:digest", name: "Morning digest", runs: 2, done: 1, partial: 1, failed: 0, blocked: 0, unknown: 0, skipped: 3, time: timed(5_000) }], rest: { n: 0, count: 0 } },
  agents: [{ value: "ada", turns: 9 }, { value: "a1b2c3d4e5", turns: 3 }], timeZone: "UTC", record: { callsFrom: Date.parse("2026-12-01T00:00:00Z"), cut: true, damaged: false }, ...more,
});

function page() {
  const reads: { url: URL; answer: (got: unknown) => void; refuse: (error: object) => void }[] = [], words = MESSAGES.en as Record<string, string>, view = new Node("main");
  const el = (tag: string, cls?: string, text?: string) => new Node(tag, cls, text), next = { view: "health", agents: { ada: {} } } as Record<string, any>;
  const scope = vm.createContext({ next, el, URLSearchParams, Date, Intl, MSG: words, agentName: () => "Ada", navigateView: () => {}, cachePercent: () => "", usageShort: String, view,
    document: { activeElement: null, getElementById: () => null, createTextNode: (text: string) => new Node("#text", "", text), createElementNS: (_: string, tag: string) => new Node(tag) },
    t: (key: string, data: Record<string, unknown> = {}) => { assert.ok(words[key], key); return words[key]!.replace(/\{(\w+)\}/g, (_, name) => { assert.ok(name in data, `${key} has no ${name}`); return String(data[name]); }); },
    getJson: (url: string) => new Promise((answer, refuse) => reads.push({ url: new URL(url, "http://x"), answer, refuse })) });
  // The served page has its words put in and its escapes cooked; neither is what is tested here.
  vm.runInContext([PAGE_READ_JS, NEXT_CONTEXT_VIEW_JS, NEXT_SPEND_JS, NEXT_HEALTH_JS].join("\n").replaceAll("{{@locale}}", "en"), scope);
  const press = (text: string) => { const found = view.all.find(node => node.tag === "button" && node.text === text); assert.ok(found, text); found.fire("click"); };
  const row = (first: string) => view.all.filter(node => node.tag === "tr").map(node => node.kids.map(cell => cell.textContent)).find(cells => cells[0]!.startsWith(first));
  return { view, reads, next, press, row, open: () => vm.runInContext("renderHealthPage(view)", scope) };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test("the page says how much is known: a rate over what has an end, a dash where there is none, and what is unknown beside it", async () => {
  const { view, reads, row, open } = page();
  open(); assert.match(view.textContent, /Reading the record/);
  reads[0]!.answer(report()); await settle();
  const text = view.textContent;
  assert.match(text, /Turns finished 81\.8% Of 11 · 1 failed · 1 stopped/, "the one with no known end is in no rate");
  assert.match(text, /4 with no known result.*1 turns have no recorded end.*2 model calls.*1 tool calls/);
  assert.match(text, /Whole turn 42\.0 s Slowest 10%: 3 min/);
  assert.match(text, /First text 1\.8 s Too few to show the slowest 10%/);
  assert.match(text, /Tool failures – 0 of 5 calls/, "five calls that never ran are no failure rate of zero");
  assert.match(text, /Waiting for a person – Nobody was asked/);
  assert.match(text, /Routines 1 of 2 done 1 partial · 0 failed/);
  assert.match(text, /starts .*Older calls were removed and cannot be recovered/);
  assert.deepEqual(row("Timed out"), ["Timed out Failed", "1", "9.1%"]);
  assert.ok(row("a_later_word"), "a reason this page has no word for is shown as it was written");
  assert.deepEqual(row("Not yours to see"), ["Not yours to see, or not known whose", "5", "–", "0", "1", "2", "1", "1", "–", "–"]);
  assert.match(text, /3 more, 14 times in all/);
  assert.deepEqual(row("Morning digest")?.slice(1, 8), ["2", "1", "1", "0", "0", "0", "3"]);
  assert.doesNotMatch(text, /undefined|NaN/);
});

test("a day with nothing timed is a gap in the line, and a day between two gaps is a dot", async () => {
  const { view, reads, open } = page();
  open(); reads[0]!.answer(report()); await settle();
  const chart = view.all.find(node => node.id === "health-turn")!, typical = chart.all.find(node => node.tag === "path" && node.attributes.class === "typical")!;
  assert.equal(typical.attributes.d!.match(/M/g)?.length, 2); assert.doesNotMatch(typical.attributes.d!, /L|NaN/);
  assert.equal(chart.all.some(node => node.attributes.class === "between"), false);
  assert.deepEqual(chart.all.filter(node => node.cls === "health-dot").map(node => node.dataset.at), ["slow", "typical", "slow", "typical"]);
  const days = view.all.find(node => node.id === "health-ends")!;
  days.fire("focus"); days.fire("keydown", { key: "ArrowLeft", preventDefault() {} });
  assert.match(days.lastChild!.textContent, /^12-21 Finished 0/, "the arrow keys read the empty day too");
});

test("the filter asks for that agent, only the last answer is shown, and an agent no longer readable is let go", async () => {
  const { view, reads, press, open } = page();
  open(); reads[0]!.answer(report()); await settle();
  const pick = view.all.find(node => node.id === "health-agent")!;
  assert.match(pick.textContent, /Ada · 9.*Removed agent \(a1b2c3d4\) · 3/);
  press("90 days"); press("Today");
  const days = (url: URL) => Math.round((Date.now() - Number(url.searchParams.get("from"))) / 86_400_000);
  assert.ok(days(reads[1]!.url) >= 88 && days(reads[2]!.url) <= 1);
  reads[2]!.answer(report({ waits: { all: { total: 7, expired: 2, time: timed(60_000) }, rows: [] } })); await settle();
  reads[1]!.answer(report()); await settle();
  assert.match(view.textContent, /Asked 7 times · 2 expired/, "the answer that was overtaken changes nothing");
  pick.value = "=ada"; pick.fire("change");
  assert.equal(reads.at(-1)!.url.searchParams.get("f.agent"), "ada");
  const before = reads.length; reads.at(-1)!.answer(report({ gone: true })); await settle();
  assert.deepEqual([reads.length, reads.at(-1)!.url.searchParams.has("f.agent")], [before + 1, false]);
  reads.at(-1)!.refuse({ message: "no", status: 403 }); await settle();
  assert.match(view.textContent, /The record could not be read: no/); assert.doesNotMatch(view.textContent, /Morning digest/, "figures that may no longer be read are taken off the page");
});

test("nothing on record is said in one line, not in tables of nothing", async () => {
  const { view, reads, open } = page();
  open(); reads[0]!.answer(report({ turns: { total: 0, finished: 0, stopped: 0, failed: 0, unknown: 0, running: 0, time: none }, calls: { calls: 0, unknown: 0, firstText: none }, tools: { all: { calls: 0, unknown: 0 }, rows: [], rest: { n: 0, count: 0 } },
    routines: { all: { runs: 0 }, rows: [], rest: { n: 0, count: 0 } }, agents: [], record: { cut: false, damaged: false } })); await settle();
  assert.match(view.textContent, /Nothing on record in this range/); assert.equal(view.all.some(node => node.tag === "table"), false);
});
