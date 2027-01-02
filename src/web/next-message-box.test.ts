/** The message box: drafts that outlive the page, Up for the last message, and typing with the cursor nowhere (next-draft-ui.ts, next-typing-ui.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { NEXT_CHAT_JS } from "./next-chat-ui.ts";
import { NEXT_COMPOSER_JS } from "./next-composer-ui.ts";
import { NEXT_STOP_JS } from "./next-stop-ui.ts";

type Fired = Record<string, unknown> & { defaultPrevented: boolean };
type Handler = (event: Fired) => void;

class Listening {
  readonly handlers: { name: string; run: Handler; once: boolean }[] = [];
  addEventListener(name: string, run: Handler, options?: boolean | { once?: boolean }) { this.handlers.push({ name, run, once: typeof options === "object" && options.once === true }); }
  fire(event: Fired) {
    for (const row of this.handlers.filter(one => one.name === event.type)) {
      if (row.once) this.handlers.splice(this.handlers.indexOf(row), 1);
      row.run(event);
    }
  }
}

interface Page { active: PageNode | null; focused?: (node: PageNode) => void }

/** A node knows which part of the page it is in ("main", "nav.side", or beside them), and whether it is drawn. */
class PageNode extends Listening {
  value = ""; hidden = false; textContent = ""; inert = false; isContentEditable = false; isConnected = true; disabled = false;
  selectionStart = 0; selectionEnd = 0; scrolled = 0; clientHeight = 500; scrollHeight = 2000;
  type = ""; title = ""; placeholder = ""; role: string | null = null;
  readonly style: Record<string, string> = {}; readonly dataset: Record<string, string> = {};
  readonly classList = { toggle() {}, contains: () => false };
  constructor(readonly page: Page, readonly tagName: string, readonly part = "") { super(); }
  getClientRects() { return this.hidden ? [] : [{}]; }
  pane: PageNode | null = null;
  closest(selector: string): PageNode | null { return selector.includes("aside") ? this.pane : selector.split(", ").includes(this.part) ? this : null; }
  getAttribute() { return this.role; } setAttribute() {}
  contains(node: PageNode) { return node === this || node.part === "main" && this.tagName === "SECTION"; }
  focus() { this.page.active = this; this.page.focused?.(this); }
  blur() { if (this.page.active === this) this.page.active = null; this.fire({ type: "blur", defaultPrevented: false }); }
  scrollBy(by: { top: number }) { this.scrolled += by.top; }
  kids: PageNode[] = [];
  appendChild(kid: PageNode) { this.kids.push(kid); } replaceChildren() { this.kids = []; } prepend() {}
  dispatchEvent(event: { type: string }) { this.fire({ type: event.type, defaultPrevented: false }); }
}

class Storage {
  constructor(readonly held: Record<string, string>, readonly room: { left: boolean }) {}
  getItem(key: string) { return this.held[key] ?? null; }
  setItem(key: string, value: string) { if (!this.room.left) throw new Error("QuotaExceededError"); this.held[key] = String(value); }
  removeItem(key: string) { delete this.held[key]; }
}

const ADA = JSON.stringify(["ada", "main"]), REX = JSON.stringify(["rex", "main"]);
const slot = (person: string, key: string) => `lumen-draft:${encodeURIComponent(person)}:${key}`;
const kept = (text: string, more: object = {}) => JSON.stringify({ text, at: Date.now(), ...more });

