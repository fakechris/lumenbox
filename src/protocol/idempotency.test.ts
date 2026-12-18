/**
 * What may be sent again after the answer is lost (INV-525). The asymmetry is the whole
 * design: an unnecessary "check first" is a sentence, a duplicated write is a duplicated
 * write, so anything undeclared is unsafe.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOL_IDEMPOTENCY, afterTimeout, idempotencyOf, idempotencyOfHttp } from "./idempotency.ts";

test("a tool nobody declared is unsafe, and the declared ones say what makes them safe", () => {
  assert.deepEqual(idempotencyOf("some_tool_added_next_month"), { kind: "unsafe" });
  assert.deepEqual(idempotencyOf("bash"), { kind: "unsafe" });
  assert.deepEqual(idempotencyOf("read_file"), { kind: "read" });
  assert.deepEqual(idempotencyOf("write_file"), { kind: "unsafe" });
  // Every declared write names either a key or nothing, and no read is declared idempotent.
  for (const [tool, declaration] of Object.entries(TOOL_IDEMPOTENCY)) {
    if (declaration.kind === "idempotent") assert.ok(declaration.key === undefined || declaration.key !== "", `${tool} has an empty key`);
  }
});

test("a read retries, an idempotent write retries once, an unsafe write never does", () => {
  assert.deepEqual(afterTimeout({ kind: "read" }), { retry: true });
  assert.equal(afterTimeout({ kind: "read" }, {}, 2).retry, false);

  for (const tool of ["write_file", "Tasks", "browser_open", "RememberFact", "constructor", "__proto__"]) {
    assert.equal(afterTimeout(idempotencyOf(tool), { path: "a", url: "b", id: "c", text: "d" }).retry, false, tool);
  }
  const write = { kind: "idempotent", key: "operationId" } as const;
  assert.deepEqual(afterTimeout(write, { operationId: "txn" }), { retry: true });
  const second = afterTimeout(write, { operationId: "txn" }, 2);
  assert.equal(second.retry, false);
  assert.match(second.note ?? "", /already retried once/);

  // Declared idempotent, but this call left out the field that makes it so.
  const unkeyed = afterTimeout(write, {});
  assert.equal(unkeyed.retry, false);
  assert.match(unkeyed.note ?? "", /left out operationId/);

  const unsafe = afterTimeout({ kind: "unsafe" }, { command: "deploy" });
  assert.equal(unsafe.retry, false);
  assert.match(unsafe.note ?? "", /may already have taken effect/);
});

test("only HTTP reads retry once without a verified replay contract", () => {
  for (const method of ["GET", "head"]) {
    assert.equal(afterTimeout(idempotencyOfHttp(method)).retry, true);
    assert.equal(afterTimeout(idempotencyOfHttp(method), {}, 2).retry, false);
  }
  for (const method of ["PUT", "DELETE", "POST", "PATCH", "unknown"]) {
    for (const key of ["Idempotency-Key", "idempotency-key", "method"]) {
      const plan = afterTimeout(idempotencyOfHttp(method), { method, [key]: "abc" });
      assert.equal(plan.retry, false);
      assert.match(plan.note ?? "", /may already have taken effect/);
    }
  }
});
