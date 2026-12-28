/**
 * The two tabs beside a conversation that are the agent's own (INV-3301): its timed tasks with their switch and their
 * runs, and the work it sent out. Every row listed can be opened, the number on a tab is the number of rows, and nothing of
 * another agent's is there.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_AUTO_JS, ROUTINE_CADENCE_JS } from "./next-auto-ui.ts";
import { NEXT_LOGIC_JS } from "./next-logic-ui.ts";
import { NEXT_READ_JS } from "./next-read-ui.ts";
import { NEXT_SIDE_TABS_JS } from "./next-side-tabs-ui.ts";
import { tr } from "../i18n/messages.ts";

class Node {
  children: Node[] = []; clicks: (() => void)[] = []; dataset: Record<string, string> = {}; attributes = new Map<string, string>();
  hidden = false; disabled = false; type = "";
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(_: string, run: () => void) { this.clicks.push(run); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).filter(Boolean).join(" | "); }
  of(cls: string): Node[] { return this.all().filter(node => node.cls === cls); }
}

/** One function's source out of a page script, by name: the tab is tested with the timed tasks page's own "Run now". */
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

const SCHEDULES = [
  { slug: "stock", name: "库存核对", runnerId: "sec", described: "at 08:00, 20:00", describedZh: "每天 08:00、20:00", nextRun: "2026-12-20T00:00:00Z", paused: false },
  { slug: "daily", name: "每日小结", runnerId: "sec", schedule: "0 9 * * 1-5", described: "at 09:00 on Mon, Tue, Wed, Thu, Fri", paused: true },
  { slug: "brief", name: "晨报", runnerId: "ada", described: "每天 09:00", paused: false },
];
const RUNS = [
  { run: "r2", at: "2026-12-19T12:00:00Z", outcome: "running", agentId: "sec", conversation: "routine/stock", own: true },
  { run: "r1", at: "2026-12-19T00:00:00Z", outcome: "ok", text: "差异 3 件", agentId: "sec", conversation: "routine/stock", own: true },
  { at: "2026-12-18T12:00:00Z", outcome: "skipped", reason: "agent paused" },
  { run: "r0", at: "2026-12-18T00:00:00Z", outcome: "ok", text: "旧的一次", agentId: "sec" },
];
const TALKS = [
  { id: "main", forks: [{ id: "fork/a", forkId: "pw-1", title: "整理供应商名单", status: "waiting", waitingFor: "仓库系统的密钥", lastAt: "2026-12-19T09:00:00Z" }] },
  { id: "feishu-oc_1", firstLine: "周报", forks: [{ id: "fork/b", forkId: "pw-2", title: "汇总本周退货", status: "done", lastAt: "2026-12-19T10:00:00Z" }] },
  { id: "routine/stock" },
];

function page() {
  const asked: string[] = [], posted: { path: string; body: unknown }[] = [], opened: unknown[][] = [], toasts: string[] = [];
  const tabs = { "screen-tab-routines": new Node("button"), "screen-tab-out": new Node("button") };
  const answers: ((got: unknown) => void)[] = [];
  const context = vm.createContext({
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), $: (id: keyof typeof tabs) => tabs[id],
    t: (key: string, args?: Record<string, string>) => tr(key, "zh", args), String,
    document: { documentElement: { lang: "zh-CN" } }, settings: { routines: SCHEDULES as unknown[] | null }, auto: { read: 0, home: "" }, screen2: {} as Record<string, unknown>, renders: 0,
    chat: { agentId: "sec", conversation: "main", loadedFor: "sec", readFailed: "", topicsFor: "sec", conversations: TALKS },
    autoKey: (row: { slug: string }) => row.slug, runsPath: (row: { slug: string }, limit: number) => `/runs?slug=${row.slug}&limit=${limit}`,
    runWhen: (at: string) => "@" + at.slice(5, 16), runOutcome: (run: { outcome: string }) => "<" + run.outcome + ">",
    clip: (text: string) => text, agoText: (at: string) => "ago:" + at.slice(11, 16), forkStatusLabel: (status: string) => "[" + status + "]",
    conversationLabel: (id: string) => id === "main" ? "主对话" : "「周报」", besideId: (...ids: string[]) => ids.filter(Boolean).join("/"), besideAskId: (one: { toId: string }) => "ask:" + one.toId,
    pollAutoStatus() {}, installAutomations: (got: { schedules: unknown[] }) => { (context.settings as { routines: unknown }).routines = got.schedules; },
    invalidateAuto: () => { (context.auto as { read: number }).read++; },
    getJson: (path: string) => { asked.push(path); return new Promise(resolve => { answers.push(resolve); }); },
    postJson: (path: string, body: unknown) => { posted.push({ path, body }); return Promise.resolve({}); },
    failed: () => {}, toast: (words: string) => { toasts.push(words); }, renderScreen: () => { (context as { renders: number }).renders++; },
    openSession: (...args: unknown[]) => { opened.push(["session", ...args]); },
    forkFromRow: (row: { id: string }, parent: string, agentId: string) => ({ child: row.id, parent, agentId }),
    openForkPage: (fork: { child: string; parent: string; agentId: string }) => { opened.push(["beside", fork.agentId, fork.child, fork.parent]); }, openChat: (...args: unknown[]) => { opened.push(["chat", ...args]); },
  });
  vm.runInContext(NEXT_LOGIC_JS.replace(/: \w+(\[\])?(?= [=,)])|: "[^)]*?"(?=\) \{)/g, ""), context);
  vm.runInContext(ROUTINE_CADENCE_JS + ["runReason", "autoModeChip", "routineRunsByHand", "routineRunNow", "routineSwitch", "runHasPage", "openRun"].map(name => source(NEXT_AUTO_JS, name)).join("\n") + NEXT_READ_JS + NEXT_SIDE_TABS_JS, context);
  const run = <T>(code: string) => vm.runInContext(code, context) as T;
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { run, asked, posted, opened, toasts, tabs, context, answer: async (got: unknown) => { answers.shift()!(got); await settle(); }, settle };
}

