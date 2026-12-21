import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_SCREEN_JS } from "./next-screen-ui.ts";
import { NEXT_FILE_ICONS_JS } from "./next-file-icons-ui.ts";
import { withDesktopClipboard } from "./desktop-clipboard.ts";
import { NEXT_SET_BOXES_JS } from "./next-set-boxes-ui.ts";
import { NEXT_SET_DOORS_JS } from "./next-set-doors-ui.ts";
import { tr } from "../i18n/messages.ts";
import { OAUTH_PROVIDERS } from "../host/oauth.ts";

class Node {
  children: Node[] = [];
  handlers = new Map<string, () => void>();
  attributes = new Map<string, string>();
  value = "";
  hidden = false;
  disabled = false;
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  contains(node: Node) { return node === this || this.children.includes(node); }
  replaceChildren(...children: Node[]) { this.children = children; }
  addEventListener(name: string, run: () => void) { this.handlers.set(name, run); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name); }
  querySelector(selector: string): Node | undefined {
    return this.children.find(child => child.tag === selector || "." + child.cls === selector) ??
      this.children.map(child => child.querySelector(selector)).find(Boolean);
  }
  replaceWith() {}
}

const el = (tag: string, cls?: string, text?: string) => new Node(tag, cls, text);
const labelled = (text: string, control: Node) => {
  const label = el("label", "", text);
  label.appendChild(control);
  return label;
};
const t = (key: string, args?: Record<string, string>) => tr(key, "en", args);

test("host execution availability uses wrapping guidance instead of a truncated summary", () => {
  const reason = "Host execution is turned off. An operator enables it in Settings.";
  const document = { createTextNode: (text: string) => el("#text", "", text) };
  const context = vm.createContext({ el, t, labelled, document, settings: { me: { role: "admin" } }, reason });
  vm.runInContext(NEXT_SET_BOXES_JS, context);
  const form = vm.runInContext("boxSet.config = { hostExec: { unavailableReason: reason } }; hostBlock()", context) as Node;
  assert.equal(form.querySelector(".guidance")?.textContent, reason);
  context.t = (key: string) => tr(key, "zh");
  const chinese = vm.runInContext("hostBlock()", context) as Node;
  assert.match(chinese.querySelector(".guidance")!.textContent, /本机命令执行已关闭/);
  assert.equal(form.querySelector(".why"), undefined);
});

test("reset explains the real data loss and labels confirmation with the configured name", () => {
  const context = vm.createContext({ el, t, labelled });
  vm.runInContext(NEXT_SET_BOXES_JS, context);
  const form = vm.runInContext("boxSet.limits = { container: 'custom-computer' }; limitsAndResetBlock()", context) as Node;
  const reset = form.querySelector("details")!;
  assert.match(reset.querySelector(".guidance")!.textContent, /deletes .*work folder.*Files saved outside this sandbox are kept/);
  const label = reset.querySelector("label")!;
  assert.equal(label.textContent, "Type custom-computer to confirm");
  assert.equal(label.children[0]?.tag, "input");
});

test("GitHub shows the installation callback and provider switching replaces the instructions", async () => {
  let copied = "";
  const uri = "https://lumenbox-example.test:8443/oauth/callback", select = el("select");
  select.value = "github";
  const context = vm.createContext({
    el, t, labelled, selectOf: () => select, toast() {},
    navigator: { clipboard: { async writeText(value: string) { copied = value; } } },
    failed: (error: Error) => { throw error; },
    data: { providers: OAUTH_PROVIDERS, redirectUri: uri },
  });
  vm.runInContext(NEXT_SET_DOORS_JS, context);
  const form = vm.runInContext("doors.connectors = data; connectorsBlock()", context) as Node;
  const setup = form.querySelector("p")!, callback = form.querySelector(".connector-callback")!;
  assert.match(setup.textContent, /OAuth Apps.*expiring user tokens/);
  assert.equal(callback.hidden, false);
  assert.equal(callback.querySelector("code")!.textContent, uri);
  callback.querySelector("button")!.handlers.get("click")!();
  await Promise.resolve();
  assert.equal(copied, uri);
  select.value = "feishu";
  select.handlers.get("change")!();
  assert.match(setup.textContent, /App ID and App Secret/);
  assert.equal(callback.hidden, true);
});

