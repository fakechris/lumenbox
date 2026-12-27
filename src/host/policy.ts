import { controlText, orgStream, appendOrg } from "./org-db.ts";
import type { WorkReturn } from "../agents/work-attention.ts";
/**
 * One place that answers "may this happen?".
 *
 * Four gaps used to be four separate patches: no way to stop a running turn, no ceiling on spend, no
 * limit on how often agents wake each other, and no way to require a human's consent before
 * something irreversible. Written separately they would be four `if`s in four files, each with its
 * own idea of what a refusal looks like. Written as one decision point they are the same mechanism
 * asked four questions, and the fourth — approval — is a capability that would not otherwise exist.
 *
 * Three rules shape it, each from a failure someone else already had:
 *
 *   1. **The audit row is written before the action, not after.** "Who tried" is asked after
 *      incidents as often as "who did". A log written on success cannot answer the first.
 *   2. **State is on disk, never only in memory.** A pending approval that evaporates when the
 *      process restarts is worse than no approval: a person who clicked "allow" has no way to know
 *      their decision was lost, and the agent silently stalls forever.
 *   3. **A refusal explains itself, to the model.** A tool result saying "denied" teaches an agent
 *      nothing; one saying "denied: this tenant is over its 1,000,000-token budget for the month"
 *      lets it stop rather than retry.
 *
 * Two call sites, one decision maker. The turn loop asks about spending and about being allowed to
 * continue; tool dispatch asks about actions. Collapsing those into a single proxy in front of
 * everything was considered and rejected — this system already has the orchestrator and the box in
 * separate processes, and pretending there is one chokepoint would mean inventing one.
 *
 * **Deliberately in the box, not the control plane.** A stop has to be actionable from the UI, which
 * the box serves; spend is measured in the box; approvals are answered by a person looking at the
 * box's own screen. Putting this in the control plane would put it in the path of a turn, which the
 * architecture exists to avoid. Limits arrive as configuration; enforcement is local.
 */

import { PRIVATE_WORKSPACE } from "./box-authority.ts"; import { hostBoxWrite } from "./host-box.ts"; import { runLaterOf, type RunLaterFinding } from "./run-later-paths.ts"; import { runLaterAction } from "./run-later-words.ts";
import { SENSITIVE_INPUT_TTL_MS, type SensitiveInput } from "../protocol/sensitive-input.ts";
import { envNumber } from "../config.ts";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { appendLine, appendLineDurably, type LedgerKind } from "./jsonl.ts"; import { COMPACT_AT, compactPolicyLog } from "./policy-compact.ts";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { agentboxHome } from "../config.ts";
import { decidingRule, type Rule, type RuleReader } from "./rules.ts";
import { agentRulesFor, FULL_ACCESS_BY, FULL_ACCESS_RULE, hasFullAccess, type ToolPermissions } from "./tool-permissions.ts";
import { askReasons, EVERY_STEP_ASKS, type GateVerdict, GateVerdicts, verdictOf } from "./gate-verdict.ts"; import { evaluateSpendBudget, listedForApproval, type PolicyLimits, withCeiling } from "./policy-limits.ts"; import type { SpendLimits } from "./spend-limits.ts";
import { sideEffectOf, tierAsks, tierGateMode, type SideEffectTier, type TierGateMode } from "./side-effects.ts"; import { handsBack, levelAllows } from "./autonomy-level.ts";
import { describeTaint, noteAllowedCall, type Taint, taintOf, TurnTaint } from "./egress-taint.ts";
import { approvalReason, type Card, cardOf, describeRequest, fingerprintOf, tooLargeToApprove } from "./policy-describe.ts";import { consentPhrases, type Phrase } from "./activity-phrase.ts";
import { exactLocalMatch, localRunOf, describeLocalRule, type LocalAsk, type LocalRule, localRuleCovers, localRuleFingerprint, localRuleOf } from "./local-consent.ts";
import { isHostCommand, RUN_ON_HOST } from "./local-tool-names.ts";
import { OnceGrants } from "./once-grants.ts"; import { type AskModeChoice, type ApprovalDefaultMode, AskModes, foldPrefsFile, NOBODY_NAMED } from "./ask-every-step.ts";
import { type RoutineGrantLedger, type RoutineGrantVerdict, type RoutineOutboundCheck, verifyRoutineOutbound } from "./routine-grants.ts";
import { type ApprovalEnding, ApprovalSettlements, type ApprovalWait, endedRow, type Unallowed } from "./approval-ending.ts";
import { PersonStops, type PersonWord } from "./person-stops.ts";

/** What a stopped turn says in the agent's place (INV-2421): the page draws it as "Stopped · you · when" (transcript.ts). */
export const STOPPED_REASON = "A person stopped this turn. Do not continue, retry, or start related work; report where you got to and end the turn.";

export { describeRequest, fingerprintOf, MAX_APPROVABLE_DESCRIPTION, tooLargeToApprove } from "./policy-describe.ts"; export type { PolicyLimits } from "./policy-limits.ts";

/**
 * What was asked of the gate and who decided it: a record (INV-812).
 *
 * It was a `feed` until INV-812, and past twenty thousand events the oldest went — but a grant
 * given once and used once is an audit fact, and "who approved this" is the first question an
 * audit asks. Compaction now moves the lines it no longer keeps live into the monthly archive
 * (jsonl.ts), and still re-states standing grants ahead of the live tail, because the gate
 * reads only the live file and a standing grant must stay in force.
 */
export const LEDGER_KIND: LedgerKind = "record";

// ── what can be asked ─────────────────────────────────────────────────────────────────

export type { PolicyRequest } from "./policy-request.ts";
import type { PolicyRequest } from "./policy-request.ts";

export type PolicyDecision =
  | { allow: true; inputExpiresAt?: number }
  /**
   * Refused. `reason` is written for the model to read: it is returned as the tool result or as the
   * turn's ending, so it has to say what would make the difference.
   */
  | { allow: false; reason: string; outboxAsk?: true; approval?: PendingApproval }
  ;

/** An action waiting for a person. Survives a restart, because the person's answer is worth keeping. */
export interface PendingApproval {
  principalId?: string; personId?: string; // the name the asking turn came under, and the roster person its door found: whose the approval is (turn-principal.ts `askedBy`)
  id: string; chatModel?: string; returnTo?: WorkReturn; grantFingerprint?: string; runLater?: RunLaterFinding; // runLater (INV-1861): the file is run later, and by whom — the card says so
  /**
   * A hash of the exact action as it was described to the person.
   *
   * The binding is the point. An approval that names only a tool would let an agent ask to run
   * `rm README.md`, get consent, and then run `rm -rf /home/box/work` under the same grant. So the
   * grant is valid for one fingerprint, once.
   */
  fingerprint: string;
  agentId: string;
  agentName: string;
  /** Rendered for a human. This exact text is what the fingerprint covers. */
  description: string;
  /**
   * What the tool does, in the host's words (INV-691): "run a command on the person's own
   * machine". Shown above the verbatim description, never inside it — the fingerprint covers the
   * description, and a grant must not change meaning because a phrase was reworded.
   */
  action?: string; phrase?: Phrase; // the card's one sentence in both languages (INV-2398); the description stays what is consented to
  /** What a card about this computer shows beside the exact text (INV-2394). */
  local?: LocalAsk;
  requestedAt: string;
  /**
   * Set when the harness itself continues once this is answered (INV-861): an extension asked
   * the person to confirm, and the answer is handed to the extension's resume callback. The
   * doors then skip their generic "go ahead now" note, which would tell the agent to retry a
   * call that is not waiting to be retried.
   */
  harnessResumes?: boolean; askedIn?: string; askingTurn?: string; everyStep?: true; // everyStep (INV-2820): asked because the person chose "ask me before every step"
  /** Only "once" may be granted (INV-1309): a tainted turn's outbound call is never a standing grant. */
  onceOnly?: true; why?: string; taskLevel?: 1 | 2 | 3 | 4 | 5; tier?: SideEffectTier; // why: the agent's one-line case for the step, as its claim (INV-1651); taskLevel: the task it serves (INV-1650) — the card's background
}

