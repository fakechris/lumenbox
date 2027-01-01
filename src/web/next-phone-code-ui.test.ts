/**
 * The panel that connects a phone (docs/110 §4), without a page: when it asks for a code, whose answer it takes, and
 * when it stops offering one. What it looks like, and the whole way through, is scripts/ui-phone-code.mjs.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_PHONE_CODE_JS } from "./next-phone-code-ui.ts";

type Answer = { settle(got: unknown): void; refuse(error: Error): void };

function panels() {
  const state = { now: 1_000_000, drawn: [] as { panel: unknown; kind: string }[], timers: [] as { run: () => void; at: number; ms: number }[] };
  const waiting: Record<string, Answer[]> = { "/api/devices": [], "/api/devices/pairing": [] };
  const ask = (path: string) => new Promise((settle, refuse) => { waiting[path]!.push({ settle, refuse }); });
  const document = { hidden: false, addEventListener: () => {} };
  const context: Record<string, any> = vm.createContext({
    phones: { panel: null }, settings: { me: { name: "Dee" } }, document, $: () => null, getJson: ask, postJson: ask, URL,
    location: { href: "http://127.0.0.1/" }, Date: { now: () => state.now, parse: (text: string) => Number(text) }, Promise, Math,
    setTimeout: (run: () => void, ms: number) => state.timers.push({ run, at: state.now + ms, ms }), clearTimeout: (id: number) => { if (id) state.timers[id - 1] = { run: () => {}, at: Infinity, ms: 0 }; },
  });
  vm.runInContext(NEXT_PHONE_CODE_JS, context);
  context.drawPhoneCode = (what: { kind: string }) => { state.drawn.push({ panel: context.phones.panel, kind: what.kind }); };
  const open = () => {
    const panel = { known: null, until: state.now + 600_000, timer: 0, poll: 0, dialog: { dataset: {} } };
    context.phones.panel = panel; context.startPhoneCode(panel);
    return panel;
  };
  const answer = async (path: string, got: unknown) => {
    const one = waiting[path]!.shift()!;
    if (got instanceof Error) one.refuse(got); else one.settle(got);
    await new Promise(done => setImmediate(done));
  };
  const code = () => answer("/api/devices/pairing", { link: "lumenbox://pair#x", expiresAt: String(state.now + 120_000) });
  /** Time goes on to the next thing the panel set for itself, polls aside. */
  const next = () => {
    const due = state.timers.filter(timer => timer.at < Infinity && timer.ms !== 2500).sort((a, b) => a.at - b.at)[0]!;
    state.now = due.at; due.at = Infinity; due.run();
  };
  return { state, waiting, context, document, open, answer, code, next, last: () => state.drawn.at(-1)?.kind };
}

test("no code is shown before the phones signed in now are known: one that arrives must be told from them", async () => {
  const page = panels();
  page.open();
  await page.answer("/api/devices", new Error("offline"));
  assert.equal(page.last(), "refused");
  assert.equal(page.waiting["/api/devices/pairing"]!.length, 0);
  page.context.askPhoneCodeAgain();
  await page.answer("/api/devices", { devices: [{ id: "old" }] });
  await page.code();
  assert.equal(page.last(), "code");
});

test("what a closed panel asked for starts nothing in the one opened after it", async () => {
  const page = panels();
  page.open();
  const second = page.open();
  await page.answer("/api/devices", { devices: [] });
  assert.equal(page.waiting["/api/devices/pairing"]!.length, 0);
  await page.answer("/api/devices", { devices: [] });
  assert.equal(page.waiting["/api/devices/pairing"]!.length, 1);
  await page.code();
  assert.deepEqual(page.state.drawn.map(one => [one.panel === second, one.kind]), [[true, "code"]]);
});

test("the code is renewed before it ends, and put away ten minutes after the panel was opened, not at the renewal after", async () => {
  const page = panels(), opened = page.state.now;
  page.open();
  await page.answer("/api/devices", { devices: [] });
  for (let at = 0; at <= 540_000; at += 90_000) {
    assert.equal(page.state.now - opened, at);
    await page.code();
    assert.equal(page.last(), "code");
    page.next();
  }
  assert.deepEqual([page.state.now - opened, page.last()], [600_000, "paused"]);
});

test("a renewal still on its way at ten minutes does not leave the code before it on the panel", async () => {
  const page = panels(), opened = page.state.now;
  page.open();
  await page.answer("/api/devices", { devices: [] });
  for (let at = 0; at < 540_000; at += 90_000) { await page.code(); page.next(); }
  assert.deepEqual([page.state.now - opened, page.last(), page.waiting["/api/devices/pairing"]!.length], [540_000, "code", 1]);
  page.next();
  assert.deepEqual([page.state.now - opened, page.last()], [600_000, "paused"]);
  await page.code();
  assert.equal(page.last(), "paused");
});

test("a request left over from before the panel was put away does not replace the code asked for since", async () => {
  const page = panels();
  page.open();
  await page.answer("/api/devices", { devices: [] });
  const late = page.waiting["/api/devices/pairing"]!.shift()!;
  page.next();
  assert.equal(page.last(), "paused");
  page.context.askPhoneCodeAgain();
  await page.code();
  assert.equal(page.last(), "code");
  const renews = page.context.phones.panel.timer;
  late.refuse(new Error("timed out"));
  await new Promise(done => setImmediate(done));
  assert.deepEqual([page.last(), page.context.phones.panel.timer, page.state.timers[renews - 1]!.at < Infinity], ["code", renews, true]);
});

test("a code that arrives after the ten minutes is not shown, and a page out of sight puts its code away too", async () => {
  const page = panels();
  page.open();
  await page.answer("/api/devices", { devices: [] });
  page.state.now += 600_000;
  await page.code();
  assert.equal(page.last(), "paused");
  page.context.askPhoneCodeAgain();
  assert.equal(page.last(), "loading");
  page.document.hidden = true;
  page.context.phones.panel.until = page.state.now;
  page.context.askPhoneCode();
  assert.equal(page.last(), "paused");
});
