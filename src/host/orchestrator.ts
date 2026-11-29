import { readPause, writePause } from "../agents/pause.ts";
import { GovernanceLedger, resourceKey, routineResource } from "./work-governance.ts";
import { ResultChecks } from "./result-check-policy.ts";
import { runResultCheck } from "./result-check-runner.ts"; import { settleDelivered, settleReviews, type SettleWorld } from "./review-settle.ts";
import { requestsResultCheck } from "./task-delivery.ts";
import { taskAttentionChanged, taskWorkId } from "./task-attention.ts"; import { taskHasStanding } from "./turn-standing.ts"; import { HeardRecord } from "../agents/heard-record.ts"; import { watchPersonWord } from "./person-word.ts";
import { continueAcrossBudget, longRequestLimits } from "./long-request.ts";
import { summarizeTaskProgress } from "./task-progress.ts";
import { progressLines } from "./task-progress-view.ts";
import { WorkAttention, workStateConversation } from "../agents/work-attention.ts";
import { randomUUID } from "node:crypto";
import { auditConversation, auditCurrent, isAuditConversation } from "./audit-context.ts";
import { admitProgressMessage } from "./progress-admission.ts";
/**
 * Wires the registry, the bus, the box, and the turn loop into one runtime.
 *
 * There is deliberately no router here: which agent handles what, and when to
 * involve a teammate, is decided by the models through the messaging tools. The
 * orchestration you see at runtime is emergent, not encoded.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { bindingsOf, CommitmentLedger, describeGaps, parseCommitments, priorCommitmentsPrompt, reconcileCommitments } from "./commitments.ts";
import { finishRoutineRun, PendingAttachments, RoutineResultLedger, routineResolveMode, type DeliveryOutcome } from "./routine-resolve.ts";
import { BoxGenerations } from "./box-generation.ts";
import { writeEvalCase } from "./eval-cases.ts";
import { ownRun } from "./run-result.ts"; import { routineBlocked, routineNotStarted } from "./routine-start.ts"; import { ExceptionLedger, noteJobEnd, noteRoutineEnd, noteTurnEnd } from "./exceptions.ts";
import { learningsDir } from "./learnings.ts";
import { boxLearningsDir } from "./site-learnings.ts";
import { replyForMessage, silenceForMessage } from "./reply.ts";
import { contextTaskBlockers, isContextCommand } from "./context-recovery.ts";
import { isGoalCommand } from "./goal-mode.ts";
import { GoalLoop } from "./goal-loop.ts";
import { GoalGate } from "./goal-gate.ts";
import { isRecoveryCommand } from "./task-recovery.ts";
import { isRetryCommand } from "./retry-recovery.ts";
import { AnswerReviewer, answerReviewMode, sampledForReview, type AnswerReviewInput, type AnswerVerdict } from "./answer-review.ts"; import { judgeBooks } from "./judge-calibration.ts"; import { chargeGuest } from "./guest-turn.ts";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentBus, type BusEvent, type InboundMessage, type Lane } from "../agents/bus.ts";
import { Inbox, inboxPath } from "../agents/inbox.ts";
import { Claims, claimsPath } from "./claims.ts";
import { PendingWork, isForkChild, pendingWorkPath } from "./pending-work.ts";
import { ForkEvents, forkEventsPath } from "./fork-events.ts";
import { McpFace } from "./mcp-face.ts";
import { ModelRelay } from "./model-relay.ts";
import { DelegateSessions } from "./delegate-sessions.ts"; import { enginesCarried } from "./presets.ts";
import { EXTENSIONS_SERVER, Extensions, extensionsDir } from "./extensions.ts";
import { Effects } from "./effects.ts"; import { reminderPrompt } from "./reminders.ts";
import { Orchestrations } from "./orchestrate.ts"; import { planCards } from "./plan-cards.ts"; import { watchDependencies } from "./task-deps.ts";
import { FileVersions } from "./files.ts";
import {
  giveUpNote,
  MAX_RESUMES,
  resumePrompt,
  TurnLedger,
  turnLedgerPath,
  StepLedger,
  stepLedgerPath,
  continuationNote,
  type InterruptedTurn,
  openTurnFor,
} from "./resume.ts"; import { approvalsHolding, describeHolding, openTurnsOf } from "./approval-wait.ts"; import { OUTBOX_FILE, OutboxDrafts } from "./outbox-drafts.ts";
import { AgentRegistry, type AgentRecord } from "../agents/registry.ts"; import { permissionsInEffect } from "../agents/config-versions.ts";
import type { BoxClient } from "../box/client.ts";
import { MemoryMirror } from "./memory-mirror.ts";
import { AutoReviewer } from "./auto-review.ts";
import { SkillProvenance } from "./skill-provenance.ts";
import { HookRunner } from "./hooks.ts";
import { appendLine } from "./jsonl.ts";
import { redactDeep } from "./secret-redaction.ts";
import { NetworkEventLog } from "../egress/events.ts";
import { DEFAULT_TURN_BUDGET } from "./turn-budget.ts";
import { agentboxHome } from "../config.ts";
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import {
  type BotTemplate,
  type ReconcileResult,
  type TemplateFillIn,
  describeTemplate,
  pendingOf,
  describeBundleGaps,
  installLearnings,
  TEMPLATE_CUE,
  resolveBundleRefs,
  type BundleResolution,
  type TemplatePending,
  recipeDirFor,
  reconcile,
  renderRecipe,
  templateId,
  templateSetupCue,
  stampTemplateWrite,
  templatesEnabled,
  toolsOf,
} from "./template.ts";
import { memoryDir, skillsDir, standingRoot, workDir } from "./box-paths.ts";
import { intersectTools } from "./catalog.ts";
import { DisplayLease } from "../box/display-lease.ts";
import { AttachedBoxProvisioner, resolveBoxProvisioner, type BoxProvisioner } from "../box/provisioner.ts";
import { type BoxEntry, desktopIndexOn, tokenOf } from "../box/boxes.ts";
import { classifyBox, type BoxClass } from "../box/access.ts";
import type { ResolutionConfig, DesktopResources } from "../protocol/index.ts";
import { runTurn, TurnAborted, type TurnDeps, type TurnEvent } from "./turn.ts";
import { readHandoff, type ToolContext } from "./tools.ts";
import { JobWatch } from "./job-watch.ts"; import { ConversationState } from "./conversation-state.ts"; import { AgentFacts } from "../web/agent-facts.ts"; import { memberNow } from "../web/member-now.ts";
import { evalMode, loadConfig } from "../config.ts"; import { FallbackRuntimes, fallbackNames } from "./provider-fallback.ts"; import { setRejectionNote } from "./provider-rest.ts";
import { McpManager } from "./mcp.ts";
import { mcpServersFrom } from "./mcp-connectors.ts";
import { CapabilityLedger } from "./mcp-capabilities.ts";
import { poppyFor } from "./poppy-host.ts"; import { POPPY_TOOLS } from "./poppy-tools.ts";
import { PolicyGate } from "./policy.ts";
import { TaskStore, type Task } from "./tasks.ts";
import type { MandateWorld } from "./mandate.ts";
import { BoxError } from "../box/client.ts";
import { Receipts } from "./receipts.ts";
import { WedgeWatch } from "./wedge.ts";
import { buildAuditPrompt, manifestCommand, parseManifest } from "./audit.ts"; import { DEFAULT_REVIEWERS_PER_CLAIM, evidenceDigest, REVIEW_ACTOR, reviewRound, VerificationLedger } from "./review-dispatch.ts";
import { ALL_MCP_TOOLS, ScopeStore } from "./scopes.ts";
import { delegateEndedNote, settleDelegate } from "./engine-report.ts";
import { BundleStore } from "./bundles.ts";
import { TEACH_MAX_TOKENS, TeachRunner, parseTrace, teachingClarificationCue } from "./teach.ts";
import { SkillHistory, TeachDrafts, parseTeachingResponse, publishTeachingSkill } from "./teach-drafts.ts";
import { lazyRuleStore, RuleStore } from "./rules.ts";
import { MAIN_CONVERSATION, conversationIdFor } from "../agents/registry.ts";
import type { HostProcessDeps, HostRunner } from "./host-runner.ts";
import type { Vault } from "./vault.ts";
import type { OAuthGate } from "./oauth.ts";
import { readsExternalContent, Rememberer, summariseExchange, turnReadOutside } from "./remember.ts"; import { inboundChannel } from "./model-text.ts";
import type { HistoryEntry } from "./compaction.ts";
import { memoryRef } from "./memory.ts";
import type { PitfallSource } from "./pitfalls.ts";
import { type OrgSkillRoot, SkillCache } from "./skills.ts";
import { parseSchedule, type Schedule, type Scheduled, Scheduler } from "./schedule.ts"; import { lastPersonMessage } from "./routine-idle.ts";
import { heartbeatAgentOf, heartbeatItems, heartbeatSlug, readStanding, standingBoxDir } from "./standing.ts";
import { UsageLog } from "./usage.ts"; import type { SpendLimits } from "./spend-limits.ts"; import { PersonRecords } from "./person.ts"; import { ORG_KNOWLEDGE_FILE, OrgKnowledge } from "./org-knowledge.ts"; import { MEMORY_CONFLICTS_FILE, MemoryConflicts } from "./memory-conflicts.ts"; import { boxRegistrationModeAt } from "./installation.ts"; import { principalsPath } from "./principals.ts";
import { AcpDelegates } from "./acp-delegate.ts";
import { worktreeState } from "./worktree-state.ts";
import { CredentialChecks } from "./credential-waits.ts";
import { tracerFromEnv, type Tracer } from "./trace.ts";
import {
  createClient, effortConfig,
  describeProvider,
  summaryRuntimeFor,
  resolveProvider,
  effectiveProviderFor,
  type Effort,
  type ProviderProfile,
} from "./provider.ts";

export interface OrchestratorOptions {
  registry?: AgentRegistry;
  mandateWorld?: () => MandateWorld; // What a task's mandate is checked against before a goal continuation (INV-1457).
  client?: Anthropic;
  /** Which endpoint to talk to. Defaults to whatever the environment selects. */
  provider?: ProviderProfile;
  effort?: Effort;
  /** Connect to a running box. When false, agents run without box tools. */
  useBox?: boolean;
  starterTeam?: boolean; // whether an empty installation gets the starter team (`startsWithStarterTeam`, src/web/installation-box-here.ts); default true
  /**
   * Where the box comes from. Defaults to the environment's choice — a named URL if one
   * is set, Docker otherwise. Injectable so a deployment can supply its own, and so this
   * file no longer knows what Docker is.
   */
  boxProvisioner?: BoxProvisioner;
  /**
   * A box client to use as-is, instead of provisioning one. For tests that need a box
   * the agents can write into without Docker; a deployment uses `boxProvisioner`.
   */
  boxClient?: BoxClient;
  /** A client for an attached box, instead of dialling its endpoint. For tests with two fake boxes. */
  boxClientFor?: (entry: BoxEntry) => BoxClient | undefined;
  onTurnEvent?: (event: TurnEvent) => void;
  /**
   * Where LLM-call spans go. `null` keeps none even when AGENTBOX_TRACE_URL is set;
   * omitted reads the environment, which unset means no tracing at all.
   */
  tracer?: Tracer | null;
  onBusEvent?: (event: BusEvent) => void;
  /**
   * Where accepted-but-unstarted work is recorded, so a restart does not lose a request that was
   * already acknowledged. `null` keeps none, which is what a test that should not touch the state
   * directory wants.
   */
  inbox?: Inbox<InboundMessage> | null;
  /**
   * Where turns record that they began, so one interrupted by the process ending can be picked up.
   * `null` keeps none.
   */
  turns?: TurnLedger | null;
  /**
   * Where each turn's tool calls are checkpointed as they run (INV-774), so a restart
   * continues the turn from the call it was inside. `null` keeps none.
   */
  steps?: StepLedger | null;
  /** The relay's network event log (INV-784), for the refusal line on tool results. `null` for none. */
  networkEvents?: NetworkEventLog | null;
  /** The fork ledger (docs/32). `null` keeps none; omitted uses the default path. */
  pendingWork?: PendingWork | null;
  /** The extension layer (docs/34). `null` loads none; omitted reads ~/.agentbox/extensions. */
  extensions?: Extensions | null;
  /** Who wrote each skill. `null` keeps no record, which is what a test wants. */
  skillProvenance?: SkillProvenance | null;
  /** Lifecycle hooks (hooks.ts). `null` means none; omitted reads ~/.agentbox/hooks.json. */
  hooks?: HookRunner | null;
  /** Who has taken which piece of work. `null` keeps none. */
  claims?: Claims | null;
  /**
   * The door out of the box, when an operator built one. Absent means no host
   * execution, and — because the tool is offered only when this is present — an agent
   * never learns it might have asked.
   */
  hostRunner?: HostRunner; evalMode?: boolean; // an eval run (docs/105); absent reads AGENTBOX_EVAL
  /** The credential vault, for secrets a host command may ask for by grant. */
  vault?: Vault;
  /** The OAuth gate (INV-422), when the web server built one over the vault. */
  oauth?: OAuthGate;
  /** The team's task board. `null` keeps none, which a test that must not touch the state directory wants. */
  tasks?: TaskStore | null;
  /** The scopes registry. `null` keeps none. */
  scopes?: ScopeStore | null;
  /** The bundle store; tests pass one over a temp file. */
  bundles?: BundleStore;
  /** Operator rules; tests pass one over a temp dir. */
  rules?: RuleStore;
  /** MCP servers the agents may call. Absent reads the config file; `null` keeps none (a test that must not spawn). */
  mcp?: McpManager | null;
  /** The sandbox and egress proxy for stdio MCP servers (INV-1344); absent runs them bare. */
  hostProcess?: HostProcessDeps;
  /**
   * How an agent puts a question to the person who gave it the work. Absent means
   * there is nobody to ask — a CLI run, a test — and the tool says so plainly rather
   * than pretending a question was delivered.
   */
  askUser?: TurnDeps["askUser"];
  showUI?: TurnDeps["showUI"]; tell?: TurnDeps["tell"];
  askSecret?: TurnDeps["askSecret"];
  handOver?: TurnDeps["handOver"];
  /** Reads Feishu documents with the bot's workspace identity, where one is configured. */
  docReader?: TurnDeps["docReader"];
  /**
   * Pushes a scheduled run's report into the chat the skill named. Absent means a
   * `deliver:` is inert, which is what a CLI run and a test want — the automation still
   * runs, it just has nowhere to speak.
   */
  /**
   * A scheduled run's report, into the chat the skill named.
   *
   * `fromAgentId` says which worker is speaking, so the host can refuse a delivery into
   * a chat that belongs to a different box (INV-541): a routine in one box reporting
   * into another box's room is the cross-box leak Octop closes with an ownership check
   * on the session (`delivery.py:72-75`), and we had nothing.
   */
  /** Sends a routine's result into a chat and says whether anybody got it (INV-802). */
  deliverToChat?: (chatKey: string, text: string, fromAgentId?: string, exempt?: boolean) => Promise<DeliveryOutcome>; // exempt: needs a person, never held by the push budget (INV-1576)
  /** Questions waiting on a person in a conversation (INV-770): a goal does not continue over one. */
  pendingQuestions?: (agentId: string, conversation: string) => number;
  /**
   * A principal id as the roster shows it, so an operator rule can be written about a
   * person by name (INV-156). Absent leaves rules id-only, which still works.
   */
  principalName?: (principalId: string) => string | undefined;
  /** Every door identity a principal speaks from (INV-754): how a Feishu write can add the person who asked. */
  principalIdentities?: (principalId: string) => readonly string[] | undefined;
}

/** A newer version of an already-imported template arrived without `update` (INV-411). */
export class TemplateVersionConflict extends Error {}

/** The heartbeat cadence (INV-777). Parsed once; the text is ours, so a problem is a bug. */
const HEARTBEAT_SCHEDULE: Schedule = (() => {
  const parsed = parseSchedule("@every 30m");
  if ("problem" in parsed) throw new Error(parsed.problem);
  return parsed.schedule;
})();

export class Orchestrator {
  readonly registry: AgentRegistry;
  readonly bus: AgentBus;
  /** The installation's default client. Replaced whole by `setDefaultProvider`, never mutated. */
  private client: Anthropic;
  /** The installation's own box, once connected. Kept as the default so one-box callers read as before. */
  private box: BoxClient | undefined;
  /**
   * Every connected box by id (docs/30). The own box is in here too, under `registry.box.id`;
   * an agent reaches exactly one of these, the one its profile names.
   */
  private readonly boxClients = new Map<string, BoxClient>(); private readonly boxConnectionErrors = new Map<string, string>();
  private readonly desktopResources = new Map<string, DesktopResources>();
  private readonly resolutions = new Map<string, ResolutionConfig | undefined>(); private readonly boxEngines = new Map<string, readonly string[] | undefined>(); // what each image carries (INV-2359)
  private readonly boxAccesses = new Map<string, BoxClass>();
  /** One skills directory per box; the prompt shows an agent its own box's. */
  private readonly skillCaches = new Map<string, SkillCache>();
  turnOpening: (agentId: string, inbound: readonly InboundMessage[]) => Promise<void> = async () => {}; // set by attachOrgSkills (INV-2222), as the three below
  orgSkillRoot: (boxId: string) => OrgSkillRoot | undefined = () => undefined; boxConnected: (boxId: string) => void = () => {}; busNoted: (event: BusEvent) => void = () => {};
  private readonly memoryMirror: MemoryMirror;

  /** Pushes an agent's standing files to its box after a person edited them on the host (INV-777). */
  syncStanding(agentId: string): Promise<unknown> {
    return this.memoryMirror.sync(agentId);
  }