// ── limits ────────────────────────────────────────────────────────────────────────────

/**
 * The limits as the environment states them, read when asked — not when this module loads.
 *
 * They used to be a constant evaluated at import, which runs before `config.json`'s `env`
 * block is applied to the process; so every `AGENTBOX_APPROVAL_*` and budget variable set
 * in the app's config was silently ignored, and the approval list read as empty while the
 * config said `rm -rf`. Found live 2026-09-07: an engine's `rm -rf` was allowed with the
 * command on the list. The gate reads them at construction, after the config has landed.
 */
export function defaultLimits(): PolicyLimits {
  return {
    budgetTokens: envLimit("AGENTBOX_BUDGET_TOKENS"),
    perPrincipalBudgetTokens: envLimit("AGENTBOX_PRINCIPAL_BUDGET_TOKENS"),
    perAgentBudgetTokens: envLimit("AGENTBOX_AGENT_BUDGET_TOKENS"),
    budgetWindowHours: envLimit("AGENTBOX_BUDGET_WINDOW_HOURS") ?? 24,
    wakesPerWindow: envLimit("AGENTBOX_WAKES_PER_WINDOW") ?? 30,
    wakeWindowMinutes: envLimit("AGENTBOX_WAKE_WINDOW_MINUTES") ?? 10,
    approvalRequiredTools: envList("AGENTBOX_APPROVAL_TOOLS"),
    approvalRequiredCommands: envList("AGENTBOX_APPROVAL_COMMANDS"),
    tierGate: tierGateMode(),
  };
}

/** The limits with nothing set: what tests spread from. Read once, like the old constant. */
export const DEFAULT_LIMITS: PolicyLimits = defaultLimits();

/**
 * A limit, or `undefined` when nobody set one.
 *
 * Different from `envNumber` in config.ts, which answers "this tunable, or its default". Here the
 * absence is meaningful — no budget at all is a valid configuration — so the two must not share a
 * name or a shape.
 */
export function envLimit(name: string): number | undefined {
  const raw = process.env[name];
  // Unset is the only thing that means "no limit". Present-but-unreadable does not silently become
  // unlimited — an operator who set a budget and typo'd it should not end up with no budget at all.
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    console.error(`[policy] ${name}="${raw}" is not a valid limit (a number >= 0); no limit applied`);
    return undefined;
  }
  // Zero is a real limit: it halts spending. It used to fall through to "no limit", so an operator
  // trying to stop the box with `=0` got the opposite.
  return value;
}

function envList(name: string): readonly string[] {
  return (process.env[name] ?? "")
    .split(",")
    .map(entry => entry.trim())
    .filter(entry => entry !== "");
}

/** How many would-have-asked rows the gate keeps in memory for the summary. */
const SHADOW_KEEP = 2_000;

// ── the record ────────────────────────────────────────────────────────────────────────

export type { PolicyEvent, StandingGrant } from "./policy-events.ts";
import { approvalOfRow, approvalRequested, shadowSummary, standingGrantEvent, standingGrantOf, type PolicyEvent, type StandingGrant } from "./policy-events.ts";

/**
 * A decision, plus the one row that records what the decision set in motion.
 *
 * Separated so `check` controls the order they are written in: the decision first, then its
 * consequence.
 */
interface Outcome {
  decision: PolicyDecision;
  consequence?: PolicyEvent;
  inputGrant?: { key: string; fingerprint: string };
}

export interface PolicyGateOptions {
  /** Operator rules (INV-427): deny refuses, ask forces an approval, allow lifts the operator's own lists. */
  rules?: RuleReader;
  path?: string;
  limits?: PolicyLimits;
  /**
   * Tokens spent since a moment. Injected because the usage log owns that number, and takes the
   * moment as an argument so the *window* stays defined here, next to the limit it belongs to.
   *
   * It used to be a plain `spentTokens()` over everything the usage file still held, which made
   * `budgetWindowHours` decorative: it appeared in the refusal text and nowhere else. A box that
   * exhausted a "24-hour" budget on Monday stayed refused on Tuesday, until enough unrelated
   * records happened to push the old ones out of the file.
   */
  spentSince?: (sinceMs: number) => number;
  /** Spend since a moment for one person, for the per-principal cap. */
  spentSincePrincipal?: (sinceMs: number, principalId: string) => number;
  /** Spend since a moment for one agent, for its own allowance. */
  spentSinceAgent?: (sinceMs: number, agentId: string) => number;
  /**
   * The box an agent lives in, which is what a reusable approval belongs to (INV-539).
   *
   * Absent — a unit test, a harness with no registry — falls back to the agent's own id,
   * which is the old behaviour and cannot widen anything: a subject of one is a subject
   * of one.
   */
  boxOf?: (agentId: string) => string;
  /**
   * Why spend cannot be measured right now, when it cannot.
   *
   * Separate from `spentSince` because "unknown" is not a number, and the two used to share one:
   * an unreadable or unwritable usage log reported zero spent, so a configured ceiling stopped
   * applying at exactly the moment its accounting broke.
   */
  spendUnavailable?: () => string | undefined;
  /** The spend lines: an Admin's emergency ceiling, and on an organisation the admins told once per window when it refuses (INV-3001, INV-3002). */
  spendLines?: () => (Pick<SpendLimits, "alertsOnly" | "rollingAlert" | "ceiling"> & Partial<Pick<SpendLimits, "overBudget">>) | undefined;
  /** The hosts an agent's box may reach (its bundles' egressHosts), for the taint rule (INV-1309). Absent: none. */
  egressAllow?: (agentId: string) => readonly string[];
  /** Whose "ask me before every step" a call is under (ask-every-step.ts): absent, the principal named on the call. */
  askingPerson?: (principalId: string | undefined, agentId: string | undefined) => string | undefined;
  /** Host-side hash-bound routine outbound grant ledger (INV-2961). */
  routineGrants?: RoutineGrantLedger;
  now?: () => Date;
  log?: (line: string) => void;
}

/**
 * Reads and writes the policy record, and answers questions against it.
 *
 * The file is append-only and replayed on construction, which is the same shape as the transcript
 * and the activity feed. Replay rather than a mutable snapshot because the interesting states —
 * "approved but not yet used", "stopped and not resumed" — are transitions, and a snapshot loses the
 * order they happened in.
 */
