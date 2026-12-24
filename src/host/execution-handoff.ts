import type { WorkStamp } from "../agents/work-attention.ts";
import type { ChildScope } from "./child-scope.ts";
import { parentCurrent, resultScope, taskCurrent } from "./derived-execution.ts";
import type { Orchestrator } from "./orchestrator.ts";
import type { Reminder } from "./reminders.ts";
import { reminderPrompt } from "./reminders.ts";
import { runRoutine, type RoutineRunHost } from "./routine-run.ts";
import { told } from "./system-delivery.ts";

type Host = Pick<Orchestrator, "registry" | "bus" | "policy" | "tasks" | "scopes" | "scheduler">;

// Read the holder's current stores on every call, including callbacks installed before
// the bus exists. A result does not become a new root when its original request ends.
export function handoff(host: Host, routine: () => RoutineRunHost) {
  const current = (agent: string, scope: ChildScope) => parentCurrent({
    registry: host.registry, bus: host.bus, policy: host.policy, scopes: host.scopes, tasks: host.tasks,
    routineRunOf: (conversation, id) => host.scheduler.liveRunIn(conversation, id),
  }, agent, scope);
  const deliver = (agent: string, text: string, conversation: string, related?: string | WorkStamp, scope?: ChildScope, taskId?: string, maxTextLength?: number) => {
    if (scope && !current(agent, scope)) return told({ how: "superseded" }, agent);
    const work = scope?.lineage ? scope.lineage.work : related;
    if (taskId && !taskCurrent(host.tasks, taskId, agent, conversation)) return told({ how: "superseded" }, agent);
    return told(host.bus.deliverSystem(agent, text, conversation, work, undefined, undefined, scope?.principalId, {
      maxTextLength, ...resultScope(scope, agent, conversation), personId: scope?.personId,
      // Known by the request's id: the delegation it stood on is the one written on the scope it was recorded with, or none.
      ...(typeof work === "string" && scope?.lineage?.work?.id === work && scope.lineage.work.delegation !== undefined ? { delegation: scope.lineage.work.delegation } : {}),
      ...(taskId ? { taskBinding: { taskId, role: "executor" as const } } : {}),
    }), agent);
  };
  const report = async (due: Reminder & { chat: string }, scope?: ChildScope) => {
    const input = { agent: due.agentId, prompt: reminderPrompt(due), deliver: due.chat, identity: `reminder:${due.id}`, origin: "host:reminder" };
    if (!scope) return host.scheduler.once(input);
    await runRoutine(routine(), { ...input, scope, current: () => current(due.agentId, scope), toolScope: scope.tools });
  };
  return { current, deliver, report };
}
