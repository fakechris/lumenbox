/**
 * One card for what an agent needs from the person (INV-2496, INV-2103), drawn by the page's own script outside a browser:
 * one card for one AskSecret call, a field per item, where a secret may be used chosen per secret with what that means,
 * a warning before Save when the agent could not use it there, "Not now" per item and for the card, and a withdrawn item
 * leaving the others — and what was typed in them — as they were. In both languages. Fake values only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { tr } from "../i18n/messages.ts";
import type { Locale } from "../i18n/locale.ts";
import { NEXT_CARDS_JS } from "./next-cards-ui.ts";
import { NEXT_STORE_JS } from "./next-store-ui.ts";

/**
 * The page reads its three card lists in one answer since INV-2853 (`GET /api/cards`). A test that stands in for each list
 * on its own path is asked them together, as the server reads them; a list that failed fails the answer.
 */
function cardsAsOne(globals: Record<string, unknown>): void {
  const each = globals.getJson as (path: string) => Promise<Record<string, unknown>>;
  globals.getJson = (path: string) => path !== "/api/cards" ? each(path) : Promise.all(["/api/policy", "/api/secrets/requests", "/api/handover"].map(one => each(one)))
    .then(([policy, secrets, handover]) => ({ approvals: policy?.pending ?? [], secrets: secrets?.requests, handovers: handover?.pending ?? [] }));
}
/** The secret requests the page holds, as a read installed them. */
const seedSecrets = (globals: Record<string, unknown>, rows: unknown[]) => { (globals.store as { cards: { secrets: unknown[] } }).cards.secrets = rows; };
import { NEXT_ASK_JS } from "./next-ask-ui.ts";

const FAKE = "FAKE-KEY-0123456789abcdef";

interface Node {
  tag: string; cls: string; textContent: string; kids: Node[]; dataset: Record<string, string>; attrs: Record<string, string>; on: Record<string, () => void>;
  hidden: boolean; disabled: boolean; value: string; type: string; placeholder: string; title: string; href: string; target: string; rel: string; focused: boolean; more?: Node;
  classList: { add(name: string): void }; appendChild(kid: Node): void; addEventListener(name: string, run: () => void): void; setAttribute(name: string, value: string): void; focus(): void;
}
const el = (tag: string, cls = "", text?: unknown): Node => {
  const node: Node = {
    tag, cls, textContent: text === undefined ? "" : String(text), kids: [], dataset: {}, attrs: {}, on: {}, hidden: false, disabled: false, value: "", type: "", placeholder: "", title: "", href: "", target: "", rel: "", focused: false,
    classList: { add(name) { node.cls += ` ${name}`; } }, appendChild(kid) { node.kids.push(kid); }, addEventListener(name, run) { node.on[name] = run; },
    setAttribute(name, value) { node.attrs[name] = value; }, focus() { node.focused = true; },
  };
  return node;
};
const all = (node: Node): Node[] => [node, ...node.kids.flatMap(all), ...(node.more ? all(node.more) : [])];
const words = (node: Node): string => all(node).map(kid => kid.textContent).filter(Boolean).join(" | ");
const find = (node: Node, test: (kid: Node) => boolean): Node => { const found = all(node).find(test); assert.ok(found, "drawn"); return found; };

function page(lang: Locale, rows: Record<string, unknown>[], submit: (path: string, body: Record<string, unknown>) => Promise<unknown> = () => Promise.resolve({})) {
  const posts: { path: string; body: Record<string, unknown> }[] = [], toasts: string[] = [];
  const globals: Record<string, unknown> = {
    secretRows: rows, el, t: (key: string, vars?: Record<string, string>) => tr(key, lang, vars ?? {}),
    cardBox: (_tone: string, head: string) => { const box = el("div", "card-need"); box.appendChild(el("div", "card-head", head)); return box; },
    cardMore: (box: Node) => (box.more ??= el("div", "more")), kept: (node: Node) => node,
    postJson: (path: string, body: Record<string, unknown>) => { posts.push({ path, body: JSON.parse(JSON.stringify(body)) }); return submit(path, body); },
    toast: (text: string) => { toasts.push(text); }, loadCards: () => {}, failed: () => {}, URL, next: { view: "chat" }, render: () => {}, secretListError: false,
  };
  vm.createContext(globals);
  // The secret requests are the page store's (INV-2853): the store, and the cards that read it, hold the rows given.
  vm.runInContext(`${NEXT_STORE_JS}\n${NEXT_ASK_JS}\nvar cards = storeShowsCards({}); store.cards.secrets = secretRows;`, globals);
  const draw = (agent: unknown = { id: "ada", name: "Security operations" }) => (globals.secretAskCards as (agent: unknown) => Node[])(agent);
  return { draw, posts, toasts, set: (next: Record<string, unknown>[]) => { (globals.store as { cards: { secrets: unknown } }).cards.secrets = next; } };
}

