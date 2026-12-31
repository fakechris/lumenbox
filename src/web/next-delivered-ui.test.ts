/**
 * Delivered files on the page (INV-2740), drawn by the page's own functions: the work panel's Result and the Review tab
 * list one entry per file with its versions, a press opens the kept copy in place, and a path in the conversation that
 * was delivered opens that copy rather than the box's file.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { pageFunctions } from "./testing/first-screen-page.ts";

interface Node {
  tag: string; cls: string; text: string; kids: Node[]; attrs: Record<string, string>; dataset: Record<string, string>;
  href?: string; src?: string; textContent?: string; parent?: Node; press?: () => void;
  appendChild(kid: Node): Node; insertBefore(kid: Node, before: Node): Node; remove(): void; setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null; addEventListener(name: string, run: () => void): void; classList: { add(name: string): void };
}
const el = (tag: string, cls = "", text?: unknown): Node => {
  const node: Node = {
    tag, cls, text: text === undefined ? "" : String(text), kids: [], attrs: {}, dataset: {},
    appendChild(kid) { kid.remove(); kid.parent = node; node.kids.push(kid); return kid; },
    insertBefore(kid, before) { kid.parent = node; node.kids.splice(Math.max(0, node.kids.indexOf(before)), 0, kid); return kid; },
    remove() { if (node.parent) node.parent.kids = node.parent.kids.filter(kid => kid !== node); },
    setAttribute(name, value) { node.attrs[name] = value; }, getAttribute(name) { return node.attrs[name] ?? null; },
    addEventListener(_name, run) { node.press = run; },
    classList: { add: name => { node.cls += " " + name; } },
  };
  return node;
};
const all = (node: Node): Node[] => [node, ...node.kids.flatMap(all)];
const words = (node: Node): string => all(node).map(kid => kid.text || kid.textContent || "").join(" ");
const t = (key: string, values?: { n?: number }) => key + (values?.n !== undefined ? `(${values.n})` : "");

const DRAWN = ["handedFilesIn", "panelRequest", "documentLabel",
  "deliveredWhere", "deliveredFiles", "deliverableAddress", "deliverablePreview", "toggleDelivered", "deliveredWhen",
  "deliveredEntry", "deliveredInto", "fileRow", "embedInto", "openDeliveredPath", "openDeliveredFile", "resultBlock", "section"];

function page(rows: unknown[] = []) {
  const fetched: string[] = [], opened: string[] = [];
  const globals: Record<string, unknown> = {
    el, t, need: { previews: {} }, store: { ui: { deliveredPreviews: { panel: {}, review: {} } } }, taskRows: () => rows, DELIVERED_WORK: "/home/box/work", HOST_NOTES: {},
    PREVIEW_KIND: { md: "text", png: "image" }, bytes: (size: number) => `${size} B`, rich: (text: string, cls: string) => el("div", cls, text),
    failed: (error: unknown) => { throw error; }, agentName: (id: string) => id, agoText: () => "now", reportBlock: () => el("div"), REPORT_ORDER: [],
    document: { createElement: (tag: string) => el(tag) }, openPanel: (id: string) => opened.push(id),
    // Comments on a preview are next-comments-ui.test.ts's: here they are a box that is drawn and nothing more.
    commentState: () => ({ box: el("div", "comments"), threads: [] }), loadComments: () => {}, commentableText: () => el("div"), commentablePicture: (_state: unknown, img: Node) => img,
    fetch: (address: string) => { fetched.push(address); return Promise.resolve({ text: () => Promise.resolve("# Release notes 0.4.18") }); },
  };
  return { drawn: pageFunctions(DRAWN, globals), globals, fetched, opened };
}

/** The walk's work after a send-back: the notes delivered twice, a line of evidence about them and one about nothing delivered. */
const task = {
  id: "t7", title: "Release notes", history: [], createdAt: "2026-12-05T08:00:00.000Z",
  deliverables: [
    { id: "d1", name: "notes.md", path: "/home/box/work/notes.md", relativePath: "notes.md", size: 30, note: "first draft", at: "2026-12-05T09:00:00.000Z" },
    { id: "d2", name: "notes.md", path: "/home/box/work/notes.md", relativePath: "notes.md", size: 36, note: "with the version", at: "2026-12-05T10:00:00.000Z" },
  ],
  reading: { evidence: ["/home/box/work/notes.md: the release notes, v2", "/home/box/work/check.log: 0 failures"] },
};