export class PolicyGate {
  readonly path: string;
  private readonly limits: PolicyLimits;
  private readonly now: () => Date;
  private readonly log: (line: string) => void;
  private readonly spentSince: (sinceMs: number) => number;
  private readonly spentSincePrincipal: (sinceMs: number, principalId: string) => number;
  private readonly spentSinceAgent: (sinceMs: number, agentId: string) => number;
  private readonly spendLines: PolicyGateOptions["spendLines"];
  private readonly spendUnavailable: () => string | undefined;
  private readonly rules: RuleReader | undefined;
  /** What a reusable grant belongs to: the box (INV-539). */
  private readonly subjectOf: (agentId: string) => string;
  private readonly egressAllow: (agentId: string) => readonly string[];
  private readonly askingPerson: NonNullable<PolicyGateOptions["askingPerson"]>; private readonly askModes = new AskModes();
  private readonly routineGrants: RoutineGrantLedger | undefined;
  /** Turns that read a secret (INV-1309) or outside content (INV-1366, per `externalTool`, set by the orchestrator). */
  readonly taint = new TurnTaint();
  modelForTurn?: (agent: string, turn: string) => string | undefined;
  externalTool: ((tool: string) => boolean) | undefined;
  /** An agent's own ask-before settings (INV-1664): the ones its running turn began under (INV-1669, `permissionsInEffect`); assigned like `externalTool`, the registry being built after the gate. */
  agentPermissions: ((agentId: string, turnId: string | undefined) => ToolPermissions | undefined) | undefined;
  /** Each step's verdict, by tool_use id, for the chat's marks (INV-1664). */
  readonly verdicts = new GateVerdicts();

  /**
   * Called the moment a new approval is created, with what a notifier needs.
   *
   * A public assignable field rather than a constructor option because the one caller
   * that wants it (the web server) meets the gate long after construction. Polling
   * still works without it; this is what lets a desktop shell say "an agent is
   * waiting on you" while the window is closed.
   */
  onApprovalRequested: ((approval: PendingApproval) => void) | undefined;
  scopeConsent?: () => boolean;
  /** Every approval's ending, told once and from here alone (INV-2849). */
  readonly settlements = new ApprovalSettlements(line => this.log(line));

  /** Agents whose current turn a person has asked to stop, and the conversations that wait for them (person-stops.ts). */
  private readonly stops = new PersonStops();
  /** Allowed once and not yet used (once-grants.ts). */
  private readonly granted = new OnceGrants(() => this.now().getTime());
  /** Process-local, bounded and short lived; never reconstructed from approval-used rows. */
  private readonly turnInputs = new Map<string, { nonce: string; expires: number; id?: string; fingerprint?: string }>();
  /** Approvals asked for and not yet answered, by fingerprint. */
  private readonly awaiting = new Map<string, PendingApproval>();
  /**
   * Grants that hold until this process ends, by fingerprint. In memory on purpose
   * and deliberately not rebuilt by replay: "for this session" means exactly the
   * lifetime of the process the person said it to.
   */
  private readonly session = new Map<string, PendingApproval>();
  /** Grants that hold until revoked, by fingerprint. Replayed from the log. */
  private readonly always = new Map<string, StandingGrant>();
  /** Wake timestamps per agent, for the rate limit. Rebuilt from the log on start. */
  private readonly wakes = new Map<string, number[]>();
  /** What the tier gate would have asked about, newest last, bounded. Rebuilt from the log on start. */
  private readonly shadowAsks: { at: string; tool: string; agentId: string; request: string }[] = [];

  constructor(options: PolicyGateOptions = {}) {
    this.path = options.path ?? join(agentboxHome(), "policy.jsonl");
    this.limits = options.limits ?? defaultLimits();
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? (() => {});
    this.spentSince = options.spentSince ?? (() => 0);
    this.spendLines = options.spendLines;
    this.spendUnavailable = options.spendUnavailable ?? (() => undefined);
    this.spentSincePrincipal = options.spentSincePrincipal ?? (() => 0);
    this.spentSinceAgent = options.spentSinceAgent ?? (() => 0);
    this.rules = options.rules;
    // What a reusable grant belongs to (INV-539). The box, once the orchestrator can say
    // which; the agent's own id when nobody wired it, which is what a unit test is.
    this.subjectOf = options.boxOf ?? ((agentId: string) => agentId);
    this.egressAllow = options.egressAllow ?? (() => []);
    this.askingPerson = options.askingPerson ?? (principalId => principalId);
    this.routineGrants = options.routineGrants;
    this.replay(); foldPrefsFile(join(dirname(this.path), "permissions-prefs.json"), this.askModes, event => this.append(event), this.log);
  }

  // ── the question ────────────────────────────────────────────────────────────────────

  /**
   * Decides, and records the decision before the caller acts on it.
   *
   * Every path through here writes exactly one `checked` row first. That ordering is the whole
   * reason this is a method and not four scattered conditions.
   */
  check(request: PolicyRequest): PolicyDecision {
    const { decision, consequence, inputGrant } = this.decide(request);
    const gate = request.kind === "tool" && request.callId !== undefined ? this.verdictFor(decision, consequence) : undefined;
    if (gate !== undefined) this.verdicts.note(request.kind === "tool" ? request.callId! : "", gate);
    this.append({
      at: this.now().toISOString(),
      kind: "checked",
      request: describeRequest(request),
      agentId: request.agentId,
      allowed: decision.allow,
      ...(decision.allow ? {} : { reason: decision.reason }),
      ...(request.kind === "tool" && this.lastRule !== undefined ? { rule: this.lastRule } : {}),
      ...(request.kind === "tool" && this.lastTier !== undefined ? { tier: this.lastTier } : {}),
      ...(request.kind === "tool" && decision.allow && this.lastWouldAsk ? { wouldAsk: request.tool } : {}),
      ...(request.kind === "tool" && this.lastTaint !== undefined ? { taint: this.lastTaint } : {}),
      ...(gate !== undefined && request.kind === "tool" ? { callId: request.callId, gate } : {}),
    });
    if (request.kind === "tool" && decision.allow && this.lastWouldAsk) {
      this.noteShadowAsk({ at: this.now().toISOString(), tool: request.tool, agentId: request.agentId, request: describeRequest(request) });
    }
    // After the decision row, not before it: the log should read as the story it is — we checked, we
    // refused, so we asked a person. Both are written before this returns, so nothing acts on a
    // decision that is not yet on the record.
    if (consequence !== undefined) {
      const written = this.append(consequence);
      // One consequence cannot be allowed to go unrecorded: consuming a person's approval. The
      // grant has already been removed from memory, so if the row saying so does not reach the log,
      // a replay after a restart finds it granted-and-unused and permits the identical destructive
      // action a second time without asking anyone. Everything else here stands unlogged, because a
      // turn dying over bookkeeping is worse; consent that cannot be recorded is the exception.
      if (!written && consequence.kind === "approval-used") {
        if (inputGrant !== undefined) this.turnInputs.delete(inputGrant.key);
        const reason =
          `This was approved, but the approval could not be recorded, so it has not been used. ` +
          `Acting on consent that is not on the record would let the same action be approved once ` +
          `and run twice. Ask again once the policy log is writable.`;
        this.log(`refused ${describeRequest(request)}: the approval could not be recorded`);
        return { allow: false, reason };
      }
    }
    if (request.kind === "tool" && decision.allow) noteAllowedCall(this.taint, request, this.externalTool);
    // Only a durably recorded human grant can seed reuse. An allowed ordinary call cannot.
    if (decision.allow && inputGrant !== undefined && consequence?.kind === "approval-used") {
      const scope = this.turnInputs.get(inputGrant.key);
      if (scope !== undefined && scope.id === undefined) {
        scope.id = consequence.id;
        scope.fingerprint = inputGrant.fingerprint;
      }
    }
    if (!decision.allow) {
      this.log(`refused ${describeRequest(request)}: ${decision.reason}`);
    }
    if (decision.allow && inputGrant !== undefined) {
      return { ...decision, inputExpiresAt: this.turnInputs.get(inputGrant.key)?.expires };
    }
    return decision;
  }