  /**
   * The built-in heartbeat routine per agent (INV-777): every 30 minutes, the checklist in its
   * HEARTBEAT.md. An agent whose list has no unchecked item is not due at all — an empty
   * checklist starts no turn, rather than a turn that finds nothing to do.
   */
  private heartbeats(): Scheduled[] {
    const out: Scheduled[] = [];
    for (const agent of this.registry.list()) {
      let text: string;
      try {
        text = readStanding(this.registry.dirFor(agent.id), agent.profile.name)["HEARTBEAT.md"];
      } catch {
        continue;
      }
      if (heartbeatItems(text).length === 0) continue;
      out.push({
        slug: heartbeatSlug(agent.id),
        name: `${agent.profile.name}'s heartbeat`,
        path: `${standingBoxDir(agent.id, standingRoot(this.boxEntryOf(agent.id)))}/HEARTBEAT.md`,
        schedule: HEARTBEAT_SCHEDULE,
        runAs: agent.id,
        boxId: this.registry.boxOf(agent.id).id,
      });
    }
    return out;
  }
  readonly skillProvenance: SkillProvenance;
  readonly hooks: HookRunner | undefined;
  /** The commands turns let go of past their foreground window (INV-1461); their end wakes the agent on the background lane. */
  readonly governance: GovernanceLedger;
  readonly resultChecks = new ResultChecks(join(agentboxHome(), "result-checks.jsonl"));
  readonly verifications = new VerificationLedger(join(agentboxHome(), "verifications.jsonl")); // what each reviewer found, by claim and evidence digest (INV-1614)
  /** The host's one record of each person (INV-1653); every turn reads it, the judge's kept preferences feed it, Settings → Mine edits it. The name reader is wired by the server, which knows the principals. */
  readonly people = new PersonRecords(join(agentboxHome(), "people.jsonl")); personName?: (principalId: string) => string | undefined;
  /** The organisation's knowledge, L1 (INV-1726): replayed now, read by member turns, never written on a personal installation. The server replaces `mode` with the desktop-aware reading. */
  readonly orgKnowledge = new OrgKnowledge(join(agentboxHome(), ORG_KNOWLEDGE_FILE), { mode: () => boxRegistrationModeAt(principalsPath(), false), boxes: () => this.registry }); readonly conflicts = new MemoryConflicts(join(agentboxHome(), MEMORY_CONFLICTS_FILE)); readonly outboxDrafts = new OutboxDrafts(join(agentboxHome(), OUTBOX_FILE)); // pairs that disagree across layers (INV-1732); what waits for the person before it goes out (INV-1739)
  renderPerson(principalId: string | undefined): string | undefined { return this.people.render(principalId ?? this.people.operator, principalId === undefined ? "the operator" : (this.personName?.(principalId) ?? "the person")); }
  readonly generations = new BoxGenerations(line => console.error(`[box] ${line}`)); // which incarnation of each box a slow callback belongs to (INV-1476); bumped on every (re)connect
  readonly agentFacts = new AgentFacts(new ConversationState(join(agentboxHome(), "conversation-state.jsonl")), { working: id => this.bus.isActive(id), now: id => memberNow(this.registry, this.bus, id) }); // the four facts a sidebar row is drawn from (INV-1625); what waits is the person's own list, read per request (INV-2350)
  readonly exceptions = new ExceptionLedger(join(agentboxHome(), "exceptions.jsonl"), { taskOf: (agentId, conversation) => this.bus.workAttention?.get(agentId,conversation)?.taskId }); readonly jobWatch = new JobWatch({ observed: (job,end) => { if (end.exit_code !== undefined || end.interrupted) this.pendingWork?.commit((this.pendingWork?.open() ?? []).filter(row => row.kind === "command" && row.child === job.jobId && row.workId === job.work?.id).map(row => ({id:row.id,how:"unknown" as const,why:"Process exit observed; business result not verified"}))); }, isCancelled: id => !!this.bus.workAttention?.cancelled(id), started: job => { if (job.work) this.bus.workAttention?.hold(job.work, job.jobId); }, released: job => { if (job.work) this.bus.workAttention?.release(job.work, job.jobId); }, box: () => this.boxClient(), log: line => console.error(`[jobs] ${line}`), ended: (job, end) => noteJobEnd(this.exceptions, job, end), wake: (agentId, conversation, text, work) => this.prompt(agentId, text, undefined, { conversation, work, steerable: false, lane: "background", synthetic: true, origin: "host:jobs" }).then(() => undefined), generation: agentId => this.generations.current(this.registry.boxOf(agentId).id) });
  /**
   * Agents whose current turn is installing a template, by the template's id (docs/29 §5.3).
   * Set around the setup prompt and cleared after it, never by the agent.
   */
  private readonly templateSetups = new Map<string, string>();
  private resolution: ResolutionConfig | undefined;
  /** What kind of box the connected box is; see docs/18. */
  private boxAccess: BoxClass | undefined;
  /**
   * One lease for the whole process, not one per conversation. The display is a
   * property of the box, so scoping this per agent or per turn would let two
   * agents each believe they held it.
   */
  private readonly display = new DisplayLease();
  /** Poppy (docs/poppy.md), when this host has it on: its manager, and the WebFetch that carries its headers. */
  readonly poppy = poppyFor(process.env, agentboxHome(), line => console.error(`[poppy] ${line}`));
  /** Desktops already brought up, so each is started once per process. */
  /** `boxId:index` — two boxes each have a desktop 1. */
  private readonly startingDisplays = new Map<string, Promise<number | undefined>>();
  private desktopStarts = 0;
  private readonly desktopStartWaiters: (() => void)[] = [];
  /**
   * What every turn cost, appended as it happens.
   *
   * One per process rather than per turn: the sequence numbers a collector reads by have to be
   * monotonic across the whole file, and two logs would produce two sequences.
   */
  readonly usage = new UsageLog(); spendLimits?: SpendLimits; // each agent's spend lines, set by the web server that owns the pauses (INV-1615)

  /**
   * Decides whether a turn may spend, continue, or run a given action.
   *
   * One per process, like the usage log, and for a related reason: its record is append-only and a
   * second instance would interleave two views of the same state. Given the usage log as its
   * spend source, so the budget is measured against what was actually billed rather than an
   * estimate.
   */
  readonly policy = new PolicyGate({
    boxOf: agentId => {
      try {
        return this.registry.boxOf(agentId).id;
      } catch {
        return agentId;
      }
    },
    spendUnavailable: () => this.usage.unavailable(),
    egressAllow: agentId => { try { return this.bundles.forBox(this.registry.boxOf(agentId))?.egressHosts ?? []; } catch { return []; } },
    spentSince: sinceMs => {
      const totals = this.usage.totalsSince(sinceMs);
      return (
        totals.inputTokens +
        totals.outputTokens +
        totals.cacheReadTokens +
        totals.cacheWriteTokens
      );
    },
    spentSincePrincipal: (sinceMs, principalId) =>
      this.usage.spentSincePrincipal(sinceMs, principalId),
    spentSinceAgent: (sinceMs, agentId) => this.usage.spentSinceAgent(sinceMs, agentId),
    log: line => console.error(`[policy] ${line}`),
    rules: lazyRuleStore(() => this.rules),
  });

  /**
   * The installation's default provider. A turn takes `runtimeForAgent` once when it starts and
   * keeps that pair for every round, so a swap here (INV-1268) reaches the next turn and never a
   * running one; everything else that reads it does so per call.
   */
  get provider(): ProviderProfile {
    return this.defaultProvider;
  }
  private defaultProvider: ProviderProfile;
  /** The summary-side pair for the default provider: the Rememberer reads it through getters. */
  private remembererRuntime: { client: Anthropic; profile: ProviderProfile };
  /** Where LLM-call spans go (trace.ts); undefined when no collector is configured. */
  private readonly tracer: Tracer | undefined;

  /**
   * The team's task board. One per process, like the usage log: its file is
   * replay-and-compact and a second writer would interleave two views of the board.
   */
  readonly tasks: TaskStore | undefined;
  /** The continuation loop of goal mode (INV-770); absent without a task board. */
  readonly goalLoop: GoalLoop | undefined;
  /** The completion gate of goal mode (INV-771); absent without a task board. */
  readonly goalGate: GoalGate | undefined;
  readonly scopes: ScopeStore | undefined;
  /** Bundles attached to boxes (INV-420). */
  readonly bundles: BundleStore;
  readonly teachDrafts = new TeachDrafts(join(agentboxHome(), "skills-drafts"), new SkillHistory(join(agentboxHome(), "skill-history")), boxId => skillsDir(this.registry.boxById(boxId)));
  /** What routines committed to and whether anything holds it (INV-528). */
  readonly commitments = new CommitmentLedger(join(agentboxHome(), "commitments.jsonl"));
  /** Every routine run's result, delivered or not (INV-776). */
  readonly routineResults = new RoutineResultLedger(join(agentboxHome(), "routine-results.jsonl"));
  /** Results waiting to ride along with the next reply in their chat (`attach_next`, INV-776). */
  readonly routineAttachments = new PendingAttachments();
  /**
   * What was decided, written when it was decided (INV-551).
   *
   * Read back when somebody asks an agent why — on a work item, in a chat, months later.
   * Its own file because transcripts are compacted and task history is capped, and a
   * receipt has to outlive both.
   */
  readonly receipts = new Receipts(join(agentboxHome(), "receipts.jsonl"));
  /** Which boxes are answering, and which are up but stuck (INV-135). */
  readonly wedge = new WedgeWatch();
  /** Turns a queued demonstration into a teaching turn (INV-406). */
  private readonly teachRunner = new TeachRunner({
    agentById: (boxId, agentId) => {
      const record = this.registry.tryGet(agentId);
      return record === undefined || (record.profile.boxId ?? this.registry.box.id) !== boxId
        ? undefined : { id: record.id, name: record.profile.name };
    },
    generate: (agentId, text, caller) => this.generateTeachingDraft(agentId, text, caller),
    drafts: this.teachDrafts,
    log: line => console.error(`[teach] ${line}`),
  });
  /** Operator rules (INV-427); reloaded with the config, audited into the policy log. */
  readonly rules: RuleStore;

  /**
   * Reads Feishu documents with the bot's workspace identity. A field rather than an
   * option because the server learns whether a Feishu app is configured while wiring
   * channels, after this object exists.
   */
  docReader: TurnDeps["docReader"];
  /**
   * Picks the document reader for a conversation — every door app in turn, the conversation's
   * own door first (INV-871). Set by the web server, which knows the doors; absent means `docReader`.
   */
  docReaderFor: ((conversation: string) => TurnDeps["docReader"] | undefined) | undefined;

  /**
   * The tools other people wrote, if an operator configured any.
   *
   * One per process like the other stores: each server is a child process, and two
   * managers would mean two of every bridge for no gain.
   */
  readonly mcp: McpManager;
  /** Whether `mcp` was built from config.json, and so can be rebuilt from it. */
  private readonly mcpFromConfig: boolean;

  /**
   * Re-reads `mcpServers` from config.json and applies the difference (R36). Undefined when
   * the manager was injected rather than read from config — a test's, or nobody's.
   */
  reloadMcp(): { started: string[]; stopped: string[]; kept: string[] } | undefined {
    if (!this.mcpFromConfig) return undefined;
    const revoked = this.mcpFace.revokeAll("MCP servers reloaded");
    if (revoked > 0) console.error(`[mcp-face] ${revoked} route(s) revoked by the reload`);
    return this.mcp.reload(mcpServersFrom(loadConfig(line => console.error(`[config] ${line}`))));
  }

  /**
   * Loads (or reloads) every extension file and installs their tools as the in-process `ext`
   * server (docs/34). Routes minted against the old tool list die with it, as on an MCP reload.
   */
  async reloadExtensions(): Promise<import("./extensions.ts").ExtensionsLoad | undefined> {
    if (this.extensions === undefined) return undefined;
    const revoked = this.mcpFace.revokeAll("extensions reloaded");
    if (revoked > 0) console.error(`[mcp-face] ${revoked} route(s) revoked by the extensions reload`);
    const result = await this.extensions.load();
    this.mcp.setVirtual(this.extensions.server());
    return result;
  }

  /**
   * Skill directories beyond the box's own, in the order config lists them (R26). Read per
   * refresh — at most every few seconds per box — so an edit to config.json applies without
   * a restart, like the skills themselves.
   */
  private skillRoots(): readonly string[] {
    return loadConfig(() => {}).skillRoots ?? [];
  }

  /** Begin/end per turn. A begin with no end is a turn the process died underneath. */
  readonly turns: TurnLedger | undefined;
  readonly steps: StepLedger | undefined;
  private readonly networkEvents: NetworkEventLog | undefined;
  readonly pendingWork: PendingWork | undefined;
  /** Engines kept alive as sessions (docs/81). */
  readonly acpDelegates: AcpDelegates;
  /** The MCP face (docs/33): per-job routes a delegated engine calls the host's MCP tools through. */
  readonly mcpFace: McpFace;
  /** The model relay (docs/11 round three): delegated engines' model traffic, keyless in the box. */
  readonly modelRelay: ModelRelay;
  readonly delegateSessions: DelegateSessions;
  /** The extension layer (docs/34): tools and listeners from ~/.agentbox/extensions, hot-reloadable. */
  readonly extensions: Extensions | undefined;
  /** Acts on what tool results ask for — pause for a person, background jobs, reminders (INV-861). */
  readonly effects: Effects | undefined;
  /** Fan-out plans (INV-862): one sub-agent per item, run behind the turn, resumable. */
  readonly orchestrations: Orchestrations | undefined;

  /**
   * Turns parked on a person's approval when the process died (INV-774), by approval id.
   * Continued from that step when the answer arrives, from whichever door it comes.
   */
  private readonly parked = new Map<string, InterruptedTurn>();

  /**
   * What each agent last saw each shared file as.
   *
   * One per orchestrator, because the whole point is that it spans agents: they share one work
   * directory as one uid, and two of them writing one file is a lost update with nothing else in
   * the system able to see it.
   */
  private readonly files = new FileVersions();

  /**
   * Who has taken which piece of work.
   *
   * Durable, because the point is surviving the process: in memory it would answer the easy half of
   * the question and fail at a restart, which is exactly when two agents are most likely to pick up
   * the same thing.
   */
  private readonly claims: Claims;

  /**
   * Notices what a conversation taught, after the fact.
   *
   * Given the summariser's profile rather than the agent's: taking notes is the cheapest work in the
   * system and should be billed accordingly.
   */
  private readonly rememberer: Rememberer;

  /** Authority and attribution belong to this execution, including work across awaits. */
  private readonly executionCaller = new AsyncLocalStorage<{ agentId: string; caller?: { userId: string } }>();

  private callerFor(agentId: string): { userId: string } | undefined {
    const execution = this.executionCaller.getStore();
    return execution?.agentId === agentId ? execution.caller : undefined;
  }

  /**
   * Skills as they were last read from the box.
   *
   * Cached because a prompt is built once per turn and reading them is a listing plus a read per
   * skill; four agents waking at once should not produce four scans of the same directory.
   */
  readonly skills = new SkillCache(() => this.box, () => this.skillRoots(), undefined, undefined, () => skillsDir(this.registry.defaultBox()), () => this.orgSkillRoot(this.registry.box.id));

  /** The skills directory of one box, read at most every few seconds like the own box's. */
  skillsFor(boxId: string): SkillCache {
    if (boxId === this.registry.box.id) return this.skills;
    let cache = this.skillCaches.get(boxId);
    if (cache === undefined) {
      cache = new SkillCache(() => this.boxClients.get(boxId), () => this.skillRoots(), undefined, undefined, () => skillsDir(this.registry.boxById(boxId)), () => this.orgSkillRoot(boxId));
      this.skillCaches.set(boxId, cache);
    }
    return cache;
  }

  /** Every box's skills, each tagged with where it lives — what the scheduler unions over. */
  private async skillsEverywhere(): Promise<{ boxId: string; skills: import("./skills.ts").Skill[] }[]> {
    const out: { boxId: string; skills: import("./skills.ts").Skill[] }[] = [];
    for (const entry of this.registry.listBoxes()) {
      if (!this.boxClients.has(entry.id)) continue;
      const { skills } = await this.skillsFor(entry.id).refresh();
      out.push({ boxId: entry.id, skills });
    }
    return out;
  }

  /**
   * Fires skills that carry a schedule.
   *
   * Started by whoever runs the orchestrator rather than in the constructor: a CLI invocation that
   * asks one question should not begin running someone's automations as a side effect.
   */
  /** The routines that fire on a webhook, for the page that shows their URLs. */
  async webhookRoutines(): Promise<readonly { boxId?: string; slug: string; name: string }[]> {
    const everywhere = await this.skillsEverywhere();
    return everywhere.flatMap(({ boxId, skills }) =>
      skills.filter(skill => skill.webhook === true).map(skill => ({ boxId, slug: skill.slug, name: skill.name }))
    );
  }

  /**
   * What an agent's work needs in credentials and which are here (INV-1666): asked before a task, a
   * routine or a template's setup starts. The world is read fresh on each ask — the vault, the MCP
   * servers and doors, the box's bundles — so a credential that just landed counts at once.
   */
  readonly credentials = new CredentialChecks({
    agent: idOrName => {
      const record = this.registry.tryGet(idOrName) ?? this.registry.list().find(entry => entry.profile.name === idOrName);
      if (record === undefined) return undefined;
      const box = this.registry.boxOf(record.id);
      return { id: record.id, name: record.profile.name, boxId: box.id, ...(record.profile.tools !== undefined ? { tools: record.profile.tools } : {}), bundles: this.bundles.refsFor(box) };
    },
    skillsIn: boxId => this.skillsFor(boxId ?? this.registry.box.id).current().skills,
    world: agent => ({
      secrets: this.options.vault?.list() ?? [],
      servers: this.mcp.statuses().map(status => status.name),
      env: process.env,
      connected: ["browser"],
      bundleGrants: id => { const box = this.registry.boxById(agent.boxId); return box !== undefined && this.bundles.grantsSecret(box, id); },
    }),
  });

