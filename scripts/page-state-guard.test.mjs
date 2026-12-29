/** The page-state guard (INV-2853): it counts what spreads the page's state, and a count over its ceiling is a problem. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countPageState, pageStateProblems } from "./page-state-guard.mjs";

test("top-level vars of the page scripts, refreshSoon() calls and getJson() calls in the page scripts are counted; a definition is not a call; a count may not grow", () => {
  const root = mkdtempSync(join(tmpdir(), "page-state-")), web = join(root, "src", "web");
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, "next-a-ui.ts"), "export const A = `\nvar held = {};\nfunction refreshSoon() { go(); }\nfunction f() {\n  var local = 1; refreshSoon(); readAgain([\"state\"]);\n}\nfunction getJson(path) {}\nfunction g() { getJson(\"/a\").then(keep); readLatest(slot, \"/b\", keep, fail); return getJson(\"/c\"); }\nfunction h() { getJson (\"/d\"); return getJson\n  (\"/e\"); }\n`;\n");
  writeFileSync(join(web, "other-ui.ts"), "var classic = 1;\nrefreshSoon(); refreshSoon(); getJson(\"/classic\");\n");
  writeFileSync(join(web, "next-a-ui.test.ts"), "var notCounted = 1; refreshSoon();\n");
  const found = countPageState(root);
  assert.deepEqual(found.vars, ["src/web/next-a-ui.ts:2"], "a var inside a function is that function's; a classic page script is not one of these");
  assert.deepEqual(found.refreshSoon, ["src/web/next-a-ui.ts:5", "src/web/other-ui.ts:2", "src/web/other-ui.ts:2"]);
  assert.deepEqual(found.getJson, ["src/web/next-a-ui.ts:8", "src/web/next-a-ui.ts:8", "src/web/next-a-ui.ts:9", "src/web/next-a-ui.ts:9"],
    "space or a line break before the bracket is still a call; a read through its slot is not one, nor is the function itself, a classic page script, or a test");
  // A write's answer taken by the script's own callback is counted, brackets nested and over lines; one that takes no answer, or goes through the shared write, is not.
  writeFileSync(join(web, "next-b-ui.ts"), "function save() {\n  postJson(\"/a\", { list: rows.map(function (r) { return r(); }) }).then(function (got) { held = got; });\n  postJson(\"/b\", body(),\n    undefined).then(function (got) { held = got; });\n  postJson(\"/c\", {}).then(function () { load(); });\n  writeLatest(slot, postJson(\"/d\", {}), { whole: take });\n}\n");
  assert.deepEqual(countPageState(root).postAnswer, ["src/web/next-b-ui.ts:2", "src/web/next-b-ui.ts:3"]);
  assert.equal(pageStateProblems(countPageState(root), { vars: 1, refreshSoon: 3, getJson: 4, postAnswer: 1 }).length, 1);
  assert.deepEqual(pageStateProblems(found, { vars: 1, refreshSoon: 3, getJson: 4 }), []);
  assert.equal(pageStateProblems(found, { vars: 0, refreshSoon: 2, getJson: 3 }).length, 3);
});