test("the timed tasks tab lists the agent's own, each with its switch; a task opens on every time it ran, and a run opens where it is read", async () => {
  const { run, asked, posted, opened, answer, settle } = page();
  run(`screen2.sideRead = { agentId: "sec", read: auto.read }`); // the schedules are on the page already
  let pane = run<Node>(`routinesTab({ id: "sec", name: "Mia" })`);
  assert.deepEqual(pane.of("title").map(node => node.textContent), ["库存核对", "每日小结"], "never another agent's");
  assert.match(pane.of("why")[0]!.textContent, /每天 08:00、20:00/);
  assert.match(pane.of("why")[1]!.textContent, /工作日 09:00/);
  const switches = pane.of("switch");
  assert.deepEqual(switches.map(node => node.attributes.get("aria-checked")), ["true", "false"]);
  assert.deepEqual(switches.map(node => node.attributes.get("aria-label")), ["停用库存核对", "启用每日小结"]);

  // The switch is the same pause and resume the timed tasks page makes.
  switches[0]!.clicks[0]!(); switches[1]!.clicks[0]!(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ path: "/api/schedules/pause", body: { slug: "stock" } }, { path: "/api/schedules/resume", body: { slug: "daily" } }]);

  pane.of("open")[0]!.clicks[0]!();
  assert.deepEqual(asked, ["/runs?slug=stock&limit=30"]);
  await answer({ runs: RUNS });
  pane = run<Node>(`routinesTab({ id: "sec", name: "Mia" })`);
  const runs = pane.of("kid").filter(node => node.of("title").length > 0);
  assert.deepEqual(runs.map(node => node.of("title")[0]!.textContent), ["@12-19T12:00", "@12-19T00:00", "@12-18T00:00"], "a window it skipped is not a run to open");
  assert.match(runs[1]!.text(), /<ok> · 差异 3 件/);
  assert.equal(runs[0]!.of("chip-run").length, 1, "the one still going says so");

  // Running it now is the task's own, on its opened row: the same call the timed tasks page makes.
  const now = pane.of("act")[0]!;
  assert.equal(now.textContent, "现在运行");
  now.clicks[0]!(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(posted.at(-1))), { path: "/api/schedules/run", body: { slug: "stock" } });

  assert.equal(runs[1]!.of("kid")[0]!.dataset.opens, "sec/routine/stock/r1", "the row is marked while that run is open");
  runs[1]!.of("open")[0]!.clicks[0]!();
  runs[2]!.of("open")[0]!.clicks[0]!();
  assert.equal(opened[0]![0], "session");
  assert.deepEqual([...opened[0]!.slice(1, 3)], ["sec", "routine/stock"]);
  assert.equal((opened[0]![3] as { run: { run: string } }).run.run, "r1", "the run pressed, by its id");
  assert.deepEqual([...opened[1]!], ["chat", "sec"], "a run from before timed tasks had their own conversation is read in its agent's");
});

