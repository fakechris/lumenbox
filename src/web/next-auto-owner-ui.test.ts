/** The routines page lists one agent's routines at a time when asked (INV-3243). */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_AUTO_JS } from "./next-auto-ui.ts";
import { NEXT_SET_SKILLS_JS } from "./next-set-skills-ui.ts";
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

function page(schedules: unknown[], unread: unknown[] = [], lang: "en" | "zh" = "en") {
  const t = (key: string, args?: Record<string, unknown>) => tr(key, lang, args as Record<string, string>);
  let view = new Node("main");
  const context = vm.createContext({
    settings: { routines: schedules, me: { role: "driver" } }, boxes: { state: { connected: true }, list: [{ id: "box1" }] }, next: { view: "auto", agents: {}, mine: [] }, chat: {},
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, MSG: {}, initial: () => "A",
    canOperateInstallation: () => false, canDriveAgents: () => true, toast: () => {}, failed: (error: Error) => { throw error; }, setTimeout: () => 0, clearTimeout: () => {},
    getJson: () => Promise.resolve({ runs: [] }), postJson: () => Promise.resolve({}),
    render: () => { view = new Node("main"); vm.runInContext("renderAuto(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(NEXT_AUTO_JS, context);
  vm.runInContext(NEXT_SET_SKILLS_JS, context);
  vm.runInContext("auto.unread = given; render()", Object.assign(context, { given: unread }));
  const skills = () => {
    const pane = new Node("main");
    vm.runInContext("skillsUi.data = { skills: [], unread: auto.unread }; renderOrgSharedCatalogSection = function () {}; renderSkillsPane(pane)", Object.assign(context, { pane }));
    return pane.all().map(node => node.textContent).filter(Boolean);
  };
  return { context, skills, view: () => view, pick: (name: string) => { const who = view.all().find(node => node.cls === "auto-owner")!; who.value = name; who.handlers.get("change")!(); } };
}

const row = (slug: string, agent?: string) => ({ slug, name: slug, kind: "schedule", paused: false, mode: "auto", modeDefaulted: false, observed: [], ...(agent ? { agent } : {}) });

test("with routines of several agents the page can show one agent's; with one agent's it offers no filter", () => {
  const bound = page([{ ...row("stock", "obsolete"), runnerId: "a", process: { role: "Owner" } }, { ...row("digest", "obsolete"), runnerId: "b" }]);
  bound.context.next.agents = { a: { name: "Ada" }, b: { name: "Bo" } };
  bound.context.render();
  const picker = bound.view().all().find(node => node.cls === "auto-owner")!;
  assert.deepEqual(picker.children.map(option => option.textContent), ["All agents", "Ada", "Bo"]);
  assert.ok(bound.view().all().some(node => node.textContent === "Owner · Ada"));
  bound.pick("b");
  assert.deepEqual(bound.view().titles(), ["digest"]);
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

test("both pages say which files could not be read and why, not that there is nothing (INV-3579)", () => {
  const rows = [{ slug: "digest", path: "/w/digest/SKILL.md", why: "refused", routine: true }, { slug: "draft", path: "/w/draft/SKILL.md", why: "invalid", detail: "no description" }];
  for (const lang of ["en", "zh"] as const) {
    const words = (key: string, args?: Record<string, string>) => tr(key, lang, args);
    const texts = (at: ReturnType<typeof page>) => at.view().all().map(node => node.textContent);
    const at = page([], rows, lang), shown = texts(at), refused = words("ui.next.unread.refused", { name: "digest", path: "/w/digest/SKILL.md" });
    assert.ok(shown.includes(words("ui.next.unread.routine", { line: refused })) && shown.includes(words("ui.next.unread.fixRefused")));
    assert.ok(!shown.includes(words("ui.next.auto.empty")));
    const skills = at.skills();
    assert.ok(skills.includes(words("ui.next.unread.invalid", { name: "draft", detail: "no description" })) && skills.includes(words("ui.next.unread.fixInvalid")));
    assert.ok(!skills.includes(words("ui.next.skills.empty")));
    assert.ok(texts(page([], [{ path: "/w", why: "refused" }], lang)).includes(words("ui.next.unread.folder", { path: "/w" })));
    const calm = page([], [], lang);
    assert.ok(texts(calm).includes(words("ui.next.auto.empty")) && calm.skills().includes(words("ui.next.skills.empty")), "nothing there is still nothing there");
  }
});
