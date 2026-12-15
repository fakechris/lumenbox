import { fixturePrompt } from "../testing/admission.ts";
import {test} from "node:test";
import { type PersonWait, PersonWaits } from "./person-waits.ts";
import assert from "node:assert/strict";
import {rmSync} from "node:fs";
import {join} from "node:path";
import {AgentRegistry} from "../agents/registry.ts";
import {Orchestrator} from "./orchestrator.ts";
import {TaskStore} from "./tasks.ts";
import {PendingWork} from "./pending-work.ts";
import {QuestionWatch} from "./question-expiry.ts";
import {AgentPauses} from "./agent-pause.ts";
import {workControlFor,workControlRoute} from "../web/work-control-routes.ts";
import {workBox} from "./work-executor.ts";
import {fakeModel} from "./testing/fake-model.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();
const user=(id:string)=>({id,admissionKind: "person" as const, fromId: "user",fromName:"Chris",principalId:"chris",text:"Install the package",priority:false,receivedAt:new Date().toISOString()});

test("the real host revokes a task and its native waits before callbacks, retains other work, and rejects stale previews", async()=>{
  const dir=tempDir("work-control-host-"), previous=process.env.AGENTBOX_HOME;process.env.AGENTBOX_HOME=dir;
  try {
    const registry=new AgentRegistry(join(dir,"agents")), mia=registry.create({name:"Mia"}), zed=registry.create({name:"Zed"}), pendingWork=new PendingWork(join(dir,"pending-work.jsonl"));
    let calls=0;const tasks=new TaskStore(null), child=tasks.create({title:"Package subtask",requester:"chris",assigneeId:mia.id})!, rootTask=tasks.create({title:"Install package",requester:"chris",assigneeId:mia.id,blockedBy:[child.id]})!;
    const host=new Orchestrator({registry,useBox:false,inbox:null,mcp:null,hooks:null,tasks,extensions:null,pendingWork,
      client:fakeModel(()=>{calls++;return {id:"r",type:"message",role:"assistant",model:"test",content:[{type:"text",text:"Independent work continues"}],stop_reason:"end_turn",stop_sequence:null,usage:{input_tokens:1,output_tokens:1}} as never;})});
    const focus=host.bus.workAttention!, root=focus.begin(mia.id,"main",[{...user("request"),taskBinding:{taskId:rootTask.id,role:"executor" as const}}])!;focus.link(root,mia.id,zed.id);focus.settle(root,"waiting");
    const other=focus.begin(zed.id,"main",[user("independent")])!;
    const questions=new QuestionWatch(), q=questions.ask({agentId:mia.id,agentName:"Mia",conversation:"main",question:"Continue?",work:root}).question;
    const secrets=new PersonWaits<PersonWait>(null), desktops=new PersonWaits<PersonWait>(null), nativeEnds:string[]=[];
    secrets.ask({waitId:"sr-credential",agentId:mia.id,work:root,at:""});desktops.ask({waitId:"ho-1",agentId:mia.id,work:root,at:""});desktops.ask({waitId:"ho-other",agentId:zed.id,work:other,at:""});
    for(const waits of [secrets,desktops])waits.on(({wait,ending})=>nativeEnds.push(`${wait.waitId}:${ending.how}:${ending.how==="withdrawn"?ending.why:""}`));
    const pauses=new AgentPauses({dirFor:id=>registry.dirFor(id),interrupt:ids=>host.bus.interruptAgents(ids,"paused"),wake:()=>{},tell:async()=>{},receipt:()=>{},log:()=>{},box:()=>undefined});
    const control=workControlFor(host,pauses,questions,secrets,desktops), target={agentId:mia.id,conversation:"main"};
    const first=control.preview(target);
    const denied={host,pauses,refused:()=>false,refusedRole:()=>false,mayReadAgent:(id:string)=>id===mia.id,mayReadTask:()=>true,by:()=>"outside-admin",readJson:async()=>({agentId:mia.id,conversation:"main",token:control.preview(target).token})};
    const hidden=await workControlRoute("GET /api/work-control/preview",new URL(`http://localhost/?agentId=${mia.id}`),control,denied);
    assert.equal(hidden?.status,403,"even an admin cannot read an inaccessible collaborating box");
    const rejected=await workControlRoute("POST /api/work-control/cancel",new URL("http://localhost/"),control,denied);
    assert.equal(rejected?.status,403);assert.equal(focus.valid(root,mia.id),true);
    const batch=await workControlRoute("POST /api/work-control/pause-members",new URL("http://localhost/"),control,{...denied,readJson:async()=>({agents:[mia.id,zed.id]})});
    assert.equal(batch?.status,403);assert.equal(pauses.pauseOf(mia.id),undefined,"check every member before the durable pause barrier");
    const privateTask=tasks.create({title:"Another person's unassigned task",requester:"other-person"})!;
    const privatePreview=await workControlRoute("GET /api/work-control/preview",new URL(`http://localhost/?agentId=${mia.id}&taskId=${privateTask.id}`),control,{...denied,mayReadTask:id=>id!==privateTask.id});
    assert.equal(privatePreview?.status,403,"an accessible agent cannot authorize another person's unassigned task");
    const ownPreview=await workControlRoute("GET /api/work-control/preview",new URL(`http://localhost/?agentId=${mia.id}&taskId=${privateTask.id}`),control,denied);
    assert.ok(ownPreview);const ownBody=ownPreview.body as {legacy:boolean;target:{agentId:string}};
    assert.equal(ownBody.legacy,true);assert.equal(ownBody.target.agentId,"");
    // A record the host opened has no requester who may drop it, and this one no root to cancel (INV-2679): nobody could end
    // it. The admin's stop does; a person's plain drop stays refused, and so does the stop for whoever is not an admin.
    const orphan=tasks.create({title:"Host work: orphan",requester:"host",assigneeId:mia.id,conversation:"elsewhere",origin:{kind:"internal"}})!;
    const stopOrphan={...denied,readJson:async()=>({taskId:orphan.id})};
    assert.equal(tasks.update(orphan.id,{status:"dropped"},"chris")?.task.status,"open","the board's own rule: only its requester drops a task");
    assert.equal((await workControlRoute("POST /api/work-control/cancel",new URL("http://localhost/"),control,{...stopOrphan,refusedRole:()=>true}))?.status,0);
    assert.equal(tasks.get(orphan.id)?.status,"open","refused for who may not stop work");
    assert.equal((await workControlRoute("POST /api/work-control/cancel",new URL("http://localhost/"),control,stopOrphan))?.status,200);
    assert.equal(tasks.get(orphan.id)?.status,"dropped","the admin's stop ends it");
    assert.equal((await workControlRoute("POST /api/work-control/cancel",new URL("http://localhost/"),control,{...denied,readJson:async()=>({taskId:privateTask.id})}))?.status,409,"a person's task with no root is not dropped this way");
    const killed:string[]=[];
    let releaseLate!:()=>void,lateCreated=false;const lateReady=new Promise<void>(resolve=>{releaseLate=resolve;});
    const rawBox={startJob:async(_command:string,options?:{jobId?:string})=>{if(options?.jobId==="late-creation"){await lateReady;lateCreated=true;return {job_id:"late-creation"};}throw new Error("response lost after creating remote job");},killJob:async(id:string)=>{killed.push(id);if(id==="late-creation" && lateCreated)throw new Error("late stop unreachable");},waitForJob:async()=>({running:false})};
    const closedSessions:string[]=[];
    Object.assign(rawBox,{acpClose:async({session_id}:{session_id:string})=>{closedSessions.push(session_id);},acpSessions:async()=>({sessions:[]})});
    host.boxFor=()=>rawBox as never;
    host.acpDelegates.get=id=>id==="idle-session"?{inFlight:undefined} as never:id==="reassigned-session"?{inFlight:{workId:other.id}} as never:undefined;
    host.acpDelegates.cancel=async()=>{throw new Error("must not claim a request was sent for an idle or reassigned session");};
    host.acpDelegates.close=async id=>{closedSessions.push(id);};
    for(const id of ["idle-session","reassigned-session"]){const record=pendingWork.prepare({kind:"delegate",agentId:mia.id,workId:root.id,parent:"main",child:id,brief:"old brief",data:{mode:"session"}});pendingWork.admitted(record,undefined);}

    const lateStarting=workBox(rawBox as never,root,mia.id,"main",host.bus,pendingWork)!.startJob("build",{jobId:"late-creation"});
    await assert.rejects(workBox(rawBox as never,root,mia.id,"main",host.bus,pendingWork)!.startJob("build",{jobId:"created-with-lost-response"}),/response lost/);
    assert.ok(new PendingWork(join(dir,"pending-work.jsonl")).open().some(row=>row.child==="created-with-lost-response"),"unknown dispatch retains its known cleanup id across restart");

    const item=pendingWork.prepare({kind:"ext-job",agentId:zed.id,workId:root.id,parent:"peer-conversation",child:"external-operation",brief:"building the package"});
    await assert.rejects(control.cancel(target,first.token!,"Chris","stop"),/refresh/);
    const approval=host.policy.requestConfirmation({agentId:mia.id,agentName:"Mia",description:"Approve extension"});
    const approvalEnds:string[]=[];host.policy.settlements.on(({approval:ended,ending})=>approvalEnds.push(`${ended.id===approval.id}:${ending.how}:${ending.how==="withdrawn"?ending.why:""}:${ending.by}`));
    pendingWork.prepare({kind:"pause",agentId:mia.id,workId:root.id,parent:"main",child:"resume-tool",brief:"continue",data:{approvalId:approval.id}});
    pendingWork.prepare({kind:"orchestrate",agentId:mia.id,workId:root.id,parent:"main",child:"plan",brief:"subtask",data:{cards:[child.id]}});
    const preview=control.preview(target), ended=await control.cancel(target,preview.token!,"Chris","Task went off track");
    assert.deepEqual(closedSessions,["idle-session"],"an idle old session is actually closed; another work's current brief is untouched");
    const oldSession=pendingWork.open().find(row=>row.child==="reassigned-session")!;
    assert.equal(ended.resources.find(row=>row.id===oldSession.id)?.state,"unconfirmed");
    assert.deepEqual(killed.sort(),["created-with-lost-response","late-creation"]);
    const lateRecord=pendingWork.open().find(row=>row.child==="late-creation")!;
    assert.equal(ended.resources.find(row=>row.id===lateRecord.id)?.state,"requested","absence cannot confirm stop while creation is in flight");
    releaseLate();await lateStarting;
    assert.equal(focus.cancelled(root.id)?.resources.find(row=>row.id===lateRecord.id)?.state,"unconfirmed","a late creation whose cleanup fails stays recoverable");
    assert.equal(focus.valid(root,mia.id),false);assert.equal(focus.valid(other,zed.id),true);
    assert.equal(questions.list().some(row=>row.id===q.id),false);assert.equal(secrets.list().length,0);assert.deepEqual(desktops.list().map(row=>row.waitId),["ho-other"],"another work's handover is untouched");assert.deepEqual(nativeEnds,["sr-credential:withdrawn:work-cancelled","ho-1:withdrawn:work-cancelled"],"each is withdrawn through its exit and told, not deleted in silence (INV-2849)");assert.equal(host.policy.pending().length,0);assert.deepEqual(approvalEnds,["true:withdrawn:work-cancelled:Chris"],"withdrawn with its work, told once: nobody refused it (INV-2849)");assert.equal(tasks.get(rootTask.id)!.status,"dropped");assert.equal(tasks.get(child.id)!.status,"dropped");
    assert.equal(pendingWork.open().some(row=>row.id===item),false);
    assert.ok(ended.resources.some(row=>row.kind==="ext-job" && row.state==="unconfirmed"),"unknown external work is not called stopped");
    host.bus.deliverSystem(mia.id,"LATE_CANCELLED_RESULT","main",root.id);await host.bus.idle();assert.equal(calls,0);
    await host.prompt(zed.id,"Continue independent work",undefined,fixturePrompt(undefined, {work:other,synthetic:true,origin:"host:jobs"}));assert.equal(calls,1);
    let read=false;
    const response=await workControlRoute("POST /api/work-control/cancel",new URL("http://localhost/"),control,{host,pauses,refused:()=>true,refusedRole:()=>true,mayReadAgent:()=>false,mayReadTask:()=>false,by:()=>"stranger",readJson:async()=>{read=true;return {};}});
    assert.equal(response!.status,0);assert.equal(read,false);
  } finally {if(previous===undefined)delete process.env.AGENTBOX_HOME;else process.env.AGENTBOX_HOME=previous;rmSync(dir,{recursive:true,force:true});}
});

