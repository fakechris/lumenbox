/**
 * What is read beside the conversation (INV-3532, INV-3533): the middle is always the agent's main conversation, whatever is
 * opened and from wherever; what happens in one conversation is never drawn in the other; opening from inside a session
 * goes one deeper, and back takes one step to where it was opened.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_AUTO_JS } from "./next-auto-ui.ts";
import { NEXT_BESIDE_SAY_JS } from "./next-beside-say-ui.ts";
import { NEXT_BESIDE_JS } from "./next-beside-ui.ts";
import { CHAT_SYNC_JS } from "./next-chat-sync.ts";
import { NEXT_CHAT_JS } from "./next-chat-ui.ts";
import { NEXT_DELEGATE_JS } from "./next-delegate-ui.ts";
import { NEXT_EVENTS_JS } from "./next-events-ui.ts";
import { NEXT_FORK_JS } from "./next-fork-ui.ts";
import { NEXT_LAND_JS } from "./next-land-ui.ts";
import { NEXT_PLACE_JS } from "./next-place-ui.ts";
import { NEXT_READ_JS } from "./next-read-ui.ts";
import { NEXT_SCREEN_JS } from "./next-screen-ui.ts";
import { NEXT_SESSION_JS } from "./next-session-ui.ts";
import { NEXT_SIDE_FIT_JS } from "./next-side-fit-ui.ts";
import { NEXT_SIDE_TABS_JS } from "./next-side-tabs-ui.ts";
import { NEXT_TOPICS_JS } from "./next-topics-ui.ts";
import { NEXT_PAGE } from "./page-locale.ts";

/** One function's source out of a page script, by name. */
function source(script: string, name: string): string {
  const from = script.indexOf(`\nfunction ${name}(`);
  assert.ok(from >= 0, `${name} is in the page`);
  let depth = 0;
  for (let at = script.indexOf("{", from); at < script.length; at++) {
    if (script[at] === "{") depth++;
    else if (script[at] === "}" && --depth === 0) return script.slice(from, at + 1);
  }
  throw new Error(`${name} does not end`);
}

