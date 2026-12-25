/**
 * What can be asked of the policy gate (policy.ts): a model call, a wake, or a tool call with
 * everything the host knows about it. Its own module so the gate's file can stay under its ceiling.
 */

import type { WorkReturn } from "../agents/work-attention.ts";
import type { SensitiveInput } from "../protocol/sensitive-input.ts";
import type { ApprovalWait } from "./approval-ending.ts";
import type { LocalAsk } from "./local-consent.ts";
import type { RoutineOutboundCheck } from "./routine-grants.ts";
import type { RunLaterFinding } from "./run-later-paths.ts";

export type PolicyRequest =
  /** About to call the model. Asked once per round. */
  | { kind: "model-call"; agentId: string; agentName: string; round: number; principalId?: string; /** Where the turn runs: work a person stopped there waits for their word (INV-3573). */ conversation?: string }
  /** Before delivering a wake. Only the host marks a bounded Goal continuation. */
  | { kind: "wake"; agentId: string; agentName: string; targetId: string; targetName: string; goal?: true }
  /** About to run a tool. Asked with the tool's real input, before anything happens. */
  | {
      kind: "tool";
      gateway?: Record<string, unknown>; external?: true;
      defaultTaskLevel?: boolean;
      /** Set only by the host launch path that also applies the offline process wrapper. */
      shellOffline?: true; reportPath?: string;
      agentId: string;
      agentName: string;
      tool: string;
      input: Record<string, unknown>;
      /**
       * Who this turn is running for, when anybody (INV-156). Carried so an operator rule
       * can be written about one person's routine work, and so the audit row says whose
       * standing intent allowed it.
       */
      principalId?: string;
      /** The roster person the turn runs for, beside the name its message came under: whose a wait this makes is (INV-3420). */
      personId?: string | undefined;
      principalName?: string;
      /**
       * Set when a delegated engine, not the agent, is calling through an MCP route (docs/33).
       * Two consequences, both fail-closed: the log records the tool and the input's size and
       * never the input (the engine's arguments may carry what a tool returned last time), and
       * no standing or session approval is consulted — a call that would need a person's
       * consent is refused, because the person consented to the agent's own action, not to an
       * engine's under the agent's name.
       */
      delegated?: {
        jobId?: string;
        /**
         * The engine is asking through the permission tool and will wait for the answer.
         * Without this a delegated call that needs consent is refused outright, because an
         * engine that cannot wait would act on a refusal as if it were a decision.
         */
        ask?: true;
      };
      /**
       * What the box found the action would do that cannot be undone — "click the button
       * \"立即支付\" in a form totalling ¥1,299" — when it refused to do it unasked (INV-401).
       * Set by the host after the box's deterministic check, never by the model: it forces
       * an approval whatever the configured lists say, and the description the person reads
       * (and the fingerprint binds) carries it, so consent is to *that* button on *that* page.
       */
      // why (INV-1651): the agent's one-line case, shown as its claim, never in the fingerprint; taskLevel (INV-1650): the level of the task this call serves; outward calls ask below L5 and are refused below
      // L3; set by dispatch from the board
      desktopBatch?: true; irreversible?: string; taskLevel?: 1 | 2 | 3 | 4 | 5; why?: string;
      /** The agent lives on the person's own machine (INV-438): a write there asks unless an operator's allow rule lifts it (INV-1700). Set by dispatch, never by the model. */
      privateAction?: symbol; onHostBox?: true; returnTo?: WorkReturn; askedIn?: string; runLater?: RunLaterFinding;
      /** The turn this call belongs to, for the taint rule (INV-1309): set by dispatch, never by the model. */
      turnId?: string; reviewAsks?: string; // reviewAsks (INV-1773): what an auto-review that may not refuse alone found; asks a person. Set by dispatch
      /** Host-verified routine outbound metadata (INV-2961), never set by the model. */
      routineOutbound?: Omit<RoutineOutboundCheck, "agentId">;
      /** A change on this computer (INV-2394): always asks unless a standing rule covers it, and the card shows it. Set by the local tools, never by the model. */
      local?: LocalAsk;
      /** The model's tool_use id this check is for (INV-1664): ties the verdict to the step the chat draws. Set by dispatch. */
      callId?: string;
      /** Trusted box observation plus host execution identity, never model input (INV-955). */
      inputScope?: SensitiveInput & {
        turnId: string; conversation: string; principal: string; target: string;
      };
      /** Set by dispatch for fork consent bubbling (INV-2603): the harness resumes the child in place. */
      harnessResumes?: boolean;
      /** The call hands the turn's own task back (autonomy-level.ts `handsBack`, with the task this turn serves): set by dispatch, never by the model. */
      handsBack?: true;
      /** The host's own check before a routine's timed window (routine-check.ts): no agent step, so a person's "ask me before every step" is not asked. */
      routineCheck?: true;
      /** The caller's wait on an approval that was allowed (approval-ending.ts): never set by the model. */
      waited?: ApprovalWait;
    };
