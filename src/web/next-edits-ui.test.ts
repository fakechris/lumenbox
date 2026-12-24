/**
 * What a person typed, and the small forms they opened, survive a redraw (INV-2853, 04-F4, 04-F5). The page's own
 * functions over a stand-in for the DOM: enough of it for fields, labels, folds and the buttons a test presses.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageFunctions } from "./testing/first-screen-page.ts";

interface Node {
  tagName: string; type: string; cls: string; text: string; value: string; placeholder: string; hidden: boolean; disabled: boolean; open: boolean;
  dataset: Record<string, string>; kids: Node[]; parentNode: Node | null; press?: (event?: unknown) => void;
  appendChild(kid: Node): Node; replaceChildren(...kids: Node[]): void; insertBefore(kid: Node, before: Node): void; remove(): void; replaceWith(other: Node): void;
  querySelectorAll(selector: string): Node[]; closest(selector: string): Node | null; contains(other: Node): boolean;
  addEventListener(name: string, run: (event?: unknown) => void): void; setAttribute(name: string, value: string): void; getAttribute(name: string): string | null; focus(): void;
  readonly textContent: string; readonly childNodes: Node[]; classList: { add(name: string): void }; style: Record<string, string>; selectionStart: number;
}
const all = (node: Node): Node[] => [node, ...node.kids.flatMap(all)];
function el(tag: string, cls = "", text?: unknown): Node {
  const attributes: Record<string, string> = {};
  const node: Node = {
    tagName: tag.toUpperCase(), type: tag === "input" ? "text" : "", cls, text: text === undefined || text === null ? "" : String(text), value: "", placeholder: "", hidden: false, disabled: false, open: false,
    dataset: {}, kids: [], parentNode: null, style: {}, selectionStart: 0, classList: { add(name) { node.cls += ` ${name}`; } },
    appendChild(kid) { kid.parentNode = node; node.kids.push(kid); return kid; },
    replaceChildren(...kids) { node.kids = []; for (const kid of kids) node.appendChild(kid); },
    insertBefore(kid, before) { kid.parentNode = node; node.kids.splice(Math.max(0, node.kids.indexOf(before)), 0, kid); },
    remove() { if (node.parentNode) node.parentNode.kids = node.parentNode.kids.filter(kid => kid !== node); },
    replaceWith(other) { const parent = node.parentNode!; other.parentNode = parent; parent.kids[parent.kids.indexOf(node)] = other; },
    querySelectorAll(selector) {
      const below = all(node).slice(1);
      if (selector === "input, textarea, select") return below.filter(kid => ["INPUT", "TEXTAREA", "SELECT"].includes(kid.tagName));
      if (selector === "details[open] > summary") return below.filter(kid => kid.tagName === "SUMMARY" && kid.parentNode!.open);
      if (selector === "details > summary") return below.filter(kid => kid.tagName === "SUMMARY");
      if (selector.startsWith("[data-")) { const name = selector.slice(6, -1).replace(/-(\w)/g, (_m, c: string) => c.toUpperCase()); return below.filter(kid => name in kid.dataset); }
      return [];
    },
    closest(selector) { let at: Node | null = node; while (at && at.tagName !== selector.toUpperCase()) at = at.parentNode; return at; },
    contains(other) { return all(node).includes(other); },
    addEventListener(_name, run) { node.press = run; }, setAttribute(name, value) { attributes[name] = value; }, getAttribute(name) { return attributes[name] ?? null; }, focus() {},
    get textContent() { return [node.text, ...node.kids.map(kid => kid.textContent)].join(""); },
    get childNodes() { return node.kids; },
  };
  return node;
}
const fields = (root: Node) => root.querySelectorAll("input, textarea, select");
const type = (field: Node, words: string) => { field.value = words; field.dataset.edited = "1"; };
const EDITS = ["editName", "eachField", "foldKey", "keepEdits", "restoreEdits"];

/** A card asking one question, with the page's own answer box in it. */
function questionCard(page: Record<string, (...args: any[]) => any>, questionId: string): Node {
  const card = el("div", "ask");
  card.appendChild(page.questionAnswerForm!({ answer: { agentId: "ada", conversation: "main", questionId } }, () => {}));
  return card;
}