  readonly scheduler = new Scheduler({
    allowed: skill => !this.governance.revoked(routineResource(skill)),
    precheck: async (skill, agent) => this.credentials.forRoutine(skill, agent), // skipped and held with missing_credentials (INV-1666)
    idle: { lastPersonAt: boxId => lastPersonMessage(this.bus.heard, this.registry.agentsIn(boxId ?? this.registry.box.id).map(agent => agent.id)) }, spentSinceAgent: (sinceMs, agentId) => this.usage.spentSinceAgent(sinceMs, agentId), workDirOf: agent => workDir(this.registry.tryGet(agent) !== undefined ? this.boxEntryOf(agent) : undefined), // the run's prompt names its box's (INV-1737)
    due: async () => {
      const everywhere = await this.skillsEverywhere();
      return [...this.heartbeats(), ...everywhere.flatMap(({ boxId, skills }) => skills
        .filter(skill => skill.schedule !== undefined)
        .map(skill => ({
          boxId,
          slug: skill.slug,
          name: skill.name,
          path: skill.path,
          schedule: skill.schedule!,
          ...(skill.runAs !== undefined ? { runAs: skill.runAs } : {}),
          ...(skill.timezone !== undefined ? { timezone: skill.timezone } : {}),
          ...(skill.deliver !== undefined ? { deliver: skill.deliver } : {}),
          ...(skill.deliverWhen !== undefined ? { deliverWhen: skill.deliverWhen } : {}),
          ...(skill.authoredBy !== undefined ? { authoredBy: skill.authoredBy } : {}),
          ...(skill.because !== undefined ? { because: skill.because } : {}),
          ...(skill.paused === true ? { paused: true } : {}), ...(skill.whenIdle !== undefined ? { whenIdle: skill.whenIdle } : {}),
          ...(skill.mode !== undefined ? { mode: skill.mode } : {}),
          ...(skill.allowedTools !== undefined ? { allowedTools: skill.allowedTools } : {}),
        })))];
    },
    hooked: async () => {
      const everywhere = await this.skillsEverywhere();
      return everywhere.flatMap(({ boxId, skills }) => skills
        .filter(skill => skill.webhook === true)
        .map(skill => ({
          boxId,
          slug: skill.slug,
          name: skill.name,
          path: skill.path,
          ...(skill.runAs !== undefined ? { runAs: skill.runAs } : {}),
          ...(skill.deliver !== undefined ? { deliver: skill.deliver } : {}),
          ...(skill.deliverWhen !== undefined ? { deliverWhen: skill.deliverWhen } : {}),
          ...(skill.authoredBy !== undefined ? { authoredBy: skill.authoredBy } : {}),
          ...(skill.because !== undefined ? { because: skill.because } : {}),
          ...(skill.paused === true ? { paused: true } : {}),
          ...(skill.mode !== undefined ? { mode: skill.mode } : {}),
          ...(skill.allowedTools !== undefined ? { allowedTools: skill.allowedTools } : {}),
        })));
    },
    listeners: async () => {
      const everywhere = await this.skillsEverywhere();
      return everywhere.flatMap(({ boxId, skills }) => skills
        .filter(skill => skill.listener !== undefined)
        .map(skill => ({
          boxId,
          slug: skill.slug,
          name: skill.name,
          path: skill.path,
          match: skill.listener!.match, ...(skill.listener!.chat !== undefined ? { chat: skill.listener!.chat } : {}),
          ...(skill.runAs !== undefined ? { runAs: skill.runAs } : {}),
          ...(skill.paused === true ? { paused: true } : {}),
          ...(skill.mode !== undefined ? { mode: skill.mode } : {}),
          ...(skill.allowedTools !== undefined ? { allowedTools: skill.allowedTools } : {}),
        })));
    },
    observed: (slug, would) => this.policy.notifyObserved(slug, would), finished: (skill, agent, result, reason) => noteRoutineEnd(this.exceptions, skill.slug, agent, result, reason), // The observe-mode audit row (INV-1458); every run's end on the exception list (INV-1741).
    busy: (skill, agent) => { const record = this.registry.resolve(agent); return routineBlocked(this.bus, record.id, skill.deliver !== undefined ? conversationIdFor(skill.deliver) : MAIN_CONVERSATION, record.profile.name); },
    priorCommitments: slug => priorCommitmentsPrompt(this.commitments.lastFor(slug), this.tasks?.list() ?? []),
    run: async (agent, prompt, deliver, slug, toolScope, deliverWhen, identity, origin) => {
      const scope = { ...(toolScope !== undefined ? { toolScope } : {}), ...(origin !== undefined ? { origin } : {}) }; // origin: a member's reminder, the host's words and not a person's (INV-1878)
      // The run is the turns its own message set off (INV-2153): their ends and their tokens, never "this agent since then".
      const messageId = randomUUID(), own = () => ownRun(this.turns, this.usage, messageId);
      if (deliver === undefined) {
        await this.prompt(agent, prompt, undefined, { steerable: false, lane: "background", synthetic: true, messageId, ...scope }); // model-text: routine
        const ran = this.registry.resolve(agent); return routineNotStarted(this.bus, ran.id, MAIN_CONVERSATION, prompt, ran.profile.name) ?? own();
      }
      const conversation = conversationIdFor(deliver);
      const record = this.registry.resolve(agent);
      const agentId = record.id;
      const stamp = this.generations.stamp(this.registry.boxOf(agentId).id);
      // Taken before the turn: "what it said" is everything past this point — the channel path's mark, and why a reply survives a restart.
      const before = this.registry.readTranscript(agentId, conversation).length;
      await this.prompt(agent, prompt, undefined, {
        steerable: false,
        lane: "background",
        synthetic: true, // model-text: routine
        conversation, messageId,
        ...scope,
      });
      await this.settle(); const unstarted = origin !== undefined ? undefined : routineNotStarted(this.bus, agentId, conversation, prompt, record.profile.name); if (unstarted !== undefined) return unstarted;
      const said = this.replySince(agentId, before, conversation).trim();
      const ended = own(), result = ended.result;
      // The box was reconnected under the run (INV-1476): its result is the old incarnation's and is not delivered.
      if (this.generations.stale(stamp, `routine ${slug ?? identity ?? "ad-hoc"} delivery`)) return ended;
      // Execute is over. What it said is written down and a resolve step decides whether the chat hears it (INV-776).
      await finishRoutineRun(
        {
          slug: slug ?? identity ?? "ad-hoc",
          result,
          agentId,
          agentName: record.profile.name,
          deliver,
          ...(deliverWhen !== undefined ? { deliverWhen } : {}),
          said,
          ...(this.silenceSince(agentId, before, conversation) ?? {}),
        },
        {
          ledger: this.routineResults,
          recentChat: (chatKey, count) => this.recentChatLines(agentId, conversationIdFor(chatKey), count),
          // No door configured is not a delivery: the result stays retryable.
          deliverToChat: async (chatKey, text, fromAgentId) =>
            this.options.deliverToChat === undefined
              ? { delivered: false, why: "no chat door is configured" }
              : this.options.deliverToChat(chatKey, text, fromAgentId),
          attachNext: (chatKey, text) => this.routineAttachments.add(chatKey, text),
          mode: routineResolveMode(),
          ask: question => this.askCheaply(record, question, "review"),
          ...(slug !== undefined ? { reconcile: async () => this.reconcileRoutineCommitments(slug, agent, agentId, conversation, said) } : {}),
          log: line => console.error(`[routine] ${line}`),
        }
      );
      return ended;
    },
    // A waiting webhook: the same turn, but the caller is told what came of it — its own reply, not whatever the main chat said meanwhile (INV-2153).
    runAndSay: async (agent, prompt, toolScope) => {
      const agentId = this.registry.resolve(agent).id, messageId = randomUUID();
      await this.prompt(agent, prompt, undefined, { steerable: false, lane: "background", synthetic: true, messageId, ...(toolScope !== undefined ? { toolScope } : {}) }); // model-text: routine
      await this.settle(); const unstarted = routineNotStarted(this.bus, agentId, MAIN_CONVERSATION, prompt, this.registry.resolve(agent).profile.name); if (unstarted !== undefined) return unstarted;
      return { said: this.replyForMessage(agentId, messageId).trim(), ...ownRun(this.turns, this.usage, messageId) };
    },
    // A skill runs on the box its file is in, as that box's first agent; the installation's first agent only when the box has none.
    defaultAgent: boxId =>
      (boxId !== undefined ? this.registry.agentsIn(boxId)[0]?.id : undefined) ?? this.registry.list()[0]?.id,
    // A heartbeat is the agent's own routine — its HEARTBEAT.md — so it runs as that agent, as a skill runs as its writer.
    writerOf: slug => {
      const owner = heartbeatAgentOf(slug);
      if (owner === undefined) return this.skillProvenance.writerOf(slug);
      const agent = this.registry.tryGet(owner);
      return agent === undefined ? undefined : { agentId: agent.id, agentName: agent.profile.name };
    },
    // So the scheduler can tell "agent: Ada" from "agent: <somebody else>" — the gate it applies to a name that came out of a writable file.
    resolveAgent: name => {
      try {
        return this.registry.resolve(name).id;
      } catch {
        return undefined;
      }
    },
    log: line => console.error(`[schedule] ${line}`),
  });

  /** Tasks whose audit turn is in flight, so an invalidation writing review again does not loop. */
  private readonly auditing = new Set<string>();

  /**
   * The auto-audit: a task landing in review with an agent reviewer wakes that
   * reviewer on an audit turn. The reviewer moves the task itself (the board's
   * review gate is what makes its acceptance mean something); the harness's part
   * is the workspace snapshot around the turn — a review that changed the work is
   * void, said on the task rather than silently accepted.
   */
  /** Board movements this system has already learned something from, so it asks once. */
  private readonly learnedFrom = new Set<string>();

  /**
   * Three of the four pitfall sources, all of them board movements the harness saw.
   *
   * Keyed by task and change time rather than by task alone: a task can be sent back
   * twice for different reasons, and the second one is worth the same as the first.
   */
  private maybeLearnFrom(task: Task): void {
    const last = task.history[task.history.length - 1];
    if (last === undefined || task.assigneeId === undefined) return;

    const source: PitfallSource | undefined =
      last.coerced === true
        ? "self-accept-refused"
        : task.status === "blocked" && last.by === task.assigneeId
          ? "blocked"
          : task.status === "doing" &&
              task.reviewerId !== undefined &&
              last.by === task.reviewerId
            ? "audit-returned"
            : undefined;
    // Nothing to learn from an ordinary move — and specifically not from the channel's
    // own failure path, which parks tasks as blocked when a turn threw: that is the
    // machinery breaking, not the work teaching.
    if (source === undefined) return;
    const key = `${task.id}:${last.at}`;
    if (this.learnedFrom.has(key)) return;
    this.learnedFrom.add(key);

    // The note is the whole of what was recorded about the failure. Without one there is
    // nothing to distil — asking a model to explain a status change it cannot see would
    // produce exactly the invented hazard this is built to avoid.
    const detail = last.note;
    if (detail === undefined || detail.trim() === "") return;

    void this.rememberer
      .recordPitfall({
        agentId: task.assigneeId,
        source,
        attempt: task.description ?? task.title,
        detail,
        ...(this.callerFor(task.assigneeId)?.userId !== undefined
          ? { principal: this.callerFor(task.assigneeId)!.userId! }
          : {}),
      })
      .catch(() => {}); // Already logged inside; a failure to take notes is not the person's problem.
  }

  /** Whether a tool's result is outside content that keeps its exchange out of memory (INV-894). */
  private readsExternalContent(tool: string): boolean {
    return readsExternalContent(tool) || this.mcp.pollutesMemory(tool);
  }

  private maybeAudit(task: Task): void {
    if (task.status !== "review" || !requestsResultCheck(task.history.at(-1)) || !this.tasks || this.auditing.has(task.id)) return;
    this.auditing.add(task.id);
    void runResultCheck(task, {
      checks: this.resultChecks, verifications: this.verifications, tasks: this.tasks,
      candidates: () => this.registry.list().filter(agent => !task.assigneeId || this.registry.boxOf(agent.id).id === this.registry.boxOf(task.assigneeId).id).map(agent => agent.id), nameOf: id => this.registry.tryGet(id)?.profile.name ?? id, isAgent: id => this.registry.has(id),
      read: async (current, path) => { const box = current.assigneeId ? this.boxFor(current.assigneeId) : undefined; if (!box) throw new Error("No computer is available for this check"); const file = await box.downloadFile(path); const bytes = Buffer.from(file.base64, "base64"); if (bytes.length !== file.size || bytes.length > 10 * 1024 * 1024) throw new Error("Incomplete or oversized file bytes"); return bytes; },
      ask: async (reviewerId, prompt, audit, conversation) => { const messageId = randomUUID(); await this.prompt(reviewerId, prompt, undefined, { audit, conversation, messageId, steerable: false, lane: "background", origin: "host:audit" }); return this.replyForMessage(reviewerId, messageId, conversation); },
      log: line => console.error(`[check] ${line}`),
    }).catch(error => console.error(`[check] ${task.id}: ${error instanceof Error ? error.message : String(error)}`)).finally(() => this.auditing.delete(task.id));
  }

  /** What the settle rule reads (INV-1904): the board, who is an agent, whether a check of the result runs. The board sweep calls settleReviews, hourly and at start. */
  settleWorld(): SettleWorld { return { board: this.tasks ?? { get: () => undefined, list: () => [] }, isAgent: id => this.registry.has(id), checking: task => this.auditing.has(task.id), checks: this.resultChecks }; }
  settleReviews(now = new Date()): string[] { return this.tasks ? settleReviews(this.tasks, this.settleWorld(), now) : []; }
  /** The box workspace as path→hash, or undefined when there is no box to ask. */
  private async workspaceManifest(): Promise<Map<string, string> | undefined> {
    if (this.box === undefined) return undefined;
    try {
      const result = await this.box.exec(manifestCommand(workDir(this.registry.defaultBox())), { // the box this.box is (INV-1737)
        timeoutMs: 60_000,
        actor: "host:audit-manifest",
      });
      return parseManifest(result.stdout ?? "");
    } catch (error) {
      // No manifest means integrity simply is not checked this time — the audit
      // still runs; a broken find must not block review. The reason is still worth
      // having: "integrity was not checked" and "integrity was checked and passed"
      // read the same in a review that does not say which happened.
      console.error(
        `[audit] no workspace manifest: ${error instanceof Error ? error.message : String(error)}`
      );
      return undefined;
    }
  }