test("an offline local computer has in-panel recovery actions instead of desktop controls, on both tabs", () => {
  const body = el("div"), pane = el("aside"), toggle = el("button");
  const nodes = { "screen-body": body, screen: pane, "screen-toggle": toggle };
  const box = { id: "own", name: "My computer", connected: false };
  const agent = { id: "ada", boxId: "own", desktopUrl: "/desktop/1/vnc.html?autoconnect=1" };
  let starts = 0, view = "";
  const context = vm.createContext({
    el, t, $: (id: keyof typeof nodes) => nodes[id], document: { querySelectorAll: () => [] },
    chat: { agentId: "ada" }, next: { view: "chat", agents: { ada: agent } }, boxes: { own: "own" },
    boxById: () => box, canOperateInstallation: () => true, getJson: () => { throw new Error("a stopped sandbox is not asked for its files"); },
    startBox: () => { starts++; }, navigateView: (key: string) => { view = key; },
  });
  vm.runInContext(NEXT_FILE_ICONS_JS, context);
  vm.runInContext(NEXT_SCREEN_JS, context);
  for (const tab of ["desktop", "files"]) {
    vm.runInContext(`screen2.open = true; screen2.tab = "${tab}"; screen2.filesOf = "all"; renderScreen()`, context);
    assert.equal(body.querySelector("h2")!.textContent, "Sandbox not connected");
    assert.match(body.querySelector("p")!.textContent, tab === "files" ? /Connect My computer to see its files/ : /Connect My computer to see its desktop/);
    assert.equal(body.querySelector("iframe"), undefined);
    assert.equal(body.querySelector(".desk"), undefined);
    const [start, computers] = body.querySelector(".acts")!.children;
    start!.handlers.get("click")!();
    computers!.handlers.get("click")!();
  }
  assert.equal(starts, 2);
  assert.equal(view, "boxes");
});

