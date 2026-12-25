/**
 * ShowUI at the host: what the catalog admits, what one call becomes on the wire, and
 * what a later process can redraw. The validation claims matter most — they are the
 * promise that the page never receives a surface it would refuse — so each refusal is
 * tested by its reason, the text the agent is handed back.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  actionText,
  compileSurface,
  parseActionText,
  SHOW_UI_CATALOG_ID,
  SHOW_UI_COMPONENTS,
  SHOW_UI_FUNCTIONS,
  showUIRequiresPerson,
  showUiCatalog,
  SurfaceLedger,
  type A2uiMessage,
  type SurfaceRecord,
} from "./show-ui.ts";
import { DataContext, MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core/v0_9";
import { surfaceDrawOf, tableColumns } from "./show-ui-catalog.ts";
import { dispatchTool, PERSON_FACING_TOOLS, FORK_WITHHELD_TOOLS } from "./tools.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const card = [
  { id: "root", component: "Column", children: ["title", "pick"] },
  { id: "title", component: "Text", text: "Which plan?", variant: "h3" },
  { id: "pick", component: "Button", child: "pick-label", action: { event: { name: "pick", context: { choice: "a" } } } },
  { id: "pick-label", component: "Text", text: "Plan A" },
];

test("the catalog is the named subset of the basic catalog, and nothing more", () => {
  const catalog = showUiCatalog();
  assert.equal(catalog.id, SHOW_UI_CATALOG_ID);
  const names = [...catalog.components.keys()].sort();
  assert.deepEqual(names, [...SHOW_UI_COMPONENTS].sort());
  assert.ok(!names.includes("Image") && !names.includes("Video"), "nothing that carries an external URL");
  assert.ok(names.includes("Table") && names.includes("Tabs"), "lumenbox's own and the wider basic set (INV-1280)");
});

test("a first call creates the surface; the same surface again only updates it; close deletes it", () => {
  const first = compileSurface({ surface: "s1", components: card }, undefined);
  assert.ok(first.ok, first.ok ? "" : first.reason);
  assert.deepEqual(first.send.map(message => Object.keys(message)[1]), ["createSurface", "updateComponents"]);
  const existing: SurfaceRecord = { agentId: "a1", agentName: "Ada", conversation: "main", surfaceId: "s1", messages: first.full, at: "t" };
  const again = compileSurface({ surface: "s1", components: card, data: { choice: "a" } }, existing);
  assert.ok(again.ok, again.ok ? "" : again.reason);
  assert.deepEqual(again.send.map(message => Object.keys(message)[1]), ["updateComponents", "updateDataModel"]);
  assert.equal(again.full.length, 3, "the full list still starts with createSurface");
  const closed = compileSurface({ surface: "s1", close: true }, existing);
  assert.ok(closed.ok && closed.send.length === 1 && "deleteSurface" in closed.send[0]! && closed.full.length === 0);
  const nothing = compileSurface({ surface: "s9", close: true }, undefined);
  assert.ok(!nothing.ok && /no card "s9"/.test(nothing.reason));
});

test("what the catalog refuses, with the reason the agent reads", () => {
  const outside = compileSurface({ surface: "s", components: [{ id: "root", component: "Image", url: "https://x/y.png" }] }, undefined);
  assert.ok(!outside.ok && /"Image" \(root\) is not in the catalog/.test(outside.reason), outside.ok ? "" : outside.reason);
  const unknownProperty = compileSurface({ surface: "s", components: [{ id: "root", component: "Text", text: "hi", colour: "red" }] }, undefined);
  assert.ok(!unknownProperty.ok && /colour/.test(unknownProperty.reason), unknownProperty.ok ? "" : unknownProperty.reason);
  const dangling = compileSurface({ surface: "s", components: [{ id: "root", component: "Column", children: ["ghost"] }] }, undefined);
  assert.ok(!dangling.ok && /ghost/.test(dangling.reason), dangling.ok ? "" : dangling.reason);
  const noRoot = compileSurface({ surface: "s", components: [{ id: "top", component: "Text", text: "hi" }] }, undefined);
  assert.ok(!noRoot.ok && /id "root"/.test(noRoot.reason));
  const local = compileSurface(
    { surface: "s", components: [{ id: "root", component: "Button", child: "l", action: { functionCall: { call: "openUrl", args: {} } } }, { id: "l", component: "Text", text: "go" }] },
    undefined
  );
  assert.ok(!local.ok && /openUrl/.test(local.reason) && /not a function a card may call/.test(local.reason));
  const empty = compileSurface({ surface: "s", components: [] }, undefined);
  assert.ok(!empty.ok && /non-empty/.test(empty.reason));
});

test("the action line round-trips, with and without context", () => {
  const line = actionText({ name: "pick", surfaceId: "s1", context: { choice: "a", note: "x: y" } });
  assert.equal(line, '[Action "pick" on card s1: {"choice":"a","note":"x: y"}]');
  assert.deepEqual(parseActionText(line), { name: "pick", surfaceId: "s1", context: { choice: "a", note: "x: y" } });
  assert.deepEqual(parseActionText(actionText({ name: "ok", surfaceId: "plan" })), { name: "ok", surfaceId: "plan" });
  assert.equal(parseActionText("hello"), undefined);
});

test("the ledger survives a restart, latest line wins, closed stays closed", () => {
  const dir = tempDir("agentbox-surfaces-");
  const path = join(dir, "surfaces.jsonl");
  try {
    const first = new SurfaceLedger(path);
    const record: SurfaceRecord = { agentId: "a1", agentName: "Ada", conversation: "main", surfaceId: "s1", messages: [], at: "t1" };
    first.record(record);
    first.record({ ...record, title: "Plan", at: "t2" });
    first.record({ ...record, surfaceId: "s2", at: "t3" });
    first.close("a1", "main", "s2");
    appendFileSync(path, '{"kind":"surf');
    const second = new SurfaceLedger(path);
    assert.equal(second.get("a1", "main", "s1")?.title, "Plan");
    assert.equal(second.get("a1", "main", "s2"), undefined);
    assert.equal(second.list("a1").length, 1);
    assert.ok(readFileSync(path, "utf8").split("\n").length >= 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the tool hands the card to the host and reports where it went; a refusal is an error with the reason", async () => {
  const shown: unknown[] = [];
  const context = {
    agent: { id: "a1", profile: { name: "Ada" } },
    conversation: "main",
    registry: {} as never,
    bus: {} as never,
    personCanAnswer: true,
    showUI: async (input: { surface: string; close?: boolean }) => {
      shown.push(input);
      return input.surface === "bad" ? { error: 'Component "Image" (root) is not in the catalog.' } : { where: "in the app" };
    },
  } as unknown as Parameters<typeof dispatchTool>[2];
  const ok = await dispatchTool("ShowUI", { surface: "plan", components: card, title: "Plans" }, context);
  assert.ok(!ok.isError, ok.text);
  assert.match(ok.text, /Shown in the app as card plan/);
  assert.match(ok.text, /Your turn does not end|continue, or stop/);
  assert.equal((shown[0] as { title?: string }).title, "Plans");
  const bad = await dispatchTool("ShowUI", { surface: "bad", components: card }, context);
  assert.ok(bad.isError && /Not shown: Component "Image"/.test(bad.text));
  const closed = await dispatchTool("ShowUI", { surface: "plan", close: true }, context);
  assert.ok(!closed.isError && /Closed card plan/.test(closed.text));
  const badId = await dispatchTool("ShowUI", { surface: "has space" }, context);
  assert.ok(badId.isError);
  const nobody = await dispatchTool("ShowUI", { surface: "plan", components: card }, { ...(context as object), showUI: undefined } as never);
  assert.ok(nobody.isError && /nobody to show/.test(nobody.text));
  assert.ok(PERSON_FACING_TOOLS.has("ShowUI") && FORK_WITHHELD_TOOLS.has("ShowUI"));
  assert.equal(showUIRequiresPerson({ surface: "status", components: [{ id: "root", component: "Text", text: "Working" }] }), false);
  assert.equal(showUIRequiresPerson({ surface: "status", close: true }), false);
  assert.equal(showUIRequiresPerson({ surface: "tabs", components: [{ id: "root", component: "Tabs" }] }), false);
  assert.equal(showUIRequiresPerson({ surface: "form", components: [{ id: "root", component: "TextField", label: "Name" }] }), true);
  assert.equal(showUIRequiresPerson({ surface: "approval", components: [{ id: "root", component: "Approve" }] }), true);
  assert.equal(showUIRequiresPerson({ surface: "table", components: [{ id: "root", component: "Table", selectable: true }] }), true);
});

test("what the first live run sent is read as what it meant: `{item: [...]}` arrays unwrapped, `type` as `component` (2026-10-19)", () => {
  const sent = {
    surface: "pick-option",
    components: [
      { id: "root", type: "Column", children: { item: ["intro", "row"] } },
      { id: "intro", type: "Text", text: "点下面一个按钮。" },
      { id: "row", type: "Row", children: { item: { item: ["btnA", "btnB"] } } },
      { id: "btnA", type: "Button", action: { event: { name: "pick", context: { choice: "a" } } }, child: "al" },
      { id: "al", type: "Text", text: "方案 A" },
      { id: "btnB", type: "Button", action: { event: { name: "pick", context: { choice: "b" } } }, child: "bl" },
      { id: "bl", type: "Text", text: "方案 B" },
    ],
  };
  const compiled = compileSurface(sent, undefined);
  assert.ok(compiled.ok, compiled.ok ? "" : compiled.reason);
  const components = (compiled.full[1] as { updateComponents: { components: Record<string, unknown>[] } }).updateComponents.components;
  assert.deepEqual(components[0], { id: "root", component: "Column", children: ["intro", "row"] });
  assert.deepEqual(components[2]!.children, ["btnA", "btnB"]);
  assert.ok(components.every(component => !("type" in component)));
  // A single wrapped id is still a list of one.
  const one = compileSurface({ surface: "s", components: [{ id: "root", component: "Column", children: { item: "t" } }, { id: "t", component: "Text", text: "x" }] }, undefined);
  assert.ok(one.ok, one.ok ? "" : one.reason);
});

test("a Table is in the catalog with its rows and selection bound to the data model; a wrong shape is refused by name (INV-1280)", () => {
  const card = [
    { id: "root", component: "Column", children: ["t", "go"] },
    { id: "t", component: "Table", columns: [{ key: "name", label: "Name" }, { key: "size", label: "Size", align: "end" }], rows: { path: "/rows" }, selectable: true, value: { path: "/picked" }, caption: "bytes" },
    { id: "go", component: "Button", child: "gl", action: { event: { name: "pick", context: { rows: { path: "/picked" } } } } },
    { id: "gl", component: "Text", text: "Use these" },
  ];
  const ok = compileSurface({ surface: "files", components: card, data: { rows: [{ name: "a.txt", size: 12 }], picked: [] } }, undefined);
  assert.ok(ok.ok, ok.ok ? "" : ok.reason);
  const bad = compileSurface({ surface: "files", components: [{ id: "root", component: "Table", columns: "Name", rows: [] }] }, undefined);
  assert.ok(!bad.ok && /Table.*columns/.test(bad.reason), bad.ok ? "" : bad.reason);
  const invented = compileSurface({ surface: "files", components: [{ id: "root", component: "Table", columns: [{ key: "a", label: "A" }], rows: [], striped: true }] }, undefined);
  assert.ok(!invented.ok && /striped/.test(invented.reason), invented.ok ? "" : invented.reason);
  // Columns are optional (INV-3342): the rows' fields in first-seen order, a field that is a number wherever present is a number column.
  const bare = compileSurface({ surface: "bare", components: [{ id: "root", component: "Table", rows: { path: "/rows" } }], data: { rows: [] } }, undefined);
  assert.ok(bare.ok, bare.ok ? "" : bare.reason);
  assert.deepEqual(tableColumns(undefined, [{ name: "a", size: 1 }, { size: null, name: "b", owner: "Mia" }, "junk"]), [
    { key: "name", label: "name" }, { key: "size", label: "size", kind: "number" }, { key: "owner", label: "owner" },
  ]);
  assert.deepEqual(tableColumns([{ key: "x", label: "X" }], [{ y: 1 }]), [{ key: "x", label: "X" }], "named columns are the agent's");
  const link = compileSurface({ surface: "l", components: [{ id: "root", component: "Link", to: "https://example.com/a" }] }, undefined);
  assert.ok(link.ok, link.ok ? "" : link.reason);
});

test("Progress, Markdown, Code and Approve are in the catalog; an Approve without actions gets approve/reject events (INV-1280)", () => {
  const card = [
    { id: "root", component: "Column", children: ["p", "m", "c", "a"] },
    { id: "p", component: "Progress", title: "Deploy", steps: { path: "/steps" }, label: "building" },
    { id: "m", component: "Markdown", text: "# Hi\n\n- one\n- two" },
    { id: "c", component: "Code", text: "-a\n+b", variant: "diff", title: "x.ts" },
    { id: "a", component: "Approve", title: "Ship it?", detail: "to prod" },
  ];
  const ok = compileSurface({ surface: "d", components: card, data: { steps: [{ label: "build", status: "doing" }] } }, undefined);
  assert.ok(ok.ok, ok.ok ? "" : ok.reason);
  const approve = (ok.full[1] as { updateComponents: { components: Record<string, unknown>[] } }).updateComponents.components.find(c => c.id === "a")!;
  assert.deepEqual(approve.onApprove, { event: { name: "approve" } });
  assert.deepEqual(approve.onReject, { event: { name: "reject" } });
  const kept = compileSurface({ surface: "d", components: [{ id: "root", component: "Approve", onApprove: { event: { name: "ship", context: { env: "prod" } } } }] }, undefined);
  assert.ok(kept.ok, kept.ok ? "" : kept.reason);
  const comp = (kept.full[1] as { updateComponents: { components: Record<string, unknown>[] } }).updateComponents.components[0]!;
  assert.deepEqual(comp.onApprove, { event: { name: "ship", context: { env: "prod" } } }, "the agent's own event is kept");
  assert.deepEqual(comp.onReject, { event: { name: "reject" } });
});

test("a data-only or patch call moves an existing card without resending components; a card may call catalog functions but not openUrl (INV-1280)", () => {
  const first = compileSurface({ surface: "p", components: [{ id: "root", component: "Progress", title: "Deploy", steps: { path: "/steps" } }], data: { steps: [{ label: "build", status: "doing" }] } }, undefined);
  assert.ok(first.ok, first.ok ? "" : first.reason);
  const existing: SurfaceRecord = { agentId: "a", agentName: "Ada", conversation: "main", surfaceId: "p", messages: first.full, at: "t" };
  const moved = compileSurface({ surface: "p", patch: [{ path: "/steps/0/status", value: "done" }] }, existing);
  assert.ok(moved.ok, moved.ok ? "" : moved.reason);
  assert.deepEqual(moved.send, [{ version: "v0.9", updateDataModel: { surfaceId: "p", path: "/steps/0/status", value: "done" } }]);
  assert.equal(moved.full.length, first.full.length, "a card moved many times is still one card to keep");
  assert.deepEqual(moved.full.at(-1), { version: "v0.9", updateDataModel: { surfaceId: "p", path: "/", value: { steps: [{ label: "build", status: "done" }] } } });
  const whole = compileSurface({ surface: "p", data: { steps: [] } }, existing);
  assert.ok(whole.ok && whole.send.length === 1 && "updateDataModel" in whole.send[0]!);
  const badPatch = compileSurface({ surface: "p", patch: [{ path: "steps", value: 1 }] }, existing);
  assert.ok(!badPatch.ok && /starting with/.test(badPatch.reason));
  const nothingYet = compileSurface({ surface: "q", data: { x: 1 } }, undefined);
  assert.ok(!nothingYet.ok && /Pass `components`/.test(nothingYet.reason), "no card to move yet");
  // Functions: a catalog function in a property is fine; openUrl is not a thing a card does.
  const fn = compileSurface({ surface: "f", components: [{ id: "root", component: "Text", text: { call: "formatNumber", args: { value: 1234.5 } } }] }, undefined);
  assert.ok(fn.ok, fn.ok ? "" : fn.reason);
  const open = compileSurface({ surface: "f", components: [{ id: "root", component: "Button", child: "l", action: { functionCall: { call: "openUrl", args: { url: "https://x" } } } }, { id: "l", component: "Text", text: "go" }] }, undefined);
  assert.ok(!open.ok && /openUrl/.test(open.reason) && /Available/.test(open.reason), open.ok ? "" : open.reason);
  // The wider basic catalog, without Image.
  const tabs = compileSurface({ surface: "t", components: [{ id: "root", component: "Tabs", tabs: [{ title: "A", child: "a" }] }, { id: "a", component: "Text", text: "x" }] }, undefined);
  assert.ok(tabs.ok, tabs.ok ? "" : tabs.reason);
  const image = compileSurface({ surface: "i", components: [{ id: "root", component: "Image", url: "https://x/y.png" }] }, undefined);
  assert.ok(!image.ok && /not in the catalog/.test(image.reason));
});

test("moving a card's data keeps what the person entered where the agent changed nothing; what it changed or dropped is the agent's (INV-3340)", () => {
  const components = [
    { id: "root", component: "Column", children: ["name", "steps"] },
    { id: "name", component: "TextField", label: "Name", value: { path: "/name" } },
    { id: "steps", component: "Progress", steps: { path: "/steps" } },
  ];
  const first = compileSurface({ surface: "form", components, data: { name: "", note: "x", steps: [{ label: "build", status: "doing" }] } }, undefined);
  assert.ok(first.ok, first.ok ? "" : first.reason);
  const existing: SurfaceRecord = { agentId: "a", agentName: "Ada", conversation: "main", surfaceId: "form", messages: first.full, at: "t" };
  const next = { name: "", steps: [{ label: "build", status: "done" }] };
  // The page: the agent's card, then the person types, then the agent's update arrives.
  const page = (send: readonly A2uiMessage[]) => {
    const processor = new MessageProcessor([showUiCatalog()], undefined, { validationConfig: STRICT_VALIDATION });
    processor.processMessages(first.full as never);
    processor.getSurface("form")!.dataModel.set("/name", "Mia");
    processor.processMessages(send as never);
    return processor.getSurface("form")!.dataModel.get("/") as Record<string, unknown>;
  };
  for (const call of [{ surface: "form", data: next }, { surface: "form", components, data: next }]) {
    const moved = compileSurface(call, existing);
    assert.ok(moved.ok, moved.ok ? "" : moved.reason);
    assert.ok(moved.send.every(message => !("updateDataModel" in message) || message.updateDataModel.path !== "/"), "the root is never replaced on a card already showing");
    const shown = page(moved.send);
    assert.equal(shown.name, "Mia", "the agent sent the same empty name: the person's entry stays");
    assert.deepEqual(shown.steps, next.steps, "what the agent changed is the agent's");
    assert.ok(!("note" in shown), "a key the agent dropped is gone");
    // Rebuilt from nothing (a reload, another page), the card is the agent's latest data.
    const fresh = new MessageProcessor([showUiCatalog()], undefined, { validationConfig: STRICT_VALIDATION });
    fresh.processMessages(moved.full as never);
    assert.deepEqual(fresh.getSurface("form")!.dataModel.get("/"), next);
  }
  // When the agent does change a path the person edited, the agent's value wins: it said so.
  const reset = compileSurface({ surface: "form", data: { ...next, name: "Bo" } }, existing);
  assert.ok(reset.ok && page(reset.send).name === "Bo");
});

test("a card computes on the page from its own data: a bound number drives arithmetic with no round trip; other functions stay refused (INV-3341)", () => {
  const text = { call: "formatString", args: { value: "${/n} bagels: ${multiply(a: ${/n}, b: 40)} g flour" } };
  const drawn = compileSurface({ surface: "bake", components: [
    { id: "root", component: "Column", children: ["n", "out"] },
    { id: "n", component: "Slider", label: "Bagels", min: 1, max: 12, value: { path: "/n" } },
    { id: "out", component: "Text", text },
  ], data: { n: 3 } }, undefined);
  assert.ok(drawn.ok, drawn.ok ? "" : drawn.reason);
  const processor = new MessageProcessor([showUiCatalog()], undefined, { validationConfig: STRICT_VALIDATION });
  processor.processMessages(drawn.full as never);
  const surface = processor.getSurface("bake")!;
  const read = (value: unknown) => new DataContext(surface, "/").resolveDynamicValue(value);
  assert.equal(read(text), "3 bagels: 120 g flour");
  surface.dataModel.set("/n", 7); // the person drags the slider
  assert.equal(read(text), "7 bagels: 280 g flour");
  assert.equal(read({ call: "greater_than", args: { a: { path: "/n" }, b: 6 } }), true, "a comparison can drive a visibility or a tone");
  // Every name on the list is a function the catalog really has: a misspelt one would be admitted by the host and fail on the page.
  assert.deepEqual([...showUiCatalog().functions.keys()].sort(), [...SHOW_UI_FUNCTIONS].sort());
  const outside = compileSurface({ surface: "x", components: [{ id: "root", component: "Text", text: { call: "fetchJson", args: {} } }] }, undefined);
  assert.ok(!outside.ok && /fetchJson/.test(outside.reason) && /multiply/.test(outside.reason), outside.ok ? "" : outside.reason);
});

test("Chart and FilePreview are in the catalog; a FilePreview path outside the work directory is refused with the bound (INV-1280, INV-1736)", () => {
  const ok = compileSurface({ surface: "r", components: [
    { id: "root", component: "Column", children: ["c", "f"] },
    { id: "c", component: "Chart", kind: "bar", title: "Latency", points: { path: "/p" }, unit: "ms" },
    { id: "f", component: "FilePreview", path: "/home/box/work/report.md", lines: 10 },
  ], data: { p: [{ label: "p50", value: 12 }] } }, undefined);
  assert.ok(ok.ok, ok.ok ? "" : ok.reason);
  for (const path of ["/etc/passwd", "/home/box/work/../secret", "report.md"]) {
    const bad = compileSurface({ surface: "r", components: [{ id: "root", component: "FilePreview", path }] }, undefined);
    assert.ok(!bad.ok && /under \/home\/box\/work/.test(bad.reason), `${path}: ${bad.ok ? "accepted" : bad.reason}`);
  }
  // A host box's work directory is its own; /home/box does not exist there, and a file in it is
  // what the Files panel serves (INV-1736). A Link is bounded the same way.
  const workDir = "/Users/ada/lumenbox";
  const card = (path: string) => compileSurface({ surface: "r", workDir, components: [{ id: "root", component: "Column", children: ["f", "l"] }, { id: "f", component: "FilePreview", path }, { id: "l", component: "Link", text: "it", to: path }] }, undefined);
  const host = card(`${workDir}/x.md`);
  assert.ok(host.ok, host.ok ? "" : host.reason);
  for (const path of ["/home/box/work/x.md", `${workDir}/../x.md`, "/Users/ada/other/x.md"]) {
    const bad = card(path);
    assert.ok(!bad.ok && bad.reason.includes(`under ${workDir};`), `${path}: ${bad.ok ? "accepted" : bad.reason}`);
  }
});

test("an Approve's top-level context is the context of both presses (seen live, 2026-10-19)", () => {
  const ok = compileSurface({ surface: "f", components: [{ id: "root", component: "Approve", title: "Use these?", context: { rows: { path: "/picked" } } }], data: { picked: ["a"] } }, undefined);
  assert.ok(ok.ok, ok.ok ? "" : ok.reason);
  const comp = (ok.full[1] as { updateComponents: { components: Record<string, unknown>[] } }).updateComponents.components[0]!;
  assert.deepEqual(comp.onApprove, { event: { name: "approve", context: { rows: { path: "/picked" } } } });
  assert.deepEqual(comp.onReject, { event: { name: "reject", context: { rows: { path: "/picked" } } } });
  assert.ok(!("context" in comp));
});

test("the data model gets the {item: [...]} reading too: a Table bound to wrapped rows has rows (INV-1285)", () => {
  const ok = compileSurface({ surface: "m", components: [{ id: "root", component: "Table", columns: [{ key: "card", label: "卡" }], rows: { path: "/rows" } }], data: { rows: { item: [{ card: "t1" }, { card: "t2" }] }, steps: { item: { item: [{ label: "a", status: "done" }] } } } }, undefined);
  assert.ok(ok.ok, ok.ok ? "" : ok.reason);
  const value = (ok.full[2] as { updateDataModel: { value: Record<string, unknown> } }).updateDataModel.value;
  assert.deepEqual(value.rows, [{ card: "t1" }, { card: "t2" }]);
  assert.deepEqual(value.steps, [{ label: "a", status: "done" }]);
  const existing: SurfaceRecord = { agentId: "a", agentName: "Mia", conversation: "main", surfaceId: "m", messages: ok.full, at: "t" };
  const patched = compileSurface({ surface: "m", patch: [{ path: "/rows", value: { item: [{ card: "t3" }] } }] }, existing);
  assert.ok(patched.ok, patched.ok ? "" : patched.reason);
  assert.deepEqual((patched.send[0] as { updateDataModel: { value: unknown } }).updateDataModel.value, [{ card: "t3" }]);
});

test("Badge, KeyValue, Stat, Callout and Link are in the catalog; a Link goes to a box file, a task or http(s) only (INV-1286)", () => {
  const ok = compileSurface({ surface: "b", components: [
    { id: "root", component: "Column", children: ["s", "k", "c", "l1", "l2", "l3", "t"] },
    { id: "s", component: "Stat", label: "review", value: "6", delta: "+2", tone: "warn" },
    { id: "k", component: "KeyValue", items: [{ key: "owner", value: "Bob" }, { key: "state", value: "blocked", tone: "danger" }] },
    { id: "c", component: "Callout", tone: "warn", title: "Mind", text: "t245 **first**" },
    { id: "l1", component: "Link", text: "report", to: "/home/box/work/report.md" },
    { id: "l2", component: "Link", text: "t245", to: "t245" },
    { id: "l3", component: "Link", text: "spec", to: "https://a2ui.org/" },
    { id: "t", component: "Table", columns: [{ key: "task", label: "卡", kind: "link" }, { key: "st", label: "状态", kind: "badge" }, { key: "n", label: "N", kind: "number" }], rows: [{ task: "t1", st: "review", n: 3 }] },
  ] }, undefined);
  assert.ok(ok.ok, ok.ok ? "" : ok.reason);
  for (const to of ["/etc/hosts", "javascript:alert(1)", "ftp://x/y", "task-12"]) {
    const bad = compileSurface({ surface: "b", components: [{ id: "root", component: "Link", text: "x", to }] }, undefined);
    assert.ok(!bad.ok && /none of these/.test(bad.reason), `${to}: ${bad.ok ? "accepted" : bad.reason}`);
  }
  const kind = compileSurface({ surface: "b", components: [{ id: "root", component: "Table", columns: [{ key: "a", label: "A", kind: "pill" }], rows: [] }] }, undefined);
  assert.ok(!kind.ok && /kind/.test(kind.reason));
});

test("a chained {item: [A, {item: [B, …]}]} list flattens to the list, and \"true\" is true where a boolean is meant (seen live, 2026-10-19)", () => {
  const sent = {
    surface: "mb", components: [
      { id: "root", component: "Column", children: { item: { item: ["t"] } } },
      { id: "t", component: "Table", selectable: "true", sortable: "false", rows: { path: "/rows" },
        columns: { item: { item: [{ key: "task", label: "卡" }, { item: [{ key: "owner", label: "owner" }, { item: [{ key: "status", label: "状态", kind: "badge" }, { item: { key: "need", label: "等你" } }] }] }] } } },
    ], data: { rows: [] },
  };
  const ok = compileSurface(sent, undefined);
  assert.ok(ok.ok, ok.ok ? "" : ok.reason);
  const table = (ok.full[1] as { updateComponents: { components: Record<string, unknown>[] } }).updateComponents.components[1]!;
  assert.deepEqual((table.columns as { key: string }[]).map(column => column.key), ["task", "owner", "status", "need"]);
  assert.equal(table.selectable, true);
  assert.equal(table.sortable, false);
});

test("a card is the same whether it is drawn live or replayed from the record, whatever the host had to read into it (INV-3357)", () => {
  const cases: Record<string, unknown>[] = [
    // What the tool's own description teaches: a context on the Approve, for both presses.
    { surface: "a", components: [{ id: "root", component: "Column", children: ["ap"] }, { id: "ap", component: "Approve", title: "Go?", context: { plan: { path: "/plan" } } }], data: { plan: "A" } },
    // A provider that wraps every nested array, in the components and in the data.
    { surface: "b", components: [{ id: "root", component: "Column", children: { item: ["t", "rows"] } }, { id: "t", component: "Text", text: "Rows" },
      { id: "rows", component: "Table", rows: { path: "/rows" }, selectable: "true" }], data: { rows: { item: [{ name: "a" }, { name: "b" }] } } },
    // `type` for `component`, a path with spaces round it, and a patch after the data.
    { surface: "c", components: [{ id: "root", type: "Column", children: ["f"] }, { id: "f", component: "FilePreview", path: " /home/box/work/a.md " }],
      data: { n: 1 }, patch: [{ path: "/n", value: 2 }] },
  ];
  for (const input of cases) {
    const live = compileSurface(input as never, undefined);
    assert.ok(live.ok, JSON.stringify(live));
    assert.deepEqual(surfaceDrawOf(input)!.messages, live.full, `replay of ${String(input.surface)} draws what the host stored`);
    // And what is stored draws on the page's own strict processor, which is what turned the replay into an error.
    const page = new MessageProcessor([showUiCatalog()], undefined, { validationConfig: STRICT_VALIDATION });
    assert.doesNotThrow(() => page.processMessages(surfaceDrawOf(input)!.messages as never));
  }
});
