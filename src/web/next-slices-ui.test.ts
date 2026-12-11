/**
 * The page's lists and its stream (INV-2853, part C): the page's own functions, with a stand-in for the network, the
 * timers and the event stream. What is counted is what the page asks the host for.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_VIEWS_JS } from "./next-views-ui.ts";
import { PAGE_STORE_JS } from "./page-store.ts";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function sourceOf(script: string, name: string): string {
  const start = script.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `the page has ${name}`);
  let depth = 0;
  for (let i = script.indexOf("{", start); i < script.length; i++) {
    if (script[i] === "{") depth++;
    if (script[i] === "}" && --depth === 0) return script.slice(start, i + 1);
  }
  throw new Error(`${name} does not end`);
}

const NAMES = ["pageEvent", "pageEventSlices", "sliceRead", "sliceSoon", "installState", "installAttention", "installTasks", "installBoxes", "refresh", "refreshSoon", "streamOpen", "streamState"];

function page() {
  const reads: { url: string; resolve: (got: unknown) => void; reject: (error: Error) => void }[] = [];
  const timers: { fn: () => void; delay: number; id: number }[] = [];
  const sources: { path: string; readyState: number; closed: boolean; listeners: Record<string, (message: { lastEventId: string }) => void>; onopen?: () => void; onerror?: () => void; onmessage?: (message: { data: string; lastEventId: string }) => void }[] = [];
  const line = { hidden: true, textContent: "" };
  let drawn = 0, timer = 0;
  const c = vm.createContext({
    next: { view: "chat", agents: {}, mine: [], unread: [], rows: [], loading: false }, boxes: {}, settings: {}, member: {}, panel: {}, chat: { agentId: "", conversation: "main" }, workFiles: {},
    getJson: (url: string) => new Promise((resolve, reject) => reads.push({ url, resolve, reject })),
    setTimeout(fn: () => void, delay: number) { timers.push({ fn, delay, id: ++timer }); return timer; },
    clearTimeout(id: number) { const at = timers.findIndex(row => row.id === id); if (at >= 0) timers.splice(at, 1); },
    EventSource: function (path: string) { const source = { path, readyState: 0, closed: false, listeners: {} as Record<string, (message: { lastEventId: string }) => void>, addEventListener(name: string, run: (message: { lastEventId: string }) => void) { source.listeners[name] = run; }, close() { source.closed = true; } }; sources.push(source); return source; },
    $: (id: string) => (id === "stream-state" ? line : null), t: (key: string) => key,
    render() { drawn++; }, renderSide() {}, failed() {}, stillWaiting: (rows: unknown[]) => rows, comeBackWhenDue() {}, setChatTarget() {}, rereadRole() {}, loadSystemWork() {}, renderPanel() {},
    chatEvent() {}, cardsEvent() {}, boxSetupEvent() {}, directoryEvent() {}, panelChanged() {}, invalidateAgentTemplate() {}, loadSystem() {},
  });
  vm.runInContext(`${PAGE_STORE_JS}\nvar refreshTimer = 0, stream = { source: null, state: "", tries: 0, timer: 0 };\n${NAMES.map(name => sourceOf(NEXT_VIEWS_JS, name)).join("\n")}`, c);
  /** Every timer that is due runs: the page's own delays, not the test's. */
  const elapse = async () => { for (const row of timers.splice(0)) row.fn(); await tick(); };
  const asked = () => reads.map(read => read.url.replace(/[?].*$/, ""));
  const answerAll = async () => {
    for (const read of reads.splice(0)) read.resolve(read.url.startsWith("/api/state") ? { agents: [{ id: "ada", name: "Ada" }], box: {} } : read.url.startsWith("/api/attention") ? { mine: [] } : read.url.startsWith("/api/tasks") ? { tasks: [] } : {});
    await tick();
  };
  let seq = 0;
  const event = (body: object) => c.pageEvent(body, `e1:${++seq}`);
  return { c, reads, timers, sources, line, elapse, asked, answerAll, event, run: (code: string) => vm.runInContext(code, c), drawn: () => drawn, position: () => `e1:${seq}` };
}

test("an event reads the lists it can have changed and no others: one turn ending asks for two things, not six, and a burst of events asks once", async () => {
  const p = page();
  p.event({ type: "turn_finished", agentId: "ada", conversation: "main", turnId: "t1" });
  await p.elapse();
  assert.deepEqual(p.asked().sort(), ["/api/attention", "/api/state"]);
  await p.answerAll();
  for (let n = 0; n < 10; n++) p.event({ type: "told", agentId: "ada", agentName: "Ada", conversation: "main", turnId: "t2", text: `step ${n}` });
  await p.elapse();
  assert.deepEqual(p.asked().sort(), ["/api/attention", "/api/state"], "ten events, one read of each list");
  await p.answerAll();
  const each: Record<string, string[]> = {};
  for (const body of [{ type: "task_changed", taskId: "t12", revision: "r" }, { type: "box_status", boxId: "b1" }, { type: "text", agentId: "ada", conversation: "main", turnId: "t2", delta: "…" },
    { type: "tool_end", agentId: "ada", conversation: "main", turnId: "t2", tool: "SetTodos", summary: "" }, { type: "task_execution", taskId: "t12", revision: "r" }]) {
    p.event(body); await p.elapse(); each[body.type] = p.asked().sort(); await p.answerAll();
  }
  assert.deepEqual(each, {
    task_changed: ["/api/attention", "/api/state", "/api/tasks/list"],
    box_status: ["/api/boxes", "/api/personal-boxes/panel", "/api/setup", "/api/state"],
    text: [], tool_end: ["/api/state"], task_execution: [],
  }, "no event asks for everything");
});

