/**
 * The recap on the page (docs/137): what counts as coming back, when it is asked for, what the card says and from whose
 * words, and that it goes away once something new is said.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { MESSAGES, tr } from "../i18n/messages.ts";
import { NEXT_RECAP_CSS, NEXT_RECAP_JS } from "./next-recap-ui.ts";
import { NEXT_PAGE } from "./page-locale.ts";
import { PAGE_READ_JS } from "./page-read.ts";

class Node {
  children: Node[] = []; dataset: Record<string, string> = {}; on: Record<string, () => void> = {}; attrs: Record<string, string> = {}; type = ""; title = ""; checked = false;
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(name: string, run: () => void) { this.on[name] = run; }
  setAttribute(name: string, value: string) { this.attrs[name] = value; }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).filter(Boolean).join(" | "); }
  of(name: string): Node[] { return this.all().filter(node => node.cls === name || node.tag === name); }
}

const AT = "2026-12-24T17:00:00.000Z";
const RUN = { slug: "digest", boxId: "home", name: "Morning digest", outcome: "unreported", at: AT, endedAt: AT, run: "r1", conversation: "routine/digest", agentId: "ada", count: 3, wrong: 1 };
const RECAP = { at: AT, text: "The draft is <b>ready</b>.", through: AT, runs: [RUN] };

function page(answers: (body: Record<string, unknown>) => unknown = () => ({ recap: null })) {
  const asked: Record<string, unknown>[] = [], listeners: Record<string, () => void> = {}, timers: { run: () => void; ms: number }[] = [], opened: unknown[][] = [], state = { now: 1_000_000, drawn: 0 };
  const listen = (name: string, run: () => void) => { listeners[name] = run; };
  const chat = { agentId: "ada", conversation: "main", loadedFor: "ada", live: null as unknown, unread: [] as unknown[], entries: [] as unknown[], recap: null as unknown };
  const document = { visibilityState: "visible", addEventListener: listen };
  const context = vm.createContext({
    chat, next: { view: "chat" }, settings: { me: { preferences: {} as Record<string, unknown> } }, document, window: { addEventListener: listen },
    chatTarget: () => `${chat.agentId}/${chat.conversation}`, sessionIsMain: () => chat.conversation === "main", chatVisible: () => document.visibilityState === "visible" && context.next.view === "chat",
    postJson: (path: string, body: Record<string, unknown>) => { asked.push({ path, ...body }); return Promise.resolve(path === "/api/recap" ? answers(body) : { preferences: body.recap ? { recap: body.recap } : {} }); },
    render: () => { state.drawn++; }, failed: () => {}, el: (tag: string, cls?: string, text?: unknown) => new Node(tag, cls, text === undefined ? "" : String(text)),
    t: (key: string, vars?: Record<string, string>) => tr(key, "en", vars), nextAgo: () => ({ key: "minutes", n: 5 }), runWhen: () => "09:00",
    runOutcome: (run: { outcome: string }) => `outcome:${run.outcome}`, nextRunKind: (outcome: string) => (outcome === "done" ? "ok" : outcome === "unreported" ? "" : "wrong"), openRun: (...args: unknown[]) => opened.push(args),
    setTimeout: (run: () => void, ms: number) => timers.push({ run, ms }), clearTimeout: () => { timers.length = 0; }, Date: Object.assign(function () {}, { now: () => state.now, parse: Date.parse }), Number, String, JSON, Math,
  }) as vm.Context & { next: { view: string }; settings: { me: { preferences: Record<string, unknown> } } };
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_RECAP_JS, context);
  const call = <T>(code: string) => vm.runInContext(code, context) as T;
  return { context, chat, asked, listeners, timers, opened, state, document, call, settle: () => new Promise(resolve => setImmediate(resolve)), card: () => call<Node | null>("recapCard()") };
}

test("it is asked for once each time a person comes: not on every drawing, again after another tab, another view or a while without focus", async () => {
  const h = page();
  h.call("recapLook(); recapLook()"); await h.settle();
  assert.deepEqual(h.asked, [{ path: "/api/recap", agent: "ada", moment: "return" }]);
  h.document.visibilityState = "hidden"; h.listeners.visibilitychange!(); h.call("recapLook()");
  assert.equal(h.asked.length, 1, "nobody is looking: nothing is asked");
  h.document.visibilityState = "visible"; h.listeners.visibilitychange!();
  assert.equal(h.asked.length, 2);
  h.listeners.blur!(); h.state.now += 60_000; h.listeners.focus!();
  assert.equal(h.asked.length, 2, "a minute in another window is not coming back");
  h.listeners.blur!(); h.state.now += 6 * 60_000; h.listeners.focus!();
  assert.equal(h.asked.length, 3);
});

test("on a phone, back at the list of agents and into the same conversation again is coming back", () => {
  const h = page(); let open = true;
  h.context.chatVisible = () => open;
  h.call("recapLook()"); open = false; h.call("recapLook()"); // the list is drawn over it
  assert.equal(h.asked.length, 1);
  open = true; h.call("recapLook()");
  assert.equal(h.asked.length, 2);
});

test("only the agent's main conversation has one, and only once it is on the page", () => {
  const h = page();
  h.chat.loadedFor = ""; h.call("recapLook()");
  h.chat.loadedFor = "ada"; h.chat.conversation = "chat/2"; h.call("recapLook()");
  assert.equal(h.asked.length, 0);
});

test("a scheduled task's turn that ended is asked about, and asked again only where the moment was wrong", async () => {
  let answer: unknown = { recap: null, again: 120_000 };
  const h = page(() => answer);
  h.call(`recapEvent({ type: "turn_finished", conversation: "chat/2" }); recapEvent({ type: "tool_start", conversation: "routine/digest" })`);
  assert.equal(h.asked.length, 0);
  h.call(`recapEvent({ type: "turn_finished", conversation: "routine/digest" })`); await h.settle();
  assert.deepEqual(h.asked, [{ path: "/api/recap", agent: "ada", moment: "run", conversation: "routine/digest" }]);
  assert.deepEqual(h.timers.map(timer => timer.ms), [120_500]);
  answer = { recap: RECAP }; h.timers[0]!.run(); await h.settle();
  assert.equal(h.asked.length, 2); assert.equal(h.timers.length, 0); assert.equal(h.state.drawn, 1);
  assert.ok(h.card());
  answer = { recap: null, again: 1_000 };
  h.call(`recapEvent({ type: "turn_finished", conversation: "routine/digest" })`);
  for (let i = 0; i < 9; i++) { await h.settle(); h.timers[0]?.run(); }
  assert.equal(h.asked.length, 8, "five more tries, then it is left for the next visit");
});

test("the card: the model's words as plain text, and each task with the outcome the host recorded", () => {
  const h = page();
  h.chat.recap = { key: "ada/main", recap: { ...RECAP, more: 2 } };
  const card = h.card()!;
  assert.equal(card.of("recap-text")[0]!.textContent, "The draft is <b>ready</b>.", "set as text, never as markup");
  assert.equal(card.of("button")[0]!.text(), "Morning digest | outcome:unreported | 5 min ago · 3 runs · 1 not reported done");
  assert.equal(card.of("recap-state")[0]!.dataset.kind, "", "a run that never said how it went is not coloured as done");
  assert.equal(card.of("recap-more")[0]!.textContent, "And 2 more");
  card.of("button")[0]!.on.click!();
  assert.deepEqual(JSON.parse(JSON.stringify(h.opened[0])), [{ slug: "digest", boxId: "home", name: "Morning digest" }, { run: "r1", own: true, conversation: "routine/digest", agentId: "ada", at: AT, outcome: "unreported" }]);
  h.chat.recap = { key: "ada/main", recap: { ...RECAP, text: "" } };
  assert.equal(h.card()!.of("recap-text").length, 0, "no words: the record alone");
});

test("it goes once something new is said, and stays through what is not said to anybody", () => {
  const h = page(), said = (over: Record<string, unknown>) => ({ kind: "text", role: "user", text: "x", at: "2026-12-24T17:30:00.000Z", ...over });
  h.chat.recap = { key: "ada/main", recap: RECAP };
  for (const entry of [said({ at: "2026-12-24T16:59:00.000Z" }), said({ background: true }), said({ source: "routine" }), said({ kind: "tools" }), said({ aside: true })]) { h.chat.entries = [entry]; assert.ok(h.card(), JSON.stringify(entry)); }
  for (const entry of [said({}), said({ role: "assistant" }), said({ kind: "status" })]) { h.chat.entries = [entry]; assert.equal(h.card(), null, JSON.stringify(entry)); }
  h.chat.entries = []; h.chat.live = {}; assert.equal(h.card(), null, "an answer is being written");
  h.chat.live = null; h.chat.unread = [{}]; assert.equal(h.card(), null, "a message is on its way");
  h.chat.unread = []; h.chat.agentId = "bo"; assert.equal(h.card(), null, "another agent's");
});

test("an answer that comes after the person moved on is not drawn in the conversation they are in", async () => {
  const h = page(() => ({ recap: RECAP }));
  h.call("recapLook()"); h.chat.agentId = "bo"; await h.settle();
  assert.equal(h.chat.recap, null); assert.equal(h.state.drawn, 0);
});

test("the switch in Settings: off is kept with the person and takes the card away, on again asks at the next look", async () => {
  const h = page(), setting = h.call<Node>("recapSetting()"), tick = setting.of("input")[0]!;
  assert.equal(tick.checked, true);
  h.chat.recap = { key: "ada/main", recap: RECAP };
  tick.checked = false; tick.on.change!(); await h.settle();
  assert.deepEqual(h.asked, [{ path: "/api/me/preferences", recap: "off" }]);
  assert.equal(h.chat.recap, null); assert.equal(h.context.settings.me.preferences.recap, "off");
  const again = h.call<Node>("recapSetting()").of("input")[0]!;
  assert.equal(again.checked, false);
  again.checked = true; again.on.change!(); await h.settle();
  assert.deepEqual(h.asked[1], { path: "/api/me/preferences", recap: null });
});

test("both languages have every word, and the page carries the styles and the code", () => {
  const keys = [...NEXT_RECAP_JS.matchAll(/"(ui\.next\.recap\.[a-zA-Z]+)"/g)].map(match => match[1]!);
  assert.ok(keys.length >= 8);
  for (const locale of ["en", "zh"] as const) for (const key of keys) assert.ok(MESSAGES[locale][key], `${locale} ${key}`);
  for (const locale of ["en", "zh"] as const) { const html = NEXT_PAGE(locale); assert.ok(html.includes("function recapCard(")); assert.ok(html.includes(NEXT_RECAP_CSS.trim().slice(0, 60))); }
});
