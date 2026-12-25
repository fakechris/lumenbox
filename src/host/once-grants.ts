/**
 * Approvals a person allowed once and that have not been used yet (INV-2849).
 *
 * A once-grant is redeemed by the call it was asked for, repeated exactly: the gate looks it up by the fingerprint
 * of that call, lets the call through, and the grant is gone. Three things were missing. It had no end: a grant the
 * agent never used — it rephrased the command, was stopped, was removed — stayed for the life of the installation,
 * rebuilt from the record at every start, and the same words would run on it weeks later without a question. It was
 * found by the call's words alone, which carry the agent's name but not its id, so an agent given the same name in
 * that box later would have run on it. And a confirmation the harness continues by itself is never repeated as a
 * call, so its grant was kept for ever: the table only grew.
 *
 * Here a grant lasts as long as the question it answers may wait (approval-wait.ts), belongs to the agent whose
 * approval it was, and is dropped when it runs out, whoever looks.
 */

import { APPROVAL_MAX_AGE_MS } from "./approval-wait.ts";
import type { PendingApproval } from "./policy.ts";

export class OnceGrants {
  private readonly held = new Map<string, { approval: PendingApproval; at: number }>();

  constructor(private readonly now: () => number, private readonly ttlMs = APPROVAL_MAX_AGE_MS) {}

  /** Keeps a grant, from `at` (when the person allowed it; now unless a record is being replayed). */
  set(fingerprint: string, approval: PendingApproval, at = this.now()): void {
    this.expire();
    this.held.set(fingerprint, { approval, at });
  }

  /** The unused grant for this call, when it is this agent's and still in time. */
  get(fingerprint: string, agentId: string): PendingApproval | undefined {
    this.expire();
    const grant = this.held.get(fingerprint)?.approval;
    return grant?.agentId === agentId ? grant : undefined;
  }

  delete(fingerprint: string): void {
    this.held.delete(fingerprint);
  }

  revokeLocal(agentId: string, folder: string): PendingApproval[] {
    const removed: PendingApproval[] = [];
    for (const [key, {approval}] of this.held) if (approval.agentId === agentId && approval.local?.folder === folder) {
      this.held.delete(key);
      removed.push(approval);
    }
    return removed;
  }

  /** Every unused grant of one agent, taken away: a person stopped it, and what they had allowed before does not outlast that. */
  revokeAgent(agentId: string): PendingApproval[] {
    const removed: PendingApproval[] = [];
    for (const [key, {approval}] of this.held) if (approval.agentId === agentId) {
      this.held.delete(key);
      removed.push(approval);
    }
    return removed;
  }

  get size(): number {
    return this.held.size;
  }

  private expire(): void {
    const oldest = this.now() - this.ttlMs;
    for (const [fingerprint, grant] of this.held) if (grant.at <= oldest || Number.isNaN(grant.at)) this.held.delete(fingerprint);
  }
}
