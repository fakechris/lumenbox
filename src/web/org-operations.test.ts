import { test } from "node:test";
import assert from "node:assert/strict";
import { handovers, operations } from "./org-operations.ts";

test("a handover remains open through partial transfer, mismatched owner and missing cleanup receipt", () => {
  const event = {person:"a",requestId:"one",at:"2026-01-01",by:"op"};
  const opened = { ...event, act:"handover.open", to:"b", items:[{kind:"box",title:"one"},{kind:"box",title:"two"}] };
  const revoked = { ...event, act:"handover.revoked" };
  const first = {id:"one",owner:"b",handedFrom:{owner:"a",clear:[]}};
  function check(second: unknown, receipt = true, active = false) {
    return handovers(receipt ? [opened,revoked] : [opened], [first,second] as Parameters<typeof handovers>[1], () => active)[0]!;
  }
  const second = {...first,id:"two"};
  assert.equal(check({...second,owner:"a",retained:true}).assets[1]?.state,"retained");
  assert.equal(check({...second,handedFrom:{owner:"a",clear:"pending"}}).complete,false);
  assert.equal(check({...second,owner:"c"}).complete,false);
  assert.equal(check(second,false).complete,false);
  assert.equal(check(second,true,true).complete,false);
  assert.equal(check(second).complete,true);
});

test("operations only expose run metadata, and never offer a control outside the caller's reach", async () => {
  const host = {
    registry:{list:()=>[{id:"a"}],boxOf:()=>({id:"x"}),get:()=>({profile:{name:"private agent"}}),tryGet:()=>({})},
    scheduler:{status:async()=>[{slug:"private",boxId:"x",runnerId:"a",described:"private",running:true}]},
    routineResults:{list:()=>[{agentId:"a",slug:"private",text:"private",verdict:"pending"}]},
    bus:{flight:{all:()=>[{agentId:"a",turnId:"t",executionId:"e",conversation:"private",workId:"w"},{agentId:"a",turnId:"u",workId:"w"}]}},
    usage:{since:()=>[{turnId:"t",inputTokens:1,outputTokens:3,cacheReadTokens:4,cacheWriteTokens:2}]},
  } as unknown as Parameters<typeof operations>[0];
  const view=await operations(host,()=>false,()=>true);
  assert.doesNotMatch(JSON.stringify(view),/private|conversation|executionId|verdict/);
  assert.equal(view.agents[0]?.turns[0]?.tokens,10);
  assert.equal(view.agents[0]?.turns[0]?.overlap,true);
  const allowed=await operations(host,()=>true,()=>true);
  assert.equal(allowed.agents[0]?.name, "private agent");
  assert.deepEqual(allowed.agents[0]?.turns[0]?.stop,{agent:"a",turnId:"t",executionId:"e"});
});
