/**
 * The page's lists and its stream (INV-2853, part C): the page's own functions, with a stand-in for the network, the
 * timers and the event stream. What is counted is what the page asks the host for.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_VIEWS_JS } from "./next-views-ui.ts";
import { NEXT_STORE_JS } from "./next-store-ui.ts";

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
    AbortSignal, fetch: async () => ({ status: 502 }),
    next: { view: "chat", loading: false }, boxes: {}, settings: {}, member: {}, panel: {}, chat: { agentId: "", conversation: "main" }, workFiles: {},
    getJson: (url: string) => new Promise((resolve, reject) => reads.push({ url, resolve, reject })),
    setTimeout(fn: () => void, delay: number) { timers.push({ fn, delay, id: ++timer }); return timer; },
    clearTimeout(id: number) { const at = timers.findIndex(row => row.id === id); if (at >= 0) timers.splice(at, 1); },
    EventSource: function (path: string) { const source = { path, readyState: 0, closed: false, listeners: {} as Record<string, (message: { lastEventId: string }) => void>, addEventListener(name: string, run: (message: { lastEventId: string }) => void) { source.listeners[name] = run; }, close() { source.closed = true; } }; sources.push(source); return source; },
    $: (id: string) => (id === "stream-state" ? line : null), t: (key: string) => key,
    render() { drawn++; }, renderSide() {}, failed() {}, stillWaiting: (rows: unknown[]) => rows, comeBackWhenDue() {}, setChatTarget() {}, rereadRole() {}, loadSystemWork() {}, renderPanel() {},
    chatEvent() {}, cardsEvent() {}, loadCards() { reads.push({ url: "/api/cards", resolve() {}, reject() {} }); }, cardsChanged() {}, boxSetupEvent() {}, directoryEvent() {}, panelChanged() {}, invalidateAgentTemplate() {}, loadSystem() {},
  });
  vm.runInContext(`${NEXT_STORE_JS}\nstoreShowsLists(next);\nvar refreshTimer = 0, stream = { source: null, state: "", tries: 0, timer: 0 };\n${NAMES.map(name => sourceOf(NEXT_VIEWS_JS, name)).join("\n")}`, c);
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
  for (const body of [{ type: "task_changed", taskId: "t12", revision: "r" }, { type: "box_status", boxId: "b1" }, { type: "roster_changed", boxId: "b1" }, { type: "text", agentId: "ada", conversation: "main", turnId: "t2", delta: "…" },
    { type: "tool_end", agentId: "ada", conversation: "main", turnId: "t2", tool: "SetTodos", summary: "" }, { type: "task_execution", taskId: "t12", revision: "r" }]) {
    p.event(body); await p.elapse(); each[body.type] = p.asked().sort(); await p.answerAll();
  }
  assert.deepEqual(each, {
    task_changed: ["/api/attention", "/api/state", "/api/tasks/list"],
    roster_changed: ["/api/state"],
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
  p.event({ type: "roster_changed", boxId: "shared" });
  const deadline = p.timers.find(row => row.delay === 400)!;
  for (let n = 0; n < 20; n++) p.event({ type: "roster_changed", boxId: "shared" });
  assert.ok(p.timers.includes(deadline), "a busy stream cannot postpone the first refresh forever");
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
  assert.deepEqual(p.asked().sort(), ["/api/attention", "/api/boxes", "/api/cards", "/api/personal-boxes/panel", "/api/setup", "/api/state", "/api/tasks/list"], "everything is read again, once, the cards too");
  for (const read of p.reads.splice(0)) read.resolve(read.url.startsWith("/api/state") ? { agents: [], box: {}, flight: { cursor: "e2:3", turns: [], stalled: [] } } : read.url.startsWith("/api/tasks") ? { tasks: [] } : {});
  await tick();
  assert.equal(p.run("storeAgentRunning(store, 'ada')"), false, "and the dot does not outlive the host that was running the turn");
  first.onerror!();
  assert.equal(p.sources.length, 3, "an old connection's late error opens nothing");
});

/** The work a stand-in host holds, read whole or by id, each answer with the stream position it is true at. */
function work(p: ReturnType<typeof page>) {
  const rows: { id: string; title: string }[] = [];
  const answer = (url: string) => {
    const ids = new URL(url, "http://page").searchParams.get("ids");
    return ids === null ? { position: p.position(), tasks: rows.map(row => ({ ...row })) }
      : { position: p.position(), tasks: rows.filter(row => ids.split(",").includes(row.id)).map(row => ({ ...row })), head: rows.map(row => row.id) };
  };
  return {
    rows, answer,
    set(id: string, title: string) { const row = rows.find(row => row.id === id); if (row) row.title = title; else rows.unshift({ id, title }); p.event({ type: "task_changed", taskId: id, revision: title }); },
    shown: () => JSON.parse(JSON.stringify(p.run("taskRows()"))) as { id: string; title: string }[],
    /** The reads of work that are out, oldest first. */
    out: () => p.reads.filter(read => read.url.startsWith("/api/tasks/list")),
  };
}