type Heard = (event: Record<string, unknown>) => void;
class Node {
  children: Node[] = []; parent: Node | null = null; heard: Record<string, Heard[]> = {}; dataset: Record<string, string> = {}; style = {}; attributes: Record<string, string> = {};
  hidden = false; id = ""; type = ""; title = ""; value = ""; disabled = false; open = false; seen = 0; scrollTop = 0; scrollHeight = 0; clientHeight = 500; focused = 0;
  classes = new Set<string>(); classList = { add: (name: string) => { this.classes.add(name); }, remove: (name: string) => { this.classes.delete(name); } };
  constructor(readonly tag: string, readonly className = "", public textContent = "") {}
  get firstChild(): Node | null { return this.children[0] ?? null; }
  get lastChild(): Node | null { return this.children.at(-1) ?? null; }
  appendChild(child: Node) { child.parent = this; this.children.push(child); return child; }
  replaceChildren(...children: Node[]) { this.children = []; for (const child of children) this.appendChild(child); }
  replaceWith(other: Node) { const at = this.parent!.children.indexOf(this); other.parent = this.parent; this.parent!.children[at] = other; }
  remove() { this.parent!.children = this.parent!.children.filter(child => child !== this); }
  addEventListener(name: string, run: Heard) { if (!this.heard[name]) this.heard[name] = []; this.heard[name].push(run); }
  on(name: string) { for (const run of this.heard[name] ?? []) run({ preventDefault() {}, key: "Enter" }); }
  press() { this.on("click"); }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  getAttribute(name: string) { return this.attributes[name] ?? null; }
  focus() { this.focused++; }
  scrollIntoView() { this.seen++; }
  contains(other: Node) { return this.all().includes(other); }
  /** What a browser does with an event on this element: everything it is inside of hears it too. */
  fire(name: string, more: Record<string, unknown> = {}) { for (let at: Node | null = this; at; at = at.parent) for (const run of at.heard[name] ?? []) run({ target: this, currentTarget: at, ...more }); }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  is(selector: string): boolean {
    if (selector.includes(", ")) return selector.split(", ").some(one => this.is(one));
    const under = /^#(\S+) (\[.*)$/.exec(selector);
    if (under) { let at = this.parent; while (at && at.id !== under[1]) at = at.parent; return !!at && this.is(under[2]!); }
    const data = /^\[data-([a-z-]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (data) { const held = this.dataset[data[1]!.replace(/-(.)/g, (_, letter: string) => letter.toUpperCase())]; return held !== undefined && (data[2] === undefined || held === data[2]); }
    return selector.startsWith(".") ? this.className.split(" ").includes(selector.slice(1)) : this.tag === selector.split(".")[0];
  }
  querySelectorAll(selector: string): Node[] { const last = selector.split(" > ").at(-1)!; return this.all().slice(1).filter(node => node.is(last)); }
  querySelector(selector: string): Node | null { return this.querySelectorAll(selector)[0] ?? null; }
  text(): string { return this.all().map(node => node.textContent).filter(Boolean).join(" | "); }
  of(cls: string): Node[] { return this.all().filter(node => node.className === cls); }
}

const LIST = "the list";
function page(search = "") {
  const root = new Node("root"), nodes: Record<string, Node> = {}, asked: string[] = [], posted: { path: string; body: Record<string, unknown> }[] = [], toasts: string[] = [], drawnBy: string[] = [];
  for (const id of ["view", "screen", "screen-body", "screen-say", "screen-toggle", "composer-text", "session-crumb", "side-chips", "screen-back", "main"]) { nodes[id] = root.appendChild(new Node("div")); nodes[id].id = id; }
  // A browser's history, as much of it as the page uses: entries with their state and address, and a way back that is answered later.
  const location = { search, origin: "http://box", href: "http://box/" + search }, entries = [{ state: null as unknown, href: location.href }], at = { now: 0 };
  const go = (to: number) => { at.now = to; location.href = entries[to]!.href; location.search = new URL(location.href).search; };
  const history = {
    get state() { return entries[at.now]!.state; },
    pushState: (state: unknown, _: string, url: URL | string) => { entries.length = at.now + 1; entries.push({ state, href: String(url) }); go(at.now + 1); },
    replaceState: (state: unknown, _: string, url: URL | string) => { entries[at.now] = { state, href: String(url) }; go(at.now); },
    go: (by: number) => { if (at.now + by >= 0 && at.now + by < entries.length) setImmediate(() => { go(at.now + by); vm.runInContext("sidePop()", context); }); },
  };
  const answers: { done: (got: unknown) => void; fail: (error: Error) => void }[] = [];
  const timers: (() => void)[] = [];
  const context = vm.createContext({
    next: { view: "chat", scrollTop: 0, agents: { sec: { id: "sec", name: "Mia", boxId: "b1" }, ada: { id: "ada", name: "Ada", boxId: "b1" }, bob: { id: "bob", name: "Bob", boxId: "b2" } }, mine: [] as unknown[] }, need: { focusOpen: false, replying: "" },
    settings: { routines: [{ slug: "stock", boxId: "b1", name: "Stock check", runnerId: "sec" }] }, boxes: { own: "b1", list: [] }, store: { ui: { forms: {}, press: null } }, boxById: () => null, fetch: () => new Promise(() => {}), panel: { taskId: "" },
    document: { activeElement: null, body: { dataset: { open: "1" } }, querySelector: () => nodes.main, querySelectorAll: (selector: string) => root.querySelectorAll(selector) }, location, URL, URLSearchParams, Date, JSON,
    $: (id: string) => nodes[id], el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""),
    t: (key: string, args?: Record<string, string>) => key + (args ? ":" + Object.values(args).join(",") : ""), clip: (text: string) => text,
    getJson: (path: string) => { asked.push(path); return new Promise((done, fail) => { answers.push({ done, fail }); }); },
    postJson: (path: string, body: Record<string, unknown>) => { posted.push({ path, body }); return Promise.resolve({}); },
    keepEdits: () => ({}), restoreEdits: () => {}, requestAnimationFrame: (run: () => void) => { run(); return 0; }, setTimeout: (run: () => void, ms: number) => { if (!ms) timers.push(run); return 0; }, clearTimeout: () => {}, localStorage: { setItem: () => {} }, PLACE_KEY: "place",
    storeRecordEvent: (type: string) => type === "told", storeStopping: () => false, storeStopOver: () => {}, chatVisible: () => true, chatUnread: () => 0, chatDraft: () => "", setChatDraft: () => {},
    drawEntries: (target: Node, entries: { text: string }[], _between: unknown, conversation: string) => { drawnBy.push(conversation); for (const entry of entries) target.appendChild(new Node("div", "msg", entry.text)); },
    bubble: (entry: { text: string }) => new Node("div", "msg", entry.text), conversationLabel: (id: string) => "talk:" + id, nameConversation: () => {},
    watchOnly: () => false, taskRows: () => [], waitsOnPerson: () => true, questionWaits: () => true, isTask: () => false, newMessageId: () => "m-1", composerCanSend: () => Promise.resolve(true),
    withSent: (entries: unknown[], sent: unknown[]) => ({ entries: entries.concat(sent), sent }), rereadRole: () => {}, readAgain: () => {}, refresh: () => {},
    toast: (words: string) => { toasts.push(words); }, failed: (error: Error) => { toasts.push("failed: " + error.message); }, runWhen: (at: string) => "@" + at, nextRunKind: (outcome: string) => outcome === "running" ? "running" : "done", runHead: () => new Node("section", "run-head"),
    closePanel: () => {}, panelDocked: () => false, enterChat: () => { (context.next as { view: string }).view = "chat"; },
    history, auto: { read: 0 }, pollAutoStatus() {}, installAutomations: () => {}, chatRead: () => null, console,
  });
  vm.runInContext(`var chat = { agentId: "sec", conversation: "main", entries: [{ kind: "text", text: "main words" }], unread: [], sent: [], forks: [], live: null, topics: {}, focus: "" };
    ${NEXT_READ_JS}\n${CHAT_SYNC_JS}\n${NEXT_SCREEN_JS}\n${NEXT_TOPICS_JS}\n${NEXT_LAND_JS}\n${NEXT_SESSION_JS}\n${NEXT_FORK_JS}\n${NEXT_DELEGATE_JS}\n${NEXT_BESIDE_JS}\n${NEXT_BESIDE_SAY_JS}\n${NEXT_PLACE_JS}\n${NEXT_SIDE_FIT_JS}\n${NEXT_SIDE_TABS_JS}
    routinesTab = dispatchedTab = function () { return el("div", "list", "${LIST}"); }; sideOutStale = sideTabCounts = function () {};
    ${["runHasPage", "openRun"].map(name => source(NEXT_AUTO_JS, name)).join("\n")}\n${source(NEXT_EVENTS_JS, "openEventWork")}\n${["chatTarget", "rememberPlace"].map(name => source(NEXT_CHAT_JS, name)).join("\n")}
    function forkHead(agent, fork) { return el("section", "fork-pane", "head:" + fork.id + ":" + fork.status); }
    function renderForkChip(fork, open) { var chip = el("button", "fork-chip", fork.title); chip.addEventListener("click", open); return chip; }
    function render() { renderScreen(); }
    function openChat(agentId, conversation) { chat.agentId = agentId; chat.conversation = conversation || "main"; next.view = "chat"; render(); }
    ${search ? "" : `screen2.open = true; screen2.tab = "out"; renderScreen();`}`, context);
  const run = <T>(code: string) => vm.runInContext(code, context) as T, settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  const body = nodes["screen-body"]!, main = nodes.main as Node & { inert?: boolean }, say = nodes["screen-say"]!;
  return { answers, timers, run, context, body, main, nodes, say, view: nodes.view!, root, asked, posted, toasts, drawnBy, settle, back: () => { body.of("beside-back")[0]!.press(); }, location, depth: () => at.now, browserBack: async () => { history.go(-1); await settle(); }, browserForward: async () => { history.go(1); await settle(); },
    answer: async (got: unknown) => { answers.shift()!.done(got); await settle(); }, fail: async () => { answers.shift()!.fail(new Error("offline")); await settle(); } };
}
const OPEN = `openForkPage({ id: "pw-1", child: "fork/a", parent: "main", title: "Check the files", status: "running", light: true })`;
const RUN = `openRun({ slug: "stock", boxId: "b1", name: "Stock check" }, { run: "r1", own: true, at: "08:00", outcome: "ok", agentId: "sec", conversation: "routine/stock" })`;
/** One run as the host's record gives it: whose it is and the conversation it was done in are part of it. */
const HOST_RUN = { run: "r1", at: "08:00", outcome: "ok", own: true, agentId: "sec", conversation: "routine/stock" };
const MIDDLE = `JSON.stringify([chat.agentId, chat.conversation, chat.entries, chat.live])`;

test("a background run opens beside the conversation, drawn by the one thread; back returns to the list where it was left, and the middle never moves", async () => {
  const { run, body, asked, answer, drawnBy, back } = page(), middle = run<string>(MIDDLE);
  body.scrollTop = 140;
  run(OPEN);
  assert.match(asked[0]!, /sync=1&sent=1&requests=1&unread=1&agent=sec&conversation=fork%2Fa$/);
  await answer({ entries: [{ kind: "text", role: "assistant", text: 'Found three.\nHANDOFF: {"status":"done"}' }], cursor: "e:5", live: null,
    forks: [{ id: "pw-1", child: "fork/a", parent: "main", status: "running", lastAt: "2026-12-24T01:00:00Z" }] });
  assert.equal(body.of("fork-pane")[0]!.textContent, "head:pw-1:running");
  assert.deepEqual(body.of("msg").map(node => node.textContent), ["Found three."], "the host's closing line is not its words");
  assert.equal(drawnBy.at(-1), "fork/a");
  assert.equal(body.of("beside-back")[0]!.textContent, "‹ ui.next.screen.backTo:ui.next.screen.out", "it says where back goes");
  back();
  assert.equal(body.text(), LIST);
  assert.equal(body.scrollTop, 140);
  assert.equal(run(MIDDLE), middle);
});

test("what happens in the run is drawn beside and not in the middle; what happens in the middle is not drawn beside", async () => {
  const { run, body, answer } = page(), middle = run<string>(MIDDLE);
  run(OPEN); await answer({ entries: [], cursor: "e:5", live: { text: "", doing: "" }, forks: [] });
  run(`besideEvent({ type: "tool_start", agentId: "sec", conversation: "fork/a", tool: "Read the page" }, "e:6")`);
  run(`besideEvent({ type: "text", agentId: "sec", conversation: "fork/a", delta: "Two so far" }, "e:7")`);
  assert.match(body.text(), /Read the page/); assert.match(body.text(), /Two so far/);
  assert.equal(run(MIDDLE), middle);
  run(`besideEvent({ type: "text", agentId: "sec", conversation: "main", delta: "said in the middle" }, "e:8")`);
  run(`besideEvent({ type: "text", agentId: "ada", conversation: "fork/a", delta: "another agent" }, "e:9")`);
  run(`besideEvent({ type: "text", agentId: "sec", conversation: "fork/z", delta: "another run" }, "e:10")`);
  assert.doesNotMatch(body.text(), /said in the middle|another agent|another run/);
});

test("words that arrive while the record is being read are neither lost nor said twice", async () => {
  const { run, body, answer } = page();
  run(OPEN);
  run(`besideEvent({ type: "text", agentId: "sec", conversation: "fork/a", delta: "one " }, "e:5")`);
  run(`besideEvent({ type: "text", agentId: "sec", conversation: "fork/a", delta: "two" }, "e:6")`);
  await answer({ entries: [], cursor: "e:5", live: { text: "one ", doing: "" }, forks: [] });
  assert.deepEqual(body.of("msg").map(node => node.textContent), ["one two"]);
});

test("a run that ends is read again, keeps its last words meanwhile, and its head says how it ended; an older record does not bring it back", async () => {
  const { run, body, asked, answer } = page();
  run(OPEN); await answer({ entries: [], cursor: "e:5", live: { text: "All done", doing: "" }, forks: [] });
  run(`besideEvent({ type: "fork_update", agentId: "sec", conversation: "main", fork: { id: "pw-1", child: "fork/a", parent: "main", status: "done", lastAt: "2026-12-24T02:00:00Z" } }, "e:6")`);
  run(`besideEvent({ type: "turn_finished", agentId: "sec", conversation: "fork/a" }, "e:7")`);
  assert.deepEqual(body.of("msg").map(node => node.textContent), ["All done"]);
  assert.equal(body.of("livebar").length, 0);
  assert.equal(asked.length, 2);
  await answer({ entries: [{ kind: "text", role: "assistant", text: "All done" }], cursor: "e:7", live: null,
    forks: [{ id: "pw-1", child: "fork/a", parent: "main", status: "running", lastAt: "2026-12-24T01:00:00Z" }] });
  assert.deepEqual(body.of("msg").map(node => node.textContent), ["All done"]);
  assert.equal(body.of("fork-pane")[0]!.textContent, "head:pw-1:done");
});

test("a run sent out by a run opens one deeper; back goes one step at a time, naming where", async () => {
  const { run, body, answer, back } = page();
  run(OPEN); await answer({ entries: [], cursor: "e:5", live: null, forks: [{ id: "pw-2", child: "fork/b", parent: "fork/a", title: "Count the rows", status: "running" }] });
  body.of("fork-chip")[0]!.press();
  await answer({ entries: [{ kind: "text", role: "assistant", text: "deeper" }], cursor: "e:6", live: null, forks: [] });
  assert.match(body.text(), /deeper/);
  assert.equal(body.of("beside-back")[0]!.textContent, "‹ ui.next.screen.backTo:Check the files");
  back();
  assert.equal(body.of("beside-here")[0]!.textContent, "Check the files");
  back();
  assert.equal(body.text(), LIST);
});

test("another tab or another agent shows its own; a late answer for a session that was left changes nothing; a failed read says so", async () => {
  const { run, body, answer, fail } = page();
  run(OPEN);
  run(`screenTab("routines")`); assert.equal(body.text(), LIST);
  run(`screenTab("out")`); assert.equal(body.of("beside-session").length, 1, "back on its tab it is still open");
  run(`chat.agentId = "ada"; renderScreen()`); assert.equal(run("besideShown()"), null);
  run(`openChat("sec"); besideBack()`);
  await answer({ entries: [{ kind: "text", role: "assistant", text: "late" }], forks: [] });
  assert.equal(body.text(), LIST);
  run(OPEN); await fail();
  assert.match(body.text(), /ui.next.read.failed:offline/);
});

test("whatever opens a session, the middle stays the agent's main conversation", async () => {
  const at = (conversation: string) => `{ kind: "question", ref: "q", agentId: "sec", at: { agentId: "sec", conversation: "${conversation}" } }`;
  const ways: [string, string, string][] = [
    ["a background run's card", OPEN, "fork/a"],
    ["a run listed on the timed tasks tab", RUN, "routine/stock"],
    ["an item under Needs you in a timed task", `landOn(${at("routine/stock")})`, "routine/stock"],
    ["an item under Needs you in a teammate's work", `landOn(${at("peer-9")})`, "peer-9"],
    ["a conversation named by a card, the panel or an event", `showConversation("sec", "routine/stock")`, "routine/stock"],
    ["a background run named the same way", `showConversation("sec", "fork/a")`, "fork/a"],
    ["a request to a teammate from before its message was named", `openDelegation({ to: "Ada", toId: "ada", text: "check it" })`, "main"],
  ];
  for (const [what, code, conversation] of ways) {
    const { run } = page(), middle = run<string>(MIDDLE);
    run(code);
    assert.equal(run(MIDDLE), middle, `${what}: the middle does not move`);
    assert.equal(run("besideShown().conversation"), conversation, `${what} is on the right`);
  }
  // Asked for from another agent's page: that agent's main conversation in the middle, the session on the right.
  const { run } = page();
  run(`openChat("ada"); landOn(${at("routine/stock")})`);
  assert.deepEqual([run("chat.agentId"), run("chat.conversation"), run("besideShown().conversation")], ["sec", "main", "routine/stock"]);
  // A topic is part of the main conversation and is drawn in it.
  run(`showConversation("sec", "topic-1")`);
  assert.deepEqual([run("chat.conversation"), run("chat.focus")], ["main", "topic-1"]);
});

test("a run of a timed task is read from its own record, another run is another page, and a file opened in it leads back to it", async () => {
  const { run, body, asked, answer, back } = page();
  run(`screenTab("routines")`); run(RUN);
  assert.deepEqual(asked, ["/api/schedules/runs/process?slug=stock&boxId=b1&run=r1", "/api/schedules/results?slug=stock&boxId=b1&run=r1&limit=1"], "its record, and what the results ledger holds of it");
  await answer({ entries: [{ kind: "text", text: "first run" }], run: HOST_RUN });
  await answer({ results: [] });
  assert.equal(body.of("beside-here")[0]!.textContent, "Stock check · @08:00");
  body.scrollTop = 90;
  assert.equal(run(`openSandboxFile("/work/report.md", "b1", true)`), true);
  assert.deepEqual([run("screen2.tab"), run("chat.conversation")], ["files", "main"]);
  await answer({ path: "/work", root: "/work", entries: [] });
  const leave = body.all().find(node => node.tag === "button" && node.textContent.startsWith("‹"))!;
  assert.equal(leave.textContent, "‹ ui.next.screen.backTo:Stock check · @08:00", "back names the run, not the list of files");
  leave.press();
  assert.equal(run("besideShown().run"), "r1");
  assert.equal(body.scrollTop, 90, "where it was left");
  back();
  assert.equal(body.text(), LIST);
  assert.equal(run("screen2.tab"), "routines");
  // Opened from the list again, another run starts over; what happens now is a later run's, not this one's.
  run(RUN.replace(`"r1"`, `"r2"`));
  assert.equal(body.of("msg").length, 0);
  run(`besideEvent({ type: "text", agentId: "sec", conversation: "routine/stock", delta: "said now" }, "e:9")`);
  assert.doesNotMatch(body.text(), /said now/);
});

test("what is written under a timed task goes to that task's conversation, and from an earlier run's page leads to it", async () => {
  const { run, body, say, posted, answer, settle, back } = page();
  run(RUN);
  await answer({ entries: [], run: HOST_RUN });
  assert.equal(say.hidden, false);
  const box = say.querySelector("textarea")!, form = say.querySelector("form")!;
  box.value = "use yesterday's prices"; box.on("input"); form.on("submit"); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ path: "/api/prompt", body: { agent: "sec", conversation: "routine/stock", text: "use yesterday's prices", messageId: "m-1" } }]);
  assert.deepEqual([run("chat.conversation"), run("besideShown().conversation"), run("besideShown().run")], ["main", "routine/stock", ""], "the page is where the words are");
  assert.match(body.text(), /use yesterday's prices/);
  assert.equal(say.querySelector("textarea")!.value, "");
  back(); assert.equal(run("besideShown().run"), "r1", "one step back is the run they were said from");
  // Half written, looked away, come back: still there. A background run and a teammate's work take no words.
  say.querySelector("textarea")!.value = "and"; say.querySelector("textarea")!.on("input");
  run(OPEN); assert.equal(say.hidden, true);
  run(`besideOpen("ada", "peer-1", {})`); assert.equal(say.hidden, true);
  run(`screenTab("routines")`); assert.equal(say.querySelector("textarea")!.value, "and");
});

