import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { NEXT_CHAT_JS } from "./next-chat-ui.ts";
import { NEXT_COMPOSER_JS } from "./next-composer-ui.ts";
import { NEXT_STOP_JS } from "./next-stop-ui.ts";
import { NEXT_ATTACH_JS } from "./next-attach-ui.ts";

test("unconfigured send keeps the draft and shows the Model settings entry point", async () => {
  const nodes = new Map<string, any>();
  const node = () => ({ children: [] as any[], hidden: true, value: "", style: {}, scrollHeight: 70,
    setAttribute() {}, prepend(child: unknown) { this.children.unshift(child); }, classList: { toggle() {}, contains: () => false },
    replaceChildren() { this.children = []; }, appendChild(child: unknown) { this.children.push(child); },
    addEventListener(_type: string, action: () => void) { this.click = action; }, click: () => {} });
  let configured = false, admin = true, posts = 0, opened = "";
  const checked: string[] = [];
  const context = vm.createContext({ window: {}, Promise, encodeURIComponent, navigator: { onLine: true }, document: { createTextNode: (text: string) => ({ text }) },
    next: { view: "chat", agents: { rex: { id: "rex", name: "Rex" } } },
    $: (id: string) => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); },
    el: (_tag: string, _cls: string, text: string) => ({ ...node(), text }),
    t: (key: string, vars?: { name?: string }) => vars?.name ? `${key}:${vars.name}` : key,
    getJson: async (path: string) => { checked.push(path); return { configured: configured && !path.endsWith("=rex") }; },
    postJson: async () => { posts++; },
    need: {}, sendReply: () => false, render: () => {},
    canOperateInstallation: () => admin, settings: { me: null },
    openSettingsPane: (pane: string) => { opened = pane; }, boxById: () => undefined, boxes: {},
  });
  vm.runInContext(NEXT_CHAT_JS + NEXT_COMPOSER_JS + NEXT_STOP_JS + NEXT_ATTACH_JS + '; chat.agentId = "ada"; syncChatComposer(chatTarget()); $("composer-text").value = "Hello Ada"; loadThread = function () {};', context);
  await vm.runInContext("sendMessage()", context);
  assert.equal(posts, 0); assert.equal(nodes.get("composer-text").value, "Hello Ada");
  const notice = nodes.get("composer").children[0];
  assert.equal(notice.hidden, false); assert.equal(notice.children[0].text, "ui.first.model.none");
  notice.children[1].click(); assert.equal(opened, "model");
  admin = false;
  await vm.runInContext("refreshModelReadiness()", context);
  assert.deepEqual(notice.children.map((child: { text: string }) => child.text), ["ui.first.model.member"]);
  configured = true;
  await vm.runInContext("refreshModelReadiness()", context);
  assert.equal(notice.hidden, true, "Ada has a model now");
  nodes.get("composer-text").value = "@Rex Hello Rex";
  await vm.runInContext("sendMessage()", context);
  assert.equal(checked.at(-1), "/api/model-readiness?agent=rex");
  assert.equal(posts, 0); assert.equal(nodes.get("composer-text").value, "@Rex Hello Rex");
  // Rex's answer names Rex and is not recorded as Ada's (INV-2140).
  assert.deepEqual(notice.children.map((child: { text: string }) => child.text), ["ui.first.model.memberFor:Rex"]);
  assert.equal(vm.runInContext("modelReadiness.agent + ':' + modelReadiness.configured", context), "ada:true");
  admin = true; opened = "";
  await vm.runInContext("sendMessage()", context);
  assert.equal(posts, 0); assert.equal(nodes.get("composer-text").value, "@Rex Hello Rex");
  assert.deepEqual(notice.children.map((child: { text: string }) => child.text), ["ui.first.model.noneFor:Rex", "ui.first.model.choose"]);
  notice.children[1].click(); assert.equal(opened, "model");
  // Taking "@Rex " out of the draft takes Rex's sentence with it: Ada's composer says nothing about a model.
  nodes.get("composer-text").value = "Hello Ada";
  vm.runInContext("forgetMentionReadiness()", context);
  assert.equal(notice.hidden, true, "no stale notice under Ada once the draft no longer goes to Rex");
  assert.equal(checked.at(-1), "/api/model-readiness?agent=rex", "renderModelNotice did not loop into another check");
  configured = false;
  await vm.runInContext("refreshModelReadiness()", context);
  // While Getting started shows its model step, the sentence is there only (INV-2311): the footer is empty.
  vm.runInContext("settings.listShowsModel = true; renderModelNotice()", context);
  assert.equal(notice.hidden, true);
  nodes.get("composer-text").value = "draft";
  await vm.runInContext("sendMessage()", context);
  assert.equal(nodes.get("composer-send-status").textContent, "ui.first.model.unsent");
  assert.equal(nodes.get("composer-text").value, "draft");
  vm.runInContext("settings.listShowsModel = false; renderModelNotice()", context);
  assert.equal(notice.hidden, false);
  configured = true;
  nodes.get("composer-text").value = "Hello Ada";
  await vm.runInContext("sendMessage()", context);
  assert.equal(posts, 1); assert.equal(nodes.get("composer-text").value, ""); assert.equal(notice.hidden, true);
  nodes.get("composer-text").value = "";
  await vm.runInContext("sendMessage()", context); assert.equal(posts, 1);
  context.getJson = async () => { throw new Error("offline"); };
  assert.equal(await vm.runInContext("refreshModelReadiness()", context), true, "a failed check is not a missing credential");
});

