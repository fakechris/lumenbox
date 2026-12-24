import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { NEXT_CHAT_JS } from "./next-chat-ui.ts";
import { NEXT_COMPOSER_JS } from "./next-composer-ui.ts";
import { NEXT_STOP_JS } from "./next-stop-ui.ts";

class FakeNode {
  readonly children: FakeNode[] = [];
  readonly listeners = new Map<string, (event: { preventDefault(): void }) => void>();
  readonly attributes: Record<string, string> = {};
  readonly classes = new Set<string>();
  readonly style = { height: "" };
  readonly classList = {
    toggle: (name: string, on: boolean) => on ? this.classes.add(name) : this.classes.delete(name),
    contains: (name: string) => this.classes.has(name),
  };
  value = "";
  textContent: string;
  hidden = false;
  disabled = false;
  type = "";
  title = "";
  placeholder = "";
  scrollHeight = 70;
  focused = false;

  constructor(readonly tag: string, readonly className = "", text = "") {
    this.textContent = text;
    if (className) this.classes.add(className);
  }

  addEventListener(name: string, handler: (event: { preventDefault(): void }) => void) { this.listeners.set(name, handler); }
  appendChild(child: FakeNode) { this.children.push(child); }
  replaceChildren() { this.children.length = 0; this.textContent = ""; }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  dispatchEvent(event: Event) { this.listeners.get(event.type)?.(event); }
  focus() { this.focused = true; }
  click() { this.listeners.get("click")?.({ preventDefault() {} }); }
}

function quotePage() {
  const ids = [
    "composer-text", "composer-menu", "composer-send-status", "composer-send", "composer-form", "back",
    "composer-quote", "composer-quote-author", "composer-quote-text", "composer-quote-clear",
  ];
  const nodes = Object.fromEntries(ids.map(id => [id, new FakeNode(id === "composer-text" ? "textarea" : "div")])) as Record<string, FakeNode>;
  nodes["composer-menu"]!.hidden = true;
  nodes["composer-quote"]!.hidden = true;
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const context = vm.createContext({
    sideAway: () => {}, window: {}, navigator: { onLine: true, platform: "Linux" }, location: { search: "?view=chat" },
    URLSearchParams,
    document: { body: { dataset: {} }, createTextNode: (text: string) => new FakeNode("text", "", text) },
    next: { view: "chat", agents: { ada: { id: "ada", name: "Ada" }, rex: { id: "rex", name: "Rex" } } },
    need: { replying: "" },
    $: (id: string) => nodes[id],
    el: (tag: string, className = "", text = "") => new FakeNode(tag, className, text),
    t: (key: string) => ({
      "ui.next.chat.you": "You",
      "ui.next.msg.quote": "Quote",
      "ui.next.msg.agent": "Agent",
      "ui.next.msg.cancelQuote": "Remove quote",
      "ui.next.act.send": "Send",
      "ui.next.chat.stop": "Stop",
    }[key] || key),
    watchOnly: () => false,
    attachCount: () => 0,
    attachReady: () => null,
    renderAttach: () => {},
    composerCanSend: async () => true,
    postJson: (path: string, body: Record<string, unknown>) => {
      posts.push({ path, body });
      return Promise.resolve();
    },
    sendReply: () => null,
    stopReplying: () => false,
    render: () => {},
    failed: () => {},
    rereadRole: () => {},
    clearChatJump: () => {},
  });
  vm.runInContext(NEXT_CHAT_JS + NEXT_STOP_JS, context);
  (context as vm.Context & Record<string, unknown>).loadThread = () => {};
  vm.runInContext("chat.agentId = 'ada'; syncChatComposer(chatTarget()); chatStart()", context);
  const select = (entry: { role: string; text: string }) => {
    const bar = (vm.runInContext("messageTools", context) as (entry: unknown) => FakeNode)(entry);
    bar.children.find(button => button.textContent === "Quote")!.click();
  };
  const switchTo = (agent: string, conversation = "main") => {
    const escaped = (value: string) => JSON.stringify(value);
    vm.runInContext(`chat.agentId = ${escaped(agent)}; chat.conversation = ${escaped(conversation)}; syncChatComposer(chatTarget())`, context);
  };
  return { context, nodes, posts, select, switchTo };
}