test("what is open is marked on its card and in the list, by the same mark, and is brought into view in the conversation on request", async () => {
  const { run, body, view, answer, context, back, toasts } = page();
  const card = view.appendChild(new Node("button", "fork-chip")); card.dataset.opens = run<string>(`besideId("sec", "fork/a")`);
  const row = new Node("div", "row"); row.dataset.opens = card.dataset.opens;
  Object.assign(context, { dispatchedTab: () => { const list = new Node("div", "list", LIST); list.appendChild(row); return list; } });
  run(OPEN); await answer({ entries: [], forks: [] });
  assert.equal(card.of("opened-mark").length, 1);
  run("renderScreen()"); assert.equal(card.of("opened-mark").length, 1, "once");
  // The conversation draws its cards again while the right side does not draw: the new card is marked as it is built.
  const again = new Node("button", "fork-chip"); again.dataset.opens = card.dataset.opens; Object.assign(context, { again });
  run("besideMark(again)"); assert.equal(again.of("opened-mark").length, 1);
  const middle = run<string>(MIDDLE);
  let stays = 0; Object.assign(context, { chatStay: () => { stays++; } });
  body.all().find(node => node.dataset.locate)!.press();
  assert.deepEqual([card.seen, run(MIDDLE)], [1, middle], "the middle scrolls and nothing else of it changes");
  assert.equal(stays, 1, "and a jump to the end still owed for a message just sent is let go (INV-3544)");
  back();
  assert.deepEqual([card.of("opened-mark").length, card.dataset.opened, row.of("opened-mark").length], [0, undefined, 0], "gone from both together");
  run(OPEN); card.remove(); body.all().find(node => node.dataset.locate)!.press();
  assert.deepEqual(toasts, ["ui.next.screen.locateGone"]);
  // A run opened from the timed tasks list was not opened from the conversation: it is not said to have been.
  run(RUN); assert.equal(body.all().filter(node => node.dataset.locate).length, 0);
});

