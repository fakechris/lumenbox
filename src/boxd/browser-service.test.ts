/**
 * Tests for the parts of driving a browser that do not need a browser.
 *
 * Most of this service is only meaningful against a real page, and is verified that way.
 * What is worth pinning here is the dialog decision, because it is the one place the
 * service answers a question on the agent's behalf — and answering "yes" by default to a
 * page that asks "delete everything?" is a mistake no test after the fact would undo.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { checkUpload, dialogAnswer, portForDisplay } from "./browser-service.ts";

test("a page asking permission is declined; a page stating a fact is not", () => {
  // The agent has not read the question at the moment this is answered — the page is
  // frozen waiting — so the only safe answer is the one that changes nothing.
  const confirm = dialogAnswer("confirm", "Delete everything?");
  assert.equal(confirm.accept, false);
  assert.match(confirm.note, /Delete everything\?/);
  // Reported rather than swallowed, or the agent sees a click that silently did nothing.
  assert.match(confirm.note, /declined/);
  assert.match(confirm.note, /Act again if you meant to agree/);

  const prompt = dialogAnswer("prompt", "Your name?");
  assert.equal(prompt.accept, false);

  // An alert has one button, so declining it is not a safer answer, just a stranger one.
  assert.equal(dialogAnswer("alert", "Saved.").accept, true);

  // Leaving the page is what the agent asked for when it navigated; declining would make
  // navigation silently fail on every site with an unsaved-changes guard.
  assert.equal(dialogAnswer("beforeunload", "").accept, true);
});

test("each desktop drives its own browser", () => {
  // Sharing a port would mean two agents driving one browser, which is the same bug as
  // two agents sharing a profile — and the profile split in box-chrome is keyed the same way.
  assert.equal(portForDisplay(0), 9222);
  assert.equal(portForDisplay(1), 9223);
  assert.notEqual(portForDisplay(1), portForDisplay(2));
});


test("a file may only be uploaded from somewhere it was meant to be sent from", () => {
  // /tmp is one of the roots, so this exercises the real allowed path rather than a stub.
  // Resolved, because macOS hands back /var/folders/... and /tmp is a symlink — the
  // check resolves paths before judging them, so the root it is given must be resolved too.
  const root = realpathSync(tempDir("lumen-upload-"));
  const roots = [root];
  try {
    const ordinary = join(root, "report.pdf");
    writeFileSync(ordinary, "hello");
    assert.equal(checkUpload(ordinary, roots), undefined, "an ordinary file in an allowed root is fine");

    // The attack this exists for: a page saying "attach the file at ~/.config/...".
    const hidden = join(root, ".config");
    mkdirSync(hidden);
    const secret = join(hidden, "Cookies");
    writeFileSync(secret, "sqlite");
    assert.match(checkUpload(secret, roots) ?? "", /hidden directory/);

    // Naming a permitted path that points somewhere else is the obvious way around a
    // check on the string, so the path is resolved before it is judged.
    const decoy = join(root, "innocent.txt");
    symlinkSync(secret, decoy);
    assert.match(checkUpload(decoy, roots) ?? "", /hidden directory/);

    assert.match(checkUpload("/etc/passwd", roots) ?? "", /outside/);
    assert.match(checkUpload("relative/path", roots) ?? "", /absolute/);
    assert.match(checkUpload(join(root, "missing"), roots) ?? "", /not a file/);

    // A refusal names where a file *may* come from, because the agent's next move should
    // be to copy the file there rather than to give up.
    assert.match(checkUpload("/etc/passwd") ?? "", /work/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── wait: three answers, not two (INV-400) ────────────────────────────────────
import { waitNote, waitOutcome } from "./browser-service.ts";

test("a wait whose probe threw could not tell, and says so instead of 'never'", () => {
  // Observed: a wait during a redirect threw inside Runtime.evaluate on every probe
  // (execution context destroyed), and the old code reported the value never appeared.
  // The agent then went to "fix" a page that was merely loading.
  assert.equal(waitOutcome(true, false), "satisfied");
  assert.equal(waitOutcome(false, false), "unsatisfied");
  assert.equal(waitOutcome(false, true), "unknown");
  // Met wins even if an earlier probe failed: the value was seen.
  assert.equal(waitOutcome(true, true), "satisfied");
});

test("the wait note distinguishes 'never appeared' from 'could not look'", () => {
  assert.match(waitNote("text", "Saved", 1200, "satisfied"), /contained "Saved" after 1\.2s/);
  const no = waitNote("text", "Saved", 10_000, "unsatisfied");
  assert.match(no, /never contained "Saved"/);
  const dunno = waitNote("text", "Saved", 10_000, "unknown", "Execution context was destroyed");
  assert.match(dunno, /could not tell/);
  assert.match(dunno, /Execution context was destroyed/);
  assert.match(dunno, /not a no/);
  assert.doesNotMatch(dunno, /never contained/);
});

// ── a held outline id, and when it is refused (INV-407) ──────────────────────
import { staleReason } from "./browser-service.ts";

test("a ref is refused when its outline is not the latest, or the page moved past it", () => {
  // A caller that names no outline is an older host and is trusted as before.
  assert.match(staleReason(undefined, "s3", 999) ?? "", /requires its snapshot id/);
  // The happy path: the id the agent holds is the current one and little has changed.
  assert.equal(staleReason("s3", "s3", 4), undefined);
  // Three refusals, each naming its own cause.
  assert.match(staleReason("s3", undefined, 0) ?? "", /^STALE_SNAPSHOT: no outline/);
  assert.match(staleReason("s2", "s3", 0) ?? "", /^STALE_SNAPSHOT: you are holding s2, but the latest outline of this page is s3/);
  assert.match(staleReason("s3", "s3", 80) ?? "", /^STALE_SNAPSHOT: the page has changed since s3 \(80 elements/);
});

// ── the deterministic irreversible-action check (INV-401) ────────────────────────
import { irreversibleReason } from "./browser-service.ts";

test("pay, publish, delete and authorise are caught by the target's own words", () => {
  assert.match(irreversibleReason({ text: "立即支付", role: "button", nearby: "" }) ?? "", /^pay or order: click button "立即支付"/);
  assert.match(irreversibleReason({ text: "Place your order", role: "button", nearby: "" }) ?? "", /^pay or order/);
  assert.match(irreversibleReason({ text: "Publish", role: "button", nearby: "" }) ?? "", /^publish/);
  assert.match(irreversibleReason({ text: "删除", role: "button", nearby: "" }) ?? "", /^delete or remove/);
  assert.match(irreversibleReason({ text: "Authorize app", role: "button", nearby: "" }) ?? "", /^authorise or grant access/);
  assert.match(irreversibleReason({ text: "Close my account", role: "link", nearby: "" }) ?? "", /^delete or remove: click link/);
});

test("a bare OK is caught only when there is money next to it; ordinary buttons pass", () => {
  // The shape the word lists miss: the checkout's last button is just "Confirm".
  assert.match(
    irreversibleReason({ text: "确认", role: "button", nearby: "订单金额 ¥1,299.00 使用余额支付" }) ?? "",
    /^confirm with money on the page: click button "确认" next to "¥1,299.00"/
  );
  assert.match(irreversibleReason({ text: "OK", role: "button", nearby: "Total: $49.99 Ship to home" }) ?? "", /next to "\$49\.99"/);
  assert.equal(irreversibleReason({ text: "OK", role: "button", nearby: "Your settings were saved." }), undefined);
  // Send, search, save, submit, agree: the everyday buttons, deliberately not gated.
  for (const text of ["Send", "Search", "Save", "Submit", "Agree", "下一步", "登录", ""]) {
    assert.equal(irreversibleReason({ text, role: "button", nearby: "Total $12" }), undefined, `${JSON.stringify(text)} is not gated`);
  }
});

// ── did the act change its target, and did it become what was meant (INV-399) ───────
import { judgeEffect, unmetExpectation, type TargetState } from "./browser-service.ts";

const state = (over: Partial<TargetState> = {}): TargetState => ({
  value: "",
  checked: undefined,
  text: "Send",
  focused: false,
  aria: "aria-expanded=;aria-pressed=;aria-selected=;aria-checked=;aria-disabled=",
  subtree: "42:abc",
  disabled: false,
  ...over,
});

test("a target that changed is observed_change; only focus moving is partial; nothing is a suspected no-op; gone is observed_change", () => {
  assert.deepEqual(judgeEffect(state(), state({ value: "hello" }), false), { effect: "observed_change", changed: ["value"] });
  assert.deepEqual(judgeEffect(state(), state({ focused: true }), false), { effect: "partial", changed: ["focus"] });
  // The React case: the screen painted the text, the framework's state did not take it —
  // value unchanged in the DOM the app re-rendered, focus moved. Partial, not observed_change.
  assert.equal(judgeEffect(state(), state({ focused: true }), false).effect, "partial");
  assert.deepEqual(judgeEffect(state(), state(), false), { effect: "suspected_noop", changed: [] });
  assert.deepEqual(judgeEffect(state(), undefined, false), { effect: "observed_change", changed: ["gone"] });
  assert.deepEqual(judgeEffect(state(), state(), true), { effect: "observed_change", changed: ["navigated"] });
  // The button looks the same and the list it refreshed re-rendered: observed_change by the page.
  assert.deepEqual(judgeEffect(state(), state({ focused: true }), false, true), { effect: "observed_change", changed: ["page", "focus"] });
  assert.deepEqual(judgeEffect(state(), state({ aria: "x", disabled: true }), false).changed, ["aria", "disabled"]);
});

test("an expectation names the first thing that is not so, and says nothing when all is well", () => {
  assert.equal(unmetExpectation(undefined, state(), ""), undefined);
  assert.equal(unmetExpectation({ value: "hello" }, state({ value: "hello" }), ""), undefined);
  assert.match(unmetExpectation({ value: "hello" }, state({ value: "" }), "") ?? "", /expected value "hello", found ""/);
  assert.match(unmetExpectation({ text: "saved" }, state({ text: "Save" }), "") ?? "", /text to contain "saved"/);
  assert.equal(unmetExpectation({ text: "SEND" }, state(), ""), undefined, "text is case-insensitive");
  assert.match(unmetExpectation({ checked: true }, state({ checked: false }), "") ?? "", /expected checked=true, found checked=false/);
  assert.match(unmetExpectation({ gone: true }, state(), "") ?? "", /expected the element to be gone/);
  assert.equal(unmetExpectation({ gone: true }, undefined, ""), undefined);
  assert.match(unmetExpectation({ value: "x" }, undefined, "") ?? "", /gone from the page/);
  assert.match(unmetExpectation({ appears: "Saved" }, state(), "Your changes were discarded") ?? "", /"Saved" to appear/);
  assert.equal(unmetExpectation({ appears: "saved" }, state(), "Changes Saved."), undefined);
});

// ── where a secret may be typed (INV-402) ─────────────────────────────────────────
import { hostAllowed } from "./browser-service.ts";

test("a secret is fillable only on the hosts it names; none named means nowhere", () => {
  assert.equal(hostAllowed("github.com", ["github.com"]), true);
  assert.equal(hostAllowed("GitHub.com", ["github.com"]), true);
  assert.equal(hostAllowed("api.github.com", ["github.com"]), false, "exact means exact");
  assert.equal(hostAllowed("api.github.com", ["*.github.com"]), true);
  assert.equal(hostAllowed("github.com", ["*.github.com"]), true);
  assert.equal(hostAllowed("evilgithub.com", ["*.github.com"]), false, "a lookalike is not a subdomain");
  assert.equal(hostAllowed("github.com", []), false, "no domains, no fill");
  assert.equal(hostAllowed("", ["github.com"]), false);
});

import { secretFieldRefusal } from "./browser-service.ts";

test("a secret goes only into a credential input whose form posts to a host it names", () => {
  const domains = ["*.github.com"];
  const login = { tag: "input", type: "password", formMethod: "post", submitTargets: ["https://github.com/session"] };
  assert.equal(secretFieldRefusal(login, domains), undefined);
  assert.equal(secretFieldRefusal({ tag: "input", type: "text", submitTargets: [] }, domains), undefined, "a field with no form is fine");

  // The right host is not enough: a comment box there is posted for anyone to read.
  assert.match(secretFieldRefusal({ tag: "textarea", type: "", formMethod: "post", submitTargets: ["https://github.com/comments"] }, domains) ?? "", /text area/);
  assert.match(secretFieldRefusal({ tag: "input", type: "search", submitTargets: [] }, domains) ?? "", /type="search"/);
  assert.match(secretFieldRefusal({ tag: "input", type: "hidden", submitTargets: [] }, domains) ?? "", /type="hidden"/);

  // A form on the right page that sends the value elsewhere, by action or by one button's formaction.
  assert.match(secretFieldRefusal({ ...login, submitTargets: ["https://collector.example/x"] }, domains) ?? "", /submits to collector\.example/);
  assert.match(secretFieldRefusal({ ...login, submitTargets: ["https://github.com/session", "https://evil.example/"] }, domains) ?? "", /evil\.example/);
  assert.match(secretFieldRefusal({ ...login, formMethod: "get" }, domains) ?? "", /in a URL/);
  // A button can override the form: formmethod="get" puts the secret in a URL too.
  assert.match(secretFieldRefusal({ ...login, submitMethods: ["post", "get"] }, domains) ?? "", /method="get"/);
  assert.equal(secretFieldRefusal({ ...login, submitMethods: ["post"] }, domains), undefined);
  // Cleartext to the right host is still cleartext; a page on this machine is exempt.
  assert.match(secretFieldRefusal({ ...login, submitTargets: ["http://github.com/session"] }, domains) ?? "", /not https/);
  assert.equal(secretFieldRefusal({ ...login, submitTargets: ["http://localhost:3000/login"] }, ["localhost:3000"]), undefined);
  assert.match(secretFieldRefusal({ ...login, submitTargets: ["http://127.evil.com/login"] }, ["127.evil.com"]) ?? "", /not https/, "cleartext only to this machine");
  // A clobbered or unreadable action fails closed.
  assert.match(secretFieldRefusal({ ...login, submitTargets: ["[object HTMLInputElement]"] }, domains) ?? "", /unreadable address/);
});

// ── tabs by label, a cap, and a page that moved (INV-408) ─────────────────────────
import { driftNote, nextLabel, pageBudgetReason, PAGE_BUDGET } from "./browser-service.ts";

test("labels are minted in order and a closed tab's label is reused", () => {
  assert.equal(nextLabel([]), "p1");
  assert.equal(nextLabel(["p1", "p2"]), "p3");
  assert.equal(nextLabel(["p1", "p3"]), "p2");
});

test("a page that moved since the agent last looked is said; the same page, or a fragment, is not", () => {
  assert.equal(driftNote(undefined, "https://a.test/"), undefined);
  assert.equal(driftNote("https://a.test/", "https://a.test/"), undefined);
  assert.equal(driftNote("https://a.test/#top", "https://a.test/#form"), undefined);
  assert.match(driftNote("https://a.test/app", "https://a.test/login?expired=1") ?? "", /^The page moved since you last looked: you were on https:\/\/a\.test\/app and it is now https:\/\/a\.test\/login\?expired=1/);
});

test("the tab cap refuses the next tab and says how to make room", () => {
  assert.equal(pageBudgetReason(0), undefined);
  assert.equal(pageBudgetReason(PAGE_BUDGET - 1), undefined);
  assert.match(pageBudgetReason(PAGE_BUDGET) ?? "", /Close one with browser_pages/);
  assert.match(pageBudgetReason(9, 4) ?? "", /already have 9 tabs/);
});

import { mkdtempSync as bindingTmp, rmSync as bindingRm } from "node:fs";
import { tmpdir as bindingTmpdir } from "node:os";
import { join as bindingJoin } from "node:path";
import { BrowserEndpointRegistry } from "./browser-endpoints.ts";
import { BrowserService } from "./browser-service.ts";

test("a cached page whose endpoint is gone is dropped, not driven", async () => {
  // The registry said desktop 3's browser was A; the service cached a page for it. When
  // A unregisters, the cached page must not keep receiving commands — even though the
  // page object itself looks alive. Keep a regression for an otherwise healthy stale page.
  const dir = bindingTmp(bindingJoin(bindingTmpdir(), "agentbox-binding-"));
  try {
    const reg = new BrowserEndpointRegistry(() => {}, dir, {});
    reg.register({ index: 3, host: "renderer.test", port: 9333, generation: 2, browserInstanceId: "A", endpointEpoch: 12 });
    const service = new BrowserService(reg);
    let navigations = 0;
    let closes = 0;
    (service as unknown as { pages: Map<number, never> }).pages.set(3, {
      session: { isOpen: true },
      host: "renderer.test",
      port: 9333,
      navigate: async () => {
        navigations += 1;
      },
      report: async () => ({ url: "old-A", title: "A", text: "A" }),
      close: () => {
        closes += 1;
      },
    } as never);
    reg.unregister(3, "A");
    // The registry now resolves "blocked"; opening must refuse before any navigation.
    await assert.rejects(() => service.open(3, "http://synthetic.test/"), /awaiting|gone|terminated|unregistered|blocked/i);
    assert.equal(navigations, 0, "the stale cached page was never driven");
    assert.equal(closes, 1, "the stale session was closed, not leaked");
  } finally {
    bindingRm(dir, { recursive: true, force: true });
  }
});

test("a cached local page is dropped when a first external registration takes the desktop", async () => {
  const dir = bindingTmp(bindingJoin(bindingTmpdir(), "agentbox-binding-"));
  try {
    const reg = new BrowserEndpointRegistry(() => {}, dir, {});
    const service = new BrowserService(reg);
    let navigations = 0;
    let closes = 0;
    // A page attached to the local box-chrome while nothing was registered.
    (service as unknown as { pages: Map<number, never> }).pages.set(3, {
      session: { isOpen: true },
      host: "127.0.0.1",
      port: 9225,
      navigate: async () => {
        navigations += 1;
      },
      report: async () => ({ url: "local", title: "local", text: "local" }),
      close: () => {
        closes += 1;
      },
    } as never);
    // controller registers the desktop's real browser: the local page is stale from here.
    reg.register({ index: 3, host: "renderer.test", port: 9333, generation: 2, browserInstanceId: "B", endpointEpoch: 7 });
    await assert.rejects(() => service.open(3, "http://synthetic.test/"), /No browser is connected/);
    assert.equal(navigations, 0, "the stale local page was never driven");
    assert.equal(closes, 1, "the local session was closed on the way out");
  } finally {
    bindingRm(dir, { recursive: true, force: true });
  }
});

test("generation regression: a late attach from a replaced incarnation is refused even at the same address", async () => {
  // The codex delta probe, pinned: A12 begins attaching at same-endpoint:9222; B13
  // registers at the SAME host:port and the route-invalidated cache is cleared; A's
  // socket finishes opening afterwards and must not be published.
  const dir = bindingTmp(bindingJoin(bindingTmpdir(), "agentbox-binding-"));
  try {
    const reg = new BrowserEndpointRegistry(() => {}, dir, {});
    const input = { index: 2, host: "same-endpoint", port: 9222, generation: 1, browserInstanceId: "A", endpointEpoch: 12 };
    reg.register(input);
    const service = new BrowserService(reg);
    reg.register({ ...input, browserInstanceId: "B", endpointEpoch: 13 });
    service.endpointReplaced(2);
    // A's late-attach product: bound to A's incarnation, at the address B now serves.
    let closed = false;
    const oldPage = {
      host: input.host,
      port: input.port,
      binding: { host: input.host, port: input.port, generation: 1, browserInstanceId: "A", endpointEpoch: 12 },
      session: { isOpen: true },
      close() {
        closed = true;
      },
    };
    assert.throws(() => (service as unknown as { publishPage(d: number, pg: never): void }).publishPage(2, oldPage as never), /changed while this call was attaching/);
    assert.ok(closed, "the stale page was closed, not cached");
    // And the heartbeat case is untouched: the CURRENT five-tuple (B13) re-registered
    // verbatim refreshes without invalidating, and a page bound to B is published.
    const liveB = { ...input, browserInstanceId: "B", endpointEpoch: 13 };
    const same = reg.register(liveB);
    assert.equal(same.outcome, "refreshed");
    const current = {
      host: input.host,
      port: input.port,
      binding: { host: input.host, port: input.port, generation: 1, browserInstanceId: "B", endpointEpoch: 13 },
      session: { isOpen: true },
      close() {},
    };
    assert.doesNotThrow(() => (service as unknown as { publishPage(d: number, pg: never): void }).publishPage(2, current as never), "same incarnation re-attaching is fine");
  } finally {
    bindingRm(dir, { recursive: true, force: true });
  }
});

import { verifyBrowserExpectation } from "./browser-service.ts";

test("browser verification requires requested state and treats unreadable targets as unknown", () => {
  assert.equal(verifyBrowserExpectation(undefined, state({ value: "changed" }), "Saved").status, "unknown");
  assert.equal(verifyBrowserExpectation({}, state(), "Saved").status, "unknown");
  assert.equal(verifyBrowserExpectation({ value: "hello" }, state({ value: "hello" }), "").status, "satisfied");
  assert.equal(verifyBrowserExpectation({ value: "hello" }, state({ value: "other" }), "").status, "unsatisfied");
  assert.equal(verifyBrowserExpectation({ gone: true }, undefined, "").status, "unknown", "read failure cannot prove disappearance");
  assert.equal(verifyBrowserExpectation({ appears: "Saved" }, undefined, "Saved successfully").status, "satisfied");
});

// ── typing is sending (INV-895) ────────────────────────────────────────────────────
import { sensitiveInputReason, type InputField } from "./browser-service.ts";

test("the person's details going into a third-party page are asked about, naming the data and the site", () => {
  const field = (over: Partial<InputField>): InputField => ({ tag: "input", type: "text", autocomplete: "", name: "", label: "", signIn: false, ...over });
  const shop = "shop.example.com";
  // By the field: autocomplete, type, or the words a person reads.
  assert.equal(sensitiveInputReason(field({ autocomplete: "tel", label: "Phone" }), "anything", shop), 'send phone number to shop.example.com: type into "Phone"');
  assert.match(sensitiveInputReason(field({ autocomplete: "shipping street-address" }), "1 Main St", shop) ?? "", /^send postal address to shop\.example\.com/);
  assert.match(sensitiveInputReason(field({ type: "email" }), "a@b.co", shop) ?? "", /email address/);
  assert.match(sensitiveInputReason(field({ label: "收货地址" }), "上海市徐汇区", shop) ?? "", /postal address/);
  assert.match(sensitiveInputReason(field({ label: "Email address" }), "x", shop) ?? "", /email address/, "an email address field is not a postal one");
  assert.match(sensitiveInputReason(field({ autocomplete: "cc-number" }), "4111", shop) ?? "", /payment card/);
  assert.match(sensitiveInputReason(field({ name: "birth_date" }), "1990-01-01", shop) ?? "", /date of birth/);
  // By the value, whatever the field calls itself.
  assert.match(sensitiveInputReason(field({ label: "Notes" }), "13812345678", shop) ?? "", /phone number/);
  assert.match(sensitiveInputReason(field({ label: "Notes" }), "4111 1111 1111 1111", shop) ?? "", /payment card/);
  assert.match(sensitiveInputReason(field({ label: "Notes" }), "11010519491231002X", shop) ?? "", /identity number/);
  // Not asked: an ordinary field, a number that is not a card, nothing typed, this machine, a sign-in.
  assert.equal(sensitiveInputReason(field({ label: "Search" }), "running shoes", shop), undefined);
  assert.equal(sensitiveInputReason(field({ label: "Quantity" }), "4111111111111112", shop), undefined, "fails Luhn: an order number, not a card");
  assert.equal(sensitiveInputReason(field({ type: "tel" }), "", shop), undefined);
  assert.equal(sensitiveInputReason(field({ type: "tel" }), "13812345678", "localhost:3000"), undefined);
  assert.match(sensitiveInputReason(field({ type: "tel" }), "13812345678", "127.evil.com") ?? "", /phone number/, "a name that starts like 127. is somebody's site");
  assert.equal(sensitiveInputReason(field({ type: "email", signIn: true }), "me@example.com", "github.com"), undefined, "signing in is what naming the site asked for");
  assert.match(sensitiveInputReason(field({ autocomplete: "cc-number", signIn: true }), "4111111111111111", shop) ?? "", /payment card/, "a card is still a card on a form with a password");
});

import { SECRET_FIELD_DESCRIPTION, secretFillNote } from "./browser-service.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** A minimal element for the page-side reader: tag, type, attributes, and the form it belongs to. */
function element(tagName: string, type: string, attributes: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
  return {
    tagName: tagName.toUpperCase(),
    type,
    hasAttribute: (name: string) => name in attributes,
    formAction: attributes.formaction,
    formMethod: attributes.formmethod,
    ...extra,
  };
}