test("the desktop page bridges text clipboard shortcuts and exposes touch controls without stealing terminal Ctrl+C", async () => {
  type Handler = (event: Record<string, unknown>) => void;
  const assertCapture = (name: string, handler: Handler, capture?: boolean) => {
    if (name !== "blur") assert.equal(capture, true);
    handlers.set(name, handler);
  };
  const handlers = new Map<string, Handler>(), copied: string[] = [];
  const writes: unknown[] = [], timers: (() => void)[] = [], intervals: (() => void)[] = [];
  let held = "already in the box", focused = true, terminal = false;
  let reads = 0, gestureWrites = 0, rejectGesture = false;
  class ClipboardItem {
    constructor(readonly data: Record<string, Promise<Blob>>) {}
  }
  const navigator = { clipboard: { async writeText(text: string) {
    if (!focused) throw new Error("Document is not focused");
    copied.push(text);
  }, async readText() { return "touch paste"; }, write([item]: ClipboardItem[]) {
    gestureWrites++;
    if (rejectGesture) throw new Error("Clipboard.write unavailable");
    return item!.data["text/plain"]!.then(async blob => { copied.push(await blob.text()); });
  } } };
  const body = el("body"), status = () => body.children[0]!;
  const document = { addEventListener: assertCapture, body, hasFocus: () => focused, visibilityState: "visible", createElement: (tag: string) => Object.assign(el(tag), { style: { cssText: "" }, onclick: () => {} }) };
  const window = { addEventListener: assertCapture, parent: { navigator: { clipboard: {
    async writeText(text: string) { copied.push(text); },
  } } } };
  const context = vm.createContext({
    window, document, navigator, ClipboardItem, Blob, location: { pathname: "/desktop/b/another/3/vnc.html" },
    matchMedia: (query: string) => ({ matches: query === "(pointer: coarse)" }),
    setTimeout: (fn: () => void, delay: number) => { assert.ok(delay > 0); return timers.push(fn); }, clearTimeout() {},
    setInterval: (fn: () => void) => { intervals.push(fn); return intervals.length; }, clearInterval() {},
    fetch: async (path: string, req: { method: string; body: string }) => {
      assert.equal(path, "/desktop/b/another/3/clipboard");
      assert.equal(req.method, "POST");
      const body = JSON.parse(req.body);
      if (body.text === undefined) {
        reads++;
        return { ok: true, json: () => ({ text: terminal && body.after === "ctrl+c" ? "" : held }) };
      }
      writes.push({ ...body });
      if (body.text === "fail") return { ok: false, status: 503 };
      held = body.text;
      return { ok: true, json: () => body.text === "older box" ? { text: held } : { text: held, pasted: true } };
    },
  });
  vm.runInContext(/<script>([\s\S]*)<\/script>/.exec(withDesktopClipboard("<html><body></body></html>", "zh"))![1]!, context);
  const idle = () => new Promise(resolve => setImmediate(resolve));
  let stopped = 0, prevented = 0;
  const key = (key: string, modifiers: Record<string, boolean>) => handlers.get("keydown")!({
    key, ...modifiers, stopImmediatePropagation: () => stopped++, preventDefault: () => prevented++,
  });
  const paste = (text: string) => handlers.get("paste")!({
    clipboardData: { getData: (type: string) => { assert.equal(type, "text/plain"); return text; } },
    preventDefault: () => prevented++,
  });
  const blur = () => handlers.get("blur")!({});
  await idle();
  blur();
  await idle();
  assert.deepEqual(copied, [], "opening the pane does not overwrite the local clipboard");
  key("v", { ctrlKey: true, altKey: true });
  key("V", { ctrlKey: true });
  key("v", { metaKey: true });
  assert.equal(stopped, 2);
  assert.equal(prevented, 0, "the browser must still dispatch paste");
  paste("");
  paste("你好");
  await idle();
  assert.equal(prevented, 1);
  assert.deepEqual(writes, [{ text: "你好", paste: true }]);
  assert.equal(status().hidden, true, "confirmed paste does not show a toast");
  blur();
  await idle();
  assert.deepEqual(copied, [], "the text just pasted is not echoed back");
  held = "selected on the desktop";
  const canvas = { closest: (selector: string) => selector === "#noVNC_container canvas" ? canvas : null };
  handlers.get("pointerup")?.({ target: canvas });
  handlers.get("keyup")?.({ target: canvas, key: "ArrowRight", shiftKey: true });
  await idle();
  assert.equal(timers.length, 0, "selecting replacement text does not schedule a copy");
  assert.deepEqual(copied, []);
  focused = false;
  blur();
  await idle();
  assert.deepEqual(copied, [], "blur alone does not export a selection");
  focused = true;
  key("v", { ctrlKey: true });
  paste("replacement text from the local clipboard");
  await idle();
  assert.deepEqual(writes.at(-1), { text: "replacement text from the local clipboard", paste: true });
  key("c", { ctrlKey: true });
  assert.equal(stopped, 3, "Ctrl+C still reaches the terminal");
  timers.shift()!();
  await idle();
  assert.deepEqual(copied, [], "an unchanged clipboard is not exported");
  terminal = true;
  held = "selected in the terminal without copying";
  key("c", { ctrlKey: true });
  timers.shift()!();
  await idle();
  assert.deepEqual(copied, [], "a terminal interrupt does not export a changed selection");
  terminal = false;
  key("c", { ctrlKey: true });
  held = "copied in the box";
  assert.deepEqual(copied, [], "the sandbox gets time to handle the copy shortcut");
  timers.shift()!();
  await idle();
  key("c", { metaKey: true });
  timers.shift()!();
  await idle();
  assert.equal(stopped, 4, "Cmd+C is not sent to the Linux desktop");
  assert.deepEqual(copied, [held], "Cmd+C does not export an unchanged selection either");
  terminal = true;
  for (const [keyName, modifiers] of [["C", { ctrlKey: true, shiftKey: true }], ["Insert", { ctrlKey: true }]] as const) {
    key(keyName, modifiers);
    held = "copied in a terminal with " + keyName;
    timers.shift()!();
    await idle();
    assert.equal(copied.at(-1), held);
    assert.equal(stopped, 4, "the terminal copy shortcut reaches the sandbox");
  }
  held = "new Cmd+C text";
  const previousReads = reads;
  key("c", { metaKey: true });
  assert.equal(gestureWrites, 2, "the clipboard write starts inside each Cmd+C gesture, not the Linux shortcuts");
  await idle();
  assert.equal(reads, previousReads, "the sandbox clipboard is not read before the copy delay");
  timers.shift()!();
  await idle();
  assert.equal(copied.at(-1), held);
  rejectGesture = true;
  held = "fallback when Clipboard.write throws";
  key("c", { metaKey: true });
  timers.shift()!();
  await idle();
  assert.equal(copied.at(-1), held);
  rejectGesture = false;
  context.ClipboardItem = undefined;
  held = "fallback without ClipboardItem";
  key("c", { metaKey: true });
  timers.shift()!();
  await idle();
  assert.equal(copied.at(-1), held);
  context.ClipboardItem = ClipboardItem;
  terminal = false;
  key("c", { ctrlKey: true });
  held = "copied just before switching back";
  focused = false;
  blur();
  timers.shift()!();
  await idle();
  assert.equal(copied.at(-1), held, "blur finishes an explicit copy in the app if possible");
  focused = true;
  terminal = true;
  const [pasteButton, copyButton] = body.children[1]!.children as ReturnType<typeof document.createElement>[];
  assert.deepEqual([pasteButton!.textContent, copyButton!.textContent], ["粘贴", "复制"]);
  pasteButton!.onclick();
  await idle();
  assert.deepEqual(writes.at(-1), { text: "touch paste", paste: true });
  copyButton!.onclick();
  await idle();
  assert.equal(copied.at(-1), "touch paste", "the Copy button exports even the last synchronized value");
  held = "copied by touch";
  copyButton!.onclick();
  await idle();
  assert.equal(copied.at(-1), held);
  held = "";
  copyButton!.onclick();
  await idle();
  assert.equal(copied.at(-1), "copied by touch", "an empty sandbox clipboard does not clear the local clipboard");
  paste("older box");
  await idle();
  assert.equal(status().hidden, false);
  assert.match(status().textContent, /沙盒的剪贴板.*Shift\+Insert.*粘贴/);
  assert.match(status().textContent, /更新沙盒/);
  paste("fail");
  await idle();
  assert.equal(status().hidden, false);
  assert.match(status().textContent, /无法粘贴/);

  // A copy the person just made in the box reaches the host with no gesture: the page watches the
  // sandbox clipboard, and the click in the desktop is what makes it a copy they meant.
  handlers.get("pointerdown")!({});
  held = "copied in the box";
  intervals.forEach(fn => { fn(); });
  await idle();
  assert.equal(copied.at(-1), held, "a clipboard change in the sandbox is copied to the host without a gesture");
  const beforeWatch = copied.length;
  intervals.forEach(fn => { fn(); });
  await idle();
  assert.equal(copied.length, beforeWatch, "an unchanged sandbox clipboard is not copied again");
});

