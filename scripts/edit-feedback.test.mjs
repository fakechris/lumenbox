import {test} from "node:test";
import assert from "node:assert/strict";
import {experiment} from "./edit-feedback.mjs";

test("feedback only saves observations for this reader when a safe receipt survives", async () => {
  const {arms} = await experiment();
  const [base,diff,hint] = arms;
  const sample = (arm, family) => arm.rows.find(row=>row.family===family);
  for (const arm of arms) {
    assert.ok(arm.rows.every(row=>row.passed));
    for (const family of ["revoked","identical","ambiguous","sensitive"]) assert.equal(sample(arm,family).offered,false);
    assert.equal(sample(arm,"revoked").writes,0);
    assert.equal(sample(arm,"interrupted").reads,1);
  }
  assert.ok(sample(diff,"multiline").reads < sample(base,"multiline").reads);
  assert.equal(sample(hint,"multiline").reads,sample(base,"multiline").reads);
  assert.ok(hint.recoveryCalls < base.recoveryCalls);
  assert.equal(diff.recoveryCalls,base.recoveryCalls);
});
