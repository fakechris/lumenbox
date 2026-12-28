/**
 * Anchored comments on the page (INV-3346), drawn by the page's own functions: a click on a line, a Shift-click range and
 * a CSV cell pick what the server is sent; a click on a card finds the component and the Table row it landed in, from the
 * rendered element; a card drawn again with its rows in another order marks the same row; the unsent threads go in one send.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { pageFunctions } from "./testing/first-screen-page.ts";

interface N {
  tag: string; cls: string; text: string; kids: N[]; readonly children: N[]; parentNode?: N; dataset: Record<string, string>; hidden?: boolean; disabled?: boolean;
  placeholder?: string; value?: string; context?: { componentModel: { id: string } }; marked: Set<string>; on: Record<string, (e: unknown) => void>;
  classList: { add(c: string): void; remove(c: string): void; toggle(c: string, on: boolean): void };
  textContent: string; appendChild(k: N): N; replaceChildren(...k: N[]): void; replaceWith(n: N): void; addEventListener(name: string, run: (e: unknown) => void): void;
  querySelectorAll(sel: string): N[]; querySelector(sel: string): N | null; focus(): void;
}

function el(tag: string, cls = "", text?: unknown): N {
  const node: N = {
    tag, cls, text: text === undefined ? "" : String(text), kids: [], dataset: {}, marked: new Set(), on: {},
    classList: { add: c => node.marked.add(c), remove: c => node.marked.delete(c), toggle: (c, on) => on ? node.marked.add(c) : node.marked.delete(c) },
    get children() { return node.kids; },
    get textContent() { return node.text + node.kids.map(k => k.textContent).join(""); },
    set textContent(value: string) { node.text = value; node.kids = []; },
    appendChild(k) { k.parentNode = node; node.kids.push(k); return k; },
    replaceChildren(...k) { node.kids = []; for (const kid of k) node.appendChild(kid); },
    replaceWith(n) { const p = node.parentNode!; p.kids[p.kids.indexOf(node)] = n; n.parentNode = p; },
    addEventListener(name, run) { node.on[name] = run; },
    querySelectorAll(sel) { return all(node).slice(1).filter(n => matches(n, sel)); },
    querySelector(sel) { return node.querySelectorAll(sel)[0] ?? null; },
    focus() {},
  };
  return node;
}
/** What a page function made, as plain data: its objects are another context's. */
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const all = (n: N): N[] => [n, ...n.kids.flatMap(all)];
function matches(n: N, sel: string): boolean {
  if (sel === "*") return true;
  const line = /^\[data-line="(\d+)"\]$/.exec(sel); if (line) return n.dataset.line === line[1];
  const row = /^tr\[data-row-key="(.*)"\]$/.exec(sel); if (row) return n.tag === "tr" && n.dataset.rowKey === row[1];
  if (sel === ".commented") return n.marked.has("commented");
  if (sel === ".comment-line.commented") return n.cls === "comment-line" && n.marked.has("commented");
  return false;
}
const click = (n: N, extra: Record<string, unknown> = {}) => n.on.click!({ stopPropagation() {}, preventDefault() {}, shiftKey: false, target: n, ...extra });

function page() {
  const posts: { path: string; body: Record<string, unknown> }[] = [], toasts: string[] = [];
  const globals: Record<string, unknown> = {
    el, t: (key: string, v?: Record<string, unknown>) => key + (v ? JSON.stringify(v) : ""), store: { ui: { comments: {} } },
    getJson: () => Promise.resolve({ threads: [] }), toast: (text: string) => toasts.push(text), failed: (e: unknown) => { throw e; }, setTimeout: () => 0,
    postJson: (path: string, body: Record<string, unknown>) => { posts.push({ path, body }); return Promise.resolve({ outcome: "sent" }); },
  };
  const fns = pageFunctions(["readSlot", "slotIn", "readLatest", "askLatest", "commentKey", "commentQuery", "commentState", "loadComments", "anchorLabel", "commentWhen", "commentThreadNode", "commentComposer",
    "drawComments", "pickComment", "csvCells", "commentableText", "cardAnchorAt", "cardNodeFor"], globals);
  return { fns, posts, toasts, globals };
}

const fileTarget = { kind: "deliverable", taskId: "t12", deliveryId: "d1", name: "review.csv" };