test("the desktop page exports a copy only after the person touched the desktop, and never the clipboard it opened with", async () => {
  const handlers = new Map<string, (event: Record<string, unknown>) => void>(), copied: string[] = [], intervals: (() => void)[] = [];
  let held = "already there", fetches = 0, failFirst = true, focused = true, visible = true, connected = true;
  class ClipboardItem { constructor(readonly data: Record<string, Promise<Blob>>) {} }
  const navigator = { clipboard: {
    async writeText(text: string) { if (!focused) throw new Error("Document is not focused"); copied.push(text); },
    async readText() { return ""; },
    write(items: ClipboardItem[]) { return items[0]!.data["text/plain"]!.then(async blob => { copied.push(await blob.text()); }); },
  } };
  const body = el("body");
  const document = {
    addEventListener: (name: string, handler: (event: Record<string, unknown>) => void) => { handlers.set(name, handler); },
    body,
    documentElement: { classList: { contains: (name: string) => name === "noVNC_connected" && connected } },
    hasFocus: () => focused,
    get visibilityState() { return visible ? "visible" : "hidden"; },
    createElement: (tag: string) => Object.assign(el(tag), { style: { cssText: "" }, onclick: () => {} }),
  };
  const window = { addEventListener: (name: string, handler: (event: Record<string, unknown>) => void) => { handlers.set(name, handler); }, parent: {} };
  const context = vm.createContext({
    window, document, navigator, ClipboardItem, Blob, location: { pathname: "/desktop/b/box/1/vnc.html" },
    matchMedia: () => ({ matches: false }),
    setTimeout: (fn: () => void) => fn, clearTimeout() {},
    setInterval: (fn: () => void) => { intervals.push(fn); return intervals.length; }, clearInterval() {},
    fetch: async (_path: string, request: { body: string }) => {
      fetches++;
      const body = JSON.parse(request.body);
      if (body.text === undefined) {
        if (failFirst) { failFirst = false; throw new Error("sandbox is starting"); }
        return { ok: true, json: () => ({ text: held }) };
      }
      held = body.text;
      return { ok: true, json: () => ({ text: held, pasted: true }) };
    },
  });
  vm.runInContext(/<script>([\s\S]*)<\/script>/.exec(withDesktopClipboard("<html><body></body></html>", "en"))![1]!, context);
  const idle = () => new Promise(resolve => setImmediate(resolve));
  const tick = async () => { intervals.forEach(fn => { fn(); }); await idle(); await idle(); };
  await idle();

  // The opening read failed. The page must remember what it finds next, not export it.
  await tick();
  assert.deepEqual(copied, [], "a failed opening read does not export the clipboard the page finds later");

  // A change nobody in the desktop made: an offer to copy, never a write behind the person's back.
  held = "written by a page in the sandbox";
  await tick();
  assert.deepEqual(copied, [], "a change nobody made in the desktop is not written to the host");
  const bar = body.children[1]!;
  assert.equal(bar.children.length, 3, "the offer names the text, copies it, and can be dismissed");
  (bar.children[1] as unknown as { onclick: () => void }).onclick();
  await idle();
  assert.deepEqual(copied, [held], "the offer copies when the person clicks it");

  // Dismissing the offer refuses that text for good: it is not written, and it is not offered again.
  held = "refused by the person";
  await tick();
  const second = body.children[1]!;
  (second.children[2] as unknown as { onclick: () => void }).onclick();
  handlers.get("pointerdown")!({ target: second });
  await tick();
  assert.notEqual(copied.at(-1), "refused by the person", "a dismissed offer is not written to the host");
  assert.equal(body.children[1]!.hidden, true, "a dismissed offer is not shown again for the same text");

  // A copy the person just made in the desktop is written without a gesture.
  handlers.get("pointerdown")!({});
  held = "copied in the box";
  await tick();
  assert.equal(copied.at(-1), "copied in the box", "a copy the person just made is written to the host");

  // A page that is not on screen does not poll.
  visible = false;
  const before = fetches;
  held = "while the page was hidden";
  await tick();
  assert.equal(fetches, before, "a hidden page does not poll");
  visible = true;

  // What was pasted into the sandbox is not read back and exported.
  handlers.get("paste")!({ clipboardData: { getData: () => "pasted into the box" }, preventDefault: () => {} });
  await idle();
  handlers.get("pointerdown")!({});
  held = "pasted into the box";
  await tick();
  assert.notEqual(copied.at(-1), "pasted into the box", "a paste is not echoed back as a copy");

  // A stream that has closed stops the polling, so it cannot hold a desktop it no longer shows.
  connected = false;
  const closed = fetches;
  await tick();
  assert.equal(fetches, closed, "a closed stream does not poll");
});

