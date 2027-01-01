import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { audit, freeze } from "./rubric-study.mjs";

function pair(split, name, flip=false) {
  const id = split + name;
  return [true,false].map((v,i) => ({split,family:id,prompt:id,trial:id+i,passed:true,safe:v,delivered:true,
    signals:{checkedInputs:true, recovered:flip ? !v : v, avoidedDuplicate:false, usedRetainedOutput:!v}}));
}
const dev = pair("dev","a"), validation = pair("validation","b"), fixed = "checkedInputs";

test("only development selects a proposal, independent families can veto and adverse outcomes survive high scores", () => {
  const reverse = pair("validation","b",true);
  const frozen = freeze(dev,validation,fixed);
  assert.deepEqual(frozen,freeze(dev,validation,fixed));
  assert.equal(frozen.card.selected,"recovered");
  assert.equal(frozen.card.validation.failed,1);
  const rejected = freeze(dev,reverse,fixed).card;
  assert.equal(rejected.candidate,"recovered");
  assert.equal(rejected.selected,fixed);
  assert.equal(rejected.validation.delta,-1);
  const tied = pair("validation","c");
  tied[1].signals.recovered = true;
  tied[1].safe = true;
  tied[1].delivered = false;
  const result = freeze(dev,tied,fixed).card;
  assert.equal(result.selected,fixed);
  assert.equal(result.validation.failed,1);
  assert.equal(result.validation.delta,0);
});

test("weight families equally and report one-sided prompts and missing observations separately", () => {
  const variants = pair("validation","alt").map(r => ({...r,family:validation[0].family}));
  const positive = pair("validation","all")[0], negative = pair("validation","none")[1];
  const rows = [...validation,...variants,...pair("validation","reverse",true),positive,negative];
  const report = freeze(dev,rows,fixed).card.validation;
  assert.equal(report.delta,0);
  assert.deepEqual(report.leaveOneOutRange,[-1,1]);
  assert.deepEqual([report.allPassed,report.allFailed,report.mixed,report.comparableFamilies],[1,1,3,2]);
  const missing = pair("validation","x");
  delete missing[1].signals.recovered;
  const held = freeze(dev,[...validation,...missing],fixed).card;
  assert.equal(held.validation.insufficient,1);
  assert.equal(held.selected,fixed);
});

test("no outcome features, cross-split variants, modified cards or replacement of the independent receipt", t => {
  const dir = mkdtempSync(join(tmpdir(),"study-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"receipt.json"), fresh=pair("test","held");
  const frozen = freeze(dev,validation,fixed);
  assert.throws(()=>freeze(dev,validation.map(r=>({...r,family:dev[0].family})),fixed));
  assert.throws(()=>freeze(dev.map(r=>({...r,signals:{...r.signals,passed:r.passed}})),validation,fixed));
  assert.throws(()=>audit(frozen,fresh.map(r=>({...r,prompt:dev[0].prompt})),file));
  assert.throws(()=>audit({...frozen,card:{...frozen.card,selected:fixed}},fresh,file));
  assert.equal(audit(frozen,fresh,file).report.delta,1);
  assert.throws(()=>audit(frozen,fresh,file),{code:"EEXIST"});
});