test("the request shows file metadata without inventing a link, and the result leads with the document name", () => {
  const { drawn } = page();
  const request = drawn.panelRequest!("Check the list.\n\n[随这条消息收到的文件: /work/inbox/list.pdf (application/pdf, 235 bytes)]") as Node;
  assert.equal(request.text, "Check the list.");
  assert.deepEqual(request.kids[0]?.kids.map(item => item.text), ["list.pdf", "235 B"]);
  assert.equal(request.kids[0]?.attrs["data-document"], "PDF");
  assert.ok(!all(request).some(node => node.tag === "a"));
  const path = "chats/example/outbox/notes.md";
  const panel = drawn.resultBlock!({ ...task, deliverables: [{ ...task.deliverables[1], relativePath: path }] }) as Node;
  const file = all(panel).find(node => node.cls === "file")!;
  assert.equal(file.attrs.title, path);
  assert.equal(file.attrs["data-document"], "MD");
  assert.doesNotMatch(words(file), /outbox/);
  const matching = drawn.panelRequest!("Check.\n\n[随这条消息收到的文件: inbox/list.pdf]", "Check.") as Node;
  assert.equal(matching.text, "");
  assert.match(words(matching), /list\.pdf/);
  const both = drawn.resultBlock!({ ...task, deliverables: task.deliverables.map((row, i) => ({ ...row, relativePath: "set" + i + "/notes.md" })) }) as Node;
  assert.deepEqual(all(both).filter(row => row.cls === "file-folder").map(row => row.text), ["set1/", "set0/"]);
});

test("the panel's Result lists a file delivered twice once, with two versions, and a press opens it in place", async () => {
  const { drawn, fetched } = page();
  const result = drawn.resultBlock!(task) as Node;
  const entries = all(result).filter(node => node.cls === "delivered");
  assert.equal(entries.length, 1, "one entry for the one file");
  const entry = entries[0]!, open = all(entry).find(node => node.tag === "button" && node.cls === "file")!;
  assert.match(words(open), /notes\.md — with the version/, "the entry is the newest delivery");
  assert.deepEqual(all(entry).filter(node => node.cls === "version").length, 2, "both versions are listed and openable");
  assert.ok(all(entry).some(node => node.text === "ui.next.delivered.versions(2)"));
  assert.ok(all(entry).some(node => node.text === "notes.md: the release notes, v2"), "the evidence line about the file is under it");
  const other = all(result).filter(node => node.cls === "evidence");
  assert.deepEqual(other.map(node => node.text), ["check.log: 0 failures"], "other evidence is text, not drawn as a file");
  assert.ok(!all(result).some(node => node.cls === "file" && node.tag === "div"), "nothing that opens nothing is styled as a file");
  assert.doesNotMatch(words(result), /\/home\/box\/work/, "no absolute path in the panel");
  const download = all(entry).find(node => node.tag === "a")!;
  assert.deepEqual([download.text, download.href, download.attrs.download], ["ui.next.need.download", "/api/tasks/deliverable?task=t7&id=d2", "notes.md"], "download is the second action");

  open.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(open.attrs["aria-expanded"], "true");
  assert.deepEqual(fetched, ["/api/tasks/deliverable?task=t7&id=d2&inline=1"], "the newest kept copy, shown in place");
  assert.ok(all(entry).some(node => node.cls === "report" && node.text === "# Release notes 0.4.18"));
  const card = el("div");
  drawn.embedInto!(card, task);
  assert.ok(all(card).some(node => node.cls === "chip-file"), "the redrawn card has the same delivery");
  assert.ok(all(entry).some(node => node.cls === "preview"), "redrawing the card does not take the open preview out of the panel");
  assert.equal(all(card).find(node => node.cls === "chip-file")?.attrs["aria-expanded"], "false");
  const review = el("section");
  drawn.deliveredInto!(review, task, [], "review");
  all(review).find(node => node.tag === "button" && node.cls === "file")!.press!();
  assert.equal(all(review).filter(node => node.cls === "preview").length, 1);
  assert.equal(all(entry).filter(node => node.cls === "preview").length, 1, "review opens its own preview");
  const first = all(entry).filter(node => node.cls === "version")[1]!;
  first.press!();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetched.at(-1), "/api/tasks/deliverable?task=t7&id=d1&inline=1", "an earlier version opens the same way");
  open.press!();
  assert.equal(open.attrs["aria-expanded"], "false", "a second press closes it");
});

