import { test } from "node:test";
import assert from "node:assert/strict";
import { PilotCapacity } from "./pilot-capacity.ts";

test("login start budgets cover a sliding minute and an existing login can still finish", async () => {
  let now = 0;
  const capacity = new PilotCapacity(() => now);
  for (let i = 0; i < 24; i++) assert.ok(capacity.start("a"));
  now = 59_999;
  assert.equal(capacity.start("a"), false);
  for (let i = 0; i < 66; i++) assert.ok(capacity.start(String(i)));
  assert.equal(capacity.start("b"), false);
  assert.ok(await capacity.callback("a", async () => {}));
  now++;
  assert.ok(capacity.start("a"));
});

test("rotating addresses in one IPv6 /64 cannot consume the instance login budget", () => {
  const capacity = new PilotCapacity();
  for (let i = 1; i <= 24; i++) assert.ok(capacity.start("2001:db8::" + i));
  assert.equal(capacity.start("2001:0db8:0:0:1234:5678:9abc:def0"), false);
  assert.ok(capacity.start("2001:db8:0:1::1"));
  for (let i = 0; i < 24; i++) assert.ok(capacity.start("192.0.2.1"));
  assert.equal(capacity.start("::ffff:192.0.2.1"), false);
  assert.ok(capacity.start("::ffff:192.0.2.2"));
});

test("callback limits reserve capacity for other sources and release slots on failure and completion", async () => {
  const capacity = new PilotCapacity();
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  const pending = ["a", "a", "a"].map(source => capacity.callback(source, () => waiting));
  const unexpected = async () => assert.fail("vendor must not run when at capacity");
  assert.equal(await capacity.callback("a", unexpected), false);
  for (const source of ["b", "b", "b", "c", "c"]) pending.push(capacity.callback(source, () => waiting));
  assert.equal(await capacity.callback("d", unexpected), false);
  finish();
  assert.ok((await Promise.all(pending)).every(Boolean));
  for (let i = 0; i < 4; i++) await assert.rejects(capacity.callback("a", async () => { throw new Error("failed"); }), /failed/);
  assert.ok(await capacity.callback("a", async () => {}));
});