test("a reload opens the same thing on the right, over the main conversation; an address from before does too", () => {
  const { run } = page();
  run(RUN);
  const address = run<string>("location.search");
  assert.equal(address, "?agent=sec&side=routines&session=routine%2Fstock&routine=stock&box=b1&run=r1");
  const again = page(address);
  again.run("sideFromAddress(); renderScreen()");
  assert.deepEqual([again.run("chat.conversation"), again.run("besideShown().run"), again.run("screen2.wanted")], ["main", "r1", null]);
  const mate = page("?agent=ada&session=peer-7&of=bob");
  mate.run(`chat.agentId = "ada"; sideFromAddress(); renderScreen()`);
  assert.deepEqual([mate.run("chat.agentId"), mate.run("besideShown().agentId"), mate.run("besideShown().conversation")], ["ada", "bob", "peer-7"]);
  const none = page("?agent=sec&session=topic-1");
  none.run("sideFromAddress(); renderScreen()");
  assert.equal(none.run("besideShown()"), null);
});

test("each tab keeps what is open in it and where it was read to; a dot says so from elsewhere, and the tab pressed again is its list", async () => {
  const { run, body, root, answer } = page();
  const tabs = Object.fromEntries(["files", "routines", "out"].map(name => { const button = root.appendChild(new Node("button")); button.dataset.screen = name; return [name, button]; })) as Record<string, Node>;
  const dots = () => Object.keys(tabs).filter(name => tabs[name]!.dataset.holds === "1");
  run(RUN); await answer({ entries: [{ kind: "text", text: "said" }], run: HOST_RUN });
  body.scrollTop = 120;
  assert.deepEqual(dots(), [], "what is on screen needs no dot");
  run(`screenTab("files")`); body.scrollTop = 7;
  assert.deepEqual(dots(), ["routines"]);
  assert.equal(tabs.routines!.title, "ui.next.screen.holds:Stock check · @08:00", "and its name, for whoever cannot see a dot");
  run(`screenTab("routines")`);
  assert.deepEqual([run("besideShown().run"), body.scrollTop], ["r1", 120]);
  run(`screenTab("routines")`);
  assert.deepEqual([body.text(), dots()], [LIST, []]);
});

