// Offline bounded-output experiment. Run with --experimental-transform-types.
// Pass --box to also exercise runShell in a disposable local Linux image.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BoundedOutput, MAX_OUTPUT_BYTES, reapSpool } from "../src/boxd/shell-service.ts";
import { formatExec } from "../src/host/exec-format.ts";
import { estimateMessageTokens, extractAnchors } from "../src/host/compaction.ts";
import { keepToolResult, findKeptResult } from "../src/host/results.ts";

const marks = ["HEAD-73","MIDDLE-25","FAIL-91"];
const seen = s => marks.map(mark=>s.includes(mark));
const elapsed = start => Math.round((performance.now()-start)*100)/100;

// ASCII replay only. Both arms retain the same number of payload bytes.
// Keep the daemon's actual notice and retrieval pointer unchanged.
function observe(stdout, bytes, home, arm) {
  const start = performance.now();
  // Replay the legacy prefix-only daemon for the control. The other arm is live code.
  if (arm==="baseline" && bytes.length>MAX_OUTPUT_BYTES) {
    stdout=bytes.slice(0,MAX_OUTPUT_BYTES)+"\n\n[stdout truncated: "+(bytes.length-MAX_OUTPUT_BYTES)+" more bytes]"+stdout.slice(stdout.lastIndexOf("\n\n[full output kept:"));
  }
  const text = formatExec({stdout,stderr:"",exit_code:1,timed_out:false});
  const entry={kind:"blocks",blocks:[{type:"tool_result",tool_use_id:arm,content:text}]};
  const anchors=extractAnchors([entry]);
  keepToolResult({text,turnId:"turn",toolUseId:arm,tool:"bash",agent:{id:"a",name:"A"},conversation:"main",at:new Date(0)},home);

  assert.equal(findKeptResult(arm,{agentId:"b",conversation:"main"},home),undefined);
  assert.equal(findKeptResult(arm,{agentId:"a",conversation:"other"},home),undefined);
  const found=findKeptResult(arm,{agentId:"a",conversation:"main"},home);
  assert.ok(found);
  const tokens=estimateMessageTokens([{role:"user",content:text}]);
  return {arm,box:seen(stdout),host:seen(text),summaryLookup:anchors.some(a=>a.includes("Result call")),
    storedToolView:seen(found.text),estimatedTokens:tokens,processingMs:elapsed(start),repeats:0,
    diagnosticReads:seen(text)[2]?0:1};
}

export function study() {
  const home=mkdtempSync(join(tmpdir(),"output-study-"));
  try {
    const rows=[];
    for (const n of [3000,MAX_OUTPUT_BYTES+1024]) {
      const bytes=marks[0]+"x".repeat(n/2)+marks[1]+"\r9%\r100%\n"+"z".repeat(n/2)+marks[2];
      const dir=join(home,"spool"), name="probe.out.log", path=join(dir,name);
      const capture=new BoundedOutput(dir,name);
      const data=Buffer.from(bytes);
      for(let i=0;i<data.length;i+=8191) capture.push(data.subarray(i,i+8191));
      capture.close();
      const stdout=capture.toString("stdout");
      const arms=["baseline","ends"].map(arm=>observe(stdout,bytes,home,arm));
      const kept=existsSync(path);
      if (kept) assert.deepEqual(readFileSync(path),data);
      const recover = arm => Boolean(arm.host[2] || (arm.summaryLookup && existsSync(path) && readFileSync(path,"utf8").includes(marks[2])));
      for (const arm of arms) arm.located=recover(arm);
      reapSpool(dir,1000,Infinity,Date.now()+10000);
      assert.equal(existsSync(path),false);
      for (const arm of arms) arm.locatedAfterExpiry=recover(arm);
      rows.push({bytes:data.length,fullCopy:kept,expired:true,arms});
    }
    return rows;
  } finally {rmSync(home,{recursive:true,force:true});}
}

export async function boxStudy() {
  const {build}=await import("esbuild");
  const code = `
    import {JobService} from "./src/boxd/job-service.ts";
    import {runShell,reapSpool,spoolDir} from "./src/boxd/shell-service.ts";
    import {execFileSync} from "node:child_process";
    import {createHash} from "node:crypto";
    import {existsSync} from "node:fs";
    const raw="HEAD-73"+"x".repeat(1500000)+"MIDDLE-25"+"z".repeat(1500000)+"FAIL-91";
    const command="node -e 'process.stdout.write(\\"HEAD-73\\"+\\"x\\".repeat(1500000)+\\"MIDDLE-25\\"+\\"z\\".repeat(1500000)+\\"FAIL-91\\")'";
    const result=await runShell({command,cwd:"/tmp",timeout_ms:10000});
    const path=result.stdout.match(/full output kept: (\\S+)/)?.[1];
    const read="const b=require('node:fs').readFileSync(process.argv[1]);process.stdout.write(require('node:crypto').createHash('sha256').update(b).digest('hex'))";
    const complete=path && execFileSync(process.execPath,["-e",read,path],{encoding:"utf8"})===createHash("sha256").update(raw).digest("hex");
    const jobs=new JobService("/tmp/explicit-jobs");
    const {job_id}=jobs.start({command:"echo study-ready; sleep 20",nice:0,scrubbedEnv:process.env});
    const ready=await jobs.wait({job_id,until:"study-ready",timeout_ms:3000});
    const timeout=await runShell({command:"sleep 3",timeout_ms:100});
    const survived=ready?.reason==="matched" && jobs.get(job_id)?.running;
    jobs.kill(job_id);
    const stopped=(await jobs.wait({job_id,timeout_ms:5000}))?.running===false;
    reapSpool(spoolDir(),1000,Infinity,Date.now()+10000);
    console.log(JSON.stringify({complete,survived,stopped,expired:!!path&&!existsSync(path),timeout:timeout.timed_out,head:result.stdout.includes("HEAD-73"),tail:result.stdout.includes("FAIL-91")}));
  `;
  const bundle=await build({stdin:{contents:code,resolveDir:process.cwd()},platform:"node",format:"esm",bundle:true,write:false});
  const result=execFileSync("docker",["run","--rm","--pull","never","--network","none","--user","box","-e","AGENTBOX_WORK_DIR=/tmp",
    "--entrypoint","node","-i","agentbox/box:latest","--input-type=module"],{input:bundle.outputFiles[0].contents,encoding:"utf8",timeout:30000});
  const facts=JSON.parse(result);
  assert.ok(facts.complete && facts.expired && facts.timeout && facts.head && facts.tail && facts.survived && facts.stopped);
  return facts;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify({rows:study(),box:process.argv.includes("--box")?await boxStudy():null},null,2));
}