  private decide(request: PolicyRequest): Outcome {
    this.lastRuleDecided = undefined; this.lastAsks = []; // a stopped agent's refusal must not wear the previous call's rule (INV-1664)
    // Checked first for every kind: a person who pressed stop meant all of it, not just the model
    // call that happened to come next.
    if (this.stops.has(request.agentId) || (request.kind === "model-call" && request.conversation !== undefined && this.stops.waits(request.agentId, request.conversation))) {
      return {
        decision: { allow: false, reason: STOPPED_REASON },
      };
    }

    if (request.kind === "model-call")
      return { decision: this.decideSpend(request.principalId, request.agentId) };
    if (request.kind === "wake") return { decision: request.goal && request.targetId === request.agentId ? { allow: true } : this.decideWake(request.agentId) };
    return this.decideTool(request);
  }

  private decideSpend(principalId?: string, agentId?: string): PolicyDecision {
    const lines = this.spendLines?.();
    return evaluateSpendBudget({ ...(lines?.alertsOnly?.() ? { alert: (scope: string, hours: number) => lines.rollingAlert(scope, hours) } : {}),
      overBudget: () => lines?.overBudget?.(principalId,this.spendUnavailable) ?? false, limits: withCeiling(this.limits, lines?.ceiling?.()), nowMs: this.now().getTime(), spentSince: this.spentSince,
      spentSincePrincipal: this.spentSincePrincipal, spentSinceAgent: this.spentSinceAgent, spendUnavailable: this.spendUnavailable,
    }, principalId, agentId);
  }

  private decideWake(agentId: string): PolicyDecision {
    const windowMs = this.limits.wakeWindowMinutes * 60_000;
    const cutoff = this.now().getTime() - windowMs;
    const recent = (this.wakes.get(agentId) ?? []).filter(at => at > cutoff);
    this.wakes.set(agentId, recent);
    if (recent.length < this.limits.wakesPerWindow) {
      recent.push(this.now().getTime());
      return { allow: true };
    }
    return {
      allow: false,
      reason: `You have woken teammates ${recent.length} times in ${this.limits.wakeWindowMinutes} minutes, which is the limit. ` +
        `Two agents taking turns to wake each other is a loop that spends money without progressing. Finish what you are doing and reply to the person instead of delegating again.`,
    };
  }

  /** A wake refused because the task's mandate no longer holds (INV-1457). */
  notifyMandateStale(taskId: string, by: string, reasons: readonly string[]): void { this.append({ at: this.now().toISOString(), kind: "mandate-stale", taskId, by, reasons: [...reasons] }); }
  /** What the operator's configuration requires, for the Configure dialog's greyed chips (INV-1664). */
  floorContext(): { rules: readonly Rule[]; approvalTools: readonly string[]; tierGate: TierGateMode | undefined } { return { rules: this.rules?.list() ?? [], approvalTools: this.limits.approvalRequiredTools, tierGate: this.limits.tierGate ?? "shadow" }; }
  /** A person's "ask me before every step" (ask-every-step.ts), read and changed here, the one place it is kept; a change that cannot be recorded is not made. */
  askMode(principalId: string | undefined, agentId?: string): AskModeChoice { return this.askModes.get(this.askingPerson(principalId, agentId) ?? NOBODY_NAMED); }
  setAskMode(principalId: string | undefined, mode: ApprovalDefaultMode, by: string): AskModeChoice | undefined {
    const event = { at: this.now().toISOString(), kind: "ask-mode" as const, principal: this.askingPerson(principalId, undefined) ?? NOBODY_NAMED, mode, by };
    if (!this.append(event)) return undefined;
    this.askModes.note(event); return this.askMode(principalId);
  }
  notifyReplyRefused(purpose: string, chatKey: string, reason: string): void { this.append({ at: this.now().toISOString(), kind: "reply-refused", purpose, chatKey, reason }); }
  notifyObserved(slug: string, would: string): void { this.append({ at: this.now().toISOString(), kind: "observed", slug, would }); }
  checkRoutineOutbound(check: RoutineOutboundCheck): RoutineGrantVerdict { return verifyRoutineOutbound(this.routineGrants, check); }

  /** Records that the rule set changed. Called by the store's onChange. */
  notifyRulesLoaded(change: { hash: string; ids: string[]; problems: { id: string; problem: string }[] }): void { this.append({ at: this.now().toISOString(), kind: "rules-loaded", ...change }); }

  /** The rule that decided the last check, for the audit row. */
  private lastRule: string | undefined;
  /** The last tool check's tier, and whether the tier gate would have asked where it did not. */
  private lastTier: SideEffectTier | undefined;
  private lastWouldAsk = false;
  private lastTaint: Taint | undefined; // For the audit row: the kind of thing read and the target, never content.

  private lastAsks: string[] = []; private lastRuleDecided: Rule | undefined; // what made the last tool check ask, and the rule that decided it (INV-1664)

  private verdictFor(decision: PolicyDecision, consequence: PolicyEvent | undefined): GateVerdict {
    const used = consequence?.kind === "approval-used" ? consequence.id : undefined;
    const grant = used === undefined ? undefined
      : [...this.always.values()].some(entry => entry.id === used) ? "standing" as const
      : [...this.session.values()].some(entry => entry.id === used) ? "session" as const : "once" as const;
    return verdictOf({
      allow: decision.allow, ...(decision.allow ? {} : { reason: decision.reason }), ...(!decision.allow && decision.approval !== undefined ? { approvalId: decision.approval.id } : {}),
      ...(grant !== undefined ? { grant } : {}), ...(this.lastRuleDecided !== undefined ? { rule: this.lastRuleDecided } : {}), asks: this.lastAsks, wouldAsk: this.lastWouldAsk,
      ...(this.lastRule === FULL_ACCESS_RULE ? { fullAccess: true } : {}),
    });
  }

