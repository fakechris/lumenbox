/**
 * A card read into a chat: the lines are the components in document order, the buttons
 * are the presses, and the words path says exactly what to type. The mapping is the part
 * that can be wrong quietly — a button that speaks a different line from the page's
 * would split one card into two conversations.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { buttonText, surfaceCard, surfaceText } from "./surface-card.ts";
import type { A2uiMessage } from "../host/show-ui-catalog.ts";

const messages: A2uiMessage[] = [
  { version: "v0.9", createSurface: { surfaceId: "plan", catalogId: "x" } },
  {
    version: "v0.9",
    updateComponents: {
      surfaceId: "plan",
      components: [
        { id: "root", component: "Column", children: ["h", "line", "d", "pick", "name", "row"] },
        { id: "h", component: "Text", text: "Which plan?", variant: "h3" },
        { id: "line", component: "Text", text: { path: "/note" } },
        { id: "d", component: "Divider" },
        { id: "pick", component: "ChoicePicker", label: "Plan", options: [{ label: "Plan A", value: "a" }, { label: "Plan B", value: "b" }], value: { path: "/plan" } },
        { id: "name", component: "TextField", label: "Your name", value: { path: "/name" } },
        { id: "row", component: "Row", children: ["go", "skip"] },
        { id: "go", component: "Button", child: "gol", action: { event: { name: "confirm", context: { plan: { path: "/plan" }, fixed: "yes" } } } },
        { id: "gol", component: "Text", text: "Confirm" },
        { id: "skip", component: "Button", child: "skipl", action: { event: { name: "skip" } } },
        { id: "skipl", component: "Text", text: "Skip" },
      ],
    },
  },
  { version: "v0.9", updateDataModel: { surfaceId: "plan", path: "/", value: { note: "Two plans, one week.", plan: ["a"], name: "" } } },
];

test("the lines follow the document order and read bindings from the data model", () => {
  const card = surfaceCard({ surfaceId: "plan", agentName: "Ada", title: "Plans", messages });
  assert.deepEqual(card.lines, ["**Which plan?**", "Two plans, one week.", "---", "Plan", "Your name: Fill in the app"]);
});

test("a Button is a press with its static context and the bound values as they are now; a ChoicePicker option chooses", () => {
  const card = surfaceCard({ surfaceId: "plan", agentName: "Ada", messages });
  assert.deepEqual(card.buttons.map(button => button.label), ["Plan A", "Plan B", "Confirm", "Skip"]);
  assert.equal(buttonText(card, card.buttons[0]!), '[Action "choose" on card plan: {"pick":["a"]}]');
  assert.equal(buttonText(card, card.buttons[2]!), '[Action "confirm" on card plan: {"plan":["a"],"fixed":"yes"}]');
  assert.equal(buttonText(card, card.buttons[3]!), '[Action "skip" on card plan]');
});

test("the words path carries the title, the lines and what to type for each press", () => {
  const text = surfaceText(surfaceCard({ surfaceId: "plan", agentName: "Ada", title: "Plans", messages }), "ab12cd34");
  assert.ok(text.startsWith("**Plans**\n**Which plan?**"), text);
  assert.match(text, /4\. Skip/);
  assert.match(text, /Open the card in the app/);
  assert.doesNotMatch(text, /#pick-/);
  assert.doesNotMatch(text, /\[Action|fixed|on card/);
});

test("a closed surface reads as nothing; a cycle in children does not loop", () => {
  const closed = surfaceCard({ surfaceId: "plan", agentName: "Ada", messages: [...messages, { version: "v0.9", deleteSurface: { surfaceId: "plan" } }] });
  assert.deepEqual(closed.lines, []);
  const loop = surfaceCard({
    surfaceId: "s",
    agentName: "Ada",
    messages: [{ version: "v0.9", updateComponents: { surfaceId: "s", components: [{ id: "root", component: "Column", children: ["a"] }, { id: "a", component: "Column", children: ["root"] }] } }],
  });
  assert.deepEqual(loop.lines, []);
});

test("a Table reads as a heading line and the first rows, then how many more are in the app (INV-1280)", () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ name: `f${i}.txt`, size: i * 10 }));
  const card = surfaceCard({
    surfaceId: "files",
    agentName: "Ada",
    messages: [
      { version: "v0.9", updateComponents: { surfaceId: "files", components: [{ id: "root", component: "Table", columns: [{ key: "name", label: "Name" }, { key: "size", label: "Size" }], rows: { path: "/rows" }, caption: "bytes" }] } },
      { version: "v0.9", updateDataModel: { surfaceId: "files", path: "/", value: { rows } } },
    ],
  });
  assert.equal(card.lines[0], "**Name** | **Size**");
  assert.equal(card.lines[1], "f0.txt | 0");
  assert.equal(card.lines[8], "f7.txt | 70");
  assert.equal(card.lines[9], "… 2 more rows in the app");
  assert.equal(card.lines[10], "bytes");
  // No columns named (INV-3342): the rows' own fields, in the order they first appear, the same reading as the page.
  const bare = surfaceCard({
    surfaceId: "bare", agentName: "Ada",
    messages: [{ version: "v0.9", updateComponents: { surfaceId: "bare", components: [{ id: "root", component: "Table", rows: [{ name: "a.txt" }, { name: "b.txt", size: 2 }] }] } }],
  });
  assert.deepEqual(bare.lines, ["**name** | **size**", "a.txt | ", "b.txt | 2"]);
});

test("an Approve is two presses in a chat, Progress is a checklist, Code is fenced (INV-1280)", () => {
  const card = surfaceCard({
    surfaceId: "d", agentName: "Ada",
    messages: [{ version: "v0.9", updateComponents: { surfaceId: "d", components: [
      { id: "root", component: "Column", children: ["p", "c", "a"] },
      { id: "p", component: "Progress", title: "Deploy", steps: [{ label: "build", status: "done" }, { label: "test", status: "doing" }] },
      { id: "c", component: "Code", text: "x", title: "f.ts" },
      { id: "a", component: "Approve", title: "Ship it?", onApprove: { event: { name: "approve" } }, onReject: { event: { name: "reject", context: { why: "no" } } } },
    ] } }],
  });
  assert.deepEqual(card.lines.slice(0, 3), ["**Deploy 1/2**", "[x] build", "[~] test"]);
  assert.deepEqual(card.lines.slice(3, 7), ["**f.ts**", "```", "x", "```"]);
  assert.equal(card.lines[7], "**Ship it?**");
  assert.deepEqual(card.buttons, [{ label: "Allow", name: "approve" }, { label: "Reject", name: "reject", context: { why: "no" } }]);
  // A card in Chinese gets Chinese buttons where the agent named none; words it named are kept (INV-3360).
  const zh = surfaceCard({ surfaceId: "z", agentName: "Ada", messages: [{ version: "v0.9", updateComponents: { surfaceId: "z", components: [
    { id: "root", component: "Column", children: ["a", "b"] },
    { id: "a", component: "Approve", title: "发布吗？" },
    { id: "b", component: "Approve", title: "回滚吗？", approveLabel: "回滚", rejectLabel: "先不" },
  ] } }] });
  assert.deepEqual(zh.buttons.map(button => button.label), ["允许", "拒绝", "回滚", "先不"]);
  assert.equal(buttonText(card, card.buttons[0]!), '[Action "approve" on card d]');
});

test("Tabs show every tab in turn and a Modal's content inline in a chat (INV-1280)", () => {
  const card = surfaceCard({
    surfaceId: "t", agentName: "Ada",
    messages: [{ version: "v0.9", updateComponents: { surfaceId: "t", components: [
      { id: "root", component: "Tabs", tabs: [{ title: "One", child: "a" }, { title: "Two", child: "b" }] },
      { id: "a", component: "Text", text: "first" }, { id: "b", component: "Modal", trigger: "tr", content: "c" },
      { id: "tr", component: "Text", text: "open" }, { id: "c", component: "Text", text: "inside" },
    ] } }],
  });
  assert.deepEqual(card.lines, ["first", "open", "inside"]);
});

test("a Chart is its points in a line and a FilePreview is its path, in a chat (INV-1280)", () => {
  const card = surfaceCard({
    surfaceId: "r", agentName: "Ada",
    messages: [{ version: "v0.9", updateComponents: { surfaceId: "r", components: [
      { id: "root", component: "Column", children: ["c", "f"] },
      { id: "c", component: "Chart", title: "Latency", points: [{ label: "p50", value: 12 }, { label: "p99", value: 80 }], unit: "ms" },
      { id: "f", component: "FilePreview", path: "/home/box/work/report.md", title: "Report" },
    ] } }],
  });
  assert.deepEqual(card.lines, ["**Latency**", "p50 12ms · p99 80ms", "Report: /home/box/work/report.md（在应用里打开）"]);
});

test("the small components read as words in a chat: badge in brackets, key：value, a bold stat, a quoted callout, an arrow link (INV-1286)", () => {
  const card = surfaceCard({
    surfaceId: "b", agentName: "Mia",
    messages: [{ version: "v0.9", updateComponents: { surfaceId: "b", components: [
      { id: "root", component: "Column", children: ["bd", "kv", "st", "co", "ln"] },
      { id: "bd", component: "Badge", text: "blocked", tone: "danger" },
      { id: "kv", component: "KeyValue", items: [{ key: "负责人", value: "Bob" }] },
      { id: "st", component: "Stat", label: "review", value: "6", delta: "+2" },
      { id: "co", component: "Callout", title: "注意", text: "先清历史\n再合" },
      { id: "ln", component: "Link", text: "晨报", to: "/home/box/work/notes/morning.md" },
    ] } }],
  });
  assert.deepEqual(card.lines, ["[blocked]", "负责人：Bob", "review：**6** (+2)", "> **注意** 先清历史 再合", "晨报 → /home/box/work/notes/morning.md"]);
});