/** One load of the page. `held` is what the browser kept, so a second page given the first one's is a reload. */
function open(held: Record<string, string> = {}, person: { principalId?: string; role?: string } | null = { principalId: "chris", role: "admin" }, touch = false) {
  const page: Page = { active: null };
  const ids = ["composer-text", "composer-menu", "composer-send-status", "composer-send", "composer-form", "composer-quote", "composer-quote-author",
    "composer-quote-text", "composer-quote-clear", "composer-pasted", "composer", "back"];
  const nodes: Record<string, PageNode> = Object.fromEntries(ids.map(id => [id, new PageNode(page, id === "composer-text" ? "TEXTAREA" : "DIV", "main")]));
  nodes["composer-menu"]!.hidden = nodes["composer-quote"]!.hidden = nodes["composer-pasted"]!.hidden = true;
  nodes.view = new PageNode(page, "SECTION", "main");
  const main = new PageNode(page, "MAIN", "main"), over: PageNode[] = [], doc = new Listening(), win = new Listening(), room = { left: true }, storage = new Storage(held, room);
  const posts: { path: string; body: Record<string, unknown> }[] = [], timers: (() => void)[] = [], toasts: string[] = [];
  const selection = { isCollapsed: true, anchorNode: null as PageNode | null, anchorOffset: 0, collapse(node: PageNode, at: number) { this.anchorNode = node; this.anchorOffset = at; } };
  const body = Object.assign(new PageNode(page, "BODY"), { dataset: { open: "1" } });
  const context = vm.createContext({
    window: Object.assign(win, { matchMedia: (query: string) => ({ matches: query.includes("hover") && !touch }), getSelection: () => selection }),
    document: Object.assign(doc, { body, documentElement: {}, visibilityState: "visible", createTextNode: (text: string) => text,
      querySelector: () => main, querySelectorAll: () => over }),
    // Object.keys(localStorage) lists the slots in a browser, and nothing else.
    localStorage: new Proxy(storage, { ownKeys: () => Object.keys(held), getOwnPropertyDescriptor: (_target, key) => ({ value: held[String(key)], enumerable: true, configurable: true }) }), navigator: { onLine: true, platform: "Linux" }, location: { search: "?view=chat" }, URLSearchParams, Event, console,
    setTimeout: (run: (...args: unknown[]) => void, _ms: number, ...args: unknown[]) => { timers.push(() => run(...args)); return 0; }, clearTimeout() {},
    next: { view: "chat", agents: { ada: { id: "ada", name: "Ada" }, rex: { id: "rex", name: "Rex" } } },
    need: { replying: "" }, chatScroll: { hand: false }, settings: { me: person },
    $: (id: string) => nodes[id], el: (tag: string, _cls?: string, text?: string) => Object.assign(new PageNode(page, tag.toUpperCase()), { textContent: text ?? "" }), t: (key: string) => key, toast: (text: string) => { toasts.push(text); },
    attachCount: () => 0, attachReady: () => null, renderAttach() {}, sendReply: () => null, stopReplying: () => false, render() {}, failed() {}, sideAway() {},
    getJson: () => new Promise(() => {}), postJson: (path: string, body: Record<string, unknown>) => { posts.push({ path, body }); return Promise.resolve({}); },
  });
  page.focused = node => doc.fire({ type: "focusin", target: node, defaultPrevented: false });
  Object.defineProperty(doc, "activeElement", { get: () => page.active ?? body });
  vm.runInContext(NEXT_CHAT_JS + NEXT_COMPOSER_JS + NEXT_STOP_JS, context);
  const run = (code: string) => vm.runInContext(code, context);
  run("loadThread = function () {}; renderModelNotice = drawCapture = drawChatModel = function () {}; composerCanSend = async function () { return true; }; clearChatJump = function () {}");
  run("chat.agentId = chat.loadedFor = 'ada'; syncChatComposer(chatTarget()); composerStart(); chatStart(); draftsStart(); typingStart(); draftsRestore()");
  const box = nodes["composer-text"]!, active = () => page.active;
  const press = (key: string, more: object = {}) => {
    const event: Fired & { preventDefault(): void } = { type: "keydown", key, keyCode: 0, defaultPrevented: false, preventDefault() { event.defaultPrevented = true; }, stopImmediatePropagation() {}, getModifierState: () => false, ...more };
    const at = page.active;
    at?.fire(event); doc.fire(event);
    return event;
  };
  const settle = () => { for (const due of timers.splice(0)) due(); };
  return {
    run, nodes, box, active, press, settle, posts, toasts, over, main, win, selection, room, held, page,
    /** What a browser does with a letter once keydown has been heard: it goes where the focus is by then. */
    type: (text: string) => { for (const letter of text) { press(letter); if (page.active === box) { box.value += letter; box.fire({ type: "input", defaultPrevented: false }); } } },
    click: (node: PageNode, more: object = {}) => {
      doc.fire({ type: "pointerdown", target: node, defaultPrevented: false, ...more });
      if (page.active === box && node !== box) box.blur();
      page.active = /^(BUTTON|TEXTAREA)$/.test(node.tagName) ? node : null;
      doc.fire({ type: "click", target: node, detail: 1, defaultPrevented: false, ...more });
      settle();
    },
    talkTo: (agent: string) => { run(`chat.agentId = chat.loadedFor = ${JSON.stringify(agent)}; chat.entries = []; chat.unread = []; syncChatComposer(chatTarget())`); settle(); },
    node: (tag: string, part: string) => new PageNode(page, tag, part),
  };
}
const drafts = (held: Record<string, string>) => Object.keys(held).filter(key => key.startsWith("lumen-draft:"));

