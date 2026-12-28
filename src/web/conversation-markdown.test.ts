import assert from "node:assert/strict";
import { test } from "node:test";
import { SurfaceReplay, actionText } from "../host/show-ui.ts";
import { SHOW_UI_EXAMPLES } from "../host/show-ui-guide.ts";
import { markdownEntries } from "./conversation-markdown.ts";
import type { DisplayEntry } from "./transcript.ts";

function fixture() {
  const entries: DisplayEntry[] = [], replay = new SurfaceReplay();
  const draw = (input: Record<string, unknown>) => {
    const surface = replay.next({ surface: "trip", ...input });
    assert.ok(surface);
    entries.push({ kind: "tools", tools: [{ name: "ShowUI", detail: "hidden detail", surface }] });
  };
  const read = (history = false) => markdownEntries(entries, history, "en", text => text.replaceAll("held-value", "•••")).map(row => row.text).join("\n");
  return { draw, entries, read };
}

test("Markdown includes the last data-only move, complete tables, chart points and code, independently of chat limits", () => {
  const { draw, entries, read } = fixture();
  entries.push({ kind: "text", role: "assistant", text: "![map](map.png)" }, { kind: "text", role: "assistant", text: "hidden aside", aside: true });
  const rows = Array.from({ length: 100 }, (_, i) => ({ City: "City " + i, Price: i }));
  const points = Array.from({ length: 20 }, (_, i) => ({ label: "Week " + i, value: i }));
  const code = Array.from({ length: 18 }, (_, n) => n === 5 ? "```" : "line " + n).join("\n");
  draw({ title: "Report", components: [
    { id: "root", component: "Column", children: ["grid", "chart", "code", "calculation"] },
    { id: "grid", component: "Table", rows: { path: "/rows" } },
    { id: "chart", component: "Chart", kind: "bar", points: { path: "/points" } },
    { id: "code", component: "Code", text: code },
    { id: "calculation", component: "Text", text: SHOW_UI_EXAMPLES.computed },
  ], data: { rows, points, n: 3 } });
  draw({ patch: [{ path: "/rows/0/City", value: "A|B\nC" }] });
  const latest = read();
  assert.ok(latest.includes("![map](map.png)") && latest.includes("| City | Price |\n| --- | --- |") && latest.includes("A\\|B<br>C"));
  assert.match(latest, /City 99 \| 99/);
  assert.match(latest, /Week 19 \| 19/);
  assert.ok(latest.includes("````\n" + code + "\n````"));
  assert.match(latest, /120 g/);
  assert.doesNotMatch(latest, /City 0|more rows|hidden/);
  assert.match(read(true), /City 0/);
});

test("a press is a label on the drawing it answered, not its context, an approval or a completed operation", () => {
  const { entries, draw, read } = fixture();
  draw({ components: [
    { id: "root", component: "Column", children: ["name", "pick"] },
    { id: "name", component: "TextField", label: "Name", value: { path: "/name" }, variant: "obscured" },
    { id: "pick", component: "ChoicePicker", label: "Seat", options: [{ label: "Window", value: "W" }, { label: "Aisle", value: "A" }], value: { path: "/pick" } },
  ], data: { name: "private draft", pick: [] } });
  for (const pick of ["W", "A"]) entries.push({ kind: "text", role: "user", text: actionText({ name: "choose", surfaceId: "trip", context: { pick: [pick] } }) });
  draw({ components: [{ id: "root", component: "Text", text: "Seat held-value" }] });
  entries.push({ kind: "text", role: "user", text: '[Action "submit" on card missing: {"name":"private draft"}]' });
  draw({ close: true });
  draw({ components: [{ id: "root", component: "Text", text: "Another trip" }] });
  assert.match(read(), /Pressed: Aisle[\s\S]*Seat •••[\s\S]*Closed[\s\S]*Another trip/);
  assert.doesNotMatch(read(), /Window/);
  assert.match(read(true), /Pressed: Window\nPressed: Aisle/);
  assert.doesNotMatch(read(true), /private draft|held-value|\[Action|choose|submit|approved|completed/i);
});