test("each agent comes back to its own tab and what was open in it; one not seen yet starts on the first tab", () => {
  const { run } = page();
  run(RUN); run(`screenTab("files"); openSandboxFile("/work/a.md")`);
  run(`openChat("ada")`);
  assert.deepEqual([run("screen2.tab"), run("screen2.preview"), run("screen2.filesOf")], ["desktop", "", "session"], "another agent's file is not shown as its own, though they share a sandbox");
  run(`screenTab("out")`); run(`openChat("sec")`);
  assert.deepEqual([run("screen2.tab"), run("screen2.preview")], ["files", "/work/a.md"]);
  run(`screenTab("routines")`); assert.equal(run("besideShown().run"), "r1");
  run(`openChat("ada")`); assert.equal(run("screen2.tab"), "out");
});

test("the browser's back is one step back on the right and never moves the middle; forward goes in again, and the page's own back takes the same step", async () => {
  const { run, depth, browserBack, browserForward, answer, back, settle, location } = page(), middle = run<string>(MIDDLE);
  run(`screenTab("routines")`); assert.equal(depth(), 0, "a tab is not a step");
  run(RUN); await answer({ entries: [], run: HOST_RUN }); await answer({ results: [] });
  run(`openSandboxFile("/work/a.md", "b1", true)`);
  assert.equal(depth(), 2);
  await browserBack(); assert.deepEqual([run("besideShown().run"), run("screen2.tab"), depth()], ["r1", "routines", 1]);
  await browserForward(); assert.deepEqual([run("screen2.preview"), run("screen2.tab"), depth()], ["/work/a.md", "files", 2]);
  await browserBack(); await browserBack();
  assert.deepEqual([run("besideShown()"), run("screen2.tab"), run("screen2.open"), depth()], [null, "routines", true, 0]);
  assert.equal(run(MIDDLE), middle);
  assert.equal(location.search, "?agent=sec&side=routines");
  // The page's own back and the pane's close leave no entries behind for the browser's back to spend on nothing.
  run(OPEN); assert.equal(depth(), 1); back(); await settle(); assert.equal(depth(), 0);
  run(OPEN); run(`screen2.open = false; renderScreen()`); await settle();
  assert.deepEqual([depth(), location.search], [0, "?agent=sec"]);
  // One run in place of another is the same depth; another agent with nothing open is none.
  run(OPEN); run(OPEN.replace("pw-1", "pw-2").replace("fork/a", "fork/b")); assert.equal(depth(), 1);
  run(`openChat("ada")`); await settle(); assert.equal(depth(), 0); assert.match(location.search, /agent=ada/);
});

test("a reload of a file opened in a run comes back to the file, with the run under it", async () => {
  const { run, location } = page();
  run(RUN); run(`openSandboxFile("/work/a.md", "b1", true)`);
  const again = page(location.search);
  again.run("sideFromAddress(); renderScreen()");
  assert.deepEqual([again.run("screen2.tab"), again.run("screen2.preview"), again.run("fileVia().run")], ["files", "/work/a.md", "r1"]);
  assert.equal(again.location.search, location.search);
  const folder = page("?agent=sec&side=files&file=%2Fwork%2Freports%2F");
  folder.run("sideFromAddress(); renderScreen()");
  assert.deepEqual([folder.run("screen2.filesOf"), folder.asked.at(-1)], ["all", "/api/files?boxId=b1&dir=%2Fwork%2Freports%2F"]);
});

test("the line over the box says what its tabs say, reads nothing itself, gives no number it does not know, and opens the tab where it was left", async () => {
  const { run, root, asked, context } = page();
  run(`screen2.open = false; screen2.sideOut = null; settings.routines = null; chat.loadedFor = "sec"; chat.forks = [{ id: "pw-1", child: "fork/a", parent: "main", status: "running" }]`);
  const before = asked.length; run("renderScreen()");
  const chips = () => root.all().filter(node => node.dataset.chip).map(node => node.children.filter(part => !part.hidden).map(part => part.textContent).join(" "));
  assert.deepEqual(chips(), ["ui.next.screen.out ui.next.screen.chip.running:1", "ui.next.screen.routines", "ui.next.screen.files"], "a run the conversation holds is known to be going; how many there are in all is not");
  assert.equal(asked.length, before);
  context.read = { state: "ready", value: [{ id: "main", forks: [{ id: "fork/a", status: "running" }, { id: "fork/b", status: "waiting" }, { id: "fork/c", status: "done" }] }] };
  run(`screen2.sideOut = { agentId: "sec", read: read }; settings.routines = [{ slug: "stock", runnerId: "sec" }]; renderScreen()`);
  assert.deepEqual(chips().slice(0, 2), ["ui.next.screen.out ui.next.screen.outTotal:3 ui.next.screen.chip.running:1 ui.next.screen.chip.waiting:1", "ui.next.screen.routines 1"]);
  assert.equal(chips()[0]!.startsWith(run<string>("sideTabName(next.agents.sec, 'out')")), true, "the tab's own words");
  const { tr } = await import("../i18n/messages.ts");
  run(`read.value[0].forks = Array.from({length: 9}, (_, i) => ({ id: "fork/" + i, status: i ? "done" : "running" }))`);
  const out = root.all().find(node => node.dataset.chip === "out")!;
  for (const lang of ["zh", "en"] as const) {
    context.t = (key: string, args?: { n: number }) => tr(key, lang, args);
    run("renderScreen()");
    assert.equal(out.children.map(part => part.textContent).join(""), lang === "zh" ? "派出的工作 共 9 项，1 项进行中" : "Sent out 9 total, 1 running");
  }
  run(`read.state = "failed"; renderScreen()`); assert.doesNotMatch(chips()[0]!, /total/);
  run(OPEN); run(`screen2.open = false; renderScreen()`);
  root.all().find(node => node.dataset.chip === "out")!.press();
  assert.equal(run("besideShown().conversation"), "fork/a");
});

