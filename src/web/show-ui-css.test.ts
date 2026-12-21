import { test } from "node:test";
import assert from "node:assert/strict";
import { APP_HTML } from "./app-html.ts";
import { NEXT_HTML } from "./next-page-ui.ts";
import { NEXT_CARDS_JS } from "./next-cards-ui.ts";
import { showUiCss } from "./show-ui-css.ts";

test("both pages carry the card elements' styles: the session page drew an Approve as bare words and a table without rules", () => {
  assert.ok(APP_HTML.includes(showUiCss(".surface", ".surface .sbody")), "classic page");
  assert.ok(NEXT_HTML.includes(showUiCss(".card-ui", ".card-ui")), "session page");
  const css = showUiCss(".x", ".x");
  for (const name of ["lb-approve-row", "lb-table", "lb-steps", "lb-bar-fill", "lb-code", "lb-badge", "lb-callout"]) assert.ok(css.includes(`.x .${name}`), name);
  assert.match(NEXT_CARDS_JS, /el\("div", "card-ui"/, "the session page's card body carries the scope");
  for (const rule of [".card-ui .btn {", ".card-ui .btn.accent {", ".card-ui .dim {"]) assert.ok(NEXT_HTML.includes(rule), rule);
});