test("what was typed for one question stays with that question when the list above it changes, and is dropped when its question is gone (04-F4)", () => {
  const forms: Record<string, boolean> = {};
  const globals: Record<string, unknown> = { store: { ui: { forms } }, document: { activeElement: null }, el, t: (key: string) => key, sendQuestionAnswer: () => {}, holdAnswerPress: () => {} };
  const page = pageFunctions([...EDITS, "questionAnswerForm"], globals);
  const draw = (...ids: string[]) => { const view = el("div"); for (const id of ids) view.appendChild(questionCard(page, id)); return view; };
  // Two questions with the same box; the person typed into the second.
  let view = draw("q1", "q2");
  type(fields(view)[1]!, "Europe");
  forms["sending:q2"] = true;
  assert.deepEqual(fields(draw("q1", "q2")).map(field => field.disabled), [false, true]);
  delete forms["sending:q2"];
  // The first is answered elsewhere and leaves: the second is now the only box. Its words stay its own.
  let after = draw("q2");
  page.restoreEdits!(after, page.keepEdits!(view));
  assert.deepEqual(fields(after).map(field => field.value), ["Europe"]);
  // The person typed into the first; it leaves: its words are not put in the box of the question now in its place.
  view = draw("q1", "q2");
  type(fields(view)[0]!, "for q1 only");
  after = draw("q2", "q3");
  page.restoreEdits!(after, page.keepEdits!(view));
  assert.deepEqual(fields(after).map(field => field.value), ["", ""], "what was typed for a question that is gone is dropped, not moved");
  // A field that names nothing is still known by its label and place.
  const plain = (n: number) => { const root = el("div"); for (let i = 0; i < n; i++) { const box = el("input"); box.placeholder = "Name"; root.appendChild(box); } return root; };
  const before = plain(2); type(fields(before)[1]!, "Ada");
  const redrawn = plain(2); page.restoreEdits!(redrawn, page.keepEdits!(before));
  assert.deepEqual(fields(redrawn).map(field => field.value), ["", "Ada"]);
});

test("an answer being written outlasts what the page or the person sends about anything else, and is sent once; an empty one is said (INV-3536)", async () => {
  const view = el("div"), said: string[] = [], sent: string[] = [];
  const globals: Record<string, unknown> = {
    store: { ui: { forms: {} } }, el, t: (key: string) => key, holdAnswerPress: () => {}, toast: (words: string) => said.push(words), JSON,
    document: { activeElement: null, querySelectorAll: () => view.querySelectorAll("[data-edited]") },
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
    sendQuestionAnswer: (_item: unknown, words: string) => { sent.push(words); },
  };
  const page = pageFunctions([...EDITS, "questionAnswerForm", "editSentBy", "postJson"], globals);
  const redraw = () => { const kept = page.keepEdits!(view); view.replaceChildren(questionCard(page, "q1")); page.restoreEdits!(view, kept); };
  const press = () => all(view).find(node => node.tagName === "BUTTON")!.press!();
  redraw(); press();
  assert.deepEqual([sent, said], [[], ["ui.next.teach.answerFirst"]], "a press on an empty box says what is missing");
  type(fields(view)[0]!, "Europe");
  // Another request is put off, another question is answered: neither sent these words.
  await page.postJson!("/api/tasks/snooze", { id: "t1" }); redraw();
  await page.postJson!("/api/prompt", { questionId: "q2", text: "Asia" }); redraw();
  press();
  assert.deepEqual([fields(view)[0]!.value, sent], ["Europe", ["Europe"]]);
  await page.postJson!("/api/prompt", { questionId: "q1", text: "Europe" }); redraw();
  assert.equal(fields(view)[0]!.value, "", "once sent, its box shows what the server holds");
});