test("where the window does not hold both, the right lies over the conversation: back leads out step by step and then to it, and a card opens it again", async () => {
  const { run, main, nodes, answer, back, browserBack, depth, settle, view } = page(), middle = run<string>(MIDDLE);
  run("screen2.open = false; screen2.over = true; renderScreen()");
  assert.deepEqual([main.inert, depth()], [false, 0]);
  view.scrollTop = 300;
  run(OPEN); await answer({ entries: [], forks: [] });
  assert.deepEqual([main.inert, nodes["screen-back"]!.hidden, depth()], [true, true, 2], "covered, and its own line leads back");
  back(); await settle();
  assert.deepEqual([run("screen2.open"), nodes["screen-back"]!.hidden, depth()], [true, false, 1], "the list, whose way back is the conversation");
  await browserBack();
  assert.deepEqual([run("screen2.open"), main.inert, depth(), view.scrollTop], [false, false, 0, 300]);
  assert.equal(run(MIDDLE), middle);
  // Opened again from a card, on that same thing. Turning to the conversation - its place, another agent, a topic - uncovers it.
  run(OPEN); assert.equal(run("besideShown().conversation"), "fork/a");
  for (const turn of ["besideLocate(besideShown())", `showConversation("sec", "topic-1")`]) {
    run(OPEN); run(turn); assert.equal(run("screen2.open"), false, turn); await settle();
  }
  // Beside the conversation there is room, and nothing closes it.
  run("screen2.over = false"); run(OPEN); run("besideLocate(besideShown())"); assert.equal(run("screen2.open"), true);
});

test("what is said under a run goes where the host's record says the run was done, whatever the address says; until that is known nothing can be said", async () => {
  const at = (session: string) => `?agent=sec&side=routines&session=${session}&routine=stock&box=b1&run=r1`;
  const say = async (p: ReturnType<typeof page>) => { const box = p.say.querySelector("textarea")!; box.value = "sell"; box.on("input"); p.say.querySelector("form")!.on("submit"); await p.settle(); };
  const wrong = page(at("routine%2Fother"));
  wrong.run("sideFromAddress(); renderScreen()");
  assert.equal(wrong.say.hidden, true, "not known yet");
  wrong.run("besideSend()"); await wrong.settle(); assert.equal(wrong.posted.length, 0);
  await wrong.answer({ entries: [{ kind: "text", text: "stock words" }], run: HOST_RUN });
  assert.equal(wrong.say.hidden, false);
  await say(wrong);
  assert.deepEqual(wrong.posted.map(one => [one.path, one.body.agent, one.body.conversation]), [["/api/prompt", "sec", "routine/stock"]]);
  assert.match(wrong.location.search, /session=routine%2Fstock/, "the address is put right too");
  // A run of another agent is read and takes no words; one with no conversation of its own, or that could not be read, likewise.
  const others = page(at("routine%2Fstock")); others.run("sideFromAddress(); renderScreen()");
  await others.answer({ entries: [], run: { ...HOST_RUN, agentId: "ada" } }); assert.equal(others.say.hidden, true);
  const old = page(at("routine%2Fstock")); old.run("sideFromAddress(); renderScreen()");
  await old.answer({ entries: [], run: { run: "r1", at: "08:00", outcome: "ok", agentId: "sec", conversation: "main" }, elsewhere: true }); assert.equal(old.say.hidden, true);
  const failed = page(at("routine%2Fstock")); failed.run("sideFromAddress(); renderScreen()");
  await failed.fail(); assert.equal(failed.say.hidden, true); assert.match(failed.body.text(), /ui.next.read.failed:offline/, "and the read can be asked for again");
});

test("an answer that comes after the reader opened something else, or went back or away, opens nothing", async () => {
  const asked = `openDelegation({ id: "m1", to: "Bob", toId: "bob", text: "check it" })`, got = { conversations: [{ id: "peer-9" }] };
  const stays = page(); stays.run(asked); await stays.answer(got);
  assert.equal(stays.run("besideShown().conversation"), "peer-9", "nothing happened meanwhile: it opens");
  for (const [what, code, shown] of [
    ["another session", OPEN, "fork/a"], ["another tab", `screenTab("files")`, null], ["the pane closed", "screen2.open = false; renderScreen()", null], ["opened and left again", OPEN + "; besideBack()", null],
  ] as const) {
    const p = page(); p.run(asked); p.run(code); const tab = p.run("screen2.tab");
    await p.answers[0]!.done(got); await p.settle();
    assert.deepEqual([p.run("besideShown() && besideShown().conversation"), p.run("screen2.tab")], [shown, tab], what);
  }
  // The same for a run an event waits on, which is opened once the page knows it.
  const knows = `chat.forks = [{ id: "pw-1", child: "fork/a", parent: "main", title: "Check", status: "running" }]; forkOpenWanted()`;
  const event = page(); event.run(`openEventWork({ agentId: "sec", conversation: "main" }, "pw-1")`); event.run(knows); event.timers.forEach(one => { one(); });
  assert.equal(event.run("besideShown().conversation"), "fork/a");
  const left = page(); left.run(`openEventWork({ agentId: "sec", conversation: "main" }, "pw-1")`); left.run(RUN); left.run(knows); left.timers.forEach(one => { one(); });
  assert.equal(left.run("besideShown().run"), "r1");
  // Found, and opened only after that draw: gone elsewhere in between counts too, on the right or to another topic in the middle.
  for (const [what, code, shown] of [["another session", RUN, "routine/stock"], ["another topic of the same agent", `showConversation("sec", "topic-2")`, null]] as const) {
    const p = page(); p.run(`openEventWork({ agentId: "sec", conversation: "topic-1" }, "pw-1")`); p.run(knows); p.run(code); p.timers.forEach(one => { one(); });
    assert.equal(p.run("besideShown() && besideShown().conversation"), shown, what);
  }
  // The page's own doings are not the reader's: a topic landed on, and a listing that says which folder the first one is.
  const landed = page(); landed.run(`openEventWork({ agentId: "sec", conversation: "topic-1" }, "pw-1"); chat.focus = ""`); landed.run(knows); landed.timers.forEach(one => { one(); });
  assert.equal(landed.run("besideShown().conversation"), "fork/a");
  const listing = page(); listing.run(`screen2.tab = "files"; screen2.filesOf = "all"; loadFiles("")`); listing.run(asked);
  await listing.answers[0]!.done({ root: "/home/box", path: "/home/box", entries: [] }); await listing.settle();
  await listing.answers[1]!.done(got); await listing.settle();
  assert.equal(listing.run("besideShown().conversation"), "peer-9");
});