const ROWS = [
  { agentId: "ada", agentName: "Security operations", id: "ACME_BASE_URL", kind: "value", description: "platform address", example: "https://acme.example.com/api", group: "ask-1" },
  { agentId: "ada", agentName: "Security operations", id: "ACME_COPILOT_API_KEY", kind: "secret", description: "copilot API key", steps: ["Open the console", "Create a key"],
    link: "https://console.acme.example.test/keys", use: "sandbox", usable: { host: false, sandbox: true }, group: "ask-1" },
  { agentId: "bob", agentName: "Bob", id: "BOBS", kind: "secret", description: "not Ada's", use: "host", group: "ask-2" },
];

for (const lang of ["en", "zh"] as const) {
  test(`${lang}: one card for one ask, a field each, the place a secret may be used chosen and said, a warning before Save, Not now per item and for the card`, async () => {
    const view = page(lang, ROWS);
    const drawn = view.draw();
    assert.equal(drawn.length, 1, "one card for Ada's one call; Bob's is not hers");
    const card = drawn[0]!, text = words(card);
    assert.doesNotMatch(text, /ui\.next\.|«/, "every word is in the reader's language");
    assert.match(text, /ACME_BASE_URL.*ACME_COPILOT_API_KEY/);
    const [url, key] = all(card).filter(node => node.tag === "input");
    assert.deepEqual([url!.type, key!.type], ["text", "password"], "a setting in clear, a secret as a password");
    assert.match(url!.placeholder, /acme\.example\.com/);
    const pick = find(card, node => node.tag === "select");
    assert.equal(pick.value, "sandbox", "preselected from what the agent said it needs it for");
    const means = () => all(card).filter(node => node.cls.includes("ask-means") && !node.hidden).map(node => [node.textContent, node.dataset.warn ?? ""]);
    assert.deepEqual(means(), [[tr("ui.next.ask.means.sandbox", lang), ""]]);
    assert.match(means()[0]![0]!, /联网.*发出去.*无法收回已有副本|network access.*send it elsewhere.*cannot recall copies/);
    assert.match(words(card.more!), /其他智能体.*今后.*无法收回已有副本|other agents.*future use.*cannot recall copies/);
    pick.value = "host"; pick.on.change!();
    assert.deepEqual(means(), [[tr("ui.next.ask.unusable.host", lang, { name: "Security operations" }), "1"]], "this computer only, and it has nothing there: said before Save");
    pick.value = "sandbox"; pick.on.change!();
    // The steps and the whole address, one "Show more" away.
    const link = find(card.more!, node => node.tag === "a");
    assert.equal(link.href, "https://console.acme.example.test/keys");
    assert.match(link.textContent, /console\.acme\.example\.test.*https:\/\/console\.acme\.example\.test\/keys/);
    assert.match(words(card.more!), /Create a key/);
    // Save with a field empty asks for it; nothing is sent.
    const save = find(card, node => node.textContent === tr("ui.next.ask.save", lang));
    save.on.click!();
    assert.equal(view.posts.length, 0);
    assert.ok(url!.focused);
    // The address given, the key put off for now: one answer for the card.
    url!.value = "https://acme.example.test/api";
    const notNow = all(card).filter(node => node.textContent === tr("ui.next.ask.notNow", lang));
    assert.equal(notNow.length, 2, "Not now on each item");
    key!.value = FAKE; notNow[1]!.on.click!();
    assert.ok(key!.disabled, "a put-off item's field is set aside");
    assert.equal(notNow[1]!.textContent, tr("ui.next.ask.give", lang), "and the same button takes it back");
    save.on.click!();
    assert.deepEqual(view.posts, [{ path: "/api/secrets/requests/answer", body: { answers: [{ id: "ACME_BASE_URL", value: "https://acme.example.test/api", group: "ask-1" }], skip: [{ id: "ACME_COPILOT_API_KEY", group: "ask-1" }] } }]);
    assert.ok(all(card).filter(node => node.tag === "input").every(node => node.value === ""), "no value is left on the page once sent");
  });
}