  private decideTool(request: Extract<PolicyRequest, { kind: "tool" }>): Outcome {
    this.lastRule = undefined;
    // Recorded sources can require one-time consent for this call (INV-1309, INV-1366).
    // An allow rule alone cannot supply it. Full access and its exceptions are checked below.
    this.lastTaint = taintOf(request, this.taint, this.egressAllow(request.agentId));
    // What the call does to the world (INV-691). The box's finding outranks the declaration:
    // a click is `self` until the box says this click pays.
    const effect = sideEffectOf(request.tool, request.input); const later = request.runLater ?? (request.privateAction === PRIVATE_WORKSPACE ? undefined : runLaterOf(request.tool, request.input));
    const tier: SideEffectTier = request.irreversible !== undefined ? "irreversible" : later !== undefined ? "run-later" : effect.tier;
    this.lastTier = tier;
    this.lastWouldAsk = false;
    const gate: TierGateMode = this.limits.tierGate ?? "shadow";
    // An operator rule speaks first (INV-427). Deny refuses without asking anyone; ask
    // forces the approval below with the rule on the card; allow lifts only the
    // operator's own approval lists — never a host command, never the box's
    // irreversible finding, which are not the operator's to lift.
    // Agent settings can only tighten operator rules (INV-1664).
    const caller = {
      onHostBox: !!request.onHostBox, external: !!(request.external || request.gateway),
      ...(request.principalId !== undefined ? { id: request.principalId } : {}), ...(request.principalName !== undefined ? { name: request.principalName } : {}),
      agentId: request.agentId, agentName: request.agentName
    };
    const decisionFor = (tool: string, input: Record<string, unknown>) => {
      const own = agentRulesFor({ id: request.agentId, name: request.agentName }, this.agentPermissions?.(request.agentId, request.turnId), tool);
      return this.rules ? this.rules.decide(tool, input, caller, own) : decidingRule(own, tool, input, caller);
    };
    const target = decisionFor(request.tool, request.input);
    const wrapper = request.gateway && decisionFor("UseMcpTool", request.gateway);
    // Keep explicit restrictions on the gateway. A gateway allow never authorizes the service.
    const wrapperRestricts = wrapper?.effect === "deny" || wrapper?.effect === "ask";
    const rule = wrapperRestricts && target?.effect !== "deny" ? wrapper : target;
    if (rule !== undefined) {
      this.lastRule = rule.id; this.lastRuleDecided = rule;
      if (rule.effect === "deny") {
        return {
          decision: {
            allow: false,
            reason: `Refused by rule ${rule.id}: ${rule.text} Ask the person if you believe this case is different; the rule will refuse it again.`,
          },
        };
      }
    }
    // A grant satisfies only the routine-specific requirement. Independent policy checks still apply.
    const routineGrant = request.routineOutbound === undefined ? undefined : this.checkRoutineOutbound({ ...request.routineOutbound, agentId: request.agentId });
    // The tier gate is the operator's list by another name: enforcing, it asks like
    // AGENTBOX_APPROVAL_TOOLS would, and an operator's allow rule lifts it the same way.
    const coveredSend = routineGrant?.allowed === true && request.tool === "SendRoutineMessage" && tier === "reach";
    const tierWouldAsk = !coveredSend && gate !== "off" && tierAsks(tier);
    // An approved, version-bound send satisfies the default L4 outward question only.
    // A person who explicitly chose a scope still gets exactly that scope.
    const coveredDefault = coveredSend && request.taskLevel === 4 && request.defaultTaskLevel;
    const networkShell = request.tool === "bash" && !request.defaultTaskLevel && !request.shellOffline;
    const byLevel = request.taskLevel !== undefined && !coveredDefault ? levelAllows(request.taskLevel, networkShell ? "reach" : tier) : "allow";
    if (byLevel === "deny") return { decision: { allow: false, reason: `This task is at L${request.taskLevel}: it stops before acting on the world — hand back what you have (a summary at L1, a plan at L2) and say what the next step would be.` } };
    // Full access: what would ask below runs; after a deny and the task's scope, which it never lifts. In effect only while it
    // is on both for this turn and on the agent now: switched off, the next call asks, whatever turn it is in.
    const fullAccess = this.fullAccessNow(request.agentId, request.turnId);
    if (routineGrant !== undefined && !routineGrant.allowed && !fullAccess) return { decision: { allow: false, reason: routineGrant.message, outboxAsk: true } };
    const hostBoxAsk = request.onHostBox === true ? hostBoxWrite(request.tool, request.input) : undefined;
    // Every step but handing back: talking to the person, and moving the task this turn serves (dispatch says which, `handsBack`).
    const defaultAlwaysAsk = this.askMode(request.personId ?? request.principalId, request.agentId).defaultMode === "always_ask" && !request.handsBack && !request.routineCheck && !handsBack(request.tool, request.input, undefined);
    const configuredAsk = this.needsApproval(request) || (gate === "enforce" && tierWouldAsk) || defaultAlwaysAsk || byLevel === "ask" || hostBoxAsk !== undefined || later !== undefined;
    const mustAsk = (request.gateway !== undefined && this.limits.approvalRequiredTools.includes("UseMcpTool")) || isHostCommand(request.tool) || request.local !== undefined || request.irreversible !== undefined || this.lastTaint !== undefined || request.reviewAsks !== undefined;
    // A person's own "always ask me" is theirs to lift: an operator's allow rule loosens the installation's lists, not it.
    const asks = rule?.effect === "ask" || mustAsk || defaultAlwaysAsk || (configuredAsk && rule?.effect !== "allow");
    this.lastAsks = askReasons({ ...(rule !== undefined ? { rule } : {}), hostCommand: isHostCommand(request.tool), ...(request.irreversible !== undefined ? { irreversible: request.irreversible } : {}), tainted: this.lastTaint !== undefined, ...(request.reviewAsks !== undefined ? { reviewAsks: request.reviewAsks } : {}),
      approvalList: this.needsApproval({ ...request, irreversible: undefined }) && !isHostCommand(request.tool), ...(gate === "enforce" && tierWouldAsk ? { tierEnforced: tier } : {}), ...(byLevel === "ask" && request.taskLevel !== undefined ? { levelAsks: request.taskLevel } : {}), ...(hostBoxAsk !== undefined ? { hostBoxWrite: hostBoxAsk } : {}), ...(later !== undefined ? { runLater: later.path } : {}) });
    if (defaultAlwaysAsk) this.lastAsks.unshift(EVERY_STEP_ASKS);
    // What full access never lifts: the asking person's own "always ask me" (an agent's room to act is not their consent),
    // and a command on the host itself, whose approval is its own (docs/130). A command in a folder the person connected
    // (local_run) runs under that folder's own grant, as it did.
    const keptAsk = defaultAlwaysAsk || request.tool === RUN_ON_HOST || hostBoxAsk !== undefined;
    if (fullAccess && !keptAsk && (asks || routineGrant?.allowed === false)) {
      this.lastRule = FULL_ACCESS_RULE;
      return { decision: { allow: true } };
    }
    if (!asks) {
      if (routineGrant?.allowed === true) this.lastRule = `routine-grant:${routineGrant.proof.id}`;
      // Shadow: allowed as before, and the row says a person would have been asked.
      this.lastWouldAsk = gate === "shadow" && tierWouldAsk && rule?.effect !== "allow";
      return { decision: { allow: true } };
    }
    if (request.delegated !== undefined && request.delegated.ask !== true) {
      return {
        decision: {
          allow: false,
          reason:
            `${request.tool} would need a person's approval, and a delegated engine cannot ask for one ` +
            `— nor use an approval given to ${request.agentName} for its own actions. Leave this ` +
            `call to the agent that delegated you, and say so in your result.`,
        },
      };
    }

    // A delegated engine's request is named as such, and the fingerprint follows the
    // description: consent given to the agent for its own action never covers the engine's,
    // and consent given to the engine's job never covers the agent's (docs/33).
    const described =
      request.delegated?.ask === true
        ? `[delegated engine${request.delegated.jobId !== undefined ? ` ${request.delegated.jobId}` : ""}] ${describeRequest(request)}`
        : describeRequest(request);
    // The rule that asked is on the card, so the person knows why they are being asked; so is the taint.
    const launch = request.tool === "bash" && request.shellOffline ? `[network isolated] ${described}` : described;
    const ruled = rule?.effect === "ask" ? `[rule ${rule.id}] ${launch}` : launch;
    const description = this.lastTaint !== undefined ? `${describeTaint(this.lastTaint)} ${ruled}` : ruled;
    // Refused outright, not truncated: see `tooLargeToApprove`.
    const tooLarge = tooLargeToApprove(description);
    if (tooLarge !== undefined) return { decision: { allow: false, reason: tooLarge } };

    const scope = request.inputScope;
    const inputKey = request.tool === "browser_act" && request.input.action === "type" && request.irreversible !== undefined &&
      request.delegated === undefined && scope !== undefined && scope.turnId !== "" && scope.conversation !== "" && scope.target !== ""
      ? JSON.stringify([request.agentId, request.principalId ?? "", scope]) : undefined;
    for (const [key, grant] of this.turnInputs) if (grant.expires <= this.now().getTime()) this.turnInputs.delete(key);
    if (inputKey !== undefined && !this.turnInputs.has(inputKey)) {
      if (this.turnInputs.size >= 256) this.turnInputs.delete(this.turnInputs.keys().next().value!);
      this.turnInputs.set(inputKey, { nonce: randomUUID(), expires: this.now().getTime() + SENSITIVE_INPUT_TTL_MS });
    }
    const reused = inputKey === undefined ? undefined : this.turnInputs.get(inputKey);
    // A process-local nonce also bounds unused/session/standing approvals: replay or expiry
    // cannot resurrect consent for the exact original field, not just for a second field.
    const subject = this.consentSubject(request.agentId, request.principalId);
    const actionFingerprint = fingerprintOf(subject, description + (inputKey === undefined ? "" : `\0${inputKey}\0${reused!.nonce}`));
    const fingerprint = request.returnTo ? fingerprintOf(subject, actionFingerprint + "\0" + JSON.stringify(request.returnTo)) : actionFingerprint;
    const inputGrant = inputKey === undefined ? undefined : { key: inputKey, fingerprint };

    if (reused?.id !== undefined && reused.fingerprint !== undefined && rule?.effect !== "ask" && !this.needsApproval({ ...request, irreversible: undefined }) &&
        !(gate === "enforce" && tierAsks(effect.tier))) {
      return { decision: { allow: true }, consequence: { at: this.now().toISOString(), kind: "approval-used", id: reused.id },
        inputGrant: { key: inputKey!, fingerprint: reused.fingerprint } };
    }


    const standing = this.always.get(actionFingerprint);
    if (standing && exactLocalMatch(standing, request.agentId, request.local)) {
      return {
        decision: { allow: true },
        inputGrant,
        consequence: { at: this.now().toISOString(), kind: "approval-used", id: standing.id },
      };
    }
    // A rule about this computer (INV-2394): this agent, this folder, a prefix or any command. Not on a tainted turn, whose answer is only ever "once",
    // and not where an operator's ask rule asked: an exact grant carries that rule's id in what was consented to, a folder rule was given without it.
    // So a card such a rule raised offers no "always for these words" either (see `cardOf` below): that answer would not answer it.
    const localAsk = request.local, localCommand = String(request.input.command ?? "");
    const localRule = localAsk === undefined || this.lastTaint !== undefined || rule?.effect === "ask" ? undefined
      : [...this.always.values()].find(entry => entry.rule !== undefined && entry.agentId === request.agentId && localRuleCovers(entry.rule, localAsk, localCommand));
    if (localRule !== undefined) {
      return { decision: { allow: true }, inputGrant, consequence: { at: this.now().toISOString(), kind: "approval-used", id: localRule.id, rule: localRule.description } };
    }
    const sessionGrant = this.session.get(actionFingerprint);
    if (sessionGrant && exactLocalMatch({agentId: sessionGrant.agentId, localRun: localRunOf(sessionGrant.local)}, request.agentId, request.local)) {
      return {
        decision: { allow: true },
        inputGrant,
        consequence: { at: this.now().toISOString(), kind: "approval-used", id: sessionGrant.id },
      };
    }

    // Granted earlier and not yet used. Consumed here, so the same grant cannot cover a second run.
    // A caller that waited on it passes on its own wait (approval-ending.ts).
    const waited = request.waited && this.settlements.redeem(request.waited, fingerprint), grant = this.granted.get(fingerprint, request.agentId);
    if (waited !== undefined || grant !== undefined) {
      if (grant !== undefined && (waited === undefined || waited === grant.id)) this.granted.delete(fingerprint);
      return { decision: { allow: true }, inputGrant, consequence: { at: this.now().toISOString(), kind: "approval-used", id: waited ?? grant!.id } };
    }

    // The Outbox creates the one consent for this exact draft, with its body and recipient.
    if (routineGrant && request.tool === "SendRoutineMessage") return { decision: { allow: false, reason: approvalReason(description), outboxAsk: true } };
    const existing = this.awaiting.get(fingerprint);
    if (existing !== undefined) {
      return {
        decision: {
          allow: false,
          reason: approvalReason(existing.description),
          approval: existing,
        },
      };
    }
    const chatModel = request.turnId && this.modelForTurn?.(request.agentId, request.turnId);
    const approval: PendingApproval = {
      id: randomUUID(), ...(chatModel ? { chatModel } : {}),
      fingerprint,
      agentId: request.agentId,
      agentName: request.agentName, ...(request.returnTo ? {returnTo:request.returnTo,grantFingerprint:actionFingerprint} : {}),
      ...(request.principalId !== undefined ? { principalId: request.principalId } : {}), ...(request.personId !== undefined ? { personId: request.personId } : {}),
      description,
      ...(later !== undefined ? { action: runLaterAction(later), runLater: later } : effect.action !== undefined ? { action: effect.action } : {}),
      requestedAt: this.now().toISOString(), tier, ...cardOf({ why: request.why, taskLevel: request.taskLevel, phrase: consentPhrases(request.tool, request.input), local: rule?.effect === "ask" && request.local?.kind === "run" ? { ...request.local, prefix: undefined } : request.local, askedIn: request.askedIn }),
      // A write on this computer is answered once (INV-2394), like a tainted turn's call.
      ...(this.lastTaint !== undefined || request.desktopBatch || (request.local !== undefined && request.local.kind !== "run") ? { onceOnly: true as const } : {}),
      ...(request.harnessResumes === true ? { harnessResumes: true } : {}), ...(request.turnId ? { askingTurn: request.turnId } : {}), ...(defaultAlwaysAsk && this.lastAsks.length === 1 ? { everyStep: true as const } : {}),
    };
    this.awaiting.set(fingerprint, approval);
    this.log(`waiting for a person to approve: ${description}`);
    try {
      this.onApprovalRequested?.(approval);
    } catch {
      // A notifier's failure must not change a policy decision.
    }
    return {
      decision: { allow: false, reason: approvalReason(description), approval },
      consequence: approvalRequested(approval),
    };
  }

