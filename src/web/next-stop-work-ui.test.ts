/**
 * What "Stop this work" says before it stops (INV-2741, docs/121 §6), drawn from a preview as the server sends it, over a
 * fake DOM: what it cuts off in words, what does not stop or come back, which routines run again, that it cannot be
 * resumed — and, when nothing is running or waiting, no confirmation at all. Who may stop is work-stop-scenario.test.ts's.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { PAGE_READ_JS } from "./page-read.ts";
import { NEXT_PANEL_JS } from "./next-panel-ui.ts";
import { NEXT_STOP_WORK_JS } from "./next-stop-work-ui.ts";
import { NEXT_SPLIT_MENU_JS } from "./next-split-menu-ui.ts";
import { tr } from "../i18n/messages.ts";
import { UI_NEXT_STOP_WORK } from "../i18n/ui-next-stop-work.ts";

class Node {
  children: Node[] = [];
  handlers = new Map<string, (event?: unknown) => void>();
  disabled = false;
  hidden = false;
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  replaceChildren(...kids: Node[]) { this.children = kids; }
  addEventListener(name: string, run: (event?: unknown) => void) { this.handlers.set(name, run); }
  setAttribute() {}
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).filter(Boolean).join("\n"); }
  button(text: string): Node { const found = this.all().find(node => node.tag === "button" && node.textContent === text); assert.ok(found, `a "${text}" button`); return found!; }
}

const t = (key: string, vars?: Record<string, string | number>) => tr(key, "en", vars);
const tCount = (key: string, n: number) => (n === 1 && UI_NEXT_STOP_WORK[`${key}One`] !== undefined ? t(`${key}One`) : t(key, { n }));

function panel(preview: Record<string, unknown>) {
  const posts: { path: string; body: unknown }[] = [], toasts: string[] = [], dropped: unknown[] = [];
  const context = vm.createContext({
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, tCount, agentName: (id: string) => id,
    settings: { me: { role: "driver", identity: "ding:dee" } }, canOperateInstallation: () => false, canDriveAgents: () => true,
    getJson: () => Promise.resolve(preview), postJson: (path: string, body: unknown) => { posts.push({ path, body: JSON.parse(JSON.stringify(body)) }); return Promise.resolve({}); },
    toast: (text: string) => toasts.push(text), failed: (error: Error) => { throw error; }, loadPanel: () => {}, refreshSoon: () => {}, readAgain: () => {}, store: { ui: { forms: {} } }, document: { querySelectorAll: () => [] }, // the forms a person has open (page-store.ts) renderPanel: () => {},
    updateTask: (_id: string, change: unknown, said: string) => { dropped.push(change); toasts.push(said); },
  });
  vm.runInContext(`${PAGE_READ_JS}\n${NEXT_SPLIT_MENU_JS}\n${NEXT_STOP_WORK_JS}`, context);
  const task = { id: "t1", title: "Quarterly report", requester: "ding:dee", assigneeId: "ada" };
  const acts = new Node("div", "acts");
  const menu = vm.runInContext("stopWorkMenu", context)(task, acts) as Node;
  acts.appendChild(menu);
  const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
  const press = async () => {
    menu.children[0]!.handlers.get("click")!({ stopPropagation() {} });
    menu.button(t("ui.next.stopWork.item")).handlers.get("click")!();
    await settle();
  };
  return { posts, toasts, dropped, acts, press, settle, mayStop: (row: unknown) => vm.runInContext("mayStopWork", context)(row) as boolean };
}

const ada = [{ id: "ada", name: "Ada" }];
const own = { kind: "task", id: "t1", agentId: "ada" };

test("a work with a background run and an approval waiting says both, what does not come back and that it cannot be resumed, and stops only when confirmed", async () => {
  const at = panel({ token: "tok-1", participants: ada, resources: [own, { kind: "fork", id: "pw-1", agentId: "ada" }, { kind: "approval", id: "ap-1", agentId: "ada" }] });
  await at.press();
  const said = at.acts.text();
  for (const line of ["Stop “Quarterly report”?", "This ends:", "1 background run", "1 approval waiting for you", "Approvals waiting for you are refused.",
    "Messages and files already sent are not recalled.", "Anything already done outside the sandbox is not undone.", "Other work and other routines are not touched.",
    "It cannot be resumed: to pick it up again, ask again."]) assert.ok(said.includes(line), `says "${line}":\n${said}`);
  assert.ok(!said.includes("linked task") && !said.includes("Linked tasks"), "the work's own card is not something it cuts off");
  assert.ok(!said.includes("will run there again"), "nothing is said of routines when it holds no conversation");
  assert.deepEqual(at.posts, [], "the list is the confirmation: nothing is stopped yet");
  at.acts.button(t("ui.next.stopWork.confirm")).handlers.get("click")!();
  await at.settle();
  assert.deepEqual(at.posts, [{ path: "/api/work-control/cancel", body: { taskId: "t1", token: "tok-1" } }]);
  assert.deepEqual(at.toasts, ["Stopped “Quarterly report”: ended 1 background run, 1 approval waiting for you. Check what had already happened outside."]);
});

test("a work with nothing running and nothing waiting stops at once and says what ended", async () => {
  const at = panel({ token: "tok-2", participants: ada, resources: [own] });
  await at.press();
  assert.deepEqual(at.posts, [{ path: "/api/work-control/cancel", body: { taskId: "t1", token: "tok-2" } }], "no confirmation when nothing is cut off");
  assert.deepEqual(at.toasts, ["Stopped “Quarterly report”. Nothing was running or waiting; it will not continue. To pick it up again, ask again."]);
  assert.ok(!at.acts.text().includes("This ends:"));
});

test("a record holding its conversation names the routines that run there again, in the confirmation and when it has stopped", async () => {
  const at = panel({ token: "tok-3", participants: ada, resumes: ["Daily digest"], resources: [own, { kind: "turn", id: "[\"ada\",\"routine/daily\"]", agentId: "ada" }, { kind: "message", id: "m1", agentId: "ada" }] });
  await at.press();
  const said = at.acts.text();
  assert.ok(said.includes("what Ada is doing right now") && said.includes("1 message it has not read yet"), said);
  assert.ok(said.includes("It is holding its conversation, so these routines will run there again: Daily digest."), said);
  at.acts.button(t("ui.next.stopWork.confirm")).handlers.get("click")!();
  await at.settle();
  assert.match(at.toasts[0]!, /Daily digest will run in its conversation again\.$/);
});

test("the stop is offered to who the server lets stop it: its requester or reviewer driving, or an admin; never on the host's own record otherwise", () => {
  const at = panel({});
  assert.equal(at.mayStop({ requester: "ding:dee" }), true);
  assert.equal(at.mayStop({ requester: "ding:ann", reviewerId: "ding:dee" }), true);
  assert.equal(at.mayStop({ requester: "ding:ann" }), false, "another person's work is theirs or an admin's to stop");
  assert.equal(at.mayStop({ requester: "host" }), false);
});

test("an old record with no root to cancel is dropped as the work the button was pressed on, whatever the panel shows when the preview answers (INV-2840)", async () => {
  const posts: { path: string; body: unknown }[] = [];
  let answer: (preview: unknown) => void = () => {};
  const context = vm.createContext({
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, tCount, agentName: (id: string) => id,
    settings: { me: { role: "driver", identity: "ding:dee" } }, canOperateInstallation: () => false, canDriveAgents: () => true,
    getJson: () => new Promise(resolve => { answer = resolve; }),
    postJson: (path: string, body: unknown) => { posts.push({ path, body: JSON.parse(JSON.stringify(body)) }); return Promise.resolve({}); },
    toast: () => {}, failed: (error: Error) => { throw error; }, refreshSoon: () => {}, readAgain: () => {}, store: { ui: { forms: {} } }, document: { querySelectorAll: () => [] }, // the forms a person has open (page-store.ts)
  });
  // The panel's own updateTask, not a stand-in: which work the request names is what is asked here.
  vm.runInContext(`${PAGE_READ_JS}\n${NEXT_PANEL_JS}\n${NEXT_SPLIT_MENU_JS}\n${NEXT_STOP_WORK_JS}\nloadPanel = function () {};`, context);
  vm.runInContext('panel.taskId = "t1"', context);
  const acts = new Node("div", "acts");
  const menu = vm.runInContext("stopWorkMenu", context)({ id: "t1", title: "Quarterly report", requester: "ding:dee", assigneeId: "ada" }, acts) as Node;
  menu.button(t("ui.next.stopWork.item")).handlers.get("click")!();
  vm.runInContext('panel.taskId = "t2"', context); // the person opens another work before the preview answers
  answer({ participants: ada, resources: [{ kind: "task", id: "t1", agentId: "ada" }] });
  for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posts, [{ path: "/api/tasks/update", body: { id: "t1", status: "dropped" } }]);
});
