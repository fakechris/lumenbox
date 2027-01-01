import {test} from "node:test";
import assert from "node:assert/strict";
import {experiment} from "./edit-feedback.mjs";

test("feedback only saves observations for this reader when a safe receipt survives", async () => {
  const {arms} = await experiment();
  const [base,diff,hint,combined] = arms;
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
  assert.ok(combined.reads < diff.reads);
  assert.equal(combined.recoveryCalls,hint.recoveryCalls);
  assert.equal(diff.recoveryCalls,base.recoveryCalls);
});

test("receipts use the final text, suppress unsafe previews and never pick a near match", async () => {
  const {literalEdit,editReceipt} = await import("../src/host/literal-edit.ts");
  const text = "甲\r\n  乙\r\n";
  assert.match(editReceipt("f",text,"甲\r\n  丙\r\n"), /-2   乙\n\+2   丙/);
  assert.match(literalEdit("f",text,"乙 ","丙").error,/\?2   乙$/);
  assert.doesNotMatch(literalEdit("f",text+" 乙","乙 ","丙").error,/\?2/);
  for (const vault of [{heldValues:()=>new Map([["test","甲\r\n  乙"]])}, {heldValues(){throw Error("unavailable");}}]) {
    assert.doesNotMatch(editReceipt("f",text,"edited",vault),/乙|edited/);
    assert.doesNotMatch(literalEdit("f",text,"乙 ","丙",vault).error,/乙/);
  }
  assert.doesNotMatch(editReceipt("f","x".repeat(500),"changed"),/changed/);
});