test("work that changed is read by its id: a burst of events about three pieces of work is one read naming the three, and never the list", async () => {
  const p = page(), w = work(p);
  w.rows.push({ id: "t1", title: "one" }, { id: "t2", title: "two" }, { id: "t3", title: "three" }, { id: "t4", title: "four" });
  p.run(`installTasks(${JSON.stringify(w.answer("/api/tasks/list?records=user&limit=100"))})`);
  const untouched = p.run("taskRows()[3]");
  for (let n = 0; n < 4; n++) for (const id of ["t1", "t2", "t3"]) w.set(id, `${id} v${n}`);
  await p.elapse();
  const reads = w.out().map(read => new URL(read.url, "http://page").searchParams.get("ids"));
  assert.deepEqual(reads, ["t1,t2,t3"], "twelve events: one read, of three rows");
  const read = w.out()[0]!;
  p.reads.splice(p.reads.indexOf(read), 1); read.resolve(w.answer(read.url)); await tick(); await p.elapse();
  assert.deepEqual(w.shown(), w.rows);
  assert.equal(p.run("taskRows()[3]"), untouched, "a row no event named is the object it was");
  assert.deepEqual(w.out(), [], "and nothing more is asked");
});

test("work that changes while its row is being read is read once more when the read lands; the row shown is never the older of the two", async () => {
  const p = page(), w = work(p);
  w.rows.push({ id: "t1", title: "one" });
  p.run(`installTasks(${JSON.stringify(w.answer("/api/tasks/list"))})`);
  w.set("t1", "second"); await p.elapse();
  const first = w.out()[0]!, early = w.answer(first.url); // answered now, delivered late
  w.set("t1", "third"); await p.elapse();
  assert.equal(w.out().length, 1, "one read of rows at a time");
  p.reads.splice(p.reads.indexOf(first), 1); first.resolve(early); await tick();
  assert.deepEqual(w.shown(), [{ id: "t1", title: "second" }]);
  await p.elapse();
  const again = w.out()[0]!;
  assert.ok(again, "what was named meanwhile is asked for");
  p.reads.splice(p.reads.indexOf(again), 1); again.resolve(w.answer(again.url)); await tick(); await p.elapse();
  assert.deepEqual(w.shown(), [{ id: "t1", title: "third" }]);
  assert.deepEqual(w.out(), []);
});

test("the list read after the person did something, answered after a row that changed since: the row is not put back as it was", async () => {
  const p = page(), w = work(p);
  w.rows.push({ id: "t1", title: "one" }, { id: "t2", title: "two" });
  p.run(`installTasks(${JSON.stringify(w.answer("/api/tasks/list"))})`);
  p.run("sliceRead('tasks')");                       // asked now…
  const list = w.out()[0]!, old = w.answer(list.url);
  w.set("t2", "two, changed"); await p.elapse();     // …the work changes, and its row is read and answered first
  const row = w.out().find(read => read.url.includes("ids="))!;
  p.reads.splice(p.reads.indexOf(row), 1); row.resolve(w.answer(row.url)); await tick();
  p.reads.splice(p.reads.indexOf(list), 1); list.resolve(old); await tick(); await p.elapse();
  assert.deepEqual(w.shown(), w.rows, "the list from before the change, arriving last, changed nothing");
});

