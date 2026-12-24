import { serviceLaunch } from "./box-service.ts";
/** Re-check authority at the actual box call, including calls after asynchronous preparation. */
import type {BoxClient} from "../box/client.ts";
import type {AgentBus} from "../agents/bus.ts";
import type {WorkStamp,StopResource} from "../agents/work-attention.ts";
import type {PendingWork} from "./pending-work.ts";

import { currentExecution } from "./derived-execution.ts";
const rawBoxes=new WeakMap<object,object>();
/** Native supervision only: cleanup must remain possible after execution authority is revoked. */
export function cleanupBox<T extends object>(box:T):T {return (rawBoxes.get(box) ?? box) as T;}
export function workBox(box: BoxClient | undefined, work: WorkStamp | undefined, agentId: string, conversation: string, bus: AgentBus, pending?: PendingWork,
  check?: import("./derived-execution.ts").ExecutionCheck, tool?: string): BoxClient | undefined {
  if (!box || !work && !check) return box;
  const record = (id: string): string | undefined => {
    if (!work) return;
    const old=pending?.open().find(row=>row.workId===work.id && row.child===id);
    return old?.id ?? pending?.prepare({kind:"command",agentId,workId:work.id,...(work.delegation!==undefined?{delegation:work.delegation}:{}),parent:conversation,child:id,brief:"Background command owned by this work"});
  };
  const guarded=new Proxy(box,{get(target,name){
    const value=Reflect.get(target,name,target);
    if(typeof value!=="function")return value;
    return async(...args:unknown[])=>{
      if((work && !bus.workAttention?.valid(work,agentId)) || !currentExecution(check, tool))throw new Error("Work cancelled or superseded before execution");
      // A verified Box service belongs to the agent, not the opening request.
      if(name==="startJob" && serviceLaunch(args[1] as object)) return value.apply(target,args);
      let recorded: string|undefined;
      if(name==="startJob") {const id=(args[1] as {jobId?:string}|undefined)?.jobId;if(id)recorded=record(id);}
      let result: unknown;
      try {result=await value.apply(target,args);}
      catch(error){/* A transport rejection does not prove the known job was never created. Keep its durable cleanup identity. */throw error;}
      if(name!=="startJob" && name!=="exec")return result;
      const shape=result as {job_id?:unknown;still_running?:{job_id?:unknown}} | undefined;
      const jobId=name==="startJob"?shape?.job_id:shape?.still_running?.job_id;
      if(!work || typeof jobId!=="string")return result;
      recorded=record(jobId);if(recorded)pending?.admitted(recorded,undefined);
      const cancelled=bus.workAttention?.cancelled(work.id);
      if(cancelled){
        const resource:StopResource={kind:recorded?"command":"job",id:recorded??jobId,agentId,state:"unconfirmed",detail:"Command returned after cancellation; stop not yet confirmed"};
        bus.workAttention!.cleanup(work.id,[resource]);
        try {
          await target.killJob(jobId);
          const status=await target.waitForJob({job_id:jobId,timeout_ms:100});
          bus.workAttention!.cleanup(work.id,[{...resource,state:status.running?"requested":"confirmed"}]);
          if(!status.running && recorded)pending?.dropped(recorded,"cancelled");
        } catch { /* durable unconfirmed cleanup remains visible and recoverable */ }
      }
      return result;
    };
  }});
  rawBoxes.set(guarded,box);return guarded;
}