test("a reload, and forward, inside a session opened from another keep the one under it: back leads there, step by step", async () => {
  const deep = `openForkPage({ id: "pw-2", child: "fork/b", parent: "fork/a", title: "Count", status: "running" }, besideShown())`;
  const { run, location, browserBack, browserForward, depth } = page();
  run(OPEN); run(deep); assert.equal(depth(), 2);
  const again = page(location.search);
  again.run("sideFromAddress(); renderScreen()");
  assert.equal(again.location.search, location.search);
  assert.deepEqual([again.run("besideShown().conversation"), again.run("sideDepth()"), again.depth()], ["fork/b", 2, 2]);
  assert.equal(again.asked.filter(path => path.includes("/api/transcript")).length, 1, "the one under it is read when it is come back to");
  again.back(); await again.settle(); assert.deepEqual([again.run("besideShown().conversation"), again.depth()], ["fork/a", 1]);
  assert.equal(again.asked.filter(path => path.includes("conversation=fork%2Fa")).length, 1);
  again.back(); await again.settle(); assert.deepEqual([again.body.text(), again.depth()], [LIST, 0]);
  await browserBack(); await browserForward();
  assert.deepEqual([run("besideShown().conversation"), run("sideDepth()"), depth()], ["fork/b", 2, 2]);
  await browserBack(); assert.equal(run("besideShown().conversation"), "fork/a");
  // A file opened in the deeper one has both under it.
  await browserForward(); run(`openSandboxFile("/work/a.md", "b1", true)`);
  const file = page(location.search); file.run("sideFromAddress(); renderScreen()");
  assert.deepEqual([file.run("screen2.preview"), file.run("fileVia().conversation"), file.run("sideDepth()")], ["/work/a.md", "fork/b", 3]);
  // What the address says is under it is read as an address is: nothing that is not one opens nothing.
  const bad = page("?agent=sec&side=out&session=fork%2Fb&under=%7Bnot"); bad.run("sideFromAddress(); renderScreen()");
  assert.deepEqual([bad.run("besideShown().conversation"), bad.run("sideDepth()")], ["fork/b", 1]);
});

test("a teammate's work open on the right is still that request's after a reload: its card is marked and can be brought into view", async () => {
  const asked = `{ id: "m1", to: "Bob", toId: "bob", text: "check it" }`, first = page();
  first.run(`openDelegation(${asked})`); await first.answer({ conversations: [{ id: "peer-9" }] });
  assert.doesNotMatch(first.location.search, /check/, "the words are not in the address");
  const { run, view, body, toasts, answer } = page(first.location.search);
  const card = view.appendChild(new Node("button", "act")); card.dataset.opens = run<string>(`besideAskId(${asked})`);
  run(`chat.entries = [{ kind: "tools", at: "08:00", tools: [{ delegate: ${asked} }] }]; sideFromAddress(); renderScreen()`);
  assert.deepEqual([card.of("opened-mark").length, body.of("beside-here")[0]!.textContent], [0, "talk:peer-9"], "an address only claims it");
  await answer({ conversations: [{ id: "peer-9" }] });
  assert.deepEqual([run("besideShown().conversation"), card.of("opened-mark").length, body.of("beside-here")[0]!.textContent], ["peer-9", 1, "check it"]);
  body.all().find(node => node.dataset.locate)!.press();
  assert.deepEqual([card.seen, toasts.length], [1, 0]);
});

test("a reloaded task uses only its runner's unique schedule for the title and input hint (INV-3551)", async () => {
  const p = page("?agent=sec&side=routines&session=routine%2Fstock");
  p.run('settings.routines.unshift({ slug: "stock", runnerId: "bob", name: "Bob report", boxId: "b2" }); sideFromAddress(); renderScreen()');
  await p.answer({ entries: [] });
  const check = (title: string) => {
    assert.equal(p.body.of("beside-here")[0]!.textContent, title);
    assert.equal(p.say.querySelector("textarea")!.getAttribute("aria-label"), "ui.next.screen.sayTo:Mia," + title);
  };
  check("Stock check");
  p.run('settings.routines.push({ slug: "stock", runnerId: "sec", name: "Other report", boxId: "b3" }); renderScreen()');
  check("stock");
  p.run("settings.routines.splice(1); renderScreen()");
  check("stock");
  await p.run('besideSay(besideShown()).text = "go"; besideSend()');
  assert.deepEqual(p.posted.map(one => [one.path, one.body.agent, one.body.conversation]), [["/api/prompt", "sec", "routine/stock"]]);
});