test("a draft comes back after a reload, to its own conversation and its own person, and is gone once sent", async () => {
  const first = open();
  first.box.focus(); first.type("Half a thought");
  first.talkTo("rex"); first.box.focus(); first.type("给 Rex 的话");
  assert.equal(drafts(first.held).length, 2);

  const again = open({ ...first.held });
  assert.equal(again.box.value, "Half a thought");
  again.talkTo("rex"); assert.equal(again.box.value, "给 Rex 的话");

  const other = open({ ...first.held }, { principalId: "dana", role: "driver" });
  assert.equal(other.box.value, "", "another person signed in on this browser is not shown it");
  assert.equal(drafts(other.held).length, 2, "nor does their page throw it away");
  const watching = open({ ...first.held }, { principalId: "chris", role: "viewer" });
  assert.deepEqual([watching.box.value, drafts(watching.held).length], ["", 2], "a person who may only watch has a box that takes no words; theirs are kept");
  watching.run("settings.me = { principalId: 'chris', role: 'driver' }; draftsRestore()");
  assert.equal(watching.box.value, "Half a thought", "and are back once they may write again");

  await (again.run("sendMessage()") as Promise<void>);
  assert.equal(again.posts.at(-1)!.body.text, "给 Rex 的话");
  assert.deepEqual(drafts(again.held), [slot("chris", ADA)], "the one sent is gone from this browser, the other stays");
});

test("a failed send keeps the draft, and one that did arrive is let go when the conversation is read", async () => {
  const first = open();
  first.box.focus(); first.type("Book the room");
  first.run("postJson = function (path, body) { lastId = body.messageId; return new Promise(function () {}); }; var lastId = ''; sendMessage()");
  await Promise.resolve(); await Promise.resolve(); await new Promise(resolve => setImmediate(resolve));
  const id = first.run("lastId") as string;
  assert.ok(id, "it was on its way when the page went");

  const again = open({ ...first.held });
  assert.equal(again.box.value, "Book the room", "nothing says it arrived, so it is not lost");
  again.run(`draftHeard([{ kind: "text", role: "user", text: "Another", causedBy: ["other"] }])`);
  assert.equal(again.box.value, "Book the room");
  again.run(`draftHeard([{ kind: "text", role: "user", text: "Book the room", causedBy: [${JSON.stringify(id)}] }])`);
  assert.deepEqual([again.box.value, drafts(again.held)], ["", []], "it is in the conversation: not offered a second time");

  const edited = open({ ...first.held });
  edited.box.focus(); edited.type(" for Friday");
  edited.run(`draftHeard([{ kind: "text", role: "user", text: "Book the room", causedBy: [${JSON.stringify(id)}] }])`);
  assert.equal(edited.box.value, "Book the room for Friday", "what was written since is another message");

  const twice = open({ ...again.held, ...first.held });
  twice.talkTo("rex"); twice.talkTo("ada");
  const late = open({ ...twice.held }, null);
  late.run(`chat.entries = [{ kind: "text", role: "user", text: "Book the room", causedBy: [${JSON.stringify(id)}] }]; settings.me = { principalId: "chris", role: "admin" }; draftsRestore()`);
  assert.equal(late.box.value, "", "nor after a second reload, with the conversation read before the page knew the person");

  const named = open({ [slot("chris", ADA)]: kept("@Rex hello", { sending: { id: "m1", to: REX } }) });
  named.run(`draftHeard([{ causedBy: ["m1"] }])`);
  assert.equal(named.box.value, "@Rex hello", "it was for another conversation");
  named.talkTo("rex"); named.run(`draftHeard([{ causedBy: ["m1"] }])`); named.talkTo("ada");
  assert.equal(named.box.value, "", "where it was found");
});