test("a click picks a line, a Shift-click the range from the last one, and a CSV cell its line and column", () => {
  const { fns } = page();
  const state = fns.commentState!(fileTarget);
  const view = fns.commentableText!(state, "vendor,price\nAcme,299\nBeta,310", true) as N;
  const rows = view.kids;
  click(rows[1]!);
  assert.deepEqual(plain(state.pick), { kind: "lines", from: 2, to: 2, quote: "Acme,299" });
  click(rows[2]!, { shiftKey: true });
  assert.deepEqual(plain(state.pick), { kind: "lines", from: 2, to: 3, quote: "Acme,299\nBeta,310" });
  const price = rows[2]!.kids[1]!.kids[1]!;
  click(price);
  assert.deepEqual(plain(state.pick), { kind: "lines", from: 3, to: 3, quote: "310", column: "price" });
  assert.deepEqual(plain(fns.csvCells!('a,"b, c","say ""hi"""')), ["a", "b, c", 'say "hi"'], "a quoted comma and a doubled quote are one cell");
});

test("a click on a card names the component it landed in and the Table row, read off the rendered element", () => {
  const { fns } = page();
  const body = el("div"), table = el("lumenbox-table"), tr = el("tr"), td = el("td", "", "Acme Ltd"), days = el("td", "", "30");
  table.context = { componentModel: { id: "list" } }; tr.dataset.rowKey = "S07";
  body.appendChild(table); table.appendChild(tr); tr.appendChild(td); tr.appendChild(days);
  assert.deepEqual(plain(fns.cardAnchorAt!(td, body)), { kind: "component", componentId: "list", row: "S07", quote: "Acme Ltd · 30" });
  const text = el("a2ui-text", "", "Pick a supplier"); text.context = { componentModel: { id: "note" } }; body.appendChild(text);
  assert.deepEqual(plain(fns.cardAnchorAt!(text, body)), { kind: "component", componentId: "note", quote: "Pick a supplier" });
  assert.equal(fns.cardAnchorAt!(body, body), null, "outside any component: nothing is picked");
});

test("a card drawn again with its rows in another order marks the same row: the anchor is the row's key", () => {
  const { fns } = page();
  const draw = (keys: string[]) => {
    const body = el("div"), table = el("lumenbox-table"); table.context = { componentModel: { id: "list" } }; body.appendChild(table);
    keys.forEach(key => { const tr = el("tr"); tr.dataset.rowKey = key; table.appendChild(tr); });
    return body;
  };
  const anchor = { kind: "component", componentId: "list", row: "S07", quote: "" };
  assert.equal((fns.cardNodeFor!(draw(["S07", "S09"]), anchor) as N).dataset.rowKey, "S07");
  const again = draw(["S09", "S01", "S07"]), found = fns.cardNodeFor!(again, anchor) as N;
  assert.equal(found.dataset.rowKey, "S07");
  assert.equal(again.kids[0]!.kids.indexOf(found), 2, "the row moved; the mark followed it");
});

test("the open threads not yet sent go to the agent in one send; a queued answer says it waits", async () => {
  const { fns, posts, toasts, globals } = page();
  const state = fns.commentState!(fileTarget);
  state.threads = [
    { id: "c-1", status: "open", anchor: { kind: "lines", from: 3, to: 3, quote: "299" }, entries: [{ name: "Lily", text: "旧价格" }] },
    { id: "c-2", status: "open", sent: { at: "2026-12-21T02:05:00.000Z" }, anchor: { kind: "lines", from: 4, to: 4, quote: "" }, entries: [{ name: "Lily", text: "ok" }] },
    { id: "c-3", status: "resolved", resolvedName: "Mia", anchor: { kind: "region", x: 0, y: 0, w: 1, h: 1 }, entries: [{ name: "Lily", text: "done" }] },
    { id: "c-4", status: "open", queued: { at: "2026-12-21T02:05:00.000Z" }, anchor: { kind: "lines", from: 5, to: 5, quote: "" }, entries: [{ name: "Lily", text: "wait" }] },
  ];
  fns.drawComments!(state);
  const box = state.box as N, send = box.kids.at(-1)!;
  assert.match(send.text, /ui\.next\.comments\.send\{"n":1\}/);
  assert.match(box.kids[2]!.textContent, /ui\.next\.comments\.resolvedBy\{"name":"Mia"\}/);
  assert.match(box.kids[3]!.textContent, /ui\.next\.comments\.queued/);
  globals.postJson = (path: string, body: Record<string, unknown>) => { posts.push({ path, body }); return Promise.resolve({ outcome: "queued" }); };
  click(send);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(posts), [{ path: "/api/comments/send", body: { ids: ["c-1"] } }]);
  assert.deepEqual(toasts, ["ui.next.comments.queuedToast"]);
});
