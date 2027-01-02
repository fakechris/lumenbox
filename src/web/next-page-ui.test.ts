/**
 * The rebuilt page (INV-1825): that it is a page at all in both languages, that its script names no
 * element the markup lacks, and that the few decisions it makes for itself are the ones docs/99 §4 lists.
 */
import { UI_NEXT_STALL } from "../i18n/ui-next-stall.ts";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { pageRead } from "./page-read.ts";
import markdownit from "markdown-it";
import { NEXT_PAGE } from "./page-locale.ts";
import { MESSAGES, tr } from "../i18n/messages.ts";
import { nextLogic } from "./next-logic-ui.ts";
import { owedWork } from "./decisions.ts";
import { DELIVERY_BRIEF, DELIVERY_SECTIONS, deliveryLabel } from "../host/delivery-report.ts";
import { ASK_SENTENCES, askProse, askShown, splitAsk } from "../host/person-ask.ts";
import { deliveredFiles } from "../host/delivered-files.ts";
import { NEXT_AUTO_JS } from "./next-auto-ui.ts";
import { NEXT_PANEL_JS } from "./next-panel-ui.ts";
import { NEXT_FILES_JS } from "./next-files-ui.ts";
import { NEXT_SETTINGS_WORKSPACE_JS } from "./next-settings-workspace-ui.ts";
import { NEXT_SIDEBAR_COLLAPSE_JS } from "./next-sidebar-collapse-ui.ts";
import { NEXT_AGENT_CONFIG_JS } from "./next-agent-config-ui.ts";
import { NEXT_AGENT_DRAWER_JS } from "./next-agent-drawer-ui.ts";
import { NEXT_FILE_ICONS_JS } from "./next-file-icons-ui.ts";
import { NEXT_CHAT_JS } from "./next-chat-ui.ts";
import { NEXT_STORE_JS } from "./next-store-ui.ts";
import { PAGE_STORE_JS, pageStore } from "./page-store.ts";
import { NEXT_CARDS_JS } from "./next-cards-ui.ts";
import { NEXT_DOCK_JS } from "./next-dock-ui.ts";
import { NEXT_STOP_JS } from "./next-stop-ui.ts";
import { NEXT_ATTACH_JS } from "./next-attach-ui.ts";
import { NEXT_COMPOSER_JS } from "./next-composer-ui.ts";
import { NEXT_MEMBER_JS } from "./next-member-ui.ts";
import { MARKDOWN_OPTIONS } from "./markdown.ts";
import { firstScreen } from "./first-screen.ts";
import { agentTarget } from "./agent-target.ts";
import { drawFirstScreen, pageFunctions, texts, type Fake as PageFake } from "./testing/first-screen-page.ts";

/** The inline scripts of a page, in order. */
const pageScripts = (page: string): string[] => [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]!);

test("rejected model credentials stay Stuck and offer the right next step for the role (INV-2108)", () => {
  const task = { status: "doing", reading: { phase: "waiting", blocker: { kind: "model_auth_rejected", tools: [] } } };
  const calls: string[] = [];
  let admin = false;
  const modelAuthBlock = pageFunction("modelAuthBlock", {
    canOperateInstallation: () => admin, nextStateOf: nextLogic.nextStateOf, el: fakeEl, t: (key: string) => key,
    closePanel: () => calls.push("closed"), openSettingsPane: (pane: string) => calls.push(pane),
  }) as (task: unknown) => Fake | null;
  assert.equal(nextLogic.nextStateOf(task).key, "stuck");
  const member = modelAuthBlock(task)!;
  assert.deepEqual(member.kids.map(node => node.text), ["ui.wr.blocker.model_auth_rejected", "ui.next.panel.modelAuthMember"]);
  admin = true;
  const operator = modelAuthBlock(task)!;
  assert.equal(operator.kids[1]!.text, "ui.next.panel.modelAuthAdmin");
  const button = operator.kids[2]!.kids[0]!;
  assert.equal(button.text, "ui.next.composer.modelSettings");
  button.press!();
  assert.deepEqual(calls, ["closed", "model"]);
  assert.equal(modelAuthBlock({ ...task, reading: { phase: "waiting", blocker: { kind: "failed" } } }), null);
});

test("the work's process is folded to a count, and opened says what was done in words, repeats counted (INV-2742)", () => {
  const node = (tag: string, cls = "", text = "") => ({
    tag, cls, text, kids: [] as unknown[], open: false, listeners: {} as Record<string, () => void>,
    appendChild(child: unknown) { this.kids.push(child); },
    addEventListener(type: string, listener: () => void) { this.listeners[type] = listener; },
  });
  const context = vm.createContext({ el: node, t: (key: string, vars?: { n?: number }) => key + (vars?.n !== undefined ? ":" + vars.n : ""), agentName: () => "Ada",
    MSG: { "ui.next.step.failed": "failed" }, DELIVERED_WORK: "/home/box/work" });
  vm.runInContext(NEXT_PANEL_JS.replaceAll("{{@locale}}", "en"), context);
  const run = (bash: string, at: number, extra = "") => `{ agentId: "ada", name: "bash", detail: "cd /home/box/work && ${bash}", phrase: { en: "running a command (git)", zh: "运行命令(git)" }, outcome: "succeeded", startedAt: new Date(${at}).toISOString()${extra} }`;
  vm.runInContext(`panel.steps = [
    ${run("git status", 0, ', said: "Checking what changed."')}, ${run("git diff", 60000)}, ${run("git log", 120000)},
    { agentId: "ada", name: "read_file", detail: "/home/box/work/notes.md", phrase: { en: "reading notes.md" }, outcome: "failed" },
    { agentId: "ada", name: "Tasks", detail: "update", metadataUpdate: true, phrase: { en: "checking the task board" }, outcome: "failed" },
    { agentId: "ada", name: "Tasks", detail: "submit", phrase: { en: "checking the task board" }, outcome: "succeeded" },
    { agentId: "ada", name: "tool", detail: { status: "unexpected" }, outcome: "failed" }
  ]; panel.total = 7; panel.lastAt = new Date(240000).toISOString();`, context);
  type Node = ReturnType<typeof node>;
  const block = (task: string): Node => vm.runInContext("processBlock(" + task + ")", context);
  const fold = (box: Node) => box.kids.find(kid => (kid as Node).tag === "details") as Node;
  const lines = (box: Node) => ((fold(box).kids[1] as Node).kids as Node[]).map(line => (line.kids as Node[]).filter(part => part.tag !== "time").map(part => part.text).filter(Boolean).join(" | "));
  const delivered = block("{ deliverables: [{ id: 'report' }] }");
  assert.equal(fold(delivered).open, false, "the process is folded until the person opens it");
  assert.equal((fold(delivered).kids[0] as Node).text, "ui.next.panel.processSteps:7 · ui.next.panel.minutes:4", "folded, it is one line: how many steps and how long");
  assert.deepEqual(lines(delivered), [
    "Ada | Checking what changed. | ui.next.step.times:3", // what it said before the first command is the line; the two after it fold in
    "Ada | reading notes.md | ui.next.step.failed",
    "Ada | ui.next.step.metadataFailed ui.next.step.metadataDeliveryIntact",
    "Ada | checking the task board",
    "Ada | tool | ui.next.step.failed",
  ]);
  assert.doesNotMatch(JSON.stringify(delivered), /cd \/home|git status|\/home\/box\/work|\[object Object\]/, "no raw command or argument outside diagnostics");
  assert.match(JSON.stringify(block("{}")), /metadataFailed ui\.next\.step\.metadataRetry/);
  assert.match(JSON.stringify(block("{ delivery: { submitted: true } }")), /resultSubmitted.*metadataDeliveryIntact/);
  const opened = fold(block("{}")); opened.open = true; opened.listeners.toggle!();
  assert.equal(fold(block("{}")).open, true, "once opened it stays open when the panel redraws");
});

test("Files opens in the main view and downloads from the selected box", async () => {
  assert.match(NEXT_PAGE("en"), /data-nav="files">Files<\/button>/);
  const boxes = [{ id: "private", name: "Personal box" }, { id: "shared", name: "Shared box" }];
  const pending: { path: string; resolve: (listing: unknown) => void }[] = [];
  const clicks = new Map<string, () => void>();
  const node = (tag: string, cls = "", text = "") => ({
    tag, cls, text, kids: [] as unknown[], classList: { add() {} },
    appendChild(child: unknown) { this.kids.push(child); },
    addEventListener(event: string, run: () => void) {
      if (event === "click") {
        const childText = this.kids.map((child: unknown) => (child as { text?: string }).text || "").find(Boolean);
        clicks.set(text || childText || "", run);
      }
    },
    setAttribute() {},
  });
  let view = node("main");
  const context = vm.createContext({
    boxes: { list: boxes }, chat: { box: "private" }, next: { view: "files" }, boxById: (id: string) => boxes.find(box => box.id === id),
    el: node, t: (key: string) => key, bytes: (n: number) => String(n),
    getJson: (path: string) => new Promise(resolve => pending.push({ path, resolve })),
    render: () => { view = node("main"); vm.runInContext("renderFiles(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(NEXT_FILE_ICONS_JS, context);
  vm.runInContext(NEXT_FILES_JS, context);
  vm.runInContext("render()", context);
  assert.equal(pending[0]!.path, "/api/files?boxId=private");
  Object.assign(boxes[1]!, { status: "stopped", connected: false });
  vm.runInContext("readWorkFiles('shared', ''); render()", context);
  assert.equal(pending.length, 1);
  Object.assign(boxes[1]!, { status: "ready", connected: true });
  vm.runInContext("render(); render()", context);
  assert.equal(pending.length, 2, "one read on becoming ready without a manual refresh");
  assert.equal(pending[1]!.path, "/api/files?boxId=shared");
  pending[0]!.resolve({ root: "/work", path: "/work", entries: [{ name: "private.md", type: "file", size: 1 }] });
  pending[1]!.resolve({ root: "/work", path: "/work", entries: [
    { name: "one turn.md", type: "file", size: 47 },
    { name: "readme-47.txt", type: "file", size: 48 },
    { name: "picture-47.png", type: "file", size: 48 },
    { name: "letter-47.docx", type: "file", size: 49 },
    { name: "budget-47.xlsx", type: "file", size: 50 },
    { name: "slides-47.pptx", type: "file", size: 51 },
    { name: "manual-47.pdf", type: "file", size: 52 },
    { name: "sound-47.mp3", type: "file", size: 53 },
    { name: "clip-47.mp4", type: "file", size: 54 },
    { name: "bundle-47.tar.gz", type: "file", size: 55 },
    { name: "source-47.ts", type: "file", size: 56 },
    { name: "mystery-47.bin", type: "file", size: 57 },
    { name: "latest.md", type: "symlink", target_in_work: true, target_type: "file" },
    { name: "archive-link", type: "symlink", target_in_work: true, target_type: "directory" },
    { name: "outside.md", type: "symlink", target_in_work: false },
    { name: "broken.md", type: "symlink", target_in_work: false },
    { name: "unverified.md", type: "symlink" },
  ] });
  await Promise.resolve();
  assert.doesNotMatch(JSON.stringify(view), /private\.md/);
  assert.match(JSON.stringify(view), /one turn.md.*\/api\/file\?boxId=shared&path=%2Fwork%2Fone%20turn.md/);
  assert.match(JSON.stringify(view), /latest\.md.*\/api\/file\?boxId=shared&path=%2Fwork%2Flatest\.md/);
  assert.doesNotMatch(JSON.stringify(view), /(?:outside|broken|unverified)\.md/);
  assert.doesNotMatch(JSON.stringify(view), /\/api\/file\?boxId=shared&path=%2Fwork%2Farchive-link/);
  const fileList = JSON.stringify(view);
  assert.ok(clicks.has("archive-link/"), "an in-root directory alias is a folder button, not a download");
  clicks.get("archive-link/")!();
  assert.equal(pending[2]!.path, "/api/files?boxId=shared&dir=%2Fwork%2Farchive-link");
  for (const kind of ["directory", "markdown", "image", "document", "spreadsheet", "presentation", "pdf", "audio", "video", "archive", "code", "text", "generic"]) {
    assert.match(fileList, new RegExp("file-type-icon--" + kind), "standalone Files draws the " + kind + " icon");
  }
  const documentIcon = vm.runInContext("fileTypeIcon('letter-47.docx', 'file').innerHTML", context) as string;
  const genericIcon = vm.runInContext("fileTypeIcon('mystery-47.bin', 'file').innerHTML", context) as string;
  assert.match(documentIcon, /M5\.2 7\.5h5\.6/, "documents retain a lined page icon");
  assert.match(genericIcon, /<circle cx="8" cy="8" r="6\.3"\/>/, "unknown formats use a circled question mark");
  assert.notEqual(documentIcon, genericIcon, "documents and unknown formats are visually distinct");
  const kindOf = (name: string, type: string) => vm.runInContext("fileTypeKind(" + JSON.stringify(name) + ", " + JSON.stringify(type) + ")", context);
  assert.deepEqual([
    kindOf("guide-47.markdown", "file"), kindOf("image-47.avif", "file"), kindOf("letter-47.odt", "file"),
    kindOf("budget-47.tsv", "file"), kindOf("deck-47.key", "file"), kindOf("manual-47.pdf", "file"),
    kindOf("sound-47.wav", "file"), kindOf("clip-47.webm", "file"), kindOf("archive-47.7z", "file"),
    kindOf("source-47.rs", "file"), kindOf("readme-47.txt", "file"), kindOf("unknown-47.bin", "file"), kindOf("directory-47.md", "directory"),
  ], ["markdown", "image", "document", "spreadsheet", "presentation", "pdf", "audio", "video", "archive", "code", "text", "generic", "directory"]);
});

test("automation refresh shows discovery, ignores an old response and renders the new paused routine", async () => {
  const pending: { resolve: (got: unknown) => void; reject: (error: Error) => void }[] = [];
  const settings = { routines: null as unknown };
  const errors: Error[] = [];
  const node = (tag: string, cls = "", text = "") => ({
    tag, cls, text, kids: [] as unknown[],
    appendChild(child: unknown) { this.kids.push(child); }, addEventListener() {},
  });
  let view = node("main");
  const context = vm.createContext({
    setTimeout: () => 1, clearTimeout: () => {},
    settings, boxes: { state: { connected: false } }, next: { view: "auto" }, el: node, t: (key: string) => key, initial: () => "N",
    getJson: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    failed: (error: Error) => errors.push(error),
    render: () => { view = node("main"); vm.runInContext("renderAuto(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(NEXT_AUTO_JS, context);
  vm.runInContext("render()", context);
  assert.match(JSON.stringify(view), /ui.next.auto.reading/);
  vm.runInContext("render(); render()", context);
  assert.equal(pending.length, 1, "redrawing the same view does not retire the outstanding first read");
  vm.runInContext("reloadAuto()", context);
  pending[1]!.resolve({ schedules: [{ slug: "new-routine", name: "New routine", paused: true, boxId: "mine" }],
    routineTargets: [{ id: "assistant", name: "Assistant", boxId: "mine" }] });
  await Promise.resolve();
  pending[0]!.resolve({ schedules: [] });
  await Promise.resolve();
  assert.match(JSON.stringify(view), /New routine/);
  assert.match(JSON.stringify(view), /ui.next.auto.paused/);
  assert.match(JSON.stringify(view), /ui.next.auto.new/);
  assert.doesNotMatch(JSON.stringify(view), /ui.auto.needsComputer/);
  vm.runInContext("reloadAuto()", context);
  pending[2]!.resolve({ schedules: [] });
  await Promise.resolve();
  assert.match(JSON.stringify(view), /ui.next.auto.empty/);
  vm.runInContext("reloadAuto()", context);
  pending[3]!.reject(new Error("offline"));
  await Promise.resolve();
  assert.equal(errors[0]?.message, "offline");
  const next = { view: "chat" };
  settings.routines = [];
  const select = pageFunction("selectView", { next, settings, invalidateAuto: () => vm.runInContext("invalidateAuto()", context) });
  select("auto");
  assert.equal(settings.routines, null, "opening Automations discards the cached empty list from before the write");
  settings.routines = [];
  const boxes = {};
  const install = pageFunction("installBoxes", { boxes, next, settings, invalidateAuto: () => vm.runInContext("invalidateAuto()", context) });
  install([{ boxes: [{ id: "mine", connected: true }] }, {}, {}]);
  assert.equal(settings.routines, null, "a box reconnect refreshes Automations even while it is open");
});

test("automation creation guides an offline user to Computers and preserves the draft until a retry succeeds", async () => {
  class Node {
    kids: Node[] = [];
    events = new Map<string, () => void>();
    style = {};
    value = "";
    hidden = false;
    constructor(readonly tag: string, readonly text = "") {}
    appendChild(child: Node) { this.kids.push(child); }
    addEventListener(event: string, run: () => void) { this.events.set(event, run); }
    setAttribute() {}
    find(text: string): Node | undefined {
      if (this.text === text) return this;
      for (const child of this.kids) { const found = child.find(text); if (found) return found; }
    }
    click() { this.events.get("click")!(); }
  }
  const settings = { routines: [], runnerAgents: ["Ada"] }, next = { view: "auto" };
  const boxes = { state: { connected: false } };
  const connectionError = Object.assign(new Error("No box is connected"), { data: { code: "no-box" } });
  const payloads: unknown[] = [];
  let view = new Node("main");
  const context = vm.createContext({
    setTimeout: () => 1, clearTimeout: () => {},
    settings, boxes, next, t: String,
    el: (tag: string, _cls: string, text: string) => new Node(tag, text),
    field: (text: string, value: string) => {
      const label = new Node("label", text), input = new Node("input");
      input.value = value; label.appendChild(input); return { label, input };
    },
    navigateView: (view: string) => { next.view = view; },
    getJson: async () => ({ schedules: [] }),
    postJson: async (path: string, body: unknown) => {
      assert.equal(path, "/api/automations");
      payloads.push(JSON.parse(JSON.stringify(body)));
      if (!boxes.state.connected) throw connectionError;
      return { slug: "morning-report" };
    },
    render: () => { view = new Node("main"); vm.runInContext("renderAuto(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(NEXT_AUTO_JS, context);
  const render = () => vm.runInContext("render()", context);
  const control = (key: string) => view.find("ui.next.auto." + key)!.kids[0]!;
  render();
  assert.equal(view.find("ui.next.auto.new"), undefined);
  assert.ok(view.find("ui.auto.needsComputer"));
  view.find("ui.auto.openComputers")!.click();
  assert.equal(next.view, "boxes");

  boxes.state.connected = true; next.view = "auto"; render();
  view.find("ui.next.auto.new")!.click();
  control("name").value = "Morning report";
  control("what").value = "Summarize yesterday’s work.";
  control("who").value = "Ada";
  control("starts").value = "message";
  control("match").value = "morning report";
  view.kids[0]!.events.get("change")!();
  boxes.state.connected = false;
  view.find("ui.next.member.create")!.click();
  await Promise.resolve();
  assert.ok(view.find("ui.auto.computerLost"));
  assert.ok(view.find("ui.auto.computerRetry"));
  view.find("ui.auto.openComputers")!.click();
  assert.equal(next.view, "boxes");

  boxes.state.connected = true; next.view = "auto"; render();
  assert.equal(control("name").value, "Morning report");
  assert.equal(control("what").value, "Summarize yesterday’s work.");
  assert.equal(control("who").value, "Ada");
  assert.equal(control("starts").value, "message");
  assert.equal(control("match").value, "morning report");
  assert.equal(view.find("ui.next.auto.match")!.hidden, false);
  view.find("ui.next.member.create")!.click();
  await Promise.resolve();
  await Promise.resolve();
  const payload = { name: "Morning report", body: "Summarize yesterday’s work.", triggerType: "message", match: "morning report", agent: "Ada" };
  assert.deepEqual(payloads, [payload, payload]);
  assert.ok(view.find("ui.next.auto.new"));
  assert.equal(view.find("ui.auto.computerLost"), undefined);
});

test("member Automations receives connected personal targets from a read made for the timed tasks tab", async () => {
  const settings = { routines: null, runnerAgents: [] }, auto = { read: 0, targets: undefined };
  const screen2 = {};
  const target = { id: "jo-assistant", boxId: "jo-box", name: "Assistant" };
  const installAutomations = pageFunction("installAutomations", { settings, auto });
  const read = pageFunction("sideRoutinesRead", {
    settings, auto, screen2, installAutomations, getJson: async () => ({ routineTargets: [target], schedules: [] }), renderScreen() {},
  });
  read({ id: target.id });
  await Promise.resolve();
  assert.deepEqual(auto.targets, [target]);
});

test("routine editor does not offer Anyone in an installation sandbox outside the member's reach", () => {
  const options: { text: string; value: string }[] = [], selects: { value: string }[] = [];
  let submit!: () => void, at: { value: string } | undefined, saved: Record<string, string> | undefined;
  const node = (tag: string, _cls = "", text = "") => {
    const item = { value: "", text, hidden: false, style: {}, appendChild() {}, addEventListener() {} };
    if (tag === "option") options.push(item);
    if (tag === "select") selects.push(item);
    if (text === "ui.next.member.create") Object.assign(item, { addEventListener: (_: string, action: () => void) => { submit = action; } });
    return item;
  };
  const context = vm.createContext({
    settings: { me: { homeAgentId: "jo-assistant" } }, boxes: { state: { connected: true } }, el: node, t: String,
    field: (label: string) => {
      const input = node("input");
      if (label === "ui.next.auto.onceAt") at = input;
      return { input, label: node("label") };
    },
    postJson: (_url: string, body: Record<string,string>) => { saved = body; return new Promise(() => {}); },
  });
  vm.runInContext(NEXT_AUTO_JS, context);
  vm.runInContext(`Object.assign(auto, {
    draft: {}, home: "installation", places: [{ id: "jo-box", name: "Jo's sandbox" }],
    targets: [{ id: "other", boxId: "jo-box", name: "Other" }, { id: "jo-assistant", boxId: "jo-box", name: "Assistant" }],
  }); autoForm()`, context);
  assert.ok(!options.some(item => item.text === "ui.next.auto.anyone"));
  assert.equal(selects[0]?.value, "jo-assistant");
  selects[2]!.value = "once";
  at!.value = "2099-01-01T10:00";
  submit();
  assert.equal(saved?.schedule, "@at " + new Date(at!.value).toISOString());
  assert.equal(saved?.agentId, "jo-assistant");
});

const row = (phase: string, blocker?: string, status = "doing") => ({ status, reading: { phase, ...(blocker ? { blocker: { kind: blocker } } : {}) } });

test("the page fills in both languages, and its script parses", () => {
  for (const locale of ["zh", "en"] as const) {
    const page = NEXT_PAGE(locale);
    assert.doesNotMatch(page, /\{\{/, "no unfilled word");
    const scripts = pageScripts(page);
    assert.ok(scripts.length >= 2, "the theme script and the page script");
    for (const script of scripts) assert.doesNotThrow(() => new vm.Script(script), "each page script is valid JavaScript");
  }
  assert.match(NEXT_PAGE("zh"), /全部工作/);
  assert.match(NEXT_PAGE("en"), /All work/);
});

test("no function is declared twice in the page script: the second would silently replace the first for every caller", () => {
  const script = pageScripts(NEXT_PAGE("en")).join("\n");
  // Top-level declarations only: a nested helper may share a name with another module's nested one.
  const names = [...script.matchAll(/^function ([A-Za-z_$][\w$]*)\(/gm)].map(match => match[1]!);
  const twice = names.filter((name, index) => names.indexOf(name) !== index);
  assert.deepEqual([...new Set(twice)], []);
});

test("every element the script looks up by id is in the markup", () => {
  const page = NEXT_PAGE("en");
  const ids = new Set([...page.matchAll(/\$\("([a-z-]+)"\)/g)].map(match => match[1]!));
  assert.ok(ids.size > 5);
  for (const id of ids) assert.match(page, new RegExp(`id="${id}"`), `#${id}`);
});

test("one word per row: whose move it is decides the word (docs/99 §4)", () => {
  const word = (phase: string, blocker?: string, status?: string) => nextLogic.nextStateOf(row(phase, blocker, status)).key;
  const manual = { ...row("queued"), status: "open", origin: { kind: "user" }, assigneeId: "a" };
  assert.equal(nextLogic.nextStateOf(manual).key, "assigned");
  assert.equal(nextLogic.nextStateOf({ ...manual, workRoot: { id: "root" } }).key, "queued");
  assert.equal(word("working"), "running");
  assert.equal(word("review"), "review");
  assert.equal(word("needs", "confirmation"), "answer");
  // The stage says an answered request is the member's move (queued), so the page corrects nothing (INV-3423).
  assert.equal(nextLogic.nextStateOf({ ...row("queued"), status: "blocked", receipt: { what: "answered" } }).key, "answered", "answered and not yet moved on: its move, not still \"needs your answer\" beside the Answered line");
  assert.equal(nextLogic.nextStateOf({ ...row("needs"), status: "blocked", receipt: { what: "answered", taken: true } }).key, "stuck", "the turn given the answer did not run to its end: not theirs to answer again");
  assert.equal(nextLogic.nextGroupOf("answered"), "running");
  // Done, and what still ran stopped by a person: both said, and it sits with the finished work (INV-3294).
  assert.equal(nextLogic.nextStateOf({ ...row("ended"), work: { phase: "cancelled" } }).key, "doneStopped");
  assert.equal(nextLogic.nextStateOf({ ...row("ended"), work: { phase: "answered" } }).key, "done");
  assert.equal(nextLogic.nextGroupOf("doneStopped"), "done");
  assert.equal(word("needs", "capability"), "stuck", "a missing tool is not a question for the person");
  assert.equal(word("waiting", "failed"), "stuck");
  assert.equal(word("waiting", "execution", "doing"), "waiting", "never imply an unregistered wake is running");
  assert.equal(word("needs", "handoff", "doing"), "handoff");
  assert.equal(word("waiting", "scheduled", "doing"), "waiting");
  assert.equal(word("waiting", "plan", "doing"), "running", "between two slices of its own it is still being worked on");
  assert.equal(word("waiting", "dependency"), "waiting");
  const paused = { ...row("needs", "plan"), reading: { phase: "needs", pausedReason: "continuations" as const }, choice: { options: ["continue"] } };
  assert.equal(nextLogic.nextStateOf(paused).key, "paused", "a reached limit takes precedence over an unfinished plan");
  assert.equal(nextLogic.nextGroupOf("paused", true), "others", "a limit reached is not a question to answer");
  assert.equal(nextLogic.nextNeedOf(paused), undefined);
  assert.equal(word("ended"), "done");
  assert.equal(word("dropped"), "stopped");
});

test("every word has a section, and the inbox sorts by what the person must do", () => {
  for (const key of ["running", "queued", "checking", "waiting", "answer", "stuck", "proposal", "review", "done", "stopped"]) {
    assert.ok(["running", "others", "done"].includes(nextLogic.nextGroupOf(key)), key);
    assert.equal(nextLogic.nextGroupOf(key, true), "you", `${key}: what waits on the person looking is theirs, whatever its word`);
  }
  // Needing a person is not needing this one (INV-2773): stuck, a question or a result nobody owes here is somebody else's.
  assert.deepEqual(["stuck", "answer", "review"].map(key => nextLogic.nextGroupOf(key)), ["others", "others", "others"]);
  const rows = [{ id: "t1", status: "blocked", reading: { phase: "needs" } }, { id: "t2", status: "blocked", reading: { phase: "needs" } }, { id: "t3", status: "doing", reading: { phase: "working" } }];
  const groups = nextLogic.nextWorkGroups(rows, [{ ref: "c:main", tasks: ["t3"] }, { ref: "t1" }]);
  assert.deepEqual([groups.you!.map(row => row.id), groups.others!.map(row => row.id)], [["t1", "t3"], ["t2"]], "a question asked on running work makes it theirs too");
  assert.equal(nextLogic.nextInboxGroupOf("approval"), "approve");
  assert.equal(nextLogic.nextInboxGroupOf("question"), "answer");
  assert.equal(nextLogic.nextInboxGroupOf("review"), "review");
  assert.equal(nextLogic.nextInboxGroupOf("undeliverable"), "stuck");
  assert.equal(nextLogic.nextInboxGroupOf("nudged"), "other");
});

test("work that does not wait on you is listed by what it does wait on, and what was set aside long ago is folded (INV-3242)", () => {
  const now = Date.parse("2026-12-17T00:00:00Z"), day = 24 * 60 * 60 * 1000;
  const iso = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();
  // Rows as the page has them: paused at a limit, left with no continuation, or needing somebody.
  const row = (id: string, how: "paused" | "handoff" | "answer" | "stuck", updatedAt?: string) => ({ id, status: "blocked", ...(updatedAt ? { updatedAt } : {}),
    reading: how === "paused" ? { phase: "waiting", pausedReason: "continuations" as const } : how === "handoff" ? { phase: "waiting", blocker: { kind: "handoff" } }
      : how === "stuck" ? { phase: "waiting", blocker: { kind: "failed" } } : { phase: "needs" } });
  const sections = nextLogic.nextWorkSections({ running: [row("r", "stuck")], you: [row("y", "answer")], done: [row("d", "answer")], others: [
    row("ask", "answer", iso(30)), row("stuck", "stuck", iso(1)), row("paused-new", "paused", iso(2)), row("handoff-old", "handoff", iso(8)), row("paused-old", "paused", iso(9)), row("paused-undated", "paused"),
  ] }, now);
  const ids = (name: string) => sections[name]!.map(item => item.id);
  assert.deepEqual(ids("waitingElse"), ["ask", "stuck"], "needing somebody else is not being set aside, however old");
  assert.deepEqual(ids("shelved"), ["paused-new", "paused-undated"], "set aside lately; a row with no date is never folded away");
  assert.deepEqual(ids("older"), ["handoff-old", "paused-old"]);
  assert.deepEqual([ids("running"), ids("you"), ids("done")], [["r"], ["y"], ["d"]]);
  const page = NEXT_PAGE("zh");
  assert.doesNotMatch(page, /不在等你/, "a group is named for what it is");
  for (const key of ["ui.next.group.waitingElse", "ui.next.group.shelved", "ui.next.work.older", "ui.next.panel.sliceOver", "ui.next.panel.pausedHow"]) {
    for (const lang of ["zh", "en"] as const) assert.notEqual(tr(key, lang, { n: "1", max: "31" }), key);
  }
  assert.equal(tr("ui.next.panel.sliceOver", "zh", { max: "31" }), "已达运行上限（31 轮）");
});

test("progress is shown only where something was counted, and never from a stale or verifying source", () => {
  assert.equal(nextLogic.nextProgressOf(undefined), undefined);
  assert.equal(nextLogic.nextProgressOf({ sources: [{ processed: 3, stale: true, total: 70 }] }), undefined);
  assert.equal(nextLogic.nextProgressOf({ sources: [{ processed: 8, total: 70, source: "independent-verifier" }] }), undefined);
  assert.deepEqual(nextLogic.nextProgressOf({ sources: [{ processed: 41, total: 70, source: "agent-reported" }] }), { done: 41, total: 70 });
  assert.deepEqual(nextLogic.nextAgo(new Date(Date.now() - 5 * 60_000).toISOString(), Date.now()), { key: "minutes", n: 5 });
});

test("message time has a live relative label, an accessible exact local time, and no invented legacy value", () => {
  const translate = (key: string, vars?: { n?: number }) => `${key}:${vars?.n ?? ""}`;
  const renderTime = pageFunction("messageTime", { el: fakeEl, t: translate, nextAgo: nextLogic.nextAgo, document: { documentElement: { lang: "en" } } });
  const at = new Date(Date.now() - 5 * 60_000).toISOString();
  const rendered = renderTime(at) as Fake;
  const summary = rendered.kids[0]!, relative = summary.kids[0]!, exact = rendered.kids[1]!;
  assert.match(relative.text, /^ui\.next\.time\./);
  assert.equal(relative.attrs.datetime, at);
  assert.ok(relative.attrs.title, "precise local date and time is available on the time element");
  assert.equal(summary.attrs["aria-label"], `${relative.text}, ${relative.attrs.title}`);
  assert.equal(exact.text, relative.attrs.title, "the details disclosure exposes the exact local time when opened");
  assert.equal(renderTime(undefined), null);
  assert.equal(renderTime("not-a-date"), null);

  const refreshed = fakeEl("time", "msg-time-relative"), timeSummary = fakeEl("summary", "msg-time-summary");
  const fixedAt = "2026-12-03T10:00:00.000Z";
  refreshed.setAttribute("datetime", fixedAt);
  refreshed.setAttribute("title", "Dec 3, 2026, 10:00:00 AM UTC");
  refreshed.title = refreshed.attrs.title;
  timeSummary.appendChild(refreshed);
  const refresh = pageFunction("refreshMessageTimes", {
    document: { querySelectorAll: () => [refreshed] }, next: { view: "chat" }, t: translate, nextAgo: nextLogic.nextAgo,
  });
  refresh(Date.parse("2026-12-03T10:05:00.000Z"));
  assert.equal((refreshed as Fake & { textContent: string }).textContent, "ui.next.time.minutes:5");
  assert.equal(timeSummary.attrs["aria-label"], `ui.next.time.minutes:5, ${refreshed.attrs.title}`);
});

test("a redraw preserves only the opened and focused message's time disclosure", () => {
  type Disclosure = Fake & { open: boolean; parentNode?: Disclosure };
  type View = { querySelectorAll(selector: string): Fake[]; contains(node: Fake): boolean };
  let active: Fake | null = null;
  const document = { get activeElement() { return active; } };
  const renderTime = pageFunction("messageTime", {
    el: fakeEl, t: () => "5 minutes ago", nextAgo: () => ({ key: "minutes", n: 5 }),
    document: { documentElement: { lang: "en" } },
  }) as (at: string, entry: unknown) => Disclosure;
  const foldKey = pageFunction("foldKey", {}) as (summary: Fake & { parentNode: Disclosure }) => string;
  const keepEdits = pageFunction("keepEdits", { document, eachField: () => {}, foldKey }) as (view: View) => { open: Set<string> };
  const restoreEdits = pageFunction("restoreEdits", { document, eachField: () => {}, foldKey }) as (view: View, kept: { open: Set<string> }) => void;
  const at = "2026-12-03T10:00:00.000Z";
  // INV-2681: one message is drawn from three sources in turn — the page's own copy while it is sent, the queue's entry
  // while it waits unread, the record's once a turn took it in — and its fold is the same fold in all of them.
  const entryA = { role: "user", sending: true, causedBy: ["message-a"], messageId: "message-a", messageAt: at, at: "2026-12-03T09:59:59.900Z", text: "A" };
  const queuedA = { role: "user", unread: true, causedBy: ["message-a"], messageAt: at, text: "A" };
  const recordedA = { role: "user", causedBy: ["message-a"], turnId: "turn-1", executionId: "run-1", textThrough: 124, messageAt: at, at: "2026-12-03T10:00:04.000Z", text: "A" };
  const entryB = { role: "user", causedBy: ["message-b"], at, text: "B" };
  const attachSummary = (details: Disclosure[]) => details.forEach(detail => {
    const summary = detail.kids[0] as Fake & { textContent: string; parentNode: Disclosure };
    summary.textContent = summary.kids[0]!.text;
    summary.parentNode = detail;
  });
  const view = (details: Disclosure[]): View => ({
    querySelectorAll(selector) {
      const selected = selector.includes("[open]") ? details.filter(detail => detail.open) : details;
      return selected.map(detail => detail.kids[0]!);
    },
    contains(node) { return details.some(detail => detail.kids[0] === node); },
  });
  const oldA = renderTime(at, entryA), oldB = renderTime(at, entryB);
  oldA.open = true; oldB.open = false; attachSummary([oldA, oldB]);
  const oldSummary = oldA.kids[0] as Fake & { focus: () => void };
  Object.assign(oldSummary, { parentNode: oldA, focus: () => { active = oldSummary; } });
  active = oldSummary;
  assert.equal(oldA.kids[0]!.kids[0]!.text, oldB.kids[0]!.kids[0]!.text, "two messages can share a relative-age label");
  const kept = keepEdits(view([oldA, oldB]));
  assert.equal(renderTime(at, queuedA).dataset.foldKey, oldA.dataset.foldKey, "waiting unread, it is the fold it was while it was sent");
  const newA = renderTime(at, recordedA), newB = renderTime(at, entryB);
  newA.open = false; newB.open = false; attachSummary([newA, newB]);
  const newSummary = newA.kids[0] as Fake & { focus: () => void };
  Object.assign(newSummary, { parentNode: newA, focus: () => { active = newSummary; } });
  restoreEdits(view([newA, newB]), kept);
  assert.deepEqual([newA.open, newB.open], [true, false]);
  assert.equal(active, newSummary, "keyboard focus follows the same message's time disclosure across a redraw, taken in since");
  const reply = { role: "assistant", causedBy: ["message-a"], turnId: "turn-1", executionId: "run-1", messageAt: at };
  assert.notEqual(renderTime(at, { ...reply, textThrough: 10 }).dataset.foldKey, renderTime(at, { ...reply, textThrough: 20 }).dataset.foldKey, "two things the agent said in one turn stay two folds");
});

test("relative message age refreshes immediately when a hidden document becomes visible", () => {
  const refreshed: number[] = [], refresh = (now: number) => refreshed.push(now);
  const hidden = pageFunction("refreshVisibleMessageTimes", { document: { hidden: true }, refreshMessageTimes: refresh, Date: { now: () => 123 } });
  hidden();
  assert.deepEqual(refreshed, [], "a hidden page does not refresh on its visibility event");
  const visible = pageFunction("refreshVisibleMessageTimes", { document: { hidden: false }, refreshMessageTimes: refresh, Date: { now: () => 456 } });
  visible();
  assert.deepEqual(refreshed, [456], "returning to the page refreshes relative age immediately");
});

test("old preferences expire and every bookmark opens the current UI in place", async () => {
  const { pageChoice } = await import("./page-locale.ts");
  for (const path of ["/", "/?ui=classic", "/?ui=classic&once=1&task=t1", "/?ui=next", "/?import=abc"]) {
    const url = new URL(path, "http://127.0.0.1");
    for (const cookie of ["", "other=x; lumen-ui=classic", "lumen-ui=next"]) {
      const choice = pageChoice({ headers: { cookie } } as never, url);
      assert.equal(choice.page, NEXT_PAGE);
      assert.equal(choice.remember, cookie ? "lumen-ui=; Path=/; Max-Age=0; SameSite=Lax" : undefined);
      assert.equal(url.pathname + url.search, path);
    }
  }
  assert.doesNotMatch(NEXT_PAGE("en"), /href="[^"]*ui=classic/);
});

/** A stand-in for a page element: what was put in it, what it was told, and what a press on it runs. */
interface Fake {
  cls: string; text: string; kids: Fake[]; childNodes: Fake[]; dataset: Record<string, string>; attrs: Record<string, string>; value: string; placeholder?: string; href?: string; press?: () => void; swapped?: Fake;
  title?: string; more?: Fake; parentElement?: Fake; // a button's title (what pressing it does); a card's folded part (next-dock-ui.ts cardMore)
  appendChild(kid: Fake): void; addEventListener(name: string, run: () => void): void; setAttribute(name: string, value: string): void; getAttribute(name: string): string | null; replaceWith(other: Fake): void;
}
const fakeEl = (_tag: string, cls = "", text = ""): Fake => {
  const kids: Fake[] = [];
  const node: Fake = {
    cls, text, kids, childNodes: kids, dataset: {}, attrs: {}, value: "",
    appendChild(kid) { kids.push(kid); kid.parentElement = node; }, addEventListener(_name, run) { node.press = run; }, setAttribute(name, value) { node.attrs[name] = value; }, getAttribute(name) { return node.attrs[name] ?? null; }, replaceWith(other) { node.swapped = other; },
  };
  return node;
};
/** Just enough of the DOM for a rendered message: text and element nodes, siblings, classes, and the HTML they make. */
class Dom {
  childNodes: Dom[] = []; parentNode: Dom | null = null; nodeValue: string; href?: string;
  private classes: string[];
  constructor(readonly tagName: string, kids: Dom[] | string = [], cls = "") {
    this.nodeValue = typeof kids === "string" ? kids : "";
    this.classes = cls ? cls.split(" ") : [];
    if (typeof kids !== "string") for (const kid of kids) this.appendChild(kid);
  }
  get nodeType() { return this.tagName === "#text" ? 3 : 1; }
  get firstChild(): Dom | null { return this.childNodes[0] ?? null; }
  get nextSibling(): Dom | null { const at = this.parentNode ? this.parentNode.childNodes.indexOf(this) : -1; return at >= 0 ? this.parentNode!.childNodes[at + 1] ?? null : null; }
  get classList() { return { add: (name: string) => { if (!this.classes.includes(name)) this.classes.push(name); } }; }
  get textContent(): string { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map(kid => kid.textContent).join(""); }
  appendChild(kid: Dom) { kid.parentNode = this; this.childNodes.push(kid); return kid; }
  insertBefore(kid: Dom, before: Dom | null) { kid.parentNode = this; const at = before ? this.childNodes.indexOf(before) : -1; this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, kid); return kid; }
  querySelectorAll(name: string): Dom[] { return this.childNodes.flatMap(kid => (kid.nodeType === 1 ? [...(kid.tagName === name ? [kid] : []), ...kid.querySelectorAll(name)] : [])); }
  html(): string {
    if (this.nodeType === 3) return this.nodeValue;
    const attrs = (this.classes.length ? ` class="${this.classes.join(" ")}"` : "") + (this.href ? ` href="${this.href}"` : "");
    return `<${this.tagName}${attrs}>${this.childNodes.map(kid => kid.html()).join("")}</${this.tagName}>`;
  }
}
/** A card's own parts and, after them, what it folds behind "Show more" in the entry above the box (INV-2422). */
const seen = (card: Fake): Fake[] => [...card.kids, ...(card.more?.kids ?? [])];
const cardMore = pageFunction("cardMore", { el: fakeEl }), kept = pageFunction("kept", {});
/** The page's one rule for a split button's menu (next-split-menu-ui.ts); closing the other menus is the test's to watch. */
const wireSplit = (closeSplitMenus: () => void = () => {}) => pageFunction("wireSplitMenu", { closeSplitMenus, placeSplitMenu: () => {} });

test("the working line says what the tool is doing in the reader's language, never the phrase object", async () => {
  const f = chatComposerTest();
  f.context.render = () => {};
  f.context.ownTurn = () => true;
  const say = (event: Record<string, unknown>) => { vm.runInContext("chatEvent", f.context)({ agentId: "ada", conversation: "main", ...event }); return (f.chat.live as { doing: unknown }).doing; };
  say({ type: "turn_started" });
  const doing = say({ type: "tool_start", tool: "Bash", phrase: { en: "running a command (python)", zh: "正在运行命令（python）" } });
  assert.equal(typeof doing, "string", "the server sends the phrase in both languages; the page shows one of them");
  assert.ok(doing === "running a command (python)" || doing === "正在运行命令（python）");
  assert.equal(say({ type: "tool_start", tool: "Bash" }), "Bash", "no phrase: the tool's name");
  // INV-2398: a page opened mid-turn says the step it is on, as the live line did, not "working"; a step in another conversation is not this one's.
  const doingNow = pageFunction("doingNow", { chat: { conversation: "main" } }) as (agent: unknown) => string;
  const on = (conversation: string) => ({ facts: { doing: { conversation, phrase: { en: "running a command (python)", zh: "运行命令(python)" } } } });
  assert.deepEqual([doingNow(on("main")), doingNow(on("goal-3")), doingNow({ facts: {} })], ["running a command (python)", "", ""]);
  // INV-2568: the line is a state, not a link — a step is said as going on ("正在查看后台任务…"); the host's own sentences are said as they are.
  const line = (live: Record<string, unknown>) => (pageFunction("liveBarText", { chat: { live }, chatStopping: () => false, ownTurn: () => true, t: (key: string, values?: Record<string, string>) => tr(key, "zh", values) }) as (agent: unknown) => string)({ name: "Ada" });
  assert.deepEqual([line({ doing: "查看后台任务", step: true }), line({ doing: "连接出了点问题，正在重试（第2次）", step: false })], ["正在查看后台任务…", "连接出了点问题，正在重试（第2次）"]);
  assert.equal((f.chat.live as { step?: boolean }).step, true, "a tool's step is marked as one");
  // INV-2380: what it said before a step stayed on screen only until the step began, then came back when the turn ended.
  vm.runInContext("chatEvent", f.context)({ agentId: "ada", conversation: "main", type: "text", delta: "能建。我先看一下任务板。" });
  say({ type: "tool_start", tool: "Tasks" });
  // INV-2495: it was kept beside the record and drawn after all of it, so a message sent below it stood above it once the record
  // was read again. It is now an entry where it was said, as the record has it (transcript.ts `live`), and drawn as said.
  const said = (f.chat.entries as Array<Record<string, unknown>>).at(-1);
  assert.deepEqual(said && [said.text, said.aside, said.live], ["能建。我先看一下任务板。", true, true], "in the thread where it was said, as the record holds it");
  const { toDisplayEntries } = await import("./transcript.ts");
  const recorded = toDisplayEntries([{ role: "user", text: "你可以创建agent吗", fromPerson: true, at: "t" }, { role: "assistant", kind: "blocks", at: "t", blocks: [{ type: "text", text: "先看参数。" }, { type: "tool_use", id: "1", name: "Tasks", input: {} }] },
    { role: "user", kind: "results", at: "t", blocks: [{ type: "tool_result", tool_use_id: "1", content: "ok" }] }, { role: "assistant", kind: "blocks", at: "t", blocks: [{ type: "text", text: "能建。我先看一下任务板。" }, { type: "tool_use", id: "2", name: "Tasks", input: {} }] }] as never, []);
  assert.deepEqual(recorded.filter(entry => entry.kind === "text").map(entry => [entry.text, (entry as { live?: true }).live ?? (entry as { opening?: true }).opening]), [["你可以创建agent吗", undefined], ["先看参数。", true], ["能建。我先看一下任务板。", true]], "the record says the same: the first line said first, the next said before its step");
  const thread = fakeEl("div", "thread");
  const foldShared = { el: fakeEl, document: { createTextNode: (text: string) => fakeEl("#text", "", text) } };
  const drawEntries = pageFunction("drawEntries", { el: fakeEl, t: (key: string) => key, tCount: (key: string, n: number) => `${key}(${n})`, clip: (text: string) => text, workedFor: () => "", fold: pageFunction("fold", foldShared), drawnSaid: pageFunction("drawnSaid", { entryKey: pageFunction("entryKey", {}), bubble: (entry: { text: string }) => fakeEl("div", "msg", entry.text) }) }) as (target: Fake, entries: unknown[]) => unknown;
  drawEntries(thread, [said, { kind: "text", role: "assistant", aside: true, text: "a draft a gate sent back" }]);
  const textOf = (node: Fake): string => node.text + node.kids.map(textOf).join("");
  assert.deepEqual(thread.kids.map(node => node.cls), ["fold"], "intermediate tool narration goes into the steps fold, not a standalone bubble (INV-2771)");
  assert.ok(textOf(thread.kids[0]!).includes("能建。我先看一下任务板。"), "the intermediate narration is readable inside the fold");
  assert.ok(!textOf(thread.kids[0]!).includes("a draft a gate sent back"), "commentary nobody was shown stays out");
  vm.runInContext("chatEvent", f.context)({ agentId: "ada", conversation: "main", type: "turn_finished" });
  assert.equal(f.chat.live, null, "and the record's copy replaces it when the turn ends");
});

function chatComposerTest() {
  const typed: Record<string, (event: unknown) => void> = {};
  const input = { value: "", placeholder: "", style: { height: "" }, scrollHeight: 70, focus() {}, addEventListener(name: string, run: (event: unknown) => void) { typed[name] = run; } };
  const status = { hidden: true, textContent: "" }, navigator = { onLine: true };
  // The send button, which is Stop while the agent works and the box is empty (INV-2421).
  const send = {
    disabled: false, type: "submit", title: "", text: "", stop: false, press: undefined as undefined | ((event: unknown) => void),
    classList: { toggle(_name: string, on: boolean) { send.stop = on; }, contains: () => send.stop },
    replaceChildren() { send.text = ""; }, appendChild(node: { text?: string }) { send.text += node.text ?? ""; },
    addEventListener(_name: string, run: (event: unknown) => void) { send.press = run; },
  };
  // What a file chosen for the next message draws (INV-2492): its chips, the line above them, the picker behind "+".
  const attachRow = Object.assign(fakeEl("div"), { hidden: true }), attachNote = Object.assign(fakeEl("div"), { hidden: true });
  const empty = (node: Fake) => Object.assign(node, { replaceChildren() { node.kids.length = 0; } });
  const picker = { files: [] as unknown[], value: "", change: undefined as undefined | (() => void), click() {}, addEventListener(_name: string, run: () => void) { picker.change = run; } };
  const menu = { hidden: false };
  const nodes = {
    "composer-text": input, "composer-menu": menu, "composer-send-status": status, "composer-send": send, "reply-to": { hidden: true, replaceChildren() {} },
    "attach-row": empty(attachRow), "attach-note": empty(attachNote), "attach-input": picker,
  };
  // The conversation a file may be dropped on, and the uploads the page starts (one XMLHttpRequest each).
  const main = { on: {} as Record<string, (event: unknown) => void>, dataset: {} as Record<string, string>, classes: new Set<string>(), classList: { add: (c: string) => main.classes.add(c), remove: (c: string) => main.classes.delete(c) },
    addEventListener(name: string, run: (event: unknown) => void) { main.on[name] = run; } };
  const uploads: Array<{ url: string; headers: Record<string, string>; body: unknown; aborted: boolean; status: number; responseText: string; onload?: () => void; upload: { onprogress?: (e: unknown) => void } }> = [];
  class XMLHttpRequest {
    url = ""; headers: Record<string, string> = {}; body: unknown; aborted = false; status = 0; responseText = ""; onload?: () => void; onerror?: () => void; upload: { onprogress?: (e: unknown) => void } = {};
    open(_method: string, url: string) { this.url = url; }
    setRequestHeader(name: string, value: string) { this.headers[name] = value; }
    send(body: unknown) { this.body = body; uploads.push(this); }
    abort() { this.aborted = true; }
  }
  const sandbox = { connected: true as boolean };
  const posts: Array<{ path: string; body: unknown; accept: () => void; reject: (e: Error) => void }> = [];
  const postJson = (path: string, body: unknown) => new Promise<void>((accept, reject) => posts.push({ path, body, accept, reject }));
  const rows: Array<{ id: string; assigneeId: string }> = [];
  const need = { replying: "", page: {} };
  const next = { view: "chat", agents: { ada: { id: "ada", name: "Ada" }, rex: { id: "rex", name: "Rex" } }, rows, mine: [] };
  const context = vm.createContext({
    window: {}, next, navigator, $: (id: keyof typeof nodes) => nodes[id],
    need, watchOnly: () => false, composerCanSend: async () => true, rereadRole: () => {},
    waitsOnPerson: () => true, pendingCards: () => [],
    sayNeed: (row: { id: string }, text: string, attachments?: string[]) => postJson("/api/tasks/update", { id: row.id, note: text, ...(attachments ? { attachments } : {}) }),
    postJson, render: () => {}, failed: () => {},
    el: (tag: string, cls?: string, text?: string) => fakeEl(tag, cls, text ?? ""), document: { createTextNode: (text: string) => ({ text }), querySelector: () => main },
    setTimeout: () => 1, clearTimeout: () => {},
    XMLHttpRequest, boxById: () => ({ id: "own", ...sandbox }), boxes: { own: "own", starting: false }, canOperateInstallation: () => true, startBox: () => {},
    bytes: (size: number) => `${size} B`,
    t: (key: string, args?: { error: string }) => args?.error && key.endsWith("sendRefused") ? key + ": " + args.error : key,
  });
  vm.runInContext(NEXT_CHAT_JS + NEXT_DOCK_JS + NEXT_STOP_JS + NEXT_ATTACH_JS, context);
  const chat = context.chat as { agentId: string; conversation: string; entries: unknown[]; live: unknown; jump: boolean };
  const go = (id: string, conversation = "main") => {
    chat.agentId = id; chat.conversation = conversation;
    vm.runInContext("syncChatComposer(chatTarget())", context);
  };
  const open = (id: string) => go(id);
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const loaded: string[] = [];
  context.loadThread = () => loaded.push(chat.agentId);
  context.openChat = open;
  const press = () => vm.runInContext("sendMessage()", context) as Promise<void>;
  // The work is what the page's store holds (INV-2853): a card is installed there, as a read of the list installs it.
  const withCard = (id = "card", assigneeId = "ada") => { rows.push({ id, assigneeId }); context.work = rows; vm.runInContext("storeInstallTasks(store, { tasks: work })", context); };
  const replyTarget = () => vm.runInContext("replyTarget()", context) as { id: string } | null;
  go("ada");
  return { input, status, send, navigator, posts, chat, go, press, settle, loaded, withCard, need, replyTarget, context, menu, typed, picker, main, uploads, sandbox, attachRow, attachNote };
}

// INV-2492: an agent asked for "the file as an attachment" and the composer could not take one — no button, no drop, no paste.
test("a file is given three ways — \"+\" → Upload a file…, a drop on the conversation, a paste — each a chip that uploads at once (INV-2492)", () => {
  const f = chatComposerTest(), run = (code: string) => vm.runInContext(code, f.context);
  run("attachStart()");
  const file = (name: string, type: string, size = 5) => ({ name, type, size });
  const chips = () => f.attachRow.kids.map(chip => chip.kids.filter(kid => kid.cls === "nm" || kid.cls === "sz").map(kid => kid.text).join(" "));
  // "+": the picker's choice.
  f.picker.files = [file("notes.txt", "text/plain")]; f.picker.change!();
  assert.deepEqual(chips(), ["notes.txt ui.attach.uploading"], "a chip with its name and its progress");
  assert.equal(f.uploads[0]!.url, "/api/upload?agent=ada&conversation=main&name=notes.txt", "to the conversation; the name is the file's and the place is the server's");
  assert.equal(f.uploads[0]!.headers["content-type"], "text/plain");
  // A drag that carries no file is left alone; one that does shows where it will go, and the drop adds it.
  let prevented = 0;
  const drag = (name: string, types: string[], files: unknown[] = []) => f.main.on[name]!({ dataTransfer: { types, files }, preventDefault: () => prevented++ });
  drag("dragenter", ["text/plain"]);
  assert.deepEqual([prevented, f.main.classes.has("dropping")], [0, false], "dragged words are not a drop target");
  drag("dragenter", ["Files"]);
  assert.deepEqual([f.main.classes.has("dropping"), f.main.dataset.drop], [true, "ui.attach.drop"], "a file over the conversation: the drop target says so");
  drag("drop", ["Files"], [file("data.csv", "")]);
  assert.equal(f.main.classes.has("dropping"), false, "and goes once dropped");
  assert.equal(f.uploads[1]!.headers["content-type"], "application/octet-stream", "a file the browser cannot type is sent as bytes");
  // A pasted screenshot is attached; words pasted with a file stay words.
  let pasted = 0;
  f.typed.paste!({ clipboardData: { files: [file("image.png", "image/png")], getData: () => "" }, preventDefault: () => pasted++ });
  f.typed.paste!({ clipboardData: { files: [file("table.png", "image/png")], getData: () => "a\tb" }, preventDefault: () => pasted++ });
  f.typed.paste!({ clipboardData: { files: [], getData: () => "just words" }, preventDefault: () => pasted++ });
  assert.equal(pasted, 1, "only a paste with no words is taken over");
  assert.deepEqual(chips().map(chip => chip.split(" ")[0]), ["notes.txt", "data.csv", "image.png", "table.png"]);
  // The "+" menu offers it first, beside connecting a folder, whether or not this computer is known.
  const menu = Object.assign(fakeEl("div"), { hidden: true, replaceChildren() { menu.kids.length = 0; } });
  let picked = 0;
  const renderPlusMenu = pageFunction("renderPlusMenu", {
    $: (id: string) => (id === "plus-menu" ? menu : { click: () => picked++ }), localUi: { plus: true }, localView: () => null, tcShell: () => null,
    el: fakeEl, t: (key: string) => key, fileIcon: () => fakeEl("svg"),
  });
  renderPlusMenu({ id: "ada", name: "Ada" });
  assert.deepEqual([menu.hidden, menu.kids.length, menu.kids[0]!.kids[1]!.text], [false, 3, "ui.attach.upload"], "an organisation's member still has upload, use-skill and explicit constraints");
  assert.equal(menu.kids[2]!.kids.length, 6, "constraint selector has a label and five choices");
  menu.kids[0]!.press!();
  assert.equal(picked, 1, "it opens the file picker");
});

test("what would be refused is said on the chip before anything is sent; a stopped sandbox says so and offers Start; a failure retries; × cancels (INV-2492)", () => {
  const f = chatComposerTest(), run = (code: string) => vm.runInContext(code, f.context);
  const add = (...files: Array<{ name: string; type: string; size: number }>) => run("attachFiles")(files);
  const chip = (index: number) => f.attachRow.kids[index]!.kids.find(kid => kid.cls === "sz")!.text;
  // Any type goes (a Linux binary has none); only size is said before upload: a picture 10 MB, anything else 200 MB.
  add({ name: "huge.png", type: "image/png", size: 11 * 1024 * 1024 }, { name: "acme_linux_amd64", type: "", size: 80 * 1024 * 1024 },
    { name: "clip.mp4", type: "video/mp4", size: 10 }, { name: "disk.img", type: "application/octet-stream", size: 201 * 1024 * 1024 });
  assert.deepEqual([chip(0), chip(1), chip(2), chip(3)], ["ui.attach.tooLarge", "ui.attach.uploading", "ui.attach.uploading", "ui.attach.tooLarge"], "said before upload, in plain words");
  assert.deepEqual(f.uploads.map(up => up.headers["content-type"]), ["application/octet-stream", "video/mp4"], "an 80 MB binary and a video go up");
  // Every byte sent: the chip says the file is going into the sandbox, not a stuck 100%.
  (f.uploads[0]!.upload as { onload?: () => void }).onload!();
  assert.equal(chip(1), "ui.attach.placing");
  run("attach.items = []"); f.uploads.length = 0;
  add(...Array.from({ length: 11 }, (_, n) => ({ name: `f${n}.txt`, type: "text/plain", size: 1 })));
  assert.deepEqual([f.attachRow.kids.length, f.attachNote.kids[0]!.text], [10, "ui.attach.tooMany"], "ten with one message, and the rest are said not added");
  run("attach.items = []"); f.uploads.length = 0;
  // The sandbox is not running: nothing is sent into nowhere, the line says so, and Start is there for who may start it.
  f.sandbox.connected = false;
  add({ name: "a.txt", type: "text/plain", size: 1 });
  assert.deepEqual([f.uploads.length, chip(0), f.attachNote.kids.map(kid => kid.text)], [0, "ui.attach.stoppedChip", ["ui.attach.stopped", "ui.next.box.start", "ui.attach.pageOnly"]]);
  f.sandbox.connected = true; run("renderAttach()");
  assert.equal(f.uploads.length, 1, "once it runs, the file goes up without being chosen again");
  // A refusal from the server is said on its chip, with Retry.
  const first = f.uploads[0]!;
  Object.assign(first, { status: 503, responseText: JSON.stringify({ code: "box-not-running", error: "The sandbox is not running." }) }); first.onload!();
  run("renderAttach()");
  assert.equal(f.uploads.length, 2, "not running at the server either: tried again when the page sees it running");
  Object.assign(f.uploads[1]!, { status: 415, responseText: JSON.stringify({ code: "upload-type-refused", error: "This kind of file is not taken here." }) }); f.uploads[1]!.onload!();
  assert.equal(chip(0), "This kind of file is not taken here.");
  const retry = f.attachRow.kids[0]!.kids.find(kid => kid.cls === "retry")!;
  retry.press!();
  assert.equal(f.uploads.length, 3, "Retry sends it again");
  // × while it uploads cancels it.
  const x = f.attachRow.kids[0]!.kids.at(-1)!;
  assert.equal(x.attrs["aria-label"], "ui.attach.cancel");
  x.press!();
  assert.deepEqual([f.uploads[2]!.aborted, f.attachRow.kids.length, f.attachRow.hidden], [true, 0, true]);
});

test("files go with the next message, with words or without; while one uploads or failed it waits and says why; with files the button is Send (INV-2492)", async () => {
  const f = chatComposerTest(), run = (code: string) => vm.runInContext(code, f.context);
  f.context.render = () => run("syncChatComposer(chatTarget())");
  run("stopStart()");
  run("attachFiles")([{ name: "plan.txt", type: "text/plain", size: 5 }]);
  vm.runInContext("chatEvent", f.context)({ agentId: "ada", conversation: "main", type: "turn_started" });
  assert.deepEqual([f.send.text, f.send.type], ["ui.next.act.send", "submit"], "working, nothing typed, a file chosen: Send, not Stop");
  await f.press();
  assert.deepEqual([f.posts.length, f.status.textContent], [0, "ui.attach.waitUpload"], "not before it is up");
  const done = { id: "up_1", name: "plan.txt", path: "/home/box/work/chats/main/inbox/plan.txt", mimeType: "text/plain", sizeBytes: 5 };
  Object.assign(f.uploads[0]!, { status: 200, responseText: JSON.stringify(done) }); f.uploads[0]!.onload!();
  f.input.value = "@Rex use this";
  const sending = f.press(); await f.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(f.posts[0]!.body)), { agent: "ada", conversation: "main", text: "@Rex use this", messageId: (f.posts[0]!.body as { messageId: string }).messageId, attachments: ["up_1"] },
    "the files are this agent's: \"@Rex\" with them stays here");
  f.posts[0]!.accept(); await sending;
  const sent = (f.chat as unknown as { sent: Array<{ text: string; handed: unknown[] }> }).sent;
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0]!.handed)), [{ path: done.path, name: "plan.txt", mimeType: "text/plain", sizeBytes: 5 }], "shown at once, files and all");
  assert.equal(f.attachRow.kids.length, 0, "sent: the chips go");
  // No words at all is a message too.
  run("attachFiles")([{ name: "shot.png", type: "image/png", size: 9 }]);
  Object.assign(f.uploads[1]!, { status: 200, responseText: JSON.stringify({ ...done, id: "up_2", name: "shot.png" }) }); f.uploads[1]!.onload!();
  const bare = f.press(); await f.settle();
  assert.deepEqual(JSON.parse(JSON.stringify([(f.posts[1]!.body as { text: string }).text, (f.posts[1]!.body as { attachments: string[] }).attachments])), ["", ["up_2"]]);
  f.posts[1]!.accept(); await bare;
  // After Reply on a card, the files go with the reply, by the same path a typed reply takes (INV-2492).
  f.withCard("card-1"); f.need.replying = "card-1";
  run("attachFiles")([{ name: "acme", type: "", size: 80 * 1024 * 1024 }]);
  Object.assign(f.uploads[2]!, { status: 200, responseText: JSON.stringify({ ...done, id: "up_3", name: "acme" }) }); f.uploads[2]!.onload!();
  const replied = f.press(); await f.settle();
  assert.deepEqual(JSON.parse(JSON.stringify([f.posts[2]!.path, f.posts[2]!.body])), ["/api/tasks/update", { id: "card-1", note: "", attachments: ["up_3"] }]);
  f.posts[2]!.accept(); await replied;
  assert.equal(f.attachRow.kids.length, 0, "sent with the reply: the chips go");
  const sayNeed = pageFunction("sayNeed", { agentName: () => "Ada", chat: { conversation: "main" }, Object, postJson: (path: string, body: unknown) => { f.posts.push({ path, body } as never); return new Promise(() => {}); } });
  void sayNeed({ id: "card-1", assigneeId: "ada" }, "", ["up_3"]);
  assert.deepEqual(JSON.parse(JSON.stringify(f.posts.at(-1)!.body)), { id: "card-1", note: "", attachments: ["up_3"], conversation: "main" }, "the page's reply names the conversation its files were uploaded to");
  f.posts.pop(); f.need.replying = "";
  // A failed file holds the message until it is retried or removed.
  run("attachFiles")([{ name: "c.txt", type: "text/plain", size: 1 }]);
  Object.assign(f.uploads[3]!, { status: 500, responseText: "{}" }); f.uploads[3]!.onload!();
  f.input.value = "and this"; await f.press();
  assert.deepEqual([f.posts.length, f.status.textContent], [3, "ui.attach.fixFailed"]);
});

test("a reply of files alone is heard when the record holds those files, not because an earlier answer on the work was (INV-2492)", () => {
  const earlier = { kind: "text", role: "user", text: "first answer", answers: { task: "t1" } };
  const heard = (entries: unknown[]) => pageFunction("receiptHeard", { chat: { entries } })({ id: "t1", receipt: { text: "", handed: [{ path: "/w/inbox/acme" }] } });
  assert.equal(heard([earlier]), false, "still drawn as the person's bubble until the record has it");
  assert.equal(heard([earlier, { ...earlier, text: "", handed: [{ path: "/w/inbox/acme" }] }]), true);
});

test("a person's bubble draws what it carried: a picture as a thumbnail, a file as a card, each opening through the sandbox's file route (INV-2492)", () => {
  const handedFiles = pageFunction("handedFiles", { fileTypeIcon: () => fakeEl("span", "file-type-icon"), el: fakeEl, next: { agents: { ada: { boxId: "box-2" } } }, chat: { agentId: "ada" }, t: (key: string) => key, bytes: (n: number) => `${n} B` });
  const list = handedFiles({ handed: [
    { path: "/home/box/work/chats/main/inbox/shot.png", name: "shot.png", mimeType: "image/png", sizeBytes: 9 },
    { path: "/home/box/work/chats/main/inbox/plan.txt", name: "plan.txt", mimeType: "text/plain", sizeBytes: 5 },
    { path: "inbox/from-a-chat.pdf", name: "from-a-chat.pdf" },
  ] }) as Fake;
  const [picture, card, chatFile] = list.kids as [Fake & { className?: string }, Fake, Fake];
  assert.equal(picture.href, "/api/file?boxId=box-2&path=%2Fhome%2Fbox%2Fwork%2Fchats%2Fmain%2Finbox%2Fshot.png", "the agent's own sandbox, by the route that checks who may read it");
  assert.deepEqual([picture.className, (picture.kids[0] as Fake & { src?: string }).src], ["pic", picture.href], "a thumbnail of the picture");
  assert.deepEqual(card.kids.slice(1).map(kid => kid.text), ["plan.txt", "5 B"]);
  assert.deepEqual([chatFile.href, chatFile.kids.slice(1).map(kid => kid.text)], [undefined, ["from-a-chat.pdf"]], "a path the page cannot open is named, not linked");
});

// INV-2421: the only way to stop was "Stop this turn" beside the working line, and a press changed nothing until the turn
// ended on its own. Stop is where Send is, as in every chat product, and the press shows before the server answers.
test("while it works an empty box's button is Stop, a press shows at once and holds until the turn ends, and Esc stops after a reply mark (INV-2421)", () => {
  const f = chatComposerTest(), say = (type: string, extra = {}) => vm.runInContext("chatEvent", f.context)({ agentId: "ada", conversation: "main", type, turnId: "t1", executionId: "x1", ...extra });
  f.context.render = () => vm.runInContext("syncChatComposer(chatTarget())", f.context);
  f.context.loadThread = f.context.render; // the re-read a turn's end asks for draws the page again
  vm.runInContext("stopStart()", f.context);
  assert.deepEqual([f.send.text, f.send.type], ["ui.next.act.send", "submit"], "idle: Send");
  say("turn_started"); say("tool_start", { tool: "WebFetch" });
  assert.deepEqual([f.send.text, f.send.type, f.send.title], ["ui.next.chat.stop", "button", "ui.next.chat.stopHint"], "working, nothing typed: Stop, saying what it stops");
  f.input.value = "and June"; vm.runInContext("renderStopSend()", f.context);
  assert.deepEqual([f.send.text, f.send.type], ["ui.next.act.send", "submit"], "words in the box are sent (queued), not a stop");
  f.input.value = ""; vm.runInContext("renderStopSend()", f.context);
  f.send.press!.call(f.send, { preventDefault() {} });
  assert.deepEqual([f.send.text, f.send.disabled], ["ui.next.chat.stopping", true], "in the same task as the press, before any answer");
  assert.equal(vm.runInContext("stoppingLine()", f.context), "ui.next.chat.stoppingStep", "and the working line names the step it waits on");
  assert.equal(JSON.stringify(f.posts.map(post => [post.path, post.body])), JSON.stringify([["/api/stop", { agent: "ada", conversation: "main", turnId: "t1", executionId: "x1" }]]));
  f.send.press!.call(f.send, { preventDefault() {} });
  assert.equal(f.posts.length, 1, "a second press asks nothing more");
  say("turn_interrupted");
  assert.equal(f.send.text, "ui.next.chat.stopping", "interrupted is not over: the step it waits on may still be running");
  say("turn_finished");
  assert.deepEqual([f.send.text, f.send.disabled], ["ui.next.act.send", false], "ended: Send again");
  say("turn_started", { turnId: "t2", executionId: "x2" });
  assert.equal(f.send.text, "ui.next.chat.stop", "the next turn starts unstopped");
  f.need.replying = "card"; f.menu.hidden = false;
  assert.equal(vm.runInContext("composerEscape()", f.context), true);
  assert.deepEqual([f.menu.hidden, f.need.replying, f.posts.length], [true, "card", 1], "Esc closes the skill menu first (INV-2490)");
  assert.equal(vm.runInContext("composerEscape()", f.context), true);
  assert.deepEqual([f.need.replying, f.posts.length], ["", 1], "then leaves the reply to the card");
  assert.equal(vm.runInContext("composerEscape()", f.context), true);
  assert.deepEqual([f.posts.length, f.send.text], [2, "ui.next.chat.stopping"], "then Esc in the empty box stops");
  say("turn_finished");
  assert.equal(vm.runInContext("composerEscape()", f.context), false, "with nothing running Esc does nothing");
});

test("drafts follow the exact agent and conversation, including explicit @ routing (INV-2106)", async () => {
  const f = chatComposerTest();
  f.input.value = "Only for Ada";
  f.go("rex"); assert.equal(f.input.value, "");
  f.input.value = "Only for Rex";
  f.go("ada"); assert.equal(f.input.value, "Only for Ada");
  f.go("ada", "other"); assert.equal(f.input.value, "", "the same agent's other conversation has its own draft");
  f.input.value = "A different conversation";
  f.go("rex"); assert.equal(f.input.value, "Only for Rex");
  f.go("ada"); assert.equal(f.input.value, "Only for Ada");
  f.go("ada", "other"); assert.equal(f.input.value, "A different conversation");
  f.go("ada"); f.input.value = "@Rex A message for Rex";
  const message = f.press(); await f.settle();
  const { messageId, ...sentBody } = JSON.parse(JSON.stringify(f.posts[0]!.body)) as { messageId: string };
  assert.deepEqual(sentBody, { agent: "rex", conversation: "main", text: "A message for Rex" });
  assert.match(messageId, /^[a-zA-Z0-9_-]{1,128}$/, "the page names its message, so the record's copy can be recognised (INV-2367)");
  f.posts[0]!.accept(); await message;
  assert.equal(f.chat.agentId, "rex");
  assert.equal(f.input.value, "Only for Rex", "explicit routing must not overwrite a recipient's own draft");
  f.go("ada"); assert.equal(f.input.value, "");
});

test("navigator.onLine=false does not block a send to the reachable backend (INV-2625)", async () => {
  const f = chatComposerTest();
  const existingLive = { text: "Already responding" }, existingEntries = [{ text: "Already sent" }];
  f.chat.live = existingLive; f.chat.entries = existingEntries;
  f.input.value = "  Send to the reachable local backend  "; f.navigator.onLine = false;
  const sent = f.press(); await f.settle();
  assert.equal(f.posts.length, 1, "the browser's offline hint does not suppress the backend request");
  assert.equal(f.posts[0]!.path, "/api/prompt");
  assert.equal((f.posts[0]!.body as { text: string }).text, "Send to the reachable local backend");
  assert.equal(f.send.disabled, true);
  assert.equal(f.input.value, "  Send to the reachable local backend  ", "the draft stays until acceptance");
  f.posts[0]!.accept(); await sent;
  assert.equal(f.input.value, "");
  assert.equal(f.send.disabled, false);
  assert.equal(f.status.hidden, true);
  assert.deepEqual(f.loaded, ["ada"], "read the accepted prompt from the server rather than create a bubble");
  assert.equal(f.chat.live, existingLive);
  assert.equal(f.chat.entries, existingEntries);
});

// INV-2367: /api/prompt answers when the message is queued and the turn writes it only after it starts, so a read in
// between missed it, the newest entry was older work, and the page said "busy with other work" over the person's own turn.
test("a sent message shows until the record holds it, by id, only in its own conversation, and makes the running turn the person's", async () => {
  const withSent = pageFunction("withSent", {}) as (entries: unknown[], sent: unknown[], agentId: string, conversation: string) => { entries: Array<Record<string, unknown>>; sent: Array<{ messageId: string }> };
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const older = [{ kind: "text", role: "assistant", text: "Done." }, { kind: "background", turns: 21, steps: 183 }];
  const sent = [
    { agentId: "ada", conversation: "main", messageId: "m1", text: "测试一下", at: "2026-11-29T10:26:31Z" },
    { agentId: "ada", conversation: "feishu-oc_x", messageId: "m2", text: "elsewhere", at: "2026-11-29T10:26:31Z" },
    { agentId: "rex", conversation: "main", messageId: "m3", text: "to Rex", at: "2026-11-29T10:26:31Z" },
  ];
  const before = withSent(older, sent, "ada", "main");
  assert.deepEqual(plain(before.entries.slice(2)), [{ kind: "text", role: "user", text: "测试一下", at: "2026-11-29T10:26:31Z", sending: true, causedBy: ["m1"] }], "before the turn writes it, the message is still on screen, after what the record holds");
  assert.equal(before.sent.length, 3, "nothing is forgotten before its record arrives; another conversation's or agent's is kept for when it is opened");
  const recorded = older.concat([{ kind: "text", role: "user", text: "测试一下", causedBy: ["m1"] } as never]);
  const after = withSent(recorded, before.sent, "ada", "main");
  assert.equal(after.entries.length, 3, "once the record holds it, it is shown once");
  assert.deepEqual(after.sent.map(row => row.messageId), ["m2", "m3"]);
  const steered = withSent(older.concat([{ kind: "text", role: "user", text: "插一句", causedBy: ["m9", "m1"] } as never]), before.sent, "ada", "main");
  assert.equal(steered.entries.filter(entry => entry.sending).length, 0, "a message taken into a running turn is recognised the same way");

  const ownTurn = (entries: unknown[]) => pageFunction("ownTurn", { chat: { entries } })() as boolean;
  assert.equal(ownTurn(older), false, "the bug: with the person's message missing, the newest entry is older work");
  assert.equal(ownTurn(before.entries), true, "with it shown, what runs now is the person's turn");
  // INV-2495: it waits at the end, below what the agent is saying now, not among the record's entries; it still makes the turn theirs.
  assert.equal((pageFunction("ownTurn", { chat: { entries: older, unread: before.entries.slice(2) } }) as () => boolean)(), true, "drawn below the live words, still the person's turn");

  const f = chatComposerTest();
  f.input.value = "我设置了新的模型，测试一下";
  const message = f.press(); await f.settle();
  const id = (f.posts[0]!.body as { messageId: string }).messageId;
  f.posts[0]!.accept(); await message;
  const context = f.chat as unknown as { sent: Array<{ agentId: string; conversation: string; messageId: string; text: string }> };
  assert.deepEqual(plain(context.sent.map(row => [row.agentId, row.conversation, row.messageId, row.text])), [["ada", "main", id, "我设置了新的模型，测试一下"]], "accepted, then held until the record has it");
});

// INV-2386: a message sent while the agent was busy looked exactly like one it had read, so people sent it again.
test("a message the agent has not taken in says so until the queue lets it go, each one, and never while the agent is idle", () => {
  const withSent = pageFunction("withSent", { Object }) as (entries: unknown[], sent: unknown[], agentId: string, conversation: string, busy?: boolean) => { entries: Array<Record<string, unknown>>; sent: Array<Record<string, unknown>> };
  const older = [{ kind: "text", role: "assistant", text: "Working on it." }];
  const sent = [{ agentId: "ada", conversation: "main", messageId: "m1", text: "also check June", at: "2026-11-30T09:00:00Z" }];
  // The server's queue holds it: the record's entry is drawn, and the page's own copy is not drawn a second time.
  const queued = withSent(older.concat([{ kind: "text", role: "user", text: "also check June", causedBy: ["m1"], unread: true } as never]), sent, "ada", "main", true);
  assert.deepEqual(queued.entries.map(entry => [entry.text, entry.unread ?? entry.sending]), [["Working on it.", undefined], ["also check June", true]], "shown once, as not read yet");
  assert.equal(queued.sent[0]!.queued, true, "and remembered as queued");
  // Taken in: out of the queue; drawn plainly until the turn writes it, then from the record.
  const taken = withSent(older, queued.sent, "ada", "main", true);
  assert.deepEqual(taken.entries.slice(1).map(entry => [entry.sending, entry.unread, entry.lost]), [[true, undefined, undefined]], "a turn is running: it is being read");
  assert.equal(withSent(older.concat([{ kind: "text", role: "user", text: "also check June", causedBy: ["m1"] } as never]), taken.sent, "ada", "main", false).entries.length, 2, "in the record: an ordinary message");
  assert.equal(withSent(older, queued.sent, "ada", "main", false).entries[1]!.lost, true, "out of the queue with no turn and no record: the bus let it go, and that is said");

  type Node = { cls: string; text: string; kids: Node[] };
  const el = (_tag: string, cls = "", text = ""): Node => {
    const node = { cls, text, kids: [] as Node[], set textContent(value: string) { node.text = value; }, querySelectorAll: () => [], appendChild: (kid: Node) => { node.kids.push(kid); } };
    return node;
  };
  const t = (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : "");
  const bubble = pageFunction("bubble", { el, t, markdown: null, messageTime: () => null }) as (entry: unknown, bare?: boolean) => Node;
  const drawn = (unread: unknown[], running: boolean) => {
    const thread = el("div", "thread");
    // Whether Ada is working is asked of the store: a turn of hers in flight, or none.
    const held = storeFunctions();
    if (running) held.storeApply(held.store, { type: "turn_started", agentId: "ada", conversation: "main", turnId: "t1" });
    (pageFunction("unreadBubbles", { chat: { unread }, t, el, bubble: (entry: unknown) => bubble(entry, true), agentRunning: held.agentRunning }) as (thread: unknown, agent: unknown) => void)(thread, { id: "ada", name: "Ada" });
    return thread.kids.map(node => [node.cls, node.kids.at(-1)?.text]);
  };
  const two = [{ kind: "text", role: "user", text: "a", unread: true }, { kind: "text", role: "user", text: "b", unread: true }];
  assert.deepEqual(drawn(two, true), [["msg-me unread", "ui.next.chat.notReadYetBusy(Ada)"], ["msg-me unread", "ui.next.chat.notReadYetBusy(Ada)"]], "quieter, and each one says so");
  assert.deepEqual(drawn(two.slice(0, 1), false), [["msg-me unread", "ui.next.chat.notReadYet"]], "held with no turn running: not read yet, without promising a step");
  assert.deepEqual(drawn([], false), [], "an idle agent took it before the page asked: nothing to mark");

  const f = chatComposerTest(), say = vm.runInContext("chatEvent", f.context) as (event: unknown) => void;
  f.context.render = () => {};
  say({ type: "steered", agentId: "ada", conversation: "main", messageIds: ["m1"] });
  assert.deepEqual(f.loaded, ["ada"], "taken into the running turn: read again, live");
  say({ type: "turn_started", agentId: "ada", conversation: "main" });
  assert.deepEqual(f.loaded, ["ada"], "a turn opening with nothing marked reads nothing more");
  (f.chat as unknown as { unread: unknown[] }).unread = two;
  say({ type: "turn_started", agentId: "ada", conversation: "main" });
  assert.deepEqual(f.loaded, ["ada", "ada"], "a turn opening on what was marked clears it");
});

test("only my queued message has Send now; it immediately waits on the current step, then clears without Stop (INV-2497)", async () => {
  const f = chatComposerTest(), run = (code: string) => vm.runInContext(code, f.context);
  f.chat.live = { text: "unfinished", doing: "Reading annual.txt", executionId: "run" };
  const unread = [{ text: "mine", canSendNow: true, causedBy: ["m1"], unread: true }, { text: "theirs", unread: true }];
  Object.assign(f.context, { unreadThread: fakeEl("div"), unreadAgent: { name: "Ada", running: true }, bubble: () => fakeEl("div") });
  Object.assign(f.chat, { unread });
  run("unreadBubbles(unreadThread, unreadAgent)");
  const [mine, theirs] = (f.context.unreadThread as Fake).kids;
  assert.equal(theirs?.kids[0]?.kids.length, 0);
  const press = mine?.kids[0]?.kids[0];
  assert.equal(press?.text, "ui.next.chat.sendAllNow");
  assert.equal(press?.title, "ui.next.chat.interruptCapture");
  const read = run("chatReadBegin()"); Object.assign(f.context, { pendingRead: read });
  press!.press!();
  assert.deepEqual(JSON.parse(JSON.stringify(f.posts[0]!.body)), { agent: "ada", conversation: "main", messageId: "m1" });
  assert.equal(run("chat.live.interrupting"), true, "before the server answers");
  for (const type of ["turn_failed", "turn_interrupted"]) {
    run(`chatEvent({ type: "${type}", agentId: "ada" })`);
    assert.equal(run("chat.pendingSendNow.size"), 1, "an agent-wide notice cannot settle this conversation's pending Send now");
  }
  // A failure that says it is of no turn (INV-2853): nothing that was running here ended, whichever conversation it names.
  for (const where of ['scope: "agent"', 'conversation: "main", scope: "conversation"']) {
    run(`chatEvent({ type: "turn_failed", agentId: "ada", ${where}, error: "no turn could start", waiting: 1 })`);
    assert.equal(run("chat.pendingSendNow.size"), 1, `a failure of no turn (${where}) settles no pending Send now`);
    assert.equal(run("chat.live.text"), "unfinished", "and leaves the running turn's words where they are");
  }
  Object.assign(f.context, { pendingThread: fakeEl("div") });
  run("unreadBubbles(pendingThread, unreadAgent)");
  const pending = (f.context.pendingThread as Fake).kids[0]?.kids[0]?.kids[0];
  assert.equal((pending as Fake & { disabled: boolean }).disabled, true);
  run('chatReadFinish(pendingRead, { entries: [], cursor: "epoch:1", live: { text: "unfinished", doing: "Reading annual.txt", executionId: "run" } }, function () {})');
  assert.equal(run("chat.live.interrupting"), true, "an older snapshot cannot clear the pending Send now action");
  run('chatEvent({ type: "steered", agentId: "ada", conversation: "main", messageIds: ["other"] })');
  assert.equal(run("chat.live.interrupting"), true, "an unrelated steering event cannot settle this queued message");
  run('chatEvent({ type: "step_interrupted", agentId: "ada" })');
  assert.deepEqual([run("chat.live.text"), run("chat.live.doing")], ["", "Reading annual.txt"], "partial text goes; the current step remains");
  run('chatEvent({ type: "steered", agentId: "ada", conversation: "main", messageIds: ["m1"] })');
  assert.equal(run("chat.live.interrupting"), false);
  assert.equal(run("chat.pendingSendNow.size"), 0);
  assert.deepEqual(f.loaded, ["ada", "ada"], "each steering event re-reads the queue");
  f.posts[0]!.accept();
  f.input.value = "and return the total";
  const sent = run("sendMessage(true)") as Promise<void>;
  await f.settle();
  assert.equal((f.posts[1]!.body as { sendNow: boolean }).sendNow, true);
  f.posts[1]!.accept();
  await sent;
  const failedRead = run("chatReadBegin()"); Object.assign(f.context, { pendingRead: failedRead });
  run("sendQueuedNow('m2')");
  run('chatReadFinish(pendingRead, { entries: [], cursor: "epoch:2", live: { text: "unfinished", doing: "Reading annual.txt", executionId: "run" } }, function () {})');
  assert.equal(run("chat.live.interrupting"), true);
  f.posts[2]!.reject(new Error("send now failed")); await f.settle();
  assert.equal(run("chat.live.interrupting"), false, "a failed action clears the local pending state after snapshot replacement");
});

// INV-2369: Ada's row said one unread and her conversation had nothing new. A read was a look only on a fresh read
// while on screen; clicking the already-loaded conversation and the window coming back sent nothing.
test("a look clears the count: a fresh read on screen, a click on the loaded conversation, the window coming back — never while hidden", async () => {
  const chatUnread = pageFunction("chatUnread", {}) as (agent: unknown, conversation: string) => boolean;
  assert.equal(chatUnread({ facts: { unreadCount: 1, unreadIn: [{ conversation: "main", count: 1 }] } }, "main"), true);
  assert.equal(chatUnread({ facts: { unreadCount: 1, unreadIn: [{ conversation: "feishu-oc_x", count: 1 }] } }, "main"), false, "another conversation's unread is that one's");
  assert.equal(chatUnread({ facts: { unreadCount: 1 } }, "main"), true, "a roster without the split still counts");
  assert.equal(chatUnread({ facts: { unreadCount: 0 } }, "main"), false);
  assert.equal(chatUnread(undefined, "main"), false);

  const posted: unknown[] = [];
  const world = (over: { loaded?: string; visible?: boolean; unread?: number } = {}) => {
    posted.length = 0;
    const chat = { agentId: "ada", conversation: "main", loadedFor: over.loaded ?? "ada" };
    const next = { agents: { ada: { id: "ada", facts: { unreadCount: over.unread ?? 1, unreadIn: (over.unread ?? 1) > 0 ? [{ conversation: "main", count: over.unread ?? 1 }] : [] } } } };
    return pageFunction("seeChat", { chat, next, chatUnread, chatVisible: () => over.visible ?? true, refreshSoon: () => {}, postJson: (path: string, body: unknown) => { posted.push([path, JSON.parse(JSON.stringify(body))]); return Promise.resolve({}); } }) as (force?: boolean) => void;
  };
  world()(false); assert.deepEqual(posted, [["/api/agents/viewed", { id: "ada", conversation: "main" }]], "loaded, on screen and unread: seen");
  world({ unread: 0 })(false); assert.equal(posted.length, 0, "nothing unread: nothing to say");
  world({ unread: 0 })(true); assert.equal(posted.length, 1, "a fresh read on screen is a look whatever the count");
  world({ visible: false })(true); assert.equal(posted.length, 0, "never while hidden");
  world({ loaded: "" })(false); assert.equal(posted.length, 0, "not before the conversation is on the page");

  // The click on the agent whose conversation is already loaded.
  const looked: unknown[] = [];
  const openChat = pageFunction("openChat", { sideAway: () => {},
    setChatTarget: storeFunctions({ chat: { agentId: "ada" } }).setChatTarget, chat: { agentId: "ada", find: "" }, next: { view: "chat", agents: { ada: { id: "ada" } } }, $: () => ({ hidden: false, value: "" }), document: { body: { dataset: {} } },
    selectView: () => {}, writeViewAddress: () => {}, firstScreenSee: () => {}, render: () => {}, seeChat: (force: boolean) => looked.push(force),
  }) as (id: string) => void;
  openChat("ada");
  assert.deepEqual(looked, [false]);

  // The window coming back: the page listens from load, and a return to a loaded, unread conversation is a look.
  const handlers: Record<string, () => void> = {}, sent: unknown[] = [];
  const doc = { visibilityState: "hidden", addEventListener: (name: string, run: () => void) => { handlers[name] = run; } };
  const context = vm.createContext({
    document: doc, window: { addEventListener: (name: string, run: () => void) => { handlers[`window:${name}`] = run; }, matchMedia: () => ({ matches: false }) },
    next: { view: "chat", agents: { ada: { id: "ada", facts: { unreadCount: 1, unreadIn: [{ conversation: "main", count: 1 }] } } } },
    postJson: (path: string, body: unknown) => { sent.push([path, JSON.parse(JSON.stringify(body))]); return Promise.resolve({}); }, refreshSoon: () => {}, sliceSoon: () => {},
  });
  vm.runInContext(NEXT_CHAT_JS, context);
  Object.assign(context.chat as Record<string, unknown>, { agentId: "ada", conversation: "main", loadedFor: "ada" });
  handlers.visibilitychange!();
  assert.equal(sent.length, 0, "hidden is not a look");
  doc.visibilityState = "visible"; handlers.visibilitychange!();
  assert.deepEqual(sent, [["/api/agents/viewed", { id: "ada", conversation: "main" }]], "back on screen with the unread conversation open: seen");
  assert.equal(typeof handlers["window:focus"], "function", "focusing the window is a return too");
});

test("a real request failure while navigator.onLine=false keeps a recoverable draft (INV-2107, INV-2625)", async () => {
  const f = chatComposerTest();
  f.input.value = "First message"; f.navigator.onLine = false;
  const lost = f.press(); await f.settle();
  assert.equal(f.posts.length, 1, "the request is attempted despite the offline hint");
  f.go("rex"); f.input.value = "Rex's draft";
  f.posts[0]!.reject(new TypeError("Failed to fetch")); await lost;
  assert.equal(f.input.value, "Rex's draft");
  assert.equal(f.status.hidden, true);
  f.go("ada"); assert.equal(f.input.value, "First message");
  assert.equal(f.status.textContent, "ui.next.chat.sendUnconfirmed", "offline now does not mean the earlier request never arrived");
  assert.equal(f.chat.live, null);
  assert.equal(f.chat.entries.length, 0);
  f.navigator.onLine = true;
  const refused = f.press(); await f.settle();
  f.posts[1]!.reject(Object.assign(new Error("This role cannot send"), { status: 403 })); await refused;
  assert.equal(f.input.value, "First message");
  assert.equal(f.status.textContent, "ui.next.chat.sendRefused: This role cannot send");
  const next = f.press(); await f.settle();
  f.input.value = "A newer Ada draft";
  f.go("rex");
  f.posts[2]!.accept(); await next;
  assert.equal(f.input.value, "Rex's draft");
  f.go("ada"); assert.equal(f.input.value, "A newer Ada draft");
});

test("the box is the conversation unless Reply was pressed on the card; a refused reply keeps its draft (INV-2107, INV-2379)", async () => {
  const f = chatComposerTest();
  // Chris typed an unrelated question while a card was on show, and it was filed as the card's answer, with no bubble of his.
  f.withCard(); f.input.value = "Can you read our local files?";
  const ordinary = f.press(); await f.settle();
  assert.equal(f.posts[0]!.path, "/api/prompt", "a card on show does not take what is typed below it");
  f.posts[0]!.accept(); await ordinary;
  f.posts.shift();
  f.need.replying = "card"; f.input.value = "The file is ready";
  const reply = f.press(); await f.settle();
  assert.equal(f.posts[0]!.path, "/api/tasks/update");
  f.posts[0]!.reject(Object.assign(new Error("Cannot update the card"), { status: 403 })); await reply;
  assert.equal(f.input.value, "The file is ready");
  assert.equal(f.status.textContent, "ui.next.chat.sendRefused: Cannot update the card");
  assert.equal(f.chat.live, null);
  assert.equal(f.need.replying, "card", "refused: still a reply to that card, with its draft");
  f.need.replying = ""; // × or Esc (stopReplying)
  const detached = f.press(); await f.settle();
  assert.equal(f.posts[1]!.path, "/api/prompt", "× or Esc: an ordinary message again");
  f.posts[1]!.reject(Object.assign(new Error("Cannot start new work"), { status: 409 })); await detached;
  f.withCard("rex-card", "rex"); f.go("rex");
  assert.equal(f.replyTarget(), null, "another agent's card is not replied to by being on show");
  f.need.replying = "rex-card";
  assert.equal(f.replyTarget()?.id, "rex-card");
  f.input.value = "Reply for Rex's card";
  const other = f.press(); await f.settle();
  assert.equal(f.posts[2]!.path, "/api/tasks/update");
  assert.deepEqual(f.posts[2]!.body, { id: "rex-card", note: "Reply for Rex's card" });
  f.posts[2]!.accept(); await other;
  assert.equal(f.need.replying, "", "one reply per press of Reply");
  f.go("ada"); assert.equal(f.input.value, "The file is ready");
  assert.equal(f.replyTarget(), null, "the first card is not replied to until Reply is pressed again");
});

test("the panel offers to pick a paused goal up when the server says this person can, and decides nothing of its own (INV-2853)", () => {
  const posts: { path: string; body: unknown }[] = [];
  const resumeGoalButton = pageFunction("resumeGoalButton", {
    el: fakeEl, t: (key: string) => key, postJson: (path: string, body: unknown) => { posts.push({ path, body: JSON.parse(JSON.stringify(body)) }); return new Promise(() => {}); },
    closePanel: () => {}, showConversation: () => {}, refreshSoon: () => {}, failed: () => {},
    // What the page's own copy of the rule read. Each of these would have answered the other way.
    settings: { me: { identity: "feishu:ou_1", principalId: "p1" } }, canDriveAgents: () => false, goalPauseOf: () => undefined,
  }) as (task: unknown) => Fake | null;
  // The requester is the roster person the sign-in is linked to through another sign-in: the page's rule read it as somebody else's.
  const mine = { id: "t1", requester: "dingtalk:u9", assigneeId: "ada", conversation: "main", pursuit: { completion: "answer" }, reading: { phase: "waiting", pausedReason: "error", resumable: true } };
  const button = resumeGoalButton(mine)!;
  assert.deepEqual([button.text, button.cls], ["ui.next.act.resumeTask", "act-primary"]);
  button.press!();
  assert.deepEqual(posts, [{ path: "/api/tasks/resume-answer", body: { taskId: "t1" } }]);
  // And one the page's rule would have offered — its requester, paused on an error — that the server does not: other work holds the conversation.
  const held = { ...mine, requester: "feishu:ou_1", reading: { phase: "waiting", pausedReason: "error" } };
  const offered = pageFunction("resumeGoalButton", { el: fakeEl, t: (key: string) => key, settings: { me: { identity: "feishu:ou_1" } }, canDriveAgents: () => true, goalPauseOf: () => "error" }) as (task: unknown) => Fake | null;
  assert.equal(offered(held), null);
});

/**
 * The page's store and the conversation's way into it (next-store-ui.ts): the real functions, over a store of the test's
 * own, for a test that runs other page functions by name. `world` is what they read: the test's `chat`, above all.
 */
function storeFunctions(world: Record<string, unknown> = {}): Record<string, any> {
  const context = vm.createContext({ el: fakeEl, t: (key: string) => key, chat: {}, ...world });
  vm.runInContext(NEXT_STORE_JS, context);
  const names = ["store", "storeApply", "storeInstallFlight", "storeAgentRunning", "storeRunningIn", "storeStalled", "storeRecordEvent", "storeExpiredKeys", "storeExpired", "agentRunning", "setChatTarget"];
  return Object.fromEntries(names.map(name => [name, context[name]]));
}

/** What `refresh` is made of since each of the page's lists is read on its own (INV-2853): the page's own functions, by name. */
const LIST_READS = ["sliceRead", "sliceSoon", "installState", "installAttention", "installTasks", "installBoxes"];

/** One function out of the page's own script, run with the globals it reads. */
function pageFunction(name: string, globals: Record<string, unknown>, locale: "zh" | "en" = "en"): (...args: unknown[]) => unknown {
  const script = pageScripts(NEXT_PAGE(locale)).sort((a, b) => b.length - a.length)[0]!;
  const source = (wanted: string) => {
    const start = script.indexOf(`function ${wanted}(`);
    assert.ok(start >= 0, `the page has ${wanted}`);
    let depth = 0;
    for (let i = script.indexOf("{", start); i < script.length; i++) {
      if (script[i] === "{") depth++;
      if (script[i] === "}" && --depth === 0) return script.slice(start, i + 1);
    }
    throw new Error(`${wanted} does not end`);
  };
  // What every page function asks about the page it is on (next-session-ui.ts): the page's own, unless the test gives its own.
  const scope = ["eachEntryWithLatestRoutineCards", "consentHistory", "besideOwn", "sessionIsMain", "sessionShows", "sessionHolds", "workedFor", "stepsFold", "stepLine", "stepWhole", "stepLooks", "stepsAt", "stepsKey", "stepsOrigin"].filter(one => one !== name && !(one in globals)).map(source).join("\n");
  // Inside a function of their own: declared at the top they would become properties of the globals a test hands on to the next call.
  return vm.runInNewContext(`(function () { ${scope}\nreturn (${source(name)}); })()`, withWork(globals)) as (...args: unknown[]) => unknown;
}

/**
 * The work as a page function reads it since it is held in the page's store (`taskRows`, INV-2853): for a test that hands
 * a function its work as `next.rows`, those rows, read when asked for so a test that changes them is seen.
 */
function withWork(globals: Record<string, unknown>): Record<string, unknown> {
  if (!("taskRows" in globals) && "next" in globals) Object.defineProperty(globals, "taskRows", { value: () => (globals.next as { rows?: unknown[] } | undefined)?.rows ?? [], enumerable: true });
  // A person's action reads again only the lists it changes (`readAgain`, INV-2853): a test that stands in for the read with `refreshSoon` is asked the same.
  if (!("readAgain" in globals) && typeof globals.refreshSoon === "function") Object.defineProperty(globals, "readAgain", { value: () => (globals.refreshSoon as () => void)(), enumerable: true });
  // The forms a person has open are held in the page's store (store.ui.forms, INV-2853): a test with no store of its own has none open.
  if (!("chat" in globals)) Object.defineProperty(globals, "chat", { value: {}, enumerable: true, writable: true });
  if (!("store" in globals)) Object.defineProperty(globals, "store", { value: { ui: { forms: {} } }, enumerable: true });
  return globals;
}

/** The page's own `itemTitle` (INV-2883), worded from the real messages of `locale`; `stallTitle` is what a stalled routine's title is. */
function titleOf(locale: "zh" | "en" = "en", stallTitle: (stall: unknown) => string = () => "a routine is not running"): (item: unknown) => string {
  const words = MESSAGES[locale], fill = pageFunction("fillWords", {}, locale) as (text: string, vars?: Record<string, unknown>) => string;
  const t = (key: string, vars?: Record<string, unknown>) => fill(words[key] ?? key, vars);
  return pageFunction("itemTitle", { stallTitle, MSG: words, t, titleVars: pageFunction("titleVars", { MSG: words, t }, locale) }, locale) as (item: unknown) => string;
}

test("staging refreshes an open same-agent template panel without switching details", async () => {
  type UiNode = {
    tag: string; cls: string; text: string; kids: UiNode[]; dataset: Record<string, string>;
    href: string; disabled: boolean; hidden: boolean; open: boolean; value: string;
    refresh?: () => void; querySelector?: (selector: string) => UiNode | null;
    appendChild(child: UiNode): void; replaceChildren(...children: UiNode[]): void; addEventListener(event: string, handler: () => void): void;
  };
  const makeNode = (tag: string, cls = "", text = ""): UiNode => ({
    tag, cls, text, kids: [], dataset: {}, href: "", disabled: false, hidden: false, open: false, value: "",
    appendChild(child) { this.kids.push(child); },
    replaceChildren(...children) { this.kids = children; },
    addEventListener() {},
  });
  const agentConfig = { forId: "cedar", template: null as null | { versions: { version: number; name: string; stagedAt: string }[] }, templateRequest: 0 };
  const member = { id: "cedar", open: "template" };
  const requests: { path: string; resolve: (value: unknown) => void }[] = [];
  const lazyFold = pageFunction("lazyFold", { member, el: makeNode, t: (key: string) => key }) as
    (title: string, key: string, draw: (body: UiNode) => void) => UiNode;
  let memberRenders = 0;
  const unsavedModel = makeNode("input");
  unsavedModel.value = "unsaved model edit";
  const templateFold = pageFunction("templateFold", {
    agentConfig, member, lazyFold, el: makeNode, t: (key: string) => key,
    getJson: (path: string) => new Promise<unknown>(resolve => requests.push({ path, resolve })),
    renderMember() { memberRenders++; unsavedModel.value = "saved model"; },
    postJson() { return Promise.resolve({}); }, toast() {}, failed() {}, fact: () => makeNode("div"), encodeURIComponent,
  }) as (agent: { id: string; name: string }) => UiNode;
  const template = templateFold({ id: "cedar", name: "Cedar" });
  assert.equal(requests.length, 1, "opening the template fold starts its initial request");
  member.open = "history";
  const history = lazyFold("History", "history", body => body.replaceChildren(makeNode("p", "", "history")));
  const memberPanel = makeNode("aside");
  memberPanel.appendChild(unsavedModel);
  memberPanel.appendChild(template);
  memberPanel.appendChild(history);
  memberPanel.querySelector = selector => {
    assert.equal(selector, 'details[data-lazy-fold="template"]');
    return template.dataset.lazyFold === "template" ? template : null;
  };
  const invalidateAgentTemplate = pageFunction("invalidateAgentTemplate", {
    agentConfig, member, $: () => memberPanel, renderMember() { memberRenders++; unsavedModel.value = "saved model"; },
  });
  const eventStream: { onmessage?: (message: { data: string; lastEventId: string }) => void } = {};
  const next = { view: "chat", agents: {} };
  const root = { addEventListener() {} };
  const told = { next, chat: { agentId: "", conversation: "main" }, renderSide() {}, pageEventSlices: () => [], sliceSoon() {}, refreshSoon() {}, panelChanged() {}, chatEvent() {}, cardsEvent() {}, boxSetupEvent() {}, directoryEvent() {}, render() {}, invalidateAgentTemplate, ...storeFunctions() };
  const nextStart = pageFunction("nextStart", {
    pageEvent: pageFunction("pageEvent", told), // the stream's one way in (INV-2853): the page's own
    streamOpen: pageFunction("streamOpen", { EventSource: function (path: string) { assert.equal(path, "/api/events"); return eventStream; }, pageEvent: pageFunction("pageEvent", told), stream: {}, streamState() {}, store: (told as Record<string, unknown>).store, storeCheckpoint: () => "same" }),
    getJson: () => new Promise(() => {}),
    document: { addEventListener() {}, querySelectorAll: () => [], body: { classList: { add() {} } } },
    window: { addEventListener() {} },
    $: () => root,
    location: { search: "" },
    navigator: { userAgent: "" },
    URLSearchParams,
    next,
    panel: { taskId: "", task: null },
    settings: { pane: "" },
    EventSource: function (path: string) { assert.equal(path, "/api/events"); return eventStream; },
    readViewAddress() {}, panelStart() {}, editsStart() {}, holdPress() {}, dockStart() {}, composerStart() {}, chatStart() {}, draftsStart() {}, typingStart() {}, threadStart() {},
    screenStart() {}, memberStart() {}, cardsStart() {}, localStart() {}, attachStart() {}, refresh() {},
    refreshSoon() {}, panelChanged() {}, chatEvent() {}, cardsEvent() {}, boxSetupEvent() {}, directoryEvent() {},
    invalidateAgentTemplate,
  });
  nextStart();
  assert.ok(eventStream.onmessage);
  eventStream.onmessage({ data: JSON.stringify({ type: "template_staged", agentId: "other" }), lastEventId: "" });
  assert.equal(agentConfig.template, null, "another agent's event does not change this agent's cache");
  assert.equal(requests.length, 1, "another agent's event does not refresh the open fold");
  assert.equal(agentConfig.templateRequest, 1, "another agent's event does not invalidate this request");
  assert.equal(member.id, "cedar", "another agent's stage does not switch the selected agent");

  assert.equal(template.open, true);
  assert.equal(history.open, true, "both folds can remain open even though history was opened last");
  assert.equal(member.open, "history", "the last-open scalar does not describe the template fold");
  eventStream.onmessage({ data: JSON.stringify({ type: "template_staged", agentId: "cedar" }), lastEventId: "" });
  assert.equal(requests.length, 2, "staging refreshes the actually open template fold despite history being last opened");
  assert.equal(memberRenders, 0, "staging does not rebuild the whole settings panel");
  assert.equal(unsavedModel.value, "unsaved model edit", "an unrelated unsaved setting remains untouched");
  assert.equal(member.id, "cedar", "refreshing keeps the staged agent selected");

  const staged = { versions: [{ version: 1, name: "Cedar", stagedAt: "2026-12-02T08:00:00Z" }] };
  requests[1]!.resolve(staged);
  await new Promise<void>(resolve => setImmediate(resolve));
  const nodes = (node: UiNode): UiNode[] => [node, ...node.kids.flatMap(nodes)];
  assert.equal(agentConfig.template, staged);
  assert.equal(nodes(template).find(node => node.tag === "a")?.href, "/api/templates/download?agent=cedar&version=1");
  assert.equal(unsavedModel.value, "unsaved model edit", "updating the fold body preserves unsaved sibling fields");
  assert.equal(template.open, true);
  assert.equal(history.open, true);

  requests[0]!.resolve({ versions: [{ version: 0, name: "Stale", stagedAt: "2026-12-02T07:00:00Z" }] });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(agentConfig.template, staged, "an in-flight response from before staging cannot replace the staged data");
  assert.equal(nodes(template).find(node => node.tag === "a")?.href, "/api/templates/download?agent=cedar&version=1");

  memberPanel.hidden = true;
  agentConfig.template = { versions: [] };
  eventStream.onmessage({ data: JSON.stringify({ type: "template_staged", agentId: "cedar" }), lastEventId: "" });
  assert.equal(agentConfig.template, null, "a closed panel still invalidates stale data for its next open");
  assert.equal(requests.length, 2, "a closed panel is not redrawn");
  assert.equal(memberRenders, 0);

  const agentConfigFor = pageFunction("agentConfigFor", { agentConfig, STANDING_NAMES: ["AGENTS.md", "SOUL.md", "USER.md", "HEARTBEAT.md"] });
  agentConfigFor("cedar");
  assert.equal(agentConfig.template, null, "reopening the same agent retains the invalidated state");
});

test("opening Computers refreshes inventory even if the tab was already open", () => {
  const next = { view: "work" }, settings = { pane: "team" }, visits: string[] = [];
  const opened = { dataset: {} };
  const renderOpenedView = pageFunction("renderOpenedView", {
    next,
    render: () => {},
    refresh: () => visits.push("refresh " + next.view),
  });
  const selectView = pageFunction("selectView", { next, settings, leaveSettingsPane: pageFunction("leaveSettingsPane", { settings }) });
  const openView = pageFunction("navigateView", {
    selectView, settings, document: { body: opened }, renderOpenedView,
    writeViewAddress: (view: string) => visits.push("?view=" + view),
  });
  openView("boxes");
  openView("work");
  openView("boxes");
  openView("boxes");
  assert.deepEqual(visits, ["?view=boxes", "refresh boxes", "?view=work", "?view=boxes", "refresh boxes", "?view=boxes", "refresh boxes"]);
  assert.equal(settings.pane, "");
  assert.deepEqual(opened.dataset, { open: "1" });
});

test("personal computer creation has a request ID on HTTP without randomUUID", () => {
  let calls = 0;
  const requestId = pageFunction("personalComputerRequestId", {
    crypto: { getRandomValues: (bytes: Uint8Array) => bytes.fill(++calls) },
  });
  const first = requestId(), second = requestId();
  assert.match(String(first), /^[A-Za-z0-9_-]{1,100}$/);
  assert.notEqual(first, second);
  assert.equal(calls, 2);
});

test("Mine Tokens guides an unsigned fresh install to bootstrap and handles an owner refusal", async () => {
  const mine = { setup: null as null | { admins: number; bootstrap: boolean }, needsPerson: false, issued: "", tokens: [] };
  const settings = { me: { identity: null as string | null } };
  const { MESSAGES } = await import("../i18n/messages.ts");
  const t = (key: string) => MESSAGES.en[key] ?? key;
  const globals = { mine, settings, el: fakeEl, t };
  const notice = pageFunction("tokenSetupNotice", globals) as () => Fake | null;
  const all = (node: Fake): Fake[] => [node, ...node.kids.flatMap(all)];
  const loadMine = pageFunction("loadMine", { ...pageRead,
    mine, next: { view: "settings" }, render: () => {},
    getJson: (path: string) => Promise.resolve(path === "/api/mcp" ? { setup: { admins: 0, bootstrap: true }, tokens: [] } : {}),
  });
  loadMine(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(all(notice()!).find(node => node.href)?.href, "/bootstrap");
  assert.ok(all(notice()!).some(node => node.text.includes("bootstrap-code")));
  mine.setup!.bootstrap = false;
  assert.ok(all(notice()!).some(node => node.text.includes("repair the local roster")));
  assert.ok(all(notice()!).every(node => !node.href), "closed bootstrap is not linked");
  mine.setup!.admins = 1; assert.equal(notice(), null);
  mine.setup = { admins: 0, bootstrap: true }; settings.me.identity = "feishu:driver";
  assert.equal(notice(), null, "a signed-in driver does not need initialization");
  settings.me.identity = null; mine.setup = null;
  assert.equal(notice(), null, "unknown setup state does not invent a bootstrap path");
  let failure: unknown, loaded = 0;
  const tokensBlock = pageFunction("tokensBlock", { ...pageRead,
    ...globals, tokenSetupNotice: notice, loadMine: () => { loaded++; }, failed: (error: unknown) => { failure = error; },
    postJson: () => Promise.reject({ data: { code: "token-needs-person" } }),
  }) as () => Fake;
  all(tokensBlock()).find(node => node.text === t("ui.next.mine.issue"))!.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(mine.needsPerson, true); assert.equal(loaded, 1); assert.equal(failure, undefined);
  assert.ok(all(notice()!).some(node => node.text.includes("Sign in as a driver or administrator")));
  mine.setup = { admins: 0, bootstrap: true };
  assert.equal(all(notice()!).find(node => node.href)?.href, "/bootstrap", "a refusal keeps the available first-admin path");
});

test("welcome setup uses the latest box result even when setup is the last response", async () => {
  const screen = drawFirstScreen({ state: { agents: [], box: {} }, computers: { boxes: [{ id: "b1", name: "Default", connected: false }], own: "b1" },
    setup: { installationId: "fresh", edition: "personal", key: true }, me: { role: "admin", identity: null } });
  const sandboxStep = () => texts(screen.page.setupCard!()!.kids.find((row: PageFake) => texts(row).some(text => text.startsWith("ui.first.step.sandbox"))));
  let finishSetup!: (setup: unknown) => void;
  const delayedSetup = new Promise(resolve => { finishSetup = resolve; });
  const drawn: string[][] = [];
  Object.assign(screen.globals, { panel: {}, rereadRole: () => {}, failed: (error: unknown) => { throw error; }, render: () => { drawn.push(sandboxStep()); },
    getJson: (path: string) => path === "/api/setup" ? delayedSetup : path.startsWith("/api/boxes") ? Promise.resolve({ boxes: [{ id: "b1", name: "Default", connected: true }], own: "b1" }) : Promise.resolve({ agents: [], box: {} }) });
  const refresh = pageFunctions(["refresh", ...LIST_READS], screen.globals).refresh!;
  assert.deepEqual(sandboxStep(), ["○", "ui.first.step.sandbox · ui.first.state.stopped", "ui.first.startIt"]);
  const pending = refresh();
  await new Promise(resolve => setImmediate(resolve));
  finishSetup({ installationId: "fresh", edition: "personal", key: true });
  await pending;
  assert.deepEqual(drawn, [["✓", "ui.first.step.sandbox · ui.first.state.ready"]], "the refresh redraws the card from the new boxes and setup");
});

test("saving a model key takes the model step off Getting started without reloading the page (INV-2323)", async () => {
  const screen = drawFirstScreen({ state: { agents: [{ id: "ada", name: "Ada", boxId: "b1" }], box: {} }, computers: { boxes: [{ id: "b1", name: "Default", connected: true }], own: "b1" },
    setup: { installationId: "fresh", edition: "personal", key: false }, me: { role: "admin", identity: null } });
  const modelStep = () => texts(screen.page.setupCard!()).filter(text => text.startsWith("ui.first.model"));
  assert.deepEqual(modelStep(), ["ui.first.model.none", "ui.first.model.choose"]);
  let saved = false;
  Object.assign(screen.globals, {
    model: { config: { presets: [{ name: "minimax", label: "MiniMax", model: "MiniMax-M2", keyPresent: false }], config: {}, settings: {}, effective: {} } },
    panel: {}, rereadRole() {}, loadModel() {}, toast() {}, failed: (error: unknown) => { throw error; },
    postJson: (path: string) => { assert.equal(path, "/api/config"); saved = true; return Promise.resolve({ note: "Saved and in force" }); },
    // What the server answers once the key is saved; before, /api/setup said key: false.
    getJson: (path: string) => Promise.resolve(path === "/api/setup" ? { installationId: "fresh", edition: "personal", key: saved }
      : path.startsWith("/api/boxes") ? { boxes: [{ id: "b1", name: "Default", connected: true }], own: "b1" } : { agents: [{ id: "ada", name: "Ada", boxId: "b1" }], box: {} }),
  });
  const page = pageFunctions(["modelPicker", "modelForm", "modelBody", "selectOf", "labelled", "modelKeySource", "wireNote", "refresh", ...LIST_READS], screen.globals);
  const all = (node: PageFake): PageFake[] => [node, ...node.kids.flatMap(all)];
  const form = all(page.modelForm!() as PageFake) as (PageFake & { id?: string; value?: string })[];
  for (const input of form) if (input.value === undefined) input.value = "";
  form.find(node => node.id === "set-key")!.value = "sk-test";
  form.find(node => node.id === "set-save")!.press!();
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(saved, true);
  assert.deepEqual(modelStep(), [], "back in the conversation, the list no longer asks for a model");
});

test("a rejected custom configuration stays editable, while a saved but inactive configuration reloads", async () => {
  const screen = drawFirstScreen({ state: { agents: [], box: {} }, computers: { boxes: [], own: "" },
    setup: {}, me: { role: "admin" }, t: (key, vars) => vars?.error ?? key });
  let reads = 0, saved = false;
  const el = screen.globals.el as (tag: string, cls?: string, text?: string) => PageFake;
  const roles = new Map<PageFake, string>();
  Object.assign(screen.globals, {
    el: (tag: string, cls?: string, text?: string) => {
      const node = el(tag, cls, text);
      Object.assign(node, { setAttribute: (name: string, value: string) => { if (name === "role") roles.set(node, value); } });
      return node;
    },
    model: { config: { presets: [{ name: "minimax" }, { name: "custom" }], config: { provider: "minimax" } } },
    loadModel: () => { reads++; }, refresh: () => { reads++; }, toast() {},
    postJson: (_path: string, body: Record<string, unknown>) => {
      assert.equal(body.provider, "custom");
      assert.equal(body.customModelSlot, "work-proxy");
      assert.equal(body.baseUrl, null);
      return Promise.reject(Object.assign(new Error("Enter a model, key and endpoint."), { data: { saved } }));
    },
  });
  const page = pageFunctions(["modelPicker", "modelForm", "modelBody", "selectOf", "labelled", "modelKeySource", "wireNote"], screen.globals);
  const all = (node: PageFake): PageFake[] => [node, ...node.kids.flatMap(all)];
  const nodes = all(page.modelForm!() as PageFake) as (PageFake & { id?: string; value?: string; focus: () => void })[];
  for (const node of nodes) node.value ??= "";
  const provider = nodes.find(node => node.id === "set-provider")!, slot = nodes.find(node => node.id === "set-custom-slot")!;
  const name = nodes.find(node => node.id === "set-custom-slot-name")!, save = nodes.find(node => node.id === "set-save")!;
  provider.value = "custom"; slot.value = "default"; provider.press!();
  name.focus = () => {};
  slot.value = ""; slot.press!(); name.value = "work-proxy";
  save.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 0);
  assert.equal(save.disabled, false);
  assert.equal(name.value, "work-proxy");
  assert.equal(provider.value, "custom");
  assert.equal(name.hidden, false);
  const note = nodes.find(node => node.id === "set-note")!;
  assert.equal(note.textContent, "Enter a model, key and endpoint.");
  assert.equal(roles.get(note), "status");
  saved = true;
  save.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2, "an applied-state failure still reloads what was saved");
});

test("a named Custom endpoint shows its own compact-at, and saving sends the edited number", async () => {
  const screen = drawFirstScreen({ state: { agents: [], box: {} }, computers: { boxes: [], own: "" },
    setup: {}, me: { role: "admin" }, t: (key: string) => key });
  const posted: Record<string, unknown>[] = [];
  Object.assign(screen.globals, {
    model: { config: { presets: [{ name: "minimax" }, { name: "custom" }], config: { provider: "custom", customModelSlot: "long" },
      customModelSlots: [{ name: "default" }, { name: "long", model: "m", baseUrl: "https://long.example", contextWindow: 400000, compactAtTokens: 250000 }] } },
    loadModel() {}, refresh() {}, toast() {},
    postJson: (_path: string, body: Record<string, unknown>) => { posted.push(body); return Promise.resolve({}); },
  });
  const page = pageFunctions(["modelPicker", "modelForm", "modelBody", "selectOf", "labelled", "modelKeySource", "wireNote"], screen.globals);
  const all = (node: PageFake): PageFake[] => [node, ...node.kids.flatMap(all)];
  const nodes = all(page.modelForm!() as PageFake) as (PageFake & { id?: string; value?: string; type?: string })[];
  for (const node of nodes) node.value ??= "";
  const provider = nodes.find(node => node.id === "set-provider")!, slot = nodes.find(node => node.id === "set-custom-slot")!;
  provider.value = "custom"; provider.press!(); slot.value = "long"; slot.press!();
  const label = nodes.findLast(node => texts(node).includes("ui.next.model.option.compactAtTokens") && node.kids.length > 0)!;
  const field = (all(label) as typeof nodes).find(node => node.type === "number")!;
  assert.equal(String(field.value), "250000", "the saved number is shown under the endpoint's options");
  field.value = "300000";
  nodes.find(node => node.id === "set-save")!.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(posted[0]?.compactAtTokens, 300000);
  assert.equal(posted[0]?.contextWindow, 400000, "the window beside it is kept");
});

test("the model form shows the custom provider's protocol source under its choice, and the choice starts at the protocol in effect (INV-2963)", () => {
  const screen = drawFirstScreen({ state: { agents: [], box: {} }, computers: { boxes: [], own: "" }, setup: { installationId: "i", edition: "personal", key: true }, me: { role: "admin", identity: null } });
  const presets = [{ name: "deepseek", label: "DeepSeek", model: "d", keyPresent: true }, { name: "custom", label: "custom", model: "unknown", keyPresent: true, wire: "openai", wireSource: "environment" }];
  Object.assign(screen.globals, { model: { config: { presets, config: { provider: "custom" }, settings: {}, effective: { wire: "anthropic" } } }, panel: {}, loadModel() {}, toast() {}, failed() {} });
  const page = pageFunctions(["modelPicker", "modelForm", "modelBody", "selectOf", "labelled", "modelKeySource", "wireNote", "refresh", ...LIST_READS], screen.globals);
  const all = (node: PageFake): PageFake[] => [node, ...node.kids.flatMap(all)];
  const nodes = all(page.modelForm!() as PageFake) as (PageFake & { hidden?: boolean; selected?: boolean; value?: string; textContent?: string })[];
  const why = nodes.find(node => texts(node).includes("ui.next.model.wireEnvironment"));
  assert.ok(why, "the environment variable is named as what decides the protocol");
  assert.notEqual(why.hidden, true, "shown while custom is chosen");
  const chosen = nodes.filter(node => node.selected === true).map(node => node.value);
  assert.ok(chosen.includes("openai"), "the protocol choice starts at the custom provider's protocol, not the live model's");
  // The Base URL's rule follows the protocol (INV-2967): switching to Anthropic says to stop before /v1.
  const rule = nodes.find(node => node.textContent === "ui.next.model.baseUrl.openai");
  assert.ok(rule && rule.hidden !== true, "the OpenAI rule is shown under the address");
  const wire = nodes.find(node => node.kids.some(kid => (kid as { value?: string }).value === "anthropic") && node.kids.some(kid => (kid as { value?: string }).value === "openai"))!;
  Object.assign(wire, { value: "anthropic" }); wire.press!();
  assert.equal(rule.textContent, "ui.next.model.baseUrl.anthropic");
});

test("reopening Boxes settings refreshes its status and preserves the settings route", () => {
  const boxSet = { config: null as object | null };
  const writes: unknown[][] = [];
  let loads = 0;
  const next = {};
  const renderOpenedView = pageFunction("renderOpenedView", { next, render() {} });
  const settings = { pane: "" };
  const selectView = pageFunction("selectView", { next, settings, settingsPane: (key: unknown) => key });
  const navigateView = pageFunction("navigateView", {
    selectView, settings, document: { body: { dataset: {} } },
    writeViewAddress: (...args: unknown[]) => writes.push(args), renderOpenedView,
  });
  const open = pageFunction("openSettingsPane", {
    navigateView, boxSet, loadBoxSet: () => { loads++; }, canDriveAgents: () => true, settingsPanes: () => ["boxes"],
  });
  open("boxes");
  assert.equal(loads, 0, "the first render loads the previously unseen pane");
  boxSet.config = {};
  open("boxes");
  assert.equal(loads, 1, "reopening the pane refreshes the cached boxes");
  assert.deepEqual(writes, [["settings", "boxes"], ["settings", "boxes"]]);
});

test("member Settings opens connectors, skills, security and org topology in grouped two-column workspace while blocking admin panes (INV-2776)", () => {
  const settings = { pane: "model", me: { role: "driver" }, returnView: "chat" };
  let org = true;
  const fail = () => assert.fail("an admin-only installation setting was rendered for a member");
  const rendered: string[] = [];
  const settingPanes = pageFunction("settingsPanes", {
    canOperateInstallation: () => settings.me.role === "admin",
    canDriveAgents: () => settings.me.role !== "viewer",
    isOrganisation: () => org,
    shellPanes: () => [],
  });
  assert.deepEqual(
    [...(settingPanes() as string[])],
    ["mine", "memory", "doors", "boxes", "skills", "vault", "supervision", "appearance", "topology"],
    "driver in an organisation sees general, connectors, security and topology panes",
  );
  org = false;
  assert.deepEqual(
    [...(settingPanes() as string[])],
    ["mine", "memory", "doors", "boxes", "skills", "vault", "supervision", "appearance"],
    "personal driver omits organisation topology",
  );
  settings.me.role = "viewer";
  assert.deepEqual([...(settingPanes() as string[])], ["mine", "appearance"], "a viewer may connect a phone, so has the page that lists and removes it");
  settings.me.role = "driver";
  org = true;
  const navigations: string[][] = [];
  const openSettingsPane = pageFunction("openSettingsPane", {
    settingsPanes: settingPanes,
    canDriveAgents: () => settings.me.role !== "viewer",
    navigateView: (view: string, pane: string) => { navigations.push([view, pane]); settings.pane = pane; },
  });
  const wsCtx = vm.createContext({});
  vm.runInContext(NEXT_SETTINGS_WORKSPACE_JS, wsCtx);
  const settingsGroupsFor = wsCtx.settingsGroupsFor as (panes: string[]) => { key: string; panes: string[] }[];
  const renderSettingsPaneContent = pageFunction("renderSettingsPaneContent", {
    NATIVE_PANES: { appearance: () => rendered.push("appearance"), model: fail, mine: () => rendered.push("mine"), doors: () => rendered.push("doors"), boxes: () => rendered.push("boxes"), skills: () => rendered.push("skills"), vault: () => rendered.push("vault"), topology: () => rendered.push("topology") },
    renderMemberDoorsSummary: () => rendered.push("member-doors"),
    renderMemberBoxesSummary: () => rendered.push("member-boxes"),
    renderMemberPermissionsSummary: () => rendered.push("member-permissions"),
  });
  const settingsPaneAbout = pageFunction("settingsPaneAbout", { settings, canDriveAgents: () => settings.me.role !== "viewer", isOrganisation: () => org, t: String });
  const renderSettings = pageFunction("renderSettings", {
    settings, settingsPaneAbout, settingsPanes: settingPanes, settingsShown: pageFunction("settingsShown", { settings, settingsPanes: settingPanes }), settingsGroupsFor, renderSettingsPaneContent,
    $: () => ({ content: { cloneNode: () => fakeEl("div") } }),
    canOperateInstallation: () => false, openSettingsPane, renderLongWork: fail,
    returnFromSettings: () => navigations.push(["chat", ""]), el: fakeEl, t: String, URLSearchParams, location: { search: "" },
  });
  const view = fakeEl("div");
  renderSettings(view);
  const shell = view.kids[0]!;
  assert.equal(shell.cls, "settings-shell");
  const navGroups = shell.kids[0]!.kids.filter(group => group.dataset.settingsGroup).map(group => ({
    key: group.dataset.settingsGroup,
    panes: group.kids.slice(1).map(item => item.dataset.settingsPane),
  }));
  assert.deepEqual(navGroups, [
    { key: "general", panes: ["mine", "appearance", "memory"] },
    { key: "connectors", panes: ["doors", "boxes", "skills"] },
    { key: "security", panes: ["vault", "supervision"] },
    { key: "org", panes: ["topology"] },
  ]);
  openSettingsPane("model");
  openSettingsPane("audit");
  openSettingsPane("organisation");
  assert.deepEqual(navigations, [], "admin-only panes cannot be opened by deep link");
  openSettingsPane("doors");
  const doorsView = fakeEl("div");
  renderSettings(doorsView);
  assert.deepEqual(rendered, ["mine", "doors"]);
  settings.me.role = "viewer";
  openSettingsPane("model");
  const viewer = fakeEl("div");
  renderSettings(viewer);
  assert.equal(rendered.at(-1), "mine", "a viewer gets their phones and device preferences, even after losing access to Channels");
});

test("collapsible left sidebar persists manual toggle and auto-collapses in Settings (INV-2776)", () => {
  const store: Record<string, string> = {};
  const toggle = fakeEl("button");
  const body = { dataset: {} as Record<string, string> };
  const next = { view: "chat" };
  const ctx = vm.createContext({
    localStorage: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = v; },
    },
    document: { body, querySelectorAll: () => [] },
    window: { innerWidth: 1120, addEventListener() {} },
    $: (id: string) => (id === "side-toggle" ? toggle : null),
    t: (key: string) => key,
    next,
  });
  vm.runInContext(NEXT_SIDEBAR_COLLAPSE_JS, ctx);
  vm.runInContext("sideCollapseStart()", ctx);
  assert.equal(body.dataset.sideCollapsed, undefined, "expanded by default in chat");
  next.view = "settings";
  vm.runInContext("syncSideCollapseForContext()", ctx);
  assert.equal(body.dataset.sideCollapsed, "1", "auto-collapses in Settings to avoid 3-column crowding");
  next.view = "chat";
  vm.runInContext("syncSideCollapseForContext()", ctx);
  assert.equal(body.dataset.sideCollapsed, undefined, "auto-restores when returning to chat");
  vm.runInContext("toggleSideCollapse()", ctx);
  assert.equal(body.dataset.sideCollapsed, "1");
  assert.equal(store["lumen-side-collapsed"], "1", "manual collapse persists in localStorage");
  vm.runInContext("toggleSideCollapse()", ctx);
  assert.equal(body.dataset.sideCollapsed, undefined);
  assert.equal(store["lumen-side-collapsed"], "0");
});

test("Files separates workspace deliverables from collapsed System files (INV-2776)", async () => {
  const boxes = [{ id: "own", name: "Your sandbox" }];
  const node = (tag: string, cls = "", text = "") => ({
    tag, cls, text, kids: [] as unknown[], dataset: {} as Record<string, string>, classList: { add() {} },
    appendChild(child: unknown) { this.kids.push(child); },
    addEventListener() {},
    setAttribute() {},
  });
  let view = node("main");
  const context = vm.createContext({
    boxes: { list: boxes }, chat: { box: "own" }, next: { view: "files" },
    boxById: (id: string) => boxes.find(b => b.id === id),
    el: node, t: (key: string, vars?: { n?: number }) => key + (vars?.n !== undefined ? ":" + vars.n : ""),
    bytes: (n: number) => String(n),
    getJson: () => Promise.resolve({
      root: "/work",
      path: "/work",
      entries: [
        { name: "report.md", type: "file", size: 120 },
        { name: "AGENTS.md", type: "file", size: 80 },
        { name: "SOUL.md", type: "file", size: 60 },
        { name: "MEMORY.md", type: "file", size: 40 },
        { name: "subagents", type: "directory" },
        { name: ".env", type: "file", size: 10 },
      ],
    }),
    render: () => { view = node("main"); vm.runInContext("renderFiles(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(NEXT_FILE_ICONS_JS, context);
  vm.runInContext(NEXT_FILES_JS, context);
  vm.runInContext("render()", context);
  await Promise.resolve();
  const list = view.kids[0] as ReturnType<typeof node>;
  const primaryNames = list.kids.filter(k => (k as ReturnType<typeof node>).cls === "file").map(k => JSON.stringify(k));
  assert.equal(primaryNames.length, 1, "only deliverable report.md stays in the primary list");
  assert.match(primaryNames[0]!, /report\.md/);
  Object.assign(context, { startBox() {}, getJson: async () => { throw new Error("Update the sandbox"); } });
  vm.runInContext('readWorkFiles("own", "/work/chats")', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(JSON.stringify(view), /Update the sandbox/);
  assert.doesNotMatch(JSON.stringify(view), /ui.next.box.start/);
  Object.assign(boxes[0]!, { connected: false });
  context.render();
  assert.match(JSON.stringify(view), /ui.next.box.start/);
  const sysFold = list.kids.find(k => (k as ReturnType<typeof node>).dataset.foldKey === "files-system") as ReturnType<typeof node>;
  assert.ok(sysFold, "system files fold is rendered at the bottom");
  assert.equal((sysFold.kids[0] as ReturnType<typeof node>).text, "ui.next.files.systemFiles:5");
  const sysJson = JSON.stringify(sysFold);
  for (const name of ["AGENTS.md", "SOUL.md", "MEMORY.md", "subagents/", ".env"]) {
    assert.match(sysJson, new RegExp(name.replace(".", "\\.")));
  }
});

test("Agent right drawer renders Activity, Approvals with count badge, Identity SOUL+MEMORY cards and Config (INV-2776)", async () => {
  const inner = fakeEl("div");
  const memberTitle = fakeEl("b");
  const memberPanel = { hidden: false };
  const openedSettings: string[] = [];
  const ctx = vm.createContext({
    ...storeFunctions(),
    el: fakeEl, t: (key: string, vars?: { n?: number }) => key + (vars?.n !== undefined ? ":" + vars.n : ""),
    tCount: (key: string, n: number) => key + ":" + n,
    initial: (s: string) => s.slice(0, 1).toUpperCase(),
    $: (id: string) => (id === "member-inner" ? inner : id === "member-title" ? memberTitle : id === "member" ? memberPanel : null),
    next: {
      agents: { ada: { id: "ada", name: "Ada", title: "Research lead", description: "Careful analyst", boxId: "own", tools: ["read_file", "bash"], running: true } },
      mine: [{ id: "a1", agentId: "ada", kind: "approval", title: "Run deploy" }],
    },
    taskRows: () => [{ id: "t1", assigneeId: "ada", title: "Draft memo" }],
    member: { id: "ada", creating: false, paused: {}, allTools: ["read_file", "bash", "web"], open: "" },
    boxById: () => ({ id: "own", name: "Your sandbox", yours: true, connected: false }),
    boxesKnown: () => [], mySandboxes: () => [{ id: "own", state: "stopped" }],
    sandboxTitle: () => "Your sandbox",
    settingsPanes: () => ["mine", "memory", "doors", "skills"],
    openSettingsPane: (pane: string) => openedSettings.push(pane),
    closeMember: () => { memberPanel.hidden = true; },
    workRow: (row: { title: string }) => fakeEl("div", "row", row.title),
    inboxRow: (item: { title: string }) => fakeEl("div", "row", item.title),
    getJson: () => Promise.resolve({ entries: [{ text: "Prefers concise tables" }, { text: "Uses zh" }] }),
    renderMember: () => {
      inner.kids.length = 0;
      vm.runInContext("renderAgentDrawerHeader(inner, next.agents.ada, agentDrawerApprovals('ada').length); renderAgentDrawerIdentity(inner, next.agents.ada);", Object.assign(ctx, { inner }));
    },
  });
  vm.runInContext(NEXT_AGENT_CONFIG_JS + NEXT_AGENT_DRAWER_JS, ctx);
  vm.runInContext("renderMember()", ctx);
  await Promise.resolve();
  const flatText = (n: Fake): string => [n.text, ...n.kids.map(flatText)].filter(Boolean).join(" | ");
  const serialized = flatText(inner);
  assert.match(serialized, /Ada/);
  assert.match(serialized, /ui\.next\.drawer\.tab\.approvals/);
  assert.match(serialized, /Careful analyst/);
  assert.ok(serialized.includes("Your sandbox · ui.first.state.stopped"));
  ctx.boxById = () => ({ id: "own", connected: true });
  ctx.mySandboxes = () => [{ id: "other", state: "stopped" }, { id: "own", state: "ready" }];
  ctx.renderMember();
  assert.ok(flatText(inner).includes("Your sandbox · ui.first.state.ready"));
  ctx.boxById = () => undefined;
  ctx.renderMember();
  assert.ok(!flatText(inner).includes("ui.first.state.ready"));
  assert.match(serialized, /ui\.next\.drawer\.memoryCount:2/);
  inner.kids.length = 0;
  vm.runInContext("renderAgentDrawerApprovals(inner, next.agents.ada)", ctx);
  assert.match(flatText(inner), /Run deploy/);
  inner.kids.length = 0;
  vm.runInContext("renderAgentDrawerActivity(inner, next.agents.ada)", ctx);
  assert.match(flatText(inner), /Draft memo/);
});

test("INV-2799: disabled/compact CSS rules, drawer /api/memory/agent + SOUL.md, root-only system fold, and single-layer Esc", async () => {
  // 1. Controls CSS: :where() base input, explicit :disabled rule, no duplicate .teams:not([hidden]) in next-page-ui.ts
  const controlsCss = readFileSync(new URL("./next-controls-ui.ts", import.meta.url), "utf8");
  const pageCss = readFileSync(new URL("./next-page-ui.ts", import.meta.url), "utf8");
  assert.match(controlsCss, /:where\(input:not\(\[type="checkbox"\]\)/, "base input rule uses :where() so compact controls win");
  assert.match(controlsCss, /:disabled,\s*\ntextarea:disabled\s*\{/, "disabled inputs have explicit disabled styling");
  assert.equal(pageCss.includes(".teams:not([hidden]) {"), false, "duplicate .teams:not([hidden]) rule removed from next-page-ui.ts");

  // 2. Agent drawer fetches /api/memory/agent (reads `own`) and /api/standing (renders SOUL.md)
  const urls: string[] = [];
  const inner = fakeEl("div");
  const memberPanel = { hidden: false };
  const drawerCtx = vm.createContext({
    el: fakeEl, t: (key: string) => key, tCount: (key: string, n: number) => `${key}:${n}`,
    initial: (s: string) => s.slice(0, 1).toUpperCase(),
    $: (id: string) => (id === "member" ? memberPanel : null),
    next: { agents: { ada: { id: "ada", name: "Ada", title: "Lead", description: "Generic desc", boxId: "own", tools: [] } }, mine: [], rows: [] },
    member: { id: "ada", creating: false, paused: {}, allTools: [], open: "" },
    boxById: () => ({ id: "own", name: "Sandbox", yours: true }),
    sandboxTitle: () => "Sandbox",
    settingsPanes: () => ["mine", "memory", "doors", "skills"],
    openSettingsPane: () => {},
    closeMember: () => { memberPanel.hidden = true; },
    getJson: (u: string) => {
      urls.push(u);
      if (u.startsWith("/api/memory/agent")) return Promise.resolve({ agent: "ada", own: [{ key: "k1", text: "Always verify totals", status: "active" }] });
      if (u.startsWith("/api/standing")) return Promise.resolve({ agent: "ada", files: { "SOUL.md": "Speak plainly and check every number." } });
      return Promise.resolve({});
    },
    renderMember: () => {
      inner.kids.length = 0;
      vm.runInContext("renderAgentDrawerIdentity(inner, next.agents.ada)", Object.assign(drawerCtx, { inner }));
    },
  });
  vm.runInContext(NEXT_AGENT_CONFIG_JS + NEXT_AGENT_DRAWER_JS, drawerCtx);
  vm.runInContext("renderMember()", drawerCtx);
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(urls.some(u => u === "/api/memory/agent?agent=ada"), "must fetch /api/memory/agent");
  assert.ok(urls.some(u => u === "/api/standing?agent=ada"), "must fetch /api/standing for SOUL.md");
  const flatText = (n: Fake): string => [n.text, ...n.kids.map(flatText)].filter(Boolean).join(" | ");
  const out = flatText(inner);
  assert.match(out, /ui\.next\.drawer\.memoryCount:1/);
  assert.match(out, /Speak plainly and check every number\./);

  // 3. Files system fold only applies at sandbox root, never inside user subdirectories named `memory`
  const subBoxes = [{ id: "own", name: "Sandbox", connected: true }];
  const mkNode = (tag: string, cls = "", text = "") => Object.assign(fakeEl(tag, cls, text), { classList: { add() {} } });
  let subView = mkNode("main");
  const filesCtx = vm.createContext({
    next: { view: "files" },
    chat: { box: "own" },
    boxes: { list: subBoxes, loading: false },
    boxById: (id: string) => subBoxes.find(b => b.id === id),
    el: mkNode, t: (key: string) => key, bytes: (n: number) => String(n),
    getJson: () => Promise.resolve({
      root: "/work",
      path: "/work/project",
      entries: [
        { name: "memory", type: "directory" },
        { name: "README.md", type: "file", size: 20 },
      ],
    }),
    render: () => { subView = mkNode("main"); vm.runInContext("renderFiles(subView)", Object.assign(filesCtx, { subView })); },
  });
  vm.runInContext(NEXT_FILE_ICONS_JS, filesCtx);
  vm.runInContext(NEXT_FILES_JS, filesCtx);
  vm.runInContext("render()", filesCtx);
  await Promise.resolve();
  const subList = subView.kids[0]!;
  assert.equal(subList.kids.find(k => k.dataset.foldKey === "files-system"), undefined, "subdirectory `memory` must not be folded as system file");
  assert.equal(subList.kids.filter(k => k.cls === "file").length, 2, "both memory/ and README.md stay in primary list");

});

test("Esc closes the agent drawer over a prefilled edit page, guards a real draft, and never closes the layer under it too (INV-2799, INV-2822)", () => {
  type Listener = { run: (event: unknown) => void; capture: boolean };
  type Node = { hidden?: boolean; value?: string; defaultValue?: string; type?: string; tagName?: string; kids: Node[]; appendChild(kid: Node): void; addEventListener(): void; querySelectorAll(): Node[] };
  const node = (tag = "div"): Node => {
    const one: Node = { tagName: tag.toUpperCase(), kids: [], appendChild(kid) { one.kids.push(kid); }, addEventListener() {}, querySelectorAll: () => [] };
    return one;
  };
  const listeners: Listener[] = [], fields: Node[] = [];
  const drawer = { ...node(), hidden: false, querySelectorAll: () => fields }, panel = { ...node(), hidden: false }, ids: Record<string, Node> = { member: drawer, panel, scrim: node() };
  const document = { activeElement: node("body"), addEventListener: (_: string, run: (event: unknown) => void, capture?: boolean) => { listeners.push({ run, capture: capture === true }); } };
  const ctx = vm.createContext({ document, el: (tag: string) => node(tag), $: (id: string) => (ids[id] ??= node()) });
  vm.runInContext(NEXT_MEMBER_JS, ctx);
  Object.assign(ctx, { loadPauses() {} });
  // The work panel's Esc is registered before the drawer's, as the page starts them (next-views-ui.ts).
  let panelClosed = 0;
  document.addEventListener("keydown", () => { panelClosed++; });
  vm.runInContext("memberStart()", ctx);
  const press = () => {
    let stopped = false;
    const event = { key: "Escape", stopImmediatePropagation() { stopped = true; } };
    // The order a browser keeps on the document: capturing listeners first, then the bubbling ones, each in registration order.
    for (const one of [...listeners.filter(l => l.capture), ...listeners.filter(l => !l.capture)]) { if (stopped) break; one.run(event); }
  };
  // The edit page, its fields filled from the agent as field() fills them, untouched.
  const named = vm.runInContext(`field("Name", "Ada")`, ctx) as { input: Node };
  const purpose = vm.runInContext(`field("What it is for", "Weekly report", true)`, ctx) as { input: Node };
  fields.push(named.input, purpose.input);
  press();
  assert.equal(drawer.hidden, true, "nothing edited: Esc closes the drawer");
  assert.equal(panelClosed, 0, "and only the drawer: the panel under it stays open");
  drawer.hidden = false;
  named.input.value = "Ada Lovelace";
  press();
  assert.equal(drawer.hidden, false, "an edited field is a draft: Esc does not throw it away");
  assert.equal(panelClosed, 0);
  drawer.hidden = true;
  press();
  assert.equal(panelClosed, 1, "with the drawer closed, Esc is the panel's again");
});

test("a member's checklist is their own sandbox and their agent; a viewer gets no list", () => {
  const draw = (role: string, agents: { id: string; name: string; boxId: string }[]) => drawFirstScreen({ state: { agents, box: {} },
    computers: { boxes: [{ id: "mine", name: "Alice's", connected: true, personal: true, yours: true }, { id: "shared", name: "Shared", connected: true }], own: "default" },
    setup: { installationId: "test", edition: "organisation", key: true, hasPersonalBox: true }, me: { role, identity: "person" } });
  const empty = draw("driver", [{ id: "ada", name: "Ada", boxId: "shared" }]);
  assert.deepEqual(empty.headings, ["ui.first.yours · ui.first.state.ready", "Shared · ui.first.state.ready"], "theirs first, then the others they may use");
  assert.deepEqual(empty.steps, ["✓ | ui.first.step.sandbox · ui.first.state.ready", "○ | ui.first.step.agent | ui.first.addAgent"], "no agent in their own sandbox yet: add one there");
  const one = draw("driver", [{ id: "bob", name: "Bob", boxId: "mine" }]);
  assert.deepEqual(one.steps.slice(1), ["○ | ui.first.step.agent | ui.first.talkTo"]);
  assert.deepEqual(one.walk(), [{ chat: "bob" }]);
  const viewer = draw("viewer", []);
  assert.equal(viewer.card, null);
  // A list that is not drawn does not hide the composer's model sentence (INV-2311 review): the flag is cleared first.
  (viewer.globals.settings as { listShowsModel?: boolean }).listShowsModel = true;
  viewer.page.setupCard!();
  assert.equal((viewer.globals.settings as { listShowsModel?: boolean }).listShowsModel, false);
  // And the footer is drawn after the thread, so it reads what the list decided on this render, not the last one.
  const order: string[] = [];
  const renderChat = pageFunction("renderChat", { next: { agents: {} }, chat: { agentId: "" }, rememberPlace() {}, t: String, roleOf: () => "",
    $: () => ({ textContent: "", title: "", hidden: false, placeholder: "" }), renderWatchOnly() {}, syncChatComposer() {}, loadThread() {},
    renderThread: () => order.push("thread"), renderModelNotice: () => order.push("footer"), renderLocalBand() {}, renderPlusMenu() {}, localView: () => null });
  renderChat({});
  assert.deepEqual(order, ["thread", "footer"]);
});

test("a driver with no sandbox can create one from the list, or sees the one made at first sign-in being prepared, out of quota, or failed", () => {
  const draw = (autoBox?: { state: string; reason?: string; id?: string }) => drawFirstScreen({ state: { agents: [], box: {} }, computers: { boxes: [], own: "default" },
    setup: { installationId: "test", edition: "organisation", key: true, hasPersonalBox: false, ...(autoBox ? { autoBox } : {}) }, me: { role: "driver", identity: "person" },
    t: (key, vars) => vars?.name ? `${key}: ${vars.name}` : key });
  const none = draw();
  assert.deepEqual(none.steps, ["○ | ui.first.step.sandbox | ui.first.sandbox.create"]);
  assert.deepEqual(none.walk(), [{ create: true }]);
  // INV-2203: being prepared and out of quota offer nothing to press; a failure says why and starts it again.
  assert.deepEqual(draw({ state: "preparing" }).steps, ["○ | ui.first.step.sandbox · ui.first.state.preparing"]);
  assert.deepEqual(draw({ state: "preparing" }).headings, ["ui.first.yours · ui.first.state.preparing"]);
  assert.deepEqual(draw({ state: "quota" }).steps, ["○ | ui.first.sandbox.quota"]);
  const failed = draw({ state: "failed", reason: "ImagePullBackOff", id: "p1" });
  assert.deepEqual(failed.steps, ["○ | ui.first.step.sandbox · ui.first.state.failed · ui.first.why.download | ui.first.tryAgain"]);
  assert.deepEqual(failed.walk(), [{ retry: "p1" }]);
});

test("creating a personal box from chat clears the previous transcript before refresh renders", async () => {
  const chat = {
    box: "shared", agentId: "ada", entries: [{ text: "shared transcript" }], live: { text: "live reply" },
    liveSurfaces: { form: {} }, loadedFor: "ada", loading: "ada", conversation: "topic", request: 2,
  };
  let refreshed = false;
  const create = pageFunction("createSetupBox", {
    setChatTarget: storeFunctions({ chat }).setChatTarget, chat, settings: {}, crypto: { randomUUID: () => "request" }, render: () => {},
    postJson: async () => ({ boxId: "personal", boxes: [{ id: "personal", status: "ready" }] }),
    failed: (error: unknown) => { throw error; }, refresh: () => { refreshed = true; },
  });
  create();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(refreshed);
  assert.equal(chat.box, "personal");
  assert.equal(chat.agentId, "");
  assert.equal(chat.entries.length, 0);
  assert.equal(chat.live, null);
  assert.deepEqual(Object.keys(chat.liveSurfaces), []);
  assert.equal(chat.loadedFor, "");
  assert.equal(chat.loading, "");
  assert.equal(chat.conversation, "main");
  assert.equal(chat.request, 3, "late progress for the previous agent is ignored");
});

// INV-2420: with an agent of an attached, stopped sandbox open, the plus made the new agent there, and the panel never said where.
test("a new agent goes in the person's own sandbox whatever agent is open; the panel says where, and a sandbox that cannot take it is greyed with why", () => {
  const t = (key: string, vars?: Record<string, unknown>) => key + (vars ? ":" + Object.values(vars).join("/") : "");
  const mine = { id: "mine", name: "agentbox-box", yours: true, state: "ready" }, grok = { id: "grok", name: "grok", yours: false, state: "stopped" };
  let list: Record<string, unknown>[] = [mine, grok];
  const member = { boxId: "", creating: true }, boxes = { own: "mine", starting: false }, went: unknown[] = [];
  const targetChoices = pageFunction("targetChoices", { mySandboxes: () => list, boxesKnown: () => [], boxes, targetRefusalOf: agentTarget.targetRefusalOf,
    sandboxTitle: (box: { yours: boolean; name: string }) => (box.yours ? "Your sandbox" : box.name) });
  const memberTarget = pageFunction("memberTarget", { targetChoices, member, boxes, el: fakeEl, t, defaultTargetOf: agentTarget.defaultTargetOf,
    sandboxActOf: firstScreen.sandboxActOf, goTo: (to: unknown) => went.push(to), memberTargetRedraw: () => {} }) as () => Fake;
  const ready = pageFunction("memberTargetReady", { targetChoices, member });

  const opened = { id: "", creating: false, way: "", boxId: "grok", open: "" };
  pageFunction("openMember", { member: opened, shelf: { shared: null }, chat: { box: "grok" }, canDriveAgents: () => true, $: () => ({ hidden: true }), renderMember: () => {} })("");
  assert.equal(opened.boxId, "", "the open agent's sandbox is not where the plus makes one");
  let line = memberTarget();
  assert.deepEqual([member.boxId, line.kids.map(kid => kid.text), ready()], ["mine", ["ui.next.new.inYours"], true], "one sandbox can take it: said, no select");

  list = [mine, grok, { id: "lab", name: "lab", yours: false, state: "ready" }];
  member.boxId = "grok"; // whatever asked for it, a stopped sandbox is never the target
  line = memberTarget();
  const select = line.kids[0]!.kids[0]!;
  assert.equal(line.kids[0]!.text, "ui.next.new.where");
  assert.deepEqual(select.kids.map(option => [option.text, !!(option as Fake & { disabled?: boolean }).disabled]), [["Your sandbox", false], ["ui.next.new.whereNot:grok/ui.first.state.stopped", true], ["lab", false]]);
  assert.equal(select.value, "mine");
  select.value = "lab"; select.press!();
  assert.equal(member.boxId, "lab", "another one that runs may be chosen");

  list = [{ ...mine, state: "stopped", act: "start" }, grok];
  member.boxId = "";
  line = memberTarget();
  const why = line.kids[1]!;
  assert.deepEqual([member.boxId, why.text, why.kids[0]!.text, ready()], ["mine", "ui.next.new.notReady:Your sandbox/ui.first.state.stopped", "ui.first.startIt", false],
    "their own sandbox stopped: said, with the start button, and nothing is made into it");
  why.kids[0]!.press!();
  assert.deepEqual(went, [{ start: true }]);
});

test("\"@Bob …\" typed to Ada is said to Bob; a name mid-sentence, an unknown name and the agent's own are not", () => {
  const agents = { a: { id: "a", name: "Ada" }, b: { id: "b", name: "Bob" } };
  const addressed = pageFunction("addressed", { next: { agents }, chat: { agentId: "a" } }) as
    (text: string) => { ambiguous?: boolean; agent?: { id: string } } | null;
  assert.deepEqual(JSON.parse(JSON.stringify(addressed("@bob  check the build"))), { agent: agents.b, text: "check the build" });
  assert.equal(addressed("ask @Bob about it"), null);
  assert.equal(addressed("@Nobody hello"), null);
  assert.equal(addressed("@Ada hello"), null, "already talking to Ada");
  Object.assign(agents, { c: { id: "c", name: "BOB" }, d: { id: "d", name: "Ada" } });
  assert.ok(addressed("@Bob check")?.ambiguous);
  assert.ok(addressed("@Ada check")?.ambiguous);
  assert.equal(addressed("@c check")?.agent?.id, "c");
  assert.ok(addressed("@00000000-0000-0000-0000-000000000000 check")?.ambiguous);
});

test("a press on an agent's card is the line the server parses it from", async () => {
  const { parseActionText } = await import("../host/show-ui.ts");
  const { MESSAGES } = await import("../i18n/messages.ts");
  for (const locale of ["zh", "en"] as const) {
    const line = MESSAGES[locale]["ui.next.card.actionLine"]!.replace("{name}", JSON.stringify("confirm")).replace("{id}", "installation").replace("{context}", ': {"n":1}');
    assert.deepEqual(parseActionText(line), { name: "confirm", surfaceId: "installation", context: { n: 1 } }, locale);
  }
});

test("a result waiting for the person says where it came from and what was reported, and its three buttons do three things", async () => {
  // 2026-11-12: four cards read "Bob delivered a result" over a title and three buttons. The work was asked for in
  // Feishu, the report was in the record, and Request changes and Open both opened the same panel.
  const el = fakeEl;
  const posted: unknown[] = [], opened: string[] = [], chat = { changing: "" };
  const files = [1, 2, 3, 4, 5, 6].map(n => ({ id: `f${n}`, name: `part-${n}.md` }));
  const t = (key: string, values?: { n?: number; name?: string }) => key + (values?.n ?? "") + (values?.name ? `(${values.name})` : "");
  const agentName = (id: string) => ({ mia: "Mia", ada: "Ada" })[id] ?? id;
  const originOf = pageFunction("originOf", { next: { agents: { mia: {}, ada: {} } }, MSG: { "ui.next.origin.feishu": "x", "ui.next.origin.web": "x" }, t, agentName, agoText: () => "3d" });
  assert.deepEqual(["feishu-zongheng:ou_1", "web", "ada", "mcp:k"].map(requester => originOf({ requester })),
    ["ui.next.origin.feishu", "ui.next.origin.web", "ui.next.origin.agent(Ada)", "ui.next.origin.other"], "the door it came through, or the agent that started it");
  const signOffLines = pageFunction("signOffLines", { el, t });
  const rich = (text: string, cls: string) => el("div", cls, text);
  const reportBlock = pageFunction("reportBlock", { el, t, rich }) as (report: unknown, keys: readonly string[]) => Fake;
  const need = { refusing: "", previews: {} };
  const fileRow = pageFunction("fileRow", { el, t, need, encodeURIComponent, PREVIEW_KIND: { md: "text" }, failed: () => {} });
  const embedInto = pageFunction("embedInto", { el, t, need, fileRow, deliveredFiles, DELIVERED_WORK: "/home/box/work" });
  const laterButton = pageFunction("laterButton", { el, t, nextLaterTimes: nextLogic.nextLaterTimes, postJson: () => Promise.resolve({}), toast: () => {}, failed: () => {} });
  const askBrief = pageFunction("askBrief", { el, t, rich, askProse });
  const resultGlobals = {
    embedInto, laterButton, laterClose: () => {}, askBrief, cardMore,
    reportBlock, REPORT_BRIEF: DELIVERY_BRIEF, el, t, agentName, originOf, chat, signOffLines, agoText: () => "3d", rich, toast: () => {}, refreshSoon: () => {}, failed: () => {}, encodeURIComponent,
    render: () => {}, document: { querySelector: () => null },
    openPanel: (id: string) => opened.push(id), postJson: (path: string, body: unknown) => { posted.push([path, body]); return Promise.resolve({}); },
  };
  const resultCard = pageFunction("resultCard", { ...resultGlobals, resultActs: pageFunction("resultActs", resultGlobals) });
  const row = { id: "t1", title: "October report", assigneeId: "mia", requester: "feishu:ou_1", createdAt: "2026-11-01T00:00:00.000Z", deliverables: files, report: { at: "2026-11-02T00:00:00.000Z", by: "ada", note: "Checked: **cannot be accepted as is**." }, signOffBecause: ["blocks", "undecided"], blocks: ["t7", "t8"] };
  const card = resultCard(row) as Fake;
  const chips = (from: Fake) => seen(from).find(kid => kid.cls === "embeds")!.kids[0]!.kids;
  // Folded above the box you type in (INV-2422), the card is what to decide and its buttons; the rest is one "Show more" away.
  assert.deepEqual(card.kids.map(kid => kid.cls), ["card-head", "more", "acts"], "the title, what it folds, the buttons: no paragraph under them");
  const work = seen(card).find(kid => kid.text === "October report · ui.next.origin.feishu · 3d")!;
  assert.equal(work.cls, "elsewhere", "which work, and where the request came from, in one line that opens it");
  assert.deepEqual(seen(card).filter(kid => kid.text.startsWith("ui.next.because.")).map(kid => kid.text), ["ui.next.because.blocks2", "ui.next.because.undecided"], "why it waits for the person (INV-1904), never that files were handed over (docs/121 §5)");
  assert.ok(seen(card).some(kid => kid.cls === "report" && kid.text.includes("cannot be accepted")), "what was reported is on the card");
  assert.equal(chips(card).filter(kid => kid.cls === "chip-file").length, 4, "the files are names in one row, not a box each");
  assert.ok(chips(card).some(kid => kid.text === "ui.next.chat.moreFiles2"), "the rest are counted, not listed");
  const [accept, changes, later] = card.kids.at(-1)!.kids;
  assert.deepEqual([accept, changes, later].map(kid => kid!.title), ["ui.next.need.title.accept", "ui.next.need.title.changes(Mia)", "ui.next.need.title.later"], "each button says what follows, as its title");
  accept!.press!(); work.press!(); changes!.press!();
  await Promise.resolve();
  assert.deepEqual(opened, ["t1"], "the work's name opens the panel; Send back does not");
  assert.equal(chat.changing, "t1");
  const asking = resultCard(row) as Fake, input = asking.kids.at(-2)!, [send] = asking.kids.at(-1)!.kids;
  send!.press!(); // nothing written: nothing sent
  input.value = "Drop the 536-tool claim."; send!.press!();
  await Promise.resolve();
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [["/api/tasks/update", { id: "t1", status: "done" }], ["/api/tasks/update", { id: "t1", status: "doing", note: "Drop the 536-tool claim." }]]);
  const bare = resultCard({ id: "t2", title: "Nothing left behind", assigneeId: "mia", requester: "web" }) as Fake;
  const said = bare.more!.kids.map(kid => kid.cls === "elsewhere" ? "work" : kid.text);
  assert.ok(said.indexOf("work") >= 0 && said.indexOf("work") < said.indexOf("ui.next.chat.noReport"), "an empty result says it is empty, under the work's name it points to for the process");
  // INV-1923: where the agent wrote what it needs, that is the card's title; where it did not, the fixed line and why it
  // waits stand, as above. The buttons of a result to look at are the same either way, with "later" beside them.
  assert.equal(card.kids[0]!.text, "ui.next.chat.review", "nothing written: the fixed line");
  const wrote = { kind: "check", title: "Check the DST branch before it ships", lang: "en", said: [{ key: "how", text: "Open src/export.ts line 41" }, { key: "meanwhile", text: "Fixing the same bug on import." }, { key: "unverified", text: "The live account." }] };
  const asked = resultCard({ ...row, ask: wrote }) as Fake;
  assert.equal(asked.kids[0]!.text, "Check the DST branch before it ships", "the agent's own title");
  assert.ok(!seen(asked).some(kid => kid.text.startsWith("ui.next.because.")), "its title says why it is here: the table's reasons are not stacked under it");
  // With no delivery to read, the agent's sentences are the card: one running paragraph without the names they were written
  // under, and what it did not verify set apart from it.
  assert.equal(seen(asked).find(kid => kid.cls === "said")!.text, "Open src/export.ts line 41. Meanwhile: Fixing the same bug on import.");
  assert.deepEqual(seen(asked).find(kid => kid.cls === "yours")!.kids.map(kid => kid.text), ["ui.next.ask.unverified", "The live account."]);
  assert.ok(!seen(asked).some(kid => kid.cls === "parts"), "no labelled breakdown on the card: that is in the work's panel");
  assert.deepEqual(asked.kids.at(-1)!.kids.map(kid => kid.text), ["ui.next.act.accept", "ui.next.act.changes", "ui.next.act.snooze"]);
  // INV-2941: somebody whose Confirm the board would refuse is not handed the button; sending back and putting off stay.
  const others = resultCard({ ...row, ask: wrote, mayAccept: false }) as Fake;
  assert.deepEqual(others.kids.at(-1)!.kids.map(kid => kid.text), ["ui.next.act.changes", "ui.next.act.snooze"]);
  // INV-1922: a result written as a delivery is drawn by its parts. The card shows the short form; what was not
  // verified is on it without a click, and a delivery that never said is told apart from one that said "none".
  const { lastReport } = await import("./task-board-record.ts");
  const note = "The export keeps the time zone.\nMain change: src/export.ts:41, the DST branch.\nOther changes: renamed a helper.\nVerified: 12 tests on 3f2a9c1.\nNot done or limits: not run on the live account.\nNext: you confirm one export.";
  const delivered = lastReport({ createdAt: "2026-11-01T00:00:00.000Z", history: [{ at: "2026-11-02T00:00:00.000Z", by: "mia", note: `${note}${" and more".repeat(200)}` }] } as never)!;
  const parts = (block: Fake) => block.kids.map(kid => [kid.dataset.part, kid.kids.map(inner => inner.text).join(" | ")]);
  const onCard = seen(resultCard({ ...row, report: delivered }) as Fake).find(kid => kid.cls === "parts")!;
  assert.deepEqual(parts(onCard).map(([key]) => key), ["result", "main", "limits", "next"], "the card is the short form; the rest is one click away");
  assert.deepEqual(parts(onCard)[2], ["limits", "ui.next.report.limits | not run on the live account."], "read from the whole note, so a long one does not lose it to the cut");
  assert.deepEqual(parts(reportBlock(delivered, DELIVERY_SECTIONS)).map(([key]) => key), [...DELIVERY_SECTIONS], "the panel shows every part");
  // A delivery that also asks is one card: the request's sentences are not stacked on the delivery's parts, which say the same.
  const both = resultCard({ ...row, report: delivered, ask: wrote }) as Fake;
  assert.deepEqual([both.kids[0]!.text, seen(both).filter(kid => kid.cls === "parts").length, seen(both).filter(kid => kid.cls === "said" || kid.cls === "yours").length], ["Check the DST branch before it ships", 1, 0]);
  assert.deepEqual(parts(seen(both).find(kid => kid.cls === "parts")!)[2], ["limits", "ui.next.report.limits | not run on the live account."], "and what was not verified is still on it");
  const silent = lastReport({ createdAt: "2026-11-01T00:00:00.000Z", history: [{ at: "2026-11-02T00:00:00.000Z", by: "mia", note: "Fixed.\nMain change: src/export.ts\nNext: you confirm." }] } as never)!;
  assert.deepEqual(parts(reportBlock(silent, DELIVERY_BRIEF))[2], ["limits", "ui.next.report.limits | ui.next.report.unstated"], "left out is said, not hidden");
  assert.equal(reportBlock({ note: "Checked: fine." }, DELIVERY_BRIEF).cls, "report", "a note not written as a delivery is shown as it was written");
  // The page names a part by the word a member is asked to write it under: one name per part, in both languages.
  const { MESSAGES } = await import("../i18n/messages.ts");
  for (const key of DELIVERY_SECTIONS.slice(1)) for (const locale of ["zh", "en"] as const) assert.equal(MESSAGES[locale][`ui.next.report.${key}`], deliveryLabel(key, locale), key);
});

test("beside the message a reminder came from, the work can be ended and not only opened (INV-3415)", () => {
  const t = (key: string) => key;
  const el = (tag: string, cls = "", text = "") => Object.assign(fakeEl(tag, cls, text), { classList: { add: () => {} } });
  const buttons = (kind: string | undefined) => {
    const act = pageFunction("landedAct", { el, t, chat: { landed: "t9", agentId: "mia" }, dockEntries: () => [], taskRows: () => [{ id: "t9" }], openPanel: () => {}, openFocusNeed: () => {},
      next: { agents: { mia: {} }, mine: kind ? [{ kind, ref: "t9" }] : [], unread: [] }, markDoneButton: () => fakeEl("button", "act", "done") }) as () => { kids: { text: string }[] };
    return act().kids.map(kid => kid.text);
  };
  assert.deepEqual(buttons("reauthorize"), ["ui.next.land.open", "done"]);
  assert.deepEqual(buttons(undefined), ["ui.next.land.open"], "work nothing reminds of is only opened");
});

test("a draft, a proposal to close, and a nudge are decided on their own inbox rows", async () => {
  interface Fake { text: string; kids: Fake[]; childNodes: Fake[]; style: Record<string, string>; dataset: Record<string, string>; press?: () => void; appendChild(kid: Fake): void; addEventListener(name: string, run: () => void): void; remove(): void; replaceChildren(): void; querySelectorAll(): Fake[] }
  const el = (_tag: string, _cls = "", text = ""): Fake => {
    const kids: Fake[] = [], node: Fake = { text, kids, childNodes: kids, style: {}, dataset: {}, appendChild(kid) { node.kids.push(kid); }, addEventListener(_name, run) { node.press = run; }, remove() {}, replaceChildren() {}, querySelectorAll: () => [] };
    return node;
  };
  const posted: unknown[] = [];
  // Work that waits on the person is answered on its row, with the buttons its card has (INV-2189): drawn by the same two functions.
  const waiting = [{ id: "t5", status: "blocked", ask: { kind: "do" } }, { id: "t6", status: "review", reading: { phase: "review" } }];
  const t = (key: string) => key;
  const owedText = pageFunction("owedText", { t, next: { rows: [] }, reauthorizationLine: () => "why", stallWay: () => "why" });
  assert.equal(owedText({ kind: "waiting", requestWait: "handoff", detail: "fallback" }), "ui.wr.blocker.handoff");
  const refreshed: string[] = [];
  const inboxRow = pageFunction("inboxRow", {
    el, t, itemTitle: titleOf(), owedText, initial: () => "A", isTask: () => true, openPanel: () => {}, openChat: () => {}, failed: () => {}, settle: () => {}, inboxPlace: () => null,
    leaveEffectsButton: pageFunction("leaveEffectsButton", { el, t, window: { confirm: () => true }, next: { view: "inbox" },
      readAgain: (lists: string[]) => refreshed.push(...lists), postJson: async (path: string, body: unknown) => { posted.push([path, body]); } }),
    postJson: (path: string, body: unknown) => { posted.push([path, body]); return Promise.resolve({}); },
    next: { rows: waiting }, nextNeedOf: nextLogic.nextNeedOf, canOperateInstallation: () => true, openSettingsPane: (pane: string) => posted.push(["settings", pane]),
    laterButton: () => el("button", "act", "Remind me later"), refreshSoon: () => {}, readAgain: () => {},
    ...pageFunctions(["markDoneButton", "reminderEnds"], { el, t, readAgain: () => {}, failed: () => {}, postJson: (path: string, body: unknown) => { posted.push([path, body]); return Promise.resolve({}); } }),
    needActs: (box: Fake, row: { id: string }) => box.appendChild(el("button", "act", "needActs " + row.id)), resultActs: (box: Fake, row: { id: string }) => box.appendChild(el("button", "act", "resultActs " + row.id)),
  });
  const actions = (row: Fake) => row.kids.slice(1).flatMap(kid => kid.kids).flatMap(kid => (kid.kids.length ? kid.kids : [kid]));
  const buttons = (kind: string, ref = "r1") => actions(inboxRow({ kind, ref, title: "x" }) as Fake);
  const check = { kind: "exception", decision: false, place: { view: "auto", boxId: "east" }, receiptCheck: { routine: "daily", count: 1, effectIds: ["seen"] } };
  assert.equal(actions(inboxRow(check, true) as Fake).length, 0);
  const leave = actions(inboxRow(check) as Fake).find(button => button.text === "ui.next.auto.leave");
  check.receiptCheck.effectIds.push("new");
  await leave!.press!();
  assert.deepEqual(refreshed, ["attention", "state"]);
  assert.deepEqual(JSON.parse(JSON.stringify(posted.pop())), ["/api/schedules/receipt", { slug: "daily", boxId: "east", leaveUnknown: ["seen"] }]);
  buttons("outbox")[0]!.press!(); buttons("close-proposal")[0]!.press!();
  await Promise.resolve();
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [["/api/outbox/decide", { id: "r1", decision: "approve" }], ["/api/tasks/oppose-close", { id: "r1" }]]);
  const choiceCard = inboxRow({ kind: "question", ref: "t42", choice: { id: "c1", question: "Keep the report?\nDetails" },
    answer: { agentId: "mia", options: ["Keep", "Stop"] } }) as Fake;
  actions(choiceCard).find(button => button.text === "Keep")!.press!();
  const notice = inboxRow({ kind: "exception", ref: "x1", resolution: { kind: "notice" } }) as Fake;
  actions(notice).find(button => button.text === "ui.next.resolve.read")!.press!();
  assert.deepEqual(JSON.parse(JSON.stringify(posted.slice(-2))), [["/api/tasks/update", { id: "t42", note: "Keep", choiceId: "c1" }], ["/api/exceptions/dismiss", { id: "x1" }]]);
  posted.splice(2);
  const unknown = inboxRow({ kind: "exception", ref: "x2", resolution: { kind: "unreported", subject: "weekly" } }) as Fake;
  assert.deepEqual(actions(unknown).map(b => b.text), ["ui.next.resolve.inspect", "ui.next.resolve.close"]);
  assert.equal(buttons("review").length, 0, "a row with nothing to decide on it has no buttons");
  const fill = buttons("credentials", "t5");
  assert.deepEqual(fill.map(kid => kid.text), ["ui.next.card.credentialsOpen"], "credentials a task lacks: the way to put them in, when the card's event is gone (INV-2880)");
  fill[0]!.press!();
  assert.deepEqual(posted.at(-1), ["settings", "team"]);
  assert.deepEqual([buttons("question", "t5").map(kid => kid.text), buttons("review", "t6").map(kid => kid.text)], [["needActs t5"], ["resultActs t6"]], "what its card asks, answered here");
  for (const id of ["t5", "t7"]) {
    const nudge = buttons("nudged", id);
    assert.deepEqual(nudge.map(kid => kid.text), ["ui.next.act.markDone", "Remind me later"], "a nudge has its own actions, whether or not a task has an ask");
    nudge[0]!.press!();
    assert.deepEqual(JSON.parse(JSON.stringify(posted.at(-1))), ["/api/tasks/update", { id, status: "done" }]);
  }
  // What reminds a person can be ended where it reminds them (INV-3415, INV-3416): one press each, and what it sends.
  const row = (item: Record<string, unknown>) => actions(inboxRow({ title: "x", ...item }) as Fake);
  const routine = { slug: "watch", boxId: "east", missed: 3, since: "2026-12-03T04:00:00.000Z" };
  const ends = (item: Record<string, unknown>, label: string) => {
    const found = row(item).find(button => button.text === label);
    assert.ok(found, `${item.kind} offers ${label}`);
    found.press!();
    return JSON.parse(JSON.stringify(posted.at(-1))) as unknown;
  };
  assert.deepEqual(ends({ kind: "reauthorize", ref: "t9" }, "ui.next.act.markDone"), ["/api/tasks/update", { id: "t9", status: "done" }]);
  assert.deepEqual(ends({ kind: "waiting", ref: "t9" }, "ui.next.act.markDone"), ["/api/tasks/update", { id: "t9", status: "done" }]);
  assert.deepEqual(ends({ kind: "exception", ref: "x7", place: { view: "system" } }, "ui.next.card.dismiss"), ["/api/exceptions/dismiss", { id: "x7" }]);
  assert.deepEqual(ends({ kind: "routine-paused", ref: "watch", routine: { slug: "watch", boxId: "east" } }, "ui.next.act.leaveOff"), ["/api/schedules/pause", { slug: "watch", boxId: "east" }]);
  assert.deepEqual(row({ kind: "exception", ref: "x8", routine, stall: { code: "member_paused" } }).map(button => button.text), ["ui.next.act.rerunMissed", "ui.next.card.dismiss"]);
  assert.deepEqual(row({ kind: "exception", ref: "x8", routine, stall: { code: "runner_unavailable" } }).map(button => button.text), ["ui.next.card.dismiss"], "no rerun the host would refuse");
  const readOnly = inboxRow({ kind: "nudged", ref: "t5", title: "x", requesterSignInRequired: true }) as Fake;
  assert.deepEqual(actions(readOnly), [], "a linked sign-in gets no reminder or request actions");
  assert.ok(readOnly.kids[0]!.kids.some(kid => kid.kids.some(line => line.text === "ui.next.inbox.requesterSignIn")));
  // A row that is not about a piece of work goes where it is dealt with, from its button and from the row itself.
  const opened: string[] = [], routines: { open?: string; runs?: unknown; targetBox?: string } = {};
  const placed = pageFunction("inboxRow", { reminderEnds: () => {},
    el, t: (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : ""), itemTitle: titleOf(), owedText: () => "", initial: () => "A", isTask: (ref: string) => /^t\d+$/.test(ref), openPanel: (id: string) => opened.push("panel " + id), failed: () => {}, settle: () => {}, postJson: () => Promise.resolve({}),
    inboxPlace: pageFunction("inboxPlace", {
      next: { agents: { mia: {} } }, agentName: () => "Mia", t: (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : ""),
      // The place is the item's own (host/attention.ts, INV-2739); the page only goes there.
      placeOf: pageFunction("placeOf", {
        next: { agents: { mia: {} } }, agentName: () => "Mia", auto: routines, canOperateInstallation: () => true, t: (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : ""),
        openSettingsPane: (pane: string) => opened.push("settings " + pane), navigateView: (view: string) => opened.push(view), openChat: (id: string) => opened.push("chat " + id),
      }),
    }),
  }) as (item: unknown) => Fake;
  const update = placed({ kind: "box-update", ref: "box", title: "The box can be updated", place: { view: "settings", pane: "boxes" } });
  const go = update.kids.slice(1).flatMap(kid => kid.kids)[0]!;
  assert.equal(go.text, "ui.next.inbox.go(ui.pane.boxes)", "the button names the place");
  go.press!(); update.kids[0]!.press!();
  placed({ kind: "routine-paused", ref: "t12", title: "x", place: { view: "auto", routine: "t12", boxId: "east" } }).kids[0]!.press!(); // a routine whose slug looks like a work id still goes to Automation
  placed({ kind: "spend-limit", ref: "mia", title: "x", place: { view: "chat", agentId: "mia" } }).kids[0]!.press!();
  assert.deepEqual(opened, ["settings boxes", "settings boxes", "auto", "chat mia"]);
  assert.equal(routines.targetBox, "east");
  assert.equal(routines.open, "t12", "the routine's own row is the one opened");

  // A routine whose windows keep being skipped (INV-2646): the row says it in the page's language and goes to what is in the way.
  const said = (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : "");
  const stallWay = pageFunction("stallWay", { t: said }) as (stall: unknown, who?: string) => string;
  const stallTitle = pageFunction("stallTitle", { t: said, agoText: () => "3 h ago" }) as (stall: unknown) => string;
  const busy = { name: "Inbox watch", code: "member_busy", count: 9, since: "2026-12-03T11:54:00.000Z", reason: "raw", card: { id: "t12", title: "Host work" } };
  const pausedStall = { name: "Inbox watch", code: "member_paused", count: 23, since: "2026-12-03T04:10:00.000Z", reason: "raw", by: "LumenBox (spend limit)" };
  assert.equal(stallTitle(busy), "ui.next.stall.title(Inbox watch|9|3 h ago)", "which routine, how many windows, since when");
  assert.equal(stallWay(busy, "Mia"), "ui.next.stall.member_busy(Mia||t12 “Host work”|raw)", "the card in the way, by id and title");
  assert.equal(stallWay(pausedStall, "Mia"), "ui.next.stall.member_paused(Mia|ui.next.stall.by(LumenBox (spend limit))|ui.next.stall.earlier|raw)", "who paused the agent");
  assert.match(stallWay({ ...busy, code: "missing_credentials", held: true }), /^ui\.next\.stall\.held\(/, "a cause the page has no sentence for says the host's reason");
  for (const code of ["member_paused", "member_busy", "overlap_in_flight", "host_down", "idle_owner", "runner_unavailable", "held", "other", "title", "by", "earlier", "itsAgent"])
    assert.ok(UI_NEXT_STALL[`ui.next.stall.${code}`]?.every(words => words.trim() !== ""), `both languages have ui.next.stall.${code}`);
  const stalled = pageFunction("inboxRow", { reminderEnds: () => {},
    el, t: said, initial: () => "A", isTask: (ref: string) => /^t\d+$/.test(ref), failed: () => {}, settle: () => {}, postJson: () => Promise.resolve({}), next: { rows: [] }, stallTitle, itemTitle: titleOf("en", stallTitle), owedText: (item: { stall: unknown; with?: string }) => stallWay(item.stall, item.with),
    inboxPlace: pageFunction("inboxPlace", { placeOf: () => null, next: { agents: { mia: {} } }, agentName: () => "Mia", t: said, isTask: (ref: string) => /^t\d+$/.test(ref),
      openPanel: (id: string) => opened.push("panel " + id), openChat: (id: string) => opened.push("chat " + id) }),
  }) as (item: unknown) => Fake;
  const behindCard = stalled({ kind: "exception", ref: "x1", title: "the server's English", detail: "", agentId: "mia", with: "Mia", stall: busy });
  assert.deepEqual(behindCard.kids[0]!.kids[1]!.kids.map(kid => kid.text), ["ui.next.stall.title(Inbox watch|9|3 h ago)", "ui.next.stall.member_busy(Mia||t12 “Host work”|raw)"], "the page's words, not the server's");
  opened.length = 0;
  behindCard.kids[0]!.press!();
  stalled({ kind: "exception", ref: "x2", title: "x", detail: "", agentId: "mia", with: "Mia", stall: pausedStall }).kids[0]!.press!();
  assert.deepEqual(opened, ["panel t12", "chat mia"], "behind a card it opens the card; behind a paused agent, the agent");
  // The same entry in the list of what went wrong (INV-2676): the card it names opens from there too, where it is stopped.
  const wrongRow = pageFunction("exceptionRow", {
    el, t: said, stallWay, stallTitle, agentName: () => "Mia", initial: () => "M", agoText: () => "3 h ago", isTask: (ref: string) => /^t\d+$/.test(ref),
    openPanel: (id: string) => opened.push("panel " + id), postJson: () => Promise.resolve({}), loadSystem: () => {}, failed: () => {},
  }) as (entry: unknown) => Fake;
  const goes = (entry: unknown) => wrongRow(entry).kids[2]!.kids.filter(kid => kid.text.startsWith("ui.next.inbox.go"));
  opened.length = 0;
  goes({ id: "x1", agent: "mia", at: "", skip: busy })[0]!.press!();
  assert.deepEqual(opened, ["panel t12"], "the entry that names a card opens it");
  assert.equal(goes({ id: "x2", agent: "mia", at: "", skip: pausedStall }).length, 0, "an entry that names no card offers none");

  // A failure's row says what happened in the page's words (INV-3241): not which host call a run left out, not a service's JSON
  // body, not `slug@box_…`, and not "host" as the name of whoever took it.
  const plainRow = pageFunction("exceptionRow", {
    el, t: said, stallWay, stallTitle, agentName: () => "Mia", initial: () => "M", agoText: () => "3 h ago", isTask: () => false,
    exceptionWhy: pageFunction("exceptionWhy", { t: said }), system: { exceptions: {} },
    unreadTitle: pageFunction("unreadTitle", { t: said, boxes: { list: [{ id: "box_1", name: "Office" }, { id: "box_2", name: "Lab" }] } }),
    openPanel: () => {}, postJson: () => Promise.resolve({}), loadSystem: () => {}, failed: () => {},
  }) as (entry: unknown) => Fake;
  const silent = plainRow({ id: "e1", agent: "mia", at: "", subject: "group-listener@box_1369d81d", reason: "routine ended without calling ReportRoutineOutcome", outcome: "unreported", handedAt: "x", handedBy: "host" });
  const silentBody = silent.kids[1]!;
  assert.deepEqual([silentBody.kids[0]!.text, (silentBody.kids[0] as unknown as { title?: string }).title, silentBody.kids[1]!.text],
    ["group-listener", "group-listener@box_1369d81d", "ui.next.system.why.unreported · ui.next.system.handedHost"]);
  assert.equal(silentBody.kids.length, 2, "nothing raw to unfold");
  const refused = plainRow({ id: "e2", agent: "mia", at: "", subject: "daily-owner-summary@box_1", attempt: 3, reason: '429 {"type":"error","error":{"type":"GoUsageLimitError"}}' });
  const refusedBody = refused.kids[1]!;
  assert.equal(refusedBody.kids[1]!.text, "ui.next.system.why.service(429) ×3");
  assert.deepEqual([refusedBody.kids[2]!.kids[0]!.text, refusedBody.kids[2]!.kids[1]!.text], ["ui.next.system.why.detail", '429 {"type":"error","error":{"type":"GoUsageLimitError"}}'], "the body, word for word, is one unfold away");
  const unread = plainRow({ id: "e4", at: "", kind: "box", retryable: false, subject: "Skills not read · box_1", reason: "These could not be read, so: digest, locked" });
  assert.deepEqual(unread.kids[1]!.kids.map(kid => kid.text), ["ui.next.system.unreadIn(Office)", "ui.next.system.unreadWhy(digest, locked)"]);
  const told = plainRow({ id: "e3", agent: "mia", at: "", subject: "watch", reason: "The feed did not answer.", handedAt: "x", handedBy: "Chris" });
  assert.equal(told.kids[1]!.kids[1]!.text, "The feed did not answer. · ui.next.system.handed(Chris)", "a reason in words, and a person who took it, read as before");

  const questionRoute: string[] = [];
  const questionRow = pageFunction("inboxRow", { reminderEnds: () => {},
    el, t: (key: string) => key, itemTitle: titleOf(), owedText: () => "", initial: () => "A", isTask: () => true, openPanel: () => questionRoute.push("task"), openChat: () => {},
    failed: () => {}, settle: () => {}, postJson: () => Promise.resolve({}), inboxPlace: () => ({ go: () => questionRoute.push("place"), label: "other place" }),
    landOn: (question: { at: { question: string } }) => questionRoute.push("question " + question.at.question),
    questionAnswerForm: () => el("div"), next: { rows: [] }, nextNeedOf: () => null, needActs: () => {}, resultActs: () => {},
  }) as (item: unknown) => Fake;
  const question = questionRow({ kind: "question", ref: "t12", title: "Which region?", answer: { agentId: "ada", questionId: "q-12" }, at: { agentId: "ada", conversation: "main", question: "q-12" } });
  question.kids[0]!.press!();
  assert.equal(question.dataset.questionId, "q-12");
  assert.deepEqual(questionRoute, ["question q-12"], "the message it is about wins over both a place and its work reference");
});

test("repeated routine writes share a card only within the same turn, Box and task", () => {
  const visit = pageFunction("eachEntryWithLatestRoutineCards", {});
  const receipt = (turnId: string, boxId: string, slug: string) => ({ turnId, told: true, routine: { boxId, slug } });
  const indices: number[] = [];
  visit([
    receipt("first", "home", "daily"), receipt("edit", "home", "daily"),
    receipt("edit", "other", "daily"), receipt("edit", "home", "weekly"),
    { told: true, text: "registration failed" }, receipt("edit", "home", "daily"),
    receipt("", "home", "daily"), receipt("", "home", "daily"),
  ], (_entry: unknown, index: number) => indices.push(index));
  assert.deepEqual(indices, [0, 2, 3, 4, 5, 6, 7]);
});

test("a turn's process is one line saying how long it took, a teammate's messages one line saying who and how many; a click opens all of it", () => {
  // INV-1924: the default level is what was said and a line per process; the steps, their inputs and the teammates' words are a click away.
  const t = (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : "");
  const document = { createTextNode: (text: string) => fakeEl("#text", "", text) };
  const workedFor = pageFunction("workedFor", { t, Date, Math }) as (from: string, to: string) => string;
  const tCount = pageFunction("tCount", { t, MSG: MESSAGES.en });
  const bubble = (entry: { text: string }) => fakeEl("div", "msg", entry.text);
  const shared = { t, tCount, el: fakeEl, document, clip: pageFunction("clip", { String }), workedFor, withMembers: pageFunction("withMembers", { t }), bubble, drawnSaid: pageFunction("drawnSaid", { bubble, entryKey: pageFunction("entryKey", {}) }) };
  const drawEntries = pageFunction("drawEntries", { ...shared, fold: pageFunction("fold", shared) }) as (target: Fake, entries: unknown[]) => unknown;
  const long = "Checked the DST branch. ".repeat(20).trim();
  const entries = [
    { kind: "text", role: "user", text: "Fix the export time zone.", at: "2026-11-20T09:00:00Z" },
    { kind: "text", role: "assistant", opening: true, text: "Looking now.", at: "2026-11-20T09:00:04Z" },
    { kind: "tools", at: "2026-11-20T09:01:20Z", tools: [{ name: "bash", phrase: { en: "running a command" }, detail: "npm test -- export" }] },
    { kind: "text", role: "assistant", aside: true, text: "one failing", at: "2026-11-20T09:03:00Z" },
    { kind: "tools", at: "2026-11-20T09:05:00Z", tools: [{ name: "edit_file", phrase: { en: "editing src/export.ts" }, detail: "offset = zoneOffset(at)" }] },
    { kind: "text", role: "assistant", text: "Fixed; Bob is checking.", at: "2026-11-20T09:07:52Z" },
    { kind: "peer", messages: [{ from: "Bob", text: long }, { from: "Bob", text: "One nit." }] },
    { kind: "text", role: "assistant", text: "Bob confirmed.", at: "2026-11-20T09:09:00Z" },
  ];
  const thread = fakeEl("div", "thread");
  drawEntries(thread, entries);
  const said = (node: Fake): string => node.text + node.kids.map(said).join("");
  assert.deepEqual(thread.kids.map(node => node.cls === "fold" ? (node.kids[0]!.text || node.kids[0]!.kids[1]!.text) : node.text),
    ["Fix the export time zone.", "Looking now.", "· ui.next.chat.workedMinSec(7|48)", "Fixed; Bob is checking.", "ui.next.chat.with(Bob|2)", "Bob confirmed."],
    "opening reply stays a standalone bubble (INV-2794); both runs of steps between it and the closing reply are one fold; the teammate's two messages one more");
  const [steps, peer] = thread.kids.filter(node => node.cls === "fold");
  assert.ok(!thread.kids.filter(node => node.cls !== "fold").some(node => said(node).includes("npm test") || said(node).includes("one failing")), "no step input or unshown aside is drawn outside its fold");
  assert.ok(said(steps!).includes("running a command") && said(steps!).includes("editing src/export.ts"), "opened, the fold has every step");
  assert.ok(said(peer!).includes(long) && said(peer!).includes("One nit."), "opened, the teammate's words are whole, not clipped");
});

test("a single turn with multiple text+tool_use blocks renders opening, Tell, and closing bubbles, with pure mid-turn narration folded and deduplicated (INV-2771, INV-2794)", async () => {
  const { toDisplayEntries } = await import("./transcript.ts");
  const raw = [
    { role: "user", text: "不是标注啊，你就正常重新做一次就行", fromPerson: true, at: "2026-12-06T05:11:08Z", turnId: "t-redo" },
    { role: "assistant", kind: "blocks", at: "2026-12-06T05:11:31Z", turnId: "t-redo", blocks: [{ type: "text", text: "明白，把标注那套去掉，正常重做。" }, { type: "tool_use", id: "c1", name: "bash", input: { command: "ls data" } }] },
    { role: "user", kind: "results", at: "2026-12-06T05:11:32Z", turnId: "t-redo", blocks: [{ type: "tool_result", tool_use_id: "c1", content: "a.csv" }] },
    { role: "assistant", kind: "blocks", at: "2026-12-06T05:11:38Z", turnId: "t-redo", blocks: [{ type: "text", text: "明白，不搞标注那套。" }, { type: "tool_use", id: "c2", name: "read_file", input: { path: "data/a.csv" } }] },
    { role: "user", kind: "results", at: "2026-12-06T05:11:39Z", turnId: "t-redo", blocks: [{ type: "tool_result", tool_use_id: "c2", content: "rows" }] },
    { role: "assistant", kind: "blocks", at: "2026-12-06T05:11:46Z", turnId: "t-redo", blocks: [{ type: "text", text: "明白，不搞标注那套。" }, { type: "tool_use", id: "c3", name: "read_file", input: { path: "data/b.csv" } }] },
    { role: "user", kind: "results", at: "2026-12-06T05:11:47Z", turnId: "t-redo", blocks: [{ type: "tool_result", tool_use_id: "c3", content: "rows" }] },
    { role: "assistant", kind: "blocks", at: "2026-12-06T05:12:00Z", turnId: "t-redo", blocks: [{ type: "text", text: "数据都读完了，开始整理。" }, { type: "tool_use", id: "c4", name: "Tell", input: { text: "阶段进展：原始数据已核对完毕。" } }] },
    { role: "user", kind: "results", at: "2026-12-06T05:12:01Z", turnId: "t-redo", blocks: [{ type: "tool_result", tool_use_id: "c4", content: "ok" }] },
    { role: "assistant", text: "已经按最新方法论重新整理完成。", at: "2026-12-06T05:13:00Z", turnId: "t-redo" },
  ];
  const entries = toDisplayEntries(raw as never, []);
  const t = (key: string, params?: Record<string, unknown>) => params ? `${key}(${Object.values(params).join("|")})` : key;
  const document = { createTextNode: (text: string) => fakeEl("#text", "", text) };
  const workedFor = pageFunction("workedFor", { t, Date, Math }) as (from: string, to: string) => string;
  const tCount = pageFunction("tCount", { t, MSG: MESSAGES.en });
  const bubble = (entry: { role: string; text: string }) => fakeEl("div", entry.role === "user" ? "msg-me" : "msg", entry.text);
  const shared = { t, tCount, el: fakeEl, document, clip: pageFunction("clip", { String }), workedFor, withMembers: pageFunction("withMembers", { t }), bubble, drawnSaid: pageFunction("drawnSaid", { bubble, entryKey: pageFunction("entryKey", {}) }) };
  const drawEntries = pageFunction("drawEntries", { ...shared, fold: pageFunction("fold", shared) }) as (target: Fake, list: unknown[]) => unknown;
  const thread = fakeEl("div", "thread");
  drawEntries(thread, entries);
  const assistantBubbles = thread.kids.filter(node => node.cls === "msg").map(node => node.text);
  assert.deepEqual(assistantBubbles, ["明白，把标注那套去掉，正常重做。", "阶段进展：原始数据已核对完毕。", "已经按最新方法论重新整理完成。"], "opening reply, Tell, and closing reply render as full assistant bubbles");
  const folds = thread.kids.filter(node => node.cls === "fold");
  assert.equal(folds.length, 1, "pure mid-turn tool steps and narration before Tell collapse into one steps fold");
  const textOf = (node: Fake): string => node.text + node.kids.map(textOf).join("");
  const foldText = textOf(folds[0]!);
  assert.ok(foldText.includes("数据都读完了，开始整理。"), "later intermediate narration is preserved inside the steps fold");
  assert.equal(foldText.split("明白，不搞标注那套。").length - 1, 1, "identical repeated intermediate narration is deduplicated in the steps fold");
  // Opening reply is also included in Copy as Markdown and Find in Thread (INV-2794)
  const threadMarkdown = pageFunction("threadMarkdown", {}) as (list: unknown[], name: string, you: string) => string;
  const threadFinds = pageFunction("threadFinds", {}) as (entry: unknown, q: string) => boolean;
  const md = threadMarkdown(entries, "Ada", "You");
  assert.ok(md.includes("明白，把标注那套去掉，正常重做。"), "opening reply appears in Markdown export");
  assert.ok(!md.includes("数据都读完了，开始整理。"), "pure mid-turn aside stays out of Markdown export");
  assert.ok(entries.some(e => threadFinds(e, "把标注那套去掉")), "opening reply is searchable via thread find");
});

test("workedFor and split folds around teammate replies", () => {
  const t = (key: string, params?: Record<string, unknown>) => params ? `${key}(${Object.values(params).join("|")})` : key;
  const document = { createTextNode: (text: string) => fakeEl("#text", "", text) };
  const workedFor = pageFunction("workedFor", { t, Date, Math }) as (from: string, to: string) => string;
  const tCount = pageFunction("tCount", { t, MSG: MESSAGES.en });
  const bubble = (entry: { text: string }) => fakeEl("div", "msg", entry.text);
  const shared = { t, tCount, el: fakeEl, document, clip: pageFunction("clip", { String }), workedFor, withMembers: pageFunction("withMembers", { t }), bubble, drawnSaid: pageFunction("drawnSaid", { bubble, entryKey: pageFunction("entryKey", {}) }) };
  const drawEntries = pageFunction("drawEntries", { ...shared, fold: pageFunction("fold", shared) }) as (target: Fake, entries: unknown[]) => unknown;

  assert.equal(workedFor("2026-11-20T09:00:00Z", "2026-11-20T09:00:40Z"), "ui.next.chat.workedSeconds(40)", "under a minute is said in seconds: three seconds and fifty are not the same work");
  assert.equal(workedFor("2026-11-20T09:00:00Z", "2026-11-20T09:00:03Z"), "ui.next.chat.workedSeconds(3)");
  assert.equal(workedFor("2026-11-20T09:00:00Z", "2026-11-20T09:11:38Z"), "ui.next.chat.workedMinSec(11|38)");
  assert.equal(workedFor("2026-11-20T09:00:00Z", "2026-11-20T10:30:00Z"), "ui.next.chat.workedHours(1.5)");
  // A run a teammate's reply started is timed from that reply, and a card between two runs splits the time between them (Devin Review on #752).
  const card = fakeEl("div", "card", "the card");
  const split = fakeEl("div", "thread");
  (pageFunction("drawEntries", { ...shared, fold: pageFunction("fold", shared), recordedSurface: () => card }) as typeof drawEntries)(split, [
    { kind: "text", role: "assistant", text: "Asked Bob.", at: "2026-11-20T09:00:00Z" },
    { kind: "peer", messages: [{ from: "Bob", text: "go ahead" }], at: "2026-11-20T09:10:00Z" },
    { kind: "tools", at: "2026-11-20T09:10:30Z", tools: [{ name: "bash" }] },
    { kind: "tools", at: "2026-11-20T09:12:00Z", tools: [{ name: "ShowUI", surface: { surfaceId: "s", messages: [] } }] },
    { kind: "tools", at: "2026-11-20T09:13:00Z", tools: [{ name: "bash" }] },
    { kind: "text", role: "assistant", text: "Done.", at: "2026-11-20T09:15:00Z" },
  ]);
  assert.deepEqual(split.kids.map(node => node.cls === "fold" ? (node.kids[0]!.text || node.kids[0]!.kids[1]!.text) : node.text),
    ["Asked Bob.", "ui.next.chat.with(Bob|1)", "· ui.next.chat.worked(2)", "the card", "· ui.next.chat.worked(3)", "Done."], "not the ten minutes waiting for Bob, and not the first run twice");
  const untimed = fakeEl("div", "thread");
  drawEntries(untimed, [{ kind: "tools", tools: [{ name: "bash" }, { name: "read_file" }] }, { kind: "text", role: "assistant", text: "done" }]);
  assert.equal(untimed.kids[0]!.kids[0]!.kids[0]!.text, "ui.next.chat.executed(ui.next.chat.steps(2))", "a run nobody timed (a live one) still says how many steps");
  const work = fakeEl("div", "thread");
  const expired = Array.from({ length: 28 }, (_, i) => ({ kind: "consent", decision: i % 2 ? "expired" : "withdrawn", id: "a" + i, detail: "step-" + i }));
  drawEntries(work, [
    { kind: "tools", tools: expired.map(row => ({ name: "bash", gate: { approvalId: row.id } })) },
    { kind: "text", role: "assistant", text: "Report ready" }, ...expired,
  ]);
  assert.deepEqual(work.kids.map(row => row.cls), ["fold", "msg"]);
  assert.equal(work.kids[0]!.kids[1]!.kids.length, 28);
  assert.match(JSON.stringify(work.kids[0]!.kids[1]!.kids[27]!.kids.map(child => child.text)), /step-27/);
  // INV-2398: "1 steps", "1 turns": one is said as one wherever English says it differently.
  const one = fakeEl("div", "thread");
  drawEntries(one, [{ kind: "tools", tools: [{ name: "bash" }] }, { kind: "text", role: "assistant", text: "done" }]);
  assert.equal(one.kids[0]!.kids[0]!.kids[0]!.text, "ui.next.chat.executed(ui.next.chat.stepsOne(1))");
  const fill = (key: string, n: number, locale: "en" | "zh") => MESSAGES[locale][key]!.replace("{n}", String(n));
  assert.deepEqual([fill("ui.next.chat.stepsOne", 1, "en"), fill("ui.next.diag.turnsOne", 1, "en"), fill("ui.next.chat.steps", 2, "en"), fill("ui.next.chat.stepsOne", 1, "zh")], ["1 step", "1 turn", "2 steps", "1步"]);
  // A question put to the person is recorded with its delivery as the call's result; the card waited for "no result" and so
  // never showed after the turn (INV-2382). Asked and not refused, it is the question; the person speaking next answers it.
  const question = { name: "AskUser", question: { question: "Which template?" }, result: "Asked in the app. Your turn ends here." };
  const asked = drawEntries(fakeEl("div", "thread"), [{ kind: "text", role: "user", text: "Build the agents." }, { kind: "tools", tools: [question] }]) as { lastAsk: unknown };
  assert.equal(asked.lastAsk, question);
  assert.equal((drawEntries(fakeEl("div", "thread"), [{ kind: "tools", tools: [question] }, { kind: "text", role: "user", text: "ops.md" }]) as { lastAsk: unknown }).lastAsk, null);
  assert.equal((drawEntries(fakeEl("div", "thread"), [{ kind: "tools", tools: [{ ...question, isError: true }] }]) as { lastAsk: unknown }).lastAsk, null, "a question the tools refused was never asked");
  const pending = { kind: "question", answer: { agentId: "ada", conversation: "main", questionId: "q-template" } };
  const waits = (mine: unknown[], questionId?: string) => (pageFunction("questionWaits", { next: { mine }, chat: { agentId: "ada", conversation: "main", focus: "" } }) as (id?: string) => boolean)(questionId);
  assert.deepEqual([waits([pending]), waits([pending], "q-other"), waits([{ kind: "question", answer: { agentId: "bob", conversation: "main", questionId: "q-template" } }]), waits([])], [true, false, false, false], "recipient-specific canonical pending state drives the question card");
  const activeCard = fakeEl("div", "ask");
  const activeTarget = fakeEl("div", "thread");
  const activeWaits = pageFunction("questionWaits", { next: { mine: [pending] }, chat: { agentId: "ada", conversation: "main", focus: "" } });
  const activeDraw = pageFunction("drawEntries", { ...shared, next: { mine: [pending], agents: { ada: { name: "Ada" } } }, chat: { agentId: "ada", conversation: "main", focus: "" }, askCard: () => activeCard, questionWaits: activeWaits, fold: pageFunction("fold", shared) }) as (target: Fake, entries: unknown[]) => { lastAsk: unknown };
  const activeQuestion = { ...question, question: { ...question.question, questionId: "q-template" } };
  const afterOtherPerson = activeDraw(activeTarget, [{ kind: "tools", tools: [activeQuestion] }, { kind: "text", role: "user", text: "somebody else's later message" }]);
  assert.equal(afterOtherPerson.lastAsk, null);
  assert.equal(activeTarget.kids.includes(activeCard), true, "another person's later message does not hide the original pending question");
  const reader = { mine: [], unread: [{ ...pending, decision: false }], agents: { ada: { name: "Ada" } } };
  const chat = { agentId: "ada", conversation: "main", focus: "" };
  const readDraw = pageFunction("drawEntries", {
    ...shared, next: reader, chat, fold: pageFunction("fold", shared),
    askCard: pageFunction("askCard", { chat, el: fakeEl, t }),
    questionWaits: pageFunction("questionWaits", { next: reader, chat }),
  }) as typeof activeDraw;
  const readingTarget = fakeEl("div", "thread");
  readDraw(readingTarget, [{ kind: "tools", tools: [{ ...activeQuestion, question: { ...activeQuestion.question, options: ["Yes", "No"] } }] }]);
  assert.deepEqual(readingTarget.kids.map(node => [node.dataset.questionId, node.kids.map(kid => kid.text)]),
    [["q-template", ["ui.next.line.waiting-for-response", "Which template?"]]], "the read-only transcript shows the anchor and question, never the answer controls");
});

test("opening an Inbox question selects its agent, conversation and exact question; a failed answer can be retried", async () => {
  const item = { kind: "question", ref: "feishu-oc_7", answer: { agentId: "ada", conversation: "feishu-oc_7", questionId: "q-7" }, at: { agentId: "ada", conversation: "feishu-oc_7", question: "q-7" } };
  const next = { view: "inbox", mine: [item], unread: [] as (typeof item)[] }, chat = { agentId: "ada", anchor: null as unknown, landed: "", markQuestion: "", tail: 20, loading: "", loadedFor: "ada", entries: ["old"], conversation: "feishu-oc_7", focus: "", focusAsked: "", topics: { "feishu-oc_7": { entries: ["stale"] } } };
  const opened: string[] = [], focusAtOpen: string[] = [], failed: unknown[] = [], posts: unknown[] = [];
  // An AskUser question is one case of landing on an item's message (next-land-ui.ts, INV-2739).
  const landOn = pageFunction("landOn", {
    next, chat, isTask: (ref: string) => /^t\d+$/.test(ref), questionWaits: pageFunction("questionWaits", { next, chat }),
    openChat: (agentId: string) => { opened.push("agent " + agentId); focusAtOpen.push(chat.focus); },
    showConversation: (agentId: string, conversation: string) => opened.push(`conversation ${agentId}/${conversation}`),
    render: () => opened.push("render"),
    failed: (error: unknown) => failed.push(error), refreshSoon: () => opened.push("refresh"),
    t: (key: string) => key, Error,
  }) as (question: typeof item) => void;
  landOn(item);
  assert.deepEqual(opened, ["agent ada", "conversation ada/feishu-oc_7"]);
  assert.deepEqual(focusAtOpen, ["feishu-oc_7"], "the target conversation is set before openChat renders the pending question");
  assert.deepEqual(JSON.parse(JSON.stringify(chat.anchor)), { question: "q-7" });
  assert.equal((pageFunction("anchorQuery", { chat, encodeURIComponent }) as () => string)(), "&questionId=q-7", "the read is centred on the question, as before");
  assert.equal(chat.tail, 0); assert.equal(chat.loading, ""); assert.equal(chat.loadedFor, ""); assert.equal(chat.entries.length, 0);
  next.mine = []; next.unread = [item];
  landOn(item);
  assert.deepEqual(JSON.parse(JSON.stringify(chat.anchor)), { question: "q-7" }, "the same question still lands from the informational Inbox");
  assert.equal(failed.length, 0, "an existing read-only question is not reported gone");
  next.mine = [item]; next.unread = [];
  chat.loadedFor = "ada"; chat.entries = ["old"];
  let loads = 0, refreshes = 0; const topicReads: [string, boolean][] = [];
  const sendQuestionAnswer = pageFunction("sendQuestionAnswer", {
    render: () => {},
    next, chat, loadThread: () => { loads++; }, openTopic: (conversation: string, quiet: boolean) => { topicReads.push([conversation, quiet]); },
    postJson: (path: string, body: unknown) => { posts.push([path, body]); return posts.length === 1 ? Promise.reject({ status: 503, error: "offline" }) : posts.length === 2 ? Promise.reject({ status: 409, error: "resolved" }) : Promise.resolve({}); },
    failed: (error: unknown) => failed.push(error), refreshSoon: () => { refreshes++; },
  }) as (question: typeof item, text: string, controls: { disabled: boolean }[], onSent: () => void) => void;
  const field = { disabled: false, value: "Europe, because the data is there." }, button = { disabled: false };
  sendQuestionAnswer(item, field.value, [field, button], () => {});
  assert.deepEqual([field.disabled, button.disabled], [true, true], "controls cannot double-submit while a reply is pending");
  sendQuestionAnswer(item, field.value, [{ disabled: false }], () => {});
  assert.equal(posts.length, 1, "rebuilt controls must not submit the same pending question again");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([field.disabled, button.disabled, field.value], [false, false, "Europe, because the data is there."], "a transient failure restores the controls and keeps the typed answer");
  sendQuestionAnswer(item, field.value, [field, button], () => {});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [
    ["/api/prompt", { agent: "ada", conversation: "feishu-oc_7", questionId: "q-7", text: "Europe, because the data is there." }],
    ["/api/prompt", { agent: "ada", conversation: "feishu-oc_7", questionId: "q-7", text: "Europe, because the data is there." }],
  ], "each retry stays bound to the original agent, conversation and question");
  assert.equal(refreshes, 1, "a stale response refreshes the pending list");
  assert.equal(failed.length, 2);
  let sent = 0;
  sendQuestionAnswer(item, "Europe", [field, button], () => { sent++; });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([next.view, chat.loadedFor, chat.anchor, chat.entries.length, loads, sent], ["inbox", "", null, 0, 0, 1], "an Inbox answer stays in the Inbox, clears its resolved focus and invalidates the matching chat snapshot");
  assert.deepEqual(topicReads, [["feishu-oc_7", true]], "an already-open topic is quietly reloaded after the answer");
  next.view = "chat"; chat.loadedFor = "ada"; chat.entries = ["old"];
  sendQuestionAnswer(item, "Europe", [field, button], () => { sent++; });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([chat.anchor, chat.loadedFor, chat.entries.length, loads, sent], [null, "", 0, 1, 2], "answering in chat reloads the exact question thread without stale question focus");
  assert.deepEqual(topicReads, [["feishu-oc_7", true], ["feishu-oc_7", true]]);
});

test("AskUser choices disable together and keep the rendered non-main target", () => {
  const el = (_tag: string, cls = "", text = "") => {
    const kids: any[] = [], node: any = { cls, text, kids, childNodes: kids, dataset: {}, disabled: false, appendChild(kid: any) { kids.push(kid); }, addEventListener(_name: string, run: () => void) { node.press = run; } };
    return node;
  };
  let controls: { disabled: boolean }[] = [], submitted: unknown;
  const chat = { agentId: "ada", conversation: "main", focus: "other-topic" };
  const askCard = pageFunction("askCard", {
    el, t: (key: string) => key, chat,
    sendQuestionAnswer: (item: { answer: { agentId: string; conversation: string; questionId: string } }, answer: string, group: { disabled: boolean }[]) => {
      submitted = { ...item.answer, text: answer }; controls = group; group.forEach(button => { button.disabled = true; });
    },
    settle: () => {}, refreshSoon: () => {}, questionAnswerForm: () => el("div"),
  }) as (tool: unknown, agent: { name: string }, agentId: string, conversation: string) => any;
  const card = askCard({ question: { question: "Which region?", questionId: "q-1", options: ["EU", "US"] } }, { name: "Ada" }, "ada", "inbox-isolation-topic");
  chat.agentId = "bob"; chat.conversation = "main"; chat.focus = "changed-after-render";
  const buttons = card.kids.find((kid: { cls: string }) => kid.cls === "acts").kids as { disabled: boolean; press?: () => void }[];
  buttons[0]!.press!();
  assert.equal(controls.length, 2);
  assert.deepEqual(buttons.map(button => button.disabled), [true, true]);
  assert.deepEqual(submitted, { agentId: "ada", conversation: "inbox-isolation-topic", questionId: "q-1", text: "EU" });
});

test("an open non-main topic refreshes on turn events while Inbox stays selected", () => {
  const next = { view: "inbox" }, chat = { agentId: "ada", conversation: "main" }, seen: string[] = [];
  const topicEvent = (event: { type: string }) => seen.push(event.type);
  const applyChatEvent = pageFunction("applyChatEvent", { next, chat, topicEvent }) as (event: unknown) => void;
  const chatEvent = pageFunction("chatEvent", { next, chat, topicEvent, chatSendNowEvent: () => {} }) as (event: unknown) => void;
  const finished = { agentId: "ada", conversation: "inbox-isolation-topic", type: "turn_finished" };
  applyChatEvent(finished); chatEvent(finished);
  assert.deepEqual(seen, ["turn_finished", "turn_finished"], "both live-event paths refresh topic state in the background");
  assert.equal(next.view, "inbox", "refreshing the topic does not navigate away from Inbox");
});

test("a conversation exported is what was said, by whom, in order; steps and asides stay behind", () => {
  const threadMarkdown = pageFunction("threadMarkdown", {});
  const entries = [
    { kind: "text", role: "user", text: "Summarise October.", at: "2026-11-02T09:15:00Z" },
    { kind: "tools", tools: [{ name: "read_file" }] },
    { kind: "text", role: "assistant", aside: true, text: "reading the tickets" },
    { kind: "text", role: "assistant", text: "Five themes.\n\n- login\n" },
  ];
  assert.equal(threadMarkdown(entries, "Mia", "You"), "## You · 2026-11-02 09:15\n\nSummarise October.\n\n## Mia\n\nFive themes.\n\n- login\n");
  const threadFinds = pageFunction("threadFinds", {});
  assert.deepEqual(entries.map(entry => threadFinds(entry, "the")), [false, false, false, true], "found in what was said, whatever its case; never in a step or an aside");
});

test("\"/\" opening a message asks for a skill, \"@\" at a word asks for a colleague, and a path or an address asks for nothing", async () => {
  const composerQuery = pageFunction("composerQuery", {}), composerPick = pageFunction("composerPick", {});
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value ?? null));
  assert.deepEqual(plain(composerQuery("/res", 4)), { kind: "skill", query: "res" });
  assert.equal(composerQuery("see /home/box/work", 18), null, "mid-sentence a slash is a path");
  assert.equal(composerQuery("/research brief on", 18), null, "a skill name is one word: after a space it is a message");
  assert.deepEqual(plain(composerQuery("ask @bo about it", 7)), { kind: "mention", query: "bo" }, "at the caret, not at the end");
  assert.equal(composerQuery("mail a@b.com", 12), null);
  // INV-2490: a path that opens a message is a message: "/" plus one word, never a second "/".
  for (const path of ["/root/acme_0.2.0_linux_amd64", "/stop/x", "//", "/su\nmore"]) assert.equal(composerQuery(path, path.length), null, path);
  assert.deepEqual(plain(composerPick("ask @bo about it", 7, "mention", "Bob", "")), { value: "ask @Bob  about it", caret: 9 });
  assert.deepEqual(plain(composerPick("/res", 4, "skill", "research-brief", "Use the research-brief skill.")), { value: "Use the research-brief skill.", caret: 29 });
  // The menu itself (INV-2490): it shows what matches and nothing else — no "No skill matches" over a path or a sentence.
  const input = { value: "", selectionStart: 0 }, menu = { hidden: true, replaceChildren() {}, appendChild() {} };
  const page = vm.createContext({
    $: (id: string) => (id === "composer-menu" ? menu : input), t: (key: string) => key, clip: (text: string) => text, chat: { agentId: "ada" },
    el: () => ({ appendChild() {}, addEventListener() {} }), agentsHere: () => [{ id: "bo", name: "Bo" }], roleOf: () => "",
    getJson: async () => ({ skills: [{ name: "summarise", slug: "summarise" }] }),
  });
  vm.runInContext(PAGE_STORE_JS + NEXT_COMPOSER_JS, page);
  const typed = async (value: string) => {
    input.value = value; input.selectionStart = value.length; vm.runInContext("renderComposerMenu()", page);
    await new Promise(resolve => setImmediate(resolve)); // the skills, read the first time one is asked for
    return [menu.hidden, vm.runInContext("composer.rows.map(function (row) { return row.name; }).join()", page)];
  };
  assert.deepEqual(await typed("/su"), [false, "summarise"]);
  assert.deepEqual(await typed("/root/acme_0.2.0_linux_amd64"), [true, ""], "a path: no menu");
  assert.deepEqual(await typed("/zzzz"), [true, ""], "nothing matches: nothing shows");
  assert.deepEqual(await typed("@zz"), [true, ""], "nor for a colleague");
  await typed("/su"); assert.deepEqual(await typed(""), [true, ""], "cleared: closed");
  // Sent: the box is emptied by the page, not by typing, and the menu goes with it; the path is sent as it was typed.
  const f = chatComposerTest();
  f.input.value = "/root/acme_0.2.0_linux_amd64"; f.menu.hidden = false;
  const sent = f.press(); await f.settle(); f.posts[0]!.accept(); await sent;
  assert.deepEqual([f.menu.hidden, (f.posts[0]!.body as { text: string }).text], [true, "/root/acme_0.2.0_linux_amd64"]);
});

test("slash reopens with fresh skills and ignores a response from a previously selected agent", async () => {
  const input = { value: "/", selectionStart: 1 }, chat = { agentId: "ada" };
  const menu = { hidden: true, replaceChildren() {}, appendChild() {} };
  const requests: { path: string; accept(name: string): void; reject(): void }[] = [];
  const page = vm.createContext({
    $: (id: string) => id === "composer-menu" ? menu : input, chat, clip: (text: string) => text,
    el: () => ({ appendChild() {}, addEventListener() {} }),
    getJson: (path: string) => new Promise((resolve, reject) => requests.push({ path, accept: name => resolve({ skills: [{ name }] }), reject })),
  });
  vm.runInContext(PAGE_STORE_JS + NEXT_COMPOSER_JS, page);
  const render = () => vm.runInContext("renderComposerMenu()", page);
  const rows = () => vm.runInContext("composer.rows.map(function (row) { return row.name; }).join()", page);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  render(); chat.agentId = "bo"; render();
  assert.deepEqual(requests.map(request => request.path), ["/api/skills?agentId=ada", "/api/skills?agentId=bo"]);
  requests[1]!.accept("Bo's skill"); await settle();
  requests[0]!.accept("Ada's private skill"); await settle();
  assert.equal(rows(), "Bo's skill");
  input.value = ""; render();
  input.value = "/"; render();
  requests[2]!.reject(); await settle();
  assert.equal(menu.hidden, true);
  render(); requests[3]!.accept("Newly published"); await settle();
  assert.equal(rows(), "Newly published", "an empty, old or failed read is not kept for the lifetime of the page");
});

test("a configuration version is said by what it changed, and a restored one by where it went back to", () => {
  const versionField = pageFunction("versionField", { t: String });
  const versionLine = pageFunction("versionLine", { versionField, t: (key: string, values?: { n?: number }) => key + (values?.n ?? "") });
  assert.equal(versionLine({ n: 3, changes: [{ field: "model" }, { field: "tools" }] }), "model, tools");
  assert.equal(versionLine({ n: 2, changes: [{ field: "role" }] }), "ui.next.mine.field.responsibilities");
  assert.equal(versionLine({ n: 1, changes: [] }), "ui.next.config.first");
  assert.equal(versionLine({ n: 4, restoredFrom: 2, changes: [{ field: "model" }] }), "ui.next.config.backTo2 · model");
});

test("a tool is allowed, asked about or off; a floor removes the choices below it, and a save sends only what differs from the group", () => {
  const toolStateOf = pageFunction("toolStateOf", {}), toolsSaved = pageFunction("toolsSaved", {});
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const perms = { groups: { web: "ask" }, tools: { bash: "ask" } }, floors = { browser_upload: { effect: "ask" }, RunOnHost: { effect: "deny" } }, never = ["AskUser"];
  const state = (name: string, group: string, tools: string[] | null) => plain(toolStateOf(name, group, tools, perms, floors, never)) as { value: string; choices: string[]; inherited: string };
  assert.deepEqual([state("bash", "code", null).value, state("WebFetch", "web", null).value, state("read_file", "code", null).value], ["ask", "ask", "allow"], "its own setting, its group's, the default");
  assert.equal(state("read_file", "code", ["bash"]).value, "off", "left out of the agent's list");
  assert.deepEqual(state("browser_upload", "web", null).choices, ["ask", "off"], "the organisation's floor cannot be gone below");
  const forced = plain(toolStateOf("RunOperation", "other", null, perms, { RunOperation: { effect: "ask" } }, never)) as { inherited: string };
  const ownAsk = { tools: { FeishuWrite: "ask" } };
  const covered = toolStateOf("FeishuWrite", "other", null, ownAsk, { FeishuWrite: { effect: "ask" } }, never);
  assert.deepEqual(plain(toolsSaved([covered], null, ownAsk)).toolPermissions, ownAsk, "a temporary floor preserves an explicit ask");
  assert.equal(forced.inherited, "ask", "and what it forces is not saved as the agent's own choice");
  assert.deepEqual(state("RunOnHost", "other", null).choices, ["off"]);
  assert.deepEqual(state("AskUser", "team", null).choices, ["allow", "off"], "asking before asking is not a choice");
  const rows = [{ name: "bash", group: "code", value: "allow", inherited: "allow" }, { name: "WebFetch", group: "web", value: "ask", inherited: "ask" }, { name: "edit_file", group: "code", value: "ask", inherited: "allow" }, { name: "computer", group: "desk", value: "off", inherited: "allow" }];
  assert.deepEqual(plain(toolsSaved(rows, ["bash", "ext__tool"], perms)), { tools: ["bash", "WebFetch", "edit_file", "ext__tool"], toolPermissions: { groups: { web: "ask" }, tools: { edit_file: "ask" } } }, "a tool the page does not list is kept");
  assert.equal(plain(toolsSaved(rows, null, perms, true)).toolPermissions.fullAccess, true, "the full-access box is saved with the rest");
  assert.equal(plain(toolsSaved(rows, null, perms, false)).toolPermissions.fullAccess, undefined, "and unticked, it is not");
});

test("the agent page's tool picker shows full access as it is saved, greys it for someone who may not change it, and saves a tick", async () => {
  type Box = { tag: string; cls: string; text: string; kids: Box[]; type?: string; checked?: boolean; disabled?: boolean; value?: string; attrs: Record<string, string>;
    appendChild(child: Box): void; replaceChildren(...children: Box[]): void; addEventListener(): void; setAttribute(name: string, value: string): void };
  const el = (tag: string, cls = "", text = ""): Box => ({ tag, cls, text, kids: [], attrs: {},
    appendChild(child) { this.kids.push(child); }, replaceChildren(...children) { this.kids = children; }, addEventListener() {}, setAttribute(name, value) { this.attrs[name] = value; } });
  const find = (node: Box, test: (n: Box) => boolean): Box | undefined => test(node) ? node : node.kids.map(kid => find(kid, test)).find(Boolean);
  const render = async (got: Record<string, unknown>) => {
    const toolChoices = pageFunction("toolChoices", {
      el, t: (key: string) => key, MSG: {}, TOOL_GROUP_ORDER: ["desk", "web", "code", "team", "other"], getJson: async () => got,
      toolStateOf: pageFunction("toolStateOf", {}), toolsSaved: pageFunction("toolsSaved", {}), toolPicker: () => ({ node: el("div"), value: () => [] }), encodeURIComponent,
    }) as (agent: { id: string; tools: string[] | null }, creating: boolean) => { node: Box; value: () => { toolPermissions?: { fullAccess?: boolean } } };
    const picker = toolChoices({ id: "ada", tools: null }, false);
    await new Promise(resolve => setImmediate(resolve));
    return { picker, box: find(picker.node, node => node.attrs["data-full-access"] !== undefined)! };
  };
  const owner = await render({ groups: { desk: ["bash"] }, permissions: { fullAccess: true }, floors: {}, neverAsked: [], mayChangeFullAccess: true });
  assert.equal(owner.box.checked, true, "saved on, shown on");
  assert.equal(owner.box.disabled, false);
  assert.ok(find(owner.picker.node, node => node.text === "ui.next.tools.fullAccessWhy"), "with what it means");
  owner.box.checked = false;
  assert.equal(JSON.parse(JSON.stringify(owner.picker.value())).toolPermissions.fullAccess, undefined, "unticked by the owner, it is saved off");
  const driver = await render({ groups: { desk: ["bash"] }, permissions: { fullAccess: true }, floors: {}, neverAsked: [], mayChangeFullAccess: false });
  assert.equal(driver.box.disabled, true, "greyed for someone who may not change it");
  assert.deepEqual(JSON.parse(JSON.stringify(driver.picker.value())), {}, "an unrelated save never replays an old full-access grant");
});

// INV-2397: which routines do not run for want of a connector reached a person only if the new agent said it.
test("after a create that lacks a connector the panel stays and names the connector and the routines; with nothing missing the conversation opens", async () => {
  const t = (key: string, vars?: Record<string, unknown>) => key + (vars ? ":" + Object.values(vars).join("/") : "");
  const waitingNotes = pageFunction("waitingNotes", { t }), plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const waiting = [
    { id: "a1", name: "Shang", connectors: ["mcp:crm"], routines: ["Morning sales brief", "Weekly pipeline"] },
    { id: "a2", name: "Gen", connectors: ["mcp:crm", "mcp:mail"], routines: [] },
    { id: "a3", name: "Lin", connectors: [], routines: [] },
  ];
  assert.deepEqual(plain(waitingNotes(waiting)), [
    { agent: "Shang", lacks: "ui.next.new.lacks:mcp:crm", idle: "ui.next.new.idle:Morning sales brief, Weekly pipeline" },
    { agent: "Gen", lacks: "ui.next.new.lacksN:mcp:crm, mcp:mail", idle: "" },
  ], "an agent that lacks nothing is not listed; one with no routine waiting says only the connector");
  assert.deepEqual(plain(waitingNotes(undefined)), [], "a reply with no list says nothing");

  const did: string[] = [], shelf = { made: null as null | { first: string; names: string; notes: unknown[] } };
  const shelfMade = pageFunction("shelfMade", {
    t, shelf, waitingNotes, toast: (text: string) => did.push("toast " + text), closeMember: () => did.push("close"), renderMember: () => did.push("render"),
    refresh: () => { did.push("refresh"); return Promise.resolve(); }, openChat: (id: string) => did.push("open " + id),
  });
  const created = [{ id: "a1", name: "Shang" }, { id: "a2", name: "Gen" }];
  shelfMade(created, waiting);
  assert.deepEqual(did, ["toast ui.next.shelf.made:Shang, Gen", "render", "refresh"], "the panel is drawn again and not closed; no conversation is opened over it");
  assert.deepEqual([shelf.made?.first, shelf.made?.names, shelf.made?.notes.length], ["a1", "Shang, Gen", 2]);
  did.length = 0; shelf.made = null;
  shelfMade(created, waiting.map(row => ({ ...row, connectors: [], routines: [] })));
  await Promise.resolve();
  assert.deepEqual(did, ["toast ui.next.shelf.made:Shang, Gen", "close", "refresh", "open a1"], "nothing missing: as before, straight to the conversation");
  assert.equal(shelf.made, null, "and nothing is kept to show");
});

// INV-2370: one word for what an agent is made from. The rows were four groups under four names (ready-made, made
// here, roles, crews); a team's line ended "· , ," because members were read as objects; a title equal to the name was said twice.
test("every template is one row: the person's own first, a team template with who is on it, and nothing said twice", () => {
  const t = (key: string, vars?: Record<string, unknown>) => key + (vars ? ":" + Object.values(vars).join("/") : "");
  const templateRows = pageFunction("templateRows", {}), templatesFound = pageFunction("templatesFound", {}), templateDomains = pageFunction("templateDomains", {});
  const templateHolds = pageFunction("templateHolds", { t });
  type Row = { kind: string; name: string; title: string; note: string; domain: string; team: unknown; own?: unknown; send: unknown };
  const rows = JSON.parse(JSON.stringify(templateRows({
    marketplace: [{ slug: "x-brief", name: "X Brief", title: "X Brief", description: "", skills: ["a", "b"], routines: ["daily"], connectors: ["feishu"] }],
    mine: [{ agentId: "a1", agentName: "Mia", version: 3, name: "Weekly reporter", description: "Writes the weekly report." }],
    catalog: [
      { kind: "expert", slug: "lin", name: "Lin", title: "工程师", summary: "Builds what was specified.", domain: "engineering", skills: ["code-work"] },
      { kind: "crew", slug: "ship", name: "研发团队", summary: "Product specifies, engineering builds.", domain: "engineering", members: ["mo", "lin"], team: [{ name: "Mo", title: "产品" }, { name: "Lin", title: "工程师" }], needs: [] },
      { kind: "crew", slug: "media-desk", name: "内容团队", summary: "One source, three forms.", domain: "media", members: ["jian"], team: [{ name: "Jian", title: "主笔" }], needs: ["mcp:crm", "mcp:calendar"] },
    ],
  }))) as Row[];
  assert.deepEqual(rows.map(row => [row.kind, row.name, row.send]), [
    ["agent", "Weekly reporter", { agentId: "a1", version: 3 }], ["agent", "Lin", { catalogSlug: "lin" }],
    ["team", "研发团队", { catalogSlug: "ship" }], ["team", "内容团队", { catalogSlug: "media-desk" }], ["agent", "X Brief", { templateSlug: "x-brief" }],
  ], "two kinds only: the person's own first, then the built-in ones, then the template files");
  assert.deepEqual([rows[4]!.title, rows[4]!.note], ["", ""], "a title that repeats the name is not said again");
  assert.equal(templateHolds(rows[2]), "Mo（产品） · Lin（工程师）", "a team template says who is on it, by name and by what each does");
  assert.equal(templateHolds(rows[3]), "Jian（主笔） · ui.next.new.needs:mcp:crm, mcp:calendar", "and what its members need connected, as a single template's row does (INV-2397)");
  assert.equal(templateHolds(rows[4]), "ui.next.new.skills:2 · ui.next.new.routines:1 · ui.next.new.needs:feishu");
  assert.equal(templateHolds(rows[0]), "ui.next.new.yours:Mia/3");
  assert.equal(templateHolds(rows[1]), "ui.next.new.skills:1", "nothing is listed that is not there");
  const names = (found: unknown) => (found as Row[]).map(row => row.name);
  const featured = ["researcher", "meeting-follow-up", "daily-brief"].map(slug => ({ name: slug, send: { templateSlug: slug } }));
  assert.deepEqual(names(templatesFound([...rows, ...featured], "", "recommended")), ["Weekly reporter", ...featured.map(row => row.name)]);
  assert.deepEqual(names(templatesFound(rows, " 主笔 ", "recommended")), ["内容团队"], "search reaches optional teams without changing filters");
  assert.deepEqual(names(templatesFound(rows, " 主笔 ", "")), ["内容团队"], "found by a team member's work");
  assert.deepEqual(names(templatesFound(rows, "", "engineering")), ["Lin", "研发团队"], "narrowed to one field of work");
  assert.deepEqual(names(templatesFound(rows, "lin", "media")), []);
  assert.equal((templatesFound(rows, "", "") as unknown[]).length, 5);
  assert.deepEqual(JSON.parse(JSON.stringify(templateDomains(rows))), ["engineering", "media"]);
});

test("a template file is refused by kind and by size before it is sent; a zip goes as an archive, anything else as text", () => {
  const templateFileBody = pageFunction("templateFileBody", { t: (key: string) => key });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(templateFileBody("bot.lumenbox-template.json", 900, "{}", "e30=")), { template: "{}" });
  assert.deepEqual(plain(templateFileBody("Bot.ZIP", 900, "PK…", "UEs=")), { archive: "UEs=" });
  assert.deepEqual(plain(templateFileBody("notes.txt", 900, "x", "eA==")), { problem: "ui.next.new.wrongKind" });
  assert.deepEqual(plain(templateFileBody("big.zip", 700 * 1024 + 1, "", "")), { problem: "ui.next.new.tooBig" });
});

test("a duplicate template name can be changed on the preview without changing its document", async () => {
  type NameInput = Fake & { id?: string; required?: boolean; disabled?: boolean; reportValidity?: () => boolean };
  const document = "{\n  \"format\": \"lumenbox-template/1\",\n  \"profile\": {\"name\": \"Ada\"}\n}";
  let validations = 0;
  const el = (tag: string, cls = "", text = "") => {
    const node = fakeEl(tag, cls, text) as NameInput;
    node.reportValidity = () => { validations += 1; return false; };
    return node;
  };
  const all = (node: Fake): Fake[] => [node, ...node.kids.flatMap(all)];
  const inputOf = (root: Fake) => all(root).find(node => (node as NameInput).id === "template-import-name") as NameInput;
  const buttonOf = (root: Fake) => all(root).find(node => node.cls === "act-primary") as NameInput;
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const errors: string[] = [], created: string[] = [];
  const member = { boxId: "sandbox" };
  const makeBlock = (
    shelf: { shared: unknown; incoming: unknown; importName: string | null },
    respond: (count: number) => Promise<unknown>
  ) => pageFunction("importBlock", {
    el, shelf, member, t: (key: string) => key, clip: (text: string) => text,
    templateHolds: () => "", memberTargetReady: () => true,
    postJson: (path: string, body: unknown) => {
      posts.push({ path, body: JSON.parse(JSON.stringify(body)) as Record<string, unknown> });
      return respond(posts.length);
    },
    shelfMade: (rows: { name: string }[]) => { created.push(rows[0]!.name); },
    failed: (error: Error) => { errors.push(error.message); },
  }) as () => Fake;
  const incoming = (name: string, document: string) => ({ name, document, description: "", skills: [], routines: [], connectors: [] });
  const state = { shared: null, incoming: incoming("Ada", document), importName: null as string | null };
  const block = makeBlock(state, count => count === 1
    ? Promise.reject(new Error("Ada already exists here; pass another name"))
    : Promise.resolve({ id: "copy", name: "Ada copy", waiting: [] }));
  let panel = block(), name = inputOf(panel), go = buttonOf(panel);
  assert.equal(name.value, "Ada");
  assert.equal(name.required, true);
  name.value = "   "; name.press!(); go.press!();
  assert.equal(posts.length, 0, "whitespace is not sent as an import name");
  assert.equal(name.value, "");
  assert.equal(validations, 1);
  go.press!();
  assert.equal(posts.length, 0, "an empty name is not sent");
  assert.equal(validations, 2);
  name.value = "Ada"; name.press!(); go.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posts[0], { path: "/api/templates/import", body: { template: document, boxId: "sandbox", name: "Ada" } });
  assert.deepEqual(errors, ["Ada already exists here; pass another name"]);
  assert.equal(go.disabled, false, "the failed import can be retried");

  panel = block(); name = inputOf(panel); go = buttonOf(panel);
  assert.equal(name.value, "Ada", "the editable name survives a redraw after the conflict");
  name.value = "Ada copy"; name.press!(); go.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posts[1], { path: "/api/templates/import", body: { template: document, boxId: "sandbox", name: "Ada copy" } });
  assert.deepEqual(created, ["Ada copy"]);
  assert.equal(state.incoming, null);
  assert.equal(state.importName, null);

  const otherDocument = "{\"template\":\"unchanged\"}";
  const otherState = { shared: null, incoming: incoming("Vera", otherDocument), importName: null as string | null };
  const otherPostsStart = posts.length;
  const otherBlock = makeBlock(otherState, () => Promise.resolve({ id: "vera", name: "Vera", waiting: [] }));
  panel = otherBlock(); name = inputOf(panel); go = buttonOf(panel);
  go.press!(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posts[otherPostsStart], { path: "/api/templates/import", body: { template: otherDocument, boxId: "sandbox", name: "Vera" } }, "a non-conflicting import still uses the previewed name and document");
});

test("the plus opens on the three ways to make an agent; each way is its own page, and a shared link arrives at Import", () => {
  const made: string[] = [], inner = fakeEl("div"), title = fakeEl("h2");
  const member = { id: "", creating: true, way: "", boxId: "box", paused: {}, allTools: [], open: "" };
  const kept = { made: null as unknown };
  const renderMember = pageFunction("renderMember", {
    member, shelf: kept, madeNotice: () => (made.push("notice"), fakeEl("div")), next: { agents: {} }, $: (id: string) => (id === "member-inner" ? Object.assign(inner, { replaceChildren: () => { inner.kids.length = 0; } }) : title), t: (key: string) => key,
    memberTarget: () => (made.push("where"), fakeEl("div")), // where it goes, said on every page of the panel (INV-2420)
    newAgentChoices: () => (made.push("choices"), fakeEl("div")), newAgentBack: () => (made.push("back"), fakeEl("button")),
    templateList: () => (made.push("templates"), fakeEl("div")), importBlock: () => (made.push("import"), fakeEl("div")),
    closeMember: () => {}, el: fakeEl, field: () => { throw new Error("the blank form is not drawn until it is chosen"); },
  });
  renderMember(); member.way = "template"; renderMember(); member.way = "import"; renderMember();
  assert.deepEqual(made, ["where", "choices", "where", "back", "templates", "where", "back", "import"]);
  kept.made = { notes: [] }; made.length = 0; renderMember();
  assert.deepEqual(made, ["notice"], "what a create left waiting is said in the panel before anything else (INV-2397)");

  const opened = { id: "", creating: false, way: "x", boxId: "", open: "" }, shelf = { shared: null as unknown, made: { notes: [] } as unknown };
  const openMember = pageFunction("openMember", { member: opened, shelf, chat: { box: "box" }, canDriveAgents: () => true, $: () => ({ hidden: true }), renderMember: () => {} });
  openMember(""); assert.equal(opened.way, "", "the plus starts at the three ways");
  assert.equal(shelf.made, null, "and a notice from an earlier create is not shown again");
  shelf.shared = { shareId: "s" }; openMember(""); assert.equal(opened.way, "import");
});

test("the agent list narrows to a team; agents in none are their own choice, and a team nobody here is in narrows nothing", () => {
  const teamsOf = pageFunction("teamsOf", {}), inTeam = pageFunction("inTeam", { teamsOf });
  const agents = [{ name: "Ada", tags: ["ops", "editorial"] }, { name: "Bob", tags: ["ops"] }, { name: "Vic", tags: [] }, { name: "Mia" }];
  const names = (rows: unknown) => (rows as { name: string }[]).map(row => row.name);
  assert.deepEqual(JSON.parse(JSON.stringify(teamsOf(agents))), ["editorial", "ops", "-"]);
  assert.deepEqual(JSON.parse(JSON.stringify(teamsOf([{ name: "Vic", tags: [] }]))), [], "no team, no control");
  assert.deepEqual(names(inTeam(agents, "ops")), ["Ada", "Bob"]);
  assert.deepEqual(names(inTeam(agents, "-")), ["Vic", "Mia"]);
  assert.deepEqual(names(inTeam(agents, "gone")), ["Ada", "Bob", "Vic", "Mia"], "a remembered team from another computer does not empty the list");
});

test("an activity event is a line saying who did what; a command in the audit record is shown as it was run", () => {
  const activityLine = pageFunction("activityLine", {}), auditLine = pageFunction("auditLine", {});
  const words = { you: "You", started: "started a turn", failed: "failed:", interrupted: "was interrupted", asked: "asked:", card: "showed a card:" };
  const line = (event: Record<string, unknown>) => JSON.parse(JSON.stringify(activityLine(event, "zh", (id: string) => (id === "a1" ? "Mia" : ""), words)));
  assert.deepEqual(line({ type: "tool_start", agentName: "Mia", tool: "read_file", phrase: { en: "is reading a file", zh: "正在读文件" } }), { who: "Mia", text: "正在读文件", tone: "" });
  assert.deepEqual(line({ type: "tool_start", agentName: "Mia", tool: "read_file" }), { who: "Mia", text: "→ read_file", tone: "" }, "an older event has no phrase");
  assert.deepEqual(line({ type: "turn_failed", agentId: "a1", error: "no key" }), { who: "Mia", text: "failed: no key", tone: "bad" });
  assert.equal(line({ type: "message_sent", agentId: "a1" }), null, "what passes between agents is not in the feed");
  assert.equal(auditLine({ type: "exec", detail: { user: "box", pwd: "/home/box/work", cmd: "npm test" } }), "box /home/box/work $ npm test");
  assert.equal(auditLine({ type: "window_focus", window: "Chromium — Billing" }), "Chromium — Billing");
});

test("a managed row says its state, where it came from and when it next acts, and nothing for what it does not have", () => {
  const words: Record<string, string> = { "ui.wg.running": "Running" };
  const manageWord = pageFunction("manageWord", { MSG: words, t: (key: string) => words[key] });
  const manageNote = pageFunction("manageNote", { manageWord });
  assert.equal(manageNote({ state: "waiting", source: "routine", condition: "paused by an admin" }), "waiting · routine · paused by an admin");
  assert.equal(manageNote({ state: "running", source: "" }), "Running", "a code the page has words for is said in them");
});

test("sandbox file links open in the current conversation's Files pane with rendered Markdown, raw view, and downloads", async () => {
  type FakeNode = {
    tag: string; cls: string; text: string; kids: FakeNode[]; events: Record<string, () => void>;
    href?: string; src?: string; alt?: string; target?: string; rel?: string; download?: string; textContent?: string; innerHTML?: string;
    appendChild(child: FakeNode): void; addEventListener(event: string, run: () => void): void; setAttribute(name: string, value: string): void;
    querySelectorAll(selector: string): { getAttribute(name: string): string | null; setAttribute?(name: string, value: string): void; target?: string; rel?: string }[];
  };
  const previewLink = { href: "https://example.test/preview", target: "", rel: "", getAttribute(name: string) { return name === "href" ? this.href : null; } };
  const previewImage = (src: string) => ({
    src,
    getAttribute(name: string) { return name === "src" ? this.src : null; },
    setAttribute(name: string, value: string) { if (name === "src") this.src = value; },
  });
  const previewImages = [previewImage("../images/cover-47.png"), previewImage("https://example.test/remote-47.png")];
  const el = (tag: string, cls = "", text = ""): FakeNode => {
    const node: FakeNode = {
      tag, cls, text, kids: [], events: {},
      appendChild(child) { this.kids.push(child); },
      addEventListener(event, run) { this.events[event] = run; },
      setAttribute() {},
      querySelectorAll(selector) {
        if (cls !== "report") return [];
        if (selector === "a[href]") return [previewLink];
        return selector === "img[src]" ? previewImages : [];
      },
    };
    return node;
  };
  type Listing = { root: string; path: string; entries: { name: string; type: string; size?: number }[] };
  const makeHarness = () => {
    const objectUrls: { href: string; blob: Blob }[] = [], revokedUrls: string[] = [], timers: { run: () => void; delay: number }[] = [];
    class PreviewURL extends URL {
      static override createObjectURL(blob: Parameters<typeof URL.createObjectURL>[0]) {
        const href = "blob:preview-" + (objectUrls.length + 1); objectUrls.push({ href, blob: blob as Blob }); return href;
      }
      static override revokeObjectURL(href: string) { revokedUrls.push(href); }
    }
    const screen2 = {
      open: false, tab: "desktop", box: "", dir: "", root: "", entries: [] as Listing["entries"], error: "", errorCode: "",
      filesRequest: 0, preview: "", previewRequest: 0, previewRaw: false, previewLoading: false, previewError: "", previewFailure: "", previewReady: false, previewTruncated: false,
      previewObjectUrl: "", previewObjectUrlUsed: false, text: null as string | null,
    };
    const chat = { agentId: "ada" }, boxes = { own: "box-a", list: [{ id: "box-a" }, { id: "box-b" }] };
    const next = { agents: { ada: { boxId: "box-a" }, bea: { boxId: "box-b" } } };
    const listings: { url: string; resolve: (result: Listing) => void; reject: (error: Error) => void }[] = [];
    const contents: { url: string; resolve: (result: { ok: boolean; status?: number; text: () => Promise<string>; blob?: () => Promise<unknown> }) => void }[] = [];
    const globals = {
      screen2, chat, boxes, next,
      URL: PreviewURL,
      boxById: (id: string) => boxes.list.find(box => box.id === id),
      getJson: (url: string) => new Promise<Listing>((resolve, reject) => listings.push({ url, resolve, reject })),
      fetch: (url: string) => new Promise<{ ok: boolean; status?: number; text: () => Promise<string>; blob?: () => Promise<unknown> }>(resolve => contents.push({ url, resolve })),
      markdown: markdownit(MARKDOWN_OPTIONS), el, t: (key: string) => key, bytes: (size: number) => size + " B",
      setTimeout: (run: () => void, delay: number) => { timers.push({ run, delay }); return timers.length; },
      renderScreen() {},
    };
    const functions = pageFunctions(["screenBox", "fileHref", "loadFiles", "openSandboxFile", "selectScreenFile", "previewKind", "fileErrorText", "fileResponseCode", "revokePreviewObjectUrl", "previewBlock", "keepPreviewContext", "resolvePreviewImages", "filesParentButton", "filesBlock", "fileVia", "previewBack", "closeScreenFile", "fileTypeKind", "fileTypeIcon"], globals);
    const ui = {
      loadFiles: functions.loadFiles!,
      openSandboxFile: functions.openSandboxFile!,
      selectScreenFile: functions.selectScreenFile!,
      previewKind: functions.previewKind!,
      previewBlock: functions.previewBlock!,
      filesBlock: functions.filesBlock!,
      fileTypeKind: functions.fileTypeKind!,
    };
    return { screen2, chat, boxes, listings, contents, objectUrls, revokedUrls, timers, ui };
  };
  const find = (node: FakeNode, predicate: (candidate: FakeNode) => boolean): FakeNode | undefined => predicate(node) ? node : node.kids.map(child => find(child, predicate)).find(Boolean);
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const failPreview = async (code: string, status: number) => {
    const page = makeHarness();
    page.ui.openSandboxFile("/work/reports/failure-47.md");
    page.listings[0]!.resolve({ root: "/work", path: "/work/reports", entries: [{ name: "failure-47.md", type: "file" }] });
    await settle();
    const loading = page.ui.previewBlock() as FakeNode;
    assert.equal(loading.kids.some(item => item.cls === "acts"), false, "preview actions stay hidden until the file is readable");
    page.contents[0]!.resolve({ ok: false, status, text: async () => JSON.stringify({ code, error: "/fs/download: invented path does not exist. The box hit an internal error mid-request, so the effect is unknown." }) });
    await settle();
    return { page, shown: page.ui.previewBlock() as FakeNode };
  };
  const fileListPage = makeHarness();
  fileListPage.screen2.box = "box-a"; fileListPage.screen2.dir = "/work"; fileListPage.screen2.root = "/work";
  fileListPage.screen2.entries = [
    { name: "folder-47", type: "directory" },
    { name: "note-47.md", type: "file", size: 47 },
    { name: "readme-47.txt", type: "file", size: 48 },
    { name: "image-47.png", type: "file", size: 48 },
    { name: "manual-47.pdf", type: "file", size: 49 },
  ];
  const fileListView = fileListPage.ui.filesBlock() as FakeNode, fileListText = JSON.stringify(fileListView);
  for (const kind of ["directory", "markdown", "text", "image", "pdf"]) {
    assert.match(fileListText, new RegExp("file-type-icon--" + kind), "sandbox Files draws the " + kind + " icon");
  }
  assert.deepEqual([
    fileListPage.ui.fileTypeKind("guide-47.md", "file"),
    fileListPage.ui.fileTypeKind("readme-47.txt", "file"),
    fileListPage.ui.fileTypeKind("source-47.ts", "file"),
    fileListPage.ui.fileTypeKind("unknown-47.bin", "file"),
    fileListPage.ui.fileTypeKind("folder-47", "directory"),
  ], ["markdown", "text", "code", "generic", "directory"]);
  const folderRow = find(fileListView, item => item.tag === "button" && item.kids.some(child => child.text === "folder-47/"))!;
  folderRow.events.click!();
  assert.equal(fileListPage.listings[0]!.url, "/api/files?boxId=box-a&dir=%2Fwork%2Ffolder-47", "folder icon leaves directory navigation intact");
  const noteRow = find(fileListView, item => item.tag === "button" && item.kids.some(child => child.text === "note-47.md"))!;
  noteRow.events.click!();
  assert.equal(fileListPage.screen2.preview, "/work/note-47.md", "file icon leaves selection intact");
  const page = makeHarness(), content = "## Invented result 47\n\n**Ready**\n\n[External documentation](https://example.test/preview)\n\n![Sibling image](../images/cover-47.png)\n\n![Remote image](https://example.test/remote-47.png)\n\n<img src=x onerror=alert(1)>";
  assert.equal(page.ui.previewKind("notes-47.md"), "markdown");
  assert.equal(page.ui.previewKind("notes-47.markdown"), "markdown");
  assert.equal(page.ui.openSandboxFile("relative/notes-47.md"), false);
  assert.equal(page.ui.openSandboxFile("/work/invalid\u0000name.md"), false);
  page.boxes.own = ""; page.chat.agentId = "unknown";
  assert.equal(page.ui.openSandboxFile("/work/reports/notes-47.md"), false, "no current conversation Box is not opened");
  page.boxes.own = "box-a"; page.chat.agentId = "ada";
  assert.equal(page.ui.openSandboxFile("/work/reports/notes-47.md"), true);
  assert.deepEqual([page.screen2.open, page.screen2.tab, page.screen2.box, page.screen2.dir], [true, "files", "box-a", "/work/reports"]);
  assert.equal(page.listings[0]!.url, "/api/files?boxId=box-a&dir=%2Fwork%2Freports");
  page.listings[0]!.resolve({ root: "/work", path: "/work/reports", entries: [{ name: "notes-47.md", type: "file" }] });
  await settle();
  page.screen2.text = content;
  let shown = page.ui.previewBlock() as FakeNode;
  let rendered = find(shown, item => item.cls === "report")!;
  assert.match(rendered.innerHTML!, /<h2>Invented result 47<\/h2>/);
  assert.match(rendered.innerHTML!, /<a href="https:\/\/example\.test\/preview">External documentation<\/a>/);
  assert.match(rendered.innerHTML!, /<img src="\.\.\/images\/cover-47\.png" alt="Sibling image">/);
  assert.match(rendered.innerHTML!, /&lt;img src=x/);
  assert.doesNotMatch(rendered.innerHTML!, /<img src=x/);
  assert.equal(previewLink.target, "_blank", "an external Markdown link leaves the current preview and composer open");
  assert.equal(previewLink.rel, "noopener noreferrer");
  assert.equal(previewImages[0]!.src, "/api/file?boxId=box-a&path=%2Fwork%2Fimages%2Fcover-47.png", "a sibling image resolves from the Markdown file's directory via the current Box");
  assert.equal(previewImages[1]!.src, "https://example.test/remote-47.png", "external image URLs remain external");
  let acts = shown.kids[1]!;
  assert.equal(acts.kids[0]!.text, "ui.next.screen.showRaw");
  assert.equal(acts.kids[1]!.href, "/api/file?boxId=box-a&path=%2Fwork%2Freports%2Fnotes-47.md&download=0");
  assert.equal(acts.kids[2]!.href, "/api/file?boxId=box-a&path=%2Fwork%2Freports%2Fnotes-47.md&download=1");
  acts.kids[0]!.events.click!();
  shown = page.ui.previewBlock() as FakeNode;
  assert.equal(shown.kids[1]!.kids[0]!.text, "ui.next.screen.showRendered");
  assert.equal(find(shown, item => item.tag === "pre")!.textContent, content);
  shown.kids[1]!.kids[0]!.events.click!();
  assert.ok(find(page.ui.previewBlock() as FakeNode, item => item.cls === "report"), "Markdown returns to rendered view");
  const missingPreview = await failPreview("file-not-found", 404);
  assert.equal(missingPreview.page.screen2.previewFailure, "file-not-found");
  assert.equal(find(missingPreview.shown, item => item.cls === "why")!.text, "ui.next.screen.fileNotFound");
  assert.equal(find(missingPreview.shown, item => item.tag === "a" || item.cls === "acts"), undefined, "missing files have no Open, Download, or raw-view action");
  assert.equal(find(missingPreview.shown, item => item.text === "ui.next.screen.retryFile"), undefined, "a missing file offers Back rather than a futile retry");
  assert.doesNotMatch(JSON.stringify(missingPreview.shown), /\/fs\/download|effect is unknown/);
  const deniedPreview = await failPreview("file-access-denied", 403);
  assert.equal(deniedPreview.page.screen2.previewFailure, "file-access-denied");
  assert.equal(find(deniedPreview.shown, item => item.cls === "why")!.text, "ui.next.screen.fileAccessDenied");
  assert.ok(find(deniedPreview.shown, item => item.text === "ui.next.screen.retryFile"), "access can be retried after permission is restored");
  const offlinePreview = await failPreview("file-unavailable", 503);
  assert.equal(offlinePreview.page.screen2.previewFailure, "file-unavailable");
  assert.equal(find(offlinePreview.shown, item => item.cls === "why")!.text, "ui.next.screen.fileUnavailable");
  assert.ok(find(offlinePreview.shown, item => item.text === "ui.next.screen.retryFile"), "an unavailable Box can be retried");
  const oldBox = makeHarness();
  oldBox.ui.openSandboxFile("/work/reports/notes-47.md");
  oldBox.listings[0]!.reject(Object.assign(new Error("Update the sandbox to browse subfolders in its work folder."), {
    status: 503, data: { code: "work-browsing-needs-update", root: "/work" },
  }));
  await settle();
  const oldBoxError = oldBox.ui.filesBlock() as FakeNode;
  assert.equal(find(oldBoxError, item => item.tag === "p" && item.text !== "ui.next.screen.filesNote")?.text, "Update the sandbox to browse subfolders in its work folder.");
  assert.equal(find(oldBoxError, item => item.text === "ui.next.screen.fileUnavailable"), undefined, "an explicit version requirement is not an offline Box");
  const traverseOnly = makeHarness();
  traverseOnly.ui.openSandboxFile("/work/private-47/report-47.txt");
  traverseOnly.listings[0]!.reject(Object.assign(new Error("permission denied"), {
    status: 403, data: { code: "file-access-denied", root: "/work" },
  }));
  await settle();
  traverseOnly.ui.filesBlock();
  assert.equal(traverseOnly.contents.length, 1, "a denied parent listing does not prevent reading a reachable artifact");
  assert.equal(traverseOnly.contents[0]!.url, "/api/file?boxId=box-a&path=%2Fwork%2Fprivate-47%2Freport-47.txt");
  traverseOnly.contents[0]!.resolve({ ok: true, text: async () => "Readable through execute-only parent" });
  await settle();
  let traverseView = traverseOnly.ui.filesBlock() as FakeNode;
  assert.equal(find(traverseView, item => item.tag === "pre")?.textContent, "Readable through execute-only parent");
  find(traverseView, item => item.tag === "button" && item.text.includes("report-47.txt"))!.events.click!();
  traverseView = traverseOnly.ui.filesBlock() as FakeNode;
  assert.equal(find(traverseView, item => item.text === "ui.next.screen.fileAccessDenied")?.text, "ui.next.screen.fileAccessDenied", "Back retains the listing error");
  assert.ok(find(traverseView, item => item.tag === "button" && item.text === "‹ /private-47"), "Back exposes Up to a readable parent");
  const readablePdf = makeHarness();
  readablePdf.ui.openSandboxFile("/work/private-47/readable-47.pdf");
  readablePdf.listings[0]!.reject(Object.assign(new Error("permission denied"), {
    status: 403, data: { code: "file-access-denied", root: "/work" },
  }));
  await settle();
  let readablePdfView = readablePdf.ui.filesBlock() as FakeNode;
  assert.equal(readablePdf.contents.length, 1, "a PDF behind a non-listable parent is read before actions are offered");
  assert.equal(find(readablePdfView, item => item.cls === "acts"), undefined, "a traversable PDF has no actions while its read is pending");
  readablePdf.contents[0]!.resolve({ ok: true, text: async () => "", blob: async () => new Blob(["%PDF-1.4"], { type: "application/pdf" }) });
  await settle();
  readablePdfView = readablePdf.ui.filesBlock() as FakeNode;
  const readablePdfActions = find(readablePdfView, item => item.cls === "acts")!.kids;
  const pdfOpen = readablePdfActions[0]!, pdfDownload = readablePdfActions[1]!;
  assert.match(pdfOpen.href!, /^blob:/, "the readable PDF Open action reuses the checked bytes");
  assert.equal(pdfDownload.href, pdfOpen.href, "Open and Download use the same checked bytes");
  assert.equal(pdfDownload.download, "readable-47.pdf", "the blob download retains the filename");
  assert.deepEqual(readablePdf.objectUrls.map(item => item.blob.type), ["application/pdf"], "the blob preserves the response MIME type");
  assert.equal(readablePdf.contents.length, 1, "creating actions does not fetch the PDF a second time");
  assert.equal(pdfOpen.target, "_blank");
  assert.equal(pdfOpen.rel, "noopener");
  pdfOpen.events.click!();
  readablePdf.ui.selectScreenFile("");
  assert.equal(readablePdf.revokedUrls.length, 0, "navigation gives an opened PDF time to finish loading");
  assert.equal(readablePdf.timers[0]!.delay, 60000);
  readablePdf.timers[0]!.run();
  assert.deepEqual(readablePdf.revokedUrls, [pdfOpen.href]);
  const deniedPdf = makeHarness();
  deniedPdf.ui.openSandboxFile("/work/private-47/denied-47.pdf");
  deniedPdf.listings[0]!.reject(Object.assign(new Error("permission denied"), {
    status: 403, data: { code: "file-access-denied", root: "/work" },
  }));
  await settle();
  let deniedPdfView = deniedPdf.ui.filesBlock() as FakeNode;
  assert.equal(deniedPdf.contents.length, 1, "the PDF read is checked even when its parent cannot be listed");
  assert.equal(find(deniedPdfView, item => item.cls === "acts"), undefined, "an unreadable PDF has no actions while its read is pending");
  deniedPdf.contents[0]!.resolve({ ok: false, status: 403, text: async () => JSON.stringify({ code: "file-access-denied", error: "permission denied" }) });
  await settle();
  deniedPdfView = deniedPdf.ui.filesBlock() as FakeNode;
  assert.equal(deniedPdf.screen2.previewFailure, "file-access-denied");
  assert.equal(find(deniedPdfView, item => item.cls === "acts"), undefined, "a denied PDF has no Open or Download action");
  assert.equal(find(deniedPdfView, item => item.text === "ui.next.screen.fileAccessDenied")?.text, "ui.next.screen.fileAccessDenied");
  assert.ok(find(deniedPdfView, item => item.text === "ui.next.screen.retryFile"), "a denied PDF can be retried after permission is restored");
  assert.equal(deniedPdf.objectUrls.length, 0, "a denied response creates no blob URL");
  find(deniedPdfView, item => item.tag === "button" && item.text === "ui.next.screen.retryFile")!.events.click!();
  deniedPdf.ui.previewBlock();
  assert.equal(deniedPdf.contents.length, 2, "Retry performs a fresh readable-file check");
  deniedPdf.contents[1]!.resolve({ ok: true, text: async () => "", blob: async () => new Blob(["restored"], { type: "application/pdf" }) });
  await settle();
  deniedPdfView = deniedPdf.ui.previewBlock() as FakeNode;
  assert.equal(deniedPdf.objectUrls.length, 1, "the restored PDF receives a usable blob URL");
  assert.equal(find(deniedPdfView, item => item.tag === "a" && item.target === "_blank")?.href, deniedPdf.objectUrls[0]!.href);
  find(deniedPdfView, item => item.tag === "button" && item.text.includes("denied-47.pdf"))!.events.click!();
  deniedPdfView = deniedPdf.ui.filesBlock() as FakeNode;
  assert.equal(find(deniedPdfView, item => item.text === "ui.next.screen.fileAccessDenied")?.text, "ui.next.screen.fileAccessDenied", "Back restores the parent listing error");
  assert.ok(find(deniedPdfView, item => item.tag === "button" && item.text === "‹ /private-47"), "Back retains Up recovery for the denied parent listing");
  assert.equal(deniedPdf.objectUrls.length, 1, "only the successful retry created a blob URL");
  assert.deepEqual(deniedPdf.revokedUrls, [deniedPdf.objectUrls[0]!.href], "Back revokes an unused URL immediately");
  const stalePdf = makeHarness();
  stalePdf.ui.openSandboxFile("/work/private-47/stale-47.pdf");
  stalePdf.listings[0]!.reject(Object.assign(new Error("permission denied"), {
    status: 403, data: { code: "file-access-denied", root: "/work" },
  }));
  await settle();
  stalePdf.ui.filesBlock();
  stalePdf.ui.selectScreenFile("/work/private-47/current-47.pdf");
  stalePdf.ui.previewBlock();
  stalePdf.contents[0]!.resolve({ ok: true, text: async () => "", blob: async () => new Blob(["stale"], { type: "application/pdf" }) });
  await settle();
  assert.equal(stalePdf.screen2.preview, "/work/private-47/current-47.pdf");
  assert.equal(stalePdf.screen2.previewReady, false, "a stale PDF response cannot ready the new selection");
  assert.equal(stalePdf.objectUrls.length, 0, "a stale PDF response creates no object URL");
  stalePdf.contents[1]!.resolve({ ok: true, text: async () => "", blob: async () => new Blob(["current"], { type: "application/pdf" }) });
  await settle();
  const currentPdfView = stalePdf.ui.previewBlock() as FakeNode;
  assert.equal(stalePdf.objectUrls.length, 1);
  assert.equal(find(currentPdfView, item => item.tag === "a" && item.target === "_blank")?.href, stalePdf.objectUrls[0]!.href);
  page.ui.selectScreenFile("/work/reports/photo-47.png");
  shown = page.ui.previewBlock() as FakeNode;
  assert.equal(find(shown, item => item.tag === "img")!.src, "/api/file?boxId=box-a&path=%2Fwork%2Freports%2Fphoto-47.png");
  assert.equal(find(shown, item => item.cls === "acts"), undefined, "an image is not actionable until it loads");
  find(shown, item => item.tag === "img")!.events.load!();
  shown = page.ui.previewBlock() as FakeNode;
  assert.ok(!!find(shown, item => item.tag === "a" && !!item.href && item.href.endsWith("&download=1")), "a readable image keeps its Download action");
  const decodeFailure = makeHarness(); decodeFailure.screen2.box = "box-a"; decodeFailure.ui.selectScreenFile("/work/reports/photo-47.png");
  shown = decodeFailure.ui.previewBlock() as FakeNode;
  find(shown, item => item.tag === "img")!.events.error!();
  assert.equal(decodeFailure.contents.length, 1, "an image decode error verifies whether the file bytes were readable");
  decodeFailure.contents[0]!.resolve({ ok: true, text: async () => "", blob: async () => ({}) });
  await settle();
  shown = decodeFailure.ui.previewBlock() as FakeNode;
  assert.equal(decodeFailure.screen2.previewFailure, "file-render-failed");
  assert.equal(find(shown, item => item.text === "ui.next.screen.imagePreviewFailed")?.text, "ui.next.screen.imagePreviewFailed");
  assert.ok(!!find(shown, item => item.tag === "a" && !!item.href && item.href.endsWith("&download=1")), "readable image bytes remain downloadable if decoding fails");
  assert.equal(find(shown, item => item.tag === "a" && !!item.href && item.href.endsWith("&download=0")), undefined, "an undecodable image has no Open action");
  const unreadableImage = async (code: string, status: number) => {
    const image = makeHarness(); image.screen2.box = "box-a"; image.ui.selectScreenFile("/work/reports/photo-47.png");
    const view = image.ui.previewBlock() as FakeNode; find(view, item => item.tag === "img")!.events.error!();
    image.contents[0]!.resolve({ ok: false, status, text: async () => JSON.stringify({ code, error: "file read refused" }) });
    await settle();
    return { image, shown: image.ui.previewBlock() as FakeNode };
  };
  for (const [code, status] of [["file-not-found", 404], ["file-access-denied", 403]] as const) {
    const unreadable = await unreadableImage(code, status);
    assert.equal(unreadable.image.screen2.previewFailure, code);
    assert.equal(find(unreadable.shown, item => item.tag === "a" || item.cls === "acts"), undefined, code + " image has no Download or Open action");
  }
  const tooLarge = makeHarness(); tooLarge.screen2.box = "box-a"; tooLarge.ui.selectScreenFile("/work/reports/large-47.md");
  tooLarge.ui.previewBlock();
  tooLarge.contents[0]!.resolve({ ok: false, status: 413, text: async () => JSON.stringify({ code: "file-too-large", error: "Archive or split this file before previewing it." }) });
  await settle();
  const tooLargeView = tooLarge.ui.previewBlock() as FakeNode;
  assert.equal(tooLarge.screen2.previewFailure, "file-too-large");
  assert.equal(find(tooLargeView, item => item.text === "ui.next.screen.fileTooLarge")?.text, "ui.next.screen.fileTooLarge");
  assert.equal(find(tooLargeView, item => item.text === "ui.next.screen.retryFile"), undefined, "a fixed size limit is not recoverable by retrying");
  assert.equal(find(tooLargeView, item => item.cls === "acts"), undefined, "an oversized unreadable preview has no file actions");
  const binary = makeHarness(); binary.screen2.box = "box-a"; binary.screen2.preview = "/work/reports/archive-47.zip";
  shown = binary.ui.previewBlock() as FakeNode;
  assert.equal(binary.contents.length, 1, "normal binary actions wait for a successful read");
  assert.equal(find(shown, item => item.cls === "acts"), undefined);
  binary.contents[0]!.resolve({ ok: true, text: async () => "", blob: async () => new Blob(["zip"], { type: "application/zip" }) });
  await settle();
  shown = binary.ui.previewBlock() as FakeNode;
  const binaryActions = find(shown, item => item.cls === "acts")!.kids;
  assert.match(binaryActions[1]!.href!, /^blob:/, "normal binary downloads reuse the checked bytes");
  assert.equal(binaryActions[1]!.download, "archive-47.zip");
  assert.equal(binary.contents.length, 1, "the normal binary file is transferred once");

  const longPreview = makeHarness(), longContent = "invented-47 ".repeat(20001);
  longPreview.ui.openSandboxFile("/work/reports/long-47.txt");
  longPreview.listings[0]!.resolve({ root: "/work", path: "/work/reports", entries: [{ name: "long-47.txt", type: "file" }] });
  await settle();
  longPreview.ui.previewBlock();
  assert.equal(longPreview.contents[0]!.url, "/api/file?boxId=box-a&path=%2Fwork%2Freports%2Flong-47.txt");
  longPreview.contents[0]!.resolve({ ok: true, text: async () => longContent });
  await settle();
  shown = longPreview.ui.previewBlock() as FakeNode;
  assert.equal(longPreview.screen2.previewTruncated, true);
  assert.equal(find(shown, item => item.text === "ui.next.screen.previewTruncated")!.text, "ui.next.screen.previewTruncated");
  assert.equal(find(shown, item => item.tag === "pre")!.textContent, longContent.slice(0, 200000) + "\n…");
  assert.equal(shown.kids[1]!.kids.find(item => item.tag === "a" && item.href?.endsWith("&download=1"))!.href, "/api/file?boxId=box-a&path=%2Fwork%2Freports%2Flong-47.txt&download=1");

  longPreview.ui.loadFiles("/work/reports");
  longPreview.listings[1]!.resolve({ root: "/work", path: "/work/reports", entries: [] });
  await settle();
  assert.equal(longPreview.screen2.text, null, "a returning tab cannot keep a removed file's bytes");
  longPreview.ui.previewBlock();
  longPreview.contents[1]!.resolve({ ok: false, status: 404, text: async () => JSON.stringify({ code: "file-not-found" }) });
  await settle();
  assert.equal(longPreview.screen2.previewFailure, "file-not-found");
  assert.equal(find(longPreview.ui.previewBlock(), item => item.tag === "a"), undefined);
  const race = makeHarness();
  race.ui.openSandboxFile("/work/reports/preview-47.md");
  race.chat.agentId = "bea"; race.ui.loadFiles("/work");
  race.chat.agentId = "ada"; race.ui.loadFiles("/work");
  race.listings[0]!.resolve({ root: "/work", path: "/work/stale-47", entries: [{ name: "stale-47.md", type: "file" }] });
  await settle();
  assert.equal(race.screen2.dir, "", "a stale response cannot replace the current Box's root directory");
  assert.equal(race.screen2.entries.length, 0);
  race.listings[2]!.resolve({ root: "/work", path: "/work", entries: [{ name: "current-47.md", type: "file" }] });
  await settle();
  race.listings[1]!.resolve({ root: "/work", path: "/work/stale-box-47", entries: [{ name: "stale-box-47.md", type: "file" }] });
  await settle();
  assert.equal(race.screen2.entries.length, 1);
  assert.equal(race.screen2.entries[0]!.name, "current-47.md", "a response from the previous box is ignored");
  race.ui.openSandboxFile("/work/reports/preview-47.md");
  race.listings[3]!.resolve({ root: "/work", path: "/work/reports", entries: [{ name: "preview-47.md", type: "file" }] });
  await settle();
  race.ui.previewBlock();
  assert.equal(race.contents.length, 1);
  race.chat.agentId = "bea"; race.ui.loadFiles("/work");
  race.chat.agentId = "ada"; race.ui.loadFiles("/work");
  race.contents[0]!.resolve({ ok: true, text: async () => "stale preview 47" });
  await settle();
  assert.equal(race.screen2.preview, "", "the old selection is cleared across a box change");
  assert.equal(race.screen2.text, null, "a late preview response cannot populate the same path after switching away and back");

  const denied = makeHarness();
  denied.ui.openSandboxFile("/outside/private-47.md");
  denied.listings[0]!.reject(new Error("browse-outside-work"));
  await settle();
  const errorView = denied.ui.filesBlock() as FakeNode;
  assert.match(JSON.stringify(errorView), /browse-outside-work/);
  assert.equal(denied.contents.length, 0, "a refused parent listing prevents the content request");
});

test("a file that cannot be previewed says so", () => {
  const previewKind = pageFunction("previewKind", {});
  assert.deepEqual(["chart.PNG", "data.jsonl", "report.pdf", "archive.tar.gz", "Makefile"].map(name => previewKind(name)), ["image", "text", "other", "other", "text"]);
});

test("saving the model sends a key only when one was typed, clears what was emptied, and touches web search only when it changed", () => {
  const modelBody = pageFunction("modelBody", {});
  const form = { provider: "minimax", model: " MiniMax-M3 ", baseUrl: "https://x", key: "", vision: "auto", summaryModel: "", searchProvider: "brave", searchKey: "", searchWas: "brave" };
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(modelBody(form, "custom")), { provider: "minimax", model: "MiniMax-M3", baseUrl: null, vision: "auto", summaryModel: null }, "switching providers clears the previous endpoint");
  const same = plain(modelBody({ ...form, key: "fixture-proxy-key" }, "minimax"));
  assert.deepEqual(same, { provider: "minimax", model: "MiniMax-M3", vision: "auto", summaryModel: null, key: "fixture-proxy-key" },
    "saving a key for the configured preset leaves its saved proxy alone");
  assert.equal(plain(modelBody({ ...form, provider: "anthropic" }, null)).baseUrl, null, "a displayed fallback must not retain an implicit Custom endpoint");
  assert.deepEqual(plain(modelBody({ ...form, provider: "custom", key: " k1 ", model: "" })), { provider: "custom", model: null, baseUrl: "https://x", vision: "auto", summaryModel: null, key: "k1" });
  assert.deepEqual(plain(modelBody({ ...form, searchProvider: "" })).searchProvider, "", "choosing no search service is sent, so the server clears it");
  assert.deepEqual(plain(modelBody({ ...form, searchKey: "s1" })), { provider: "minimax", model: "MiniMax-M3", baseUrl: null, vision: "auto", summaryModel: null, searchProvider: "brave", searchKey: "s1" });
  // The User-Agent (INV-2325) is sent only when it changed: a new one as typed, an emptied one as null for LumenBox's own.
  assert.equal(plain(modelBody({ ...form, userAgent: "acme/1", userAgentWas: "acme/1" })).userAgent, undefined);
  assert.equal(plain(modelBody({ ...form, userAgent: " acme/2 ", userAgentWas: "acme/1" })).userAgent, "acme/2");
  assert.equal(plain(modelBody({ ...form, userAgent: "", userAgentWas: "acme/1" })).userAgent, null);
});

test("the custom provider's settings say which wire protocol is in effect and what decided it, and say so plainly when the environment does (INV-2963)", () => {
  const note = (locale: "zh" | "en") => pageFunction("wireNote", { t: (key: string, vars?: Record<string, string>) => tr(key, locale, vars) }, locale);
  const en = note("en"), zh = note("zh");
  assert.equal(en({ wire: "openai", wireSource: "saved" }), "In effect: OpenAI Chat Completions, from the saved setting.");
  assert.match(String(en({ wire: "openai", wireSource: "environment" })), /^In effect: OpenAI Chat Completions, set by the environment variable AGENTBOX_WIRE .*overrides what is saved here/);
  assert.equal(en({ wire: "anthropic", wireSource: "default" }), "In effect: Anthropic Messages API, the default, because no protocol has been saved.");
  assert.match(String(zh({ wire: "anthropic", wireSource: "environment" })), /Anthropic Messages API.*环境变量 AGENTBOX_WIRE.*优先于这里保存的设置/);
  assert.match(String(zh({ wire: "openai", wireSource: "saved" })), /已保存的设置/);
  assert.match(String(zh({ wire: "anthropic", wireSource: "default" })), /默认协议/);
  assert.equal(en({}), "", "a preset that is not custom has no protocol to explain");
});

test("a saved channel says what happens next: it is connecting, or it needs a restart", () => {
  const doorSaved = pageFunction("doorSaved", { t: (key: string) => key });
  assert.deepEqual([doorSaved({ started: true, restartNeeded: false }), doorSaved({ started: false, restartNeeded: true }), doorSaved({})], ["ui.next.doors.connecting", "ui.next.doors.restart", "ui.next.settings.saved2"]);
});

test("a role change sends the whole roster with one role changed; a limit left empty is no limit of its own, and nonsense is not sent", () => {
  const rosterWith = pageFunction("rosterWith", {}), limitValue = pageFunction("limitValue", {}), listOf = pageFunction("listOf", {});
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const people = [{ id: "p1", name: "Chris", role: "admin", identities: ["web:chris"], anchors: {} }, { id: "p2", name: "Dana", role: "viewer" }];
  assert.deepEqual(plain(rosterWith(people, "p2", "driver")), [{ id: "p1", name: "Chris", role: "admin", identities: ["web:chris"] }, { id: "p2", name: "Dana", role: "driver", identities: [] }]);
  assert.deepEqual([plain(limitValue("")), plain(limitValue(" 2.5 ")), plain(limitValue("0")), plain(limitValue("-1")), plain(limitValue("lots"))], [{ ok: true, value: null }, { ok: true, value: 2.5 }, { ok: true, value: 0 }, { ok: false }, { ok: false }]);
  assert.deepEqual(plain(listOf(" a, ,b ,")), ["a", "b"]);
});

test("an image is said to be current, ready, to be downloaded, or not this version's; a quota is a whole number from 0 to 99 or nothing", () => {
  const imageWord = pageFunction("imageWord", {}), quotaValue = pageFunction("quotaValue", {});
  assert.deepEqual([null, { runningId: "a", expectedId: "a", available: true }, { runningId: "a", expectedId: "b", available: true }, { runningId: "a", expectedId: "b", available: false, needsPull: true }, { runningId: "a", available: false }].map(state => imageWord(state)), ["unknown", "current", "ready", "pull", "behind"]);
  // A box that runs, an update that is available, and an image that has to be downloaded first (not here, or made for another platform): "to be downloaded", not "ready" (INV-2896).
  assert.deepEqual([{ runningId: "a", expectedId: "b", available: true, needsPull: true }, { runningId: "a", available: true, needsPull: true }, { runningId: "a", expectedId: "b", available: true, needsPull: false }].map(state => imageWord(state)), ["pull", "pull", "ready"]);
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  for (const value of ["1e1", "0x10", "1.0"]) assert.deepEqual(plain(quotaValue(value)), { ok: false });
  assert.deepEqual(["", "3", "99", "100", "1.5", "-1", "two"].map(text => plain(quotaValue(text))), [{ ok: true, value: null }, { ok: true, value: 3 }, { ok: true, value: 99 }, { ok: false }, { ok: false }, { ok: false }, { ok: false }]);
});

test("a supervision run's ceilings are read strictly; 本机 is offered on a personal installation in the app and in a browser, the organisations only in the app", () => {
  const supervisionNumbers = pageFunction("supervisionNumbers", {});
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(supervisionNumbers({ maxMinutes: "30", maxModelCalls: "40", budget: "" })), { maxMinutes: 30, maxModelCalls: 40, budget: "" });
  assert.deepEqual([{ maxMinutes: "0", maxModelCalls: "40", budget: "" }, { maxMinutes: "30", maxModelCalls: "1.5", budget: "" }, { maxMinutes: "30", maxModelCalls: "40", budget: "-2" }].map(form => plain(supervisionNumbers(form)).bad), ["maxMinutes", "maxModelCalls", "budget"]);
  const panes = (shell: unknown, edition: "personal" | "organisation" | null = "personal") =>
    plain(pageFunction("shellPanes", { appShell: () => shell ?? {}, settings: { setup: edition && { edition } } })());
  assert.deepEqual(panes({ machine: {} }, null), [], "a pending setup response must not offer personal machine settings");
  assert.deepEqual([panes(undefined), panes({ machine: {} }), panes({ machine: {}, organisations: {} }), panes(undefined, "organisation")], [["machine"], ["machine"], ["machine", "organisations"], []]);
});

test("a sandbox that is not there says why in words a person can act on: no Docker, Docker stopped, or simply not started", () => {
  const facts = { edition: "personal", admin: true, own: "b1", starting: false, failed: "" };
  const of = (docker: string, own = "b1") => firstScreen.sandboxesOf([{ id: "b1", name: "Default" }], { ...facts, own, docker })[0]!;
  assert.deepEqual([of("no-binary"), of("no-engine"), of(""), of("no-binary", "other")].map(box => [box.state, box.reason, box.act]),
    [["failed", "noDocker", "docker"], ["failed", "noEngine", "start"], ["stopped", undefined, "start"], ["stopped", undefined, undefined]]);
});

test("an agent's topics stay its own: a refresh keeps the older ones, a stale read gives way, search sees them in time order (INV-1896)", async () => {
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const pending: { url: string; resolve: (value: unknown) => void; reject: (error: unknown) => void }[] = [];
  const getJson = (url: string) => new Promise((resolve, reject) => { pending.push({ url, resolve, reject }); });
  const row = (id: string, at: string, extra: Record<string, unknown> = {}) => ({ id, lastAt: at, firstLine: `asked in ${id}`, ...extra });
  const chat = { agentId: "bob", conversation: "main", conversations: [] as { id: string }[], conversationsTotal: 0, topicsFor: "bob", topics: {} as Record<string, { entries?: unknown[] }>,
    topicExtra: [], topicAsked: 0, olderPending: false, focus: "", entries: [] as unknown[] };
  const globals = { chat, store: { ui: { conversationAsked: 0 } }, next: { view: "chat", agents: {} }, getJson, encodeURIComponent, render: () => {}, topicsOf: () => {}, topicsSeen: () => {}, postJson: () => Promise.resolve({}), refreshSoon: () => {}, failed: () => {},
    anchorQuery: pageFunction("anchorQuery", { chat, encodeURIComponent }) };

  const load = pageFunction("loadConversations", globals);
  chat.conversations = [row("main", "1"), row("t9", "2"), row("t8", "1")]; // t8 came from an older page the person asked for
  load("bob", 0);
  pending.shift()!.resolve({ conversations: [row("main", "3"), row("t10", "3"), row("t9", "2")], total: 40 });
  await settle();
  assert.deepEqual(chat.conversations.map(item => item.id), ["main", "t10", "t9", "t8"], "the newest page is refreshed and the older topic stays");
  load("bob", 4); load("bob", 4);
  assert.equal(pending.length, 1, "an older page is asked for once while it is on its way");
  pending.shift()!.resolve({ conversations: [row("t8", "1"), row("t7", "0")], total: 40 });
  await settle();
  assert.deepEqual(chat.conversations.map(item => item.id), ["main", "t10", "t9", "t8", "t7"], "and what it brings is added once");

  const open = pageFunction("openTopic", globals);
  open("t9", true); open("t9", true); // a turn ended while the first read was on its way
  const [first, second] = [pending.shift()!, pending.shift()!];
  second.resolve([{ kind: "text", role: "assistant", text: "after the turn" }]); await settle();
  first.resolve([{ kind: "text", role: "assistant", text: "before the turn" }]); await settle();
  assert.deepEqual(chat.topics.t9!.entries, [{ kind: "text", role: "assistant", text: "after the turn" }], "the older read does not overwrite the newer");
  chat.focus = "t7"; open("t7", true);
  pending.shift()!.reject(new Error("offline")); await settle();
  assert.equal(chat.focus, "", "a topic asked for by a link that cannot be read is not asked for again on its own");
  assert.equal(chat.topics.t7, undefined);

  const received = row("dingtalk-room-2909", "07:50:18", { lastReply: { text: "received", at: "07:50:18" }, unread: 2 });
  const answered = row("dingtalk-room-2909", "07:52:29", { lastReply: { text: "final reply", at: "07:52:29" }, unread: 0 });
  chat.conversations = [received];
  load("bob", 0); // the prompt starts one read
  load("bob", 0); // turn_finished starts another before the first has answered
  const [promptRead, terminalRead] = [pending.shift()!, pending.shift()!];
  terminalRead.resolve({ conversations: [answered], total: 1 }); await settle();
  assert.deepEqual(chat.conversations[0], answered);
  promptRead.resolve({ conversations: [received], total: 1 }); await settle();
  assert.deepEqual(chat.conversations[0], answered, "an older first-page response cannot restore the initial reply or its unread state (INV-2909)");

  const doorOf = pageFunction("doorOf", {}), marked = pageFunction("marked", {});
  const entries = pageFunction("conversationEntries", { sessionIsMain: () => true, chat, doorOf, marked, topicTime: pageFunction("topicTime", { String }) });
  chat.conversations = [row("main", "z"), row("feishu-room-t1", "2026-11-16T02:00:00Z", { lastReply: { text: "answered", at: "2026-11-16T02:00:00Z" } })];
  chat.topics = {};
  chat.entries = [{ kind: "text", role: "user", text: "early", at: "2026-11-16T01:00:00Z" }, { kind: "text", role: "user", text: "late", at: "2026-11-16T03:00:00Z" }];
  assert.deepEqual(JSON.parse(JSON.stringify((entries() as { text: string; source?: string }[]).map(entry => [entry.text, entry.source ?? null]))),
    [["early", null], ["asked in feishu-room-t1", "feishu"], ["answered", null], ["late", null]], "a topic stands at its time, marked with its chat");
});

test("the box update's backup is unticked unless the server says otherwise, and a tick is sent (INV-1906)", async () => {
  // 2026-11-17: the rebuilt page ticked it by default, against box-update.ts; an update spent two minutes and 1 GB copying volumes it never touches.
  interface Fake { tag: string; cls: string; text: string; kids: Fake[]; type?: string; checked?: boolean; className?: string; textContent?: string; press?: () => void; appendChild(kid: Fake): void; addEventListener(name: string, run: () => void): void }
  const el = (tag: string, cls = "", text = ""): Fake => {
    const node: Fake = { tag, cls, text, kids: [], appendChild(kid) { node.kids.push(kid); }, addEventListener(_name, run) { node.press = run; } };
    return node;
  };
  const all = (node: Fake): Fake[] => [node, ...node.kids.flatMap(all)];
  const posted: unknown[] = [];
  let boxSet: Record<string, unknown> = {};
  const draw = (image: Record<string, unknown>) => {
    boxSet.image = image; boxSet.confirming = boxSet.confirming ?? "";
    const imageBlock = pageFunction("imageBlock", {
      el, t: (key: string) => key, fact: (a: string, b: string) => el("div", "", a + b), imageWord: () => "available", boxSet,
      document: { createTextNode: (text: string) => el("#text", "", text) }, String, Date,
      postJson: (path: string, body: unknown) => { posted.push([path, body]); return Promise.resolve({}); }, loadBoxImage: () => {}, failed: () => {}, render: () => {},
    });
    return all(imageBlock() as Fake);
  };
  const nodes = draw({ state: { runningRef: "fakechris/lumenbox:0.4.3", expectedRef: "fakechris/lumenbox:0.4.4" }, backupByDefault: false });
  const box = nodes.find(node => node.type === "checkbox")!;
  assert.ok(!nodes.some(node => node.text === "ui.next.boxset.available"), "no update notice without availability");
  const future = draw({ state: { compatibility: "upgrade-app" } });
  assert.deepEqual(future.filter(node => node.tag === "button").map(node => node.text), ["ui.next.boxset.check"]);
  const available = draw({ state: { available: true, needsPull: true }, backupByDefault: false });
  assert.ok(available.some(node => node.text === "ui.next.boxset.available"), "the available update is announced even if the image needs downloading");
  assert.ok(available.some(node => node.text === "ui.next.boxset.whenIdle"), "the announcement has an Apply update action in its section");
  assert.equal(box.checked, false, "unticked: an update leaves the volumes alone");
  assert.ok(nodes.some(node => node.text.includes("ui.next.boxset.backupWhy")), "the cost of ticking it is said beside it");
  box.checked = true; box.press!(); // the change event: the choice is kept by the page, not by this checkbox
  nodes.find(node => node.text === "ui.next.boxset.whenIdle")!.press!();
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [["/api/box/image/update", { whenIdle: true, backup: true }]]);
  // "Update now" asks twice, through a redraw: the tick made before it is still there (Devin on #736).
  const redrawn = draw({ state: {}, backupByDefault: false });
  assert.equal(redrawn.find(node => node.type === "checkbox")!.checked, true, "the person's tick outlives the redraw");
  boxSet = {};
  assert.equal(draw({ state: {}, backupByDefault: true }).find(node => node.type === "checkbox")!.checked, true, "the server's default, whatever it is");
});

test("the files beside a page are that page's: a topic shows its own work's report, and no two pages share a drawing", () => {
  // INV-3300 review: "this conversation's files" showed the main conversation's delivery beside a timed task's page, under one cache key.
  const rows = [
    { id: "T-main", assigneeId: "sec", report: { at: "1" } },
    { id: "T-b", assigneeId: "sec", conversation: "routine/b", report: { at: "2" } },
    { id: "T-other", assigneeId: "ada", report: { at: "3" } },
  ];
  const at = { conversation: "main" };
  const globals: Record<string, unknown> = {
    taskRows: () => rows, screen2: { reviewRef: "" }, collectThreadDiffs: () => [], extractEntityRefs: () => [],
    chat: at, chatTarget: () => JSON.stringify(["sec", at.conversation]),
  };
  globals.reviewTasks = pageFunction("reviewTasks", globals); globals.matchReviewTask = pageFunction("matchReviewTask", globals);
  const tasks = globals.reviewTasks as (agent: unknown) => { id: string }[], signature = pageFunction("reviewSignature", globals) as (agent: unknown) => string;
  const sec = { id: "sec" };
  assert.deepEqual(Array.from(tasks(sec), row => row.id), ["T-main", "T-b"], "the main conversation is the agent's whole");
  const main = signature(sec);
  at.conversation = "routine/b";
  assert.deepEqual(Array.from(tasks(sec), row => row.id), ["T-b"], "a timed task's page shows its own work, not the main conversation's");
  const session = signature(sec);
  assert.notEqual(session, main, "two pages are two drawings");
  assert.match(session, /T-b/); assert.doesNotMatch(session, /T-main/);
});

test("a sandbox update's log shows every line kept, follows the newest, and stays where the person scrolled to across redraws", () => {
  // 2026-12-19: the page showed the last 12 lines, fewer than its box holds, so nothing could be scrolled and the earlier lines could not be read.
  interface Log { tag: string; kids: Log[]; textContent: string; scrollTop: number; scrollHeight: number; clientHeight: number; scrolled?: () => void; appendChild(kid: Log): void; addEventListener(name: string, run: () => void): void }
  const el = (tag: string): Log => {
    const node: Log = { tag, kids: [], textContent: "", scrollTop: 0, scrollHeight: 720, clientHeight: 320, appendChild(kid) { node.kids.push(kid); }, addEventListener(name, run) { if (name === "scroll") node.scrolled = run; } };
    return node;
  };
  const boxSet: Record<string, unknown> = {}, frames: (() => void)[] = [];
  const lines = Array.from({ length: 40 }, (_, n) => `layer ${n}: Download complete`);
  const draw = (image: Record<string, unknown>) => {
    boxSet.image = image;
    const block = pageFunction("imageBlock", {
      el, t: (key: string) => key, fact: () => el("div"), imageWord: () => "pull", boxSet, document: { createTextNode: () => el("#text") }, String, Date,
      requestAnimationFrame: (run: () => void) => { frames.push(run); }, postJson: () => Promise.resolve({}), loadBoxImage: () => {}, failed: () => {}, render: () => {},
    })() as Log;
    const log = block.kids.find(node => node.tag === "pre");
    for (const run of frames.splice(0)) run(); // the log is on the page
    return log;
  };
  const first = draw({ running: true, progress: lines, state: {} })!;
  assert.equal(first.textContent.split("\n").length, 40, "every line the server kept, not the last twelve");
  assert.equal(first.scrollTop, 720, "at the newest line");

  first.scrollTop = 100; first.scrolled!(); // the person scrolls up to read
  const second = draw({ running: true, progress: [...lines, "layer 40: Pull complete"], state: {} })!;
  assert.equal(second.scrollTop, 100, "a read of the progress does not take them back to the end");

  second.scrollTop = 400; second.scrolled!(); // back at the end: 400 + 320 reaches 720
  assert.equal(draw({ running: true, progress: lines, state: {} })!.scrollTop, 720, "at the end it follows the newest again");

  second.scrollTop = 100; second.scrolled!();
  assert.equal(draw({ running: false, state: {} }), undefined, "no log once the update is over");
  assert.equal(draw({ running: true, progress: lines, state: {} })!.scrollTop, 720, "the next update's log starts at its newest line");
});

test("a request the agent wrote is the card: its title, its sentences, and the buttons that fit what is in the way", async () => {
  // INV-1923: "needs you" was one sentence per category and the same buttons whatever was in the way. The agent now writes
  // the card; what is in the way decides the buttons; and where it wrote nothing the note and the fixed sentence stand.
  const el = fakeEl, posted: [string, Record<string, unknown>][] = [], need: { refusing: string; previews: Record<string, unknown>; page: Record<string, string>; replying: string; open: string } = { refusing: "", previews: {}, page: {}, replying: "", open: "" };
  const t = (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : "");
  const rich = (text: string, cls: string) => el("div", cls, text), agentName = () => "Mia", panel = { taskId: "" };
  const postJson = (path: string, body: Record<string, unknown>) => { posted.push([path, body]); return Promise.resolve({}); };
  const press = async (node: Fake) => { node.press!(); await new Promise(resolve => setImmediate(resolve)); }; // and what follows the post has run
  const shared = { el, t, rich, need, agentName, panel, postJson, cardMore, toast: () => {}, failed: () => {}, render: () => {}, refreshSoon: () => {}, loadPanel: () => {}, renderPanel: () => {}, encodeURIComponent };
  const askBlock = pageFunction("askBlock", { ...shared, ASK_ORDER: ASK_SENTENCES }), askBrief = pageFunction("askBrief", { ...shared, askProse });
  const receiptSaid = pageFunction("receiptSaid", {});
  const receiptLine = pageFunction("receiptLine", { ...shared, receiptSaid, clip: (text: string) => text, agoText: () => "3m", receiptWho: () => "on this page", openPanel: () => {} });
  const fileRow = pageFunction("fileRow", { ...shared, PREVIEW_KIND: { png: "image" } });
  const embedInto = pageFunction("embedInto", { ...shared, fileRow, deliveredFiles, DELIVERED_WORK: "/home/box/work" });
  const laterButton = pageFunctions(["laterButton", "laterTimes", "putOffUntil", "laterClose"], { ...shared, nextLaterTimes: nextLogic.nextLaterTimes, store: { ui: { forms: {} } } }).laterButton!;
  const sayNeed = pageFunction("sayNeed", { ...shared, laterClose: () => {} });
  let newest: { id: string } | null = null, focused = 0; // what typing below answers (typedAnswers), and presses of the line that put the cursor there
  const replyOn = (row: { id: string }) => { need.replying = row.id; };
  const replyBelow = pageFunction("replyBelow", { ...shared, typedAnswers: () => newest, replyOn, stopReplying: () => { need.replying = ""; }, $: () => ({ focus: () => { focused++; } }) });
  const needActs = pageFunction("needActs", { ...shared, nextNeedOf: nextLogic.nextNeedOf, laterButton, sayNeed, replyOn, replyBelow, wireSplitMenu: wireSplit() });
  const askedNote = pageFunction("askedNote", {});
  const needInto = pageFunction("needInto", { ...shared, nextNeedOf: nextLogic.nextNeedOf, askedNote, askBlock, askBrief, receiptLine, embedInto, needActs });
  const needCard = pageFunction("needCard", { ...shared, needInto, openPanel: () => {} }) as (row: unknown) => Fake;
  const sent = (): [string, Record<string, unknown>] => JSON.parse(JSON.stringify(posted.pop())); // the page's own objects, as plain ones
  const buttons = (card: Fake) => card.kids.find(kid => kid.cls === "acts")!.kids;
  const words = (card: Fake) => buttons(card).map(kid => kid.text);
  const base = { assigneeId: "mia", conversation: "feishu-1", status: "blocked", updatedAt: "2026-11-19T10:00:00.000Z", reading: { phase: "needs" } };
  const note = "Please do: Sign in to the vendor portal and download the October invoice\nWhat happened: Reconciliation stopped at step 3.\nWhy you: The code goes to your phone.\nHow: Open https://vendor.example/login and drop the PDF in inbox/.\nMeanwhile: Reconciling September.\nStill yours to check: The invoice header.";

  // Something only the person can do elsewhere.
  const act = { ...base, id: "t1", title: "Reconcile October", ask: splitAsk(note).ask, deliverables: [{ id: "d1", name: "step-3.png" }, { id: "d2", name: "ledger.xlsx" }], reading: { phase: "needs", checks: { result: "failed" }, evidence: ["vendor portal: 403 after login"] } };
  assert.equal(nextLogic.nextNeedOf(act), "act");
  const acting = needCard(act);
  assert.equal(acting.kids[0]!.text, "Sign in to the vendor portal and download the October invoice", "the title is the action, in the agent's words");
  // INV-2422: the card above the box was two thirds of the conversation, its paragraph the agent's message again, and a
  // paragraph under four buttons explained them. Folded, it is the title and one row of buttons that say what follows; the
  // rest is one "Show more" away (next-dock-ui.ts), and nothing explains the buttons.
  assert.deepEqual(acting.kids.map(kid => kid.cls), ["card-head", "more", "acts"], "the title, what it folds, the buttons: nothing under them");
  assert.equal(acting.more!.kids[0]!.text, "Reconcile October", "and which work it is about is one press away, in what it folds");
  // Opened, the sentences as one paragraph without the names the agent wrote them under, what it did not verify set
  // apart, the files as one row of names.
  assert.equal(seen(acting).find(kid => kid.cls === "said")!.text, "Reconciliation stopped at step 3. The code goes to your phone. Open https://vendor.example/login and drop the PDF in inbox/. Meanwhile: Reconciling September.", "one running paragraph, what it keeps doing included");
  assert.deepEqual(seen(acting).find(kid => kid.cls === "yours")!.kids.map(kid => kid.text), ["ui.next.ask.unverified", "The invoice header."], "what it did not verify is not folded into it");
  assert.ok(!seen(acting).some(kid => kid.cls === "parts"), "no label over each sentence on the card");
  const strip = seen(acting).find(kid => kid.cls === "embeds")!.kids[0]!.kids;
  assert.deepEqual(strip.map(kid => [kid.text, kid.cls === "chip-file" ? kid.attrs["aria-expanded"] ?? "download" : "said"]), [["step-3.png", "false"], ["ledger.xlsx", "false"], ["ui.next.need.check.failed", "said"]], "every file opens where it stands, a sheet as well, with its download inside (INV-2740), and the check's conclusion closes the row");
  assert.deepEqual(buttons(acting).map(kid => [kid.text, kid.title]), [["ui.next.need.done", "ui.next.need.title.done(Mia)"],
    ["ui.next.need.reply", "ui.next.need.title.reply"], ["ui.next.act.snooze", "ui.next.need.title.later"]], "Done, Reply, Remind me later: each says in its title what follows; no Skip, which posted a canned message and started a turn (INV-2491)");
  await press(buttons(acting)[1]!);
  assert.equal(need.replying, "t1", "Reply makes this card the one the box below answers"); need.replying = "";
  // The work's panel is where the breakdown is: the same sentences under their names, by the same code.
  const inPanel = el("div"); needInto(inPanel, act, true);
  assert.deepEqual(inPanel.kids.find(kid => kid.cls === "parts")!.kids.map(kid => kid.dataset.part), [...ASK_SENTENCES], "what happened, why you, how, meanwhile, and what stays yours to check");
  // A press is written on the work it answers: one write, which the host tells the agent (person-word.ts). It need not say what it is about.
  await press(buttons(acting)[0]!);
  assert.deepEqual(sent(), ["/api/tasks/update", { id: "t1", note: "ui.next.need.say.done" }]);
  for (const nudges of [0, 1]) {
    const withNudge = { ...act, aging: { nudges, lastNudgedAt: "2026-11-18T10:00:00.000Z", reason: "idle" } };
    await press(buttons(needCard(withNudge))[0]!);
    assert.deepEqual(sent(), ["/api/tasks/update", { id: "t1", note: "ui.next.need.say.done" }], "answering a request never closes the work, even if it has a nudge");
  }
  // Answered, and until the agent moves: one line in place of the request and its buttons, which opens the work.
  const settled = el("div"); needInto(settled, { ...act, receipt: { what: "answered", title: act.ask!.title, by: "web", at: "2026-11-19T10:05:00.000Z", text: "I've done it." } }, true);
  // Chris read "✓ Answered: <the question>…": the question led and his words were cut off at the width.
  assert.deepEqual([settled.kids.length, settled.kids[0]!.cls, settled.kids[0]!.kids.map(kid => kid.text).join(" ")], [1, "receipt", "✓ ui.next.receipt.answeredSaid(I've done it.) on this page · 3m"], "the line is what was answered, in the person's words");
  assert.equal(settled.kids[0]!.kids[1]!.cls, "what-said", "and it wraps rather than being cut to one line");
  const closed = el("div"); needInto(closed, { ...act, receipt: { what: "lapsed", title: act.ask!.title, by: "host", at: "2026-11-19T10:05:00.000Z" } }, true);
  assert.equal(closed.kids[0]!.kids[1]!.text, `ui.next.receipt.lapsed(${act.ask!.title})`, "with nobody's words, what it was about");

  // A go-ahead: the two outcomes in the agent's words, and a refusal that may say why.
  const release = { ...base, id: "t2", title: "Renewal notices", ask: splitAsk("Please approve: Send the renewal notice to 214 customers\nWhy you: It goes out under your name.").ask, choice: { options: ["Send it", "Don't send"] } };
  assert.equal(nextLogic.nextNeedOf(release), "release");
  const relBtns = buttons(needCard(release));
  assert.deepEqual([[relBtns[0]!.text, relBtns[0]!.title], [relBtns[1]!.kids[0]!.text, relBtns[1]!.kids[0]!.title]], [["Send it", "ui.next.need.title.yes(Mia)"], ["Don't send", "ui.next.need.title.no(Mia)"]], "the buttons say what will happen, with snooze folded into the secondary split button");
  assert.deepEqual([relBtns[1]!.cls, relBtns[2]!.text], ["split-act", "ui.next.need.reply"]);
  const listed = el("div"); needInto(listed, release, true);
  assert.ok(!listed.kids.find(kid => kid.cls === "acts")!.kids.some(kid => kid.text === "ui.next.need.reply"), "Reply is the conversation's card's: the panel has no box under it");
  await press(relBtns[1]!.kids[0]!);
  assert.equal(need.refusing, "t2");
  const refusing = needCard(release), why = refusing.kids.find(kid => kid.placeholder === "ui.next.need.whyNot")!;
  await press(buttons(refusing)[0]!);
  assert.deepEqual(sent(), ["/api/tasks/update", { id: "t2", note: "Don't send" }], "refused without a reason");
  need.refusing = "t2"; why.value = "the price list is not final";
  await press(buttons(refusing)[0]!);
  assert.equal(sent()[1].note, "Don't sendui.next.need.say.reason(the price list is not final)", "the reason goes with the refusal");
  const plain = { ...release, choice: undefined }, plainBtns = buttons(needCard(plain));
  assert.deepEqual([plainBtns[0]!.text, plainBtns[1]!.kids[0]!.text, plainBtns[2]!.text], ["ui.next.act.approve", "ui.next.act.deny", "ui.next.need.reply"], "no outcomes named: the plain pair with snooze folded in split menu");
  await press(buttons(needCard(plain))[0]!);
  assert.equal(sent()[1].note, "ui.next.act.approve");

  // Words only the person can give (INV-2384): asked something in a chat, you reply. The card says so where "Done" would be;
  // Remind me later stays; the button puts the cursor in the box, and on an older request marks the box as replying to it.
  const tell = { ...base, id: "t4", title: "New agent", ask: splitAsk("请告诉我：新 agent 叫什么名字\n为什么是你：名字由你定。").ask, wait: { at: "2026-11-19T10:00:00.000Z" } };
  assert.equal(nextLogic.nextNeedOf(tell), "tell");
  const telling = needCard(tell), below = buttons(telling)[0]!;
  assert.deepEqual(words(telling), ["ui.next.need.replyBelow", "ui.next.act.snooze"], "no \"Done\" and no Reply: Reply below leads its one row of buttons, the box below is the answer");
  assert.deepEqual([below.cls, below.title], ["act-primary", "ui.next.need.title.replyBelow"], "said as the card's first button, with what follows as its title");
  newest = tell; need.replying = "t2";
  await press(below);
  assert.deepEqual([focused, need.replying], [1, ""], "the newest request for words: the cursor goes to the box, which is the conversation");
  newest = { id: "t5" };
  await press(below);
  assert.equal(need.replying, "t4", "an older one: the box replies to this card, so it is the one answered"); need.replying = "";
  const tellPanel = el("div"); needInto(tellPanel, tell, true);
  assert.ok(!tellPanel.kids.find(kid => kid.cls === "acts")!.kids.some(kid => kid.text === "ui.next.need.replyBelow"), "the panel has no box under it to reply in");

  // Nothing written by the agent: its note, or the fixed sentence, and the answers it offered, as before.
  const silent = { ...base, id: "t3", title: "Pick a region", choice: { note: "Which region should the bucket live in?", options: ["eu-west-1", "us-east-1"] } };
  assert.equal(nextLogic.nextNeedOf(silent), "answer");
  const fallback = needCard(silent);
  assert.equal(fallback.kids[0]!.text, "ui.next.need.head(Mia)");
  assert.ok(seen(fallback).some(kid => kid.text === "Which region should the bucket live in?"), "the note as it was written");
  assert.ok(seen(needCard({ ...silent, choice: { options: ["eu-west-1"] } }) as Fake).some(kid => kid.text === "ui.wr.reason.needs"), "and with no note, the fixed sentence");
  assert.deepEqual(buttons(fallback).map(kid => kid.text), ["eu-west-1", "us-east-1", "ui.next.need.reply", "ui.next.act.snooze"]);
  await press(buttons(fallback)[1]!);
  assert.equal(sent()[1].note, "us-east-1", "an answer is said as it reads");

  // The request and its answers are what the board kept with it (INV-3422): a line written after the ask takes nothing away,
  // and a request put to somebody else is read here without the buttons that would answer or put it off for them.
  const afterFlag = needCard({ ...silent, history: [{ by: "supervisor-1", note: "flagged for a person: nobody has looked" }] });
  assert.ok(seen(afterFlag as Fake).some(kid => kid.text === "Which region should the bucket live in?"), "still what was asked");
  assert.deepEqual(buttons(afterFlag).map(kid => kid.text).slice(0, 2), ["eu-west-1", "us-east-1"], "and still its answers");
  const theirs = el("div"); needInto(theirs, { ...silent, mayAnswer: false }, true);
  assert.equal(theirs.kids.some(kid => kid.cls === "acts"), false, "somebody else's request: nothing to press");
  assert.ok(seen(theirs).some(kid => kid.text === "ui.next.need.notYours"), "and a line saying whose it is to answer");
  // Asked of somebody who is no member any more (INV-3434): nobody answers it, and the Admin who can take it off the list gets the one button that does.
  const nobodys = el("div"); needInto(nobodys, { ...silent, id: "t9", mayAnswer: false, mayClose: true }, true);
  assert.ok(seen(nobodys).some(kid => kid.text === "ui.next.need.nobodys"));
  assert.deepEqual(buttons(nobodys).map(kid => kid.text), ["ui.next.need.closeNobodys"]);
  await press(buttons(nobodys)[0]!);
  assert.deepEqual(sent(), ["/api/tasks/update", { id: "t9", status: "dropped" }]);

  // What decides the family, and what is not a request at all.
  assert.equal(nextLogic.nextNeedOf({ status: "review", reading: { phase: "review" }, ask: { kind: "approve" } }), "delivery", "a result to look at keeps confirm and send back, whatever its title was named");
  assert.equal(nextLogic.nextNeedOf({ status: "blocked", reading: { phase: "needs" } }), undefined, "work parked by a failure has nothing to press");
  assert.equal(nextLogic.nextNeedOf({ status: "doing", reading: { phase: "working" }, ask: { kind: "act" } }), undefined);

  // "Later" is a few ready times, and the one pressed is when the work is asked about again.
  const later = buttons(needCard(silent)).at(-1)!;
  await press(later);
  const times = later.swapped!.kids;
  assert.equal(times[0]!.text, "ui.next.later.lead", "the choice says the card comes back then");
  assert.ok(times.length >= 3 && times.every(kid => kid.text.startsWith("ui.next.later.")));
  await press(times.at(-1)!);
  const [path, body] = sent();
  assert.deepEqual([path, body.id, new Date(String(body.snoozeUntil)).getDay(), new Date(String(body.snoozeUntil)).getHours()], ["/api/tasks/update", "t3", 1, 9], "next Monday, nine in the morning");
  assert.deepEqual(Object.keys(body).sort(), ["id", "snoozeUntil"], "and nothing said: the quiet way to set it aside, no message and no turn (INV-2398, INV-2491)");
  const friday = nextLogic.nextLaterTimes(new Date(2026, 10, 20, 10, 0)), sundayNight = nextLogic.nextLaterTimes(new Date(2026, 10, 22, 21, 0));
  assert.deepEqual(friday.map(time => [time.key, new Date(time.at).getDate(), new Date(time.at).getHours()]), [["tonight", 20, 18], ["tomorrow", 21, 9], ["monday", 23, 9]]);
  assert.deepEqual(sundayNight.map(time => [time.key, new Date(time.at).getDate()]), [["tomorrow", 23], ["monday", 30]], "no evening left, and tomorrow is not offered twice");

  // Several things waiting from one agent are one entry at the end of its conversation, turned through one at a time: not a card each.
  // It is read and reached by key after the thread and before the box you type in, where what an agent asks stands in any chat (INV-2383).
  const markup = NEXT_PAGE("en"), at = (id: string) => markup.indexOf(`id="${id}"`);
  assert.ok(at("view") < at("dock") && at("dock") < at("composer"), "thread → waiting entry → composer");
  const result = { id: "t0", assigneeId: "mia", conversation: "feishu-1", status: "review", updatedAt: "2026-11-19T09:00:00.000Z", reading: { phase: "review" }, title: "Export" };
  const elsewhere = { ...act, id: "t8", conversation: "main" }, answered = { ...release, id: "t9", receipt: { what: "answered", title: "Renewal", by: "web", at: "2026-11-19T10:30:00.000Z", text: "Send it" } };
  const page = { rows: [release, act, result, elsewhere, answered, { ...silent, snoozeUntil: "2999-01-01T00:00:00.000Z" }] as Record<string, unknown>[], mine: [] as Record<string, unknown>[], agents: { mia: { id: "mia", name: "Mia" } }, view: "chat" };
  const talk = { agentId: "mia", conversation: "feishu-1", find: "" }, held = [el("div", "card-need", "consent")];
  const putOff = pageFunction("putOff", {}), world = { ...shared, next: page, chat: talk, nextNeedOf: nextLogic.nextNeedOf, putOff, pendingCards: () => held };
  // What "Needs you" lists for an agent here is on the pill too (INV-2871): whose an item is, and which entry stands for it.
  const cards = { approvals: [] as Record<string, unknown>[], handovers: [] as Record<string, unknown>[], credentials: {} as Record<string, Record<string, unknown>> }, itemRow = pageFunction("itemRow", { ...world, isTask: pageFunction("isTask", {}) });
  const itemAgent = pageFunction("itemAgent", { ...world, itemRow }), itemConversation = pageFunction("itemConversation", { ...world, itemRow }), itemEntryId = pageFunction("itemEntryId", {});
  const entryFor = pageFunction("entryFor", { itemEntryId }), approvalCard = (row: { id: string }) => Object.assign(el("div", "card-need", `consent ${row.id}`), { dataset: { held: row.id } });
  const handoverCard = (row: { id: string }) => el("div", "card-need", `handover ${row.id}`), credentialsCard = (need: { title: string }) => el("div", "card-stuck", `credentials ${need.title}`);
  const saying = pageFunction("saying", { cardMore: pageFunction("cardMore", { el }), el, ignoredLine: (ignored: { code: string }) => `says ${ignored.code}` });
  const itemCard = pageFunction("itemCard", { cards, itemEntryId, approvalCard, handoverCard, credentialsCard, saying });
  const listedEntries = pageFunction("listedEntries", { ...world, itemAgent, itemConversation, itemEntryId, entryFor, itemCard });
  const waitsOnPerson = pageFunction("waitsOnPerson", world), waitsHere = pageFunction("waitsHere", { ...world, waitsOnPerson }), dockEntries = pageFunction("dockEntries", { ...world, waitsHere, listedEntries }), dockShown = pageFunction("dockShown", { ...world, dockEntries });
  const entryCard = pageFunction("entryCard", { ...world, needCard, resultCard: (row: { id: string }) => el("div", "card-plain", row.id), inboxRow: (item: { ref: string }) => el("div", "row", item.ref) });
  const needDock = pageFunction("needDock", { ...world, dockShown, entryCard, $: () => ({ querySelector: () => null }) }) as (agent: unknown) => Fake | null;
  const first = needDock(page.agents.mia)!;
  assert.deepEqual([first.dataset.dock, first.kids[0]!.kids[0]!.text], ["t0", "ui.next.need.page(1|4)"], "longest-waiting first, and it says how many: the result, two requests and a consent it holds; not the one put off, the one answered, or another conversation's");
  assert.equal(first.kids.length, 2, "one card on show");
  assert.deepEqual(first.kids[0]!.kids.map(kid => kid.text).filter(text => /\d/.test(text)), ["ui.next.need.page(1|4)"], "the way to the next one is a button, not a bare arrow, and the count is said once (INV-2398)");
  assert.equal(first.kids[0]!.kids[2]!.text, "ui.next.need.next ›");
  await press(first.kids[0]!.kids[2]!);
  assert.equal(needDock(page.agents.mia)!.dataset.dock, "t2", "the next one, in the same place");
  page.rows = page.rows.filter(row => row.id !== "t0"); // the result was settled meanwhile
  assert.deepEqual([needDock(page.agents.mia)!.dataset.dock, needDock(page.agents.mia)!.kids[0]!.kids[0]!.text], ["t2", "ui.next.need.page(1|3)"], "the entry is redrawn in place: still on what the person was reading");
  page.rows = [act]; held.length = 0;
  // INV-2422: folded by default; one control at its top right opens what the card holds beyond its title and buttons, and Esc
  // or the same control folds it again.
  const single = needDock(page.agents.mia)!, toggle = single.kids[0]!;
  assert.deepEqual(single.kids.map(kid => kid.cls), ["more-toggle", "card-need"], "one thing waiting needs no paging");
  assert.deepEqual([single.dataset.open, toggle.text, toggle.attrs["aria-expanded"]], [undefined, "ui.next.need.more", "false"]);
  await press(toggle);
  const unfolded = needDock(page.agents.mia)!;
  assert.deepEqual([need.open, unfolded.dataset.open, unfolded.kids[0]!.text, unfolded.kids[0]!.attrs["aria-expanded"]], ["t1", "1", "ui.next.need.less", "true"]);
  const foldDock = pageFunction("foldDock", { need, render: () => {}, $: () => ({ contains: () => true, querySelector: () => null }), document: { body: {} } }) as (event: unknown) => void;
  foldDock({ key: "Escape", target: {}, preventDefault: () => {} });
  assert.deepEqual([need.open, needDock(page.agents.mia)!.dataset.open], ["", undefined], "Esc folds it again");
  // INV-2398: at the end of the thread the browser's scroll anchoring is off, so a window resized there stays at the end;
  // read further up, it is on, so what is being read holds still.
  const pane = { scrollHeight: 2000, scrollTop: 1100, clientHeight: 900, style: { overflowAnchor: "" }, scrolled: () => {}, addEventListener(_name: string, run: () => void) { pane.scrolled = run; } };
  pageFunction("dockStart", { $: () => pane, window: {}, next: page, document: { addEventListener: () => {} }, foldDock })();
  assert.equal(pane.style.overflowAnchor, "none");
  pane.scrollTop = 300; pane.scrolled();
  assert.equal(pane.style.overflowAnchor, "");
  // What typing below answers (INV-2384): the newest request for words still waiting here, as the host picks it; never a request to act.
  const typedAnswers = pageFunction("typedAnswers", { ...world, waitsHere }) as () => { id: string } | null;
  const asking = (id: string, at: string) => ({ ...tell, id, wait: { at } });
  page.rows = [act, asking("t5", "2026-11-19T10:10:00.000Z"), asking("t6", "2026-11-19T10:20:00.000Z"), { ...asking("t7", "2026-11-19T10:30:00.000Z"), snoozeUntil: "2999-01-01T00:00:00.000Z" }];
  assert.equal(typedAnswers()?.id, "t6", "the newest on show, not the one put off");
  page.rows = [act, result];
  assert.equal(typedAnswers()?.id, "t1", "a request to do something is answered by typing too; a result to accept never is");
  page.rows = [result];
  assert.equal(typedAnswers(), null, "only a result waits: typing answers nothing");
  page.rows = [act];
  // What is typed below is the conversation; Reply pressed on a card makes it the one answered (INV-2379).
  const replyTarget = pageFunction("replyTarget", { ...world, dockShown });
  const sendReply = pageFunction("sendReply", { ...world, replyTarget, sayNeed });
  assert.deepEqual([replyTarget(), sendReply("unrelated")], [null, null], "a card on show: an ordinary message");
  need.replying = "t1";
  assert.equal((replyTarget() as { id: string }).id, "t1");
  await sendReply("The PDF is in inbox/.");
  assert.deepEqual(sent(), ["/api/tasks/update", { id: "t1", note: "The PDF is in inbox/." }]);
  need.replying = ""; page.rows = [];
  assert.deepEqual([needDock(page.agents.mia), sendReply("hello")], [null, null], "nothing waiting: nothing at the end of the conversation, and a message is a message");
  // What "Needs you" lists for this agent here is on the pill too, once (INV-2871). The sidebar counted a consent, a question and a routine
  // that is not running; the pill counted the work that waits and the cards held for a secret, so it said 1 under a sidebar that said 2, and
  // nothing at all when only a consent waited. An item is one entry: its work's, the card that holds it, or its own.
  Object.assign(talk, { conversation: "main" });
  const here = { ...act, conversation: "main" }, consentItem = { kind: "approval", ref: "ap1", title: "Allow it", agentId: "mia" }, stallItem = { kind: "exception", ref: "x1", title: "Routine Watch is not running", agentId: "mia" };
  const entriesFor = (...items: Record<string, unknown>[]) => { page.mine = items; return (dockEntries(page.agents.mia) as { id: string }[]).map(entry => entry.id); };
  cards.approvals = [{ id: "ap1", agentId: "mia" }]; page.rows = [here];
  assert.deepEqual(entriesFor(consentItem, stallItem), ["t1", "ap1", "need:exception:x1"], "the work that waits, then what else the sidebar counts for it: the pill says what the sidebar says");
  assert.deepEqual(entriesFor({ kind: "review", ref: "t1", agentId: "mia" }, { kind: "question", ref: "main", agentId: "mia", tasks: ["t1"], answer: { agentId: "mia", conversation: "main", questionId: "q1" }, at: { agentId: "mia", conversation: "main", question: "q1" } }), ["t1"],
    "an item about the work that waits here, or a question that work waits on (INV-2750), is that work's entry: one wait, one entry");
  held.push(Object.assign(el("div", "card-ask", "ask"), { dataset: { held: "ask-1", ids: "s1,s2" } }));
  assert.deepEqual(entriesFor({ kind: "secret", ref: "s2", agentId: "mia" }), ["t1", "ask-1"], "a secret is the card that asks for it");
  held.length = 0;
  assert.deepEqual(entriesFor({ kind: "exception", ref: "x9", agentId: "rex" }, { kind: "question", ref: "goal-3", agentId: "mia", answer: { agentId: "mia", conversation: "goal-3" } }), ["t1"], "another agent's item, and one put in another conversation, are not this pill's");
  page.rows = [];
  assert.deepEqual(entriesFor(consentItem), ["ap1"], "all that waits is a consent: there is a pill, and it is answered on the consent's own card");
  assert.deepEqual(entriesFor({ ...consentItem, ref: "ap2" }), ["need:approval:ap2"], "a consent the gate's list has not shown yet is the inbox's row for it");
  // A desktop handed over and the credentials a started task lacks are listed too, so the pill says what the sidebar says (INV-2880): the card
  // the page holds for each is the entry; after a reload the credentials' event is gone, and the item is still there, answered on its row.
  const atMain = { agentId: "mia", conversation: "main" }, handoverItem = { kind: "handover", ref: "h1", title: "Take over", agentId: "mia", at: atMain, ignored: { code: "handover-waits" } };
  const credentialsItem = { kind: "credentials", ref: "t4", title: "Give Mia the credentials", agentId: "mia", at: atMain, ignored: { code: "credentials-wait" } };
  const shapes = () => (dockEntries(page.agents.mia) as { id: string; node?: unknown }[]).map(entry => `${entry.id}:${entry.node ? "card" : "row"}`);
  cards.handovers = [{ id: "h1", agentId: "mia" }]; cards.credentials = { "task:t4": { agentId: "mia", title: "t4 Export" } };
  assert.deepEqual(entriesFor(handoverItem, credentialsItem), ["h1", "need:credentials:t4"], "each is one entry of the pill");
  page.mine = [handoverItem, credentialsItem];
  assert.deepEqual(shapes(), ["h1:card", "need:credentials:t4:card"], "on the cards the page holds");
  assert.deepEqual((dockEntries(page.agents.mia) as { node: Fake & { more: Fake } }[]).map(entry => entry.node.more.kids.map(kid => kid.text)), [["says handover-waits"], ["says credentials-wait"]], "each says what silence does, as the inbox's row does");
  cards.handovers = []; cards.credentials = {};
  assert.deepEqual(shapes(), ["need:handover:h1:row", "need:credentials:t4:row"], "none held (a reload, a desk that did not answer): still counted, and answered on the inbox's row");
  assert.deepEqual(entriesFor(handoverItem, { ...credentialsItem, agentId: "rex", at: { agentId: "rex", conversation: "main" } }), ["need:handover:h1"], "another agent's credentials are not this pill's");
  page.mine = [stallItem];
  const lone = needDock(page.agents.mia)!;
  assert.deepEqual([lone.dataset.dock, lone.kids.at(-1)!.cls, lone.kids.at(-1)!.text], ["need:exception:x1", "row", "x1"], "an item with no card of its own is answered on the row the inbox draws for it");
  page.mine = []; cards.approvals = []; Object.assign(talk, { conversation: "feishu-1" });
  // What was settled is set among what was said, by time; a day later it is history. What the person wrote is their bubble,
  // quoting the work, until the record holds it as theirs; then the record's is the one shown.
  const fresh = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  page.rows = [{ ...answered, id: "t9", receipt: { ...answered.receipt, at: fresh(30) } }, { ...answered, id: "t10", receipt: { ...answered.receipt, what: "accepted", text: undefined, at: fresh(5) } }, { ...answered, id: "t11", receipt: { ...answered.receipt, at: fresh(60 * 30) } }, { ...answered, id: "t12", receipt: { ...answered.receipt, at: fresh(20) } }];
  Object.assign(talk, { entries: [{ kind: "text", role: "user", text: "Send it", answers: { task: "t12", title: "Renewal", what: "answered" } }] });
  const receiptBubble = (row: { id: string; receipt: { text: string } }) => Object.assign(el("div", "msg-me", row.receipt.text), { dataset: { receipt: row.id } });
  const receiptHeard = pageFunction("receiptHeard", world);
  const among = (pageFunction("receiptsAmong", { ...world, receiptLine, receiptSaid, receiptBubble, receiptHeard, RECEIPT_KEEP: 86_400_000 }) as () => { before(entry: unknown): Fake[]; rest(): Fake[] })();
  const before = among.before({ at: fresh(10) }), rest = among.rest();
  assert.deepEqual([[...before].map(node => [node.cls, node.dataset.receipt]), [...rest].map(node => [node.cls, node.kids[0]?.text])], [[["msg-me", "t9"]], [["receipt", "✓"]]], "the answer is the person's message, the acceptance a line; the one the record holds is not drawn twice");
  // Typed in the conversation (INV-2384): the message is the person's bubble already, and the request it settled is a line under it,
  // though the request was settled the moment the message arrived, before the record wrote the message down.
  page.rows = [{ ...answered, id: "t13", receipt: { ...answered.receipt, text: "叫它 Lumen", heard: true, at: fresh(9) } }];
  Object.assign(talk, { entries: [{ kind: "text", role: "user", text: "叫它 Lumen", at: fresh(8) }, { kind: "text", role: "assistant", text: "好", at: fresh(7) }] });
  const typedAmong = (pageFunction("receiptsAmong", { ...world, receiptLine, receiptSaid, receiptBubble, receiptHeard, RECEIPT_KEEP: 86_400_000 }) as () => { before(entry: unknown): Fake[]; rest(): Fake[] })();
  const drawn = (talk as unknown as { entries: { text: string }[] }).entries.flatMap(entry => [...typedAmong.before(entry).map(node => node.cls), entry.text]).concat(typedAmong.rest().map(node => node.cls));
  assert.deepEqual(drawn, ["叫它 Lumen", "receipt", "好"], "one bubble, then the line saying what it answered: not a second bubble, not a line above it");

  // The page names a sentence by the word the agent is asked to write it under, or the plain word a chat shows instead (INV-2422).
  const { MESSAGES } = await import("../i18n/messages.ts");
  for (const key of ASK_SENTENCES) for (const locale of ["zh", "en"] as const) assert.equal(MESSAGES[locale][`ui.next.ask.${key}`], askShown(key, locale), key);
});

test("only archive an approval reply after every card in its turn has a receipt", () => {
  const tool = (id: string) => ({ turnId: "t1", name: "CreateAgent", gate: { approvalId: id } });
  const history = (ids: string[]) => pageFunction("consentHistory", { el: fakeEl, t: (key: string) => key })([
    { kind: "tools", tools: [tool("a"), tool("b")] },
    ...ids.map(id => ({ kind: "consent", id, decision: id === "a" ? "once" : "refused" })),
  ]) as { reply(entry: unknown, node: Fake): Fake; step(tool: unknown): { approval: string } };
  const entry = { role: "assistant", turnId: "t1", text: "Original\n\nLumenBox · CreateAgent (awaiting approval). Waiting for your response." };
  const bubble = fakeEl("div", "msg", entry.text);
  const partial = history(["a"]), settled = history(["a", "b"]);
  assert.equal(partial.reply(entry, bubble), bubble);
  assert.equal(partial.step(tool("b")).approval, "ui.next.consent.requested");
  assert.equal(settled.step(tool("a")).approval, "ui.next.consent.granted");
  assert.equal(settled.step(tool("b")).approval, "ui.next.consent.notGranted");
  assert.equal(settled.reply(entry, bubble).kids[1], bubble);
  assert.equal(settled.reply({ ...entry, turnId: "other" }, bubble), bubble);
  assert.equal(settled.reply({ ...entry, text: "Could not create agent" }, bubble), bubble);
});

// INV-2385: a consent card answered left a toast, and nothing in the conversation said what was allowed, for how long, by whom.
test("an answered consent is one line saying what, for how long, who and when; pressed, the exact text it covered", async () => {
  const t = (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : "");
  const { MESSAGES } = await import("../i18n/messages.ts");
  const consentMeta = pageFunction("consentMeta", { t, MSG: MESSAGES.en, agoText: () => "10:42" });
  const consentWords = pageFunction("consentWords", { clip: (text: string, n: number) => text.slice(0, n) }) as (item: unknown) => string;
  const consentLine = pageFunction("consentLine", { postJson: () => assert.fail("history must not dispatch"), el: fakeEl, t, clip: (text: string) => text, consentMeta, consentWords }) as (entry: unknown) => Fake;
  const history = pageFunction("consentHistory", { t, el: fakeEl, consentLine })(Array.from({ length: 28 }, (_, i) => ({
    kind: "consent", id: String(i), decision: "expired", detail: "step " + i, by: { door: "host" },
  }))) as { finish(target: Fake, conversation: string): void };
  const latest = fakeEl("div", "msg", "Report ready");
  const past = Object.assign(fakeEl("div"), {
    firstChild: latest,
    insertBefore(node: Fake, anchor: Fake) { assert.equal(anchor, latest); past.kids.unshift(node); },
  });
  past.appendChild(latest);
  history.finish(past, "topic");
  assert.equal(past.kids[1], latest);
  assert.equal(past.kids[0]!.kids.length, 29);
  assert.equal(past.kids[0]!.kids[0]!.text, "ui.next.chat.pastConsents(28)");
  const recent = pageFunction("consentHistory", { t, el: fakeEl, consentLine })(Array.from({ length: 5 }, (_, i) => ({
    kind: "consent", id: String(i), decision: i === 4 ? "withdrawn" : "expired", at: i === 0 ? "2026-03-11T12:00:00Z" : "2026-03-12T12:00:00Z", detail: "step " + i,
  }))) as { finish(target: Fake, conversation: string): void };
  recent.finish(past, "topic");
  const [, earlier, group, withdrawn] = past.kids[0]!.kids;
  assert.equal(earlier!.dataset.consent, "0");
  assert.match(group!.kids[0]!.text, /closed.expired\(3\)/);
  assert.deepEqual(group!.kids.slice(1).map(row => row.dataset.consent), ["1", "2", "3"]);
  assert.equal(withdrawn!.dataset.consent, "4");
  const said = { en: "Run a command: rm build/a.txt", zh: "运行命令：rm build/a.txt" };
  const line = (decision: string, by: Record<string, unknown>, reason?: string) => consentLine({ kind: "consent", id: "a1", at: "2026-11-29T10:42:00.000Z", decision, detail: "Ada: bash — rm build/a.txt", phrase: said, by, ...(reason ? { reason } : {}) });
  const words = (box: Fake) => [box.kids[0]!.kids.map(kid => kid.text), ...box.kids.slice(1).map(kid => kid.text)];
  assert.deepEqual(words(line("always", { door: "web", name: "Chris", you: true })), [["✓", "ui.next.consent.allowed(Run a command: rm build/a.txt)", "ui.next.consent.scope.always · ui.next.consent.you · 10:42"]], "allowed, for good, by you");
  assert.deepEqual(words(line("once", { door: "feishu", name: "Dee" })), [["✓", "ui.next.consent.allowed(Run a command: rm build/a.txt)", "ui.next.consent.scope.once · Dee · ui.next.receipt.door.feishu · 10:42"]], "answered in a chat says which");
  assert.deepEqual(words(line("refused", { door: "phone", name: "Dee" }, "Not before the numbers are checked")),
    [["↩", "ui.next.consent.refused(Run a command: rm build/a.txt)", "Dee · ui.next.consent.door.phone · 10:42"], "ui.next.consent.reason(Not before the numbers are checked)"], "a refusal has no scope, and says why when the person did");
  assert.deepEqual(words(line("expired", { door: "host" })), [["↩", "ui.next.consent.expired(Run a command: rm build/a.txt)", "ui.next.receipt.host · 10:42"]], "nobody answered: LumenBox ended it");
  const box = line("session", { door: "web", name: "Chris" });
  assert.equal(box.kids[0]!.kids.length, 3); box.kids[0]!.press!();
  assert.deepEqual([box.kids.at(-1)!.cls, box.kids.at(-1)!.text], ["card-code", "Ada: bash — rm build/a.txt"], "the exact text, on demand");
  // INV-2394: a folder the agent asked for leaves what came of it, in the reader's words (prototype B3, B4); a copy and a command say theirs.
  const zh = (key: string, values?: Record<string, unknown>) => String(MESSAGES.zh[key] ?? key).replace(/\{(\w+)\}/g, (_all, name: string) => String(values?.[name] ?? ""));
  const zhLine = pageFunction("consentLine", { el: fakeEl, t: zh, clip: (text: string) => text, consentMeta: pageFunction("consentMeta", { t: zh, MSG: MESSAGES.zh, agoText: () => "10:42" }), consentWords }) as (entry: unknown) => Fake;
  const folderLine = (decision: string, note?: string) => words(zhLine({ kind: "consent", id: "f1", at: "2026-11-30T10:42:00.000Z", decision, detail: "Ada: connect a folder on this computer", phrase: { en: "Connect a folder on this computer", zh: "连接本机上的一个文件夹" }, by: { door: "web", name: "Chris", you: true }, local: { kind: "folder" }, ...(note ? { note } : {}) }));
  assert.deepEqual(folderLine("once", "合同"), [["✓", "已连接「合同」（只读）", "你 · 10:42"]], "connected: the folder by name, no scope");
  assert.deepEqual(folderLine("refused"), [["↩", "没有连接文件夹", "你 · 10:42"]], "not now: in plain words, not a refused action");
  const { consentPhrases: phrases } = await import("../host/activity-phrase.ts");
  assert.equal(phrases("local_run", { command: "npm test" }).zh, "在本机上运行命令：npm test");
  assert.equal(phrases("local_copy", { direction: "out", local: "/Users/c/合同/核对结果.md", sandbox: "/home/box/work/x" }).zh, "把文件复制到本机：核对结果.md");
  assert.equal(phrases("local_copy", { direction: "out", local: "/Users/c/项目A/src/config.ts", sandbox: "/home/box/work/x", replace: true }).zh, "覆盖本机上的文件：config.ts");
  // INV-2398: the card and its line say the action in one sentence of the reader's language; the raw call only on demand, and a
  // call with no sentence of its own (or recorded before there was one) is never a whole JSON blob.
  const { consentPhrases } = await import("../host/activity-phrase.ts");
  assert.deepEqual(consentPhrases("CreateAgent", { name: "OpsOne", role: "Runs the ops checklist" }), { en: "Create the agent OpsOne", zh: "新建智能体 OpsOne" });
  const unknown = consentPhrases("linear__create_issue", { title: "x".repeat(400) });
  assert.ok(unknown.en.startsWith("create_issue on linear {") && unknown.en.length < 120 && unknown.zh.startsWith("linear 的 create_issue"), unknown.en);
  assert.equal(consentWords({ description: `Ada: Legacy — {"a":"${"y".repeat(400)}"}` }).length, 120, "an old record without a sentence is cut short");
  const card = pageFunction("approvalCard", { el: fakeEl, t, consentWords, cardMore, kept, wireSplitMenu: wireSplit(), cardBox: (_tone: string, head: string) => fakeEl("div", "card-need", head), postJson: () => Promise.resolve() })(
    { id: "a2", agentId: "ada", description: 'Ada: CreateAgent — {"name":"OpsOne"}', action: "create a new agent with its own tools", phrase: consentPhrases("CreateAgent", { name: "OpsOne" }) }, { name: "Ada" }) as Fake;
  const exact = card.more!.kids[0]!;
  assert.deepEqual([card.kids[0]!.text, card.kids[0]!.dataset.keep, exact.cls, exact.kids.map(kid => kid.text)], ["Create the agent OpsOne", "1", "exact", ["ui.next.consent.exact", 'Ada: CreateAgent — {"name":"OpsOne"}']], "one sentence, on the folded card (INV-2422); the exact text behind it");
  assert.deepEqual(card.kids.map(kid => kid.cls), ["", "more", "acts"], "folded, the action and its buttons; the rest one \"Show more\" away");
  for (const key of ["exact", "allowed", "refused", "expired", "withdrawn", "scope.once", "scope.session", "scope.always", "you", "someone", "door.phone", "door.app", "reason"]) for (const locale of ["zh", "en"] as const) assert.ok(MESSAGES[locale][`ui.next.consent.${key}`], `${locale} ${key}`);

  // The cards are one read of the page's store (INV-2853): a read that began before another page's save can finish with its
  // old answer, and the read asked meanwhile catches up; never two at a time; nothing polls for them.
  const cardsPage = cardsWorld();
  const { calls, reads, left, cards, settleRead } = cardsPage;
  const firstApproval = { id: "a1", agentId: "ada" }, nextApproval = { id: "a2", agentId: "ada" };
  const firstSecret = { id: "FAKE_KEY", group: "ask-old", agentId: "ada" }, nextSecret = { id: "FAKE_KEY", group: "ask-new", agentId: "ada" };
  const firstHandover = { id: "h1", agentId: "ada" }, nextHandover = { id: "h2", agentId: "ada" };
  cardsPage.snapshot = { approvals: [firstApproval], secrets: [firstSecret], handovers: [firstHandover] };
  cardsPage.needs([{ kind: "approval", ref: "a1" }, { kind: "handover", ref: "h1" }]);
  cardsPage.run("loadCards()");
  await settleRead(0);
  assert.deepEqual(cards().approvals, ["a1"]);
  assert.deepEqual(cards().secrets, ["ask-old"]);
  assert.deepEqual(cards().handovers, ["h1"]);
  assert.deepEqual(reads, [], "an unchanged approval is still pending");

  cardsPage.run("cardsStart()");
  assert.equal(calls.length, 2, "cardsStart began one read");
  cardsPage.snapshot = { approvals: [nextApproval], secrets: [nextSecret], handovers: [nextHandover] };
  for (let index = 0; index < 5; index++) cardsPage.run("loadCards()");
  assert.equal(calls.length, 2, "five more asks do not overlap the slow read");
  await settleRead(1, { approvals: [firstApproval], secrets: [firstSecret], handovers: [firstHandover] });
  assert.deepEqual(cards().secrets, ["ask-old"], "the older answer in flight may finish before the next read");
  assert.equal(calls.length, 3, "one more read, for what was asked meanwhile, starts after the old one completes");
  await settleRead(2);
  assert.deepEqual(cards().approvals, ["a2"]);
  assert.deepEqual(cards().secrets, ["ask-new"]);
  assert.deepEqual(cards().handovers, ["h2"]);
  assert.deepEqual(reads, ["thread"], "a settled approval still rereads its conversation");
  assert.deepEqual(left(), [], "the consent and the desktop handed back left Needs you in the draw that dropped their cards (INV-2880)");
  // A read that did not answer leaves the last cards as they were, so the answer after it still sees a desktop handed back meanwhile (INV-2880).
  cardsPage.needs([{ kind: "handover", ref: "h2" }]);
  cardsPage.snapshot = {} as typeof cardsPage.snapshot;
  cardsPage.run("loadCards()");
  await settleRead(3);
  assert.deepEqual([cards().handovers, cardsPage.needRefs()], [["h2"], ["h2"]], "kept, and nothing said to have left");
  cardsPage.snapshot = { approvals: [nextApproval], secrets: [nextSecret], handovers: [] };
  cardsPage.run("loadCards()");
  await settleRead(4);
  assert.deepEqual([cards().handovers, cardsPage.needRefs()], [[], []], "handed back since: it leaves the cards and Needs you now");
  // What the page still does on a timer is this computer's chips, and only where they are shown: never a read of the cards.
  for (const tick of cardsPage.ticks) tick();
  assert.equal(calls.length, 5, "no card is polled for");
});

/**
 * The cards script over the page's store (INV-2853), with a stand-in for `GET /api/cards`: each read is held until the
 * test answers it, with `snapshot` as it was when asked or with what the test gives.
 */
function cardsWorld() {
  const calls: { resolve: (value: unknown) => void; value: unknown }[] = [], reads: string[] = [], ticks: (() => void)[] = [];
  const world = {
    snapshot: {} as { approvals?: unknown[]; secrets?: unknown[]; handovers?: unknown[] },
    calls, reads, ticks,
    run: (code: string) => vm.runInContext(code, context),
    cards: () => JSON.parse(vm.runInContext("JSON.stringify({ approvals: cards.approvals.map(function (row) { return row.id; }), secrets: cards.secrets.map(function (row) { return row.group; }), handovers: cards.handovers.map(function (row) { return row.id; }) })", context)) as { approvals: string[]; secrets: string[]; handovers: string[] },
    needs: (mine: unknown[]) => { vm.runInContext(`store.attention.mine = ${JSON.stringify(mine)}`, context); },
    needRefs: () => JSON.parse(vm.runInContext("JSON.stringify(store.attention.mine.map(function (item) { return item.ref; }))", context)) as string[],
    left: () => world.needRefs(),
    settleRead: async (index: number, value?: unknown) => { calls[index]!.resolve(value ?? calls[index]!.value); await new Promise(resolve => setImmediate(resolve)); },
  };
  const context = vm.createContext({
    chat: { agentId: "ada" }, next: { view: "chat" }, JSON, Promise, Object, Array,
    render: () => {}, loadThread: () => reads.push("thread"), loadThisComputer: () => {}, localAvailable: () => false, el: fakeEl, t: (key: string) => key,
    document: { visibilityState: "visible", addEventListener: () => {} }, window: { addEventListener: () => {} }, setInterval: (tick: () => void) => { ticks.push(tick); return 1; },
    getJson: (path: string) => new Promise(resolve => { assert.equal(path, "/api/cards"); calls.push({ resolve, value: JSON.parse(JSON.stringify(world.snapshot)) }); }),
  });
  vm.runInContext(`${NEXT_STORE_JS}\n${NEXT_CARDS_JS}`, context);
  return world;
}

// INV-2880: the pill and the sidebar read one list, so what takes an item off the card takes it off the list in the same draw.
test("a desktop handed back and credentials that came in leave \"Needs you\" with their cards, and a wait that comes again is not hidden", () => {
  // The page's store (INV-2853), fed the events a page is sent and the reads it makes.
  const store = pageStore.storeNew();
  const read = (mine: { kind: string; ref: string }[]) => pageStore.storeInstallAttention(store, { mine, unread: [] });
  const refs = () => store.attention.mine.map(item => item.ref);
  read([{ kind: "approval", ref: "ap1" }, { kind: "handover", ref: "h1" }, { kind: "credentials", ref: "t4" }, { kind: "credentials", ref: "t5" }]);
  pageStore.storeInstallCards(store, { approvals: [{ id: "ap1", agentId: "ada" }], secrets: [], handovers: [{ id: "h1", agentId: "ada" }] });
  const back = pageStore.storeApply(store, { type: "wait_settled", kind: "handover", id: "h1", agentId: "ada" });
  assert.equal(back.attention, true, "the count changed");
  assert.deepEqual(refs(), ["ap1", "t4", "t5"], "a desktop handed back is off the list at once");
  assert.deepEqual(store.cards.handovers, [], "and off its card in the same step");
  read([{ kind: "handover", ref: "h1" }, { kind: "approval", ref: "ap1" }, { kind: "credentials", ref: "t4" }, { kind: "credentials", ref: "t5" }]);
  assert.deepEqual(refs(), ["ap1", "t4", "t5"], "and a re-read begun before it was handed back cannot put it back: an id is a UUID");
  const settled: string[] = [], credentials: Record<string, unknown> = { "task:t4": {}, "template:ada": {} };
  const cardsEvent = pageFunction("cardsEvent", { cards: { credentials }, chat: { agentId: "ada" }, next: { view: "chat" }, render: () => settled.push("render"), loadThread: () => {} }) as (event: unknown) => void;
  const covered = { type: "credentials_covered", key: "task:t4", agentId: "ada" };
  assert.equal(pageStore.storeApply(store, covered).attention, true);
  cardsEvent(covered);
  assert.deepEqual([refs(), Object.keys(credentials), settled], [["ap1", "t5"], ["template:ada"], ["render"]], "credentials in place: the card and the item go in one draw");
  const template = { type: "credentials_covered", key: "template:ada", agentId: "ada" };
  assert.equal(pageStore.storeApply(store, template).attention, false);
  cardsEvent(template);
  assert.deepEqual(refs(), ["ap1", "t5"], "a template import's heads-up has no item");
  read([{ kind: "approval", ref: "ap1" }, { kind: "credentials", ref: "t4" }]);
  assert.deepEqual(refs(), ["ap1", "t4"], "the same task can wait on credentials again: nothing is remembered");
  cardsEvent({ type: "credentials_needed", key: "task:t4", agentId: "ada", title: "t4 Export", items: [] });
  assert.deepEqual([Object.keys(credentials), settled.length], [["task:t4"], 3], "the card is held, and drawn, once the event says it");
});

// INV-2379: words said on a card are the person's bubble, quoting the work; a person's own words are never read as markdown.
test("a person's words are their bubble as typed, and words said on a card quote the work they answer", () => {
  type Node = { cls: string; text: string; html?: string; kids: Node[]; tabIndex?: number; dataset: Record<string, string> };
  const el = (_tag: string, cls = "", text = ""): Node => {
    const node = { cls, text, html: undefined as string | undefined, kids: [] as Node[], dataset: {}, firstChild: undefined,
      set textContent(value: string) { node.text = value; }, set innerHTML(value: string) { node.html = value; },
      querySelectorAll: () => [], appendChild: (kid: Node) => { node.kids.push(kid); }, insertBefore: (kid: Node) => { node.kids.unshift(kid); }, addEventListener: () => {} };
    return node;
  };
  const draw = pageFunction("bubble", {
    el, messageTime: () => null,
    t: (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : ""), clip: (text: string) => text,
    markdown: { render: (text: string) => `<p>${text}</p>` }, openPanel: () => {}, messageTools: () => el("div", "msg-tools"), doorMark: () => null,
  }) as (entry: unknown, bare?: boolean) => Node;
  const typed = draw({ kind: "text", role: "user", text: "**not bold**" }, true);
  assert.deepEqual([typed.cls, typed.text, typed.html], ["msg-me", "**not bold**", undefined], "as typed, never rendered");
  const answered = draw({ kind: "text", role: "user", text: "模板在 templates/ops.md", answers: { task: "t1", title: "你可以创建agent吗", what: "answered" } }, true);
  assert.deepEqual([answered.text, answered.kids[0]!.cls, answered.kids[0]!.text], ["模板在 templates/ops.md", "quote", "ui.next.chat.answeredOn(你可以创建agent吗)"], "the person's words, quoting the work they answer");
  assert.equal(draw({ kind: "text", role: "assistant", text: "**done**" }, true).html, "<p>**done**</p>", "the agent's words are rendered");
});

// INV-2379, Chris's panel: under "Result" his own follow-up stood first, labelled "Asked on this page", and Ada's request
// was said again as the raw note it was written in ("需要你：…发生了什么：…"), newest first above older.
test("the panel's result is what the agent said, in the order it said it, without the request standing above it", () => {
  const t = (key: string) => key, el = fakeEl, names: Record<string, string> = { ada: "Ada" };
  const resultBlock = pageFunction("resultBlock", { el, t, section: (title: string) => el("section", "", title), agentName: (id: string) => names[id] ?? id, agoText: (at: string) => at,
    HOST_NOTES: { host: 1 }, REPORT_ORDER: [], reportBlock: (report: { note: string }) => el("div", "report", report.note), encodeURIComponent, bytes: String,
    deliveredInto: () => ({ files: [], evidence: [] }) }) as (task: unknown) => Fake;
  const ask = "需要你：把你做好的那个 template 贴给我\n发生了什么：我没在工作区找到模板。";
  const task = { id: "t1", assigneeId: "ada", createdAt: "0", ask: { title: "把你做好的那个 template 贴给我" }, report: { at: "4", by: "web:chris", note: "你能够访问我们 local的文件吗" }, history: [
    { at: "0", by: "web:chris", note: "created" }, { at: "1", by: "ada", note: "先看 CreateAgent 的参数。" }, { at: "2", by: "ada", status: "blocked", note: ask },
    { at: "3", by: "ada", note: "参数看完了。" }, { at: "4", by: "web:chris", note: "你能够访问我们 local的文件吗" },
  ] };
  const said = resultBlock(task).kids.filter(kid => kid.cls === "why" || kid.cls === "report").map(kid => kid.text);
  assert.deepEqual(said, ["Ada · 1", "先看 CreateAgent 的参数。", "Ada · 3", "参数看完了。"]);
});

test("a row's one line: what the member asks of the person, else what it says it is doing, else the fixed words (INV-1926)", async () => {
  // The row read "Working", a job title, or a category from a table ("Linked execution is advancing this work").
  const t = (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : "");
  const { MESSAGES } = await import("../i18n/messages.ts");
  const MSG = MESSAGES.en, page: { rows: Record<string, unknown>[]; mine: unknown[]; agents: Record<string, unknown> } = { rows: [], mine: [], agents: {} };
  // Whether a member is working is asked of the store (agentRunning); here each row says it for itself.
  const base = { agentRunning: (agent: { running?: boolean }) => agent.running === true, t, MSG, next: page, owedWork, putOff: pageFunction("putOff", {}), nextNeedOf: nextLogic.nextNeedOf, nextStateOf: nextLogic.nextStateOf, goalPauseOf: pageFunction("goalPauseOf", {}), NOW_FRESH_MS: 15 * 60_000, owedText: () => "" };
  const waitsOnPerson = pageFunction("waitsOnPerson", base), askLine = pageFunction("askLine", base), nowLine = pageFunction("nowLine", base);
  const memberLine = pageFunction("memberLine", { ...base, waitsOnPerson, askLine, nowLine, roleOf: pageFunction("roleOf", base) }), reasonOf = pageFunction("reasonOf", { ...base, liveDependency: pageStore.liveDependency, nowOnRow: pageFunction("nowOnRow", { ...base, nowLine }) });
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString(), said = "Matching the October statement against the ledger";
  const mia = { id: "mia", name: "Mia", title: "Operations", running: true, facts: { unreadCount: 0, now: { text: said, at: ago(2), conversation: "main", taskId: "t1" } as Record<string, unknown> } };
  const working = { id: "t1", assigneeId: "mia", conversation: "main", status: "doing", title: "Reconcile October", updatedAt: ago(30), reading: { phase: "working", reason: "working" } };
  const other = { ...working, id: "t5", title: "Renewal notices" };
  const manual = { ...other, origin: { kind: "user" }, status: "open", reading: { phase: "queued" } };
  for (const status of ["open", "doing", "done", "dropped"]) {
    const row = { ...manual, blockers: [{ id: "t1", status }] };
    assert.equal(reasonOf(row), ["done", "dropped"].includes(status) ? "ui.next.line.assigned(t5)" : "ui.next.line.blocker.dependency");
    assert.equal(reasonOf({ ...row, boundWithoutRoot: true }), ["done", "dropped"].includes(status) ? "ui.next.line.assignedBound(t5)" : "ui.next.line.blocker.dependency");
  }
  page.agents = { mia }; page.rows = [working, other];
  // Working, and it said what on: its words, on the row of the work its turn is on and nowhere else.
  assert.deepEqual([memberLine(mia), reasonOf(working), reasonOf(other)], [said, said, "ui.next.line.reason.working"]);
  // It needs the person: what it asks comes first, on its row and on the work.
  const asking = { ...working, id: "t2", status: "blocked", updatedAt: ago(10), reading: { phase: "needs", reason: "needs" }, ask: splitAsk("Please do: Sign in to the vendor portal\nWhy you: The code goes to your phone.").ask };
  page.rows = [working, other, asking];
  assert.equal(memberLine(mia), said, "a readable request alone does not ask this reader");
  page.mine = [{ ref: "question:q1", tasks: [asking.id] }];
  assert.deepEqual([memberLine(mia), reasonOf(asking)], ["Sign in to the vendor portal", "Sign in to the vendor portal"]);
  page.rows = [working, other, { ...asking, snoozeUntil: "2999-01-01T00:00:00.000Z" }];
  assert.equal(memberLine(mia), said, "put off: it asks nothing until then");
  page.rows = [{ ...working, id: "t3", status: "review", reading: { phase: "review", reason: "review" } }];
  page.mine = [{ ref: "t3" }];
  assert.equal(memberLine(mia), "ui.next.line.reason.review", "a result with no title of its own: delivered, waiting for you to confirm");
  // Stale: words written twenty minutes ago are not what it is doing now; an idle member has no words from the server at all.
  page.rows = [working, other]; mia.facts.now.at = ago(20);
  assert.deepEqual([memberLine(mia), reasonOf(working)], ["ui.next.agent.working", "ui.next.line.reason.working"]);
  assert.equal(memberLine({ ...mia, running: false, facts: { unreadCount: 0 } }), "Operations", "idle and asking nothing: as it was");
  // A role the starter team ships with is a word in the tables, so a Chinese page does not show it in English (INV-2311).
  assert.equal(memberLine({ ...mia, title: "coordinator", running: false, facts: { unreadCount: 0 } }), "ui.role.coordinator");
  // Words with no work named go on the one piece it is doing in that conversation, and are not guessed between two.
  mia.facts.now = { text: "Drafting the notice", at: ago(1), conversation: "main" };
  page.rows = [working];
  assert.equal(reasonOf(working), "Drafting the notice");
  page.rows = [working, other];
  assert.equal(reasonOf(working), "ui.next.line.reason.working");
  // The fixed words say where it is stuck; a gate's own description is not the row's line, a question is.
  assert.equal(reasonOf({ ...other, status: "blocked", reading: { phase: "waiting", reason: "waiting", blocker: { kind: "dependency", tools: [] } } }), "ui.next.line.blocker.dependency");
  const idle = (awaiting: unknown) => memberLine({ ...mia, running: false, facts: { unreadCount: 0, awaiting } });
  assert.deepEqual([idle({ kind: "question", reason: "Which region?" }), idle({ kind: "approval", reason: "bash: rm -rf build" }), idle({ kind: "outbox", reason: "Ada: message to the team" })], ["Which region?", "ui.next.line.await.approval", "ui.next.line.await.outbox"]);
  assert.equal(memberLine({ ...mia, running: false, facts: { unreadCount: 0, waitingOn: { kind: "question", name: "Ann" } } }), "ui.next.line.waiting-on(Ann)", "waiting on somebody else is said, and is not waiting for this person");
  assert.equal(memberLine({ ...mia, running: false, facts: { unreadCount: 0, waitingOn: { kind: "question" } } }), "ui.next.line.waiting-on-other", "nobody's name to give: said without one");
  // One line, the whole of it on hover.
  const long = "x".repeat(300), node = pageFunction("lineNode", { el: fakeEl })("why", long) as Fake & { title?: string };
  assert.deepEqual([node.cls, node.text.length, node.title], ["why", 300, long]);
  // Every fixed word is in both languages, and none of them is the bookkeeping the table used to say.
  const keys = Object.keys(MESSAGES.en).filter(key => key.startsWith("ui.next.line."));
  assert.ok(keys.length > 20);
  for (const key of keys) {
    assert.ok(MESSAGES.zh[key] && MESSAGES.zh[key] !== MESSAGES.en[key], `${key} in Chinese`);
    assert.doesNotMatch(MESSAGES.en[key]!, /execution|linked|retained|authori[sz]ed|scope/i, key);
  }
});

test("a reload stays on the computer and agent the person was on, and a new sign-in comes back to them (INV-2064)", () => {
  const stored = new Map<string, string>();
  const localStorage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } };
  const location = { href: "http://box/?ui=next&view=work" };
  const history = { replaceState: (_s: unknown, _t: string, url: URL) => { location.href = String(url); } };
  const body = { dataset: {} as Record<string, string> };
  const globals = (chat: Record<string, unknown>, view = "chat") => ({ PLACE_KEY: "lumen-place", next: { view }, chat, screen2: {}, sideAddress: () => {}, localStorage, location, history, document: { body }, JSON, URL });
  body.dataset.open = "1";
  pageFunction("rememberPlace", globals({ box: "shared", agentId: "ada" }))();
  assert.equal(location.href, "http://box/?ui=next&view=work&agent=ada", "an open conversation is named in the address; the rest of the address stays");
  pageFunction("rememberPlace", globals({ box: "mine", agentId: "aria" }, "work"))();
  assert.equal(location.href, "http://box/?ui=next&view=work&agent=ada", "another view keeps its own address and does not move the place");
  delete body.dataset.open;
  pageFunction("rememberPlace", globals({ box: "shared", agentId: "ada" }))();
  assert.equal(location.href, "http://box/?ui=next&view=work", "a narrow screen showing the list is not in the conversation, so Back does not reopen it");
  const signedInAgain = { box: "", agentId: "" };
  pageFunction("recallPlace", globals(signedInAgain))();
  assert.deepEqual(signedInAgain, { box: "shared", agentId: "ada" }, "with no address, the remembered computer and agent are where the page opens");
  assert.equal(body.dataset.open, undefined, "chosen, not opened: a narrow screen still lands on the list");
  pageFunction("rememberPlace", globals({ box: "mine", agentId: "" }))();
  const fresh = { box: "", agentId: "" };
  pageFunction("recallPlace", globals(fresh))();
  assert.deepEqual(fresh, { box: "mine", agentId: "" }, "a computer chosen with no agent on it is a place too");
});

test("a viewer's composer says they can watch and not act, and takes nothing; nobody else's is shut (INV-2047)", async () => {
  const nodes: Record<string, { textContent: string; hidden: boolean; disabled: boolean }> = {
    "composer-watch": { textContent: "", hidden: true, disabled: false },
    "composer-text": { textContent: "", hidden: false, disabled: false },
    "composer-send": { textContent: "", hidden: false, disabled: false },
  };
  const settings: { me: null | { role?: string } } = { me: null };
  const watchOnly = pageFunction("watchOnly", { settings }) as () => boolean;
  const draw = pageFunction("renderWatchOnly", { $: (id: string) => nodes[id], t: (key: string) => key, watchOnly });
  const canSend = pageFunction("composerCanSend", { watchOnly, refreshModelReadiness: () => Promise.resolve(true) }) as () => Promise<boolean>;
  draw();
  assert.equal(nodes["composer-text"]!.disabled, false, "while the role is not yet known, nothing is shut");
  settings.me = { role: "viewer" };
  draw();
  assert.deepEqual([nodes["composer-text"]!.disabled, nodes["composer-send"]!.disabled, nodes["composer-watch"]!.hidden, nodes["composer-watch"]!.textContent],
    [true, true, false, "ui.next.composer.watchOnly"], "a viewer is told before typing, not after sending");
  assert.equal(await canSend(), false, "and nothing a viewer typed is sent to be refused");
  settings.me = { role: "driver" };
  draw();
  assert.deepEqual([nodes["composer-text"]!.disabled, nodes["composer-watch"]!.hidden], [false, true], "made a driver, the composer opens");
  assert.equal(await canSend(), true);
});

test("the work panel refreshes after refusing to count a request as done without showing internal tool advice", async () => {
  const notice: string[] = [];
  let loads = 0;
  const update = pageFunction("updateTask", {
    postJson: () => Promise.reject(new Error("Use Tasks submit")), toast: (words: string) => notice.push(words),
    t: (key: string) => tr(key, "zh"), loadPanel: () => { loads++; },
  });
  update("t3", { status: "done" }, "已完成");
  await Promise.resolve();
  assert.deepEqual(notice, [tr("ui.next.panel.markDoneFailed", "zh")]);
  assert.equal(loads, 1);
});

test("the work panel's foot says what a person can decide, as buttons that say what they lead to; there is no status to pick (INV-2189)", () => {
  // A status picker (open, doing, blocked, review, done, dropped) was the panel's way to decide, and nobody knew why they would use it.
  const changes: Record<string, unknown>[] = [];
  let admin = true;
  const tk = (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : "");
  const roles = { canOperateInstallation: () => admin, canDriveAgents: () => true, settings: { me: { role: "driver", identity: "web:me" } } };
  const stopBlock = pageFunction("stopBlock", {
    el: fakeEl, t: tk, agentName: () => "Mia", encodeURIComponent, Date, ...roles, next: { unread: [{ ref: "t7", requesterSignInRequired: true }] },
    updateTask: (id: string, change: Record<string, unknown>) => changes.push({ id, ...change }), nextLaterTimes: nextLogic.nextLaterTimes, nextNeedOf: nextLogic.nextNeedOf,
    // Stop is in the "…" menu (INV-2741): what the menu says is next-stop-work-ui.test.ts's; here, only whether it is there.
    mayStopWork: pageFunction("mayStopWork", roles), stopWorkMenu: () => fakeEl("span", "split-act", "…"), stopWorkHeld: () => {},
    resumeGoalButton: (task: { reading?: { resumable?: boolean } }) => task.reading?.resumable ? fakeEl("button", "act-primary", "ui.next.act.resumeTask") : null,
  }) as (task: unknown) => Fake;
  // Every decision about the work is in one row: picking a paused request up again stands first in it, not in a box of its own.
  const paused = stopBlock({ id: "t9", status: "blocked", assigneeId: "mia", conversation: "main", requester: "web:me", reading: { resumable: true } });
  assert.deepEqual(paused.kids.find(kid => kid.cls === "acts")!.kids.map(kid => kid.text), ["ui.next.act.resumeTask", "ui.next.act.markDone", "ui.next.act.snooze", "…"]);
  assert.deepEqual(paused.kids.filter(kid => kid.cls === "why").map(kid => kid.text), ["ui.next.panel.resumeTask", "ui.next.panel.footHint(Mia)"]);
  const foot = stopBlock({ id: "t1", status: "blocked", assigneeId: "mia", conversation: "main", requester: "web:me" });
  const acts = foot.kids.find(kid => kid.cls === "acts")!;
  assert.deepEqual(acts.kids.map(kid => [kid.text, kid.cls]), [["ui.next.act.markDone", "act"], ["ui.next.act.snooze", "act"], ["…", "split-act"]], "stop is not a button of its own");
  assert.equal(foot.kids.find(kid => kid.cls === "why")!.text, "ui.next.panel.footHint(Mia)", "and one line says what each leads to");
  acts.kids[0]!.press!();
  assert.deepEqual(JSON.parse(JSON.stringify(changes)), [{ id: "t1", status: "done" }], "the person's word that it is finished, about the work the button was drawn for");
  const asking = stopBlock({ id: "t4", status: "blocked", assigneeId: "mia", requester: "web:me", ask: { kind: "do" } }).kids.find(kid => kid.cls === "acts")!;
  assert.deepEqual(asking.kids.map(kid => kid.text), ["ui.next.act.markDone", "…"], "put off is offered once, by the request above");
  // Work being done right now: stopping it is the decision there is, and the line says so instead of offering a second ending (INV-3282).
  const working = stopBlock({ id: "t5", status: "doing", stage: "working", assigneeId: "mia", conversation: "main", requester: "web:me" });
  assert.deepEqual(working.kids.find(kid => kid.cls === "acts")!.kids.map(kid => kid.text), ["ui.next.act.snooze", "…"]);
  assert.equal(working.kids.find(kid => kid.cls === "why")!.text, "ui.next.panel.footHintWorking(Mia)");
  const idle = stopBlock({ id: "t6", status: "doing", stage: "idle", assigneeId: "mia", conversation: "main", requester: "web:me" });
  assert.ok(idle.kids.find(kid => kid.cls === "acts")!.kids.some(kid => kid.text === "ui.next.act.markDone"), "work nothing is running for can still be counted as done");
  const review = stopBlock({ id: "t2", status: "review", assigneeId: "mia" }).kids.find(kid => kid.cls === "acts")!;
  assert.ok(!review.kids.some(kid => kid.text === "ui.next.act.markDone"), "a delivered result is confirmed on its own card");
  assert.deepEqual(stopBlock({ id: "t3", status: "done", assigneeId: "mia" }).kids.map(kid => kid.cls), ["foot-links"], "finished work has only its links");
  const linked = { id: "t7", status: "open", assigneeId: "mia", requester: "web:other" };
  const linkedAdmin = stopBlock(linked);
  assert.equal(linkedAdmin.kids[0]!.text, "ui.next.inbox.requesterSignIn");
  assert.equal(linkedAdmin.kids.at(-1)!.cls, "foot-links");
  // INV-2679: only an admin can stop a record the host opened for itself; the server refuses anyone else.
  const hostWork = { id: "t5", status: "blocked", assigneeId: "mia", requester: "host", ask: { kind: "do" } };
  const actsOf = (node: Fake) => node.kids.find(kid => kid.cls === "acts")!.kids.map(kid => kid.text);
  assert.deepEqual(actsOf(linkedAdmin), ["…"], "the linked admin keeps Stop, but not the reminder actions");
  assert.ok(actsOf(stopBlock(hostWork)).includes("…"), "an admin is offered the stop");
  admin = false;
  assert.deepEqual(actsOf(stopBlock(linked)), [], "a linked non-admin cannot Stop another actor's task");
  const member = stopBlock(hostWork);
  assert.ok(!actsOf(member).includes("…"), "a person who is not an admin is not offered a stop the server refuses");
  assert.ok(member.kids.some(kid => kid.text === "ui.next.panel.stopAdminOnly"), "and is told who can stop it");
  assert.ok(actsOf(stopBlock({ ...hostWork, requester: "web:me" })).includes("…"), "their own work they still stop");
  const others = stopBlock({ ...hostWork, requester: "web:other" });
  assert.ok(!actsOf(others).includes("…") && others.kids.some(kid => kid.text === "ui.next.stopWork.notYours"), "another person's work is theirs or an admin's to stop, and the panel says so");
});

test("this computer in the conversation: two chips then +N, a grey one offline; a command card names where, what and which sites, and \"always\" offers the exact text or the host's pattern (INV-2394)", () => {
  const t = (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : "");
  const grants = [1, 2, 3].map(n => ({ id: `g${n}`, agentId: "ada", name: `F${n}`, path: `/Users/c/F${n}`, display: `~/F${n}`, mode: n === 1 ? "rw" : "ro", rules: { commands: [], withoutAsking: n === 2 ? "fp" : null } }));
  const band: Fake & { hidden?: boolean; replaceChildren?: () => void } = Object.assign(fakeEl("div"), { replaceChildren() { band.kids.length = 0; } });
  let view = { enabled: true, online: true, grants };
  const classes = (node: Fake & { classList?: { added: string[] } }) => [node.cls, ...(node.classList?.added ?? [])].join(" ");
  const element = (tag: string, cls?: string, text?: string) => Object.assign(fakeEl(tag, cls, text), { classList: { added: [] as string[], add(name: string) { this.added.push(name); } }, title: "" });
  const globals: Record<string, unknown> = {
    $: () => band, next: { view: "chat" }, localUi: { open: "", more: false, confirm: "" }, el: element, t, folderIcon: () => fakeEl("svg"), document: { createTextNode: (text: string) => fakeEl("#text", "", text) },
    thisComputer: { get view() { return view; } },
  };
  globals.localView = pageFunction("localView", globals);
  globals.localGrants = pageFunction("localGrants", globals);
  globals.localUp = pageFunction("localUp", globals);
  globals.localChip = pageFunction("localChip", globals);
  globals.localPopover = () => fakeEl("div", "lpop");
  const renderLocalBand = pageFunction("renderLocalBand", globals) as (agent: unknown) => void;
  renderLocalBand({ id: "ada", name: "Ada" });
  assert.deepEqual(band.kids.map(kid => [classes(kid), kid.text + kid.kids.map(part => part.text).join("")]), [
    ["fchip fchip-rw", "F1· ui.tc.mode.rw"], ["fchip fchip-free", "F2· ui.tc.mode.ro"], ["fchip", "ui.local.more(1)"],
  ], "two folders, then the rest as +N; run-without-asking shows in the warning tone");
  view = { enabled: true, online: false, grants };
  renderLocalBand({ id: "ada", name: "Ada" });
  assert.equal(classes(band.kids[0]!), "fchip fchip-off");
  assert.match(band.kids[0]!.kids.map(part => part.text).join(""), /ui\.local\.offline/, "offline, every chip is grey and says so");

  const posted: unknown[] = [];
  const cardGlobals: Record<string, unknown> = {
    wireSplitMenu: wireSplit(),
    ...globals, localView: () => ({ enabled: true, online: true, computerName: "Chris's Mac", grants }), tcName: (v: { computerName: string }) => v.computerName, tcShell: () => undefined,
    cardBox: (_tone: string, head: string) => element("div", "card-need", head), localUi: { always: "" }, render: () => {}, toast: () => {}, loadCards: () => {}, refreshSoon: () => {}, failed: () => {}, cardMore, kept, need: { open: "" },
    postJson: (path: string, body: unknown) => { posted.push([path, body]); return Promise.resolve({}); },
  };
  cardGlobals.localShown = pageFunction("localShown", cardGlobals);
  cardGlobals.localFact = pageFunction("localFact", cardGlobals);
  cardGlobals.folderNames = pageFunction("folderNames", cardGlobals);
  cardGlobals.localGrants = pageFunction("localGrants", { ...cardGlobals, thisComputer: { view: { enabled: true, online: true, grants } } });
  const localCard = pageFunction("localCard", cardGlobals) as (approval: unknown, agent: unknown) => Fake;
  const approval = { id: "a1", description: "Ada: local_run — npm test (in /Users/c/F1)", local: { kind: "run", folder: "/Users/c/F1", command: "npm test", cwd: "/Users/c/F1/src", reads: ["/Users/c/F1", "/Users/c/F2"], writes: ["/Users/c/F1"], hosts: ["registry.npmjs.org"], prefix: ["npm", "test"] } };
  (cardGlobals.localUi as { always: string }).always = "a1";
  const card = localCard(approval, { id: "ada", name: "Ada" });
  const all = (node: Fake): string[] => [node.text, ...node.kids.flatMap(all)];
  const words = all(card).filter(Boolean);
  assert.ok(words.includes("npm test"), "the command, verbatim");
  assert.deepEqual(card.kids.map(kid => [kid.cls, kid.dataset.keep ? kid.text : ""]), [["card-code", "npm test"], ["more", ""], ["acts", ""]], "folded (INV-2422): the command stays, the rest is one \"Show more\" away");
  const split = card.kids[2]!.kids[0]!, splitMenu = split.kids[2]!;
  assert.deepEqual([split.cls, splitMenu.cls], ["split-act", "split-menu"], "broader scopes (session, exact always, prefix always) live inside the split menu (INV-2545)");
  assert.ok(words.includes("~/F1/src · Chris's Mac"), "where it runs, as the folder list shows it, and on which computer");
  assert.ok(words.includes("registry.npmjs.org"), "which sites it can reach");
  assert.ok(words.some(word => word.startsWith("ui.local.card.alwaysPrefix(npm test)")), "the pattern is the host's words, shown as they will be covered");
  const prefixButton = (function find(node: Fake): Fake | undefined { return node.text.startsWith("ui.local.card.alwaysPrefix") ? node : node.kids.map(find).find(Boolean); })(card)!;
  prefixButton.press!();
  assert.equal(JSON.stringify(posted), JSON.stringify([["/api/approve", { id: "a1", scope: "always", prefix: true }]]), "the pattern, as chosen on the card");
});

test("scrolling up shows ↓ Latest (or ↓ N new), pressing it jumps to the end and offers ↑ Back where you were, and sending, switching agents or scrolling away retires the return spot (INV-2411)", () => {
  const bar = { hidden: true }, btn = { textContent: "", dataset: {} as Record<string, string> };
  const children = [
    { dataset: { topic: "feishu:1" }, top: -320, bottom: -20, getBoundingClientRect() { return { top: this.top, bottom: this.bottom }; } },
    { dataset: { entryKey: "m:m4" }, top: 18, bottom: 180, getBoundingClientRect() { return { top: this.top, bottom: this.bottom }; } },
  ];
  const thread = { children, style: { paddingBottom: "" } };
  const view = {
    scrollHeight: 3000,
    scrollTop: 2100,
    clientHeight: 900,
    style: { overflowAnchor: "" },
    getBoundingClientRect: () => ({ top: 0, bottom: 900 }),
    querySelector: (sel: string) => (sel === ".thread" ? thread : null),
  };
  const next = { view: "chat", scrollTop: 2100, atEnd: true };
  const chat = { agentId: "ada", loadedFor: "ada", conversation: "main", find: "", entries: [{}, {}, {}, {}, {}] as unknown[] };
  const chatJump = { saved: null as unknown, landed: false, count: -1, unseen: 0 };
  const t = (key: string, vars?: Record<string, unknown>) => key + (vars ? `(${Object.values(vars).join("|")})` : "");
  const tCount = (key: string, n: number) => `${n === 1 ? key + "One" : key}(${n})`;
  const nodes: Record<string, unknown> = { "jump-bar": bar, "chat-jump": btn, view };
  const globals: Record<string, unknown> = {
    $: (id: string) => nodes[id], next, chat, chatJump, JUMP_SHOW_GAP: 200, t, tCount, Math, Array, JSON,
    chatTarget: () => JSON.stringify([chat.agentId, chat.conversation]),
  };
  globals.clearChatJump = pageFunction("clearChatJump", globals);
  globals.jumpAnchorKey = pageFunction("jumpAnchorKey", globals);
  globals.jumpAnchors = pageFunction("jumpAnchors", globals);
  globals.captureJumpPlace = pageFunction("captureJumpPlace", globals);
  globals.restoreJumpPlace = pageFunction("restoreJumpPlace", globals);
  globals.chatEntryTotal = pageFunction("chatEntryTotal", globals);
  globals.noteChatJumpEntries = pageFunction("noteChatJumpEntries", globals);
  globals.scrollToEnd = pageFunction("scrollToEnd", globals);
  globals.renderChatJump = pageFunction("renderChatJump", globals);
  const renderChatJump = globals.renderChatJump as (v?: unknown) => void;
  const noteChatJumpEntries = globals.noteChatJumpEntries as (v?: unknown) => void;
  const pressChatJump = pageFunction("pressChatJump", globals) as () => void;
  const clearChatJump = globals.clearChatJump as () => void;

  // 1. At the bottom with no saved place: hidden.
  noteChatJumpEntries(view);
  renderChatJump(view);
  assert.equal(bar.hidden, true, "quiet at the bottom of the thread");

  // 2. Scrolled slightly (< 200 px) with no new messages: still hidden.
  view.scrollTop = 1980;
  renderChatJump(view);
  assert.equal(bar.hidden, true, "a tiny nudge does not flash a button");

  // 3. Scrolled up into history: shows ↓ Latest.
  view.scrollTop = 600;
  renderChatJump(view);
  assert.deepEqual([bar.hidden, btn.textContent, btn.dataset.mode, btn.dataset.fresh], [false, "ui.next.chat.jumpLatest", "latest", undefined]);

  // 4. While reading history, 2 new messages arrive: pill switches to ↓ 2 new with accent mark.
  chat.entries.push({}, {});
  noteChatJumpEntries(view);
  renderChatJump(view);
  assert.deepEqual([bar.hidden, btn.textContent, btn.dataset.mode, btn.dataset.fresh], [false, "ui.next.chat.jumpNew(2)", "latest", "1"]);

  // 4b. Reading further back is not something new (INV-3544); what arrives with it is.
  const rows = (n: number) => Array.from({ length: n }, () => ({})), unseen = (entries: unknown[], extra = {}) => {
    Object.assign(chat, { entries, anchorRead: null, tail: 0, ...extra }); noteChatJumpEntries(view); return chatJump.unseen;
  };
  chatJump.count = -1; chatJump.unseen = 0;
  assert.deepEqual([unseen([{ skipped: 15 }, ...rows(5)]), unseen(rows(20)), unseen(rows(21))], [0, 0, 1], "fifteen older ones, then one new");
  chatJump.count = -1; chatJump.unseen = 0;
  assert.deepEqual([unseen([{ skipped: 30 }, ...rows(5)]), unseen([{ skipped: 12 }, ...rows(25)])], [0, 2], "older ones and two new in one read");
  assert.equal(unseen([{ skipped: 13 }, ...rows(25)]), 3, "one more, with the read as long as before");
  // A read around an older message says nothing of how many there are; the newest part read after it is no thousand new messages.
  chatJump.count = -1; chatJump.unseen = 0;
  assert.deepEqual([unseen(rows(400), { anchorRead: {} }), unseen([{ skipped: 900 }, ...rows(400)]), unseen([{ skipped: 901 }, ...rows(400)])], [0, 0, 1]);
  chatJump.count = 7; chatJump.unseen = 2; Object.assign(chat, { entries: rows(7), anchorRead: null, tail: 0 }); renderChatJump(view);

  // 5. Press pill: captures visible entry:4 + offset 18, jumps to the end, clears unseen, and offers ↑ Back where you were.
  pressChatJump();
  assert.equal(view.scrollTop, 3000, "jumped to the newest message");
  assert.deepEqual([bar.hidden, btn.textContent, btn.dataset.mode, btn.dataset.fresh], [false, "ui.next.chat.jumpBack", "back", undefined]);

  // 6. Suppose an earlier topic expanded above entry:4 so entry:4 shifted down by +140 px; pressing Back lands on entry:4 at its exact 18 px offset!
  // At scrollTop=3000, suppose entry:4 is currently at viewport top -2262 (meaning its document Y shifted from 618 to 758).
  children[1]!.top = 758 - view.scrollTop;
  children[1]!.bottom = children[1]!.top + 162;
  pressChatJump();
  assert.equal(view.scrollTop, 740, "restored by anchor + offset (758 - 18 = 740) despite height changes above it");
  assert.deepEqual([bar.hidden, btn.textContent, btn.dataset.mode], [false, "ui.next.chat.jumpLatest", "latest"], "back in history, ↓ Latest is ready again");

  // 7. Jump to bottom again, then scroll up manually past 200 px, then scroll back to bottom: old return spot is retired!
  children[1]!.top = 18; children[1]!.bottom = 180;
  pressChatJump();
  assert.equal(btn.dataset.mode, "back");
  view.scrollTop = 1800; // gap = 300 >= 200: user scrolled up on their own
  renderChatJump(view);
  assert.equal(btn.dataset.mode, "latest");
  view.scrollTop = 2100; // back at bottom manually
  renderChatJump(view);
  assert.equal(bar.hidden, true, "scrolling away retired the stale return spot");

  // 8. Jump to bottom again, then send a message or switch agents (clearChatJump): retired immediately.
  view.scrollTop = 500; renderChatJump(view);
  pressChatJump();
  assert.equal(bar.hidden, false);
  clearChatJump(); renderChatJump(view);
  assert.equal(bar.hidden, true, "sending a message or switching agents clears Back where you were");
});

test("running composer names queue vs guide keys, tool approvals use a split button inline, and long user messages fold with Read more (INV-2545)", async () => {
  // 1. Dynamic running placeholder switches on turn_started and returns on turn_finished.
  const f = chatComposerTest(), say = (type: string, extra = {}) => vm.runInContext("chatEvent", f.context)({ agentId: "ada", conversation: "main", type, ...extra });
  f.context.render = () => vm.runInContext("syncChatComposer(chatTarget())", f.context);
  f.context.loadThread = f.context.render;
  vm.runInContext("renderStopSend()", f.context);
  assert.equal(f.input.placeholder, "ui.next.chat.placeholder", "idle composer shows the normal placeholder");
  say("turn_started");
  assert.equal(f.input.placeholder, "ui.next.chat.placeholderBusy", "busy composer tells the person Enter queues and shortcut guides now");
  say("turn_finished");
  assert.equal(f.input.placeholder, "ui.next.chat.placeholder", "idle again restores the normal placeholder");

  // 2. Split-button approvalCard: primary click approves once, chevron opens session/always menu, onceOnly omits chevron.
  const t = (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : "");
  const posted: unknown[] = [];
  let closedOthers = 0;
  const cardsState = { approvals: [{ id: "ap1", agentId: "ada", description: "Ada: bash — ls", action: "Run ls" }], secrets: [], handovers: [], credentials: {}, splitOpen: "" };
  const consentWords = pageFunction("consentWords", { clip: (text: string, n: number) => text.slice(0, n) });
  const cardMore = pageFunction("cardMore", { el: fakeEl }), kept = pageFunction("kept", {});
  let locale: "zh" | "en" = "en";
  const approvalCard = pageFunction("approvalCard", {
    el: fakeEl, t: (key: string, values?: Record<string, string | number>) => tr(key, locale, values), cards: cardsState, consentWords, cardMore, kept, wireSplitMenu: wireSplit(() => { closedOthers++; }),
    cardBox: (_tone: string, head: string) => fakeEl("div", "card-need", head),
    postJson: (path: string, body: unknown) => { posted.push([path, body]); return Promise.resolve({}); },
    toast: () => {}, loadCards: () => {}, refreshSoon: () => {}, failed: () => {},
  }) as (approval: unknown, agent: unknown) => Fake;
  const card = approvalCard(cardsState.approvals[0], { id: "ada", name: "Ada" });
  const acts = card.kids.find(kid => kid.cls === "acts")!;
  assert.deepEqual(acts.kids.map(kid => kid.cls), ["split-act", "act"], "primary split button beside Refuse");
  const [mainBtn, caretBtn, menu] = acts.kids[0]!.kids as [Fake, Fake, Fake & { hidden?: boolean }];
  assert.equal(menu.hidden, true, "broader scopes start closed");
  caretBtn.press!();
  assert.deepEqual([menu.hidden, caretBtn.attrs["aria-expanded"], cardsState.splitOpen], [false, "true", "ap1"], "chevron opens menu and remembers id");
  assert.equal(closedOthers, 1, "opening it closes every other menu on the page first: one open at a time (INV-2559)");
  mainBtn.press!();
  menu.kids[0]!.press!();
  menu.kids[1]!.press!();
  assert.equal(JSON.stringify(posted), JSON.stringify([["/api/approve", { id: "ap1", scope: "once" }], ["/api/approve", { id: "ap1", scope: "session" }], ["/api/approve", { id: "ap1", scope: "always" }]]));
  const onceCard = approvalCard({ id: "ap2", agentId: "ada", description: "Ada: RunOnHost", onceOnly: true }, { id: "ada", name: "Ada" });
  assert.deepEqual(onceCard.kids.find(kid => kid.cls === "acts")!.kids.map(kid => kid.cls), ["act-primary", "act"], "onceOnly shows no split menu");
  for (locale of ["en", "zh"] as const) {
    const agent = { id: "ada", name: "Ada" }, request = cardsState.approvals[0]!;
    const hint = (node: Fake) => node.more?.kids.find(kid => kid.cls === "why")?.text ?? "";
    const always = tr("ui.next.card.allow.always", locale);
    assert.ok(hint(approvalCard(request, agent)).includes(always), `${locale}: the hint explains Always allow when offered`);
    const onceHint = hint(approvalCard({ ...request, onceOnly: true }, agent));
    assert.ok(onceHint.includes(locale === "zh" ? "原文" : "exact text"), `${locale}: once-only still explains the exact scope`);
    assert.ok(!onceHint.includes(always), `${locale}: once-only does not advertise Always allow`);
  }
  // Approvals route to inlineApprovalCards rather than pendingCards (dock).
  const inlineApprovalCards = pageFunction("inlineApprovalCards", { cards: cardsState, approvalCard }) as (agent: unknown) => Fake[];
  const pendingCards = pageFunction("pendingCards", { cards: cardsState, secretListError: false, secretAskCards: () => [], handoverCard: () => fakeEl("div"), credentialsCard: () => fakeEl("div") }) as (agent: unknown) => Fake[];
  assert.deepEqual([inlineApprovalCards({ id: "ada", name: "Ada" }).length, pendingCards({ id: "ada", name: "Ada" }).length], [1, 0]);
  // A handed-over desktop and credentials a task lacks are listed under "Needs you" (INV-2880), so held here they were counted twice; what a template import lacks is no request, and is held only here.
  Object.assign(cardsState, { handovers: [{ id: "h1", agentId: "ada" }], credentials: { "task:t4": { agentId: "ada", title: "t4 Export" } } });
  assert.equal(pendingCards({ id: "ada", name: "Ada" }).length, 0, "listed, so the entry is made from the list");
  Object.assign(cardsState, { handovers: [], credentials: { "task:t4": { agentId: "ada" }, "template:ada": { agentId: "ada" }, "template:rex": { agentId: "rex" } } });
  assert.equal(pendingCards({ id: "ada", name: "Ada" }).length, 1, "the template import's heads-up, and only for this agent");
  cardsState.credentials = {};
  // Dismissing split menus clears both cards.splitOpen and localUi.always and hides menus even if splitOpen was already cleared.
  const localUiState = { always: "ap2" };
  menu.hidden = false;
  caretBtn.attrs["aria-expanded"] = "true";
  cardsState.splitOpen = "";
  const closeSplitMenus = pageFunction("closeSplitMenus", {
    cards: cardsState, localUi: localUiState,
    document: { querySelectorAll: (sel: string) => (sel === ".split-menu" ? [menu] : sel === ".split-act [aria-haspopup]" ? [caretBtn] : []) },
  }) as () => void;
  closeSplitMenus();
  assert.deepEqual([cardsState.splitOpen, localUiState.always, menu.hidden, caretBtn.attrs["aria-expanded"]], ["", "", true, "false"]);

  // 3. Long user messages and routine briefs fold with Read more and preserve open state across redraws.
  const chatState = { expandedMsgs: {} as Record<string, boolean> };
  const makeEl = (_tag: string, cls = "", text = "") => {
    const classes = new Set(cls ? cls.split(" ") : []);
    const node = Object.assign(fakeEl(_tag, cls, text), {
      querySelectorAll: () => [],
      insertBefore(kid: Fake) { node.kids.unshift(kid); },
      classList: { toggle(name: string, force?: boolean) { if (force === undefined ? !classes.has(name) : force) classes.add(name); else classes.delete(name); node.cls = [...classes].join(" "); } },
    });
    Object.defineProperty(node, "textContent", { get: () => node.text, set: (value: string) => { node.text = value; } });
    return node;
  };
  const drawBubble = pageFunction("bubble", {
    el: makeEl, t, chat: chatState, clip: (text: string) => text, messageTime: () => null,
    markdown: { render: (text: string) => `<p>${text}</p>` }, openPanel: () => {}, messageTools: () => makeEl("div", "msg-tools"), doorMark: (source: string) => source === "routine" ? makeEl("div", "routine-source") : null,
  }) as (entry: unknown, bare?: boolean) => Fake;
  const longText = Array.from({ length: 10 }, (_, i) => `Line ${i + 1}: handoff context`).join("\n");
  const entry = { kind: "text", role: "user", text: longText, at: "2026-11-30T10:00:00.000Z" };
  const folded = drawBubble(entry, true);
  assert.equal(folded.cls, "msg-me msg-folded");
  assert.deepEqual(folded.kids.map(kid => kid.cls), ["msg-body", "msg-more"]);
  assert.deepEqual([folded.kids[1]!.text, folded.kids[1]!.attrs["aria-expanded"]], ["ui.next.chat.readMore", "false"]);
  folded.kids[1]!.press!();
  assert.deepEqual([folded.cls, folded.kids[1]!.text, folded.kids[1]!.attrs["aria-expanded"]], ["msg-me", "ui.next.chat.readLess", "true"]);
  const redrawn = drawBubble(entry, true);
  assert.equal(redrawn.cls, "msg-me", "expanded state survives thread redraw");

  const scheduledText = "[scheduled] Synthetic routine brief: review the fictional queue and draft a daily summary.";
  const routineEntry = { kind: "text", role: "user", source: "routine", text: scheduledText, at: "2026-11-30T10:01:00.000Z" };
  const routine = drawBubble(routineEntry, true);
  const routineSummary = routine.kids.find(kid => kid.cls === "msg-routine-summary")!;
  const routineBody = routine.kids.find(kid => kid.cls === "msg-body")!;
  const routineToggle = routine.kids.find(kid => kid.cls === "msg-more")!;
  assert.equal(routine.cls, "msg-scheduled-hint msg-folded");
  assert.equal(routine.kids.some(kid => kid.cls === "routine-source"), false, "the scheduled label is its provenance, without a duplicate routine badge");
  assert.deepEqual([routineSummary.text, (routineSummary as Fake & { hidden?: boolean }).hidden, (routineBody as Fake & { hidden?: boolean }).hidden], ["ui.next.chat.scheduledInstructions", false, true], "scheduled instructions start as a one-line hint with details hidden");
  assert.equal((routineToggle as Fake & { type?: string }).type, "button", "native button activation keeps the toggle keyboard-accessible");
  assert.deepEqual([routineToggle.text, routineToggle.attrs["aria-expanded"]], ["ui.next.chat.readMore", "false"]);
  routineToggle.press!();
  assert.deepEqual([routine.cls, (routineSummary as Fake & { hidden?: boolean }).hidden, (routineBody as Fake & { hidden?: boolean }).hidden, routineBody.text, routineToggle.text, routineToggle.attrs["aria-expanded"]], ["msg-scheduled-hint", true, false, scheduledText, "ui.next.chat.readLess", "true"]);
  routineToggle.press!();
  assert.deepEqual([routine.cls, (routineSummary as Fake & { hidden?: boolean }).hidden, (routineBody as Fake & { hidden?: boolean }).hidden, routineToggle.text, routineToggle.attrs["aria-expanded"]], ["msg-scheduled-hint msg-folded", false, true, "ui.next.chat.readMore", "false"]);

  const markerText = "[scheduled] Synthetic user note: " + "example ".repeat(70);
  const markedUser = drawBubble({ kind: "text", role: "user", text: markerText, at: "2026-11-30T10:02:00.000Z" }, true);
  assert.deepEqual([markedUser.cls, markedUser.kids[0]!.text], ["msg-me msg-folded", markerText], "ordinary user text is not classified by a similar marker");
  const otherRoutineText = "Synthetic webhook notice: the fictional queue was updated.";
  const otherRoutine = drawBubble({ kind: "text", role: "user", source: "routine", text: otherRoutineText, at: "2026-11-30T10:03:00.000Z" }, true);
  assert.deepEqual([otherRoutine.cls, otherRoutine.text], ["msg-me", otherRoutineText], "non-scheduled routine messages remain unchanged");
  const taskResult = drawBubble({ kind: "text", role: "assistant", source: "routine", text: "Synthetic result: the example routine completed." }, true) as Fake & { innerHTML?: string };
  assert.deepEqual([taskResult.cls, taskResult.innerHTML], ["msg", "<p>Synthetic result: the example routine completed.</p>"], "task results remain ordinary assistant messages");
});

test("top floating pill opens centered focus decision popover, a checklist in a message is drawn once as the agent's words, expired asks stay in history, and sidebar previews pending + today counts (INV-2546)", async () => {
  const t = (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : "");
  const tCount = (key: string, n: number) => `${key}(${n})`;
  const makeBox = (cls = "") => {
    const box = fakeEl("div", cls);
    return Object.assign(box, {
      hidden: true,
      replaceChildren(...nodes: Fake[]) { box.kids.length = 0; box.kids.push(...nodes); },
      insertBefore(kid: Fake) { box.kids.unshift(kid); },
    });
  };
  const pillBar = makeBox("need-pill-bar"), scrim = makeBox("need-scrim"), modal = makeBox("need-focus"), dockBar = makeBox("dockbar");
  const needState = { page: {} as Record<string, string>, replying: "", focusOpen: false };
  const entries = [
    { id: "t1", row: { id: "t1", title: "Approve 0.4.19", assigneeId: "ada" } },
    { id: "t2", row: { id: "t2", title: "Confirm signing", assigneeId: "ada" } },
  ];
  const world: Record<string, unknown> = {
    el: fakeEl, t, tCount, need: needState, next: { view: "chat", agents: { ada: { id: "ada", name: "Ada" } } }, chat: { agentId: "ada", conversation: "main" },
    initial: (name: string) => name.slice(0, 1).toUpperCase(),
    dockShown: () => { const at = Math.max(0, entries.findIndex(e => e.id === needState.page.ada)); return { entries, at, entry: entries[at] }; },
    nextNeedOf: () => "act", needCard: (row: { id: string }) => fakeEl("div", "card-need", row.id), resultCard: (row: { id: string }) => fakeEl("div", "card-plain", row.id), inboxRow: (item: { ref: string }) => fakeEl("div", "row", item.ref),
    $: (id: string) => ({ "need-pill": pillBar, "need-scrim": scrim, "need-focus": modal, dock: dockBar }[id] ?? null),
    render: () => {}, dialogFocus: () => () => {}, focusBack: () => {}, // where the keyboard goes is the real browser's (ui-next-layout.mjs, INV-2563)
  };
  world.entryCard = pageFunction("entryCard", world);
  world.openFocusNeed = pageFunction("openFocusNeed", world);
  world.closeFocusNeed = pageFunction("closeFocusNeed", world);
  // The pill lands on the message of the item it shows (INV-2739); with none held for it, it opens the card.
  const landed: unknown[] = [], anchored: Record<string, unknown> = {};
  world.pressNeedPill = pageFunction("pressNeedPill", { landingFor: (ref: string) => anchored[ref] ?? null, landsOnMessage: pageFunction("landsOnMessage", {}), landOn: (item: unknown) => landed.push(item), openFocusNeed: (id?: string) => (world.openFocusNeed as (id?: string) => void)(id) });
  const renderFocusNeed = pageFunction("renderFocusNeed", world) as (agent: unknown) => boolean;
  world.renderFocusNeed = renderFocusNeed;
  const placeDock = pageFunction("placeDock", world) as (dock: unknown, agent: unknown) => void;

  // 1. Default state: dock stays hidden, top pill shows count, focus modal stays closed.
  placeDock(fakeEl("div", "needdock"), { id: "ada", name: "Ada" });
  assert.deepEqual([dockBar.hidden, pillBar.hidden, modal.hidden], [true, false, true]);
  assert.equal(pillBar.kids[0]!.kids[2]!.text, "ui.next.need.pillCount(2)");

  // 2. Clicking pill opens centered focus modal and survives renderView's placeDock(null) preamble; paging switches to t2; Reply closes modal while keeping replyTarget bound.
  pillBar.kids[0]!.press!();
  placeDock(null, undefined);
  assert.equal(needState.focusOpen, true, "renderView's placeDock(null) preamble preserves focusOpen");
  placeDock(fakeEl("div", "needdock"), { id: "ada", name: "Ada" });
  assert.deepEqual([needState.focusOpen, modal.hidden, scrim.hidden, modal.dataset.focus, needState.replying], [true, false, false, "t1", "t1"]);
  const nav = modal.kids[0]!.kids[1]!;
  nav.kids[1]!.press!(); // next ›
  assert.deepEqual([needState.page.ada, needState.replying], ["t2", "t2"]);
  const replyWorld: Record<string, unknown> = {
    ...world,
    dockEntries: () => entries,
    $: (id: string) => (id === "composer-text" ? { focus() {} } : (world.$ as (k: string) => unknown)(id)),
  };
  const replyOn = pageFunction("replyOn", replyWorld) as (row: unknown) => void;
  const replyTarget = pageFunction("replyTarget", replyWorld) as () => { id: string } | null;
  replyOn(entries[0]!.row);
  assert.deepEqual([needState.focusOpen, needState.replying, replyTarget()?.id], [false, "t1", "t1"], "Reply dismisses focus scrim while keeping composer bound to the chosen task");
  needState.focusOpen = true;
  nav.kids[2]!.press!(); // close ×
  assert.deepEqual([needState.focusOpen, needState.replying], [false, ""]);
  anchored.t2 = { ref: "t2", at: { agentId: "ada", conversation: "main", turn: "turn-2" } }; needState.page.ada = "t2";
  placeDock(fakeEl("div", "needdock"), { id: "ada", name: "Ada" });
  pillBar.kids[0]!.press!();
  assert.deepEqual([landed, needState.focusOpen], [[anchored.t2], false], "the item the pill shows is about a message: it lands there, and no card covers it");
  // An entry that is a listed item (INV-2871) lands on its message where it has one, as the work's does; else its card opens.
  const asked = { kind: "question", ref: "main", at: { agentId: "ada", conversation: "main", question: "q1" } }, stalled = { kind: "exception", ref: "x1" }, press = world.pressNeedPill as (shown: unknown) => void;
  landed.length = 0;
  press({ entry: { id: "need:question:main:q1", item: asked } });
  assert.deepEqual([landed, needState.focusOpen], [[asked], false], "a question the pill shows lands on it");
  press({ entry: { id: "need:exception:x1", item: stalled } });
  assert.deepEqual([landed.length, needState.focusOpen], [1, true], "a routine that is not running is no message: its card opens");
  needState.focusOpen = false; needState.replying = "";

  // 3. A checklist in a message (INV-2561/2562): the list the message renders keeps everything it renders — formatting, links,
  // continuation lines — and only the [ ] / [x] brackets become a mark; nothing is drawn twice, nothing is a control, and no line is
  // bound to a task, whatever the board holds. The host adds no word of its own above it: not that it waits on the person, nor that it is done (INV-2565).
  const html = (tree: Dom) => tree.html();
  const check = (markdown: Dom[], rows: unknown[] = []) => {
    const bubble = new Dom("div", markdown);
    const page = { el: (tag: string, cls = "", words = "") => new Dom(tag, [new Dom("#text", words)], cls), t, next: { rows }, markChecklistLine: (li: Dom) => (pageFunction("markChecklistLine", page) as (li: Dom) => void)(li) };
    (pageFunction("drawChecklist", page) as (node: Dom) => void)(bubble);
    return html(bubble);
  };
  const text = (value: string) => new Dom("#text", value), tag = (name: string, ...kids: Dom[]) => new Dom(name, kids);
  // Formatting: the bold title is kept, and the line is not appended again below the list.
  assert.equal(check([tag("ul", tag("li", text("[ ] "), tag("strong", text("确认方案"))), tag("li", text("[x] done")))]),
    '<div><ul><li class="decision-item"><span class="decision-mark">☐ </span><strong>确认方案</strong></li><li class="decision-item decision-done"><span class="decision-mark">☑ </span>done</li></ul></div>');
  // A continuation line stays, and a plain bullet beside it is untouched.
  assert.equal(check([tag("ul", tag("li", text("[ ] 确认方案"), tag("br"), text("\n请重点核对第三项预算。")), tag("li", text("plain")))]),
    '<div><ul><li class="decision-item"><span class="decision-mark">☐ </span>确认方案<br></br>\n请重点核对第三项预算。</li><li>plain</li></ul></div>');
  // A link in a loose list's paragraph stays a link; same-titled work on the board, in either order, binds nothing.
  const linked = (rows: unknown[]) => check([tag("ul", tag("li", text("\n"), tag("p", text("[x] 看 "), Object.assign(tag("a", text("文档")), { href: "https://example.com/a" }), text(" 再定"))))], rows);
  const same = (order: string[]) => order.map(id => ({ id, assigneeId: "ada", title: "看文档再定", status: id === "t1" ? "done" : "blocked" }));
  assert.equal(linked([]), '<div><ul><li class="decision-item decision-done">\n<p><span class="decision-mark">☑ </span>看 <a href="https://example.com/a">文档</a> 再定</p></li></ul></div>');
  assert.deepEqual([linked(same(["t1", "t2"])), linked(same(["t2", "t1"]))], [linked([]), linked([])], "the board's work, in any order, changes nothing");

  // 4. Expired questions remain part of the record.
  // "Expired" is remembered by the question's id (INV-2849); by its words only when nothing names it.
  // It is the store's to remember now (page-store.ts, INV-2853), and the words are kept within their own agent and conversation.
  const held = storeFunctions();
  const expiredKeys = held.storeExpiredKeys as (agentId: string, conversation: string, asked: { questionId?: string; question: string }) => string[];
  assert.deepEqual([expiredKeys("ada", "main", { questionId: "q7", question: "Connect your Mac?" })[0], expiredKeys("ada", "main", { question: "Connect your Mac?" })[0]], ["id:q7", "words:ada\nmain\nConnect your Mac?"]);
  const expiredMap = held.store.expired as Record<string, boolean>;
  Object.assign(expiredMap, { "words:ada\nmain\nConnect your Mac?": true, "id:q7": true });
  const expired = held.storeExpired as (store: unknown, agent: string, conversation: string, asked: unknown) => boolean;
  assert.equal(expired(held.store, "ada", "main", { questionId: "q7" }), true);
  assert.equal(expired(held.store, "ada", "main", { questionId: "q8" }), false);

  // 5. Sidebar inline pending drawer + Snoozed / Resolved today counts.
  const sideBox = makeBox(), sideNeeds = makeBox(), sideList = makeBox(), sideMeta = makeBox();
  const jumped: string[] = [];
  const nowIso = new Date().toISOString();
  const showInboxRow = (item: { ref: string }) => jumped.push(`inbox:${item.ref}`);
  const goToItem = pageFunction("goToItem", { showInboxRow, landOn: (item: { ref: string }) => jumped.push(`land:${item.ref}`), inboxPlace: (item: { place?: { view: string } }) => (item.place ? { go: () => jumped.push(`place:${item.place!.view}`) } : null) });
  const side = {
    mine: [{ ref: "t1", title: "Approve 0.4.19 release" }] as Record<string, unknown>[],
    unread: [{ ref: "t9", title: "Close the old thread?", kind: "close-proposal" }], // to read: said beside, never counted (INV-2738)
    agents: { ada: { id: "ada", name: "Ada" } },
    rows: [
      { id: "t1", assigneeId: "ada" },
      { id: "t2", assigneeId: "ada", snoozeUntil: "2999-01-01T00:00:00.000Z" },
      { id: "t3", assigneeId: "ada", receipt: { at: nowIso } },
    ],
  };
  // Where an item is, and which entry of its agent's pill stands for it (INV-2871): what the sidebar opens when it has no message and no place.
  const itemRow = pageFunction("itemRow", { next: side, isTask: pageFunction("isTask", {}) }), itemEntryId = pageFunction("itemEntryId", {});
  const toRead = { textContent: "", hidden: true }, inboxLink = { hidden: true };
  const sideWorld = {
    inboxGroups: pageFunction("inboxGroups", {}),
    el: fakeEl, t, putOff: (row: { snoozeUntil?: string }) => !!row.snoozeUntil, owedText: () => "", itemTitle: titleOf("en", () => "Routine Watch is not running"),
    $: (id: string) => ({ "inbox-link": inboxLink, "to-read": toRead, "needs-box": sideBox, needs: sideNeeds, "needs-list": sideList, "needs-meta": sideMeta }[id] ?? null),
    next: side, chat: { agentId: "ada", conversation: "main" },
    itemAgent: pageFunction("itemAgent", { next: side, itemRow }), itemConversation: pageFunction("itemConversation", { itemRow }), entryFor: pageFunction("entryFor", { itemEntryId }),
    dockEntries: () => [{ id: "t1", row: side.rows[0] }, { id: "need:exception:x1", item: side.mine[1] }],
    openChat: (id: string) => jumped.push(`chat:${id}`),
    openFocusNeed: (id: string) => jumped.push(`focus:${id}`),
    navigateView: (v: string) => jumped.push(`nav:${v}`),
    goToItem, showInboxRow,
  };
  const renderSideNeeds = pageFunction("renderSideNeeds", sideWorld) as () => void;
  renderSideNeeds();
  assert.deepEqual([sideBox.hidden, sideList.kids.length, sideList.kids[0]!.kids[0]!.text], [false, 1, "Approve 0.4.19 release"]);
  assert.deepEqual([(sideNeeds as { textContent?: string }).textContent, sideMeta.kids.map(k => k.text)], ["ui.next.side.needs(1)", ["ui.next.side.snoozed(1)", "ui.next.side.resolvedToday(1)"]]);
  assert.deepEqual([inboxLink.hidden, toRead.hidden, toRead.textContent], [false, false, "ui.next.side.toRead(1)"]);
  sideList.kids[0]!.press!();
  assert.deepEqual(jumped, ["chat:ada", "focus:t1"], "an item that says neither where its message is nor its place opens its agent and card, as before");
  side.mine = ["x", "y"].map(ref => ({ ref, kind: "exception", agentId: "ada", title: "Review",
    duty: { kind: "risk", process: "check" }, place: { view: "auto", routine: "check" } }));
  renderSideNeeds();
  assert.equal(sideList.kids.length, 1);
  assert.equal((sideNeeds as { textContent?: string }).textContent, "ui.next.side.needs(2)");
  // A routine that is not running whose way out is no place of its own: pressed in the chat of its agent, it opens its entry of the pill, which says
  // why. It opened the chat a person was already in, and nothing showed (INV-2871).
  side.mine = [{ kind: "exception", ref: "x1", agentId: "ada", stall: { name: "Watch", count: 2, since: "2026-12-03T04:00:00.000Z" } }, { ref: "t1", title: "Approve 0.4.19 release" }];
  jumped.length = 0;
  renderSideNeeds();
  assert.equal(sideList.kids[0]!.kids[0]!.text, "Routine Watch is not running");
  sideList.kids[0]!.press!();
  assert.deepEqual(jumped, ["chat:ada", "focus:need:exception:x1"], "its agent and the entry that says why it is not running");
  side.mine = [{ kind: "exception", ref: "x2", title: "Handed to nobody" }];
  jumped.length = 0;
  renderSideNeeds(); sideList.kids[0]!.press!();
  assert.deepEqual(jumped, ["inbox:x2"], "an item with no agent has no conversation: its row of the inbox");
  // A routine's notice is settled on its own row (INV-3239). Its place is the system page, which an admin was sent to and nobody
  // else could open; whoever presses it now, and whether or not the page knows their role yet, lands on that row.
  side.mine = [{ kind: "exception", ref: "x3", agentId: "ada", place: { view: "system" }, resolution: { kind: "unreported", subject: "group-listener" } }];
  jumped.length = 0;
  renderSideNeeds(); sideList.kids[0]!.press!();
  assert.deepEqual(jumped, ["inbox:x3"], "one place for a routine's notice: its inbox row, never the system page or a bare chat");
  // The conversation that opened has no entry standing for the item (a topic is open): the inbox row, not a chat that says nothing.
  side.mine = [{ kind: "exception", ref: "x4", agentId: "ada", stall: { name: "Watch", count: 1, since: "2026-12-03T04:00:00.000Z" } }];
  jumped.length = 0;
  renderSideNeeds(); sideList.kids[0]!.press!();
  assert.deepEqual(jumped, ["chat:ada", "inbox:x4"], "no entry of the pill: the row, and never an empty focus");
  side.mine = [{ ref: "t1", title: "Approve 0.4.19 release" }];
  renderSideNeeds();
  // The same jump as the inbox and the pill (INV-2739): its message when it has one, else the place that resolves it.
  const sideNext = { mine: [{ ref: "t1", title: "a", at: { agentId: "ada", conversation: "main", turn: "x" } }, { ref: "r", title: "b", place: { view: "auto" } }], rows: [] };
  (pageFunction("renderSideNeeds", { inboxGroups: pageFunction("inboxGroups", {}), el: fakeEl, t, putOff: () => false, owedText: () => "", itemTitle: titleOf(), next: sideNext, goToItem,
    $: (id: string) => ({ "inbox-link": inboxLink, "to-read": toRead, "needs-box": sideBox, needs: sideNeeds, "needs-list": sideList, "needs-meta": sideMeta }[id] ?? null) }) as () => void)();
  jumped.length = 0;
  for (const kid of sideList.kids) kid.press!();
  assert.deepEqual(jumped, ["land:t1", "place:auto"]);

  // The row asked for is marked, its cluster opened, and scrolled to once: a poll that redraws the inbox keeps the mark and leaves the page where it is.
  const focusNext = { inboxFocus: "exception:x3", inboxFocusFresh: true };
  const markInboxFocus = pageFunction("markInboxFocus", { next: focusNext }) as (list: unknown) => void;
  const scrolled: string[] = [], classes: string[] = [];
  const cluster = { tagName: "DETAILS", open: false, parentNode: null as unknown };
  const row = (key: string, parent: unknown) => ({ dataset: { item: key }, parentNode: parent, classList: { add: (name: string) => classes.push(`${key}:${name}`) }, scrollIntoView: () => scrolled.push(key) });
  const listNode = { querySelectorAll: () => [row("question:q1", null), row("exception:x3", cluster)] };
  cluster.parentNode = listNode;
  markInboxFocus(listNode);
  assert.deepEqual([classes, scrolled, cluster.open, focusNext.inboxFocus, focusNext.inboxFocusFresh], [["exception:x3:inbox-focus"], ["exception:x3"], true, "exception:x3", false]);
  markInboxFocus(listNode);
  assert.deepEqual([classes.length, scrolled.length], [2, 1], "redrawn: marked again, not scrolled again");
  assert.equal((pageFunction("inboxRowKey", {}) as (item: unknown) => string)({ kind: "exception", ref: "x3" }), "exception:x3");
});

test("in-conversation entity pills, structured Review / Diff pane, and local host status + CLI fallback (INV-2547)", () => {
  const t = (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : "");
  const makeEl = (tag: string, cls = "", text = "") => {
    const node = fakeEl(tag, cls, text) as Fake & { classList: { added: string[]; add(n: string): void }; childNodes: Fake[]; open?: boolean; href?: string; title?: string };
    node.classList = { added: [], add(name: string) { this.added.push(name); } };
    node.childNodes = node.kids;
    return node;
  };

  // 1. Entity extraction outside code fences & inline code.
  const extractEntityRefs = pageFunction("extractEntityRefs", {}) as (text: string) => Array<{ kind: string; label: string }>;
  const sample = [
    "Opened fakechris/lumenbox#763 and lumenbox#1000 for INV-2547 (see PR #1006).",
    "Ignore `fakechris/ignored#99` and `INV-9999` inside inline code.",
    "```ts",
    "// fakechris/fenced#88 and INV-8888 should not match",
    "```",
  ].join("\n");
  assert.equal(
    JSON.stringify(extractEntityRefs(sample)),
    JSON.stringify([
      { kind: "pr", label: "fakechris/lumenbox#763" },
      { kind: "pr", label: "lumenbox#1000" },
      { kind: "pr", label: "PR #1006" },
      { kind: "issue", label: "INV-2547" },
    ]),
  );

  // 2. Entity pills click opens the Review pane with that ref.
  const openedRefs: string[] = [];
  const renderEntityPills = pageFunction("renderEntityPills", {
    next: { agents: { a: { id: "a" } } }, chat: { agentId: "a" },
    reviewTasks: pageFunction("reviewTasks", {
      taskRows: () => [{ assigneeId: "a", title: "lumenbox#1000 and INV-2547" },
        { assigneeId: "b", title: "EXT-123" }, { assigneeId: "a", title: "EXT-456", other: true }],
      sessionHolds: (row: { other?: boolean }) => !row.other,
    }),
    matchReviewTask: pageFunction("matchReviewTask", { extractEntityRefs }),
    el: makeEl, extractEntityRefs, openReviewPane: (ref: string) => openedRefs.push(ref),
  }) as (node: Fake, text: string) => void;
  const msg = makeEl("div", "msg");
  renderEntityPills(msg, "EXT-123 EXT-456 EXT-789");
  assert.equal(msg.kids.length, 0);
  renderEntityPills(msg, "See lumenbox#1000 and INV-2547 or EXT-789");
  assert.equal(msg.kids[0]!.cls, "entity-strip");
  assert.equal(msg.kids[0]!.kids.length, 2);
  msg.kids[0]!.kids[0]!.press!();
  assert.deepEqual(openedRefs, ["lumenbox#1000"]);

  // 3. Review pane: empty state, unmatched ref explicit notice, real delivery-report schema via reportBlock(), applied-only diffs, and stable signature across redraws.
  const screen2 = { open: true, tab: "review", reviewRef: "", reviewOpen: {} as Record<string, boolean>, reviewSig: "" };
  const reviewGlobals: Record<string, unknown> = {
    el: makeEl, t, clip: (s: string) => s, screen2,
    REPORT_ORDER: ["result", "verification", "limits"],
    reportBlock: (report: { note?: string; parts?: Array<{ key: string; text: string }> }) => makeEl("div", "parts", report.parts ? report.parts.map(p => p.text).join(" | ") : (report.note || "")),
    openReviewPane: (ref: string) => { screen2.reviewRef = ref; },
    chat: { entries: [] }, next: { rows: [] },
    deliveredInto: (box: Fake, task: { id: string; deliverables: { name: string }[] }) => {
      box.appendChild(makeEl("div", "delivered", `${task.id}: ${task.deliverables.map(file => file.name).join(", ")}`));
      return { files: task.deliverables, evidence: [] };
    },
  };
  reviewGlobals.extractEntityRefs = extractEntityRefs;
  reviewGlobals.collectThreadDiffs = pageFunction("collectThreadDiffs", reviewGlobals);
  reviewGlobals.countDiffStats = pageFunction("countDiffStats", reviewGlobals);
  reviewGlobals.matchReviewTask = pageFunction("matchReviewTask", reviewGlobals);
  reviewGlobals.sessionHolds = () => true; reviewGlobals.reviewTasks = pageFunction("reviewTasks", reviewGlobals);
  reviewGlobals.reviewSignature = pageFunction("reviewSignature", reviewGlobals);
  const reviewBlock = pageFunction("reviewBlock", reviewGlobals) as (agent: unknown) => Fake;

  const emptyReview = reviewBlock({ id: "ada", name: "Ada" });
  assert.equal(emptyReview.kids[0]!.text, "ui.next.review.empty");

  reviewGlobals.next = {
    rows: [
      { id: "t0", assigneeId: "ada", title: "Unrelated task", report: { at: "2026-12-01T00:00:00Z", by: "ada", note: "Old note" } },
      {
        id: "t1", assigneeId: "ada", title: "Ship lumenbox#1000 review pane",
        report: {
          at: "2026-12-01T01:00:00Z", by: "ada", note: "Adds right-hand diff walkthrough",
          parts: [{ key: "result", text: "Delivered review tab" }, { key: "verification", text: "552 tests pass" }],
        },
        deliverables: [{ id: "d1", name: "report.md" }],
      },
    ],
  };
  reviewGlobals.chat = {
    entries: [{
      kind: "tools",
      tools: [
        {
          name: "edit_file", result: "denied", isError: true,
          diff: { path: "src/web/failed.ts", lines: [{ op: "+", text: "should not appear" }] },
        },
        {
          name: "edit_file", // incomplete (no result)
          diff: { path: "src/web/pending.ts", lines: [{ op: "+", text: "not applied yet" }] },
        },
        {
          name: "edit_file", result: "ok", isError: false,
          diff: {
            path: "src/web/next-review-ui.ts",
            lines: [
              { op: " ", text: "const x = 1;" },
              { op: "-", text: "return x;" },
              { op: "+", text: "return x + 1;" },
              { op: "+", text: "// done" },
            ],
          },
        },
      ],
    }],
  };

  // Unmatched & substring-only refs (lumenbox#100 must not match lumenbox#1000) do not misattribute another task's contents.
  screen2.reviewRef = "lumenbox#100";
  const unmatched = reviewBlock({ id: "ada", name: "Ada" });
  assert.equal(unmatched.kids[0]!.kids[0]!.text, "lumenbox#100");
  assert.equal(unmatched.kids[1]!.text, "ui.next.review.noMatch(lumenbox#100)");
  assert.equal(unmatched.kids[2]!.text, "ui.next.review.showAll");

  // Matching ref binds strictly to t1 (not t0), renders real report parts via reportBlock, and links to conversation-wide changes instead of misattributing them.
  screen2.reviewRef = "lumenbox#1000";
  const filled = reviewBlock({ id: "ada", name: "Ada" });
  assert.equal(filled.kids[0]!.kids[0]!.text, "lumenbox#1000");
  assert.equal(filled.kids[1]!.kids[1]!.text, "Delivered review tab | 552 tests pass");
  assert.equal(filled.kids[2]!.text, "ui.next.review.showAll");
  // The files are the work panel's entries, drawn by the same function (next-delivered-ui.ts, INV-2740), counted per file.
  const delivered = filled.kids[3]! as Fake, heading = delivered.kids[0]! as Fake & { textContent?: string };
  assert.deepEqual([heading.textContent, delivered.kids[1]!.text], ["ui.next.review.deliverables(1)", "t1: report.md"]);

  // Conversation-wide view (empty reviewRef) shows only applied diffs, excluding error & incomplete edits.
  screen2.reviewRef = "";
  const allChanges = reviewBlock({ id: "ada", name: "Ada" });
  assert.equal(allChanges.kids[2]!.kids.length, 3, "only the 1 applied diff file (heading + 1 details + where they were made), excluding error & pending edits");
  const diffDetails = allChanges.kids[2]!.kids[1]!;
  assert.equal(diffDetails.cls, "diff-file");
  // Each file says how many edits made it, and the section says which conversation they were made in (INV-3243).
  const fileSummary = diffDetails.kids[0]!.kids.map(k => k.text);
  assert.deepEqual(fileSummary.slice(0, 3), ["src/web/next-review-ui.ts", "+2", "-1"]);
  assert.match(fileSummary[3]!, /^ui\.next\.review\.steps\(1\)/);
  assert.match(allChanges.kids[2]!.kids[2]!.text, /^ui\.next\.review\.ofTalk\(/);
  // The work a review is of opens from its head.
  const workLink = allChanges.kids[0]!.kids.find(k => k.dataset && k.dataset.reviewWork);
  assert.ok(workLink && /^ui\.next\.review\.ofWork\(/.test(workLink.text));
  const sig1 = (reviewGlobals.reviewSignature as (a: unknown) => string)({ id: "ada" });
  assert.equal(sig1, (reviewGlobals.reviewSignature as (a: unknown) => string)({ id: "ada" }), "signature stays stable across unrelated renders");

  // 4. Local host status tag in renderLocalBand + CLI fallback in remote folder ask card.
  const band = Object.assign(makeEl("div"), { hidden: false, replaceChildren() { band.kids.length = 0; } });
  let localViewState = { enabled: true, online: true, computerName: "Chris-MBP.local", grants: [{ id: "g1", agentId: "ada", name: "repo", path: "/Users/c/repo", display: "~/repo", mode: "ro", rules: { commands: [] } }] };
  const localGlobals: Record<string, unknown> = {
    $: () => band, next: { view: "chat" }, localUi: { open: "", more: false, confirm: "", always: "" }, el: makeEl, t,
    folderIcon: () => makeEl("svg"), document: { createTextNode: (text: string) => makeEl("#text", "", text) },
    tcName: (v: { computerName: string }) => v.computerName, tcShell: () => undefined,
    thisComputer: { get view() { return localViewState; } },
    cardBox: (_tone: string, head: string) => makeEl("div", "card-need", head), cardMore, kept,
    postJson: () => Promise.resolve({}), toast: () => {}, loadCards: () => {}, refreshSoon: () => {}, failed: () => {},
  };
  localGlobals.localView = pageFunction("localView", localGlobals);
  localGlobals.localGrants = pageFunction("localGrants", localGlobals);
  localGlobals.localUp = pageFunction("localUp", localGlobals);
  localGlobals.localChip = pageFunction("localChip", localGlobals);
  localGlobals.localPopover = () => makeEl("div", "lpop");
  const renderLocalBand = pageFunction("renderLocalBand", localGlobals) as (agent: unknown) => void;
  renderLocalBand({ id: "ada", name: "Ada" });
  assert.equal(band.kids[0]!.cls, "local-host-tag");
  assert.equal(band.kids[0]!.text, "ui.local.hostOnline(Chris-MBP.local)");
  localViewState = { ...localViewState, online: false };
  renderLocalBand({ id: "ada", name: "Ada" });
  assert.deepEqual((band.kids[0] as unknown as { classList: { added: string[] } }).classList.added, ["host-off"]);
  assert.equal(band.kids[0]!.text, "ui.local.hostOffline(Chris-MBP.local)");

  const localCard = pageFunction("localCard", localGlobals) as (approval: unknown, agent: unknown) => Fake;
  const folderCard = localCard({ id: "a9", local: { kind: "folder", folder: "/Users/c/repo", target: "README.md" } }, { id: "ada", name: "Ada" });
  const cliHint = folderCard.kids.find(kid => kid.cls === "local-cli-hint");
  assert.ok(cliHint && cliHint.text === "ui.local.cliFallback", "remote folder ask card shows CLI fallback hint");
});

test("inline parallel worker pills and the head over a background run's own page (INV-2604, INV-3302)", async () => {
  const { NEXT_FORK_JS } = await import("./next-fork-ui.ts");
  type Fake = {
    tag: string; cls: string; text: string; kids: Fake[]; attrs: Record<string, string>;
    readonly childNodes: Fake[];
    dataset: Record<string, string>; hidden: boolean; open?: boolean; disabled?: boolean;
    value: string; type?: string; onclick?: (() => void) | null;
    listeners: Record<string, (() => void)[]>;
    appendChild(c: Fake): Fake;
    insertBefore(c: Fake, before: Fake | null): Fake;
    replaceChild(c: Fake, before: Fake): Fake;
    replaceChildren(...c: Fake[]): void;
    setAttribute(k: string, v: string): void;
    addEventListener(ev: string, fn: () => void): void;
    focus(): void;
  };
  const makeEl = (tag: string, cls = "", text = ""): Fake => {
    const node: Fake = {
      tag, cls, text, kids: [], attrs: {}, dataset: {}, hidden: false, value: "", listeners: {},
      get childNodes() { return node.kids; },
      appendChild(c) { node.kids.push(c); return c; },
      insertBefore(c, before) {
        const index = before ? node.kids.indexOf(before) : -1;
        if (index < 0) node.kids.push(c); else node.kids.splice(index, 0, c);
        return c;
      },
      replaceChild(c, before) {
        const index = node.kids.indexOf(before);
        if (index >= 0) node.kids[index] = c;
        return before;
      },
      replaceChildren(...c) { node.kids.length = 0; node.kids.push(...c); },
      setAttribute(k, v) { node.attrs[k] = v; },
      addEventListener(ev, fn) {
        const list = node.listeners[ev] ?? [];
        list.push(fn);
        node.listeners[ev] = list;
      },
      focus() {},
    };
    return node;
  };
  const composerInput = makeEl("textarea");
  const posted: { url: string; body: unknown }[] = [];
  const transcriptUrls: string[] = [];
  const linkedWorkspaceTargets: { target: Fake; boxId: string }[] = [];
  const spacedWorkerPath = "/home/box/work/maple folder/" + "weekly report with spaces ".repeat(7) + "maple report.txt";
  const fakeFold = (summary: string, lines: { head: string; text: string; bad?: boolean }[]) => {
    const box = makeEl("details", "fold"), list = makeEl("ul");
    box.appendChild(makeEl("summary", "", summary));
    lines.forEach(line => {
      const item = makeEl("li", line.bad ? "bad" : "");
      item.appendChild(makeEl("b", "", line.head));
      item.appendChild(makeEl("#text", "", ` ${line.text}`));
      list.appendChild(item);
    });
    box.appendChild(list);
    return box;
  };
  const screen2 = { open: false, tab: "desktop" };
  type ChatEntry = { kind: string; role?: string; text?: string; turnId?: string; tools?: { name: string; detail?: string; result?: string; turnId?: string; toolUseId?: string }[] };
  type ChatFork = { id: string; child: string; parent: string; brief: string; title: string; status: string; [key: string]: unknown };
  const chat: { agentId: string; conversation: string; live: null | { text: string }; entries: ChatEntry[]; forks: ChatFork[] } = {
    agentId: "ada", conversation: "main", live: null as null | { text: string },
    entries: [
      { kind: "tools", tools: [{ name: "Fork", result: "pw-1: resumed the same fork session in the background with your guidance." }] },
      { kind: "tools", tools: [{ name: "Fork", result: "Started 2 forks in the background. Fork IDs (for steer/cancel): pw-1 (iOS flows), pw-2 (Remaining iOS). Each reports here as a message when it lands." }] },
      { kind: "text", role: "assistant", text: "I started both workers." },
      { kind: "text", role: "assistant", text: "Correction received." },
    ],
    forks: [
      {
        id: "pw-1", child: "fork/main-1", parent: "main", brief: "Fix iOS flows", title: "iOS flows",
        status: "running", scope: "Verify implemented iOS flows", doNotTouch: ["PR #15"], doneWhen: "Tests pass",
        forwardedRequest: "Check iOS parity and keep PR #15 untouched.", doing: "Running simulator",
      },
      {
        id: "pw-2", child: "fork/main-2", parent: "main", brief: "Remaining iOS", title: "Remaining iOS",
        status: "waiting", waitingFor: "Approve simulator run", scope: "Implement missing flows",
      },
    ],
  };
  const sandbox: Record<string, unknown> = {
    el: makeEl,
    fold: fakeFold,
    linkifyWorkspacePaths: (target: Fake, boxId: string) => { linkedWorkspaceTargets.push({ target, boxId }); },
    $: (id: string) => (id === "composer-text" ? composerInput : null),
    t: (k: string, vars?: Record<string, unknown>) => (vars ? `${k}(${Object.values(vars).join(",")})` : k),
    tCount: (k: string, n: number, vars?: Record<string, unknown>) => `${k}:${n}:${vars?.titles ?? ""}`,
    clip: (s: string, n: number) => s.slice(0, n),
    chat, next: { view: "chat" }, screen2,
    watchOnly: () => false,
    render: () => {}, renderScreen: () => {}, toast: () => {}, failed: () => {},
    chatTarget: () => '["ada","main"]', besideMark: () => {}, besideId: (...ids: string[]) => ids.join("/"), besideOwn: (id: string) => id.startsWith("fork/"), renderSideChips: () => {},
    setChatDraft: (_k: string, v: string) => { composerInput.value = v; },
    getJson: (url: string) => {
      transcriptUrls.push(url);
      return Promise.resolve({
        entries: [
          { kind: "tools", tools: [{ name: "read_file", detail: spacedWorkerPath, result: "three labels" }] },
          { kind: "text", role: "assistant", text: 'Checked 4 screens cleanly.\nHANDOFF: {"status":"done","reason":"Index completed"}' },
        ],
        live: { text: "Maple scan in progress", doing: "Reading " + spacedWorkerPath },
      });
    },
    postJson: (url: string, body: unknown) => { posted.push({ url, body }); return Promise.resolve({ ok: true }); },
  };
  const { runInNewContext } = await import("node:vm");
  const actsIn = (pane: Fake) => pane.kids.flatMap(kid => [kid, ...kid.kids]).find(kid => kid.cls === "fork-pane-acts");
  runInNewContext(NEXT_FORK_JS.replaceAll("{{@locale}}", "en"), sandbox);
  runInNewContext((await import("./next-stop-work-ui.ts")).NEXT_STOP_WORK_JS, sandbox); // what stopping a run says (INV-2741)
  sandbox.entryKey = pageFunction("entryKey", {}); // what a message is known by (next-land-ui.ts, 04-F7)
  const visibleText = sandbox.forkVisibleText as (value: string, streaming?: boolean) => string;
  for (const bit of ["HA", "HANDOFF:", 'HANDOFF: {"status":"do']) assert.equal(visibleText("Findings\n" + bit, true), "Findings");
  assert.equal(visibleText('Quoted prose says "HANDOFF: is a label".'), 'Quoted prose says "HANDOFF: is a label".');
  assert.equal(visibleText("Quoted prose: HANDOFF: not a structured line"), "Quoted prose: HANDOFF: not a structured line");
  assert.equal(visibleText('Findings\nHANDOFF: {"status":"done","reason":"Index completed"}'), "Findings");
  assert.equal(visibleText('Findings\nHANDOFF: {"status":"unknown"}'), 'Findings\nHANDOFF: {"status":"unknown"}');
  assert.equal(visibleText('Findings\nHANDOFF: {"status":"done","reason":"Index completed"}\nquoted suffix'), 'Findings\nHANDOFF: {"status":"done","reason":"Index completed"}\nquoted suffix');

  // 1. Inline parallel worker strip renders both chips with status and live activity phrase.
  // A message is drawn with what it is known by (entryKey, 04-F7): here, the record's message at that place.
  const drawnAs = (index: number) => (sandbox.entryKey as (entry: unknown) => string)((chat.entries as unknown[])[index]);
  const thread = makeEl("div", "thread");
  const spawnReply = makeEl("div", "msg"); spawnReply.dataset.entryKey = drawnAs(2);
  const correctionReply = makeEl("div", "msg"); correctionReply.dataset.entryKey = drawnAs(3);
  thread.appendChild(spawnReply);
  thread.appendChild(correctionReply);
  (sandbox.renderConversationForkStrip as (n: Fake) => void)(thread);
  const strip = thread.kids[1]!;
  assert.equal(strip.dataset.forkStrip, "1");
  assert.equal(strip.kids.length, 2);
  assert.equal(strip.kids[0]!.dataset.status, "running");
  assert.equal(strip.kids[1]!.dataset.status, "waiting");
  assert.equal(thread.kids[2], correctionReply, "the strip stays below the fork-spawning reply, not the newest reply");

  const fallbackFork = {
    id: "pw-unanchored", child: "fork/main-unanchored", parent: "main", brief: "Unknown spawn", title: "Unknown spawn", status: "running",
  };
  chat.forks = [fallbackFork];
  chat.entries = [
    { kind: "tools", tools: [{ name: "Fork", result: "pw-unanchored: resumed the same fork session in the background with your guidance." }] },
    { kind: "text", role: "assistant", text: "Existing assistant reply." },
  ];
  const fallbackThread = makeEl("div", "thread"), fallbackReply = makeEl("div", "msg");
  fallbackReply.dataset.entryKey = drawnAs(1); fallbackThread.appendChild(fallbackReply);
  (sandbox.renderConversationForkStrip as (n: Fake) => void)(fallbackThread);
  assert.equal(fallbackThread.kids[0]!.dataset.forkStrip, "1", "a steer result that mentions an id does not count as a spawn");
  assert.equal(fallbackThread.kids[1], fallbackReply);
  chat.entries.push({ kind: "text", role: "assistant", text: "A later unrelated reply." });
  const laterThread = makeEl("div", "thread"), earlier = makeEl("div", "msg"), later = makeEl("div", "msg");
  earlier.dataset.entryKey = drawnAs(1); later.dataset.entryKey = drawnAs(2); laterThread.appendChild(earlier); laterThread.appendChild(later);
  (sandbox.renderConversationForkStrip as (n: Fake) => void)(laterThread);
  assert.equal(laterThread.kids[0]!.dataset.forkStrip, "1", "the fallback stays before the transcript instead of jumping after a new reply");
  chat.entries = [
    { kind: "tools", turnId: "later-turn", tools: [{ name: "Fork", turnId: "spawn-turn", result: "Started 1 fork in the background. Fork IDs (for steer/cancel): pw-unanchored (Unknown spawn). Each reports here as a message when it lands." }] },
    { kind: "text", role: "user", turnId: "later-turn", text: "A later request." },
    { kind: "text", role: "assistant", turnId: "later-turn", text: "An unrelated response." },
  ];
  const unrelatedThread = makeEl("div", "thread"), laterUser = makeEl("div", "msg"), unrelatedReply = makeEl("div", "msg");
  laterUser.dataset.entryKey = drawnAs(1); unrelatedReply.dataset.entryKey = drawnAs(2);
  unrelatedThread.appendChild(laterUser); unrelatedThread.appendChild(unrelatedReply);
  (sandbox.renderConversationForkStrip as (n: Fake) => void)(unrelatedThread);
  assert.equal(unrelatedThread.kids[0]!.dataset.forkStrip, "1", "a missing spawn reply falls back before later turns rather than anchoring to an unrelated reply");
  assert.equal(unrelatedThread.kids[2], unrelatedReply);
  chat.forks = [
    {
      id: "pw-1", child: "fork/main-1", parent: "main", brief: "Fix iOS flows", title: "iOS flows",
      status: "running", scope: "Verify implemented iOS flows", doNotTouch: ["PR #15"], doneWhen: "Tests pass",
      forwardedRequest: "Check iOS parity and keep PR #15 untouched.", doing: "Running simulator",
    },
    {
      id: "pw-2", child: "fork/main-2", parent: "main", brief: "Remaining iOS", title: "Remaining iOS",
      status: "waiting", waitingFor: "Approve simulator run", scope: "Implement missing flows",
    },
  ];
  chat.entries = [
    { kind: "tools", tools: [{ name: "Fork", result: "pw-1: resumed the same fork session in the background with your guidance." }] },
    { kind: "tools", tools: [{ name: "Fork", result: "Started 2 forks in the background. Fork IDs (for steer/cancel): pw-1 (iOS flows), pw-2 (Remaining iOS). Each reports here as a message when it lands." }] },
    { kind: "text", role: "assistant", text: "I started both workers." },
    { kind: "text", role: "assistant", text: "Correction received." },
  ];

  // 2. A chip opens the run's own page in the middle (INV-3302). Over its record stands what it is, what was handed to it,
  // and Stop and Guide, each with a line saying what it does. How it did it is the thread's: there is no second list here.
  const openedPages: unknown[][] = [], openedChats: unknown[][] = [];
  Object.assign(sandbox, {
    openSession: (...args: unknown[]) => { openedPages.push(args); }, openChat: (...args: unknown[]) => { openedChats.push(args); },
    chatDraft: () => composerInput.value, taskRows: () => [], agoText: () => "2 min ago",
  });
  strip.kids[0]!.listeners.click![0]!();
  assert.deepEqual(openedPages[0]!.slice(0, 2), ["ada", "fork/main-1"], "the run's conversation, as the middle of the page");
  assert.equal((openedPages[0]![2] as { parent: string }).parent, "main", "with the conversation that sent it");
  const head = (fork: unknown, agent: unknown = { id: "ada", name: "Ada", boxId: "box-ada" }) => (sandbox.forkHead as (a: unknown, f: unknown) => Fake)(agent, fork);
  const pane = head(chat.forks[0]);
  const contract = pane.kids.find(k => k.cls === "fork-contract")!;
  assert.equal(contract.open, false, "what was handed over is folded until asked for");
  assert.ok(JSON.stringify(contract).includes("Check iOS parity and keep PR #15 untouched."));
  assert.ok(JSON.stringify(contract).includes("PR #15"));
  assert.match(JSON.stringify(pane), /ui\.next\.fork\.relation/, "the head says who handed it to whom");
  assert.ok(pane.kids.find(k => k.cls === "foot")!.kids.some(k => /ui\.next\.fork\.hint\./.test(k.text)), "each action has a line saying what it does");
  assert.ok(!pane.kids.some(k => k.cls === "fork-stream"), "the run's steps are drawn once, by the thread");
  contract.open = true; contract.listeners.toggle![0]!();
  assert.equal(head(chat.forks[0]).kids.find(k => k.cls === "fork-contract")!.open, true, "an opened contract survives a redraw");

  // Guide is said to the agent that sent it: its conversation is opened with the opening words drafted; nothing is written to the run.
  actsIn(pane)!.kids.find(k => k.dataset.forkGuide === "pw-1")!.listeners.click![0]!();
  assert.deepEqual(openedChats.at(-1), ["ada", "main"]);
  assert.match(composerInput.value, /iOS flows/);

  // Stop says first what becomes of what the run found and of the work it served (INV-2741); the second press calls
  // POST /api/forks/cancel and the run is cancelled.
  actsIn(pane)!.kids.find(k => k.dataset.forkStop === "pw-1")!.listeners.click![0]!();
  assert.equal(posted.length, 0, "the first press stops nothing");
  const asking = head(chat.forks[0]);
  const words = asking.kids.find(k => k.dataset.forkStopWords === "pw-1")!.text;
  assert.match(words, /ui\.next\.stopWork\.fork\.findings\(Ada\)/, "it says what becomes of what the run found");
  assert.match(words, /ui\.next\.stopWork\.fork\.(work|chat)/, "and of what it was sent out for");
  assert.match(words, /ui\.next\.stopWork\.fork\.final/, "and that it cannot be resumed");
  actsIn(asking)!.kids.find(k => k.dataset.forkStopConfirm === "pw-1")!.listeners.click![0]!();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(posted.length, 1);
  assert.equal(posted[0]!.url, "/api/forks/cancel");
  assert.equal(chat.forks[0]!.status, "cancelled");
  assert.equal(chat.forks[1]!.status, "waiting", "stopping one worker leaves the sibling's state unchanged");
  assert.ok(!actsIn(head(chat.forks[0]))?.kids.some(k => k.dataset.forkGuide === "pw-1" || k.dataset.forkStop === "pw-1"), "a stopped run offers neither Stop nor Guide");
  chat.forks[1]!.status = "done";
  assert.ok(!actsIn(head(chat.forks[1]))?.kids.some(k => k.dataset.forkGuide === "pw-2"), "a done run has no Guide");

  // The worker classification survives the page and the task panel, but not a later resume.
  const show = sandbox.forkDisplay as (f: unknown) => {status:string; reason:string};
  const base = { status: "stuck", reason: "unstated" };
  assert.equal(show({ ...base, handoff: { status: "unstated" } }).reason, "ui.next.fork.noVerdict");
  assert.equal(show({ ...base, returned: true, handoff: { status: "unstated" } }).reason, "ui.next.fork.returnedHint");
  assert.equal(show({ ...base, handoff: { status: "partial" } }).status, "partial");
  assert.equal(show({ ...base, handoff: { status: "blocked", detail: "missing input" } }).reason, "missing input");
  const update = sandbox.upsertChatFork as (fork: unknown) => void;
  update({ ...base, id: "pw-2", handoff: { status: "unstated" }, lastAt: "2026-12-03T10:00:02Z" });
  const followUp = head(chat.forks[1]);
  assert.match(JSON.stringify(followUp), /ui\.next\.fork\.noVerdict/, "why it stopped stands over its record");
  composerInput.value = "keep this draft";
  actsIn(followUp)!.kids.find(k => k.dataset.forkGuide === "pw-2")!.listeners.click![0]!();
  assert.match(composerInput.value, /ui.next.fork.verify.*Remaining iOS[\s\S]*keep this draft/);
  // A record that is no later does not bring a run back from having ended; a resume, which is later, does.
  update({ id: "pw-2", status: "running", lastAt: "2026-12-03T10:00:02Z" });
  assert.equal(show(chat.forks[1]).reason, "ui.next.fork.noVerdict", "a read that left before the event and landed after it changes nothing");
  const report = { ...base, id: "pw-2", handoff: { status: "unstated" }, lastAt: "2026-12-03T10:00:03Z", stepsCount: 3 };
  update({ ...report, returned: true, stepsCount: 4 });
  update(report);
  assert.equal(show(chat.forks[1]).status, "returned", "a read from before the commit in the same millisecond stays behind it");
  update({ id: "pw-2", status: "running", lastAt: "2026-12-03T10:00:07Z" });
  update({ ...report, lastAt: "2026-12-03T10:00:08Z", stepsCount: 6 });
  assert.equal(show(chat.forks[1]).status, "unstated", "a new report must have its own return");
  update({ id: "pw-2", status: "running", lastAt: "2026-12-03T10:00:09Z" });
  assert.equal(show(chat.forks[1]).reason, undefined);
  // A run known only as a row of a list offers nothing to do: what stopping it does is said from its whole record.
  const light = head({ id: "pw-7", child: "fork/main-7", title: "Row only", status: "running", light: true });
  assert.ok(!actsIn(light) && !JSON.stringify(light).includes("fork-pane-acts"), "no Stop and no Guide before the run's own record is read");

  // 4. Settling remaining fork via SSE is recorded at once.
  (sandbox.handleForkEvent as (ev: unknown) => boolean)({
    type: "fork_update", agentId: "ada", conversation: "main",
    fork: { id: "pw-2", child: "fork/main-2", parent: "main", brief: "Remaining iOS", title: "Remaining iOS", status: "done", lastAt: "2026-12-03T10:00:20Z" },
  });
  // A read of the page that left before that event and lands after it does not bring the run back (review of INV-3302):
  // the page showed "done", then the late snapshot said "running" and Stop appeared again.
  const installed = (sandbox.forksInstalled as (list: unknown[]) => { id: string; status: string }[])([
    { id: "pw-2", child: "fork/main-2", parent: "main", title: "Remaining iOS", status: "running", lastAt: "2026-12-03T10:00:09Z" },
    { id: "pw-new", child: "fork/main-9", parent: "main", title: "New", status: "running", lastAt: "2026-12-03T10:00:30Z" },
  ]);
  assert.deepEqual(installed.map(fork => [fork.id, fork.status]), [["pw-2", "done"], ["pw-new", "running"]], "each run as it stands now; a run the page did not hold is taken as read");

  // 5. From the work (INV-2676): its panel lists the runs sent out for it; one opens that run's page, which says which work
  // the run is part of and opens that work again.
  const { NEXT_PANEL_MORE_JS } = await import("./next-panel-more-ui.ts");
  const went: string[] = [];
  Object.assign(sandbox, {
    section: (title: string) => makeEl("section", "", title), agoText: () => "2 min ago", MSG: { "ui.next.fork.step.reported": "said" },
    showConversation: (agent: string, conversation: string) => went.push(`chat ${agent}/${conversation}`), openPanel: (id: string) => went.push("panel " + id),
  });
  sandbox.taskRows = () => [];
  runInNewContext(NEXT_PANEL_MORE_JS, sandbox);
  const forksBlock = sandbox.forksBlock as (task: unknown) => Fake | null;
  const sentOut = { id: "pw-9", agentId: "mia", parent: "topic-3", child: "fork/topic-3-1", brief: "Run it", title: "Simulator run", status: "done", lastAt: "2026-12-03T10:00:00Z" };
  const work = { id: "t7", title: "Ship iOS parity", forks: [
    { ...sentOut, reason: "All flows pass", steps: [{ event: "fork.reported", at: sentOut.lastAt }] },
    { ...chat.forks[0]!, agentId: "ada", status: "running", lastAt: sentOut.lastAt, steps: [{ event: "fork.spawned", at: sentOut.lastAt }, { event: "fork.reported", at: sentOut.lastAt }] },
  ] };
  assert.equal(forksBlock({ id: "t8", title: "No runs" }), null, "work that sent out no run has no heading over nothing");
  const listed = forksBlock(work)!;
  assert.equal(listed.text, "ui.next.panel.forks(2)");
  assert.deepEqual(listed.kids[0]!.kids.map(row => [row.kids[1]!.kids[0]!.text, row.kids[1]!.kids[1]!.text, row.kids[2]!.text]), [
    ["Simulator run", "All flows pass · 2 min ago", "ui.next.fork.done"],
    ["iOS flows", "ui.next.fork.step.reported · 2 min ago", "ui.next.fork.running"],
  ], "each run: what it is called, what it did last and when, how it stands");
  listed.kids[0]!.kids[0]!.listeners.click![0]!();
  assert.deepEqual(openedPages.at(-1)!.slice(0, 2), ["mia", "fork/topic-3-1"], "the run opens on its own page, whichever conversation sent it");
  const fromWork = head({ ...sentOut, taskId: "t7" }, { id: "mia", name: "Mia" });
  const back = fromWork.kids.find(kid => kid.dataset.forkWork === "t7")!;
  assert.equal(back.text, "ui.next.fork.ofWork(Ship iOS parity)", "the run's page says which work it belongs to");
  back.listeners.click![0]!();
  assert.equal(went.at(-1), "panel t7", "and leads back to it");
});

test("sidebar agents sort by awaiting > unread > latest message arrival with name tie-breaker and collapsed rail preserves needs-you (INV-2796)", async () => {
  const { rowOrder } = await import("./row-order.ts");
  const { NEXT_SIDEBAR_COLLAPSE_CSS } = await import("./next-sidebar-collapse-ui.ts");
  const next = {
    agents: {
      cy: { id: "cy", name: "Cy", boxId: "b1", facts: { lastActivityAt: "2026-12-06T10:06:00Z" } },
      bob: { id: "bob", name: "Bob", boxId: "b1", unreadCount: 3, facts: { lastActivityAt: "2026-12-06T10:05:00Z" } },
      ada: { id: "ada", name: "Ada", boxId: "b1", facts: { awaiting: { since: "2026-12-06T10:00:00Z" }, lastActivityAt: "2026-12-06T10:00:00Z" } },
      mia: { id: "mia", name: "Mia", boxId: "b1", facts: {} },
      alpha: { id: "alpha", name: "Alpha", boxId: "b1" },
    },
  };
  const agentsHere = pageFunction("agentsHere", { next, chat: { box: "b1" }, rowOrder }) as () => { id: string }[];
  assert.deepEqual(
    Array.from(agentsHere(), a => a.id),
    ["ada", "bob", "cy", "alpha", "mia"],
    "awaiting comes first, then per-person unread, then newest lastActivityAt, then alphabetical",
  );
  assert.match(NEXT_SIDEBAR_COLLAPSE_CSS, /\.agent \.chip-need\s*\{[^}]*display:\s*inline-flex/, "collapsed sidebar keeps needs-you badge visible");
  assert.match(NEXT_SIDEBAR_COLLAPSE_CSS, /\.agent:has\(\.chip-need\) \.count\s*\{\s*display:\s*none/, "needs-you badge takes priority over unread count when collapsed");
});

test("sizeChatComposer expands when wrapped placeholder overflows clientHeight", () => {
  const sizeChatComposer = pageFunction("sizeChatComposer", {}) as (input: { value: string; scrollHeight: number; clientHeight: number; style: { height: string } }) => void;
  const wrapped = { value: "", scrollHeight: 64, clientHeight: 42, style: { height: "" } };
  sizeChatComposer(wrapped);
  assert.equal(wrapped.style.height, "64px");
  const single = { value: "", scrollHeight: 42, clientHeight: 42, style: { height: "64px" } };
  sizeChatComposer(single);
  assert.equal(single.style.height, "");
});

test("NEXT_PAGE includes unified control tokens and custom select chevron primitives", () => {
  for (const html of [NEXT_PAGE("en"), NEXT_PAGE("zh")]) {
    assert.match(html, /--ctrl-sm:\s*30px/);
    assert.match(html, /--ctrl-md:\s*34px/);
    assert.match(html, /--ctrl-lg:\s*44px/);
    assert.match(html, /--ctrl-select-pr:\s*28px/);
    assert.match(html, /appearance:\s*none/);
    assert.ok(html.includes(".setting > .acts:has(> label)"));
    assert.match(html, /\.files \.report \{[^}]*max-height:\s*none/);
  }
});

test("a redraw while the person reads inside an open fold keeps them there, reading, and opens only that fold (INV-2821)", () => {
  // A small laid-out page: a message is 200 px, a fold's line 40 px and each step inside an open fold 30 px; the view shows 300 px.
  type Box = { tag: string; cls: string; text: string; kids: Box[]; children: Box[]; childNodes: Box[]; dataset: Record<string, string>; open: boolean; parentNode: Box | null;
    style: Record<string, string>; className: string; appendChild(kid: Box): void; addEventListener(): void; setAttribute(): void; getBoundingClientRect(): { top: number; bottom: number } };
  const height = (node: Box): number => node.tag === "summary" ? 40 : node.tag === "li" ? 30
    : node.tag === "details" ? 40 + (node.open ? node.kids.filter(kid => kid.tag !== "summary").reduce((sum, kid) => sum + height(kid), 0) : 0)
    : node.tag === "div" && node.kids.length === 0 ? 200 : node.tag === "div" || node.tag === "ul" ? node.kids.reduce((sum, kid) => sum + height(kid), 0) : 0;
  let scrollTop = 0;
  const box = (tag: string, cls = "", text = ""): Box => {
    const kids: Box[] = [];
    const node: Box = { tag, cls, text, kids, children: kids, childNodes: kids, dataset: {}, open: false, parentNode: null, style: {}, className: cls,
      appendChild(kid) { kids.push(kid); kid.parentNode = node; }, addEventListener() {}, setAttribute() {},
      getBoundingClientRect() {
        const siblings = node.parentNode ? node.parentNode.kids : [node], at = siblings.indexOf(node);
        const top = siblings.slice(0, at).reduce((sum, kid) => sum + height(kid), 0) - scrollTop;
        return { top, bottom: top + height(node) };
      } };
    return node;
  };
  const all = (node: Box): Box[] => node.kids.flatMap(kid => [kid, ...all(kid)]);
  const root = box("view");
  const view = Object.defineProperties(root, Object.getOwnPropertyDescriptors({ // the accessors themselves, not their values
    clientHeight: 300,
    get scrollHeight() { const thread = root.kids[0]; return Math.max(300, thread ? height(thread) + (parseInt(thread.style.paddingBottom || "0", 10) || 0) : 0); },
    get scrollTop() { return scrollTop; },
    set scrollTop(value: number) { scrollTop = Math.min(Math.max(0, value), Math.max(0, view.scrollHeight - 300)); },
    getBoundingClientRect: () => ({ top: 0, bottom: 300 }),
    replaceChildren() { root.kids.length = 0; },
    contains: (node: Box) => all(root).includes(node),
    querySelector: (sel: string) => sel === ".thread" ? root.kids.find(kid => kid.cls === "thread") ?? null : null,
    querySelectorAll: (sel: string) => sel === "details[open] > summary" ? all(root).filter(node => node.tag === "summary" && node.parentNode?.tag === "details" && node.parentNode.open)
      : sel === "details > summary" ? all(root).filter(node => node.tag === "summary" && node.parentNode?.tag === "details") : [],
  })) as Box & { clientHeight: number; scrollTop: number; readonly scrollHeight: number; replaceChildren(): void };
  const step = (id: string) => ({ name: "bash", detail: "ls", turnId: "t1", toolUseId: id });
  const steps = (from: number, n: number) => Array.from({ length: n }, (_, i) => step("c" + (from + i)));
  const said = (id: string, role = "assistant") => ({ kind: "text", role, text: id, messageId: id, turnId: "t1", at: "2026-12-21T10:00:00Z" });
  // One turn: three steps, then what it told the person, then ten more steps, then its reply. Its two folds are two.
  const entries: unknown[] = [said("ask", "user"), { kind: "tools", turnId: "t1", tools: steps(1, 3) }, { ...said("told"), told: true }, said("more"), { kind: "tools", turnId: "t1", tools: steps(4, 10) }, said("reply")];
  const next = { view: "chat", drawn: "", atEnd: true, scrollTop: 0, agents: { ada: { id: "ada", name: "Ada" } }, mine: [] as unknown[], keptView: null as unknown };
  const chat = { agentId: "ada", conversation: "main", loadedFor: "ada", jump: true, find: "", focus: "", anchor: null, live: null, liveSurfaces: {}, entries, unread: [] as unknown[] };
  const chatScroll = { mode: "follow", anchor: null as unknown, hand: false, left: false, older: "" };
  const none = () => null, empty = () => [], among = () => ({ before: empty, rest: empty });
  const body = { tagName: "BODY", dataset: { view: "chat" } };
  const globals: Record<string, unknown> = {
    next, chat, chatScroll, settings: { pane: "" }, store: { ui: { forms: {}, press: null } }, Math, Array, JSON, Date, String, Object, Set, Map, parseInt,
    document: { activeElement: null, body, createTextNode: (text: string) => box("#text", "", text) },
    $: (id: string) => id === "view" ? view : null, el: box, t: (key: string) => key, tCount: (key: string, n: number) => `${key}(${n})`, clip: (text: string) => text,
    chatTarget: () => "ada/main", entryKey: (entry: { messageId: string }) => "m:" + entry.messageId, bubble: (entry: { text: string }) => box("div", "msg", entry.text),
    topicsOf: none, renderReplyTo: none, placeDock: none, needDock: none, heldLines: empty, planIsMine: () => false, setupCard: none, askedList: none, olderTopicsButton: none,
    receiptsAmong: among, deliveredAmong: among, topicsBetween: among, owedWork: empty, unreadBubbles: none, focusTopic: () => false, focusAnchor: () => false,
    questionWaits: () => false, noteChatJumpEntries: none, renderChatJump: none,
    renderView: (v: unknown) => { page.measureChatPlace!(v); view.replaceChildren(); page.renderThread!(v); }, // renderView → renderChat → renderThread
  };
  const page = pageFunctions(["render", "measureChatPlace", "renderThread", "drawEntries", "eachEntryWithLatestRoutineCards", "drawnSaid", "consentHistory", "stepsFold", "stepLine", "stepsAt", "stepsKey", "stepsOrigin", "stepLooks", "stepWhole", "workedFor",
    "keepEdits", "restoreEdits", "foldKey", "eachField", "chatIsAtEnd", "syncChatScrollMode", "jumpAnchorKey", "jumpAnchors", "captureJumpPlace", "restoreJumpPlace", "scrollToEnd", "chatSent", "chatStay", "chatHand", "chatScrolled", "chatOlder", "chatHoldsEnd", "keepChatEnd"], globals);
  const folds = () => root.kids[0]!.kids.filter(kid => kid.cls === "fold");

  page.render!();
  assert.deepEqual(folds().map(fold => fold.dataset.foldKey), ["steps:main:t1:c1", "steps:main:t1:c4"], "a fold is named by its first step, so one turn's folds are two");
  assert.deepEqual([chatScroll.mode, view.scrollTop], ["follow", view.scrollHeight - 300]);
  // The person opens the second fold and scrolls up into it: its line is above the view's top edge, its steps fill the view.
  folds()[1]!.open = true;
  view.scrollTop = folds()[1]!.getBoundingClientRect().top + view.scrollTop + 60;
  const reading = view.scrollTop;
  page.syncChatScrollMode!(view); // the scroll event
  assert.equal(chatScroll.mode, "reading");
  // Something arrives that redraws the page and changes nothing above them: they stay on the same step, reading, with that fold alone open.
  // Before, the place was set on the folds drawn closed: the end, which then read as following, and the next redraw kept them there.
  page.render!();
  assert.deepEqual(folds().map(fold => fold.open), [false, true], "the fold they opened is open again, and only that one");
  assert.deepEqual([view.scrollTop, folds()[1]!.getBoundingClientRect().top, chatScroll.mode, next.atEnd], [reading, -60, "reading", false], "still on the step they were reading, not following the end");
  // A new message under them leaves them there too.
  entries.push(said("later"));
  page.render!();
  assert.deepEqual([view.scrollTop, chatScroll.mode, folds()[1]!.open], [reading, "reading", true]);
  // Following the end with the fold open, the end is the open layout's end.
  page.scrollToEnd!(view);
  entries.push(said("last"));
  page.render!();
  assert.deepEqual([view.scrollTop, chatScroll.mode], [view.scrollHeight - 300, "follow"]);

  // INV-3544: a message was sent and its read has not come back. The next draw owes a jump to the end.
  const scrolled = () => { page.syncChatScrollMode!(view); page.chatScrolled!(); }; // the scroll event
  const wheelTo = (top: number) => { view.scrollTop = top; page.chatHand!({ type: "wheel", deltaY: -100, target: folds()[0] }); scrolled(); }; // the browser scrolls first
  const owe = () => { page.chatSent!(); chat.jump = true; };
  // Scrolled up by hand meanwhile: they stay there when it does.
  owe(); wheelTo(100); page.render!();
  assert.deepEqual([view.scrollTop, chatScroll.mode], [100, "reading"], "the read coming back does not move somebody who scrolled up");
  // Sent from up in the thread, and nobody touched it: a scroll of the page's own, or a press on the composer or on a card, is no scroll of theirs.
  owe(); page.chatHand!({ type: "pointerdown", target: folds()[0] }); page.chatHand!({ type: "keydown", key: "ArrowUp", target: { tagName: "TEXTAREA" } }); page.chatHand!({ type: "wheel", deltaY: 40, target: folds()[0] }); view.scrollTop = 60; scrolled();
  page.render!();
  assert.deepEqual([view.scrollTop, chatScroll.mode], [view.scrollHeight - 300, "follow"], "what they sent is brought into view");
  // By the scroll bar and by the keyboard it is theirs.
  for (const event of [{ type: "pointerdown", target: view }, { type: "keydown", key: "PageUp", target: body }, { type: "keydown", key: " ", shiftKey: true, target: body }]) {
    page.scrollToEnd!(view); owe(); page.chatHand!(event); view.scrollTop = 100; scrolled(); page.render!();
    assert.equal(view.scrollTop, 100, event.type);
  }
  // Brought to a topic by a link while a jump was owed: the redraw after it leaves them at the topic.
  owe(); globals.focusTopic = () => { view.scrollTop = 120; return true; }; page.render!();
  globals.focusTopic = () => false; page.render!();
  assert.equal(view.scrollTop, 120, "a topic somebody was brought to is not left by the next redraw");
  assert.equal(chatScroll.left, true, "nor by the answer to what they sent before it, which comes after");
  // A key pressed elsewhere on the page (Space on a button that opens the right side), Space down, and a scroll of another page are none of theirs.
  for (const event of [{ type: "keydown", key: " ", shiftKey: true, target: { tagName: "BUTTON" } }, { type: "keydown", key: " ", target: body }]) {
    owe(); page.chatHand!(event); assert.equal(chatScroll.hand, false, JSON.stringify(event));
  }
  owe(); next.view = "work"; page.chatHand!({ type: "wheel", deltaY: -100, target: folds()[0] }); assert.equal(chatScroll.hand, false);
  chatScroll.hand = true; view.scrollTop = 40; scrolled();
  assert.deepEqual([chatScroll.left, chat.jump], [false, true], "scrolling the list of work is not reading the conversation");
  next.view = "chat"; chat.jump = false;

  // Older messages read in above (INV-3544): the steps at the top edge were cut by the length of the read and are other steps now; the message on screen stays.
  entries.splice(0, 1); view.scrollTop = 0; page.syncChatScrollMode!(view, "reading"); page.render!(); view.scrollTop = 0; page.syncChatScrollMode!(view, "reading");
  const told = () => all(root).filter(node => node.dataset.entryKey === "m:told")[0]!.getBoundingClientRect().top, before = told();
  (entries[0] as { tools: unknown[] }).tools.unshift(step("c0")); entries.unshift(said("older-ask", "user"), said("older"));
  page.render!();
  assert.deepEqual([told(), view.scrollTop > 0], [before, true], "what they were reading is where it was");

  // Asked for from the very end (INV-3896). The end is drawn with the message its top edge would cut scrolled out, and that is another one with more above it.
  const topOf = (id: string) => all(root).filter(node => node.dataset.entryKey === "m:" + id)[0]!.getBoundingClientRect().top;
  const older = (n: number) => { for (let i = 0; i < n; i++) entries.unshift(said(`read-${n}-${i}`)); };
  globals.earlierRow = () => box("li"); // the button that asks for them takes room above the first message, and is gone once they are read
  const fold = { kind: "tools", turnId: "t1", tools: steps(1, 3) };
  for (const shown of [[said("end"), fold], [fold, said("end")]]) {
    entries.splice(0, entries.length, { kind: "trigger", skipped: 9 }, ...shown);
    page.scrollToEnd!(view); page.render!();
    const stood = topOf("end");
    page.chatOlder!(); page.render!(); // drawn once more before they are read
    entries.shift(); older(9);
    for (const _ of [1, 2, 3]) { page.render!(); assert.deepEqual([topOf("end"), chatScroll.mode], [stood, "follow"], "what stood at the end stays there, on every draw after"); }
    entries.push(said("new")); page.render!();
    assert.deepEqual([view.scrollTop, chatScroll.mode, chatScroll.older], [view.scrollHeight - 300, "follow", ""], "a new message at the end is followed");
    // Scrolled up after it, they are reading, and coming back to the end is following it again.
    page.chatOlder!(); wheelTo(100); page.render!();
    assert.deepEqual([view.scrollTop, chatScroll.mode, chatScroll.older], [100, "reading", ""]);
  }

  // A little way up from an end with room made under it (INV-3946): the room goes with the old drawing, and they are held by it.
  entries.splice(0, entries.length, said("one"), { kind: "tools", turnId: "t1", tools: steps(1, 3) }, said("two"), { kind: "tools", turnId: "t1", tools: steps(4, 3) }); // 480 px: the edge cuts 20 px of the first
  page.render!(); page.scrollToEnd!(view);
  for (const live of [{ text: "working" }, null, { text: "working" }, null]) {
    Object.assign(chat, { live });
    page.scrollToEnd!(view);
    assert.deepEqual([view.scrollTop, root.kids[0]!.style.paddingBottom || ""], [180, ""], "a tool pause must not change the bottom edge");
  }
  root.kids[0]!.style.paddingBottom = "90px"; view.scrollTop = view.scrollHeight; view.scrollTop -= 85; page.syncChatScrollMode!(view);
  const place = topOf("two");
  for (const _ of [1, 2, 3]) { page.render!(); assert.deepEqual([topOf("two"), chatScroll.mode], [place, "reading"], "no redraw moves them, nor takes them for somebody at the end"); }
  entries.push(said("three"), said("four")); page.render!();
  assert.deepEqual([topOf("two"), root.kids[0]!.style.paddingBottom || ""], [place, ""], "with more under them there is no need of the room");
});

test("a card pressed in the conversation is where the person is while the right side opens; a press outside it says nothing of that (INV-3544)", () => {
  const box = { getBoundingClientRect: () => ({ top: 10, bottom: 50 }) }, outside = { getBoundingClientRect: () => ({ top: 10, bottom: 50 }) };
  for (const [pressed, stays] of [[box, 1], [outside, 0]] as const) {
    let stayed = 0;
    const view = { scrollTop: 0, getBoundingClientRect: () => ({ top: 0, bottom: 300 }), contains: (node: unknown) => node === box, querySelectorAll: () => [box] };
    const holdMiddle = pageFunction("holdMiddle", { next: { view: "chat" }, chatScroll: { mode: "reading" }, $: () => view, document: { activeElement: pressed }, Array, chatStay: () => { stayed++; } });
    assert.equal(typeof holdMiddle(), "function"); assert.equal(stayed, stays);
  }
});

test("a topic is read by what is said in it: older messages read into it leave the line on screen where it was (INV-3544)", () => {
  type Node = { dataset: Record<string, string>; y: number; h: number; children?: Node[]; querySelectorAll?: () => Node[]; getBoundingClientRect(): { top: number; bottom: number } };
  const view = { scrollTop: 100, getBoundingClientRect: () => ({ top: 0, bottom: 300 }), querySelector: () => thread };
  const node = (dataset: Record<string, string>, y: number, h: number, kids: Node[] = []): Node => ({ dataset, y, h, children: kids, querySelectorAll: () => kids, getBoundingClientRect: () => ({ top: y - view.scrollTop, bottom: y + h - view.scrollTop }) });
  const draw = (older: number) => ({ children: [node({ topic: "t" }, 80, 400 + older, [...(older ? [node({ entryKey: "m:old" }, 100, older)] : []), node({ entryKey: "m:a" }, 100 + older, 200)])] });
  let thread = draw(0);
  const page = pageFunctions(["jumpAnchorKey", "jumpAnchors", "captureJumpPlace", "restoreJumpPlace"], { chatTarget: () => "ada/main", Array, Math });
  const saved = page.captureJumpPlace!(view);
  thread = draw(500); page.restoreJumpPlace!(view, saved);
  assert.equal(view.scrollTop, 600);
});

test("a press that brings the person somewhere while their message is still being sent is not undone when its answer comes (INV-3544)", async () => {
  const f = chatComposerTest();
  f.input.value = "hello";
  const sending = f.press(); await f.settle();
  vm.runInContext("chatStay()", f.context); // a topic or a message opened, a card pressed
  f.posts[0]!.accept(); await sending;
  assert.deepEqual([f.chat.jump, f.loaded.length], [false, 1]);
  f.input.value = "again";
  const next = f.press(); await f.settle(); f.posts[1]!.accept(); await next;
  assert.equal(f.chat.jump, true, "the next message is brought into view as ever");
});

test("scrolling up while a message is still being sent keeps the reader there; otherwise the end is shown (INV-3544)", async () => {
  for (const [scrolls, jump] of [[true, false], [false, true]] as const) {
    const f = chatComposerTest(), view = { scrollTop: 900, contains: () => true }, nodeOf = f.context.$ as (id: string) => unknown;
    f.context.$ = (id: string) => (id === "view" ? view : nodeOf(id));
    f.input.value = "hello";
    const sending = f.press(); await f.settle();
    if (scrolls) { view.scrollTop = 200; vm.runInContext("chatHand", f.context)({ type: "wheel", deltaY: -100, target: {} }); vm.runInContext("chatScroll.mode = 'reading'; chatScrolled()", f.context); }
    f.posts[0]!.accept(); await sending;
    assert.deepEqual([f.chat.jump, f.loaded.length], [jump, 1]);
  }
});

test("unified chatScroll state machine: ResizeObserver obeys reading mode, scrollToEnd sets follow, and step folds get unique foldKeys", () => {
  const scrollState = { mode: "follow", anchor: null as unknown };
  const nextState = { view: "chat", atEnd: true };
  let resizeCb: (() => void) | null = null;
  let scrollTop = 400;
  const view = {
    scrollHeight: 2000,
    clientHeight: 600,
    style: { overflowAnchor: "" },
    get scrollTop() { return scrollTop; },
    set scrollTop(v: number) { scrollTop = v; },
    addEventListener: () => {},
    querySelector: () => null,
  };
  const chatIsAtEnd = pageFunction("chatIsAtEnd", {}) as (v: typeof view) => boolean;
  const syncChatScrollMode = pageFunction("syncChatScrollMode", { chatScroll: scrollState, chatIsAtEnd, next: nextState }) as (v: typeof view, force?: string) => void;
  const FakeRO = class { constructor(cb: () => void) { resizeCb = cb; } observe() {} };
  const dockStart = pageFunction("dockStart", {
    $: (id: string) => (id === "view" ? view : null),
    chatScroll: scrollState,
    syncChatScrollMode,
    next: nextState,
    ResizeObserver: FakeRO,
    window: { ResizeObserver: FakeRO },
    document: { addEventListener: () => {} },
    foldDock: () => {},
  }) as () => void;

  dockStart();
  assert.equal(scrollState.mode, "follow");
  // Switch to reading mode (e.g. from focusAnchor or scrolling up): ResizeObserver must NOT snap back to bottom.
  syncChatScrollMode(view, "reading");
  assert.equal(scrollState.mode, "reading");
  assert.equal(nextState.atEnd, false);
  assert.equal(view.style.overflowAnchor, "");
  resizeCb!();
  assert.equal(scrollTop, 400, "ResizeObserver must not hijack scroll when chatScroll.mode === reading");

  // scrollToEnd switches back to follow mode cleanly.
  const scrollToEnd = pageFunction("scrollToEnd", { syncChatScrollMode }) as (v: typeof view) => void;
  scrollToEnd(view);
  assert.equal(scrollState.mode, "follow");
  assert.equal(nextState.atEnd, true);
  assert.equal(scrollTop, 2000);

  // Two step folds with identical summary text still get distinct data-fold-key values.
  const drawn = fakeEl("div");
  const drawEntries = pageFunction("drawEntries", {
    chat: { agentId: "ada", conversation: "main" },
    next: { agents: { ada: { id: "ada", name: "Ada" } } },
    el: fakeEl,
    workedFor: () => "2s",
    t: (key: string) => key,
    tCount: (_k: string, n: number) => `${n} steps`,
    clip: (s: string) => s,
    fold: pageFunction("fold", { el: fakeEl, document: { createTextNode: (t: string) => fakeEl("#text", "", t) } }),
    drawnSaid: (e: { text: string }) => fakeEl("div", "msg", e.text),
    questionWaits: () => false,
  }) as (target: Fake, entries: unknown[], between: null, conv: string) => void;

  drawEntries(drawn, [
    { kind: "tools", turnId: "t-1", at: "2026-12-06T10:00:00Z", tools: [{ name: "bash", detail: "ls", turnId: "t-1", toolUseId: "c1" }] },
    { kind: "text", role: "assistant", text: "first", at: "2026-12-06T10:00:02Z" },
    { kind: "tools", turnId: "t-2", at: "2026-12-06T10:01:00Z", tools: [{ name: "bash", detail: "pwd", turnId: "t-2", toolUseId: "c2" }] },
    { kind: "text", role: "assistant", text: "second", at: "2026-12-06T10:01:02Z" },
  ], null, "main");
  const folds = drawn.kids.filter(k => k.cls === "fold");
  assert.equal(folds.length, 2);
  assert.equal(folds[0]!.dataset.foldKey, "steps:main:t-1:c1");
  assert.equal(folds[1]!.dataset.foldKey, "steps:main:t-2:c2");
  assert.notEqual(folds[0]!.dataset.foldKey, folds[1]!.dataset.foldKey);
});

test("streaming text deltas and tool_start status updates patch live bubble/bar in place with rAF coalescing and zero full render()", () => {
  let fullRenders = 0;
  let scrollEnds = 0;
  let jumpUpdates = 0;
  let rafSeq = 0;
  const rafQueue = new Map<number, () => void>();

  type LiveEl = {
    cls: string;
    textContent: string;
    dataset: Record<string, string>;
    parentNode: LiveEl | null;
    children: LiveEl[];
    querySelector: (sel: string) => LiveEl | null;
    replaceChild: (nextNode: LiveEl, oldNode: LiveEl) => void;
    insertBefore: (nextNode: LiveEl, ref: LiveEl | null) => void;
    appendChild: (nextNode: LiveEl) => void;
    removeChild: (oldNode: LiveEl) => void;
  };
  const makeNode = (cls: string, text = "", dataset: Record<string, string> = {}): LiveEl => {
    const node: LiveEl = {
      cls, textContent: text, dataset, parentNode: null, children: [],
      querySelector(sel: string): LiveEl | null {
        for (const c of node.children) {
          if (sel === ".thread" && c.cls === "thread") return c;
          if (sel === "[data-live-bar]" && c.dataset.liveBar) return c;
          if (sel === "[data-live-bubble]" && c.dataset.liveBubble) return c;
          if (sel === ".live-text" && c.cls === "live-text") return c;
          if (sel === "[data-queued]" && c.dataset.queued) return c;
          const nested = c.querySelector(sel);
          if (nested) return nested;
        }
        return null;
      },
      replaceChild(nextNode: LiveEl, oldNode: LiveEl) {
        const i = node.children.indexOf(oldNode);
        if (i >= 0) { oldNode.parentNode = null; nextNode.parentNode = node; node.children[i] = nextNode; }
      },
      insertBefore(nextNode: LiveEl, ref: LiveEl | null) {
        nextNode.parentNode = node;
        const i = ref ? node.children.indexOf(ref) : -1;
        if (i >= 0) node.children.splice(i, 0, nextNode); else node.children.push(nextNode);
      },
      appendChild(nextNode: LiveEl) { node.insertBefore(nextNode, null); },
      removeChild(oldNode: LiveEl) {
        const i = node.children.indexOf(oldNode);
        if (i >= 0) { oldNode.parentNode = null; node.children.splice(i, 1); }
      },
    };
    return node;
  };

  const view = makeNode("view");
  const thread = makeNode("thread");
  const earlierMsg = makeNode("msg", "Earlier message the user is selecting");
  const liveBar = makeNode("livebar", "", { liveBar: "1" });
  const liveText = makeNode("live-text", "Working...");
  liveBar.insertBefore(liveText, null);
  thread.insertBefore(earlierMsg, null);
  view.insertBefore(thread, null);

  // The message just sent, not in the record yet: the full draw puts it after the words as they come (renderThread, unreadBubbles).
  const chatState = { agentId: "ada", conversation: "main", find: "", entries: [] as unknown[], live: { text: "", doing: "" }, liveSurfaces: {}, pendingSendNow: new Map(),
    unread: [{ kind: "text", role: "user", sending: true, text: "and the totals?" }] };
  const unreadBubbles = pageFunction("unreadBubbles", { chat: chatState, bubble: (e: { text: string }) => makeNode("msg-me", e.text), t: (k: string) => k }) as (thread: LiveEl, agent: unknown) => void;
  unreadBubbles(thread, { name: "Ada" });
  const sending = thread.children[1]!;
  thread.insertBefore(liveBar, null);
  const nextState = { view: "chat", atEnd: true, agents: { ada: { id: "ada", name: "Ada" } } };
  const scrollState = { mode: "follow", anchor: null };

  const ctx = vm.createContext({
    $: (id: string) => (id === "view" ? view : null),
    next: nextState,
    chat: chatState,
    chatScroll: scrollState,
    ownTurn: () => true,
    t: (k: string, v?: Record<string, string>) => (v?.step !== undefined ? tr(k, "en", v) : k), // a step is said as going on (INV-2568)
    stoppingLine: () => "Stopping...", chatStopping: () => false, // nobody pressed Stop in this test (the press is the store's, next-store-ui.ts)
    bubble: (e: { text: string }) => makeNode("msg", e.text),
    scrollToEnd: () => { scrollEnds++; },
    renderChatJump: () => { jumpUpdates++; },
    render: () => { fullRenders++; },
    loadThread: () => {},
    topicEvent: () => {},
    noteSent: () => {},
    chatTarget: () => "ada/main",
    window: {
      requestAnimationFrame: (cb: () => void) => { const id = ++rafSeq; rafQueue.set(id, cb); return id; },
      cancelAnimationFrame: (id: number) => { rafQueue.delete(id); },
    },
  });
  vm.runInContext(
    [
      pageFunction("liveBarText", {}).toString(),
      "var livePatchFrame = 0;",
      pageFunction("cancelLivePatch", {}).toString(),
      pageFunction("patchLiveInPlace", {}).toString(),
      pageFunction("flushLivePatch", {}).toString(),
      pageFunction("scheduleLivePatch", {}).toString(),
      pageFunction("applyChatEvent", {}).toString(),
    ].join("\n"),
    ctx,
  );
  const apply = ctx.applyChatEvent as (ev: Record<string, unknown>) => void;

  // 1. Rapid streaming text deltas coalesce into 1 rAF and patch live bubble in place without full render() or touching earlierMsg
  apply({ agentId: "ada", conversation: "main", type: "text", delta: "Hello " });
  apply({ agentId: "ada", conversation: "main", type: "text", delta: "world!" });
  assert.equal(rafQueue.size, 1, "multiple text deltas in one frame coalesce into a single rAF");
  assert.equal(fullRenders, 0, "no full render() during streaming text deltas");
  for (const [, cb] of [...rafQueue.entries()]) { rafQueue.clear(); cb(); }
  assert.equal(fullRenders, 0, "in-place patch avoids full render()");
  assert.equal(thread.children[0], earlierMsg, "earlier message DOM node is untouched (preserves user text selection)");
  assert.equal(thread.querySelector("[data-live-bubble]")?.textContent, "Hello world!");
  assert.deepEqual(thread.children.map(node => node.textContent), ["Earlier message the user is selecting", "Hello world!", "and the totals?", ""],
    "the first words come above the message just sent, where the full draw puts them (INV-2821)");
  assert.equal(thread.children[2], sending);
  assert.equal(scrollEnds, 1, "follow mode scrolls to end after in-place patch");

  // 2. tool_start with no text to flush updates livebar in place without full render() and respects reading mode
  chatState.live.text = "";
  scrollState.mode = "reading";
  apply({ agentId: "ada", conversation: "main", type: "tool_start", tool: "bash", phrase: { en: "Running bash" } });
  assert.equal(fullRenders, 0, "livebar-only tool_start patches in place without full render()");
  assert.equal(liveText.textContent, "Running bash…");
  assert.equal(scrollEnds, 1, "reading mode must not snap to end on livebar patch");
  assert.equal(jumpUpdates, 1, "reading mode updates jump bar");
});

test("the chat view is entered in one place, which reads what the open conversation missed while another view was shown (INV-2841)", () => {
  // What enterChat does is next-chat-sync.test.ts's; here, that no path of the page shows the chat view around it.
  const script = pageScripts(NEXT_PAGE("en")).sort((a, b) => b.length - a.length)[0]!;
  const sets = [...script.matchAll(/next\.view\s*=\s*([^=;]+);/g)].map(match => match[1]!.trim());
  assert.deepEqual(sets.sort(), ['"chat"', "view"], "only enterChat sets it to chat; selectView sets the other views");
  const calls: string[] = [];
  const next = { view: "work" }, settings = { pane: "" };
  const selectView = pageFunction("selectView", { next, settings, settingsPane: () => "", boxById: () => null, workFiles: {}, enterChat: () => { calls.push("enter"); next.view = "chat"; } });
  selectView("chat");
  assert.deepEqual([calls, next.view], [["enter"], "chat"], "the navigation, the address and a click on an agent come back through it");
  selectView("inbox");
  assert.deepEqual([calls, next.view], [["enter"], "inbox"]);
  for (const name of ["showConversation", "chatStart", "renderView"]) {
    const start = script.indexOf(`function ${name}(`);
    assert.ok(start >= 0 && script.slice(start, script.indexOf("\nfunction ", start + 1)).includes("enterChat()"), `${name} comes back through it`);
  }
});

test("the page words a title the host composed in its own language; a title that is somebody's own words shows as it is (INV-2883)", () => {
  const zh = titleOf("zh"), en = titleOf("en");
  const consent = { title: "Allow or refuse: Ada wants to run a command in the box", titleParts: { code: "approval", who: "Ada", what: "run a command in the box", phrase: { en: "Run a command: ls", zh: "运行命令：ls" } } };
  assert.equal(zh(consent), "允许或拒绝：Ada 想要运行命令：ls", "a consent says what it asks in the host's own phrase, as its card does");
  assert.equal(en(consent), consent.title, "English is the host's, unchanged");
  // An approval recorded without a sentence of its own (one asked before the producer had one) shows the action as the host wrote it, as its card does.
  const bare = { title: "Allow or refuse: Poppy wants to approve shop.example's operation exc_1", titleParts: { code: "approval", who: "Poppy", what: "approve shop.example's operation exc_1" } };
  assert.equal(zh(bare), "允许或拒绝：Poppy 想要 approve shop.example's operation exc_1");
  assert.equal(zh({ ...bare, titleParts: { ...bare.titleParts, phrase: { en: "approve shop.example's operation exc_1", zh: "批准 shop.example 的操作 exc_1" } } }), "允许或拒绝：Poppy 想要批准 shop.example 的操作 exc_1", "the producer's own phrase words it");
  const draft = { title: "Approve or refuse: Ada's email to bob@x.com", titleParts: { code: "outbox", who: "Ada", kind: "email", where: "bob@x.com" } };
  assert.equal(zh(draft), "批准或拒绝：Ada 的邮件，发给 bob@x.com", "a draft's kind is worded, the target is as it is");
  assert.equal(en(draft), draft.title);
  // A count's plural is English's alone.
  const failed = (n: number) => ({ title: "", titleParts: { code: "retry", kind: "routine", n, what: "nightly" } });
  assert.deepEqual([zh(failed(3)), en(failed(3)), en(failed(1))], ["重试或忽略：定时任务失败了 3 次：nightly", "Retry or dismiss: routine failed 3 times: nightly", "Retry or dismiss: routine failed 1 time: nightly"]);
  // The words the host gives are what is shown, whatever they hold: a task titled "{who}" is not filled in.
  assert.equal(zh({ title: "", titleParts: { code: "stop-or-keep", title: "{who} 清理 $&" } }), "停掉或留着：{who} 清理 $&");
  // What is nobody's but the person's own, or a code a newer host sent that this page lacks, is shown as it came; a stalled routine's has its own.
  assert.equal(zh({ title: "登录供应商后台，下载十月发票" }), "登录供应商后台，下载十月发票");
  assert.equal(zh({ title: "Disk at 97%", titleParts: { code: "from-a-newer-host" } }), "Disk at 97%");
  assert.equal(titleOf("zh", () => "定时任务没有在运行")({ title: "Routine Watch is not running", titleParts: { code: "box-update" }, stall: { name: "Watch" } }), "定时任务没有在运行");

  // A row draws it: the zh sentence, not the server's English, in the inbox row, the held line and the sidebar list.
  type Fake = { text: string; kids: Fake[]; childNodes: Fake[]; appendChild(kid: Fake): void; addEventListener(): void };
  const el = (_tag: string, _cls = "", text = ""): Fake => { const kids: Fake[] = [], node: Fake = { text, kids, childNodes: kids, appendChild(kid) { kids.push(kid); }, addEventListener() {} }; return node; };
  const row = pageFunction("inboxRow", { reminderEnds: () => {},
    el, t: (key: string) => key, itemTitle: zh, owedText: () => "", initial: (text: string) => text.slice(0, 1), isTask: () => false, failed: () => {}, settle: () => {}, postJson: () => Promise.resolve({}),
    inboxPlace: () => null, next: { rows: [] }, nextNeedOf: () => null, needActs: () => {}, resultActs: () => {},
  }) as (item: unknown) => Fake;
  const drawn = row({ kind: "secret", ref: "MODE", with: "Ada", title: "Give Ada the setting MODE", titleParts: { code: "setting", who: "Ada", id: "MODE" } });
  assert.equal(drawn.kids[0]!.kids[1]!.kids[0]!.text, "给 Ada 填写设置项 MODE", "the row's title");
  assert.equal(drawn.kids[0]!.kids[0]!.text, "A", "its initial is the agent's");
  assert.equal(row({ kind: "exception", ref: "x", title: "Disk at 97%" }).kids[0]!.kids[0]!.text, "D", "with no agent, the first letter of the title it shows");
});

test("a reply that did not reach its chat: its row is settled by the person it answers, and an Admin who is not that person is shown only that it failed (INV-2849)", async () => {
  const t = (key: string, values?: Record<string, unknown>) => key + (values ? `(${Object.values(values).join("|")})` : "");
  const reply = { id: "owed", at: "2026-12-10T12:00:00.000Z", fate: "unknown", where: "feishu:room", error: "The send was not confirmed: vendor 502" };
  const calls: unknown[] = [], settled: string[] = [];
  const getJson = (path: string) => { calls.push(["GET", path]); return Promise.resolve({ reply: { token: "tok-1", content: "The answer" } }); };
  const postJson = (path: string, body: unknown) => { calls.push(["POST", path, body]); return Promise.resolve({}); };
  const readReply = pageFunction("readReply", { getJson, encodeURIComponent });
  const settleReply = pageFunction("settleReply", { readReply, postJson });
  // `shown`: what the page is showing — the "Needs you" list, or a conversation's thread with these entries.
  const draw = (standing: string, shown: { view: string; conversation?: string; entries?: unknown[] } = { view: "mine" }) => {
    const node = fakeEl("div"), acts = fakeEl("span"), under = fakeEl("div");
    const unsentReplyActs = pageFunction("unsentReplyActs", { el: fakeEl, t, agoText: () => "3 min ago", failed: (error: unknown) => { throw error; }, readReply, settleReply, settle: (_node: unknown, text: string) => { settled.push(text); },
      next: { view: shown.view }, chat: { agentId: "ada", conversation: shown.conversation ?? "main", entries: shown.entries ?? [] } });
    unsentReplyActs({ kind: "undeliverable", ref: "reply:owed", agentId: "ada", at: { agentId: "ada", conversation: "main", message: "m-1" }, reply: { ...reply, standing } }, node, acts, under);
    return { acts, under };
  };
  const tick = () => new Promise(resolve => setImmediate(resolve));

  const admin = draw("operational");
  assert.deepEqual(admin.under.kids.map(kid => kid.text), ["ui.next.reply.fate.unknown(3 min ago)", "The send was not confirmed: vendor 502"], "what failed, when, and the channel's words");
  assert.deepEqual(admin.acts.kids, [], "somebody else's reply: nothing to read it with, nothing to press");

  const fallen = draw("unowned");
  assert.equal(fallen.under.kids.at(-1)!.text, "ui.next.reply.unowned", "one that is nobody's says why it fell to an Admin");
  assert.deepEqual(fallen.acts.kids.map(kid => kid.text), ["ui.next.reply.show", "ui.next.reply.send", "ui.next.reply.discard"]);

  // No duplicate controls: with the reply's bubble on screen in this conversation, the strip's row points to it and the acts are on the bubble alone.
  const marked = [{ kind: "text", role: "assistant", undelivered: { id: "owed" } }];
  const pointer = draw("owner", { view: "chat", entries: marked });
  assert.deepEqual(pointer.acts.kids, [], "the two acts are on the bubble, not here as well");
  assert.equal(pointer.under.kids.at(-1)!.text, "ui.next.reply.onBubble");
  // Nobody is left without a way to act: where no bubble is shown, the row keeps the acts.
  for (const elsewhere of [{ view: "chat", entries: [] }, { view: "chat", conversation: "another-topic", entries: marked }, { view: "mine", entries: marked }]) {
    assert.equal(draw("owner", elsewhere).acts.kids.length, 3, `${elsewhere.view} ${elsewhere.conversation ?? "main"}: the bubble is not on screen`);
  }

  const owner = draw("owner");
  assert.deepEqual(owner.acts.kids.map(kid => kid.text), ["ui.next.reply.show", "ui.next.reply.send", "ui.next.reply.discard"]);
  owner.acts.kids[0]!.press!();
  await tick();
  assert.equal(owner.under.kids.at(-1)!.text, "The answer", "the reply's own words");
  owner.acts.kids[1]!.press!();
  await tick(); await tick();
  draw("owner").acts.kids[2]!.press!();
  await tick(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.filter(call => (call as unknown[])[0] === "POST"))), [
    ["POST", "/api/deliveries/recovery", { id: "owed", token: "tok-1", action: "send" }],
    ["POST", "/api/deliveries/recovery", { id: "owed", token: "tok-1", action: "discard" }],
  ], "each act reads the reply first and names it by the token it was given");
  assert.deepEqual(settled, ["ui.next.reply.sent", "ui.next.reply.discarded"]);
});

for (const locale of ["en", "zh"] as const) {
  test(`the reply's own bubble says it did not reach the chat, and is settled there by whoever may (INV-2849, ${locale})`, async () => {
    // The page's words, filled as the page fills them (a Latin name keeps its spaces inside a Chinese sentence).
    const { tr } = await import("../i18n/messages.ts");
    const t = (key: string, vars: Record<string, string | number> = {}) => tr(key, locale, vars);
    const posts: unknown[] = [];
    let reloaded = 0;
    const settleReply = (id: string, action: string) => { posts.push([id, action]); return Promise.resolve({}); };
    const undeliveredMark = pageFunction("undeliveredMark", { el: fakeEl, t, agoText: () => (locale === "zh" ? "3 分钟前" : "3 min ago"), settleReply, loadThread: () => { reloaded += 1; }, refreshSoon: () => {}, failed: (error: unknown) => { throw error; } }, locale);
    // The bubble: the page's own `bubble`, given an entry the server marked by the reply's id.
    const mark = { id: "owed", where: "feishu:oc_room", state: "unknown", at: "2026-12-10T12:00:00.000Z", error: "vendor 502", may: true };
    const bubble = pageFunction("bubble", {
      el: fakeEl, t, markdown: null, chat: { agentId: "ada", conversation: "main", expandedMsgs: {} }, next: { agents: {} }, undeliveredMark,
      messageTime: () => null, messageTools: () => fakeEl("div", "msg-tools"), handedFiles: () => fakeEl("div"), toldFile: () => [], doorMark: () => null, clip: (text: string) => text, openPanel: () => {},
    }, locale) as (entry: unknown) => Fake & { querySelectorAll?: unknown };
    const draw = (entry: Record<string, unknown>) => {
      const original = fakeEl;
      const withQuery = (tag: string, cls?: string, text?: string) => Object.assign(original(tag, cls, text), { querySelectorAll: () => [], insertBefore: () => {} });
      const drawer = pageFunction("bubble", {
        el: withQuery, t, markdown: null, chat: { agentId: "ada", conversation: "main", expandedMsgs: {} }, next: { agents: {} }, undeliveredMark,
        messageTime: () => null, messageTools: () => fakeEl("div", "msg-tools"), handedFiles: () => fakeEl("div"), toldFile: () => [], doorMark: () => null, clip: (text: string) => text, openPanel: () => {},
      }, locale) as (entry: unknown) => Fake;
      return drawer(entry);
    };
    void bubble;
    const said = { kind: "text", role: "assistant", text: "The answer", turnId: "turn-1" };

    const plain = draw(said);
    assert.equal(plain.dataset.undelivered, undefined, "a reply that went carries no mark");
    assert.equal(plain.kids.some(kid => kid.cls === "msg-unsent"), false);

    const owed = draw({ ...said, undelivered: mark });
    assert.equal(owed.dataset.undelivered, "owed", "the bubble is the reply's, by its id");
    const line = owed.kids.find(kid => kid.cls === "msg-unsent")!;
    assert.equal(line.dataset.state, "unknown");
    assert.equal(line.kids[0]!.text, locale === "zh" ? "没有确认送达 feishu:oc_room：对方可能收到了，也可能没有（3 分钟前）" : "Not confirmed delivered to feishu:oc_room: it may or may not have arrived (3 min ago)");
    assert.deepEqual(line.kids.slice(1).map(kid => kid.text), locale === "zh" ? ["重新发送", "放弃"] : ["Send again", "Discard"]);
    line.kids[1]!.press!();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([posts, reloaded], [[["owed", "send"]], 1], "pressed where it is read; the thread is read again and says what came of it");

    const others = draw({ ...said, undelivered: { ...mark, may: false } }).kids.find(kid => kid.cls === "msg-unsent")!;
    assert.equal(others.kids.length, 1, "anybody else reading the thread sees the mark, and nothing to press");

    const again = draw({ ...said, undelivered: { ...mark, state: "sent" } }).kids.find(kid => kid.cls === "msg-unsent")!;
    assert.equal(again.dataset.state, "sent");
    assert.equal(again.kids.length, 1, "once it is sent again there is nothing left to press");
    assert.equal(again.kids[0]!.text, locale === "zh" ? "先前没有送达 feishu:oc_room；已重新发送（3 分钟前）" : "It had not reached feishu:oc_room; sent again (3 min ago)");
    const dropped = draw({ ...said, undelivered: { ...mark, state: "discarded" } }).kids.find(kid => kid.cls === "msg-unsent")!;
    assert.equal(dropped.kids[0]!.text, locale === "zh" ? "没有送达 feishu:oc_room；已放弃，不再发送（3 分钟前）" : "It did not reach feishu:oc_room; given up, not sent (3 min ago)");
  });
}

for (const [what, state] of [["a failure", "unknown"], ["a resend", "sent"], ["a discard", "discarded"]] as const) {
  test(`${what} while the conversation is on screen: the bubble's mark changes at once, by reading the thread through the chat's own sync (INV-2849)`, () => {
    let reads = 0;
    const topics: string[] = [];
    const topicEvent = pageFunction("topicEvent", {
      storeRecordEvent: storeFunctions().storeRecordEvent,
      chat: { topics: { "external-chat": { entries: [] }, "other-open-chat": { entries: [] } } },
      openTopic: (id: string) => topics.push(id),
    });
    const world = (view: string, conversation = "main") => {
      const chat = { agentId: "ada", conversation, live: null, unread: [], entries: [], expired: {}, pendingSendNow: new Map() };
      return pageFunction("applyChatEvent", { chat, next: { view }, loadThread: () => { reads += 1; }, topicEvent, render: () => {}, noteSent: () => {}, chatTarget: () => "ada/main", expiredKey: () => "" });
    };
    const event = { type: "reply_mark", id: "owed", agentId: "ada", conversation: "main", state };
    world("chat")(event);
    assert.equal(reads, 1, "the host's own event for it, not whatever happens next");
    world("chat")({ ...event, agentId: "vic" });
    world("mine")(event);
    assert.equal(reads, 1, "another agent's is not this thread's; with another view shown it is read on the way back (enterChat)");
    world("chat")({ ...event, conversation: "closed-chat" });
    world("chat")({ ...event, conversation: "external-chat" });
    assert.deepEqual([reads, topics], [1, ["external-chat"]], "only the matching open topic is read again");
  });
}

test("a press on the row lands on the message the reply answers, where its bubble is (INV-2849)", () => {
  const chat: Record<string, unknown> = { agentId: "", conversation: "main" };
  const opened: string[] = [];
  const landOn = pageFunction("landOn", { chat, need: {}, questionWaits: () => true, isTask: () => false, openChat: (id: string) => { opened.push(id); }, render: () => {}, showConversation: () => {}, failed: () => {}, refreshSoon: () => {}, t: (key: string) => key });
  landOn({ kind: "undeliverable", ref: "reply:owed", at: { agentId: "ada", conversation: "main", message: "m-1" } });
  assert.deepEqual(JSON.parse(JSON.stringify([opened, chat.anchor])), [["ada"], { message: "m-1" }], "the conversation opens anchored on that message, by its id");
});

test("a consent a routine's run asked for opens the routine's own conversation on the right, where its card is answered (INV-3382)", () => {
  const item = { kind: "approval", ref: "ap-2", agentId: "ada", at: { agentId: "ada", conversation: "routine/nightly" } };
  const chat: Record<string, unknown> = { agentId: "bob", conversation: "main", session: null };
  const opened: unknown[] = [];
  const landOn = pageFunction("landOn", { chat, need: {}, questionWaits: () => true, isTask: () => false, render: () => {}, failed: () => {}, t: (key: string) => key,
    openChat: (id: string) => { opened.push(["chat", id]); }, showConversation: (id: string, conversation: string) => { opened.push(["topic", id, conversation]); },
    openSession: (id: string, conversation: string, about: unknown) => { opened.push(["session", id, conversation, about]); } });
  landOn(item);
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), [["session", "ada", "routine/nightly", {}]]);
});

test("the empty sandbox exposes the same creation flow only to drivers (INV-3015)", () => {
  let drive = true, boxes = 1, opened = false;
  const draw = pageFunction("emptyThread", {
    el: fakeEl, t: (key: string) => key, canDriveAgents: () => drive, boxesKnown: () => Array(boxes),
    openMember: (id: string) => { opened = id === ""; },
  }) as (agent?: unknown) => Fake;
  const button = draw().kids[0]!;
  assert.equal(button.text, "ui.next.member.add");
  button.press!();
  assert.equal(opened, true);
  assert.equal(draw({}).kids.length, 0);
  drive = false;
  assert.equal(draw().kids.length, 0);
  drive = true; boxes = 0;
  assert.equal(draw().kids.length, 0);
});

test("proposing a finished work's finding asks for the sentence, says what it rests on, and sends that sentence (INV-3258)", () => {
  const posts: { path: string; body: unknown }[] = [];
  const world = (org: boolean, admin = true) => pageFunction("adjustBlock", {
    el: fakeEl, t: (key: string, vars?: Record<string, unknown>) => vars ? `${key}(${Object.values(vars).join(",")})` : key, section: (title: string) => fakeEl("section", "sec", title),
    isOrganisation: () => org, canOperateInstallation: () => admin, store: { ui: { forms: {} } }, updateTask: () => {}, toast: () => {}, failed: () => {},
    postJson: (path: string, body: unknown) => { posts.push({ path, body }); return new Promise(() => {}); },
  }) as (task: unknown) => Fake | null;
  const done = { id: "t9", status: "done", title: "Reconcile supplier A", level: 4, deliverables: [{ id: "f1" }] };
  assert.equal(world(false)(done), null, "a personal installation has nothing to adjust or propose on finished work");
  assert.equal(world(true, false)(done), null, "receipt and promotion routes are admin-only");
  const box = world(true)(done)!, all = (node: Fake): Fake[] => [node, ...node.kids.flatMap(all)];
  const texts = all(box).map(node => node.text);
  assert.ok(!texts.includes("ui.next.manage.level") && !texts.includes("ui.next.deps.prerequisites"), "finished work is not adjusted");
  for (const key of ["ui.next.manage.promoteWhat", "ui.next.manage.promoteRestsFiles(Reconcile supplier A,1)", "ui.next.manage.promoteThen"]) assert.ok(texts.includes(key), key);
  const send = all(box).find(node => node.text === "ui.next.manage.promoteSend")!, say = all(box).find(node => (node as { rows?: number }).rows === 3)!;
  send.press!();
  assert.deepEqual(posts, [], "nothing is proposed without the person's sentence");
  say.value = " Supplier A's statement is out after the 5th. "; send.press!();
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [{ path: "/api/org-knowledge/promote", body: { scope: "org", task: "t9", text: "Supplier A's statement is out after the 5th." } }]);
});

test("a second save of a work's detail sends what differs from what the first left, after it; a refusal is then the last thing said (INV-3883)", async () => {
  const sent: { body: Record<string, unknown>; answer: (got: unknown) => void; refuse: (error: Error) => void }[] = [], said: string[] = [];
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const panel: Record<string, unknown> = {};
  const tagged = (tag: string, cls = "", text = "") => Object.assign(fakeEl(tag, cls, text), { tag }), tagOf = (node: Fake) => (node as Fake & { tag?: string }).tag;
  const adjustBlock = pageFunction("adjustBlock", { ...pageRead, panel,
    el: tagged, t: (key: string) => key, section: (title: string) => fakeEl("section", "sec", title), isOrganisation: () => false, canOperateInstallation: () => true,
    toast: (text: string) => { said.push(text); }, failed: (error: Error) => { said.push("failed: " + error.message); }, loadPanel() {}, readAgain() {},
    postJson: (_path: string, body: Record<string, unknown>) => new Promise((answer, refuse) => { sent.push({ body: JSON.parse(JSON.stringify(body)), answer, refuse }); }),
  }) as (task: unknown) => Fake;
  const all = (node: Fake): Fake[] => [node, ...node.kids.flatMap(all)];
  // The form as drawn for work at L4 with nothing to wait for; it is not drawn again between the two saves.
  const box = adjustBlock({ id: "t5", status: "doing", level: 4, blockedBy: [] });
  const level = all(box).find(node => tagOf(node) === "select")!, waits = all(box).find(node => tagOf(node) === "input")!, save = all(box).find(node => node.text === "ui.next.settings.save")!;
  level.value = "5"; waits.value = "t6"; save.press!();
  level.value = "1"; waits.value = ""; save.press!(); await settle();
  assert.deepEqual(sent.map(one => one.body), [{ id: "t5", level: 5, blockedBy: "t6" }], "the second waits for the first");
  sent[0]!.answer({}); await settle();
  assert.deepEqual(sent[1]!.body, { id: "t5", level: 1, blockedBy: "" }, "both of its changes, though the form was drawn before the first save");
  sent[1]!.answer({}); await settle();
  // Back to what the form was drawn with: that is a change now.
  level.value = "4"; save.press!(); await settle();
  assert.deepEqual(sent[2]!.body, { id: "t5", level: 4 });
  // A save, then one the server refuses: the refusal is said last, and the next save is built from what the accepted one left.
  level.value = "2"; save.press!();
  waits.value = "t9999"; save.press!(); await settle();
  sent[2]!.answer({}); await settle(); sent[3]!.answer({}); await settle();
  assert.deepEqual(sent[4]!.body, { id: "t5", blockedBy: "t9999" });
  sent[4]!.refuse(new Error("No task t9999 to wait on.")); await settle();
  assert.equal(said.at(-1), "failed: No task t9999 to wait on.");
  waits.value = ""; level.value = "3"; save.press!(); await settle();
  assert.deepEqual(sent[5]!.body, { id: "t5", level: 3 }, "the refused prerequisite was never held");
});

test("the work panel says who handed the work to whom, and keeps its technical detail one unfold away (INV-3256)", () => {
  const t = (key: string, vars?: Record<string, unknown>) => vars ? `${key}(${Object.values(vars).join(",")})` : key;
  const names: Record<string, string> = { ada: "Ada", mia: "Mia" };
  const handoffLine = pageFunction("handoffLine", { t, agentName: (id: string) => names[id] ?? id, next: { agents: { ada: {}, mia: {} } } }) as (task: unknown) => string;
  assert.equal(handoffLine({ requester: "dingtalk:u1", assigneeId: "ada" }), "", "a person asking an agent is already said by where it came from");
  assert.equal(handoffLine({ requester: "ada", assigneeId: "mia" }), "ui.next.panel.handoff(Ada,Mia)");
  assert.equal(handoffLine({ requester: "ada", assigneeId: "mia", reviewerId: "web:me" }), "ui.next.panel.handoff(Ada,Mia) ui.next.panel.handoffReview(Mia,ui.next.panel.handoffPerson)");
  const drawn: string[] = [];
  const technicalBlock = pageFunction("technicalBlock", {
    el: fakeEl, t, renderDiagnostics: (into: Fake) => { drawn.push("steps"); into.appendChild(fakeEl("table", "diag")); },
    adjustBlock: () => null, gateBlock: () => fakeEl("section", "gate"),
  }) as (task: unknown) => Fake;
  const fold = technicalBlock({ id: "t1" });
  assert.deepEqual([fold.kids[0]!.text, fold.kids[1]!.kids.map(kid => kid.cls)], ["ui.next.panel.technical", ["diag", "gate"]]);
});

test("China suggestions refresh without replacing a typed model, and region changes clear a draft key", async () => {
  for (const desktop of [true, false]) {
    const screen = drawFirstScreen({ state: { agents: [], box: {} }, computers: { boxes: [], own: "" },
      setup: {}, me: { role: "admin" }, t: (key: string) => key });
    const presets = ["minimax", "minimax-global"].map(name => ({ name, keySource: "environment", keyPresent: true, models: ["old"] }));
    const draft = { dataset: { edited: "1" } };
    Object.assign(screen.globals, {
      model: { config: { desktop, presets, config: { provider: "minimax", model: "typed" } } },
      document: { querySelectorAll: () => [draft] },
      fetch: async (path: string, options: { body: string }) => {
        assert.equal(path, "/api/config/models/minimax");
        assert.equal(options.body, "{}");
        return { ok: true, json: async () => ({ refreshed: 1, models: { minimax: ["new"] } }) };
      },
    });
    const page = pageFunctions(["requestFailed", "unreadableResponse", "postJson", "modelPicker", "modelForm", "modelBody", "selectOf", "labelled", "modelKeySource", "wireNote"], screen.globals);
    const all = (node: PageFake): PageFake[] => [node, ...node.kids.flatMap(all)];
    const nodes = all(page.modelForm!() as PageFake) as (PageFake & { id?: string; value?: string })[];
    const provider = nodes.find(n => n.id === "set-provider")!;
    assert.ok(String(texts(provider)).includes(desktop ? "ui.next.config.keyLocal" : "ui.next.config.keyEnvironment"));
    provider.value = "minimax"; provider.press!(); // The fake select does not adopt its selected option.
    const name = nodes.find(n => n.value === "typed")!;
    const menu = nodes.find(n => n.cls === "model-picker")!.kids[1]!;
    assert.ok(texts(menu).includes("old"), "the full menu ignores the current input");
    nodes.findLast(n => texts(n).includes("ui.next.model.refresh"))!.press!();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(presets[0]?.models, ["new"]);
    assert.equal(name.value, "typed");
    assert.equal(draft.dataset.edited, "1", "lookup did not save the drafts");
    assert.ok(texts(menu).includes("new"));
    assert.ok(!texts(menu).includes("old"));
    const key = nodes.find(n => n.id === "set-key")!;
    key.value = "unsaved";
    provider.value = "minimax-global";
    provider.press!();
    assert.equal(key.value, "");
  }
});

test("model form keeps selected provider, full model menu and custom slot state across redraws and switches (INV-3358)", async () => {
  const screen = drawFirstScreen({ state: { agents: [], box: {} }, computers: { boxes: [], own: "" },
    setup: {}, me: { role: "admin" }, t: (key: string) => key });
  const presets = [
    { name: "openai", label: "OpenAI", model: "gpt-5.1", defaultModel: "gpt-5.1", keyPresent: true, keySource: "saved", models: ["gpt-5.1", "gpt-5.4"] },
    { name: "anthropic", label: "Anthropic", model: "claude-opus-5", defaultModel: "claude-opus-5", keyPresent: true, keySource: "saved", models: ["claude-opus-5", "claude-sonnet-4-6"] },
    { name: "custom", label: "custom", model: "unknown", keyPresent: true, keySource: "saved", models: [] },
  ];
  const posted: Record<string, unknown>[] = [];
  const modelState: Record<string, unknown> = {
    config: {
      presets,
      config: { provider: "openai", model: "gpt-5.4", customModelSlot: "slotA" },
      settings: { vision: "on", summaryModel: "gpt-5-mini", userAgent: "ua-a", userAgentDefault: "LumenBox/0.5.16" },
      modelDefaults: { vision: "auto", summaryModel: "global-sum", userAgent: "global-ua" },
      providerSettings: {
        openai: { model: "gpt-5.4", vision: "on", summaryModel: "gpt-5-mini", userAgent: "ua-a" },
        anthropic: { model: "claude-sonnet-4-6" },
      },
      customModelSlots: [
        { name: "default", model: "def-m", baseUrl: "https://def.example", wire: "anthropic" },
        { name: "slotA", model: "model-a", baseUrl: "https://a.example", wire: "openai", vision: true, contextWindow: 100000 },
        { name: "slotB", model: "model-b", baseUrl: "https://b.example", wire: "anthropic", vision: false, contextWindow: 200000 },
      ],
    },
  };
  let renderCount = 0;
  let lastForm: PageFake | null = null;
  const baseEl = screen.globals.el as (tag: string, cls?: string, text?: string) => PageFake;
  Object.assign(screen.globals, {
    el: (tag: string, cls?: string, text?: string) => {
      const node = baseEl(tag, cls, text) as PageFake & { options?: PageFake[]; remove?: () => void };
      if (tag === "select") Object.defineProperty(node, "options", { get: () => node.kids });
      node.remove = () => {};
      return node;
    },
    model: modelState,
    next: { view: "settings" },
    loadModel() {}, refresh() {}, toast() {}, failed(e: unknown) { throw e; },
    getJson: (path: string) => {
      assert.equal(path, "/api/config?refreshModels=1");
      return Promise.resolve({ refreshed: 1, models: { anthropic: ["claude-opus-5", "claude-sonnet-4-6", "claude-fresh"] } });
    },
    postJson: (_path: string, body: Record<string, unknown>) => { posted.push(body); return Promise.resolve({}); },
    render: () => { renderCount++; lastForm = page.modelForm!() as PageFake; },
  });
  const page = pageFunctions(["modelPicker", "modelForm", "modelBody", "selectOf", "labelled", "modelKeySource", "wireNote", "eachField", "editName", "foldKey", "keepEdits", "restoreEdits"], screen.globals);
  const all = (node: PageFake): PageFake[] => [node, ...node.kids.flatMap(all)];
  const findControls = (root: PageFake) => {
    const nodes = all(root) as (PageFake & { id?: string; value?: string; type?: string })[];
    const provider = nodes.find(n => n.id === "set-provider")!;
    const slot = nodes.find(n => n.id === "set-custom-slot")!;
    const pickers = nodes.filter(n => n.cls === "model-picker");
    const nameInput = pickers[0]!.kids[0]!.kids[0]! as PageFake & { value: string };
    const modelMenu = pickers[0]!.kids[1]!;
    const summaryInput = pickers[1]!.kids[0]!.kids[0]! as PageFake & { value: string };
    const uaInput = nodes.find(n => n.id === "set-user-agent") as PageFake & { value: string };
    const refreshBtn = nodes.findLast(n => texts(n).includes("ui.next.model.refresh"))!;
    const saveBtn = nodes.find(n => n.id === "set-save")!;
    return { nodes, provider, slot, nameInput, modelMenu, summaryInput, uaInput, refreshBtn, saveBtn };
  };

  // 1. Initial render loads saved OpenAI overrides.
  let root = page.modelForm!() as PageFake;
  let c = findControls(root);
  assert.equal(c.nameInput.value, "gpt-5.4");
  assert.equal(c.summaryInput.value, "gpt-5-mini");
  assert.equal(c.uaInput.value, "ua-a");
  assert.ok(texts(c.modelMenu).includes("gpt-5.4"));

  // 2. Switch to Anthropic: inherits global defaults for summary/ua and loads Anthropic's model + menu.
  c.provider.value = "anthropic";
  c.provider.press!();
  assert.equal(c.nameInput.value, "claude-sonnet-4-6");
  assert.equal(c.summaryInput.value, "global-sum", "switching clears A's summary and inherits global default");
  assert.equal(c.uaInput.value, "global-ua", "switching clears A's User-Agent and inherits global default");
  assert.ok(texts(c.modelMenu).includes("claude-sonnet-4-6"));
  assert.ok(!texts(c.modelMenu).includes("gpt-5.4"));

  // 3. Mid-edit background render() destroys and rebuilds DOM: must NOT revert menu or fields back to OpenAI!
  root = page.modelForm!() as PageFake;
  c = findControls(root);
  assert.equal(c.provider.value, "anthropic");
  assert.equal(c.nameInput.value, "claude-sonnet-4-6");
  assert.equal(c.summaryInput.value, "global-sum");
  assert.ok(texts(c.modelMenu).includes("claude-sonnet-4-6"), "All models menu stays on Anthropic after redraw");
  assert.ok(!texts(c.modelMenu).includes("gpt-5.4"));

  // 4. Refresh models while on Anthropic updates live rendered form even across redraws.
  c.refreshBtn.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(renderCount >= 1);
  c = findControls(lastForm!);
  assert.ok(texts(c.modelMenu).includes("claude-fresh"), "refreshed model reaches live All models menu");

  // 5. Switch back to OpenAI: A's remembered fields come back intact.
  c.provider.value = "openai";
  c.provider.press!();
  assert.equal(c.nameInput.value, "gpt-5.4");
  assert.equal(c.summaryInput.value, "gpt-5-mini");
  assert.equal(c.uaInput.value, "ua-a");

  // 6. Custom slot switch A -> B + background redraw + Save must save slot B's own fields, never slot A's.
  c.provider.value = "custom"; c.slot.value = "slotA"; c.provider.press!();
  c.slot.value = "slotB"; c.slot.press!();
  root = page.modelForm!() as PageFake;
  c = findControls(root);
  assert.equal(c.slot.value, "slotB");
  assert.equal(c.nameInput.value, "model-b");
  c.saveBtn.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(posted[0]?.provider, "custom");
  assert.equal(posted[0]?.customModelSlot, "slotB");
  assert.equal(posted[0]?.model, "model-b");
  assert.equal(posted[0]?.baseUrl, "https://b.example");
  assert.equal(posted[0]?.wire, "anthropic");
});

test("model pane deduplicates initial load, isolates per-form drafts, keeps edits across post-save switch, and survives config replacement during refresh (INV-3358)", async () => {
  const defer = <T,>() => {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
  const baseConfig = () => ({
    presets: [
      { name: "openai", label: "OpenAI", model: "gpt-5.1", defaultModel: "gpt-5.1", keyPresent: true, keySource: "saved", models: ["gpt-5.1", "gpt-5.4"] },
      { name: "anthropic", label: "Anthropic", model: "claude-opus-5", defaultModel: "claude-opus-5", keyPresent: true, keySource: "saved", models: ["claude-opus-5", "claude-sonnet-4-6"] },
    ],
    config: { provider: "openai", model: "gpt-5.4" },
    settings: { vision: "auto", summaryModel: null, userAgent: null, userAgentDefault: "LumenBox/0.5.16" },
    modelDefaults: { vision: "auto", summaryModel: null, userAgent: null },
    providerSettings: { openai: { model: "gpt-5.4" } },
  });

  // 1. Auxiliary endpoints resolving before /api/config never trigger repeated loadModel() calls or discard /api/config.
  const screen = drawFirstScreen({ state: { agents: [], box: {} }, computers: { boxes: [], own: "" },
    setup: {}, me: { role: "admin" }, t: (key: string) => key });
  const calls: string[] = [];
  const mainCfg = defer<ReturnType<typeof baseConfig>>();
  const auxQueues: Record<string, ReturnType<typeof defer<unknown>>[]> = {};
  const modelState: Record<string, unknown> = {
    config: null, error: "", fallbacks: null, rests: null, note: "", test: "", testNote: null,
    parts: null, jev: null, loadSeq: 0, loading: false,
    draft: null, draftRev: 0, draftDirty: false,
    defaultsDraft: null, defaultsRev: 0, defaultsDirty: false,
    fallbackDraft: null, fallbackRev: 0, fallbackDirty: false,
    refreshing: false, refreshHint: null, refreshedModels: {},
  };
  let renderedView: PageFake | null = null;
  let configResolvers: ReturnType<typeof defer<ReturnType<typeof baseConfig>>>[] = [mainCfg];
  let refreshDeferred: ReturnType<typeof defer<unknown>> | null = null;
  let nextPost: ((path: string, body: Record<string, unknown>) => Promise<unknown>) | null = null;
  const baseEl = screen.globals.el as (tag: string, cls?: string, text?: string) => PageFake;
  Object.assign(screen.globals, {
    el: (tag: string, cls?: string, text?: string) => {
      const node = baseEl(tag, cls, text) as PageFake & { options?: PageFake[]; remove?: () => void };
      if (tag === "select") Object.defineProperty(node, "options", { get: () => node.kids });
      node.remove = () => {};
      return node;
    },
    model: modelState,
    next: { view: "settings" },
    refreshModelReadiness() {}, refresh() {}, toast() {}, failed() {},
    fact: () => baseEl("div"),
    getJson: (path: string) => {
      calls.push(path);
      if (path === "/api/config?refreshModels=1") {
        refreshDeferred = defer<unknown>();
        return refreshDeferred.promise;
      }
      if (path === "/api/config") {
        const d = configResolvers.shift() ?? defer<ReturnType<typeof baseConfig>>();
        return d.promise;
      }
      const d = defer<unknown>();
      const queue = auxQueues[path] ?? [];
      queue.push(d);
      auxQueues[path] = queue;
      return d.promise;
    },
    postJson: (path: string, body: Record<string, unknown>) => nextPost ? nextPost(path, body) : Promise.resolve({}),
    render: () => {
      const v = baseEl("div");
      page.renderModelPane!(v);
      renderedView = v;
    },
  });
  const page = pageFunctions([
    "loadModel", "renderModelPane", "modelPicker", "modelForm", "modelDefaultsBlock",
    "sharedModelEditor", "fallbackBlock", "restsBlock", "rulesBlock", "judgeBlock",
    "modelBody", "selectOf", "labelled", "modelKeySource", "wireNote",
  ], screen.globals);
  const all = (node: PageFake): PageFake[] => [node, ...node.kids.flatMap(all)];

  // Initial render triggers exactly one loadModel() (5 requests).
  (screen.globals.render as () => void)();
  assert.equal(calls.filter(c => c === "/api/config").length, 1);
  assert.equal(calls.length, 5);
  // Resolve all 4 auxiliary requests early + trigger extra renders while main config is still null.
  for (const p of ["/api/provider/fallbacks", "/api/provider/rests", "/api/prompt-parts", "/api/jev"]) {
    auxQueues[p]!.shift()!.resolve(p === "/api/provider/fallbacks" ? { presets: baseConfig().presets, names: [], sharedModels: [] } : {});
  }
  await new Promise(resolve => setImmediate(resolve));
  (screen.globals.render as () => void)();
  (screen.globals.render as () => void)();
  assert.equal(calls.filter(c => c === "/api/config").length, 1, "auxiliary responses and redraws never re-trigger loadModel()");
  assert.equal(calls.length, 5);
  // Main config resolves and populates the form cleanly.
  mainCfg.resolve(baseConfig());
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(modelState.config !== null);
  assert.equal(modelState.loading, false);

  // 2. Save Provider A, immediately switch to Provider B and edit B before A's reload lands: B's draft survives.
  const reloadAfterA = defer<ReturnType<typeof baseConfig>>();
  configResolvers.push(reloadAfterA);
  nextPost = () => Promise.resolve({ note: "Saved" });
  const getFormNodes = () => all(renderedView!) as (PageFake & { id?: string; value?: string })[];
  let nodes = getFormNodes();
  nodes.find(n => n.id === "set-save")!.press!();
  await new Promise(resolve => setImmediate(resolve));
  // User immediately switches to Anthropic and types a new model while reloadAfterA is still in flight.
  const provSel = nodes.find(n => n.id === "set-provider")!;
  provSel.value = "anthropic";
  provSel.press!();
  const mainInput = nodes.filter(n => n.cls === "model-picker")[0]!.kids[0]!.kids[0]! as PageFake & { value: string };
  mainInput.value = "claude-draft-b";
  mainInput.press!();
  // Now A's reload arrives from the server.
  reloadAfterA.resolve(baseConfig());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((modelState.draft as { provider: string; model: string }).provider, "anthropic", "switching to B during A's reload is not wiped");
  assert.equal((modelState.draft as { model: string }).model, "claude-draft-b");

  // 3. Saving Global Defaults does not wipe unsaved edits in modelForm or fallbackBlock, and handles saved:true 400.
  modelState.fallbackDraft = { names: ["anthropic", "", ""], shared: [], shareSource: "openai", shareModel: "gpt-5.4" };
  modelState.fallbackDirty = true;
  const reloadAfterDefaults = defer<ReturnType<typeof baseConfig>>();
  configResolvers.push(reloadAfterDefaults);
  nextPost = (_path, body) => {
    assert.ok("modelDefaults" in body);
    return Promise.reject(Object.assign(new Error("Saved, not applied"), { data: { saved: true } }));
  };
  nodes = getFormNodes();
  const defaultsSection = renderedView!.kids.find(n => texts(n).includes("ui.next.model.defaultsTitle"))!;
  const defaultsSave = all(defaultsSection).findLast(n => texts(n).includes("ui.next.settings.save"))!;
  defaultsSave.press!();
  await new Promise(resolve => setImmediate(resolve));
  reloadAfterDefaults.resolve({ ...baseConfig(), modelDefaults: { vision: "on", summaryModel: null, userAgent: null } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((modelState.draft as { model: string }).model, "claude-draft-b", "saving global defaults keeps modelForm draft intact");
  assert.equal((modelState.fallbackDraft as { names: string[] }).names[0], "anthropic", "saving global defaults keeps fallbackBlock draft intact");
  assert.equal(modelState.defaultsDirty, false, "global defaults draft resets after saved:true reload");
  assert.equal((modelState.defaultsDraft as { vision: string }).vision, "on", "global defaults re-initializes from newly reloaded server state");

  // 4. Refresh models while model.config is replaced mid-flight still updates the new model.config and live menu.
  nodes = getFormNodes();
  const refreshBtn = nodes.findLast(n => texts(n).includes("ui.next.model.refresh"))!;
  refreshBtn.press!();
  // Mid-flight: loadModel replaces model.config with a fresh object holding old models.
  const midReload = defer<ReturnType<typeof baseConfig>>();
  configResolvers.push(midReload);
  page.loadModel!({ force: true });
  midReload.resolve(baseConfig());
  await new Promise(resolve => setImmediate(resolve));
  // Now the earlier refreshModels request resolves.
  refreshDeferred!.resolve({ refreshed: 1, models: { anthropic: ["claude-opus-5", "claude-brand-new"] } });
  await new Promise(resolve => setImmediate(resolve));
  const liveMenu = getFormNodes().filter(n => n.cls === "model-picker")[0]!.kids[1]!;
  assert.ok(texts(liveMenu).includes("claude-brand-new"), "refresh result lands on the replaced model.config and live All models menu");
});

test("personal mode discards organisation inventory and groups account controls without organisation governance", () => {
  for (const edition of ["personal", "organisation"]) {
    const organisation = edition === "organisation";
    const boxes = { personal: { inventory: {} } };
    pageFunction("installBoxes", { boxes, settings: {}, next: { view: "boxes" } })([
      { boxes: [] }, { edition }, { inventory: { boxes: [] } },
    ]);
    assert.equal(Boolean(boxes.personal.inventory), organisation);
    const ctx = vm.createContext({ isOrganisation: () => organisation });
    vm.runInContext(NEXT_SETTINGS_WORKSPACE_JS, ctx);
    const groups = vm.runInContext('settingsGroupsFor(["vault", "team", "audit"])', ctx) as { key: string; panes: string[] }[];
    assert.equal(groups.some(group => group.key === "org"), organisation);
    assert.equal(groups.flatMap(group => group.panes).join(","), "vault,team,audit");
  }
});

test("a recovery notification is translated, arbitrary titles are left alone", () => {
  const title = "The execution record could not be verified after restart. Nothing was replayed. Check any previous results before starting a new request.";
  assert.match(titleOf("zh")({ kind: "exception", title }), /重启后无法核实/);
  assert.equal(titleOf("en")({ kind: "exception", title }), title);
  assert.equal(titleOf("zh")({ kind: "task", title }), title);
});

test("Browse files opens the selected sandbox root once, even after viewing another sandbox", () => {
  const workFiles = { box: "first", dir: "nested", loading: false };
  const calls: unknown[] = [];
  const readWorkFiles = (box: string, dir: string) => {
    calls.push([box, dir]);
    Object.assign(workFiles, { box, dir, loading: true });
  };
  const next = { view: "boxes", agents: {} };
  const navigateView = pageFunction("selectView", { next, settings: {}, workFiles, readWorkFiles, boxById: () => true });
  const acts = fakeEl("div");
  pageFunction("boxShortcuts", { next, el: fakeEl, t: String, navigateView, readWorkFiles })({ id: "second" }, acts);
  acts.kids[0]!.press!();
  assert.equal(next.view, "files");
  assert.deepEqual(calls, [["second", ""]]);
});

test("the panel says work is held for authority from what the host says of it, not from how the newest note begins", () => {
  const MSG = { "ui.next.panel.mandateStale.requester-cannot-drive": "x" };
  const needBlock = pageFunction("needBlock", { el: fakeEl, t: (key: string) => key, MSG, nextNeedOf: () => undefined, goalPauseOf: () => undefined }) as (task: unknown) => Fake | null;
  const row = { stage: "person/answer", history: [{ note: "Bo: I can look at it tomorrow." }] };
  assert.equal(needBlock(row)!.kids[0]!.text, "Bo: I can look at it tomorrow.", "nothing held: the newest note, as it was");
  assert.equal(needBlock({ ...row, held: ["requester-cannot-drive", "not-a-reason-this-page-knows"] })!.kids[0]!.text, "ui.next.panel.mandateStale ui.next.panel.mandateStale.requester-cannot-drive",
    "held: why, whatever was written on the work after the host's own line");
  assert.equal(needBlock({ ...row, history: [{ note: "mandate stale: requester-cannot-drive" }] })!.kids[0]!.text, "mandate stale: requester-cannot-drive", "and a note that only begins like the host's line explains nothing by itself");
});

test("desktop measures an attachment until acceptance and the first question until its own reply", async () => {
  const f = chatComposerTest();
  const events: unknown[][] = [];
  f.context.window.lumenboxShell = { journey: (...fields: unknown[]) => events.push(fields) };
  const run = (code: string) => vm.runInContext(code, f.context);
  run('chat.loadedFor = "ada"; attachFiles([{ name: "private.txt", type: "text/plain", size: 5 }])');
  Object.assign(f.uploads[0]!, { status: 200, responseText: JSON.stringify({ id: "upload", path: "/secret" }) });
  f.uploads[0]!.onload!();
  f.input.value = "private question";
  const sending = f.press();
  await f.settle();
  f.posts[0]!.accept();
  await sending;
  f.context.id = (f.posts[0]!.body as { messageId: string }).messageId;
  run('journeyRead(chatTarget(), [{ role: "user", causedBy: [id], turnId: "a" }, { role: "assistant", turnId: "b", text: "unrelated" }])');
  assert.deepEqual(events, [[1, "share", "started", "none"], [2, "first_reply", "started", "none"], [1, "share", "success", "none"]]);
  run('journeyRead(chatTarget(), [{ role: "assistant", turnId: "a", text: "private answer" }])');
  assert.deepEqual(events[3], [2, "first_reply", "success", "none"]);
});

test("search uses the chosen board without truncating closed matches or changing list order", () => {
  const found = Array.from({ length: 13 }, (_, id) => ({ id: String(id), status: "done" }));
  const next = { records: "user", layout: "board", search: "pottery", found, mine: [] };
  const seen: string[] = [];
  const node = () => ({ appendChild() {}, setAttribute() {} });
  const draw = pageFunction("renderWork", {
    next, WORK_GROUPS: ["done"], $: node, el: node, t: () => "", canDriveAgents: () => true,
    nextWorkGroups: (rows: typeof found) => ({ done: rows.slice() }), nextWorkSections: (groups: unknown) => groups,
    workCard: (row: { id: string }) => seen.push("card" + row.id), workRow: (row: { id: string }) => seen.push("row" + row.id),
    taskRows: () => found,
  });
  draw(node());
  assert.deepEqual(seen, found.map(row => "card" + row.id));
  seen.length = 0;
  next.layout = "list"; draw(node());
  assert.deepEqual(seen, found.map(row => "row" + row.id));
  seen.length = 0;
  next.search = ""; draw(node());
  assert.equal(seen.length, 10);
});

test("dependency links remain navigable after release without claiming a task still waits", () => {
  const links: Record<string, string[]> = {};
  const node = (text = "") => ({
    text, children: [] as string[],
    appendChild(child: { text: string; children: string[] }) { this.children.push(...(child.text ? [child.text] : child.children)); },
    addEventListener() {},
  });
  const block = pageFunction("dependsBlock", {
    t: (key: string) => key, liveDependency: pageStore.liveDependency,
    el: (_tag: string, _cls: string, text: string) => node(text),
    section: () => ({ appendChild(row: { children: string[] }) { links[row.children[0]!] = row.children.slice(1); } }),
  });
  block({ status: "open", blockers: [{ id: "t1", status: "done" }, { id: "t2", status: "dropped" }, { id: "t3", status: "open" }] });
  assert.deepEqual(links["ui.next.deps.prior"], ["t1", "t2"]);
  assert.deepEqual(links["ui.next.deps.waitsOn"], ["t3"]);
  block({ status: "done", blocks: ["t4"] });
  assert.deepEqual(links["ui.next.deps.following"], ["t4"]);
  assert.equal(links["ui.next.deps.heldBy"], undefined);
  const prior = { status: "done", cleared: { blockedBy: ["t7"] } };
  block({ status: "done", history: [prior, { status: "open" }, { status: "done" }] });
  assert.equal(links["ui.next.deps.atClose"], undefined, "do not resurrect a link cleared in a previous life");
  for (const status of ["done", "dropped"]) {
    block({ status, history: [prior, { status, cleared: { blockedBy: ["t9"] } }, { note: "later" }] });
    assert.deepEqual(links["ui.next.deps.atClose"], ["t9"]);
    delete links["ui.next.deps.atClose"];
  }
});

test("an agent edit names only changed fields and guards model selection as one choice", () => {
  const patch = pageFunction("memberPatch", {});
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const agent = { id: "ada", name: "Ada", title: "Scout", tags: ["east"], description: "one\r\ntwo" };
  const values = { name: "Ada", title: "Scout", description: "one\ntwo", tags: ["east"], model: "", provider: "" };
  assert.equal(patch(agent, values, {}), null);
  assert.deepEqual(plain(patch(agent, { ...values, title: "Author" }, {})), { id: "ada", title: "Author", expected: { title: "Scout" } });
  assert.deepEqual(plain(patch(agent, { ...values, model: "local" }, {})), {
    id: "ada", model: "local", expected: { provider: "", model: "", fallbackProviders: [] },
  });
});

test("standing preview and editor ignore replies from an earlier visit, even after returning to the same agent", async () => {
  const replies: Array<(value: unknown) => void> = [];
  const ctx = vm.createContext({
    member: { id: "ada" }, $: () => ({ hidden: true }),
    getJson: () => new Promise(resolve => replies.push(resolve)),
  });
  vm.runInContext(NEXT_AGENT_CONFIG_JS, ctx);
  for (const id of ["ada", "bob", "ada"]) {
    vm.runInContext('agentConfigFor(id, {}); readStanding(id); readStanding(id)', Object.assign(ctx, { id }));
  }
  assert.equal(replies.length, 3);
  for (const n of [2, 0, 1]) {
    replies[n]!({ files: { "SOUL.md": String(n) } });
    await Promise.resolve();
    assert.equal(vm.runInContext('agentConfig.files["SOUL.md"]', ctx), "2");
  }
});

test("Mac uses the host label even with stale task fields and counts only running work as in progress", () => {
  const rows = (["running", "answered", "waiting", "handoff", "stuck"] as const)
    .map(displayState => ({ id: displayState, status: "doing", reading: { phase: "working", displayState } }));
  const sections = nextLogic.nextWorkSections(nextLogic.nextWorkGroups(rows, []), Date.now());
  const ids = (name: string) => sections[name]!.map(row => row.id);
  assert.deepEqual([ids("running"), ids("queued"), ids("waiting"), ids("shelved"), ids("waitingElse")],
    [["running"], ["answered"], ["waiting"], ["handoff"], ["stuck"]]);
});

test("a request failure uses the current page language, preserving cancellations and structured refusals", async () => {
  for (const locale of ["zh", "en"] as const) {
    const requestFailed = pageFunction("requestFailed", {}, locale);
    const unreadableResponse = pageFunction("unreadableResponse", { requestFailed }, locale);
    const request = (fetch: () => Promise<unknown>) =>
      pageFunction("getJson", { fetch, requestFailed, unreadableResponse }, locale)("/api/state") as Promise<unknown>;
    const offline = { name: "TypeError", message: locale === "zh" ? /无法连接/ : /Could not connect/ };
    await assert.rejects(request(async () => { throw new TypeError("Failed to fetch"); }), offline);
    await assert.rejects(request(async () => ({ json: async () => { throw new TypeError("Disconnected"); } })), offline);
    await assert.rejects(request(async () => ({ json: async () => { throw new SyntaxError("Unexpected token"); } })),
      { name: "SyntaxError", message: locale === "zh" ? /无法读取/ : /Could not read/ });
    const abort = Object.assign(new Error("cancelled"), { name: "AbortError" });
    await assert.rejects(request(async () => { throw abort; }), error => error === abort);
    await assert.rejects(request(async () => ({ ok: false, status: 403, json: async () => ({ error: "denied", code: "permission" }) })),
      (error: any) => error.status === 403 && error.data.code === "permission" && error.message === "denied");
  }
});

for (const locale of ["en", "zh"] as const) {
  test(`a reply's last part keeps Copy in view and copies the whole reply, across turns; the person speaking starts another (INV-4030, ${locale})`, async () => {
    const { tr } = await import("../i18n/messages.ts");
    const t = (key: string, vars: Record<string, string | number> = {}) => tr(key, locale, vars);
    type Node = Fake & { parentNode?: Node; textContent?: string; replyText?: string; querySelector(selector: string): Node | null };
    // Enough of an element for the page's own drawing: its parent, and the one lookup replyClose makes.
    const el = (tag: string, cls = "", text = ""): Node => {
      const node = fakeEl(tag, cls, text) as Node;
      const append = node.appendChild.bind(node);
      const all = (from: Node): Node[] => (from.kids as Node[]).flatMap(kid => [kid, ...all(kid)]);
      return Object.assign(node, {
        appendChild(kid: Node) { append(kid); kid.parentNode = node; },
        insertBefore() {}, querySelectorAll: () => [],
        querySelector(selector: string) {
          assert.equal(selector, ".msg-tools [data-copy]");
          return all(node).find(one => one.dataset.copy === "1" && one.parentNode?.cls === "msg-tools") ?? null;
        },
      });
    };
    const copied: string[] = [];
    const navigator = { clipboard: { writeText: (text: string) => { copied.push(text); return Promise.resolve(); } } };
    const messageTools = pageFunction("messageTools", {
      el, t, navigator, toast: () => {}, failed: (error: unknown) => { throw error; }, watchOnly: () => false, openSidechat: () => {},
      selectMessageQuote: () => {}, sideAway: () => {}, $: () => ({ focus: () => {} }), toggleReplyCalls: () => {}, editMessageCopy: () => {},
    }, locale);
    const bubble = pageFunction("bubble", {
      el, t, markdown: null, chat: { agentId: "ada", conversation: "main", expandedMsgs: {} }, next: { agents: {} },
      messageTime: () => null, messageTools, handedFiles: () => el("div"), toldFile: () => [], doorMark: () => null, clip: (text: string) => text, openPanel: () => {},
    }, locale);
    const document = { createTextNode: (text: string) => el("#text", "", text) };
    const tCount = pageFunction("tCount", { t, MSG: MESSAGES[locale] }, locale);
    const shared = {
      t, tCount, el, document, clip: pageFunction("clip", { String }), workedFor: pageFunction("workedFor", { t, Date, Math }, locale), withMembers: pageFunction("withMembers", { t }, locale),
      bubble, drawnSaid: pageFunction("drawnSaid", { bubble, entryKey: pageFunction("entryKey", {}) }), replyClose: pageFunction("replyClose", { t, String }, locale),
    };
    const drawEntries = pageFunction("drawEntries", { ...shared, fold: pageFunction("fold", shared, locale) }, locale) as (target: Node, entries: unknown[]) => unknown;

    // One question answered by three turns: an opening line, the answer, and a note added when a background result came in.
    const entries = [
      { kind: "text", role: "user", text: "How do the three fit together?", at: "2026-11-20T09:00:00Z" },
      { kind: "text", role: "assistant", text: "In one line: they divide the work.", turnId: "turn-1", at: "2026-11-20T09:00:40Z" },
      { kind: "tools", at: "2026-11-20T09:01:20Z", tools: [{ name: "bash", phrase: { en: "running a command", zh: "运行命令" }, detail: "ls" }] },
      { kind: "text", role: "assistant", text: "The long answer.\n\nWith two paragraphs.\n", turnId: "turn-2", at: "2026-11-20T09:06:00Z" },
      { kind: "text", role: "assistant", text: "One more point.", turnId: "turn-3", at: "2026-11-20T09:06:10Z" },
      { kind: "text", role: "user", text: "And the cost?", at: "2026-11-20T09:10:00Z" },
      { kind: "text", role: "assistant", text: "About the same.", turnId: "turn-4", at: "2026-11-20T09:10:30Z" },
    ];
    const thread = el("div", "thread");
    drawEntries(thread, entries);
    const said = (thread.kids as Node[]).filter(node => node.cls === "msg");
    assert.equal(said.length, 4);
    assert.deepEqual(said.map(node => node.dataset.replyEnd), [undefined, undefined, "1", "1"], "only the last part of each reply keeps its actions in view");
    const copyOf = (node: Node) => node.querySelector(".msg-tools [data-copy]")!;
    const label = (node: Node) => copyOf(node).textContent ?? copyOf(node).text;
    assert.deepEqual(said.map(label), [t("ui.next.msg.copyPart"), t("ui.next.msg.copyPart"), t("ui.next.msg.copy"), t("ui.next.msg.copy")]);

    copyOf(said[2]!).press!();
    assert.equal(copied.pop(), "In one line: they divide the work.\n\nThe long answer.\n\nWith two paragraphs.\n\nOne more point.", "the end of the reply copies all of it, in the order said");
    copyOf(said[1]!).press!();
    assert.equal(copied.pop(), "The long answer.\n\nWith two paragraphs.\n", "a part before the end copies itself");
    copyOf(said[3]!).press!();
    assert.equal(copied.pop(), "About the same.", "the next reply does not carry the one before it");

    // The page's own styles: hidden until hover on a pointer device, except at the end of a reply that is not still being written.
    const css = NEXT_PAGE(locale);
    assert.match(css, /\.msg\[data-reply-end\]:not\(:has\(~ \[data-live-bubble\]\)\) > \.msg-tools \{ visibility: visible; \}/);
  });
}