test("events that keep coming while a list is being read ask for it once more when the read lands, not once each", async () => {
  const p = page();
  p.event({ type: "question", agentId: "ada", agentName: "Ada", conversation: "main", questionId: "q1", question: "Which?" });
  await p.elapse();
  for (let n = 0; n < 5; n++) { p.event({ type: "wait_settled", kind: "question", id: `q${n}`, agentId: "ada", how: "answered" }); await p.elapse(); }
  assert.equal(p.asked().filter(url => url === "/api/attention").length, 1, "one read of it at a time");
  await p.answerAll(); await p.elapse();
  assert.equal(p.asked().filter(url => url === "/api/attention").length, 1, "and one more for what came meanwhile");
});

test("a whole refresh and an event's read of the same list, answered out of order: the older answer does not replace the newer", async () => {
  const p = page();
  p.run("refresh()"); // the person did something: everything is asked for
  const older = p.reads.find(read => read.url.startsWith("/api/state"))!;
  p.event({ type: "turn_finished", agentId: "ada", conversation: "main", turnId: "t1" });
  await p.elapse();
  const newer = p.reads.filter(read => read.url.startsWith("/api/state")).at(-1)!;
  assert.notEqual(newer, older);
  newer.resolve({ agents: [{ id: "ada", name: "Ada" }, { id: "bob", name: "Bob" }], box: {} }); await tick();
  older.resolve({ agents: [{ id: "ada", name: "Ada" }], box: {} }); await tick();
  assert.deepEqual(Object.keys(p.run("next.agents")), ["ada", "bob"], "Bob, added meanwhile, does not vanish again");
});

test("a read of who is working that is older than where the stream began is read again; one taken after it is kept", async () => {
  const p = page();
  p.run("streamOpen()");
  p.sources[0]!.listeners.checkpoint!({ lastEventId: "e1:40" }); // the stream begins here; nothing before it will be sent
  p.run(`installState({ agents: [], box: {}, flight: { cursor: "e1:37", turns: [{ turnId: "t1", agentId: "ada", conversation: "main" }], stalled: [] } })`);
  await p.elapse();
  assert.deepEqual(p.asked(), ["/api/state"], "what happened between 37 and 40 was never sent: the read cannot be trusted");
  p.reads.splice(0)[0]!.resolve({ agents: [], box: {}, flight: { cursor: "e1:40", turns: [], stalled: [] } }); await tick(); await p.elapse();
  assert.deepEqual(p.asked(), [], "read at the stream's own position: nothing more to ask");
  assert.equal(p.run("storeAgentRunning(store, 'ada')"), false);
});

test("the stream is kept open: its state is said while it is down, a connection the browser gave up on is opened again, and what was missed meanwhile is read", async () => {
  const p = page();
  p.run("streamOpen()");
  const first = p.sources[0]!;
  first.onopen!(); first.listeners.checkpoint!({ lastEventId: "e1:0" });
  assert.deepEqual([p.line.hidden, p.run("stream.state")], [true, "connected"]);
  first.onmessage!({ data: JSON.stringify({ type: "turn_started", agentId: "ada", conversation: "main", turnId: "t1" }), lastEventId: "e1:1" });
  assert.equal(p.run("storeAgentRunning(store, 'ada')"), true);
  // The connection drops and the browser is retrying by itself.
  first.readyState = 0; first.onerror!();
  assert.deepEqual([p.line.hidden, p.line.textContent], [false, "ui.next.stream.reconnecting"], "the person is told what they see may be old");
  // It comes back with everything replayed: the checkpoint is where the page already is. Nothing is read.
  first.onopen!(); first.listeners.checkpoint!({ lastEventId: "e1:1" });
  await p.elapse();
  assert.deepEqual([p.line.hidden, p.asked()], [true, []]);
  // Then the browser gives up (a 502 while the host restarts): the page opens the stream again itself, later each time.
  first.readyState = 2; first.onerror!();
  assert.deepEqual([first.closed, p.line.textContent, p.timers.map(row => row.delay)], [true, "ui.next.stream.offline", [1000]]);
  await p.elapse();
  const second = p.sources[1]!;
  second.readyState = 2; second.onerror!();
  assert.deepEqual(p.timers.map(row => row.delay), [2000], "a little later each time");
  await p.elapse();
  const third = p.sources[2]!;
  third.onopen!();
  // A new connection replays nothing. The host is another life of itself: the turn the page shows as running is gone.
  third.listeners.checkpoint!({ lastEventId: "e2:3" });
  await p.elapse();
  assert.deepEqual(p.asked().sort(), ["/api/attention", "/api/boxes", "/api/personal-boxes/panel", "/api/setup", "/api/state", "/api/tasks/list"], "everything is read again, once");
  for (const read of p.reads.splice(0)) read.resolve(read.url.startsWith("/api/state") ? { agents: [], box: {}, flight: { cursor: "e2:3", turns: [], stalled: [] } } : read.url.startsWith("/api/tasks") ? { tasks: [] } : {});
  await tick();
  assert.equal(p.run("storeAgentRunning(store, 'ada')"), false, "and the dot does not outlive the host that was running the turn");
  first.onerror!();
  assert.equal(p.sources.length, 3, "an old connection's late error opens nothing");
});