test("a late answer for an @colleague in an old draft neither hides this agent's reading nor comes back after the edit (INV-2140)", async () => {
  const nodes = new Map<string, any>();
  const node = () => ({ children: [] as any[], hidden: true, value: "", style: {}, scrollHeight: 70,
    setAttribute() {}, prepend(child: unknown) { this.children.unshift(child); }, classList: { toggle() {}, contains: () => false },
    replaceChildren() { this.children = []; }, appendChild(child: unknown) { this.children.push(child); },
    addEventListener() {}, click: () => {} });
  // Each read waits until the test answers it, so the order of answers is the test's, not the network's.
  const asked: { agent: string; answer: (value: unknown) => void; fail: (error: Error) => void }[] = [];
  let posts = 0;
  const context = vm.createContext({ window: {}, Promise, encodeURIComponent, navigator: { onLine: true }, document: { createTextNode: (text: string) => ({ text }) },
    next: { view: "chat", agents: { rex: { id: "rex", name: "Rex" } } },
    $: (id: string) => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); },
    el: (_tag: string, _cls: string, text: string) => ({ ...node(), text }), t: (key: string) => key,
    getJson: (path: string) => new Promise((answer, fail) => { asked.push({ agent: path.split("=")[1]!, answer, fail }); }),
    postJson: async () => { posts++; }, need: {}, sendReply: () => false, render: () => {},
    canOperateInstallation: () => true, settings: { me: null }, openSettingsPane() {}, boxById: () => undefined, boxes: {},
  });
  vm.runInContext(NEXT_CHAT_JS + NEXT_COMPOSER_JS + NEXT_STOP_JS + NEXT_ATTACH_JS + '; chat.agentId = "ada"; syncChatComposer(chatTarget()); loadThread = function () {};', context);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const state = () => JSON.parse(vm.runInContext("JSON.stringify([modelReadiness.agent, modelReadiness.configured, !!modelReadiness.directory, !!modelReadiness.mentioned])", context));
  const notice = () => nodes.get("composer").children[0];

  for (const late of ["refused", "failed"] as const) {
    asked.length = 0;
    // (1) Ada's own reading is on its way.
    const own = vm.runInContext("refreshModelReadiness()", context);
    // (2) "@Rex hi" is sent: Rex's check starts.
    nodes.get("composer-text").value = "@Rex hi";
    const sending = vm.runInContext("sendMessage()", context);
    await settle();
    assert.deepEqual(asked.map(read => read.agent), ["ada", "rex"]);
    // (3) The person edits the draft.
    nodes.get("composer-text").value = "Hello Ada";
    vm.runInContext("forgetMentionReadiness()", context);
    // (4) Ada's answer arrives and is kept: the recording permission is read, not stuck.
    asked[0]!.answer({ configured: true, capture: true });
    await own;
    assert.deepEqual(state(), ["ada", true, true, false], `${late}: Ada's reading stands`);
    // (5) Rex's late answer, a refusal or an error, does not come back on the edited draft.
    if (late === "refused") asked[1]!.answer({ configured: false }); else asked[1]!.fail(new Error("offline"));
    await sending; await settle();
    assert.deepEqual(state(), ["ada", true, true, false], `${late}: Rex's old check is dropped`);
    assert.equal(notice().hidden, true, `${late}: no model notice under the edited draft`);
    assert.equal(posts, 0, `${late}: the old draft was not sent`);
    assert.equal(nodes.get("composer-text").value, "Hello Ada");
  }

  // Another of Ada's conversations is opened while Rex's check is still out: the draft is swapped without an input event,
  // and Rex's "not configured" belongs to the conversation it was asked from, not the one now open.
  asked.length = 0;
  nodes.get("composer-text").value = "@Rex hi";
  const sending = vm.runInContext("sendMessage()", context);
  await settle();
  assert.deepEqual(asked.map(read => read.agent), ["rex"]);
  vm.runInContext('chat.conversation = "weekly-report"; syncChatComposer(chatTarget());', context);
  asked[0]!.answer({ configured: false });
  await sending; await settle();
  assert.deepEqual(state(), ["ada", true, true, false], "the late answer is dropped in the conversation now open");
  assert.equal(notice().hidden, true, "no model notice in the other conversation");
  assert.equal(posts, 0);
});

test("capture explains missing identity and ownership, and cannot reuse another agent's permission", () => {
  const button = { hidden: true, title: "", setAttribute() {}, onclick() {} };
  const notices: string[] = [];
  const context = vm.createContext({
    chat: { agentId: "first" }, chatComposer: { capture: false }, settings: { me: { identity: null } },
    $: () => button, t: (key: string) => key, toast: (message: string) => notices.push(message), renderChatSend() {},
  });
  vm.runInContext(NEXT_COMPOSER_JS + ';modelReadiness.agent = "first"; modelReadiness.directory = { capture: false }; drawCapture()', context);
  assert.equal(button.hidden, false);
  button.onclick();
  vm.runInContext('settings.me.identity = "user"; drawCapture()', context);
  button.onclick();
  assert.deepEqual(notices, ["ui.next.calls.signIn", "ui.next.calls.owner"]);
  vm.runInContext('modelReadiness.directory.capture = true; drawCapture(); chat.agentId = "second"; drawCapture()', context);
  button.onclick();
  assert.equal(button.title, "ui.next.calls.permissionPending");
  assert.equal(context.chatComposer.capture, false);
  vm.runInContext('chat.agentId = "first"; drawCapture()', context);
  button.onclick();
  assert.equal(context.chatComposer.capture, true);
});
