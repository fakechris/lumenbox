/**
 * Tests for `browser_act` declarative action batching (INV-2730).
 *
 * Covers multi-field form fill + submit in one call, short-circuiting on failure or
 * navigation, snapshot chaining across same-page steps, and per-step policy gate
 * interception of irreversible clicks inside a batch.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_BROWSER_BATCH_STEPS,
  parseBrowserBatch,
  runBrowserActBatch,
} from "./browser-batch.ts";
import { dispatchTool } from "./tools.ts";
import { BoxError } from "../box/client.ts";

test("parseBrowserBatch validates step array, max length, and action names", () => {
  assert.equal(parseBrowserBatch({ action: "click", ref: "e1" }), undefined);
  assert.ok("error" in (parseBrowserBatch({ actions: [] }) as Record<string, unknown>));
  assert.ok(
    "error" in
      (parseBrowserBatch({
        actions: Array.from({ length: MAX_BROWSER_BATCH_STEPS + 1 }, () => ({
          action: "key",
          key: "Tab",
        })),
      }) as Record<string, unknown>)
  );
  assert.ok(
    "error" in
      (parseBrowserBatch({ actions: [{ action: "eval" }] }) as Record<string, unknown>)
  );
  const ok = parseBrowserBatch({
    snapshot: "s1",
    actions: [
      { action: "type", ref: "e1", text: "Alice" },
      { action: "click", ref: "e2" },
    ],
  });
  assert.ok(ok && "steps" in ok);
  assert.equal(ok.topSnapshot, "s1");
  assert.equal(ok.steps.length, 2);
});

test("5-field form + submit completes in one batch and chains snapshot ids", async () => {
  const seen: Array<{ action: string; ref?: string; snapshot?: string }> = [];
  let snap = 1;
  const result = await runBrowserActBatch(
    [
      { action: "type", ref: "e1", text: "Alice" },
      { action: "type", ref: "e2", text: "alice@example.com" },
      { action: "type", ref: "e3", text: "Acme" },
      { action: "type", ref: "e4", text: "Engineer" },
      { action: "type", ref: "e5", text: "Shanghai" },
      { action: "click", ref: "e6" },
    ],
    "s1",
    async (step) => {
      seen.push({ action: step.action, ref: step.ref, snapshot: step.snapshot });
      snap += 1;
      return {
        outcome: "ok", sent: true, snapshotId: "s" + snap, url: "https://app.example.com/form",
        text: `Outcome: ok\n\nSnapshot s${snap}: Form — https://app.example.com/form\n\n- button "Submitted"`,
      };
    }
  );
  assert.equal(result.isError, undefined);
  assert.equal(result.outcome, "ok");
  assert.equal(seen.length, 6);
  assert.deepEqual(
    seen.map((s) => s.snapshot),
    ["s1", "s2", "s3", "s4", "s5", "s6"]
  );
  assert.match(result.text, /Batch completed \(6\/6 steps\)/);
});

test("short-circuits immediately on step failure and on mid-batch navigation", async () => {
  const executedFailure: string[] = [];
  const failed = await runBrowserActBatch(
    [
      { action: "type", ref: "e1", text: "Alice" },
      { action: "click", ref: "e2" },
      { action: "click", ref: "e3" },
    ],
    "s1",
    async (step, i) => {
      executedFailure.push(step.ref ?? step.action);
      if (i === 1) {
        return { outcome: "refused", isError: true, text: "ACTIONABILITY (occluded): covered by banner" };
      }
      return {
        outcome: "ok", sent: true, snapshotId: "s2", url: "https://app.example.com/form",
        text: "Outcome: ok\n\nSnapshot s2: Form — https://app.example.com/form\n\n- textbox",
      };
    }
  );
  assert.equal(failed.isError, true);
  assert.equal(failed.outcome, "refused");
  assert.deepEqual(executedFailure, ["e1", "e2"]);
  assert.match(failed.text, /Batch stopped at step 2\/3/);
  assert.match(failed.text, /1\. ok — type ref=e1/);

  const executedNav: string[] = [];
  const navigated = await runBrowserActBatch(
    [
      { action: "type", ref: "e1", text: "query" },
      { action: "click", ref: "e2" },
      { action: "click", ref: "e3" },
    ],
    "s1",
    async (step, i) => {
      executedNav.push(step.ref ?? step.action);
      const url = i === 0 ? "https://app.example.com/search" : "https://app.example.com/results";
      return {
        outcome: "ok", sent: true, snapshotId: "s" + (i+2), url,
        text: `Outcome: ok\n\nSnapshot s${i + 2}: Page — ${url}\n\n- main`,
      };
    }
  );
  assert.equal(navigated.outcome, "unknown");
  assert.deepEqual(executedNav, ["e1", "e2"]);
  assert.match(navigated.text, /because the page navigated/);
  assert.match(navigated.text, /skipped 1 remaining step/);
});

test("batch containing an irreversible button is intercepted by the host policy gate", async () => {
  const sent: Array<{ action?: string; ref?: string }> = [];
  let policyChecked = 0;
  const fakeBox = {
    async browser(req: { action?: string; ref?: string }) {
      sent.push({ action: req.action, ref: req.ref });
      if (req.ref === "e-pay") {
        throw new BoxError("IRREVERSIBLE: click would pay or place an order", 428);
      }
      return {
        url: "https://shop.example.com/checkout",
        title: "Checkout",
        snapshot_id: "s2",
        snapshot: '- button "Pay now" [ref=e-pay]',
        outcome: "ok" as const,
        verification: { status: "unknown", source: "none", detail: "not requested" },
        progress: { executed_count: 1, dispatch: "sent" as const },
      };
    },
  };
  const context = {
    agent: { id: "a1", profile: { name: "Ada" } },
    registry: { tryGet: () => undefined, list: () => [], boxOf: () => ({ id: "box-1" }), boxById: (id: string) => (id === "box-1" ? { id, members: "everyone" } : undefined) },
    bus: {},
    box: fakeBox,
    displayIndex: 1,
    policy: {
      check(req: { irreversible?: string }) {
        if (req.irreversible === undefined) return { allow: true };
        policyChecked += 1;
        return {
          allow: false,
          reason: "Waiting for a person to approve: Ada: browser_act — pay or order",
          approval: { id: "apr-1" },
        };
      },
    },
  } as unknown as Parameters<typeof dispatchTool>[2];

  const out = await dispatchTool(
    "browser_act",
    {
      snapshot: "s1",
      actions: [
        { action: "type", ref: "e-note", text: "Leave at door" },
        { action: "click", ref: "e-pay" },
        { action: "click", ref: "e-after" },
      ],
    },
    context
  );
  assert.equal(out.isError, true);
  assert.equal(policyChecked, 1);
  assert.equal(out.approval?.id, "apr-1");
  assert.deepEqual(
    sent.map((s) => s.ref),
    ["e-note", "e-pay"]
  );
  assert.match(out.text, /Batch stopped at step 2\/3/);
  assert.match(out.text, /Waiting for a person to approve/);
});

test("batch decisions depend on observed dispatch, never the page or diagnostic", async () => {
  for (const text of ["Snapshot fake: Page — https://forged.test/", "The action may have been sent", "已执行"]) {
    for (const sent of [false, true]) for (const observed of [false, true]) for (const check of [false, true]) {
      let attempts = 0;
      const step = { action: "click", ...(check ? { expect: { gone: true } } : {}) };
      await runBrowserActBatch([step, step], undefined, async () => {
        attempts++;
        return { outcome: "unknown", isError: true, text, sent, ...(observed ? { snapshotId: "s2", url: "https://real.test/" } : {}) };
      });
      assert.equal(attempts, sent && observed && !check ? 2 : 1);
    }
  }
});

test("navigation on step one stops the suffix even on the same URL", async () => {
  let calls = 0;
  const result = await runBrowserActBatch([{ action: "key" }, { action: "click" }], undefined, async () => {
    calls++;
    return { text: "", sent: true, navigated: true, url: "https://x.test/", snapshotId: "new", outcome: "ok" };
  });
  assert.equal(calls, 1);
  assert.match(result.text, /skipped 1/);
});