  /**
   * Puts a confirmation in front of the person that no rule asked for (INV-861): an extension's
   * `pause_turn`. The same record and the same doors as a gated call — the card, the chat push,
   * grant and deny — so a person answers it like any other approval. The harness, not the
   * agent, continues once it is answered (`harnessResumes`). Asking twice for the same text
   * returns the one already waiting.
   */
  /** Full access as it stands for this call: on for the turn it runs in (when known) and on the agent now. */
  private fullAccessNow = (agentId: string, turnId?: string): boolean => hasFullAccess(this.agentPermissions?.(agentId, undefined)) && (turnId === undefined || hasFullAccess(this.agentPermissions?.(agentId, turnId)));

  requestConfirmation(input: { returnTo?: WorkReturn; askedIn?: string; principalId?: string | undefined; personId?: string | undefined; agentId: string; agentName: string; description: string; action?: string; why?: string;
    taskLevel?: 1 | 2 | 3 | 4 | 5; local?: LocalAsk; phrase?: Phrase; turnId?: string }): PendingApproval {
    // Its own fingerprint space: an extension's reason that happens to read like a gated call's
    // description must neither answer that call's grant nor borrow its approval.
    const fingerprint = fingerprintOf(this.consentSubject(input.agentId, input.principalId), `extension-confirmation\0${input.description}${input.returnTo ? "\0" + JSON.stringify(input.returnTo) : ""}`);
    const existing = this.awaiting.get(fingerprint);
    if (existing?.harnessResumes === true) return existing;
    const approval: PendingApproval = {
      id: randomUUID(),
      fingerprint,
      agentId: input.agentId,
      agentName: input.agentName,
      description: input.description,
      ...cardOf(input),
      requestedAt: this.now().toISOString(),
      harnessResumes: true, ...(input.returnTo ? {returnTo:input.returnTo} : {}),
      ...(input.principalId !== undefined ? { principalId: input.principalId } : {}), ...(input.personId !== undefined ? { personId: input.personId } : {}),
    };
    this.awaiting.set(fingerprint, approval);
    this.append(approvalRequested(approval));
    // Full access: allowed a tick later, once the caller recorded what waits on it; a folder is the picker's alone.
    // Not for work whose task stops before acting on the world (L1, L2): that scope is never lifted, here as for a tool call.
    const scoped = input.taskLevel !== undefined && levelAllows(input.taskLevel, "reach") === "deny";
    // Not when the asking person chose to be asked every time; connecting a folder is the person's picker's alone.
    const keptAsk = input.local?.kind === "folder" || this.askMode(input.personId ?? input.principalId, input.agentId).defaultMode === "always_ask";
    // Read as a tool call in the same turn reads it: off now is off, and on is taken from the next turn.
    if (!keptAsk && !scoped && this.fullAccessNow(input.agentId, input.turnId)) {
      this.log(`allowed on full access: ${input.description}`);
      // Asked again when the grant runs: switched off in between, it waits for a person like any other.
      setImmediate(() => { if (this.fullAccessNow(input.agentId, input.turnId)) this.grant(approval.id, FULL_ACCESS_BY); else try { this.onApprovalRequested?.(approval); } catch { /* changes no decision */ } });
      return approval;
    }
    this.log(`waiting for a person to confirm: ${input.description}`);
    try {
      this.onApprovalRequested?.(approval);
    } catch {
      // A notifier's failure must not change a policy decision.
    }
    return approval;
  }

