/**
 * One past work-management operation on the rebuilt page (INV-2352): reached from its row in Ended, or from the result
 * of the press that made it, and from Past operations, which lists confirmed ones too; shows who, when, each item with its action and what came of it; changes nothing; and says
 * the server's refusal as the server said it. Who the route answers is work-governance-routes.test.ts's.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_MANAGE_JS } from "./next-manage-ui.ts";
import { tr } from "../i18n/messages.ts";
import { PAGE_READ_JS } from "./page-read.ts";

class Node {
  children: Node[] = [];
  handlers = new Map<string, () => void>();
  disabled = false;
  placeholder = "";
  value = "";
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  get childNodes() { return this.children; }
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(name: string, run: () => void) { this.handlers.set(name, run); }
  setAttribute() {}
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).join(" "); }
  buttons(words: string): Node[] { return this.all().filter(node => node.tag === "button" && node.textContent === words); }
  press(words: string, nth = 0) { const found = this.buttons(words); assert.ok(found[nth], `a button "${words}"`); found[nth]!.handlers.get("click")!(); }
}

const t = (key: string, args?: Record<string, unknown>) => tr(key, "en", args as Record<string, string>);
const MESSAGE = { key: '["message","m1"]', kind: "message", title: "Install the requested skill", scope: "messageOnly", unknown: ["externalEffects"] };
const ROUTINE = { key: '["routine","r1"]', kind: "routine", title: "Daily report", scope: "routineOnly", unknown: [], taskId: "task-9" };
const OPERATION = {
  schema: "work-governance/v1", id: "op-12345678", digest: "d", by: "feishu:ada", at: "2026-11-28T09:00:00Z",
  selections: [{ row: MESSAGE, action: "stop" }, { row: ROUTINE, action: "disable" }],
  results: [{ key: MESSAGE.key, state: "confirmed" }, { key: ROUTINE.key, state: "unconfirmed", detail: "External stop unconfirmed" }],
};
const HISTORY = {
  rows: [{ key: '["operation","op-12345678"]', kind: "operation", title: "Install the requested skill · Daily report", section: "history",
    state: "unconfirmed", source: "operatorDisposition", actions: [], scope: "retryOnly", unknown: [], target: { id: "op-12345678" } }],
  total: 1, offset: 0, limit: 50, counts: { history: 1 }, unknown: [],
};

function page(answer: (path: string) => Promise<unknown>) {
  const reads: string[] = [], posts: string[] = [], opened: string[] = [];
  let view = new Node("main");
  const context = vm.createContext({
    next: { view: "system" }, settings: { me: { identity: "feishu:ada", name: "Ada" } }, el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, MSG: {},
    agentName: (id: string) => id, openPanel: (id: string) => opened.push(id), refreshSoon: () => {}, failed: (error: Error) => { throw error; },
    setTimeout: () => 0, clearTimeout: () => {}, encodeURIComponent,
    getJson: (path: string) => { reads.push(path); return answer(path); },
    postJson: (path: string) => { posts.push(path); return Promise.resolve({ id: "op-12345678", results: [], selections: [] }); },
    render: () => { view = new Node("main"); vm.runInContext("manageBody(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_MANAGE_JS, context);
  vm.runInContext('manage.section = "history"', context);
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  const draw = async () => { vm.runInContext("render()", context); await settle(); vm.runInContext("render()", context); return view; };
  return { reads, posts, opened, settle, draw, context, get view() { return view; } };
}

test("an operation in Ended opens to who did it, when, and each item's action and outcome; nothing is sent", async () => {
  const at = page(path => Promise.resolve(path.startsWith("/api/work-management/operation?") ? structuredClone(OPERATION) : structuredClone(HISTORY)));
  let view = await at.draw();
  view.press(t("ui.next.manage.op.open")); await at.settle();
  view = at.view;
  assert.ok(at.reads.includes("/api/work-management/operation?id=op-12345678"));
  const detail = view.all().find(node => node.cls === "needbox")!;
  const words = detail.text();
  assert.match(words, /Done by Ada, /);
  assert.match(words, /1 of 2 items are not confirmed\./);
  assert.match(words, new RegExp(`${t("ui.next.manage.act.stop")}.*${t("ui.next.manage.result.confirmed")}`));
  assert.match(words, new RegExp(`Daily report.*${t("ui.next.manage.act.disable")}.*${t("ui.next.manage.result.unconfirmed")}.*External stop unconfirmed`));
  assert.equal(at.posts.length, 0, "the detail is read-only");
  assert.equal(detail.all().filter(node => node.tag === "button").length, 2, "only the item's work and Close");
  detail.press("Daily report");
  assert.deepEqual(at.opened, ["task-9"]);
  detail.press(t("ui.next.manage.op.close"));
  assert.ok(!at.view.all().some(node => node.cls === "needbox"));
});

test("the press that applies offers the operation it made; a refusal is shown as the server said it", async () => {
  const at = page(path => path.startsWith("/api/work-management/operation?") ? Promise.reject(new Error("Operation unavailable.")) : Promise.resolve(structuredClone(HISTORY)));
  await at.draw();
  vm.runInContext('manage.result = { id: "op-12345678", results: [{ key: "k", state: "confirmed" }] }; render()', at.context);
  assert.equal(at.view.buttons(t("ui.next.manage.op.open")).length, 2, "one under the result, one on the row in Ended");
  at.view.press(t("ui.next.manage.op.open")); await at.settle();
  assert.match(at.view.all().find(node => node.cls === "needbox")!.text(), /Operation unavailable\./);
});

test("Past operations lists confirmed ones too, newest first as the server sent them, and each opens its detail", async () => {
  const PAST = { operations: [
    { id: "op-confirmed", by: "feishu:ada", at: "2026-11-28T10:00:00Z", titles: ["Old reply 7"], items: 1, unconfirmed: 0 },
    { id: "op-12345678", by: "feishu:ada", at: "2026-11-28T09:00:00Z", titles: ["Install the requested skill", "Daily report"], items: 2, unconfirmed: 1 },
  ], total: 2, offset: 0, limit: 50 };
  const at = page(path => Promise.resolve(path.startsWith("/api/work-management/operations") ? structuredClone(PAST)
    : path.startsWith("/api/work-management/operation?") ? { ...structuredClone(OPERATION), id: "op-confirmed" } : structuredClone(HISTORY)));
  await at.draw();
  assert.ok(!at.reads.some(path => path.startsWith("/api/work-management/operations")), "nothing is read until the list is opened");
  at.view.press(t("ui.next.manage.op.past")); await at.settle();
  assert.ok(at.reads.includes("/api/work-management/operations?offset=0"));
  const words = at.view.text();
  assert.match(words, /Old reply 7 Ada · .* Every item is confirmed \(1 in all\)\./);
  assert.match(words, /Install the requested skill · Daily report Ada · .* 1 of 2 items are not confirmed\./);
  at.view.press(t("ui.next.manage.op.open")); await at.settle();
  assert.ok(at.reads.includes("/api/work-management/operation?id=op-confirmed"), "the first row, the newest, opens its own detail");
  assert.match(at.view.all().find(node => node.cls === "needbox")!.text(), /Done by Ada, /);
  assert.equal(at.posts.length, 0);
});