test("events missed while the connection was down: the list is read whole, once, and a row read from before the gap is not installed", async () => {
  const p = page(), w = work(p);
  p.run("streamOpen()");
  const source = p.sources[0]!;
  source.onopen!(); source.listeners.checkpoint!({ lastEventId: p.position() });
  w.rows.push({ id: "t1", title: "one" });
  p.run(`installTasks(${JSON.stringify(w.answer("/api/tasks/list"))})`);
  w.set("t1", "seen"); await p.elapse();
  const row = w.out()[0]!, early = w.answer(row.url);
  // The connection drops; the host goes on; the stream comes back ahead of the page with nothing replayed.
  w.rows[0]!.title = "changed unseen"; w.rows.unshift({ id: "t9", title: "new, unseen" });
  source.listeners.checkpoint!({ lastEventId: "e1:99" });
  p.reads.splice(p.reads.indexOf(row), 1); row.resolve(early); await tick();
  assert.deepEqual(w.shown(), [{ id: "t1", title: "one" }], "a row from before the gap is not what is true after it");
  await p.elapse();
  const lists = w.out().filter(read => !read.url.includes("ids="));
  assert.equal(lists.length, 1, "the list is read again, once");
  for (const read of p.reads.splice(0)) read.resolve(read.url.startsWith("/api/tasks") ? { ...w.answer(read.url), position: "e1:99" } : read.url.startsWith("/api/state") ? { agents: [], box: {} } : read.url.startsWith("/api/attention") ? { mine: [] } : {});
  await tick(); await p.elapse();
  assert.deepEqual(w.shown(), w.rows);
  assert.deepEqual(w.out(), [], "and no row is asked for again");
});

test("what waits on the person, asked while an event changes it: the answer is installed, and the list is read once more for the event", async () => {
  const p = page();
  p.run(`installAttention({ position: "${p.position()}", mine: [] })`);
  p.event({ type: "question", agentId: "ada", agentName: "Ada", conversation: "main", questionId: "q1", question: "Which?" });
  await p.elapse();
  const first = p.reads.find(read => read.url === "/api/attention")!;
  const asked = p.position();
  p.event({ type: "question", agentId: "ada", agentName: "Ada", conversation: "main", questionId: "q2", question: "And?" }); // while the read is out
  await p.elapse();
  p.reads.splice(p.reads.indexOf(first), 1); first.resolve({ position: asked, mine: [{ kind: "question", ref: "q1" }] }); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(p.run("next.mine"))), [{ kind: "question", ref: "q1" }]);
  await p.elapse();
  const again = p.reads.filter(read => read.url === "/api/attention");
  assert.equal(again.length, 1, "the question asked meanwhile is read for, once");
  p.reads.splice(p.reads.indexOf(again[0]!), 1); again[0]!.resolve({ position: p.position(), mine: [{ kind: "question", ref: "q1" }, { kind: "question", ref: "q2" }] }); await tick(); await p.elapse();
  assert.equal(p.run("next.mine.length"), 2);
  assert.equal(p.reads.filter(read => read.url === "/api/attention").length, 0, "and nothing more");
});