test("Run now on the tab is the timed tasks page's own: offered for what a schedule starts, refused in words for one a person turned off", async () => {
  const { run, posted, toasts, context, settle } = page();
  (context.settings as { routines: unknown }).routines = [
    { slug: "hook", name: "收到回调", kind: "webhook", runnerId: "sec" },
    { slug: "word", name: "听到消息", kind: "message", runnerId: "sec" },
    { slug: "record", name: "只登记", kind: "schedule", runnerId: "sec", mode: "observe" },
    { slug: "off", name: "已停用的", kind: "schedule", runnerId: "sec", paused: true },
    { slug: "ended", name: "完结", kind: "schedule", runnerId: "sec", ended: { code: "max_runs" } },
    { slug: "held", name: "主机暂停的", kind: "schedule", runnerId: "sec", paused: true, hold: { reason: "failed twice" } },
  ];
  run(`screen2.sideRead = { agentId: "sec", read: auto.read }`);
  const opened = (slug: string) => { run(`screen2.sideOpen = "${slug}"; screen2.sideRuns = { key: "${slug}", rows: [], failed: false }`); return run<Node>(`routinesTab({ id: "sec", name: "Mia" })`); };
  assert.equal(opened("hook").of("act").length, 0, "a webhook's task is started by its webhook: the server refuses a run by hand, so none is offered");
  assert.equal(opened("word").of("act").length, 0);
  const ended = opened("ended").of("row").find(row => row.text().includes("完结"))!;
  assert.equal(ended.of("act").length, 0);
  assert.match(ended.text(), /已结束/);
  assert.doesNotMatch(ended.text(), /已暂停/);
  assert.equal(opened("record").of("act").length, 0);
  assert.ok(opened("record").of("chip").some(node => node.textContent === "只记录，不运行"));

  opened("off").of("act")[0]!.clicks[0]!(); await settle();
  assert.equal(posted.length, 0, "one a person turned off is not run behind their back");
  assert.equal(toasts.length, 1, "it says to turn it on first");

  opened("held").of("act")[0]!.clicks[0]!(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ path: "/api/schedules/run", body: { slug: "held" } }], "one the host holds may be tried again by hand");
});

test("the schedules are read once for the tab, and an agent with no timed task says so", async () => {
  const { run, asked, answer, context } = page();
  (context.settings as { routines: unknown }).routines = null;
  let pane = run<Node>(`routinesTab({ id: "iris", name: "Iris" })`);
  run(`routinesTab({ id: "iris", name: "Iris" })`);
  assert.deepEqual(asked, ["/api/schedules"], "a redraw does not ask again");
  assert.match(pane.text(), /正在读取/);
  await answer({ schedules: SCHEDULES });
  pane = run<Node>(`routinesTab({ id: "iris", name: "Iris" })`);
  assert.match(pane.text(), /这个智能体没有定时任务/);
  assert.match(pane.text(), /「定时任务」.*告诉 Iris/);
});

test("the work sent out lists every background run, from whichever conversation sent it, and each opens beside the conversation", async () => {
  const { run, asked, opened, tabs, answer } = page();
  // Not read yet is not "none": the tab says it is reading, and its number waits.
  let pane = run<Node>(`dispatchedTab({ id: "sec", name: "Mia" })`);
  assert.deepEqual(asked, ["/api/conversations?agent=sec&limit=200"]);
  assert.match(pane.text(), /正在读取/);
  assert.doesNotMatch(pane.text(), /暂无派出的工作/);
  run(`sideTabCounts({ id: "sec" })`);
  assert.equal(tabs["screen-tab-out"].textContent, "派出的工作", "no number before it is known");

  await answer({ conversations: TALKS });
  pane = run<Node>(`dispatchedTab({ id: "sec", name: "Mia" })`);
  const rows = pane.of("row");
  assert.deepEqual(rows.map(node => node.of("title")[0]!.textContent), ["汇总本周退货", "整理供应商名单"], "newest first");
  assert.match(rows[0]!.text(), /\[done\] · 来自「周报」/, "one sent from a topic says so");
  assert.match(rows[1]!.text(), /\[waiting\] · 来自主对话 · 仓库系统的密钥/);
  for (const row of rows) row.of("open")[0]!.clicks[0]!();
  assert.deepEqual(opened.map(call => call.slice(0, 3)), [["beside", "sec", "fork/b"], ["beside", "sec", "fork/a"]], "each row opens its own");
  assert.deepEqual(opened.map(call => call[3]), ["feishu-oc_1", "main"], "with the conversation that sent it");

  run(`sideTabCounts({ id: "sec" })`);
  assert.equal(tabs["screen-tab-out"].textContent, "派出的工作 共 2 项", "the number is the number of rows");
  assert.equal(tabs["screen-tab-routines"].textContent, "定时任务 2");

  // A run of this agent changed: read again, with what was read still on show; another agent's change asks nothing.
  run(`sideOutStale("ada")`);
  assert.equal(asked.length, 1);
  run(`sideOutStale("sec")`);
  assert.equal(asked.length, 2);
  assert.equal(run<Node>(`dispatchedTab({ id: "sec", name: "Mia" })`).of("row").length, 2, "the rows stay while they are read again");
  await answer({ conversations: [] });
  assert.match(run<Node>(`dispatchedTab({ id: "sec", name: "Mia" })`).text(), /暂无派出的工作/, "read and empty: now it may be said");
});