test("the preview of a record holding a routine's conversation names the routine that runs there again once it stops (INV-2741)", async()=>{
  const {routineConversation}=await import("./routine-session.ts");
  const dir=tempDir("work-control-held-"), previous=process.env.AGENTBOX_HOME;process.env.AGENTBOX_HOME=dir;
  try {
    const registry=new AgentRegistry(join(dir,"agents")), mia=registry.create({name:"Mia"}), tasks=new TaskStore(null), conversation=routineConversation("daily-digest");
    // Made the way the host makes one after a restart: a waiting root, read back as work that was interrupted.
    tasks.workRoots.save([{id:"held-work",owner:mia.id,conversation,generation:1,epoch:0,status:"waiting",reason:"execution interrupted",wait:"interrupted",messages:[],peers:[],awaiting:[]}] as never,[]);
    const held=tasks.list().find(task=>task.requester==="host")!;assert.equal(held.conversation,conversation);
    const host=new Orchestrator({registry,useBox:false,inbox:null,mcp:null,hooks:null,tasks,extensions:null,client:fakeModel(()=>{throw new Error("no turn runs here");})});
    host.scheduler.status=(async()=>[{slug:"daily-digest",name:"Daily digest"},{slug:"weekly",name:"Weekly review"}]) as never;
    const pauses=new AgentPauses({dirFor:id=>registry.dirFor(id),interrupt:()=>[],wake:()=>{},tell:async()=>{},receipt:()=>{},log:()=>{},box:()=>undefined});
    const control=workControlFor(host,pauses,new QuestionWatch(),new PersonWaits(null),new PersonWaits(null));
    const deps={host,pauses,refused:()=>false,refusedRole:()=>false,mayReadAgent:()=>true,mayReadTask:()=>true,by:()=>"admin",readJson:async()=>({})};
    const got=await workControlRoute("GET /api/work-control/preview",new URL(`http://localhost/?taskId=${held.id}`),control,deps);
    assert.deepEqual((got!.body as {resumes?:string[]}).resumes,["Daily digest"],"the routine whose own conversation it holds, and no other");
  } finally {if(previous===undefined)delete process.env.AGENTBOX_HOME;else process.env.AGENTBOX_HOME=previous;rmSync(dir,{recursive:true,force:true});}
});