test("a draft holds the message it quotes, and what is typed before the page knows the person is joined to it, not put in its place", () => {
  const quoted = open({ [slot("chris", ADA)]: kept("Why?", { quote: { author: "Ada", text: "Done." } }) });
  assert.deepEqual([quoted.box.value, quoted.nodes["composer-quote"]!.hidden, quoted.nodes["composer-quote-text"]!.textContent], ["Why?", false, "Done."]);
  quoted.run("clearMessageQuote()");
  assert.equal(JSON.parse(quoted.held[slot("chris", ADA)]!).quote, undefined);

  const early = open({ [slot("chris", ADA)]: kept("From yesterday") }, null);
  early.box.focus(); early.type("New");
  assert.equal(JSON.parse(early.held[slot("chris", ADA)]!).text, "From yesterday", "nothing is written over before it is known whose it is");
  early.run("settings.me = { principalId: 'chris', role: 'admin' }; draftsRestore()");
  assert.equal(early.box.value, "From yesterday\nNew");
});

test("a draft leaves this browser when it is emptied, signed out of, sent elsewhere, too old, or has no room", () => {
  const old = { [slot("chris", ADA)]: kept("Stale", { at: Date.now() - 31 * 86_400_000 }), [slot("chris", REX)]: "{not json", [slot("dana", ADA)]: kept("Dana's") };
  const page = open({ ...old });
  assert.deepEqual([page.box.value, drafts(page.held)], ["", [slot("dana", ADA)]]);

  page.box.focus(); page.type("ab");
  assert.equal(drafts(page.held).length, 2);
  page.run("draftsForget('chris')");
  assert.deepEqual(drafts(page.held), [slot("dana", ADA)], "signing out takes that person's drafts and nobody else's");

  page.type("c");
  const mine = slot("chris", ADA), now = page.held[mine]!;
  page.win.fire({ type: "storage", key: mine, oldValue: kept("other words"), newValue: null, defaultPrevented: false });
  assert.equal(page.box.value, "abc", "other words were sent in the other window");
  page.win.fire({ type: "storage", key: mine, oldValue: now, newValue: null, defaultPrevented: false });
  assert.equal(page.box.value, "", "these were");

  page.type("d"); page.room.left = false; page.type("e");
  assert.equal(page.held[mine], undefined, "an older version is not left to come back as if it were this one");
  assert.equal(page.box.value, "de", "and the box itself is not disturbed");
});

test("two windows of one person do not undo each other's draft, and another person's page does not take it over", () => {
  const one = open(), two = open(one.held); // one browser: both read and write the same slots
  const mine = slot("chris", ADA);
  one.box.focus(); one.type("From one");
  two.talkTo("rex"); two.talkTo("ada");
  assert.equal(JSON.parse(one.held[mine]!).text, "From one", "turning to another conversation and back writes nothing");
  two.win.fire({ type: "storage", key: mine, oldValue: null, newValue: one.held[mine], defaultPrevented: false });
  assert.equal(two.box.value, "From one", "an untouched box follows");
  two.box.focus(); two.type("!");
  one.box.value = "Something else"; one.win.fire({ type: "storage", key: mine, oldValue: kept("From one"), newValue: two.held[mine], defaultPrevented: false });
  assert.equal(one.box.value, "Something else", "a box with other words in it does not");

  two.held[slot("dana", ADA)] = kept("Dana's words");
  two.run("settings.me = { principalId: 'dana', role: 'viewer' }; draftsRestore(); settings.me.role = 'driver'; draftsRestore()");
  assert.equal(two.box.value, "Dana's words", "somebody else signed in: not joined to what the last person wrote");
  assert.equal(JSON.parse(two.held[slot("dana", ADA)]!).text, "Dana's words");
});

