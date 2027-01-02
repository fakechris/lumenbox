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
  const globals: Record<string, unknown> = { store: { ui: { forms } }, document: { activeElement: null }, el, t: (key: string) => key, sendQuestionAnswer: () => {} };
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
    store: { ui: { forms: {} } }, el, t: (key: string) => key, toast: (words: string) => said.push(words), JSON,
    document: { activeElement: null, querySelectorAll: () => view.querySelectorAll("[data-edited]") },
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
    sendQuestionAnswer: (_item: unknown, words: string) => { sent.push(words); },
  };
  const page = pageFunctions([...EDITS, "questionAnswerForm", "editSentBy", "requestFailed", "unreadableResponse", "postJson"], globals);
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
  const page = pageFunctions([...EDITS, "questionAnswerForm", "editsStart", "editSentBy", "requestFailed", "unreadableResponse", "postJson"], {
    store: { ui: { forms: {} } }, el, t: (key: string) => key, sendQuestionAnswer: () => {}, toast: () => {}, JSON, $: (id: string) => roots[id],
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
  const page = pageFunctions([...EDITS, "editSentBy", "requestFailed", "unreadableResponse", "postJson"], {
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
  const page = pageFunctions(["wireSplitMenu", "placeSplitMenu", "closeSplitMenus", "stopWorkGroup", "stopWorkCuts", "stopWorkKeeps", "stopWorkMenu", "stopWorkStart", "readSlot", "slotIn", "readAsking", "readLatest", "askLatest", "stopWorkHeld", "stopWorkConfirm", "stopWorkSend"], globals);
  (globals as { STOP_WORK_GROUPS: unknown }).STOP_WORK_GROUPS = { pause: "approval" };
  (globals as { STOP_WORK_ORDER: unknown }).STOP_WORK_ORDER = ["fork", "approval", "other"];
  const task = { id: "t1", title: "Quarterly report" };
  const foot = () => { const acts = el("div", "acts"); acts.appendChild(page.stopWorkMenu!(task, acts)); page.stopWorkHeld!(task, acts); return acts; };
  let acts = foot();
  const menu = (root: Node) => all(root).find(node => node.cls.split(" ")[0] === "split-menu")!;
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

/** The times "Remind me later" offers, drawn by the page's own functions, with requests a test answers by hand. */
function laterPage() {
  const forms: Record<string, unknown> = {}, sent: { body: unknown; ok(): void; refuse(): void }[] = [], said: string[] = [];
  const globals: Record<string, unknown> = {
    el, store: { ui: { forms } }, t: (key: string) => key, chat: { changing: "" }, need: { refusing: "" }, panel: { taskId: "" }, cards: { splitOpen: "" },
    document: { querySelectorAll: () => [], querySelector: () => null }, agentName: () => "Ada", render() {}, renderPanel() {}, loadPanel() {}, openPanel() {}, readAgain() {}, refreshSoon() {},
    nextNeedOf: (row: { family: string }) => row.family, nextLaterTimes: () => [{ key: "evening", at: "E" }, { key: "tomorrow", at: "2026-12-25T09:00:00Z" }],
    toast: (text: string) => said.push(text), failed: () => said.push("failed"),
    postJson: (_path: string, body: unknown) => new Promise<void>((resolve, reject) => sent.push({ body, ok: resolve, refuse: () => reject(new Error("no")) })),
  };
  const page = pageFunctions(["putOffUntil", "laterClose", "laterTimes", "laterButton", "needActs", "sayNeed", "resultActs", "wireSplitMenu", "placeSplitMenu", "closeSplitMenus"], globals);
  const draws: Record<string, (id: string) => Node> = {
    "the card of a request": id => { const box = el("div"); page.needActs!(box, { id, family: "act", title: id }); return box; },
    "the menu beside a refusal": id => { const box = el("div"); page.needActs!(box, { id, family: "release", title: id }); return box; },
    "the card of a result": id => { const box = el("div"); page.resultActs!(box, { id, title: id }); return box; },
    "a row of the inbox": id => { const box = el("div"); box.appendChild(page.laterButton!(id, () => {})); return box; },
  };
  const buttons = (box: Node, label: string) => all(box).filter(node => node.tagName === "BUTTON" && node.text === label && !(node.parentNode!.cls === "split-menu" && node.parentNode!.hidden));
  return { page, forms, sent, said, draws, buttons, settle: () => new Promise(resolve => setImmediate(resolve)) };
}

test("the times \"Remind me later\" opened stay open on the same request when the page is drawn again, and the one picked is sent once (INV-3549)", async () => {
  for (const place of ["the card of a request", "the menu beside a refusal", "the card of a result", "a row of the inbox"]) {
    const p = laterPage(), draw = p.draws[place]!, tomorrow = "ui.next.later.tomorrow";
    const opener = place === "the menu beside a refusal" ? "▾" : "ui.next.act.snooze";
    assert.equal(p.buttons(draw("t1"), tomorrow).length, 0, `${place}: closed until asked`);
    p.buttons(draw("t1"), opener)[0]!.press!();
    const again = draw("t1");
    assert.equal(p.buttons(again, tomorrow).length, 1, `${place}: still open after a redraw`);
    assert.equal(p.buttons(draw("t2"), tomorrow).length, 0, `${place}: another request's are not`);
    // Picked, and the page is drawn again before the answer: neither the button pressed nor the new one sends it again.
    const picked = p.buttons(again, tomorrow)[0]!;
    picked.press!(); picked.press!();
    const waiting = all(draw("t1")).find(node => node.text === tomorrow);
    if (waiting) { assert.equal(waiting.disabled, true, `${place}: waits for the answer`); waiting.press!(); }
    assert.deepEqual(JSON.parse(JSON.stringify(p.sent.map(one => one.body))), [{ id: "t1", snoozeUntil: "2026-12-25T09:00:00Z" }], place);
    // Refused: the same choice is there to press again.
    p.sent[0]!.refuse(); await p.settle();
    assert.deepEqual(p.said, ["failed"]);
    const retry = p.buttons(draw("t1"), tomorrow)[0]!;
    assert.equal(retry.disabled, false, `${place}: can be picked again`);
    retry.press!(); p.sent[1]!.ok(); await p.settle();
    assert.deepEqual([p.said.at(-1), Object.keys(p.forms)], ["ui.next.done.snoozed", []], `${place}: put off, and closed for the next time`);
  }
});

test("a request answered another way leaves no times open on what it asks next, and a menu closed by a press elsewhere stays closed (INV-3549)", async () => {
  const p = laterPage(), card = p.draws["the card of a request"]!, menu = p.draws["the menu beside a refusal"]!;
  p.buttons(card("t1"), "ui.next.act.snooze")[0]!.press!();
  p.buttons(card("t1"), "ui.next.need.done")[0]!.press!(); p.sent[0]!.ok(); await p.settle();
  assert.equal(p.buttons(card("t1"), "ui.next.later.tomorrow").length, 0);
  p.buttons(menu("t3"), "▾")[0]!.press!();
  p.page.closeSplitMenus!(); // the page's own click
  assert.equal(p.buttons(menu("t3"), "ui.next.later.tomorrow").length, 0);
});

test("clearing audit filters owns all dates and choices through draft replay", () => {
  const auditView = { from: "2025-01-01", to: "2025-01-02", person: "ann", kind: "", box: "", people: [{ id: "ann", name: "Ann" }], boxes: [], kinds: [], rows: [] };
  const document = { activeElement: null as Node | null };
  const page = pageFunctions([...EDITS, "auditTimelineBlock", "auditDay", "auditDateField", "auditSelect", "auditAreaWords", "auditKnown"], {
    auditView, auditExport: {}, document, el, t: String, loadAudit() {}, render() {},
  });
  const before = page.auditTimelineBlock!();
  type(fields(before)[0]!, "ann");
  type(fields(before).at(-1)!, auditView.to);
  document.activeElement = fields(before).at(-1)!;
  const redraw = page.auditTimelineBlock!();
  fields(redraw).at(-1)!.focus = () => { document.activeElement = fields(redraw).at(-1)!; };
  page.restoreEdits!(redraw, page.keepEdits!(before));
  assert.equal(document.activeElement, fields(redraw).at(-1));
  document.activeElement = null;
  all(before).find(n => n.text === "ui.next.audit.clearFilters")!.press!();
  const after = page.auditTimelineBlock!();
  page.restoreEdits!(after, page.keepEdits!(before));
  assert.equal(fields(after).at(-1)!.value, page.auditDay!(0));
  assert.equal(fields(after)[0]!.value, "");
});

test("a folder chooser survives redraws of its own publish form only", async () => {
  const next = { keptView: null as unknown };
  const orgSkills = { from: "folder", histories: new Map(), read: { asked: 0, wrote: 0, sent: 0, writing: 0 } };
  let writes = 0;
  const page = pageFunctions([...EDITS, "orgSkillPublishForm", "orgSkillPicker", "readSkillFolder", "publishOrgSkill", "orgSkillsWrite", "orgSkillsRefused", "readSlot", "writeLatest", "warnOf"], {
    next, orgSkills, el, selectOf: () => el("select"), document: { activeElement: null }, t: String,
    render() {}, toast() {}, setTimeout() {}, loadOrgSkills() {}, postJson: async () => { writes++; return { published: "notes" }; },
  });
  const before = page.orgSkillPublishForm!();
  const picker = fields(before).find(n => n.type === "file")!;
  next.keptView = page.keepEdits!(before);
  const after = page.orgSkillPublishForm!();
  assert.ok(fields(after).includes(picker));
  Object.assign(picker, { value: "notes", files: [{ name: "SKILL.md", text: async () => "notes" }] });
  all(after).find(n => n.text === "ui.next.orgSkills.publish")!.press!();
  const pending = all(page.orgSkillPublishForm!()).find(n => n.text === "ui.next.orgSkills.publish")!;
  assert.ok(pending.disabled);
  pending.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 1);
  assert.equal(picker.value, "");
  next.keptView = null;
  assert.ok(!fields(page.orgSkillPublishForm!()).includes(picker));
});

test("more usage filters opens only when it can reveal a choice", () => {
  const spend = { data: { options: { provider: [{ value: "one", tokens: 1 }] } }, more: false, filters: {} };
  const page = pageFunctions(["usageControls", "usageSelect", "usageFilter", "usageButton"], {
    spend, el, t: String, usageWord: String, usageShort: String, loadUsage() {}, usagePaint() {},
  });
  const draw = () => page.usageControls!()[1] as Node;
  assert.ok(!draw().textContent.includes("ui.usage.more"));
  spend.data.options.provider.push({ value: "two", tokens: 1 });
  all(draw()).find(n => n.text === "ui.usage.more")!.press!();
  assert.equal(fields(draw()).length, 1);
  all(draw()).find(n => n.text === "ui.usage.more")!.press!();
  assert.equal(fields(draw()).length, 0);
});

test("a library change retires in-flight catalog, health and comparison reads", async () => {
  const next = { view: "settings" };
  const skillsUi = { loadSeq: 0, data: null, catalog: null, diffs: new Map() };
  let finish!: (data: unknown) => void;
  const late = new Promise(resolve => { finish = resolve; });
  const page = pageFunctions(["loadSkillsUi", "invalidateSkillsUi", "loadUpstreamDiff", "orgSkillsWrite", "writeLatest"], {
    next, skillsUi, orgSkills: { read: { asked: 0, wrote: 0, sent: 0, writing: 0 }, histories: new Map() }, render() {}, loadOrgSkills() {}, orgSkillsRefused() {}, getJson: () => late,
  });
  page.loadSkillsUi!();
  page.loadUpstreamDiff!({ slug: "donation", orgVersion: 1 }, "library");
  await page.orgSkillsWrite!(Promise.resolve({ skills: [{ slug: "donation", version: 2 }] }));
  finish({ skills: [{ slug: "donation", version: 1 }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(skillsUi.data, null);
  assert.equal(skillsUi.catalog, null);
  assert.equal(skillsUi.diffs.size, 0);
});

test("scope drafts and tool validation follow the scope through a team redraw and removal", () => {
  const team = { scopes: [{ id: "a", name: "North" }, { id: "b", name: "South" }], allTools: ["read_file"] };
  let confirmed = false;
  const page = pageFunctions([...EDITS, "listOf", "scopesBlock", "labelled", "editSentBy"], {
    team, window: { confirm: () => confirmed }, document: { activeElement: null }, t: String, render() {},
    el(tag: string, cls: string, text: string) {
      const node = el(tag, cls, text);
      if (tag === "p") Object.defineProperty(node, "textContent", { writable: true, value: text });
      return node;
    },
  });
  const before = page.scopesBlock!();
  type(fields(before)[1]!, "write_file");
  type(fields(before)[5]!, "typo");
  const kept = page.keepEdits!(before);
  const remove = all(before).find(n => n.textContent === "ui.next.doors.remove")!;
  remove.press!();
  assert.equal(team.scopes.length, 2);
  assert.equal(fields(before)[1]!.value, "write_file");
  confirmed = true; remove.press!();
  assert.deepEqual(Array.from(team.scopes, s => s.id), ["b"]);
  const after = page.scopesBlock!();
  page.restoreEdits!(after, kept);
  const tools = fields(after)[1]!;
  assert.equal(tools.value, "typo");
  const warning = all(after).find(n => n.textContent === "ui.next.team.unknownTools")!;
  assert.equal(warning.hidden, false);
  type(tools, "read_file"); tools.press!();
  assert.equal(warning.hidden, true);
  assert.equal(page.editSentBy!(tools.dataset.editKey, { id: "b" }), false);
  assert.equal(page.editSentBy!(tools.dataset.editKey, { scopes: team.scopes }), true);
});

test("a limit survives a redraw before typing and before blur, without committing on redraw or moving to another row", () => {
  const document: { activeElement: Node | null } = { activeElement: null };
  const next: { keptView: unknown } = { keptView: null };
  const page = pageFunctions([...EDITS, "limitField"], { document, next });
  const saves: string[] = [];
  function field(key: string) {
    const events: Record<string, () => void> = {};
    const node = Object.assign(el("input"), {
      value: "20", selectionStart: 0, selectionEnd: 0,
      focus() { document.activeElement = node; },
      setSelectionRange(start: number, end: number) { node.selectionStart = start; node.selectionEnd = end; },
    });
    node.addEventListener = (name, handler) => { events[name] = handler; };
    page.limitField!(node, key, () => saves.push(key + "=" + node.value));
    return { node, events };
  }
  const first = field("ada:day"), second = field("ada:day"), last = field("ada:day"), other = field("bob:day");
  const view = el("div");
  view.appendChild(first.node);
  first.node.focus();
  first.node.setSelectionRange(0, 2);
  const selected = page.keepEdits!(view);
  view.replaceChildren(second.node);
  page.restoreEdits!(view, selected);
  assert.equal(document.activeElement, second.node);
  assert.equal(second.node.selectionEnd, 2);
  assert.equal(second.node.dataset.edited, undefined);
  type(second.node, "8");
  next.keptView = page.keepEdits!(view);
  second.events.change!();
  second.events.blur!();
  view.replaceChildren(other.node, last.node);
  page.restoreEdits!(view, next.keptView);
  next.keptView = null;
  assert.deepEqual(saves, []);
  assert.deepEqual([other.node.value, last.node.value], ["20", "8"]);
  last.events.blur!();
  assert.deepEqual(saves, ["ada:day=8"]);
});

test("a grouped limit keeps focus before typing and only acknowledges the submitted fields and values", async () => {
  const view = el("div");
  const document = { activeElement: null as Node | null, querySelectorAll: () => fields(view) };
  const page = pageFunctions([...EDITS, "limitField", "saveLimit"], { document, toast() {}, failed: assert.fail, t: String });
  function pair(root: Node) {
    return ["exchanges", "minutes"].map(key => {
      const node = el("input");
      node.focus = () => { document.activeElement = node; };
      page.limitField!(node, "guest:" + key);
      root.appendChild(node);
      return node;
    });
  }
  const old = el("div");
  pair(old)[0]!.focus();
  const [count, duration] = pair(view);
  count!.value = "4";
  page.restoreEdits!(view, page.keepEdits!(old));
  assert.equal(document.activeElement, count);
  assert.equal(count!.value, "4", "focus alone must not replace the server value");
  type(count!, "3"); type(duration!, "10");
  const settled = new Promise<void>(resolve => page.saveLimit!([count, duration], Promise.resolve(), resolve));
  type(duration!, "25");
  await settled;
  assert.equal(count!.dataset.edited, undefined);
  assert.equal(duration!.dataset.edited, "1");
});

test("somebody in the settings search stays in it, caret and all, when a read redraws the page before or while they type (INV-3905)", () => {
  const document = { activeElement: null as Node | null }, settings = { filter: "", pane: "" }, view = el("div");
  const page = pageFunctions([...EDITS, "renderSettings"], {
    document, settings, t: String, URLSearchParams, location: { search: "" }, settingsPaneAbout: String, settingsPanes: () => ["machine"], settingsShown: () => "machine", canOperateInstallation: () => false,
    renderSettingsPaneContent() {}, returnFromSettings: undefined, $: () => ({ content: { cloneNode: () => el("div") } }), render: () => render(),
    el(tag: string, cls: string, text: string) {
      const node = Object.assign(el(tag, cls, text), { selectionEnd: 0, setSelectionRange(start: number, end: number) { node.selectionStart = start; node.selectionEnd = end; } });
      const events: Record<string, () => void> = {};
      node.addEventListener = (name, run) => { events[name] = run; node.press = () => events.input!(); };
      node.focus = () => { document.activeElement = node; };
      return node;
    },
  });
  // The browser's own rule: a field taken out of the page takes the focus with it.
  const render = () => { const kept = page.keepEdits!(view); view.replaceChildren(); document.activeElement = null; page.renderSettings!(view); page.restoreEdits!(view, kept); };
  const search = () => fields(view)[0]! as Node & { selectionEnd: number };
  render(); search().focus(); render();
  assert.equal(document.activeElement, search(), "in the field, and nothing typed yet");
  Object.assign(search(), { value: "mchine", selectionStart: 1, selectionEnd: 1 }); search().press!(); render();
  assert.deepEqual([document.activeElement === search(), search().value, search().selectionStart, search().selectionEnd], [true, "mchine", 1, 1], "typing in the middle of a word goes on there");
  // Its words are the settings' own: emptied elsewhere, a redraw does not put them back.
  settings.filter = ""; render();
  assert.deepEqual([search().value, document.activeElement === search()], ["", true]);
});

test("somebody typing in a form that keeps its own draft stays in it through a redraw; its words are the draft's, never put back over it (INV-3920)", () => {
  const document = { activeElement: null as Node | null }, view = el("div");
  const model: Record<string, any> = { config: { modelDefaults: {}, settings: {} } };
  const page = pageFunctions([...EDITS, "modelDefaultsBlock", "selectOf", "labelled"], {
    document, model, settings: { me: { role: "admin" } }, t: String,
    el(tag: string, cls: string, text: string) {
      const node = Object.assign(el(tag, cls, text), { selectionEnd: 0, setSelectionRange(start: number, end: number) { node.selectionStart = start; node.selectionEnd = end; } });
      node.focus = () => { document.activeElement = node; };
      return node;
    },
  });
  const outside = () => { const box = el("input"); box.placeholder = "Name"; return box; };
  const redraw = () => { const kept = page.keepEdits!(view); view.replaceChildren(page.modelDefaultsBlock!(), outside()); document.activeElement = null; page.restoreEdits!(view, kept); };
  redraw();
  const agent = () => fields(view)[2]! as Node & { selectionEnd: number };
  agent().focus(); type(agent(), "Bot/1"); Object.assign(agent(), { selectionStart: 3, selectionEnd: 3 }); agent().press!();
  type(fields(view)[3]!, "Ada");
  redraw();
  assert.deepEqual([document.activeElement === agent(), agent().value, agent().selectionStart, agent().selectionEnd], [true, "Bot/1", 3, 3]);
  assert.equal(fields(view)[3]!.value, "Ada", "a field that keeps no draft is carried over whole, as ever");
  type(agent(), "Bot/2"); model.defaultsDraft = null; redraw();
  assert.deepEqual([agent().value, document.activeElement === agent()], ["", true], "a draft that was dropped stays dropped");
});

test("a split menu taller than the room on its side keeps to it, and one drawn open by a redraw waits above, where it lengthens nothing (INV-3922)", async () => {
  const box = (top: number, bottom: number) => ({ top, bottom });
  const classes = new Set<string>();
  const clip = { nodeType: 1, parentNode: null, overflowY: "auto", getBoundingClientRect: () => box(56, 379) };
  let anchor = box(292, 326), height = 258;
  const split = { nodeType: 1, parentNode: clip, overflowY: "visible", getBoundingClientRect: () => anchor };
  const menu = {
    hidden: false, style: {} as Record<string, string>, parentNode: split, setAttribute() {},
    classList: { add: (name: string) => { classes.add(name); }, remove: (name: string) => { classes.delete(name); }, contains: (name: string) => classes.has(name) },
    getBoundingClientRect: () => box(anchor.bottom + 4, anchor.bottom + 4 + height),
  };
  const page = pageFunctions(["wireSplitMenu", "placeSplitMenu"], { window: { innerHeight: 600 }, document: { body: null }, getComputedStyle: (node: { overflowY: string }) => node, closeSplitMenus() {} });
  page.wireSplitMenu!({ setAttribute() {}, addEventListener() {} }, menu, true);
  assert.equal(classes.has("up"), true, "above while the page is being drawn");
  await Promise.resolve();
  assert.deepEqual([classes.has("up"), menu.style.maxHeight], [true, "228px"], "292 − 56, less the gap");
  height = 200; page.placeSplitMenu!(menu);
  assert.deepEqual([classes.has("up"), menu.style.maxHeight], [true, ""], "it fits: as tall as it is");
  anchor = box(80, 114); page.placeSplitMenu!(menu);
  assert.deepEqual([classes.has("up"), menu.style.maxHeight], [false, ""], "room below: below");
});

test("a redraw waits for a control held down, and comes however the press ends; what the click draws itself is drawn at once (INV-3947)", () => {
  const heard = new Map<string, Set<(event: any) => void>>(), timers: (() => void)[] = [], drawn: string[] = [], top = {};
  const store = { ui: { press: null as unknown } }, next = { drawn: "chat" };
  const page = pageFunctions(["holdPress", "pressHolds"], {
    store, next, setTimeout: (run: () => void) => { timers.push(run); },
    window: Object.assign(top, { addEventListener: (kind: string, run: () => void) => { if (!heard.has(kind)) heard.set(kind, new Set()); heard.get(kind)!.add(run); }, removeEventListener: (kind: string, run: () => void) => { heard.get(kind)?.delete(run); } }),
  });
  const say = (type: string, pointerId = 1, target: unknown = top) => { for (const run of [...heard.get(type) ?? []]) run({ type, pointerId, target }); };
  const settle = () => { while (timers.length) timers.shift()!(); };
  const button = {}, draw = () => { drawn.push("page"); }, side = () => { drawn.push("side"); };
  const down = (more = {}, field = false) => page.holdPress!({ isPrimary: true, button: 0, pointerId: 1, target: { closest: (what: string) => what.startsWith("select") === field ? button : null }, ...more });
  for (const end of ["pointerup", "pointercancel", "contextmenu", "blur"]) {
    drawn.length = 0; down();
    assert.deepEqual([page.pressHolds!(draw), page.pressHolds!(side, { contains: () => true }), page.pressHolds!(draw), page.pressHolds!(side, { contains: () => false })], [true, true, true, false]);
    say("pointerup", 2); settle(); assert.deepEqual(drawn, [], "another finger's release is not this one's");
    say("blur", 1, { tagName: "TEXTAREA" }); settle(); assert.deepEqual(drawn, [], "nor is leaving the field that was typed in for this button");
    say(end); settle();
    assert.deepEqual([drawn, store.ui.press], [["page", "side"], null], `${end}: each once`);
    assert.equal([...heard.values()].every(runs => runs.size === 0), true, "and nothing is left listening");
  }
  drawn.length = 0; down(); page.pressHolds!(draw); say("pointerup"); say("click");
  assert.equal(page.pressHolds!(draw), false, "the click is here: its own drawing is not put off");
  settle(); assert.deepEqual(drawn, ["page"], "and what was owed is drawn after it");
  // Pressed again before the first press is settled: what the first one owed is drawn when the second is over.
  drawn.length = 0; down(); page.pressHolds!(draw); say("pointerup"); down();
  timers.shift()!(); assert.notEqual(store.ui.press, null, "the second is still held");
  say("pointerup"); settle(); assert.equal(store.ui.press, null); assert.ok(drawn.includes("page"));
  // The other button, a menu asked for with Control, and a list the browser opens hold nothing.
  for (const [more, field] of [[{ button: 2 }, false], [{ ctrlKey: true }, false], [{ isPrimary: false }, false], [{}, true]] as const) { down(more, field); assert.equal(store.ui.press, null); }
});
