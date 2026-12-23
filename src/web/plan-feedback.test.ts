import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { NEXT_RESULT_JS } from "./next-result-ui.ts";
import { NEXT_PANEL_JS } from "./next-panel-ui.ts";

class Element {
  dataset = {};
  value = "";
  disabled = false;
  nodes: Element[] = [];
  events: Record<string, () => unknown> = {};
  constructor(public tag: string, public text?: string) {}
  addEventListener(name: string, handler: () => unknown) { this.events[name] = handler; }
  appendChild(child: Element) { this.nodes.push(child); }
  querySelector(tag: string) { return this.nodes.find(n => n.tag === tag); }
  remove() {}
  focus() {}
}

test("plan editing never submits the label, cancellation and stale edits stay local, and decisions are read-only", async () => {
  const forms = {}, sent: unknown[] = [], todos = [{ text: "Draft" }];
  const ctx = vm.createContext({
    chat: { agentId: "a", conversation: "main", plan: { todos }, entries: [{ kind: "tools", tools: [{ name: "SetTodos" }] }] },
    next: { view: "chat" }, store: { ui: { forms } }, chatTarget: () => "a/main", watchOnly: () => false,
    el: (tag: string, _: string, text: string) => new Element(tag, text), t: (key: string, args?: { text: string }) => args?.text ?? key,
    render() {}, noteSent() {}, loadThread() {}, agoText: String, composerCanSend: () => true, newMessageId: () => "m",
    modelReadiness: { picks: new Map() }, postJson: (_: string, body: unknown) => sent.push(body),
  });
  vm.runInContext(NEXT_RESULT_JS + "\n" + NEXT_PANEL_JS, ctx);
  const open = () => {
    const card = new Element("details");
    ctx.planFeedback(card, todos);
    card.nodes[0]!.events.click!();
    return card.nodes.slice(-3) as [Element, Element, Element];
  };
  const [field, send, cancel] = open();
  assert.equal(send.disabled, true);
  field.value = "only draft"; field.events.input!(); cancel.events.click!();
  assert.deepEqual(forms, {});
  const [text, submit] = open();
  text.value = "revise"; text.events.input!();
  todos.push({ text: "Check" });
  await submit.events.click!();
  assert.equal(sent.length, 0);
  const redraw = new Element("details");
  ctx.planFeedback(redraw, todos);
  const input = redraw.querySelector("textarea")!;
  assert.equal(input.value, "revise");
  input.value = "review first"; input.events.input!();
  await redraw.querySelector("button")!.events.click!();
  assert.equal(sent.length, 1);
  assert.equal((sent[0] as {text:string}).text, "review first");
  const record: Element = ctx.decisionRecord({ wait: { for: "blocked", note: "Choose", options: ["A", "B"], answer: { text: "B" } } });
  assert.equal(record.querySelector("button"), undefined);
  assert.deepEqual(record.nodes.filter(n => n.tag === "p").map(n => n.text), ["Choose", "A / B", "B"]);
});