test("with an input method a draft is kept once the word is chosen, not half-spelled", () => {
  const page = open();
  page.box.focus();
  page.box.fire({ type: "compositionstart", defaultPrevented: false });
  page.box.value = "ni"; page.box.fire({ type: "input", defaultPrevented: false });
  assert.deepEqual(drafts(page.held), []);
  assert.equal(page.press("ArrowUp", { isComposing: true }).defaultPrevented, false, "Up is the candidate list's");
  page.box.value = "你"; page.box.fire({ type: "compositionend", data: "你", defaultPrevented: false });
  assert.equal(JSON.parse(page.held[slot("chris", ADA)]!).text, "你");
});

test("Up in an empty box brings back the person's last message, and is only an arrow in any other", () => {
  const page = open();
  page.run(`chat.entries = [{ kind: "text", role: "user", text: "First" }, { kind: "text", role: "user", text: "帮我改一下第二段" }, { kind: "text", role: "assistant", text: "Done." },
    { kind: "text", role: "user", text: "Yes", answers: { task: "t" } }, { kind: "text", role: "user", text: "[scheduled] digest", source: "routine" }]`);
  page.box.focus();
  for (const held of [{ shiftKey: true }, { altKey: true }, { metaKey: true }, { ctrlKey: true }]) page.press("ArrowUp", held);
  assert.equal(page.box.value, "");
  assert.equal(page.press("ArrowUp").defaultPrevented, true);
  assert.equal(page.box.value, "帮我改一下第二段", "not the agent's, an answer on a card, or a timed task's instructions");
  assert.deepEqual(page.toasts, ["ui.next.msg.editHint"]);
  assert.equal(page.press("ArrowUp").defaultPrevented, false, "now it moves the cursor");
  page.run("setChatDraft(chatTarget(), ''); need.replying = 'task'");
  assert.equal(page.press("ArrowUp").defaultPrevented, false, "a reply to a card is under way");
  page.run("need.replying = ''; chat.unread = [{ kind: 'text', role: 'user', text: 'Just queued', sending: true }]");
  page.press("ArrowUp");
  assert.equal(page.box.value, "Just queued");
  page.talkTo("rex");
  page.press("ArrowUp");
  assert.equal(page.box.value, "", "nothing was said here yet");
});

test("typing with the cursor nowhere lands in the box, whole, and keeps what was there", () => {
  const page = open();
  page.type("hello");
  assert.deepEqual([page.active() === page.box, page.box.value], [true, "hello"]);
  page.box.selectionStart = 0; page.box.selectionEnd = 5; page.box.blur();
  page.press("!");
  assert.equal(page.box.selectionStart, 5, "words left selected are not typed over");
  page.box.blur();
  page.click(page.node("BUTTON", "nav.side"));
  page.press("a");
  assert.equal(page.active(), page.box, "a button pressed with the mouse only happens to hold the focus");
});

test("typing leaves other fields, cards, dialogs, menus, shortcuts and a keyboard user's place alone", () => {
  const page = open(), stays = (what: string, key = "a", more: object = {}) => { const had = page.active(); page.press(key, more); assert.equal(page.active(), had, what); };
  for (const key of [" ", "Enter", "ArrowUp", "PageDown", "Escape", "F5", "Process", "Dead"]) stays(key, key);
  stays("⌘A", "a", { metaKey: true }); stays("Ctrl+F", "f", { ctrlKey: true }); stays("Alt+D", "d", { altKey: true }); stays("an input method's key", "n", { keyCode: 229 });

  const button = page.node("BUTTON", "main");
  button.focus(); stays("a button reached from the keyboard");
  page.click(button); page.press("Tab"); button.focus(); stays("Tab after a press");
  for (const tag of ["INPUT", "TEXTAREA", "SELECT", "IFRAME", "CANVAS", "A2UI-SURFACE"]) { page.click(button); page.node(tag, "main").focus(); stays(tag); }
  page.click(button); const option = page.node("DIV", "main"); option.role = "option"; option.focus(); stays("an option in a list");
  const rich = page.node("DIV", "main"); rich.isContentEditable = true; rich.focus(); stays("an editable block");

  page.page.active = null;
  const dialog = page.node("DIV", ""); page.over.push(dialog); stays("an open dialog or menu"); dialog.hidden = true;
  const desktop = page.node("CANVAS", ""); page.click(desktop); stays("the desktop beside the conversation"); page.click(button); page.page.active = null;
  const aside = page.node("ASIDE", ""), field = page.node("INPUT", ""); field.pane = aside;
  page.click(field); field.focus(); field.isConnected = false; field.hidden = true; page.page.active = null;
  stays("a password for the desktop whose field was drawn again"); aside.hidden = true;
  page.click(button); const answer = page.node("TEXTAREA", "main"); answer.focus(); answer.isConnected = false; page.page.active = null;
  stays("an answer whose card was drawn again"); page.click(button); page.page.active = null;
  page.main.inert = true; stays("a conversation that is covered"); page.main.inert = false;
  page.run("next.view = 'work'"); stays("another page"); page.run("next.view = 'chat'");
  page.run("settings.me = { role: 'viewer' }"); stays("a person who may only watch"); page.run("settings.me = { principalId: 'chris', role: 'admin' }");
  page.press("a");
  assert.equal(page.active(), page.box, "and with all of that gone, the box takes it");
});