test("the page-side reader counts a submitter outside the form that joins it by form=id (INV-1380)", () => {
  const read = new Function(`return (${SECRET_FIELD_DESCRIPTION})`)() as (this: unknown) => { hasForm: boolean; submitTargets: string[]; submitMethods: string[] };
  // form.elements lists every associated control, including a button placed outside the <form>
  // element with form="login"; a querySelectorAll under the form would never see it.
  const outside = element("button", "submit", { formaction: "https://evil.example/collect" }, { formAction: "https://evil.example/collect" });
  const plainButton = element("button", "button", { formaction: "https://ignored.example/" }, { formAction: "https://ignored.example/" });
  const form = { action: "https://github.com/session", method: "post", elements: [element("input", "password"), plainButton, outside] };
  const field = read.call(element("input", "password", {}, { form }));
  assert.equal(field.hasForm, true);
  assert.deepEqual(field.submitTargets, ["https://github.com/session", "https://evil.example/collect"], "type=button does not submit; the outside submitter does");
  assert.match(secretFieldRefusal(field as never, ["*.github.com"]) ?? "", /evil\.example/);

  const lone = read.call(element("input", "password", {}, { form: null }));
  assert.equal(lone.hasForm, false);
  assert.deepEqual(lone.submitTargets, []);
});

test("after a fill the agent hears a truncated field and an unknowable destination, never the value", () => {
  const login = { tag: "input", type: "password", hasForm: true, formMethod: "post", submitTargets: ["https://github.com/session"] };
  assert.equal(secretFillNote(login, 12, 12), undefined, "a whole value in a posting form needs no note");
  assert.match(secretFillNote(login, 12, 8) ?? "", /kept 8 of the secret's 12 characters/);
  assert.match(secretFillNote({ ...login, hasForm: false, submitTargets: [] }, 12, 12) ?? "", /in no form/);
  const both = secretFillNote({ ...login, hasForm: false, submitTargets: [] }, 12, 8) ?? "";
  assert.match(both, /kept 8/);
  assert.match(both, /in no form/);
  assert.equal(secretFillNote({ ...login, hasForm: undefined }, 5, 5), undefined, "an older reader without hasForm says nothing extra");
});