test("in every part of the page that is drawn again, a field somebody typed in is theirs; telling the host what was looked at forgets none (INV-3536)", async () => {
  const parts = ["view", "dock", "need-focus", "panel-inner", "screen-body"], heard: Record<string, (event: unknown) => void> = {};
  const roots = Object.fromEntries(parts.map(id => { const root = el("div"); root.addEventListener = (name, run) => { heard[`${id} ${name}`] = run; }; return [id, root]; }));
  const page = pageFunctions([...EDITS, "questionAnswerForm", "editsStart", "editSentBy", "postJson"], {
    store: { ui: { forms: {} } }, el, t: (key: string) => key, holdAnswerPress: () => {}, sendQuestionAnswer: () => {}, toast: () => {}, JSON, $: (id: string) => roots[id],
    document: { activeElement: null, querySelectorAll: (selector: string) => selector.split(", ").flatMap(one => roots[one.slice(1).split(" ")[0]!]!.querySelectorAll("[data-edited]")) },
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
  });
  page.editsStart!();
  const plain = () => { const box = el("input"); box.placeholder = "Why"; return box; };
  for (const id of parts) {
    const draw = () => { const kept = page.keepEdits!(roots[id]); roots[id]!.replaceChildren(questionCard(page, id), plain()); page.restoreEdits!(roots[id], kept); }; draw();
    for (const [at, words] of ["Europe", "too early"].entries()) { const field = fields(roots[id]!)[at]!; field.value = words; heard[`${id} input`]!({ target: field }); }
    await page.postJson!("/api/agents/viewed", {}, undefined, { keepEdits: true }); draw();
    assert.deepEqual(fields(roots[id]!).map(field => field.value), ["Europe", "too early"], id);
  }
});

test("what is written about one thing is let go only by a request about it; a form named for nothing shows what the server holds after any (INV-3550)", async () => {
  const parts = ["view", "need-focus", "screen-body"], roots = Object.fromEntries(parts.map(id => [id, el("div")])), replies = [true];
  const page = pageFunctions([...EDITS, "editSentBy", "postJson"], {
    JSON, document: { activeElement: null, querySelectorAll: (selector: string) => selector.split(", ").flatMap(one => roots[one.slice(1).split(" ")[0]!]!.querySelectorAll("[data-edited]")) },
    fetch: () => { const ok = replies.shift() ?? true; return Promise.resolve({ ok, status: ok ? 200 : 500, json: () => Promise.resolve({}) }); },
  });
  const keys = ["result:t1:changes", "result:t12:changes", "need:t2:why", "outbox:d1:body", "teach:l1:answer", "question:q1", ""];
  const draw = () => { for (const id of parts) {
    const kept = page.keepEdits!(roots[id]);
    roots[id]!.replaceChildren(...keys.map(key => { const box = el("textarea"); if (key) box.dataset.editKey = key; else { box.placeholder = "Name"; box.value = "saved"; } return box; }));
    page.restoreEdits!(roots[id], kept);
  } };
  const left = () => parts.map(id => keys.filter((_, at) => fields(roots[id]!)[at]!.value === "typed"));
  const after = async (path: string, body: unknown, gone: string[]) => {
    draw(); for (const id of parts) for (const field of fields(roots[id]!)) type(field, "typed");
    await page.postJson!(path, body).catch(() => {}); draw();
    assert.deepEqual(left(), parts.map(() => keys.filter(key => !gone.includes(key))), JSON.stringify(body));
  };
  await after("/api/tasks/update", { id: "t1", status: "doing", note: "typed" }, ["result:t1:changes", ""]);
  await after("/api/tasks/update", { id: "t9", snoozeUntil: "tomorrow" }, [""]);
  await after("/api/outbox/decide", { id: "d1", decision: "edit", body: "typed" }, ["outbox:d1:body", ""]);
  await after("/api/prompt", { agent: "ada", conversation: "main", text: "hello" }, [""]);
  await after("/api/prompt", { questionId: "q1", text: "typed" }, ["question:q1", ""]);
  replies.unshift(false);
  await after("/api/tasks/update", { id: "t1", status: "doing", note: "typed" }, []);
});

