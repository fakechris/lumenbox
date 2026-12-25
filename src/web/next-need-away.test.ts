/**
 * A request for words, read away from its conversation, can be answered or ended (INV-3249). In the inbox it had one
 * button, "Remind me later": a question six days old could be neither answered there nor closed.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_NEED_JS } from "./next-need-ui.ts";
import { tr } from "../i18n/messages.ts";

class Node {
  children: Node[] = [];
  dataset: Record<string, string> = {};
  clicks: (() => void)[] = [];
  title = ""; disabled = false;
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  get childNodes() { return this.children; }
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(name: string, run: () => void) { if (name === "click") this.clicks.push(run); }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
}

function draw(row: Record<string, unknown>, family: string, reply: boolean) {
  const did: string[] = [];
  const t = (key: string, args?: Record<string, unknown>) => tr(key, "zh", args as Record<string, string>);
  const context = vm.createContext({
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, need: { refusing: "" }, panel: {}, Date, store: { ui: { forms: {} } },
    nextNeedOf: () => family, agentName: () => "助手", nextLaterTimes: () => [], failed: () => {}, toast: (text: string) => did.push("toast:" + text),
    showConversation: (agent: string, talk: string) => did.push("talk:" + agent + "/" + talk), closePanel: () => did.push("close"),
    postJson: (path: string, body: unknown) => { did.push(path + " " + JSON.stringify(body)); return Promise.resolve({}); },
    readAgain: () => did.push("read"), replyBelow: () => new Node("button", "act-primary", "reply below"), replyOn: () => {}, sayNeed: () => Promise.resolve(),
  });
  vm.runInContext(NEXT_NEED_JS, context);
  const box = new Node("div");
  Object.assign(context, { box, row, reply });
  vm.runInContext("needActs(box, row, reply)", context);
  return { box, did, ways: box.all().filter(node => node.dataset.needWay).map(node => node.dataset.needWay) };
}

test("a question read in the inbox can be answered in its conversation or ended, and says how long it has waited", async () => {
  const old = new Date(Date.now() - 6 * 86400000).toISOString();
  const at = draw({ id: "t38", assigneeId: "helper", conversation: "dingtalk-1", updatedAt: old, history: [{}] }, "tell", false);
  assert.deepEqual(at.ways, ["answer", "drop"]);
  const texts = at.box.all().map(node => node.textContent);
  assert.ok(texts.includes("去对话里回答") && texts.includes("不需要了") && texts.includes("稍后提醒"), "later is still there, no longer alone");
  assert.ok(texts.some(text => /已经等了 ?6 ?天/.test(text)));
  const [go, drop] = at.box.all().filter(node => node.dataset.needWay);
  go!.clicks[0]!();
  assert.deepEqual(at.did, ["close", "talk:helper/dingtalk-1"]);
  drop!.clicks[0]!();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(at.did[2], '/api/tasks/update {"id":"t38","status":"done"}');
  assert.match(drop!.title, /助手不再做它，也不再等你/);
});

test("in its own conversation, and for a request with its own buttons, nothing is added", () => {
  assert.deepEqual(draw({ id: "t1", assigneeId: "a", updatedAt: new Date().toISOString(), history: [{}] }, "tell", true).ways, [], "the conversation has the box to reply in");
  assert.deepEqual(draw({ id: "t2", assigneeId: "a", updatedAt: new Date().toISOString(), history: [{}] }, "act", false).ways, [], "Done is its answer");
  const fresh = draw({ id: "t3", assigneeId: "a", updatedAt: new Date().toISOString(), history: [{}] }, "tell", false);
  assert.ok(!fresh.box.all().some(node => /已经等了/.test(node.textContent)), "a fresh question says nothing of waiting");
});
