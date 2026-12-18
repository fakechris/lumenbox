/**
 * One row for a run wherever runs are listed (INV-3240): a routine's own history and a notice's "check runs" draw the same
 * row, in the page's words. The notice used to show "date · agent · noop" and nothing of what the run did.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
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
  Object.assign(context, { under, inspect, item: { resolution: { subject: "mdr-group-listener" }, routine: { slug: "mdr-group-listener", boxId: "ops", run: "r2" } } });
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
  assert.equal(direct(RUNS[0], { slug: "mdr-group-listener", boxId: "ops", pastOnly: true }).text(), quiet);
});

test("a notice without a box uses the box resolved by run history to read its result", async () => {
  const context = world("en");
  const under = new Node("div"), inspect = new Node("button");
  const run = RUNS[2]!;
  const paths: string[] = [];
  Object.assign(context, { under, inspect, item: { resolution: { subject: "mdr" } }, getJson: (path: string) => {
    paths.push(path);
    return Promise.resolve(path.includes("/runs?") ? { runs: [run], boxId: "ops" } : { results: [] });
  } });
  vm.runInContext("showNoticeRuns(item, inspect, under)", context);
  await new Promise(resolve => setImmediate(resolve));
  const show = under.all().find(node => node.tag === "button" && node.clicks.length > 0);
  assert.ok(show);
  show.clicks[0]!();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(paths, [
    "/api/schedules/runs?slug=mdr&boxId=&limit=10",
    "/api/schedules/results?slug=mdr&boxId=ops&run=" + run.run + "&limit=1",
  ]);
});

test("in English the same rows read in English", async () => {
  const context = world("en");
  const line = (vm.runInContext("runLine", context) as (run: unknown, routine: unknown) => Node)(RUNS[1], { slug: "x", pastOnly: true });
  assert.match(line.text(), /on schedule/);
  assert.match(line.text(), /Ended without saying what happened/);
});

test("a run says what it sent: a receipt, the result text on a press, or plainly that the system has no receipt (INV-3244)", async () => {
  const context = world("zh");
  const results = [
    { at: "2026-12-16T12:00:04Z", deliver: "dingtalk:ops", delivered: true, text: "两条高危告警已通知。" },
    { at: "2026-12-16T09:00:00Z", deliver: "dingtalk:ops", delivered: false, deliveryError: "群不存在", text: "旧的一次" },
  ];
  Object.assign(context, { getJson: (path: string) => {
    assert.match(path, /^\/api\/schedules\/results\?slug=mdr&boxId=ops&run=(r9|r10)&limit=1$/);
    return Promise.resolve({ results: path.includes("run=r9") ? [results[0]] : [] });
  } });
  const runLine = vm.runInContext("runLine", context) as (run: unknown, routine: unknown) => Node;
  // Sent through the host: the receipt is on the row without naming an alert, and no note about a missing receipt.
  const hosted = runLine({ ...RUNS[2], alertIds: undefined }, { slug: "mdr", pastOnly: true });
  assert.match(hosted.text(), /dingtalk:ops · send_alert · s1 · delivered/);
  assert.doesNotMatch(hosted.text(), /没有这次运行的发送回执/);
  // Done with no receipt: said plainly, and never as delivered.
  const scope = { slug: "mdr", boxId: "ops", pastOnly: true };
  const byCommand = runLine({ run: "r9", at: "2026-12-16T12:00:00Z", outcome: "done", said: "已用命令行发到群里。", ms: 5000 }, scope);
  assert.match(byCommand.text(), /已用命令行发到群里。/);
  assert.match(byCommand.text(), /系统没有这次运行的发送回执。用命令行工具从沙盒里发出的内容不在这里记录/);
  assert.doesNotMatch(byCommand.text(), /已送达/);
  // A quiet run has nothing to say about sending.
  assert.doesNotMatch(runLine(RUNS[0], { slug: "mdr", pastOnly: true }).text(), /发送回执/);
  // The result and how its delivery stands, read on a press: only the record for that run.
  const press = async (row: Node) => {
    const button = row.children.find(node => node.tag === "button" && node.textContent === "看这次的结果和发送情况");
    assert.ok(button);
    button.clicks[0]!();
    await new Promise(resolve => setImmediate(resolve));
  };
  const words = vm.runInContext("runDeliveryWords", context) as (result: unknown) => string;
  assert.equal(words(results[0]), "已送达 dingtalk:ops");
  assert.equal(words(results[1]), "发到 dingtalk:ops 失败：群不存在");
  assert.match(words({ text: "x" }), /没有设置发送目的地/);
  assert.match(words({ deliver: "dingtalk:ops", silent: { reason: "和上次相同" } }), /这次没有发送：和上次相同/);
  await press(byCommand);
  assert.match(byCommand.text(), /已送达 dingtalk:ops.*两条高危告警已通知。/);
  for (const run of ["r10", undefined]) {
    const missing = runLine({ run, at: "2026-12-16T12:00:00Z", outcome: "done", ms: 5000 }, scope);
    await press(missing);
    assert.match(missing.text(), /没有这次运行的结果记录。/);
    assert.doesNotMatch(missing.text(), /已送达|两条高危告警/, "no result of another run is shown as this one's");
  }
});

test("a run's result a person opened is still open when the page draws the row again (INV-3259)", async () => {
  const page = world("en");
  page.getJson = () => Promise.resolve({ results: [{ text: "Two alerts sent to the ops group." }] });
  page.runDeliveryWords = () => "Sent";
  const routine = { slug: "watch", boxId: "b1" };
  const draw = () => vm.runInContext("(run, routine) => runLine(run, routine)", page)(RUNS[2], routine) as Node;
  const first = draw(), show = first.all().find(node => node.tag === "button" && node.clicks.length > 0 && node.textContent === tr("ui.next.auto.sent.show", "en"))!;
  assert.doesNotMatch(first.text(), /Two alerts sent to the ops group/);
  show.clicks[0]!(); await new Promise(resolve => setImmediate(resolve));
  assert.match(first.text(), /Two alerts sent to the ops group/);
  // The page's own poll replaces the row: nothing is read again, and the result is there.
  page.getJson = () => { throw new Error("read again"); };
  assert.match(draw().text(), /Two alerts sent to the ops group/);
  assert.doesNotMatch(vm.runInContext("(run, routine) => runLine(run, routine)", page)(RUNS[0], routine).text(), /Two alerts sent/, "another run stays closed");
});
