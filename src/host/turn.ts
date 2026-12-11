import { commitToolResults } from "./tool-outcome.ts";
import type { ResultChecks } from "./result-check-policy.ts";
import {workBox} from "./work-executor.ts";
import { closesWithTurn, planHolds } from "./task-attention.ts"; import { owedCount, owedTo } from "./work-owed.ts";
import { POPPY_TOOLS } from "./poppy-tools.ts";
import { needsComputer } from "./tool-capabilities.ts"; import { EVAL_WITHHELD_TOOLS, MissingTools } from "./missing-tools.ts";
import { SIDE_TURN_NOTE, sideTurnBudget } from "../agents/side-work.ts";
import { waitHow, whyWaiting, workHistoryConversation, workRegistry } from "../agents/work-attention.ts";
import { progressContext as openProgressContext, selectedProgressBinding } from "./progress-admission.ts";
import { admittedTaskBinding, takenTaskBinding, hasAdmittedTask } from "./execution-binding.ts";
import { observeExecution, observedReplay } from "./execution-observer.ts";
/**
 * The agent turn loop.
 *
 * A manual tool-use loop rather than the SDK's tool runner, because a turn here
 * has to be abortable mid-flight: a priority message from a teammate supersedes
 * background work, and the abort has to land between tool calls.
 */

import type { TurnEvent, TurnSink } from "./turn-events.ts";
import type { TurnEnd } from "./turn-run.ts";
export type { TurnEvent } from "./turn-events.ts";
import { actsOnTheBox, needsFreshObservation } from "./tool-freshness.ts";
import { reserveFailedModelSpend } from "./failed-model-spend.ts";
import { ModelRetries } from "./model-retries.ts";
import { watchModelStream, waitForRetry } from "./model-stream.ts";
import { SEND_NOW, stepInterrupt } from "../agents/step-interrupt.ts";
import { notRun, runToolBatch, type BatchCut } from "./tool-batch.ts";
import { hostBoxWrite } from "./host-box.ts"; import { workDir } from "./box-paths.ts";
import { randomUUID } from "node:crypto";
import { buildInfo } from "./build-info.ts";
import { envNumber, hostTokens } from "../config.ts";
import type Anthropic from "@anthropic-ai/sdk";
import type { AgentRecord, AgentRegistry } from "../agents/registry.ts";
import type { AgentBus, InboundMessage } from "../agents/bus.ts"; import { speakersOf } from "./question-expiry.ts";
import type { BoxClient } from "../box/client.ts";
import type { Tracer } from "./trace.ts";
import { GENAI_SEMCONV, genAiProviderName, truncateForEvent } from "./trace.ts";
import type { DisplayLease } from "../box/display-lease.ts";
import { STOPPED_REASON, type PolicyGate } from "./policy.ts";
import type { Claims } from "./claims.ts";
import type { FileVersions } from "./files.ts";
import type { StepLedger, TurnLedger, ResumeMarker } from "./resume.ts";
import { approvalOutcomeResult, changedPromptSegments, notStartedResult, outcomeUnknownResult, type PromptFingerprint } from "./resume.ts";
import { idempotencyOf } from "../protocol/idempotency.ts";
import type { PendingWork } from "./pending-work.ts";
import { admittedAudit, auditCurrent, auditToolAllowed, AUDIT_READ_TOOLS, isAuditConversation } from "./audit-context.ts";
import type { Effects } from "./effects.ts";
import type { Orchestrations } from "./orchestrate.ts";
import type { McpFace } from "./mcp-face.ts";
import type { ModelRelay } from "./model-relay.ts";
import type { AcpDelegates } from "./acp-delegate.ts";
import type { DelegateSessions } from "./delegate-sessions.ts";
import { classifyFailureOf, classifyStructuredFailureOf, keepFirstSpecific, type FailureCategory } from "./failure-taxonomy.ts";
import { visibleTo, type Skill } from "./skills.ts";
import {
  classifyLimit,
  continuationPrompt,
  detectLoop,
  loopReport,
  MAX_CONTINUATIONS,
  signatureOf,
  stateHashOf,
  type RoundRecord,
} from "./progress.ts";
import {
  decideRetry, classifyFailure, modelConnectionFailed, turnFailedNote,
} from "./transient.ts"; import { keyOf as fallbackKey, nextFallback, switchLine, type Runtime as FallbackRuntime } from "./provider-fallback.ts";
import { cacheMetering, cacheReadShare, type UsageKind, type UsageLog, type UsageRecord } from "./usage.ts"; import type { SpendLimits, SpendVerdict } from "./spend-limits.ts";
import { chooseRelevant, memoryProjectionManifest, SHARED_CHAR_BUDGET, type MemoryRecall } from "./memory.ts"; import { recallable } from "./memory-scope.ts"; import type { OrgKnowledge } from "./org-knowledge.ts"; import type { MemoryConflicts } from "./memory-conflicts.ts";
import { egressDeniedBlock, type NetworkEventLog } from "../egress/events.ts";
import { needsReview, type ReviewInput, type ReviewMode, type Verdict } from "./auto-review.ts";
import type { HookRunner } from "./hooks.ts";
import { laneOf } from "../agents/bus.ts"; import { entryChannel, givesTasks, inboundChannel } from "./model-text.ts";
import { TEMPLATE_SETUP_TOOLS } from "./template.ts";
import {
  activeWindow,
  buildSummaryPrompt,
  compactionUrgency,
  pendingHasDrifted,
  pendingIsUsable,
  type PendingSummary,
  noteContextWindow,
  policyForModel,
  repairPairs,
  noteRealInputTokens,
  pruneOldImages,
  shouldPruneImages,
  chooseCutPoint,
  calibratedTokens,
  CompactionGuard,
  choosePinnedEntries,
  choosePersonWords,
  renderPersonWords,
  CHARS_PER_TOKEN,
  PINNED_TOKEN_CAP,
  SURVIVOR_TOKEN_CAP,
  sanitizePinnedEntry,
  droppedEntry,
  estimateRequestTokens,
  extractAnchors,
  missingSummaryHeadings,
  estimateTokens,
  SUMMARY_WORD_CAP,
  summaryEntry,
  clampSummaryToBudget,
  personAuthoredText, type HistoryEntry,
  replacedRange,
  type SummaryEntry,
} from "./compaction.ts";
import { anchorOf } from "./history.ts"; import { nothingToFold, summaryInputFor } from "./summary-input.ts"; import { carriedBy, withoutExemplars } from "./summary-carry.ts";
import { DURABLE_RESULT_CHARS, type ResolutionConfig } from "../protocol/index.ts";
import type { KeptEvidence } from "./resume.ts";
import { keepToolResult, readKeptSources, RESULT_KEPT_MARKER } from "./results.ts"; import { requestHistory } from "./cold-results.ts";
import { keptPointer, parseKeptPointer } from "./fetched.ts";
import { checkQuotes, quoteReportLine } from "./quote-check.ts"; import { answerAfterSendBack, NOT_YET_SEEN } from "./sent-back.ts"; import { unrequestedTurn } from "./turn-standing.ts";
import { deliverableReport, MAX_DELIVERABLE_NUDGES, outboxFindings } from "./deliverables.ts";
import type { BoxClass } from "../box/access.ts";
import { emptySectionFaults, buildSystemPromptParts, buildTurnPrompt,
  chatFilesRoot, turnReminderFor, WORK_SCOPE_NOTE,
} from "./prompt.ts";
import { closingNudge, guardsEnabled, readsAsChinese } from "./guards.ts"; import { TurnGuards } from "./turn-guards.ts";
import { malformedNudge, malformedOutput, sanitizeHistoryText } from "./output-integrity.ts";
import { type GoalTurnReport, isWorkingTool } from "./goal-loop.ts";
import type { BudgetSlice } from "./long-request.ts";
import { isReadTool, readLoadNudge, readLoadNudgeDue } from "./read-load.ts";
import { commandIsConfirmed, type GoalGate } from "./goal-gate.ts"; import { recordedEndsNote } from "./job-end.ts";
import { DEFAULT_TOKEN_WEIGHTS, weightedCost } from "./goal-mode.ts";
import {
  BOOKKEEPING_TOOLS,
  FORK_PROMPT_LINE,
  isForkConversation,
  PARALLEL_SAFE_TOOLS,
  PERSON_FACING_TOOLS,
  PERSON_RESPONSE_TOOLS,
  SILENCE_TOOL,
  PARALLEL_TOOL_LIMIT,
  buildTools, toolOffers, toolsInBox, HOST_EXECUTION_UNAVAILABLE,
  dispatchTool, boxErrorOutcome,
  type ToolContext,
  type ToolOutcome,
  describeCall,
} from "./tools.ts"; import { delegateIn } from "./delegate-tool.ts";
import { extractForwardedRequest } from "./fork-handoff.ts";
import { resolveForkRuntime } from "./worktree-isolation.ts";
import type { HostRunner } from "./host-runner.ts"; import { TELL } from "./tell.ts";
import type { Vault } from "./vault.ts";
import type { OAuthGate } from "./oauth.ts";
import type { TaskStore } from "./tasks.ts";
import type { ScopeStore } from "./scopes.ts";
import { checkpointSummary, type DurableState } from "./durable.ts";
import { narrowSkills, type BundleStore } from "./bundles.ts";
import { readInstallationInstructions } from "./place.ts";
import { agentVersionOf } from "./agent-version.ts";
import { changeNotice, readStanding, takeChanges } from "./standing.ts";
import type { McpManager } from "./mcp.ts";
import { TOOL_BUDGET_WARNING } from "./mcp.ts";
import { imageRefusalOf, replaceRefusedImages } from "./image-refusal.ts";
import { budgetReport, budgetWarning, replayNote, TurnBudget, type TurnBudgetConfig } from "./turn-budget.ts";
import { writePathKey, writePaths } from "./write-path.ts";
import { outboundRedactor, redactEvent, redactResult } from "./redact-outbound.ts";
import { executionTarget, lookupPair, splitRoster } from "./tool-roster.ts";
import { narrowTools, toolAllowed } from "./scopes.ts";
import { conversationIdFor, MAIN_CONVERSATION } from "../agents/registry.ts";
import { effortConfig, summaryRuntimeFor, type Effort, type ProviderProfile } from "./provider.ts";
import { type LocalReach, offersLocal } from "./local-reach.ts";

/**
 * Round cap.
 *
 * This is a runaway guard, not a task budget. It has to be generous: one round is
 * one model turn, and a real GUI task spends a round per click, so a browser
 * workflow can legitimately run well past a hundred. Set it near the plausible
 * ceiling of honest work and treat reaching it as a fault rather than a finish —
 * a silent stop looks exactly like a completed turn, which is the worst way to
 * fail.
 */
const MAX_ROUNDS = envNumber("AGENTBOX_MAX_ROUNDS", 400);

/**
 * How many of the most recent screenshots survive an in-turn prune.
 *
 * One, because one is what the decision needs: an agent choosing where to click needs the screen as
 * it is now. Two is defensible for before/after comparisons and costs another ~1,600 tokens a round.
 */
const KEEP_IMAGES = envNumber("AGENTBOX_KEEP_IMAGES", 1);

/**
 * How many times one turn may shed content and retry after the provider rejects the request.
 *
 * Bounded so a provider that rejects everything cannot become an infinite loop. Each attempt sheds
 * strictly more than the last, so three is enough to go from "all screenshots" to "one" to "none".
 */
const MAX_SHED_ATTEMPTS = envNumber("AGENTBOX_MAX_SHED_ATTEMPTS", 3);
/** How many malformed replies (INV-761) one turn may discard and ask again for. */
const MAX_MALFORMED_RETRIES = 1;

/**
 * Below this many characters, text preceding bookkeeping-only tool calls is an aside
 * ("我先把这个记下来"), not a filed answer worth promoting into the reply. The named
 * risk in the R32 plan: without a floor, a genuine one-line acknowledgement followed
 * by the write-down it announces would be delivered as the answer.
 */
const FILED_ANSWER_FLOOR = 80;

/** What kind of "too big" a provider is complaining about, or undefined if it is not that. */
export type Overflow = "context-window" | "too-many-images" | "refused-image";

/**
 * Reads a provider error for the two distinct ways a request can be too large.
 *
 * They are separate because the fixes are separate: a context-window overflow is about total tokens
 * and is helped by dropping anything, while an image-count limit is about the *number* of images
 * regardless of size and is only helped by dropping images. Treating them as one thing means
 * shedding text to fix an image-count error and failing again with the same message.
 *
 * Matched on message text because that is what providers actually give us — status codes are shared
 * with unrelated failures, and an over-broad match here would turn a genuine bug into a silent
 * retry. Hence the specific phrases rather than a search for "token" or "large".
 */
export function classifyOverflow(error: unknown): Overflow | undefined {
  // An image the provider cannot read (INV-1353) is recovered the same way: take it out, retry.
  if (imageRefusalOf(error) !== undefined) return "refused-image";
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const imagePhrases = [
    "too many images",
    "too many images or documents",
    "too much media",
    "image count",
  ];
  if (imagePhrases.some(phrase => message.includes(phrase))) return "too-many-images";

  const contextPhrases = [
    "context window",
    "context_window",
    "prompt is too long",
    "context length",
    "context_length_exceeded",
    "maximum context",
    "input length and `max_tokens` exceed",
    "input token limit",
    "too many total text bytes",
    "request too large",
  ];
  if (contextPhrases.some(phrase => message.includes(phrase))) return "context-window";
  return undefined;
}

/**
 * Whether re-executing this call changes nothing outside the conversation.
 *
 * The declaration a resumed turn consults before re-running an interrupted call
 * instead of marking its outcome unknown. Conservative on purpose: only pure reads.
 * `Tasks` is safe for `list` alone — the same tool's `create` makes a task, which is
 * exactly the double-effect this list exists to prevent. `computer` is excluded even
 * for screenshots, because a batch mixes actions and a batch is judged whole.
 */
function safeToReplay(name: string, input: Record<string, unknown>): boolean {
  if (name === "read_file" || name === "list_dir" || name === "ReadHistory" || name === "SearchHistory") return true;
  if (name === "Tasks" && input.action === "list") return true;
  return false;
}

/**
 * Whether the protocol's own declaration (INV-525) says this call lands the same state
 * twice: a read, or an idempotent write that carries the key making it so. Everything else
 * is `unsafe`, and a restart answers it `outcome_unknown` rather than running it again.
 *
 * Only the declaration counts. A field in the model's input — an `operation_id`, say — is
 * not a contract: no executor here reads it, `bash` does not forward it to the box, and
 * the job ids boxd does dedupe are minted by the tool per dispatch, never taken from the
 * call. A keyed `bash` that took effect before the crash would run again (INV-798).
 */
function replaysToSameState(name: string, input: Record<string, unknown>): boolean {
  const declared = idempotencyOf(name);
  if (declared.kind === "read") return true;
  if (declared.kind === "idempotent") return declared.key === undefined || input[declared.key] !== undefined;
  return false;
}

/**
 * Output this close to the intended cap counts as reaching it: tokenizers land a few
 * tokens short of a hard limit, and misreading a genuine cap stop as truncation would
 * discard a legitimate long answer and pay to regenerate it.
 */
const GENUINE_CAP_MARGIN_TOKENS = 64;

/**
 * Whether a `max_tokens` stop means "the context squeezed the output", not "the
 * answer reached its intended length".
 *
 * The stop reason alone is ambiguous. Output at (or within a margin of) the cap we
 * asked for is a genuine limit stop — append it and move on. Output well *below* that
 * cap with the same stop reason means the provider clamped the output budget to what
 * little context remained: the documented MiniMax shape (thinking eats the clamped
 * budget and an empty message comes back looking complete), and the standard shape on
 * OpenAI-wire endpoints. Such a response is not an answer; it is a symptom of a
 * request that no longer fits.
 *
 * The reference is the cap we *intended* — what this code sends as `max_tokens` —
 * which for this codebase is always `provider.maxTokens`, never a clamped value.
 */
export function isTruncatedByContext(
  response: { stop_reason: string | null; usage: { output_tokens: number } },
  intendedMaxOutput: number
): boolean {
  if (response.stop_reason !== "max_tokens") return false;
  if (intendedMaxOutput <= 0) return false;
  return response.usage.output_tokens < intendedMaxOutput - GENUINE_CAP_MARGIN_TOKENS;
}

/**
 * Sheds content in place so the same round can be retried, and says what it did.
 *
 * Ordered by what costs least to lose. Images first, because they are the bulk and only the newest
 * matters. Then all images, because an image-count limit is not about size. Only then text, and even
 * then the oldest tool results rather than anything the model said — a tool result is evidence the
 * transcript still holds, while dropping the model's own words rewrites the conversation it is
 * mid-way through.
 *
 * `dropped` of zero means nothing further can be shed, which the caller turns into a clear error
 * rather than another attempt.
 */
function shedForRetry(
  messages: Anthropic.MessageParam[],
  overflow: Overflow,
  reason = ""
): { dropped: number; detail: string } {
  if (overflow === "refused-image") {
    const replaced = replaceRefusedImages(messages, reason);
    return { dropped: replaced, detail: `image_refused: replaced ${replaced} image(s) with a note (${reason})` };
  }
  // An image-count rejection is not about tokens, so keeping even one may be too many.
  const keep = overflow === "too-many-images" ? 0 : KEEP_IMAGES;
  const pruned = pruneOldImages(messages, keep);
  if (pruned.dropped > 0) {
    messages.length = 0;
    messages.push(...pruned.messages);
    return {
      dropped: pruned.dropped,
      detail:
        `dropped ${pruned.dropped} screenshot(s)` +
        (keep === 0 ? " (all of them: the limit is on image count, not size)" : "") +
        `, about ${pruned.reclaimedTokens} tokens`,
    };
  }

  const trimmed = truncateOldestResults(messages);
  if (trimmed.dropped > 0) {
    return {
      dropped: trimmed.dropped,
      detail: `truncated ${trimmed.dropped} older tool result(s), about ${trimmed.chars} characters`,
    };
  }
  return { dropped: 0, detail: "nothing further can be dropped" };
}

/** Tool-result text kept when a retry has to reach for text. Enough to stay evidence. */
const SHED_RESULT_LIMIT = 500;

/**
 * Shortens the oldest oversized tool results, leaving a note where the rest was.
 *
 * Oldest first and results only: the newest results are what the current decision rests on, and the
 * model's own messages are not ours to rewrite. A truncated result says so, because an agent that
 * silently sees less than it did would draw conclusions from an absence.
 */
function truncateOldestResults(
  messages: Anthropic.MessageParam[]
): { dropped: number; chars: number } {
  let dropped = 0;
  let chars = 0;
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if ((block as { type?: string }).type !== "tool_result") continue;
      const result = block as Anthropic.ToolResultBlockParam;
      if (!Array.isArray(result.content)) continue;
      for (const part of result.content) {
        const typed = part as { type?: string; text?: string };
        if (typed.type !== "text" || typeof typed.text !== "string") continue;
        if (typed.text.length <= SHED_RESULT_LIMIT) continue;
        chars += typed.text.length - SHED_RESULT_LIMIT;
        // Both ends, not the head: a build log is thousands of lines of progress and then
        // the error, an exec result ends with its exit code. Head-only kept the noise and
        // dropped the answer, and a later turn re-ran the command to find out how it ended.
        const half = Math.floor(SHED_RESULT_LIMIT / 2);
        typed.text =
          `${typed.text.slice(0, half)}\n[... truncated to fit the context window ...]\n` +
          typed.text.slice(typed.text.length - half);
        dropped += 1;
        // One pass, and only until something was actually freed: shedding the minimum keeps the
        // most evidence, and the retry will come back if it was not enough.
        if (chars > 20_000) return { dropped, chars };
      }
    }
  }
  return { dropped, chars };
}
/** The roster a prompt shows: the registry's one definition of a teammate, plus the agent itself. */
/**
 * The instructions of the place an agent works in (INV-428): the installation's file and
 * the bundles its box carries. Undefined when neither says anything, so the section is
 * simply absent.
 */
/** The OAuth connections this agent may call: provider ids, by grant, without an audit line. */
function connectorsFor(deps: { oauth?: OAuthGate; vault?: Vault; bundles?: BundleStore; caller?: { userId?: string } }, agent: { id: string }, registry: AgentRegistry): string[] {
  if (deps.oauth === undefined || deps.vault === undefined) return [];
  let box: { id: string; name: string } | undefined;
  try {
    const found = registry.boxOf(agent.id);
    box = { id: found.id, name: found.name };
  } catch {
    box = undefined;
  }
  const caller = {
    agentId: agent.id,
    ...(deps.caller?.userId !== undefined ? { principalId: deps.caller.userId } : {}),
  };
  return deps.oauth
    .connected()
    .filter(connection => deps.vault!.covers(connection.id, { ...caller, scopeGrants: deps.bundles?.grantsSecret(box, connection.id) === true }))
    .map(connection => connection.provider);
}

function placeOf(registry: AgentRegistry, agentId: string, bundles: BundleStore | undefined) {
  const installation = readInstallationInstructions();
  let boxName: string | undefined;
  let fromBundles: string[] = [];
  try {
    const box = registry.boxOf(agentId);
    boxName = box.name;
    fromBundles = bundles?.forBox(box)?.instructions ?? [];
  } catch {
    // No box to speak of: the installation's word still stands.
  }
  if (installation === undefined && fromBundles.length === 0) return undefined;
  return { ...(installation !== undefined ? { installation } : {}), ...(boxName !== undefined ? { boxName } : {}), box: fromBundles };
}

/** The name of the box an agent lives in, for the spend ledger; undefined when the roster cannot say. */
function boxNameOf(registry: AgentRegistry, agentId: string): string | undefined {
  try {
    return registry.boxOf(agentId).name;
  } catch {
    return undefined;
  }
}

/**
 * The door a conversation came through: `web` for the main conversation, else the channel
 * id that prefixes a bound chat's conversation id (`feishu-oc_x-om_y` → `feishu`).
 */
export function doorOf(conversation: string): string {
  if (conversation === MAIN_CONVERSATION) return "web";
  const dash = conversation.indexOf("-");
  return dash > 0 ? conversation.slice(0, dash) : conversation;
}

function teammatesOf(registry: AgentRegistry, agentId: string): AgentRecord[] {
  if (typeof (registry as { teammatesOf?: unknown }).teammatesOf !== "function") return registry.list();
  try {
    const self = registry.tryGet(agentId);
    return [...(self !== undefined ? [self] : []), ...registry.teammatesOf(agentId)];
  } catch {
    return registry.list();
  }
}

/** The shedding cut, exposed for its test; not part of the turn's interface. */
export const truncateOldestResultsForTest = truncateOldestResults;

/**
 * Transcript entries replayed into a new turn's context. A backstop, not a budget:
 * tokens are the scarce resource and compaction's token trigger governs. 400, up
 * from 60 (docs/23) — at 60, one computer-use turn (two entries per round, four
 * hundred rounds allowed *within* a turn) could exceed the cap that the *next*
 * turn's replay was held to, which is why compaction's entry trigger had to sit at
 * 50 and fired constantly. The cap exists only so a pathological entry flood cannot
 * assemble an unbounded request behind the token estimator's back.
 */
const HISTORY_LIMIT = envNumber("AGENTBOX_HISTORY_LIMIT", 400);

