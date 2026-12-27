import assert from "node:assert/strict";
import { test } from "node:test";
import { surfaceCard } from "../channels/surface-card.ts";
import { expandShowUi } from "./show-ui-lang.ts";
import { compileSurface, SHOW_UI_MAX_COMPONENTS } from "./show-ui.ts";

test("a static card uses the same channel projection and box boundaries as components", () => {
  const lang = 'root = Row([title, t])\ntitle = Text("报价 (A, B)")\nt = Table("/rows")';
  const data = { rows: [{ name: "A", price: 12 }] };
  const result = expandShowUi({ lang, data });
  assert.ok("input" in result);
  const card = compileSurface({ surface: "offers", ...result.input }, undefined);
  assert.ok(card.ok);
  const chat = surfaceCard({ surfaceId: "offers", agentName: "Ada", messages: card.full });
  assert.deepEqual(chat.lines, ["报价 (A, B)", "**name** | **price**", "A | 12"]);
  for (const path of ["/etc/passwd", "/work/../outside", "/work/offer.txt"]) {
    const file = expandShowUi({ lang: `root = FilePreview("${path}")` });
    assert.ok("input" in file);
    assert.equal(compileSurface({ surface: "file", workDir: "/work", ...file.input }, undefined).ok, path === "/work/offer.txt");
  }
});

test("refuse incomplete, ambiguous or executable shorthand without silently repairing or dropping statements", () => {
  for (const lang of [
    null, "", 'root = Text("unfinished"', 'root = Text("ok") trailing', 'root = Unknown("a")',
    'root = Text("x")\nroot = Text("y")', 'root = Column([missing])', 'root = Row([a,a])\na = Text("x")',
    'root = Text("x")\na = Text("y")', 'root = Text("x")\na = Row([b])\nb = Row([a])',
    'root = Text("x")\nx = Mutation("send")', 'root = Text(Query("read"))', 'root = Text($name)',
    'root = Text("a" + "b")', 'root = Button(t, @OpenUrl("x"))\nt = Text("go")',
    'root = Table("rows")', 'root = Text("a")\n'.repeat(SHOW_UI_MAX_COMPONENTS + 1),
  ]) assert.ok("error" in expandShowUi({ lang }), String(lang));
  for (const extra of [{ components: [] }, { close: true }, { patch: [] }]) {
    assert.ok("error" in expandShowUi({ lang: 'root = Text("a")', ...extra }));
  }
});

test("the model can correct the offending reference or switch to JSON after a rejected card", () => {
  for (const [lang, hint] of [
    ['root = Button(label, "pick")', /missing child "label"/],
    ['root = Row([a, a])\na = Text("item")', /"a" is already used/],
    ['root = Progress("loading")', /Progress is unavailable.*use components/],
    ['root = Table("/rows")\nrows = [{"name":"A"}]', /Statement 2:.*data.rows/],
    ['root = Text("broken"', /Statement 1:.*complete assignment/],
  ] as const) {
    const rejected = expandShowUi({ lang });
    assert.ok("error" in rejected);
    assert.match(rejected.error, hint);
  }
  const repaired = expandShowUi({ lang: 'root = Button(label, "pick")\nlabel = Text("Pick")' });
  assert.ok("input" in repaired && compileSurface({ surface: "offer", ...repaired.input }, undefined).ok);
  const fallback = expandShowUi({ components: [{ id: "root", component: "Progress", value: 50 }] });
  assert.ok("input" in fallback && compileSurface({ surface: "offer", ...fallback.input }, undefined).ok);
});
