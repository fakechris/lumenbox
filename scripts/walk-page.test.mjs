/**
 * The release walk's "nothing more is coming" (INV-2765), against a page and a server whose timeline is fixed, the way a slow
 * CI runner produced it: the message goes, the re-read that follows the send holds the turn's first events, so the working
 * line is not drawn for a while; the turn runs and ends; the page re-reads and only then draws the reply. The walk used to
 * wait for the working line to be gone, which was already true before the turn was drawn, and read the thread without it.
 */
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { invariants, settle } from "./lib/walk-page.mjs";

/** A page and a server on one clock that moves only when the walk waits. `at` says what holds from which millisecond on. */
function timeline(at) {
  let now = 0;
  const state = () => {
    const holding = at.filter(([from]) => from <= now).at(-1)?.[1] ?? {};
    return { sending: false, reading: false, working: false, live: false, reply: false, ...holding };
  };
  const page = {
    waitForTimeout: async ms => { now += ms; await new Promise(setImmediate); },
    // The walk's own predicate, run against what the page holds now, as page.evaluate runs it in the browser.
    evaluate: async fn => {
      const s = state();
      return vm.runInNewContext(`(${fn})()`, {
        document: { querySelector: selector => (selector === ".livebar" && s.working ? {} : null) },
        chatComposer: { pending: new Set(s.sending ? ["sending"] : []) }, chatSync: { phase: s.reading ? "reading" : "ready" },
      });
    },
  };
  return { page, quiet: async () => !state().live, now: () => now, replyShown: () => state().reply };
}

// Enter was pressed at 0. The page checks the model and posts the message until 200; the turn starts on the server at 150; the
// page's re-read after the send holds turn_started until 700; the turn ends at 1500; its re-read lands with the reply at 1900.
const slow = [
  [0, { sending: true }], [150, { sending: true, live: true }], [200, { reading: true, live: true }],
  [700, { working: true, live: true }], [1500, { reading: true }], [1900, { reply: true }],
];

test("INV-2765: the walk reads the thread only once the turn a send started has ended and the page has drawn its reply", async () => {
  // The walk's send waits 250 ms after Enter before it asks whether the agent is done.
  const t = timeline(slow); await t.page.waitForTimeout(250);
  assert.equal(await settle(t.page, t.quiet, 45000, 150), true, "the wait ran out");
  assert.ok(t.replyShown(), `the walk went on at ${t.now()} ms, before the page drew the reply`);
});

test("INV-2765: each half of the wait is needed — the server's word alone, or the page's alone, goes on too early", async () => {
  // The server quiet while the page still re-reads after the turn: the page must catch up.
  const behind = timeline([[0, { reading: true }], [400, { reply: true }]]);
  assert.equal(await settle(behind.page, behind.quiet, 45000, 150), true);
  assert.ok(behind.replyShown(), `went on at ${behind.now()} ms while the page was still re-reading`);
  // The page has not heard of the turn yet while the server runs it: the server must be asked.
  const unheard = timeline([[0, { live: true }], [600, { reply: true }]]);
  assert.equal(await settle(unheard.page, unheard.quiet, 45000, 150), true);
  assert.ok(unheard.replyShown(), `went on at ${unheard.now()} ms while the server still ran the turn`);
});

test("INV-2765: a page that never catches up is a wait that runs out, not one that hangs", async () => {
  const stuck = timeline([[0, { working: true }]]);
  assert.equal(await settle(stuck.page, stuck.quiet, 50, 10), false);
});

test("INV-2871: the pill is never fewer than what \"Needs you\" lists for the conversation, and is there at all when only a consent waits", () => {
  // What a quiet conversation with nothing waiting reads as, to which each case adds what it holds.
  const calm = { visible: "", bubbles: [], produced: [], needsText: "", needPill: "", pillCount: 0, listedHere: 0, dock: null, view: null, dockBar: null, composer: null, height: 900 };
  const run = seen => invariants({ ...calm, ...seen }, { said: [], lang: "en" });
  assert.deepEqual(run({}), []);
  assert.deepEqual(run({ listedHere: 2, pillCount: 2, needPill: "Ada 2 need you" }), []);
  assert.deepEqual(run({ listedHere: 1, pillCount: 2, needPill: "Ada 2 need you" }), [], "work that waits and the list does not hold is the pill's to count");
  const fewer = run({ listedHere: 2, pillCount: 1, needPill: "Ada 1 needs you" });
  assert.equal(fewer.length, 1, JSON.stringify(fewer));
  assert.match(fewer[0], /the pill says 1 .*"Needs you" lists 2 for this conversation/);
  const missing = run({ listedHere: 1, pillCount: 0 });
  assert.equal(missing.length, 1, JSON.stringify(missing));
  assert.match(missing[0], /the pill says 0 .*"Needs you" lists 1 for this conversation/);
});

test("INV-2883: on the Chinese page the title of an item the host composed is the page's words, and the host's English is shown nowhere", () => {
  const calm = { visible: "", bubbles: [], produced: [], needsText: "", needPill: "", pillCount: 0, listedHere: 0, dock: null, view: null, dockBar: null, composer: null, height: 900, itemTitles: [] };
  const run = (seen, lang = "zh") => invariants({ ...calm, ...seen }, { said: [], lang });
  const consent = { said: "允许或拒绝：Ada 想要运行命令：ls", english: "Allow or refuse: Ada wants to run a command in the box" };
  assert.deepEqual(run({ itemTitles: [consent], visible: "需要你 · 1 允许或拒绝：Ada 想要运行命令：ls" }), []);
  // A title that is somebody's own words has no English of the host's and may start with a letter.
  assert.deepEqual(run({ itemTitles: [{ said: "Generate the report again", english: "" }], visible: "Generate the report again" }), []);
  // A title the page worded may open with an agent's name or a task id: Latin letters at the front of a Chinese sentence are not English.
  const named = [
    { said: "Ada 已暂停：今天的花费上限到了", english: "Ada is paused: its daily spend line was reached" },
    { said: "Ada ↔ Grok：来回 3 轮后暂停，期间没有人参与", english: "Ada ↔ Grok: paused after 3 turns with no person" },
    { said: "L4：没有人回答", english: "L4: nobody answered" },
  ];
  assert.deepEqual(run({ itemTitles: named, visible: named.map(item => item.said).join(" ") }), []);
  // The page did not word it: the title it draws starts with the English, and the sidebar shows it as it came.
  const unworded = run({ itemTitles: [{ said: consent.english, english: consent.english }], visible: `需要你 · 1 ${consent.english}` });
  assert.equal(unworded.length, 2, JSON.stringify(unworded));
  assert.match(unworded[0], /an item's title is not worded in Chinese: "Allow or refuse/);
  assert.match(unworded[1], /the Chinese page shows the host's English title: "Allow or refuse/);
  // Another surface drawing the server's title raw is caught though the page's own wording is right.
  const leaked = run({ itemTitles: [consent], visible: `需要你 · 1 ${consent.english}` });
  assert.equal(leaked.length, 1, JSON.stringify(leaked));
  assert.match(leaked[0], /the Chinese page shows the host's English title/);
  assert.deepEqual(run({ itemTitles: [{ said: consent.english, english: consent.english }], visible: consent.english }, "en"), [], "the English page is the host's English");
});
