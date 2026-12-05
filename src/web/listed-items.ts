/**
 * What the server lists for a person from its own ledgers, beside what `attentionFor` reads (INV-2738, docs/121 §8a rows 22-28): a
 * box that can be updated, an agent at its spend line, a provider out of usage, an agent that reached for this machine's
 * credentials, something an agent wants the team to remember (these five for Admins), a finished verification on work in review,
 * and an organisation item its owner must look at again.
 *
 * These were added by the page's `GET /api/attention` alone, so `/api/v1/inbox` never had them and the two disagreed. Read here,
 * once, for both (decisions.ts `DecisionWorld.listed`); whether each needs the person or is information is attention.ts's to say.
 */

import { type AttentionItem, listedItem } from "../host/attention.ts";
import type { MemoryRecord } from "../host/memory.ts";
import { ownerAttention } from "../host/org-knowledge-staleness.ts";
import type { TaskStore } from "../host/tasks.ts";
import { reportAttention, type VerificationReports } from "../host/verification-report.ts";
import type { Viewer } from "./decisions.ts";

type Staleness = Parameters<typeof ownerAttention>[0][number];

/** The ledgers, as the server has them now. */
export interface ListedSources {
  /** Whether this viewer is an Admin (the operator is). */
  admin(viewer: Viewer): boolean;
  boxUpdate(): Parameters<typeof listedItem.boxUpdate>[0] | undefined;
  spendPaused(): readonly { agentId: string; day: string }[];
  rests(): readonly Parameters<typeof listedItem.providerResting>[0][];
  probes(): readonly Parameters<typeof listedItem.boundaryProbe>[0][];
  teamMemory(): readonly { writer: string; record: Pick<MemoryRecord, "text"> }[];
  reports(): { reports: VerificationReports; board: Pick<TaskStore, "get"> } | undefined;
  staleOrg(): readonly Staleness[];
  nameOf(id: string): string;
  /** An agent's name, when it exists. */
  agentName(id: string): string | undefined;
}

export function listedFor(from: ListedSources, viewer: Viewer): AttentionItem[] {
  const items: AttentionItem[] = [];
  if (from.admin(viewer)) {
    const update = from.boxUpdate();
    if (update !== undefined) items.push(listedItem.boxUpdate(update)); // INV-1538
    items.push(...listedItem.spendLimits(from.spendPaused(), from.nameOf)); // INV-1615
    for (const rest of from.rests()) items.push(listedItem.providerResting(rest)); // INV-1577
    for (const probe of from.probes()) items.push(listedItem.boundaryProbe(probe)); // INV-1553
    for (const item of from.teamMemory()) items.push(listedItem.teamMemory(item.writer, from.agentName(item.writer), item.record.text)); // INV-1581
  }
  const verified = from.reports(); // a finished verification on work in review (INV-1925)
  if (verified !== undefined) items.push(...reportAttention(verified.reports, verified.board, id => from.agentName(id) !== undefined && (viewer.all || viewer.sees.agent(id))));
  const isOwner = (owner: string | undefined) => viewer.all || (owner !== undefined && (owner === viewer.principalId || viewer.identities.includes(owner)));
  items.push(...ownerAttention(from.staleOrg(), isOwner)); // an organisation item its owner must look at again (INV-1731)
  return items;
}
