/** The routines page lists one agent's routines at a time when asked (INV-3243). */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_AUTO_JS } from "./next-auto-ui.ts";
import { tr } from "../i18n/messages.ts";

class Node {
  children: Node[] = [];
  handlers = new Map<string, () => void>();
  value = ""; disabled = false; title = ""; style = {}; className = ""; dataset: Record<string, string> = {};
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  replaceChildren(...children: Node[]) { this.children = children; }
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(name: string, run: () => void) { this.handlers.set(name, run); }
  setAttribute() {}
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  titles(): string[] { return this.all().filter(node => node.cls === "title").map(node => node.textContent); }
}

function page(schedules: unknown[]) {
  const t = (key: string, args?: Record<string, unknown>) => tr(key, "en", args as Record<string, string>);
  let view = new Node("main");
  const context = vm.createContext({
    settings: { routines: schedules, me: { role: "driver" } }, boxes: { state: { connected: true } }, next: { view: "auto", agents: {}, mine: [] }, chat: {},
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, MSG: {}, initial: () => "A",
    canOperateInstallation: () => false, canDriveAgents: () => true, toast: () => {}, failed: (error: Error) => { throw error; }, setTimeout: () => 0, clearTimeout: () => {},
    getJson: () => Promise.resolve({ runs: [] }), postJson: () => Promise.resolve({}),
    render: () => { view = new Node("main"); vm.runInContext("renderAuto(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(NEXT_AUTO_JS, context);
  vm.runInContext("render()", context);
  return { view: () => view, pick: (name: string) => { const who = view.all().find(node => node.cls === "auto-owner")!; who.value = name; who.handlers.get("change")!(); } };
}

const row = (slug: string, agent?: string) => ({ slug, name: slug, kind: "schedule", paused: false, mode: "auto", modeDefaulted: false, observed: [], ...(agent ? { agent } : {}) });

test("with routines of several agents the page can show one agent's; with one agent's it offers no filter", () => {
  const at = page([row("alerts", "Security operations"), row("posture", "Security operations"), row("brief", "Assistant"), row("anyone")]);
  assert.deepEqual(at.view().titles(), ["alerts", "posture", "brief", "anyone"]);
  const who = at.view().all().find(node => node.cls === "auto-owner")!;
  assert.deepEqual(who.children.map(option => option.textContent), ["All agents", "Security operations", "Assistant"]);
  at.pick("Assistant");
  assert.deepEqual(at.view().titles(), ["brief"]);
  at.pick("");
  assert.equal(at.view().titles().length, 4);
  assert.equal(page([row("a", "Ada"), row("b", "Ada")]).view().all().some(node => node.cls === "auto-owner"), false);
});