/** An Outbox draft's row, drawn by the page's own inboxRow, over a store of the test's own. */
function outboxPage() {
  const posts: unknown[] = [], store = { ui: { forms: {} as Record<string, unknown> } };
  const globals: Record<string, unknown> = {
    document: { activeElement: null }, el, t: (key: string) => key, store, posts,
    itemTitle: (item: { title: string }) => item.title, owedText: () => "", ignoredLine: () => "", initial: () => "A", inboxPlace: () => null, isTask: () => false,
    openPanel() {}, openChat() {}, landOn() {}, canOperateInstallation: () => false, unsentReplyActs() {}, failed(error: Error) { throw error; },
    nextNeedOf: () => null, needActs() {}, resultActs() {}, laterButton: () => el("button"), taskRows: () => [], readAgain() {}, render() {},
    postJson: (path: string, body: unknown) => { posts.push([path, body]); return Promise.resolve({}); },
    getJson: () => Promise.resolve({ drafts: [{ id: "d1", body: "Dear Ann, the invoice is attached." }] }),
  };
  const page = pageFunctions([...EDITS, "inboxRow", "reminderEnds", "settle"], globals);
  const item = { kind: "outbox", ref: "d1", title: "Reply to Ann" };
  const draw = () => { const view = el("div"); view.appendChild(page.inboxRow!(item, false)); return view; };
  const button = (view: Node, label: string) => all(view).find(node => node.tagName === "BUTTON" && node.text === label)!;
  return { page, store, draw, button, posts };
}

test("a reason being typed to refuse a draft, and a draft being changed, are still open with their words after the list is drawn again (04-F5)", async () => {
  const p = outboxPage();
  let view = p.draw();
  p.button(view, "ui.next.act.deny").press!();
  type(fields(view)[0]!, "Not before Friday");
  // Something else arrives and the inbox is drawn again from nothing.
  let again = p.draw();
  p.page.restoreEdits!(again, p.page.keepEdits!(view));
  assert.deepEqual(fields(again).map(field => [field.placeholder, field.value]), [["ui.next.outbox.why", "Not before Friday"]], "the form is open, with what was typed");
  // Its button still refuses with those words.
  p.button(again, "ui.next.act.deny").press!(); // the row's own Refuse opens the form again; the form's is the last
  const go = all(again).filter(node => node.tagName === "BUTTON" && node.text === "ui.next.act.deny").at(-1)!;
  type(fields(again)[0]!, "Not before Friday"); go.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(p.posts.at(-1))), ["/api/outbox/decide", { id: "d1", decision: "reject", reason: "Not before Friday" }]);
  assert.deepEqual(Object.keys(p.store.ui.forms), [], "a decided draft's form is closed for good");
  // Changing the draft: the whole draft is read, and the box with the person's changes survives a redraw.
  view = p.draw();
  p.button(view, "ui.next.act.editDraft").press!();
  await new Promise(resolve => setImmediate(resolve));
  type(fields(view)[0]!, "Dear Ann, the invoice follows on Friday.");
  again = p.draw();
  p.page.restoreEdits!(again, p.page.keepEdits!(view));
  assert.deepEqual(fields(again).map(field => field.value), ["Dear Ann, the invoice follows on Friday."]);
});

test("the work's \"…\" menu and the stop confirmation stay open when the panel is drawn again, and close when the person says so (04-F5)", async () => {
  const store = { ui: { forms: {} as Record<string, unknown> } };
  const preview = { token: "tok", resources: [{ kind: "fork", id: "f1" }, { kind: "pause", id: "a1" }], participants: [] };
  const globals: Record<string, unknown> = {
    el, t: (key: string) => key, tCount: (key: string, n: number) => `${key}:${n}`, store, document: { querySelectorAll: () => [] }, agentName: () => "Ada", renderPanel() {}, loadPanel() {}, readAgain() {}, toast() {}, failed(error: Error) { throw error; },
    getJson: () => Promise.resolve(preview), postJson: () => Promise.resolve({}), updateTask() {},
  };
  const page = pageFunctions(["wireSplitMenu", "placeSplitMenu", "closeSplitMenus", "stopWorkGroup", "stopWorkCuts", "stopWorkKeeps", "stopWorkMenu", "stopWorkStart", "stopWorkHeld", "stopWorkConfirm", "stopWorkSend"], globals);
  (globals as { STOP_WORK_GROUPS: unknown }).STOP_WORK_GROUPS = { pause: "approval" };
  (globals as { STOP_WORK_ORDER: unknown }).STOP_WORK_ORDER = ["fork", "approval", "other"];
  const task = { id: "t1", title: "Quarterly report" };
  const foot = () => { const acts = el("div", "acts"); acts.appendChild(page.stopWorkMenu!(task, acts)); page.stopWorkHeld!(task, acts); return acts; };
  let acts = foot();
  const menu = (root: Node) => all(root).find(node => node.cls === "split-menu")!;
  assert.equal(menu(acts).hidden, true);
  all(acts).find(node => node.text === "…")!.press!({ stopPropagation() {} });
  assert.equal(menu(foot()).hidden, false, "the menu pressed open is open in the panel drawn again");
  // Stop is chosen; what it cuts off is the confirmation, in place of the buttons; the panel is drawn again.
  acts = foot();
  all(acts).find(node => node.text === "ui.next.stopWork.item")!.press!();
  await new Promise(resolve => setImmediate(resolve));
  acts = foot();
  assert.equal(all(acts).some(node => node.getAttribute("data-stop-work") === "t1"), true, "the confirmation is still there after the redraw");
  assert.equal(menu(acts) === undefined || menu(acts).hidden, true, "and the menu that led to it is closed");
  // Keep it: the confirmation goes, and stays gone.
  all(acts).find(node => node.text === "ui.next.stopWork.keep")!.press!();
  assert.equal(all(foot()).some(node => node.getAttribute("data-stop-work") === "t1"), false);
});