test("what the conversation asked of teammates is listed with the work sent out, counted with it, and opens where the teammate took it up", async () => {
  const { run, context, tabs, answer } = page();
  const went: unknown[] = [];
  Object.assign(context, {
    delegationsHere: () => [{ asked: { to: "Bob", toId: "bob", reported: false, text: "please check the ledger" }, at: "2026-12-19T11:00:00Z" }],
    openDelegation: (asked: { toId: string; text: string }) => { went.push([asked.toId, asked.text]); },
  });
  run(`dispatchedTab({ id: "sec", name: "Mia" })`);
  await answer({ conversations: TALKS });
  const pane = run<Node>(`dispatchedTab({ id: "sec", name: "Mia" })`);
  const asked = pane.all().filter(node => node.dataset.delegation === "bob");
  assert.equal(asked.length, 1);
  assert.match(asked[0]!.text(), /please check the ledger \| 已请 Bob 处理，等它回报 · 来自这个会话/);
  asked[0]!.clicks[0]!();
  assert.deepEqual(went, [["bob", "please check the ledger"]]);
  run(`sideTabCounts({ id: "sec" })`);
  assert.equal(tabs["screen-tab-out"].textContent, "派出的工作 共 3 项", "two background runs and one request");
  // The conversation not read yet, or not readable: what it asked is unknown, which is not "none" and not a number.
  for (const [state, said] of [[`chat.loadedFor = ""`, /正在加载本对话中发给同事的请求/], [`chat.loadedFor = "sec"; chat.readFailed = "x"`, /无法读取本对话/]] as const) {
    run(state);
    const unread = run<Node>(`dispatchedTab({ id: "sec", name: "Mia" })`).text();
    assert.match(unread, said);
    assert.doesNotMatch(unread, /暂无派出的工作/);
    run(`sideTabCounts({ id: "sec" })`);
    assert.equal(tabs["screen-tab-out"].textContent, "派出的工作", "no number while it is not known");
  }
  run(`chat.readFailed = ""`);
  // Another agent's panel does not list what this conversation asked.
  run(`chat.agentId = "ada"`);
  assert.equal(run<Node>(`dispatchedTab({ id: "sec", name: "Mia" })`).all().filter(node => node.dataset.delegation !== undefined).length, 0);
});

test("a run that starts while the list is being read is not lost: the list is read once more when that read lands", async () => {
  // Review of INV-3301: open the tab (read starts), a run starts (event), the read returns the old empty list: the page said 0 for good.
  const { run, asked, answer } = page();
  run(`dispatchedTab({ id: "sec", name: "Mia" })`);
  run(`sideOutStale("sec")`); // the event, while the read is out
  assert.equal(asked.length, 1, "not a second read on top of the first");
  await answer({ conversations: [] }); // the old answer
  assert.equal(asked.length, 2, "one more read for what changed meanwhile");
  assert.doesNotMatch(run<Node>(`dispatchedTab({ id: "sec", name: "Mia" })`).text(), /暂无派出的工作/, "an answer that a change has overtaken is not said as how things are");
  await answer({ conversations: TALKS });
  assert.equal(run<Node>(`dispatchedTab({ id: "sec", name: "Mia" })`).of("row").length, 2);
  assert.equal(asked.length, 2, "and no read after that without a reason");
});

test("a read of the work sent out that failed says so, with a way to read again, and never that there is none", async () => {
  const { run, context, asked } = page();
  (context as { getJson: unknown }).getJson = (path: string) => { asked.push(path); return Promise.reject(new Error("offline")); };
  run(`dispatchedTab({ id: "sec", name: "Mia" })`);
  await new Promise(resolve => setImmediate(resolve));
  const pane = run<Node>(`dispatchedTab({ id: "sec", name: "Mia" })`);
  assert.match(pane.text(), /offline/);
  assert.doesNotMatch(pane.text(), /暂无派出的工作/);
  assert.equal(pane.all().filter(node => node.tag === "button").length, 1, "one press reads it again");
});
