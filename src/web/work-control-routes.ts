/**
 * Stopping a piece of work, and explicit legacy member containment (admins only).
 *
 * Who may stop work (INV-2741, docs/121 §6) is who the board lets drop it — its requester or its reviewer, driving in a
 * box they reach — or an admin. Each of them is shown the same preview and stops through the same cancellation, so a
 * running turn is interrupted whoever presses. The host's own record is an admin's to stop (INV-2679).
 */
import { WorkControl, type WorkTarget } from "../host/work-control.ts";
import type { Orchestrator } from "../host/orchestrator.ts";
import type { AgentPauses } from "../host/agent-pause.ts";
import type { QuestionWatch } from "../host/question-expiry.ts";
import type { PersonWait, PersonWaits } from "../host/person-waits.ts";
import { holdsConversation } from "../host/task-attention.ts";
import { routineConversation } from "../host/routine-session.ts";
import { apiError } from "./api-error.ts";
import { resumeRequester } from "./goal-resume.ts";

/** The waits a cancelled work takes with it (host/person-waits.ts): each is withdrawn through its one exit, so whatever shows it is told (INV-2849). */
type NativeWaits = Pick<PersonWaits<PersonWait>, "list" | "withdraw">;
export function workControlFor(host: Orchestrator, pauses: AgentPauses, questions: QuestionWatch, secrets: NativeWaits, desktops: NativeWaits, runner?: import("../host/host-runner.ts").HostRunner): WorkControl {
  const of = (waits: NativeWaits, kind: "secret" | "desktop", workId: string) => waits.list().filter(row => row.work?.id === workId).map(row => ({ kind, id: row.waitId, agentId: row.agentId }));
  return new WorkControl({host,pauses,questions,runner,native:{
    list: workId => [...of(secrets, "secret", workId), ...of(desktops, "desktop", workId)],
    cancel: workId => { for (const waits of [secrets, desktops]) waits.withdraw(row => row.work?.id === workId, "work-cancelled", "work-control"); },
  }});
}
export async function pauseManagedMembers(host: Orchestrator, pauses: AgentPauses, agents: string[], by: string, reason: string) {
      const nativeStops:Promise<{kind:string;id:string;state:string}>[]=[];
      const result=await pauses.pauseMany(agents,by,reason,ids=>{
        for(const route of host.modelRelay.active())if(ids.includes(route.agentId))host.modelRelay.revoke(route.key,"member paused");
        for(const route of host.mcpFace.active())if(ids.includes(route.agentId))host.mcpFace.revoke(route.key,"member paused");
        for(const session of host.acpDelegates.list())if(ids.includes(session.agentId))nativeStops.push(new Promise(resolve=>{
          const timer=setTimeout(()=>resolve({kind:"delegate",id:session.jobId,state:"unconfirmed"}),3000);
          host.acpDelegates.close(session.jobId,"member paused").then(()=>{clearTimeout(timer);resolve({kind:"delegate",id:session.jobId,state:"confirmed"});},()=>{clearTimeout(timer);resolve({kind:"delegate",id:session.jobId,state:"unconfirmed"});});
        }));
      });
      return {...result,nativeStops:await Promise.all(nativeStops),warning:"Old messages remain queued. Review them before resuming; unlinked external sessions require verification."};
}
export async function workControlRoute(route: string, url: URL, control: WorkControl, deps: {
  host: Orchestrator; pauses: AgentPauses; mayReadAgent:(id:string)=>boolean; mayReadTask:(id:string)=>boolean; by:()=>string; readJson:()=>Promise<unknown>;
  personOf?: () => string | undefined;
  /** Refuses (and answers) who may not drive; with an agent, also who may not enter its box. */ refused:(agentId?:string)=>boolean;
  /** Refuses (and answers) who is not an admin. */ refusedRole:(need:"admin")=>boolean;
}): Promise<{status:number;body:unknown}|undefined> {
  if (!['GET /api/work-control/preview','POST /api/work-control/cancel','POST /api/work-control/pause-members','POST /api/tasks/resume-answer'].includes(route)) return undefined;
  if (deps.refused()) return {status:0,body:null};
  try {
    if (route==='POST /api/work-control/pause-members' && deps.refusedRole("admin")) return {status:0,body:null};
    const input = route.startsWith('GET ') ? Object.fromEntries(url.searchParams) : await deps.readJson() as Record<string,unknown>;
    if (route==='POST /api/work-control/pause-members') {
      if(!Array.isArray(input.agents) || !input.agents.length || input.agents.length>100 || input.agents.some(id=>typeof id!=="string" || !deps.host.registry.has(id))) return {status:400,body:{error:"Choose the members to pause explicitly"}};
      if((input.agents as string[]).some(id=>!deps.mayReadAgent(id)))return {status:403,body:{error:"Box access required for every selected member"}};
      return {status:200,body:await pauseManagedMembers(deps.host,deps.pauses,input.agents as string[],deps.by(),String(input.reason??"User containment of an unlinked historical task").slice(0,500))};
    }
    const taskId=typeof input.taskId==='string' && input.taskId ? input.taskId : undefined;
    const task=taskId?deps.host.tasks?.get(taskId):undefined;
    if (route === "POST /api/tasks/resume-answer") {
      if (!task?.assigneeId || !deps.mayReadTask(task.id) || !deps.host.goalLoop) return { status: 404, body: apiError("task-unknown", { task: taskId ?? "" }) };
      if (deps.refused(task.assigneeId)) return { status: 0, body: null };
      const by = deps.by(), requester = resumeRequester(task, by === "the operator" ? undefined : by, deps.personOf?.());
      const problem = deps.host.goalLoop.resumeAnswerGoal(task.id, requester);
      return problem
        ? { status: problem === "not-for-you" || problem === "not-authorized" ? 403 : 409, body: apiError(`goal-resume-${problem}`) }
        : { status: 202, body: { accepted: true } };
    }
    if(taskId && !deps.mayReadTask(taskId))return {status:403,body:{error:"Task access required"}};
    if(taskId&&!task) return {status:404,body:{error:"Task not found"}};
    const theirs=task!==undefined && task.requester!=="host" && [task.requester,task.reviewerId].includes(deps.by());
    if(theirs ? deps.refused(task.assigneeId) : deps.refusedRole("admin")) return {status:0,body:null};
    const target: WorkTarget={agentId:task?(task.assigneeId??""):String(input.agentId??""),conversation:task?.conversation??String(input.conversation??"main"),...(taskId?{taskId}: {})};
    if(target.agentId && !deps.mayReadAgent(target.agentId))return {status:403,body:{error:"Box access required"}};
    const preview=control.preview(target);
    if([...preview.participants.map(row=>row.id),...preview.resources.flatMap(row=>row.agentId?[row.agentId]:[])].some(id=>!deps.mayReadAgent(id)))return {status:403,body:{error:"Box access required for every participant"}};
    if(preview.resources.some(row=>row.kind==="task" && !deps.mayReadTask(row.id)))return {status:403,body:{error:"Task access required for every linked task"}};
    if(route.startsWith('GET ')) return {status:200,body:task && holdsConversation(task) ? {...preview,resumes:await routinesIn(deps.host,task.conversation ?? "main")} : preview};
    // A record the host opened has no person who may drop it, so with no root to cancel nobody could end it (INV-2679).
    // Here the person is an admin, the only one who may stop it: the host drops it on their word, and its hold goes with it.
    if(task?.requester==="host" && !preview.token && !preview.cancelled) {
      const dropped=deps.host.tasks!.withdraw(task.id,deps.by(),String(input.reason??"Stopped by the user").slice(0,500));
      return {status:200,body:{dropped:dropped?.status==="dropped",externalEffectsNeedVerification:true}};
    }
    const cancelled=await control.cancel(target,String(input.token??""),deps.by(),String(input.reason??"Cancelled by the user").slice(0,500));
    return {status:200,body:{cancelled,externalEffectsNeedVerification:true}};
  } catch(error) { return {status:409,body:{error:error instanceof Error?error.message:String(error)}}; }
}

/** The routines whose own conversation this is: held behind the work, they run there again once it stops (INV-2641). */
async function routinesIn(host: Orchestrator, conversation: string): Promise<string[]> {
  return (await host.scheduler.status({includeListeners:true})).filter(row=>routineConversation(row.slug)===conversation).map(row=>row.name);
}
