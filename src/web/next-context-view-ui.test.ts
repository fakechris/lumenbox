import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { contextView, FILLS } from "../host/context-view.ts";
import { ModelCalls } from "../host/model-calls.ts";
import { contextSession, wakeStorm } from "../host/testing/context-session.ts";
import { MESSAGES } from "../i18n/messages.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { NEXT_CONTEXT_VIEW_CSS, NEXT_CONTEXT_VIEW_JS } from "./next-context-view-ui.ts";
import { MODEL_CALLS_JS } from "./next-model-calls-ui.ts";

useTempDirCleanup();

class Node {
  kids: Node[] = []; style: Record<string, string> = {}; attributes: Record<string, string> = {}; text = "";
  hidden = false; isConnected = true; tabIndex = 0; className: string; onclick?: () => void; ontoggle?: () => void; onkeydown?: (event: object) => void; open = false;
  offsetLeft = 0; clientWidth = 0; scrollLeft = 0; scrollWidth = 0;
  readonly tag: string; private readonly page: { activeElement?: Node };
  constructor(page: { activeElement?: Node }, tag: string, cls = "", text?: unknown) { this.page = page; this.tag = tag; this.className = cls; if (text != null) this.text = String(text); }
  get firstChild() { return this.kids[0]; }
  get lastChild() { return this.kids.at(-1); }
  get textContent(): string { return this.text + this.kids.map(kid => kid.textContent).join(" "); }
  set textContent(value: string) { this.text = value; this.kids = []; }
  appendChild(kid: Node) { this.kids.push(kid); return kid; }
  replaceChildren(...kids: Node[]) { this.kids = kids; }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  focus() { this.page.activeElement = this; }
  all(cls: string): Node[] { return this.kids.flatMap(kid => [...(kid.className.split(" ").includes(cls) ? [kid] : []), ...kid.all(cls)]); }
}

