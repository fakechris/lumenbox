/**
 * The policy record's lines and the standing grants it rebuilds (split from policy.ts for size).
 */

import type { WorkReturn } from "../agents/work-attention.ts";
import type { Withdrawal } from "./approval-ending.ts";
import type { GateVerdict } from "./gate-verdict.ts";
import type { LocalRule } from "./local-consent.ts";
import type { PendingApproval } from "./policy.ts";
import { type Card, cardOf } from "./policy-describe.ts";
import type { RunLaterFinding } from "./run-later-paths.ts";
import type { SideEffectTier } from "./side-effects.ts";

/** One line of the policy log. Append-only, replayed to derive current state. */
export type PolicyEvent =
  | {
      at: string;
      kind: "checked";
      request: string;
      agentId: string;
      allowed: boolean;
      reason?: string;
      rule?: string;
      /** A tool call's side-effect tier (INV-691). */
      tier?: SideEffectTier;
      /** Allowed, but the tier gate would have asked a person had it been enforcing. The tool is named for the summary. */
      wouldAsk?: string;
      /** The step this check was for, and its verdict as the chat shows it (INV-1664). */
      callId?: string;
      gate?: GateVerdict;
    }
  | { at: string; kind: "rules-loaded"; hash: string; ids: string[]; problems: { id: string; problem: string }[] }
  | { at: string; kind: "stop"; agentId: string; by: string }
  | { at: string; kind: "mandate-stale"; taskId: string; by: string; reasons: string[] } // A wake the task's mandate refused (INV-1457).
  | { at: string; kind: "reply-refused"; purpose: string; chatKey: string; reason: string } // A host push whose purpose's claim did not hold (INV-1459).
  | { at: string; kind: "observed"; slug: string; would: string } // A routine in observe mode was triggered and did not run (INV-1458).
  | { at: string; kind: "resume"; agentId: string; by: string }
  | ({
      at: string; kind: "approval-requested"; returnTo?: WorkReturn; grantFingerprint?: string; id: string; fingerprint: string; agentId: string; description: string;
      runLater?: RunLaterFinding; harnessResumes?: boolean; tier?: SideEffectTier;
    } & Card) // the card survives a restart (INV-1651)
  | { at: string; kind: "approval-granted"; id: string; by: string; note?: string } // note: what came of it, for its line (a folder's name, INV-2394)
  | { at: string; kind: "approval-granted-session"; id: string; by: string }
  | {
      at: string;
      kind: "approval-granted-always";
      id: string;
      by: string;
      // Carried in full, not looked up by id: a standing grant must survive the
      // request event it answered falling off the compacted log.
      fingerprint: string;
      description: string;
      agentId: string;
      rule?: LocalRule; // a rule about this computer rather than one exact text (INV-2394)
    }
  | { at: string; kind: "approval-revoked"; fingerprint: string; by: string }
  | { at: string; kind: "approval-denied" | "approval-expired"; id: string; by: string; reason?: string } // expired: nobody answered in the time it could wait (INV-1622)
  | { at: string; kind: "approval-withdrawn"; id: string; by: string; why: Withdrawal; reason?: string } // taken back with what it was for: a stopped turn, a cancelled work, a removed agent (INV-2849)
  | { at: string; kind: "approval-used"; id: string; rule?: string }; // rule: which standing rule about this computer allowed it (INV-2394)

/** A grant that outlives the moment: same agent, same exact action, until revoked. */
export interface StandingGrant {
  fingerprint: string;
  description: string;
  agentId: string;
  grantedAt: string;
  id: string;
  /** A rule about this computer (INV-2394): a command prefix or a whole folder, in place of one exact text. */
  rule?: LocalRule;
}

/** A waiting approval as its request row recorded it, for the replay at start. The agent's name is not on the row. */
export function approvalOfRow(event: Extract<PolicyEvent, { kind: "approval-requested" }>): PendingApproval {
  return {
    id: event.id,
    fingerprint: event.fingerprint,
    agentId: event.agentId,
    ...(event.returnTo ? { returnTo: event.returnTo, grantFingerprint: event.grantFingerprint } : {}),
    agentName: "",
    description: event.description,
    ...(event.runLater !== undefined ? { runLater: event.runLater } : {}),
    ...(event.tier !== undefined ? { tier: event.tier } : {}),
    ...cardOf(event),
    ...(event.harnessResumes === true ? { harnessResumes: true } : {}),
    requestedAt: event.at,
  };
}
