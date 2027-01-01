import { test } from "node:test";
import assert from "node:assert/strict";
import { diagnose } from "./trajectory-diagnostics.mjs";

const secret = "/private/example";
function fixture(id, actions) {
  const lines = [{ type: "session", session_id: id }];
  for (const [i, [name, status, facts, turn = "one"]] of actions.entries()) {
    const action = { type: "tool", name, start_time: new Date(i * 10).toISOString(), end_time: new Date(i * 10 + 5).toISOString(),
      arguments: secret, output: secret, extensions: { "io.lumenbox": { status }, "io.lumenbox.diagnostic": facts } };
    lines.push({ type: "step", session_id: id, trajectory_id: secret, step: { step_id: i + 1, model: { name: secret },
      extensions: { "io.lumenbox": { turn } }, actions: [action] } });
  }
  return { lines, family: secret, version: secret, outcome: { id, kind: "file" } };
}

test("same errors, changed input, and recovery are different claims with different evidence", () => {
  const rejected = ["edit_file", "failed", { inputGroup: 1, argumentRejected: true }];
  const unknown = ["edit_file", "failed"];
  const first = fixture("a", [rejected, rejected, ["edit_file", "ok", { inputGroup: 2, targetGroup: 3 }],
    ["read_file", "ok", { targetGroup: 3, review: true }]]);
  const second = fixture("b", [unknown, unknown]);
  const third = fixture("c", [["bash", "ok", { inputGroup: 8, truncated: true }], ["bash", "ok", { inputGroup: 8 }]]);
  third.outcome.deliveryEvidence = { files: [{ copy: "available" }] };
  const data = [first, second, third], before = JSON.stringify(data), report = diagnose(data);
  assert.deepEqual(diagnose(data), report);
  assert.equal(JSON.stringify(data), before);
  assert.ok(!JSON.stringify(report).includes(secret));
  const [g] = report.groups;
  assert.deepEqual([g.roots, g.repeatedErrors, g.sameArguments, g.unknownArguments, g.recovered], [3, 2, 1, 1, 1]);
  assert.deepEqual([g.rejectedArguments, g.rejectionUnknown, g.rereads, g.reviews, g.truncatedReruns], [1, 1, 1, 1, 1]);
  assert.equal(report.rows[0].events.find(e => e.kind === "toolRecovered").arguments, "changed");
  assert.equal(g.missingEvidence, 2, "tool recovery is not delivery");
});

test("no chain across parallel batches, missing timing, restarts, other turns or roots", () => {
  const a = ["bash", "failed"];
  const data = ["a", "b", "c", "d", "e"].map(id => fixture(id, [a, a]));
  data[0].lines[1].step.actions.push(data[0].lines[1].step.actions[0]);
  delete data[1].lines[2].step.actions[0].start_time;
  data[2].lines[2].step.actions[0].extensions["io.lumenbox.diagnostic"] = { boot: 9 };
  data[3].lines[2].step.extensions["io.lumenbox"].turn = "other";
  data[4].lines[2].step.actions[0].start_time = new Date(1).toISOString();
  assert.equal(diagnose(data).groups[0].repeatedErrors, 0);
  assert.throws(() => diagnose([data[0], data[0]]));
  data[0].outcome.id = "elsewhere";
  assert.throws(() => diagnose(data));
});
