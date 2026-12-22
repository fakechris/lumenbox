/** The classic Templates shelf's personal computers (INV-2072): what another tab changed shows when the page comes back. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { PERSONAL_BOX_CLASSIC_JS } from "./personal-box-classic-ui.ts";

test("a computer deleted in another tab is gone from the open shelf once the page is visible or focused again", async () => {
  const nodes: Record<string, { textContent: string; innerHTML: string; disabled: boolean; value: string; style: { display: string } }> = {};
  const $ = (id: string) => (nodes[id] ??= { textContent: "", innerHTML: "", disabled: false, value: "", style: { display: "" } });
  const listeners: Record<string, (() => void)[]> = {};
  const on = (type: string, fn: () => void) => { listeners[type] = [...(listeners[type] ?? []), fn]; };
  const document = { visibilityState: "hidden", addEventListener: on };
  let listing = { name: "ada", held: 1, quota: 1, canCreate: true, boxes: [{ id: "pb-1", name: "Ada's computer", status: "ready" }] };
  let fetched = 0;
  const fetch = async () => { fetched++; return { json: async () => listing }; };
  runInNewContext(PERSONAL_BOX_CLASSIC_JS, { $, document, window: { addEventListener: on }, fetch, esc: String, t: String, setTimeout, clearTimeout });
  const settle = () => new Promise(resolve => setImmediate(resolve));

  // The shelf as it was opened: one of one, creating refused.
  for (const fn of listeners.focus ?? []) fn();
  await settle();
  assert.equal($("personalcreate").disabled, true, "full while the computer exists");
  assert.match($("personalboxes").innerHTML, /Ada's computer/);

  listing = { ...listing, held: 0, boxes: [] };
  document.visibilityState = "visible";
  for (const fn of listeners.visibilitychange ?? []) fn();
  await settle();
  assert.equal($("personalcreate").disabled, false, "the allowance is free again without reloading the page");
  assert.match($("personalstatus").textContent, /^0 /);
  assert.equal($("personalboxes").innerHTML, "");

  $("shelfwrap").style.display = "none";
  const before = fetched;
  for (const fn of listeners.focus ?? []) fn();
  assert.equal(fetched, before, "a closed shelf is not read");
});