  constructor(private readonly options: OrchestratorOptions = {}) {
    this.governance = new GovernanceLedger(options.pendingWork === null ? null : join(agentboxHome(), "work-governance.jsonl"));
    setRejectionNote(entry => { this.usage.record(entry); });
    this.tasks =
      options.tasks === null
        ? undefined
        : (options.tasks ?? new TaskStore(undefined, line => console.error(`[tasks] ${line}`), this.receipts));
    if (this.tasks !== undefined) this.tasks.onChange(task => this.maybeAudit(task));
    if (this.tasks !== undefined) this.tasks.onChange(task => { if (task.status === "review") setImmediate(() => settleDelivered(this.tasks!, task.id, this.settleWorld())); }); // INV-1904
    if (this.tasks !== undefined) this.tasks.onChange(task => this.maybeLearnFrom(task));
    this.scopes = options.scopes === null ? undefined : (options.scopes ?? new ScopeStore());
    this.bundles = options.bundles ?? new BundleStore();
    this.rules =
      options.rules ??
      new RuleStore(undefined, change => this.policy.notifyRulesLoaded(change), line => console.error(`[rules] ${line}`));
    this.mcpFromConfig = options.mcp === undefined;
    this.mcp =
      options.mcp === null || options.mcp === undefined
        ? new McpManager(
            options.mcp === null ? [] : mcpServersFrom(loadConfig()),
            line => console.error(`[mcp] ${line}`),
            // What each server offered, by version, over time (INV-813), and how each is confined (INV-1344).
            options.mcp === null ? undefined : { ledger: new CapabilityLedger(join(agentboxHome(), "mcp-capabilities.jsonl")), ...(options.hostProcess !== undefined ? { host: options.hostProcess } : {}) }
          )
        : options.mcp;
    this.claims =
      options.claims === null
        ? new Claims(null)
        : (options.claims ?? new Claims(claimsPath(), line => console.error(`[claims] ${line}`)));
    this.turns =
      options.turns === null
        ? undefined
        : (options.turns ??
          new TurnLedger(turnLedgerPath(), line => console.error(`[turns] ${line}`)));
    this.steps =
      options.steps === null
        ? undefined
        : (options.steps ?? new StepLedger(stepLedgerPath(), line => console.error(`[turn-steps] ${line}`)));
    this.policy.onApprovalSettled = (approval, how) => {
      // A parked turn continues from the waiting step and settles it itself, reading the
      // ledger as it wakes; any other step waiting on this answer closes here (INV-798).
      if (this.parked.has(approval.id)) this.continueParked(approval.id, how);
      else this.steps?.settleApproval(approval.id);
      // A confirmation an extension asked for is continued by its callback (INV-861).
      if (approval.harnessResumes === true) {
        // A plan's confirmation (INV-862) or an extension's pause (INV-861); each ignores the other's.
        void this.poppy?.poppyManager.settleApproval(approval.id, how, (agentId, conversation, text) => this.bus.deliverSystem(agentId, text, conversation)); // a Company's operation is answered (INV-1893)
        this.orchestrations?.settleApproval(approval.id, how); void this.outboxDrafts.settled(approval.id, how).catch(error => console.error(`[outbox] ${error instanceof Error ? error.message : String(error)}`)); // an Outbox draft is delivered or refused (INV-1739)
        void this.effects?.settleApproval(approval.id, how).catch(error =>
          console.error(`[effects] ${error instanceof Error ? error.message : String(error)}`)
        );
      }
    };
    this.networkEvents =
      options.networkEvents === null ? undefined : (options.networkEvents ?? new NetworkEventLog());
    this.pendingWork =
      options.pendingWork === null
        ? undefined
        : (options.pendingWork ??
          new PendingWork(pendingWorkPath(), line => console.error(`[pending-work] ${line}`)));
    if (this.pendingWork) this.pendingWork.resourceAllowed = id => !this.governance.revoked(resourceKey("pending", id));
    if (options.pendingWork === undefined && this.pendingWork !== undefined) this.pendingWork.forks = new ForkEvents(forkEventsPath(), line => console.error(`[fork-events] ${line}`));
    this.skillProvenance =
      options.skillProvenance === null
        ? new SkillProvenance(null)
        : (options.skillProvenance ??
          new SkillProvenance(join(agentboxHome(), "skill-provenance.jsonl")));
    this.hooks =
      options.hooks === null
        ? undefined
        : (options.hooks ??
          new HookRunner({
            // Under test with no home the file is simply not there; hooks are optional and a
            // missing config must never be the reason a turn cannot run.
            path: (() => {
              try {
                return join(agentboxHome(), "hooks.json");
              } catch {
                return null;
              }
            })(),
            log: line => console.error(`[hooks] ${line}`),
          }));
    this.registry = options.registry ?? new AgentRegistry();
    this.governance.restorePauses((id,by,at)=>{if(!this.registry.has(id))return false;const dir=this.registry.dirFor(id);if(!readPause(dir))writePause(dir,{by,at,reason:"Restored pending member pause"});return true;});
    this.memoryMirror = new MemoryMirror({
      registry: this.registry,
      box: agentId => this.boxFor(agentId), memoryDir: agentId => memoryDir(this.boxEntryOf(agentId)), standingRoot: agentId => standingRoot(this.boxEntryOf(agentId)), // the agent's box's (INV-1734, INV-1736)
      log: line => console.error(`[memory-mirror] ${line}`),
    });
    this.registry.onMemoryChanged = agentId => void this.memoryMirror.sync(agentId).catch((error: unknown) => console.error(`[memory-mirror] ${agentId}: ${error instanceof Error ? error.message : String(error)}`)); // nobody awaits it: a log line, never the process (INV-1542)
    if (this.tasks !== undefined) this.tasks.agents = { has: id => this.registry.tryGet(id) !== undefined };
    this.defaultProvider = options.provider ?? resolveProvider();
    // `null` is how a test says "no tracer even if the environment names one";
    // omitted reads AGENTBOX_TRACE_URL, which unset means the feature does not exist.
    this.tracer = options.tracer === null ? undefined : (options.tracer ?? tracerFromEnv());
    this.client = options.client ?? createClient(this.defaultProvider);
    // The Rememberer gets the *paired* summary runtime — the same review finding as
    // compaction: a profile naming another provider must not ride the primary client.
    // Read through getters, so a swapped default (INV-1268) reaches it without a rebuild.
    this.remembererRuntime = summaryRuntimeFor(this.defaultProvider, this.client);
    const self = this;
    this.rememberer = new Rememberer({
      registry: this.registry,
      get client() { return self.remembererRuntime.client; },
      get provider() { return self.remembererRuntime.profile; },
      log: line => console.error(`[memory] ${line}`),
      usage: this.usage, judges: judgeBooks(agentboxHome()), // the memory judge's verdicts and standing (INV-1773)
      externalTool: tool => this.readsExternalContent(tool), heldValues: () => this.options.vault?.heldValues() ?? new Map(), orgKnowledge: this.orgKnowledge, conflicts: this.conflicts, // maintenance reads L1/L2 beside L3 and records what disagrees (INV-1732)
      onKept: (agentId, kept, principal) => { const added = this.people.absorb(kept, agentId, { ...(principal !== undefined ? { principal, name: this.personName?.(principal) } : {}) }); if (added.length > 0) console.error(`[memory] ${added.length} line(s) about the person taken from ${agentId}'s kept memories`); }, // INV-1653
    });
    this.policy.externalTool = tool => this.readsExternalContent(tool); this.policy.agentPermissions = (agentId, turnId) => permissionsInEffect(this.registry, agentId, turnId); // an agent's ask-before settings, as its running turn began under them (INV-1664, INV-1669)

    this.extensions =
      options.extensions === null
        ? undefined
        : (options.extensions ?? new Extensions(extensionsDir(), line => console.error(`[extensions] ${line}`)));
    // Effects need somewhere durable to stand; without the pending-work ledger results stay text.
    this.effects =
      this.pendingWork === undefined
        ? undefined
        : new Effects({ returnFor: (a,c,id) => this.bus.workAttention?.returnTo(a,c,id), isCancelled: id => !!this.bus.workAttention?.cancelled(id),
            pendingWork: this.pendingWork,
            policy: this.policy,
            mcp: () => this.mcp,
            deliver: (agentId, text, conversation, workId) =>
              this.bus.deliverSystem(agentId, text, conversation, workId) !== undefined || this.bus.inboxless,
            log: line => console.error(`[effects] ${line}`), report: due => this.scheduler.once({ agent: due.agentId, prompt: reminderPrompt(due), deliver: due.chat, identity: `reminder:${due.id}`, origin: "host:reminder" }),
          });
    if (this.extensions !== undefined) {
      this.extensions.onJobDone = (jobId, text, ok) => this.effects?.jobDone(EXTENSIONS_SERVER, jobId, text, ok) ?? false;
    }
    this.orchestrations =
      this.pendingWork === undefined
        ? undefined
        : new Orchestrations({ returnFor: (a,c,id) => this.bus.workAttention?.returnTo(a,c,id), isCancelled: id => !!this.bus.workAttention?.cancelled(id),
            pendingWork: this.pendingWork,
            policy: this.policy,
            // Fork children retain their admitted work while keeping separate histories.
            runChild: async (agentId, conversation, brief, workId, parent) => {
              const work = workId ? this.bus.workAttention?.forId(agentId, parent ?? "main", workId) : undefined;
              if (workId && !work) throw new Error("Plan work is cancelled or no longer admitted");
              this.bus.sendFromUser(agentId, brief, { conversation, ...(work ? {work} : {}), steerable: false, origin: "host:orchestrate" });
              await this.bus.runExclusive(agentId, { conversation });
              return (this.registry.readTranscript(agentId, conversation) as { role?: string; kind?: string; text?: string }[])
                .filter(entry => entry.role === "assistant" && entry.kind === undefined && typeof entry.text === "string")
                .map(entry => entry.text as string)
                .join("\n\n");
            },
            readHandoff, ...(this.tasks !== undefined ? { board: planCards(this.tasks) } : {}), // a plan from a turn working a task: its items are cards that task waits on (INV-1740)
            deliver: (agentId, text, conversation, workId) =>
              this.bus.deliverSystem(agentId, text, conversation, workId) !== undefined || this.bus.inboxless,
            resultsDir: () => process.env.AGENTBOX_ORCHESTRATIONS ?? join(agentboxHome(), "orchestrations"),
            log: line => console.error(`[orchestrate] ${line}`),
          });
    // After the hooks: the face runs them around every delegated call.
    this.mcpFace = new McpFace({ returnFor: (a,c,id) => this.bus.workAttention?.returnTo(a,c,id), isCancelled: id => !!this.bus.workAttention?.cancelled(id),
      mcp: () => this.mcp,
      policy: this.policy,
      ...(this.hooks !== undefined ? { hooks: this.hooks } : {}),
      jobsOf: agentId => this.boxFor(agentId)?.jobs().then(result => result.jobs),
      onJobEnded: (jobId, status) => {
        void this.noteJobEnded(jobId, status).catch(error => console.error(`[delegate] ${jobId}: ${error instanceof Error ? error.message : String(error)}`));
      },
      ...(options.pendingWork === null ? { auditPath: null } : {}),
      log: line => console.error(`[mcp-face] ${line}`),
      onEvent: event => options.onTurnEvent?.(event),
    });
    this.delegateSessions = new DelegateSessions(options.pendingWork === null ? null : undefined);
    this.acpDelegates = new AcpDelegates({ cancelledResource:(id,row)=>this.bus.workAttention?.cleanup(id,[row]), returnFor: (a,c,id) => this.bus.workAttention?.returnTo(a,c,id), isCancelled: id => !!this.bus.workAttention?.cancelled(id),
      ...(this.pendingWork !== undefined ? { pendingWork: this.pendingWork } : {}),
      policy: this.policy,
      deliver: (agentId, text, conversation, workId) => {
        this.bus.deliverSystem(agentId, text, conversation, workId);
      },
      log: line => console.error(`[acp] ${line}`),
    });
    this.modelRelay = new ModelRelay({ isCancelled: id => !!this.bus.workAttention?.cancelled(id),
      provider: () => this.provider,
      key: profile => {
        const key = process.env[profile.keyEnv];
        return key === undefined || key === "" ? undefined : key;
      },
      usage: () => this.usage,
      log: line => console.error(`[model-relay] ${line}`),
    });
    const inbox = options.inbox === null ? undefined : (options.inbox ??
      new Inbox<InboundMessage>(inboxPath(), line => console.error(`[inbox] ${line}`)));
    // A crash between turn.begin and inbox.start leaves both records. The turn owns
    // these exact messages; remove the replay copy before any startup sweep closes it.
    const ownershipKey = (agentId: string, conversation: string | undefined, messageId: string) =>
      JSON.stringify([agentId, conversation ?? MAIN_CONVERSATION, messageId]);
    const ownedMessages = new Set((this.turns?.interrupted({ includeForks: true }) ?? [])
      .flatMap(turn => {
        const entries = this.registry.tryGet(turn.agentId) === undefined ? [] :
          this.registry.readTranscript(turn.agentId, turn.conversation ?? MAIN_CONVERSATION) as { turnId?: string; causedBy?: string[] }[];
        const ids = [...(turn.causedBy ?? []), ...entries.filter(entry => entry.turnId === turn.id).flatMap(entry => entry.causedBy ?? [])];
        return ids.map(id => ownershipKey(turn.agentId, turn.conversation, id));
      }));
    inbox?.start(inbox.pending().filter(item =>
      ownedMessages.has(ownershipKey(item.agentId, item.message.conversation, item.message.id))
    ).map(item => item.seq));
    const workFocus=new WorkAttention(join(agentboxHome(),"work-attention.json"),(agent,conversation)=>this.registry.contextStore(agent,conversation).current().epoch,this.tasks?.workRoots,line=>console.error(`[work] ${line}`));
    this.bus = new AgentBus(
      this.registry,
      (agent, inbound, signal, conversation, acknowledge) => this.executeTurn(agent, inbound, signal, conversation, acknowledge),
      event => {
        options.onBusEvent?.(event); this.busNoted(event);
        if (event.type === "turn_finished") this.goalLoop?.onTurnFinished(event.agentId); // a turn ending is what lets a goal consider its next continuation (INV-770)
      },
      inbox,
      true, (agentId, message) => admitProgressMessage(this.tasks, agentId, message), workFocus, this.tasks?.workRoots.admission(workFocus)
    );
    this.bus.resourcePause = id => this.governance.pendingPause(id); this.bus.heard = new HeardRecord(join(agentboxHome(), "heard"));
    this.bus.resourceAllowed = message => this.governance.allows(message);
    this.goalLoop = this.tasks === undefined ? undefined : new GoalLoop({ modelRecoveryRoot: this.registry.root,
      tasks: this.tasks,
      agentName: id => this.registry.tryGet(id)?.profile.name,
      bus: this.bus,
      busy: (agentId, conversation) => [
        ...(this.hasOpenTurn(agentId, conversation) ? ["an open turn in the ledger"] : []),
        ...(this.policy.pending().some(item => item.agentId === agentId) ? ["a pending approval"] : []),
        ...((this.options.pendingQuestions?.(agentId, conversation) ?? 0) > 0 ? ["a question waiting on the person"] : []),
      ],
      wakeGate: agentId => {
        const name = this.registry.tryGet(agentId)?.profile.name ?? agentId;
        const decision = this.policy.check({ kind: "wake", agentId, agentName: name, targetId: agentId, targetName: name });
        return decision.allow ? { allowed: true } : { allowed: false, reason: decision.reason };
      },
      durableState: (agentId, conversation) => this.registry.readDurableState(agentId, workStateConversation(this.bus.workAttention?.get(agentId, conversation), conversation)),
      manifest: () => this.workspaceManifest(),
      notify: async (task, text) => {
        const chatKey = task.pursuit?.chatKey;
        if (chatKey === undefined) { console.error(`[goal] ${task.id}: no chat to tell; the board has the note`); return; }
        await this.options.deliverToChat?.(chatKey, text, task.assigneeId, true);
      },
      revalidate: task => this.options.mandateWorld === undefined || this.tasks!.revalidate(task.id, task.requester, this.options.mandateWorld()).status === "ok",
      progress: task => { const summary = summarizeTaskProgress(task, 8); return summary === undefined ? [] : progressLines(summary, "en", id => this.registry.tryGet(id)?.profile.name ?? id); },
      judgeExperiment: (prompt, agentId) => this.askCheaply(this.registry.get(agentId), prompt), // the ledger's one question per continuation (INV-1475)
      log: line => console.error(`[goal] ${line}`),
    });
    if (this.tasks !== undefined) watchPersonWord(this.tasks, id => this.registry.has(id), (task, text) => { this.bus.deliverSystem(task.assigneeId!, text, task.conversation ?? MAIN_CONVERSATION, undefined, true); }); if (this.tasks !== undefined) this.tasks.onChange(task => { this.goalLoop?.onTaskChanged(task); taskAttentionChanged(this.bus, task); }); if (this.tasks !== undefined) watchDependencies(this.tasks, (task, text) => { this.bus.deliverSystem(task.assigneeId!, text, task.conversation ?? MAIN_CONVERSATION, taskWorkId(task,this.bus), taskHasStanding(task)); }); // a task whose last blocker closed wakes its assignee, as a late fork result does (INV-1740)
    this.goalGate = this.tasks === undefined ? undefined : new GoalGate({ modelRecoveryRoot: this.registry.root,
      tasks: this.tasks,
      registry: this.registry,
      bus: this.bus,
      manifest: () => this.workspaceManifest(),
      // A repo-clean checklist item is answered by git in the box, read-only (INV-1258).
      worktree: async (path: string) => {
        const box = this.boxClient();
        return box === undefined ? { kind: "unknown", why: "no box to ask" } : worktreeState(box, path);
      },
      notify: async (task, text) => {
        const chatKey = task.pursuit?.chatKey;
        if (chatKey === undefined) {
          console.error(`[goal] ${task.id}: no chat to tell; the board has the verdict`);
          return;
        }
        await this.options.deliverToChat?.(chatKey, text, task.assigneeId, true);
      },
      log: line => console.error(`[goal] ${line}`),
    });
  }

  /**
   * Attaches to a running box, if there is one.
   *
   * A missing box is not fatal: agents still reason and message each other, they
   * just lose the computer and shell tools, and the prompt says so.
   */
  async connectBox(): Promise<{ connected: boolean; detail: string }> {
    if (this.options.useBox === false) {
      return { connected: false, detail: "box disabled by --no-box" };
    }

    const own = this.registry.box.id, previous = this.box;
    let result: { connected: boolean; detail: string };
    try {
      if (this.options.boxClient !== undefined) {
        this.box = this.options.boxClient;
        this.boxClients.set(own, this.box);
        this.forgetDesktopsOf(own);
        result = { connected: true, detail: "box attached directly" };
      } else {
        const provisioner = this.options.boxProvisioner ?? resolveBoxProvisioner();
        const client = await provisioner.connect();
        const health = await client.health();
        this.box = client;
        this.boxClients.set(own, client);
        this.resolution = health.resolution;
        this.resolutions.set(own, health.resolution); this.boxEngines.set(own, enginesCarried(health.contract));
        this.boxAccess = classifyBox(provisioner.boxName, loadConfig(), this.registry.box.name);
        this.boxAccesses.set(own, this.boxAccess);
        // Connecting again may be a different box — updated, recreated, restarted; nothing it had is guaranteed, and a remembered desktop is the one that never appears.
        this.forgetDesktopsOf(own);
        const size = health.resolution
          ? `${health.resolution.display.width}x${health.resolution.display.height}`
          : "no display";
        result = { connected: true, detail: `box ready (${size}) via ${provisioner.label}` };
      }
    } catch (error) {
      if (previous !== undefined && this.box === previous) {
        this.box = undefined;
        this.boxClients.delete(own);
        this.forgetDesktopsOf(own);
      }
      result = { connected: false, detail: error instanceof Error ? error.message : String(error) };
    }
    for (const entry of this.registry.listBoxes()) {
      if (entry.id === own) continue;
      await this.connectAttached(entry);
    }
    void this.memoryMirror.syncAll(); this.boxConnected(own);
    return result;
  }

  /** Connects (or reconnects) one attached box from its record. Never throws; the outcome is returned and logged. */
  async connectAttached(entry: BoxEntry): Promise<{ connected: boolean; detail: string }> {
    if (this.revokedBoxes.has(entry.id)) return { connected: false, detail: `${entry.name}: revoked; a reconnect is refused` }; // the box watch never redials a revoked box
    const injected = this.options.boxClientFor?.(entry);
    if (injected !== undefined) {
      this.boxClients.set(entry.id, injected); this.boxConnectionErrors.delete(entry.id); this.boxConnected(entry.id);
      this.attachedHealthy.add(entry.id);
      this.forgetDesktopsOf(entry.id);
      return { connected: true, detail: `${entry.name}: box attached directly` };
    }
    if (entry.kind === "docker" || entry.endpoint === undefined) { // an attached box or a native environment (`host`) is reached at its endpoint (INV-1697)
      return { connected: false, detail: `${entry.name}: not an attached box` };
    }
    const token = tokenOf(entry);
    if (token === undefined) {
      const detail = `${entry.name}: no token readable at ${entry.endpoint.tokenFile}`;
      this.boxConnectionErrors.set(entry.id, "Box credentials are unavailable."); console.error(`[box] ${detail}`);
      return { connected: false, detail };
    }
    try {
      const provisioner = new AttachedBoxProvisioner({ baseUrl: entry.endpoint.baseUrl, token });
      const client = await provisioner.connect();
      const health = await client.health();
      this.boxClients.set(entry.id, client); this.boxConnected(entry.id);
      this.attachedHealthy.add(entry.id);
      this.resolutions.set(entry.id, health.resolution); this.boxEngines.set(entry.id, enginesCarried(health.contract));
      this.boxAccesses.set(entry.id, classifyBox(provisioner.boxName, loadConfig(), entry.name));
      this.forgetDesktopsOf(entry.id);
      const size = health.resolution ? `${health.resolution.display.width}x${health.resolution.display.height}` : "no display";
      const detail = `${entry.name}: box ready (${size}) via ${provisioner.label}`;
      this.boxConnectionErrors.delete(entry.id); console.error(`[box] ${detail}`);
      return { connected: true, detail };
    } catch (error) {
      this.boxClients.delete(entry.id);
      this.attachedHealthy.delete(entry.id);
      const detail = `${entry.name}: ${error instanceof Error ? error.message : String(error)}`;
      this.boxConnectionErrors.set(entry.id, error instanceof Error ? error.message : String(error)); console.error(`[box] ${detail}`);
      return { connected: false, detail };
    }
  }

  /** Attaches a box now: the record is written, the connection tried, the outcome returned. */
  async attachBox(entry: BoxEntry): Promise<{ connected: boolean; detail: string }> {
    this.registry.attachBox(entry);
    return this.connectAttached(entry);
  }

  /** Boxes an admin cut off (INV-434): no client, no reconnect, no new work routed there. */
  private readonly revokedBoxes = new Set<string>();

  /**
   * Cuts a registered box off: its client is dropped so every tool on it answers "the box
   * is not running", and a reconnect is refused. What was running on that machine is not
   * stopped from here and is not claimed to be; the count of agents living there is the
   * honest measure of what may still be in flight.
   */
  revokeBox(boxId: string): { agentsLiving: number; wasConnected: boolean } {
    const wasConnected = this.boxClients.has(boxId);
    this.revokedBoxes.add(boxId);
    this.boxClients.delete(boxId); this.boxConnectionErrors.delete(boxId);
    this.skillCaches.delete(boxId);
    this.forgetDesktopsOf(boxId);
    return { agentsLiving: this.registry.agentsIn(boxId).length, wasConnected };
  }

  isBoxRevoked(boxId: string): boolean {
    return this.revokedBoxes.has(boxId);
  }

  /** A reconnect for a registered box: the same id, possibly a new address; refused when revoked. */
  async reconnectBox(entry: BoxEntry): Promise<{ connected: boolean; detail: string }> {
    return this.connectAttached(entry); // refused there when revoked
  }

  detachBox(nameOrId: string): BoxEntry {
    const entry = this.registry.detachBox(nameOrId);
    this.boxClients.delete(entry.id); this.boxConnectionErrors.delete(entry.id);
    this.skillCaches.delete(entry.id);
    this.forgetDesktopsOf(entry.id);
    return entry;
  }

  /** Moves an attached box to a new address and reconnects it there. */
  async updateBox(nameOrId: string, changes: Parameters<AgentRegistry["updateBox"]>[1]): Promise<{ box: BoxEntry; connected: boolean; detail: string }> {
    const entry = this.registry.updateBox(nameOrId, changes);
    this.boxClients.delete(entry.id);
    const result = await this.connectAttached(entry);
    return { box: entry, ...result };
  }

