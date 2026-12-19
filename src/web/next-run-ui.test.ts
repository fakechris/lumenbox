/**
 * What stands over one run's page (INV-3302): when it ran and who started it, what came of it and what it produced, from
 * the run's row and the results ledger; what a read has not brought yet is said as not read, never as nothing. It offers no
 * action: a run is a session, and what a person wants of it they say there.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_AUTO_JS } from "./next-auto-ui.ts";
import { NEXT_RUN_JS } from "./next-run-ui.ts";
import { NEXT_READ_JS } from "./next-read-ui.ts";
import { NEXT_LOGIC_JS } from "./next-logic-ui.ts";
import { tr } from "../i18n/messages.ts";

class Node {
  children: Node[] = []; open = false; dataset: Record<string, string> = {}; toggles: (() => void)[] = [];
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  get childNodes(): Node[] { return this.children; }
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(event: string, listener: () => void) { if (event === "toggle") this.toggles.push(listener); }
  setAttribute() {}
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).filter(Boolean).join(" | "); }
}

const RUN = { run: "r1", at: "2026-12-17T10:00:00Z", outcome: "noop", trigger: "window", said: "No new alerts.", ms: 48_000, tokens: 254_011, own: true };
const READY = (value: unknown) => ({ state: "ready", value });

function head(about: Record<string, unknown>): Node {
  const t = (key: string, args?: Record<string, unknown>) => tr(key, "en", args as Record<string, string>);
  const context = vm.createContext({
    settings: { routines: null }, boxes: { state: {} }, next: { view: "chat", agents: {} }, chat: {}, auto: {},
    document: { documentElement: { lang: "en" }, body: { dataset: {} } }, MSG: { "ui.next.auto.outcome.noop": true },
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, clip: (text: string) => text,
  });
  vm.runInContext(NEXT_LOGIC_JS + NEXT_AUTO_JS + NEXT_READ_JS + NEXT_RUN_JS, context);
  return vm.runInContext("runHead", context)(about) as Node;
}

test("over a run's page: when and how it was started, what came of it, what it sent with the receipt, and what it delivered", () => {
  const box = head({
    run: { ...RUN, receipts: [{ kind: "send", destination: "dingtalk:ops", status: "sent" }] },
    delivered: READY({ text: "Counts match.", deliveredAt: "2026-12-17T10:00:41Z" }), coverage: "full", brief: "[scheduled] Started by a timer.",
  });
  const text = box.text();
  assert.match(text, /48 s/); assert.match(text, /254,011/);
  assert.match(text, /No new alerts\./);
  assert.match(text, /dingtalk:ops/);
  assert.equal(box.all().find(node => node.dataset.runDelivered === "1")?.textContent, "Counts match.");
  assert.doesNotMatch(text, /sent nothing/i);
  assert.equal(box.all().filter(node => node.tag === "button").length, 0, "a run's page offers no action of its own");

  // What it was told is folded, and stays as the person left it across redraws.
  const about = { run: RUN, delivered: READY(null), brief: "[scheduled] Started by a timer." } as Record<string, unknown>;
  const brief = head(about).all().find(node => node.cls === "run-brief")!;
  assert.equal(brief.open, false);
  brief.open = true; brief.toggles[0]!();
  assert.equal(head(about).all().find(node => node.cls === "run-brief")!.open, true);
});

test("what is not known is not said as nothing: a read still out, a run still going, a record elsewhere, cut short or matched by time", () => {
  assert.match(head({ run: RUN, delivered: READY(null), coverage: "full" }).text(), /sent nothing through the system/, "a read that came back empty");
  assert.doesNotMatch(head({ run: RUN, delivered: { state: "loading" } }).text(), /sent nothing through the system/, "while it is read, nothing is concluded");
  assert.doesNotMatch(head({ run: RUN, delivered: { state: "failed" } }).text(), /sent nothing through the system/, "nor when the read failed");
  assert.doesNotMatch(head({ run: { ...RUN, outcome: "running" }, delivered: READY(null) }).text(), /sent nothing through the system/, "nor of a run that has not ended");
  assert.doesNotMatch(head({ run: { run: "r1" } }).text(), /sent nothing through the system/, "nor before its row is read");

  assert.match(head({ run: RUN, delivered: READY(null), elsewhere: true }).text(), /happened in a conversation/);
  assert.match(head({ run: RUN, delivered: READY(null), coverage: "none" }).text(), /No record of this run's steps/);
  assert.match(head({ run: RUN, delivered: READY(null), coverage: "partial" }).text(), /Only part of this run/);
  assert.match(head({ run: RUN, delivered: READY(null), coverage: "full", inferred: true }).text(), /matched/i);
});
