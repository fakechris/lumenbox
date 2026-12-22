/**
 * A request for help says what is needed and where to answer (INV-3249).
 *
 * The run may say what it needs; that is read inside the installation and never leaves it. What leaves is fixed host words
 * with the routine's name, the time and this installation's own address. The inbox row shows the request and offers each
 * way out as a button that says what it does.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { ASKED_MAX, parseRoutineOutcomeInput } from "../host/routine-outcome.ts";
import { ExceptionLedger, noteRoutineHelp } from "../host/exceptions.ts";
import { helpReminder } from "./routine-help.ts";
import { NEXT_DUTY_JS } from "./next-duty-ui.ts";
import { tr } from "../i18n/messages.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { join } from "node:path";

useTempDirCleanup();

test("a run that needs a person may say what it needs; it is cut to size, and never taken for a credential request", () => {
  const asked = parseRoutineOutcomeInput({ outcome: "blocked", needsHuman: "input", question: "  Which group should the 09:10 summary go to?\n The file names two.  " });
  assert.ok(asked.ok);
  assert.equal(asked.declaration.asked, "Which group should the 09:10 summary go to? The file names two.");
  const long = parseRoutineOutcomeInput({ outcome: "blocked", needsHuman: "risk", question: "x".repeat(ASKED_MAX + 50) });
  assert.ok(long.ok && long.declaration.asked?.length === ASKED_MAX);
  const silent = parseRoutineOutcomeInput({ outcome: "blocked", needsHuman: "input" });
  assert.ok(!silent.ok && silent.error.includes("question"));
  const secret = parseRoutineOutcomeInput({ outcome: "blocked", needsHuman: "credential", question: "send me the token" });
  assert.ok(secret.ok && secret.declaration.asked === undefined, "a credential is never asked for in words");
});

test("what the run asked is kept on the request, inside the installation", () => {
  const ledger = new ExceptionLedger(join(tempDir("help-ask-"), "exceptions.jsonl"));
  noteRoutineHelp(ledger, "daily-posture", "sec", "input", "person:chris", ["a1"], { runId: "r1" }, "Which group?");
  const entry = ledger.list().find(row => row.help !== undefined)!;
  assert.equal(entry.help!.asked, "Which group?");
  assert.doesNotMatch(entry.reason, /Which group/, "the reason, which notices quote, holds only the host's words");
});

test("the reminder that leaves the installation names the routine, the time and this installation's address, and nothing else", () => {
  const zh = helpReminder({ kind: "input", locale: "zh", routine: "daily-summary@box_1369", at: "2026-12-17T01:03:10Z", base: "https://box.example.com/" });
  assert.equal(zh, "定时任务「daily-summary」需要你（2026-12-17 01:03 UTC）。任务缺少只有你能提供的信息。请查看任务记录并补充。在这里处理：https://box.example.com/?view=inbox");
  const en = helpReminder({ kind: "credential", locale: "en", routine: "watch" });
  assert.match(en, /^The routine "watch" needs you\. Missing credentials\./);
  assert.match(en, /Open Needs you in LumenBox to handle it\.$/, "no address configured: no link, and it still says where to look");
  assert.doesNotMatch(helpReminder({ kind: "input", locale: "en", routine: "watch", base: "javascript:alert(1)" }), /javascript/, "only an http address is a link");
});

class Node {
  children: Node[] = [];
  dataset: Record<string, string> = {};
  clicks: (() => void)[] = [];
  title = ""; disabled = false; className = "";
  constructor(readonly tag: string, public cls = "", public textContent = "") { this.className = cls; }
  appendChild(child: Node) { this.children.push(child); }
  replaceChildren(...children: Node[]) { this.children = children; }
  addEventListener(name: string, run: () => void) { if (name === "click") this.clicks.push(run); }
  setAttribute() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).filter(Boolean).join(" | "); }
}

function row(duty: Record<string, unknown>, lang: "zh" | "en" = "zh") {
  const t = (key: string, args?: Record<string, unknown>) => tr(key, lang, args as Record<string, string>);
  const item = { ref: "e1", duty: { kind: "input", version: 0, process: "daily", ...duty } };
  const forms: Record<string, unknown> = { "duty:e1:0": { action: "", collapsed: false, choices: [], canRepair: false } };
  const context = vm.createContext({ el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, store: { ui: { forms } },
    document: { documentElement: { lang } }, next: {}, getJson: () => Promise.resolve({}), postJson: () => Promise.resolve({}), failed: () => {}, toast: () => {}, settle: () => {}, render: () => {} });
  vm.runInContext(NEXT_DUTY_JS, context);
  const node = new Node("div", "row"), open = new Node("button"), body = new Node("span"), acts = new Node("span"), under = new Node("div");
  Object.assign(context, { item, node, open, body, acts, under });
  vm.runInContext("dutyControls(item, node, open, body, acts, under)", context);
  return { body, under, forms };
}

test("the inbox row shows what was asked, a short alert id, and each way out as a button that says what it does", () => {
  const at = row({ asked: "09:10 的小结发到哪个群？", alertId: "e134868a-a51a-4c1e-889e-7ebbdd132480", at: "2026-12-17T00:48:00Z" });
  assert.match(at.body.text(), /09:10 的小结发到哪个群？/);
  const meta = at.body.children.find(node => node.cls === "duty-meta")!;
  assert.match(meta.textContent, /e134868a…$/);
  assert.equal(meta.title, "e134868a-a51a-4c1e-889e-7ebbdd132480");
  const ways = at.under.all().filter(node => node.cls === "duty-way");
  assert.deepEqual(ways.map(way => way.children[0]!.dataset.dutyWay), ["answer", "ask", "decline", "dismiss"]);
  for (const way of ways) assert.ok(way.children[1]!.textContent.length > 8, "each button says what pressing it does");
  assert.match(ways[1]!.text(), /发送追问 \| 向它问清楚。任务不会继续/);
  assert.match(ways[3]!.text(), /关闭这条求助。这次任务不再处理/);
  assert.equal(at.under.all().filter(node => node.tag === "select").length, 0, "no menu named Other actions");
});

test("a run that did not say what it needs is shown as that, in both languages", () => {
  assert.match(row({}).body.text(), /它没有说明缺什么/);
  assert.match(row({}, "en").body.text(), /It did not say what it needs/);
  assert.doesNotMatch(row({ kind: "credential" }).body.text(), /没有说明缺什么/, "a missing credential needs no question");
});

test("long requests preserve the full evidence behind the decision and name the routine", () => {
  const asked = "Choose a destination. " + "Supporting evidence. ".repeat(15);
  const { body, under } = row({ asked });
  const preview = body.children.find(child => child.cls === "duty-asked")!.text();
  assert.match(preview, /^Choose a destination/);
  assert.ok(preview.length < asked.length);
  assert.ok(under.text().includes(asked));
  assert.match(row({ kind: "credential" }).body.text(), /daily/);
});

test("risk requests need a question before notifying an owner", () => {
  for (const question of [undefined, "   "]) {
    const result = parseRoutineOutcomeInput({ outcome: "blocked", needsHuman: "risk", question });
    assert.ok(!result.ok && result.error.includes("question"));
  }
});