test("INV-2590: the rebuilt Hand back submission carries its handover generation", async () => {
  const posts: { path: string; body: Record<string, unknown> }[] = [], toasts: string[] = [];
  let loads = 0;
  const globals: Record<string, unknown> = {
    el, t: (key: string, vars?: Record<string, string>) => tr(key, "en", vars ?? {}),
    cardBox: (_tone: string, head: string) => { const box = el("div", "card-need", head); return box; },
    cardMore: (box: Node) => (box.more ??= el("div", "more")), kept: (node: Node) => node,
    postJson: (path: string, body: Record<string, unknown>) => { posts.push({ path, body }); return Promise.reject(Object.assign(new Error("handover changed"), { status: 409 })); },
    loadCards: () => { loads++; }, refreshSoon: () => {}, failed: () => {}, toast: (message: string) => { toasts.push(message); },
  };
  const context = vm.createContext(globals);
  vm.runInContext(`${NEXT_STORE_JS}\n${NEXT_CARDS_JS}`, context); // the cards are the page store's (INV-2853)
  globals.loadCards = () => { loads++; };
  const handoverCard = globals.handoverCard as (handover: Record<string, unknown>, agent: { id: string; name: string }) => Node;
  const card = handoverCard({ id: "handover-new", agentId: "ada", reason: "synthetic review", instruction: "Check the sample desktop" }, { id: "ada", name: "Ada" });
  find(card, node => node.textContent === "Hand back").on.click!();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [{ path: "/api/handover/back", body: { agent: "ada", id: "handover-new" } }]);
  assert.equal(toasts[0], tr("ui.next.ask.requestChanged", "en"));
  assert.equal(loads, 1, "a stale response refreshes the current card");
});