test("a person who writes with an input method finds the cursor in the box before the first letter, and it stays out of the way", () => {
  const latin = open();
  latin.box.fire({ type: "compositionend", data: "é", defaultPrevented: false });
  latin.box.blur(); latin.click(latin.nodes.view!);
  assert.equal(latin.active(), null, "an accent is not an input method: nothing moves until a letter is typed");

  const uses = { "lumen-input-method": "1" }, page = open(uses), view = page.nodes.view!;
  latin.box.fire({ type: "compositionend", data: "你", defaultPrevented: false });
  assert.equal(latin.held["lumen-input-method"], "1", "seen once, it is remembered here");
  page.run(`chat.entries = [{ kind: "text", role: "user", text: "Last" }]; chat.live = { turnId: "t", executionId: "e" }`);
  page.talkTo("rex"); page.talkTo("ada");
  assert.equal(page.active(), page.box, "a conversation opens with it there");

  page.box.blur(); page.click(view);
  assert.equal(page.active(), page.box);
  page.run(`chat.entries = [{ kind: "text", role: "user", text: "Last" }]; chat.live = { turnId: "t", executionId: "e" }`);
  page.press("ArrowUp"); page.press("PageDown"); page.press(" ", { shiftKey: true });
  assert.deepEqual([page.box.value, view.scrolled], ["", -40], "they clicked in the conversation: the keys that scroll scroll it");
  page.box.value = "Not finished";
  page.press("Enter"); page.press("CapsLock"); page.press("f", { ctrlKey: true }); page.press("ArrowLeft");
  assert.equal(page.posts.some(post => post.path === "/api/prompt"), false, "Enter meant for the button they had pressed sends nothing");
  page.box.value = "";
  page.press("Escape");
  assert.deepEqual([page.active(), page.posts.filter(post => post.path === "/api/stop").length], [null, 0], "Esc gives the cursor back; it does not stop the agent");

  page.click(view); page.box.fire({ type: "input", defaultPrevented: false }); page.press("ArrowUp");
  assert.equal(page.box.value, "Last", "once they write there, it is theirs");
  page.box.value = ""; page.box.blur(); page.talkTo("rex"); page.talkTo("ada");
  page.run(`chat.entries = [{ kind: "text", role: "user", text: "Last" }]`);
  page.press("ArrowUp");
  assert.equal(page.box.value, "Last", "a conversation just opened is not being read yet: Up is the last message");

  page.box.value = ""; page.box.blur(); page.selection.isCollapsed = false; page.click(view);
  assert.equal(page.active(), null, "words selected to copy stay selected");
  page.selection.isCollapsed = true; page.selection.anchorNode = view; page.selection.anchorOffset = 3; page.click(view);
  page.selection.anchorNode = page.box; page.selection.isCollapsed = false;
  page.click(view, { shiftKey: true });
  assert.deepEqual([page.selection.anchorNode, page.selection.anchorOffset], [view, 3], "a selection from one click to the next starts at the first");

  const phone = open({ ...uses }, undefined, true); phone.click(phone.nodes.view!);
  assert.equal(phone.active(), null, "on a touch screen it would open the keyboard");
});