  private needsApproval = (request: Extract<PolicyRequest, { kind: "tool" }>): boolean => listedForApproval(this.limits, request);

  // ── what a person does ──────────────────────────────────────────────────────────────

  /** Stops an agent's current turn. Idempotent, so a second click is not an error. */
  stop(agentId: string, by = "user", conversations: readonly string[] = [], through?: number): void {
    const at = this.now().toISOString(), unused = this.granted.revokeAgent(agentId);
    for (const approval of unused) this.append(endedRow(at, approval.id, { how: "withdrawn", why: "turn-stopped", by }));
    const waits = this.stops.stop(agentId, [...conversations, ...unused.flatMap(approval => approval.returnTo ? [approval.returnTo.conversation] : [])], Date.parse(at), through);
    if (waits === undefined) return;
    this.append({ at, kind: "stop", agentId, by, ...(waits.length ? { conversations: waits } : {}), ...(through !== undefined ? { through } : {}) }); this.log(`${by} stopped ${agentId}`);
  }
  waitsForPerson(agentId: string, conversation: string): boolean { return this.stops.waits(agentId, conversation); }
  personSpoke(agentId: string, conversation: string, word: PersonWord | undefined, by = "user"): void {
    if (word !== undefined && this.stops.spoke(agentId, conversation, word)) this.append({ at: this.now().toISOString(), kind: "resume", agentId, by, conversation });
  }

  /**
   * Clears a stop.
   *
   * Called when the next turn starts, not by a person: a stop applies to the turn that was running,
   * and leaving it set would silently refuse the person's *next* instruction — which reads as the
   * agent having broken rather than having been stopped.
   */
  resume(agentId: string, by = "system"): void {
    if (this.stops.resume(agentId)) this.append({ at: this.now().toISOString(), kind: "resume", agentId, by });
  }

  isStopped(agentId: string): boolean { return this.stops.has(agentId); }

  tierShadow(windowDays = 7, include: (agentId: string) => boolean = () => true, includeText = true) {
    const since = new Date(this.now().getTime() - windowDays * 24 * 60 * 60_000).toISOString();
    return { mode: this.limits.tierGate ?? "shadow", ...shadowSummary(this.shadowAsks, since, include, includeText) };
  }

  private consentSubject(agentId: string, principalId?: string): string {
    const box = this.subjectOf(agentId);
    return principalId === undefined || !this.scopeConsent?.() ? box : JSON.stringify([box, principalId]);
  }

  private noteShadowAsk(ask: { at: string; tool: string; agentId: string; request: string }): void {
    this.shadowAsks.push(ask);
    // Bounded: this is a sample for a decision, not a second log.
    if (this.shadowAsks.length > SHADOW_KEEP) this.shadowAsks.splice(0, this.shadowAsks.length - SHADOW_KEEP);
  }

  /** Everything waiting on a person, newest last. */
  pending(): PendingApproval[] { return [...this.awaiting.values()].sort((a, b) => a.requestedAt.localeCompare(b.requestedAt)); }

  /** Grants an approval once, for this session or until revoked. Unknown ids do nothing. */
  grant(id: string, by = "user", scope: "once" | "session" | "always" = "once", as: { prefix?: boolean; note?: string } = {}): boolean {
    const found = [...this.awaiting.values()].find(approval => approval.id === id);
    if (found === undefined) return false;
    // "Always" by pattern (INV-2394): the words the card offered, never wider; the person chose it on the card.
    const words = as.prefix === true && scope === "always" && found.onceOnly !== true && found.local?.kind === "run" ? found.local.prefix : undefined;
    if (words !== undefined) {
      this.awaiting.delete(found.fingerprint);
      this.setLocalRule(found.agentId, found.agentName, { kind: "prefix", folder: found.local!.folder, words }, by, id);
      this.settled(found, { how: "allowed", by, scope });
      return true;
    }
    this.awaiting.delete(found.fingerprint);
    const at = this.now().toISOString();
    if (found.onceOnly === true && scope !== "once") {
      // A tainted turn's outbound call is answered for this call and no other (INV-1309).
      this.log(`${by} asked for a ${scope} grant on a once-only approval; granted once: ${found.description}`);
      scope = "once";
    }

    if (scope === "always") {
      const grant: StandingGrant = {
        fingerprint: found.grantFingerprint ?? found.fingerprint,
        description: found.description,
        ...(found.local ? {localRun: localRunOf(found.local)} : {}),
        agentId: found.agentId,
        grantedAt: at,
        id,
        ...(found.principalId !== undefined ? { principalId: found.principalId } : {}), ...(found.personId !== undefined ? { personId: found.personId } : {}),
      };
      this.always.set(grant.fingerprint, grant);
      this.append(standingGrantEvent(grant, by));
      this.log(`${by} approved, standing until revoked: ${found.description}`);
      this.settled(found, { how: "allowed", by, scope });
      return true;
    }

    if (scope === "session") {
      this.session.set(found.grantFingerprint ?? found.fingerprint, found);
      this.append({ at, kind: "approval-granted-session", id, by });
      this.log(`${by} approved for this session: ${found.description}`);
      this.settled(found, { how: "allowed", by, scope });
      return true;
    }

    this.granted.set(found.fingerprint, found);
    this.append({ at, kind: "approval-granted", id, by, ...(as.note !== undefined ? { note: as.note } : {}) });
    this.log(`${by} approved: ${found.description}`);
    this.settled(found, { how: "allowed", by, scope });
    return true;
  }

