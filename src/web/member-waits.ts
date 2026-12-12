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

/**
 * Who reads a wait. `all`: nobody signed in — the installation's own credential. In an organisation that is its sole Admin, as
 * everywhere else on the page (unsent-replies.ts), not somebody who owns every wait.
 */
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
  /** The installation's sole Admin, whom a reader with nobody signed in stands for; undefined with none or several. */
  soleAdmin(): string | undefined;
}

/**
 * Whose a wait is (INV-2976): what was recorded when it was made, and nothing read off the box as it is now. That is the person
 * whose message started the turn that asked (`principalId`: a turn only ever carries one person's messages, bus.ts `drain`),
 * else the person of the work or task the wait was made for, both written on it when it was asked. A wait with none of these —
 * a routine's or a heartbeat's, which nobody asked for, or a record from before owners were written — is nobody's: an Admin
 * answers it as the operator, and it says so (attention.ts). Who is in the box today never makes it somebody's.
 */
export function waitOwner(wait: MemberWait, world: Pick<OwnerWorld, "personId" | "workPrincipal" | "taskPrincipal">): string | undefined {
  const work = wait.returnTo?.work ?? wait.work, taskId = work?.taskId ?? wait.taskId;
  const claimedBy = wait.principalId ?? (work && world.workPrincipal(work.id)) ?? (taskId && world.taskPrincipal(taskId));
  return claimedBy === undefined ? undefined : world.personId(claimedBy);
}

export function memberWaitsOf(world: OwnerWorld) {
  return (wait: MemberWait, reader: WaitReader): WaitStanding => {
    if (!world.organisation()) return reader.all || reader.role === "admin" || reader.sees.agent(wait.agentId) ? "owned" : "none";
    const who = reader.all ? { principalId: world.soleAdmin(), role: "admin" as const, sees: reader.sees } : reader;
    return ownerStanding(wait.agentId, waitOwner(wait, world), who);
  };
}

/**
 * Where somebody stands on a thing that is one person's (INV-2976) — a wait (above) or a reply that did not go out
 * (reply-owner.ts); the one rule both use, and the chat's answer to who may press a card (server.ts `chatApprovals`):
 *   - `owned`: it is theirs, and they still reach the agent it is for;
 *   - `unowned`: an Admin, and it is nobody's — theirs to settle, as the operator, and the row says so;
 *   - `operational`: an Admin, and it is somebody else's — that it waits, nothing more;
 *   - `none`: anybody else.
 * `reader.principalId` undefined: nobody the roster knows.
 */
export function ownerStanding(agentId: string, owner: string | undefined, reader: { principalId: string | undefined; role?: Role | undefined; sees: { agent(id: string): boolean } }): WaitStanding {
  if (owner !== undefined && owner === reader.principalId && reader.sees.agent(agentId)) return "owned";
  if (reader.role !== "admin") return "none";
  return owner === undefined ? "unowned" : "operational";
}

/** Whether a roster person may answer a wait from a chat (server.ts `chatApprovals`): the page's standing, for anybody but a Viewer. */
export function mayAnswerInChat(standing: (wait: MemberWait, reader: WaitReader) => WaitStanding, wait: MemberWait, principalId: string, role: Role | undefined, sees: WaitReader["sees"]): boolean {
  return role !== undefined && role !== "viewer" && mayReadWait(standing(wait, { principalId, role, all: false, sees }));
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