test("message quotes preview, replace, cancel, send, and stay with their conversation", async () => {
  const page = quotePage(), { context, nodes, posts } = page;
  const input = nodes["composer-text"]!, preview = nodes["composer-quote"]!;
  input.value = "Preserve this fictional draft";
  vm.runInContext("chat.live = { doing: 'working' }", context);

  page.select({ role: "assistant", text: "Synthetic status: 12 items\nAll fictional." });
  assert.equal(preview.hidden, false);
  assert.equal(nodes["composer-quote-author"]!.textContent, "Ada");
  assert.equal(nodes["composer-quote-text"]!.textContent, "Synthetic status: 12 items\nAll fictional.");
  assert.equal(input.value, "Preserve this fictional draft");
  assert.equal(nodes["composer-send"]!.type, "submit", "a quote can be sent instead of stopping a live turn");

  page.select({ role: "user", text: "A second fictional source." });
  assert.equal(nodes["composer-quote-author"]!.textContent, "You");
  assert.equal(nodes["composer-quote-text"]!.textContent, "A second fictional source.");
  assert.equal(input.value, "Preserve this fictional draft", "replacing the quote does not replace the draft");
  input.listeners.get("keydown")!({ key: "Escape", keyCode: 0, isComposing: false, shiftKey: false, preventDefault() {} } as never);
  assert.equal(preview.hidden, true, "Escape cancels only the quote");
  assert.equal(input.value, "Preserve this fictional draft");

  page.select({ role: "assistant", text: "Synthetic status: 12 items\nAll fictional." });
  nodes["composer-quote-clear"]!.click();
  assert.equal(preview.hidden, true, "the independent remove control cancels the quote");
  assert.equal(input.value, "Preserve this fictional draft");

  page.select({ role: "assistant", text: "Synthetic status: 12 items\nAll fictional." });
  input.value = "Please expand the sample.";
  await (vm.runInContext("sendMessage()", context) as Promise<void>);
  assert.equal(posts[0]!.body.text, "> Synthetic status: 12 items\n> All fictional.\n\nPlease expand the sample.");
  assert.equal(input.value, "");
  assert.equal(preview.hidden, true, "a successful send clears the quote");

  input.value = "Keep this after a failed send";
  page.select({ role: "assistant", text: "Another fictional source." });
  context.postJson = () => Promise.reject(new Error("synthetic network failure"));
  await (vm.runInContext("sendMessage()", context) as Promise<void>);
  assert.equal(input.value, "Keep this after a failed send");
  assert.equal(preview.hidden, false, "a failed send retains the quote");

  page.switchTo("ada", "research");
  assert.equal(preview.hidden, true, "another conversation does not inherit the quote");
  input.value = "A separate fictional draft for research.";
  page.select({ role: "assistant", text: "A quote from the fictional research thread." });
  assert.equal(nodes["composer-quote-text"]!.textContent, "A quote from the fictional research thread.");
  page.switchTo("ada", "main");
  assert.equal(nodes["composer-quote-text"]!.textContent, "Another fictional source.", "the main conversation restores only its own quote");
  page.switchTo("ada", "research");
  assert.equal(nodes["composer-quote-text"]!.textContent, "A quote from the fictional research thread.");
  input.value = "A note in the research conversation.";
  context.postJson = (path: string, body: Record<string, unknown>) => { posts.push({ path, body }); return Promise.resolve(); };
  await (vm.runInContext("sendMessage()", context) as Promise<void>);
  assert.equal(posts.at(-1)!.body.text, "> A quote from the fictional research thread.\n\nA note in the research conversation.", "the research conversation sends only its own quote");
  page.switchTo("ada", "main");
  assert.equal(nodes["composer-quote-text"]!.textContent, "Another fictional source.");
  vm.runInContext("chat.agentId = 'rex'; chat.conversation = 'main'; syncChatComposer(chatTarget())", context);
  assert.equal(preview.hidden, true, "another agent never inherits the quote");
  input.value = "A separate fictional note for Rex.";
  await (vm.runInContext("sendMessage()", context) as Promise<void>);
  assert.equal(posts.at(-1)!.body.text, "A separate fictional note for Rex.");
  vm.runInContext("chat.agentId = 'ada'; syncChatComposer(chatTarget())", context);
  assert.equal(preview.hidden, false, "the source conversation keeps its own unsent quote");
  assert.equal(input.value, "Keep this after a failed send");

  let acceptPending!: () => void;
  context.postJson = (path: string, body: Record<string, unknown>) => {
    posts.push({ path, body });
    return new Promise<void>(resolve => { acceptPending = resolve; });
  };
  input.value = "Keep the draft while this send is pending";
  page.select({ role: "assistant", text: "Quote captured when sending started." });
  const sending = vm.runInContext("sendMessage()", context) as Promise<void>;
  await new Promise<void>(resolve => setImmediate(resolve));
  page.select({ role: "assistant", text: "Quote chosen while sending is pending." });
  acceptPending();
  await sending;
  assert.equal(posts.at(-1)!.body.text, "> Quote captured when sending started.\n\nKeep the draft while this send is pending");
  assert.equal(nodes["composer-quote-text"]!.textContent, "Quote chosen while sending is pending.", "a quote selected during a send is not cleared by that send");
  assert.equal(input.value, "Keep the draft while this send is pending");

  let allowSend!: (allowed: boolean) => void;
  (context as vm.Context & Record<string, unknown>).composerCanSend = () => new Promise<boolean>(resolve => { allowSend = resolve; });
  input.value = "Keep the draft after a permission race";
  page.select({ role: "assistant", text: "Quote before permission check." });
  const beforePermission = posts.length;
  const waitingForPermission = vm.runInContext("sendMessage()", context) as Promise<void>;
  page.select({ role: "assistant", text: "Quote after permission check." });
  allowSend(true);
  await waitingForPermission;
  assert.equal(posts.length, beforePermission, "the send does not post a stale quote after the composer changed");
  assert.equal(nodes["composer-quote-text"]!.textContent, "Quote after permission check.");
  assert.equal(input.value, "Keep the draft after a permission race");
});