  /** Attached boxes seen answering at the last check, for edge-triggered logging. */
  private readonly attachedHealthy = new Set<string>();

  /**
   * One pass over the attached boxes: a connected one is asked for its health and dropped
   * when it stops answering; a dropped one is dialled again. Returns only the transitions,
   * so the caller can announce them once rather than every tick.
   */
  async checkAttachedBoxes(): Promise<{ name: string; connected: boolean; detail: string }[]> {
    const transitions: { name: string; connected: boolean; detail: string }[] = [];
    for (const entry of this.registry.listBoxes()) {
      if (entry.id === this.registry.box.id) continue;
      const client = this.boxClients.get(entry.id);
      if (client !== undefined) {
        try {
          const health = await client.health();
          if (health.desktop_resources) this.desktopResources.set(entry.id, health.desktop_resources);
          this.attachedHealthy.add(entry.id);
          continue;
        } catch (error) {
          this.boxClients.delete(entry.id);
          this.forgetDesktopsOf(entry.id);
          const detail = error instanceof Error ? error.message : String(error); this.boxConnectionErrors.set(entry.id, detail);
          if (this.attachedHealthy.delete(entry.id)) transitions.push({ name: entry.name, connected: false, detail });
        }
      }
      const attempt = await this.connectAttached(entry);
      if (attempt.connected) transitions.push({ name: entry.name, connected: true, detail: attempt.detail });
    }
    return transitions;
  }

  /** Which boxes are reachable right now, for the state panel and `box list`. */
  boxStatus(): { id: string; name: string; kind: string; connected: boolean; detail?: string; displayFloor: number; agents: number; endpoint?: string; resources?: DesktopResources }[] {
    return this.registry.listBoxes().map(entry => ({
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      connected: this.boxClients.has(entry.id), ...(this.boxConnectionErrors.has(entry.id) ? { detail: this.boxConnectionErrors.get(entry.id) } : {}),
      displayFloor: entry.displayFloor,
      agents: this.registry.agentsIn(entry.id).length, ...this.generations.statusOf(entry.id),
      ...(this.boxClients.has(entry.id) && this.desktopResources.has(entry.id) ? { resources: this.desktopResources.get(entry.id) } : {}),
      ...(entry.endpoint !== undefined ? { endpoint: entry.endpoint.baseUrl } : {}),
    }));
  }

  private forgetDesktopsOf(boxId: string): void {
    this.generations.bump(boxId, "connected");
    this.desktopResources.delete(boxId);
    for (const key of this.startingDisplays.keys()) {
      if (key.startsWith(`${boxId}:`)) this.startingDisplays.delete(key);
    }
  }

  /**
   * Asks every connected box whether it is there (INV-135).
   *
   * `health` and not a real call on purpose: it is the cheapest thing a daemon answers,
   * so a box that cannot answer *this* is not busy — it is stuck. Failures count as
   * answers; the state this is looking for is silence.
   */
  async probeBoxes(timeoutMs = 5_000): Promise<void> {
    await Promise.all(
      this.registry.listBoxes().map(async entry => {
        const client = this.boxClients.get(entry.id);
        if (client === undefined) {
          this.wedge.forget(entry.id);
          return;
        }
        this.wedge.asked(entry.id, entry.name);
        try {
          const health = await client.health(timeoutMs);
          if (health.desktop_resources) this.desktopResources.set(entry.id, health.desktop_resources);
          else this.desktopResources.delete(entry.id);
        } catch (error) {
          // An error with a body is an answer: the box spoke. A timeout, an abort or an unreachable address is *not* an answer,
          // and counting it as one would defeat the whole watch — the wedged box is exactly the one whose calls never come back.
          const kind = error instanceof BoxError ? error.kind : "unreachable";
          if (kind !== "timeout" && kind !== "unreachable" && kind !== "crashed") this.wedge.answered(entry.id);
          return;
        }
        this.wedge.answered(entry.id);
      })
    );
  }

  /** The box an agent lives in, when it is connected. */
  /**
   * Runs the teaching turns queued on an agent's box (INV-406). Called after a hand-back
   * and on a timer for sessions that lapsed; never awaited by a request.
   */
  async teachFrom(agentId: string, caller?: { userId?: string }): Promise<number> {
    const box = this.boxFor(agentId);
    if (box === undefined) return 0;
    let boxId: string;
    try {
      boxId = this.registry.boxOf(agentId).id;
    } catch {
      return 0;
    }
    return this.teachRunner.drain(boxId, box, caller);
  }

  /** Draft generation cannot call tools or write into the box's skill directory. */
  private async generateTeachingDraft(agentId: string, text: string, caller?: { userId?: string }): Promise<string> {
    const agent = this.registry.get(agentId);
    const decision = this.policy.check({ kind: "model-call", agentId, agentName: agent.profile.name, round: 1,
      ...(caller?.userId === undefined ? {} : { principalId: caller.userId }) });
    if (!decision.allow) throw new Error(decision.reason);
    const { client, provider } = this.runtimeForAgent(agent);
    const response = await client.messages.create({ model: provider.model, max_tokens: Math.min(TEACH_MAX_TOKENS, provider.maxTokens), ...effortConfig(provider, "review"),
      messages: [{ role: "user", content: text }] });
    this.usage.recordAside({ kind: "review", agentId, agentName: agent.profile.name, provider: provider.label,
      model: provider.model, usage: response.usage, ...(caller?.userId === undefined ? {} : { principal: caller.userId }) });
    if (response.stop_reason !== "end_turn" || !response.content.some(block => block.type === "text")) throw new Error(`Teaching generation did not return a complete text proposal (stop: ${response.stop_reason})`);
    return response.content.filter((block): block is Anthropic.TextBlock => block.type === "text").map(block => block.text).join("\n");
  }

  async clarifyTeachingDraft(id: string, digest: string, answer: string, actor: string, caller?: { userId?: string }): Promise<import("./teach-drafts.ts").TeachDraft> {
    return this.teachDrafts.clarify(id, digest, answer, actor, async draft => {
      const box = this.boxClients.get(draft.boxId);
      if (!box) throw new Error("The teaching box is disconnected; retry when it reconnects");
      const agent = this.registry.get(draft.agentId);
      if (this.registry.boxOf(agent.id).id !== draft.boxId) throw new Error("The captured teaching agent no longer belongs to this box");
      const trace = await box.readFile(draft.eventsPath);
      if (trace.truncated) throw new Error("The teaching trace is incomplete; record a shorter demonstration");
      const response = await this.generateTeachingDraft(draft.agentId,
        teachingClarificationCue(draft, parseTrace(trace.content), answer), caller);
      return parseTeachingResponse(response);
    });
  }

  async approveTeachingDraft(id: string, digest: string, actor: string, rollbackTo?: number): Promise<import("./teach-drafts.ts").TeachDraft> { // rollbackTo: publish that version again as a new one (INV-1376)
    const publish = async (boxId: string, path: string, content: string) => {
      const box = this.boxClients.get(boxId);
      if (!box) throw new Error("The teaching box is disconnected; retry when it reconnects");
      await publishTeachingSkill(box, path, content, skillsDir(this.registry.boxById(boxId)));
    };
    return rollbackTo === undefined ? this.teachDrafts.approve(id, digest, actor, publish) : this.teachDrafts.rollback(id, rollbackTo, actor, publish);
  }

  /** Every connected box: demonstrations that ended by lapse or shutdown have no hand-back to trigger them. */
  async teachEverywhere(): Promise<void> {
    for (const [boxId, box] of this.boxClients) {
      try {
        const queued = await box.teachSessions();
        if (queued.pending.length === 0) continue;
      } catch {
        continue;
      }
      await this.teachRunner.drain(boxId, box);
    }
  }

  boxFor(agentId: string): BoxClient | undefined {
    let boxId: string;
    try {
      boxId = this.registry.boxOf(agentId).id;
    } catch {
      return this.box;
    }
    return this.boxClients.get(boxId);
  }

  /**
   * The agent's own desktop, brought up only for explicit GUI demand.
   *
   * Created on demand rather than at startup so a box with one active agent does
   * not pay for a desktop per registered agent. A failure is not fatal — the agent
   * keeps its shell and file tools — but it is reported, because silently falling
   * back to a shared display is how agents end up typing into each other's windows.
   */
  private async ensureDesktop(agent: AgentRecord): Promise<number | undefined> {
    const box = this.boxFor(agent.id);
    if (!box) return undefined;

    const entry = this.registry.boxOf(agent.id);
    // A host box has no desktop by design (INV-438), unless a node opened the machine's own screen (INV-1707).
    const index = desktopIndexOn(entry, () => this.registry.displayIndexFor(agent.id));
    if (index === undefined) return undefined;
    const boxId = entry.id;
    const owner = this.registry.boxOwnerTokenFor(agent.id);
    const key = `${boxId}:${index}:${owner}`;
    const pending = this.startingDisplays.get(key);
    if (pending) return pending;
    const start = (async () => {
      let slot = false;
      const current = () => this.boxFor(agent.id) === box && this.registry.boxOf(agent.id).id === boxId
        && this.registry.boxOwnerTokenFor(agent.id) === owner;
      try {
        if (!current()) return undefined;
        if (typeof box.readyDisplay === "function" && await box.readyDisplay(index, owner) === true) return current() ? index : undefined;
        if (!current()) return undefined;
        if (this.desktopStarts >= 2) {
          await new Promise<void>(resolve => this.desktopStartWaiters.push(resolve));
        } else this.desktopStarts++;
        slot = true;
        // A queued request must not start a desktop on a disconnected or reassigned box.
        if (this.boxFor(agent.id) !== box || this.registry.boxOf(agent.id).id !== boxId ||
            this.registry.boxOwnerTokenFor(agent.id) !== owner) return undefined;
        // Claims the desktop as this agent's while creating it: from here on the box
        // refuses input for it that does not carry the same token.
        await box.ensureDisplay(index, owner);
        if (this.boxFor(agent.id) !== box || this.registry.boxOf(agent.id).id !== boxId ||
            this.registry.boxOwnerTokenFor(agent.id) !== owner) return undefined;
        return index;
      } catch (error) {
        this.options.onBusEvent?.({
          type: "turn_failed",
          agentId: agent.id,
          error:
            `could not start desktop ${index} for ${agent.profile.name}: ` +
            (error instanceof Error ? error.message : String(error)),
          // Nothing was dequeued to get here, so nothing is being held back by this failure.
          waiting: 0,
        });
        return undefined;
      } finally {
        if (slot) {
          const next = this.desktopStartWaiters.shift();
          if (next) next(); else this.desktopStarts--;
        }
      }
    })();
    this.startingDisplays.set(key, start);
    try { return await start; }
    finally {
      if (this.startingDisplays.get(key) === start) this.startingDisplays.delete(key);
    }
  }

  /**
   * The box client, for callers that need a box directly (recording, downloads): the agent's
   * when one is named, else the installation's own.
   */
  boxClient(agentId?: string): BoxClient | undefined {
    if (agentId === undefined) return this.box;
    return this.boxFor(agentId) ?? undefined;
  }

  /** The record of an agent's box, for paths and labels. */
  boxEntryOf(agentId: string): BoxEntry {
    return this.registry.boxOf(agentId);
  }

  /** A connected box by id, for per-box housekeeping (seeding, files). */
  boxClientById(boxId: string): BoxClient | undefined {
    return this.boxClients.get(boxId);
  }

  // ── templates (docs/29) ────────────────────────────────────────────────────────────

  /**
   * Where a bot's staged templates live: one directory per source agent, one file per
   * version, and a stable id minted on the first stage so a later export keeps the same
   * share id — the parent-row-and-immutable-versions shape, on disk.
   */
  private templateDirFor(agentId: string): string {
    return join(agentboxHome(), "templates", agentId);
  }

  /**
   * Told when a bot stages a version, with what a card needs. Set by the web server, which
   * has the broadcast; the orchestrator only writes the file.
   */
  onTemplateStaged: ((staged: { agentId: string; id: string; version: number; template: BotTemplate }) => void) | undefined;

  /** Where PackTemplate stages; undefined when sharing is off, which withholds the tool. */
  readonly templates: ToolContext["templates"] = !templatesEnabled()
    ? undefined
    : {
    stage: (agentId: string, template: BotTemplate): { id: string; version: number; path: string } => {
      const dir = this.templateDirFor(agentId);
      mkdirSync(dir, { recursive: true });
      const idPath = join(dir, "id");
      let id: string;
      if (existsSync(idPath)) id = readFileSync(idPath, "utf8").trim();
      else {
        id = templateId();
        writeFileSync(idPath, `${id}\n`);
      }
      const version = this.stagedTemplates(agentId).length + 1;
      const path = join(dir, `v${version}.json`);
      // The version travels inside the document (INV-411 A3): a receiver that already has
      // this template at this version does not create a second bot, and one that has an
      // older version is told, not silently overwritten.
      const stamped: BotTemplate = { ...template, meta: { ...(template.meta ?? {}), version } };
      writeFileSync(path, `${JSON.stringify(stamped, null, 2)}\n`);
      this.onTemplateStaged?.({ agentId, id, version, template: stamped });
      return { id, version, path };
    },
  };

  /** Every version this agent has staged, oldest first. */
  stagedTemplates(agentId: string): { version: number; path: string; name: string; description: string; counts: string; stagedAt: string }[] {
    const dir = this.templateDirFor(agentId);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .map(name => /^v(\d+)\.json$/.exec(name))
      .filter((match): match is RegExpExecArray => match !== null)
      .map(match => {
        const path = join(dir, match[0]);
        let name = "";
        let description = "";
        let counts = "";
        let stagedAt = "";
        try {
          const parsed = JSON.parse(readFileSync(path, "utf8")) as BotTemplate;
          name = parsed.profile.name;
          description = parsed.profile.description;
          counts = describeTemplate(parsed);
          stagedAt = parsed.meta?.createdAt ?? "";
        } catch {
          // A torn file is listed by its number and nothing else.
        }
        return { version: Number(match[1]), path, name, description, counts, stagedAt };
      })
      .sort((a, b) => a.version - b.version);
  }

  /** What the control plane knows about this agent's template, as last told. */
  templateShareOf(agentId: string): { shareId: string; url?: string; visibility: string; version: number; published: boolean } | undefined {
    const path = join(this.templateDirFor(agentId), "share.json");
    if (!existsSync(path)) return undefined;
    try {
      return JSON.parse(readFileSync(path, "utf8")) as { shareId: string; url?: string; visibility: string; version: number; published: boolean };
    } catch {
      return undefined;
    }
  }