test("a kind the page cannot show still opens in place, saying so, with its download", () => {
  const { drawn } = page();
  const preview = drawn.deliverablePreview!("t7", { id: "d5", name: "deck.pptx" }) as Node;
  assert.deepEqual(preview.kids.map(node => node.text), ["ui.next.delivered.noPreview", "ui.next.need.download"]);
});

test("a path in the conversation that was delivered opens the newest kept copy on its work's panel; one nobody delivered does not", () => {
  const rows = [{ id: "t7", assigneeId: "ada", deliverables: task.deliverables.map(({ path: _path, ...rest }) => rest) }];
  const { drawn, opened } = page(rows);
  assert.equal(drawn.openDeliveredPath!("/home/box/work/notes.md", "ada", "box-1"), true);
  assert.deepEqual(opened, ["t7"]);
  const panel = drawn.resultBlock!(task) as Node;
  const bar = all(panel).find(node => node.cls === "preview")?.kids[0];
  assert.equal(bar?.cls, "delivery-bar");
  assert.equal(bar?.kids[0]?.href, "/api/tasks/deliverable?task=t7&id=d2", "download the newest version before the preview finishes loading");
  assert.equal(drawn.openDeliveredPath!("/home/box/work/draft.md", "ada", "box-1"), false, "not delivered: the box's file, as before");
  assert.equal(drawn.openDeliveredPath!("/home/box/work/notes.md", "bob", "box-1"), false, "another agent's path is its own box's file");
});

test("a comparison explains its scope and does not certify missing evidence", () => {
  const { drawn } = page();
  for (const status of ["equal", "different", "failed", "changed", "absent"]) {
    const comparisons = status === "absent" ? [] : [{ status, entry: "summary.csv" }];
    const result = drawn.resultBlock!({ ...task, deliverables: [{ ...task.deliverables[1], comparisons }] }) as Node;
    assert.ok(words(result).includes("ui.next.delivered." + status), status);
  }
});

test("an unresolved check stays visible alongside downloads even when a historical comparison matched", () => {
  const { drawn } = page();
  for (const comparison of ["changed", "missing", "equal", undefined]) {
    const result = drawn.resultBlock!({ ...task, comparison }) as Node;
    assert.equal(words(result).includes("ui.next.delivered.incomplete"), comparison === "changed" || comparison === "missing");
  }
});

test("a pair of projections describes command output, not whole-file equality", () => {
  const { drawn } = page();
  const comparisons = [{ status: "equal", mode: "extract" }];
  const result = drawn.resultBlock!({ ...task, deliverables: [{ ...task.deliverables[1], comparisons }] }) as Node;
  assert.ok(words(result).includes("ui.next.delivered.valuesMatch"));
  assert.ok(!words(result).includes("ui.next.delivered.equal"));
});