export interface TurnDeps {
  client: Anthropic;
  registry: AgentRegistry;
  bus: AgentBus;
  box: BoxClient | undefined;
  /** Which desktop this agent drives. Each agent has its own; a routine's run may borrow one (`desktopLent`, docs/120). */
  displayIndex?: number;
  desktopLent?: boolean;
  ensureDesktop?: () => Promise<void>;
  /** Presented on every box call, so the box can refuse another agent's desktop. */
  boxOwner?: string;
  /** Where what a turn cost is written. Absent in tests that do not care. */
  usage?: UsageLog; fallbacks?: readonly FallbackRuntime[]; spendLimits?: SpendLimits; // providers to go on with when this one is out of usage (INV-1578); the agent's own spend lines (INV-1615)
  /**
   * Asked whether this turn may keep going, and whether its tools may run.
   *
   * Absent means allow, which is the behaviour before this existed. Present, it is asked once per
   * round — so a stop takes effect at the next round boundary rather than mid-request, which is the
   * only place a turn can be left in a state the transcript describes correctly.
   */
  policy?: PolicyGate;
  /** Operator rules, rendered for the reviewer (INV-427). */
  operatorRules?: () => readonly string[];
  /** Who is driving, threaded through so a memory kept this turn records who it is about. */
  caller?: { userId?: string };
  /** Transfer inbox custody only after the turn recovery record is persisted. */
  onReady?: () => void;
  /** How the turn closed, said once (turn-run.ts, INV-2850); and the execution id its opener already named. */
  onEnd?: (end: TurnEnd) => void; executionId?: string; turnId?: string;
  /** That person's name, for an operator rule written about them by name (INV-156). */
  callerName?: string;
  /** Every door identity the person driving this turn speaks from (INV-754). */
  callerIdentities?: readonly string[];
  /**
   * Skills, already read from the box.
   *
   * Passed in rather than read here, because reading them is a box round trip and the turn loop
   * should not acquire a reason to fail before it has started.
   */
  skills?: readonly Skill[];
  /** Guards one desktop against two agents; moot when each has its own. */
  display?: DisplayLease;
  /**
   * What each agent last saw each shared file as, so two of them writing one file is noticed
   * rather than silently resolved by whoever wrote last.
   */
  files?: FileVersions;
  /** Who has taken which piece of work, so two agents do not take the same one. */
  claims?: Claims;
  /** The door out of the box, when an operator built one. Absent means no host tool. */
  hostRunner?: HostRunner; evalMode?: boolean; // a missing tool is routed around, not a stop (host/missing-tools.ts)
  local?: LocalReach; // this computer's folders (INV-2394)
  /** The credential vault, for secrets a host command asks for by grant. */
  vault?: Vault;
  /** The OAuth gate (INV-422): which connected services this agent may call, and their bearers. */
  oauth?: OAuthGate;
  /** The team's task board. Absent means no Tasks tool behaviour and no tasks section. */
  tasks?: TaskStore;
  /** The scopes registry, for an agent placed in a scope. Absent means no scoping. */
  scopes?: ScopeStore;
  /** The bundles a box carries (INV-420). Narrows the skills an agent is offered. */
  bundles?: BundleStore;
  /** MCP servers whose tools this turn may offer and call. Absent means none. */
  mcp?: McpManager;
  /** Poppy, when this host has it on (docs/poppy.md): the WebFetch carrying its headers, and the manager its tools use. */
  webFetch?: ToolContext["webFetch"]; poppyManager?: ToolContext["poppyManager"];
  /** Puts a question to whoever drove this agent. Absent means there is nobody to ask. */
  askUser?: ToolContext["askUser"];
  showUI?: ToolContext["showUI"]; tell?: ToolContext["tell"];
  askSecret?: ToolContext["askSecret"];
  handOver?: ToolContext["handOver"];
  /**
   * Reads Feishu documents with the bot's own workspace identity. Absent means the
   * installation has no Feishu app configured and the tool is withheld entirely.
   */
  docReader?: ToolContext["docReader"];
  /**
   * Which conversation this turn runs in. Absent means the main one — the team room.
   * The transcript read, every entry written, the compaction state and every event
   * emitted belong to this conversation and no other.
   */
  conversation?: string;
  /**
   * Asks a cheap model which memories matter for this message.
   *
   * Only consulted when the budget forces a choice. Absent means the scoring decides, which is what
   * happened before this existed and what still happens whenever everything fits.
   */
  selectMemory?: (prompt: string) => Promise<string | undefined>;
  /**
   * The per-call classifier for calls that bind the world (auto-review.ts). Absent means no
   * review, which is what every turn had before; `mode()` decides whether a BLOCK is enforced.
   */
  autoReview?: { mode(): ReviewMode; review(input: ReviewInput): Promise<Verdict> };
  /** Records which agent wrote into a skill. Absent means no record is kept. */
  skillProvenance?: ToolContext["skillProvenance"]; jobWatch?: ToolContext["jobWatch"]; verifications?: ToolContext["verifications"]; outbox?: ToolContext["outbox"]; // The watch on commands a turn lets go of (INV-1461); what reviewers found (INV-1614).
  /**
   * Pushes the agent's standing files to its box before the turn reads them (INV-777), so the
   * copy it may edit is the copy the prompt carries. Absent means no mirror — tests, or no box.
   */
  syncStanding?: (agentId: string) => Promise<unknown>; person?: (principalId: string | undefined) => string | undefined; orgKnowledge?: Pick<OrgKnowledge, "section" | "forRecall" | "append" | "lines" | "recalledFor" | "unverify" | "retract" | "supersede">; conflicts?: Pick<MemoryConflicts, "section">; // the host's record of the person driving, rendered (INV-1653); the organisation's knowledge (INV-1726)
  /** The template this turn installs, when it is an imported bot's setup turn (docs/29). */
  templateSetup?: string;
  /** Where a packed template is staged; absent withholds PackTemplate. */
  templates?: ToolContext["templates"];
  /** Lifecycle hooks in Claude Code's dialect (hooks.ts). Absent means none are configured. */
  hooks?: HookRunner;
  resolution: ResolutionConfig | undefined;
  /**
   * What kind of box this is (docs/18). Absent means the caller did not classify it and
   * the prompt says nothing, which is the right silence: a wrong claim about who can see
   * this screen is worse than no claim.
   */
  boxAccess?: BoxClass;
  /** Which endpoint and what it can do. Omitted in tests to mean full Claude. */
  provider?: ProviderProfile;
  effort?: Effort;
  /**
   * Records that this turn began, so a process that dies underneath it leaves a fact rather than a
   * silence.
   *
   * Optional, and absent means no record — which is what every turn had before, and what a test
   * that should not touch the state directory wants.
   */
  turns?: TurnLedger;
  /** Where each tool call is checkpointed as it is dispatched and settled (INV-774). */
  steps?: StepLedger;
  /**
   * What the egress relay decided (INV-784): read after each tool call so the model is told,
   * in one line on the result, which outbound connections its call had refused. Absent
   * means the box's traffic is not going through a relay this host can see.
   */
  networkEvents?: Pick<NetworkEventLog, "query">;
  /** The turn's own budget (INV-1354): model calls and identical-call repeats. Absent means the defaults. */
  turnBudget?: TurnBudgetConfig; resultChecks?: ResultChecks;
  /** The fork ledger (docs/32): forks are recorded before they start and committed here. */
  pendingWork?: PendingWork;
  /** A turn ended still promising a later turn that nothing registered will open (INV-2652). */
  unheldPromise?: (agentId: string, conversation: string, said: string) => void;
  /** Acts on the effects a tool result asks for (INV-861). Absent means results are text only. */
  effects?: Effects;
  /** Runs fan-out plans (INV-862). */
  orchestrations?: Orchestrations; /** For CreateAgent. */ createBesideBatch?: ToolContext["createBesideBatch"];
  /** The MCP face (docs/33), for Delegate. */
  mcpFace?: McpFace;
  modelRelay?: ModelRelay;
  delegateSessions?: DelegateSessions;
  /** Engines kept alive as sessions (docs/81). */
  acpDelegates?: AcpDelegates;
  /** Told what a compaction summary is about to replace, so memory can keep what matters. */
  onSummarised?: (agentId: string, conversation: string, entries: readonly TranscriptEntry[]) => void;
  /** Opens a new stretch when the conversation's summary is at its bound (INV-2642). */
  rollover?: import("./conversation-rollover.ts").ConversationRollover;
  /** What kind of box the agent lives in; a host box (INV-438) has no desktop and its writes are reviewed. */
  boxKind?: "docker" | "attached" | "host";
  /** The box's work directory: with the kind, where a delegated engine's files go (box-paths.ts). */
  boxWorkDir?: string; /** The engines its image carries (INV-2359): `Delegate` offers only these; absent, all. */ boxEngines?: readonly string[];
  /**
   * The ledger handle for this turn, when it is a resumption of an earlier one.
   *
   * Threaded in rather than derived, because only the caller doing the resuming knows which turn
   * this continues and how many attempts have gone before.
   */
  resumeOf?: ResumeMarker;
  onEvent?: TurnSink;
  /** A goal continuation turn ended (INV-770): what it did and how, for the loop's accounting. */
  onGoalTurn?: (report: GoalTurnReport) => void;
  /** A person's request reached the turn budget (INV-1823): true when the host will continue it itself. */
  continueAcrossBudget?: (slice: BudgetSlice) => boolean;
  /** The completion gate (INV-771): the Goal tool's claim_complete goes through it. */
  goalGate?: GoalGate;
  /**
   * Where one span per LLM call goes (trace.ts). Absent by default: a box whose
   * operator configured no collector has no tracer, and the `?.` below is the
   * entire cost of that.
   */
  tracer?: Tracer;
}

const FULL_CLAUDE: ProviderProfile = {
  label: "Anthropic",
  model: "claude-opus-5",
  maxTokens: 64_000,
  vision: true,
  adaptiveThinking: true,
  effort: true,
  promptCaching: true,
  auth: "x-api-key",
  keyEnv: "ANTHROPIC_API_KEY",
};

/**
 * Which conversation an event belongs to, stamped onto every turn event by the
 * emit wrapper in runTurn — one field on the union rather than repeated in each
 * variant, because every event of a turn belongs to that turn's conversation.
 */

/**
 * A transcript record.
 *
 * Tool traffic is persisted as real content blocks rather than as prose, and that
 * distinction is load-bearing. Persisting only text taught agents to skip the
 * work: a past turn read as "asked to write a file" followed by "Done — wrote the
 * file", with the write invisible, and an agent shown that shape twice produced
 * the second half without the first.
 *
 * The first attempt at a fix — appending a "[tools used this turn]" summary as
 * assistant text — made it worse. The model could see that line in its history,
 * so it simply wrote one itself, complete with an invented success message, and
 * called nothing. An audit trail the model can forge is not an audit trail.
 * `tool_use` and `tool_result` blocks are a separate channel it cannot type into.
 */
/**
 * Whether the person has ever opened a turn in this transcript.
 *
 * Read from the stored entries rather than kept as state: the transcript is already the record
 * of who said what, and a second store of the same fact is a second thing to keep true.
 */
export function personHasSpoken(history: readonly TranscriptEntry[]): boolean {
  return history.some(entry => (entry as { fromPerson?: boolean }).fromPerson === true);
}

export type TranscriptEntry =
  | {
      role: "user" | "assistant";
      text: string;
      at: string;
      /**
       * The messages that caused this turn, by id.
       *
       * For whoever is reconstructing what happened afterwards, not for the model — which has no
       * use for a list of uuids and never sees this field. Every agent runs in one process against
       * one clock, so ordering was never the missing piece; the link was.
       */
      causedBy?: readonly string[];
      /**
       * The person opened this turn, as opposed to a teammate or the harness.
       *
       * Kept because it answers a question no later reader can: whether the person has ever
       * talked to this agent in this conversation. That is what decides whether it may reach
       * them (docs/42 §2) — a worker nobody has spoken to has no chat anyone is reading.
       */
      fromPerson?: true; by?: readonly string[]; // by: who spoke, by principal (INV-2340); question-expiry.ts speakersOf writes it, spokeSince reads it
      /** Turns from a person when a teammate opened this one (INV-1277); absent means 0. */
      hops?: number;
      /**
       * The turn that wrote this line — the id `turns.jsonl` records — so a message, the
       * turn it caused and the reply that turn gave can be walked as ids rather than
       * matched by time (INV-613). Absent on entries written before this existed and on
       * the compaction summary, which belongs to no one turn.
       */
      turnId?: string;
      executionId?: string;
      attempt?: number;
      textThrough?: number;
      /**
       * Written by the host, not said by the model (INV-775): the note a turn leaves when the
       * model produced no text. In the record so a reader sees what happened; excluded from
       * `replySince`, so it is never delivered as though the agent had said it.
       */
      host?: true;
    }
  /** An assistant turn that called tools; carries text and tool_use blocks. */
  | {
      role: "assistant";
      kind: "blocks";
      blocks: Anthropic.ContentBlockParam[];
      at: string;
      messageAt?: string;
      turnId?: string;
      executionId?: string;
      attempt?: number;
      textThrough?: number; /** Its text went to the person while the tools ran: the opening line (INV-1841). */ told?: true;
      /** The turn ended in deliberate silence — `NothingToSay` was called — and why (INV-775). */
      silent?: { reason: string };
    }
  /** The matching results. Must immediately follow its `blocks` entry. */
  | {
      role: "user";
      kind: "results";
      blocks: Anthropic.ToolResultBlockParam[];
      at: string;
      turnId?: string;
      executionId?: string;
      attempt?: number;
      textThrough?: number;
    }
  /** Stands in for the entries before it when the history outgrew the context window. */
  | {
      role: "user";
      kind: "summary";
      covers: number;
      text: string;
      /** Verbatim survivors of the summarised range — see compaction.ts SummaryEntry. */
      pinned?: HistoryEntry[];
      at: string;
    };

/** Tool-result text kept in replayed history. Enough to be evidence, not bulky. */
/** Shared with the box, which spills to a file before this cut loses anything. */
const REPLAYED_RESULT_LIMIT = DURABLE_RESULT_CHARS;

/** What `storableResult` needs in order to file a result it had to cut (results.ts). */
export interface KeepContext {
  turnId: string;
  agent: { id: string; name: string };
  tool?: string;
  conversation?: string;
  /** The box's home. Left to the default in production; set by tests. */
  home?: string;
  at?: Date;
}

/**
 * Strips a tool result down for storage.
 *
 * Images are dropped: a turn of computer use would otherwise put a megabyte of
 * screenshots into every later request, and without compaction that ends the
 * conversation. The text stays, so the model still sees that it looked and what
 * it was told.
 */
export function storableResult(
  block: Anthropic.ToolResultBlockParam,
  /**
   * What to store instead, when a tool said the record and the model must see different
   * things. Only `RunOnHost` with vault secrets does — see `ToolOutcome.recordAs`.
   */
  recordAs?: string,
  /**
   * Who and when, so the cut can keep what it cuts (results.ts). Absent means do not
   * keep — the tests that only care about the trimming pass nothing, and so does any
   * caller that has no turn to file the text under.
   */
  keep?: KeepContext
): Anthropic.ToolResultBlockParam {
  if (recordAs !== undefined) {
    // Not truncated and not scanned for a spill pointer: this text was written to be stored, and it is already short.
    return {
      type: "tool_result",
      tool_use_id: block.tool_use_id,
      content: [{ type: "text", text: recordAs }],
      ...(block.is_error === true ? { is_error: true } : {}),
    };
  }
  // The wire type allows plain-string content as well as a block array. Every producer
  // in this repository builds the array form today, but a future MCP server or plugin
  // handing back a string would have been silently stored as "(no output)" — the one
  // wrong record that later reads as the tool having said nothing.
  const content = Array.isArray(block.content)
    ? block.content
    : typeof block.content === "string"
      ? [{ type: "text" as const, text: block.content }]
      : [];
  const texts = content
    .filter((part): part is Anthropic.TextBlockParam => part.type === "text")
    .map(part => part.text);
  const imageCount = content.filter(part => part.type === "image").length;

  const whole = texts.join("\n");
  let text = whole.slice(0, REPLAYED_RESULT_LIMIT);
  // A pointer that survives one truncation and not the next points at nothing.
  //
  // The box appends "the full output is at <path>" to the end of an over-long result;
  // this cut takes the head, so on exactly the results where the pointer matters most
  // — the big ones — it was the first thing lost. Carried across explicitly, which is
  // what lets a later ReadHistory walk from a 2,000-character remnant to the whole
  // file. Trimming is not the same as losing, but only if the trail is kept.
  if (whole.length > text.length) {
    // Two writers use the phrase: the box for spilled shell output, the host for a fetched page it kept (fetched.ts). Both pointers are worth carrying.
    const pointer = whole.slice(text.length).match(/\[[^\]]*full (?:output|page) kept:[^\]]*\]/);
    if (pointer !== null) text += `\n${pointer[0]}`;
    // Nobody kept it, so the cut does. Everything without a spill of its own used to end here — the whole of a
    // long browser read, a long document, an MCP server's answer — and the record kept the first two thousand
    // characters of it with nothing saying there had been more. A failure to file is said in place of the
    // pointer rather than thrown: the turn happened either way, and a turn is not lost over a full disk.
    else if (keep !== undefined) {
      // One instant for the file's frontmatter and for the pointer describing it.
      const keptAt = keep.at ?? new Date();
      try {
        const kept = keepToolResult(
          {
            text: whole,
            turnId: keep.turnId,
            toolUseId: block.tool_use_id,
            ...(keep.tool !== undefined ? { tool: keep.tool } : {}),
            agent: keep.agent,
            ...(keep.conversation !== undefined ? { conversation: keep.conversation } : {}),
            ...(block.is_error === true ? { isError: true } : {}),
            at: keptAt,
          },
          keep.home
        );
        text += `\n${keptPointer({
          marker: RESULT_KEPT_MARKER,
          path: kept.path,
          sha256: kept.sha256,
          chars: whole.length,
          at: keptAt,
        })}`;
      } catch (error) {
        text += `\n[could not keep the whole result: ${error instanceof Error ? error.message : error}]`;
      }
    }
  }
  if (imageCount > 0) {
    text += `\n[${imageCount} screenshot(s) were attached and shown at the time]`;
  }

  return {
    type: "tool_result",
    tool_use_id: block.tool_use_id,
    content: [{ type: "text", text: text || "(no output)" }],
    is_error: block.is_error,
  };
}

/**
 * Rebuilds message history from the transcript.
 *
 * The window is trimmed to whole tool exchanges: a `tool_use` block whose result
 * was cut off, or a result whose call was, is rejected by the API — so an orphan
 * at either end is dropped rather than sent.
 */
/**
 * Summarises the front of a history that has outgrown the context window.
 *
 * Returns the history to assemble from — either unchanged, or with a summary entry appended and
 * persisted. Never throws: a turn that cannot summarise still has to run, so the fallback drops the
 * oldest entries and says so in the history rather than failing or trimming silently.
 *
 * The summarising call is a plain, tool-free request on the same model the agent uses. A dedicated
 * cheaper or wider model would be better and is a configuration change, not a code one.
 */
/**
 * Summaries computed speculatively, keyed by agent.
 *
 * Module-level and in memory on purpose: a speculative summary is worth nothing after a restart —
 * the work is cheap to redo and the alternative is persisting something the agent has not adopted.
 * Bounded by the number of agents, which is bounded by desktops (32).
 */
const pendingSummaries = new Map<string, PendingSummary>();
/** One guard per process: pauses are per conversation inside it. */
const compactionGuard = new CompactionGuard();

/** How MCP tools are offered when there are too many to list: a scope naming any MCP tool keeps these. */
const MCP_GATEWAY_TOOLS: ReadonlySet<string> = new Set(["FindMcpTool", "UseMcpTool"]);

/**
 * Bills a model call that is not the agent thinking.
 *
 * A closure rather than the ledger itself, because the three calls this covers know their model
 * and their tokens and nothing about which agent, which work or which conversation they belong
 * to — and threading four more parameters through the compaction path to tell them would be
 * four chances to pass the wrong one.
 */
export type Meter = (
  kind: UsageKind,
  profile: ProviderProfile,
  usage: Anthropic.Message["usage"]
) => void;

/** Produces one summary of the given entries, or undefined when the model would not cooperate. */
async function summarise(
  entries: readonly HistoryEntry[],
  covers: number,
  client: Anthropic,
  summaryProvider: ProviderProfile,
  meter?: Meter
): Promise<SummaryEntry | undefined> {
  const bounded = summaryInputFor(entries, summaryProvider.model); const none = nothingToFold(bounded, entries, covers); if (none) return none;
  const ask = async (extra?: string): Promise<string> => { // within the summary model's budget (INV-1570)
    const response = await client.messages.create({
      model: summaryProvider.model,
      // Enough for a dense summary and no more; a summary that runs to pages defeats the purpose.
      max_tokens: Math.min(4096, summaryProvider.maxTokens), ...effortConfig(summaryProvider, "summarize"),
      messages: [
        { role: "user", content: buildSummaryPrompt(bounded.entries) + (extra ?? "") },
      ],
    });
    meter?.("summarize", summaryProvider, response.usage);
    return response.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map(block => block.text)
      .join("\n")
      .trim();
  };

  let text = await ask();
  // The four headings were a request; this is the check (docs/24 v3 P0 #3), tuned by Grok round 3 for the
  // production model: MiniMax writes `## Threads` or Chinese heading dialects, and a strict English-bold check
  // would retry — and pay a full second history pass — on *every* compaction. The check is tolerant (any
  // casing, ## or bold or bare-colon), and the retry fires only when the draft is genuinely shapeless: fewer
  // than two of the four sections recognisable. A still-flawed second answer is accepted with a loud log — the
  // mechanical anchors and pinned entries carry the exact facts either way, and a flawed narrative beats a
  // dropped-history marker.
  if (text !== "" && missingSummaryHeadings(text).length > 2) {
    const missing = missingSummaryHeadings(text).join(", ");
    console.error(`[compaction] summary is shapeless (missing ${missing}); asking once more`);
    const retry = await ask(
      `\n\nYour previous attempt was missing the required heading(s): ${missing}. ` +
        `Produce the summary again with all four headings present.`
    );
    if (retry !== "") text = retry;
  }
  if (!text) return undefined;
  // The word cap is measured, not merely requested: an unbounded narrative is the
  // compounding-summary failure shape. Twice the cap allows headings and anchors room.
  const words = text.split(/\s+/);
  if (words.length > SUMMARY_WORD_CAP * 2) {
    text = `${words.slice(0, SUMMARY_WORD_CAP * 2).join(" ")}\n[summary truncated at the mechanical cap]`;
  }

  // Exact strings, harvested from the full blocks before any rendering clip and
  // appended outside the model's output — a model paraphrases, a regex does not.
  const anchors = extractAnchors(bounded.entries);
  if (anchors.length > 0) {
    text += `\n\n**Exact references (mechanically extracted — trust these over the prose above):**\n${anchors.join("\n")}`;
  }
  return summaryEntry(text, covers, new Date(), replacedRange(entries, 0));
}

/**
 * Summarises the front of a history that has outgrown the context window.
 *
 * Returns the history to assemble from — either unchanged, or with a summary entry appended and
 * persisted. Never throws: a turn that cannot summarise still has to run, so the fallback drops the
 * oldest entries and says so in the history rather than failing or trimming silently.
 *
 * Three outcomes rather than two, which is the point of the background pass:
 *
 *   - **none** — well under the trigger. Nothing happens.
 *   - **background** — approaching it. A summary is started and *not waited for*; this turn goes
 *     out uncompacted, because there is still room. If it finishes before it is needed, the pause
 *     the user would have seen disappears.
 *   - **now** — over it. Use the speculative summary if one is ready and still describes this
 *     history, otherwise compute one and wait.
 *
 * The summarising call uses a separate, cheaper profile where one is available: it is a plain,
 * tool-free, text-in-text-out request, and paying the agent's own model for it is the most
 * expensive way to do the least interesting work.
 */
/** What one compaction pass did, with the numbers a tuning pass needs (INV-148 A5). */
export interface CompactedEvent {
  type: "compacted";
  covers: number;
  summarised: boolean;
  detail: string;
  /** Estimated tokens of the entries replaced, and of what replaced them. */
  tokensBefore?: number;
  tokensAfter?: number;
  /** Wall time of the pass, summariser included. */
  ms?: number;
  /** True when the summary came from the background pass. */
  prepared?: boolean;
}