test("an address that names a request beside something that is not its work shows that thing as itself: no words, mark or way back of the request (INV-3548)", async () => {
  const request = `chat.entries = [{ kind: "tools", at: "08:00", tools: [{ delegate: { id: "m1", to: "Bob", toId: "bob", text: "check it" } }] }]; sideFromAddress(); renderScreen()`;
  const plain = (p: ReturnType<typeof page>, name: string) => {
    assert.equal(p.body.of("beside-here")[0]!.textContent, name);
    assert.equal(p.body.all().some(node => node.dataset.locate), false);
    assert.doesNotMatch(p.location.search, /asked=/, "the address is put right too");
  };
  // This agent's own timed task, whole and one run of it: named and written to as what it is.
  for (const ofAgent of ["", "&of=sec"]) {
    const own = page("?agent=sec&side=routines&session=routine%2Fstock&asked=m1" + ofAgent); own.run(request);
    plain(own, "Stock check"); assert.equal(own.say.hidden, false);
    assert.equal(own.asked.some(path => path.includes("heard=")), false);
  }
  const ran = page("?agent=sec&side=routines&session=routine%2Fstock&routine=stock&box=b1&run=r1&asked=m1"); ran.run(request);
  await ran.answer({ entries: [], run: HOST_RUN }); plain(ran, "Stock check · @08:00");
  // After a reload nobody has read the schedules: the page asks for them, once, to say its name.
  const fresh = page("?agent=sec&side=routines&session=routine%2Fstock&asked=m1"); fresh.run("settings.routines = null; installAutomations = function (got) { settings.routines = got.schedules; }"); fresh.run(request); fresh.run("renderScreen()");
  assert.equal(fresh.asked.filter(path => path === "/api/schedules").length, 1);
  fresh.answers[fresh.asked.indexOf("/api/schedules")]!.done({ schedules: [{ slug: "stock", name: "Stock check", runnerId: "sec" }] }); await fresh.settle();
  plain(fresh, "Stock check");
  // The same under something else.
  const under = page(`?agent=sec&side=routines&session=fork%2Fb&under=${encodeURIComponent(JSON.stringify([{ session: "routine/stock", asked: "m1" }]))}`); under.run(request);
  under.back(); await under.settle(); plain(under, "Stock check");
  // Another conversation of the teammate, or one the teammate never heard it in: the host's record decides.
  for (const got of [{ conversations: [{ id: "peer-8" }] }, { conversations: [] }]) {
    const other = page("?agent=sec&side=out&session=peer-9&of=bob&asked=m1"); other.run(request);
    await other.answer(got); plain(other, "talk:peer-9");
  }
  // Not known, because the question failed: claimed by nothing on the page, and asked again with the next read.
  const offline = page("?agent=sec&side=out&session=peer-9&of=bob&asked=m1"); offline.run(request);
  for (const one of offline.answers.splice(0)) one.fail(new Error("offline"));
  await offline.settle();
  assert.equal(offline.body.of("beside-here")[0]!.textContent, "talk:peer-9");
  offline.body.all().find(node => node.textContent === "ui.next.read.again")!.press();
  await offline.answer({ conversations: [{ id: "peer-9" }] });
  assert.equal(offline.body.of("beside-here")[0]!.textContent, "check it");
});

test("nothing can be said from a run whose record was not read, however it was opened", async () => {
  const list = page(); list.run(RUN);
  assert.equal(list.say.hidden, true, "not read yet");
  await list.fail(); assert.equal(list.say.hidden, true);
  list.run("besideSend()"); await list.settle(); assert.equal(list.posted.length, 0);
  list.answers.length = 0; list.run("besideRead(besideShown())"); await list.answer({ entries: [], run: HOST_RUN });
  assert.equal(list.say.hidden, false, "read when asked again");
});

/** The page with a question waiting in the session on the right, its answer box, its fields' marks and its sending the page's own. */
async function questioned() {
  const p = page(), script = [...NEXT_PAGE("en").matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]!).sort((a, b) => b.length - a.length)[0]!;
  const sent: { body: Record<string, unknown>; reply: (ok: boolean) => Promise<void> }[] = [], ups: Record<string, Heard> = {};
  Object.assign(p.context, {
    window: { addEventListener: (name: string, run: Heard) => { ups[name] = run; }, removeEventListener: () => {} },
    fetch: (_path: string, init: { body: string }) => new Promise(done => { sent.push({ body: JSON.parse(init.body), reply: async ok => { done({ ok, status: ok ? 200 : 500, json: async () => ok ? {} : { error: "no" } }); await p.settle(); } }); }),
    drawEntries: (target: Node, entries: { text: string }[], _between: unknown, conversation: string) => { for (const entry of entries) {
      const card = target.appendChild(new Node("div", "ask", entry.text));
      card.appendChild((p.context.questionAnswerForm as (item: unknown, onSent: () => void) => Node)({ answer: { agentId: "sec", conversation, questionId: "q1" } }, () => { card.replaceChildren(new Node("span", "body", "sent")); }));
    } },
  });
  const fromPage = (name: string) => source(script, name);
  vm.runInContext(["editName", "eachField", "foldKey", "keepEdits", "restoreEdits", "requestFailed", "unreadableResponse"].map(fromPage).join("\n") + fromPage("postJson"), p.context);
  p.run("editsStart()"); p.run(OPEN);
  await p.answer({ entries: [{ kind: "text", role: "assistant", text: "Which region?" }], cursor: "e:1" });
  const box = () => p.body.querySelector("textarea")!, send = () => p.body.of("act-primary")[0]!;
  return { ...p, sent, ups, box, send, type: (words: string) => { box().value = words; box().fire("input"); }, redraw: () => p.run("renderScreen()") };
}

test("an answer written on the right outlasts a redraw and what is sent about anything else, is sent once, and stays when the sending fails (INV-3547)", async () => {
  const p = await questioned();
  p.type("Europe"); p.redraw();
  assert.equal(p.box().value, "Europe");
  p.run(`postJson("/api/tasks/snooze", { id: "t1" })`); await p.sent.shift()!.reply(true); p.redraw();
  assert.equal(p.box().value, "Europe", "another request was put off, not this one answered");
  // It fails: the words are there and can be sent again.
  p.send().press(); p.redraw();
  assert.deepEqual([p.box().value, p.box().disabled, p.send().disabled], ["Europe", true, true]);
  p.send().press(); assert.equal(p.sent.length, 1, "a second press while it is on its way sends nothing");
  await p.sent.shift()!.reply(false); p.redraw();
  assert.deepEqual([p.box().value, p.box().disabled, p.toasts.at(-1)], ["Europe", false, "failed: no"]);
  // It goes: what was sent, where, and the box does not hold it any more.
  p.send().press(); p.send().press(); assert.equal(p.sent.length, 1);
  assert.deepEqual(p.sent[0]!.body, { agent: "sec", conversation: "fork/a", questionId: "q1", text: "Europe" });
  p.redraw(); // the page is drawn again before the answer to it comes
  await p.sent.shift()!.reply(true); p.redraw();
  assert.equal(p.box().value, "");
});

test("Send held down on the right while the page is drawn again is still the button that is let go", async () => {
  const p = await questioned(); p.type("Europe");
  const held = p.send(), up = async () => { p.ups.pointerup!({ type: "pointerup", pointerId: 1 }); while (p.timers.length) p.timers.shift()!(); await p.settle(); };
  const down = (on: unknown) => { (p.context.holdPress as (event: unknown) => void)({ type: "pointerdown", isPrimary: true, button: 0, pointerId: 1, target: { closest: (what: string) => what.startsWith("button") ? on : null } }); };
  down(held); p.redraw();
  assert.equal(p.send(), held);
  await up(); assert.notEqual(p.send(), held, "what was held back is drawn then"); assert.equal(p.box().value, "Europe");
  // Gone elsewhere on the right meanwhile: nothing is held back.
  down(p.send()); p.back();
  assert.equal(p.body.text(), LIST);
});