/** What a browser hands the box when the person pastes. */
const pasting = (text: string, files: unknown[] = []) => {
  const event = { type: "paste", defaultPrevented: false, clipboardData: { files, getData: (kind: string) => (kind === "text/plain" ? text : "") }, preventDefault() { event.defaultPrevented = true; } };
  return event;
};
const LONG = Array.from({ length: 30 }, (_, line) => `Line ${line + 1} of what was copied, with **marks** kept as they are.`).join("\n");
const OTHER = Array.from({ length: 25 }, (_, line) => `Second paste, row ${line + 1}.`).join("\n");
const pieces = (page: ReturnType<typeof open>) => page.run("JSON.stringify(pastedList(chatTarget()))") as string;
const shownPieces = (page: ReturnType<typeof open>) => page.nodes["composer-pasted"]!.kids;
const pieceButton = (page: ReturnType<typeof open>, at: number, label: string) => shownPieces(page)[at]!.kids[0]!.kids.find(kid => kid.textContent === label)!;
const click = { type: "click", defaultPrevented: false };
const keptDraft = (page: ReturnType<typeof open>) => JSON.parse(page.held[slot("chris", ADA)]!) as { text: string; pasted?: number[] };

test("a long text pasted into the box is held beside the words as a piece, and is sent whole after them (INV-4031)", async () => {
  const page = open();
  page.box.focus(); page.type("Shorten this");
  const short = pasting("a few words");
  page.box.fire(short);
  assert.deepEqual([short.defaultPrevented, pieces(page)], [false, "[]"], "a short paste is the browser's, as it always was");
  const withFile = pasting(LONG, [{ name: "shot.png" }]);
  page.box.fire(withFile);
  assert.deepEqual([withFile.defaultPrevented, pieces(page)], [false, "[]"], "a paste that carries a file is the attachments' to take");

  const long = pasting(LONG + "\n\n");
  page.box.fire(long);
  assert.equal(long.defaultPrevented, true, "a long one is not poured into the box");
  assert.equal(page.box.value, "Shorten this", "the words typed are left as they were");
  assert.equal(pieces(page), JSON.stringify([LONG]), "all of it is held, less the blank space after its last character");
  assert.equal(page.nodes["composer-pasted"]!.hidden, false);
  assert.deepEqual(shownPieces(page)[0]!.kids[0]!.kids.map(kid => kid.textContent).slice(1), ["ui.next.pasted.size", "ui.next.pasted.show", "ui.next.pasted.inline", "×"]);
  assert.equal(shownPieces(page)[0]!.kids.length, 1, "closed until asked for");
  pieceButton(page, 0, "ui.next.pasted.show").fire(click);
  assert.equal(shownPieces(page)[0]!.kids[1]!.textContent, LONG, "opened, it is read whole");

  page.type(", please");
  assert.equal(page.box.value, "Shorten this, please", "the box is still a place to write");
  page.run("chat.live = { turnId: 't1', executionId: 'e1' }");
  assert.equal(page.run("stopShown()"), false, "with a piece to send the button is Send, not Stop");
  page.run("chat.live = null");

  await (page.run("sendMessage()") as Promise<void>);
  assert.equal(page.posts.at(-1)!.body.text, "Shorten this, please\n\n" + LONG, "what is sent is the words, a blank line, and the piece to the letter");
  assert.deepEqual([page.box.value, pieces(page), page.nodes["composer-pasted"]!.hidden, drafts(page.held)], ["", "[]", true, []], "sent, nothing of it is left in the box or the browser");
});

