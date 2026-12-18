/** One run opened in the panel (INV-3256): the four parts in order, from the two reads, and what stays said when a read has nothing. */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_AUTO_JS } from "./next-auto-ui.ts";
import { NEXT_RUN_JS } from "./next-run-ui.ts";
import { NEXT_READ_JS } from "./next-read-ui.ts";
import { NEXT_LOGIC_JS } from "./next-logic-ui.ts";
import { tr } from "../i18n/messages.ts";

class Node {
  children: Node[] = []; disabled = false; hidden = false; open = false; className = ""; clicks: (() => void)[] = [];
  classList = { add: () => {} }; dataset: Record<string, string> = {};
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  get childNodes(): Node[] { return this.children; }
  replaceChildren(...children: Node[]) { this.children = children; }
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(event: string, listener: () => void) { if (event === "click") this.clicks.push(listener); }
  setAttribute() {}
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).filter(Boolean).join(" | "); }
}

const RUN = { run: "r1", at: "2026-12-17T10:00:00Z", outcome: "noop", trigger: "window", agentName: "Security operations", said: "No new alerts.", ms: 48_000, tokens: 254_011, own: true };
const ROUTINE = { slug: "watch", boxId: "b1", name: "Alert watch" };
const PROCESS = {
  brief: "[scheduled] This turn was started by a timer.", coverage: "full",
  entries: [
    { kind: "text", role: "assistant", text: "Checking the last four hours.", at: "2026-12-17T10:00:03Z" },
    { kind: "tools", at: "2026-12-17T10:00:05Z", tools: [{ name: "bash", phrase: { en: "Ran a command", zh: "运行命令" }, detail: "python3 alerts.py --since 4h" }, { name: "bash", detail: "curl platform", isError: true }] },
    { kind: "text", role: "assistant", text: "No new alerts.", at: "2026-12-17T10:00:40Z" },
  ],
};

function world(reads: Record<string, unknown>, drive = true, run: Record<string, unknown> = RUN, routine: Record<string, unknown> = ROUTINE) {
  const t = (key: string, args?: Record<string, unknown>) => tr(key, "en", args as Record<string, string>);
  const nodes: Record<string, Node> = {}, asked: string[] = [], posts: string[] = [], shown: unknown[] = [], drafts: string[] = [];
  const byChat = new Map<string, string>();
  let target = "";
  const $ = (id: string) => nodes[id] ??= new Node("div");
  const context = vm.createContext({
    settings: { routines: null, me: { role: "driver" } }, boxes: { state: {} }, next: { view: "auto", agents: {} }, chat: {}, auto: {}, panel: { taskId: "", run: null },
    document: { documentElement: { lang: "en" }, body: { dataset: {} } }, $, MSG: { "ui.next.auto.outcome.noop": true },
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t,
    clock: (iso: string) => iso ? iso.slice(11, 16) : "", clip: (text: string) => text, agoText: () => "1 day ago", forkDoingText: (phrase?: { en: string }) => phrase?.en ?? "",
    canOperateInstallation: () => false, canDriveAgents: () => drive, failed: () => {}, toast: () => {}, closePanel: () => {}, reloadAuto: () => {},
    getJson: (path: string) => { asked.push(path.split("?")[0]!); const base = path.split("?")[0]!, got = reads[base];
      // The run list, where a test gives none, is still being read: a run that is going is followed only where the test says how it ends.
      if (got === undefined && base === "/api/schedules/runs") return new Promise(() => {});
      return got === undefined ? Promise.reject(new Error("none")) : Promise.resolve(got); },
    postJson: (path: string, body: Record<string, unknown>) => { posts.push(path + (body.mode ? ":" + body.mode : "")); return new Promise(() => {}); }, openChat: () => {},
    showConversation: (agentId: string, conversation: string, beside: boolean) => { shown.push([agentId, conversation, beside]); target = JSON.stringify([agentId, conversation]); },
    chatTarget: () => target, chatDraft: (key: string) => byChat.get(key) ?? "",
    setChatDraft: (key: string, text: string) => { drafts.push(text); byChat.set(key, text); }, setTimeout: (run: () => void) => { run(); return 0; },
  });
  vm.runInContext(NEXT_LOGIC_JS + NEXT_AUTO_JS + NEXT_READ_JS + NEXT_RUN_JS, context);
  const open = async () => { vm.runInContext("openRunPanel", context)(routine, run); await new Promise(resolve => setImmediate(resolve)); return $("panel-inner"); };
  return { open, asked, posts, shown, drafts, byChat, $, context, reads };
}