test("the panel's Files tab reads the open agent's sandbox and says what it is, empty, or refused (INV-2493)", async () => {
  const body = el("div"), nodes = { "screen-body": body, screen: el("aside"), "screen-toggle": el("button") };
  const sandboxes = [{ id: "own", name: "Your sandbox", connected: true }, { id: "grok", name: "grok", connected: true }];
  const asked: { path: string; answer: (got: unknown) => void; refuse: (error: Error) => void }[] = [];
  const agents = { ada: { id: "ada", boxId: "own" }, sec: { id: "sec", boxId: "grok" } };
  const context = vm.createContext({
    el, t, $: (id: keyof typeof nodes) => nodes[id], document: { querySelectorAll: () => [] },
    chat: { agentId: "sec" }, next: { view: "chat", agents }, boxes: { own: "own" },
    boxById: (id: string) => sandboxes.find(box => box.id === id), bytes: (n: number) => `${n} B`,
    getJson: (path: string) => new Promise((answer, refuse) => asked.push({ path, answer, refuse })),
  });
  vm.runInContext(NEXT_FILE_ICONS_JS, context);
  vm.runInContext(NEXT_SCREEN_JS, context);
  vm.runInContext(`screen2.open = true; screen2.tab = "files"; screen2.filesOf = "all"; renderScreen()`, context);
  assert.deepEqual(asked.map(row => row.path), ["/api/files?boxId=grok"], "the sandbox the Desktop tab shows, not the installation's own");
  const text = () => JSON.stringify(body);
  asked[0]!.answer({ root: "/w", path: "/w", entries: [{ name: "report.md", type: "file", size: 12 }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(text(), /Files in this sandbox's work folder.*report\.md/);
  assert.doesNotMatch(text(), /Upload/, "an upload lands in the installation's own sandbox, so it is not offered beside another one's files");
  vm.runInContext(`screen2.preview = "/w/report.md"; screen2.text = ""; renderScreen()`, context);
  const links = body.children[1]!.querySelector(".acts")!.children.filter(link => link.tag === "a").map(link => link.attributes.get("href") ?? (link as unknown as { href: string }).href);
  assert.deepEqual(links, ["/api/file?boxId=grok&path=%2Fw%2Freport.md&download=0", "/api/file?boxId=grok&path=%2Fw%2Freport.md&download=1"]);
  vm.runInContext(`screen2.preview = ""; chat.agentId = "ada"; renderScreen()`, context);
  assert.equal(asked[1]!.path, "/api/files?boxId=own", "another agent brings its own sandbox");
  asked[1]!.answer({ root: "/w", path: "/w", entries: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(text(), /No files here yet\. What the agent saves in its work folder appears here\./);
  assert.match(text(), /Upload a file/);
  vm.runInContext(`loadFiles("")`, context);
  asked[2]!.refuse(new Error(tr("err.box-not-yours", "en")));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(text(), /open only to its members.*An admin can add you/);
  assert.doesNotMatch(text(), /caller/);
});
