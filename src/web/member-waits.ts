import type { WorkStamp } from "../agents/work-attention.ts";
import type { Role } from "../host/principals.ts";
import type { PageEvent } from "./page-protocol.ts";

export interface MemberWait {
  agentId: string;
  agentName?: string | undefined;
  principalId?: string | undefined;
  taskId?: string | undefined;
  work?: WorkStamp | undefined;
  returnTo?: { work: WorkStamp } | undefined;
}

export function waitForEvent(event: PageEvent, waits: {
  approvals(): readonly (MemberWait & { id: string })[];
  secrets(): readonly (MemberWait & { waitId: string })[];
  handovers(): readonly (MemberWait & { id: string })[];
}): MemberWait | false | undefined {
  if (event.type === "approval_pending") return waits.approvals().find(row => row.id === event.id) ?? false;
  if (event.type === "secret_requested") return waits.secrets().find(row => row.waitId === event.waitId) ?? false;
  if (event.type === "handover_pending") return waits.handovers().find(row => row.id === event.id) ?? false;
  return undefined;
}

export interface WaitReader {
  principalId: string;
  all: boolean;
  role?: Role | undefined;
  sees: { agent(id: string): boolean };
}

export type WaitStanding = "owned" | "unowned" | "operational" | "none";
export const mayReadWait = (standing: WaitStanding): boolean => standing === "owned" || standing === "unowned";

interface OwnerWorld {
  organisation(): boolean;
  personId(identity: string): string | undefined;
  workPrincipal(workId: string): string | undefined;
  taskPrincipal(taskId: string): string | undefined;
  soleBoxMember(agentId: string): string | undefined;
}

export function waitOwner(wait: MemberWait, world: Omit<OwnerWorld, "organisation">): string | undefined {
  const work = wait.returnTo?.work ?? wait.work, taskId = work?.taskId ?? wait.taskId;
  // A removed principal's wait is unclaimed; a new box member must not inherit it.
  const claimedBy = wait.principalId ?? (work && world.workPrincipal(work.id)) ?? (taskId && world.taskPrincipal(taskId)) ?? world.soleBoxMember(wait.agentId);
  return claimedBy === undefined ? undefined : world.personId(claimedBy);
}

export function memberWaitsOf(world: OwnerWorld) {
  return (wait: MemberWait, reader: WaitReader): WaitStanding => {
    if (reader.all) return "owned";
    if (!world.organisation()) return reader.sees.agent(wait.agentId) ? "owned" : "none";
    return organisationWaitStanding(wait.agentId, waitOwner(wait, world), reader);
  };
}

export function organisationWaitStanding(agentId: string, owner: string | undefined, reader: Omit<WaitReader, "all">): WaitStanding {
  if (owner !== undefined && owner === reader.principalId && reader.sees.agent(agentId)) return "owned";
  if (reader.role !== "admin") return "none";
  return owner === undefined ? "unowned" : "operational";
}

export function operationalWaits<T extends WaitReader>(input: {
  approvals(): readonly (MemberWait & { requestedAt: string })[];
  drafts(): readonly (MemberWait & { createdAt: string })[];
  secrets(): readonly (MemberWait & { at: string })[];
  handovers(): readonly (MemberWait & { at: string })[];
}, viewer: T, standing: (wait: MemberWait, viewer: T) => WaitStanding) {
  if (viewer.role !== "admin") return [];
  return [
    ...input.approvals().map(wait => ({ wait, kind: "approval", at: wait.requestedAt })),
    ...input.drafts().map(wait => ({ wait, kind: "draft", at: wait.createdAt })),
    ...input.secrets().map(wait => ({ wait, kind: "secret", at: wait.at })),
    ...input.handovers().map(wait => ({ wait, kind: "handover", at: wait.at })),
  ].filter(({ wait }) => standing(wait, viewer) === "operational")
    .map(({ wait, kind, at }) => ({ agentId: wait.agentId, ...(wait.agentName ? { agentName: wait.agentName } : {}), kind, at }));
}