test("a sent reply is read back as the words it quotes and the person's own", async () => {
  const { nextLogic } = await import("./next-logic-ui.ts");
  const parts = nextLogic.nextQuotedParts;
  assert.deepEqual(parts("> first line\n> second line\n\nMy answer\nover two lines"), { quote: "first line\nsecond line", rest: "My answer\nover two lines" });
  assert.deepEqual(parts("[offline]\n> quoted\n\ndo it"), { quote: "quoted", rest: "[offline]\ndo it" }, "a control line stays with the person's words");
  assert.deepEqual(parts("> only a quote"), { quote: "only a quote", rest: "" });
  assert.equal(parts("plain words\n> not at the start"), undefined);
  assert.equal(parts(">not a quote mark followed by a space"), undefined);
});

test("edit and resend keeps a draft and posts the changed copy only on submit", async () => {
  const { context, nodes, posts } = quotePage();
  const input = nodes["composer-text"]!;
  const entry = { role: "user", text: "Original" };
  const buttons = vm.runInContext("messageTools", context)(entry).children as FakeNode[];
  const edit = buttons.find(button => button.textContent === "ui.next.msg.again")!;
  context.editMessageCopy = vm.runInNewContext(NEXT_COMPOSER_JS + ";editMessageCopy", {
    ...context, settings: {}, Event, toast() {},
  });
  input.value = "Other draft";
  edit.click();
  assert.equal(input.value, "Other draft");
  input.value = "";
  edit.click();
  assert.equal(input.value, "Original");
  assert.equal(input.focused, true);
  assert.equal(posts.length, 0);
  input.value = "Revised";
  await vm.runInContext("sendMessage()", context);
  assert.equal(posts[0]!.body.text, "Revised");
  assert.equal(entry.text, "Original");
});