export async function compactHistory(options: {
  history: TranscriptEntry[];
  agent: AgentRecord;
  registry: AgentRegistry;
  client: Anthropic;
  provider: ProviderProfile;
  log: (line: string) => void;
  onCompacted: (event: CompactedEvent) => void;
  /** The entries a summary is replacing, before it does. */
  onSummarised?: (entries: readonly TranscriptEntry[]) => void;
  conversation: string;
  meter?: Meter;
}): Promise<TranscriptEntry[]> {
  const { history, agent, registry, client, provider, log, onCompacted, onSummarised, conversation, meter } = options;
  // Speculative summaries are per conversation: each thread compacts its own history,
  // and a summary prepared for the team room must never be adopted by a Telegram chat.
  const summaryKey = `${agent.id}/${conversation}`;
  const active = activeWindow(history as HistoryEntry[]);
  // Where each entry lives, as ReadHistory names it, so the person's carried words point
  // back at the whole message (INV-1187). Entries in `active` are the same objects as in `history`, this context
  // version's transcript in file order. Built on first use: most calls return "none" below (INV-1566).
  let positionOf: Map<unknown, number> | undefined;
  const epoch = registry.contextVersion(agent.id, conversation);
  const sourceOf = (entry: HistoryEntry): string | undefined => {
    if (positionOf === undefined) positionOf = new Map<unknown, number>(history.map((entry, index) => [entry, index])); const index = positionOf.get(entry);
    // Always qualified, even in epoch 0: these anchors are carried forward, and after a /new
    // a bare `#i` would resolve against the newest epoch, not the one it was written in.
    return index === undefined ? undefined : anchorOf(index, epoch);
  };
  // Everything kept verbatim shares one budget: the person's words first, then the pinned
  // ask and the tool exemplars in what is left (INV-1187).
  const withSurvivors = <T extends HistoryEntry>(summary: T, older: readonly HistoryEntry[], tail: readonly HistoryEntry[]): T => {
    const { words, omitted } = choosePersonWords(older, sourceOf);
    const wordsTokens = words.length === 0 ? 0 : Math.ceil(renderPersonWords(words, omitted).length / CHARS_PER_TOKEN);
    const pins = choosePinnedEntries(older, tail, {
      budgetTokens: Math.max(0, Math.min(PINNED_TOKEN_CAP, SURVIVOR_TOKEN_CAP - wordsTokens)),
      personWordsCarried: words.length > 0,
    });
    return {
      ...summary,
      ...(pins.length > 0 ? { pinned: pins } : {}),
      ...(words.length > 0 ? { personWords: words, ...(omitted > 0 ? { personWordsOmitted: omitted } : {}) } : {}),
    };
  };
  // Derived from the model's real window once one response has reported it, so the same code is
  // right for a 200k model and a 1M one.
  const policy = policyForModel(provider.model);
  const urgency = compactionUrgency(active, policy);
  if (urgency === "none") {
    pendingSummaries.delete(summaryKey);
    return history;
  }

  // Forced when pre-computing: in the background band the total is still under the trigger, so the
  // ordinary gate would refuse to name a cut and nothing would ever be prepared.
  const cut = chooseCutPoint(active, policy, { force: urgency === "background" });
  if (!cut) return history;
  const olderEntries = active.slice(0, cut.index);
  // Profile and client resolved together (docs/24 v3 P0 #6): a summary provider that
  // names another endpoint gets its own client instead of riding the primary's wire.
  // Inside a guard (verification review): a misconfigured split must degrade to the
  // agent's own wire, not abort the turn before compaction even starts.
  let summaryRuntime: { client: Anthropic; profile: ProviderProfile };
  try {
    summaryRuntime = summaryRuntimeFor(provider, client);
  } catch (error) {
    log(
      `summary provider unusable (${error instanceof Error ? error.message : String(error)}); ` +
        `summarising on the agent's own wire`
    );
    summaryRuntime = { client, profile: provider };
  }
  const summaryProvider = summaryRuntime.profile;

  if (urgency === "background") {
    // Start it and walk away. Nothing here is awaited, and a failure is swallowed on purpose: this
    // is speculative work, and the `now` path will report properly if it ever becomes necessary.
    //
    // Replaced when stale, not merely absent (docs/24 v3 P0 #4): a `has` check froze the
    // first 75%-band summary forever — the history marched on to 99% while the pending
    // still described the world at 75%, and adoption then kept an unbounded tail.
    const existing = pendingSummaries.get(summaryKey);
    if (
      existing === undefined ||
      !pendingIsUsable(existing, active, policy) ||
      pendingHasDrifted(existing, active, policy)
    ) {
      log(
        `pre-summarising ${cut.index} entries in the background on ${summaryProvider.model}; ` +
          `this turn proceeds uncompacted`
      );
      pendingSummaries.set(summaryKey, {
        covers: cut.index,
        computedFrom: active.length,
        promise: summarise(olderEntries, cut.index, summaryRuntime.client, summaryProvider, meter).catch(() => undefined),
      });
    }
    return history;
  }

  // The anti-thrash gate (docs/24 P1 #8): a paused conversation sends uncompacted —
  // the trigger sits 35% below the window, so the request still fits, and a pause is
  // the honest response to "summarising demonstrably does not help here".
  if (!compactionGuard.allowed(summaryKey)) {
    log(
      `compaction paused for this conversation ` +
        `(${Math.ceil(compactionGuard.pausedForMs(summaryKey) / 60_000)}m left): ` +
        `recent passes failed or did not clear the trigger`
    );
    return history;
  }

  log(`compacting history: ${cut.reason}`);
  const startedAt = Date.now();

  let entry: SummaryEntry;
  try {
    const pending = pendingSummaries.get(summaryKey);
    let ready: SummaryEntry | undefined;
    if (pendingIsUsable(pending, active, policy)) {
      ready = await pending!.promise;
      if (ready !== undefined) {
        log(`used the summary prepared in the background (${pending!.covers} entries)`);
      }
    }
    let produced = ready;
    if (produced === undefined) {
      try {
        produced = await summarise(olderEntries, cut.index, summaryRuntime.client, summaryProvider, meter);
      } catch (error) {
        // The agent's own wire before a dropped-history marker (verification review):
        // a failing split provider is a configuration problem, and losing history to
        // it would charge the user for somebody's env var.
        if (summaryRuntime.client === client) throw error;
        log(
          `summary provider failed (${error instanceof Error ? error.message : String(error)}); ` +
            `retrying on the agent's own wire`
        );
        produced = await summarise(olderEntries, cut.index, client, provider, meter);
      }
    }
    if (produced === undefined) throw new Error("the summariser returned no text");
    entry = produced;
    // Pinned survivors are chosen against the *adopted* coverage, not the fresh cut (verification review,
    // finding 1): an adopted pending may cover fewer entries than the cut just computed, and the assembled tail
    // is active.slice(covers) — choosing pins against the fresh cut's tail let a pair between the two land in
    // the request twice, with duplicate tool_use ids the API rejects.
    entry = withSurvivors(entry, active.slice(0, entry.covers), active.slice(entry.covers));
    // And the adopted result must actually fit: summary + pins + real tail under the
    // trigger, or pins are shed first and a still-oversized adoption is refused in
    // favour of the fresh cut.
    if (estimateTokens([entry, ...active.slice(entry.covers)]) > policy.triggerTokens) {
      const bare = withoutExemplars(entry);
      if (
        entry.covers !== cut.index &&
        estimateTokens([bare, ...active.slice(entry.covers)]) > policy.triggerTokens
      ) {
        log("the prepared summary no longer bounds the request; summarising the current cut instead");
        const fresh = await summarise(olderEntries, cut.index, summaryRuntime.client, summaryProvider, meter);
        if (fresh === undefined) throw new Error("the summariser returned no text");
        entry = fresh;
        entry = withSurvivors(entry, active.slice(0, entry.covers), active.slice(entry.covers));
      } else {
        entry = bare;
      }
    }
    // The last bound (INV-148 A4): whatever the summariser answered, the adopted entry
    // plus the tail it fronts fits the trigger. Clipping, not another model call — the
    // pass must end, and it ends here.
    const clamped = clampSummaryToBudget(entry, active.slice(entry.covers), policy);
    if (clamped !== entry) {
      log(`the summary was longer than the request can carry; clipped from ${entry.text.length} to ${clamped.text.length} characters`);
      entry = clamped;
    }
    const tokensBefore = estimateTokens(active.slice(0, entry.covers));
    const tokensAfter = estimateTokens([entry]);
    const detail =
      `summarised ${entry.covers} entries: about ${tokensBefore} tokens ` +
      `became ${tokensAfter}` +
      (ready === undefined ? "" : " (prepared in the background)");
    log(detail);
    // What the summary is about to stand in for goes to the memory extractor first: a decision or a constraint
    // in those entries survives as a record even if the summary loses it (TurnkeyAI's pre-compaction flush;
    // ours reuses the ordinary extractor). In its own guard (INV-148 A3): a flush that throws must not turn a
    // summary that exists into a dropped-history marker — the flush is insurance, not a gate.
    try {
      onSummarised?.(active.slice(0, entry.covers));
    } catch (flushError) {
      log(`pre-compaction memory flush failed (${flushError instanceof Error ? flushError.message : String(flushError)}); the summary stands`);
    }
    onCompacted({
      type: "compacted",
      covers: entry.covers,
      summarised: true,
      detail,
      tokensBefore,
      tokensAfter,
      ms: Date.now() - startedAt,
      prepared: ready !== undefined,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // A refusing summariser buys a cooldown: asking again in ten seconds costs money
    // and delays the turn for the same answer.
    compactionGuard.noteFailure(summaryKey);
    // Loud, and told to the model: the alternative was a request that cannot fit, and the
    // alternative to that was dropping history with no trace of it having happened.
    entry = droppedEntry(cut.index, reason);
    // Even a failed summarisation says what it stood in for. "These entries were dropped"
    // is a poor record; "entries 0 to 340 of turns … were dropped" is a usable one.
    entry = { ...entry, replaced: replacedRange(history.slice(0, cut.index), 0) };
    // Insurance matters *more* when the summary failed: the dropped marker carries the
    // pinned ask and tool exemplars even though it carries no narrative.
    entry = withSurvivors(entry, olderEntries, active.slice(cut.index));
    const detail = `could not summarise (${reason}); dropped ${cut.index} entries instead`;
    log(detail);
    onCompacted({
      type: "compacted",
      covers: cut.index,
      summarised: false,
      detail,
      tokensBefore: estimateTokens(olderEntries),
      tokensAfter: estimateTokens([entry]),
      ms: Date.now() - startedAt,
    });
  } finally {
    // Consumed either way: a summary that was adopted must not be adopted twice, and one that
    // failed must not be retried forever.
    pendingSummaries.delete(summaryKey);
  }

  // The one write. If it fails, nothing was adopted: the transcript on disk still holds
  // every entry, the request goes out uncompacted from the unchanged history, and the
  // next turn computes again (INV-148 A3 — a crash here loses a summary, never history).
  try {
    registry.appendTranscript(agent.id, entry, conversation);
  } catch (error) {
    log(`could not record the compaction (${error instanceof Error ? error.message : String(error)}); sending uncompacted and trying again next turn`);
    return history;
  }
  return [...history, entry as TranscriptEntry];
}

export function historyToMessages(
  entries: readonly TranscriptEntry[]
): Anthropic.MessageParam[] {
  // From the newest summary onwards. Everything before it stays in the transcript on disk — the
  // record is what makes an agent's claims checkable, so compaction changes the request, never the
  // record.
  //
  // The slice is a backstop: compaction bounds the window by tokens and by entry count, so this
  // rarely fires. When it does, the leading summary is kept even though it is the oldest entry,
  // because it is the one marker that history was compacted at all — dropping it as well would
  // discard uncovered history with no trace that anything was cut.
  const full = activeWindow(entries as HistoryEntry[]) as TranscriptEntry[];
  const leadingSummary =
    full.length > 0 && "kind" in full[0]! && (full[0] as { kind?: string }).kind === "summary"
      ? full[0]
      : undefined;
  let window = full.slice(-HISTORY_LIMIT);
  if (leadingSummary !== undefined && window[0] !== leadingSummary) {
    window = [leadingSummary, ...window.slice(-(HISTORY_LIMIT - 1))];
  }

  // A results entry at the front has lost its call.
  while (window.length > 0 && "kind" in window[0]! && window[0]!.kind === "results") {
    window.shift();
  }
  // Declared here, used at the bottom: consecutive same-role messages are merged into one content array (Grok
  // round 3: the summary, a pinned ask, pinned results and a tail user message can land adjacent, and the
  // Anthropic wire rejects consecutive user roles — one message holding text and tool_result blocks together is
  // legal on both wires, so merging is the shape-safe answer for every junction at once).
  const mergeAdjacent = (list: Anthropic.MessageParam[]): Anthropic.MessageParam[] => {
    const merged: Anthropic.MessageParam[] = [];
    for (const message of list) {
      const previous = merged[merged.length - 1];
      if (previous === undefined || previous.role !== message.role) {
        merged.push(message);
        continue;
      }
      const blocksOf = (m: Anthropic.MessageParam): Anthropic.ContentBlockParam[] =>
        typeof m.content === "string"
          ? [{ type: "text", text: m.content }]
          : (m.content as Anthropic.ContentBlockParam[]);
      merged[merged.length - 1] = {
        role: previous.role,
        content: [...blocksOf(previous), ...blocksOf(message)],
      } as Anthropic.MessageParam; // SDK 1.x's union adds a text-only `system` role our transcripts never hold
    }
    return merged;
  };
  // A trailing call with no results is *kept*, not dropped. It used to be popped, because a request ending in
  // an unpaired `tool_use` is rejected — but pairing is now repaired below, and popping it deleted the one
  // piece of evidence a resumed turn most needs: the action that was in flight when the process died. The agent
  // was told to check what it might have been part-way through, and the record of what that was had been
  // removed from its own history.

  const messages: Anthropic.MessageParam[] = [];
  for (const entry of window) {
    if ("kind" in entry) {
      if (entry.kind === "summary") {
        // Carried summaries first, word for word (summary-carry.ts).
        for (const one of [...carriedBy(entry as SummaryEntry), entry]) messages.push({ role: "user", content: one.text });
        // The person's own words from the summarised range, verbatim (INV-1187).
        const words = (entry as SummaryEntry).personWords;
        if (words !== undefined && words.length > 0) {
          messages.push({ role: "user", content: renderPersonWords(words, (entry as SummaryEntry).personWordsOmitted ?? 0) });
        }
        // Then the pinned ask and the tool exemplars (docs/24 v3).
        for (const pinned of entry.pinned ?? []) {
          const kept = sanitizePinnedEntry(pinned);
          if (!("kind" in kept)) {
            if (kept.text.trim() !== "") messages.push({ role: kept.role, content: kept.text });
          } else if (kept.kind === "blocks" || kept.kind === "results") {
            if (kept.blocks.length > 0) messages.push({ role: kept.role, content: kept.blocks });
          }
        }
        continue;
      }
      if (entry.blocks.length === 0) continue;
      messages.push({ role: entry.role, content: entry.blocks });
    } else if (entry.text.trim() !== "") {
      // A reply stored before the output gate existed (INV-761) may be a call written as
      // text; it goes back to the model cut at the markup, so a conversation that already
      // holds one recovers without anyone editing the record.
      messages.push({ role: entry.role, content: entry.role === "assistant" ? sanitizeHistoryText(entry.text) : entry.text });
    }
  }
  // Last, over the assembled request rather than over the entries: an unpaired call does not
  // degrade a turn, it ends every future turn for this agent, so the guarantee belongs at the point
  // the request is actually made.
  return mergeAdjacent(repairPairs(messages));
}

function appendUserNudge(messages: Anthropic.MessageParam[], text: string): void {
  const nudge: Anthropic.TextBlockParam = { type: "text", text };
  const last = messages.at(-1);
  if (last?.role !== "user") messages.push({ role: "user", content: [nudge] });
  else last.content = typeof last.content === "string" ? [{ type: "text", text: last.content }, nudge] : [...last.content, nudge];
}

/**
 * Builds the tool_result content block for one tool call.
 *
 * A screenshot rides back as an image block alongside the text, which is what
 * makes the computer tool work at all — the model needs to see the end state.
 */
function toolResultBlock(
  toolUseId: string,
  outcome: ToolOutcome
): Anthropic.ToolResultBlockParam {
  const content: Anthropic.ToolResultBlockParam["content"] = [
    { type: "text", text: outcome.text },
  ];

  for (const image of outcome.images ?? []) {
    content.push({
      type: "image",
      source: { type: "base64", media_type: image.mediaType, data: image.data },
    });
  }

  return {
    type: "tool_result",
    tool_use_id: toolUseId,
    content,
    is_error: outcome.isError,
  };
}

export class TurnAborted extends Error {
  constructor() {
    super("Turn aborted");
    this.name = "TurnAborted";
  }
}

/** Thrown when a turn hits the round cap, so a stall is visible rather than silent. */
export class TurnRoundLimitExceeded extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TurnRoundLimitExceeded";
  }
}

/**
 * Runs one turn for an agent: build context, call the model, execute tools, repeat
 * until the model stops asking for tools.
 */
export async function runTurn(
  agent: AgentRecord,
  inbound: readonly InboundMessage[],
  signal: AbortSignal,
  deps: TurnDeps
): Promise<void> {
  return deps.registry.withContext(agent.id, deps.conversation ?? MAIN_CONVERSATION, () => runContextTurn(agent, inbound, signal, deps));
}

