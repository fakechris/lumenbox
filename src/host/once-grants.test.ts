import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { APPROVAL_MAX_AGE_MS } from "./approval-wait.ts";
import { PolicyGate, type PolicyRequest } from "./policy.ts";

useTempDirCleanup();

const T0 = Date.parse("2026-12-10T09:00:00Z");
const LIMITS = { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: ["bash"], approvalRequiredCommands: [] };

function world() {
  const path = join(tempDir("agentbox-once-"), "policy.jsonl");
  let clock = T0;
  const make = () => new PolicyGate({ path, now: () => new Date(clock), limits: LIMITS, spentSince: () => 0, boxOf: () => "box-1" });
  const call = (agentId: string, command = "make deploy"): PolicyRequest => ({ kind: "tool", agentId, agentName: "Ada", tool: "bash", input: { command } });
  return { make, call, later: (ms: number) => { clock += ms; } };
}

/** Asks, and has a person allow it once; the approval's id. */
function allowedOnce(gate: PolicyGate, request: PolicyRequest): string {
  const decision = gate.check(request);
  assert.equal(decision.allow, false);
  const id = gate.pending().at(-1)!.id;
  assert.equal(gate.grant(id, "user:chris", "once"), true);
  return id;
}

test("a once-grant is used by the call it was given for, once", () => {
  const w = world(), gate = w.make();
  allowedOnce(gate, w.call("ada"));
  assert.equal(gate.check(w.call("ada")).allow, true);
  assert.equal(gate.check(w.call("ada")).allow, false, "the second run asks again");
});

test("an unused once-grant runs out with the hour its question could wait, and the same words then ask again (INV-2849)", () => {
  const w = world(), gate = w.make();
  allowedOnce(gate, w.call("ada"));
  w.later(APPROVAL_MAX_AGE_MS - 60_000);
  allowedOnce(gate, w.call("ada", "make test"));
  w.later(2 * 60_000);
  const late = gate.check(w.call("ada"));
  assert.equal(late.allow, false, "an hour on, the grant nobody used is gone");
  assert.equal(gate.pending().length, 1, "and the person is asked");
  assert.equal(gate.check(w.call("ada", "make test")).allow, true, "one allowed two minutes ago still holds");
});

test("a once-grant is its agent's: another agent given the same name in that box does not run on it", () => {
  const w = world(), gate = w.make();
  allowedOnce(gate, w.call("ada"));
  // Same box, same name, same words: the same fingerprint. Before, this ran on Ada's grant without a question.
  const other = gate.check(w.call("someone-renamed-ada"));
  assert.equal(other.allow, false);
  assert.equal(gate.check(w.call("ada")).allow, true, "and the grant is still there for the agent it was given to");
});

test("a restart keeps an unused once-grant only for what is left of its hour", () => {
  const w = world();
  allowedOnce(w.make(), w.call("ada"));
  w.later(10 * 60_000);
  assert.equal(w.make().check(w.call("ada")).allow, true, "ten minutes on, after a restart, it still holds");
  allowedOnce(w.make(), w.call("ada", "make test"));
  w.later(APPROVAL_MAX_AGE_MS);
  assert.equal(w.make().check(w.call("ada", "make test")).allow, false, "a start an hour later does not bring it back");
});

test("grants nobody will ever redeem do not pile up: a confirmation's grant is gone within the hour", () => {
  const w = world(), gate = w.make();
  const grants = (gate as unknown as { granted: { size: number } }).granted;
  for (let index = 0; index < 5; index += 1) {
    const confirmation = gate.requestConfirmation({ agentId: "ada", agentName: "Ada", description: `Outbox ob-${index}` });
    assert.equal(gate.grant(confirmation.id, "user:chris", "once"), true);
  }
  assert.equal(grants.size, 5);
  w.later(APPROVAL_MAX_AGE_MS + 1);
  allowedOnce(gate, w.call("ada"));
  assert.equal(grants.size, 1, "the five nothing redeems are dropped when the next grant is kept");
});