test("INV-2591: a late 409 reports after re-ask and restores only exact pending answers", async () => {
  type AskRow = { agentId: string; agentName: string; id: string; kind: string; description: string; group: string; use?: string; usable?: { host: boolean; sandbox: boolean }; steps?: string[]; link?: string };
  const oldSetting = { ...ROWS[0]!, group: "ask-old" } as AskRow;
  const unchanged = { ...ROWS[1]!, group: "ask-old" } as AskRow;
  const resolved = { agentId: "ada", agentName: "Security operations", id: "RESOLVED_SETTING", kind: "value", description: "resolved", group: "ask-old" };
  const replacement = { ...oldSetting, group: "ask-new" };
  const lateOld = { ...oldSetting, group: "ask-late-old" }, lateNew = { ...oldSetting, group: "ask-late-new" };
  const oldRows: AskRow[] = [oldSetting, unchanged, resolved];
  let resolveLate!: (value: { requests: AskRow[] }) => void, resolveFresh!: (value: { requests: AskRow[] }) => void;
  const lateList = new Promise<{ requests: AskRow[] }>(resolve => { resolveLate = resolve; });
  const freshList = new Promise<{ requests: AskRow[] }>(resolve => { resolveFresh = resolve; });
  let listReads = 0, rejectFirst!: (error: Error & { status?: number }) => void, rejectSecond!: (error: Error & { status?: number }) => void, rejectLate!: (error: Error & { status?: number }) => void;
  const posts: { path: string; body: Record<string, unknown> }[] = [], toasts: string[] = [];
  const globals: Record<string, unknown> = {
    el, URL, Promise, JSON, chat: { agentId: "ada" }, next: { view: "chat" }, render: () => {}, loadThread: () => {}, localAvailable: () => false, loadThisComputer: () => {},
    t: (key: string, vars?: Record<string, string>) => tr(key, "en", vars ?? {}),
    cardBox: (_tone: string, head: string) => { const box = el("div", "card-need"); box.appendChild(el("div", "card-head", head)); return box; },
    cardMore: (box: Node) => (box.more ??= el("div", "more")), kept: (node: Node) => node,
    getJson: (path: string) => {
      if (path === "/api/policy") return Promise.resolve({ pending: [] });
      if (path === "/api/handover") return Promise.resolve({ pending: [] });
      listReads++;
      if (listReads === 1) return lateList;
      if (listReads === 2) return freshList;
      if (listReads === 4) return Promise.resolve({ requests: [lateNew] });
      return Promise.reject(new Error("synthetic refresh failure"));
    },
    postJson: (path: string, body: Record<string, unknown>) => {
      posts.push({ path, body: JSON.parse(JSON.stringify(body)) });
      return new Promise((_resolve, reject) => { if (posts.length === 1) rejectFirst = reject; else if (posts.length === 2) rejectSecond = reject; else rejectLate = reject; });
    },
    toast: (text: string) => { toasts.push(text); }, failed: () => {},
  };
  cardsAsOne(globals);
  const context = vm.createContext(globals);
  vm.runInContext(`${NEXT_STORE_JS}\n${NEXT_CARDS_JS}\n${NEXT_ASK_JS}`, context);
  const cards = globals.cards as { secrets: AskRow[] };
  seedSecrets(globals, oldRows);
  const loadCards = globals.loadCards as (invalidate?: boolean) => void, draw = globals.secretAskCards as (agent: unknown) => Node[];
  const inputFor = (card: Node, id: string) => all(find(card, node => node.dataset.ask === id)).find(node => node.tag === "input")!;
  loadCards();
  const oldCard = draw({ id: "ada", name: "Security operations" })[0]!;
  inputFor(oldCard, "ACME_BASE_URL").value = "https://old.example.test/api";
  inputFor(oldCard, "ACME_COPILOT_API_KEY").value = FAKE;
  inputFor(oldCard, "RESOLVED_SETTING").value = "FAKE-RESOLVED-0123456789abcdef";
  find(oldCard, node => node.textContent === "Save").on.click!();
  assert.deepEqual(posts[0]!.body, { answers: [
    { id: "ACME_BASE_URL", value: "https://old.example.test/api", group: "ask-old" },
    { id: "ACME_COPILOT_API_KEY", value: FAKE, scope: "sandbox", group: "ask-old" },
    { id: "RESOLVED_SETTING", value: "FAKE-RESOLVED-0123456789abcdef", group: "ask-old" },
  ], skip: [] });

  rejectFirst(Object.assign(new Error("request changed"), { status: 409 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(toasts.at(-1), tr("ui.next.ask.requestChanged", "en"));
  assert.equal(listReads, 1, "the authoritative read waits for the older in-flight list");
  resolveLate({ requests: oldRows });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(listReads, 2, "the stale list is discarded and the refresh is queued");
  resolveFresh({ requests: [replacement, unchanged] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cards.secrets.map(row => [row.id, row.group]), [["ACME_BASE_URL", "ask-new"], ["ACME_COPILOT_API_KEY", "ask-old"]]);
  assert.equal(cards.secrets.some(row => row.id === "RESOLVED_SETTING"), false, "resolved entries are not retained");
  const refreshed = draw({ id: "ada", name: "Security operations" });
  const newCard = refreshed.find(card => card.dataset.held === "ask-ask-new")!, unchangedCard = refreshed.find(card => card.dataset.held === "ask-ask-old")!;
  assert.equal(inputFor(newCard, "ACME_BASE_URL").value, "", "the replaced generation starts blank");
  assert.equal(inputFor(unchangedCard, "ACME_COPILOT_API_KEY").value, FAKE, "the exact still-pending item keeps its answer");

  const unchangedInput = inputFor(unchangedCard, "ACME_COPILOT_API_KEY"), unchangedSave = find(unchangedCard, node => node.textContent === "Save");
  unchangedSave.on.click!();
  rejectSecond(Object.assign(new Error("request changed"), { status: 409 }));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(unchangedInput.value, "", "a failed authoritative refresh does not restore unverified values");
  assert.equal(unchangedSave.disabled, false, "the unchanged card can be edited again after refresh failure");
  assert.equal(find(unchangedCard, node => node.cls.includes("ask-status")).textContent, tr("ui.next.ask.refreshFailed", "en"));
  assert.equal((globals.secretListError as boolean), true);

  seedSecrets(globals, [lateOld]);
  const lateCard = draw({ id: "ada", name: "Security operations" })[0]!, lateInput = inputFor(lateCard, "ACME_BASE_URL");
  lateInput.value = "https://old.example.test/api";
  find(lateCard, node => node.textContent === "Save").on.click!();
  loadCards(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cards.secrets.map(row => [row.id, row.group]), [["ACME_BASE_URL", "ask-late-new"]], "the other client re-asks the same key before the old POST completes");
  const reaskedCard = draw({ id: "ada", name: "Security operations" })[0]!, newInput = inputFor(reaskedCard, "ACME_BASE_URL"), newSave = find(reaskedCard, node => node.textContent === "Save");
  assert.equal(lateInput.value, "", "the replaced card's value is cleared");
  assert.equal(newInput.value, "", "the replacement starts blank");
  assert.equal(newInput.disabled, false, "the replacement is editable while the old POST is pending");
  const toastCount = toasts.length;
  rejectLate(Object.assign(new Error("request changed"), { status: 409 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(toasts.length, toastCount + 1, "the old completion still reports the changed request");
  assert.equal(toasts.at(-1), tr("ui.next.ask.requestChanged", "en"));
  assert.equal(cards.secrets[0]!.group, "ask-late-new", "the old completion leaves the new request pending");
  assert.equal(newInput.value, "", "the old value is never copied into the replacement");
  assert.equal(newInput.disabled, false, "the old completion does not disable the replacement");
  assert.equal(newSave.disabled, false, "the replacement remains submittable");
  assert.equal(listReads, 4, "an already reconciled replacement is not refreshed by the old completion");
});

test("a failed save can be retried; a late list cannot restore it over a new request, and GET failure keeps that request editable", async () => {
  const oldRequest = { agentId: "ada", agentName: "Security operations", id: "ACME_COPILOT_API_KEY", kind: "secret", description: "copilot API key", group: "ask-old" };
  type AskRow = typeof oldRequest;
  const newRequest = { ...oldRequest, group: "ask-new" };
  let resolveOld!: (value: { requests: AskRow[] }) => void;
  const oldList = new Promise<{ requests: AskRow[] }>(resolve => { resolveOld = resolve; });
  let listReads = 0, serverRequests: AskRow[] = [oldRequest], rejectFirst!: (error: Error) => void, resolveRetry!: (value: unknown) => void, resolveQueuedList!: (value: { requests: AskRow[] }) => void;
  const posts: { path: string; body: Record<string, unknown> }[] = [], toasts: string[] = [];
  const globals: Record<string, unknown> = {
    el, URL, Promise, JSON, chat: { agentId: "ada" }, next: { view: "chat" }, render: () => {}, loadThread: () => {}, localAvailable: () => false, loadThisComputer: () => {},
    t: (key: string, vars?: Record<string, string>) => tr(key, "en", vars ?? {}),
    cardBox: (_tone: string, head: string) => { const box = el("div", "card-need"); box.appendChild(el("div", "card-head", head)); return box; },
    cardMore: (box: Node) => (box.more ??= el("div", "more")), kept: (node: Node) => node,
    getJson: (path: string) => {
      if (path === "/api/policy") return Promise.resolve({ pending: [] });
      if (path === "/api/handover") return Promise.resolve({ pending: [] });
      if (path !== "/api/secrets/requests") return Promise.resolve({});
      listReads++;
      if (listReads === 1) return oldList;
      if (listReads === 2) return new Promise(resolve => { resolveQueuedList = resolve; });
      return Promise.reject(new Error("synthetic network failure"));
    },
    postJson: (path: string, body: Record<string, unknown>) => {
      posts.push({ path, body: JSON.parse(JSON.stringify(body)) });
      return new Promise((resolve, reject) => { if (posts.length === 1) rejectFirst = reject; else resolveRetry = resolve; });
    },
    toast: (text: string) => { toasts.push(text); }, failed: () => {},
  };
  cardsAsOne(globals);
  const context = vm.createContext(globals);
  vm.runInContext(`${NEXT_STORE_JS}\n${NEXT_CARDS_JS}\n${NEXT_ASK_JS}`, context);
  const cards = globals.cards as { secrets: AskRow[] };
  seedSecrets(globals, [oldRequest]);
  const loadCards = globals.loadCards as () => void, draw = globals.secretAskCards as (agent: unknown) => Node[];
  loadCards(); // This list began before the answer and deliberately arrives last.
  const oldCard = draw({ id: "ada", name: "Security operations" })[0]!;
  const oldInput = all(oldCard).find(node => node.tag === "input")!, save = find(oldCard, node => node.textContent === "Save");
  const oldStatus = find(oldCard, node => node.cls.includes("ask-status"));
  oldInput.value = FAKE;
  save.on.click!();
  assert.equal(oldInput.value, "", "the field clears while the answer is in flight");
  assert.equal(oldStatus.textContent, tr("ui.next.ask.saving", "en"));
  assert.equal(save.disabled, true, "the pending save cannot be submitted twice");

  rejectFirst(new Error("synthetic failure"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cards.secrets[0]!.group, "ask-old", "a failed first attempt stays pending");
  assert.equal(oldInput.value, FAKE, "the failed value is restored for retry");
  assert.equal(oldStatus.textContent, tr("ui.next.ask.answerFailed", "en"));
  assert.equal(save.disabled, false);

  save.on.click!();
  assert.equal(oldInput.value, "", "the retry clears the field while pending");
  assert.equal(save.disabled, true);
  resolveRetry({});
  serverRequests = [newRequest];
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cards.secrets.length, 0, "the completed request is removed before its queued refresh");

  resolveOld({ requests: [oldRequest] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cards.secrets.length, 0, "the late snapshot cannot restore the completed request before the fresh read");
  resolveQueuedList({ requests: serverRequests });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cards.secrets.map(row => row.group), ["ask-new"], "the late snapshot is discarded and the queued refresh keeps the new group");
  const newCard = draw({ id: "ada", name: "Security operations" })[0]!, newInput = all(newCard).find(node => node.tag === "input")!;
  assert.equal(newInput.disabled, false, "a fresh request for the same id remains editable");
  newInput.value = "FAKE-NEW-0123456789abcdef";

  loadCards();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cards.secrets.map(row => row.group), ["ask-new"], "a failed GET preserves the latest pending list");
  assert.equal(newInput.value, "FAKE-NEW-0123456789abcdef", "a failed GET preserves the new request's input");
  assert.equal(find(newCard, node => node.cls.includes("ask-status")).textContent, tr("ui.next.ask.refreshFailed", "en"));
  assert.equal((globals.secretListError as boolean), true);
  assert.equal(posts.length, 2);
});

test("a secret saved for its sandbox carries the choice; the whole card put off; an item withdrawn leaves the others and what was typed in them", async () => {
  const view = page("en", ROWS.slice(0, 2));
  let card = view.draw()[0]!;
  const key = all(card).filter(node => node.tag === "input")[1]!;
  key.value = FAKE;
  view.set([ROWS[1]!]); // the agent withdrew the address
  card = view.draw()[0]!;
  assert.deepEqual(all(card).filter(node => node.tag === "input").map(node => node.value), [FAKE], "the key field, with what was typed in it");
  view.set([{ ...ROWS[1]!, agentId: "bob", agentName: "Bob", group: "ask-9" }]); // Ada's ask gone unsent, Bob asks for the same name
  assert.deepEqual(all(view.draw({ id: "bob", name: "Bob" })[0]!).filter(node => node.tag === "input").map(node => node.value), [""], "what was typed for Ada never fills Bob's card");
  view.set([ROWS[1]!]);
  card = view.draw()[0]!;
  find(card, node => node.textContent === "Save").on.click!();
  assert.deepEqual(view.posts.at(-1)!.body, { answers: [{ id: "ACME_COPILOT_API_KEY", value: FAKE, group: "ask-1", scope: "sandbox" }], skip: [] });
  await new Promise(resolve => setImmediate(resolve));
  view.set(ROWS.slice(0, 2).map(row => ({ ...row, group: "ask-reopened" })));
  card = view.draw()[0]!;
  find(card, node => node.textContent === "Not now").on.click!();
  assert.deepEqual(view.posts.at(-1)!.body, { answers: [], skip: [{ id: "ACME_BASE_URL", group: "ask-reopened" }, { id: "ACME_COPILOT_API_KEY", group: "ask-reopened" }] });
});

test("Settings → Team → Secrets says who may use a secret where, and when it was last used, and changes where in place (INV-2496)", async () => {
  const { pageFunctions, fakeEl, texts } = await import("./testing/first-screen-page.ts");
  const posts: { path: string; body: unknown }[] = [];
  const team = { vault: { secrets: [{ id: "ACME_COPILOT_API_KEY", description: "copilot key", grants: [{ holder: "agent:ada", sandbox: true }, { holder: "principal:chris" }] }], neededBy: {},
    lastUsed: { ACME_COPILOT_API_KEY: { agentId: "ada", agentName: "Security operations", where: "sandbox", at: "2026-11-30T10:00:00.000Z" } } } };
  // What the vault holds by the time a button is pressed: a card has since lent the key to Bob as well.
  const now = { ...team.vault, secrets: [{ ...team.vault.secrets[0]!, grants: [...team.vault.secrets[0]!.grants, { holder: "agent:bob" }] }] };
  const { secretHolder, secretsBlock } = pageFunctions(["secretHolder", "secretHoldersTyped", "secretsBlock", "readSlot", "slotIn", "readLatest", "askLatest", "writeLatest", "writeNext"], {
    team, next: { agents: { ada: { id: "ada", name: "Security operations" }, bob: { id: "bob", name: "Ops, night" }, ops: { id: "ops", name: "Ops" } } }, el: fakeEl, t: (key: string, vars?: Record<string, string>) => tr(key, "en", vars ?? {}),
    postJson: (path: string, body: unknown) => { posts.push({ path, body: JSON.parse(JSON.stringify(body)) }); return Promise.resolve({ secrets: [] }); }, getJson: () => Promise.resolve(now),
    labelled: (_label: string, node: unknown) => node, listOf: (text: string) => text.split(","), toast: () => {}, failed: () => {}, render: () => {}, Date,
  });
  const block = secretsBlock!(), shown = texts(block).join(" | ");
  assert.match(shown, /Revoking access cannot recall copies/);
  assert.match(shown, /Security operations: this computer and its sandbox, principal:chris: this computer only/);
  assert.match(shown, /last used by Security operations, in its sandbox/);
  const all = (node: { kids: unknown[] }): { text: string; press?: () => void; kids: unknown[] }[] => [node as never, ...node.kids.flatMap(kid => all(kid as never))];
  all(block).find(node => node.text === "This computer only for Security operations")!.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posts, [{ path: "/api/vault", body: { id: "ACME_COPILOT_API_KEY", grants: [{ holder: "agent:ada" }, { holder: "principal:chris" }, { holder: "agent:bob" }] } }],
    "only that grant changes, Bob's newer one stays; the value is not sent");
  // A new value for the same holders: who could use it in the sandbox still can.
  const [id, value, holders, sites, save] = block.kids.slice(-5) as unknown as (Record<string, unknown> & { press?: () => void })[];
  Object.assign(id!, { value: "ACME_COPILOT_API_KEY", focus() {} }); value!.value = FAKE; holders!.value = "Security operations,Ops, night"; sites!.value = ""; // by the names the list shows, one with a comma in it
  save!.press!();
  id!.value = "SOMETHING_ELSE"; // edited while the vault is read: this Save still writes what was typed when it was pressed
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((posts.at(-1)!.body as { id: string }).id, "ACME_COPILOT_API_KEY");
  assert.deepEqual((posts.at(-1)!.body as { grants: unknown }).grants, [{ holder: "agent:ada", sandbox: true }, { holder: "agent:bob" }], "replacing the value takes no sandbox away");
  const sent = posts.length;
  Object.assign(holders!, { focus() {} }); holders!.value = "Nobody"; id!.value = "ACME_COPILOT_API_KEY"; save!.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(posts.length, sent, "a holder naming no agent is never saved as a grant");
  assert.equal(secretHolder!("agent:zed"), "zed (an agent not listed here)");
  holders!.value = "agent:zed"; save!.press!(); // a holder off this page's roster
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((posts.at(-1)!.body as { grants: unknown }).grants, [{ holder: "agent:zed" }]);
});

test("a name collision restores the field and asks before retrying with the offered name", async () => {
  const row = { agentId: "ada", group: "g", id: "SERVICE_KEY", description: "demo", kind: "secret" };
  const p = page("en", [row], async (_path, body) => {
    if (!(body.answers as { saveAs?: string }[])[0]?.saveAs) throw Object.assign(new Error("conflict"), {
      status: 409, data: { code: "secret-name-conflict", id: row.id, saveAs: "MY_SERVICE_KEY" },
    });
  });
  const box = p.draw()[0]!, input = find(box, node => node.tag === "input"), save = find(box, node => node.textContent === "Save");
  input.value = "test-only";
  save.on.click!();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(input.value, "test-only");
  assert.equal(p.posts.length, 1);
  assert.ok(all(box).some(node => node.textContent.includes("MY_SERVICE_KEY")));
  assert.deepEqual(p.toasts, []);
  save.on.click!();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(p.posts[1]?.body.answers, [{ id: row.id, group: "g", value: "test-only", scope: "host", saveAs: "MY_SERVICE_KEY" }]);
  assert.equal(input.value, "");
  assert.equal(p.draw().length, 0);
});

test("a card says how many of its items are below what can be seen, against whichever edge cuts it off (INV-2499)", () => {
  const drawn = page("en", ROWS).draw()[0]!;
  assert.equal(find(drawn, node => node.cls === "ask-below").hidden, true, "nothing said until it is measured where the card is shown");
  const rect = (top: number, bottom: number) => ({ top, bottom, height: bottom - top });
  type Part = { overflowY: string; rect: { top: number; bottom: number; height: number }; parentElement: Part | null };
  const dialog: Part = { overflowY: "auto", rect: rect(60, 300), parentElement: null };
  const list: Part = { overflowY: "visible", rect: rect(80, 400), parentElement: dialog };
  const fields = [rect(100, 130), rect(200, 230), rect(320, 350)].map(at => ({ getBoundingClientRect: () => at }));
  const hint = { hidden: false, getBoundingClientRect: () => rect(276, 300) };
  const shown = (part: Part) => Object.assign(part, { getBoundingClientRect: () => part.rect, querySelectorAll: () => fields });
  shown(dialog); shown(list);
  const globals: Record<string, unknown> = { window: { innerHeight: 600 }, getComputedStyle: (part: Part) => ({ overflowY: part.overflowY }) };
  vm.createContext(globals); vm.runInContext(NEXT_ASK_JS, globals);
  const below = globals.secretAskBelow as (box: unknown) => number;
  const box = { querySelector: (sel: string) => sel === ".ask-items" ? list : sel === ".ask-below" ? hint : null };
  assert.equal(below(box), 1, "the dialog's edge, less the line saying it, hides the third");
  dialog.rect = rect(60, 360); hint.hidden = true;
  assert.equal(below(box), 0, "all three seen in a taller dialog");
  list.overflowY = "auto"; list.rect = rect(80, 220);
  assert.equal(below(box), 2, "where the list scrolls on its own, its own edge");
  (globals.window as { innerHeight: number }).innerHeight = 120;
  assert.equal(below(box), 3, "and the window's");
});
