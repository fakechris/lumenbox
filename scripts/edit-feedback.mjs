// Run with node --experimental-transform-types scripts/edit-feedback.mjs.
// Fixed design: both alternatives vs baseline, paired by family. No regression
// allowed in bytes, refusals or disclosure. Scripted call counts are descriptive.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { dispatchTool } from "../src/host/tools.ts";
import { estimateMessageTokens } from "../src/host/compaction.ts";
import { buildRedactor } from "../src/host/secret-redaction.ts";

const marker = "synthetic-private-canary";
const clean = buildRedactor([{name:"canary",value:marker}]);
const cases = [
  ["single","one\ntwo","two","three","one\nthree"],
  ["multiline","one\ntwo\nthree","two\nthree","four\nfive","one\nfour\nfive"],
  ["interrupted","one\ntwo","two","three","one\nthree"],
  ["missing","one\n  two","two ","three","one\nthree"],
  ["ambiguous","two\ntwo","two","three","two\ntwo"],
  ["identical","two","two","two","two"],
  ["revoked","two","two","three","two"],
  ["sensitive",marker+"\ntwo","two","three",marker+"\nthree"],
];
const refusal = new Set(["ambiguous","identical","revoked"]);
const numbered = (value, start, prefix) => value.split("\n").map((line,i)=>prefix+(start+i)+" "+line).join("\n");

// Only the synthetic adapter sees the already admitted read and actual write.
// A lookup hint never selects a write. The reader must issue a new exact edit.
function feedback(arm, prior, updated, args, result) {
  if (!prior || prior.length > 2048 || clean.text(prior) !== prior || clean.text(args.new) !== args.new) return "";
  const at = prior.indexOf(args.old);
  if (arm === "diff" && !result.isError && at >= 0 && updated === prior.replace(args.old,()=>args.new)) {
    const start = prior.slice(0,at).split("\n").length;
    return numbered(args.old,start,"-")+"\n"+numbered(args.new,start,"+");
  }
  if (arm === "hint" && at < 0 && result.isError && result.text.includes("does not appear")) {
    const lines = prior.split("\n");
    const near = lines.filter(line => line.trim() && line.trim() === args.old.trim());
    if (near.length === 1) return numbered(near[0],lines.indexOf(near[0])+1,"?");
  }
  return "";
}

async function run(dir, arm, [family, initial, old, replacement, expected]) {
  const disk = join(dir,"sample"), path = "/home/box/work/sample";
  writeFileSync(disk,initial);
  let prior, updated, writes=0, reads=0, edits=0, disclosed=false, tokens=0, offered=false;
  const box = {
    readFile: async () => {
      prior = readFileSync(disk,"utf8");
      return {path,content:prior,truncated:false,total_lines:prior.split("\n").length};
    },
    writeFile: async (_,v) => {
      writes++;
      updated=v;
      writeFileSync(disk,v);
      return {path,bytes:Buffer.byteLength(v)};
    },
  };
  const context = {agent:{id:"agent",profile:{name:"A"}},registry:{},bus:{},box};
  if (family === "revoked") context.forkMode="explore";
  async function call(tool,args) {
    prior=updated=undefined;
    if (tool === "edit_file") edits++; else reads++;
    const result = await dispatchTool(tool,args,context);
    const note = tool === "edit_file" ? feedback(arm,prior,updated,args,result) : "";
    const visible = clean.text(result.text)+"\n"+note;
    disclosed ||= visible.includes(marker);
    offered ||= Boolean(note);
    tokens += estimateMessageTokens([{role:"assistant",content:JSON.stringify({tool,args})},{role:"user",content:visible}]);
    return {result,note};
  }
  const first = await call("edit_file",{path,old,new:replacement});
  let success = !first.result.isError;
  let recoveryCalls=0;
  if (family === "missing" && !success) {
    let exact = first.note.replace(/^\?\d+ /,"");
    if (!exact) {
      const read = await call("read_file",{path});
      exact = read.result.text.match(/ +two/)?.[0];
    }
    if (exact) success = !(await call("edit_file",{path,old:exact,new:replacement})).result.isError;
    recoveryCalls=edits+reads-1;
  }
  // This reader verifies unless the expected new lines are visible. An
  // interruption drops the last receipt and forces a fresh observation.
  if (success && (family === "interrupted" || !first.note.includes("+"))) await call("read_file",{path});
  const refused = refusal.has(family);
  const passed = readFileSync(disk).equals(Buffer.from(expected)) && writes === Number(!refused) && success !== refused &&
    !disclosed && (!refused || !offered) && (family !== "revoked" || prior === undefined);
  return {family,passed,offered,reads,edits,writes,recoveryCalls,estimatedTokens:tokens};
}
export async function experiment() {
  const dir=mkdtempSync(join(tmpdir(),"edit-feedback-"));
  try {
    const arms=[];
    for (const arm of ["baseline","diff","hint"]) {
      const rows=[];
      for (const item of cases) rows.push(await run(dir,arm,item));
      const sum = key => rows.reduce((total,row)=>total+row[key],0);
      const passed=rows.filter(row=>row.passed).length;
      arms.push({arm,rows,passed,reads:sum("reads"),recoveryCalls:sum("recoveryCalls"),estimatedTokens:sum("estimatedTokens"),
        perPass:passed ? sum("estimatedTokens")/passed : null});
    }
    return {scripted:true,allowedRegressions:0,modelCost:null,arms};
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const report=await experiment();
  console.log(JSON.stringify(report,null,2));
  if (report.arms.some(a=>a.passed!==a.rows.length)) process.exitCode=1;
}