test("an approval answered leaves Needs you at once, by its id, with no read of the cards; one asked reads the cards once", async () => {
  const p = page();
  p.run(`installAttention({ position: "${p.position()}", mine: [{ kind: "approval", ref: "a1" }, { kind: "question", ref: "q1" }] })`);
  const drawn = p.drawn();
  p.event({ type: "approval_settled", id: "a1", agentId: "ada", how: "refused" });
  assert.deepEqual(JSON.parse(JSON.stringify(p.run("next.mine.map(function (item) { return item.ref; })"))), ["q1"]);
  assert.ok(p.drawn() > drawn, "drawn in the same step");
  await p.elapse();
  assert.deepEqual(p.asked().filter(url => url === "/api/cards"), [], "what ended is not read for");
  p.event({ type: "approval_pending", id: "a2", agentId: "ada", agentName: "Ada", description: "x" });
  p.event({ type: "approval_pending", id: "a3", agentId: "ada", agentName: "Ada", description: "y" });
  assert.equal(p.asked().filter(url => url === "/api/cards").length, 2, "each new card asks (loadCards reads one at a time itself)");
});

test("a person's own action reads only the lists it changes, and the work it changed by its id", async () => {
  const p = page();
  p.run(`installTasks({ position: "${p.position()}", tasks: [{ id: "t1", title: "one" }] })`);
  p.run(`readAgain(["state"])`); await p.elapse();
  assert.deepEqual(p.asked(), ["/api/state"], "pausing an agent reads who is here, and nothing else");
  await p.answerAll();
  p.run(`readAgain(["attention", "state"], "t1")`); await p.elapse();
  assert.deepEqual(p.asked().sort(), ["/api/attention", "/api/state", "/api/tasks/list"]);
  assert.ok(p.reads.some(read => read.url.includes("ids=t1")), "the work by its id, not the list");
});

test("a changed task refreshes the current search even beyond the first page and an older answer cannot undo it", async () => {
  const p = page();
  p.run(`installTasks({ position: "${p.position()}", tasks: [] }); findWork("reader")`);
  await p.elapse();
  const old = p.reads.shift()!;
  p.run('readAgain([], "t101")');
  await p.elapse();
  const done = { id: "t101", status: "done" };
  p.reads.shift()!.resolve({ position: p.position(), tasks: [done] });
  await tick();
  await p.elapse();
  const current = p.reads.shift()!;
  assert.match(current.url, /search=reader/);
  current.resolve({ tasks: [done] });
  await tick();
  old.resolve({ tasks: [{ id: "t101", status: "open" }] });
  await tick();
  assert.equal(p.c.next.found[0].status, "done");
  p.run('findWork("")');
  assert.equal(p.c.next.found, null);
});

test("a dependency edit refreshes both ends, including an open panel in another window, without polling unrelated work", async () => {
  const p = page(), w = work(p);
  const parent = { id: "t1", title: "sample", status: "open", blocks: ["t2"] };
  const child = { id: "t2", title: "review", status: "open", blockers: [{ id: "t1", status: "open" }] };
  w.rows.push(parent, child, { id: "t3", title: "unrelated" });
  p.run(`installTasks(${JSON.stringify(w.answer("/api/tasks/list"))}); panel.taskId = "t1"; panel.task = taskRows()[0]; panelChanged = id => panel.reload = id`);
  const take = async (id: string) => {
    await p.elapse();
    const read = w.out()[0]!;
    assert.equal(new URL(read.url, "http://page").searchParams.get("ids"), id);
    p.reads.splice(p.reads.indexOf(read), 1); read.resolve(w.answer(read.url)); await tick();
  };
  for (const linked of [false, true]) {
    parent.blocks = linked ? ["t2"] : [];
    child.blockers = linked ? [{ id: "t1", status: "open" }] : [];
    w.set("t2", child.title);
    await take("t2");
    assert.equal(p.c.panel.reload, "t1");
    await take("t1");
    p.run("panel.task = taskRows()[0]; panel.reload = null");
    await p.elapse();
    assert.deepEqual(w.out(), []);
  }
  p.run("panel.taskId = 't2'; panel.task = taskRows()[1]");
  parent.status = "done"; child.blockers = [{ id: "t1", status: "done" }];
  w.set("t1", parent.title);
  await take("t1");
  assert.equal(p.c.panel.reload, "t2");
  await take("t2"); await p.elapse();
  assert.deepEqual(w.shown(), w.rows);
  assert.deepEqual(w.out(), []);
});

