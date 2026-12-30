import assert from "node:assert/strict";
import { test } from "node:test";
import { PersonalLabs } from "./personal-labs.ts";
import { runEpisode } from "./scenario.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
useTempDirCleanup();

for (const mode of ["on", "off", "revoked", "denied", "success", "batch", "partial"]) {
  test("direct worker advice after consecutive failed reads: " + mode, async () => {
    const labs = new PersonalLabs(tempDir("advice-"));
    if (mode !== "off") labs.set("one", true, "advice");
    let worker = 0, parent = 0, allowed = true;
    const seen: number[] = [];
    const ep = await runEpisode({
      team:[{name:"Ada"}], says:["Check the file"], principalId:"one", personalHistory:{labs,mayRecall:()=>allowed},
      files:{"/home/box/work/found.md":"here"},
      script:({system,messages}) => {
        const hinted = JSON.stringify(messages).includes("Optional worker check");
        if (!/You are a fork/.test(system)) {
          assert.equal(hinted, false);
          return ++parent === 1 ? {call:"Fork",input:{briefs:["Read the file"]}} : {say:"received"};
        }
        worker++;
        if (hinted) seen.push(worker);
        if (worker === 2 && mode === "revoked") labs.set("one",false,"advice");
        if (worker === 2 && mode === "denied") allowed = false;
        if (worker > 3) return {say:"blocked"};
        if (mode === "batch" || mode === "partial") return { calls: [0,1].map(index => ({
          call:"read_file",input:{path: "/home/box/work/" + (mode === "partial" && index === 1 ? "found" : "absent"+worker+index) + ".md"},
        })) };
        const name = worker === 2 && mode === "success" ? "found" : "missing" + worker;
        return {call:"read_file",input:{path:"/home/box/work/"+name+".md"}};
      },
    });
    try {
      assert.equal(worker,4);
      assert.deepEqual(seen, mode === "on" || mode === "batch" ? [3] : []);
    } finally { ep.cleanup(); }
  });
}

import { adviceFor, workerCheck } from "./advice-lab.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";

test("expired, interrupted or unfunded observations never alter requests", async () => {
  for (const mode of ["timeout","stop","spent","revoke","late","good"]) {
    let live = true, calls = 0;
    const check = workerCheck(() => live, () => mode !== "spent", async facts => {
      calls++;
      assert.deepEqual(facts,{tool:"write_file",failures:2});
      if (mode === "timeout" || mode === "stop") return new Promise<undefined>(() => {});
      return "inspect";
    }, mode === "timeout" ? 5 : 100);
    check.result("write_file",true);
    const pending = check.result("write_file",true);
    if (mode === "stop") check.stop();
    await pending;
    if (mode === "revoke") live = false;
    if (mode === "late") check.result("read_file",false);
    const messages = [{role:"user" as const,content:[{type:"text" as const,text:"original"}]}];
    assert.equal(check.request(messages,false) !== messages, mode === "good");
    assert.equal(messages[0]!.content.length,1);
    assert.equal(check.request(messages,false),messages);
    assert.equal(calls,Number(mode !== "spent"));
  }
});

test("grants bind one direct call and one installation, siblings share one suggestion", async () => {
  const labs = new PersonalLabs(tempDir("worker-"));
  labs.set("one",true,"advice");
  const first = {fromId:"user",admissionKind:"person",personId:"one",work:{owner:"lead",labs:labs.choices("one")}} as InboundMessage;
  const advice = adviceFor(labs,()=>true,first);
  const by = {turnId:"root",step:"fork"};
  advice.register("lead",by.turnId,by.step);
  assert.equal(advice.child("other",by,()=>true),undefined);
  assert.equal(advice.child("lead",{...by,turnId:"other"},()=>true),undefined);
  assert.equal(advice.child("lead",{...by,step:"other"},()=>true),undefined);
  assert.equal(adviceFor(new PersonalLabs(tempDir("other-")),()=>true).child("lead",by,()=>true),undefined);
  const a = advice.child("lead",by,()=>true)!, b = advice.child("lead",by,()=>true)!;
  for (const child of [a,b]) child.result("read_file",true);
  const issued = a.result("read_file",true);
  assert.ok(issued);
  assert.equal(b.result("read_file",true),undefined);
  await issued;
});

test("a redirect in the parent cancels a running worker's old grant", async () => {
  const labs = new PersonalLabs(tempDir("worker-parent-"));
  labs.set("one",true,"advice");
  const first = {fromId:"user",admissionKind:"person",personId:"one",work:{owner:"lead",labs:labs.choices("one")}} as InboundMessage;
  const parent = adviceFor(labs,()=>true,first), child = adviceFor(labs,()=>true);
  parent.register("lead","root","call");
  const check = child.child("lead",{turnId:"root",step:"call"},()=>true)!;
  check.result("read_file",true);
  parent.stop();
  assert.equal(check.result("read_file",true),undefined);
  parent.register("lead","root","another");
  assert.equal(child.child("lead",{turnId:"root",step:"another"},()=>true),undefined);
});