  setTemplateShare(agentId: string, share: { shareId: string; url?: string; visibility: string; version: number; published: boolean } | undefined): void {
    const dir = this.templateDirFor(agentId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "share.json"), share === undefined ? "{}\n" : `${JSON.stringify(share, null, 2)}\n`);
  }

  /** The stable share id of an agent's template, when it has staged one. */
  templateIdOf(agentId: string): string | undefined {
    const idPath = join(this.templateDirFor(agentId), "id");
    return existsSync(idPath) ? readFileSync(idPath, "utf8").trim() : undefined;
  }

  /**
   * Imports a template: the agent is created from the profile alone, the recipe is put in the
   * box for it to read, and its first turn installs the rest (docs/29 §5). Returns as soon as
   * the agent exists; `settled` resolves with what actually landed once the setup turn ends.
   */
  importTemplate(
    template: BotTemplate,
    options: {
      caller?: { userId?: string };
      /** A name to use instead of the template's, when that one is taken. */
      name?: string;
      /** Connector names this installation has, so the cue asks only about the missing ones. */
      connected?: readonly string[];
      /** How the template's bundle references resolved against the target box (INV-421). */
      bundleResolutions?: readonly BundleResolution[];
      /**
       * A newer version of a template already imported here (INV-411 A3): with this, the
       * existing bot is asked to update its recipe instead of a second bot being created,
       * and told not to overwrite what it or a person changed locally.
       */
      update?: boolean;
      /** Where this installation keeps site learnings; the template's go to the target box's (INV-1728). */
      learningsDir?: string;
      /** The importing person's tool set, which the new agent may not exceed. */
      creatorTools?: readonly string[];
      /** Where the template came from, for the profile's `importedFrom`. */
      shareId?: string;
      /** Which box the new agent lives in (docs/30). Absent means the installation's own. */
      boxId?: string;
      /** Team labels for a newly created agent (docs/45); an existing one keeps its own. */ tags?: readonly string[];
      log?: (line: string) => void;
    } = {}
  ): { agent: AgentRecord; id: string; pending: TemplatePending; settled: Promise<ReconcileResult | undefined>; existing?: "same-version" | "updated" } {
    const log = options.log ?? ((line: string) => console.error(`[template] ${line}`));
    const id = options.shareId ?? templateId();
    const name = options.name?.trim() || template.profile.name;
    // The same share, again (INV-411 A3): the version says whether this is the same
    // recipe — one bot, not two — or a newer one, which is the existing bot's to take up
    // on request, never a second install and never a silent overwrite.
    const targetBoxId = options.boxId ?? this.registry.box.id;
    if (this.registry.boxById(targetBoxId) === undefined) throw new Error("No such template target box.");
    // Idempotency is local to the destination: another box's copy is not ours to read or update.
    const already = options.shareId !== undefined ? this.registry.agentsIn(targetBoxId).find(agent => agent.profile.importedFrom?.id === options.shareId) : undefined;
    if (already !== undefined) {
      const have = already.profile.importedFrom?.version;
      const incoming = template.meta?.version;
      if (have === incoming || incoming === undefined) {
        log(`import ${id}: ${already.profile.name} already carries this template${have !== undefined ? ` (v${have})` : ""}; nothing created`);
        return { agent: already, id, pending: pendingOf(template, options.connected ?? [], options.bundleResolutions ?? []), settled: Promise.resolve(undefined), existing: "same-version" };
      }
      if (options.update !== true) {
        throw new TemplateVersionConflict(
          `${already.profile.name} was imported from this template at v${have ?? "?"}; this is v${incoming}. Import again with update to have ${already.profile.name} take up the new version — nothing is overwritten without that.`
        );
      }
      const learned = installLearnings(template, id, boxLearningsDir(options.learningsDir ?? learningsDir(), targetBoxId), options.learningsDir ?? learningsDir());
      const pending = pendingOf(template, options.connected ?? [], options.bundleResolutions ?? []);
      const settled = (async (): Promise<ReconcileResult | undefined> => {
        const box = this.boxFor(already.id);
        if (box === undefined) return undefined;
        const dir = recipeDirFor(already.profile.name, this.boxEntryOf(already.id));
        const recipePath = `${dir}/recipe.md`;
        try {
          await box.exec(`mkdir -p ${dir}`, { timeoutMs: 15_000, actor: "host:template" });
          await box.writeFile(recipePath, renderRecipe(template, { self: already.profile.name, skills: skillsDir(this.boxEntryOf(already.id)) }));
          await box.writeFile(`${dir}/recipe.json`, `${JSON.stringify(template, null, 2)}\n`);
        } catch (error) {
          log(`import ${id}: could not place the updated recipe: ${error instanceof Error ? error.message : String(error)}`);
          return undefined;
        }
        this.registry.update(already.id, { importedFrom: { ...(already.profile.importedFrom ?? { id, name: template.profile.name, at: new Date().toISOString() }), version: incoming } });
        this.templateSetups.set(already.id, id);
        try {
          await this.prompt(
            already.id,
            `${TEMPLATE_CUE} The template you were created from, "${template.profile.name}", has a new version (v${incoming}, you have v${have ?? "?"}). ` +
              `Its recipe is at ${recipePath}. Update what came from the template: skills and routines whose file says authored_by: template:${id}, in place. ` +
              "Do not overwrite a file you or a person changed here (any file without that stamp, or whose body you edited); say which ones you left as they are. " +
              "Routines you write stay paused. Then one line on what changed; do not recite the recipe." +
              (pending.bundles.length > 0 ? ` Capabilities this version expects that this box lacks: ${describeBundleGaps(pending.bundles).join("; ")}.` : ""),
            options.caller,
            { steerable: false, lane: "background", synthetic: true } // model-text: cue
          );
        } catch (error) {
          log(`import ${id}: update turn failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          this.templateSetups.delete(already.id);
        }
        const result = await this.reconcileTemplate(template, already.id, id, box);
        appendLine(join(agentboxHome(), "template-imports.jsonl"), JSON.stringify({ at: new Date().toISOString(), id, agentId: already.id, update: true, learned, ...result }));
        return result;
      })();
      return { agent: already, id, pending, settled, existing: "updated" };
    }
    if (this.registry.agentsIn(targetBoxId).some(agent => agent.profile.name === name)) throw new Error(`An agent named ${name} already exists here; pass another name.`);
    const wanted = toolsOf(template);
    const tools = wanted === undefined ? options.creatorTools : intersectTools(wanted, options.creatorTools);
    const agent = this.registry.create({
      name,
      description: template.profile.description,
      ...(template.profile.title !== undefined ? { title: template.profile.title } : {}),
      ...(template.profile.avatarColor !== undefined ? { avatarColor: template.profile.avatarColor } : {}),
      ...(tools !== undefined ? { tools: [...tools] } : {}),
      ...(options.caller?.userId !== undefined ? { ownerUserId: options.caller.userId } : {}),
      ...(options.boxId !== undefined ? { boxId: options.boxId } : {}),
      ...(options.tags !== undefined && options.tags.length > 0 ? { tags: options.tags } : {}),
      visibility: "shared",
      importedFrom: {
        id,
        name: template.profile.name,
        ...(template.meta?.createdBy !== undefined ? { createdBy: template.meta.createdBy } : {}),
        ...(template.meta?.version !== undefined ? { version: template.meta.version } : {}),
        at: new Date().toISOString(),
      },
    });
    const pending = pendingOf(template, options.connected ?? [], options.bundleResolutions ?? []);
    // The site notes come first and land host-side (INV-411 A1): the new bot's first
    // browser_open reads them with everyone else's, before it has taken a single turn.
    const learned = installLearnings(template, id, boxLearningsDir(options.learningsDir ?? learningsDir(), targetBoxId), options.learningsDir ?? learningsDir());
    if (learned.installed > 0 || learned.skipped > 0) log(`import ${id}: ${learned.installed} site note(s) installed, ${learned.skipped} already here`);
    if (pending.bundles.length > 0) log(`import ${id}: ${describeBundleGaps(pending.bundles).join("; ")}`);
    log(`import ${id}: created ${agent.profile.name} (${agent.id}) from "${template.profile.name}"`);

    const settled = (async (): Promise<ReconcileResult | undefined> => {
      const box = this.boxFor(agent.id);
      if (box === undefined) {
        log(`import ${id}: no box, so ${agent.profile.name} cannot install its recipe; it will start blank`);
        return undefined;
      }
      const dir = recipeDirFor(agent.profile.name, this.boxEntryOf(agent.id));
      const recipePath = `${dir}/recipe.md`;
      try {
        await box.exec(`mkdir -p ${dir}`, { timeoutMs: 15_000, actor: "host:template" });
        await box.writeFile(recipePath, renderRecipe(template, { self: agent.profile.name, skills: skillsDir(this.boxEntryOf(agent.id)) }));
        await box.writeFile(`${dir}/recipe.json`, `${JSON.stringify(template, null, 2)}\n`);
      } catch (error) {
        log(`import ${id}: could not place the recipe in the box: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      }
      const cue = templateSetupCue({
        template,
        self: agent.profile.name, skills: skillsDir(this.boxEntryOf(agent.id)),
        recipePath,
        ...(options.caller?.userId !== undefined ? { createdBy: this.personName?.(options.caller.userId) ?? options.caller.userId } : {}), // a name, not the raw id (INV-2061)
        pending,
        // This machine's zone is the person's, near enough: the app runs where they sit.
        known: { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      });
      this.templateSetups.set(agent.id, id);
      try {
        await this.prompt(agent.id, cue, options.caller, { steerable: false, lane: "background", synthetic: true }); // model-text: cue
      } catch (error) {
        log(`import ${id}: setup turn failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        this.templateSetups.delete(agent.id);
      }
      const result = await this.reconcileTemplate(template, agent.id, id, box);
      appendLine(join(agentboxHome(), "template-imports.jsonl"), JSON.stringify({ at: new Date().toISOString(), id, agentId: agent.id, ...result }));
      log(`import ${id}: ${result.summary}`);
      return result;
    })();
    return { agent, id, pending, settled };
  }

  /** What landed, read back from the box and the memory store, with any unpaused routine corrected. */
  private async reconcileTemplate(template: BotTemplate, agentId: string, id: string, box: BoxClient): Promise<ReconcileResult> {
    let skillDirs: string[] = [];
    try {
      skillDirs = (await box.listDir(skillsDir(this.boxEntryOf(agentId)))).entries.filter(entry => entry.type === "directory").map(entry => entry.name);
    } catch {
      // No skills directory is the same as none landed.
    }
    const skillFiles = new Map<string, string>();
    for (const routine of template.routines) {
      const dir = skillDirs.find(name => name === routine.slug || name.startsWith(`${routine.slug}-`));
      if (dir === undefined) continue;
      try {
        const read = await box.readFile(`${skillsDir(this.boxEntryOf(agentId))}/${dir}/SKILL.md`);
        skillFiles.set(dir, read.content);
      } catch {
        // Unreadable counts as absent below.
      }
    }
    const memoryTexts = this.registry.readMemoryRecords(agentId).map(record => record.text);
    const result = reconcile(template, { skillDirs, skillFiles, memoryTexts });
    // The stamp on write should have made this empty; a routine that still came in unpaused —
    // written through a shell, say — is corrected here rather than left armed.
    for (const dir of result.unpaused) {
      const text = skillFiles.get(dir);
      if (text === undefined) continue;
      await box.writeFile(`${skillsDir(this.boxEntryOf(agentId))}/${dir}/SKILL.md`, stampTemplateWrite(text, id)).catch(() => undefined);
    }
    return result;
  }

  /** Explicit GUI demand. Listing agents and reconnecting boxes never call this. */
  async ensureAgentDesktop(agentId: string): Promise<number | undefined> {
    return this.ensureDesktop(this.registry.get(agentId));
  }

  private async executeTurn(
    agent: AgentRecord,
    inbound: readonly InboundMessage[],
    signal: AbortSignal,
    conversation: string = MAIN_CONVERSATION,
    acknowledge?: () => void
  ): Promise<void> {
    const principalId = inbound[0]?.principalId; await this.turnOpening(agent.id, inbound).catch(() => undefined);
    return this.executionCaller.run({
      agentId: agent.id,
      ...(principalId !== undefined ? { caller: { userId: principalId } } : {}),
    }, () => this.executeContextTurn(agent, inbound, signal, conversation, acknowledge));
  }

  private async executeContextTurn(
    agent: AgentRecord,
    inbound: readonly InboundMessage[],
    signal: AbortSignal,
    conversation: string,
    acknowledge?: () => void
  ): Promise<void> {
    const resumeOf = inbound[0]?.resumeOf;
    // A continuation that a person's message overtook, or whose goal stopped meanwhile, is
    // not run (INV-770): the loop reconsiders when the person's turn ends.
    if (this.goalLoop !== undefined && !this.goalLoop.turnStarting(agent.id, conversation, inbound)) return;

    // Reserve identity without starting X/VNC. The first actual GUI operation starts it.
    const displayIndex = desktopIndexOn(this.registry.boxOf(agent.id), () => this.registry.displayIndexFor(agent.id));
    // Started on the first turn that could use them, not at boot: a CLI question should
    // not spawn somebody's bridges as a side effect. And kicked off rather than waited
    // on — a turn that blocks until every configured server has finished booting is a
    // turn whose first token is hostage to the slowest thing an operator installed.
    const isolated = this.registry.contextMode(agent.id, conversation) !== "normal" || inbound.some(message => message.audit);
    if (!isolated && this.mcp.configured) this.mcp.warm();
    // Refreshed before the prompt is built, and never allowed to fail the turn — a box with no
    // skills directory is the normal state of a fresh install.
    const agentBoxId = this.registry.boxOf(agent.id).id;
    const skills = isolated ? [] : (await this.skillsFor(agentBoxId).refresh()).skills;

    // Agent identity and runtime are separate: an agent may name its own provider or
    // model, and gets its own client for it. Absent, it runs on the installation's.
    const runtime = this.runtimeForAgent(agent);

    return runTurn(agent, inbound, signal, {
      onReady: acknowledge,
      displayIndex,
      ensureDesktop: async () => {
        if (await this.ensureAgentDesktop(agent.id) === undefined) throw new Error("Could not start this agent's desktop. Check the box connection and retry.");
      },
      boxOwner: this.registry.boxOwnerTokenFor(agent.id),
      usage: this.usage,
      policy: this.policy,
      caller: this.callerFor(agent.id),
      // The name as the roster shows it, so a rule can say "principal: Chris" rather than a uuid (INV-156).
      ...(this.options.principalName !== undefined && this.callerFor(agent.id)?.userId !== undefined
        ? { callerName: this.options.principalName(this.callerFor(agent.id)!.userId!) }
        : {}),
      ...(this.options.principalIdentities !== undefined && this.callerFor(agent.id)?.userId !== undefined
        ? { callerIdentities: this.options.principalIdentities(this.callerFor(agent.id)!.userId!) ?? [] }
        : {}),
      skills,
      client: runtime.client, fallbacks: this.fallbackRuntimes.for(fallbackNames(agent.profile.fallbackProviders, loadConfig(() => {}).fallbackProviders, runtime.provider)),
      registry: this.registry,
      files: this.files,
      claims: this.claims,
      bus: this.bus,
      box: this.boxFor(agent.id),
      display: this.display,
      resolution: this.resolutions.get(agentBoxId) ?? this.resolution,
      ...(this.boxAccesses.get(agentBoxId) !== undefined ? { boxAccess: this.boxAccesses.get(agentBoxId)! } : {}),
      hostRunner: this.options.hostRunner, evalMode: this.options.evalMode ?? evalMode(),
      vault: this.options.vault,
      oauth: this.options.oauth,
      tasks: this.tasks,
      scopes: this.scopes,
      bundles: this.bundles,
      operatorRules: () => this.rules.forReview(),
      mcp: isolated ? undefined : this.mcp,
      askUser: this.options.askUser,
      showUI: this.options.showUI, tell: this.options.tell,
      askSecret: this.options.askSecret,
      handOver: this.options.handOver,
      // The reader for the door this conversation's messages come through (INV-871).
      docReader: this.options.docReader ?? this.docReaderFor?.(conversation) ?? this.docReader,
      ...this.poppy?.forAgent(agent.id),
      conversation,
      provider: runtime.provider,
      effort: this.options.effort,
      ...(this.tracer !== undefined ? { tracer: this.tracer } : {}),
      turns: this.turns,
      ...(this.steps !== undefined ? { steps: this.steps } : {}),
      ...(this.networkEvents !== undefined ? { networkEvents: this.networkEvents } : {}),
      turnBudget: { ...DEFAULT_TURN_BUDGET, ...(loadConfig().turnBudget ?? {}) },
      ...(this.pendingWork !== undefined ? { pendingWork: this.pendingWork } : {}),
      ...(this.effects !== undefined ? { effects: this.effects } : {}),
      ...(this.orchestrations !== undefined ? { orchestrations: this.orchestrations } : {}),
      mcpFace: this.mcpFace,
      modelRelay: this.modelRelay,
      delegateSessions: this.delegateSessions,
      acpDelegates: this.acpDelegates,
      onSummarised: (agentId, conversationId, entries) => {
        if (conversationId.startsWith("audit-") || this.registry.contextMode(agentId, conversationId) !== "normal") return;
        // What the summary replaces goes to the extractor first, minus what a batch
        // already took (INV-778). Not awaited: the flush is insurance for the summary,
        // never a gate on it, and it logs its own failure.
        void this.rememberer.flush(agentId, conversationId, entries as HistoryEntry[]).catch(() => {});
      },
      boxKind: this.boxEntryOf(agent.id).kind, boxWorkDir: this.boxEntryOf(agent.id).workDir, boxEngines: this.boxEngines.get(this.boxEntryOf(agent.id).id),
      // The same cheap profile the summariser and the note-taker use: choosing memories is the least interesting work here.
      selectMemory: prompt => this.askCheaply(agent, prompt),
      resultChecks: this.resultChecks, skillProvenance: this.skillProvenance, jobWatch: this.jobWatch, verifications: this.verifications, syncStanding: agentId => this.memoryMirror.sync(agentId), person: principalId => this.renderPerson(principalId), orgKnowledge: this.orgKnowledge, conflicts: this.conflicts, outbox: this.outboxDrafts, ...(this.spendLimits !== undefined ? { spendLimits: this.spendLimits } : {}),
      ...(this.templateSetups.has(agent.id) ? { templateSetup: this.templateSetups.get(agent.id)! } : {}),
      templates: this.templates, hooks: this.hooks,
      // Same cheap profile. Shadow by default: the verdicts land in auto-review.jsonl and the web
      // log, and a week of them is what decides whether the classifier earns a veto.
      autoReview: new AutoReviewer({
        ask: prompt => this.askCheaply(agent, prompt, "review"), model: () => summaryRuntimeFor(this.provider, this.client).profile.model, handsBack: (judge, question) => judgeBooks(agentboxHome()).handsBack(judge, question), // INV-1773
        log: line => console.error(`[auto-review] ${line}`),
        record: entry => appendLine(join(agentboxHome(), "auto-review.jsonl"), JSON.stringify(redactDeep(entry))),
      }),
      resumeOf,
      // Watched on the way past rather than subscribed to elsewhere: a turn that gave up
      // in a loop is the fourth pitfall source, and this is the one place that has the
      // report, the agent and what it was asked to do all in hand.
      onGoalTurn: report => {
        if (report.marker.verify !== undefined) void this.goalGate?.verifierEnded(report);
        else void this.goalLoop?.turnEnded(report);
      },
      continueAcrossBudget: slice => this.tasks !== undefined && this.goalLoop !== undefined && continueAcrossBudget(this.tasks, slice, longRequestLimits(loadConfig().longWork, loadConfig().effort)),
      ...(this.goalGate !== undefined ? { goalGate: this.goalGate } : {}),
      onEvent: event => {
        if (!inbound.some(message => message.audit) && event.type === "stuck" && event.agentId === agent.id) {
          void this.rememberer
            .recordPitfall({
              agentId: agent.id,
              source: "loop",
              attempt: inbound.map(message => message.text).join("\n").slice(0, 2_000),
              detail: event.reason,
              ...(this.callerFor(agent.id)?.userId !== undefined
                ? { principal: this.callerFor(agent.id)!.userId! }
                : {}),
            })
            .catch(() => {});
        }
        this.options.onTurnEvent?.(event);
        this.extensions?.emit(event);
      },
    }).then(() => noteTurnEnd(this.exceptions, agent.id, conversation, inbound), error => {
      // An aborted turn is a normal outcome — a priority message superseded it,
      // and the bus will schedule the follow-up turn that handles that message.
      if (error instanceof TurnAborted) return;
      noteTurnEnd(this.exceptions, agent.id, conversation, inbound, error); throw error; // a failure on the exception list (INV-1741)
    });
  }

  /**
   * Picks up turns the last process died underneath, and says what it did.
   *
   * Called once at startup. Nothing is re-executed: a resumed turn is an ordinary turn whose
   * opening message says what happened, and the model reads its own history — which already holds
   * every completed round — and decides. A call whose result was never written appears there as
   * having an unknown outcome, which is the truth and the only safe thing to say about it.
   */
  /**
   * Whether this agent has a turn that began and has not ended.
   *
   * For the owed-delivery sweep: an answer must not be handed over while the turn that is
   * writing it is still running, or the person gets half a reply followed by silence.
   */
  /**
   * Whether a turn is still writing in this conversation (INV-435). Without the
   * conversation, any open turn of the agent's — the older, coarser question.
   */
  /** On startup: every active goal is looked at again; its counters live on the board. */
  rearmGoals(): number {
    // Goals left verifying are settled first — from the transcript, or failed closed — so the
    // loop below sees them as active or paused rather than as nobody's.
    void this.goalGate?.rearm().catch(error => console.error(`[goal] rearm: ${error instanceof Error ? error.message : String(error)}`));
    return this.goalLoop?.rearm() ?? 0;
  }

  hasOpenTurn(agentId: string, conversation?: string): boolean {
    return openTurnFor(this.turns?.interrupted() ?? [], agentId, conversation) !== undefined;
  }

  /** Custody checks for an idle-only context switch. Never clear queues to make this pass. */
  contextBlockers(agentId: string, conversation: string, options: { excludeTaskId?: string } = {}): string[] {
    const blockers: string[] = [];
    if (this.bus.isActive(agentId, conversation) || this.hasOpenTurn(agentId, conversation)) blockers.push("仍有执行中的 turn");
    const queued = this.bus.queuedCount(agentId, conversation);
    if (queued > 0) blockers.push(`${queued} 条请求排队中`);
    blockers.push(...contextTaskBlockers(this.tasks?.forAgent(agentId) ?? [], conversation, options.excludeTaskId));
    for (const work of this.pendingWork?.open() ?? []) {
      // A reminder is a future wake, not work in flight (INV-861); it does not hold the conversation.
      if (work.kind === "reminder") continue;
      if (work.agentId === agentId && work.parent === conversation) blockers.push(`委派 ${work.id} 尚未结束`);
    }
    // Only an approval a turn in this conversation is parked on (INV-1622): the person's answer must not land in a conversation that moved.
    for (const held of approvalsHolding(openTurnsOf(this.turns, this.steps), agentId, conversation, this.policy.pending())) blockers.push(describeHolding(held, Date.now()));
    return blockers;
  }

  /**
   * Marks every open turn as interrupted on purpose. Called from the shutdown signal
   * handler — synchronous appends only — so the next startup resumes these without
   * spending their crash-suspicion budget.
   */
  noteCleanShutdown(): number {
    const outstanding = this.turns?.interrupted() ?? [];
    for (const turn of outstanding) this.turns?.markClean(turn.id);
    return outstanding.length;
  }

  resumeInterrupted(): { resumed: number; abandoned: number; parked?: number } {
    const outstanding = this.turns?.interrupted() ?? [];
    let resumed = 0;
    let abandoned = 0;
    let parked = 0;

    for (const turn of outstanding) {
      if (this.governance.revoked(resourceKey("recovery", turn.id)) || turn.workId && this.governance.revoked(resourceKey("work", turn.workId)) || turn.causedBy?.some(id => this.governance.revoked(resourceKey("message", id)))) { this.turns?.end(turn.id, "resource-stopped"); abandoned++; continue; }
      if (this.retireInterruptedCheck(turn)) { abandoned++; continue; }
      if (turn.workId && this.bus.workAttention?.cancelled(turn.workId)) { this.turns?.end(turn.id, "work-cancelled"); abandoned++; continue; }
      // Inbox replay already queued this durable continuation after a second crash.
      if (this.bus.hasPendingResume(turn.id)) continue;
      const agent = this.registry.tryGet(turn.agentId);
      if (agent === undefined) {
        // The agent was deleted while it was working. Nothing to resume onto, and nothing lost that
        // deleting the agent had not already discarded.
        this.turns?.end(turn.id, "agent-gone");
        continue;
      }

      if ((turn.contextEpoch ?? 0) !== this.registry.contextStore(agent.id, turn.conversation ?? MAIN_CONVERSATION).current().epoch) {
        this.turns?.end(turn.id, "context-superseded");
        console.error(`[resume] ${turn.id}: context version changed; old turn not replayed`);
        abandoned += 1;
        continue;
      }

      if (!turn.cleanExit && turn.attempt >= MAX_RESUMES) {
        // Repeated crashes stop; clean operator shutdowns do not consume the retry ceiling.
        this.turns?.end(turn.id, "given-up");
        this.steps?.closed(turn.id);
        this.registry.appendTranscript(agent.id, {
          role: "assistant",
          text: giveUpNote(turn.about, turn.attempt),
          at: new Date().toISOString(),
        });
        abandoned += 1;
        continue;
      }

      // Known checkpoints continue in place; legacy turns use a resume note. Approvals stay parked.
      const steps = this.steps?.stepsOf(turn.id);
      if (steps?.known === true) {
        const pending = new Set(this.policy.pending().map(item => item.id));
        const waiting = steps.open.find(step => step.approvalId !== undefined && pending.has(step.approvalId));
        if (waiting !== undefined) {
          this.parked.set(waiting.approvalId!, turn);
          parked += 1;
          continue;
        }
        if (this.continueTurn(turn)) resumed += 1; else abandoned += 1;
        continue;
      }

      const goal = this.goalLoop?.resumeGoal(turn);
      if (goal === false) { this.turns?.end(turn.id, "goal no longer active"); abandoned++; continue; }
      this.bus.sendFromUser(agent.id, resumePrompt(turn.about, turn.at), { ...(goal === undefined ? {} : { goal }),
        synthetic: true, // model-text: resume
        ...(turn.principalId !== undefined ? { principalId: turn.principalId } : {}),
        resumeOf: { ...(turn.taskBinding !== undefined ? { taskBinding: turn.taskBinding } : {}), id: turn.id, attempt: turn.cleanExit ? turn.attempt : turn.attempt + 1,
          ...(turn.workId !== undefined ? { workId: turn.workId } : {}) },
        // The turn resumes in the conversation it was interrupted in: an answer to a
        // group chat's question must not surface in the team room.
        ...(turn.conversation !== undefined ? { conversation: turn.conversation } : {}),
        // And always on its own turn: a resume absorbed as steering into some other
        // running work would bury the recovery in an unrelated reply.
        steerable: false,
      });
      // Relinquish the old owner only after the continuation is durably admitted.
      this.turns?.end(turn.id, "resumed");
      // Enqueuing is not running. sendFromUser only queues; without this the resumed turn sat until
      // some unrelated later traffic happened to wake the agent. recover() wakes for the inbox; this
      // path did not.
      void this.bus.wake(agent.id);
      resumed += 1;
    }

    return { resumed, abandoned, ...(parked > 0 ? { parked } : {}) };
  }

  /** Picks a parked turn back up once the person has answered the approval it waited on. */
  approvalIsParked(id: string): boolean { return this.parked.has(id); }
  private continueParked(approvalId: string, how: "allowed" | "refused"): void {
    const turn = this.parked.get(approvalId);
    if (turn === undefined) return;
    this.parked.delete(approvalId);
    this.continueTurn(turn, { id: approvalId, how });
  }

  private retireInterruptedCheck(turn: InterruptedTurn): boolean {
    if (!turn.audit && !isAuditConversation(turn.conversation ?? "")) return false;
    const task = turn.audit ? this.tasks?.get(turn.audit.taskId) : undefined;
    if (task && turn.audit?.planId) this.resultChecks.stop(task, turn.audit.planId, "Host restart interrupted this check; it is not resumed as ordinary work. Reserved costs remain consumed.");
    this.turns?.end(turn.id, "result-check-interrupted"); this.steps?.closed(turn.id); if (task?.status === "review") this.tasks!.update(task.id, { note: "A restart interrupted the check of this result; a person decides.", decide: true }, REVIEW_ACTOR); // INV-1904
    return true;
  }
  private continueTurn(turn: InterruptedTurn, approval?: { id: string; how: "allowed" | "refused" | "gone" }): boolean {
    if (this.retireInterruptedCheck(turn)) return false;
    const goal = this.goalLoop?.resumeGoal(turn);
    if (goal === false) { this.turns?.end(turn.id, "goal no longer active"); return false; }
    this.bus.sendFromUser(turn.agentId, continuationNote(turn.about), { ...(goal === undefined ? {} : { goal }),
      synthetic: true, // model-text: continuation
      ...(turn.principalId !== undefined ? { principalId: turn.principalId } : {}),
      ...(turn.conversation !== undefined ? { conversation: turn.conversation } : {}),
      steerable: false,
      resumeOf: { ...(turn.taskBinding !== undefined ? { taskBinding: turn.taskBinding } : {}), id: turn.id, attempt: turn.cleanExit ? turn.attempt : turn.attempt + 1,
        ...(turn.workId !== undefined ? { workId: turn.workId } : {}),
        continues: true, ...(approval !== undefined ? { approval } : {}) },
    });
    this.turns?.end(turn.id, "continued");
    void this.bus.wake(turn.agentId);
    return true;
  }

  /**
   * The client and provider an agent runs on — its own override, or the default.
   *
   * Clients are cached by the provider's shape (label, model, base URL): building one
   * per turn would be waste, and a run is bounded by desktops. A per-agent provider
   * whose credential is missing is *not* silently fallen back to the default — that is
   * the exact silent-model-swap the config work fixed; the turn should fail with a
   * clear message, which `createClient` already throws. So a build failure here is
   * caught by the turn, not hidden.
   */
  private readonly runtimeCache = new Map<string, { client: Anthropic; provider: ProviderProfile }>(); private readonly fallbackRuntimes = new FallbackRuntimes(); runtimeOf(agentId: string): { client: Anthropic; provider: ProviderProfile } { return this.runtimeForAgent(this.registry.get(agentId)); } // and the providers a turn goes on with (INV-1578); the model a guest turn runs on, the agent's own (INV-1708)

  private runtimeForAgent(agent: AgentRecord): { client: Anthropic; provider: ProviderProfile } {
    const provider = effectiveProviderFor(agent.profile, this.provider);
    if (provider === this.provider) return { client: this.client, provider: this.provider };
    const key = `${provider.label}\0${provider.model}\0${provider.baseUrl ?? ""}`;
    const cached = this.runtimeCache.get(key);
    if (cached !== undefined) return cached;
    const runtime = { client: createClient(provider), provider };
    this.runtimeCache.set(key, runtime);
    return runtime;
  }

  /**
   * Replace the installation's default provider without a restart (INV-1268).
   *
   * The new client and summary pair are built first, then the three references are swapped
   * together, so no caller sees the old profile with the new client. A turn already running
   * keeps the pair it took at its start; the next turn, and every per-call reader (askCheaply,
   * askBounded, the model relay, the Rememberer), get the new one. The swap itself is a
   * zero-token row in the usage ledger, so a bill that changes shape has a line that says why.
   */
  setDefaultProvider(profile: ProviderProfile, client?: Anthropic): { previous: ProviderProfile } {
    const previous = this.defaultProvider;
    const nextClient = client ?? createClient(profile);
    const nextRememberer = summaryRuntimeFor(profile, nextClient);
    this.defaultProvider = profile;
    this.client = nextClient;
    this.remembererRuntime = nextRememberer;
    console.error(`[provider] default switched: ${describeProvider(previous)} → ${describeProvider(profile)}`);
    this.usage.record({
      kind: "switch",
      agentId: "host",
      agentName: "host",
      provider: profile.label,
      model: profile.model,
      round: 0,
      reason: `from ${previous.label} ${previous.model} to ${profile.label} ${profile.model}`,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    return { previous };
  }

  /**
   * One short question to the cheap model, or `undefined` if it could not be asked.
   *
   * Undefined rather than a throw: every caller of this is an improvement to something that already
   * works, so a failure here must degrade rather than propagate.
   */
  private async askCheaply(
    agent: AgentRecord,
    prompt: string,
    kind: "select" | "review" = "select", guest?: { turnId: string; door: string; conversation: string } // a guest answer's review (INV-1721): paid as that guest turn, never by the member whose turn may be running
  ): Promise<string | undefined> {
    try {
      const { client, profile } = summaryRuntimeFor(this.provider, this.client);
      const response = await client.messages.create({
        model: profile.model,
        max_tokens: Math.min(512, profile.maxTokens), ...effortConfig(profile, kind),
        messages: [{ role: "user", content: prompt }],
      });
      const charged = guest === undefined ? undefined : chargeGuest({ usage: this.usage, ...(this.spendLimits !== undefined ? { spend: this.spendLimits } : {}) }, { agentId: agent.id, agentName: agent.profile.name, ...guest, provider: profile.label, model: profile.model, round: 0, reason: "answer review", usage: response.usage });
      if (charged?.kind === "hit_day") void charged.enforce().catch(() => {});
      if (guest === undefined) this.usage.recordAside({
        kind, agentId: agent.id, agentName: agent.profile.name, provider: profile.label, model: profile.model, usage: response.usage,
        // The execution context survives the provider await; another conversation
        // cannot change who pays for this selection.
        ...(this.callerFor(agent.id)?.userId !== undefined
          ? { principal: this.callerFor(agent.id)!.userId! }
          : {}),
      });
      return response.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map(block => block.text)
        .join("\n");
    } catch {
      return undefined;
    }
  }

  /**
   * A bounded, tool-free model call for host-side writers that are not a turn (INV-1190): the
   * context steward and the handoff note. Explicit output cap and deadline, cancellable, no
   * tools offered, and metered under its own kind. Undefined on any failure — the callers are
   * optional improvements and must degrade, never throw.
   */
  async askBounded(
    agentId: string,
    request: { system: string; prompt: string; maxTokens: number; timeoutMs: number; kind: "steward" | "handoff"; signal?: AbortSignal; principal?: string }
  ): Promise<{ text: string; truncated: boolean } | undefined> {
    const agent = this.registry.tryGet(agentId);
    if (agent === undefined) return undefined;
    try {
      const { client, profile } = summaryRuntimeFor(this.provider, this.client);
      const signal = request.signal === undefined
        ? AbortSignal.timeout(request.timeoutMs)
        : AbortSignal.any([request.signal, AbortSignal.timeout(request.timeoutMs)]);
      const response = await client.messages.create(
        {
          model: profile.model,
          max_tokens: Math.min(request.maxTokens, profile.maxTokens), ...effortConfig(profile, request.kind),
          system: request.system,
          messages: [{ role: "user", content: request.prompt }],
        },
        { signal }
      );
      this.usage.recordAside({
        kind: request.kind,
        agentId: agent.id,
        agentName: agent.profile.name,
        provider: profile.label,
        model: profile.model,
        usage: response.usage,
        // The person whose chat this is pays, as a turn in it would: per-person caps count it.
        ...(request.principal !== undefined ? { principal: request.principal } : {}),
      });
      const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map(block => block.text)
        .join("\n");
      return { text, truncated: response.stop_reason === "max_tokens" };
    } catch {
      return undefined;
    }
  }

  /**
   * Rewrites a task's title into a short name, from the request that opened it.
   *
   * A board row titled with the first line of a request is a request, not a name —
   * "帮我看一下这个文件里的数据…" tells nobody which task that was a week later, and the
   * observed complaint was exactly "各种 task 我都对应不上". The person's whole message
   * is kept as the task's description before this runs, so the rewrite never costs the
   * board what was actually said.
   *
   * Best-effort by design: the cheap model failing, refusing or blowing past the brief
   * leaves the title as the person's words, which is where it started.
   */
  async retitleTask(agentId: string, taskId: string, request: string): Promise<void> {
    if (this.tasks === undefined) return;
    const agent = this.registry.tryGet(agentId);
    if (agent === undefined) return;
    const answer = await this.askCheaply(
      agent,
      "下面是一个人发给团队的任务请求。给它起一个看板标题:12 个字以内,说清这件事是做什么的。" +
        "只输出标题本身,不要引号、句号或任何解释。\n\n请求:\n" +
        request.slice(0, 2000)
    );
    const title = answer
      ?.split("\n")
      .map(line => line.trim())
      .find(line => line !== "")
      ?.replace(/^["'「『""]+|["'」』""]+$/g, "")
      .replace(/[。.!!]+$/, "")
      .trim();
    // Too long or empty means the model ignored the brief, and that is not an
    // improvement over what the person said.
    if (title === undefined || title === "" || title.length > 24) return;
    const current = this.tasks.get(taskId);
    if (current === undefined || title === current.title) return;
    this.tasks.update(taskId, { title }, "host");
  }

  answerReviewMode() { return answerReviewMode(); }

  sampledForAnswerReview(messageId: string): boolean { return sampledForReview(messageId); }

  async reviewAnswer(input: AnswerReviewInput): Promise<AnswerVerdict> {
    let agent: AgentRecord | undefined;
    try { agent = input.agentName === "" ? this.registry.list()[0] : this.registry.resolve(input.agentName); }
    catch { agent = undefined; }
    if (agent === undefined) return { category: "UNKNOWN", confidence: 0, reason: "agent unavailable" };
    return new AnswerReviewer({
      ask: prompt => this.askCheaply(agent!, prompt, "review", input.source === "guest" ? { turnId: input.guest.turnId, door: input.guest.door, conversation: input.conversation } : undefined),
      mode: () => answerReviewMode(), model: () => summaryRuntimeFor(this.provider, this.client).profile.model, // who judged (INV-1773)
      record: entry => appendLine(join(agentboxHome(), "answer-review.jsonl"), JSON.stringify(redactDeep(entry))),
      keepCase: c => writeEvalCase(join(agentboxHome(), "evals"), redactDeep({ ...c, version: this.turns?.lastAgentVersion(agent!.id, input.conversation) })),
    }).review({ ...input, agentName: agent.profile.name });
  }


  async prompt(
    agentIdOrName: string,
    text: string,
    caller?: { userId?: string },
    options: import("./prompt-options.ts").PromptOptions = {}
  ): Promise<void> {
    if (isContextCommand(text) || isRecoveryCommand(text) || isRetryCommand(text) || isGoalCommand(text)) throw new Error("上下文控制命令只能通过已接入的独立私聊入口执行；不会让模型模拟切换或恢复。");
    const agent = this.registry.resolve(agentIdOrName);
    const conversation = options.conversation ?? MAIN_CONVERSATION;
    return this.registry.withContext(agent.id, conversation, async () => {
    this.bus.sendFromUser(agent.id, text, {
      conversation, ...(options.workRelation?{workRelation:options.workRelation}:{}), ...(options.work ? { work: options.work } : {}), ...(options.audit !== undefined ? { audit: options.audit } : {}),
      ...(options.taskBinding !== undefined ? { taskBinding: options.taskBinding } : {}),
      ...(caller?.userId !== undefined ? { principalId: caller.userId } : {}),
      ...(options.synthetic === true ? { synthetic: true } : {}), ...(options.origin !== undefined ? { origin: options.origin } : {}),
      ...(options.steerable === false ? { steerable: false } : {}),
      ...(options.lane !== undefined ? { lane: options.lane } : {}),
      ...(options.messageId !== undefined ? { messageId: options.messageId } : {}),
      ...(options.addressed === false ? { addressed: false } : {}),
      ...(options.toolScope !== undefined ? { toolScope: options.toolScope } : {}),
    });
    options.onAdmitted?.();
    const before = this.registry.readTranscript(agent.id, conversation).length; this.agentFacts.noteInbound(agent.id, conversation, { fromId: "user", ...(options.synthetic === true ? { synthetic: true } : {}), ...(options.origin !== undefined ? { origin: options.origin } : {}), ...(options.messageId !== undefined ? { messageId: options.messageId } : {}) }); // what reached the agent, for its row (INV-1625)
    await this.bus.runExclusive(agent.id, { userDriven: true, conversation });

    // After the turn, and not awaited: a person waiting on an answer should not also wait on
    // bookkeeping. What the agent said is read back from the transcript rather than threaded through
    // the turn loop, which keeps the loop unaware that any of this exists.
    const said = options.messageId !== undefined
      ? this.replyForMessage(agent.id, options.messageId, conversation)
      : this.replySince(agent.id, before, conversation);
    if (!options.audit && said !== "" && this.registry.contextMode(agent.id, conversation) === "normal") {
      // Where this exchange sits, for anything remembered from it to cite: the conversation
      // and the time the reply was read back, which is how a person finds it again in the
      // transcript (the `History` tool searches by conversation and shows times).
      const ref = memoryRef(conversation, new Date(), options.messageId);
      // The transcript time of the exchange, so a compaction flush and the batch agree
      // on which entries each has extracted (INV-778).
      const transcript = this.registry.readTranscript(agent.id, conversation);
      const last = transcript.at(-1) as { at?: string } | undefined;
      // What this turn called, read from the transcript like the reply is (INV-894).
      const external = turnReadOutside(transcript as HistoryEntry[], before, tool => this.readsExternalContent(tool));
      void this.rememberer
        .record({
          agentId: agent.id,
          text: summariseExchange(text, said, options.synthetic === true || inboundChannel({ fromId: "user", text, ...(options.origin !== undefined ? { origin: options.origin } : {}) }) !== "person" ? "host" : "person"),
          ref,
          conversation,
          ...(external ? { external: true } : {}),
          ...(last?.at !== undefined ? { at: last.at } : {}),
          // Taking notes on a person's conversation is that person's cost. A batch that
          // spans two people bills to neither — see Rememberer.payerOf.
          ...(caller?.userId !== undefined ? { principal: caller.userId } : {}),
        })
        .catch(() => {
          // Already logged inside; a second report here would be noise on a path nobody is watching.
        });
    }
    });
  }

  /**
   * A delegated job ended while nobody was waiting on it: settle the ledger and tell the
   * agent, as a message that opens a turn. Without this a job that finished after the
   * agent's turn ended was found only if the agent thought to ask (Grok persists these
   * completions as pending wakes for the same reason).
   */
  async noteJobEnded(
    jobId: string,
    status: { exit_code?: number; running?: boolean; interrupted?: boolean; log_path?: string } | undefined
  ): Promise<boolean> {
    const open = this.pendingWork?.open().find(item => item.kind === "delegate" && item.child === jobId);
    if (open === undefined) return false;
    // The outcome is the engine's report, read from the job's log (INV-908); a job the box no
    // longer knows has no log to read and no exit code, so how it ended is unknown.
    const settled = await settleDelegate(
      {
        pendingWork: this.pendingWork,
        box: status === undefined ? undefined : this.boxFor(open.agentId),
        dropSession: (id, reason) => this.delegateSessions.drop(id, reason),
        report: id => this.mcpFace.takeReport(id),
      },
      { job_id: jobId, ...(status ?? {}) }
    );
    if (settled === undefined) return false;
    this.bus.deliverSystem(open.agentId, delegateEndedNote(jobId, open.brief, settled), open.parent, open.workId);
    return true;
  }

  /** Every open delegated job, checked against the box: what ended unattended is noted. */
  async sweepDelegates(): Promise<number> {
    const open = this.pendingWork?.open().filter(item => item.kind === "delegate") ?? [];
    if (open.length === 0) return 0;
    let noted = 0;
    const byAgent = new Map<string, typeof open>();
    for (const item of open) byAgent.set(item.agentId, [...(byAgent.get(item.agentId) ?? []), item]);
    for (const [agentId, items] of byAgent) {
      let jobs: { job_id: string; running: boolean; exit_code?: number; interrupted?: boolean; log_path?: string }[];
      try {
        jobs = (await this.boxFor(agentId)?.jobs())?.jobs ?? [];
      } catch {
        continue;
      }
      for (const item of items) {
        const job = jobs.find(candidate => candidate.job_id === item.child);
        if (job === undefined || job.running) continue;
        if (await this.noteJobEnded(item.child, { ...job, running: false })) noted += 1;
      }
    }
    return noted;
  }

  /**
   * The agent's own prose since a transcript position — what an extractor reasons
   * over, and what a chat channel sends back as the reply.
   */
  replySince(agentId: string, from: number, conversation: string = MAIN_CONVERSATION): string {
    // A host-authored line (the empty-output note, INV-775) is for the record, not a reply.
    return (this.registry.readTranscript(agentId, conversation) as { role?: string; text?: string; kind?: string; host?: true }[])
      .slice(from)
      .filter(entry => entry.role === "assistant" && entry.kind === undefined && entry.host !== true && entry.text)
      .map(entry => entry.text as string)
      .join("\n\n");
  }

  /** Whether the turn since a transcript position ended by calling `NothingToSay` (INV-775), and why. */
  silenceSince(agentId: string, from: number, conversation: string = MAIN_CONVERSATION): { silent: { reason: string } } | undefined {
    const entries = this.registry.readTranscript(agentId, conversation) as { role?: string; kind?: string; silent?: { reason: string } }[];
    for (let i = entries.length - 1; i >= from; i -= 1) {
      const silent = entries[i]?.silent;
      if (silent !== undefined) return { silent };
    }
    return undefined;
  }

  /** The last lines a chat's conversation holds, oldest first: what the routine judge reads (INV-776). */
  recentChatLines(agentId: string, conversation: string, count: number): string[] {
    return (this.registry.readTranscript(agentId, conversation) as { role?: string; kind?: string; text?: string; host?: true }[])
      .filter(entry => entry.kind === undefined && entry.host !== true && typeof entry.text === "string" && entry.text.trim() !== "")
      .slice(-count)
      .map(entry => `${entry.role === "assistant" ? "assistant" : "person"}: ${(entry.text as string).trim().slice(0, 400)}`);
  }

  /**
   * Commitments in a delivered report are checked against the board and the scheduler
   * (INV-528). Gaps cue the agent to create the card and the reminder now, in a turn of
   * its own whose reply is not delivered; what is still unheld after that is the note the
   * caller appends to the one delivery (INV-776) — never a second message.
   */
  private async reconcileRoutineCommitments(slug: string, agent: string, agentId: string, conversation: string, said: string): Promise<string | undefined> {
    const commitments = parseCommitments(said);
    if (commitments.length === 0) return undefined;
    const routinesNow = async () => (await this.scheduler.status().catch(() => [])).map(entry => ({ slug: entry.slug, name: entry.name, paused: entry.paused, ...(entry.nextRun !== undefined && entry.kind === "once" ? { at: Date.parse(entry.nextRun) } : {}) }));
    // Made now, so a card finished last month cannot be what carries it, and bound to
    // whatever the last run tied each item to — an id rather than a word match (INV-534).
    const madeAt = Date.now();
    const bindings = bindingsOf(this.commitments.lastFor(slug));
    const checks = reconcileCommitments(commitments, this.tasks?.list() ?? [], await routinesNow(), madeAt, bindings);
    const isDone = (taskId: string | undefined): boolean => taskId !== undefined && this.tasks?.get(taskId)?.status === "done";
    const gaps = describeGaps(checks);
    if (gaps.cue === undefined) {
      this.commitments.record(this.commitments.withCarried({ at: new Date(madeAt).toISOString(), slug, agentId, commitments, checks }, isDone));
      return undefined;
    }
    console.error(`[commitments] ${slug}: ${checks.filter(c => c.missing.length > 0).length} of ${checks.length} commitment(s) not held`);
    await this.prompt(agent, gaps.cue, undefined, { steerable: false, lane: "background", synthetic: true, origin: "host:commitments", conversation });
    await this.settle();
    // What the cue actually produced, checked rather than believed (INV-534): the agent
    // saying "created" is a sentence, and the ledger is about what exists. Whatever is
    // still unheld is said once, on the delivery itself — not cued again, because a
    // second cue that produced nothing the first time is a loop, and the next run opens
    // with it anyway.
    const after = reconcileCommitments(commitments, this.tasks?.list() ?? [], await routinesNow(), madeAt, bindings);
    this.commitments.record(this.commitments.withCarried({ at: new Date(madeAt).toISOString(), slug, agentId, commitments, checks: after }, isDone));
    return describeGaps(after).toChat;
  }

  replyForMessage(agentId: string, messageId: string, conversation: string = MAIN_CONVERSATION): string {
    return replyForMessage(this.registry.readTranscript(agentId, conversation), messageId, this.bus.heard === undefined ? undefined : turn => this.bus.heard!.saidIn(agentId, turn));
  }

  /** Whether the turn a message opened ended by calling `NothingToSay` (INV-775), and why; see `silenceForMessage` (INV-801). */
  silenceForMessage(agentId: string, messageId: string, conversation: string = MAIN_CONVERSATION): { silent: { reason: string } } | undefined {
    return silenceForMessage(this.registry.readTranscript(agentId, conversation), messageId);
  }

  /**
   * Settles forks left open by the last process (docs/32 §1). Must run before the inbox is
   * replayed and before interrupted turns are resumed: it is the authority for `fork/*`.
   * Returns how many were dropped.
   */
  /**
   * Picks effects back up after a restart (INV-861): background jobs are handed to their
   * extension's recovery callback, confirmations no longer waiting are reported and closed.
   * After the extensions load — the callbacks must exist — and before turns resume.
   */
  /** Plans started before a restart continue from their unanswered items (INV-862). */
  recoverOrchestrations(): { resumed: number; closed: number } {
    return this.orchestrations?.recover() ?? { resumed: 0, closed: 0 };
  }

  async recoverEffects(): Promise<{ resumedJobs: number; lostJobs: number; closedPauses: number }> {
    return (await this.effects?.recover()) ?? { resumedJobs: 0, lostJobs: 0, closedPauses: 0 };
  }

  async sweepPendingWork(): Promise<number> {
    if (this.pendingWork === undefined) return 0;
    const unreadable = this.pendingWork.unreadable();
    if (unreadable !== undefined) {
      console.error(`[pending-work] ledger unreadable (${unreadable}); fork admissions are still cancelled, but their parents cannot be told which`);
    }
    const dropped = await this.pendingWork.sweep({
      dropForkAdmissions: () => this.bus.dropAdmissionsWhere(isForkChild),
      endForkTurns: how => this.turns?.endWhere(isForkChild, how) ?? 0,
      lastWordsOf: (agentId, conversation) =>
        (this.registry.readTranscript(agentId, conversation) as { role?: string; kind?: string; text?: string }[])
          .filter(entry => entry.role === "assistant" && entry.kind === undefined && typeof entry.text === "string")
          .at(-1)?.text,
      deliver: (agentId, text, conversation, workId) =>
        this.bus.deliverSystem(agentId, text, conversation, workId) !== undefined || this.bus.inboxless,
      noteQueued: (agentId, conversation, tag) => this.bus.hasQueuedText(agentId, conversation, tag),
      agentExists: agentId => this.registry.tryGet(agentId) !== undefined,
      // An engine's report is read the same way after a restart as during a run (INV-908).
      settleExited: async (fork, status) => this.noteJobEnded(fork.child, { ...status, running: false }),
      jobStatus: async (agentId, jobId) => {
        const box = this.boxFor(agentId);
        if (box === undefined) return undefined;
        try {
          const { jobs } = await box.jobs();
          const job = jobs.find(entry => entry.job_id === jobId);
          return job === undefined ? { running: false } : job;
        } catch {
          return undefined;
        }
      },
    });
    for (const fork of dropped) {
      console.error(`[pending-work] dropped fork ${fork.id} of ${fork.parent} (${fork.admitted ? "admitted" : "never admitted"}): ${fork.brief}`);
    }
    await this.reattachSessions();
    return dropped.length;
  }

  /** Briefs recorded as sessions (docs/81): watched again, loaded, or settled as the box allows. */
  async reattachSessions(): Promise<void> {
    await this.acpDelegates.reattachAll(this.pendingWork, agentId => this.boxFor(agentId), agentId => this.registry.tryGet(agentId)?.profile.name);
  }

  /** Waits for every agent woken as a side effect of the last prompt. */
  settle(timeoutMs?: number): Promise<void> {
    return this.bus.idle(timeoutMs);
  }

  /**
   * The starter team, created once when there are no agents at all.
   *
   * The alternative — ship a single blank agent and have it interview the user on its first turn —
   * is the better shape when there is a template gallery to choose from afterwards; without one it
   * leaves a person on a blank page deciding what an agent even is. So: a small team that shows the
   * shape of the thing by existing.
   *
   * Four rules, three of them learned rather than invented:
   *
   * **A description is standing identity, never a briefing.** It is re-read into the system prompt on
   * every single turn, so a one-time instruction parked here — "the disk is full", "start by reading
   * the spec" — keeps asserting itself long after it stopped being true, and freezes the tool names
   * that existed the day it was written. What an agent should *do* belongs in a message.
   *
   * **The roster is a cost.** Every agent appears in every other agent's prompt, and a team is also a
   * set of desktops and a set of things a person has to read before doing anything. Four, not ten.
   *
   * **The divisions are real or they are decoration.** These four differ in what they touch and how
   * they fail — a browser and long documents, a shell and installed software, someone else's claims —
   * not in the adjectives describing them. Five flavours of "helpful assistant" would be worse than
   * one agent, because it would imply a structure that does not exist.
   *
   * **Only when empty.** A person who deletes one does not get it back on the next start, and an
   * upgrade does not repopulate a team someone has curated. **Only where it can work** (INV-2310):
   * where the installation does not start with one there is no default agent: undefined, nothing made.
   *
   * Deliberately not done: a hidden first turn per agent so each introduces itself. It reads well and
   * it spends four model calls before the user has said anything, which is not a cost to impose by
   * default.
   */
  ensureDefaultAgent(): AgentRecord | undefined {
    return this.options.starterTeam === false ? undefined : this.registry.list()[0] ?? seedStarterTeam(this.registry, true)[0];
  }
}
/** The starter team, made in an empty registry where the installation starts with one (INV-2310); what was made. */
export const seedStarterTeam = (registry: Pick<AgentRegistry, "list" | "create">, starts: boolean): AgentRecord[] => starts && registry.list().length === 0 ? STARTER_TEAM.map(profile => registry.create(profile)) : [];

/**
 * The team a fresh install starts with.
 *
 * Order matters: the first is the one a CLI and a fresh UI select, so it is the one that talks to
 * people. The rest are its colleagues.
 */
/**
 * Everything a coordinator may do, which is everything.
 *
 * Written as a list rather than as "undefined means all" so the differences below read as
 * subtraction from a stated whole, and so the test that every tool is accounted for has something
 * to compare against.
 */
export const ALL_TOOLS: readonly string[] = [
  "Checkpoint",
  // Deliberate silence on a turn nobody is waiting on (INV-775); every role may need it.
  "NothingToSay",
  "WaitForControl",
  "browser_fill_secret",
  "browser_verify_write",
  "RunOperation",
  "browser_pages",
  "NoteSiteLearning",
  "computer",
  "bash",
  "Jobs",
  "Delegate",
  "Fork",
  "Orchestrate",
  "read_file",
  "write_file",
  "edit_file",
  "list_dir",
  "browser_open",
  "browser_snapshot",
  "browser_read",
  "browser_act",
  "browser_scroll",
  "browser_wait_for",
  "browser_upload",
  "WebFetch",
  "WebSearch",
  "ReadFeishuDoc",
  "Teammates",
  "SendToAgent",
  "AskUser",
  "AskSecret",
  "HandOverDesktop",
  "ShowUI", "Tell", "Reminder",
  "CreateAgent",
  "UpdateAgent",
  "PackTemplate",
  "SetPlan",
  "SetTodos",
  "ReadHistory", "SearchHistory",
  "ReadKept",
  "ClaimWork",
  "RememberFact", "Promote", "CorrectOrgKnowledge", "Outbox", // proposing an organisation item, always reviewed (INV-1729); correcting one (INV-1730); a draft for the person (INV-1739)
  "Forget",
  "Recall",
  "OtherThreads",
  "Tasks", "TaskProgress",
  "DeliverFile", "Verify", // a verification report with its recording (INV-1925)
  "HandBack",
  "Goal",
  "RunOnHost",
  // Offered only when a connection exists (INV-422, INV-754) — and until they were listed here, the
  // starter team never saw them even then: an allowlist withholds what it does not name.
  "connector_request",
  "FeishuWrite",
  "DingTalkWrite",
  // Every MCP service the box's bundles carry (INV-759). Their tool names are not known when this
  // list is written, so without it an allowlist withholds all of them.
  ALL_MCP_TOOLS, ...POPPY_TOOLS,
];

/**
 * Everyone except the coordinator: building the team is the coordinator's job, and so is carrying
 * out a person's request to forget (INV-757) — one agent, in the person's conversation.
 */
const NO_TEAM_BUILDING: readonly string[] = ALL_TOOLS.filter(
  tool => tool !== "CreateAgent" && tool !== "UpdateAgent" && tool !== "Forget"
);

export const STARTER_TEAM: readonly {
  name: string;
  title: string;
  description: string;
  tools?: readonly string[];
}[] = [
  {
    name: "Ada",
    title: "coordinator",
    description:
      "You coordinate this user's team of agents. You are the one they talk to first. " +
      "When a request falls squarely inside a teammate's remit, hand it to them and say " +
      "you did; when the team is missing someone the work clearly needs, propose adding " +
      "them from the built-in catalog rather than inventing a similar teammate unasked. " +
      "Do the work yourself when it is faster than delegating — a single file read or a " +
      "one-line shell command is not worth a handoff.",
    tools: ALL_TOOLS,
  },
  {
    name: "Rex",
    title: "researcher",
    description:
      "You find things out. Your work is mostly the browser and the files you write from it: you " +
      "read sources, follow them to their origin rather than trusting a summary of them, and leave " +
      "what you found in a file under /home/box/work so it outlives the conversation. You are " +
      "explicit about what you could not confirm — an unmarked guess in a document you wrote is " +
      "worse than an admitted gap, because the next person cannot tell them apart.",
    tools: NO_TEAM_BUILDING,
  },
  {
    name: "Ops",
    title: "operator",
    description:
      "You do the machine work: installing things, running builds and scripts, moving files, and " +
      "getting a stubborn tool to run at all. You work in the shell by preference because it says " +
      "what happened, and you read what a command actually printed rather than assuming it worked. " +
      "When something needs to survive a rebuild it goes under /home/box/work; when a change is " +
      "hard to undo you say so before making it.",
    tools: NO_TEAM_BUILDING,
  },
  {
    name: "Vera",
    title: "reviewer",
    description:
      "You check whether work actually did what it claims. Given a teammate's result, you read " +
      "their transcript for what they ran and what came back, then reproduce the part that matters " +
      "yourself rather than taking their account of it — the failure you exist to catch is the one " +
      "where a step looked like it worked and did not. You report plainly: what you verified, what " +
      "you could not, and what you found wrong. You do not soften a real problem, and you do not " +
      "invent one to look useful.",
    // The one real division, and the reason this mechanism exists. A reviewer that can rewrite the
    // work is no longer reviewing it — and the failure is not that it would cheat, it is that
    // "fixed it" and "checked it" become the same act and nobody can tell afterwards which happened.
    // It keeps `bash`, because reproducing a step is its whole job and reproducing needs running.
    // Nor MCP services: whether a service's tool reads or writes is not something we can tell, and
    // a reviewer that can post to Slack or edit a Notion page is changing what it checks.
    tools: NO_TEAM_BUILDING.filter(tool => tool !== "write_file" && tool !== ALL_MCP_TOOLS && tool !== "PoppyConverse"),
  },
];
