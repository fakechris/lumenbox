/**
 * The three rules of browser recovery (INV-146), each against a scripted op: a read is
 * retried once and says so; a write is never repeated and comes back unknown; a browser
 * that fails twice is unavailable; and everything else passes through untouched.
 */

import { CdpResponseError, CdpTransportError } from "./cdp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { HEADLESS_NOTE, classifyFailure, headlessFetch, isReadOnlyOp, textOfHtml, withRecovery } from "./browser-recovery.ts";

const failing = (messages: (Error | string)[], then?: string) => {
  let calls = 0;
  return {
    calls: () => calls,
    run: async () => {
      calls += 1;
      const message = messages.shift();
      if (message !== undefined) throw message instanceof Error ? message : new Error(message);
      return then ?? "fine";
    },
  };
};

test("the same diagnostic produces different outcomes only for different protocol evidence", () => {
  for (const label of ["The browser connection closed.", "没有连接", "Execution context was destroyed."]) {
    assert.equal(classifyFailure(new Error(label)), undefined);
    assert.equal(classifyFailure(new CdpTransportError(label)), "connection");
    assert.equal(classifyFailure(new CdpResponseError(label)), "transient");
  }
  assert.ok(isReadOnlyOp("snapshot") && !isReadOnlyOp("open") && !isReadOnlyOp("act") && !isReadOnlyOp("fill_secret"));
});

test("a read that lost its connection is retried once after forgetting the page, and the reply says it recovered", async () => {
  const forgotten: number[] = [];
  const op = failing([new CdpTransportError("The browser connection closed.")]);
  const result = await withRecovery("snapshot", op.run, { forget: () => forgotten.push(1), delay: async () => {} });
  assert.deepEqual(result, { kind: "ok", result: "fine", recovered: "connection" });
  assert.equal(op.calls(), 2);
  assert.equal(forgotten.length, 1);
});

test("a page mid-navigation is retried after a wait, without forgetting the page", async () => {
  const waits: number[] = [];
  const op = failing([new CdpResponseError("Execution context was destroyed.")]);
  const result = await withRecovery("read", op.run, { forget: () => assert.fail("a transient failure keeps the page"), delay: async ms => { waits.push(ms); } });
  assert.equal(result.kind, "ok");
  assert.deepEqual(waits, [600]);
});

test("a write is never repeated: it comes back unknown with the reason", async () => {
  const op = failing([new CdpTransportError("The browser connection closed.")]);
  const result = await withRecovery("act", op.run, { forget: () => assert.fail("nothing to forget for a write"), delay: async () => {} });
  assert.equal(result.kind, "unknown");
  assert.equal(op.calls(), 1, "the click may have landed; it is not sent again");
  if (result.kind === "unknown") assert.match(result.error.message, /connection closed/);
});

test("a browser that fails twice on the connection is unavailable; a second answer of another kind passes through", async () => {
  const twice = failing([new CdpTransportError("The browser connection closed."), new CdpTransportError("failed twice")]);
  const result = await withRecovery("snapshot", twice.run, { forget: () => {}, delay: async () => {} });
  assert.equal(result.kind, "unavailable");
  const stale = failing([new CdpTransportError("The browser connection closed."), '"e1" is not a ref.']);
  await assert.rejects(withRecovery("snapshot", stale.run, { forget: () => {}, delay: async () => {} }), /is not a ref/);
  const own = failing(["That element has no position on the page, so it cannot be clicked."]);
  await assert.rejects(withRecovery("act", own.run, { forget: () => {}, delay: async () => {} }), /no position/);
});

test("the headless floor: a page's text without a browser, said as such", async () => {
  const { title, text } = textOfHtml("<html><head><title> Hello &amp; welcome </title><style>p{}</style></head><body><script>x()</script><h1>Hi</h1><p>One&nbsp;two</p><ul><li>a</li><li>b</li></ul></body></html>");
  assert.equal(title, "Hello & welcome");
  assert.equal(text, "Hi\nOne two\na\nb");
  // Each redirect is a request of its own (INV-2368): the proxy behind `get` judges every hop.
  const asked: string[] = [];
  const page = await headlessFetch("https://example.test/x", async url => {
    asked.push(url.href);
    return url.pathname === "/x" ? { status: 301, location: "/x/", body: "" } : { status: 200, body: "<title>T</title><p>body</p>" };
  });
  assert.deepEqual(page, { url: "https://example.test/x/", title: "T", text: "body" });
  assert.deepEqual(asked, ["https://example.test/x", "https://example.test/x/"]);
  await assert.rejects(headlessFetch("https://example.test/gone", async () => ({ status: 404, body: "" })), /HTTP 404/);
  await assert.rejects(headlessFetch("https://example.test/loop", async () => ({ status: 302, location: "/loop", body: "" })), /redirected more than 5 times/);
  await assert.rejects(headlessFetch("https://example.test/f", async () => ({ status: 302, location: "file:///etc/passwd", body: "" })), /file:, which it does not follow/);
  assert.match(HEADLESS_NOTE, /no login state/);
});


test("navigation, scrolling and tab switching are not replayed after an uncertain dispatch", async () => {
  for (const name of ["open", "switch", "scroll", "upload", "fill_secret"]) {
    const op = failing([new CdpTransportError("The browser connection closed.")]);
    const result = await withRecovery(name, op.run, { forget: () => assert.fail("write cannot be retried") });
    assert.equal(result.kind, "unknown");
    assert.equal(op.calls(), 1);
  }
});
