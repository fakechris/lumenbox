/**
 * One row for a run wherever runs are listed (INV-3240): a routine's own history and a notice's "check runs" draw the same
 * row, in the page's words. The notice used to show "date · agent · noop" and nothing of what the run did.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { ROUTINE_CHAT_JS } from "./next-routine-chat-ui.ts";
import { NEXT_AUTO_JS } from "./next-auto-ui.ts";
import { tr } from "../i18n/messages.ts";

class Node {
  children: Node[] = [];
  disabled = false;
  style = {};
  classes: string[] = [];
  clicks: (() => void)[] = [];
  classList = { add: (name: string) => { this.classes.push(name); } };
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  get firstChild(): Node | null { return this.children[0] ?? null; }
  replaceChildren(...children: Node[]) { this.children = children; }
  appendChild(child: Node) { this.children.push(child); }
  insertBefore(child: Node, before: Node | null) { const at = before ? this.children.indexOf(before) : -1; if (at < 0) this.children.push(child); else this.children.splice(at, 0, child); }
  addEventListener(event: string, listener: () => void) { if (event === "click") this.clicks.push(listener); }
  setAttribute() {}
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).filter(Boolean).join(" | "); }
}

const OUTCOMES = ["done", "noop", "partial", "blocked", "unreported", "failed", "skipped", "observed", "running", "interrupted", "ended", "unchanged"];
const RUNS = [
  { run: "r3", at: "2026-12-16T14:20:01Z", outcome: "noop", trigger: "window", agentName: "Security operations", said: "No new alerts in the window.", ms: 42_000, tokens: 1800 },
  { run: "r2", at: "2026-12-16T13:20:07Z", outcome: "unreported", trigger: "window", reason: "routine ended without calling ReportRoutineOutcome", ms: 61_000, tokens: 9000 },
  { run: "r1", at: "2026-12-16T12:00:00Z", outcome: "done", manual: true, said: "Sent two alerts.", alertIds: ["A1"],
    receipts: [{ kind: "send", id: "s1", destination: "dingtalk:ops", action: "send_alert", status: "delivered" }], ms: 5000, tokens: 10 },
];

function world(lang: "en" | "zh") {
  const t = (key: string, args?: Record<string, unknown>) => tr(key, lang, args as Record<string, string>);
  const MSG = Object.fromEntries(OUTCOMES.map(name => `ui.next.auto.outcome.${name}`).filter(key => tr(key, lang) !== key).map(key => [key, true]));
  const context = vm.createContext({
    settings: { routines: null, me: { role: "driver" } }, boxes: { state: {} }, next: { view: "inbox", agents: {} }, chat: {}, auto: {},
    document: { documentElement: { lang } },
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, MSG,
    canOperateInstallation: () => false, canDriveAgents: () => true, failed: (error: Error) => { throw error; },
    getJson: () => Promise.resolve({ runs: RUNS }), postJson: () => Promise.resolve({}), openChat: () => {},
  });
  vm.runInContext(NEXT_AUTO_JS, context);
  return context;
}

test("every outcome a run can record has words in both languages", () => {
  for (const name of ["done", "noop", "partial", "blocked", "unreported", "failed"]) {
    for (const lang of ["en", "zh"] as const) assert.notEqual(tr(`ui.next.auto.outcome.${name}`, lang), `ui.next.auto.outcome.${name}`, `${name} in ${lang}`);
  }
  assert.equal(tr("ui.next.auto.outcome.noop", "zh"), "没有新情况");
  assert.equal(tr("ui.next.auto.outcome.unreported", "zh"), "结束时没有说明结果");
});

test("a notice's runs are the history's rows: outcome in words, what started it, what it said, its receipts, and the run it is about marked", async () => {
  const context = world("zh");
  const under = new Node("div"), inspect = new Node("button");
  Object.assign(context, { under, inspect, item: { resolution: { subject: "group-listener" }, routine: { slug: "group-listener", boxId: "ops", run: "r2" } } });
  vm.runInContext("showNoticeRuns(item, inspect, under)", context);
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
  const rows = under.children.filter(node => node.cls.split(" ")[0] === "fact");
  assert.equal(rows.length, 3);
  const [quiet, silent, sent] = rows.map(row => row.text());
  assert.match(quiet!, /定时/);
  assert.match(quiet!, /没有新情况 · No new alerts in the window\./);
  assert.match(quiet!, /42\s?秒/);
  assert.match(silent!, /结束时没有说明结果/);
  assert.doesNotMatch(under.text(), /noop|unreported|ReportRoutineOutcome/, "no internal word reaches the page");
  assert.match(sent!, /手动/);
  assert.match(sent!, /完成 · Sent two alerts\./);
  assert.match(sent!, /dingtalk:ops · send_alert · s1 · delivered/, "what was sent, where, and whether it arrived");
  assert.deepEqual(rows.map(row => row.classes.includes("run-cause")), [false, true, false], "the run the notice is about, and only that one");
  assert.equal(rows[1]!.children[0]!.textContent, "这条提醒说的是这一次");
  assert.doesNotMatch(quiet!, /\d{1,2}\/\d{1,2}\/\d{4}/, "a date in the page's language, not the browser's US form");

  // The same function draws the routine's own history.
  const direct = vm.runInContext("runLine", context) as (run: unknown, routine: unknown) => Node;
  assert.equal(direct(RUNS[0], { slug: "group-listener", boxId: "ops", pastOnly: true }).text(), quiet);
});

test("a notice without a box opens its run in the box resolved by run history", async () => {
  const context = world("en");
  const under = new Node("div"), inspect = new Node("button");
  const run = { ...RUNS[2]!, agentId: "sec", conversation: "routine/daily", own: true }, opened: unknown[] = [];
  Object.assign(context, { under, inspect, item: { resolution: { subject: "daily" } }, getJson: () => Promise.resolve({ runs: [run], boxId: "ops" }),
    openSession: (_agent: string, _talk: string, about: { routine: { slug: string; boxId?: string }; run: { run: string } }) => opened.push([about.routine.slug, about.routine.boxId, about.run.run]) });
  vm.runInContext("showNoticeRuns(item, inspect, under)", context);
  await new Promise(resolve => setImmediate(resolve));
  const open = under.all().find(node => node.tag === "button" && node.clicks.length > 0);
  assert.ok(open);
  open.clicks[0]!();
  assert.deepEqual(opened, [["daily", "ops", run.run]]);
});

test("in English the same rows read in English", async () => {
  const context = world("en");
  const line = (vm.runInContext("runLine", context) as (run: unknown, routine: unknown) => Node)(RUNS[1], { slug: "x", pastOnly: true });
  assert.match(line.text(), /on schedule/);
  assert.match(line.text(), /Ended without saying what happened/);
});

test("a run says what it sent: a receipt on its row, or plainly that the system has no receipt (INV-3244)", async () => {
  const context = world("zh");
  const results = [
    { at: "2026-12-16T12:00:04Z", deliver: "dingtalk:ops", delivered: true, text: "两条高危告警已通知。" },
    { at: "2026-12-16T09:00:00Z", deliver: "dingtalk:ops", delivered: false, deliveryError: "群不存在", text: "旧的一次" },
  ];
  Object.assign(context, { getJson: (path: string) => {
    assert.match(path, /^\/api\/schedules\/results\?slug=daily&boxId=ops&run=(r9|r10)&limit=1$/);
    return Promise.resolve({ results: path.includes("run=r9") ? [results[0]] : [] });
  } });
  const runLine = vm.runInContext("runLine", context) as (run: unknown, routine: unknown) => Node;
  // Sent through the host: the receipt is on the row without naming an alert, and no note about a missing receipt.
  const hosted = runLine({ ...RUNS[2], alertIds: undefined }, { slug: "daily", pastOnly: true });
  assert.match(hosted.text(), /dingtalk:ops · send_alert · s1 · delivered/);
  assert.doesNotMatch(hosted.text(), /没有这次运行的发送回执/);
  // Done with no receipt: said plainly, and never as delivered.
  const scope = { slug: "daily", boxId: "ops", pastOnly: true };
  const byCommand = runLine({ run: "r9", at: "2026-12-16T12:00:00Z", outcome: "done", said: "已用命令行发到群里。", ms: 5000 }, scope);
  assert.match(byCommand.text(), /已用命令行发到群里。/);
  assert.match(byCommand.text(), /系统没有这次运行的发送回执。用命令行工具从沙盒里发出的内容不在这里记录/);
  assert.doesNotMatch(byCommand.text(), /已送达/);
  // A quiet run has nothing to say about sending.
  assert.doesNotMatch(runLine(RUNS[0], { slug: "daily", pastOnly: true }).text(), /发送回执/);
  // How a delivery stands, in words: read in the opened run (next-run-ui.ts), which is the row's one way in.
  const words = vm.runInContext("runDeliveryWords", context) as (result: unknown) => string;
  assert.equal(words(results[0]), "已送达 dingtalk:ops");
  assert.equal(words(results[1]), "发到 dingtalk:ops 失败：群不存在");
  assert.match(words({ deliver: "room", verdict: "silent", result: "noop", reason: "the turn produced no text" }), /没有新情况/);
  assert.match(words({ deliver: "room", verdict: "silent", reason: "the same result as the previous run (2026-01-01)" }), /结果与上次相同/);
  assert.match(words({ text: "x" }), /没有设置发送目的地/);
  assert.match(words({ deliver: "dingtalk:ops", silent: { reason: "和上次相同" } }), /这次没有发送：和上次相同/);
});

test("a run's row has one way in: the run opened as a session in the middle (INV-3264, INV-3302)", () => {
  const page = world("en"), opened: unknown[] = [];
  page.openSession = (agent: string, talk: string, about: { routine: { slug: string }; run: { run: string } }) => opened.push([agent, talk, about.routine.slug, about.run.run]);
  const line = vm.runInContext("(run, routine) => runLine(run, routine)", page) as (run: unknown, routine: unknown) => Node;
  const row = line({ ...RUNS[2], agentId: "sec", conversation: "routine/watch", own: true }, { slug: "watch", boxId: "b1" });
  const buttons = row.all().filter(node => node.tag === "button");
  assert.deepEqual(buttons.map(node => node.textContent), [tr("ui.next.run.open", "en")]);
  buttons[0]!.clicks[0]!();
  assert.deepEqual(opened, [["sec", "routine/watch", "watch", "r1"]]);
  // A run from before timed tasks had a conversation of their own has no page of its own: it is read in its agent's chat.
  const older = line({ ...RUNS[2], agentId: "sec", agentName: "Mia", conversation: "main" }, { slug: "watch", boxId: "b1" });
  assert.ok(!older.all().some(node => node.tag === "button" && node.textContent === tr("ui.next.run.open", "en")));
});

test("a routine's detail reads: what it is, what waits on a person, its last run, the earlier ones, then what is set once (INV-3264)", () => {
  const page = world("en");
  Object.assign(page, {
    autoDetailHead: (box: Node) => box.appendChild(new Node("div", "head", "HEAD")), autoHookBlock: () => new Node("div", "hook", "HOOK"),
    setTimeout: () => 0, clearTimeout: () => {}, render: () => {}, readAgain: () => {},
  });
  const routine = { slug: "watch", boxId: "b1", kind: "schedule" };
  const draw = (waiting: unknown[]) => {
    vm.runInContext("(routine, runs) => { auto.open = autoKey(routine); auto.runs = runs; }", page)(routine, { runs: RUNS, waiting, hold: null });
    return (vm.runInContext("(routine) => autoRuns(routine)", page)(routine) as Node).children.map(node => node.cls === "group" || node.cls === "head" ? node.textContent : node.tag === "details" ? "FOLD" : node.cls.split(" ")[0]);
  };
  assert.deepEqual(draw([]), ["HEAD", tr("ui.next.auto.latest", "en"), "fact", tr("ui.next.auto.earlier", "en"), "fact", "fact", "FOLD"]);
  const waiting = draw([{ run: "r1", ids: ["A1"], receipt: { kind: "send", id: "s1", destination: "dingtalk:ops", action: "send_alert" } }]);
  assert.deepEqual(waiting.slice(0, 3), ["HEAD", "fact", tr("ui.next.auto.latest", "en")], "a receipt waiting to be confirmed stands before the runs, and only when there is one");
  assert.equal(waiting.at(-1), "FOLD");
});

test("a completed summary retires late running history on the page and in the sidebar", async () => {
  const context = world("en");
  const requests: ((data: unknown) => void)[] = [];
  const timers: (() => void)[] = [];
  Object.assign(context, {
    render() {}, screen2: { sideRuns: { key: "watch", rows: [] } },
    getJson: () => new Promise(resolve => requests.push(resolve)),
    setTimeout(fn: () => void) { timers.push(fn); return timers.length; },
  });
  const run = (source: string) => vm.runInContext(source, context);
  run(`next.view = "auto"; var row = { slug: "watch", running: true };
    installAutomations({ schedules: [row] }); auto.open = "watch";
    screen2.sideRuns = { key: "watch", rows: [] };
    followRuns(row); followRuns(row);`);
  assert.equal(requests.length, 1);
  run(`row = { slug: "watch", running: false, lastResult: { run: "r1", result: "failed" } };
    installAutomations({ schedules: [row] }); followRuns(row);`);
  assert.equal(run("screen2.sideRuns"), null);
  requests[1]!({ runs: [{ run: "r1", outcome: "failed" }] });
  await Promise.resolve();
  requests[0]!({ runs: [{ run: "r1", outcome: "running" }] });
  await Promise.resolve();
  assert.equal(run("auto.runs.runs[0].outcome"), "failed");
  run("followRuns(row); followRuns(row)");
  assert.equal(timers.length, 1);
});

test("an ended schedule has one status across list and chat, while a missed window can still be recovered", () => {
  for (const lang of ["zh", "en"] as const) {
    const ctx = world(lang), view = new Node("div");
    const row = { slug: "sample", name: "Check", kind: "once", mode: "auto", ended: { code: "max_runs" },
      onceAt: Date.parse("2031-01-01T04:30:00Z"), described: "server time" };
    Object.assign(ctx, { view, initial: () => "", row });
    const run = (code: string) => vm.runInContext(code, ctx);
    run(ROUTINE_CHAT_JS);
    run("boxes.state.connected = true; settings.routines = [row]; renderAuto(view)");
    const labels = view.all().map(node => node.textContent);
    assert.ok(labels.includes(tr("ui.next.auto.end.chip", lang)));
    for (const key of ["ui.next.auto.on", "ui.next.auto.run", "ui.next.auto.pause"]) assert.ok(!labels.includes(tr(key, lang)));
    const local = run("runWhen(row.onceAt)");
    assert.ok(view.text().includes(local));
    assert.ok(run("routineCardStatus(row, true)").includes(local));
    assert.equal(run("routineRunsByHand(row)"), false);
    row.ended.code = "missed";
    assert.equal(run("routineRunsByHand(row)"), true);
    row.mode = "observe";
    assert.equal(run("routineRunsByHand(row)"), false);
    assert.ok(run("routineCardStatus({...row, ended: null, paused: true}, true)").includes(local));
  }
});