test("inbox folds only like routine requests and acknowledges just the displayed expired drafts", async () => {
  const calls: unknown[] = [];
  const state = { readOnly: false };
  const page = pageFunctions(["inboxGroups", "appendInboxRows"], {
    el, next: state, t: (k: string) => k, readAgain() {}, failed: assert.fail,
    postJson: async (path: string, body: unknown) => { calls.push([path, body]); return { ok: true }; },
    inboxRow: (x: { ref: string }) => el("div", "row", x.ref), runWhen: (at: number) => new Date(at).toISOString().slice(0, 16),
  });
  const show = (items: unknown[]) => {
    const root = el("div");
    page.appendInboxRows!(root, items, true);
    return root;
  };
  const base = { kind: "exception", agentId: "a", decision: false, resolution: { kind: "expired", subject: "watch", help: "no_grant" },
    expired: { unsent: true, boxId: "one", target: "group", at: "2026-12-01T00:00:00Z" } };
  const items = [{ ...base, ref: "one" }, { ...base, ref: "two" },
    { ...base, ref: "other", expired: { ...base.expired, boxId: "two" } },
    { ...base, ref: "otherTarget", expired: { ...base.expired, target: "other" } },
    { ...base, ref: "unknown", resolution: { ...base.resolution, help: "unconfirmed" } },
    { ...base, ref: "waiting", kind: "outbox", decision: true }];
  const list = show(items);
  assert.equal(list.kids.length, 5);
  const buttons = all(list).filter(x => x.tagName === "BUTTON");
  assert.equal(buttons.length, 1);
  await buttons[0]!.press!();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), ["one","two"].map(id => ["/api/outbox/decide", { id, decision: "acknowledge" }]));
  state.readOnly = true;
  assert.equal(all(show(items)).some(x => x.tagName === "BUTTON"), false);
  const duty = { kind: "risk", process: "watch", version: 0 };
  const risk = { kind: "exception", agentId: "a", duty, place: { view: "auto", routine: "watch" } };
  const sub = show([{ ...risk, ref: "r1" }, { ...risk, ref: "r2" }, { ...risk, ref: "ongoing", duty: { ...duty, version: 1 } }, { ...risk, ref: "urgent", urgent: true }]);
  assert.equal(sub.kids.length, 3);
  assert.equal(sub.kids[0]!.tagName, "DETAILS");
  assert.match(sub.textContent, /r1r2/);
  assert.equal(all(sub).some(x => x.tagName === "BUTTON"), false);
});

test("an idle inbox refreshes at host notice retirement and replaces its prior deadline", () => {
  const slot: { timer?: number } = {}, timers = new Map<number, () => void>(), reads: string[] = [];
  const page = pageFunctions(["installAttention"], {
    store: {}, storeRead: () => slot, storeInstallAttention: () => "installed", sliceSoon: (name: string) => reads.push(name),
    clearTimeout: (id: number) => timers.delete(id), setTimeout: (fn: () => void, ms: number) => { timers.set(ms, fn); return ms; },
  });
  page.installAttention!({ retireInMs: 6000 });
  page.installAttention!({ retireInMs: 100 });
  assert.deepEqual([...timers.keys()], [1100]);
  timers.get(1100)!();
  assert.deepEqual(reads, ["attention"]);
  page.installAttention!({});
  assert.equal(timers.size, 0);
});