async function runContextTurn(agent: AgentRecord, inbound: readonly InboundMessage[], signal: AbortSignal, deps: TurnDeps): Promise<void> {
  const step = stepInterrupt(signal);
  if (inbound.length === 0) return;

  const { bus, box } = deps; let { client } = deps; // reassigned when a fallback provider takes a round (INV-1578)
  const conversation = deps.conversation ?? MAIN_CONVERSATION;
  const work = !inbound.some(message => message.origin === "host:audit") && bus.workAttention
    ? inbound.map(message => message.work).find(stamp => stamp && bus.workAttention!.valid(stamp, agent.id)) ??
      (inbound[0]?.goal ? bus.workAttention.existing(agent.id, conversation, inbound[0].goal.workId, inbound[0].goal.taskId) : deps.resumeOf?.workId ? bus.workAttention.existing(agent.id, conversation, deps.resumeOf.workId) : undefined) : undefined;
  const historyConversation = workHistoryConversation(work, agent.id, conversation);
  let blockedCapability: string | undefined; let confirmationPending = false, questionDelivered = false; const missing = new MissingTools(deps.evalMode === true);
  const registry = workRegistry(deps.registry, agent.id, conversation, historyConversation, work, entry => personAuthoredText(entry as HistoryEntry) ?? (givesTasks(entryChannel(entry as HistoryEntry)) ? entry.text : undefined));
  const audit = admittedAudit(inbound);
  const auditValid = () => !audit || !!audit.planId && !!deps.tasks?.get(audit.taskId) && auditCurrent(audit, agent.id, conversation, deps.tasks) && deps.resultChecks?.active(deps.tasks.get(audit.taskId)!, audit.planId, agent.id) === true;
  if ((isAuditConversation(conversation) || inbound.some(message => message.origin === "host:audit")) && (!audit || !auditValid())) return;
  if (audit?.planId) { const task = deps.tasks!.get(audit.taskId)!; const deadline = deps.resultChecks!.snapshot(task).plans.find(plan => plan.id === audit.planId)!.deadline; signal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))]); }
  const contextMode = registry.contextMode(agent.id, conversation);
  const clean = contextMode === "clean";
  const recovering = contextMode === "recover";
  const isolated = clean || recovering;
  // Every event names its conversation, so a page viewing one thread can ignore the
  // stream of another instead of splicing an outside chat's reply into the team room.
  const baseEmit = deps.onEvent ?? (() => {});
  // Held values never leave on the stream (INV-1360): the words a person reads are scrubbed here,
  // at the one door every text and interim event goes through; the record keeps `recordAs`.
  const hostHeld = hostTokens(), redactHost = outboundRedactor(hostHeld), redactOut = outboundRedactor([...(deps.vault?.heldValues() ?? []), ...hostHeld]); // this machine's web token leaves tool results too (INV-1543)
  let textThrough = 0;
  const emit: (event: TurnEvent) => void = event => {
    event = redactEvent(event, redactOut);
    if (event.type === "text") { const textStart = textThrough; textThrough += event.delta.length; event = { ...event, textStart, textEnd: textThrough }; }
    baseEmit(observeExecution(event, { turnId, executionId, attempt, workId, agentId: agent.id, boxId: registry.boxOf(agent.id).id, conversation, contextEpoch: registry.contextVersion(agent.id, conversation), taskBinding }, deps.turns));
  };
  const activeFork = isForkConversation(conversation)
    ? deps.pendingWork?.forks?.byChildConversation(agent.id, conversation)
    : undefined;
  const forkRuntime = resolveForkRuntime(activeFork?.mode, deps.provider, client);
  client = forkRuntime.client;
  const provider = forkRuntime.provider ?? FULL_CLAUDE;
  let answering = provider;
  const triedProviders = new Set([fallbackKey(provider)]); // who answers this turn: the agent's provider until it is out of usage (INV-1578)

  // Recorded before anything else, so a process that dies at any point after this leaves a begin
  // with no end — a fact, rather than a turn that simply stopped existing.
  //
  // Or, for a turn continued in place (INV-774), the id it already has: the resumed
  // rounds belong to the turn that began them, not to a second attempt beside it.
  const continuing = deps.resumeOf?.continues === true;
  const turnId = continuing ? deps.resumeOf!.id : deps.turnId ?? randomUUID();
  let textAt: string | undefined;
  const say = (text: string, kind: "reply" | "opening", at = textAt ?? new Date().toISOString()) =>
    bus.heard?.said(agent.id, conversation, turnId, text, kind, work?.id, undefined, undefined, at);
  /** Every tool this turn has called so far. The Tasks tool reads it: a reviewer that has
   *  looked at nothing may not accept (Argus's harness makes the same check). */
  const toolsUsedThisTurn = new Set<string>();
  // What this turn has read, for the one host note that says "this is getting heavy" (INV-1222).
  const readLoad = { chars: 0, toolRounds: 0, nudged: false };
  const callsThisTurn: string[] = [];
  /** Who this turn addressed with SendToAgent, by the name or id it used, lowercased. */
  const messagedThisTurn = new Set<string>();
  // The turn is the attempt; the work is what the attempts are attempts at. A resumption inherits rather than
  // mints, which is the whole point of the field: without it a turn that resumed twice appears in every report
  // as three unrelated short turns. A goal continuation inherits the pursuit's id the same way a resumption
  // inherits its work's (INV-770): every turn of one objective is one piece of work in the ledgers.
  const goal = inbound.find(message => message.goal !== undefined)?.goal;
  // Background goals stay quiet; requests carried across budgets still answer the person (INV-1823).
  /** A colleague's errand taken beside the person's waiting work: it sees none of that work and may be interrupted for it. */
  const sideWork = inbound.some(message => message.side === true);
  const quietGoal = goal !== undefined && (goal.finishOnly || deps.tasks?.get(goal.taskId)?.pursuit?.completion !== "answer");
  let taskBinding = admittedTaskBinding({ agentId: agent.id, conversation, inbound, tasks: deps.tasks, goal, resume: deps.resumeOf });
  const workId = deps.resumeOf?.workId ?? goal?.workId ?? work?.id ?? (taskBinding?.role === "executor" ? taskBinding.progressAdmission?.rootWorkId : undefined) ?? randomUUID();
  const executionId = deps.executionId ?? randomUUID(), attempt = deps.resumeOf?.attempt ?? 1;
  // A person's Stop aborts the signal right after it sets the flag (orchestrator.stopAgent): noted at that instant,
  // because a stop pressed while the turn was opening is cleared from the flag by resume() below (INV-2421).
  let personStopped = false;
  signal.addEventListener("abort", () => { personStopped ||= deps.policy?.isStopped(agent.id) === true; }, { once: true });
  if (deps.tasks && !taskBinding && hasAdmittedTask({ agentId: agent.id, conversation, inbound, tasks: deps.tasks, goal, resume: deps.resumeOf }))
    throw new Error("The admitted task binding is no longer valid; no task tool was dispatched.");
  const progressAccess = { agent: (id: string) => registry.has(id) && registry.boxOf(id).id === registry.boxOf(agent.id).id, box: (id: string) => id === registry.boxOf(agent.id).id };
  let progressContext = openProgressContext(deps.tasks, taskBinding, { agentId: agent.id, conversation, turnId, executionId, boxId: registry.boxOf(agent.id).id, workId, access: progressAccess, resuming: !!deps.resumeOf });
  // Built once, here, because this is the only place that knows all four of the things an aside
  // has to be attributed to. Passing the ledger down instead would mean passing the agent, the
  // work and the conversation down with it, which is three more chances to pass the wrong one.
  let recoveries: ModelRetries;
  let asideCost = 0;
  const recoveryBudget = () => {
    if (recoveries === undefined) {
      recoveries = new ModelRetries(registry.root, workId);
      if (goal !== undefined) {
        if (deps.resumeOf !== undefined && !recoveries.hasCostLedger) console.error("[goal] legacy resumption: retaining the reported cost floor; unrecorded historical costs cannot be reconstructed");
        recoveries.seedCost(deps.tasks?.get(goal.taskId)?.pursuit?.spent.cost ?? 0);
      }
    }
    return recoveries;
  };
  const meter: Meter = (kind, profile, usage) => {
    if (goal !== undefined) {
      const cost = weightedCost({ inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cacheReadTokens: usage.cache_read_input_tokens ?? 0, cacheWriteTokens: usage.cache_creation_input_tokens ?? 0 }, profile.tokenWeights ?? DEFAULT_TOKEN_WEIGHTS);
      recoveryBudget().recordCost(randomUUID(), cost); asideCost += cost;
    }
    deps.usage?.recordAside({
      kind,
      agentId: agent.id,
      agentName: agent.profile.name,
      provider: profile.label,
      model: profile.model,
      usage,
      workId,
      conversation,
      // The same principal the turn's own rows carry: summarising a person's conversation
      // is that person's cost, and billing it to nobody made per-principal totals read low.
      ...(deps.caller?.userId !== undefined ? { principal: deps.caller.userId } : {}),
    });
  };
  // What this turn read and kept, gathered as it goes.
  //
  // Read off the stored results rather than plumbed out of the tools, because both kinds of
  // pointer — a kept page and a kept tool result — are already in the text `storableResult`
  // hands back, in one shape with one parser since INV-659. One place to collect, and no
  // tool has to know this edge exists.
  const keptThisTurn: KeptEvidence[] = [];
  const noteKept = (blocks: readonly Anthropic.ToolResultBlockParam[]): void => {
    for (const block of blocks) {
      const content = Array.isArray(block.content) ? block.content : [];
      for (const part of content) {
        if (part.type !== "text") continue;
        const pointer = parseKeptPointer(part.text);
        if (pointer === undefined) continue;
        if (keptThisTurn.some(one => one.path === pointer.path)) continue;
        keptThisTurn.push({
          path: pointer.path,
          sha256: pointer.sha256,
          chars: pointer.chars,
          at: pointer.at.toISOString(),
        });
      }
    }
  };

  /** The quote gate fires at most once: it is a check, not a negotiation. */
  let quotesChecked = false;

  let ended = false, endedHow: string | undefined, yieldedToPerson = false;
  let stoppedBy: GoalTurnReport["stopReason"]; let spendWarning: string | undefined; let spendHit: Extract<SpendVerdict, { kind: "hit_wake" | "hit_day" }> | undefined; // stoppedBy: set when the turn stopped itself, so it ends "incomplete", not "done" (INV-1404); the agent's spend lines (INV-1615): a reminder due, or a line reached
  let lastFinalText: string | undefined, sentBack: string | undefined; // sentBack: an answer a gate held for another look (sent-back.ts)
  /** The whole turn's spend, for a goal's budget (INV-772). */
  const turnUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  // The first specific failure class this turn saw, kept across retries (INV-1235): filed under what first went wrong, not the last wrapper.
  let failureSeen: FailureCategory | undefined, modelAuthRejected = false, connectionFailed = false;
  const noteFailureClass = (error: unknown): FailureCategory => {
    failureSeen = keepFirstSpecific(failureSeen, classifyFailureOf(error));
    return failureSeen;
  };
  const finish = (how: string, category?: string) => {
    if (ended) return;
    ended = true;
    endedHow = how;
    yieldedToPerson = category === SEND_NOW;
    if (work?.owner === agent.id && work.conversation === conversation && bus.workAttention?.valid(work, agent.id)) {
      // A request carried across budgets is over when this turn answers it (INV-1823).
      const answering = goal !== undefined && !quietGoal && how === "done";
      const unfinished = planHolds(bus.workAttention.byId(work.id), goal !== undefined, registry.readDurableState(agent.id, conversation).todos, answering ? undefined : deps.tasks?.get(taskBinding?.taskId ?? work.taskId ?? ""), conversation);
      const unavailable = bus.workAttention.get(work.owner, work.conversation)?.unavailable?.[0];
      const pendingPeers = owedCount(owedTo({ approvals: () => deps.policy?.pending() ?? [], queued: (id, of) => bus.relatedPending(id, of), ledger: () => deps.pendingWork?.open() ?? [] }, { ...work, awaiting: bus.workAttention.byId(work.id)?.awaiting ?? [] }, workId)); // one count of what it is owed (work-owed.ts)
      const asked = waitHow(
        how, stoppedBy === "person", toolsUsedThisTurn.size, modelAuthRejected, connectionFailed,
      );
      const [reason, wait] = whyWaiting({ lacking: blockedCapability ?? unavailable?.tool, how: asked, confirmationPending, pendingPeers: pendingPeers > 0, unfinished: !!unfinished });
      bus.workAttention.settle(work, wait === undefined ? "answered" : "waiting", reason, wait);
      // A request answered in its own turn closes its card (INV-1822): the board's own rule for a turn
      // ending, which the chat door applied and the web door never reached. A turn that put up a card
      // has not finished the exchange: a press on it continues this work.
      const card = wait === undefined && !toolsUsedThisTurn.has("ShowUI") ? deps.tasks?.get(taskBinding?.taskId ?? work.taskId ?? "") : undefined;
      if (closesWithTurn(card)) deps.tasks!.turnFinished(card!.id);
    }
    deps.tasks?.progress.close(progressContext);
    deps.turns?.end(turnId, how, new Date(), category, keptThisTurn);
    deps.steps?.closed(turnId); registry.configVersions.release(turnId); // the version it held (INV-1669)
    deps.onEnd?.({ how, category });
  };

  // The standing files (INV-777): mirrored to the box first, so what the agent can edit is what it
  // is about to read; then read from the host, which is the copy that counts. Changes since the
  // last injection that this agent did not make are told once, on the message side below.
  if (!audit && !isolated && box !== undefined && deps.syncStanding !== undefined) {
    await deps.syncStanding(agent.id).catch(() => undefined);
  }
  const standing = isolated || audit ? undefined : readStanding(registry.dirFor(agent.id), agent.profile.name);
  const standingNotice = standing === undefined || audit ? undefined : changeNotice(takeChanges(registry.dirFor(agent.id), standing)); const person = isolated || audit ? undefined : deps.person?.(deps.caller?.userId); // INV-1653

  // Both personal and shared memories pass the same relevance gate, even below budget.
  // Admitted by scope for this turn's person, then only what may be recalled: a cite-only item is read by id, never here (INV-1725).
  const ownMemory = isolated || audit ? [] : recallable(registry.readMemoryRecords(agent.id));
  const sharedMemory = isolated || audit ? [] : recallable(registry.readSharedMemory(agent.id, deps.caller?.userId));
  const memoryQuery = inbound.map(message => message.text).join(" "); const orgKnowledge = isolated || audit ? undefined : deps.orgKnowledge?.section(agent.id, deps.caller?.userId, memoryQuery); const memoryConflicts = isolated || audit ? undefined : deps.conflicts?.section({ agentId: agent.id, agent: ownMemory, box: sharedMemory, org: deps.orgKnowledge?.recalledFor(agent.id, deps.caller?.userId) ?? [] }); // L1 admitted for the person driving, before ranking (INV-1726); pairs across layers, each side read as this turn may read it (INV-1732)
  const selection = {
    query: memoryQuery,
    ask: deps.selectMemory ?? (async () => undefined),
    log: (line: string) => console.error(`[memory] ${agent.profile.name}: ${line}`),
  };
  const emptyRecall: MemoryRecall = { records: [], omitted: 0, excluded: 0, method: "empty" };
  const [memoryRecall, sharedMemoryRecall] = isolated || audit
    ? [emptyRecall, emptyRecall]
    : await Promise.all([chooseRelevant({ records: ownMemory, ...selection }), chooseRelevant({
        records: sharedMemory, budget: SHARED_CHAR_BUDGET, ...selection,
      })]);

  // Narrowed by this agent's profile. Withheld, not refused: a tool it may not use is not in its
  // prompt at all.
  // An agent in a scope is defined by it: the scope's tool list replaces the profile's.
  const scope = deps.scopes?.get(agent.profile.scopeId);
  // A chat bound to a scope narrows every turn it drives — an intersection with the
  // agent's own tools, never a replacement: the room's authority bounds the work, it
  // does not hand an agent tools its own definition withheld.
  const chatScope =
    conversation === MAIN_CONVERSATION
      ? undefined
      : deps.scopes?.boundTo(conversation, conversationIdFor);
  const listed = narrowTools(scope?.tools ?? agent.profile.tools, chatScope?.tools);
  // An explicit list written before ShowUI existed froze without it (INV-1276): eight agents on one
  // box said "that is Ada's tool". A list that lets the agent ask the person lets it show them a
  // card — the same class of tool — so the upgrade happens here, at resolution, not on disk.
  const narrowed = listed !== undefined && listed.includes("AskUser") ? [...new Set([...listed, "ShowUI", TELL])] : listed; // and lets it tell them one thing (INV-1853)
  // A template setup turn holds files and memory and a way to ask, nothing that reaches out
  // (docs/29 §5.3): the recipe it is installing is third-party text, and installing yourself
  // is not a reason to message anyone. The same narrowing applies when offering and executing tools.
  const effectiveTools = isolated
    ? []
    : deps.templateSetup === undefined
      ? narrowed
      : TEMPLATE_SETUP_TOOLS.filter(tool => narrowed === undefined || narrowed.includes(tool));
  const desktopOffered = (conversation === MAIN_CONVERSATION || deps.desktopLent === true) && deps.displayIndex !== undefined; // one test for the tool list and for what the prompt says of it (INV-2655)
  // The skills this turn's prompt lists — narrowed by the box's bundles, then by who may see each —
  // computed once, so the per-turn reminder never points at a list the prompt does not contain.
  const offeredSkills = isolated ? [] : narrowSkills(deps.skills ?? [], deps.bundles?.forBox(registry.boxOf(agent.id)));
  const visibleSkillCount = visibleTo(offeredSkills, agent.profile.name).length;
  // Built once, and the volatile half rebuilt on every continuation — see `rebuildVolatile`. The
  // stable half never changes for one agent, so it is fixed here.
  const buildParts = (recallToUse: typeof memoryRecall) =>
    buildSystemPromptParts({
      agent,
      teammates: isolated ? [] : teammatesOf(registry, agent.id),
      memory: ownMemory,
      memoryRecall: recallToUse,
      memoryQuery,
      sharedMemory,
      sharedMemoryRecall,
      skills: offeredSkills,
      place: placeOf(registry, agent.id, deps.bundles),
      transcript: registry.readTranscript(agent.id, conversation),
      heard: isolated || work ? [] : registry.readHeard(agent.id, conversation),
      // Read fresh, which is what makes the plan and the todo list survive a compaction: they are in
      // the prompt rather than in the history a summary replaces.
      durable: isolated ? {} : registry.readDurableState(agent.id, conversation),
      tasks: isolated ? [] : deps.tasks?.forAgent(agent.id).filter(task => !(sideWork && task.workRoot?.state.owner === agent.id && task.workRoot.state.status !== "answered" && task.workRoot.state.status !== "cancelled")).filter(task => (!work || task.id === taskBinding?.taskId || !!task.pursuit && task.conversation === conversation && !["complete", "cleared"].includes(task.pursuit.status)) && ( registry.contextVersion(agent.id, conversation) === 0 || (task.conversation ?? MAIN_CONVERSATION) === conversation)), ...(deps.tasks !== undefined ? { taskBoard: deps.tasks } : {}),
      resolution: deps.resolution,
      ...(deps.boxAccess !== undefined ? { boxAccess: deps.boxAccess } : {}),
      agentsRoot: registry.root, box: { kind: deps.boxKind, workDir: deps.boxWorkDir }, // the work directory it names (INV-1734)
      hasBox: !isolated && box !== undefined,
      toolless: isolated,
      vision: provider.vision, offers: toolOffers(!isolated && box !== undefined, provider.vision, effectiveTools, false, desktopOffered, false, false, isForkConversation(conversation), [], activeFork?.mode),
      conversation,
      siblingConversations: isolated ? 0 : registry
        .listConversations(agent.id)
        .filter(entry => entry.id !== conversation).length,
      // One lane per turn (bus.ts), so the first message's lane is the turn's (INV-780).
      ...(inbound.length > 0 ? { lane: laneOf(inbound[0]!) } : {}),
      ...(standing !== undefined ? { standing } : {}), ...(person !== undefined ? { person } : {}), ...(orgKnowledge !== undefined ? { orgKnowledge } : {}), ...(memoryConflicts !== undefined ? { memoryConflicts } : {}),
    });
  const builtPromptParts = buildParts(memoryRecall);
  if (sideWork) builtPromptParts.stable += SIDE_TURN_NOTE;
  if (work?.isolated) builtPromptParts.stable += WORK_SCOPE_NOTE;
  const promptParts = isolated ? {
    stable: `${builtPromptParts.stable}\n\n---\n\n## ${clean ? "Clean" : "Recovery"} context\n\n${clean ? "Clean context is active." : "Recovery context is active for one isolated revision. Treat only the host recovery packet in the current conversation as request evidence; do not reconstruct facts from omitted history."} Only the host's safety and authority rules, this agent's configured identity, and messages in this new context are loaded. Earlier conversations, personal and shared long-term memory, learned skills, tasks, plans, heard-room context, and other threads are excluded. No tools are available and nothing in this context may be learned into long-term or shared memory. Messages are still recorded for continuity and audit; this is not incognito mode.\n\nThis overrides every instruction above about tools, looking things up, forks or background work: none of it applies here. Answer in words from what this conversation holds. A tool call written out as text is never executed and never reaches the person as an answer, so do not write one in any format. When a request needs a search, files, code or anything else only a tool can reach, say so plainly, answer the part you can, and tell the person that sending /new returns to a normal context where tools are available.`,
    volatile: builtPromptParts.volatile,
  } : builtPromptParts;

  // A section that rendered nothing for a suspicious reason says so, once, into the log.
  // Every context bug this week arrived as an absence — a history read from the wrong
  // conversation, a task naming one that did not exist, a directory nobody created — and
  // an absence is indistinguishable from "nothing to say" unless something checks.
  for (const fault of emptySectionFaults({
    agent,
    teammates: isolated ? [] : teammatesOf(registry, agent.id),
    memory: [],
    agentsRoot: registry.root,
    hasBox: !isolated && box !== undefined,
    conversation,
    siblingConversations: isolated ? 0 : registry
      .listConversations(agent.id)
      .filter(entry => entry.id !== conversation).length,
  })) {
    console.error(`[context] ${agent.profile.name}: ${fault}`);
  }

  // Two breakpoints, one per stability tier. The first covers the tool definitions and the invariant prompt;
  // the second extends the cache over memory and the roster while those are unchanged, and is the only part
  // that has to be re-processed when the agent writes a memory. Breakpoints are dropped entirely where the
  // endpoint does not implement caching, rather than sent and ignored.
  const cache = provider.promptCaching
    ? ({ cache_control: { type: "ephemeral" } } as const)
    : {};
  const forkLine = isForkConversation(conversation) ? `\n\n${FORK_PROMPT_LINE}` : "";
  // Where the volatile tier rides (INV-767). With breakpoints, the stable block is cached on its own and the
  // volatile one may sit beside it. An automatic prefix cache has no breakpoints — MiniMax's matches at message
  // boundaries and treats tools + system + the first message as one unit — so one changed byte of system (the
  // memory selected for *this* request, a todo ticked) misses the whole prefix: measured 2026-09-26, 33 of 41
  // first rounds read exactly 128 tokens, and two turns with a byte-identical system prompt and no tools still
  // read 128. There the volatile tier goes to the end of the newest message, which is where MiniMax's own
  // guidance puts dynamic content; the system prompt and the tools are then the same bytes turn after turn.
  const volatileInTail = !provider.promptCaching && process.env.AGENTBOX_VOLATILE_TAIL !== "0";
  const hostContext = (volatile: string): string =>
    "<host_context>\nAssembled by the host for this turn: the tasks, plan, memory and roster " +
    "that would otherwise be system text. Not the person's words — the request is the " +
    `message above.\n\n${volatile}\n</host_context>`;
  const system: Anthropic.TextBlockParam[] = volatileInTail
    ? [{ type: "text", text: promptParts.stable }]
    : [
        { type: "text", text: promptParts.stable, ...cache },
        { type: "text", text: promptParts.volatile + forkLine, ...cache },
      ];

  // A stop belongs to the turn that was running. Clearing it as the next turn starts means a
  // person's next instruction is not silently refused — which would read as the agent having broken
  // rather than having been stopped.
  //
  // Here, at the top, rather than after the history is assembled. Compaction can wait on a
  // summariser for several seconds, and a stop pressed during that wait was cleared by this line
  // moments later: one flag meant both "stop the turn that was running" and "stop the turn that is
  // starting", and clearing the first threw away the second. The Stop button did nothing, silently.
  if (!goal) deps.policy?.resume(agent.id);

  if (!audit && await deps.rollover?.open({ registry: deps.registry, view: registry, agentId: agent.id, conversation, history: historyConversation, signal, principal: inbound[0]?.principalId }))
    pendingSummaries.delete(`${agent.id}/${historyConversation}`); // prepared against the old summary
  let history = registry.readTranscript(agent.id, conversation) as TranscriptEntry[];

  // A resumed turn re-executes the safe half of an interrupted tool batch instead of guessing at it. The
  // trailing assistant entry's tool_use blocks are the durable record of what was asked — nothing here mutates
  // arguments, so the block *is* the call — and a read-only call answered fresh beats a result declared
  // unknown. Everything not declared safe keeps the honest "never recorded" treatment at assembly, and the
  // model is still told to look before redoing those.
  if (!isolated && deps.resumeOf !== undefined && !continuing && history.length > 0) {
    const last = history[history.length - 1]!;
    if ("kind" in last && last.kind === "blocks") {
      const calls = last.blocks.filter(
        (block): block is Anthropic.ToolUseBlockParam =>
          (block as { type?: string }).type === "tool_use"
      );
      const replayed: Anthropic.ToolResultBlockParam[] = [];
      for (const call of calls) {
        const input = (call.input ?? {}) as Record<string, unknown>;
        if (!safeToReplay(call.name, input)) continue;
        // Through the current policy gate, like any call (INV-798): the transcript records
        // that the call was asked for, not that it was authorised.
        const outcome = await observedReplay(call.name, input, {
          agent,
          registry,
          bus,
          box,
          files: deps.files,
          claims: deps.claims,
          policy: deps.policy,
          caller: deps.caller, ...(isolated || deps.orgKnowledge === undefined ? {} : { orgKnowledge: deps.orgKnowledge }), ...(isolated || deps.outbox === undefined ? {} : { outbox: deps.outbox }), // the Outbox (INV-1739)
          ...(deps.callerName !== undefined ? { callerName: deps.callerName } : {}),
          ...(deps.callerIdentities !== undefined ? { callerIdentities: deps.callerIdentities } : {}),
          displayIndex: deps.displayIndex,
          ensureDesktop: deps.ensureDesktop,
          boxOwner: deps.boxOwner,
          tasks: deps.tasks, taskBinding, progressContext,
          turnId,
          toolUseId: call.id,
          conversation,
          memorySources: inbound.map(message => `message:${message.id}`),
        }, emit);
        replayed.push({
          type: "tool_result",
          tool_use_id: call.id,
          content: [
            {
              type: "text",
              text:
                outcome.approval !== undefined
                  ? outcome.text
                  : "[Re-run on resume: this read-only call was interrupted before its result " +
                    `was recorded.]\n\n${outcome.text}`,
            },
          ],
          ...(outcome.isError ? { is_error: true } : {}),
        });
      }
      if (replayed.length > 0) {
        const entry = {
          role: "user",
          kind: "results",
          blocks: replayed.map(block => redactResult(block, redactHost)), // a resumed result is a result (INV-1543)
          at: new Date().toISOString(),
          turnId, executionId, attempt, textThrough,
        } satisfies TranscriptEntry;
        registry.appendTranscript(agent.id, entry, conversation);
        deps.turns?.executionCommitted(turnId);
        history = [...history, entry];
      }
    }
  }

  // A turn continued in place (INV-774) answers the calls it was inside of before the model
  // is asked anything. The trailing `blocks` entry is the record of what was asked — it is
  // written before any call runs — and the step ledger says which of those calls were
  // dispatched. A dispatched call is re-run only when re-running it changes nothing (a
  // read, or a write keyed to land the same state); every other one is answered
  // `outcome_unknown`, which is the truth and the only safe thing to say. A call never
  // dispatched is answered `not_started`. Settled calls already have their result on disk
  // and are never touched.
  //
  // A re-run goes through the policy gate as it stands *now* (INV-798). The pending line
  // is written before the gate is consulted, so an open step may be one the gate never
  // saw; and the person may have changed the rules while the host was down. The block's
  // presence in the transcript records that the call was asked for, not that it was
  // authorised. A call the gate now hands to a person stays open until they answer.
  if (continuing && history.length > 0) {
    const last = history[history.length - 1]!;
    const open = new Map((deps.steps?.stepsOf(turnId).open ?? []).map(step => [step.toolUseId, step] as const));
    /** Steps answered by a result below, so the notice further down does not repeat them. */
    const answeredHere = new Set<string>();
    /** Existing approvals and any new asks stay open until their own answer lands. */
    const pendingApprovals = new Set(deps.policy?.pending().map(approval => approval.id) ?? []);
    const approvalHow = (approvalId: string): "allowed" | "refused" | "expired" | "gone" | "pending" =>
      deps.resumeOf?.approval?.id === approvalId
        ? deps.resumeOf.approval.how
        : pendingApprovals.has(approvalId) ? "pending" : "gone";
    const stillWaiting = new Set(
      [...open.values()]
        .filter(step => step.approvalId !== undefined && approvalHow(step.approvalId) === "pending")
        .map(step => step.toolUseId)
    );
    if ("kind" in last && last.kind === "blocks") {
      const calls = last.blocks.filter(
        (block): block is Anthropic.ToolUseBlockParam => (block as { type?: string }).type === "tool_use"
      );
      const answered: Anthropic.ToolResultBlockParam[] = [];
      for (const call of calls) {
        const input = (call.input ?? {}) as Record<string, unknown>;
        const step = open.get(call.id);
        let text: string;
        let isError = true;
        if (step === undefined) {
          text = notStartedResult(call.name);
        } else if (step.approvalId !== undefined) {
          text = approvalOutcomeResult(call.name, approvalHow(step.approvalId));
          answeredHere.add(call.id);
        } else if (safeToReplay(call.name, input) || replaysToSameState(call.name, input)) {
          answeredHere.add(call.id);
          const outcome = await observedReplay(call.name, input, {
            agent,
            registry,
            bus,
            box: workBox(box, work, agent.id, conversation, bus, deps.pendingWork), signal,
            files: deps.files,
            claims: deps.claims,
            policy: deps.policy,
            caller: deps.caller, ...(isolated || deps.orgKnowledge === undefined ? {} : { orgKnowledge: deps.orgKnowledge }), ...(isolated || deps.outbox === undefined ? {} : { outbox: deps.outbox }), // the Outbox (INV-1739)
            ...(deps.callerName !== undefined ? { callerName: deps.callerName } : {}),
            displayIndex: deps.displayIndex,
            ensureDesktop: deps.ensureDesktop,
            boxOwner: deps.boxOwner,
            tasks: deps.tasks, taskBinding, progressContext, work, historyConversation, side: sideWork,
            turnId,
            toolUseId: call.id,
            conversation,
            memorySources: inbound.map(message => `message:${message.id}`),
          }, emit);
          if (outcome.approval !== undefined) {
            confirmationPending = true;
            // The gate asked a person. The same shape as a first run: the refusal is the
            // call's result, the step is marked waiting, and it is not settled below.
            deps.steps?.awaitingApproval(turnId, call.id, outcome.approval.id);
            stillWaiting.add(call.id);
            text = outcome.text;
          } else {
            text =
              "[Re-run on resume: this call was interrupted before its result was recorded, and " +
              `re-running it changes nothing. It passed the policy gate again as it ran.]

${outcome.text}`;
            isError = outcome.isError === true;
          }
        } else {
          text = outcomeUnknownResult(call.name);
        }
        answered.push({
          type: "tool_result",
          tool_use_id: call.id,
          content: [{ type: "text", text }],
          ...(isError ? { is_error: true } : {}),
        });
      }
      if (answered.length > 0) {
        const entry = {
          role: "user",
          kind: "results",
          blocks: answered.map(block => redactResult(block, redactHost)), // a resumed result is a result (INV-1543)
          at: new Date().toISOString(),
          turnId, executionId, attempt, textThrough,
        } satisfies TranscriptEntry;
        registry.appendTranscript(agent.id, entry, conversation);
        deps.turns?.executionCommitted(turnId);
        history = [...history, entry];
      }
    }
    // A step that was waiting on a person and whose refusal is already on the record: the call's result slot is
    // taken, so the answer arrives as a line from the host. This is the shape a restart during the model
    // request after an approval leaves (INV-798): the step stays open until the person answers, the turn parks
    // on it, and what they said has to reach the model somewhere.
    const told = [...open.values()]
      .filter(step => step.approvalId !== undefined && !answeredHere.has(step.toolUseId) && !stillWaiting.has(step.toolUseId))
      .map(step => approvalOutcomeResult(step.name, approvalHow(step.approvalId!)));
    if (told.length > 0) {
      const entry = {
        role: "user",
        text: `[host] ${told.join("\n")}`,
        at: new Date().toISOString(),
        turnId, executionId, attempt, textThrough,
      } satisfies TranscriptEntry;
      registry.appendTranscript(agent.id, entry, conversation);
      history = [...history, entry];
    }
    // Whatever the transcript now says, these steps are over: either answered above, or
    // their result was on disk already and only the `settled` line was lost. Except the
    // ones still waiting on a person: those close when their own answer lands.
    for (const step of open.values()) {
      if (!stillWaiting.has(step.toolUseId)) deps.steps?.settled(turnId, step.toolUseId);
    }
  }

  // A person, as opposed to the harness wearing the person's shape: a timer, a webhook, a resume and a first run all arrive as `fromId: "user"`, which is only what opens a turn.
  let personOpened = inbound.some(message => message.fromId === "user" && message.synthetic !== true);
  const cued = inbound.some(message => inboundChannel(message) === "cue"); // the host's text, set off by a person who is waiting on what it starts (INV-829)
  let personCanAnswer = personOpened || cued || inbound.some(message => message.goal !== undefined || message.resumeOf?.personCanAnswer === true);
  /**
   * Whether the person is a party to this conversation at all: they opened this turn, or they
   * have spoken here before. False for a worker that only ever hears from teammates.
   */
  const personIsHere =
    personCanAnswer || personHasSpoken(registry.readTranscript(agent.id, conversation) as TranscriptEntry[]);
  /**
   * How far this turn is from a person (INV-1277): 0 when a person opened it, else one past the
   * deepest teammate message that woke it. Every message this turn sends carries it, and the bus
   * stops the chain past the budget. A schedule or a system note is not a hop: it keeps 0.
   */
  const chainHops = personOpened
    ? 0
    : inbound.reduce((deepest, message) => (registry.tryGet(message.fromId) === undefined ? deepest : Math.max(deepest, (message.hops ?? 0) + 1)), 0);
  /**
   * Whether this is a turn nobody is waiting on (INV-775): a teammate's wake, a fork landing,
   * a schedule, a webhook, a listener, or a room message that named nobody. Only then is
   * `NothingToSay` offered. A person's own turn is never one — nor a resume of one, which
   * continues work somebody asked for.
   */
  let silenceOffered =
    deps.resumeOf === undefined && !cued && (!personOpened || inbound.every(message => message.addressed === false));

  const turnText = buildTurnPrompt(inbound);
  // Ends of jobs this conversation was not woken for (INV-1613): said once, beside the message, not in the transcript.
  const endedNote = continuing ? undefined : recordedEndsNote(deps.jobWatch?.takeRecorded(agent.id, conversation, work?.id) ?? []);

  if (!audit && deps.hooks?.has("PreCompact")) {
    await deps.hooks.run("PreCompact", { session_id: turnId, agent_name: agent.profile.name, trigger: "auto" });
  }
  if (!audit) history = await compactHistory({
    history,
    agent,
    registry,
    client,
    provider,
    log: line => console.error(`[compaction] ${agent.profile.name}: ${line}`),
    onCompacted: event => emit({ ...event, agentId: agent.id }),
    ...(deps.onSummarised !== undefined
      ? { onSummarised: (entries: readonly TranscriptEntry[]) => deps.onSummarised?.(agent.id, conversation, entries) }
      : {}),
    conversation: historyConversation,
    meter,
  });

  if (!continuing) registry.appendTranscript(agent.id, {
    role: "user",
    text: turnText,
    at: new Date().toISOString(),
    // Which messages caused this turn. Recorded on the entry rather than written into the text: it
    // is for whoever is reconstructing what happened afterwards, and the model has no use for a
    // list of uuids. Without it a turn holds no trace of what set it off, so "who caused this" can
    // not be walked backwards however precisely everything was timed.
    causedBy: inbound.map(message => message.id),
    ...(personOpened ? { fromPerson: true as const } : {}), ...speakersOf(inbound),
    ...(chainHops > 0 ? { hops: chainHops } : {}),
    // A continuation wake is the host's text; compaction must never pin it as the ask (INV-766).
    ...(goal !== undefined || (inbound.length > 0 && inbound.every(message => message.origin !== undefined)) ? { host: true as const } : {}), // and a turn only the host's prompts opened (INV-1571)
    turnId,
  } satisfies TranscriptEntry, conversation);

  // MCP tools of this box (INV-2806) narrowed by bundles + allowlist (INV-439, INV-2720).
  const boxServers = deps.bundles?.forBox(registry.boxOf(agent.id))?.mcpServers, mcp = deps.mcp?.forBox(registry.boxOf(agent.id).id);
  const currentAllowedMcp = () => (deps.templateSetup !== undefined ? [] : (mcp?.toolsFor(boxServers) ?? [])).filter(tool => toolAllowed(effectiveTools, tool.name));
  const allowedMcp = currentAllowedMcp();
  // Past a certain number they stop being a list and start being a document every turn pays
  // for; then they go behind the lookup pair (tool-roster.ts), which is also where the less-used
  // built-ins live (INV-1341). Offered whenever either kind is behind it.
  const mcpOverBudget = allowedMcp.length > TOOL_BUDGET_WARNING;
  const directMcp: Anthropic.Tool[] = mcpOverBudget
    ? []
    : allowedMcp.map(tool => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema as Anthropic.Tool["input_schema"],
      }));
  const gatewayTools = (deferred: readonly Anthropic.Tool[]) => lookupPair(mcpOverBudget ? allowedMcp.length : 0, deferred);

  // Narrowed only when every message opening this turn came from a routine that declared its
  // tools. A person's message carries no scope, so a turn a person drives is never narrowed, and
  // two routines batched into one turn get only what both named.
  const routineScope = inbound.every(message => message.toolScope !== undefined)
    ? new Set(inbound.map(message => message.toolScope!).reduce((kept, scope) => kept.filter(name => scope.includes(name))))
    : undefined;
  if (routineScope !== undefined) {
    console.error(`[tools] ${agent.profile.name}: routine declared its tools; offering only ${[...routineScope].join(", ") || "none"}`);
  }

  const offered = buildTools(
    box !== undefined,
    provider.vision,
    effectiveTools,
    { legacy: deps.hostRunner?.enabled === true, folders: isForkConversation(conversation) ? [] : offersLocal(deps.local, agent.id) }, // the old door, or this computer (INV-2394)
    // The desktop is offered only in the main conversation: an agent has one screen, the operator is watching
    // the team room's, and a side chat driving it would fight for pixels with the room. Side conversations keep
    // shell, files and the rest and do their work headless — which is what lets them run at the same time as
    // the room. And only when the box gave it one: a host box (INV-438) has no desktop at all.
    desktopOffered,
    deps.docReader !== undefined,
    deps.templates !== undefined,
    isForkConversation(conversation),
    // Connected services (INV-422): offered where a live grant covers this agent; in a fork,
    // gated calls bubble approvals to the parent's Needs you queue (INV-2603).
    connectorsFor(deps, agent, registry),
    activeFork?.mode
  )
    // Only an agent the person actually talks to may reach them (docs/42 §2). A worker created by another agent
    // and woken only by teammates has a chat nobody is reading, and its question would sit there unseen; what
    // it needs decided goes back to the sender instead. The test is the whole conversation, not this turn: the
    // front agent woken by a worker's report is still the person's counterpart, and it is the one that has to
    // be able to ask.
    .filter(tool => (tool.name !== "TaskProgress" || deps.tasks !== undefined) && (!POPPY_TOOLS.has(tool.name) || deps.poppyManager !== undefined))
    .filter(tool => !(!personIsHere && PERSON_FACING_TOOLS.has(tool.name)))
    // Current human ingress gates person-response tools; eval mode withholds host-UI confirmation tools.
    .filter(tool => personCanAnswer || !PERSON_RESPONSE_TOOLS.has(tool.name))
    .filter(tool => !deps.evalMode || !EVAL_WITHHELD_TOOLS.has(tool.name))
    // Deliberate silence is for turns nobody is waiting on (INV-775): withheld, not refused,
    // wherever a person opened the turn and is reading for the answer.
    .filter(tool => silenceOffered || tool.name !== SILENCE_TOOL)
    // A routine's own skill said what it needs (INV-691). Applied as an intersection, so it can
    // only take away: a name the agent was never offered stays unoffered.
    .filter(tool => routineScope === undefined || routineScope.has(tool.name)).filter(tool => !audit || AUDIT_READ_TOOLS.has(tool.name));
  // The split (INV-1341): resident built-ins ride in the list; deferred built-ins and over-budget
  // allowlisted MCP tools ride behind the lookup pair (INV-2603: forks inherit parent allowlist,
  // still fenced on FORK_WITHHELD_TOOLS and governed by PolicyGate consent bubbling).
  const roster = splitRoster(toolsInBox(delegateIn(offered, deps.boxEngines), { kind: deps.boxKind, workDir: deps.boxWorkDir }), silenceOffered); // as this box reads them (INV-1737), engines and all (INV-2359)
  const deferred = roster.deferred;
  const tools: Anthropic.Tool[] = [...roster.resident, ...directMcp, ...gatewayTools(deferred)].filter(
        tool =>
          routineScope === undefined ||
          !MCP_GATEWAY_TOOLS.has(tool.name) ||
          [...routineScope].some(name => name.includes("__") || deferred.some(d => d.name === name))
      ).filter(tool => !audit || AUDIT_READ_TOOLS.has(tool.name));

  // The per-turn reminder rides the API copy of the person's message only (docs/31 layer
  // 2b): the transcript keeps what the person said, and a later replay re-appends nothing.
  const opener = inbound.some(message => message.fromId === "user") ? turnReminderFor(provider.model, turnText, visibleSkillCount > 0) : undefined;
  // The API copy of the turn's message: what was said, the standing-file diff (INV-777, given once,
  // never replayed), then — without breakpoints — the volatile tier, then the reminder last, beside
  // the request, as docs/31 measured. The transcript keeps only what the person said.
  const tail = volatileInTail ? hostContext(promptParts.volatile + forkLine) : undefined;
  const readKept = [...tools, ...deferred].some(tool => tool.name === "ReadKept"); // old results clear only with the way back (INV-2008)
  const messages: Anthropic.MessageParam[] = continuing
    ? historyToMessages(requestHistory(history, provider, readKept))
    : [
        ...historyToMessages(requestHistory(history, provider, readKept)),
        { role: "user", content: [turnText, endedNote, standingNotice, tail, opener].filter(part => part !== undefined).join("\n\n") },
      ];
  // A continued turn appends nothing new for the model to answer: the next observation is the
  // result it was waiting on, already in the history. The one exception is a history that
  // ends on the model's own words — a filed answer written before the call was — where the
  // wire needs a user message; a one-line host note is the least that satisfies it.
  if (continuing && messages[messages.length - 1]?.role !== "user") {
    messages.push({ role: "user", content: "[The host restarted while you were working. Carry on.]" });
  }
  // A continued turn still needs its volatile tier somewhere: on the message the wire ends with.
  if (continuing && tail !== undefined) {
    const last = messages[messages.length - 1]!;
    if (typeof last.content === "string") last.content = `${last.content}\n\n${tail}`;
    else last.content = [...last.content, { type: "text", text: tail }];
  }

  // The prompt in three digests (INV-782): stable prefix, volatile tail, tool definitions as sent — the tool set was never in
  // `promptHash`, and it moves with skills, MCP servers and the lane. Compared with the previous turn in this conversation
  // so the ledger says *which* part moved. Record and compare only: nothing here changes the prompt.
  const promptFingerprint: PromptFingerprint = {
    stable: promptHashOf(promptParts.stable),
    volatile: promptHashOf(promptParts.volatile),
    tools: promptHashOf(toolsFingerprintOf(tools)),
  };
  const ledgerConversation = conversation !== MAIN_CONVERSATION ? conversation : undefined;
  const previousFingerprint = deps.turns?.lastPromptFingerprint(agent.id, ledgerConversation);
  const promptChanged =
    previousFingerprint !== undefined ? changedPromptSegments(previousFingerprint, promptFingerprint) : undefined;
  if (promptChanged !== undefined && promptChanged.length > 0) {
    console.error(`[turn] ${agent.profile.name}: prompt changed since last turn: ${promptChanged.join(", ")}`);
  }
  // The opening call of the turn is the one whose cache share says whether the prefix survived
  // from the previous turn; later rounds hit what this one just wrote. Noted once.
  let cacheShareNoted = false;

  // One entry per completed round, for the loop and progress judgements. Held out here rather than
  // inside runRounds so a continuation can reset it: a fresh budget deserves a fresh judgement.
  const rounds: RoundRecord[] = [];
  const budget = new TurnBudget(sideTurnBudget(inbound, deps.turnBudget));
  let budgetWarningDue = false;
  // Whether the person has already been handed the model's opening line this turn (docs/31
  // layer 1a). Turn-scoped, not round-scoped: a continuation restarts the round count and
  // must not greet them twice.
  let interimDelivered = false;

  /**
   * A prose reply on a teammate-woken turn is the reply.
   *
   * dr eggbot answered Bot Boss's message with three questions as plain text and never called
   * SendToAgent, so the questions went nowhere and the handoff stalled (2026-09-08). Nobody reads
   * a peer-woken agent's prose but the peer, so the host carries it. One hop: a turn woken by a
   * relayed message does not relay back, which is what keeps two agents from bouncing
   * acknowledgements at each other. A turn that already messaged the sender itself said what it
   * meant to say.
   */
  const relayProseToPeer = (text: string): void => {
    if (personOpened || text.trim() === "") return;
    const peers = new Set(inbound.map(message => message.fromId));
    if (peers.size !== 1) return;
    const asyncResult = work && work.owner !== agent.id && inbound.every(message => message.fromId === "system" || message.synthetic);
    const peer = asyncResult ? {fromId: work.owner, fromName: registry.get(work.owner).profile.name} : inbound[0]!;
    if (!asyncResult && inbound.some(message => message.relayed === true)) return;
    const peerRecord = registry.tryGet(peer.fromId);
    // A system note (a fork landing, a saved secret) is not a peer; prose after it is for the record.
    if (peerRecord === undefined) return;
    const names = [peer.fromId.toLowerCase(), (peerRecord?.profile.name ?? peer.fromName).toLowerCase()];
    if (names.some(name => messagedThisTurn.has(name))) return;
    const ack = deps.bus.send({ fromId: agent.id, toId: peer.fromId, text, relayed: true, hops: chainHops, work, asked: !unrequestedTurn(inbound, work, personOpened, registry) });
    console.error(`[turn] ${agent.profile.name}: prose reply carried to ${peer.fromName}: ${ack.slice(0, 80)}`);
  };
  // How many tool calls this turn has made, across continuations: the structural signal the
  // guards read (docs/31 layer 1e). A ruling reached with this at zero is a ruling from memory.
  let toolCallsInTurn = 0;
  // Their names, for the claim guard (INV-779): "已发送" with no reach-tier call this turn.
  const toolNamesInTurn: string[] = [];
  // The guards and what stood registered to wake this agent as the turn began (turn-guards.ts, INV-2652); and a one-time closing nudge.
  const guards = new TurnGuards(agent.profile.name, () => ({
    agentId: agent.id, agentName: agent.profile.name, conversation, now: Date.now(),
    ledger: deps.pendingWork?.open(), tasks: deps.tasks?.list(), routines: deps.skills, jobs: deps.jobWatch?.openJobs(agent.id, conversation),
    ...(confirmationPending ? { asked: questionDelivered ? "question" as const : "approval" as const } : {}),
    ...(goal !== undefined ? { goal: "the goal this conversation is pursuing" } : {}),
  }), said => deps.unheldPromise?.(agent.id, conversation, said));
  let closingNudged = false;
  // The delivery gate (INV-692) sends the model back at most this many times per turn.
  let deliverableNudges = 0;
  // The output gate (INV-761): a reply that is a leaked tool call or a loop at the cap is
  // discarded and asked for once more; a second one ends the turn as failed.
  let malformedRetries = 0;
  const chinese = readsAsChinese(inbound.map(message => message.text).join("\n"));

  // Setup still belongs to the inbox. Persist the message ids before acknowledging
  // them, so startup can reconcile a crash between these two synchronous writes.
  if (isForkConversation(conversation)) {
    deps.pendingWork?.forks?.started(agent.id, conversation, new Date(), answering.model);
  }
  const agentVersion = agentVersionOf(standing, offeredSkills);
  const configVersion = registry.configVersions.beginTurn({ agentId: agent.id, profile: agent.profile, turnId, conversation, standing: agentVersion.standing, task: taskBinding?.taskId });
  deps.turns?.begin({ // configVersion: the version this turn is held to until it ends (INV-1669)
    id: turnId, executionId, ...(audit ? { audit } : {}), boxId: registry.boxOf(agent.id).id, ...(taskBinding ? { taskBinding } : {}),
    agentId: agent.id,
    causedBy: inbound.map(message => message.id),
    ...(deps.caller?.userId !== undefined ? { principalId: deps.caller.userId } : {}),
    ...(personCanAnswer ? { personCanAnswer: true } : {}),
    about: inbound.map(message => message.text).join(" / "),
    workId, ...(goal === undefined ? {} : { goal }),
    ...(conversation !== MAIN_CONVERSATION ? { conversation } : {}),
    ...(deps.resumeOf !== undefined
      ? { resumeOf: deps.resumeOf.id, attempt: deps.resumeOf.attempt }
      : {}),
    // Which model, which build, which prompt (R24). The hash covers the prompt as assembled
    // for round one; the volatile half is rebuilt on continuation, and that rewrite is the
    // same code with newer state, not a different prompt.
    model: provider.model,
    build: buildInfo(),
    promptHash: promptHashOf(promptParts.stable, promptParts.volatile),
    promptFingerprint,
    ...(promptChanged !== undefined ? { promptChanged } : {}),
    volatileInTail,
    contextEpoch: registry.contextVersion(agent.id, conversation),
    contextMode,
    memoryProjection: {
      personal: memoryProjectionManifest(memoryRecall),
      shared: memoryProjectionManifest(sharedMemoryRecall),
    },
    agentVersion, configVersion: configVersion.n,
  });
  // If this fails, leave the begin open: recovery, not a second inbox replay, owns it.
  deps.onReady?.();

  try {
    recoveries = recoveryBudget();
    // Continuations are a loop here rather than recursion inside runRounds: each pass gets a fresh
    // round budget and a fresh look at the history, and the plan and todo list carry the intent
    // across. A turn that was working steadily resumes instead of being abandoned at the limit.
    let continuation = 0;
    for (;;) {
      const outcome = await runRounds(continuation);
      if (outcome === undefined) break;
      continuation = outcome.continuation;
      registry.appendTranscript(agent.id, {
        role: "user",
        text: outcome.continueWith,
        at: new Date().toISOString(),
        turnId, executionId, attempt, textThrough,
        // The host's words, not the person's: compaction must never pin this as the ask
        // in place of what opened the work (INV-766).
        host: true,
      } satisfies TranscriptEntry, conversation);

      await refreshContext();

      rounds.length = 0; // a fresh budget means a fresh judgement about looping
    }
    const openWrite = writePaths.incomplete(writePathKey(agent.id, conversation));
    if (openWrite !== undefined) {
      const openingAt = new Date().toISOString();
      registry.appendTranscript(agent.id, { role: "assistant", text: openWrite, at: openingAt, turnId } satisfies TranscriptEntry, conversation);
      say(openWrite, "reply", openingAt);
      emit({ type: "interim", agentId: agent.id, agentName: agent.profile.name, text: openWrite, at: openingAt });
    } // INV-1379
    finish(stoppedBy === undefined ? "done" : "incomplete", stoppedBy);
  } catch (error) {
    const at = new Date().toISOString();
    if (error instanceof TurnAborted) emit({ type: "aborted", agentId: agent.id }); // every abort exit (INV-2850)
    const person = error instanceof TurnAborted && personStopped;
    const category = error instanceof TurnAborted ? undefined : noteFailureClass(error);
    if (person) stoppedBy = "person";
    try {
      if (person || category !== undefined) {
        registry.appendTranscript(agent.id, {
          role: "assistant", text: person ? STOPPED_REASON : turnFailedNote(error, category),
          ...(person ? {} : { host: true as const }), at, turnId, executionId, attempt, textThrough,
        } satisfies TranscriptEntry, conversation);
      }
    } catch { /* keep ending the turn */ }
    connectionFailed = modelConnectionFailed(error);
    finish(error instanceof TurnAborted ? "aborted" : "failed", person ? "person" : category);
    throw error;
  } finally {
    if (goal !== undefined) {
      deps.onGoalTurn?.({
        marker: goal,
        turnId,
        conversation,
        how: endedHow === "waiting_confirmation" && !questionDelivered ? "empty_output" : endedHow ?? "failed", ...(stoppedBy !== undefined ? { stopReason: stoppedBy } : {}),
        ...(yieldedToPerson ? { yieldedToPerson: true as const } : {}),
        worked: [...toolsUsedThisTurn].some(isWorkingTool),
        cost: weightedCost(turnUsage, provider.tokenWeights ?? DEFAULT_TOKEN_WEIGHTS) + asideCost,
        ...(lastFinalText !== undefined ? { finalText: lastFinalText } : {}),
      });
    }
    // Release the desktop however the turn ends — normally, by abort, or by
    // throwing. A lease leaked here would lock every other agent out of the
    // screen for the lifetime of the process.
    deps.display?.releaseAll(agent.id);
  }

  /** Only completed rounds are rebuilt; full tool results retain their durable references. */
  async function refreshContext(): Promise<void> {
    if (audit) return; // A check has no unbudgeted summarizer or memory-selection calls.
    if (deps.hooks?.has("PreCompact")) await deps.hooks.run("PreCompact", { session_id: turnId, agent_name: agent.profile.name, trigger: "auto" });
    history = await compactHistory({
      history: registry.readTranscript(agent.id, conversation) as TranscriptEntry[], agent, registry, client, provider: answering,
      log: line => console.error(`[compaction] ${agent.profile.name}: ${line}`),
      onCompacted: event => emit({ ...event, agentId: agent.id }), conversation: historyConversation, meter,
      ...(deps.onSummarised === undefined ? {} : { onSummarised: entries => deps.onSummarised?.(agent.id, conversation, entries) }),
    });
    // Completed tool pairs and their full-result pointers are on disk before this boundary.
    messages.length = 0;
    messages.push(...historyToMessages(requestHistory(history, answering, readKept))); // cleared as the turn's first request was (cold-results.ts)
    const rebuilt = buildParts(memoryRecall).volatile + forkLine;
    if (volatileInTail) {
      const last = messages.at(-1);
      if (last?.role === "user") last.content = typeof last.content === "string" ? `${last.content}\n\n${hostContext(rebuilt)}` : [...last.content, { type: "text", text: hostContext(rebuilt) }];
      else messages.push({ role: "user", content: hostContext(rebuilt) });
    } else system[1] = { type: "text", text: rebuilt, ...cache };
    if (signal.aborted) throw new TurnAborted();
  }

  async function runRounds(
    continuation: number
  ): Promise<{ continueWith: string; continuation: number } | undefined> {
  // How many times this turn has had to shed content after a rejection. Bounded, because a provider
  // that rejects everything must not become an infinite retry loop.
  let shed = 0;
  // Successful rounds reset consecutive failures; cumulative retries remain bounded as well.
  let attempts = 0;
  // The incompressible-floor warning fires once per turn, not once per round.
  let floorWarned = false;
  // Set once a Stop hook has sent the model back, so it can do so at most once per turn.
  let stopHookActive = false;
  // True while the model is finishing: its last round made no tool calls and only a Stop hook
  // kept the loop going. Steering is not taken then (R8) — a user message injected on a loop
  // about to stop is a dangling turn the model never really answers; left queued, it opens
  // the next turn with the whole of the model's attention instead.
  let finishing = false;
  // When the latest model request went out, and whether the newer-message gate already looked
  // (INV-1189): what arrived after this instant is what the answer could not have seen.
  let roundStartedAt = new Date().toISOString();
  let newerChecked = false;
  // Set while the newer-message look is the round in flight: the reply it is about.
  let newerLook: string | undefined;
  // A guard's tool choice is spent by the next request (docs/31 layer 1d/1e).
  let forceTools: Anthropic.MessageCreateParams["tool_choice"] | undefined;
  let closingReply = false;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (step.pending === "yield") { finish("incomplete", SEND_NOW); return; }
    if (signal.aborted) throw new TurnAborted();
    const sendingNow = step.pending === "steer";
    if (sendingNow) { finishing = false; step.clear(); }
    // The turn's own budget (INV-1354): at the ceiling the work goes back to the person as an
    // outcome, said in the conversation and as an event — not thrown, not a 401st call.
    const pursuitBudget = goal === undefined ? undefined : deps.tasks?.get(goal.taskId)?.pursuit;
    const goalCap = !goal?.finishOnly && pursuitBudget?.limits.budget !== undefined && Math.max(recoveries.hasCostLedger ? recoveries.knownCost : pursuitBudget.spent.cost + weightedCost(turnUsage, provider.tokenWeights ?? DEFAULT_TOKEN_WEIGHTS) + asideCost, pursuitBudget.spent.cost) + recoveries.heldCost >= pursuitBudget.limits.budget;
    const spend = budget.call();
    if (spend === "warn") budgetWarningDue = true;
    if (spend === "hit" || spendHit !== undefined || goalCap) {
      const continued = goal !== undefined || (spendHit === undefined && work !== undefined && deps.continueAcrossBudget?.({
        taskId: taskBinding?.taskId ?? work.taskId, workId, agentId: agent.id, conversation,
        worked: [...toolsUsedThisTurn].some(isWorkingTool),
      }) === true);
      const note = spendHit?.report ?? (goalCap ? "The Goal budget has been reached. Progress is saved; only a final progress report can still run." : budgetReport(budget, callsThisTurn, chinese, continued));
      const report = withCheckpoints(note, registry.readDurableState(agent.id, conversation));
      registry.appendTranscript(agent.id, { role: "assistant", text: report, at: new Date().toISOString(), turnId, executionId, attempt, textThrough } satisfies TranscriptEntry, conversation);
      emit({ type: "text", agentId: agent.id, agentName: agent.profile.name, delta: report });
      emit({ type: "turn_budget_hit", agentId: agent.id, calls: budget.callsUsed, limit: budget.limits.calls });
      stoppedBy = spendHit !== undefined ? "spend_limit" : goalCap ? "goal_budget" : "turn_budget";
      if (spendHit?.kind === "hit_day") await spendHit.enforce();
      return;
    }

    // Steering arrives at the round boundary instead of waiting for the whole turn to end,
    // with all the work so far intact — the alternative was minutes of latency or an interrupt that threw the
    // work away. Only the user's own messages steer: a teammate's message is new work that deserves its own
    // turn and its own causal record, and that behaviour is pinned by the race catalog. Appended at the tail,
    // which keeps the provider's prefix cache warm — the same reason compaction is the only mid-turn rewrite.
    // The last round is for delivery, not for one more tool (INV-410, browser-use-pi's reserved final turn):
    // the model is told, and tools are withheld for this request, so what it has becomes a reply — partial, and
    // said so — instead of a 401st call nobody reads.
    if (round === MAX_ROUNDS - 1 || (goal?.finishOnly === true && round === 0)) {
      const lastCall =
        "[last round] You have one response left in this turn and no tools. Reply now with what " +
        "you have: the result so far, marked partial where it is, and what is left. Anything you " +
        "checkpointed is already safe; do not repeat it, point at it.";
      registry.appendTranscript(agent.id, { role: "user", text: lastCall, at: new Date().toISOString(), turnId, host: true } satisfies TranscriptEntry, conversation);
      messages.push({ role: "user", content: lastCall });
      forceTools = { type: "none" };
    }
    const steered = finishing ? [] : deps.bus.takeSteering(agent.id, conversation, messages => {
      // The transcript takes custody before inbox.start. Startup reconciles causedBy
      // against this open turn, including a crash between the two writes.
      for (const batch of sendingNow ? messages.map(message => [message]) : [messages]) registry.appendTranscript(agent.id, {
        role: "user", text: buildTurnPrompt(batch), at: new Date().toISOString(),
        causedBy: batch.map(message => message.id),
        ...(batch.some(message => message.fromId === "user" && message.synthetic !== true) ? { fromPerson: true as const } : {}), ...speakersOf(batch),
        turnId, executionId, attempt, textThrough,
      } satisfies TranscriptEntry, conversation);
    });
    if (steered.length > 0) {
      // A person who speaks into a turn nobody was waiting on is now waited on (review R6):
      // silence is withdrawn — the tool refuses from here — and the guards read the rest of
      // the turn as theirs.
      if (steered.some(message => message.fromId === "user" && message.synthetic !== true)) {
        personOpened = true;
        personCanAnswer = true;
        silenceOffered = false;
      }
      const steerText = buildTurnPrompt(steered);
      messages.push({ role: "user", content: steerText });
    }
    // Asked before spending anything. A stop or an exhausted budget ends the turn here, at a round
    // boundary, where the transcript is consistent — aborting mid-request would leave a call with no
    // result, which is a shape the next turn cannot replay.
    const permitted = deps.policy?.check({
      kind: "model-call",
      agentId: agent.id,
      agentName: agent.profile.name,
      round,
      ...(deps.caller?.userId !== undefined ? { principalId: deps.caller.userId } : {}),
    });
    if (permitted !== undefined && !permitted.allow) {
      stoppedBy = deps.policy?.isStopped(agent.id) ? "person" : "spend_limit";
      registry.appendTranscript(agent.id, {
        role: "assistant",
        text: permitted.reason,
        at: new Date().toISOString(),
        turnId, executionId, attempt, textThrough,
      } satisfies TranscriptEntry, conversation);
      emit({
        type: "text",
        agentId: agent.id,
        agentName: agent.profile.name,
        delta: permitted.reason,
      });
      return;
    }

    if (work && !bus.workAttention!.valid(work, agent.id)) throw new TurnAborted();
    if (!auditValid()) return;
    emit({ type: "round", agentId: agent.id, round });

    // Proactive guard, before the request rather than after it fails. Compaction of the *history*
    // happened once, before this turn; it cannot help a turn that outgrows the window on its own,
    // and a computer-use turn does exactly that — one screenshot per round, up to MAX_ROUNDS of
    // them, all still being sent on the last one. Only the newest screen matters for deciding what
    // to click; the rest is a claim about the past that the text already records.
    //
    // The whole request, not the history alone (docs/24 v3 P0 #5): the system prompt and
    // tool schemas were invisible to every earlier estimate, so an incompressible floor
    // produced rejected requests that no compaction could have prevented — and nothing
    // said so. The estimate is calibrated by what this wire actually billed last time.
    let requestEstimate = estimateRequestTokens({ messages, system, tools });
    const wire = `${provider.label}|${provider.baseUrl ?? ""}`;
    let estimated = calibratedTokens(wire, requestEstimate.total);
    if (round > 0 && estimated - calibratedTokens(wire, requestEstimate.floor) > policyForModel(answering.model).triggerTokens) {
      await refreshContext();
      if (closingReply && !audit) appendUserNudge(messages, closingNudge(chinese, interimDelivered));
      if (deps.policy?.isStopped(agent.id)) return;
      requestEstimate = estimateRequestTokens({ messages, system, tools });
      estimated = calibratedTokens(wire, requestEstimate.total);
    }
    // Said once per turn whether or not it is a problem: the prompt's size was invisible
    // until it was fatal, and a number nobody sees is a number nobody budgets. Grok Bot
    // treats prompt bytes as a product decision (a slim-prompt A/B, a flag that removes
    // 3.3K duplicated tokens); the first step towards that here is being able to read it.
    if (round === 0) {
      console.error(
        `[prompt] ${agent.profile.name}: system+tools ≈ ${calibratedTokens(wire, requestEstimate.floor)} ` +
          `tokens, whole request ≈ ${estimated} (${tools.length} tools)`
      );
    }
    // The floor is compared calibrated too (verification review): an uncalibrated
    // floor on a CJK-heavy prompt under-warns exactly where the warning matters.
    if (
      !floorWarned &&
      calibratedTokens(wire, requestEstimate.floor) > policyForModel(provider.model).triggerTokens
    ) {
      floorWarned = true;
      console.error(
        `[compaction] ${agent.profile.name}: the system prompt and tools alone are about ` +
          `${calibratedTokens(wire, requestEstimate.floor)} tokens — over the compaction ` +
          `trigger. Compaction cannot shrink this request; fewer tools or a shorter prompt ` +
          `is the fix.`
      );
    }
    if (shouldPruneImages(estimated, provider.model)) {
      const pruned = pruneOldImages(messages, KEEP_IMAGES);
      if (pruned.dropped > 0) {
        messages.length = 0;
        messages.push(...pruned.messages);
        const note =
          `dropped ${pruned.dropped} older screenshot(s) to fit the context window ` +
          `(about ${pruned.reclaimedTokens} tokens, from an estimated ${estimated})`;
        console.error(`[compaction] ${agent.profile.name}: ${note}`);
        emit({
          type: "compacted",
          agentId: agent.id,
          covers: pruned.dropped,
          summarised: true,
          detail: note,
        });
        // The estimate must describe the payload actually sent (verification review):
        // calibrating the wire against a pre-prune figure taught the factor that
        // requests are cheaper than they are, and every later estimate inherited it.
        requestEstimate = estimateRequestTokens({ messages, system, tools });
      }
    }

    let outputProduced = false;
    const attemptControl = new AbortController();

    if (audit) {
      const task = deps.tasks?.get(audit.taskId);
      const permit = task && audit.planId ? deps.resultChecks?.reserve(task, audit.planId, agent.id, answering) : undefined;
      if (!permit?.allowed) { emit({ type: "text", agentId: agent.id, agentName: agent.profile.name, delta: permit?.reason ?? "This result check has no spending authority." }); return; }
    }
    const span = deps.tracer?.start(
      "chat agentbox",
      {
        // semconv 1.37.0 names (INV-815); the deprecated `gen_ai.system` rides along until 0.5.0.
        [GENAI_SEMCONV.attributes.providerName]: genAiProviderName(provider.label),
        [GENAI_SEMCONV.attributes.legacySystem]: provider.label,
        [GENAI_SEMCONV.attributes.requestModel]: provider.model,
        // agento11y required: operation, conversation and agent identity.
        // turnId (not the long-lived thread `conversation`) maps to what agento11y shows
        // as one conversation: a single user request → agent response cycle with its
        // LLM rounds and tool calls. The persistent thread stays on agentbox.conversation.
        "gen_ai.operation.name": "chat",
        "gen_ai.conversation.id": turnId,
        "gen_ai.agent.name": agent.profile.name,
        ...(deps.tracer?.features.agentVersion ? { "gen_ai.agent.version": deps.tracer.features.agentVersion } : {}),
        "agentbox.agent_id": agent.id,
        "agentbox.agent_name": agent.profile.name,
        "agentbox.work_id": workId,
        "agentbox.turn_id": turnId,
        "agentbox.conversation": conversation,
        "agentbox.round": round,
        "agentbox.attempt": attempts + 1,
        // Which prompt, in parts, and which parts differ from the previous turn (INV-782):
        // `changed` is a comma list, empty when nothing moved, absent on a first turn.
        "agentbox.prompt.stable_hash": promptFingerprint.stable,
        "agentbox.prompt.volatile_hash": promptFingerprint.volatile,
        "agentbox.prompt.tools_hash": promptFingerprint.tools,
        ...(promptChanged !== undefined ? { "agentbox.prompt.changed": promptChanged.join(",") } : {}),
      },
      { traceId: turnId }
    );
    roundStartedAt = new Date().toISOString();
    const stepSignal = audit?.planId ? AbortSignal.any([signal, step.stepSignal]) : step.stepSignal;
    const modelSignal = AbortSignal.any([signal, stepSignal]);
    const deadline = watchModelStream(attemptControl, modelSignal);
    let response: Anthropic.Message;
    textAt = undefined;
    try {
    const stream = client.messages.stream(
      {
        model: answering.model,
        max_tokens: answering.maxTokens,
        // Adaptive thinking with a summary, so the caller can show progress
        // instead of a silent pause on a long turn. Effort is sent only where the
        // profile implements it (Claude, MiniMax M3.1). A caller's effort wins.
        ...(provider.adaptiveThinking
          ? { thinking: { type: "adaptive" as const, display: "summarized" as const } }
          : {}),
        ...effortConfig(answering, "turn", deps.effort),
        system,
        tools, // INV-2080: the recovery keeps the list (cache prefix, preserved thinking) and disables calls by tool_choice.
        messages,
        ...(closingReply ? { tool_choice: { type: "none" as const } } : forceTools !== undefined ? { tool_choice: forceTools } : {}),
      },
      { signal: attemptControl.signal }
    );
    forceTools = undefined;

    const sawProgress = () => { outputProduced = true; deadline.progress(); };
    stream.on("streamEvent", event => { deadline.event(event); outputProduced ||= deadline.produced; });
    stream.on("text", delta => {
      if (delta) { sawProgress(); textAt ??= new Date().toISOString(); }
      emit({ type: "text", agentId: agent.id, agentName: agent.profile.name, delta, at: textAt });
    });

      response = await stream.finalMessage();
      deadline.release();
    } catch (rawError) {
      deadline.release();
      // A first-token stall arrives as an abort, because that is how the request was ended. Named
      // properly here so the retry decision and the message a person reads both say what happened.
      const error = deadline.failure ?? rawError;
      // The span ends failed however the round recovers — retried, shed, or given up on:
      // a retried failure is still a failed call, and that is what the trace should show.
      span?.end(deadline.failure ? { "agentbox.stalled": true } : {}, error);
      if (classifyFailure(error) === "transient" || outputProduced) {
        const held = reserveFailedModelSpend(answering, { agentId: agent.id, agentName: agent.profile.name, workId, turnId, conversation, round }, deps.spendLimits, deps.usage, recoveries);
        if (held.verdict?.kind === "warn") spendWarning = held.verdict.text;
        else if (held.verdict !== undefined && held.verdict.kind !== "ok") spendHit ??= held.verdict;
      }
      // The outer abort is the only one that means "a person stopped this"; our own deadline abort
      // must not be mistaken for it.
      if (step.pending) { round -= 1; continue; }
      if (signal.aborted) throw new TurnAborted();
      if (spendHit !== undefined) { round -= 1; continue; } // hand back before another paid attempt
      // The request did not fit. This is recoverable and must be recovered from: the alternative is
      // a turn that dies mid-task, which is the worst moment to find out. Shed what can be shed and
      // retry the same round — the estimate is only an estimate, so the proactive guard above will
      // sometimes be wrong and this is what catches it.
      const overflow = classifyOverflow(error);
      if (overflow !== undefined && shed < MAX_SHED_ATTEMPTS) {
        shed += 1;
        const relief = shedForRetry(messages, overflow, imageRefusalOf(error) ?? "");
        console.error(
          `[compaction] ${agent.profile.name}: request rejected (${overflow}); ` +
            `${relief.detail}; retrying round ${round}`
        );
        emit({
          type: "compacted",
          agentId: agent.id,
          covers: relief.dropped,
          summarised: relief.dropped > 0,
          detail: `request rejected (${overflow}); ${relief.detail}`,
        });
        if (relief.dropped === 0) {
          // Nothing left to shed. Retrying would fail identically, so say what is actually wrong
          // rather than looping until MAX_SHED_ATTEMPTS runs out.
          throw new Error(
            `The request is too large for ${provider.model} and nothing further can be dropped ` +
              `(${overflow}). The turn has ${messages.length} messages. Consider a model with a ` +
              `larger context window, or a smaller task.`
          );
        }
        round -= 1; // retry this round rather than consuming one
        continue;
      }

      // Everything else: was this a failure a retry could fix? A long turn is exposed to a dropped
      // connection precisely because it holds one open the longest, and before this a single blip
      // ended the turn and the work with it.
      const fallback = classifyFailure(error) === "usage_limit" ? nextFallback(deps.fallbacks ?? [], triedProviders) : undefined; if (fallback !== undefined) { triedProviders.add(fallbackKey(fallback.provider)); const line = switchLine(answering, fallback.provider); client = fallback.client; answering = fallback.provider; console.error(`[turn] ${agent.profile.name}: ${line}`); emit({ type: "retrying", agentId: agent.id, round, attempt: attempts, delayMs: 0, kind: "usage_limit", discardPartial: outputProduced, detail: line }); round -= 1; continue; } const retry = decideRetry({ // before it: the round goes on with another provider, its messages and all (INV-1578)
        error,
        attempt: recoveries.attempt,
        aborted: signal.aborted,
        outputProduced,
      });
      if (retry.retry && recoveries.reserve()) {
        attempts += 1;
        noteFailureClass(error);
        const detail =
          `${error instanceof Error ? error.message : String(error)} — ${retry.reason}` +
          (outputProduced ? "; the partial answer above is being discarded" : "");
        console.error(`[turn] ${agent.profile.name}: retrying round ${round} in ${retry.delayMs}ms: ${detail}`);
        emit({
          type: "retrying",
          agentId: agent.id,
          round,
          attempt: attempts,
          delayMs: retry.delayMs,
          kind: retry.kind,
          // The watcher needs this to drop what it already rendered: nothing was written to the
          // transcript, so the partial exists only on their screen.
          discardPartial: outputProduced,
          detail,
        });
        await waitForRetry(retry.delayMs, modelSignal);
        if (step.pending) { round -= 1; continue; }
        if (signal.aborted) throw new TurnAborted();
        round -= 1;
        continue;
      }

      console.error(
        `[turn] ${agent.profile.name}: giving up on round ${round}: ${recoveries.exhausted ? "cumulative retry limit reached" : retry.reason}`
      );
      modelAuthRejected = classifyStructuredFailureOf(error) === "auth";
      throw recoveries.exhausted ? new Error("The cumulative model recovery allowance is exhausted; progress is partial.", { cause: error }) : error;
    }

    recoveries.succeeded();
    // Reported and written down. The event drives the UI; the record is what a collector outside
    // the box pulls, and what a bill is eventually made of — see src/host/usage.ts.
    const usage = {
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
    };
    // A cache field the provider left out is not a zero (INV-1260): the row is marked and
    // spend.ts leaves it unpriced rather than billing a number nobody reported.
    const metering = cacheMetering(response.usage);
    if (goal !== undefined) recoveries.recordCost(response.id + ":" + randomUUID(), weightedCost(usage, answering.tokenWeights ?? DEFAULT_TOKEN_WEIGHTS));
    emit({ type: "usage", agentId: agent.id, round, ...usage,
      ...(metering !== undefined ? { metering } : {}) });
    turnUsage.inputTokens += usage.inputTokens;
    turnUsage.outputTokens += usage.outputTokens;
    turnUsage.cacheReadTokens += usage.cacheReadTokens;
    turnUsage.cacheWriteTokens += usage.cacheWriteTokens;
    // The turn's opening call, scored for the cache ledger (INV-782): what share came from
    // cache, and — when enough turns in a row came in low with a segment moving — why.
    let cacheShare: number | undefined;
    if (!cacheShareNoted && (metering === undefined || metering === "complete")) {
      cacheShareNoted = true;
      const noted = deps.usage?.notePromptCache({
        agentId: agent.id,
        agentName: agent.profile.name,
        provider: deps.provider ? answering.label : "unknown",
        model: deps.provider ? answering.model : "unknown",
        round,
        usage,
        changed: promptChanged,
        workId,
        turnId,
        conversation,
      });
      cacheShare = noted?.share ?? cacheReadShare(usage);
      if (noted?.reason !== undefined) console.error(`[usage] ${agent.profile.name}: ${noted.reason}`);
    }
    // Message events for evaluation: the user's input and the model's response, opt-in.
    if (span && deps.tracer?.features.messages) {
      if (round === 0 && inbound.length > 0) {
        span.addEvent("gen_ai.user.message", { "gen_ai.content": truncateForEvent(inbound.map(m => m.text).join("\n")) });
      }
      const assistantText = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map(block => block.text)
        .join("");
      if (assistantText) {
        span.addEvent("gen_ai.assistant.message", { "gen_ai.content": truncateForEvent(assistantText) });
      }
    }
    span?.end({
      [GENAI_SEMCONV.attributes.usageInputTokens]: usage.inputTokens,
      [GENAI_SEMCONV.attributes.usageOutputTokens]: usage.outputTokens,
      [GENAI_SEMCONV.attributes.responseModel]: response.model,
      "agentbox.usage.cache_read_tokens": usage.cacheReadTokens,
      "agentbox.usage.cache_write_tokens": usage.cacheWriteTokens,
      ...(cacheShare !== undefined ? { "agentbox.usage.cache_read_share": cacheShare } : {}),
    });
    // Learn the real context window while we are here. Providers report it under different names —
    // Anthropic does not report it at all today, several OpenAI-compatible endpoints do — so this
    // reads whatever is present and falls back to the configured constants when nothing is.
    noteContextWindow(
      provider.model,
      (response.usage as { max_tokens?: number; context_window?: number }).max_tokens ??
        (response.usage as { context_window?: number }).context_window ??
        provider.contextWindow
    );
    // Teach the estimator what this wire actually billed for the request we just
    // estimated — the calibration loop of docs/24 v3 P0 #5.
    {
      // Every billed input class: a cached prefix is still input the estimate predicted.
      const usage = response.usage as {
        input_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
      const realInput =
        (usage.input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0) +
        (usage.cache_creation_input_tokens ?? 0);
      noteRealInputTokens(
        `${answering.label}|${answering.baseUrl ?? ""}`,
        requestEstimate.total,
        realInput > 0 ? realInput : undefined
      );
    }
    const usageRow: Omit<UsageRecord, "seq" | "at"> = {
      agentId: agent.id,
      agentName: agent.profile.name,
      // The turn loop's own spend. Was never set here, so every turn row read as
      // "unattributed" beside the bookkeeping kinds — 8.5M of 8.7M tokens with no name on
      // them when the first metrics run looked (2026-09-07).
      kind: "turn", ...(unrequestedTurn(inbound, work, personOpened, registry) ? { unrequested: true as const } : {}),
      // The place (INV-431): the box from the roster, the door from the conversation id.
      box: boxNameOf(registry, agent.id),
      door: doorOf(conversation),
      // What a report groups by. `turnId` would be the obvious key and is the wrong one: it
      // is minted per attempt, so it splits one long piece of work into several short ones.
      workId,
      // The board writes this id against every change an agent makes to a task, so it is
      // the join that answers "what did t51 cost".
      turnId,
      // Already in scope for the event stream, and free here. It does not attribute a task —
      // a task spans conversations and a conversation spans tasks — but it does make a fork
      // child costable, which is the case an estimate cares about most.
      conversation,
      ...(activeFork !== undefined ? { forkId: activeFork.id } : {}),
      ...(activeFork?.mode !== undefined ? { forkMode: activeFork.mode } : {}),
      // Who this spend is on behalf of. Absent when no person drove it — a wake, a
      // scheduled run — which is exactly what byPrincipalSince groups separately.
      ...(deps.caller?.userId !== undefined ? { principal: deps.caller.userId } : {}),
      // Recorded from what was actually used, with a fallback rather than an optional field: a
      // usage record whose model is missing cannot be priced later.
      provider: deps.provider ? answering.label : "unknown", ...(answering !== provider ? { fallbackFor: provider.label } : {}),
      model: deps.provider ? answering.model : "unknown",
      round,
      ...usage,
      ...(metering !== undefined ? { metering } : {}),
      ...(cacheShare !== undefined ? { cacheShare } : {}),
    }; // Priced before it is written, so the day's first row is not counted twice when the ledger is read back (INV-1615).
    const spendVerdict = deps.spendLimits?.note(usageRow); deps.usage?.record(usageRow); if (spendVerdict?.kind === "warn") spendWarning = spendVerdict.text; else if (spendVerdict !== undefined && spendVerdict.kind !== "ok") spendHit ??= spendVerdict;

    // A response the context squeezed rather than finished. Discarded, never appended: a tool call cut mid-JSON
    // is not evidence of anything, and an answer cut mid-sentence would be continued as though it were
    // finished. Its cost is already on the books — the usage record above is written before this classification
    // *on purpose*: spend must not vanish with a response we chose to throw away. Shed and retry under the same
    // bounded counter as a rejected request; when nothing further can shed, the truncated response is kept,
    // because degraded is better than dead and the truncation is at least visible.
    if (isTruncatedByContext(response, provider.maxTokens) && shed < MAX_SHED_ATTEMPTS) {
      shed += 1;
      const relief = shedForRetry(messages, "context-window");
      console.error(
        `[compaction] ${agent.profile.name}: response truncated by context ` +
          `(${usage.outputTokens} of ${provider.maxTokens} output tokens); ${relief.detail}; ` +
          `retrying round ${round}`
      );
      if (relief.dropped > 0) {
        // The watcher may have rendered the truncated stream; this is what tells the
        // page to drop it, exactly as a connection retry does.
        emit({
          type: "retrying",
          agentId: agent.id,
          round,
          attempt: shed,
          delayMs: 0,
          kind: "truncated",
          discardPartial: outputProduced,
          detail:
            `the response was cut off by context pressure (${usage.outputTokens} of ` +
            `${provider.maxTokens} output tokens); ${relief.detail}`,
        });
        round -= 1; // retry this round rather than consuming one
        continue;
      }
      console.error(
        `[compaction] ${agent.profile.name}: nothing further can be dropped; ` +
          `keeping the truncated response`
      );
    }

    // Safety classifiers can decline a request; content is empty or partial.
    if (response.stop_reason === "refusal") {
      const category = response.stop_details?.category ?? "unspecified";
      const note = `The model declined this request (category: ${category}).`;
      registry.appendTranscript(agent.id, {
        role: "assistant",
        text: note,
        at: new Date().toISOString(),
        turnId, executionId, attempt, textThrough,
      } satisfies TranscriptEntry, conversation);
      emit({ type: "text", agentId: agent.id, agentName: agent.profile.name, delta: note });
      return;
    }

    if (closingReply) response.content = response.content.filter(block => block.type !== "tool_use");
    // The output gate (INV-761): a response with no structured call whose text is a call written out, or a loop
    // that ran to the cap, is not an answer. Discarded before it reaches the transcript — which is what the
    // channels deliver from — and before any guard reads it; asked for once more; a second one fails the turn
    // rather than delivering it and letting the channel call the task done. Never "continue": that pays again
    // for more of the loop.
    if (!response.content.some(block => block.type === "tool_use")) {
      const malformed = malformedOutput(
        response.content
          .filter((block): block is Anthropic.TextBlock => block.type === "text")
          .map(block => block.text)
          .join(""),
        response.stop_reason
      );
      if (malformed !== undefined) {
        const retrying = malformedRetries < MAX_MALFORMED_RETRIES;
        console.error(
          `[conduct] ${agent.profile.name}: malformed output — ${malformed.kind} (${malformed.detail}, ` +
            `${usage.outputTokens} output tokens); ${retrying ? "discarded, asking once more" : "discarded again, failing the turn"}`
        );
        emit({
          type: "retrying",
          agentId: agent.id,
          round,
          attempt: malformedRetries + 1,
          delayMs: 0,
          kind: "malformed",
          discardPartial: outputProduced,
          detail: `the reply was ${malformed.kind === "degenerate" ? "a repetition loop" : "a tool call written as text"} and was discarded`,
        });
        if (!retrying) {
          throw new Error(
            malformed.kind === "degenerate"
              ? "The model's reply fell into a repetition loop twice and was not delivered. Ask again, or ask for less at once."
              : "The model wrote a tool call as text instead of answering, twice, and nothing was delivered. Ask again."
          );
        }
        malformedRetries += 1;
        // The discarded reply is not appended. Join the nudge to the last user message to keep the wire's alternating roles.
        appendUserNudge(messages, malformedNudge(malformed.kind, closingReply ? "closing" : tools.length > 0, chinese));
        round -= 1; // retry this round rather than consuming one
        continue;
      }
    }

    closingReply = false;
    messages.push({ role: "assistant", content: response.content }); // Echo tool_use and thinking unchanged.

    // The newer-message look is a no-tools round (INV-1189). tool_choice "none" is a request a
    // model can ignore, so here it is enforced: calls are dropped, never run, and an empty
    // reply falls back to the answer the look was about.
    if (newerLook !== undefined) {
      const looked = newerLook;
      newerLook = undefined;
      if (response.content.some(block => block.type === "tool_use")) {
        console.error(`[conduct] ${agent.profile.name}: tool call during the newer-message look dropped, not run`);
        const said = response.content.filter((block): block is Anthropic.TextBlock => block.type === "text");
        response.content = said.some(block => block.text.trim() !== "") ? said : [{ type: "text", text: looked, citations: null }];
        // The stored copy too: an unpaired tool_use left in history is rejected if anything
        // (a Stop hook) sends the model round again.
        messages[messages.length - 1] = { role: "assistant", content: response.content };
      }
    }
    const toolUses = response.content.filter(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use"
    );

    // Conduct rule 1 ("reply first") is prompt text, and prompt text is a request, not a
    // guarantee. Log what actually happened on the opening round of a person-opened turn so
    // adherence is a number in the web log rather than an impression from a chat thread.
    if (round === 0 && inbound.some(message => message.fromId === "user")) {
      const opened = response.content.some(
        block => block.type === "text" && block.text.trim().length > 0
      );
      console.error(
        `[conduct] ${agent.profile.name}: opened ${opened ? "with a reply" : "tool-first"} ` +
          `(${toolUses.length} tool calls${opened ? ", text first" : ", no text"})`
      );
    }

    guards.answered(toolUses.length);

    // Deliberate silence (INV-775): the model looked and decided there is nothing to do. The turn ends here —
    // nothing is delivered, no nudge asks it to say more, and the reason is on the record beside the call.
    // Anything else requested in the same round is not run: a turn that has decided to say nothing has no
    // result to act on. Only when it was offered; a call on a turn someone is waiting on falls through to the
    // tool's own refusal.
    const silence = silenceOffered ? toolUses.find(use => use.name === SILENCE_TOOL) : undefined;
    if (silence !== undefined) {
      const reason = String((silence.input as { reason?: unknown } | null)?.reason ?? "").trim() || "(no reason given)";
      const at = new Date().toISOString();
      registry.appendTranscript(agent.id, {
        role: "assistant",
        kind: "blocks",
        blocks: response.content.filter(
          (block): block is Anthropic.TextBlock | Anthropic.ToolUseBlock => block.type === "text" || block.type === "tool_use"
        ),
        at,
        turnId, executionId, attempt, textThrough,
        silent: { reason },
      } satisfies TranscriptEntry, conversation);
      registry.appendTranscript(agent.id, {
        role: "user",
        kind: "results",
        blocks: toolUses.map(use => ({
          type: "tool_result" as const,
          tool_use_id: use.id,
          content: use.id === silence.id ? `Silence recorded: ${reason}` : `Not run: the turn ended with ${SILENCE_TOOL}.`,
        })),
        at: new Date().toISOString(),
        turnId, executionId, attempt, textThrough,
      } satisfies TranscriptEntry, conversation);
      emit({ type: "tool_start", agentId: agent.id, agentName: agent.profile.name, tool: SILENCE_TOOL, input: silence.input, toolUseId: silence.id });
      emit({ type: "tool_end", agentId: agent.id, agentName: agent.profile.name, tool: SILENCE_TOOL, toolUseId: silence.id, summary: `Silence recorded: ${reason}` });
      console.error(`[conduct] ${agent.profile.name}: ${SILENCE_TOOL} — ${reason.slice(0, 120)}`);
      finish("silent");
      return;
    }

    if (toolUses.length === 0) {
      const finalText = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map(block => block.text)
        .join("");

      const sendBack = guards.check(finalText, { personOpened, offered: tools, toolCalls: toolCallsInTurn, toolNames: toolNamesInTurn, chinese });
      if (sendBack !== undefined) {
        registry.appendTranscript(agent.id, {
          role: "assistant",
          kind: "blocks",
          blocks: response.content.filter((block): block is Anthropic.TextBlock => block.type === "text"),
          at: new Date().toISOString(),
          turnId, executionId, attempt, textThrough,
        } satisfies TranscriptEntry, conversation);
        messages.push({ role: "user", content: sendBack.nudge });
        if (sendBack.forceTools) forceTools = { type: "any" };
        finishing = false;
        continue;
      }

      // The quote gate (INV-660, wired up here by INV-665): anything this turn put in
      // quotation marks is checked against what this turn actually read, before the person
      // sees it. Once per turn, and silent when every quote is the source's own wording —
      // a gate that speaks on success is a gate people stop reading.
      //
      // It runs here rather than after delivery because the useful moment is while the
      // sentence can still be reworded. What it says is never an accusation: a quote that
      // is not found may be a paraphrase, a translation, or a quote from something read in
      // an earlier turn, and the wording says so.
      if (finalText.trim() && !quotesChecked && keptThisTurn.length > 0) {
        quotesChecked = true;
        const report = checkQuotes(finalText, readKeptSources(keptThisTurn));
        const line = quoteReportLine(report);
        if (line !== undefined) {
          console.error(
            `[conduct] ${agent.profile.name}: quote gate — ${report.exact} exact, ${report.near} near, ${report.notLocated} not found`
          );
          registry.appendTranscript(agent.id, {
            role: "assistant",
            kind: "blocks",
            blocks: response.content.filter((block): block is Anthropic.TextBlock => block.type === "text"),
            at: new Date().toISOString(),
            turnId, executionId, attempt, textThrough,
          } satisfies TranscriptEntry, conversation);
          messages.push({
            role: "user",
            content:
              `${line}\n\nFix the quotation marks, not the finding: if a sentence is your wording ` +
              `rather than the source's, say it without the marks. ${NOT_YET_SEEN}`,
          });
          finishing = false; sentBack = finalText;
          continue;
        }
      }

      // The delivery gate (INV-692): whatever sits in this chat's outbox is posted when the turn ends, so it is
      // checked while it can still be fixed — a .docx that is markdown, a zip cut off, JSON that does not
      // parse, a template left unfilled. Silent when every file is fine; twice per turn at most. Delivery holds
      // back what cannot be opened regardless, so this is the chance to fix it, not the only line of defence.
      if (finalText.trim() && deliverableNudges < MAX_DELIVERABLE_NUDGES && box !== undefined && !isolated &&
        conversation !== MAIN_CONVERSATION) {
        const report = deliverableReport(await outboxFindings(box, chatFilesRoot(conversation, { kind: deps.boxKind, workDir: deps.boxWorkDir })), chinese);
        if (report !== undefined) {
          deliverableNudges += 1; sentBack = finalText;
          console.error(`[conduct] ${agent.profile.name}: delivery gate fired (${deliverableNudges}/${MAX_DELIVERABLE_NUDGES})`);
          registry.appendTranscript(agent.id, {
            role: "assistant",
            kind: "blocks",
            blocks: response.content.filter((block): block is Anthropic.TextBlock => block.type === "text"),
            at: new Date().toISOString(),
            turnId, executionId, attempt, textThrough,
          } satisfies TranscriptEntry, conversation);
          messages.push({ role: "user", content: `${report}\n\n${NOT_YET_SEEN}` });
          finishing = false;
          continue;
        }
      }

      // The newer-message gate (INV-1189): the person wrote again while this answer was being generated. Their
      // message keeps its own turn — folding it in here is how an unrelated request once got swallowed into an
      // old task (INV-611/630) — but this reply is about to go out first, so the model sees it once, with no
      // tools, and may revise or annotate what it is about to say. Once per turn; nothing is taken from the
      // queue.
      if (finalText.trim() && personOpened && goal === undefined && !newerChecked) {
        newerChecked = true;
        const newer = deps.bus.newerFromPerson?.(agent.id, conversation, roundStartedAt) ?? [];
        if (newer.length > 0) {
          console.error(`[conduct] ${agent.profile.name}: ${newer.length} newer message(s) arrived while answering; one look before delivery`);
          registry.appendTranscript(agent.id, {
            role: "assistant",
            kind: "blocks",
            blocks: response.content.filter((block): block is Anthropic.TextBlock => block.type === "text"),
            at: new Date().toISOString(),
            turnId, executionId, attempt, textThrough,
          } satisfies TranscriptEntry, conversation);
          const note = newerMessageNote(newer.map(message => message.text), chinese);
          registry.appendTranscript(agent.id, { role: "user", text: note, at: new Date().toISOString(), turnId, host: true } satisfies TranscriptEntry, conversation);
          messages.push({ role: "user", content: note });
          forceTools = { type: "none" };
          newerLook = sentBack = finalText;
          finishing = false;
          // The look must not be what runs the turn out of rounds: on the last one, it gets one more.
          if (round === MAX_ROUNDS - 1) round -= 1;
          continue;
        }
      }

      if (!finalText.trim() && personOpened && !silenceOffered && guardsEnabled() && !closingNudged && !questionDelivered) {
        const prior = messages.slice(0, -1).findLast(message => message.role === "assistant" ||
          (Array.isArray(message.content) && message.content.some(block => block.type === "tool_result")));
        const toolsSucceeded = !confirmationPending && prior?.role === "user" && Array.isArray(prior.content)
          && prior.content.every(block => block.type !== "tool_result" || block.is_error !== true);
        if (toolsSucceeded || (interimDelivered && tools.length > 0)) {
          closingNudged = closingReply = true;
          console.error(`[conduct] ${agent.profile.name}: closing nudge (ran tools, ended without a reply)`);
          messages.pop();
          appendUserNudge(messages, closingNudge(chinese, interimDelivered));
          if (round === MAX_ROUNDS - 1) round -= 1;
          finishing = false;
          continue;
        }
      }

      if (finalText.trim()) {
        const answer = answerAfterSendBack(sentBack, finalText);
        const writtenAt = new Date().toISOString();
        lastFinalText = answer; sentBack = undefined;
        if (!quietGoal) say(answer, "reply");
        // A continuation's closing words are the record's, not the person's reply: filed as
        // blocks, which `replySince` never delivers, so a goal working in the background does
        // not talk into the chat (docs/74 §3.7). The finish-only report is sent by the loop.
        if (quietGoal) {
          registry.appendTranscript(agent.id, {
            role: "assistant",
            kind: "blocks",
            blocks: [{ type: "text", text: finalText }],
            at: writtenAt,
            turnId, executionId, attempt, textThrough,
            silent: { reason: "goal continuation: kept on the record, not delivered" },
          } satisfies TranscriptEntry, conversation);
        } else registry.appendTranscript(agent.id, {
          role: "assistant",
          text: answer,
          at: writtenAt,
          turnId, executionId, attempt, textThrough,
        } satisfies TranscriptEntry, conversation);
        // A Stop hook may send the model back once: its reason becomes the next user message,
        // and `stop_hook_active` tells the hook it already did so, which is how a hook avoids
        // looping the turn forever (Claude Code's contract, kept exactly).
        if (!audit && deps.hooks?.has("Stop")) {
          const hook = await deps.hooks.run("Stop", {
            session_id: turnId,
            agent_name: agent.profile.name,
            stop_hook_active: stopHookActive,
            last_message: redactOut(finalText).slice(0, 20_000),
          });
          if (hook.blocked && !stopHookActive) {
            stopHookActive = true;
            finishing = true;
            const note = `[Stop hook] ${hook.reason ?? "continue"}`;
            registry.appendTranscript(agent.id, { role: "user", text: note, at: new Date().toISOString(), host: true } satisfies TranscriptEntry, conversation);
            messages.push({ role: "user", content: note });
            continue;
          }
        }
        relayProseToPeer(answer);
        return;
      }
      if (confirmationPending) { finish("waiting_confirmation"); return; }
      // A turn that ends with nothing to say used to end silently: nothing appended, nothing
      // emitted. From the person's side that is "I asked and nothing happened", which is the
      // worst-feeling failure there is — indistinguishable from a hang, a crash, or being ignored.
      //
      // It happens when a final message carries no text: thinking blocks only, an empty content
      // array, a model that stopped for a reason it did not narrate. Rare, and rare is exactly why
      // it is worth a line rather than a shrug.
      //
      // Since INV-775 this is an anomaly with a name, `empty_output`: a model that had nothing
      // to say had `NothingToSay` to say so (where nobody was waiting) or a person to answer
      // (where somebody was). The note stays, marked as the host's so no door delivers it as
      // the agent's reply, and the ledger counts it so a model that does this often is visible.
      const silent =
        `The turn ended without anything to report. The model returned no text on its last round, ` +
        `so there is no answer here — not an empty one. Ask again, or ask for what is missing.`;
      registry.appendTranscript(agent.id, {
        role: "assistant",
        text: silent,
        at: new Date().toISOString(),
        turnId, executionId, attempt, textThrough,
        host: true,
      } satisfies TranscriptEntry, conversation);
      deps.usage?.noteAnomaly({
        anomaly: "empty_output",
        agentId: agent.id,
        agentName: agent.profile.name,
        provider: deps.provider ? answering.label : "unknown",
        model: deps.provider ? answering.model : "unknown",
        round,
        workId,
        turnId,
        conversation,
      });
      emit({ type: "text", agentId: agent.id, agentName: agent.profile.name, delta: silent });
      console.error(`[turn] ${agent.profile.name}: empty_output — ended with no text on round ${round}`);
      finish("empty_output");
      return;
    }
    // Tool calls mean the model is working again, so steering is welcome at the next boundary.
    finishing = false;
    toolCallsInTurn += toolUses.length;
    toolNamesInTurn.push(...toolUses.map(use => use.name));

    // Text followed only by bookkeeping calls is not narration — it is the answer, filed. Measured on t51: the
    // agent wrote its whole analysis, then tidied up (`Tasks.update`, `RememberFact`), and the tidying demoted
    // the answer to a folded step nobody was shown; the person's screen said "已记下。等你下一步。" Whether text is "the
    // answer" was being decided by whether a tool call happened to follow it — a fact about sequencing, not
    // content. So: when every call in the round files a conclusion rather than gathers evidence, the text lands
    // in the transcript now, where the reply is read from. The floor keeps a genuine one-line "记一下" from being
    // promoted into an answer.
    const roundText = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map(block => block.text).join("");
    const filedAnswer =
      roundText.trim().length >= FILED_ANSWER_FLOOR &&
      toolUses.every(use => BOOKKEEPING_TOOLS.has(use.name));
    if (filedAnswer) {
      const writtenAt = new Date().toISOString();
      if (!quietGoal) say(roundText, "reply");
      registry.appendTranscript(agent.id, quietGoal
        ? { role: "assistant", kind: "blocks", blocks: [{ type: "text", text: roundText }], at: writtenAt, turnId, silent: { reason: "goal continuation: kept on the record, not delivered" } }
        // Stamped with the turn (INV-1264): the channel reply is selected by turn id, and an
        // unstamped answer was the one entry it skipped — a 15K analysis filed here was never
        // delivered, and the person saw only the closing line.
        : { role: "assistant", text: roundText, at: writtenAt, turnId, executionId, attempt, textThrough } satisfies TranscriptEntry, conversation);
    }

    // The opening line reaches the person while the tools run (docs/31 layer 1a). Grok Bot needs a SendToUser
    // tool for this because its plain text is never shown; ours is, so the same effect is one event: the text
    // the model said beside its first calls goes to the chat now, once, and stays out of the final reply.
    // Measured on Bob's thread: the line "你说得对，我先查一下" had been filed as blocks and shown to nobody.
    const told = personOpened && !interimDelivered && toolUses.length > 0 && !filedAnswer && roundText.trim() !== "";
    if (told) {
      interimDelivered = true; const openAt = textAt ?? new Date().toISOString(); say(roundText.trim(), "opening", openAt);
      emit({ type: "interim", agentId: agent.id, agentName: agent.profile.name, text: roundText.trim(), at: openAt });
      console.error(`[conduct] ${agent.profile.name}: interim line delivered (${roundText.trim().length} chars)`);
    }

    // Execute every requested tool and return all results in one user message.
    // Splitting them across messages trains the model out of parallel calls.
    //
    // Stamped before the tools run, so the `blocks` entry says when the model asked and
    // the `results` entry says when the answers were all in. Both used to share one
    // timestamp taken after the batch, which made every duration on disk derive to zero —
    // and a defect that succeeds slowly (a click that took fifteen seconds) invisible to
    // any reading of the transcript.
    const requestedAt = new Date().toISOString();
    // Persist the calls as blocks *before* any of them runs, and the results after (the order the API requires:
    // the calling assistant turn, then its results). On disk first because the block is the durable record of
    // what was asked (INV-774): a restart that finds it with no results, and the step ledger saying which calls
    // were dispatched, can answer each one honestly instead of losing the action that was in flight. Thinking
    // blocks are not kept — they are only valid within the turn that produced them. Text promoted as a filed
    // answer above is left out here: it already stands as a plain entry just before this one, and keeping both
    // would replay the same paragraph twice into every later request.
    registry.appendTranscript(agent.id, {
      role: "assistant",
      kind: "blocks",
      blocks: response.content.filter(
        (block): block is Anthropic.TextBlock | Anthropic.ToolUseBlock =>
          (block.type === "text" && !filedAnswer) || block.type === "tool_use"
      ),
      at: requestedAt, messageAt: textAt,
      turnId, executionId, attempt, textThrough, ...(told ? { told: true as const } : {}), // what the person was shown is marked as shown (INV-1841)
    } satisfies TranscriptEntry, conversation);
    const results: Anthropic.ToolResultBlockParam[] = [];
    /** Tool-use ids whose stored text differs from what the model was shown. */
    const withheld = new Map<string, string>();
    /**
     * Calls the gate handed to a person this round (INV-798). Their step stays open in the
     * ledger past the end of the batch: it closes when the person answers, so a restart in
     * the meantime parks on the answer instead of continuing as if nothing were pending.
     */
    const awaitingPerson = new Set<string>();
    const runOne = async (
      toolUse: Anthropic.ToolUseBlock
    ): Promise<{ block: Anthropic.ToolResultBlockParam } & Pick<ToolOutcome, "recordAs" | "commit" | "afterPersist">> => {
      const takeArgs = toolUse.input as { action?: unknown; id?: unknown };
      const progressBefore = toolUse.name === "Tasks" && takeArgs?.action === "take" && typeof takeArgs.id === "string" ? deps.tasks?.get(takeArgs.id) : undefined;
      let callBinding = taskBinding;
      emit({
        type: "tool_start",
        agentId: agent.id,
        agentName: agent.profile.name,
        tool: toolUse.name, toolUseId: toolUse.id, taskBinding: callBinding,
        input: toolUse.input,
      });
      toolsUsedThisTurn.add(toolUse.name);
      callsThisTurn.push(describeCall(toolUse.name, (toolUse.input ?? {}) as Record<string, unknown>));
      if (toolUse.name === "SendToAgent") {
        const shaped = (toolUse.input ?? {}) as { target_id?: unknown; target?: unknown };
        const raw = String(shaped.target_id ?? shaped.target ?? "").trim().replace(/^@/, "");
        if (raw !== "") messagedThisTurn.add(raw.toLowerCase());
      }

      // Auto-review, for the binding class only. Shadow mode classifies beside the call and
      // records the verdict; enforce mode waits for it and hands a BLOCK back to the model as the
      // tool's answer, with the reason, so the agent can ask rather than guess.
      const toolInput = (toolUse.input ?? {}) as Record<string, unknown>;
      const calledTool = executionTarget(toolUse.name, toolInput);
      const offeredCapability = tools.some(tool => tool.name === calledTool) || deferred.some(tool => tool.name === calledTool);
      const requiredComputerTool = needsComputer(calledTool);
      const offeredHere = tools.some(tool => tool.name === toolUse.name) || deferred.some(tool => tool.name === toolUse.name) || allowedMcp.some(tool => tool.name === toolUse.name && (routineScope === undefined || routineScope.has(tool.name)));
      const canDispatch = offeredHere && (!work || !requiredComputerTool || offeredCapability);
      const reviewWhy =
        isolated || deps.autoReview === undefined
          ? undefined
          : (needsReview(toolUse.name, toolInput, workDir({ kind: deps.boxKind, workDir: deps.boxWorkDir })) ??
            // A host-level MCP server's tools (INV-439) are reviewed like a host command:
            // they reach the operator's own machine or their own data.
            (mcp?.isHostTool(toolUse.name) === true ? "calls a host-level MCP server" : undefined) ??
            // On the person's own machine (INV-438) every write is a host action.
            (deps.boxKind === "host" ? hostBoxWrite(toolUse.name, toolInput) : undefined));
      let blocked: Verdict | undefined; let reviewAsks: string | undefined; // a BLOCK the reviewer may not enforce alone goes to a person (INV-1773)
      if (!audit && !blockedCapability && canDispatch && reviewWhy !== undefined && deps.autoReview !== undefined && deps.autoReview.mode() !== "off") {
        const reviewInput = reviewInputFor({
          agentName: agent.profile.name,
          inbound,
          transcript: registry.readTranscript(agent.id, conversation) as TranscriptEntry[],
          messages,
          tool: toolUse.name,
          input: toolInput,
          why: reviewWhy,
        });
        const rulesText = deps.operatorRules?.() ?? [];
        if (rulesText.length > 0) reviewInput.operatorRules = rulesText; reviewInput.callId = toolUse.id; reviewInput.conversation = conversation;
        if (deps.autoReview.mode() === "enforce") {
          const verdict = await deps.autoReview.review(reviewInput);
          if (verdict.verdict === "BLOCK" && verdict.handBack === true && deps.policy !== undefined) reviewAsks = verdict.reason || "the person did not ask for it"; else if (verdict.verdict === "BLOCK") blocked = verdict;
        } else {
          void deps.autoReview.review(reviewInput);
        }
      }

      // PreToolUse hooks, after auto-review: a person's own script gets the same veto, with the
      // same shape of answer to the model.
      let hookBlock: string | undefined;
      if (!audit && !blockedCapability && canDispatch && !isolated && blocked === undefined && deps.hooks?.has("PreToolUse", toolUse.name)) {
        const hook = await deps.hooks.run("PreToolUse", {
          session_id: turnId,
          agent_name: agent.profile.name,
          tool_name: toolUse.name,
          tool_input: toolInput,
        });
        if (hook.blocked) hookBlock = hook.reason ?? "blocked by a PreToolUse hook";
      }

      const why = cut();
      if (why) return skippedTool(toolUse, why);
      let outcome: ToolOutcome;
      if (blockedCapability) outcome = { text: "Not executed: this user work is waiting for its required tool. No unrelated work may replace it.", isError: true };
      else if (audit && (!auditValid() || !auditToolAllowed(audit, toolUse.name, toolInput))) {
        outcome = { text: "Review refused: this audit may only read its current evidence. It cannot create probe tasks, change work, send messages or write memory.", isError: true };
      } else if (isolated || missing.known(calledTool) || ((effectiveTools !== undefined || PERSON_FACING_TOOLS.has(toolUse.name) || (deps.evalMode === true && EVAL_WITHHELD_TOOLS.has(toolUse.name))) && !offeredHere || !!work && requiredComputerTool && !offeredCapability)) {
        if (work && !isolated && requiredComputerTool) { bus.workAttention?.capability(work, agent.id, calledTool, false); if (!missing.note(calledTool, "not offered in this run")) blockedCapability = calledTool; }
        outcome = { text: isolated ? `Tools are disabled in ${contextMode} context.` : missing.known(calledTool) ? missing.answer(calledTool) : calledTool === "RunOnHost" && !deps.hostRunner?.enabled ? HOST_EXECUTION_UNAVAILABLE : "This tool is unavailable in the current execution context.", isError: true };
      } else if (goal?.verify !== undefined && toolUse.name === "bash" && !commandIsConfirmed(goal, String((toolInput as { command?: unknown }).command ?? ""))) {
        // A verifier runs what the person confirmed and nothing else (review R3): the checklist
        // was written by a model, and a model-written command is a proposal until a person says.
        outcome = {
          text:
            `bash refused: a verification runs only the commands the person confirmed, exactly as written` +
            (goal.verify.confirmedCommands.length > 0 ? ` (${goal.verify.confirmedCommands.join(" | ")})` : " (none were confirmed)") +
            ". Judge the item from what you can read instead.",
          isError: true,
        };
      } else if (hookBlock !== undefined) {
        outcome = { text: `Blocked by a PreToolUse hook: ${hookBlock}`, isError: true };
      } else if (blocked !== undefined) {
        outcome = {
          text:
            `Auto-review refused this call: ${blocked.reason || "the person did not ask for it"}. ` +
            "If they did ask, quote where; otherwise ask them before doing this.",
          isError: true,
        };
      } else { // Tool-call span: a child of the LLM round span, opt-in via AGENTBOX_TRACE_TOOLS=1.
        const toolSpan = (deps.tracer?.features.tools && span)
          ? deps.tracer.start(`execute_tool ${toolUse.name}`, {
              "gen_ai.operation.name": "execute_tool",
              "gen_ai.tool.name": toolUse.name,
              "gen_ai.conversation.id": turnId,
              "gen_ai.agent.name": agent.profile.name,
              ...(deps.tracer.features.agentVersion ? { "gen_ai.agent.version": deps.tracer.features.agentVersion } : {}),
            }, { traceId: turnId, parentSpanId: span.spanId })
          : undefined;
        try {
        // Checkpointed before it runs (INV-774): a crash from here until the result is on
        // disk leaves this call open in the ledger, which is what lets a restart continue
        // this turn instead of guessing at it.
        deps.steps?.pending(turnId, toolUse.id, toolUse.name);
        // An identical call past the budget's repeats is answered from the last run (INV-1354).
        const replay = needsFreshObservation(toolUse.name, (toolUse.input ?? {}) as Record<string, unknown>, allowedMcp) ? undefined : budget.replayFor(toolUse.name, toolUse.input ?? {});
        if (replay !== undefined) {
          const previous = (Array.isArray(replay) ? replay : []).find((part): part is Anthropic.TextBlockParam => (part as { type?: string }).type === "text");
          outcome = { isError: true, text: `Outcome: refused — repeat limit reached; this call was not executed. Current effects are unverified; reconcile the target before further action. Historical result:\n${previous?.text ?? ""}\n\n${replayNote(toolUse.name, budget.repeatsOf(toolUse.name, toolUse.input ?? {}) + 1, chinese)}` };
          toolSpan?.end({}, new Error("repeat limit reached"));
        } else { outcome = await dispatchTool(
          toolUse.name,
          (toolUse.input ?? {}) as Record<string, unknown>,
          {
            agent,
            registry,
            bus,
            box: workBox(box, work, agent.id, conversation, bus, deps.pendingWork), signal: calledTool === "RunOnHost" ? modelSignal : stepSignal,
            files: deps.files,
            claims: deps.claims,
            policy: deps.policy, ...(reviewAsks !== undefined ? { reviewAsks } : {}),
            caller: deps.caller, ...(isolated || deps.orgKnowledge === undefined ? {} : { orgKnowledge: deps.orgKnowledge }), ...(isolated || deps.outbox === undefined ? {} : { outbox: deps.outbox }), // the Outbox (INV-1739)
          ...(deps.callerName !== undefined ? { callerName: deps.callerName } : {}),
          ...(deps.callerIdentities !== undefined ? { callerIdentities: deps.callerIdentities } : {}),
            display: deps.display,
            displayIndex: deps.displayIndex,
            ensureDesktop: deps.ensureDesktop,
            boxOwner: deps.boxOwner,
            // A fork gets no host runner and no MCP client (docs/32 §2): a forged call for
            // either lands on "unknown tool" rather than on a person or a credential.
            hostRunner: isForkConversation(conversation) ? undefined : deps.hostRunner, local: isForkConversation(conversation) ? undefined : deps.local,
            // A routine's or a webhook's run, which nobody watches: no command on this computer (INV-2394).
            unattended: !personOpened && inbound.length > 0 && inbound.every(message => message.fromId === "user" && message.synthetic === true && laneOf(message) === "background"),
            vault: deps.vault,
            oauth: deps.oauth,
            tasks: deps.tasks, taskBinding: callBinding, progressContext, audit, resultChecks: deps.resultChecks, work, historyConversation, side: sideWork, unrequested: unrequestedTurn(inbound, work, personOpened, registry),
            ...(deps.goalGate !== undefined ? { goalGate: deps.goalGate } : {}),
            scopes: deps.scopes,
            mcp,
            ...(isForkConversation(conversation) ? {} : { forwardedRequest: extractForwardedRequest(inbound, history) }),
            ...(activeFork?.mode !== undefined ? { forkMode: activeFork.mode } : {}),
            ...((activeFork?.worktreePath ?? activeFork?.cwd) !== undefined
              ? { defaultCwd: activeFork!.worktreePath ?? activeFork!.cwd }
              : {}),
            askUser: personCanAnswer ? deps.askUser : undefined,
            personCanAnswer,
            chainHops,
            showUI: deps.showUI, tell: deps.tell, personWaiting: personCanAnswer && !silenceOffered,
            askSecret: deps.askSecret,
            handOver: personCanAnswer ? deps.handOver : undefined,
            docReader: deps.docReader,
            ...(deps.webFetch !== undefined ? { webFetch: deps.webFetch } : {}), ...(deps.poppyManager !== undefined ? { poppyManager: deps.poppyManager } : {}),
            skillProvenance: deps.skillProvenance, jobWatch: deps.jobWatch, verifications: deps.verifications,
            workId,
            pendingWork: deps.pendingWork,
            orchestrations: deps.orchestrations, createBesideBatch: deps.createBesideBatch,
            mcpFace: deps.mcpFace,
            ...(deps.modelRelay !== undefined ? { modelRelay: deps.modelRelay } : {}),
            ...(deps.delegateSessions !== undefined ? { delegateSessions: deps.delegateSessions } : {}),
            ...(deps.acpDelegates !== undefined ? { acpDelegates: deps.acpDelegates } : {}),
            ...(deps.boxKind !== undefined ? { boxKind: deps.boxKind } : {}), ...(deps.boxWorkDir !== undefined ? { boxWorkDir: deps.boxWorkDir } : {}), ...(deps.boxEngines !== undefined ? { boxEngines: deps.boxEngines } : {}),
            allowedMcpTools: () => currentAllowedMcp().map(tool => tool.name),
            deferredTools: deferred,
            ...(deps.templateSetup !== undefined ? { templateSetup: deps.templateSetup } : {}),
            ...(deps.templates !== undefined ? { templates: deps.templates } : {}),
            turnId,
            toolUseId: toolUse.id,
            conversation,
            memorySources: inbound.map(message => `message:${message.id}`),
            toolsUsedThisTurn,
            callsThisTurn,
          }
        );
        toolSpan?.end(); }
        } catch (error) {
          outcome = {
            text: error instanceof Error ? error.message : String(error),
            isError: true, outcome: boxErrorOutcome(error) ?? "failed",
          };
          toolSpan?.end({}, error);
        }
      }
      const routed = work && outcome.unavailable ? (bus.workAttention?.capability(work, agent.id, outcome.unavailable, false), missing.route(outcome.unavailable, outcome.text)) : undefined;
      if (routed) outcome = { ...outcome, text: routed }; else if (work && outcome.unavailable) blockedCapability = outcome.unavailable; // an eval run goes on (host/missing-tools.ts)
      if (work && requiredComputerTool && !outcome.isError) bus.workAttention?.capability(work, agent.id, calledTool, true);
      if (!outcome.isError) guards.called(calledTool, toolUse.name === "UseMcpTool" ? (toolUse.input as { arguments?: unknown }).arguments : toolUse.input);
      if (!outcome.isError && ["AskUser", "AskSecret", "HandOverDesktop"].includes(toolUse.name)) { confirmationPending = true; questionDelivered ||= toolUse.name === "AskUser"; }
      if (outcome.approval !== undefined) {
        confirmationPending = true;
        deps.steps?.awaitingApproval(turnId, toolUse.id, outcome.approval.id);
        awaitingPerson.add(toolUse.id);
      }
      // Effects the result asked for (INV-861). The call ran and its step settles like any other;
      // what follows — a confirmation, a background job, a reminder — is recorded by effects.ts
      // and delivered to this conversation later. A fork's effects are dropped: a fork neither
      // asks a person nor outlives its parent's turn.
      if (outcome.effects !== undefined && outcome.effects.length > 0) {
        if (deps.effects !== undefined && !isForkConversation(conversation)) {
          const applied = deps.effects.apply({
            agentId: agent.id,
            agentName: agent.profile.name,
            conversation,
            tool: outcome.effectsFrom ?? toolUse.name,
            effects: outcome.effects, workId,
          });
          if (applied.notes.length > 0) outcome = { ...outcome, text: `${outcome.text}\n\n${applied.notes.join("\n")}` };
        }
      }

      let selected = takenTaskBinding({ tool: toolUse.name, args: toolUse.input, isError: outcome.isError, agentId: agent.id, tasks: deps.tasks });
      if (selected) {
        const wasCurrent = deps.tasks?.progress.valid(progressContext);
        deps.tasks?.progress.close(progressContext);
        selected = selectedProgressBinding(deps.tasks, selected, { workId, before: progressBefore, allowed: !!wasCurrent || (!deps.resumeOf && !taskBinding?.progressAdmission && inbound.some(message => message.fromId === "user" && !message.synthetic && !message.resumeOf)), admittedAt: wasCurrent ? new Date().toISOString() : inbound.map(message => message.receivedAt).sort()[0] ?? "" });
        progressContext = openProgressContext(deps.tasks, selected, { agentId: agent.id, conversation, turnId, executionId, boxId: registry.boxOf(agent.id).id, workId, access: progressAccess });
        selected.selection = { turnId, toolUseId: toolUse.id };
        deps.turns?.selectExecution({ event: "selection", id: turnId, recordId: randomUUID(), executionId, attempt, taskBinding: selected, toolUseId: toolUse.id, at: new Date().toISOString() });
        taskBinding = selected; callBinding = selected;
      }

      emit({
        type: "tool_end",
        agentId: agent.id,
        agentName: agent.profile.name,
        tool: toolUse.name, toolUseId: toolUse.id, taskBinding: callBinding,
        executionOutcome: outcome.approval ? "waiting" : outcome.outcome ?? (outcome.isError ? "failed" : "ok"), isError: outcome.isError === true, summary: outcome.text.split("\n")[0]?.slice(0, 200) ?? "",
        screenshot: outcome.images?.[0]?.data, ...(deps.policy?.verdicts.get(toolUse.id) !== undefined ? { gate: deps.policy.verdicts.get(toolUse.id)! } : {}),
      });

      // What the relay refused while this call ran, as a block on the result (INV-784,
      // INV-1345): host, port and the rule each hit. Read from the relay's own ledger, keyed by
      // this call, so two calls running at once each see only their own refusals.
      if (deps.networkEvents !== undefined) {
        let refused: string | undefined;
        try {
          refused = egressDeniedBlock(deps.networkEvents.query({ toolUse: toolUse.id, refused: true, limit: 1000 }).events);
        } catch {
          // The ledger must never decide a tool result.
        }
        if (refused !== undefined) outcome = { ...outcome, text: `${outcome.text}\n\n${refused}` };
      }

      // A model without vision must not be handed image blocks it cannot decode — the
      // request would be refused outright. The text keeps the fact that there was an
      // image, so the agent can route around its own blindness (OCR, a teammate).
      if (provider.vision === false && outcome.images !== undefined && outcome.images.length > 0) {
        const { images: _unseen, ...rest } = outcome;
        outcome = {
          ...rest,
          text: `${outcome.text}\n[an image was attached, but this model cannot see images]`,
        };
      }
      // PostToolUse hooks see the result; a block here is a note appended for the model, which is
      // what Claude Code does with a hook's stderr on exit 2.
      if (!audit && !blockedCapability && canDispatch && deps.hooks?.has("PostToolUse", toolUse.name)) {
        const hook = await deps.hooks.run("PostToolUse", {
          session_id: turnId,
          agent_name: agent.profile.name,
          tool_name: toolUse.name,
          tool_input: toolInput,
          tool_response: outcome.text.slice(0, 20_000),
          is_error: outcome.isError === true,
        });
        if (hook.blocked && hook.reason !== undefined && hook.reason !== "") {
          outcome = { ...outcome, text: `${outcome.text}\n\n[PostToolUse hook] ${hook.reason}` };
        }
      }
      // `recordAs` kept beside the result rather than inside it: what the API is sent and
      // what the record keeps are two different things, and the block that goes to the
      // model must not carry the substitute anywhere it could be mistaken for the answer.
      return {
        block: (() => { const block = toolResultBlock(toolUse.id, outcome); budget.ran(toolUse.name, toolUse.input ?? {}, block.content, !outcome.isError && actsOnTheBox(toolUse.name)); return block; })(),
        afterPersist: outcome.afterPersist,
        ...(outcome.recordAs !== undefined ? { recordAs: outcome.recordAs } : {}),
        ...(outcome.commit !== undefined ? { commit: outcome.commit } : {}),
      };
    };

    function skippedTool(use: Anthropic.ToolUseBlock, why: BatchCut) {
      return { block: toolResultBlock(use.id, { text: notRun(why), isError: true }) };
    }
    function cut(): BatchCut | undefined {
      return step.pending ? "send_now" : signal.aborted || work && !bus.workAttention!.valid(work, agent.id) ? "stopped" : undefined;
    }
    const done = await runToolBatch(toolUses, PARALLEL_SAFE_TOOLS, PARALLEL_TOOL_LIMIT, runOne, skippedTool, cut);
    // Which call was which, so a kept result says what produced it. The block carries the
    // id and not the name; the name is only here, in the calls that were made.
    const toolNames = new Map(toolUses.map(use => [use.id, use.name] as const));
    for (const entry of done) {
      results.push(redactResult(entry.block, redactHost));
    }
    // The 80% warning rides on the last result of the round, once (INV-1354).
    if ((budgetWarningDue || spendWarning !== undefined) && results.length > 0) {
      const lines = [...(budgetWarningDue ? [budgetWarning(budget, chinese)] : []), ...(spendWarning !== undefined ? [spendWarning] : [])]; budgetWarningDue = false; spendWarning = undefined; // and the spend reminder, the same way (INV-1615)
      const last = results[results.length - 1]!;
      if (Array.isArray(last.content)) last.content.push({ type: "text", text: lines.join("\n") });
    }
    for (const entry of done) {
      if (entry.recordAs !== undefined) withheld.set(entry.block.tool_use_id, entry.recordAs);
    }

    const storedResults = results.map(block =>
      storableResult(block, withheld.get(block.tool_use_id), {
        turnId,
        agent: { id: agent.id, name: agent.profile.name },
        ...(toolNames.get(block.tool_use_id) !== undefined ? { tool: toolNames.get(block.tool_use_id)! } : {}),
        ...(conversation !== undefined ? { conversation } : {}),
      })
    );
    noteKept(storedResults);
    registry.appendTranscript(agent.id, {
      role: "user",
      kind: "results",
      blocks: storedResults,
      at: new Date().toISOString(),
      turnId, executionId, attempt, textThrough,
    } satisfies TranscriptEntry, conversation);
    deps.turns?.executionCommitted(turnId);
    // Settled only now, with the results on disk: a crash before this line leaves the
    // calls open, and open means "the result may be missing", which is exactly the case.
    // A call waiting on a person is not settled by its refusal being on disk: the
    // orchestrator settles it when the person answers (INV-798).
    for (const use of toolUses) {
      if (!awaitingPerson.has(use.id)) deps.steps?.settled(turnId, use.id);
    }
    // Fork findings and job receipts now have a durable reader.
    await commitToolResults(done, deps.pendingWork);
    if (cut() === "stopped") throw new TurnAborted();

    if (blockedCapability) {
      const text = chinese ? `当前请求暂时无法继续：需要的 ${blockedCapability} 工具不可用。请恢复这台电脑的连接或工具权限后重试。当前工作已保留，未执行本轮剩余操作。` : `This request is waiting: the required ${blockedCapability} tool is unavailable. Restore the computer connection or tool permission and retry. The current work is retained; remaining calls were not executed.`;
      registry.appendTranscript(agent.id, { role: "assistant", text, at: new Date().toISOString(), turnId, executionId, attempt, textThrough } satisfies TranscriptEntry, conversation);
      emit({ type: "text", agentId: agent.id, agentName: agent.profile.name, delta: text });
      relayProseToPeer(text); finish("incomplete", "tool_unavailable"); return;
    }

    // The read-load signal (INV-1222): once per turn, when the results so far are a lot or the
    // context is most of the way to compaction while the turn is still reading, a host note
    // joins this round's results — not a fork's turn (its whole point is to be heavy and
    // disposable), not a goal continuation (the host already paces those).
    readLoad.toolRounds += 1;
    let readLoadNote: Anthropic.TextBlockParam | undefined;
    for (const block of results) {
      if (block.type !== "tool_result") continue;
      readLoad.chars += typeof block.content === "string"
        ? block.content.length
        : (block.content ?? []).reduce((n, part) => n + (part.type === "text" ? part.text.length : 0), 0);
    }
    {
      const load = {
        chars: readLoad.chars,
        toolRounds: readLoad.toolRounds,
        share: policyForModel(provider.model).triggerTokens > 0 ? estimated / policyForModel(provider.model).triggerTokens : 0,
        reading: toolUses.some(use => isReadTool(use.name)),
      };
      if (readLoadNudgeDue(load, { nudged: readLoad.nudged, fork: isForkConversation(conversation), goal: goal !== undefined })) {
        readLoad.nudged = true;
        readLoadNote = { type: "text", text: readLoadNudge(load, chinese) };
        console.error(`[read-load] ${agent.profile.name}: ${Math.round(load.chars / 1000)}k chars over ${load.toolRounds} rounds, ${Math.round(load.share * 100)}% of the trigger; the model was told once`);
      }
    }
    messages.push({ role: "user", content: readLoadNote === undefined ? results : [...results, readLoadNote] });
    if (step.pending) continue;

    // What this round did, reduced to what decides whether anything is happening. Recorded after the
    // tools ran, so a todo ticked off during the round counts as the change it is.
    rounds.push({
      signatures: toolUses.map(use => signatureOf(use.name, use.input)),
      stateHash: stateHashOf(registry.readDurableState(agent.id, conversation)),
    });

    // Detected as it starts rather than at the limit. An agent repeating one call has already wasted
    // every round since the second; there is nothing to learn from letting it do three hundred more.
    const loop = detectLoop(rounds);
    if (loop !== undefined) {
      const report = withCheckpoints(loopReport(loop, round + 1), registry.readDurableState(agent.id, conversation));
      registry.appendTranscript(agent.id, {
        role: "assistant",
        text: report,
        at: new Date().toISOString(),
      } satisfies TranscriptEntry, conversation);
      emit({
        type: "text",
        agentId: agent.id,
        agentName: agent.profile.name,
        delta: report,
      });
      // Said twice, to two audiences: as prose to whoever reads the conversation, as an event to whoever tracks whether this needs a person.
      emit({ type: "stuck", agentId: agent.id, reason: report });
      stoppedBy = "rounds";
      // Ended, not thrown: the agent stopped for a reason it has been told — an outcome, not a failure of the machinery.
      return;
    }
  }

  // Out of rounds. Which of the two situations this is decides everything, and until now it was a
  // guess written as a fact — "probably looping" on a turn that may have been working steadily.
  const outcome = classifyLimit(rounds);

  if (outcome.kind === "looping") {
    const report = withCheckpoints(loopReport(outcome.finding, MAX_ROUNDS), registry.readDurableState(agent.id, conversation));
    registry.appendTranscript(agent.id, {
      role: "assistant",
      text: report,
      at: new Date().toISOString(),
    } satisfies TranscriptEntry, conversation);
    throw new TurnRoundLimitExceeded(report);
  }

  // A goal turn continues through the loop, not inside itself: two nested continuations would
  // make either limit meaningless (docs/74 §3.3).
  const maxContinuations = goal !== undefined ? 0 : MAX_CONTINUATIONS;
  if (outcome.kind === "progressing" && continuation < maxContinuations) {
    // A budget, not a wall. The plan and todo list are in the system prompt and unchanged, and the
    // history will be compacted on the way in — so a fresh turn resumes rather than restarts.
    const next = continuation + 1;
    const note =
      `Used all ${MAX_ROUNDS} rounds and was still making progress; continuing in a fresh turn ` +
      `(${next} of ${MAX_CONTINUATIONS}).`;
    registry.appendTranscript(agent.id, {
      role: "assistant",
      text: note,
      at: new Date().toISOString(),
    } satisfies TranscriptEntry, conversation);
    emit({ type: "text", agentId: agent.id, agentName: agent.profile.name, delta: note });
    console.error(`[turn] ${agent.profile.name}: ${note}`);

    // Through the same gate as any other wake. An agent continuing itself is precisely the shape the
    // wake-rate limit exists to catch, so it is checked rather than exempted.
    const permitted = deps.policy?.check({
      kind: "wake",
      agentId: agent.id,
      agentName: agent.profile.name,
      targetId: agent.id,
      targetName: agent.profile.name,
    });
    if (permitted !== undefined && !permitted.allow) {
      throw new TurnRoundLimitExceeded(
        `${note} The continuation was refused: ${permitted.reason}`
      );
    }
    return { continueWith: continuationPrompt(MAX_ROUNDS, next), continuation: next };
  }

  // Neither progressing nor obviously looping, or out of continuations. Reported as what it is
  // rather than as a diagnosis nobody checked.
  const note = withCheckpoints(
    outcome.kind === "progressing"
      ? `Stopped after ${MAX_CONTINUATIONS} continuations. Work was still moving, so this is a ` +
        `budget rather than a conclusion — say what is left.`
      : `Stopped after ${MAX_ROUNDS} rounds. Nothing repeated often enough to call it a loop, and ` +
        `neither the plan nor the todo list changed, so it is not clear anything was achieved.`,
    registry.readDurableState(agent.id, conversation)
  );
  registry.appendTranscript(agent.id, {
    role: "assistant",
    text: note,
    at: new Date().toISOString(),
  } satisfies TranscriptEntry, conversation);
  throw new TurnRoundLimitExceeded(note);
  }
}

/** A stopped turn's report, with what was checkpointed appended so the person gets the half. */
export function withCheckpoints(report: string, state: DurableState): string {
  const summary = checkpointSummary(state);
  return summary === undefined ? report : `${report}\n\n${summary}`;
}

export { newerMessageNote, promptHashOf, reviewInputFor, toolsFingerprintOf } from "./turn-review-input.ts"; import { newerMessageNote, promptHashOf, reviewInputFor, toolsFingerprintOf } from "./turn-review-input.ts";