test("a run opens as what it is, its result, what it produced, and how it did it, in that order", async () => {
  const at = world({ "/api/schedules/runs/process": PROCESS, "/api/schedules/results": { results: [{ deliver: "dingtalk:ops", delivered: true, text: "Daily summary: nothing new." }] } });
  const inner = await at.open(), text = inner.text();
  assert.deepEqual(at.asked.sort(), ["/api/schedules/results", "/api/schedules/runs/process"]);
  const order = ["A run of the timed task “Alert watch”", "Result", "No new alerts.", "What it produced", "Daily summary: nothing new.", "How it did it", "What it was told", "Checking the last four hours.", "Ran a command", "python3 alerts.py --since 4h", "Run it again"];
  let from = 0;
  for (const words of order) { const found = text.indexOf(words, from); assert.ok(found >= 0, `${words} after the part before it, in: ${text}`); from = found; }
  assert.equal(inner.all().filter(node => node.tag === "li" && node.cls === "bad").length, 1, "the step that failed is marked");
  assert.equal(at.$("panel-chip").textContent, tr("ui.next.auto.outcome.noop", "en"));
  inner.all().find(node => node.textContent === "Run it again")!.clicks[0]!();
  assert.deepEqual(at.posts, ["/api/schedules/run"]);
});

test("a run with nothing produced, no record, or a record cut short says so; a viewer is offered no action", async () => {
  const none = await world({ "/api/schedules/runs/process": { coverage: "none", entries: [] }, "/api/schedules/results": { results: [] } }, false).open();
  assert.match(none.text(), /sent nothing through the system/);
  assert.match(none.text(), /No record of this run's steps was found/);
  assert.doesNotMatch(none.text(), /Run it again/);
  const partial = await world({ "/api/schedules/runs/process": { ...PROCESS, coverage: "partial" }, "/api/schedules/results": { results: [] } }).open();
  assert.match(partial.text(), /Only part of this run's record could be read/);
  const elsewhere = await world({ "/api/schedules/runs/process": { coverage: "none", entries: [], elsewhere: true }, "/api/schedules/results": { results: [] } }).open();
  assert.match(elsewhere.text(), /happened in a conversation/);
  // A read that fails is said to have failed, never as "there is none", and can be read again.
  const broken = world({});
  const failed = await broken.open();
  assert.equal(failed.text().match(/This could not be read/g)?.length, 2, "what it did and what it produced, each said as it stands");
  assert.doesNotMatch(failed.text(), /sent nothing through the system|No record of this run's steps/);
  broken.reads["/api/schedules/runs/process"] = PROCESS; broken.reads["/api/schedules/results"] = { results: [] };
  for (const node of failed.all().filter(one => one.textContent === "Read it again")) node.clicks[0]!();
  await new Promise(resolve => setImmediate(resolve));
  const again = broken.$("panel-inner").text();
  assert.match(again, /Checking the last four hours/);
  assert.match(again, /sent nothing through the system/, "now it has been read, and there is none");
});

test("a run offers what fits how it ended, each with a line saying what it does", async () => {
  const reads = { "/api/schedules/runs/process": PROCESS, "/api/schedules/results": { results: [] } };
  const buttons = (inner: Node) => inner.all().filter(node => node.tag === "button").map(node => node.textContent);
  const press = (inner: Node, words: string) => inner.all().find(node => node.tag === "button" && node.textContent === words)!.clicks[0]!();
  assert.deepEqual(buttons(await world(reads).open()), ["Run it again"], "a run that went well is only run again");
  // One that went wrong: run again first, ask its agent, or pause the routine.
  const failed = world(reads, true, { ...RUN, outcome: "failed", agentId: "sec" });
  const inner = await failed.open();
  assert.deepEqual(buttons(inner), ["Run it again", "Ask Security operations", "Pause this timed task"]);
  assert.equal(inner.all().filter(node => node.cls === "why" && /^“(Run it again|Ask Security operations|Pause this timed task)”/.test(node.textContent)).length, 3, "each has its line");
  press(inner, "Ask Security operations");
  assert.deepEqual(failed.shown, [["sec", "main", true]], "its conversation is shown beside the run, which stays open");
  assert.match(failed.drafts[0]!, /^About the run of the timed task “Alert watch” at /);
  const key = JSON.stringify(["sec", "main"]);
  assert.equal(failed.byChat.get(key), failed.drafts[0]);
  const edited = failed.drafts[0] + "Why did it fail?";
  failed.byChat.set(key, edited);
  press(inner, "Ask Security operations");
  assert.equal(failed.byChat.get(key), edited, "asking again keeps the unsent question exactly as edited");
  assert.equal(failed.drafts.length, 1, "the second press did not write a new draft");
  assert.equal(failed.$("panel-inner"), inner, "the run panel is still open");
  press(inner, "Pause this timed task");
  assert.deepEqual(failed.posts, ["/api/schedules/pause"]);
  assert.deepEqual(buttons(await world(reads, true, { ...RUN, outcome: "failed", agentId: "sec" }, { ...ROUTINE, paused: true }).open()), ["Run it again", "Ask Security operations"], "a paused routine is not offered pausing");
  // A window it only recorded: the way out of recording is here.
  const observed = world(reads, true, { ...RUN, outcome: "observed" });
  press(await observed.open(), "Run normally again");
  assert.deepEqual(observed.posts, ["/api/schedules/mode:auto"]);
  assert.deepEqual(buttons(await world(reads, true, { ...RUN, outcome: "running" }).open()), [], "nothing while it runs");
});

test("while a read is out the panel says it is reading, and a late answer for a run no longer open is dropped", async () => {
  const lands: ((value: unknown) => void)[] = [];
  const at = world({ "/api/schedules/runs/process": PROCESS });
  at.context.getJson = (path: string) => path.includes("/results") ? new Promise(resolve => { lands.push(resolve); }) : Promise.resolve(PROCESS);
  const inner = await at.open();
  assert.doesNotMatch(inner.text(), /sent nothing through the system/, "not said while the read is out");
  assert.ok(inner.text().includes(tr("ui.next.auto.reading", "en")));
  // Another run is opened before the first one's result arrives: the late answer is the first run's, and is not shown.
  vm.runInContext("openRunPanel", at.context)(ROUTINE, { ...RUN, run: "r2", said: "Second run." });
  lands[0]!({ results: [{ deliver: "dingtalk:ops", delivered: true, text: "The first run's delivery." }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(at.$("panel-inner").text(), /The first run's delivery/);
  assert.ok(at.$("panel-inner").text().includes(tr("ui.next.auto.reading", "en")), "the second run's own read is still out");
});

test("a run opened while it was going is followed to its end and then read again", async () => {
  const ticks: (() => void)[] = [];
  const at = world({ "/api/schedules/runs/process": { coverage: "none", entries: [] }, "/api/schedules/results": { results: [] },
    "/api/schedules/runs": { runs: [{ ...RUN, outcome: "failed", agentId: "sec", said: "The platform refused." }] } }, true, { ...RUN, outcome: "running" });
  at.context.setTimeout = (run: () => void) => { ticks.push(run); return 0; };
  const inner = await at.open();
  assert.equal(inner.all().filter(node => node.tag === "button").length, 0, "nothing is offered while it runs");
  at.reads["/api/schedules/runs/process"] = PROCESS;
  ticks.shift()!(); await new Promise(resolve => setImmediate(resolve));
  const after = at.$("panel-inner");
  assert.match(after.text(), /The platform refused/);
  assert.match(after.text(), /Checking the last four hours/, "what it did is read again once it has ended");
  assert.deepEqual(after.all().filter(node => node.tag === "button").map(node => node.textContent), ["Run it again", "Ask Security operations", "Pause this timed task"]);
  assert.equal(ticks.length, 0, "and it is not followed any further");
});

test("a refresh that fails over an empty earlier answer is a failure, not an empty answer", async () => {
  const ticks: (() => void)[] = [];
  // Opened while going: nothing delivered yet, no steps yet. Then it ends, and both reads of the ended run fail.
  const at = world({ "/api/schedules/runs/process": { coverage: "none", entries: [] }, "/api/schedules/results": { results: [] },
    "/api/schedules/runs": { runs: [{ ...RUN, outcome: "done", said: "One alert sent." }] } }, true, { ...RUN, outcome: "running" });
  at.context.setTimeout = (run: () => void) => { ticks.push(run); return 0; };
  await at.open();
  delete (at.reads as Record<string, unknown>)["/api/schedules/runs/process"]; delete (at.reads as Record<string, unknown>)["/api/schedules/results"];
  ticks.shift()!(); await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  const text = at.$("panel-inner").text();
  assert.equal(text.match(/This could not be read/g)?.length, 2, text);
  assert.doesNotMatch(text, /sent nothing through the system|No record of this run's steps/, "the earlier empty answers are not the ended run's");
  assert.equal(at.$("panel-inner").all().filter(node => node.textContent === "Read it again").length, 2);
});

test("a run that has left the routine's recent runs is said to be out of reach and is not asked for again", async () => {
  const ticks: (() => void)[] = [];
  const at = world({ "/api/schedules/runs/process": PROCESS, "/api/schedules/results": { results: [] }, "/api/schedules/runs": { runs: [{ ...RUN, run: "another" }] } }, true, { ...RUN, outcome: "running" });
  at.context.setTimeout = (run: () => void) => { ticks.push(run); return 0; };
  await at.open();
  ticks.shift()!(); await new Promise(resolve => setImmediate(resolve));
  assert.match(at.$("panel-inner").text(), /no longer among the timed task's recent runs/);
  assert.equal(ticks.length, 0);
  assert.ok(at.asked.some(path => path === "/api/schedules/runs"));
});