  /** The one exit, after the ending is on the record and never before. */
  private settled(approval: PendingApproval, ending: ApprovalEnding): void {
    this.verdicts.settle(approval.id, ending.how);
    this.settlements.settle({ approval, ending });
  }

  /** The standing grants, for showing a person what holds and letting them end it. */
  standingGrants(): StandingGrant[] {
    return [...this.always.values()].sort((a, b) => a.grantedAt.localeCompare(b.grantedAt));
  }

  /**
   * A standing rule about this computer (INV-2394): commands with these first words, or any command,
   * in one connected folder, for one agent. Kept and replayed like every standing grant.
   */
  setLocalRule(agentId: string, agentName: string, rule: LocalRule, by = "user", id: string = randomUUID()): StandingGrant {
    const grant: StandingGrant = { fingerprint: localRuleFingerprint(agentId, rule), description: describeLocalRule(agentName, rule), agentId, grantedAt: this.now().toISOString(), id, rule };
    this.always.set(grant.fingerprint, grant);
    this.append({ at: grant.grantedAt, kind: "approval-granted-always", id, by, fingerprint: grant.fingerprint, description: grant.description, agentId, rule });
    this.log(`${by} set a standing rule: ${grant.description}`);
    return grant;
  }

  /** Ends every standing rule and exact grant about one connected folder for one agent: the folder was disconnected (INV-2394). */
  revokeLocal(agentId: string, folder: string, by = "user"): number {
    const about = (grant: StandingGrant) => grant.rule?.folder === folder || grant.localRun?.folder === folder;
    const ending = { how: "withdrawn", why: "wait-failed", by, reason: "Local folder disconnected" } as const;
    for (const approval of this.pending()) if (approval.agentId === agentId && approval.local?.folder === folder) this.end(approval.id, ending);
    for (const [key, a] of this.session) if (a.agentId === agentId && a.local?.folder === folder) this.session.delete(key);
    for (const a of this.granted.revokeLocal(agentId, folder)) this.append(endedRow(this.now().toISOString(), a.id, ending));
    const ended = [...this.always.values()].filter(grant => grant.agentId === agentId && about(grant));
    for (const grant of ended) this.revokeStanding(grant.fingerprint, by);
    return ended.length;
  }

  /** Ends a standing grant. The next identical action asks again. */
  revokeStanding(fingerprint: string, by = "user"): boolean {
    if (!this.always.has(fingerprint)) return false;
    this.always.delete(fingerprint);
    for (const [key, grant] of this.turnInputs) if (grant.fingerprint === fingerprint) this.turnInputs.delete(key);
    this.append({ at: this.now().toISOString(), kind: "approval-revoked", fingerprint, by });
    this.log(`${by} revoked a standing approval`);
    return true;
  }

  deny(id: string, by = "user", reason?: string): boolean { return this.end(id, { how: "refused", by, ...(reason ? { reason } : {}) }); }

  /** Ends an approval nobody allowed: refused, expired, or withdrawn with what it was for. False when it is not waiting. */
  end(id: string, ending: Unallowed): boolean {
    const found = [...this.awaiting.values()].find(approval => approval.id === id);
    if (found === undefined) return false;
    this.awaiting.delete(found.fingerprint);
    this.append(endedRow(this.now().toISOString(), id, ending));
    this.settled(found, ending);
    return true;
  }

  // ── the file ────────────────────────────────────────────────────────────────────────

  private append(event: PolicyEvent): boolean {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      // Commit consent before the permitted effect so a restart cannot reuse it.
      const line = JSON.stringify(event);
      if (appendOrg(this.path,line)) return true;
      if (event.kind === "approval-used" || event.kind === "approval-requested") appendLineDurably(this.path,line);
      else appendLine(this.path,line);
      return true;
    } catch (error) {
      // A policy decision must not fail because its log could not be written — the alternative is a
      // turn that dies over bookkeeping. But it is said loudly, because an unrecorded refusal is
      // exactly what an audit is for.
      const detail = error instanceof Error ? error.message : String(error);
      this.log(`policy: cannot write ${this.path} (${detail}); the decision stands but is unlogged`);
      return false;
    }
  }

  private replay(): void {
    const stored = controlText(this.path);
    if (stored === undefined && !existsSync(this.path)) return;
    let lines: string[];
    try {
      lines = (stored ?? readFileSync(this.path, "utf8")).split("\n").filter(line => line.trim() !== "");
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.log(`policy: cannot read ${this.path} (${detail}); starting with no remembered state`);
      return;
    }

    const byId = new Map<string, PendingApproval>();
    for (const line of lines) {
      let event: PolicyEvent;
      try {
        event = JSON.parse(line) as PolicyEvent;
      } catch {
        continue; // A torn last line costs one event, not the file.
      }
      switch (event.kind) {
        case "checked":
          if (event.callId !== undefined && event.gate !== undefined) this.verdicts.note(event.callId, event.gate);
          if (event.wouldAsk !== undefined) {
            this.noteShadowAsk({ at: event.at, tool: event.wouldAsk, agentId: event.agentId, request: event.request });
          }
          break;
        case "stop": case "resume": this.stops.replay(event); break;
        case "approval-requested": {
          const approval = approvalOfRow(event);
          byId.set(event.id, approval);
          this.awaiting.set(event.fingerprint, approval);
          break;
        }
        case "approval-granted": {
          this.verdicts.settle(event.id, "allowed");
          const approval = byId.get(event.id);
          if (approval === undefined) break;
          this.awaiting.delete(approval.fingerprint);
          this.granted.set(approval.fingerprint, approval, Date.parse(event.at));
          break;
        }
        case "approval-granted-session": {
          this.verdicts.settle(event.id, "allowed");
          // The question was answered, so it is no longer pending — but the grant
          // itself belonged to a process that has ended, so it is not rebuilt.
          const approval = byId.get(event.id);
          if (approval !== undefined) this.awaiting.delete(approval.fingerprint);
          break;
        }
        case "approval-granted-always": {
          this.verdicts.settle(event.id, "allowed");
          this.awaiting.delete(byId.get(event.id)?.fingerprint ?? event.fingerprint);
          const rule = event.rule === undefined ? undefined : localRuleOf(event.rule);
          this.always.set(event.fingerprint, standingGrantOf(event, rule, byId.get(event.id)));
          break;
        }
        case "approval-revoked":
          this.always.delete(event.fingerprint);
          break;
        case "ask-mode": this.askModes.note(event); break;
        case "approval-denied":
        case "approval-expired": case "approval-withdrawn": case "approval-used": {
          if (event.kind !== "approval-used") this.verdicts.settle(event.id, event.kind === "approval-denied" ? "refused" : event.kind === "approval-expired" ? "expired" : "withdrawn");
          const approval = byId.get(event.id);
          if (approval === undefined) break;
          this.awaiting.delete(approval.fingerprint);
          this.granted.delete(approval.fingerprint);
          break;
        }
        default:
          break;
      }
    }

    if (this.stops.size > 0 || this.awaiting.size > 0) {
      this.log(
        `policy: resumed with ${this.awaiting.size} approval(s) waiting and ` +
          `${this.stops.size} agent(s) stopped`
      );
    }
    if (!orgStream(this.path) && lines.length > COMPACT_AT) compactPolicyLog(this.path, lines, this.standingGrants(), this.log, this.askModes.restated());
  }
}

// ── describing and binding ────────────────────────────────────────────────────────────