test("each paste is a piece of its own: one is removed or edited as words without the other, and both are sent in order (INV-4031)", async () => {
  const page = open();
  page.box.focus(); page.type("Compare these");
  page.box.fire(pasting(LONG)); page.box.fire(pasting(OTHER));
  assert.equal(pieces(page), JSON.stringify([LONG, OTHER]));
  assert.equal(shownPieces(page).length, 2, "two pastes, two pieces");
  assert.deepEqual([keptDraft(page).text, keptDraft(page).pasted], ["Compare these\n\n" + LONG + "\n\n" + OTHER, [LONG.length, OTHER.length]]);

  // Thought better of: the second goes, the first stays.
  pieceButton(page, 1, "×").fire(click);
  assert.deepEqual([pieces(page), shownPieces(page).length, keptDraft(page).pasted], [JSON.stringify([LONG]), 1, [LONG.length]]);
  // Pasted again, then the first is taken out: what is left is the second.
  page.box.fire(pasting(OTHER));
  pieceButton(page, 0, "×").fire(click);
  assert.equal(pieces(page), JSON.stringify([OTHER]));

  // One put back in the box is words after the ones typed; the other is still a piece, and the whole draft is the same text.
  page.box.fire(pasting(LONG));
  const before = keptDraft(page).text;
  assert.equal(before, "Compare these\n\n" + OTHER + "\n\n" + LONG);
  pieceButton(page, 0, "ui.next.pasted.inline").fire(click);
  assert.deepEqual([page.box.value, pieces(page)], ["Compare these\n\n" + OTHER, JSON.stringify([LONG])]);
  assert.deepEqual([keptDraft(page).text, keptDraft(page).pasted], [before, [LONG.length]]);

  await (page.run("sendMessage()") as Promise<void>);
  assert.equal(page.posts.at(-1)!.body.text, before, "sent in the order it stood in");
  assert.deepEqual([pieces(page), drafts(page.held)], ["[]", []]);
});

test("pasted pieces are part of the draft: they come back after a reload and a turn to another agent, each where it was (INV-4031)", async () => {
  const first = open();
  first.box.focus(); first.type("Compare with");
  first.box.fire(pasting(LONG)); first.box.fire(pasting(OTHER));
  first.talkTo("rex");
  assert.deepEqual([first.box.value, pieces(first), first.nodes["composer-pasted"]!.hidden], ["", "[]", true], "another conversation's box does not show them");
  first.talkTo("ada");
  assert.deepEqual([first.box.value, pieces(first), first.nodes["composer-pasted"]!.hidden], ["Compare with", JSON.stringify([LONG, OTHER]), false]);

  const again = open({ ...first.held });
  assert.deepEqual([again.box.value, pieces(again)], ["Compare with", JSON.stringify([LONG, OTHER])], "a reload brings back the words and each piece");
  assert.equal(keptDraft(again).text, "Compare with\n\n" + LONG + "\n\n" + OTHER, "kept as one text, which a window that knows of no piece reads as words");

  // Lengths that do not fit the text kept with them name no pieces: all of it is words.
  for (const [text, pasted] of [["Only words here", [400]], ["Not a blank line before" + LONG, [LONG.length]], [LONG + "\n\n" + OTHER, [3, LONG.length, OTHER.length]], ["Words\n\n" + LONG, LONG.length], ["Words\n\n" + LONG, ["x"]]] as const) {
    const odd = open({ [slot("chris", ADA)]: kept(text, { pasted }) });
    assert.deepEqual([odd.box.value, pieces(odd)], [text, "[]"], JSON.stringify(pasted));
  }
  // Pieces with no words before them are a draft too, and come back as pieces.
  const alone = open();
  alone.box.fire(pasting(LONG)); alone.box.fire(pasting(OTHER));
  assert.equal(drafts(alone.held).length, 1);
  const back = open({ ...alone.held });
  assert.deepEqual([back.box.value, pieces(back)], ["", JSON.stringify([LONG, OTHER])]);
  pieceButton(back, 1, "×").fire(click); pieceButton(back, 0, "×").fire(click);
  assert.deepEqual([pieces(back), drafts(back.held)], ["[]", []], "the last one removed, the draft is gone from the browser");
  await (back.run("sendMessage()") as Promise<void>);
  assert.equal(back.posts.length, 0, "with nothing left there is nothing to send");

  // A person who may only watch pastes nothing.
  const watching = open({}, { principalId: "chris", role: "viewer" });
  const refused = pasting(LONG);
  watching.box.fire(refused);
  assert.deepEqual([refused.defaultPrevented, pieces(watching)], [false, "[]"]);
});
