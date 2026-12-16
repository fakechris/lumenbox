import { personRoot } from "../agents/principal-root.ts";
import type { Admission } from "../agents/execution-ref.ts";
import type { SendFromUserOptions } from "../agents/admission-options.ts";
import type { PromptOptions } from "../host/prompt-options.ts";

// Only tests adapting old fixtures. Production callers must choose their own authority.
export function fixtureAdmission(options: SendFromUserOptions = {}): Admission {
  const execution: Admission["execution"] = options.resumeOf ? {kind:"derived",source:"resume",id:options.resumeOf.id}
    : options.routineRunId ? {kind:"derived",source:"routine",id:options.routineRunId}
    : options.goal ? {kind:"derived",source:"goal",id:options.goal.workId}
    : options.audit ? {kind:"derived",source:"audit",id:options.audit.taskId}
    : options.childScope ? {kind:"derived",source:"child",id:options.childScope.workId ?? "fixture"}
    : options.jobBatch ? options.work ? {kind:"derived",source:"job",id:options.work.id} : {kind:"host",source:"notice"}
    : options.synthetic || options.origin ? {kind:"root",source:"integration",subject:options.principalId ?? "fixture"}
    : personRoot(options.principalId);
  return {...options, execution};
}
export function fixturePrompt(caller: { userId?: string } | undefined, options: Omit<PromptOptions, "execution">): PromptOptions {
  return {...options, execution: fixtureAdmission({...options, principalId: caller?.userId}).execution};
}