function page(lang: "en" | "zh", count: number, rows: string = contextSession({ agentId: "A", conversation: "chat" }, count), setting?: number) {
  const path = join(tempDir("context-ui-"), "calls");
  writeFileSync(path, rows);
  const calls = new ModelCalls(path), all = calls.read("A", "chat", undefined), document: { activeElement?: Node } = {}, asked: string[] = [];
  const words = MESSAGES[lang] as Record<string, string>;
  const context = vm.createContext({
    document, URLSearchParams, el: (tag: string, cls?: string, text?: unknown) => new Node(document, tag, cls, text),
    t: (key: string, data: Record<string, unknown> = {}) => { assert.ok(words[key], `no words for ${key}`); return words[key]!.replace(/\{(\w+)\}/g, (_, name) => String(data[name])); },
    getJson: async (url: string) => {
      asked.push(url);
      const query = new URLSearchParams(url.split("?")[1]);
      return query.get("context") ? JSON.parse(JSON.stringify(contextView(all.calls, all.partial, setting))) : calls.read("A", "chat", query.get("calls")!);
    },
  });
  vm.runInContext(MODEL_CALLS_JS.replaceAll("{{@locale}}", lang) + NEXT_CONTEXT_VIEW_JS, context);
  const [open, hold] = (context as unknown as { contextEntry: (a: string, c: string) => [Node, Node] }).contextEntry("A", "chat");
  return { open, hold, document, asked };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

for (const lang of ["en", "zh"] as const) test(`the view names the largest part, the compactions and the slowest step before anything is opened (${lang})`, async () => {
  const { open, hold } = page(lang, 60);
  open.onclick!(); await settle();
  const facts = hold.all("ctx-facts")[0]!.textContent;
  assert.match(facts, lang === "en" ? /Tool results ≈ [\d,]+ tokens \(\d+%\)/ : /工具结果 ≈ [\d,]+ ?词元（\d+%）/);
  assert.match(facts, lang === "en" ? /Before request \d+/ : /第 ?\d+ ?次请求之前/);
  assert.match(facts, lang === "en" ? /1 min 35 s/ : /1 ?分 ?35 ?秒/);
  assert.equal(hold.all("ctx-col").length, 60);
  assert.doesNotMatch(hold.textContent, /undefined|NaN|\[object/);
  open.onclick!();
  assert.equal(hold.firstChild, undefined, "closed, it holds nothing");
});

test("a column opens that request's own call card and closing it goes back to the column", async () => {
  const { open, hold, document, asked } = page("en", 30);
  open.onclick!(); await settle();
  const col = hold.all("ctx-col")[4]!;
  col.focus(); col.onclick!(); await settle();
  assert.match(asked.at(-1)!, /calls=turn-1$/);
  const box = hold.all("ctx-open")[0]!;
  assert.match(box.textContent, /call-4\b/);
  assert.equal(col.attributes["aria-pressed"], "true");
  box.firstChild!.onclick!();
  assert.equal(box.hidden, true);
  assert.equal(document.activeElement, col);
});

test("a column is told by words and marks, keys move along them, and the tool list filters", async () => {
  const { open, hold, document } = page("en", 30);
  open.onclick!(); await settle();
  const cols = hold.all("ctx-col");
  assert.match(cols[11]!.attributes["aria-label"]!, /Request 12 .*Failed.*✕ Failed \(transient\)/);
  assert.match(cols[0]!.attributes["aria-label"]!, /History \(not split\) [\d,]+/);
  assert.equal(cols.filter(col => col.tabIndex === 0).length, 1);
  const key = (name: string) => hold.all("ctx-cols")[0]!.onkeydown!({ key: name, target: document.activeElement, preventDefault() {} });
  cols[29]!.focus(); key("ArrowLeft");
  assert.equal(document.activeElement, cols[28]);
  key("Home"); assert.equal(document.activeElement, cols[0]);
  const list = hold.all("ctx-steps")[0]!, picks = hold.all("ctx-pick")[1]!.kids;
  assert.match(list.textContent, /Not recorded/, "the tool the host went down under has no time, not zero");
  picks[1]!.onclick!();
  assert.ok(list.kids.length > 0 && list.kids.every(row => /Failed/.test(row.textContent)));
  picks.at(-1)!.onclick!();
  assert.equal(list.kids.length, 1);
});

for (const lang of ["en", "zh"] as const) test(`older rows say what they do not hold, and an unknown outcome is not a failure (${lang})`, async () => {
  const none = { body: 0, index: 0 }, context = { estimates: { instructions: 100, tools: 200, history: 1_000 }, trigger: 6_000, window: 9_000, messages: 1, personal: none, shared: none, reductions: [] };
  const call = (id: string, at: number, stop: string) => [
    { agentId: "A", conversation: "chat", id, at, turnId: "T", executionId: "E", workId: "W", continuation: 0, round: 0, attempt: 1, provider: "example", model: "one", context },
    { id, result: { status: "completed", stop, durationMs: 100 } }];
  const rows = [...call("a", 1_000, "tool_use"), ...call("b", 8_000, "tool_use"), { id: "b", tool: { use: "x", name: "send_mail", at: 8_100, ms: 50, status: "unknown" } }];
  const { open, hold } = page(lang, 0, `${rows.map(row => JSON.stringify(row)).join("\n")}\n`);
  open.onclick!(); await settle();
  const text = hold.textContent, times = hold.all("ctx-time")[0]!.textContent;
  assert.match(text, lang === "en" ? /history over 6,000 \(source not recorded\)/ : /6,000 ?时压缩（来源未记录）/);
  assert.match(text, lang === "en" ? /Window 9,000 \(source not recorded\)/ : /9,000（来源未记录）/);
  assert.match(times, lang === "en" ? /Not recorded +6\.9 s/ : /未记录 +6\.9 s/);
  assert.match(times, lang === "en" ? /Waiting for approval +Not recorded/ : /等人批准 +未记录/);
  const picks = hold.all("ctx-pick")[1]!.kids.map(kid => kid.textContent);
  assert.deepEqual(picks, lang === "en" ? ["All 1", "Failed 0", "Outcome unknown 1", "Slow (10 s or more) 0"] : ["全部1", "失败0", "结果未知1", "慢（≥10 秒） 0"]);
});

for (const lang of ["en", "zh"] as const) test(`a storm of failed wakes is said in one line that opens its first and last turn (${lang})`, async () => {
  const { open, hold, asked } = page(lang, 0, wakeStorm({ agentId: "A", conversation: "chat" }, 42), 200_000);
  open.onclick!(); await settle();
  const rows = hold.all("ctx-notable")[0]!.kids[1]!.kids;
  assert.equal(rows.length, 2);
  assert.match(rows[0]!.textContent, lang === "en" ? /background job, job-1\) set off 42 turns in a row, and all of them failed\. Recorded reason, each time: usage limit reached/ : /后台任务 ?job-1）连续触发 ?42 ?个回合，全部失败。已记录的原因都是 ?额度用完/);
  assert.match(rows[1]!.textContent, /60,000.*200,000/);
  const gos = rows[0]!.all("ctx-go");
  assert.equal(gos.length, 2);
  gos[1]!.onclick!(); await settle();
  assert.match(asked.at(-1)!, /calls=turn-41$/);
  assert.match(hold.all("ctx-open")[0]!.textContent, /wake-41\b/);
});

for (const lang of ["en", "zh"] as const) test(`with records missing, the line says what was seen and not that every turn failed (${lang})`, async () => {
  const { open, hold } = page(lang, 0, `${wakeStorm({ agentId: "A", conversation: "chat" }, 3)}{torn\n`);
  open.onclick!(); await settle();
  const said = hold.all("ctx-notable")[0]!.textContent;
  assert.match(said, lang === "en" ? /^Worth a look 3 failed requests are on record.*some call records are missing/ : /已记录 ?3 ?次失败请求，部分调用记录缺失/);
  assert.doesNotMatch(said, lang === "en" ? /all of them failed/ : /全部失败/);
});

test("each rule has its words, and an ordinary conversation has no such heading", async () => {
  const busy = page("en", 200);
  busy.open.onclick!(); await settle();
  const said = busy.hold.all("ctx-notable")[0]!.textContent;
  assert.match(said, /Cache hits fell sharply after a compaction, \d+ in all\. The latest went from 90% to 0%/);
  assert.match(said, /The slowest step: \w+, 1 min 35 s/);
  assert.doesNotMatch(said, /undefined|NaN|Not recorded/);
  const quiet = page("en", 4);
  quiet.open.onclick!(); await settle();
  assert.equal(quiet.hold.all("ctx-notable").length, 0);
});

test("every part has its colour in both themes", () => {
  for (const fill of FILLS) assert.equal(NEXT_CONTEXT_VIEW_CSS.split(`--f-${fill}:#`).length - 1, 2, fill);
});