test("a write receipt starts a targeted read immediately, including another save during the first read", async () => {
  const p = page(), w = work(p);
  w.set("t1", "added");
  p.run('readAgain([], "t1")');
  const first = w.out()[0]!;
  assert.match(first.url, /ids=t1$/);
  const older = w.answer(first.url);
  w.rows[0]!.title = "corrected";
  p.run('readAgain([], "t1")');
  assert.equal(w.out().length, 1);
  first.resolve(older); await tick();
  const second = w.out()[1]!;
  assert.match(second.url, /ids=t1$/);
  second.resolve(w.answer(second.url)); await tick(); await p.elapse();
  assert.deepEqual(w.shown(), w.rows);
  assert.equal(w.out().length, 2, "no extra read of the list");
});

test("an off-page dependency change updates the visible row and panel without adding the off-page task", async () => {
  const p = page(), w = work(p);
  const first = { id: "t1", title: "approval", status: "open", blocks: ["t101"] };
  w.rows.push(first, ...Array.from({ length: 99 }, (_, i) => ({ id: "t" + (i + 2), title: "other" })));
  p.run(`installTasks(${JSON.stringify(w.answer("/api/tasks/list"))}); panel.taskId = "t1"; panel.task = taskRows()[0]; panelChanged = id => panel.reload = id`);
  const child = { id: "t101", title: "delivery", status: "done", blockers: [{ id: "t1", status: "open" }] };
  w.rows.push(child);
  first.blocks = [];
  w.set(child.id, child.title);
  for (const id of [child.id, first.id]) {
    await p.elapse();
    const read = w.out()[0];
    assert.ok(read && read.url.endsWith("ids=" + id), "expected a targeted read of " + id);
    p.reads.splice(p.reads.indexOf(read), 1);
    const answer = w.answer(read.url);
    read.resolve({ ...answer, head: answer.head!.slice(0, 100) });
    await tick();
  }
  assert.equal(p.c.panel.reload, first.id);
  assert.deepEqual(w.shown(), w.rows.slice(0, 100));
  await p.elapse();
  assert.deepEqual(w.out(), []);
});

test("a flight snapshot taken after the roster cannot acknowledge an intervening member edit", async () => {
  const p = page();
  p.event({ type: "roster_changed", boxId: "shared" });
  await p.elapse();
  p.event({ type: "roster_changed", boxId: "shared" });
  p.reads.shift()!.resolve({ position: "e1:1", agents: [{ id: "ada", name: "Earlier" }], flight: { cursor: "e1:2", turns: [], stalled: [] } });
  await tick();
  assert.equal(p.run('storeListStale(store, "state")'), true);
  await p.elapse();
  assert.deepEqual(p.asked(), ["/api/state"]);
  p.reads.shift()!.resolve({ position: "e1:2", agents: [{ id: "ada", name: "Now" }], flight: { cursor: "e1:2", turns: [], stalled: [] } });
  await tick(); await p.elapse();
  assert.equal(p.run("next.agents.ada.name"), "Now");
  assert.deepEqual(p.asked(), []);
});

test("a closed stream with a confirmed expired session stops until the user signs in", async () => {
  const p = page();
  let checks = 0, href = "";
  p.c.fetch = async (url: string) => { assert.equal(url, "/api/me"); checks++; return { status: 401 }; };
  p.c.location = { href: "https://example.org/?adminAlert=example" };
  p.c.el = () => ({ style: {} });
  Object.assign(p.line, { replaceChildren(link: { href: string }) { href = link.href; } });
  p.run("streamOpen()");
  const first = p.sources[0]!;
  first.readyState = 2; first.onerror!();
  await p.elapse();
  first.onerror!();
  await p.elapse();
  assert.equal(href, p.c.location.href);
  assert.equal(p.run("stream.state"), "signed-out");
  assert.deepEqual([checks, p.sources.length, p.timers.length], [1, 1, 0]);
});
