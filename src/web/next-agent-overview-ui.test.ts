/**
 * The panel's first tab shows what is bound to the open agent (INV-3243): its timed tasks with when they next run and how
 * the last run ended, its work in progress and its conversations; never another agent's.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_AGENT_OVERVIEW_JS } from "./next-agent-overview-ui.ts";
import { NEXT_AUTO_JS } from "./next-auto-ui.ts";
import { NEXT_RUN_JS } from "./next-run-ui.ts";
import { NEXT_LOGIC_JS } from "./next-logic-ui.ts";
import { NEXT_PAGE } from "./page-locale.ts";
import { tr } from "../i18n/messages.ts";

class Node {
  children: Node[] = [];
  clicks: (() => void)[] = [];
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(_: string, run: () => void) { this.clicks.push(run); }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).filter(Boolean).join(" | "); }
}

const t = (key: string, args?: Record<string, unknown>) => tr(key, "zh", args as Record<string, string>);
const SCHEDULES = [
  { slug: "alert-watch", name: "告警巡检", kind: "schedule", runnerId: "sec", described: "每 15 分钟", nextRun: "2026-12-17T10:00:00Z", paused: false, lastResult: { at: "2026-12-17T09:45:00Z", result: "noop", text: "窗口内没有新告警" } },
  { slug: "daily", name: "每日小结", kind: "schedule", agent: "sec", runnerId: "sec", described: "每天 18:00", paused: true },
  { slug: "brief", name: "晨报", kind: "schedule", agent: "助手", runnerId: "other", described: "每天 09:00", paused: false },
  { slug: "anyone", name: "无主任务", kind: "schedule", paused: false },
];

function world(routines: unknown[] | null) {
  const went: string[] = [];
  let asked = 0;
  const context = vm.createContext({
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t,
    settings: { routines }, screen2: { tab: "overview" }, auto: { read: 0 }, went,
    chat: { topicsFor: "sec", conversations: [{ id: "c1", lastReply: { text: "已发到群里", at: "2026-12-17T09:00:00Z" } }], forks: [{ id: "f1" }] },
    runWhen: (at: string) => "@" + at.slice(11, 16), runOutcome: (run: { outcome: string }) => t("ui.next.auto.outcome." + run.outcome),
    autoKey: (routine: { slug: string }) => routine.slug, navigateView: (view: string) => went.push("view:" + view),
    taskRows: () => [{ id: "t1", assigneeId: "sec", state: "running" }, { id: "t2", assigneeId: "sec", state: "done" }, { id: "t3", assigneeId: "other", state: "running" }],
    nextStateOf: (row: { state: string }) => ({ key: row.state }), nextGroupOf: (key: string) => (key === "done" ? "done" : "running"),
    workRow: (row: { id: string }) => new Node("div", "row", "work " + row.id),
    conversationLabel: (id: string) => "对话 " + id, showConversation: (agent: string, id: string) => went.push("talk:" + agent + "/" + id),
    agoText: () => "1 小时前", renderScreen: () => went.push("render"),
    getJson: () => { asked++; return Promise.resolve({ schedules: SCHEDULES, defaultBox: "ops", boxes: [], runnerAgents: [] }); },
  });
  const start = NEXT_AUTO_JS.indexOf("function installAutomations(");
  vm.runInContext(NEXT_AUTO_JS.slice(start, NEXT_AUTO_JS.indexOf("\n}", start) + 2) + "\n" + NEXT_AGENT_OVERVIEW_JS, context);
  return { context, went, asked: () => asked, draw: () => vm.runInContext('agentOverviewBlock({ id: "sec", name: "Security operations" })', context) as Node };
}

test("an agent's overview lists its own timed tasks, work and conversations, and nobody else's", () => {
  const at = world(SCHEDULES);
  const pane = at.draw(), text = pane.text();
  assert.match(text, /它的定时任务 · 2/, "includes both default-agent and explicitly assigned routines");
  assert.match(text, /告警巡检 \| 每 15 分钟 · 下一次 ?@10:00 \| 上次结果 · @09:45 · 没有新情况 · 窗口内没有新告警 \| 已启用/);
  assert.match(text, /每日小结 \| 每天 18:00 \| 已暂停/);
  assert.doesNotMatch(text, /晨报|无主任务/, "another agent's routine and one with no eligible runner are not this agent's");
  assert.match(text, /它手上的工作 · 1 \| work t1/);
  assert.doesNotMatch(text, /work t2|work t3/, "finished work and another agent's are left out");
  assert.match(text, /它的对话 · 1 \| 对话 c1 \| 已发到群里 \| 1 小时前/);
  assert.match(text, /后台运行 · 1/);
  assert.equal(at.asked(), 1, "the cached list is shown while the overview refreshes it");

  const rows = pane.all().filter(node => node.tag === "button" && node.cls === "open");
  rows[0]!.clicks[0]!();
  assert.deepEqual([at.went, (at.context.auto as { open?: string }).open], [["view:auto"], "alert-watch"], "a routine opens its own row on the routines page");
  rows[2]!.clicks[0]!();
  assert.equal(at.went[1], "talk:sec/c1");
  pane.all().find(node => node.tag === "button" && node.cls === "act")!.clicks[0]!();
  assert.equal((at.context.screen2 as { tab: string }).tab, "worker");
});

test("the routines are read once when the page has not read them, and an agent with none says so", async () => {
  const at = world(null);
  assert.match(at.draw().text(), /它的定时任务 \| 正在读取/);
  at.draw();
  assert.equal(at.asked(), 1, "one request, however often the panel is redrawn meanwhile");
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(at.went.includes("render"));
  assert.equal((at.context.settings as { routines: unknown[] }).routines.length, 4, "kept where the routines page reads it");
  const other = vm.runInContext('agentOverviewBlock({ id: "nobody", name: "Nobody" })', at.context) as Node;
  assert.match(other.text(), /这个智能体没有定时任务。/);
  assert.match(other.text(), /现在没有进行中的工作。/);
});

test("every agent's panel has the same tabs, the overview first, and the button is not named for the screen", () => {
  const page = NEXT_PAGE("zh");
  const tabs = [...page.matchAll(/data-screen="(\w+)"([^>]*)>/g)].map(match => [match[1], / hidden/.test(match[2]!)]);
  assert.deepEqual(tabs, [["overview", false], ["desktop", false], ["files", false], ["review", false], ["worker", false]]);
  assert.equal(tr("ui.next.screen.toggle", "zh"), "工作区");
  assert.doesNotMatch(tr("ui.next.fork.modeExecute", "zh") + tr("ui.next.fork.contract", "zh"), /隔离执行|交接契约/);
});

test("a default-agent timed task offers its last run from the agent's overview, opened beside the conversation (INV-3256)", async () => {
  const at = world(SCHEDULES), opened: unknown[] = [];
  at.context.openRunPanel = (routine: { slug: string }, run: { run: string }) => opened.push([routine.slug, run.run]);
  at.context.runsPath = (routine: { slug: string }) => "/runs/" + routine.slug;
  at.context.getJson = (path: string) => Promise.resolve(path === "/api/schedules" ? { schedules: SCHEDULES } : {
    runs: [{ at: "2026-12-17T09:50:00Z", outcome: "skipped" }, { run: "r9", at: "2026-12-17T09:45:00Z", outcome: "noop" }],
  });
  at.context.toast = () => {}; at.context.failed = () => {};
  const buttons = at.draw().all().filter(node => node.tag === "button" && node.textContent === t("ui.next.run.openLast"));
  assert.equal(buttons.length, 1, "only the one that has a last result");
  buttons[0]!.clicks[0]!(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(opened, [["alert-watch", "r9"]], "the newest run that ran, not a window it skipped");
});

test("entering the overview refreshes the routine page's cached running state and reveals a finished run", async () => {
  const cached = { slug: "check", name: "巡检", runnerId: "sec", running: true };
  const at = world([cached]);
  const requests: string[] = [];
  at.context.openRunPanel = () => {};
  at.context.getJson = (path: string) => {
    requests.push(path);
    return Promise.resolve({ schedules: [{ ...cached, running: false, lastResult: { at: "2026-12-17T06:16:22Z", result: "failed" } }] });
  };
  assert.match(at.draw().text(), /运行中/);
  await new Promise(resolve => setImmediate(resolve));
  const finished = at.draw().text();
  assert.doesNotMatch(finished, /运行中/);
  assert.ok(finished.includes(t("ui.next.auto.outcome.failed")));
  assert.ok(finished.includes(t("ui.next.run.openLast")));
  assert.deepEqual(requests, ["/api/schedules"], "redrawing a visit does not repeat the read");
});

test("pausing a routine from its run panel refreshes the still-open overview", async () => {
  const at = world(SCHEDULES), posted: string[] = [];
  vm.runInContext(NEXT_LOGIC_JS + NEXT_AUTO_JS + NEXT_RUN_JS, at.context);
  at.context.MSG = { "ui.next.auto.outcome.noop": true };
  at.context.canDriveAgents = () => true;
  at.context.runWhen = (at: string) => "@" + at.slice(11, 16);
  at.context.toast = at.context.closePanel = at.context.failed = () => {};
  at.context.postJson = (path: string) => { posted.push(path); return Promise.resolve({}); };
  at.context.render = at.draw;
  at.draw();
  await new Promise(resolve => setImmediate(resolve));
  at.context.getJson = () => Promise.resolve({ schedules: [{ ...SCHEDULES[0], paused: true }] });
  vm.runInContext('routineRunWays(settings.routines[0], { outcome: "failed" }).find(way => way.key === "pause").go(() => {})', at.context);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posted, ["/api/schedules/pause"]);
  assert.match(at.draw().text(), /告警巡检.*已暂停/);
});

test("the overview opens the run its row names, and says so when that run cannot be read, never another in its place (INV-3277)", async () => {
  const named = [{ ...SCHEDULES[0], lastResult: { ...SCHEDULES[0]!.lastResult, run: "r7" } }];
  const at = world(named), opened: unknown[] = [], told: string[] = [], asked: string[] = [];
  at.context.openRunPanel = (routine: { slug: string }, run: { run: string }) => opened.push([routine.slug, run.run]);
  at.context.runsPath = (routine: { slug: string }, limit?: number) => "/runs/" + routine.slug + "?limit=" + limit;
  at.context.toast = (text: string) => told.push(text); at.context.failed = () => {};
  const press = async (runs: unknown[]) => {
    at.context.getJson = (path: string) => { asked.push(path); return Promise.resolve({ runs, schedules: named }); };
    at.draw().all().find(node => node.tag === "button" && node.textContent === t("ui.next.run.openLast"))!.clicks[0]!();
    await new Promise(resolve => setImmediate(resolve));
  };
  await press([{ run: "r9", at: "2026-12-17T09:55:00Z", outcome: "done" }, { run: "r7", at: "2026-12-17T09:45:00Z", outcome: "noop" }]);
  assert.deepEqual(opened, [["alert-watch", "r7"]], "the row's own run, not the newer one");
  assert.match(asked.at(-1)!, /limit=100/, "looked for among more than the ten a list shows");
  await press([{ run: "r9", at: "2026-12-17T09:55:00Z", outcome: "done" }]);
  assert.equal(opened.length, 1, "nothing else is opened in its place");
  assert.deepEqual(told, [t("ui.next.run.lost")]);
});
