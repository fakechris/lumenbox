import { WorkGovernance, resourceKey } from "../host/work-governance.ts";
import { CodeAttempts } from "./code-attempts.ts"; import { governanceResources } from "./work-governance-resources.ts";
import { governanceRoute } from "./work-governance-routes.ts"; import { surfaceActionWork } from "../host/surface-action.ts";
import { workReading, workReference } from "../host/work-reading.ts"; import { evidenceDigest } from "../host/review-dispatch.ts";
import { resultCheckRoute } from "./result-check-routes.ts";
import { verificationRoute } from "./verification-routes.ts";
import { reportAttention, reportsDir, VerificationReports } from "../host/verification-report.ts";
import { taskDeliveryRoute } from "./task-delivery-routes.ts"; import { owedToChat } from "../host/delivery-report.ts"; import { askOf } from "../host/person-ask.ts"; import { receiptOf } from "../host/person-word.ts";
import { DeliveryRecovery, replyExecutionKey } from "../host/delivery-recovery.ts";
import { deliveryRecoveryRoute } from "./delivery-recovery-routes.ts";
import { taskAudience } from "../host/task-audience.ts";
import {workControlFor, workControlRoute} from "./work-control-routes.ts";
import {WORK_CONTROL_JS} from "./work-control-ui.ts";
import { conversationProgress } from "./work-attention.ts";
import { summarizeTaskProgress, type ProgressSourceAccess } from "../host/task-progress.ts";
import { progressLines } from "../host/task-progress-view.ts";
import { taskProgressSurface } from "../host/task-progress-surface.ts";
import { lastReport, taskBoardRecord } from "./task-board-record.ts";
import { taskCostRoute } from "./task-cost-routes.ts";
import { taskListRoute, TaskListPages } from "./task-list-routes.ts";
import { withinWork, workFileRoute } from "./work-file-routes.ts";
import { SseReplay } from "./sse-replay.ts";
import { taskRecord } from "./mcp-record.ts";
import { TaskExecutions } from "./task-execution.ts";
import { taskExecutionRoute } from "./task-execution-routes.ts";
import { TaskExports } from "./task-export.ts";
import { taskExportRoute } from "./task-export-routes.ts";
/**
 * A local web UI for driving and watching the agents.
 *
 * Exists for acceptance testing: the CLI can show one agent's turn, but the thing
 * worth checking by hand is the part a transcript cannot convey — several agents
 * working at once, one handing work to another, and the desktop changing under
 * them. Three panes, one event stream.
 *
 * Binds to loopback only. There is no authentication, because anything that can
 * reach this port can already drive the agents; keeping it off the network is the
 * control.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { NetworkEventLog, networkEventsPath, summariseEvents } from "../egress/events.ts";
import { request as httpsRequest } from "node:https";
import { boxPins, boxRequestOptions, connectToBox } from "../box/box-tls.ts";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect as netConnect, type Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentRegistry, MAIN_CONVERSATION, conversationIdFor } from "../agents/registry.ts";
import { isContextCommand, newContext } from "../host/context-recovery.ts";
import { readHandoffDraft } from "../host/handoff-draft.ts";
import { ContextSteward } from "../host/context-steward.ts";
import { policyForModel } from "../host/compaction.ts";
import { goalCommand, isGoalCommand } from "../host/goal-mode.ts";
import { isStandingName, readStanding, STANDING_BYTE_CAP, STANDING_FILES, writeStanding } from "../host/standing.ts";
import { isRecoveryCommand, recoverTask } from "../host/task-recovery.ts";
import { isRetryCommand, retryLastAnswer } from "../host/retry-recovery.ts";
import type { BusEvent } from "../agents/bus.ts";
import { BoxManager, defaultBoxConfig, dockerEnvironment, readBoxToken, uiToken, type DockerEnvironmentState } from "../box/docker.ts";
import { managesLocalDocker, resolveBoxProvisioner, type BoxProvisioner } from "../box/provisioner.ts"; import { boxHeldDown, releaseBoxDown } from "../box/held-down.ts";
import { classifyBox, auditNotice } from "../box/access.ts";
import { boxBackendFromEnvironment, configPath, envNumber } from "../config.ts"; import { SharedBoxStart } from "./shared-box-start.ts"; import { DEFAULT_NAMESPACE } from "../control/kubernetes.ts";
import { gatewayTrust } from "./gateway-identity.ts"; import { gatewayIdentityKey } from "../config.ts"; // who a signing gateway says a person is (S-4)
import { JEV_SETTINGS_JS, jevSettings, jevSettingsChange } from "./jev-settings.ts";
import { defaultSupervisionLog, supervisionRoute } from "./supervision-routes.ts"; import { calibrationRoute } from "./calibration-routes.ts"; // Settings → Supervision → calibration (INV-1773)
import { SUPERVISION_JS } from "./supervision-ui.ts";
import { SUPERVISION_WIZARD_JS } from "./supervision-wizard.ts";
import { BOX_UPDATE_JS } from "./box-update-ui.ts";
import { INLINE_ASK_JS } from "./inline-ask.ts"; import { UI_STYLE_JS } from "./ui-style.ts";
import { desktopRunner } from "../host/operation-desktop.ts";
import { buildInfo } from "../host/build-info.ts";
import { faceBaseUrl, RENEW_EVERY_MS, ROUTE_PATH } from "../host/mcp-face.ts";
import { RELAY_PATH } from "../host/model-relay.ts";
import { IdempotencyStore } from "./idempotency.ts";
import { mcpServerTools } from "./mcp-tools.ts";
import { BackupSchedule, backupRoot } from "../host/backup.ts";
import { ALL_TOOLS, Orchestrator } from "../host/orchestrator.ts"; import { installationBoxRuns, runnableAgents, startsWithStarterTeam, strandedAgentsRoute } from "./installation-box-here.ts";
import { setupRoute, yoursOf } from "./first-screen-route.ts";
import { describeProvider, providerForChoice, providerNames, resolveProvider, testProvider, type ProviderProfile } from "../host/provider.ts";
import { modelConfigured } from "../host/model-readiness.ts";
import { modelReady, modelReadinessRoute } from "./model-readiness.ts";
import { modelPresets, modelSettingsEnv, modelTestError, userAgentSettings } from "./model-settings.ts";
import { configuredProviders, SEARCH_PROVIDERS } from "../host/web.ts";
import type { TurnEvent } from "../host/turn.ts";
import { LOGIN_PAGE, pageChoice, localeOf, localizeScript, requestLocaleOf } from "./page-locale.ts"; import { apiError, localizedBody } from "./api-error.ts"; import { bootstrapPage, desktopWaitingPage, oauthResultPage, signInRecoveryPage } from "./server-pages.ts"; import { doorSignInFor, doorSignInHandler } from "./door-sign-in.ts"; import { signInCallbackUrl, parsePublicUrlInput, invitationLink, loginPageWithDoors, signsInOnWeb, webSignInDoors, wantsHtml, type WebSignInType } from "./sign-in.ts";
import { HSTS, isDirectLocal, resolveExposure, type Exposure } from "./exposure.ts";
import { originRefusal, securityHeaders } from "./browser-guard.ts";
import { appendTokenRecord, TOKENS_LEDGER, tokenLedger, type TokenRecord } from "./token-ledger.ts"; import { recentSignIn } from "./recent-sign-in.ts"; import { boxTokenRoute } from "./box-token-routes.ts"; // R7, R8 (docs/106 §5)
import {
  DESKTOP_IDLE_MS, DESKTOP_SESSIONS_LEDGER, DesktopStreams, DesktopTickets, REVOKED_CLOSE_CODE, closeFrame, desktopSessionLedger, grantedMode, pageAddressWith, ticketIn,
  withReopenNotice, withoutTicket, type HeldStream, type ReopenWords, type StreamEnd, type StreamOpen,
} from "./desktop-streams.ts";
import { clientAddress, signInGuard, signInLedger, trustedProxies, SIGN_INS_LEDGER, type SignInDoor, type SignInGuard } from "./sign-in-limits.ts";
import {
  authorize,
  callerOf,
  type AuthDecision,
  isLoopback, boxSideRefusal,
  mayDrive, mayDriveDesktop,
  operatorCookieFor, deciderOf, previousTokenFrom, type PreviousToken,
  parseCookies,
  refusalToDrive,
  safeNext,
  type Caller,
} from "./auth.ts";
import {
  isInviteBrowserIdentity,
  newWebIdentity,
  readSession,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  sessionCookie,
  sessionKey,
} from "./session.ts";
import { PreferenceStore } from "./preferences.ts";

/**
 * The one directory a person may browse, and the one that survives a rebuild: the work directory of
 * the box the file routes talk to, `workDir(box)` (INV-1736), unless the environment names one.
 * Those being the same set is deliberate: "you can download it" and "it will still be here
 * tomorrow" are then one rule rather than two.
 */
const workRootOf = (box: BoxPlace): string => process.env.AGENTBOX_WORK_DIR ?? workDir(box);

/**
 * The tool list from a request body: an array of known names, `null` for "all",
 * `undefined` for "not provided", or an Error naming what was wrong.
 */
function readToolList(value: unknown): readonly string[] | null | undefined | Error {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!Array.isArray(value) || value.some(item => typeof item !== "string")) {
    return new Error("tools must be an array of tool names");
  }
  const unknown = (value as string[]).filter(name => !ALL_TOOLS.includes(name) && !isMcpEntry(name));
  if (unknown.length > 0) {
    return new Error(`Unknown tools: ${unknown.join(", ")}. Known: ${ALL_TOOLS.join(", ")}.`);
  }
  return value as string[];
}


/**
 * The exit code that means "start me again with the new config".
 *
 * 75 is EX_TEMPFAIL — a temporary condition, try again — which is exactly what a
 * settings-driven restart is. The desktop shell relaunches on it; any other exit is a
 * stop or a crash and is treated as one.
 */
export const RESTART_EXIT_CODE = 75;

import { agentboxHome, configCredentialSource, egressRelayFromEnv, holdHostToken, isPersonalBoxQuota, trustsGatewayIdentity, loadConfig, lockedConfigEnv, reapplyConfigEnv, saveConfig, type AgentboxConfig } from "../config.ts";

type AgentboxConfigHostExec = NonNullable<AgentboxConfig["hostExec"]>;
import { ChannelManager } from "../channels/manager.ts"; import { needsEnv, STARTING } from "../channels/status-line.ts";
import { DingTalkChannel } from "../channels/dingtalk.ts";
import { FeishuChannel, meetingInvitePrompt } from "../channels/feishu.ts";
import {
  CHANNEL_RECORDS_FILENAME,
  ensureChannelRecords,
  removeChannelRecord,
  upsertChannelRecord,
} from "../channels/identity.ts";
import { TelegramChannel } from "../channels/telegram.ts";
import { parseTailmsgRecordConfig, tailmsgDoorFromRecord } from "../channels/tailmsg.ts";
import { startHostEgress } from "../host/host-egress.ts";
import { HostRunner, hostRunnerConfig } from "../host/host-runner.ts";
import { HostSandbox } from "../host/host-sandbox.ts";
import { outboundRedactor } from "../host/redact-outbound.ts";
import { blockedQuestion, describePurpose, outboundVerdict } from "../host/outbound.ts";
import { decidePart, partIn, type PartKey, partViews, strayOverrides } from "../host/prompt-parts.ts";
import { ownerOf } from "../host/follow-up.ts";
import { Outbox } from "../host/outbox.ts";
import { OutboxSender } from "../channels/outbox-sender.ts"; import { SentLedger } from "../channels/sent-ledger.ts"; import { withSent } from "./sent-in-thread.ts"; import { asRequests, spanOf } from "./request-thread.ts";
import { lastReply } from "../agents/conversation-tail.ts";
import {
  CATALOG_CONNECTORS,
  CATALOG_CREWS,
  CATALOG_EXPERTS,
  crewTeam,
  expertNamed,
  profilesFor,
  descriptionIn, shelfTemplates, summaryIn,
} from "../host/catalog.ts";
import { rescueMessage, rescueStuck } from "../host/rescue.ts";
import { Deliveries, deliveriesPath } from "../host/deliveries.ts";
import { Ingress, ingressPath } from "../channels/ingress.ts";
import { Messages, messagesPath } from "../channels/messages.ts";
import {
  Webhooks,
  webhooksPath,
  presentedSecret,
  liveSecrets,
  presentedSignature,
  presentedTimestamp,
  secretMatches,
  signatureMatches,
  withinReplayWindow,
  HookRate,
} from "../host/webhooks.ts";
import { ConversationDirectory, conversationsPath } from "../channels/conversations.ts";
import { SentRootsLedger, sentRootsPath } from "../channels/sent-roots.ts";
import { poppyRoute } from "./poppy-routes.ts";
import { isLive, isTaskStatus, type Task } from "../host/tasks.ts"; import { UnknownAgentError } from "../host/task-agents.ts";
import { connectorSatisfied } from "../host/mcp-connectors.ts";
import { adminRecipients, UPGRADE_WORD } from "../host/upgrade.ts";
import { BoxUpdateService, boxUpdateRoute } from "./box-update-routes.ts"; import { personRoute } from "./person-routes.ts"; import { PERSON_JS } from "./person-ui.ts"; import { agentFactsRoute } from "./agent-facts.ts"; import { agentCaseText } from "../host/consent-case.ts"; import { ROW_ORDER_JS } from "./row-order.ts"; import { BOARD_ORDER_JS } from "./board-order.ts"; import { teamMemoryReviewRoute } from "./team-memory-review-routes.ts"; import { outboxRoute } from "./outbox-routes.ts"; import { OUTBOX_JS } from "./outbox-ui.ts"; import { chatTarget } from "../host/outbox-drafts.ts"; import { TEAM_MEMORY_REVIEW_JS } from "./team-memory-review-ui.ts"; import { orgKnowledgeRoute } from "./org-knowledge-routes.ts"; import { orgCorrectionRoute } from "./org-correction-routes.ts"; import { ORG_CORRECTION_JS } from "./org-correction-ui.ts"; import { ORG_KNOWLEDGE_JS } from "./org-knowledge-ui.ts"; import { pendingReviews } from "../host/team-memory-review.ts"; import { CLAIM_ACCOUNT_JS } from "./claim-account-ui.ts"; import { DIGEST_HOUR, heldSection, PushBudget } from "../host/push-budget.ts"; import { pushBudgetRoute } from "./push-budget-routes.ts"; import { PUSH_BUDGET_JS } from "./push-budget-ui.ts"; import { SpendLimits, todaysRows } from "../host/spend-limits.ts"; import { spendLimitRoute } from "./spend-limit-routes.ts"; import { SPEND_LIMIT_JS } from "./spend-limit-ui.ts"; import { configuredRates } from "../host/provider-fallback.ts"; import { BoxKeeper } from "./box-keeper.ts"; import { AgentPauses } from "../host/agent-pause.ts"; import { ProbeKeeper, type ProbeKind } from "../host/boundary-probe.ts"; import { longWorkRoute } from "./long-work-routes.ts"; import { taskArchiveRoute } from "./task-archive-routes.ts"; import { runLaterWords } from "../host/run-later-words.ts"; import type { RunLaterFinding } from "../host/run-later-paths.ts";
import { agentPauseRoute } from "./agent-pause-routes.ts"; import { reminderRoute } from "./reminder-routes.ts"; import { historySearchRoute } from "./history-search-routes.ts"; import { installationHeld } from "../host/search-history-tool.ts"; import { exceptionRetryDeps, exceptionRoute, noteDelivery } from "./exception-routes.ts"; import { EXCEPTIONS_JS } from "./exceptions-ui.ts"; import { AGENT_PAUSE_JS } from "./agent-pause-ui.ts"; import { diagnosticsRoute } from "./diagnostics-routes.ts"; import { DIAGNOSTICS_JS } from "./diagnostics-ui.ts"; import { providerRests, quotaStatusLine } from "../host/provider-rest.ts"; import { providerRestRoute, restNotice } from "./provider-rest-routes.ts"; import { PROVIDER_REST_JS } from "./provider-rest-ui.ts"; import { fallbackRoute } from "./provider-fallback-routes.ts"; import { PROVIDER_FALLBACK_JS } from "./provider-fallback-ui.ts"; import { routineRunsRoute } from "./routine-runs-routes.ts"; import { ROUTINE_RUNS_JS } from "./routine-runs-ui.ts"; import { deliverableRoute } from "./deliverable-routes.ts"; import { DELIVERABLES_JS } from "./deliverables-ui.ts"; import { DIVISION_JS } from "./division-ui.ts"; import { taskGateRoute } from "./task-gate-routes.ts"; import { TASK_GATE_JS } from "./task-gate-ui.ts"; import { isForkChild } from "../host/pending-work.ts"; import { readToolPermissions, toolPermissionRoute } from "./tool-permission-routes.ts"; import { TOOL_PERMS_JS } from "./tool-permissions-ui.ts"; import { configVersionRoute } from "./config-version-routes.ts"; import { CONFIG_HISTORY_JS } from "./config-history-ui.ts"; import { switchesForTask } from "../agents/config-versions.ts"; import { CredentialWaits } from "../host/credential-waits.ts"; import { secretsNeededBy, taskCredentialEvent, templateCredentialEvent, templateSkillNeeds, type CredentialEvent } from "./credential-routes.ts"; import { CREDENTIALS_JS } from "./credentials-ui.ts"; import { ORGANISATIONS_JS } from "./organisations-ui.ts"; import { INSTALLATIONS_JS } from "./installations-ui.ts"; import { MACHINE_JS } from "./machine-use-ui.ts"; import { GuestDesk } from "../host/guests.ts"; import { answerGuest, guestMessageOf } from "../host/guest-turn.ts"; import { guestAnswerReview } from "../host/answer-review.ts"; import { guestRoute } from "./guest-routes.ts"; import { GUEST_JS } from "./guest-ui.ts"; import { boxRegisterRoute } from "./box-register-routes.ts"; import { nodeMembersRefusal, nodeOfBox, nodeRoute } from "./node-routes.ts"; import { NODES_JS } from "./nodes-ui.ts"; import { blockerProblem, dependencyView, notReady, parseBlockers } from "../host/task-deps.ts"; import { TASK_DEPS_JS } from "./task-deps-ui.ts";
import { DiskWatch, type Statfs } from "../host/disk-watch.ts";
import { BootstrapAdmins } from "../host/bootstrap.ts"; import { ADMINISTRATION_LEDGER, adminActor, administrationLedger, auditLedgerAt, auditStatus, recorded, type AdminAct } from "../host/admin-ledger.ts"; import { configChangeNames, quotaActs, scopeActs, unrecorded, unrecordedMint } from "./admin-act.ts"; import { boxRules } from "./personal-box-routes.ts"; import { boxRegistrationModeAt, openRoster, PERSONAL_ONLY_KEY, PersonalInstallationOnly, roleLabel } from "../host/installation.ts"; import { redeemInvite } from "../host/invite-redeem.ts"; import { installationRoute, mergeRoute, routeErrorReply } from "./installation-routes.ts"; import { adoptOperatorNotes, applyPendingMerge, doorOfIdentity, lastActiveByPrincipal, mergePaths } from "../host/self-merge.ts"; import { operatorKey } from "../host/person.ts"; import { INSTALLATION_JS } from "./installation-ui.ts";
import { Principals, principalsPath, roleAtLeast, soleAdmin, type Principal, type Role } from "../host/principals.ts";
import type { MandateWorld } from "../host/mandate.ts";
import { blockedAnnouncement, boardView } from "../channels/board-view.ts";
import {
  DESKTOP_NOT_PUBLIC,
  NO_SCHEDULES,
  NO_UPGRADE_WAITING,
  SCHEDULES_DISARMED,
  desktopLink,
  rosterText,
  scheduleLine,
  unknownAgent,
} from "../channels/strings.ts";
import { CardLedger } from "../channels/card-ledger.ts";
import { type DocReader, docReaderForChat, FeishuDocReader } from "../channels/feishu-docs.ts";
import { costOfTasks, spendByDay, summariseSpend, type Rates } from "../host/spend.ts";
import type { UsageRecord } from "../host/usage.ts";
import { TOOL_BUDGET_WARNING } from "../host/mcp.ts";
import { isMcpEntry } from "../host/scopes.ts";
import {
  handleMcpRequest,
  type McpServerTool,
} from "./mcp-server.ts";
import { McpTokenStore } from "./mcp-tokens.ts"; import { mountClientApi } from "./client-api/mount.ts"; import { type SendMessageDeps, sendMessage } from "./send-message.ts"; import { recordSent } from "./client-api/chat-access.ts"; import { readSnapshot } from "../host/task-deliverables.ts"; import { reachOf } from "./reach.ts"; import { clientTokenRoute } from "./client-token-routes.ts"; // docs/106 §4
import { Vault, type Grant } from "../host/vault.ts";
import { setRedactionSource, redactText } from "../host/secret-redaction.ts";
import { OAuthGate } from "../host/oauth.ts";
import { MemoryAdmin } from "../host/memory-admin.ts";
import { CONNECT_CODE_TTL_MS, ConnectCodeStore } from "../box/connect-codes.ts";
import { FollowUpBudget, type FollowUpItem } from "../host/follow-up-budget.ts"; import { quietWiring } from "./quiet-wiring.ts"; import { explainIdlePause } from "../host/routine-idle.ts";
import { SessionEpochs } from "./session-epochs.ts";
import { OpenDesktops } from "./open-desktops.ts"; import { type DecisionWorld, decisionsFor } from "./decisions.ts"; import { type ApprovalAnswerDeps, answerApproval } from "./approval-answer.ts";
import { type SecretAnswerDeps, type SecretRequest, answerSecret, dismissSecret } from "./secret-requests.ts"; import { personActions } from "./person-actions.ts"; import { deviceRoute } from "./device-routes.ts"; // a person's phones (INV-2214)
import { pairingRelay, phoneRelayFor, phoneRelayRoute } from "./phone-relay.ts"; import { appRedirects, mobileRelayAddress, pushGatewayUrl } from "../config.ts"; // a personal installation's phones (INV-2327)
import { claimedTwice, leavesNoAdmin, peopleRoute, rosterActs } from "./people-routes.ts"; import { InviteStore } from "./invite-store.ts";
import { Directories } from "../host/directory.ts"; import { Activations, activationRole } from "../host/activations.ts"; import { admission, activationRoute, joinRequestWords } from "./activation-routes.ts";
import { directoryHelpers } from "../channels/directory-sources.ts";
import { mayReadScopedEvent } from "./event-visibility.ts";
import { PersonalBoxes, type PersonalBoxDriver } from "../host/personal-boxes.ts";
import { auditExportRoute, organisationAuditStream, organisationAuditTimeline } from "./audit-export-routes.ts";
import { personalBoxRoute, planBoxDispositions } from "./personal-box-routes.ts"; import { AutoPersonalBoxes, personalBoxAt } from "../host/auto-personal-box.ts";
import { provisionedBoxDriver } from "../box/kubernetes-box.ts";
import { personalAllocationRefusal, personalBoxesOf, personalQuotaFor } from "../host/box-quota.ts";
import { mayEnterBox, membersLabel, refusalToEnter } from "../box/membership.ts";
import { policyFor } from "./policy-scope.ts";
import { isDecision, urgencyOf } from "../host/attention.ts"; import { docsReaderAt, involuteStateReader, ownerAttention, PACKAGE_DOCS_DIR, watchOrgEvidence } from "../host/org-knowledge-staleness.ts"; import { parseLevel } from "../host/autonomy-level.ts"; import { openTurnsOf, staleApprovals } from "../host/approval-wait.ts";
import { approvedCallNotice } from "../host/approval-notice.ts";
import {workRootSummary} from "../host/work-root-store.ts";
import { stageWorldOf, taskStage } from "../host/task-stage.ts"; import { signOffView } from "../host/review-settle.ts";
import { ChangeFeed, feedForks } from "./mcp-watch.ts";
import { InvoluteConsumer } from "../host/involute-inbox.ts";
import { mayAnswerFrom } from "../host/involute-askers.ts";
import { describeQueues } from "../host/actor-queue.ts";
import { parseSuccessor } from "../host/successor.ts";
import { describeReceipts } from "../host/receipts.ts";
import { resolveLocale } from "../i18n/locale.ts";
import { activityPhrase, activityPhrases } from "../host/activity-phrase.ts";
import { MESSAGES, tr } from "../i18n/messages.ts";
import { QuestionWatch } from "../host/question-expiry.ts";
import { compileSurface, parseActionText, SurfaceLedger, surfaceLedgerPath, type A2uiMessage } from "../host/show-ui.ts";
import { appendLine } from "../host/jsonl.ts";
import { seedStarterSkills } from "../host/starter-skills.ts";
import { chatFilesRoot, firstRunCue } from "../host/prompt.ts"; import { ChatRoute } from "../host/chat-route.ts"; import { chatBoxFor, chatFiles } from "./chat-files.ts"; import { PersonReach } from "../host/reach-person.ts";
import { attachedBox, tokenOf } from "../box/boxes.ts"; import { MemberOnboarding } from "./member-onboarding.ts";
import { catalogTemplate, describeTemplate, parseTemplate, resolveBundleRefs, rewriteFrontmatter, templatesEnabled, unresolvedPlaceholders } from "../host/template.ts";
import { SKILL_FILENAME, authoringHints, parseSkillFile, slugify } from "../host/skills.ts";
import { type BoxPlace, skillsDir, workDir } from "../host/box-paths.ts";
import { orgSkillRoute, startOrgSkills } from "./org-skill-routes.ts";
import { catchUpFloor } from "../channels/ingress.ts";
import { REPLAY_MAX_AGE_MS } from "../channels/feishu.ts";
import { ActivityLog } from "./activity.ts";
import { a2uiPath, vendorPath } from "./markdown.ts";
import { DISPLAY_TAIL, latestForDisplay, toDisplayEntries } from "./transcript.ts";
import { isReactionEmoji, readReactions, setReaction } from "./reactions.ts";
import { editDiffOf } from "./line-diff.ts";

export interface WebOptions {
  loginFetch?: typeof fetch;
  directoryFetch?: typeof fetch;
  personalBoxDriver?: PersonalBoxDriver;
  /** Where the home volume's fullness is read from (disk-watch.ts, INV-2338); a test or a screenshot fakes it. */ diskStatfs?: Statfs;
  port: number;
  /**
   * Shared secret for the UI. Anyone holding it can drive the agents, which is the whole
   * access model: there are no users, only whoever has the token.
   */
  token?: string;
  /** Where the box comes from. Defaults to the environment's choice. */
  boxProvisioner?: BoxProvisioner;
  host?: string;
  /**
   * Which endpoint to use. Optional because it is resolved from the config when
   * absent — it was required in the type and defaulted nowhere, so the two routes
   * that read it answered 500 for any caller that left it out.
   */
  provider?: ProviderProfile;
  useBox?: boolean; /** Started by the desktop app (`agentbox web --desktop`, passed by the Electron shell): a first start on an empty roster creates the Owner (INV-1685). */ desktop?: boolean;
  onReady?: (url: string) => void;
  onLog?: (line: string) => void;
}

/** Anything pushed to the browser. Turn and bus events plus a few of our own. */
type OutboundEvent =
  | TurnEvent
  | BusEvent
  | { type: "prompt"; agentId: string; messageId?: string; text: string; userId?: string; conversation?: string }
  | { type: "error"; message: string; agentId?: string; boxId?: string; taskId?: string }
  /** An agent asked the person something; the page shows a card with the answers as buttons. */
  | { type: "question"; agentId: string; agentName: string; question: string; options?: string[]; fallback?: string; conversation?: string }
  | { type: "question_expired"; agentId: string; agentName: string; question: string; verdict: "default" | "skipped" }
  /** An agent drew or updated a card (docs/79); `messages` are the A2UI messages the page's processor takes. */
  | { type: "surface"; agentId: string; agentName: string; surfaceId: string; title?: string; messages: A2uiMessage[]; conversation?: string }
  | { type: "task_execution"; taskId: string; revision: string }
  | { type: "task_changed"; taskId: string; revision: string }
  | { type: "task_aging"; taskId: string; title: string; kind: "nudge" | "archived" | "closed"; text: string }
  /** A reaction set or cleared on one message of one thread (INV-111), so every open page shows it. */
  | { type: "reaction"; agentId: string; conversation: string; index: number; emoji: string | null; by: string }
  /** One line of docker output while the box is brought up from the page. */
  | { type: "box_setup"; line: string; done?: boolean; ok?: boolean }
  | { type: "box_status"; boxId: string }
  /** An approval was just created; the desktop shell turns this into a notification. */
  | { type: "approval_pending"; id: string; agentId: string; agentName: string; description: string }
  /** An approval was answered, here or in a chat; the card in the thread settles. */
  | { type: "approval_settled"; id: string; agentId: string; how: "allowed" | "refused"; scope?: string }
  /** An agent asked the person for a secret by name; the page shows a card. */
  | { type: "secret_requested"; agentId: string; agentName: string; id: string; description: string }
  | CredentialEvent // a start that waits on a credential, and its release (INV-1666)
  /** An agent handed its desktop to the person; the page shows the instruction and a hand-back. */
  | { type: "handover_pending"; agentId: string; agentName: string; instruction: string; reason: string }
  /** An imported bot's setup turn ended; `summary` says what landed (docs/29 §5.4). */
  | { type: "template_import"; agentId: string; agentName: string; summary: string; complete: boolean } | { type: "activation_progress" } // INV-2220: re-read the boxes' progress
  /** A bot staged a version of its template; the chat shows a card with what it carries. */
  | { type: "template_staged"; agentId: string; agentName: string; id: string; version: number; name: string; description: string; counts: string };

export async function startWebServer(options: WebOptions): Promise<() => void> {
  const log = options.onLog ?? (() => {});
  try { applyPendingMerge(mergePaths(), log); } catch (error) { log(`upgrade: the confirmed merge of this installation's people did not run (${error instanceof Error ? error.message : String(error)}); it stays pending and is tried again at the next start (INV-1698)`); } // a confirmed "these are all me", before any store is opened
  const registry = new AgentRegistry();
  /**
   * The control plane, when this box was given one (docs/29 §6 B): its address as the box
   * reaches it, and the box's own token. Absent on a laptop, where templates are files.
   */
  const controlPlane = (): { call: (path: string, method: "GET" | "POST", body?: unknown) => Promise<{ ok: boolean; status: number; error: string; body: Record<string, unknown> }> } | undefined => {
    const base = process.env.AGENTBOX_CONTROL_URL;
    const token = process.env.BOXD_TOKEN ?? readBoxToken();
    if (base === undefined || base === "" || token === undefined || token === "") return undefined;
    return {
      call: async (path, method, body) => {
        const response = await fetch(`${base.replace(/\/+$/, "")}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        let parsed: Record<string, unknown> = {};
        try {
          parsed = (await response.json()) as Record<string, unknown>;
        } catch {
        }
        return { ok: response.ok, status: response.status, error: String(parsed.error ?? `control plane answered ${response.status}`), body: parsed };
      },
    };
  };
  const channelRecordsPath = join(agentboxHome(), CHANNEL_RECORDS_FILENAME);
  const preferences = new PreferenceStore(join(agentboxHome(), "preferences.json"));
  const channelRecords = ensureChannelRecords(channelRecordsPath, registry.box.id);
  const channelIncarnations = new Map(channelRecords.map(record => [record.id, record.incarnation]));
  /** Web token subjects and unknown prefixes are incarnation 1 forever. */
  const incarnationOf = (identity: string): number =>
    channelIncarnations.get(identity.split(":")[0] ?? "") ?? 1;
  /**
   * The address something outside this machine should call.
   *
   * `AGENTBOX_PUBLIC_URL` when an operator has said what it is; otherwise the address this
   * server is actually bound to, which is right on a LAN and useless from a phone on mobile
   * data. The page says which of the two it is showing rather than pretending.
   */
  /**
   * The box's class with the audit disclosure folded into its notice, when this installation runs
   * the behaviour auditor (AGENTBOX_AUDIT=1). One surface, the label already on screen — no popup.
   */
  const auditedClass = <T extends { notice: string }>(box: T): T => {
    if (process.env.AGENTBOX_AUDIT !== "1") return box;
    const sep = box.notice.trim() === "" ? "" : " ";
    return { ...box, audited: true, notice: `${box.notice}${sep}${auditNotice()}` };
  };

  const publicBase = (): string =>
    (process.env.AGENTBOX_PUBLIC_URL ?? `http://${options.host === "0.0.0.0" ? "127.0.0.1" : options.host}:${options.port}`).replace(/\/$/, "");

  /** One rule for every door's credential names: the id, uppercased. */
  const channelEnvBase = (id: string): string => id.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  /** Whether a door's credentials exist — in the environment or saved in the config. */
  const channelCredentialsSet = (record: { id: string; type: string }): boolean => {
    const saved = loadConfig().env ?? {};
    const has = (key: string) => Boolean((process.env[key] ?? saved[key])?.trim());
    const base = channelEnvBase(record.id);
    if (record.type === "telegram") return has("TELEGRAM_BOT_TOKEN");
    if (record.type === "tailmsg") return true;
    if (record.type === "dingtalk") return has(`${base}_CLIENT_ID`) && has(`${base}_CLIENT_SECRET`);
    return has(`${base}_APP_ID`) && has(`${base}_APP_SECRET`);
  };
  const directories = new Directories();
  const directory = directoryHelpers({ channelRecords, directories, channelEnvBase, env: key => process.env[key] ?? (loadConfig().env ?? {})[key], feishuDomain: () => process.env.FEISHU_DOMAIN ?? "feishu" });
  const { credentials: directoryCredentials, sources: directorySources, departments: directoryDepartments } = directory;
  /** Read once on first request; it never changes while the server is up. */
  let vendorScript: Buffer | undefined;
  let a2uiScript: Buffer | undefined;
  /** The woff2 faces, read once each. Seven files, ~400 KB total. */
  const fontCache = new Map<string, Buffer>();
  /** Asked once: the answer cannot change while this process runs. */
  const build = buildInfo();
  const backend = boxBackendFromEnvironment(), kubernetes = backend.backend === "kubernetes";
  const events = new SseReplay<OutboundEvent>();

  /**
   * Recent activity, so the feed is not blank on arrival.
   *
   * The feed used to exist only in the page: it showed what happened since the tab
   * loaded and lost all of it on reload, which is exactly when someone comes back to
   * see what the agents did. Kept bounded and in memory — this is a view of a run, not
   * a record of it; the transcripts on disk are the record.
   *
   * Text deltas are left out (there are thousands, and the transcript has them) and so
   * are screenshots, which would make this hold megabytes of base64. Events that draw
   * no line are skipped: this exists to fill the feed, not to mirror the stream.
   *
   * On disk, because in one process's memory it survived a browser reload but not a
   * restart — see src/web/activity.ts. How much to keep is a preference someone sets
   * once, so it lives in the config file rather than in an environment variable.
   */
  const { activityLimit, ...speaking } = loadConfig(line => log(line));
  const activity = new ActivityLog({
    path: join(agentboxHome(), "activity.jsonl"),
    limit: activityLimit,
    onWarn: line => log(line),
  });

  const FEED_EVENTS = new Set([
    "prompt",
    "turn_started",
    "turn_failed",
    "turn_interrupted",
    "tool_start",
    "message_sent",
    "error", "told", // one thing a member told the person mid-turn (INV-1853)
  ]);

  const remember = (event: OutboundEvent) => {
    if (!FEED_EVENTS.has(event.type)) return;
    activity.add(event as unknown as Record<string, unknown> & { type: string });
  };

  let tellClients: (event: OutboundEvent) => void = () => {}; // /api/v1: a conversation's live stream and its change records (client-api/chat-access.ts)
  const broadcast = (event: OutboundEvent) => {
    remember(event);
    events.publish(event);
    tellClients(event);
  };

  const provisioner = (() => {
    try {
      if (kubernetes) return options.boxProvisioner?.kind === "attached" ? options.boxProvisioner : resolveBoxProvisioner(() => ({
        kind: "kubernetes", label: "Kubernetes", boxName: registry.box.name, endpoint: async () => undefined,
        connect: async () => { throw new Error(tr("err.shared-box-kubernetes", "en")); },
      }));
      return options.boxProvisioner ?? resolveBoxProvisioner();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log(`box: not configured — ${reason}`);
      return {
        kind: "attached",
        label: "unconfigured",
        boxName: "unconfigured",
        endpoint: () => Promise.resolve(undefined),
        connect: () => Promise.reject(new Error(reason)),
      } satisfies BoxProvisioner;
    }
  })();
  // The installation's own box, when it cannot run here: shown nowhere, and none of its agents answers (INV-2310, installation-box-here.ts).
  const hiddenBox = () => installationBoxRuns(kubernetes, provisioner.kind) ? undefined : registry.box.id;
  const withBoxBackend = (box: ReturnType<Orchestrator["boxStatus"]>[number]) =>
    kubernetes && box.id === registry.box.id ? { ...box, kind: provisioner.kind } : box;

  /**
   * Answers owed to a chat, so one that was earned while the process died still arrives.
   * See deliveries.ts: the reply itself is never stored, only where it belongs.
   */
  const deliveries = new Deliveries(deliveriesPath(agentboxHome()), {
    incarnationOf,
    warn: line => log(`deliveries: ${line}`),
  });

  /**
   * The channels, once they exist — held with a written type on purpose.
   *
   * The orchestrator needs to reach them (to put an agent's question to a person) and
   * they need to reach the orchestrator (to run a turn), which is a cycle TypeScript
   * cannot infer its way around: it gives up and hands back `any` in places unrelated
   * to either. Naming the type breaks the cycle without pretending it is not there.
   */
  let chats: ChannelManager | undefined;

  // Optional in the type and not in the code: two routes read it unconditionally, so a caller that omitted it got a 500 from the page's own state endpoint. Resolved once
  // here rather than defended at each use, which is how one of them ends up missing it.
  const provider = options.provider ?? resolveProvider(loadConfig().provider);

  // The moment an agent starts waiting on a person is worth pushing, not only polling: the desktop shell turns this into a system notification, which is the
  // only way to learn about it while the window is closed.
  const announceApproval = (approval: {
    id: string;
    agentId: string;
    agentName: string;
    description: string;
    action?: string; runLater?: RunLaterFinding; why?: string; taskLevel?: number; // the agent's case and the task's level, the card's background (INV-1651)
  }) => {
    broadcast({
      type: "approval_pending",
      id: approval.id,
      agentId: approval.agentId,
      agentName: approval.agentName,
      description: approval.description, ...(approval.runLater !== undefined ? { runLater: approval.runLater } : {}),
      ...(approval.action !== undefined ? { action: approval.action } : {}), ...(approval.why !== undefined ? { why: approval.why } : {}), ...(approval.taskLevel !== undefined ? { taskLevel: approval.taskLevel } : {}),
    });
  };

  // Host processes (RunOnHost, stdio MCP servers) run under the OS sandbox with the egress relay as their only network (INV-1344).
  const relayEnv = egressRelayFromEnv();
  const hostProcess = {
    sandbox: new HostSandbox(),
    egress: relayEnv === undefined ? Promise.resolve(undefined) : startHostEgress({ ...relayEnv, log }).catch((error: unknown) => { log(`host egress: not started (${error instanceof Error ? error.message : String(error)}); host processes have no network`); return undefined; }),
  };
  // The door out of the box, from config: off unless an operator turned it on; read once, like the provider.
  const hostRunner = new HostRunner(hostRunnerConfig(loadConfig().hostExec ?? {}), hostProcess);
  if (hostRunner.enabled) log("host execution is on; every host command still asks for approval");


  // The credential vault. Read fresh on each edit through the routes; the orchestrator holds this one instance, so a granted secret is usable on the next host command.
  const vault = new Vault();
  // Every record write and model request hides what this vault holds (INV-1186).
  setRedactionSource(() => vault.redactionEntries());
  // The OAuth gate over it (INV-422): tokens minted and refreshed here, never shown.
  const oauth = new OAuthGate(vault);
  // Memory as a person sees and corrects it (INV-426): reads the registry's files, writes retractions and edits with a version check, audits to memory-audit.jsonl.
  const memoryAdmin = new MemoryAdmin(registry, join(agentboxHome(), "memory-audit.jsonl"));
  // Connection codes and runner credentials (INV-434): how a machine elsewhere becomes a box here. Codes and credentials are stored hashed and never logged.
  const connectCodes = new ConnectCodeStore(join(agentboxHome(), "connect.json"), registry.box.id);
  // Questions that expire (INV-526): every AskUser is watched; unanswered past its window, the agent is woken to proceed on its default or to decide, and the chat is told.
  const questions = new QuestionWatch(join(agentboxHome(), "questions.jsonl"));
  const surfaces = new SurfaceLedger(surfaceLedgerPath(), message => log(message));
  // What the host has already said to each room today, so four rails do not each start their own conversation (INV-535). Kept across a restart: a budget that resets when
  // the process does is not a budget.
  const followUps = new FollowUpBudget(join(agentboxHome(), "follow-ups.jsonl"));
  const pushBudget = new PushBudget(join(agentboxHome(), "push-budget.jsonl")); // what an agent may push unprompted per day (INV-1576)
  // One thing a member says mid-turn (Tell, INV-1853), and the queue where what nobody asked for waits for its conversation to be quiet (INV-1928).
  const unprompted = quietWiring({ path: join(agentboxHome(), "quiet-queue.jsonl"), config: speaking, budget: pushBudget, redact: text => outboundRedactor(vault.heldValues())(text), toPage: told => broadcast(told), log,
    chatOf: conversation => conversations.chatKeyFor(conversation), registry, orchestrator: () => orchestrator, chats: () => chats }), teller = unprompted.teller;

  /**
   * One JSON-RPC call to Involute's MCP endpoint, as one agent (INV-553).
   *
   * Its own tiny client rather than the `McpManager`: that one exists to offer a server's
   * tools *to* an agent, with a session, a tool list and a lifecycle. This is the other
   * direction — the host speaking for one agent, with that agent's credential, to three
   * known tools — and giving it the manager's machinery would mean every agent's
   * credential passing through a surface built to hand tools to models.
   */
  const involuteCall = async (url: string, token: string, tool: string, args: Record<string, unknown>): Promise<unknown> => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "tools/call", params: { name: tool, arguments: args } }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} from involute ${tool}`);
    const text = await response.text();
    const line = text.includes("data:")
      ? (text.split(/\n\n/).flatMap(event => event.split("\n")).find(l => l.startsWith("data:"))?.slice(5).trim() ?? "{}")
      : text;
    const payload = JSON.parse(line) as { error?: { message?: string }; result?: { content?: { text?: string }[]; isError?: boolean } };
    if (payload.error !== undefined) throw new Error(payload.error.message ?? `involute ${tool} refused`);
    const body = payload.result?.content?.[0]?.text ?? "";
    if (payload.result?.isError === true) throw new Error(body || `involute ${tool} refused`);
    try {
      return JSON.parse(body) as unknown;
    } catch {
      return body;
    }
  };

  // Per-chat listeners let several channel task cards observe independent turns.
  const channelTurnListeners = new Set<(event: TurnEvent) => void>();
  const idempotency = new IdempotencyStore();
  /** Secrets agents asked the person for, by id; names and descriptions only. */
  const pendingSecrets = new Map<string, SecretRequest>();
  /** Desktops handed to the person, by agent. */
  const pendingHandovers = new Map<string, { agentId: string; agentName: string; instruction: string; reason: string; work?: import("../agents/work-attention.ts").WorkStamp; conversation?: string; at: string; desktopPath?: string }>();

  let probeKeeper: ProbeKeeper | undefined; // set once the pauses exist; a probe before that is only broadcast (INV-1553)
  const orchestrator = new Orchestrator({
    mandateWorld: () => mandateWorld(),
    pendingQuestions: (agentId, conversation) => questions.list().filter(item => item.agentId === agentId && item.conversation === conversation && item.expiresAt > Date.now()).length,
    registry,
    provider,
    useBox: options.useBox, starterTeam: startsWithStarterTeam(backend),
    boxProvisioner: provisioner,
    hostRunner,
    hostProcess,
    vault,
    oauth,
    // An agent that cannot proceed without knowing something asks the person who gave
    // it the work — the same routing an approval uses, because the person who asked
    // for it is the one who can say what they meant. It reaches their chat and the
    // page; the reply is an ordinary message, so nothing here has to hold a turn open.
    askSecret: input => {
      pendingSecrets.set(input.id, { ...input, at: new Date().toISOString() });
      broadcast({ type: "secret_requested", agentId: input.agentId, agentName: input.agentName, id: input.id, description: input.description });
      return "in the app";
    },
    handOver: input => {
      const index = registry.tryGet(input.agentId)?.profile.displayIndex;
      // The desktop is on the agent's box, own or attached — the plain /desktop/<index> form
      // named the own box's display of that number, which is somebody else's screen.
      const boxEntry = index === undefined ? undefined : registry.boxOf(input.agentId);
      const prefix = boxEntry === undefined || boxEntry.id === registry.box.id ? `desktop/${index}` : `desktop/b/${boxEntry.id}/${index}`;
      pendingHandovers.set(input.agentId, {
        ...input,
        at: new Date().toISOString(),
        ...(index !== undefined
          ? { desktopPath: `/${prefix}/vnc.html?autoconnect=1&resize=scale&path=${prefix}/websockify` }
          : {}),
      });
      broadcast({ type: "handover_pending", agentId: input.agentId, agentName: input.agentName, instruction: input.instruction, reason: input.reason });
      return "in the app";
    },
    // Validated cards retain their original work and full redraw messages.
    showUI: async input => {
      const conversation = input.conversation ?? "main";
      const existing = surfaces.get(input.agentId, conversation, input.surface);
      const compiled = compileSurface(input, existing);
      if (!compiled.ok) return { error: compiled.reason };
      const title = input.title ?? existing?.title;
      if (input.close === true) {
        surfaces.close(input.agentId, conversation, input.surface);
      } else {
        surfaces.record({
          agentId: input.agentId,
          agentName: input.agentName,
          conversation,
          surfaceId: input.surface, ...(input.work ? { work: input.work } : existing?.work ? { work: existing.work } : {}),
          ...(title !== undefined ? { title } : {}),
          messages: compiled.full,
          at: new Date().toISOString(),
        });
      }
      broadcast({
        type: "surface",
        agentId: input.agentId,
        agentName: input.agentName,
        surfaceId: input.surface,
        ...(title !== undefined ? { title } : {}),
        messages: compiled.send,
        conversation,
      });
      // To the chat that drove the agent too, as a card or as words (docs/79 §3).
      const where = chats?.showSurface({
        conversation,
        ...(input.principalId !== undefined ? { principalId: input.principalId } : {}),
        agentId: input.agentId,
        agentName: input.agentName,
        surfaceId: input.surface,
        ...(title !== undefined ? { title } : {}),
        messages: taskProgressSurface(compiled.full, id => {
          const task = orchestrator.tasks?.get(id);
          return task?.assigneeId === input.agentId && (task.conversation ?? "main") === conversation ? summarizeTaskProgress(task, 128, progressAccessForPrincipal(input.principalId ?? task.requester)) : undefined;
        }),
        ...(input.close === true ? { close: true } : {}),
      });
      return { where: where ?? "in the app" };
    },
    askUser: async input => {
      // A question is a card in the chat with the answers as buttons (docs/41 §4), not an
      // error line: the person was typing "3" and "chat优先" against a numbered list in prose,
      // and the options the tool carried never reached the page (2026-09-08).
      broadcast({
        type: "question",
        agentId: input.agentId,
        agentName: input.agentName,
        question: input.question,
        ...(input.options !== undefined ? { options: input.options } : {}),
        ...(input.fallback !== undefined ? { fallback: input.fallback } : {}), ...(input.recommended !== undefined ? { recommended: input.recommended } : {}),
        ...(input.conversation !== undefined ? { conversation: input.conversation } : {}),
      });
      // Watched first, so the card can say what the watch will do and when (INV-533);
      // then put to the person, under the identity it was put to — only their reply
      // answers it. A question from the page names nobody, and any voice in that
      // conversation is the one that was asked.
      // It waits on the person whose turn asked, not on all who share the sandbox (INV-2329); a turn nobody signed in to is the installation's one Admin's, as GET /api/me (INV-2343).
      const forPerson = input.principalId ?? soleAdmin(principals.list());
      const watched = questions.ask({ work: input.work,
        agentId: input.agentId,
        agentName: input.agentName,
        conversation: input.conversation ?? "main",
        question: input.question,
        ...(input.fallback !== undefined ? { fallback: input.fallback } : {}), ...(input.recommended !== undefined ? { recommended: input.recommended } : {}),
        ...(input.expiresInMinutes !== undefined ? { ttlMs: input.expiresInMinutes * 60_000 } : {}),
        ...(forPerson !== undefined ? { forPerson } : {}),
      }).question;
      const where = chats?.askQuestion({ ...input, questionId: watched.id, expiresAt: watched.expiresAt });
      if (where !== undefined) questions.setAsker(watched.id, where);
      // The page is always a place an answer can come from, so a question is never undeliverable while somebody could be looking at it.
      return where ?? "in the app";
    },
    tell: teller,
    // Names for rules written about a person (INV-156): the roster is the one place that knows a principal's name, and an operator should not have to paste a uuid.
    principalName: principalId => principals.list().find(person => person.id === principalId)?.name,
    principalIdentities: principalId => principals.list().find(person => person.id === principalId)?.identities,
    // A scheduled skill that named a chat reports into it. Without this a morning brief ran every morning into the main conversation, which no chat reads — the automation worked and nobody ever saw it.
    deliverToChat: async (chatKey, text, fromAgentId, exempt) => {
      // A routine reports into its own box's rooms (INV-541). A chat nobody has driven is
      // nobody's — a skill file may name a room the bot has never been messaged in, and
      // that is an ordinary setup, so it is allowed. A chat that *another box's* agents
      // have been talked to in is that box's room, and a routine over here delivering
      // into it is the cross-box leak Octop refuses on session ownership and we had no
      // check for at all.
      const owner = fromAgentId === undefined ? undefined : registry.tryGet(fromAgentId);
      if (owner !== undefined) {
        const myBox = registry.boxOf(owner.id).id;
        const conversation = conversationIdFor(chatKey);
        const elsewhere = registry
          .listBoxes()
          .filter(box => box.id !== myBox)
          .some(box => registry.agentsIn(box.id).some(agent => registry.readTranscript(agent.id, conversation).length > 0));
        const here = registry.agentsIn(myBox).some(agent => registry.readTranscript(agent.id, conversation).length > 0);
        if (elsewhere && !here) {
          const why = `refused: ${owner.profile.name} (box ${registry.boxOf(owner.id).name}) tried to report into ${chatKey}, which is another box's room`;
          log(why);
          return { delivered: false, why };
        }
      }
      log(`scheduled report → ${chatKey}`);
      // The receipt, not the swallowing door (INV-802): a vendor failure here must read as
      // undelivered, or the next identical result is silenced against a send nobody got.
      if (chats === undefined) return { delivered: false, why: "no channels are configured" };
      // Past the agent's daily allowance the push waits for the chat's digest; what needs a person is never held (INV-1576).
      if (pushBudget.admit({ ...(fromAgentId !== undefined ? { agentId: fromAgentId } : {}), chatKey, text, exempt: exempt === true }) === "hold") {
        log(`push from ${fromAgentId} held for ${chatKey}'s digest: past its ${pushBudget.perDayOf(fromAgentId!)}-a-day allowance`);
        return { delivered: true, why: "held for today's digest: past the agent's daily allowance" };
      }
      return chats.tryPushToChat(chatKey, text, { kind: "notice", about: `report from ${fromAgentId ?? "a routine"}`, urgent: exempt === true, ...(fromAgentId !== undefined ? { from: fromAgentId } : {}) });
    },
    onTurnEvent: event => {
      // An edit_file call goes to the page with its diff attached, computed here once, so
      // the live row and the replayed row read the same way (INV-112). The host's event
      // stays what it is; the diff is the page's view of it.
      const diff = event.type === "tool_start" ? editDiffOf(event.tool, event.input) : undefined;
      // And the plain-language line, in both languages, so the feed can say "running a
      // command (python)" in the reader's language rather than `bash` (INV-783).
      const phrase = event.type === "tool_start" ? activityPhrases(event.tool, event.input) : undefined;
      broadcast(
        phrase === undefined
          ? event
          : ({ ...event, phrase, ...(diff === undefined ? {} : { diff }) } as unknown as OutboundEvent)
      );
      for (const listener of channelTurnListeners) listener(event); orchestrator.agentFacts.noteTurnEvent(event); // the first prose of a turn is the agent speaking (INV-1625)
    },
    onBusEvent: event => { broadcast(event); orchestrator.agentFacts.noteTurnEvent(event); if (event.type === "boundary_probe") void probeKeeper?.report(event.agentId, { kind: event.kind as ProbeKind, detail: event.detail }).catch(error => log(`boundary probe: ${error instanceof Error ? error.message : String(error)}`)); }, // INV-1553
  });

  // ── chat channels ────────────────────────────────────────────────────────────
  //
  // Each is enabled by its credentials being present — including via the config
  // file's env map — and every message runs an ordinary turn through the ordinary
  // gates. The allow list is read fresh per message, so adding someone needs no
  // restart.
  // The people, and the one-time migration from the old flat allow list: every
  // identity that used to be a bare channel grant becomes a driver principal, so a
  // person's existing access survives the upgrade rather than being silently revoked.
  // The screens already open, asked again whenever the roster or a sign-in generation changes (INV-2071).
  const openDesktops = new OpenDesktops();
  const principals = new Principals(undefined, { incarnationOf, warn: line => log(`principals: ${line}`), changed: () => openDesktops.recheck() });
  const retiredSignIn = (person: Principal, identity: string): boolean => {
    const expiresAt = principals.browserSignInExpiresAt(person.id, identity);
    if (expiresAt !== undefined) return expiresAt <= Date.now();
    if (isInviteBrowserIdentity(identity)) return false;
    const door = doorOfIdentity(identity);
    return !channelRecords.some(record => record.id === door) || !principals.hasCurrentIdentity(person.id, identity);
  };
  const usableSignIns = (person: Principal) => {
    const doors = webSignInDoors(channelRecords, channelCredentialsSet, configuredPublicUrl());
    const now = Date.now();
    return person.identities.filter(identity => {
      if (!principals.hasCurrentIdentity(person.id, identity)) return false;
      const expiresAt = principals.browserSignInExpiresAt(person.id, identity);
      if (expiresAt !== undefined) return expiresAt > now;
      const separator = identity.indexOf(":");
      return !isInviteBrowserIdentity(identity) && separator > 0 && identity.slice(separator + 1).trim() !== ""
        && doors.some(door => door.id === identity.slice(0, separator));
    });
  };
  /** What a task's mandate is checked against now (INV-1457): the principal's role today and the rule set as loaded. */
  const mandateWorld = (): MandateWorld => ({
    mayDrive: id => roleAtLeast(principals.list().find(person => person.id === id)?.role ?? principals.roleOf(id), "driver"),
    ...(orchestrator.policy.rulesHash() !== undefined ? { rulesHash: orchestrator.policy.rulesHash()! } : {}),
  });
  const bootstrap = new BootstrapAdmins(principalsPath(), join(agentboxHome(), "bootstrap-code"));
  const bootstrapPending = () => { try { return bootstrap.pending(); } catch { return false; } };
  const directoryQuotaContext = (id: string) => directories.membership(
    principals.list().find(person => person.id === id)?.identities ?? [id], directorySources(), Date.now(), identity => principals.hasCurrentIdentity(id, identity));

  let personalBoxesStopping = false;
  const personalQuota = (owner: string) => personalQuotaFor(owner, loadConfig(), directoryQuotaContext(owner));
  const mayProvision = (owner: string) => {
    principals.reload();
    const person = principals.byId(owner);
    return !personalBoxesStopping && person?.id === owner && person.identities.length > 0 && roleAtLeast(person.role, "driver") && directoryQuotaContext(owner).eligible;
  };
  const residentRules = boxRules(registry, () => orchestrator.bus.activeAgentIds()), adminRecord = administrationLedger(agentboxHome(), undefined, log); // INV-2298, INV-2337
  const diskWatch = new DiskWatch(agentboxHome(), { statfs: options.diskStatfs, log }).start(); // INV-2338: an Admin is told before the volume fills
  const auditStream = organisationAuditStream(agentboxHome(), registry, () => vault.heldValues()); // the organisation's audit package (INV-2314)
  const auditTimeline = organisationAuditTimeline(agentboxHome(), registry, principals, () => vault.heldValues()); // Settings → Audit's timeline (INV-2315)
  const personalBoxes = new PersonalBoxes({
    home: join(agentboxHome(), "personal-boxes"), entries: () => registry.listBoxes(),
    quota: personalQuota, authorize: mayProvision, checkResidents: residentRules.check,
    removeResidents: id => { for (const agent of registry.agentsIn(id)) registry.remove(agent.id, { archive: false }); },
    attach: entry => { if (registry.boxById(entry.id)) registry.updateBox(entry.id, { endpoint: entry.endpoint, members: entry.members }); else registry.attachBox(entry); openDesktops.recheck(); },
    detach: id => { orchestrator.detachBox(id); openDesktops.recheck(); }, residents: id => registry.agentsIn(id).length,
    driver: options.personalBoxDriver ?? provisionedBoxDriver(options.desktop === true, { log }),
  }); void personalBoxes.recover(line => log(line)); // a server's pods come back after it restarts (INV-1692)
  const unavailableHere = () => { const boxes = personalBoxes.unavailable(), own = hiddenBox(); if (own !== undefined) boxes.add(own); return boxes; };
  /** The language a person is written to before they have opened anything: their door's. */
  const localeOfPerson = (id: string) => resolveLocale({ channelType: channelRecords.find(record => record.id === (principals.byId(id)?.identities[0] ?? "").split(":")[0])?.type });
  // A box made for a member came up: reconnected, their agent made, and told if an activation asked for it (INV-2220, member-onboarding.ts).
  const members = new MemberOnboarding({ registry, principals, boxes: personalBoxes, log, locale: localeOfPerson, memberTemplate: () => loadConfig().memberTemplate,
    changed: () => broadcast({ type: "activation_progress" }), reconnectBox: entry => orchestrator.reconnectBox(entry),
    importTemplate: (template, boxId, owner) => orchestrator.importTemplate(template, { caller: { userId: owner }, boxId, connected: ["browser", ...channelRecords.map(record => record.type)], log }).agent });
  const reconnectPersonalBox = (id: string) => members.reconnected(id); // the retry route's box up: its person told if their activation made it and nobody has (INV-2304)
  const autoBoxes = new AutoPersonalBoxes({ home: join(agentboxHome(), "personal-boxes"), boxes: personalBoxes, quota: personalQuota, eligible: mayProvision, log,
    ready: (id, atActivation) => members.boxReady(id, atActivation), changed: () => broadcast({ type: "activation_progress" }),
    // At activation or at the first page load (INV-2220, INV-2203); by default where the boxes are the cluster's (or a given driver's), not this machine's Docker.
    when: () => principals.installation().mode === "organisation" ? personalBoxAt(loadConfig(), kubernetes || options.personalBoxDriver !== undefined) : "never" });

  {
    const legacy = loadConfig().channelAllow ?? [];
    const unclaimed = legacy.filter(identity => !principals.isKnown(identity));
    if (unclaimed.length > 0 && principals.installation().mode === "single-machine") log(`channel allow list: ${unclaimed.length} id(s) kept in config, not imported — ${tr(PERSONAL_ONLY_KEY, "en")}`); // INV-1689
    else if (unclaimed.length > 0) {
      principals.save([
        ...principals.list(),
        ...unclaimed.map(identity => ({
          id: identity,
          name: identity,
          role: "driver" as const,
          identities: [identity],
        })),
      ]);
      saveConfig({ channelAllow: null });
      log(`migrated ${unclaimed.length} channel grant(s) to driver principals`);
    }
    // After the migration, so legacy grants count as people: the Owner only on an empty roster, then the server's bootstrap code (INV-1685).
    openRoster({ desktop: options.desktop === true, path: principalsPath(), codePath: bootstrap.codePath, bootstrap, reload: () => principals.reload(), log });
    try { adoptOperatorNotes(mergePaths(), log); } catch (error) { log(`upgrade: the signed-out operator's notes were not moved to the Owner (${error instanceof Error ? error.message : String(error)}); tried again at the next start (INV-1705)`); } orchestrator.people.useOperator(operatorKey(principals.installation())); // on a personal installation the signed-out operator is the Owner
  }

  // Letting somebody in is one click, not an id copied around. A stranger's message
  // records a knock; the settings dialog approves it with one button, or the owner
  // hands out an invite code the person redeems in the chat itself. Knocks are in
  // memory on purpose: one lost to a restart costs the person one more message. Codes
  // are kept as hashes, because a week-long code must outlive a restart (INV-2082, invite-store.ts).
  // Side-door tokens, one per person per client, kept across restarts as hashes (INV-1520, mcp-tokens.ts).
  const recordToken = tokenLedger(join(agentboxHome(), TOKENS_LEDGER), log); // every credential minted, revoked or rotated (R8)
  const recordMint = (record: TokenRecord) => appendTokenRecord(join(agentboxHome(), TOKENS_LEDGER), record); // a mint's line, first; throws (INV-2313)
  const mcpTokens = new McpTokenStore(join(agentboxHome(), "mcp-tokens.json"), line => log(line), recordToken, recordMint);

  const knocks = new Map<
    string,
    { identity: string; senderLabel: string; channel: string; at: string; incarnation: number }
  >();
  /**
   * Sign-ins in flight through a Feishu door (docs: 网页应用免登). Keyed by the state
   * nonce; in memory like the knocks, and for the same reason — a dance that
   * does not survive a restart costs the person one more click.
   */
  const invites = new InviteStore(join(agentboxHome(), "invites.json"), line => log(line));
  // Wrong codes, bounded per source and overall, so a code that lives a week cannot be guessed (INV-2078).
  const codeAttempts = new CodeAttempts();
  const newInviteCode = (): string => {
    // Unambiguous alphabet — no 0/O, 1/I/L — because this travels by voice and by
    // hand. Six characters of 31 ≈ 10^9, plenty for 15 minutes and one use.
    const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
    return Array.from(randomBytes(6), byte => alphabet[byte % alphabet.length]!).join("");
  };

  /** An id as the chat says it: an agent's name, a person's name, or the id itself. */
  const displayName = (id: string): string =>
    registry.tryGet(id)?.profile.name ??
    principals.list().find(person => person.id === id)?.name ??
    id;

  // Only when an operator said where this installation is reachable from a phone.
  // Guessing (the bind address, a container's hostname) would put a link in a chat
  // that opens nothing, which is worse than no link.
  const taskUrl = (taskId: string): string | undefined => {
    const base = process.env.AGENTBOX_PUBLIC_URL;
    return base === undefined || base === ""
      ? undefined
      : `${base.replace(/\/+$/, "")}/?task=${encodeURIComponent(taskId)}`;
  };

  // Every thread in the chat, not just one. A room's work is spread across a
  const tasksOfChat = (chatKey: string) => {
    const conversation = conversationIdFor(chatKey);
    return (orchestrator.tasks?.list() ?? []).filter(
      task =>
        task.conversation === conversation ||
        (task.conversation ?? "").startsWith(`${conversation}-`)
    );
  };

  // The chat's day from the objects that record it (board, usage, policy gate); not a model call, which could hallucinate numbers.
  const digestFor = (chatKey: string): string => {
    const all = tasksOfChat(chatKey);
    const since = Date.now() - 24 * 3_600_000;
    const nameOf = displayName;
    const closed = all.filter(
      task => !isLive(task.status) && Date.parse(task.updatedAt) >= since
    );
    const live = all.filter(task => isLive(task.status));
    // Every line points at the thing it claims. A briefing exists so somebody can
    // understand the day in a minute and intervene where judgement changes the
    // outcome — which needs one click from any claim to its evidence, not a summary
    // to be taken on faith.
    const base = process.env.AGENTBOX_PUBLIC_URL?.replace(/\/+$/, "");
    const cite = (task: { id: string }) =>
      base === undefined || base === "" ? task.id : `${task.id} (${base}/?task=${task.id})`;
    const lines = ["Daily briefing"];
    lines.push(
      closed.length > 0
        ? `Closed (24h): ${closed.map(task => `${cite(task)} ${task.title}`).join(" · ")}`
        : "Closed (24h): nothing"
    );
    if (live.length > 0) {
      lines.push(
        `In flight: ${live
          .map(
            task =>
              `${cite(task)} [${task.status}]${task.assigneeId !== undefined ? ` @${nameOf(task.assigneeId)}` : ""} ${task.title}`
          )
          .join(" · ")}`
      );
    }
    // What the board is holding for somebody: the tasks a person, not an agent, has
    // to move next. Named separately because a blocked row buried in "in flight" is
    // how work quietly stops.
    const waiting = live.filter(task => task.status === "blocked" || task.status === "review");
    if (waiting.length > 0) {
      lines.push(
        `Needs a person: ${waiting.map(task => `${cite(task)} [${task.status}]`).join(" · ")}`
      );
    }
    const requesters = [
      ...new Set(all.filter(task => Date.parse(task.updatedAt) >= since).map(task => task.requester)),
    ];
    const spend = requesters
      .map(id => ({ id, tokens: orchestrator.usage.spentSincePrincipal(since, id) }))
      .filter(entry => entry.tokens > 0);
    if (spend.length > 0) {
      lines.push(
        `Spend (24h): ${spend
          .map(entry => `${nameOf(entry.id)} ~${Math.round(entry.tokens / 1000)}k tokens`)
          .join(", ")}`
      );
    }
    const pending = orchestrator.policy.pending();
    if (pending.length > 0) {
      lines.push(
        `Waiting on a person: ${pending.length} approval${pending.length === 1 ? "" : "s"} ` +
          `(${[...new Set(pending.map(item => item.agentName))].join(", ")})`
      );
    }
    return lines.join("\n");
  };

  /**
   * Every arrival from outside, and what became of it. See ingress.ts: a message that
   * arrived and went nowhere used to leave the same trace as one that never arrived.
   */
  const ingress = new Ingress(ingressPath(agentboxHome()));
  // The one ledger of what people said that is never compacted (messages.ts, INV-613).
  const messages = new Messages(messagesPath(agentboxHome()));
  /** One URL and secret per webhook routine (docs/44). */
  const webhooks = new Webhooks(webhooksPath(agentboxHome()));
  /** How often one hook may fire. In memory: a restart forgives, and the budget is the backstop. */
  const hookRate = new HookRate();
  /**
   * When a door last had anything from outside. The catch-up sweep's floor: a socket
   * that reconnects asks the vendor what was said since this, and replays what it
   * never saw. Read from the ledger rather than kept in memory, because the case that
   * matters most is the one where this process is new.
   */
  // The topics this door has heard from lately, newest first, for the catch-up sweep: a
  // reply inside a thread is in the vendor's thread container, which a chat listing never
  // shows (2026-09-02, a question missed for an hour). Two hours matches the sweep's own
  // window for what is still worth answering.
  const recentThreadsFor = (channel: string): string[] => {
    const floor = Date.now() - 2 * 3_600_000;
    const seen = new Set<string>();
    for (const record of ingress.list().reverse()) {
      if (record.channel !== channel || record.threadId === undefined) continue;
      if (new Date(record.at).getTime() < floor) continue;
      seen.add(record.threadId);
    }
    return [...seen];
  };
  const lastInboundFor = (channel: string): string | undefined => {
    const arrivals = ingress.list().filter(record => record.channel === channel);
    // The watermark never passes an arrival that has not been decided. "Last thing that
    // arrived" was the wrong floor: a crash between the arrival record and the durable queue
    // moved it past a message nobody answered. Mature harnesses keep the watermark strictly
    // below the smallest pending item (OpenClaw's Telegram update-offset store); here an
    // arrival with a fate was decided, one without was not. catchUpFloor adds the window:
    // an undecided arrival from days ago must not pin the floor forever (2026-08-28..09-02).
    return catchUpFloor(arrivals, Date.now(), REPLAY_MAX_AGE_MS);
  };
  /**
   * Whether this message reached a decision already — admitted, refused or dropped.
   *
   * Not "is it in the ledger": an arrival with no fate is one we crashed underneath,
   * and re-offering it is the entire point of the sweep. Settled ones are what must
   * not be answered twice — including the ones compaction has moved to an archive, which
   * before INV-634 read back as never decided.
   */
  const handledAlready = (messageId: string): boolean => ingress.decidedAlready(messageId);
  // Which chat each conversation came from — written here because the channel path is
  // where both halves are last seen together, read by the console-interjection path
  // where only the conversation id survives.
  const conversations = new ConversationDirectory(conversationsPath(agentboxHome()), {
    incarnationOf,
    warn: line => log(`conversations: ${line}`),
  });
  // The other direction: which conversation authored each top-level message the bot
  // sent, so a topic reply under a bot-sent report continues that conversation
  // instead of opening an empty one. One ledger for every door — chatKeys carry the
  // door name, so the entries cannot collide.
  const sentRoots = new SentRootsLedger(sentRootsPath(agentboxHome()), {
    incarnationOf,
    warn: line => log(`sent-roots: ${line}`),
  });

  // Where each task's chat card lives — durably, so a restart does not orphan every
  // running card at 进行中 and an acceptance typed later can still turn one green.
  const cards = new CardLedger(undefined, line => log(line));

  // The upgrade this box has asked its admins about, if it has. Held in memory on
  // purpose: a question is only live while the notice that asked it is the current
  // situation, and after a restart the timer re-derives it from the box rather than
  // resurrecting somebody's unanswered prompt from a file. The *answer* is what is
  // durable, and it lives in the consent ledger.
  let upgradeWaiting: { image: string } | undefined;

  // Prepares a handoff for a long private chat at rest; never switches it (INV-1190).
  const steward = new ContextSteward({
    registry,
    ask: (agentId, request) => orchestrator.askBounded(agentId, request),
    triggerTokens: () => policyForModel(orchestrator.provider.model).triggerTokens,
    followUps,
    push: async (chatKey, text) => (chats === undefined ? { delivered: false } : chats.tryPushToChat(chatKey, text, { kind: "notice", about: "context steward" })),
    log,
  });

  const acked = new Set<string>();
  const outbox = new Outbox(join(agentboxHome(), "outbox.jsonl"));
  const replyRecovery: DeliveryRecovery = new DeliveryRecovery({
    deliveries, outbox, revoked: id => !!orchestrator.governance.revoked(resourceKey("reply", id)), decisionsPath: join(agentboxHome(), "delivery-dispositions.jsonl"),
    workingSnapshot: () => new Set((orchestrator.turns?.interrupted() ?? []).map(turn => replyExecutionKey(turn.agentId, turn.conversation))),
    task: id => orchestrator.tasks?.get(id), isWorking: row => orchestrator.hasOpenTurn(row.agentId, row.conversation),
    reply: row => outboundRedactor(vault.heldValues())(row.messageId !== undefined ? orchestrator.replyForMessage(row.agentId, row.messageId, row.conversation) : orchestrator.replySince(row.agentId, row.before, row.conversation)),
    send: async (row, text) => { const result = await channels.tryPushToChat(row.chatKey, text, { kind: "answer", deliveryId: row.id }); if (!result.delivered) throw new Error(result.why ?? "Reply delivery was not confirmed"); },
  });
  const outboxSender = new OutboxSender(outbox, log, undefined, undefined, (event, detail) => noteDelivery(orchestrator.exceptions, event, detail, chatKey => orchestrator.tasks?.list().find(task => task.conversation !== undefined && task.status !== "done" && task.status !== "dropped" && conversations.chatKeyFor(task.conversation) === chatKey)?.id), receipt => orchestrator.governance.revoked(resourceKey("outbox", receipt.id!)) ? {allow:false,terminal:true,reason:"Revoked by operator"} : replyRecovery.authorizeReceipt(receipt)); const sentLedger = new SentLedger(join(agentboxHome(), "sent"), log, undefined, text => outboundRedactor(vault.heldValues())(text)); // each try onto the exception list (INV-1741); a line for everything a door sends (INV-1841)
  const credentialWaits = new CredentialWaits({ tasks: () => orchestrator.tasks, check: (agentId, principalId) => orchestrator.credentials.forAgent(agentId, [], principalId), announce: event => broadcast(taskCredentialEvent(event)), log }); vault.onChange(() => { void credentialWaits.recheck(); }); // a credential that lands releases the work waiting on it (INV-1666)
  const guestDesk = new GuestDesk({ settings: join(agentboxHome(), "guests.jsonl"), turns: join(agentboxHome(), "guest-turns.jsonl"), reviews: join(agentboxHome(), "guest-reviews.jsonl") }); // who answers guests, what is public to them, their turns and the reviews of their answers (INV-1708, INV-1713, docs/97)
  // Who a chat message reaches, by who wrote it (INV-2221, docs/109 §4): the one place that decides it.
  const chatBoxOf = chatBoxFor({ registry, boxClient: id => orchestrator.boxClient(id) });
  const chatRoute = new ChatRoute({ registry: runnableAgents(registry, hiddenBox), principals, log, door: adapterName => channelRecords.find(record => record.id === adapterName),
    preparing: id => autoBoxes.view(id)?.state === "preparing", firstAgent: () => orchestrator.ensureDefaultAgent() });
  // An agent reaches its own person, and one path sends to a person through a door they hold (INV-2221, reach-person.ts).
  const reach = new PersonReach({ registry, principals, budget: pushBudget, log, push: (chatKey, text, purpose) => chats?.tryPushToChat(chatKey, text, purpose),
    writesFirst: door => ["dingtalk", "feishu"].includes(channelRecords.find(record => record.id === door)?.type ?? "") && chats?.adapterFor(`${door}:`) !== undefined });
  let chatDesk: ReturnType<typeof admission> | undefined; // set once the admission below exists; until then a stranger knocks as before
  const doorLocale = (door: string) => resolveLocale({ channelType: channelRecords.find(record => record.id === door)?.type });
  const channels = new ChannelManager({
    personFor: agentId => reach.addressFor(agentId),
    joinRequest: (adapterName, message) => joinRequestWords(chatDesk?.knocked(adapterName, message.identity.slice(adapterName.length + 1), message.senderLabel), doorLocale(adapterName)),
    interactionTask: (message, name) => { const agent = registry.resolve(name ?? ""), parsed = parseActionText(message.text); const result = surfaceActionWork({ action: parsed ? { surface: parsed.surfaceId, name: parsed.name } : undefined, text: message.text, agentId: agent.id, conversation: conversationIdFor(message.threadKey ?? message.chatKey ?? message.identity), surfaces, focus: orchestrator.bus.workAttention, tasks: orchestrator.tasks }); if ("error" in result) throw new Error(result.error); return result.taskBinding.taskId; },
    outbox: unprompted.door(outboxSender), sent: sentLedger, credentials: { gate: (taskId, start) => credentialWaits.gateText(taskId, "channel", start) },
    // The speaking right of a host push (INV-1459): the world each purpose claims, read now; a refusal is audited.
    outbound: (purpose, chatKey) => {
      const verdict = outboundVerdict(purpose, {
        taskStatus: id => orchestrator.tasks?.get(id)?.status,
        pendingQuestion: ref => questions.list().find(item => item.id === ref)?.question ?? blockedQuestion(orchestrator.tasks?.get(ref)),
        answerOwed: id => deliveries.pending().some(item => item.id === id), draftApproved: id => orchestrator.outboxDrafts.get(id)?.status === "approved", // an Outbox draft goes only once a person approved it (INV-1739)
      }, acked);
      if (!verdict.allow) orchestrator.policy.notifyReplyRefused(describePurpose(purpose), chatKey, verdict.reason);
      return verdict;
    },
    contextIdle: input => {
      let agent: ReturnType<typeof registry.resolve> | undefined;
      try { agent = input.agentName === undefined ? undefined : registry.resolve(input.agentName); }
      catch { return; }
      if (agent === undefined) return;
      void steward.consider({ agentId: agent.id, conversation: conversationIdFor(input.conversationKey), chatKey: input.chatKey, principal: principals.resolve(input.identity).id });
    },
    contextMode: input => {
      try {
        const agent = input.agentName === undefined ? undefined : registry.resolve(input.agentName);
        return agent === undefined ? undefined : registry.contextMode(agent.id, conversationIdFor(input.conversationKey));
      } catch { return undefined; }
    },
    newContext: input => {
      let agent: ReturnType<typeof registry.resolve> | undefined;
      try { agent = input.agentName === undefined ? undefined : registry.resolve(input.agentName); }
      catch { return "找不到目标 agent；没有修改上下文。"; }
      if (agent === undefined) return "找不到目标 agent；没有修改上下文。";
      const principal = principals.resolve(input.identity);
      const request = {
        agentId: agent.id,
        conversation: conversationIdFor(input.conversationKey),
        operationId: input.operationId,
        identity: input.identity,
        privateChat: input.privateChat,
        mode: input.mode,
      };
      return newContext({
        registry,
        handoffDraft: () => readHandoffDraft(registry, agent.id, request.conversation),
        mayReset: () => mayEnterBox(registry.boxOf(agent.id), principal.id),
        blockers: () => [
          ...input.blockers,
          ...orchestrator.contextBlockers(agent.id, request.conversation),
          ...questions.list().filter(item => item.agentId === agent.id && item.conversation === request.conversation && item.expiresAt > Date.now()).map(item => `问题 ${item.id} 待回答`),
          ...deliveries.pending().filter(item => item.agentId === agent.id && item.conversation === request.conversation).map(item => `投递 ${item.id} 尚未确认`),
        ],
      }, request).text;
    },
    ...(orchestrator.tasks !== undefined ? { goal: {
      command: input => {
        let agent: ReturnType<typeof registry.resolve> | undefined;
        try { agent = input.agentName === undefined ? undefined : registry.resolve(input.agentName); }
        catch { return { text: "找不到目标 agent；没有修改目标。" }; }
        if (agent === undefined) return { text: "找不到目标 agent；没有修改目标。" };
        const principal = principals.resolve(input.identity);
        const conversation = conversationIdFor(input.conversationKey);
        const agentId = agent.id;
        return goalCommand({
          tasks: orchestrator.tasks!,
          mayUse: () => mayEnterBox(registry.boxOf(agentId), principal.id),
          contextMode: () => registry.contextMode(agentId, conversation),
          blockers: () => [
            ...input.blockers,
            ...orchestrator.contextBlockers(agentId, conversation),
            ...questions.list().filter(item => item.agentId === agentId && item.conversation === conversation && item.expiresAt > Date.now()).map(item => `问题 ${item.id} 待回答`),
          ],
        }, {
          agentId,
          conversation,
          requester: principal.id,
          operationId: input.operationId,
          privateChat: input.privateChat,
          text: input.text,
          chatKey: input.conversationKey,
        });
      },
    } } : {}),
    ...(orchestrator.tasks !== undefined ? { recover: {
      prepare: input => {
        let agent: ReturnType<typeof registry.resolve> | undefined;
        try { agent = input.agentName === undefined ? undefined : registry.resolve(input.agentName); }
        catch { return { status: "refused" as const, text: "找不到目标 agent；没有修改任务。" }; }
        if (agent === undefined) return { status: "refused" as const, text: "找不到目标 agent；没有修改任务。" };
        const principal = principals.resolve(input.identity);
        const conversation = conversationIdFor(input.conversationKey);
        return recoverTask({
          registry,
          tasks: orchestrator.tasks!,
          message: id => messages.list().find(item => item.id === id),
          mayRecover: task => task.requester === principal.id && mayEnterBox(registry.boxOf(agent!.id), principal.id),
          blockers: task => [
            ...input.blockers,
            ...orchestrator.contextBlockers(agent!.id, conversation, { excludeTaskId: task.id }),
            ...questions.list().filter(item => item.agentId === agent!.id && item.conversation === conversation && item.expiresAt > Date.now()).map(item => `问题 ${item.id} 待回答`),
            ...deliveries.pending().filter(item => item.agentId === agent!.id && item.conversation === conversation).map(item => `投递 ${item.id} 尚未确认`),
          ],
        }, {
          agentId: agent.id,
          conversation,
          operationId: input.operationId,
          principal: principal.id,
          privateChat: input.privateChat,
          taskId: input.taskId,
        });
      },
      started: (taskId, operationId) => { orchestrator.tasks?.setRecoveryStatus(taskId, operationId, "running", "channel"); },
      finished: (taskId, operationId, outcome) => { orchestrator.tasks?.setRecoveryStatus(taskId, operationId, outcome, "channel"); },
    } } : {}),
    retry: {
      prepare: input => {
        let agent: ReturnType<typeof registry.resolve> | undefined;
        try { agent = input.agentName === undefined ? undefined : registry.resolve(input.agentName); }
        catch { return { status: "refused" as const, text: "找不到目标 agent；没有修改上下文。" }; }
        if (agent === undefined) return { status: "refused" as const, text: "找不到目标 agent；没有修改上下文。" };
        const principal = principals.resolve(input.identity);
        const conversation = conversationIdFor(input.conversationKey);
        return retryLastAnswer({
          registry,
          message: id => messages.list().find(item => item.id === id),
          mayRetry: () => mayEnterBox(registry.boxOf(agent!.id), principal.id),
          blockers: () => [
            ...input.blockers,
            ...orchestrator.contextBlockers(agent!.id, conversation),
            ...questions.list().filter(item => item.agentId === agent!.id && item.conversation === conversation && item.expiresAt > Date.now()).map(item => `问题 ${item.id} 待回答`),
            ...deliveries.pending().filter(item => item.agentId === agent!.id && item.conversation === conversation).map(item => `投递 ${item.id} 尚未确认`),
          ],
        }, {
          agentId: agent.id,
          conversation,
          operationId: input.operationId,
          identity: input.identity,
          privateChat: input.privateChat,
        });
      },
    },
    answerReview: {
      mode: () => orchestrator.answerReviewMode(),
      sampled: messageId => orchestrator.sampledForAnswerReview(messageId), review: input => orchestrator.reviewAnswer(input),
    },
    owedUnderReply: owedToChat(id => orchestrator.tasks?.get(id)), // what the result note asks or says is not verified follows a reply that left it out (INV-1922, INV-1923)
    attachToReply: chatKey => orchestrator.routineAttachments.take(chatKey), forkTally: taskId => orchestrator.pendingWork?.forks?.tallyLine(taskId), // "分了 N 个子任务" under the reply (INV-1667)
    ingress,
    messages,
    listeners: message => {
      void orchestrator.scheduler.heard(message).catch(error => {
        console.error(`[schedule] listeners: ${error instanceof Error ? error.message : String(error)}`);
      });
    },
    cards,
    incarnationOf,
    defaultAgentFor: adapterName => channelRecords.find(record => record.id === adapterName)?.defaultAgent,
    // Who a message reaches, by who wrote it (INV-2221, src/host/chat-route.ts); a direct chat seen here is where that person is written to afterwards.
    route: (adapterName, message, name) => { if (message.privateChat === true) reach.noteDirect(message.identity, message.chatKey); return chatRoute.route(adapterName, message, name); },
    // The door's room rules and guest switch (INV-429), read per message so an edit in
    // Settings takes effect without a restart — the same rule the roster follows.
    roomRulesFor: adapterName => channelRecords.find(record => record.id === adapterName)?.autoJoin,
    guestFor: adapterName => channelRecords.find(record => record.id === adapterName)?.guest,
    // A guest's addressed group message (INV-1708, docs/97): a guest turn when this is an organisation and the agent answers guests.
    guestTurn: (adapterName, message) => answerGuest(guestMessageOf(adapterName, message, channelRecords.find(record => record.id === adapterName)?.defaultAgent), {
      installationMode: () => principals.installation().mode,
      resolveAgent: name => { const agent = chatRoute.forGuest(adapterName, name); return agent === undefined ? undefined : { id: agent.id, name: agent.profile.name }; },
      desk: guestDesk, isPaused: id => agentPauses.pauseOf(id) !== undefined, runtime: id => orchestrator.runtimeOf(id),
      usage: orchestrator.usage, spend: { note: row => orchestrator.spendLimits?.note(row) ?? { kind: "ok" } },
      lines: { overCap: () => tr("guests.over-cap", resolveLocale({ channelType: message.identity.split(":")[0] })), failed: () => tr("guests.failed", resolveLocale({ channelType: message.identity.split(":")[0] })), held: () => tr("guests.held", resolveLocale({ channelType: message.identity.split(":")[0] })) },
      review: input => orchestrator.reviewAnswer(guestAnswerReview(input)), // INV-1413's review, with the guest categories (INV-1713), as a guest's (INV-1721)
      heldForAdmin: held => { const text = tr("guests.held-for-admin", resolveLocale({}), { agent: held.agentName, chat: held.chatKey, category: held.category }); broadcast({ type: "error", boxId: registry.box.id, message: text }); for (const { adapter, identity } of adminRecipients(principals.list())) void channels.push(adapter, identity, text); },
      log,
    }),
    groupMessagesFor: adapterName =>
      channelRecords.find(record => record.id === adapterName)?.groupMessages,
    heard: input => {
      let agentId: string | undefined;
      try {
        agentId = registry.resolve(input.agentName ?? "").id;
      } catch {
        // No default agent for this door: nobody would have answered, so nobody keeps it.
        return;
      }
      registry.appendHeard(agentId, input.conversation, {
        at: new Date().toISOString(),
        sender: input.senderLabel,
        text: input.text,
        ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
        ...(input.mine === true ? { mine: true } : {}),
      });
    },
    // The live desktop, phone-shaped: the same noVNC page the web's Take over
    // opens, reachable only when the operator said where this installation is
    // reachable from (AGENTBOX_PUBLIC_URL — guessing would put a dead link in a
    // chat). The takeover page itself carries the box-class banner, so the
    // shared-box sentence arrives with the screen.
    desktopUrl: (agentName, adapterName) => {
      let agent: ReturnType<typeof registry.resolve> | undefined;
      try {
        agent = agentName !== undefined ? registry.resolve(agentName) : undefined;
      } catch {
        agent = undefined;
      }
      const index = agent?.profile.displayIndex;
      if (agent === undefined || index === undefined) {
        return unknownAgent(agent?.profile.name ?? agentName ?? "", agent === undefined ? [] : registry.agentsIn(registry.boxOf(agent.id).id).filter(record => record.profile.hidden !== true).map(record => record.profile.name));
      }
      const base = process.env.AGENTBOX_PUBLIC_URL?.replace(/\/+$/, "");
      if (base === undefined || base === "") return DESKTOP_NOT_PUBLIC;
      const at = registry.boxOf(agent.id).id === registry.box.id ? `desktop/${index}` : `desktop/b/${registry.boxOf(agent.id).id}/${index}`; // the agent's own box (INV-2221)
      const direct = `/${at}/vnc.html?autoconnect=1&resize=scale&path=${at}/websockify`;
      // Asked through a feishu door, the link routes through that door's own
      // sign-in: the person lands on the desktop already being who the roster
      // says they are — not whoever holds a URL.
      const viaDoor = channelRecords.some(
        record => record.id === adapterName && record.type === "feishu"
      )
        ? `${base}/auth/${adapterName}?next=${encodeURIComponent(direct)}`
        : `${base}${direct}`;
      return desktopLink(agent.profile.name, viaDoor);
    },
    // 「入会 <会议号>」: the same join instructions an invitation would carry,
    // triggered by a chat message instead — a plain message cannot be reinterpreted
    // by the vendor's agent-invite machinery the way an invitation can (R37).
    meetingJoinPrompt: (meetingNo, adapterName) => {
      const record = channelRecords.find(
        entry => entry.id === adapterName && entry.type === "feishu"
      );
      if (record === undefined) return undefined;
      return meetingInvitePrompt(
        { inviterOpenId: "", inviterName: "", meetingNo, topic: "", meetingId: meetingNo },
        { allowRemoteControl: record.meetingRemoteControl === true }
      );
    },
    // What this door shows is what it routes: the box's agents, the door's default
    // marked (or the installation fallback, so the marker never lies by omission).
    // The agents this person can address here, and the one that answers them when they name nobody (INV-2221).
    roster: (adapterName, message) => {
      const door = channelRecords.find(record => record.id === adapterName), answers = chatRoute.route(adapterName, message, undefined).fallback?.id;
      // A door opens into one box; its roster is that box's agents (docs/39 §1).
      return rosterText(
        chatRoute.reachable(principals.resolve(message.identity).id).map(entry => entry.agent)
          .filter(record => record.profile.hidden !== true && (door?.boxId === undefined || registry.boxOf(record.id).id === door.boxId || record.id === answers))
          .map(record => ({ name: record.profile.name, ...(record.profile.title ? { title: record.profile.title } : {}), isDefault: record.id === answers }))
      );
    },
    mayDrive: identity => roleAtLeast(principals.roleOf(identity), "driver"),
    known: identity => principals.isKnown(identity),
    mayAdmin: identity => roleAtLeast(principals.roleOf(identity), "admin"),
    // The answer to the upgrade notice, coming back the way it was asked: the same shared
    // update Settings → Boxes → Apply update runs (box-update.ts), which waits for work in
    // flight and keeps the volumes. Approving twice is harmless; a second start is refused.
    upgrade: {
      waiting: () => upgradeWaiting?.image,
      approve: identity => {
        const waiting = upgradeWaiting;
        if (waiting === undefined) return NO_UPGRADE_WAITING;
        const started = boxUpdate.start({ whenIdle: true, backup: false });
        log(`box update ${started ? "started" : "already running"}: ${waiting.image} by ${identity}`);
        return started ? `Updating the box to ${waiting.image}. It waits for work in progress first; files and logins stay. Progress: Settings → Boxes.` : "An update is already running; progress is in Settings → Boxes.";
      },
    },
    // One scope per chat: binding moves the chat, it does not accumulate. The scope
    // itself is created and given tools in Settings; the chat only chooses which one
    // bounds it.
    chatScope: {
      show: chatKey => {
        const bound = orchestrator.scopes?.boundTo(conversationIdFor(chatKey), conversationIdFor);
        if (bound === undefined) {
          return 'This chat is not bound to a scope. An admin binds one with "scope <name>".';
        }
        const tools = bound.tools !== undefined ? ` Tools: ${bound.tools.join(", ")}.` : "";
        return `This chat is bound to scope "${bound.name}".${tools}`;
      },
      bind: (chatKey, name) => {
        const scopes = orchestrator.scopes;
        if (scopes === undefined) return "Scopes are not available on this installation.";
        const all = scopes.list();
        const target = all.find(scope => scope.name === name || scope.id === name);
        if (target === undefined) {
          const names = all.map(scope => scope.name).join(", ");
          return `No scope named "${name}". ${names !== "" ? `Existing: ${names}.` : "Create one under Settings → Scopes first."}`;
        }
        for (const scope of all) scope.chats = (scope.chats ?? []).filter(key => key !== chatKey);
        target.chats = [...(target.chats ?? []), chatKey];
        scopes.save(all);
        log(`scope: ${chatKey} bound to ${target.id}`);
        const tools = target.tools !== undefined ? ` Tools narrow to: ${target.tools.join(", ")}.` : "";
        return `Bound. Every task in this chat now runs inside "${target.name}".${tools}`;
      },
      off: chatKey => {
        const scopes = orchestrator.scopes;
        if (scopes === undefined) return "Scopes are not available on this installation.";
        const all = scopes.list();
        for (const scope of all) scope.chats = (scope.chats ?? []).filter(key => key !== chatKey);
        scopes.save(all);
        log(`scope: ${chatKey} unbound`);
        return "Unbound. Tasks in this chat run with each agent's own tools again.";
      },
    },
    digest: {
      build: digestFor,
      schedule: (chatKey, hour) => {
        saveConfig({ digests: { [chatKey]: hour } });
        log(`digest: ${chatKey} daily at ${hour}:00`);
        return `Daily digest set for ${hour}:00. "早报" reads it any time; "早报 关" stops it.`;
      },
      off: chatKey => {
        saveConfig({ digests: { [chatKey]: null } });
        log(`digest: ${chatKey} off`);
        return "Daily digest off for this chat.";
      },
    },
    knock: request => {
      // A door with a directory keeps no knock of its own (INV-2221): somebody it lists is asking to join, the durable request; somebody it does not list is nobody's to let in.
      // Only a direct message asks; in a group a listed person is a stranger who knocks, as before, and approving that knock is the same activation.
      if (request.privateChat === true && (chatDesk?.knocked(request.channel, request.identity.slice(request.channel.length + 1), request.senderLabel) ?? "no-directory") !== "no-directory") return;
      // The incarnation is observed *now*, at the knock, and compared again at the
      // approval (docs/22 §4's CAS): a knock from a door that has since been
      // replaced must not stamp the old tenant's subject into the new one.
      knocks.set(request.identity, {
        ...request,
        at: new Date().toISOString(),
        incarnation: incarnationOf(request.identity),
      });
      log(`channel ${request.channel}: ${request.senderLabel} (${request.identity}) knocked`);
    },
    bind: (code, identity, senderLabel) => {
      const wait = codeAttempts.waitFor(`chat:${identity}`);
      if (wait !== undefined) return `Too many wrong codes; try again in ${wait} seconds.`;
      const invite = invites.get(code);
      if (invite === undefined || invite.expiresAt < Date.now()) {
        invites.delete(code);
        if (codeAttempts.failed(`chat:${identity}`)) log(`channel bind: too many wrong codes (${identity}); refusing codes for a while`);
        return "That code is not live — a code works once, until it expires (15 minutes unless the admin chose longer). Ask for a fresh one.";
      }
      // An identity that already belongs to somebody is not re-linkable by code —
      // the save layer would drop the duplicate claim silently, and this reply
      // would then lie about what happened. Said here instead, before the code is
      // spent. (The identity arrived on the live wire, so its incarnation is
      // current by construction; the knock path is where observation and commit
      // can drift apart.)
      if (principals.isKnown(identity)) {
        const owner = principals.resolve(identity);
        return `This id is already linked to ${owner.name}. Nothing to do — just say what you need done.`;
      }
      // Deleted before the roster write: a code that races two senders admits one.
      invites.delete(code);
      let redeemed: ReturnType<typeof redeemInvite>;
      try { redeemed = redeemInvite(principals, invite, identity, senderLabel); } catch (error) { if (error instanceof PersonalInstallationOnly) return error.message; throw error; }
      knocks.delete(identity);
      if (redeemed.kind === "gone") return "That code was made for someone no longer on this installation. Ask for a fresh one.";
      log(`channel bind: ${identity} ${redeemed.kind === "linked" ? `linked to ${redeemed.person.name}` : `joined as ${invite.role}`}`);
      return redeemed.kind === "linked"
        ? `Linked — you are ${redeemed.person.name} (${redeemed.person.role}) here now. Just say what you need done.`
        : `You're in as ${invite.role}. Just say what you need done; @AgentName first picks who does it.`;
    },
    // A chat reply of allow/always/deny answers the approval that was pushed there.
    answerApproval: (approvalId, reply) => {
      const target = orchestrator.policy.pending().find(item => item.id === approvalId);
      if (target === undefined) return undefined;
      if (reply === "deny") {
        orchestrator.policy.deny(approvalId, "channel");
        broadcast({ type: "error", agentId: target.agentId, message: `${target.agentName} was refused from a chat.` });
        return "Refused. The turn will not run that action.";
      }
      orchestrator.policy.grant(approvalId, "channel", reply);
      // An extension's confirmation continues on its own (INV-861); nothing needs retrying.
      if (target.harnessResumes === true) return "Allowed. It continues from here.";
      return reply === "always"
        ? "Allowed, and I will not ask you for this exact action again. " +
          "Send the agent a message to have it retry."
        : reply === "session"
          ? "Allowed for this session. Send the agent a message to have it retry."
          : "Allowed once. Send the agent a message to have it retry.";
    },
    log: line => log(line),
    ask: async (agentName, text, identity, chatKey, onProgress, threadKey, taskId, onInterim, onText, origin) => {
      // The agent the door was given for this person, asked again here (INV-2221): among the agents they may reach, never a name over the whole installation, never the first agent.
      const agent = chatRoute.asked(agentName, identity);
      if (typeof agent === "string") return agent;
      // The thread rides along, so a later question or approval from this work goes
      // back into the topic that asked instead of loose at the bottom of the room.
      channels.remember(agent.id, identity.split(":")[0] ?? "", identity, threadKey ?? chatKey, {
        conversation: conversationIdFor(threadKey ?? chatKey), principalId: principals.resolve(identity).id,
      });
      // Each outside chat is its own conversation thread: two groups talking to the
      // same agent never read each other's context. Permission stays with the person
      // (identity); context stays with the room (chatKey); spend is billed to the
      // principal the identity resolves to, so one person's several phones are one bill.
      // The thread, not the chat. A room running for days was one unbounded transcript,
      // so a finished investigation kept steering unrelated questions; every mature
      // integration read for this keys on the thread and falls back to the message. The
      // chat stays the address — replies, files and the outbox still go to the room.
      const conversation = conversationIdFor(threadKey ?? chatKey);
      conversations.record(conversation, threadKey ?? chatKey);
      // A topic's first direct message materialises its session (INV-436): it inherits
      // the last lines the room heard, and the room hears that a topic started, so the
      // agent answering at room level knows work moved into a thread.
      if (threadKey !== undefined) {
        const room = conversationIdFor(chatKey);
        const seeded = registry.seedHeardFrom(agent.id, conversation, room);
        if (seeded > 0 || registry.readTranscript(agent.id, conversation).length === 0) {
          registry.appendHeard(agent.id, room, {
            at: new Date().toISOString(),
            sender: identity,
            text: `[in a topic] ${text.slice(0, 200)}`,
          });
        }
      }
      const principal = principals.resolve(identity).id, theirBox = registry.boxOf(agent.id); // entered: `asked` above is the membership check (INV-538)
      // Only an explicitly bound answer can settle a question. New requests do not.
      // A question asked with no chat went to the agent's own person (INV-2221); the door already checked that this reply is theirs to it.
      if (origin?.questionId !== undefined && questions.noteReply(agent.id, identity, origin.questionId, conversation).length === 0) questions.noteReply(agent.id, identity, origin.questionId, "main");

      // Made before the turn, because the prompt states the path as a fact — "its
      // directory on the box is X/" — while the directory was created lazily, on the first
      // file in or out. An agent that went looking found nothing and said so, correctly;
      // it then put a deliverable somewhere nobody would collect it. Rare before, because
      // most turns never touch the outbox, and constant afterwards, because a conversation
      // per topic means most turns now start with no directory at all.
      void orchestrator
        .boxClient(agent.id)
        ?.exec(`mkdir -p '${chatFilesRoot(conversation, theirBox)}/inbox' '${chatFilesRoot(conversation, theirBox)}/outbox'`, { actor: "host:chat-exchange" }) // on the asked agent's box, where its turn looks (INV-2221)
        .catch((error: unknown) => {
          log(
            `could not create the file exchange for ${conversation}: ` +
              `${error instanceof Error ? error.message : String(error)}`
          );
        });
      const before = registry.readTranscript(agent.id, conversation).length;
      // Written before the turn runs, not after it returns. This note is what lets any
      // later process recover the answer: everything the agent says past `before` in this
      // conversation is the reply to this request, and the transcript is already durable.
      const owed = randomUUID();
      return replyRecovery.trackOriginal(owed, async () => {
      deliveries.open({
        id: owed, recoveryVersion: 1, kind: origin?.interaction ? "interaction" : "request", requestTitle: redactText(text.split("\n")[0] ?? "").slice(0, 200),
        ...(origin?.messageId !== undefined ? { messageId: origin.messageId } : {}),
        // The thread when there is one. The room key here sent a recovered answer to the
        // bottom of the group while the question sat inside a topic (2026-09-02, "接
        // ipad/android"): the sweep pushes to whatever this says, and a thread key rides
        // as a reply to the topic root - which is where the person who asked is reading.
        chatKey: threadKey ?? chatKey,
        incarnation: incarnationOf(chatKey),
        conversation,
        agentId: agent.id,
        before,
        identity,
        ...(taskId !== undefined ? { taskId } : {}),
        at: new Date().toISOString(),
      });
      if (taskId !== undefined) {
        void orchestrator.retitleTask(agent.id, taskId, text).catch(() => {});
      }
      const promptMessageId = origin?.messageId ?? randomUUID();
      broadcast({ type: "prompt", agentId: agent.id, messageId: promptMessageId, text, userId: principal, conversation });
      // The card's one-line answer to "what is it doing": each tool call as it starts,
      // for this agent in this conversation only. Coarse on purpose — a card is not a
      // transcript, and the transcript is where the real record already lives. The
      // bare tool name rides along for the manager's own judgements.
      // A turn that gave up is not a turn that finished: the chat should see the red
      // card and the board the blocked row, so the loop report is raised as the
      // failure it is for anyone waiting on this work.
      let stuck: string | undefined;
      // The card's language follows the door: a Feishu room reads Chinese, as its status
      // strings already do.
      const cardLocale = resolveLocale({ channelType: identity.split(":")[0] });
      // Batch progress outranks tool chatter: once the script starts reporting 37/300,
      // "bash: python batch.py" is noise and the number is the card. The file convention
      // is in the prompt; reading it is a poll, because the box cannot push.
      let batchLine: string | undefined;
      // The reply as it is written, for the card to stream. Rounds are joined with a blank
      // line where a tool call fell between them, which is how the final reply reads too.
      let streamed = "";
      const listener = (event: TurnEvent) => {
        if (event.agentId !== agent.id || event.conversation !== conversation || (taskId !== undefined && event.taskId !== taskId)) return;
        if (event.type === "stuck") {
          stuck = event.reason;
          return;
        }
        if (event.type === "text" && onText !== undefined) {
          streamed += event.delta;
          onText(streamed);
        }
        if (event.type === "tool_start" && streamed !== "" && !streamed.endsWith("\n\n")) {
          streamed = `${streamed.trimEnd()}\n\n`;
        }
        // The phrase stands in only until the script self-reports: a number the work
        // wrote outranks a sentence guessed from the tool it is using.
        if (event.type === "tool_start" && batchLine === undefined) {
          onProgress?.(activityPhrase(event.tool, event.input, cardLocale), event.tool);
        }
        // The opening line, handed to the chat while the tools run (docs/31 layer 1a).
        if (event.type === "interim") onInterim?.(event.text);
      };
      channelTurnListeners.add(listener);
      const progressPath = `${chatFilesRoot(conversation, registry.boxOf(agent.id))}/progress.json`;
      const showProgress = (task: Task) => {
        if (task.id !== taskId || !summarizeTaskProgress(task)) return;
        const line = outboundRedactor(vault.heldValues())(progressLines(summarizeTaskProgress(task, 128, progressAccessForPrincipal(principal)), cardLocale).join("\n"));
        if (line === batchLine) return;
        batchLine = line; onProgress?.(line, "batch");
      };
      const stopProgress = orchestrator.tasks?.onChange(showProgress);
      const progressPoll = setInterval(() => {
        const client = orchestrator.boxClient(agent.id);
        if (!client || !taskId) return;
        void client.readFile(progressPath).then(result => {
          orchestrator.tasks?.progress.file(result.content ?? "", { agentId: agent.id, boxId: registry.boxOf(agent.id).id, conversation, taskId });
        }).catch(() => {});
      }, 5_000);
      try {
        // Not steerable: this is a task with a card and a board row of its own, and it
        // must run as its own turn. Left steerable, a task queued behind a running turn
        // was taken by that turn at its next round boundary, the queued `runExclusive`
        // drained nothing (races R6a), and the card that said "排队中" flipped to done
        // showing somebody else's answer. Even explicit channel additions use this path.
        await orchestrator.prompt(agent.id, text, { userId: principal }, {
          conversation,
          ...(taskId !== undefined ? { taskBinding: { taskId, role: "executor" as const } } : {}),
          steerable: false,
          messageId: promptMessageId,
          ...(origin?.addressed === false ? { addressed: false } : {}),
        });
        await orchestrator.settle();
      } finally {
        clearInterval(progressPoll); stopProgress?.();
        channelTurnListeners.delete(listener);
      }
      if (stuck !== undefined) {
        // A turn that gave up owes no answer; the card goes red and the board blocked.
        deliveries.close(owed);
        throw new Error(stuck);
      }
      const reply = outboundRedactor(vault.heldValues())(origin?.messageId !== undefined // held values scrubbed on the way out (INV-1360)
        ? orchestrator.replyForMessage(agent.id, origin.messageId, conversation)
        : orchestrator.replySince(agent.id, before, conversation));
      // Closed here rather than after the channel's send: the channel is about to deliver
      // it in this same tick, and a send that fails leaves the message in the outbox
      // rather than needing this queue as a second retry mechanism.
      deliveries.close(owed);
      // A turn that chose silence (NothingToSay, INV-775) is told apart from one that ended
      // with nothing to show: the manager substitutes its empty-reply note for the latter
      // and must post nothing for the former (INV-801).
      if (reply.trim() === "") {
        const silence = origin?.messageId !== undefined
          ? orchestrator.silenceForMessage(agent.id, origin.messageId, conversation)
          : orchestrator.silenceSince(agent.id, before, conversation);
        if (silence !== undefined) return silence;
      }
      return reply;
      });
    },
    // Channel requests live on the team board: "t12" means the same thing in the
    // chat's card, the web UI and an agent's prompt. A failure closes as blocked with
    // its note — a board that loses failed work answers "what needs somebody" wrong.
    // "停" from the chat is the web stop button: recorded, effective at the next round
    // boundary, cleared automatically when the person's next instruction starts a turn.
    stop: (agentName, identity) => {
      let agent: { id: string } | undefined;
      try {
        agent = agentName !== undefined ? registry.resolve(agentName) : undefined;
      } catch {
        agent = undefined;
      }
      if (agent === undefined) return "not-running";
      // Stopping somebody's worker is entering their box (INV-538). The door already
      // asked whether this person may drive *anything*; this is the other half, and it
      // was missing — `stop` and `steer` reach the orchestrator without passing the
      // membership check that `ask` makes, so a driver who is in no box of ours could
      // halt another box's run from a shared room.
      if (!mayEnterBox(registry.boxOf(agent.id), principals.resolve(identity).id)) {
        log(`refused stop: ${identity} is not in ${registry.boxOf(agent.id).name}`);
        return "refused";
      }
      orchestrator.policy.stop(agent.id);
      return "stopped";
    },
    board: {
      admit:(taskId,messageId,text,identity,requestOf)=>{const task=orchestrator.tasks?.get(taskId);if(!task?.assigneeId)throw new Error("No agent admitted to this request");const prepared=orchestrator.tasks!.workRoots.prepare(task.assigneeId,{id:messageId,requestOf,text,fromId:"user",fromName:identity,principalId:principals.resolve(identity).id,conversation:task.conversation,steerable:false,taskBinding:{taskId,role:"executor"},priority:false,receivedAt:new Date().toISOString()},orchestrator.bus.workAttention!);if(prepared.message.work)orchestrator.bus.workAttention!.settle(prepared.message.work,"waiting","Awaiting channel dispatch","execution");},
      open: input => {
        const tasks = orchestrator.tasks;
        if (tasks === undefined) return undefined;
        let assigneeId: string | undefined;
        try {
          assigneeId = input.agentName !== undefined ? registry.resolve(input.agentName).id : undefined;
        } catch {
          // The unknown-agent error is thrown (and relayed) by ask; the board entry
          // simply goes unassigned.
        }
          const reviewerId = registry
          .list()
          .find(
            candidate =>
              candidate.id !== assigneeId &&
              /review/i.test(candidate.profile.title ?? "")
          )?.id;
        const task = tasks.create({
          durable:true, title: input.title,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.sourceMessageId !== undefined ? { sourceMessageId: input.sourceMessageId } : {}),
          requester: principals.resolve(input.identity).id, origin: {kind:"user"},
          ...(assigneeId !== undefined ? { assigneeId } : {}),
          ...(reviewerId !== undefined ? { reviewerId } : {}),
          conversation: conversationIdFor(input.threadKey ?? input.chatKey),
          ...(orchestrator.policy.rulesHash() !== undefined ? { mandate: { rulesHash: orchestrator.policy.rulesHash()! } } : {}),
        });
        return task?.id;
      },
      // The mandate check before a wake (INV-1457): stale is audited and shown to its person.
      revalidate: (taskId, identity) => {
        const tasks = orchestrator.tasks;
        if (tasks === undefined) return { status: "unknown" };
        const by = principals.resolve(identity).id;
        const result = tasks.revalidate(taskId, by, mandateWorld());
        if (result.status === "stale") orchestrator.policy.notifyMandateStale(taskId, by, result.reasons ?? []);
        return result;
      },
      withdraw: (taskId, identity) => { orchestrator.tasks?.withdraw(taskId, principals.resolve(identity).id, "stopped from the chat"); },
      // A thread's follow-ups belong to the task asked for there (INV-1462); the message is noted on it so a hand-back is once.
      ownerOf: (threadKey, messageId) => {
        const task = ownerOf(orchestrator.tasks?.list() ?? [], conversationIdFor(threadKey));
        if (task === undefined) return undefined;
        orchestrator.tasks?.followUpDelivered(task.id, messageId);
        const theirs = task.assigneeId === undefined ? undefined : registry.tryGet(task.assigneeId); // the follow-up is the task's agent's, not whoever answers the writer (INV-2221)
        return { taskId: task.id, title: task.title, ...(theirs !== undefined ? { agent: { id: theirs.id, name: theirs.profile.name } } : {}) };
      },
      handedBack: taskId => orchestrator.tasks?.get(taskId)?.followUp?.handedBack?.reason,
      // "看板": the room's plate right now, grouped by what a person does about each
      // state. All lookups — see board-view.ts.
      show: chatKey => boardView(tasksOfChat(chatKey), displayName, taskUrl),
      // "定时": what runs by itself. The room's own automations first, because that is
      // what the person asking is responsible for; the rest are named without detail so
      // they know the machine is busy elsewhere rather than idle.
      schedules: async chatKey => {
        const all = await orchestrator.scheduler.status();
        if (all.length === 0) return NO_SCHEDULES;
        const armed = process.env.AGENTBOX_SCHEDULER !== "0";
        const here = all.filter(entry => entry.deliver === chatKey);
        const elsewhere = all.filter(entry => entry.deliver !== chatKey);
        const lines = [armed ? "自动运行的任务:" : `自动运行的任务:\n${SCHEDULES_DISARMED}`];
        for (const entry of [...here, ...elsewhere]) {
          lines.push(scheduleLine({ ...entry, here: entry.deliver === chatKey }));
        }
        return lines.join("\n");
      },
      urlFor: taskUrl,
      started: taskId => {
        orchestrator.tasks?.update(taskId, { status: "doing" }, "channel");
      },
      // Authorized channel acceptance uses the same delivery command as Web and Tasks.
      accept: (taskId, identity) => {
        const task = orchestrator.tasks?.get(taskId);
        if (task === undefined) return "unknown";
        if (task.status !== "review") return "not_review";
        const by = principals.resolve(identity).id;
        const updated = orchestrator.tasks?.deliveryCommand(taskId, "accept", by, { note: "验收通过" });
        return updated?.task.status === "done" ? "done" : "not_review";
      },
      stillWorking: (taskId, note) => { orchestrator.tasks?.update(taskId, { status: "doing", note }, "channel"); }, // A turn ended but a command runs on (INV-1461): doing until that job's wake finishes it.
      closed: (taskId, outcome, note) => {
        // A turn ending is not the work being done: the success path asks the board what that means. A
        // failure is recorded as-is. Only review and done have card words; other board states are not guessed at.
        if (outcome === "done") {
          const settled = orchestrator.tasks?.turnFinished(taskId);
          return settled?.task.status === "review" ? "review" : "done";
        }
        orchestrator.tasks?.update(
          taskId,
          { status: "blocked", note: `failed: ${note ?? "unknown"}` },
          "channel"
        );
        return "failed";
      },
    },
    // A chat's inbox, outbox and named files, on the box of the agent it is for and never one its sender may not enter (INV-2261, INV-2303, chat-files.ts).
    ...chatFiles({ boxOf: chatBoxOf, workRoot: workRootOf, log, mayEnter: (box, identity) => mayEnterBox(box, principals.resolve(identity).id) }),
    // The desktop as it is right now, for "屏幕" and for the finished-task poster.
    // Captured with the agent's own owner token, the same proof a turn presents; an
    // agent whose desktop never started answers undefined and the chat is told so.
    screenshot: async agentName => {
      const agent =
        agentName !== undefined ? registry.resolve(agentName) : undefined;
      if (agent === undefined) return undefined;
      const client = orchestrator.boxClient(agent.id);
      if (client === undefined) return undefined;
      const result = await client.computer([{ action: "screenshot" }], {
        display: registry.displayIndexFor(agent.id),
        owner: registry.boxOwnerTokenFor(agent.id),
      });
      return result.screenshot;
    },
    // What a queued acknowledgement says: the running turn counts as one ahead, plus
    // whatever is already waiting in this chat's lane. An unknown agent name answers
    // zero — the ask that follows throws the message worth relaying.
    // The commands this agent let go of in this conversation that still run (INV-1461).
    openJobs: (agentName, conversationKey) => {
      let agent: { id: string } | undefined;
      try { agent = agentName !== undefined ? registry.resolve(agentName) : undefined; } catch { return []; }
      return agent === undefined ? [] : orchestrator.jobWatch.openJobs(agent.id, conversationIdFor(conversationKey)).map(job => `${job.jobId}: ${job.command.slice(0, 80)}`);
    },
    ahead: (agentName, chatKey) => {
      try {
        const agent = agentName !== undefined ? registry.resolve(agentName) : undefined;
        if (agent === undefined) return 0;
        const conversation = conversationIdFor(chatKey);
        return (orchestrator.bus.isActive(agent.id, conversation) ? 1 : 0) + orchestrator.bus.queuedCount(agent.id, conversation);
      } catch {
        return 0;
      }
    },
  });

  // A task landing on blocked speaks in the chat it came from, now — a blocked row
  // waiting for tomorrow's digest is how work quietly stops. Once per landing: repeat
  // updates while blocked stay quiet, and leaving blocked re-arms the announcement.
  {
    const blockedAnnounced = new Set<string>();
    orchestrator.tasks?.onChange(task => {
      if (task.status !== "blocked") {
        blockedAnnounced.delete(task.id);
        return;
      }
      if (blockedAnnounced.has(task.id)) return;
      blockedAnnounced.add(task.id);
      const line = blockedAnnouncement(task);
      if (line === undefined) return;
      const chatKey = task.conversation === undefined ? undefined : conversations.chatKeyFor(task.conversation);
      // No chat asked for this work: its agent's own person is told, in words (INV-2221).
      if (chatKey === undefined) { if (task.assigneeId !== undefined) void reach.tellOwner(task.assigneeId, line, { about: `board: ${task.id} ${task.status}`, exempt: true }); return; }
      // A blocker with answers to choose from is a question card, not a line: the person
      // taps one and the answer lands back in the room the task came from.
      const last = task.history.at(-1);
      if (last?.options !== undefined && last.options.length > 0 && last.note !== undefined) {
        const asker = last.by;
        let agentName = asker;
        try {
          agentName = registry.resolve(asker).profile.name;
        } catch {
          // Not an agent: the name is whatever moved it.
        }
        const question = askOf(task) !== undefined ? line : `${task.id}「${task.title}」卡住了：${last.note}`; // the member's own request, as the card shows it (INV-1923)
        void channels.pushQuestionToChat(chatKey, { agentName, question, options: last.options }, { kind: "attention", ref: task.id, question });
        return;
      }
      void channels.pushToChat(chatKey, line, { kind: "notice", about: `board: ${task.id} ${task.status}` });
    });
  }

  // The chat card follows the board, wherever the board was moved from — the web, an
  // audit, an acceptance typed later, the restart settlement. Deferred one tick so a
  // change made inside a channel request lets that request's own card write (which has
  // the fresher in-flight state) land first, making this the no-op it should be.
  orchestrator.tasks?.onChange(task => {
    setImmediate(() => {
      const status =
        task.status === "open"
          ? ("queued" as const)
          : task.status === "doing"
            ? ("working" as const)
            : task.status === "review"
              ? ("review" as const)
              : task.status === "done"
                ? ("done" as const)
                : undefined;
      if (status !== undefined) channels.syncTaskCard(task.id, status);
    });
  });
    // Doors come from the channel records (docs/22 §7 item 2), loaded once at the
    // top of this function so identity links could be stamped from them. The
    // grandfathered rows — id equal to type — behave exactly like the env
    // singletons they replace: same names, same prefixes, same credentials from
    // the same env pairs. A row whose id is *not* its type is a genuine second
    // instance, and starting it before the prefix parameterization of item 3
    // would run two adapters minting the same `feishu:` namespace — refused
    // loudly instead.
    // One document reader per Feishu door with an app (INV-871), filled in the loop below.
    const docReaders = new Map<string, DocReader>();
    const tailmsgDoorDeps = { home: agentboxHome(), log, agentKnown: (name: string) => { try { registry.resolve(name); return true; } catch { return false; } } };
    orchestrator.docReaderFor = conversation => docReaderForChat(conversations.chatKeyFor(conversation), docReaders, "feishu");
    for (const record of channelRecords) {
      if (record.id !== record.type && record.type === "telegram") {
        // Feishu and DingTalk are prefix-parameterized (docs/22 §7 item 3);
        // Telegram still hardcodes its namespace, so a second door of that type
        // would mint colliding identities. Refused until it gets the same treatment.
        log(
          `channel ${record.id}: a second ${record.type} door needs prefix ` +
            `parameterization (docs/22 §7 item 3); not started`
        );
        continue;
      }
      if (record.type === "tailmsg") {
        channels.register(tailmsgDoorFromRecord(record, tailmsgDoorDeps), true, STARTING);
      } else if (record.type === "telegram") {
        const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
        channels.register(
          new TelegramChannel(telegramToken ?? "", line => log(line)),
          telegramToken !== undefined,
          telegramToken !== undefined ? STARTING : needsEnv("TELEGRAM_BOT_TOKEN")
        );
      } else if (record.type === "feishu") {
        // Credentials come from env names derived from the record id — one rule
        // for every door: `feishu` reads FEISHU_APP_ID exactly as it always has,
        // `feishu-work` reads FEISHU_WORK_APP_ID. Where credentials ultimately
        // live is the docs/15 decision; this only names them.
        const envBase = record.id.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
        const feishuId = process.env[`${envBase}_APP_ID`];
        const feishuSecret = process.env[`${envBase}_APP_SECRET`];
        const feishuDoor = new FeishuChannel(
          feishuId ?? "",
          feishuSecret ?? "",
          line => log(line),
          ingress,
          record.id,
          sentRoots
        );
        // R37 option: whether this door's agent may approve in-meeting remote control.
        feishuDoor.meetingRemoteControl = record.meetingRemoteControl === true;
        // The floor for the catch-up sweep: the last thing this door is recorded as
        // having received. Read at sweep time, not captured now, so it reflects
        // everything that arrived before this reconnect.
        feishuDoor.lastInboundAt = () => lastInboundFor(record.id);
        feishuDoor.alreadyHandled = handledAlready;
        feishuDoor.recentThreads = () => recentThreadsFor(record.id);
        channels.register(
          feishuDoor,
          feishuId !== undefined && feishuSecret !== undefined,
          feishuId !== undefined && feishuSecret !== undefined
            ? STARTING
            : needsEnv(`${envBase}_APP_ID`, `${envBase}_APP_SECRET`)
        );
        // The same identity, reading documents: a pasted docx/wiki link becomes readable
        // the moment a Feishu app exists. R34's near half — the credential never moves.
        // Every door with an app gets a reader, and every app is tried in turn whichever door a
        // link arrived through (INV-871, `docReaderForChat`): docs/22 §3's door-independent
        // reach, which one grandfathered app alone could not give across two tenants.
        if (feishuId !== undefined && feishuSecret !== undefined) {
          const reader = new FeishuDocReader(feishuId, feishuSecret);
          docReaders.set(record.id, reader);
          if (record.id === "feishu") orchestrator.docReader = reader;
        }
      } else {
        // Same one-rule env derivation as feishu: the grandfathered door's base is
        // DINGTALK, so DINGTALK_CLIENT_ID reads exactly as it always has, and a
        // second door named dingtalk-work reads DINGTALK_WORK_CLIENT_ID.
        const base = channelEnvBase(record.id);
        const dingId = process.env[`${base}_CLIENT_ID`];
        const dingSecret = process.env[`${base}_CLIENT_SECRET`];
        const dingCardTemplate = process.env[`${base}_CARD_TEMPLATE_ID`];
        const dingTaskCardTemplate = process.env[`${base}_TASK_CARD_TEMPLATE_ID`];
        const dingDoor = new DingTalkChannel(
            dingId ?? "",
            dingSecret ?? "",
            line => log(line),
            ingress,
            // Optional: turns button approvals on. Without it DingTalk runs the
            // text-verb path, same as before cards existed.
            dingCardTemplate !== undefined && dingCardTemplate !== "" ? dingCardTemplate : undefined,
            // Optional: turns task progress cards on. Without it long tasks are
            // acknowledged with the plain line, same as before cards existed.
            dingTaskCardTemplate !== undefined && dingTaskCardTemplate !== ""
              ? dingTaskCardTemplate
              : undefined,
            record.id
          );
        dingDoor.alreadyHandled = handledAlready;
        channels.register(
          dingDoor,
          dingId !== undefined && dingSecret !== undefined,
          dingId !== undefined && dingSecret !== undefined
            ? STARTING
            : needsEnv(`${base}_CLIENT_ID`, `${base}_CLIENT_SECRET`)
        );
      }
    }
  chats = channels; orchestrator.scheduler.idleExplain = (routines, days) => void explainIdlePause({ followUps, push: (chatKey, text) => channels.tryPushToChat(chatKey, text, { kind: "notice", about: "routines paused: nobody is writing" }), log }, routines, days); orchestrator.outboxDrafts.connect({ chatFor: draft => chatTarget(draft, { canSend: key => channels.adapterFor(key)?.sendToChat !== undefined, chatOf: conversation => conversations.chatKeyFor(conversation) }), deliver: (draft, chatKey) => channels.tryPushToChat(chatKey, draft.body, { kind: "draft", id: draft.id }).then(result => ({ delivered: result.delivered, ...(result.why !== undefined ? { detail: result.why } : {}) })), tell: (agentId, conversation, text, work) => { orchestrator.bus.deliverSystem(agentId, text, conversation,work?.id); }, note: (taskId, text) => { orchestrator.tasks?.update(taskId, { note: text }, "outbox"); }, log }); // an answered Outbox draft is carried, noted and told (INV-1739)
  channels.start();
  // What was still on its way when the process last stopped goes again (INV-1460).
  void outboxSender.resume(chatKey => { const door = channels.adapterFor(chatKey); return door?.sendToChat === undefined ? undefined : { sendToChat: (key, text) => door.sendToChat!(key, text) }; })
    .then(resumed => { if (resumed > 0) log(`outbox: ${resumed} pending message(s) queued for recovery checks after the restart`); });

  // Recovery checks the original request and durable disposition before any automatic send.
  const settleOwed = async () => { try { await replyRecovery.sweep(); } catch (error) { log(`reply recovery held: ${error instanceof Error ? error.message : String(error)}`); } };
  const owedSweep = setInterval(() => { if (deliveries.pending().length > 0) void settleOwed(); }, 20_000); // Cheap when the book is clear.
  owedSweep.unref?.();
  void (async () => {
    await settleOwed();

    // Whatever is still owed had no answer to recover — the turn never got far enough.
    // Those are the ones the person has to be told about, because there is nothing to
    // hand over and re-running may repeat work that already had effects.
    if (orchestrator.tasks !== undefined) {
      const rescued = rescueStuck(orchestrator.tasks, new Set());
      for (const stuck of rescued) {
        log(`rescued ${stuck.task.id}: ${stuck.task.title}`);
        const message = rescueMessage(stuck);
        broadcast({ type: "error", taskId: stuck.task.id, message });
        // A task carries a *conversation id* — the chatKey with every unsafe character
        // flattened to `-` — and `pushToChat` finds its adapter by the `feishu:` prefix.
        // `feishu-oc_…` never matched, so every rescue notice this code exists to send
        // was routed nowhere, and `.catch(() => {})` swallowed the miss. The directory is
        // the way back; a thread from before it exists has no route and says so rather
        // than failing quietly.
        if (stuck.conversation === undefined) continue;
        const chatKey = conversations.chatKeyFor(stuck.conversation);
        if (chatKey === undefined) {
          log(`rescued ${stuck.task.id} but cannot reach ${stuck.conversation}: no chat recorded`);
          continue;
        }
        void channels.pushToChat(chatKey, message, { kind: "notice", about: `rescued ${stuck.task.id}` }).catch((error: unknown) => {
          // Not swallowed: this notice exists so an interrupted request is not lost, and losing it silently is the same failure.
          log(`rescued ${stuck.task.id} but could not tell ${chatKey}: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
    }
  })();

  // The standing digests: checked a few times an hour, sent once per chat per day; the sent-marker is in memory,
  // so the one failure mode is a duplicate digest after a restart in the same hour — the cheap side of that trade.
  const digestsSent = new Map<string, string>();
  const digestTimer = setInterval(() => {
    const configured = loadConfig().digests ?? {};
    const now = new Date();
    const today = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    for (const [chatKey, hour] of Object.entries(configured)) {
      if (now.getHours() !== hour || digestsSent.get(chatKey) === today) continue;
      digestsSent.set(chatKey, today);
      const held = pushBudget.heldFor(chatKey); // held pushes ride in the briefing the chat already has (INV-1576)
      void channels.tryPushToChat(chatKey, [digestFor(chatKey), heldSection(held, displayName)].filter(Boolean).join("\n\n"), { kind: "notice", about: "daily digest" }).then(result => { if (result.delivered) pushBudget.release(chatKey, held.length); });
    }
    // A chat without a briefing gets its held pushes once, early evening; a failed send keeps them held for the next tick.
    for (const chatKey of pushBudget.heldChats()) {
      if (chatKey in configured || now.getHours() !== DIGEST_HOUR || digestsSent.get(`held:${chatKey}`) === today) continue;
      digestsSent.set(`held:${chatKey}`, today);
      const held = pushBudget.heldFor(chatKey);
      void channels.tryPushToChat(chatKey, heldSection(held, displayName), { kind: "notice", about: "held updates" }).then(result => { if (result.delivered) pushBudget.release(chatKey, held.length); else digestsSent.delete(`held:${chatKey}`); });
    }
  }, 10 * 60_000);
  digestTimer.unref?.();

  // Work that came back and was never picked up again.
  //
  // The rescue above runs once, at startup, and moves an interrupted task back to `open`
  // with a note saying why. Nothing reads the board after that. A request interrupted by
  // a restart sat `open` for a day with its note intact and nobody — person or agent —
  // ever looked: the record was correct and unread, which is the same outcome as no
  // record. Every other check here asks a question on a schedule; this is the board's.
  //
  // Only tasks the restart itself reopened, and only once each: an `open` task is the
  // ordinary state of a backlog, and a daily complaint about one is how a person learns
  // to ignore the surface.
  const abandonedTold = new Set<string>();
  const abandonedTimer = setInterval(() => {
    const stale = (orchestrator.tasks?.list() ?? []).filter(
      task =>
        task.status === "open" &&
        !abandonedTold.has(task.id) &&
        task.history.some(entry => entry.by === "restart")
    );
    for (const task of stale) {
      abandonedTold.add(task.id);
      const since = task.history.find(entry => entry.by === "restart")?.at ?? task.createdAt;
      log(`${task.id} has been waiting since ${since}, reopened by a restart: ${task.title}`);
    }
  }, 30 * 60_000);
  abandonedTimer.unref();

  // Is anything still listening? A channel said "connected" once and ninety minutes later
  // had no socket at all, having logged nothing in between — and because the ingress
  // ledger correctly recorded that nothing had arrived, the records were indistinguishable
  // from a quiet afternoon. This is the signal that was missing.
  //
  // Said once per transition, not once per check: a warning repeated every ten minutes is
  // one people filter out, including on the occasion it is true.
  const channelState = new Map<string, string>();
  // Expired questions, once a minute: answered means the person spoke in that
  // conversation after the ask (the transcript says); otherwise the agent is woken with
  // the default or the skip, the chat hears one line, and the ledger keeps the verdict.
  const questionTimer = setInterval(() => { for (const stale of staleApprovals(openTurnsOf(orchestrator.turns, orchestrator.steps), orchestrator.policy.pending(), Date.now())) if (orchestrator.policy.deny(stale.id, "host", stale.reason, "approval-expired")) log(`approval ${stale.id.slice(0, 8)} (${stale.agentName}) expired: ${stale.reason}`); // nothing waits on it, or it waited a day (INV-1622)
    // Consulted only for a question nobody was named in: a page question, answered by
    // whoever is at the page. Everything asked of a person is settled by that person
    // speaking, which the door reports as it happens (INV-533).
    const answeredSince = (q: { agentId: string; conversation: string; askedAt: number }): boolean => {
      if (!registry.has(q.agentId)) return true;
      const entries = registry.readTranscript(q.agentId, q.conversation === "main" ? undefined : q.conversation) as { role?: string; kind?: string; text?: unknown; at?: string }[];
      return entries.some(entry => entry.role === "user" && entry.kind === undefined && typeof entry.text === "string" && entry.at !== undefined && Date.parse(entry.at) > q.askedAt);
    };
    for (const expiry of questions.sweep(answeredSince)) {
      if (expiry.verdict === "answered" || expiry.verdict === "superseded") continue;
      const { question } = expiry;
      log(`question: ${question.agentName}'s "${question.question.slice(0, 60)}" expired unanswered → ${expiry.verdict}`);

      // Back to the room that asked, never "whoever drove this agent last" (INV-530); a web question has no room.
      const askedIn = question.conversation === "main" ? undefined : conversations.chatKeyFor(question.conversation);
      // Said whatever the budget is: the host reporting what it did on somebody's behalf (docs/51); still counted.
      if (askedIn !== undefined) void chats?.pushToChat(askedIn, expiry.toChat, { kind: "notice", about: `question ${question.id} expired` }).then(() => followUps.record(askedIn)).catch((error: unknown) => log(`question: could not tell ${askedIn} (${error instanceof Error ? error.message : String(error)})`));
      else if (question.conversation !== "main") log(`question: expired in ${question.conversation} but no chat is recorded for it; the ledger has it`);
      broadcast({ type: "question_expired", agentId: question.agentId, agentName: question.agentName, question: question.question, verdict: expiry.verdict });
      // What the host did on a person's behalf, recorded where it can be asked about
      // later (INV-551): the default it took, or that it decided without one.
      orchestrator.receipts.write({
        at: new Date().toISOString(),
        by: question.agentId,
        byName: question.agentName,
        subject: `question:${question.id}`,
        decision: expiry.verdict === "default" ? `took the stated default: ${question.fallback}` : "decided without an answer and said which way",
        because: `no reply from ${question.asker ?? "the conversation"} before the window closed`,
        evidence: [`conversation:${question.conversation}`, `asked:${new Date(question.askedAt).toISOString()}`],
        conversation: question.conversation,
      });
      void orchestrator
        .prompt(question.agentId, expiry.cue, undefined, { conversation: question.conversation, steerable: false, lane: "background", synthetic: true, origin: "host:questions", work: question.work })
        .catch(error => log(`question: could not wake ${question.agentName} after expiry (${error instanceof Error ? error.message : String(error)})`));
    }
  }, 60_000);
  questionTimer.unref();
  // The board's ageing (INV-527) and close proposals (INV-529), hourly: overdue or idle
  // tasks nudge their requester where the task lives, twice, then are archived; a close
  // nobody objected to in time closes. Each event is one line where the task came from.
  const boardTimer = setInterval(() => {
    const board = orchestrator.tasks; for (const line of orchestrator.settleReviews()) log(`tasks: ${line}`); // quietly: the end of asking is not news for the room (INV-1904)
    if (board === undefined) return;
    // One message per room per sweep, inside the room's budget for the day (INV-535).
    // Four rails each speaking for itself is how a person ends up with twenty notices
    // and reads none: an ask can wait, an act cannot, and both travel together.
    const byRoom = new Map<string, FollowUpItem[]>();
    const reasons = new Map<string, "overdue" | "idle">();
    for (const event of [...board.age(), ...board.settleCloseProposals()]) {
      log(`tasks: ${event.text}`);
      broadcast({ type: "task_aging", taskId: event.task.id, title: event.task.title, kind: event.kind, text: event.text });
      // A task carries a *conversation id*, not a chatKey — the same distinction that
      // routed every rescue notice nowhere until the directory was consulted (above).
      // A nudge counts only once the push lands (INV-530): a room we cannot reach has not
      // been asked anything, and cannot be said to have not answered.
      const conversation = event.task.conversation;
      if (event.kind === "nudge") reasons.set(event.task.id, event.reason);
      if (conversation === undefined || conversation === "main") {
        if (event.kind === "nudge") board.recordNudge(event.task.id, event.reason);
        continue;
      }
      const room = byRoom.get(conversation) ?? [];
      room.push({ kind: event.kind === "nudge" ? "ask" : "act", text: event.text, ref: event.task.id });
      byRoom.set(conversation, room);
    }
    for (const [conversation, items] of byRoom) {
      const chatKey = conversations.chatKeyFor(conversation);
      if (chatKey === undefined || chats === undefined) {
        log(`tasks: ${items.length} notice(s) for ${conversation} have no chat to go to; not counted`);
        continue;
      }
      const message = followUps.compose(chatKey, items);
      if (message === undefined || message.text === "") {
        if ((message?.held.length ?? 0) > 0) log(`tasks: ${message!.held.length} nudge(s) for ${chatKey} held: today's follow-ups are spent`);
        continue;
      }
      const target = chats;
      followUps.reserve(chatKey);
      void target.tryPushToChat(chatKey, message.text, { kind: "notice", about: "follow-up sweep" }).finally(() => followUps.release(chatKey)).then(result => {
        if (!result.delivered) {
          log(`tasks: ${chatKey} was not told (${result.why ?? "no reason given"}); nothing counted`);
          return;
        }
        followUps.record(chatKey);
        for (const id of message.sent) {
          const reason = reasons.get(id);
          if (reason !== undefined) board.recordNudge(id, reason);
        }
      });
    }
  }, 3_600_000);
  boardTimer.unref(); setImmediate(() => { for (const line of orchestrator.settleReviews()) log(`tasks: ${line}`); }); // and once at start, for reviews older than the rule

  /**
   * Questions people put to our agents on a work item (INV-553, docs/54 §A).
   *
   * Off unless `config.involute` names agents, because it needs one credential per agent
   * and a person on the other side who can be answered. Polling rather than a webhook:
   * this machine has no inbound port on most networks, and the ledger over there is the
   * same one either way.
   */
  const externalEnabled = (id: string) => !orchestrator.governance.revoked(resourceKey("external", id)); const involuteConfig = loadConfig().involute;
  /** Questions to our agents that nobody answered, for the attention page (INV-556 A4). */
  const involuteUnanswered: { work: string; agent: string; detail: string }[] = [];
  const involuteConsumer =
    involuteConfig === undefined || involuteConfig.agents.length === 0
      ? undefined
      : new InvoluteConsumer({
          agents: () =>
            involuteConfig.agents.flatMap(entry => {
              const agent = registry.tryGet(entry.agentId);
              // The credential is resolved per poll, not held: a revoked secret stops
              // working on the next pass rather than at the next restart.
              const token = vault.resolve(entry.secretId, { agentId: entry.agentId, agentName: agent?.profile.name ?? entry.handle, scopeGrants: true });
              if (agent === undefined || token === undefined || !externalEnabled(entry.agentId)) return [];
              return [
                {
                  agentId: agent.id,
                  agentName: agent.profile.name,
                  handle: entry.handle,
                  call: (tool: string, args: Record<string, unknown>) => involuteCall(involuteConfig.url, token, tool, args),
                },
              ];
            }),
          runTurn: async input => {
            if (!externalEnabled(input.agentId)) throw Error("This external entry was disabled by the operator.");
            const before = registry.readTranscript(input.agentId, input.conversation).length;
            await orchestrator.prompt(input.agentId, input.prompt, undefined, {
              conversation: input.conversation,
              steerable: false,
              lane: "background",
              synthetic: true, // model-text: involute
            });
            await orchestrator.settle();
            return orchestrator.replySince(input.agentId, before, input.conversation);
          },
          // Who may ask (INV-575, docs/54 §3.6): the actor over there resolves to a person
          // here through the roster — `involute:<actorId>` is one more identity a Principal
          // holds — and then the ordinary two questions apply: driver or above, and a member
          // of the box the agent lives in. The old `askers` list is consulted only for an
          // actor nobody has linked, and the log names which rule spoke.
          mayAnswer: ({ agentId, requestedByActorId }) => {
            const verdict = mayAnswerFrom(
              {
                resolve: identity => principals.resolve(identity),
                isKnown: identity => principals.isKnown(identity),
                boxOf: id => registry.boxOf(id),
                ...(involuteConfig.askers !== undefined ? { askers: involuteConfig.askers } : {}),
              },
              { agentId, requestedByActorId }
            );
            if (verdict.ok) {
              log(`involute: ${verdict.who} may ask ${registry.tryGet(agentId)?.profile.name ?? agentId} (by ${verdict.via === "principal" ? "the roster" : "the transitional askers list"})`);
              return { ok: true };
            }
            return verdict;
          },
          askedBack: ({ agentId, conversation }) => questions.list().some(open => open.agentId === agentId && open.conversation === conversation),
          // How many questions an agent takes at once before it turns the next one down in
          // words (INV-554). `mayAfford` is left unset on purpose: the ceiling it would ask
          // lives at the relay and arrives with INV-580 — a gate wired to a number nobody
          // sets would refuse nothing while looking like it refused something.
          capacity: involuteConfig.capacity ?? 8,
          // Who answers when one of ours cannot (INV-556). An agent here stands in under its
          // own name; anything else is a person to go and ask.
          successorFor: handle => parseSuccessor(involuteConfig.agents.find(entry => entry.handle === handle)?.successor),
          // An agent whose record is gone cannot take a turn, and a request is not claimed in
          // its name: claiming says "I am doing this".
          canRun: agentId => registry.tryGet(agentId) !== undefined && externalEnabled(agentId),
          // What was written down about this item when the decisions were made (INV-551).
          receiptsFor: subject => describeReceipts(orchestrator.receipts.forSubject(subject)),
          log: line => log(line),
        });
  const involuteTimer =
    involuteConsumer === undefined
      ? undefined
      : setInterval(() => {
          void involuteConsumer
            .poll()
            .then(outcome => {
              // A queue nobody can see is indistinguishable from being ignored, which is the
              // complaint the queue exists to prevent.
              for (const line of describeQueues(outcome.queues)) log(`involute: ${line}`);
              // Questions nobody answered stay on the attention page until they are dealt
              // with — a failure in a log line scrolls away, and this one has a person on
              // the other end of it (INV-556 A4).
              for (const entry of outcome.unanswered) {
                if (involuteUnanswered.some(known => known.work === entry.work && known.agent === entry.agent)) continue;
                involuteUnanswered.push({ work: entry.work, agent: entry.agent, detail: entry.detail });
                log(`involute: ${entry.detail}`);
              }
              while (involuteUnanswered.length > 50) involuteUnanswered.shift();
            })
            .catch((error: unknown) => log(`involute: poll failed — ${error instanceof Error ? error.message : String(error)}`));
        }, (involuteConfig?.pollSeconds ?? 60) * 1000);
  involuteTimer?.unref();
  // The organisation's knowledge goes stale when its evidence does (INV-1731): tasks and documents read as asked, cited Involute items read by id with the first Involute agent's credential — evidence, never a search an agent holds.
  watchOrgEvidence(orchestrator.orgKnowledge, { task: id => orchestrator.tasks?.get(id), doc: docsReaderAt(PACKAGE_DOCS_DIR, log), ...(involuteConfig?.agents[0] !== undefined ? { inv: involuteStateReader((tool, args) => { const entry = involuteConfig.agents[0]!; const token = vault.resolve(entry.secretId, { agentId: entry.agentId, agentName: registry.tryGet(entry.agentId)?.profile.name ?? entry.handle, scopeGrants: true }); if (token === undefined) return Promise.reject(new Error("the Involute credential is not in the vault")); return involuteCall(involuteConfig.url, token, tool, args); }) } : {}) }, log);
  if (involuteConsumer !== undefined) log(`involute: answering for ${involuteConfig?.agents.map(a => `@${a.handle}`).join(", ")} every ${involuteConfig?.pollSeconds ?? 60}s`);

  const livenessTimer = setInterval(() => {
    void (async () => {
      // Repair before report. The health check tells an operator that a socket looks
      // dead; the sweep asks the vendor what that socket missed and answers it — which
      // is the part a person waiting for a reply actually cares about, and the part
      // that must not wait for somebody to read a log line. On the same timer because
      // a door that is receiving normally sweeps nothing: the floor is the last
      // arrival, and everything since it has already been handled.
      await channels.sweep().catch(() => {
        // Already logged per door; a second line here would be noise.
      });
      for (const health of await channels.health().catch(() => [])) {
        const channel = health.detail.split(/[\s:]/)[0] ?? "channel";
        if (channelState.get(channel) === health.state) continue;
        channelState.set(channel, health.state);
        if (health.state !== "ok") log(`channel health: ${health.detail}`);
        else log(`channel health: ${channel} is answering again`);
        // Repair, not advice: "restart to rule out a dead socket" sat in the log for
        // eighteen hours with nobody to read it (2026-09-13). A door whose account
        // answers but whose socket has been silent for hours gets its socket rebuilt,
        // once per suspect episode, and the next sweep replays what it missed.
        if (health.state === "suspect" && channels.reconnect(channel, "silent for hours while the account answers")) {
          log(`channel health: ${channel}: socket rebuilt to rule out a dead connection`);
        }
      }
    })();
    // Five minutes, not ten: measured on 2026-09-05, a message sat unanswered fourteen minutes
    // after the laptop woke because the socket that died overnight still said "connected";
    // one sweep is one chat listing per door, which is nothing.
  }, 5 * 60_000);
  livenessTimer.unref();

  /**
   * The collector that notices a box which is up and stuck, with nobody watching (INV-135).
   *
   * The health surface we had told an operator who opened the page; a box that wedges at
   * 02:00 was found at 09:00 (docs/47). This asks every connected box the cheapest
   * question there is, on its own timer, and says something when the answer stops coming
   * — once when it becomes true, once when it is over, and never in between.
   */
  const wedgeStates = new Map<string, "ok" | "slow" | "wedged" | "quiet">();
  const wedgeTimer = setInterval(() => {
    void (async () => {
      await orchestrator.probeBoxes().catch(() => {
        // Probing is the thing that must not take the server down with it.
      });
      for (const verdict of orchestrator.wedge.changed(wedgeStates)) {
        log(`box health: ${verdict.detail}`);
        broadcast({ type: "error", boxId: verdict.boxId, message: verdict.detail });
        // An act, not an ask (INV-535): the host is reporting what it found, so it is
        // said whatever the day's budget is — and to the people who can restart a box.
        if (verdict.state === "wedged") {
          orchestrator.receipts.write({
            at: new Date().toISOString(),
            by: "host",
            subject: `box:${verdict.boxId}`,
            decision: `reported ${verdict.name} as wedged`,
            because: `asked and unanswered for ${Math.round(verdict.silentFor / 60_000)} minutes while its client was still connected`,
          });
          for (const { adapter, identity } of adminRecipients(principals.list())) {
            void channels.push(adapter, identity, verdict.detail);
          }
        }
      }
    })();
  }, 60_000);
  wedgeTimer.unref();

  const boxUpdate = new BoxUpdateService({ activeTurns: () => orchestrator.bus.activeAgentIds().filter(id => registry.tryGet(id) !== undefined && registry.boxOf(id).id === registry.box.id).length, reconnect: async () => { box = await orchestrator.connectBox(); }, broadcast: (line, done) => broadcast({ type: "box_setup", line, ...(done !== undefined ? { done: true, ok: done.ok } : {}) }), log });
  probeKeeper = new ProbeKeeper({ nameOf: id => registry.tryGet(id)?.profile.name ?? id, isPaused: id => agentPauses.pauseOf(id) !== undefined, pause: (id, why) => agentPauses.pause(id, "LumenBox (boundary probes)", why), log, notify: text => { broadcast({ type: "error", boxId: registry.box.id, message: text }); for (const { adapter, identity } of adminRecipients(principals.list())) void channels.push(adapter, identity, text); } }); // INV-1553
  providerRests.on(event => { const text = restNotice(event); log(text); broadcast({ type: "error", boxId: registry.box.id, message: text }); for (const { adapter, identity } of adminRecipients(principals.list())) void channels.push(adapter, identity, text); }); // once when a plan runs out, once when it is back (INV-1577)
  const agentPauses = new AgentPauses({ dirFor: id => registry.dirFor(id), wake: id => { void orchestrator.bus.wake(id); }, interrupt: (ids, why) => orchestrator.bus.interruptAgents(ids, why), box: id => orchestrator.boxFor(id), log, tell: async (id, text) => { void orchestrator.prompt(id, text, undefined, { lane: "user", synthetic: true, steerable: false }).catch(error => log(`resume: ${error instanceof Error ? error.message : String(error)}`)); }, receipt: (subject, decision, because) => orchestrator.receipts.write({ at: new Date().toISOString(), by: "host", subject, decision, because }) }); const spendLimits = new SpendLimits({ ledger: () => todaysRows(orchestrator.usage.since(0, Number.MAX_SAFE_INTEGER), new Date()), rates: () => configuredRates(), pause: (id, why) => agentPauses.pause(id, "LumenBox (spend limit)", why), resume: (id, by) => agentPauses.resume(id, by), isPaused: id => agentPauses.pauseOf(id) !== undefined, nameOf: id => registry.tryGet(id)?.profile.name ?? id, log, notify: text => { broadcast({ type: "error", boxId: registry.box.id, message: text }); for (const { adapter, identity } of adminRecipients(principals.list())) void channels.push(adapter, identity, text); } }, join(agentboxHome(), "spend-limits.jsonl")); orchestrator.spendLimits = spendLimits; setInterval(() => { void spendLimits.sweep().catch(error => log(`spend limits: ${error instanceof Error ? error.message : String(error)}`)); }, 60_000).unref(); // INV-1554 // model-text: pause-resume // INV-1615 orchestrator.questionsOpen = () => questions.list(); orchestrator.pausedForSpend = () => spendLimits.pausedForSpend(); orchestrator.personName = id => (principals.byId(id) ?? principals.resolve(id)).name; orchestrator.orgKnowledge.mode = () => boxRegistrationModeAt(principalsPath(), options.desktop === true); // the desktop app with no installation field is personal: it never writes L1 (INV-1726)
  orchestrator.orgKnowledge.isAdmin = id => id === undefined || principals.roleOf(id) === "admin"; orchestrator.orgKnowledge.notify = (owner, notice) => { const text = tr("org.unverified-notice", resolveLocale({}), { ...notice, by: principals.byId(notice.by)?.name ?? notice.by }); log(`organisation knowledge: told ${owner} that ${notice.id} was marked unverified`); for (const identity of principals.byId(owner)?.identities ?? []) { const adapter = identity.split(":")[0] ?? ""; if (adapter !== "" && adapter !== "web") void channels.push(adapter, identity, text); } }; // the roster says who is an Admin; an owner is told on their own channels (INV-1730) // the row's "waiting on you" readers (INV-1625); the person's name for the record (INV-1653)
  // The organisation's skill library, placed in every box (INV-2222, docs/109 §6); nothing on a personal installation.
  const orgSkills = startOrgSkills({ home: agentboxHome(), host: orchestrator, mode: () => boxRegistrationModeAt(principalsPath(), options.desktop === true), held: () => vault.heldValues(), log,
    nameOf: id => principals.byId(id)?.name ?? id, box: id => registry.boxById(id), resolve: id => principals.resolve(id).id, isAdmin: id => principals.roleOf(id) === "admin", mayEnter: mayEnterBox });
  if (!kubernetes) void boxUpdate.check();
  // The box's image against the one this app expects (INV-1538, docs/12 §6). Checked every ten minutes; admins are told once per
  // image, in their chats and on the attention page; the update itself is Settings → Boxes → Apply update, or "upgrade" in reply —
  // both run the one shared sequence in box-update.ts (wait for work in flight, recreate keeping the volumes, verify, go back).
  let upgradeToldAbout: string | undefined;
  const upgradeTimer = setInterval(() => {
    void (async () => {
      if (kubernetes) return;
      const state = await boxUpdate.check();
      if (state?.available !== true) { upgradeWaiting = undefined; return; } // updated since: "upgrade" has nothing to start
      if (upgradeToldAbout === state.expectedRef) return;
      upgradeToldAbout = state.expectedRef;
      upgradeWaiting = { image: state.expectedRef };
      const text = `Your box can be updated to ${state.expectedRef} (it runs ${state.runningRef ?? "an older image"}). Settings → Boxes → Apply update, or reply "${UPGRADE_WORD}". It waits for work in progress and keeps the box's files and browser logins.`;
      broadcast({ type: "error", boxId: registry.box.id, message: text });
      for (const { adapter, identity } of adminRecipients(principals.list())) void channels.push(adapter, identity, text);
      log(`box update available (${state.runningRef} -> ${state.expectedRef})`);
    })().catch(() => {}); // housekeeping is never why the server falls over
  }, 10 * 60_000);
  upgradeTimer.unref?.();

  orchestrator.policy.onApprovalRequested = approval => {
    announceApproval(approval);
    // Whoever asked from a phone is the person who can unblock this — and can now do
    // it with a one-word reply, without opening the app.
    channels.notifyApproval(
      approval.agentId,
      approval.id,
      approval.agentName,
      approval.description,
      approval.runLater !== undefined ? runLaterWords(approval.runLater) : approval.action, agentCaseText(approval.agentName, approval.why) // a file run later says who runs it (INV-1861); the agent's claim, labelled (INV-1651)
    );
  };

  // The box dying is exactly the event nobody is looking at the page for. A light
  // health probe, and only the ok→gone *transition* is announced — a box that stays
  // down does not deserve a notification a minute.
  // A demonstration that ended because the takeover lapsed, or the daemon stopped, had
  // no hand-back to start its teaching turn (INV-406). Once a minute, every box is asked.
  const teachWatch = setInterval(() => {
    void orchestrator.teachEverywhere().catch(error => log(`teach: ${error instanceof Error ? error.message : String(error)}`));
  }, 60_000);
  teachWatch.unref();

  // The local box's half of the watch (INV-1550): reconnect, tell admins, stop turns that can only fail, start a box nobody meant to stop.
  const ownDocker = !kubernetes && options.useBox !== false && managesLocalDocker(), ownManager = () => new BoxManager(defaultBoxConfig());
  const keeper = new BoxKeeper({ client: () => orchestrator.boxClient(), connect: () => orchestrator.connectBox(), log, recreating: () => boxUpdate.view().running === true, observe: (state, detail) => { if (state === "down") orchestrator.exceptions.failed({ kind: "box", subject: registry.box.id, reason: detail }); else orchestrator.exceptions.succeeded({ kind: "box", subject: registry.box.id }); }, // INV-1741
    ...(ownDocker ? { container: { name: defaultBoxConfig().containerName, status: () => ownManager().status(), start: async () => { await ownManager().up({ onOutput: () => {} }); } } } : {}),
    heldDown: () => boxHeldDown(defaultBoxConfig().containerName), agentsOnBox: () => registry.list().filter(agent => registry.boxOf(agent.id).id === registry.box.id).map(agent => agent.id),
    interrupt: (ids, reason) => orchestrator.bus.interruptAgents(ids, reason), wake: (id, text) => { void orchestrator.prompt(id, text, undefined, { lane: "background", synthetic: true, origin: "host:pause", steerable: false }).catch(() => {}); },
    notify: text => { broadcast({ type: "error", boxId: registry.box.id, message: text }); for (const { adapter, identity } of adminRecipients(principals.list())) void channels.push(adapter, identity, text); } });
  const boxWatch = setInterval(() => {
    // The attached boxes, on their own: one that stops answering (a tunnel that died, a VM
    // that rebooted) is dialled again every tick and announced only on the change.
    void orchestrator.checkAttachedBoxes().then(transitions => {
      for (const change of transitions) {
        log(change.connected ? `box ${change.name} is back: ${change.detail}` : `box ${change.name} stopped answering: ${change.detail}`);
        const boxId = registry.boxByName(change.name)?.id ?? "";
        broadcast({ type: "error", boxId, message: change.connected ? `Box ${change.name} is back.` : `Box ${change.name} stopped answering: ${change.detail}` });
        if (kubernetes && boxId) broadcast({ type: "box_status", boxId });
      }
    }).catch(() => {});
    if (!kubernetes || provisioner.kind === "attached") void keeper.tick().then(state => {
      const changed = state.connected !== box.connected; box = state;
      if (changed) broadcast({ type: "box_status", boxId: registry.box.id });
    }).catch(error => log(`box watch: ${error instanceof Error ? error.message : String(error)}`));
  }, envNumber("AGENTBOX_BOX_WATCH_MS", 30_000));
  boxWatch.unref?.();

  // Backups on a timer, off unless asked for. The state this protects is the only part of the
  // system that cannot be rebuilt, and the previous instruction — stop the box, then `cp -a` —
  // required both stopping and remembering, so it did not happen.
  const backupHours = envNumber("AGENTBOX_BACKUP_HOURS", 0);
  const backups =
    backupHours > 0
      ? new BackupSchedule({ intervalMs: backupHours * 3_600_000, log: line => log(line) })
      : undefined;
  if (backups !== undefined) {
    // One at startup, so a fresh deployment has a copy before it has run anything, rather than
    // after the first interval it may not survive.
    backups.once();
    backups.start();
    log(`backing up every ${backupHours}h to ${backupRoot()}`);
  }

  // Mutable: the UI can bring the box up after this server started without one.
  for (const id of connectCodes.revokedBoxIds()) orchestrator.revokeBox(id); // revoked stays revoked across a restart: nothing redials it (INV-1697)
  let box = await orchestrator.connectBox();
  const sharedStart = new SharedBoxStart({ kubernetes, current: () => box, broadcast, up: async onOutput => {
    releaseBoxDown(defaultBoxConfig().containerName);
    await ownManager().up({ onOutput });
    box = await orchestrator.connectBox();
    return box;
  } });
  log(box.connected ? `box: ${box.detail}` : `box: unavailable — ${box.detail}`);

  // What the settings page says about Docker while no box is connected (INV-855). Without
  // this the page could not tell "docker is not installed" from "the engine is not running",
  // and a new user had one jargon error for both. A real `docker version` runs behind it,
  // so it is cached briefly — the page polls /api/state every few seconds and the engine's
  // state does not change faster than that.
  let dockerEnvironmentCache: { at: number; value: DockerEnvironmentState } | undefined;
  const dockerEnvironmentForPage = async (): Promise<DockerEnvironmentState> => {
    if (dockerEnvironmentCache && Date.now() - dockerEnvironmentCache.at < 10_000) {
      return dockerEnvironmentCache.value;
    }
    const value = await dockerEnvironment();
    dockerEnvironmentCache = { at: Date.now(), value };
    return value;
  };

  // Recovery happens only now, after the box is connected — a recovered turn captures whatever box
  // the orchestrator holds when it is built, and a turn that started before the box was up would run
  // without shell, files, or a desktop and could finish or fail before the box ever arrived. The
  // inbox first, then interrupted turns: a turn already running is further along than a message only
  // accepted, and they run in the order queued.
  // Extensions before anything runs a turn, so their tools are in the first prompt (docs/34).
  const extensions = await orchestrator.reloadExtensions();
  if (extensions !== undefined && (extensions.loaded.length > 0 || extensions.problems.length > 0)) {
    const problems = extensions.problems.length > 0 ? `; ${extensions.problems.join("; ")}` : "";
    log(`extensions: ${extensions.loaded.length} loaded, ${extensions.tools.length} tool(s)${problems}`);
  }
  const globalWork = new WorkGovernance(orchestrator.governance); const workControl = workControlFor(orchestrator,agentPauses,questions,pendingSecrets,pendingHandovers,hostRunner);
  await workControl.recover();
  // Sweep forks before replaying their admissions (docs/32 §1).
  // ends what the turn ledger would otherwise resume, for every fork the last process left open.
  const sweptForks = await orchestrator.sweepPendingWork();
  if (sweptForks > 0) log(`dropped ${sweptForks} fork${sweptForks === 1 ? "" : "s"} left open by the last restart; their parents were told`);
  // Effects next (INV-861): the extensions are loaded, so a background job's recovery callback
  // exists; a note about a lost one is queued before the inbox replays.
  const effects = await orchestrator.recoverEffects();
  if (effects.resumedJobs + effects.lostJobs + effects.closedPauses > 0) {
    log(`effects after restart: ${effects.resumedJobs} background job(s) handed back, ${effects.lostJobs} lost, ${effects.closedPauses} confirmation(s) closed`);
  }
  // Plans (INV-862) after the fork sweep, which ended their interrupted children; they restart only
  // the items without an answer.
  const plans = orchestrator.recoverOrchestrations();
  if (plans.resumed + plans.closed > 0) log(`plans after restart: ${plans.resumed} continued, ${plans.closed} closed`);
  // Reminders an extension set are delivered when due; a minute is fine-grained enough for a note.
  const reminderTimer = setInterval(() => {
    orchestrator.effects?.deliverDue();
  }, 60_000);
  reminderTimer.unref();
  const restored = orchestrator.bus.recover();
  if (restored > 0) {
    log(
      `resumed ${restored} message${restored === 1 ? "" : "s"} accepted before the last restart ` +
        `and never started`
    );
  }
  const picked = orchestrator.resumeInterrupted();
  const rearmed = orchestrator.rearmGoals();
  if (rearmed > 0) log(`looking again at ${rearmed} goal${rearmed === 1 ? "" : "s"} that ${rearmed === 1 ? "was" : "were"} active before the restart`);
  if (picked.resumed > 0) {
    log(`picking up ${picked.resumed} turn${picked.resumed === 1 ? "" : "s"} interrupted by a restart`);
  }
  if (picked.abandoned > 0) {
    log(
      `${picked.abandoned} interrupted turn${picked.abandoned === 1 ? "" : "s"} not picked up again ` +
        `after repeated failures; said so in the transcript`
    );
  }

  // Every agent's desktop, up front: the point of this UI is that a person can
  // take over any of them at any moment, which cannot wait on that agent's first
  // turn. Costs a few seconds at startup and nothing after.
  if (box.connected) {
    // Each box gets the starters once; a box somebody else runs is seeded the same way,
    // under its own `.seeded` marker.
    for (const status of orchestrator.boxStatus()) {
      const client = orchestrator.boxClientById(status.id);
      if (client) void seedStarterSkills(client, line => log(`${status.name}: ${line}`), skillsDir(registry.boxById(status.id)));
    }
    orchestrator.onTemplateStaged = staged => {
      const agentName = registry.tryGet(staged.agentId)?.profile.name ?? staged.agentId;
      log(`${agentName} staged template version ${staged.version} (${describeTemplate(staged.template)})`);
      broadcast({
        type: "template_staged",
        agentId: staged.agentId,
        agentName,
        id: staged.id,
        version: staged.version,
        name: staged.template.profile.name,
        description: staged.template.profile.description,
        counts: describeTemplate(staged.template),
      });
    };
  }


  /**
   * Each agent's desktop is proxied under this server's own origin.
   *
   * Two reasons it goes through here rather than being linked directly. The
   * desktops live on in-container ports that are never published — boxd proxies
   * them — so this is the only route to them. And a published port would be
   * ephemeral, changing on every recreate and silently blanking any open tab.
   *
   * /desktop/<index>/... is the stable path; the browser only ever sees indices.
   *
   * Resolved per request rather than once at startup, and re-resolved when a proxy
   * attempt fails. Docker assigns boxd a fresh host port on every `box up --recreate`,
   * so a cached one turns every desktop into a 502 for the rest of the process's life —
   * which is what happened three times while building this: the box was rebuilt, the UI
   * kept pointing at a dead port, and the only fix anyone knew was restarting the UI.
   * The lookup is a `docker port` call, cached for a few seconds so a page load's worth
   * of asset requests does not shell out for each one.
   */
  const desktopPagesReady = new Set<string>();
  const desktopPageStarts = new Map<string, Promise<void>>();
  const desktopPageErrors = new Map<string, string>();
  function prepareDesktopPage(agentId: string): Promise<void> {
    // Agent deletion must not leave an unbounded readiness/error history behind.
    for (const id of desktopPagesReady) if (!registry.has(id)) desktopPagesReady.delete(id);
    for (const id of desktopPageErrors.keys()) if (!registry.has(id)) desktopPageErrors.delete(id);
    const pending = desktopPageStarts.get(agentId);
    if (pending) return pending;
    const start = orchestrator.ensureAgentDesktop(agentId).then(index => {
      if (index === undefined) throw new Error("Cannot start the desktop. Check the box connection and retry.");
      desktopPagesReady.add(agentId);
      desktopPageErrors.delete(agentId);
    }).catch(error => {
      desktopPageErrors.set(agentId, error instanceof Error ? error.message : String(error));
    }).finally(() => desktopPageStarts.delete(agentId));
    desktopPageStarts.set(agentId, start);
    return start;
  }

  interface Origin {
    host: string;
    port: number;
    token: string;
    protocol?: string;
  }
  let cachedOrigin: { value: Origin | undefined; at: number } | undefined;
  const ORIGIN_TTL_MS = 5000;
  // How long a desktop request waits for the box to answer before the pane is told it cannot
  // be reached. Measured 2026-09-28 with the grok VM off the tailnet: with no deadline the TCP
  // connect took 75 seconds to fail, and for all of it the browser kept showing the previous
  // document — the own box's Linux desktop under the attached agent's name. Seconds, not
  // minutes: a box on the same tailnet answers in tens of milliseconds, and a box that does not
  // answer in four seconds is not going to.
  const DESKTOP_UPSTREAM_TIMEOUT_MS = 4000;

  async function resolveBoxdOrigin(force = false, boxId?: string): Promise<Origin | undefined> {
    // An attached box is reached where its record says, with the token its file holds.
    if (boxId !== undefined && boxId !== registry.box.id) {
      const entry = registry.boxById(boxId);
      const token = entry === undefined ? undefined : tokenOf(entry);
      if (entry?.endpoint === undefined || token === undefined) return undefined;
      const url = new URL(entry.endpoint.baseUrl);
      return { host: url.hostname, port: Number(url.port || (url.protocol === "https:" ? 443 : 80)), token, protocol: url.protocol };
    }
    if (!force && cachedOrigin && Date.now() - cachedOrigin.at < ORIGIN_TTL_MS) {
      return cachedOrigin.value;
    }
    let value: Origin | undefined;
    try {
      const endpoint = await provisioner.endpoint();
      if (endpoint) {
        const url = new URL(endpoint.baseUrl);
        value = {
          host: url.hostname,
          port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
          token: endpoint.token,
          protocol: url.protocol,
        };
      }
    } catch {
      value = undefined;
    }
    cachedOrigin = { value, at: Date.now() };
    return value;
  }

  /** Rewrites /desktop/<index>/<rest> to boxd's /vnc/<index>/<rest>. */
  async function proxyDesktop(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    retried = false,
    boxId?: string
  ): Promise<void> {
    const origin = await resolveBoxdOrigin(retried, boxId);
    const isPage = /\/vnc\.html/.test(path);
    if (!origin) {
      if (isPage) {
        sendDesktopWaiting(res, tr("page.desktop.box-down", requestLocaleOf(res.req)));
        return;
      }
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("The box is not available. Start it with `agentbox box up`.");
      return;
    }

    const requester = origin.protocol === "https:" ? httpsRequest : httpRequest;
    const upstream = requester(
      {
        host: origin.host,
        port: origin.port,
        method: req.method,
        path,
        ...(origin.protocol === "https:" ? boxRequestOptions(`https://${origin.host}:${origin.port}`) : {}), // its certificate checked or pinned (box-tls.ts)
        headers: {
          ...req.headers,
          host: `${origin.host}:${origin.port}`,
          // boxd requires the token on everything but /health and the VNC stream.
          authorization: `Bearer ${origin.token}`,
          // Off local the page's address holds a ticket, and a Referer would carry it into the box's logs.
          ...(ticketsRequired() ? { referer: "" } : {}),
        },
      },
      response => {
        // No banner on the desktop page, embedded or standalone (2026-09-02, Chris): the
        // box-class sentence lives in the main UI as #boxnotice, and on the page it covered
        // the desktop's top edge — and, injected into a response boxd serves without a
        // charset, came out as mojibake. The page streams through like every asset. The
        // page itself is marked no-store, so a browser that cached the bannered version
        // does not keep showing it after the server stopped sending it.
        //
        // Not ready is a page too, never JSON. Before a desktop is up boxd answers the page
        // request with a JSON error, and a browser renders JSON in its own viewer — a white
        // box with a "Pretty-print" checkbox, which is what the pane showed on every start
        // (2026-09-08, Chris). The iframe's src never changes afterwards, so it never
        // recovered either. The waiting page is black like the desktop and reloads itself
        // until noVNC answers.
        const status = response.statusCode ?? 502;
        if (isPage && status >= 400) {
          for (const agent of registry.agentsIn(boxId ?? registry.box.id)) desktopPagesReady.delete(agent.id);
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => { body += chunk; });
          response.on("end", () => {
            let reason = body;
            try {
              reason = String((JSON.parse(body) as { error?: unknown }).error ?? body);
            } catch { /* not JSON; the text is the reason */ }
            sendDesktopWaiting(res, reason, status === 404 || status === 503); // not started yet, or boxd reopening it: both pass
          });
          return;
        }
        const headers = isPage
          ? { ...response.headers, "cache-control": "no-store" }
          : response.headers;
        if (isPage && ticketsRequired() && /text\/html/.test(String(response.headers["content-type"] ?? ""))) {
          // The page passes through whole, gaining a notice for when its stream ends: a spent ticket cannot reopen it (desktop-streams.ts).
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => {
            const locale = requestLocaleOf(res.req);
            const body = Buffer.from(withReopenNotice(Buffer.concat(chunks).toString("utf8"), desktopClosedWords(locale)), "utf8");
            const { "content-length": _length, "content-encoding": _encoding, "transfer-encoding": _transfer, ...rest } = headers;
            res.writeHead(status, { ...rest, "content-length": body.length });
            res.end(body);
          });
          return;
        }
        res.writeHead(status, headers);
        response.pipe(res);
      }
    );

    // Only until the box answers: a connected stream idles for as long as the person looks at
    // the desktop, and killing it for being quiet would drop every viewer who stopped moving.
    upstream.setTimeout(DESKTOP_UPSTREAM_TIMEOUT_MS, () => {
      upstream.destroy(new Error(`no answer from ${origin.host}:${origin.port} in ${DESKTOP_UPSTREAM_TIMEOUT_MS}ms`));
    });
    upstream.on("response", () => upstream.setTimeout(0));

    upstream.on("error", error => {
      // A recreated box means a new host port. One retry with a forced lookup turns
      // that from a permanent 502 into a hiccup. Only the own box: an attached box is
      // reached where its record says, so looking again finds the same address and only
      // doubles the wait.
      if (!retried && boxId === undefined && !res.headersSent) {
        void proxyDesktop(req, res, path, true);
        return;
      }
      if (!res.headersSent) {
        if (isPage) {
          sendDesktopWaiting(res, `Cannot reach the box desktop: ${error.message}`);
          return;
        }
        res.writeHead(502, { "content-type": "text/plain" });
        res.end(`Cannot reach the box desktop: ${error.message}`);
      } else {
        res.end();
      }
    });

    req.pipe(upstream);
  }

  /** What the desktop page says when its stream ends (desktop-streams.ts), in the reader's language. */
  const desktopClosedWords = (locale: ReturnType<typeof requestLocaleOf>): ReopenWords => ({
    closed: tr("page.desktop.closed", locale), idle: tr("page.desktop.idle", locale), revoked: tr("page.desktop.revoked", locale),
    reconnecting: tr("page.desktop.reconnecting", locale), still: tr("page.desktop.still-closed", locale), reopen: tr("page.desktop.reopen", locale),
  });

  function sendDesktopWaiting(res: ServerResponse, reason: string, loading?: boolean): void {
    const page = desktopWaitingPage(reason, requestLocaleOf(res.req), loading);
    res.writeHead(503, {
      "content-type": "text/html; charset=utf-8",
      "content-length": Buffer.byteLength(page),
      "cache-control": "no-store",
    });
    res.end(page);
  }

  /**
   * A routine's URL was called.
   *
   * Answered in milliseconds whatever happens: the caller is a phone on a train or a CI step with
   * a two-second timeout, and neither can wait for a turn. So the work is started and 202 is
   * returned — "accepted", which is the truth — and everything the person needs to see about the
   * run is in the app, where it belongs.
   *
   * Refusals are deliberately uniform. A wrong secret and an unknown id both answer 401 with the
   * same words after the same work, so the endpoint cannot be used to find out which routines
   * exist. Only the ledger records which it was.
   */
  async function handleWebhook(
    req: IncomingMessage,
    res: ServerResponse,
    id: string,
    query: URLSearchParams
  ): Promise<void> {
    const refuse = () => send(res, 401, apiError("hook-refused"));
    const record = webhooks.byId(id);
    if (req.method !== "POST" && req.method !== "PUT") {
      send(res, 405, apiError("hook-post-only"));
      return;
    }

    // The body is read before the sender is authenticated, because a signature is over the body
    // and cannot be checked without it. Bounded, so an unauthenticated caller can cost this
    // process 64 KB and nothing more, and read as text whatever the content type: the sender is
    // unknown software and the routine is what interprets it.
    const MAX_BODY = 64 * 1024;
    let body = "";
    let tooBig = false;
    for await (const chunk of req) {
      body += (chunk as Buffer).toString("utf8");
      if (body.length > MAX_BODY) { tooBig = true; break; }
    }
    if (tooBig) {
      send(res, 413, apiError("hook-body-too-large", { max: MAX_BODY }));
      return;
    }

    // Two ways to prove you hold the secret: present it, or sign the body with it. The second is
    // what GitHub and everything shaped like it do, and it is the better one — the credential
    // never crosses the wire.
    const presented = presentedSecret(req.headers);
    const signature = presentedSignature(req.headers);
    // A sender that signs a timestamp with the body gets a replay window (INV-115): a captured
    // request is good for five minutes, not forever. A stale timestamp is refused like a bad
    // secret — uniformly, so the refusal says nothing about which check failed.
    const timestamp = presentedTimestamp(req.headers);
    const live = timestamp === undefined || withinReplayWindow(timestamp);
    // Against every secret that is live: the current one and, inside the overlap after a
    // rotation, the previous one (INV-116).
    const authorised =
      record !== undefined &&
      live &&
      liveSecrets(record).some(
        secret =>
          (presented !== undefined && secretMatches(presented, secret)) ||
          (signature !== undefined && signatureMatches(body, signature, secret, timestamp))
      );
    if (!authorised) {
      if (record !== undefined) webhooks.record(id, "bad-secret");
      log(`webhook ${id}: refused`);
      refuse();
      return;
    }

    const allowed = hookRate.take(id);
    if (!allowed.allowed) {
      log(`webhook ${id} (${record.slug}): rate limited`);
      res.setHeader("retry-after", String(allowed.retryAfterSeconds));
      send(res, 429, {
        ...apiError("hook-too-often", { seconds: allowed.retryAfterSeconds }),
      });
      return;
    }

    // `?wait=20` holds the connection until the routine finishes and hands back what it said, for
    // a caller that can show an answer — a shortcut that wants to display the result rather than
    // trust that something happened. Capped below the timeouts a phone and a proxy impose.
    const askedWait = Number(query.get("wait") ?? "0");
    const waitSeconds = Number.isFinite(askedWait) ? Math.min(Math.max(askedWait, 0), 55) : 0;

    const from =
      String(req.headers["x-github-event"] ?? "") ||
      String(req.headers["user-agent"] ?? "").slice(0, 80) ||
      undefined;
    if (waitSeconds > 0) {
      const timeout = new Promise<"timeout">(resolve => setTimeout(() => resolve("timeout"), waitSeconds * 1000));
      const run = orchestrator.scheduler.fireWebhook(record.slug, body, from, { wait: true });
      const outcome = await Promise.race([run, timeout]);
      if (outcome === "timeout") {
        // Still running. Said plainly rather than answering with a half-result: the work is not
        // cancelled, and the caller can look in the app.
        webhooks.record(id, "ran");
        send(res, 202, { accepted: true, routine: record.slug, waited: waitSeconds, done: false });
        return;
      }
      webhooks.record(id, outcome.ok ? "ran" : "refused");
      if (!outcome.ok) {
        send(res, 409, { error: outcome.reason });
        return;
      }
      log(`webhook ${id}: ${record.slug} finished`);
      send(res, 200, { accepted: true, routine: record.slug, done: true, said: outcome.said ?? "" });
      return;
    }

    const fired = await orchestrator.scheduler.fireWebhook(record.slug, body, from);
    webhooks.record(id, fired.ok ? "ran" : "refused");
    if (!fired.ok) {
      // 409 rather than 500: "already running" and "paused" are states the caller can act on,
      // and a shortcut that retries into a 500 forever is worse than one that is told why.
      log(`webhook ${id} (${record.slug}): ${fired.reason}`);
      send(res, 409, { error: fired.reason });
      return;
    }
    log(`webhook ${id}: ${record.slug} started`);
    send(res, 202, { accepted: true, routine: record.slug, done: false });
  }

  function send(res: ServerResponse, status: number, body: unknown, type = "application/json") {
    const payload = type === "application/json" ? JSON.stringify(localizedBody(body, res.req)) : String(body); // a refusal in the asker's words (INV-1686)
    res.writeHead(status, {
      "content-type": type === "application/json" ? type : `${type}; charset=utf-8`,
      "content-length": Buffer.byteLength(payload),
      "x-lumen-event-cursor": events.cursor,
      // The page is regenerated on every start; a cached copy would hide changes.
      "cache-control": "no-store",
    });
    res.end(payload);
  }

  function oauthCallbackUrl(req: IncomingMessage): string {
    // Off local the address is the declared one, not what the request's headers claim (INV-2204).
    if (exposure?.publicOrigin !== undefined) return `${exposure.publicOrigin}/oauth/callback`;
    const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim() || "http";
    return `${proto}://${req.headers.host ?? "localhost"}/oauth/callback`;
  }

  async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      total += (chunk as Buffer).length;
      if (total > 1_000_000) throw new Error("request body too large");
      chunks.push(chunk as Buffer);
    }
    if (chunks.length === 0) return {};
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
  }

  /** Signs web sessions; set from the resolved UI token before the server listens. */
  let sessionSecret = "";
  /** Whether this installation is reached over TLS, so cookies can say Secure (INV-578). */
  let secureCookies = false;
  /** Where this installation is reachable and what that requires (exposure.ts); set before the server listens. */
  let exposure: Exposure | undefined;
  /** Sign-in limits and their record (sign-in-limits.ts, R4): nothing at local; set with the level, before the server listens. */
  let signIns: SignInGuard = signInGuard({ enabled: false, record: () => {}, log });
  /** Desktop streams (desktop-streams.ts, R6/R8): tickets off local, the record of who watched at every level, the idle limit off local. */
  const desktopTickets = new DesktopTickets();
  let desktopStreams = new DesktopStreams({ record: desktopSessionLedger(join(agentboxHome(), DESKTOP_SESSIONS_LEDGER), log) });
  const ticketsRequired = (): boolean => exposure !== undefined && exposure.level !== "local";
  /** Who a stream is for: the gateway's user, the roster person behind a session, or the installation's own credential. */
  const streamPerson = (gatewayUser: string | undefined, session: string | undefined): string =>
    gatewayUser ?? (session === undefined ? "operator" : principals.resolve(session).id);
  /** The proxies whose forwarded address is believed (AGENTBOX_TRUSTED_PROXIES); unset, any peer's is. Read at start, where a bad list refuses. */
  let proxies: ReturnType<typeof trustedProxies>;
  /** One try at one way in, from wherever this request came: the proxy's word off local, the peer otherwise. */
  const attemptFrom = (req: IncomingMessage, door: SignInDoor, account?: string) =>
    ({ door, address: clientAddress(req, exposure !== undefined && exposure.level !== "local" && !exposure.behindGateway, proxies), peer: clientAddress(req, false), ...(account !== undefined ? { account } : {}) });
  /** Where an Admin's act came from, for its line (INV-2313): read as a sign-in's is. */
  const whereFrom = (req: IncomingMessage) => { const { address, peer } = attemptFrom(req, "door"); return { address, ...(peer !== address ? { peer } : {}) }; };
  /** Answers 429 with Retry-After when this try has to wait; true when it answered. */
  const mustWait = (req: IncomingMessage, res: ServerResponse, door: SignInDoor, account?: string): boolean => {
    const seconds = signIns.blocked(attemptFrom(req, door, account));
    if (seconds === undefined) return false;
    res.setHeader("retry-after", String(seconds));
    send(res, 429, apiError("sign-in-limited", { seconds }));
    return true;
  };
  // Which generation of each person's sign-ins is still good (INV-537).
  const epochs = new SessionEpochs(undefined, () => openDesktops.recheck());

  const admit = (request: { authorization?: string; cookie?: string; query?: string | null; direct?: boolean }): AuthDecision | { allow: true; reason: "token"; sessionIdentity: string } | { allow: false; reason: "access-removed" | "session-expired" } => {
    const byToken = authorize({ token, host, ...(previousUi !== undefined ? { previous: previousUi } : {}), ...(exposure !== undefined ? { level: exposure.level, behindGateway: exposure.behindGateway } : {}) }, request);
    if (byToken.allow || byToken.reason === "token-in-address") return byToken;
    const cookie = parseCookies(request.cookie).get(SESSION_COOKIE);
    if (cookie === undefined) return byToken;
    const session = readSession(cookie, sessionSecret);
    if (session === undefined) return { allow: false, reason: "session-expired" };
    if (!principals.isKnown(session.identity)) return { allow: false, reason: "access-removed" };
    if (session.epoch < epochs.of(principals.resolve(session.identity).id)) return { allow: false, reason: "session-expired" };
    return { allow: true, reason: "token", sessionIdentity: session.identity };
  };

  // The outside door (docs/90 §2): a computer and a team, never our memory, files or settings; every call goes through a person's objects (INV-1358).
  function progressAccessForPrincipal(principalId: string): ProgressSourceAccess {
    const unavailable = unavailableHere();
    const box = (id: string) => {
      const entry = registry.boxById(id);
      return !!entry && !unavailable.has(id) && (entry.members === "everyone" || ((person => person !== undefined && mayEnterBox(entry, person.id))(principals.personOf(principalId))));
    };
    return { box, agent: id => registry.has(id) && box(registry.boxOf(id).id) };
  }
  const taskActive = (task: Task) => task.workRoot ? orchestrator.bus.workExecutions(task.workRoot.state.id).length>0 || orchestrator.jobWatch.workJobs(task.workRoot.state.id).length>0 : task.assigneeId !== undefined && task.conversation !== undefined && (orchestrator.bus.isActive(task.assigneeId, task.conversation) || orchestrator.jobWatch.openJobs(task.assigneeId, task.conversation).length > 0);
  const checkPending = (task: Task) => orchestrator.resultChecks.running(task);
  const sideDoorStage = (task: Task) => stageWorldOf(task, { undeliverableChats: new Set(outbox.problems().map(receipt => receipt.chatKey)), questions: questions.list(), agentIds: new Set(registry.list().map(agent => agent.id)), chatKeyOf: conversation => conversations.chatKeyFor(conversation), active: taskActive, checkPending });
  const taskListPages = new TaskListPages();
  const taskExecutions = new TaskExecutions({ namespace: registry.box.id, turns: orchestrator.turns ?? { executionRecords: () => ({ records: [], partial: true }) }, registry });
  const taskExports = new TaskExports({ home: agentboxHome(), executions: taskExecutions, task: id => orchestrator.tasks?.get(id) });
  const changeFeed = new ChangeFeed({ stageOf: task => taskStage(task, sideDoorStage(task)) }); orchestrator.tasks?.onChange(task => { changeFeed.record(task); broadcast({ type: "task_changed", taskId: task.id, revision: task.updatedAt }); }); feedForks(changeFeed, orchestrator.pendingWork?.forks, id => orchestrator.tasks?.get(id)); // watch (INV-1508), with the forks of a task's turns (INV-1667)
  orchestrator.tasks?.onWorkChange(task=>broadcast({type:"task_changed",taskId:task.id,revision:task.updatedAt}));
  const stopExecutionFeed = orchestrator.turns?.onExecution((record, revision) => { const id = record.taskBinding?.taskId; const task = id ? orchestrator.tasks?.get(id) : undefined; if (task) { changeFeed.recordExecution(task, revision); broadcast({ type: "task_execution", taskId: task.id, revision }); } });
  const sideDoorTools = () => mcpServerTools({
    progressAccess: progressAccessForPrincipal,
    registry, orchestrator, principals, workDir: workRootOf(registry.defaultBox()), log, coordinator: principalId => chatRoute.coordinatorFor(principalId), redact: text => outboundRedactor(vault.heldValues())(text), mayDrive: (agentId, principalId) => mayEnterBox(registry.boxOf(agentId), principalId) && mandateWorld().mayDrive(principalId), mayReadTask: (task, principalId) => (task.assigneeId !== undefined && registry.has(task.assigneeId) ? mayEnterBox(registry.boxOf(task.assigneeId), principalId) : task.requester === principalId), // INV-1668: a deliverable's bytes to whoever may see the task, as the web route has it
    stageWorld: sideDoorStage, changeFeed, listen: listener => { channelTurnListeners.add(listener); return () => channelTurnListeners.delete(listener); },
    notifyTask: (task, text) => { const chatKey = task.conversation === undefined ? undefined : conversations.chatKeyFor(task.conversation); if (chatKey !== undefined) void channels.pushToChat(chatKey, text, { kind: "notice", about: `supervisor flag on ${task.id}` }).catch((error: unknown) => log(`supervisor flag ${task.id}: notice not sent (${error instanceof Error ? error.message : String(error)})`));
      else if (task.assigneeId !== undefined) void reach.tellOwner(task.assigneeId, text, { about: `supervisor flag on ${task.id}`, exempt: true }); }, // INV-1509; with no chat, the agent's own person (INV-2221)
  });
  // Retries of a side-door call return the first answer for a day, persisted beside the ledgers.
  const sideDoorIdempotency = new IdempotencyStore({ ttlMs: 24 * 60 * 60_000, persistTo: join(agentboxHome(), "mcp-idempotency.jsonl") });
  // What waits on a person, and how each is answered: one home for the page and /api/v1 (decisions.ts, approval-answer.ts, secret-requests.ts).
  const decisionWorld: DecisionWorld = {
    tasks: () => orchestrator.tasks?.list() ?? [], questions: () => questions.list(), approvals: () => orchestrator.policy.pending(), drafts: () => orchestrator.outboxDrafts.waiting(),
    paused: () => orchestrator.bus.pausedChains(), exceptions: () => orchestrator.exceptions.list(), undeliverable: () => outbox.problems(), unanswered: () => involuteUnanswered,
    routinesHeld: async () => (await orchestrator.scheduler.status()).filter(entry => entry.hold !== undefined).map(entry => ({ slug: entry.slug, name: entry.name, ...entry.hold!, ...(entry.boxId !== undefined ? { boxId: entry.boxId } : {}) })),
    nameOf: id => registry.tryGet(id)?.profile.name ?? principals.list().find(person => person.id === id)?.name ?? id, personIds: () => new Set(principals.list().flatMap(person => [person.id, ...person.identities])),
    agentIds: () => new Set(registry.list().map(agent => agent.id)), chatKeyOf: conversation => conversations.chatKeyFor(conversation), active: taskActive, checkPending,
    workOf: id => workRootOf(registry.tryGet(id) !== undefined ? registry.boxOf(id) : undefined), defaultBoxId: () => registry.box.id,
  };
  const approvalAnswers: ApprovalAnswerDeps = { policy: orchestrator.policy, parked: id => orchestrator.approvalIsParked(id), broadcast, deliverSystem: (...args) => { orchestrator.bus.deliverSystem(...args); } };
  const secretAnswers: SecretAnswerDeps = { pending: pendingSecrets, vault, log, deliverSystem: (...args) => { orchestrator.bus.deliverSystem(...args); } };
  /** What the page draws of a conversation (transcript.ts): `GET /api/transcript` and `/api/v1` read the same. */
  const displayOf = (id: string, conversation: string) => toDisplayEntries(registry.readTranscript(id, conversation), registry.list().map(record => ({ id: record.id, name: record.profile.name })),
    callId => orchestrator.policy.verdicts.get(callId), conversations.chatKeyFor(conversation) !== undefined, messageId => orchestrator.bus.heard?.get(id, messageId), turn => orchestrator.bus.heard?.saidIn(id, turn) ?? []);
  const sendDeps: SendMessageDeps = { has: id => registry.has(id), modelReady: id => modelReady(registry, orchestrator.provider, id), log, settle: () => orchestrator.settle(), // a person's message (send-message.ts)
    surfaceWork: input => surfaceActionWork({ ...input, surfaces, focus: orchestrator.bus.workAttention, tasks: orchestrator.tasks }), chatKeyFor: id => conversations.chatKeyFor(id),
    pushToChat: (chatKey, text, about) => { void channels.pushToChat(chatKey, text, { kind: "notice", about }); }, turn: (...args) => orchestrator.prompt(...args),
    transcriptLength: (id, conversation) => registry.readTranscript(id, conversation).length, replySince: (id, from, conversation) => orchestrator.replySince(id, from, conversation),
    admitted: event => broadcast({ type: "prompt", ...event }), failed: (agentId, message) => broadcast({ type: "error", agentId, message }) };
  const v1 = mountClientApi({ tokens: mcpTokens, principals, homeOf: id => chatRoute.homeOf(id), version: build.version, signIns: () => signIns, attemptFrom, home: agentboxHome(), log, // /api/v1
    registry, tasks: () => orchestrator.tasks?.list() ?? [], working: id => orchestrator.bus.isActive(id), unavailable: unavailableHere, taskActive, checkPending,
    onTask: listener => { orchestrator.tasks?.onChange(listener); orchestrator.tasks?.onCreate(listener); }, // the change ledger hears the board (change-ledger.ts)
    recordToken, recordMint, doors: () => webSignInDoors(channelRecords, channelCredentialsSet, configuredPublicUrl()), publicUrl: () => configuredPublicUrl(), // devices (INV-2214)
    desktops: { recheck: () => { openDesktops.recheck(); phoneRelay?.recheck(); } }, // and a removed phone's relay sessions (INV-2327)
    arrived: (id, locale) => { const person = principals.byId(id); if (person) autoBoxes.arrive(person, tr("ui.personal.defaultName", locale, { name: person.name })); },
    decisions: { world: decisionWorld, approvals: approvalAnswers, secrets: secretAnswers, ...personActions({ board: () => orchestrator.tasks, workControl, questions, log, // what waits on a person, answered from /api/v1 (INV-2214)
      running: taskActive, message: (agentId, text, personId, conversation, onAdmitted) =>
        orchestrator.prompt(agentId, text, { userId: personId }, { conversation, messageId: randomUUID(), ...(onAdmitted ? { onAdmitted } : {}) }).then(() => orchestrator.settle()),
      identitiesOf: id => [id, ...(principals.byId(id)?.identities ?? [])] }),
      drafts: { drafts: orchestrator.outboxDrafts, policy: orchestrator.policy, answered: (draft, how) => broadcast({ type: "approval_settled", id: draft.approvalId, agentId: draft.agentId, how }) } },
    chat: { send: input => sendMessage(sendDeps, input), stop: (id, by) => orchestrator.policy.stop(id, by), active: (id, conversation) => orchestrator.bus.isActive(id, conversation), display: displayOf, // conversations (INV-2214)
      chatKeyFor: id => conversations.chatKeyFor(id), boxOf: id => chatBoxOf(id), ...chatFiles({ boxOf: chatBoxOf, workRoot: workRootOf, log, mayEnter: (box, identity) => mayEnterBox(box, principals.resolve(identity).id) }),
      record: entry => recordSent(messages, entry) }, desktopReady: id => orchestrator.boxClient(id) !== undefined, // and which device sent it; desktops (INV-2214)
    deliverableBytes: (task, item) => (orchestrator.tasks?.path == null ? undefined : readSnapshot(orchestrator.tasks.path, task.id, item)), pushGatewayUrl: pushGatewayUrl(), // phones woken (INV-2326)
    appRedirects: appRedirects() }); // the https app links a sign-in's code may go to (INV-2332)
  tellClients = v1.live;

  const phoneRelay = phoneRelayFor(principals.installation().mode, mobileRelayAddress(), { home: agentboxHome(), devices: v1.relayDevices, handle: v1.handle, record: recordToken, recordMint, log, // phones through the relay (INV-2327)
    connection: socket => server.emit("connection", socket) });
  const configuredPublicUrl = (): string | undefined => process.env.AGENTBOX_PUBLIC_URL ?? loadConfig().env?.AGENTBOX_PUBLIC_URL;
  // Admission by an Admin's activation, and "left" after a directory sync (INV-2202, docs/107): activation-routes.ts.
  const admissionDeps = { activations: new Activations(), directories, principals, credentials: directoryCredentials, fetch: options.directoryFetch ?? fetch,
    signOut: (id: string) => { epochs.bump(id); }, revokeTokens: (ids: readonly string[], signInOnly?: boolean) => { mcpTokens.revokeFor(ids, signInOnly); v1.endAccess(ids, signInOnly === true, "directory"); }, log,
    boxes: (people: readonly { id: string; name: string }[]) => autoBoxes.activated(people, person => tr("ui.personal.defaultName", localeOfPerson(person.id), { name: person.name })) };
  const onboarding = members.attach({ activations: admissionDeps.activations, reach, autoBoxes, publicUrl: () => configuredPublicUrl(), sourceOf: door => directoryCredentials(door)?.source,
    quotaOf: id => personalQuotaFor(id, loadConfig(), directories.membership([id], directorySources())) }); // estimate, progress, telling people (INV-2220)
  const orgAdmission = admission(admissionDeps); chatDesk = orgAdmission;
  orgAdmission.catchUp(channelRecords.map(record => record.id)); // an activation a crash interrupted is finished, and boxes owed from before are queued (INV-2220)
  void members.catchUp(channelRecords.map(record => record.id), door => directoryCredentials(door)?.source); // and whoever the record owes "assistant ready" is told (INV-2304)
  const directoryRefresh = setInterval(() => { void orgAdmission.refreshStale(channelRecords.map(record => record.id)); }, 60 * 60_000); directoryRefresh.unref();
  // The web sign-in through a Feishu or DingTalk door (INV-1701, INV-729): one dispatcher in door-sign-in.ts.
  const handleDoorAuth = doorSignInHandler({
    records: () => channelRecords, envBase: channelEnvBase, env: key => process.env[key] ?? (loadConfig().env ?? {})[key],
    publicUrl: configuredPublicUrl, feishuDomain: () => process.env.FEISHU_DOMAIN ?? "feishu", fetch: options.loginFetch ?? fetch,
    bootstrap, setupPending: bootstrapPending, principals, send, log, admit: (...who) => orgAdmission.admit(...who),
    sessionCookie: (identity, principalId) => sessionCookie(identity, sessionSecret, epochs.of(principalId), secureCookies),
    secureCookies: () => secureCookies, device: v1.doorSignIn, // a phone's sign-in through the same door (INV-2214)
    attempts: {
      blocked: res => signIns.blocked(attemptFrom(res.req, "door")),
      failed: (res, reason, account, counts) => signIns.failed(attemptFrom(res.req, "door", account), reason, counts),
      succeeded: (res, account) => signIns.succeeded(attemptFrom(res.req, "door", account)),
    },
  });

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const route = `${req.method} ${url.pathname}`;
      if (process.env.AGENTBOX_LOG_HTTP === "1") log(`web: ${route} from ${req.socket.remoteAddress}`);
      if (exposure?.hsts === true) res.setHeader("strict-transport-security", HSTS);
      for (const [name, value] of Object.entries(securityHeaders(req, exposure?.publicOrigin))) res.setHeader(name, value);
      // A request that changes something comes from this installation's own page, or is refused (browser-guard.ts, R5).
      if (originRefusal(req, exposure?.publicOrigin, false, exposure?.hsts === true) !== undefined) { send(res, 403, apiError("cross-origin")); return; }
      const boxSide = boxSideRefusal(req.headers.host, url.pathname); if (boxSide !== undefined) { send(res, 403, { error: boxSide }); return; } // INV-1543

      const poppyAnswer = await poppyRoute(route, url, orchestrator.poppy?.poppyManager); if (poppyAnswer !== undefined) { send(res, poppyAnswer.status, poppyAnswer.body, poppyAnswer.type); return; } // docs/poppy.md
      const decision = admit({
        authorization: req.headers.authorization,
        cookie: req.headers.cookie,
        query: url.searchParams.get("token"),
        direct: isDirectLocal(req),
      });
      // The door itself is before the gate, and must be: a person holding an invite
      // code has no token yet, and a sign-in page that requires being signed in is a
      // locked door with the key inside. These two routes are the only exemption, and
      // the code is what authenticates them.
      if (route === "GET /bootstrap") {
        try {
        if (!bootstrap.pending()) {
          const reason = "bootstrap-unavailable", html = wantsHtml(req.headers.accept);
          const personal = principals.installation().mode === "single-machine";
          send(res, 404, html ? signInRecoveryPage(reason, localeOf(req, url), { personal }) : apiError(reason), html ? "text/html" : "application/json"); return;
        }
        const isLocal = (exposure?.level ?? "local") === "local";
        if (isLocal && decision.allow && "setCookie" in decision && decision.setCookie) res.setHeader("set-cookie", decision.setCookie);
        const publicUrl = configuredPublicUrl(), doors = webSignInDoors(channelRecords, channelCredentialsSet, publicUrl);
        const toSet = channelRecords.filter(record => signsInOnWeb(record.type)).map(record => ({ id: record.id, type: record.type as WebSignInType,
          keys: doorSignInFor(record.type, { feishuDomain: "feishu" })!.keys(channelEnvBase(record.id)), callback: signInCallbackUrl(publicUrl, record.id) }));
        const lang = url.searchParams.get("lang");
        const back = "/bootstrap" + (lang === "zh" || lang === "en" ? `?lang=${lang}` : "");
        const operatorUnlock = isLocal && Boolean(token) && !decision.allow
          ? { credPath: join(agentboxHome(), "ui-token"), next: back }
          : undefined;
        const vendor = url.searchParams.get("vendor");
        res.setHeader("referrer-policy", "no-referrer"); // INV-2227: off local no step may need a page opened with the token
        send(res, 200, bootstrapPage({
          doors, toSet, local: isLocal, locale: localeOf(req, url), codePath: bootstrap.codePath, publicUrl,
          canEdit: isLocal && decision.allow, publicUrlLocked: configCredentialSource("AGENTBOX_PUBLIC_URL") === "environment",
          ...(vendor === "feishu" || vendor === "dingtalk" ? { vendor } : {}),
          ...(url.searchParams.get("review") === "1" ? { review: true } : {}),
          callbackTemplate: signInCallbackUrl(publicUrl, "CHANNEL_ID"), ...(operatorUnlock ? { operatorUnlock } : {}),
        }), "text/html");
        } catch { if (!res.headersSent) send(res, 503, apiError("bootstrap-unavailable")); }
        return;
      }
      if (req.method === "POST" && /^\/auth\/[^/]+$/.test(url.pathname)) {
        let body: Record<string, unknown>;
        try {
          body = await readJson(req);
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid body");
        } catch { send(res, 400, apiError("body-invalid")); return; }
        const code = typeof body.bootstrapCode === "string" ? body.bootstrapCode.trim() : "";
        if (code.length > 128) { send(res, 400, apiError("bootstrap-code-malformed")); return; }
        // The first Admin's code is one secret for the whole installation: tries are counted by address and against the code itself.
        if (code !== "" && mustWait(req, res, "bootstrap", "bootstrap")) return;
        try {
          if (code !== "" && !bootstrap.accepts(code)) signIns.failed(attemptFrom(req, "bootstrap", "bootstrap"), "wrong-code");
          await handleDoorAuth(url, res, code);
        }
        catch { if (!res.headersSent) send(res, 503, apiError("bootstrap-unavailable")); }
        return;
      }
      if (route === "GET /login") {
        const locale = localeOf(req, url); // a code, or a Feishu door to the same session (INV-1701)
        send(res, 200, loginPageWithDoors(LOGIN_PAGE(locale, bootstrapPending()), webSignInDoors(channelRecords, channelCredentialsSet, configuredPublicUrl()), locale), "text/html");
        return;
      }
      // The doors' sign-in (Feishu, DingTalk), also before the gate and for the same reason as
      // /login: a person arriving from a chat holds no UI token, and the OAuth
      // dance *is* the authentication. Per door, because open_id is per app — the
      // same person is feishu:ou_a under one app and feishu-zongheng:ou_b under the
      // other, which is exactly what identities already model (docs/22 §4).
      if (req.method === "GET" && url.pathname.startsWith("/auth/")) {
        await handleDoorAuth(url, res);
        return;
      }
      // The side door, before the UI's gate and deliberately so: it carries its own
      // credential, issued to a person, and the UI token is not it.
      if (url.pathname === "/mcp" && req.method === "POST" && mustWait(req, res, "side-door")) return;
      if (
        await handleMcpRequest(req, res, {
          tools: sideDoorTools(),
          principalFor: presented => {
            const person = mcpTokens.personFor(presented, principals);
            if (person === undefined && presented !== undefined) signIns.failed(attemptFrom(req, "side-door"), "unknown-token");
            return person;
          },
          log: line => log(line),
          idempotency: sideDoorIdempotency,
        })
      ) {
        return;
      }
      if (await v1.handle(req, res, url)) return; // the client API (docs/106 §4): its own tokens and route table, before the page's gate
      // The MCP face (docs/33): a delegated engine in the box calling the host's MCP tools
      // through its per-job route. Before the UI gate, like the side door, and with one 401 for
      // every way to be wrong — unknown key, lapsed lease, wrong bearer.
      // The model relay (docs/11 round three): an engine in the box talking to its model
      // through this host. Same place in the order as the face, same one 401.
      const relayMatch = RELAY_PATH.exec(url.pathname);
      if (relayMatch !== null) {
        const relayRoute = orchestrator.modelRelay.authenticate(relayMatch[1]!, req.headers);
        if (relayRoute === undefined) {
          send(res, 401, apiError("relay-refused"));
          return;
        }
        await orchestrator.modelRelay.proxy(req, res, relayRoute, relayMatch[2] ?? "/");
        return;
      }
      // A webhook trigger (docs/44). Before the UI's token gate and authenticated by its own
      // per-routine secret, because the whole point is that a phone or a CI job can call it
      // without holding this installation's credentials. Everything after the secret check is
      // the ordinary path: the same routine, the same agent, the same policy gate and budget.
      const webhookMatch = /^\/hooks\/([A-Za-z0-9_-]{6,64})\/?$/.exec(url.pathname);
      if (webhookMatch !== null) {
        await handleWebhook(req, res, webhookMatch[1]!, url.searchParams);
        return;
      }
      // A machine registering its boxd (INV-434, INV-1697): before the UI's token gate, checked by its own code, runner or node credential.
      const registering = await boxRegisterRoute(route, { readJson: () => readJson(req), connectCodes, registry, orchestrator: { attachBox: entry => orchestrator.attachBox(entry), reconnectBox: entry => orchestrator.reconnectBox(entry), isConnected: id => orchestrator.boxStatus().some(box => box.id === id && box.connected), bundles: orchestrator.bundles }, installationMode: () => boxRegistrationModeAt(principalsPath(), options.desktop === true), home: agentboxHome, log }); // desktop + no installation field: the personal installation not yet merged, which takes codes
      if (registering !== undefined) { send(res, registering.status, registering.body); return; }
      const routeMatch = ROUTE_PATH.exec(url.pathname);
      if (routeMatch !== null) {
        const key = routeMatch[1]!;
        const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim();
        const route = orchestrator.mcpFace.authenticate(key, bearer);
        await handleMcpRequest(req, res, {
          path: url.pathname,
          serverName: "lumenbox-face",
          tools: route === undefined ? [] : orchestrator.mcpFace.toolsFor(route),
          principalFor: () => route?.agentId,
          log: line => log(`mcp-face: ${line}`),
        });
        return;
      }
      if (route === "POST /api/operator-session") {
        if ((exposure?.level ?? "local") !== "local") { send(res, 403, apiError("token-not-here")); return; }
        const source = `op:${req.socket.remoteAddress ?? "unknown"}`, wait = codeAttempts.waitFor(source);
        if (wait !== undefined) { send(res, 429, apiError("code-attempts", { seconds: wait })); return; }
        let body: Record<string, unknown>;
        try {
          body = await readJson(req);
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid body");
        } catch { send(res, 400, apiError("body-invalid")); return; }
        const check = operatorCookieFor(
          { token, host, ...(exposure !== undefined ? { level: exposure.level } : {}) },
          typeof body.credential === "string" ? body.credential : "",
        );
        if (!check.allow) {
          if (codeAttempts.failed(source)) log(`web operator unlock: too many wrong attempts from ${source}; pausing for a while`);
          send(res, 401, apiError("operator-cred-invalid"));
          return;
        }
        if ("setCookie" in check && check.setCookie) res.setHeader("set-cookie", check.setCookie);
        const redirect = safeNext(typeof body.next === "string" ? body.next : undefined) ?? "/";
        send(res, 200, { ok: true, redirect });
        return;
      }
      if (!decision.allow && route !== "POST /api/login") {
        // A token that was offered and refused is a try at one: counted by address and made to wait, whatever kind of answer follows.
        const offered = decision.reason === "wrong" && req.headers.authorization !== undefined ? "wrong-token" : decision.reason === "token-in-address" || decision.reason === "token-not-here" ? decision.reason : undefined;
        if (offered !== undefined && signIns.enabled) {
          if (mustWait(req, res, "installation-token")) return;
          signIns.failed(attemptFrom(req, "installation-token"), offered);
        }
        if (req.method === "GET" && !/^\/api(?:\/|$)/.test(url.pathname) && wantsHtml(req.headers.accept)) {
          const reason = decision.reason === "access-removed" || decision.reason === "session-expired" ? decision.reason : "sign-in-required";
          const orgView = /\bLumenBoxOrgView\/1\b/.test(req.headers["user-agent"] ?? "");
          const isLocal = (exposure?.level ?? "local") === "local";
          const operatorUnlock = !orgView && isLocal && Boolean(token)
            ? { credPath: join(agentboxHome(), "ui-token"), next: safeNext(url.pathname + url.search) ?? "/" }
            : undefined;
          send(res, 401, signInRecoveryPage(reason, localeOf(req, url), {
            orgView, setup: !orgView && bootstrapPending(), ...(operatorUnlock ? { operatorUnlock } : {}),
          }), "text/html");
          return;
        }
        // Off local the token is not how a person gets in, so the answer does not offer it (INV-2204).
        if (exposure !== undefined && exposure.level !== "local") { send(res, 401, apiError(decision.reason === "token-in-address" || decision.reason === "token-not-here" ? decision.reason : "sign-in-needed")); return; }
        send(res, 401, {
          error:
            "This UI needs a token. Open it with ?token=… or send an Authorization: Bearer header.",
        });
        return;
      }
      if ("setCookie" in decision && decision.setCookie) {
        // Set before anything else writes headers, so the iframe and video requests that
        // follow this page load are already authenticated.
        res.setHeader("set-cookie", decision.setCookie);
      }

      // Who this is, read once and in one place. `decision.allow` is passed rather than re-derived,
      // so identity cannot be trusted on a request that authentication did not accept.
      //
      // Two identity paths, in order of authority: a gateway that vouches for someone
      // (headers, the deployed shape), then a web session somebody redeemed an invite
      // code for. Both are only read on an authorised request, and the second is signed
      // by a key derived from the token that authorised it.
      principals.reload();
      const gatewayCaller = callerOf(req.headers, decision.allow, gatewayTrust(trustsGatewayIdentity(), gatewayIdentityKey()));
      const webSession = decision.allow ? readSession(parseCookies(req.headers.cookie).get(SESSION_COOKIE), sessionSecret) : undefined, webIdentity = webSession?.identity;
      // Minting a token or pairing a phone asks for a recent sign-in, read from the session's signed time (INV-2318).
      const freshSignIn = () => recentSignIn(exposure?.level ?? "local", gatewayCaller.userId !== undefined ? { via: "gateway" }
        : webSession !== undefined ? { via: "session", ...(webSession.signedAt !== undefined ? { signedAt: webSession.signedAt } : {}) } : { via: "operator" });
      const caller =
        gatewayCaller.userId === undefined && webIdentity !== undefined
          ? { ...gatewayCaller, userId: webIdentity }
          : gatewayCaller;

      /**
       * Refuses a mutating request the caller may not make, and says which role would allow it.
       *
       * Returns true when it has already answered, so a handler reads as one line rather than an
       * `if` nest. Every route that changes something calls this — a check per handler is how one
       * handler ends up missing it.
       */
      // Whether a gateway stood in front of this request and said who and what the
      // person is. Behind the control plane every request carries both headers; the
      // tenant's roster lives there, and this pod's own roster is empty — consulting it
      // turned a tenant's owner into a viewer on their first click (2026-09-08, k8s).
      const assertedByGateway =
        gatewayCaller.userId !== undefined && gatewayCaller.role !== undefined;
      const currentCallerRole = (): Role => caller.userId === undefined ? "admin" : assertedByGateway ? gatewayCaller.role! : principals.roleOf(caller.userId);
      const callerRole = currentCallerRole();
      // The administration ledger as this request writes it: who, at which role, from where (docs/111 §3, INV-2313).
      const adminAct = adminActor(adminRecord, () => ({ by: caller.userId === undefined ? "operator" : principals.resolve(caller.userId).id, role: currentCallerRole(), ...whereFrom(req),
        ...(gatewayCaller.userId !== undefined ? { door: "gateway" } : webIdentity !== undefined ? { door: doorOfIdentity(webIdentity) } : {}) }));
      /** Writes the acts first; true, with `503 admin-ledger-failed` answered, when they could not be written (docs/111 §7). */
      const adminActRefused = (...acts: AdminAct[]): boolean => { const refusal = unrecorded(adminAct, ...acts); if (refusal) send(res, refusal.status, refusal.body); return refusal !== undefined; };
      const adminMintRefused = (record: TokenRecord): boolean => { const refusal = unrecordedMint(() => recordMint(record)); if (refusal) send(res, refusal.status, refusal.body); return refusal !== undefined; };

      const refused = (agentId?: string): boolean => {
        // Whoever the session says this is, their authority is the roster's answer —
        // unless a gateway asserted it, in which case the gateway's word is the roster.
        // Identity that arrived through a web session has no header, so authority has
        // to travel with it from here, or a viewer who signed in is a viewer in name only.
        // One vocabulary now (INV-537): the role on the caller is already the roster's
        // kind of word, so this is a lookup rather than a translation.
        const known: Caller =
          !assertedByGateway && caller.userId !== undefined
            ? { ...caller, role: principals.roleOf(caller.userId) }
            : caller;
        const agent = agentId === undefined ? undefined : registry.tryGet(agentId);
        const reason = refusalToDrive(known);
        if (reason !== undefined) {
          send(res, 403, { error: reason });
          return true;
        }
        // And whether this person is in that box at all (INV-538). Authority lives on the
        // box, so this is the same question for every agent in it — and the operator's own
        // credential, which names nobody, is not held to a membership it cannot have.
        if (agent !== undefined && known.userId !== undefined) {
          const box = registry.boxOf(agent.id);
          if (!mayEnterBox(box, principals.resolve(known.userId).id)) {
            send(res, 403, { error: refusalToEnter(box.name, principals.resolve(known.userId).name) });
            return true;
          }
        }
        return false;
      };

      /**
       * Refuses a request the caller's role is too low for.
       *
       * The web token holder is the machine's operator — they run it, they are admin;
       * a gateway that asserts a userId resolves that identity through the roster. So
       * the local UI is unrestricted (as it always was) while a channel-authenticated
       * or gateway user is held to their role.
       */
      /**
       * Prices, from configuration.
       *
       * Re-read per request rather than cached: an operator who has just added a rate to fix
       * a blank money column should see it on the next refresh, not the next restart.
       */
      const configuredRates = (): Rates => {
        try {
          return (
            (JSON.parse(readFileSync(join(agentboxHome(), "config.json"), "utf8")) as { rates?: Rates })
              .rates ?? {}
          );
        } catch {
          return {};
        }
      };

      /** The local calendar day a record belongs to — the same one `spendByDay` keys on. */
      const dayOfRecord = (record: UsageRecord): string => {
        const at = new Date(record.at);
        const pad = (value: number) => String(value).padStart(2, "0");
        return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
      };

      const refusedRole = (need: Role, role = callerRole): boolean => {
        // One vocabulary (INV-537): the gateway's words were translated in `callerOf`, so
        // what arrives here is already `viewer | driver | admin` — or nothing, which is the
        // operator holding the installation's own credential.
        if (roleAtLeast(role, need)) return false;
        send(res, 403, {
          ...apiError("role-needed", { need, role }),
        });
        return true;
      };

      let unavailableBoxes: Set<string> | undefined;
      const agentBoxes = new Map<string, string>();
      // What this caller may read: reach.ts, the same answer the client API gives (docs/106 §4.3).
      const readable = reachOf(() => (caller.userId === undefined ? undefined : { personId: principals.resolve(caller.userId).id, known: principals.isKnown(caller.userId) }), {
        boxById: id => registry.boxById(id), unavailable: () => (unavailableBoxes ??= unavailableHere()),
        boxIdOf: id => { let boxId = agentBoxes.get(id); if (!boxId && registry.has(id)) { boxId = registry.boxOf(id).id; agentBoxes.set(id, boxId); } return boxId; },
      });
      const mayReadBox = readable.box, mayReadAgent = readable.agent;
      const seesAgent = (id: string): boolean => callerRole === "admin" || mayReadAgent(id); // an agent's approvals and grants: its box's members, any box for an admin (INV-2083)
      const fileRevision = (path: string): string => {
        try { const stat = statSync(path, { bigint: true }); return `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`; }
        catch { return "missing"; }
      };
      let eventRevision = "";
      const mayReadEvent = (event: unknown): boolean => {
        if (caller.userId === undefined) return true;
        const revision = `${fileRevision(principalsPath())}/${fileRevision(configPath())}/${personalBoxes.revision()}`;
        if (revision !== eventRevision) {
          principals.reload(); unavailableBoxes = unavailableHere(); eventRevision = revision;
        }
        if (!principals.isKnown(caller.userId)) return false;
        return mayReadScopedEvent(event, { agent: mayReadAgent, box: mayReadBox, defaultBox: registry.box.id,
          task: id => { const task = orchestrator.tasks?.get(id); return task !== undefined && (task.assigneeId ? mayReadAgent(task.assigneeId) : task.requester === principals.resolve(caller.userId!).id); } });
      };
      const templateTarget = (requested: unknown): string | undefined => {
        if (requested !== undefined && typeof requested !== "string") {
          send(res, 400, apiError("box-id-invalid")); return;
        }
        const id = requested ?? registry.box.id;
        if (registry.boxById(id) === undefined) {
          send(res, 404, apiError("box-unknown")); return;
        }
        if (!mayReadBox(id)) {
          send(res, 403, apiError("box-not-yours")); return;
        }
        return id;
      };

      try {
        if (req.method === "GET") {
          const requestedAgent = url.searchParams.get("agent") ?? url.searchParams.get("agentId");
          const requestedBox = url.searchParams.get("boxId");
          if ((requestedAgent && registry.has(requestedAgent) && !mayReadAgent(requestedAgent)) ||
            (requestedBox && !mayReadBox(requestedBox))) { send(res, 403, apiError("box-not-yours")); return; }
        }
        if (route === "GET /") {
          const chosen = pageChoice(req, url); if (chosen.remember) res.appendHeader("set-cookie", chosen.remember); // appended: a first visit also sets the sign-in cookie // whichever page was switched to stays (INV-1825)
          send(res, 200, chosen.page(localeOf(req, url)), "text/html");
          return;
        }

        // noVNC and its assets. `path` tells noVNC to open its socket under the
        // same prefix, so the whole desktop lives on this origin.
        if (url.pathname.startsWith("/desktop/")) {
          // Same choice as the upgrade: the page and the socket it opens must come from the same
          // stack, or a viewer would be served a page pointing at a stream they are refused.
          // Off local the page's address carries a ticket for the socket (desktop-streams.ts): never passed on to the box.
          const drives = mayDriveDesktop(gatewayCaller, webIdentity === undefined ? undefined : principals.roleOf(webIdentity));
          const asked = ticketsRequired() ? grantedMode(url.searchParams.get("mode"), drives) : undefined;
          const desktop = desktopRouteOf(url.pathname, asked === undefined ? url.search : withoutTicket(url.search), asked === undefined ? drives : asked === "control");
          if (!desktop) {
            send(res, 404, apiError("desktop-path-unknown", { path: url.pathname }));
            return;
          }
          if (!mayReadBox(desktop.boxId ?? registry.box.id)) { send(res, 403, apiError("desktop-not-yours")); return; }
          const page = /^\/(?:vnc|vnc-ro)\/(\d+)(?:\/(?:vnc\.html)?)?(?:\?|$)/.exec(desktop.upstream);
          if (page) {
            const agent = registry.agentsIn(desktop.boxId ?? registry.box.id)
              .find(entry => registry.displayIndexFor(entry.id) === Number(page[1]));
            if (agent && !desktopPagesReady.has(agent.id)) {
              const error = desktopPageErrors.get(agent.id);
              if (error === undefined) void prepareDesktopPage(agent.id);
              else desktopPageErrors.delete(agent.id);
              sendDesktopWaiting(res, error ?? "");
              return;
            }
            // The socket opens only with a ticket: one for this person, this desktop and this mode, put where
            // noVNC reads its socket's path. A page that arrives without a good one is sent to itself with one.
            if (asked !== undefined) {
              const person = streamPerson(gatewayCaller.userId, webIdentity), key = `${desktop.boxId ?? registry.box.id}/${page[1]}`;
              if (!desktopTickets.good(ticketIn(url.search), person, key)) {
                const prefix = /^\/(desktop\/(?:b\/[A-Za-z0-9_-]+\/)?\d+)/.exec(url.pathname)![1]!;
                res.writeHead(302, { location: pageAddressWith(url.pathname, url.search, prefix, desktopTickets.issue(person, key, asked)), "cache-control": "no-store" });
                res.end();
                return;
              }
            }
          }
          await proxyDesktop(req, res, desktop.upstream, false, desktop.boxId);
          return;
        }

        // The Markdown renderer, read from node_modules. Served from here rather than
        // a CDN so the UI works with no network and stays on the locked version.
        // The ShowUI bundle (docs/79), built into vendor/ from src/. Loaded by the page the
        // first time a card appears; a missing file means `npm run build:vendor` was not run.
        if (route === "GET /vendor/a2ui.js") {
          try {
            a2uiScript ??= readFileSync(a2uiPath());
            res.writeHead(200, {
              "content-type": "application/javascript; charset=utf-8",
              "content-length": a2uiScript.length,
              "cache-control": "no-store",
            });
            res.end(a2uiScript);
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            log(`the ShowUI bundle is unavailable (run npm run build:vendor): ${detail}`);
            send(res, 404, { error: detail });
          }
          return;
        }
        // Settings → Supervision (INV-1528): its own script and routes, like the decision model's below.
        if (route === "GET /app/supervision.js") { res.writeHead(200, { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store" }); res.end(localizeScript(WORK_CONTROL_JS + ROW_ORDER_JS + BOARD_ORDER_JS + UI_STYLE_JS + INLINE_ASK_JS + AGENT_PAUSE_JS + EXCEPTIONS_JS + SUPERVISION_JS + SUPERVISION_WIZARD_JS + BOX_UPDATE_JS + DIAGNOSTICS_JS + CLAIM_ACCOUNT_JS + PUSH_BUDGET_JS + SPEND_LIMIT_JS + PROVIDER_REST_JS + TEAM_MEMORY_REVIEW_JS + OUTBOX_JS + ORG_KNOWLEDGE_JS + ORG_CORRECTION_JS + PROVIDER_FALLBACK_JS + PERSON_JS + ROUTINE_RUNS_JS + DELIVERABLES_JS + TOOL_PERMS_JS + CONFIG_HISTORY_JS + CREDENTIALS_JS + DIVISION_JS + TASK_GATE_JS + INSTALLATION_JS + MACHINE_JS + ORGANISATIONS_JS + GUEST_JS + INSTALLATIONS_JS + NODES_JS + TASK_DEPS_JS, localeOf(req, url))); return; } // + Apply update (INV-1538), askInline (INV-1540)
        const supervised = await supervisionRoute(route, { record: adminAct, home: agentboxHome(), configPath: configPath(), agents: () => registry.list().map(agent => agent.profile.name), readJson: () => readJson(req) as Promise<Record<string, unknown>>, refused: role => refusedRole(role), logFile: defaultSupervisionLog() }); const calibrated = await calibrationRoute(route, { home: agentboxHome(), registry, readJson: () => readJson(req) as Promise<Record<string, unknown>>, refusedAdmin: () => refusedRole("admin"), mayReadAgent, labeller: () => (caller.userId === undefined ? "operator" : principals.resolve(caller.userId).name) }); if (calibrated !== undefined) { if (calibrated.status !== 0) send(res, calibrated.status, calibrated.body); return; } const searched = historySearchRoute(route, url, { registry, mayReadAgent: id => registry.has(id) && mayReadAgent(id), held: installationHeld }); if (searched !== undefined) { send(res, searched.status, searched.body); return; } // every conversation (INV-1751)
        if (supervised !== undefined) { if (supervised.status !== 0) send(res, supervised.status, supervised.body); return; }
        // Settings → Model → Decision model (INV-1412): its own script, its own two routes.
        if (route === "GET /app/jev-settings.js") {
          res.writeHead(200, { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store" });
          res.end(localizeScript(JEV_SETTINGS_JS, localeOf(req, url)));
          return;
        }
        if (route === "GET /api/jev" || route === "POST /api/jev") {
          if (refusedRole("admin")) return;
          if (route === "POST /api/jev") {
            const change = jevSettingsChange(await readJson(req));
            if ("error" in change) {
              send(res, 400, change);
              return;
            }
            if (adminActRefused({ act: "model.decision-settings", subject: Object.keys(change.env).join(", ") })) return; // names, never values
            saveConfig({ env: change.env });
            const { locked } = reapplyConfigEnv(loadConfig());
            if (locked.length > 0) log(`decision model settings saved; the shell overrides ${locked.join(", ")}`);
          }
          send(res, 200, jevSettings());
          return;
        }
        if (route === "GET /vendor/markdown-it.js") {
          try {
            vendorScript ??= readFileSync(vendorPath());
            res.writeHead(200, {
              "content-type": "application/javascript; charset=utf-8",
              "content-length": vendorScript.length,
              "cache-control": "no-store",
            });
            res.end(vendorScript);
          } catch (error) {
            // The page falls back to plain text, so say what is missing and carry on.
            const detail = error instanceof Error ? error.message : String(error);
            log(`markdown-it is unavailable: ${detail}`);
            send(res, 404, { error: detail });
          }
          return;
        }

        // The IBM Plex faces the page's @font-face rules point at, from the repo's
        // assets directory. Absent is fine — font-display: swap and the stacks fall
        // back to system fonts — so a deployment without the directory degrades
        // quietly instead of breaking the page. The name is allowlisted by shape,
        // which is what keeps this from being a file server.
        if (url.pathname.startsWith("/assets/fonts/")) {
          const name = url.pathname.slice("/assets/fonts/".length);
          if (!/^[A-Za-z0-9-]+\.woff2$/.test(name)) {
            send(res, 404, apiError("font-unknown"));
            return;
          }
          try {
            let font = fontCache.get(name);
            if (font === undefined) {
              const dir =
                process.env.AGENTBOX_ASSETS_DIR ??
                fileURLToPath(new URL("../../assets/fonts", import.meta.url));
              font = readFileSync(join(dir, name));
              fontCache.set(name, font);
            }
            res.writeHead(200, {
              "content-type": "font/woff2",
              "content-length": font.length,
              // Unlike the page, a font file never changes under the same name.
              "cache-control": "public, max-age=86400",
            });
            res.end(font);
          } catch {
            send(res, 404, apiError("font-missing", { name }));
          }
          return;
        }

        // Recording. The video streams through this server for the same reason the
        // desktop does: boxd's port is not something the browser should know about.
        // Where the provider sends the admin's browser back. The state came from this
        // process, so a stray visit lands on "unknown"; the code is spent on one exchange.
        if (route === "GET /oauth/callback") {
          if (refusedRole("admin")) return;
          try {
            const done = await oauth.complete(url.searchParams.get("state") ?? "", url.searchParams.get("code") ?? "");
            log(`connectors: ${done.provider} connected`);
            send(res, 200, oauthResultPage({ provider: done.provider }, localeOf(req, url)), "text/html");
          } catch (error) {
            const why = error instanceof Error ? error.message : String(error);
            send(res, 400, oauthResultPage({ why }, localeOf(req, url)), "text/html");
          }
          return;
        }

        const reports = orchestrator.tasks?.path ? new VerificationReports(reportsDir(orchestrator.tasks.path)) : undefined; // a verification report (INV-1925)
        const proxyVideo = (agentId: string, file: string) => proxyDesktop(req, res, `/recordings/file?name=${encodeURIComponent(file)}`, false, registry.boxOf(agentId).id);
        if (await verificationRoute(route, res, { reports, mayReadAgent: id => registry.has(id) && mayReadAgent(id), send, proxyVideo })) return;
        if (route === "GET /recording" || route === "GET /api/recordings") { // the named member's box, judged like the desktop routes (INV-1949)
          const agentId = url.searchParams.get("agent") ?? "";
          if (!registry.has(agentId)) { send(res, 404, apiError("agent-unknown", { agent: agentId })); return; }
          if (!mayReadAgent(agentId)) { send(res, 403, apiError("box-not-yours")); return; }
          if (route === "GET /recording") { await proxyDesktop(req, res, `/recordings/file?name=${encodeURIComponent(url.searchParams.get("name") ?? "")}`, false, registry.boxOf(agentId).id); return; }
          const client = orchestrator.boxClient(agentId);
          send(res, 200, client ? await client.listRecordings() : { recordings: [] });
          return;
        }

        // The clipboard, both directions. A VNC canvas is not a text field: without
        // this, anything the user wants in the box has to be retyped by hand, and
        // anything an agent leaves on the clipboard is stuck there.
        if (route === "POST /api/clipboard") {
          if (refused()) return;
          const body = await readJson(req);
          const agentId = String(body.agent ?? "");
          if (!registry.has(agentId)) {
            send(res, 404, apiError("agent-unknown", { agent: agentId }));
            return;
          }
          const client = orchestrator.boxClient(agentId);

          if (!client) {
            send(res, 503, apiError("box-unavailable"));
            return;
          }

          const index = registry.displayIndexFor(agentId);
          try {
            // Text present means write, absent means read: one route, because the two
            // are the same operation from the page's point of view.
            const result =
              typeof body.text === "string"
                ? await client.writeClipboard(body.text, index)
                : await client.readClipboard(index);
            send(res, 200, result);
          } catch (error) {
            send(res, 400, { error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }

        // What has been spent. Shaped for a collector that remembers an offset — ?since=<seq> —
        // which is also what the UI uses to show a running total without re-reading everything.
        if (route === "GET /api/usage") {
          const since = Number(url.searchParams.get("since") ?? 0);
          const afterSeq = Number.isFinite(since) && since > 0 ? since : 0;
          const visible = orchestrator.usage.since(afterSeq, Number.MAX_SAFE_INTEGER).filter(record => caller.userId === undefined || mayReadAgent(record.agentId));
          send(res, 200, {
            records: visible.slice(0, 500),
            totals: orchestrator.usage.sum(visible),
          });
          return;
        }

        // ── the admin view: where the month went, drillable to one task ────────────
        //
        // A different question from the rest of this API, which answers "what is this agent
        // doing now". This one answers "where did it go", which is why it is admin-only and
        // a separate surface rather than another tab on the agent view.
        // What the relay decided (INV-432): by box, by time, refusals only. Admin-only for
        // the same reason spend is — it says where the money and the traffic went.
        if (route === "GET /api/network-events") {
          if (refusedRole("admin")) return;
          const log = new NetworkEventLog();
          const limitParam = url.searchParams.get("limit");
          const { events, total } = log.query({
            box: url.searchParams.get("box") ?? undefined,
            agent: url.searchParams.get("agent") ?? undefined,
            turn: url.searchParams.get("turn") ?? undefined,
            toolUse: url.searchParams.get("toolUse") ?? undefined,
            from: url.searchParams.get("from") ?? undefined,
            to: url.searchParams.get("to") ?? undefined,
            refused: url.searchParams.get("refused") === "1",
            limit: limitParam !== null ? Number(limitParam) : undefined,
          });
          send(res, 200, { events, total, summary: summariseEvents(events), path: networkEventsPath() });
          return;
        }

        if (route === "GET /api/spend") {
          if (refusedRole("admin")) return;
          const records = orchestrator.usage.since(0, Number.MAX_SAFE_INTEGER);
          const rates = configuredRates();
          const day = url.searchParams.get("day") ?? undefined;
          const work = url.searchParams.get("work") ?? undefined;
          const taskId = url.searchParams.get("task") ?? undefined;

          // Drill-down: one task, through the turns its own board history recorded.
          if (taskId !== undefined) {
            const task = orchestrator.tasks?.get(taskId);
            if (task === undefined) {
              send(res, 404, apiError("task-unknown", { task: taskId }));
              return;
            }
            const runs = [...new Set(task.history.map(change => change.run).filter(run => run !== undefined))];
            send(res, 200, {
              report: summariseSpend(records, { turnIds: runs, rates, compacted: orchestrator.usage.compacted() }),
              task: { id: task.id, title: task.title, status: task.status, history: task.history },
            });
            return;
          }

          if (work !== undefined) {
            send(res, 200, {
              report: summariseSpend(records, { workId: work, rates, compacted: orchestrator.usage.compacted() }),
            });
            return;
          }

          const inDay = day === undefined ? records : records.filter(record => dayOfRecord(record) === day);
          const costed = costOfTasks(
            (orchestrator.tasks?.list() ?? []).map(task => ({
              id: task.id,
              title: task.title,
              status: task.status,
              runs: [...new Set(task.history.map(change => change.run).filter(run => run !== undefined))],
            })),
            inDay,
            rates
          );
          send(res, 200, {
            days: spendByDay(records, rates),
            day: day ?? null,
            report: summariseSpend(records, {
              ...(day !== undefined ? { day } : {}),
              rates,
              compacted: orchestrator.usage.compacted(),
            }),
            // Costed against the same window the report covers, so the rows and the total
            // are answers to one question rather than two.
            tasks: costed.filter(cost => !cost.unknown || day === undefined),
            // How many were dropped, and why. Filtering them away silently makes a day with
            // nothing costable read as a day with no tasks, which is a different claim.
            tasksHidden: day === undefined ? 0 : costed.filter(cost => cost.unknown).length,
          });
          return;
        }

        // ── policy: stopping a turn, and answering an approval ─────────────────────
        //
        // These are the only two things in this API a person does *to* a running agent rather than
        // with it, which is why they are POSTs with no body beyond an id: there is nothing to get
        // wrong, and nothing that reads as a normal instruction.
        if (route === "GET /api/policy") {
          send(res, 200, policyFor(orchestrator.policy, orchestrator.registry.list().map(agent => agent.id), seesAgent));
          return;
        }

        // The task board: work as an object. Reading is open to any session; moving
        // things needs the driver role, same as prompting — a board a viewer can
        // rearrange is not a record of anything.
        // Who the browser is, for the page's own header. Deliberately readable by any
        // authorised request: it says nothing the caller does not already know.
        if (route === "GET /api/directories") {
          if (refusedRole("admin")) return;
          send(res, 200, { directories: channelRecords.filter(record => record.type !== "telegram").map(record => {
            const credentials = directoryCredentials(record.id);
            const stored = directories.of(record.id);
            return { channelId: record.id, status: credentials ? directories.status(credentials.source) : "credentials-missing",
              syncedAt: stored?.syncedAt ?? null, failedAt: stored?.failedAt ?? null,
              people: stored?.snapshot?.people.length ?? 0, departments: stored?.snapshot?.departments.length ?? 0 };
          }) });
          return;
        }
        if (route === "POST /api/directories/sync") {
          if (refusedRole("admin")) return; principals.requireOrganisation(); const body = await readJson(req); // a directory is an organisation's people (INV-1689)
          if (refusedRole("admin")) return;
          try { // the sync, then who it no longer lists among the people it let in (INV-2202)
            const synced = await orgAdmission.sync(String(body.channelId ?? ""));
            if (synced === undefined) send(res, 400, apiError("directory-channel-needed")); else send(res, 200, { ok: true, ...synced });
          } catch { send(res, 503, apiError("directory-sync-failed")); }
          return;
        }
        if (await auditExportRoute(route, url, res, { refusedAdmin: () => refusedRole("admin", currentCallerRole()), caller: caller.userId ?? "operator", record: adminAct,
          readJson: () => readJson(req), send: (status, body) => send(res, status, body), stream: auditStream, timeline: auditTimeline, log })) return; // Settings → Audit (INV-2314, INV-2315)
        if (url.pathname === "/api/personal-boxes" || url.pathname.startsWith("/api/personal-boxes/")) {
          await personalBoxRoute(route, { boxes: personalBoxes, principals, identity: caller.userId, quota: personalQuota, authorize: mayProvision,
            connections: () => kubernetes ? orchestrator.boxStatus() : undefined,
            residents: residentRules.residents, record: adminAct,
            reconnect: reconnectPersonalBox, auto: autoBoxes, tell: (id, words, vars) => void reach.tell(id, tr(`personal-box.${words}`, localeOfPerson(id), vars), { about: "personal computer hand-over", exempt: true }),
            read: () => readJson(req), send: (status, body) => send(res, status, body), error: apiError });
          return;
        }
        if (route === "GET /api/quotas/self") {
          const principal = caller.userId === undefined ? undefined : principals.resolve(caller.userId);
          send(res, 200, { quota: principal ? personalQuotaFor(principal.id, loadConfig(), directoryQuotaContext(principal.id)) ?? null : null,
            held: principal ? personalBoxesOf(personalBoxes.quotaEntries(), principal.id).length : 0 });
          return;
        }
        if (route === "GET /api/quotas" || route === "POST /api/quotas") {
          if (refusedRole("admin")) return;
          if (req.method === "POST") {
            const body = await readJson(req);
            const valid = (value: unknown) => value === null || isPersonalBoxQuota(value);
            if (body.personalBoxQuota !== undefined && !valid(body.personalBoxQuota)) {
              send(res, 400, apiError("quota-range")); return;
            }
            const overrides = body.personBoxQuotas;
            if (overrides !== undefined && (overrides === null || typeof overrides !== "object" || Array.isArray(overrides))) {
              send(res, 400, apiError("person-quotas-shape")); return;
            }
            const patch: Record<string, number | null> = Object.create(null);
            for (const [id, value] of Object.entries(overrides ?? {})) {
              if (!principals.list().some(person => person.id === id) || !valid(value)) {
                send(res, 400, apiError("person-quota-entry")); return;
              }
              patch[id] = value as number | null;
            }
            if (refusedRole("admin")) return;
            const departmentPatch: Record<string, number | null> = Object.create(null);
            const departmentOverrides = body.departmentBoxQuotas;
            if (departmentOverrides !== undefined && (!departmentOverrides || typeof departmentOverrides !== "object" || Array.isArray(departmentOverrides))) {
              send(res, 400, apiError("department-quotas-shape")); return;
            }
            const knownDepartments = new Set(directoryDepartments().map(item => item.key));
            for (const [key, value] of Object.entries(departmentOverrides ?? {})) {
              if (!valid(value) || (!knownDepartments.has(key) && !(value === null && Object.hasOwn(loadConfig().departmentBoxQuotas ?? {}, key)))) {
                send(res, 400, apiError("department-quota-entry")); return;
              }
              departmentPatch[key] = value as number | null;
            }
            if (adminActRefused(...quotaActs(body.personalBoxQuota, patch, departmentPatch))) return;
            saveConfig({ ...(body.personalBoxQuota !== undefined ? { personalBoxQuota: body.personalBoxQuota as number | null } : {}), personBoxQuotas: patch, departmentBoxQuotas: departmentPatch });
            log(`Personal-box quotas updated by ${caller.userId ?? "operator"}`);
          }
          const config = loadConfig(), entries = personalBoxes.quotaEntries();
          send(res, 200, { departments: directoryDepartments().map(item => ({ ...item, override: config.departmentBoxQuotas?.[item.key] ?? null })), personalBoxQuota: config.personalBoxQuota ?? null, people: principals.list().map(person => ({
            id: person.id, name: person.name, override: Object.hasOwn(config.personBoxQuotas ?? {}, person.id) ? config.personBoxQuotas![person.id] : null,
            quota: personalQuotaFor(person.id, config, directoryQuotaContext(person.id)) ?? null, held: personalBoxesOf(entries, person.id).length,
          })) });
          return;
        }

        if (route === "GET /api/me") {
          const principal = // nobody signed in: the installation's one admin — on the desktop app, its Owner (INV-1685)
            caller.userId === undefined ? principals.list().find(person => person.id === soleAdmin(principals.list())) : principals.resolve(caller.userId);
          if (caller.userId !== undefined && principal) autoBoxes.arrive(principal, tr("ui.personal.defaultName", localeOf(req, url), { name: principal.name }));
          send(res, 200, {
            identity: caller.userId ?? null,
            name: principal?.name ?? null, label: roleLabel(principals.installation(), principal?.id, callerRole),
            // No identity at all is the direct operator: the token holder, unrestricted,
            // exactly as this UI has always behaved.
            role: callerRole,
            // How this person arranges the list, wherever they open it from (INV-121).
            preferences: preferences.get(caller.userId),
            homeAgentId: (principal ? chatRoute.homeOf(principal.id)?.id : undefined) ?? null, // the agent their direct messages reach (INV-2221)
          });
          return;
        }

        // A person chooses which of the agents they may reach answers their direct messages (INV-2221, docs/109 §4).
        if (route === "POST /api/me/home-agent") {
          if (refusedRole("driver")) return;
          const me = caller.userId === undefined ? soleAdmin(principals.list()) : principals.resolve(caller.userId).id; // nobody signed in: the installation's one admin, as GET /api/me
          const agentId = String((await readJson(req)).agentId ?? ""), chosen = me === undefined ? undefined : chatRoute.chooseHome(me, agentId);
          if (chosen === undefined) { send(res, 404, apiError("agent-named-unknown", { agent: agentId })); return; }
          send(res, 200, { homeAgentId: chosen.id }); return;
        }

        if (route === "POST /api/me/preferences") {
          const body = await readJson(req);
          send(res, 200, { preferences: preferences.set(caller.userId, body) });
          return;
        }

        // A team's name lives on each member; this renames it on all of them or none (INV-119).
        if (route === "POST /api/teams/rename") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          const result = orchestrator.registry.renameTeam(String(body.from ?? ""), String(body.to ?? ""));
          if ("refused" in result) {
            send(res, 400, { error: result.refused });
            return;
          }
          log(`team "${body.from}" renamed to "${body.to}" on ${result.renamed.length} agent(s)`);
          send(res, 200, { renamed: result.renamed });
          return;
        }

        // Redeeming an invite code in a browser: the same code the chat's `bind` takes,
        // because one code for two surfaces is the whole point — a person the owner
        // invited can arrive either way and be the same principal either way.
        if (route === "POST /api/login") {
          const from = attemptFrom(req, "invite-code"), source = `web:${from.address}`, wait = codeAttempts.waitFor(source);
          if (mustWait(req, res, "invite-code")) return;
          if (wait !== undefined) { if (signIns.enabled) res.setHeader("retry-after", String(wait)); send(res, 429, apiError("code-attempts", { seconds: wait })); return; }
          const body = await readJson(req);
          const code = String(body.code ?? "").trim().toUpperCase();
          const invite = invites.get(code);
          if (invite === undefined || invite.expiresAt < Date.now()) {
            invites.delete(code);
            if (codeAttempts.failed(source)) log(`web login: too many wrong codes from ${source}; refusing codes for a while`); // never the code
            signIns.failed(from, "wrong-code");
            send(res, 400, {
              ...apiError("code-not-live"),
            });
            return;
          }
          const identity = newWebIdentity();
          const name = String(body.name ?? "").trim().slice(0, 60);
          if (invite.principalId === undefined && name === "") {
            send(res, 400, apiError("say-who-you-are"));
            return;
          }
          invites.delete(code);
          const redeemed = redeemInvite(principals, invite, identity, name, Date.now() + SESSION_MAX_AGE_SECONDS * 1_000);
          if (redeemed.kind === "gone") { send(res, 409, apiError("invite-person-gone")); return; }
          // Two cookies, because they answer different questions: the token says this browser may reach the installation at all, the session says who it is. What the person may then *do* is their roster role.
          res.setHeader("set-cookie", [sessionCookie(identity, sessionSecret, epochs.of(redeemed.person.id), secureCookies)]);
          signIns.succeeded({ ...from, account: redeemed.person.id });
          log(`web login: ${redeemed.kind === "linked" ? `${identity} linked to ${redeemed.person.name}` : `${name} joined as ${invite.role}`}`);
          send(res, 200, { name: redeemed.person.name, role: redeemed.person.role });
          return;
        }

        const mayReadTask = (task: Task) => readable.task(task); if (deliverableRoute(route, url, res, { tasks: orchestrator.tasks, mayReadTask, send })) return; if (taskGateRoute(route, url, res, { tasks: orchestrator.tasks, mayReadTask, readTranscript: (agentId, conversation) => registry.readTranscript(agentId, conversation), roster: () => registry.list().map(record => ({ id: record.id, name: record.profile.name })), verdictOf: callId => orchestrator.policy.verdicts.get(callId), send })) return; // the gate's verdicts on its steps, the chat's own join (INV-1672) // a task's deliverable, to whoever sees the task (INV-1663)
        if (await taskExportRoute(route, url, req, res, { exports: taskExports, access: () => { principals.reload(); unavailableBoxes = undefined; agentBoxes.clear(); const allowed = admit({ authorization: req.headers.authorization, cookie: req.headers.cookie, query: url.searchParams.get("token"), direct: isDirectLocal(req) }).allow; return { task: id => { const task = orchestrator.tasks?.get(id); return allowed && !!task && mayReadTask(task); }, agent: id => allowed && mayReadAgent(id), box: id => allowed && mayReadBox(id) }; }, send })) return;
        if (taskCostRoute(route, url, res, { executions: taskExecutions, refused: () => refusedRole("admin"), access: { task: id => { const task = orchestrator.tasks?.get(id); return task !== undefined && mayReadTask(task); }, agent: mayReadAgent, box: mayReadBox }, records: () => orchestrator.usage.since(0, Number.MAX_SAFE_INTEGER), rates: configuredRates, compacted: () => orchestrator.usage.compacted(), send })) return;
        let readingBuilt = false; let readingWorld: Parameters<typeof stageWorldOf<Task>>[1] | undefined; const childReferences = new Map<string, string[]>(), readingCache = new Map<string, ReturnType<typeof workReading>>();
        const readingFor = (task: Task) => { if (!readingBuilt) { readingBuilt = true; for (const row of orchestrator.tasks?.list() ?? []) if (row.origin?.parentId && mayReadTask(row)) { const ids = childReferences.get(row.origin.parentId) ?? []; ids.push(row.id); childReferences.set(row.origin.parentId, ids); } } let reading = readingCache.get(task.id); if (!reading) { const reference = (id: string, relation: "parent" | "dependency" | "collaboration") => workReference(id, relation, id => orchestrator.tasks?.get(id), mayReadTask); readingWorld ??= { undeliverableChats: new Set(outbox.problems().map(receipt => receipt.chatKey)), questions: questions.list(), agentIds: new Set(registry.list().map(agent => agent.id)), chatKeyOf: conversation => conversations.chatKeyFor(conversation), active: taskActive, checkPending }; reading = workReading(task, { stage: stageWorldOf(task, readingWorld!), checks: orchestrator.resultChecks.snapshot(task), verdicts: orchestrator.verifications.recordsFor(task.id, evidenceDigest(task)), references: [...(task.origin?.parentId ? [reference(task.origin.parentId, "parent")] : []), ...(task.blockedBy ?? []).map(id => reference(id, "dependency")), ...(childReferences.get(task.id) ?? []).map(id => reference(id, "collaboration"))] }); readingCache.set(task.id, reading); } return reading; };
        if (taskExecutionRoute(route, url, res, { executions: taskExecutions, access: { task: id => { const task = orchestrator.tasks?.get(id); return task !== undefined && mayReadTask(task); }, agent: mayReadAgent, box: mayReadBox }, record: id => ({ ...taskRecord(orchestrator.tasks!.get(id)!, { nameOf: id => registry.tryGet(id)?.profile.name ?? id, stageWorld: sideDoorStage, progressAccess: { agent: mayReadAgent, box: mayReadBox } }), reading: readingFor(orchestrator.tasks!.get(id)!) }), send })) return;
        const audienceAgents = new Set(registry.list().map(agent=>agent.id)), audiencePeople = new Set(principals.list().flatMap(person=>[person.id,...person.identities])); const taskView = (task: Task) => { const forks = orchestrator.pendingWork?.forks?.ofTask(task.id) ?? []; return { ...task, report: lastReport(task, 8000), ask: askOf(task), receipt: receiptOf(task, id => registry.has(id)), reading: readingFor(task), work:workRootSummary(task), workRoot:undefined, progress: summarizeTaskProgress(task, 128, { agent: mayReadAgent, box: mayReadBox }), needsApprovals: taskExecutions.approvals(task.id, { task: () => mayReadTask(task), agent: mayReadAgent, box: mayReadBox }, orchestrator.policy.pending()), stage: taskStage(task, sideDoorStage(task)), signOffBecause: signOffView(task, orchestrator.tasks!, id => registry.has(id), orchestrator.resultChecks), configVersions: switchesForTask(registry, task.id), ...(forks.length ? { forks } : {}), ...dependencyView(task, orchestrator.tasks!) }; };
        if (taskListRoute(route, url, res, { audience: task => taskAudience(task,audienceAgents,audiencePeople), pages: taskListPages, tasks: () => orchestrator.tasks?.list() ?? [], allowed: mayReadTask, detail: taskView, summary: task => ({ ...taskBoardRecord(task, { agent: mayReadAgent, box: mayReadBox }, id => registry.has(id)), reading: readingFor(task), signOffBecause: signOffView(task, orchestrator.tasks!, id => registry.has(id), orchestrator.resultChecks), ...dependencyView(task, orchestrator.tasks!) }), send })) return;
        if (route === "GET /api/tasks") {
          send(res, 200, { tasks: orchestrator.tasks?.list().filter(mayReadTask).map(taskView) ?? [] });
          return;
        }

        if (route === "GET /api/schedules") {
          const lastResults = new Map<string, ReturnType<typeof orchestrator.routineResults.list>[number]>();
          for (const entry of orchestrator.routineResults.list().filter(entry => mayReadAgent(entry.agentId))) if (!lastResults.has(entry.slug)) lastResults.set(entry.slug, entry);
          send(res, 200, {
            schedules: (await orchestrator.scheduler.status({ includeListeners: true })).filter(entry => mayReadBox(entry.boxId ?? registry.box.id)).map(entry => {
              const last = lastResults.get(entry.slug);
              return last === undefined ? entry : { ...entry, lastResult: { at: last.at, verdict: last.verdict, reason: last.reason, text: last.text.slice(0, 600), ...(last.result !== undefined ? { result: last.result } : {}) } };
            }),
            armed: process.env.AGENTBOX_SCHEDULER !== "0",
            // The places (INV-430): the view groups routines by the box they live in.
            boxes: registry.listBoxes().filter(box => mayReadBox(box.id)).map(box => ({ id: box.id, name: box.name })),
            defaultBox: registry.box.id,
            runnerAgents: registry.list().filter(agent => mayReadAgent(agent.id) && orchestrator.scheduler.runnerDecision({ slug: "", boxId: registry.defaultBox().id, runAs: agent.id }).agent !== undefined).map(agent => agent.profile.name),
          });
          return;
        }

        // Every result a routine's runs produced, newest first — delivered or not (INV-776).
        // Read like the list above: what a routine found is no more secret than that it ran.
        const runsRoute = await routineRunsRoute(route, url, orchestrator.scheduler, { readJson: () => readJson(req) as Promise<Record<string, unknown>>, refused: () => refused(), agentOf: nameOrId => { const agent = registry.tryGet(nameOrId) ?? registry.list().find(entry => entry.profile.name === nameOrId); return agent === undefined ? undefined : { id: agent.id, name: agent.profile.name }; }, mayReadAgent, conversationOf: conversationIdFor }) ?? await reminderRoute(route, orchestrator.pendingWork, { readJson: () => readJson(req) as Promise<Record<string, unknown>>, refused: () => refused(), agentName: id => registry.tryGet(id)?.profile.name, mayReadAgent }); if (runsRoute !== undefined) { if (runsRoute.status !== 0) send(res, runsRoute.status, runsRoute.body); return; } /* INV-1665 */ if (route === "GET /api/schedules/results") {
          const slug = url.searchParams.get("slug") ?? undefined;
          const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") ?? 50) || 50));
          send(res, 200, { results: orchestrator.routineResults.list({ ...(slug !== undefined ? { slug } : {}), limit }).filter(entry => mayReadAgent(entry.agentId)) });
          return;
        }

        // The URLs and their secrets. Admin only and never in /api/schedules, which any signed-in
        // session may read: a viewer who can see a hook secret can drive the box through it.
        if (route === "GET /api/hooks") {
          if (refusedRole("admin")) return;
          const hooked = await orchestrator.webhookRoutines();
          // Minted on sight rather than at save time: a routine's URL exists because the routine
          // does, and there is no separate act of creation for a person to forget.
          const rows = hooked.map(routine => {
            const record = webhooks.ensure(routine.boxId ?? orchestrator.registry.box.id, routine.slug);
            return {
              slug: routine.slug,
              name: routine.name,
              url: `${publicBase()}/hooks/${record.id}`,
              secret: record.secret,
              // Until when the pre-rotation secret still works (INV-116); null when none is live.
              previousUntil: liveSecrets(record).length > 1 ? record.previousUntil : null,
              fired: record.fired ?? 0,
              lastFiredAt: record.lastFiredAt ?? null,
              lastResult: record.lastResult ?? null,
            };
          });
          webhooks.prune(hooked.map(routine => ({ boxId: routine.boxId ?? orchestrator.registry.box.id, slug: routine.slug })));
          send(res, 200, { hooks: rows, reachable: process.env.AGENTBOX_PUBLIC_URL !== undefined });
          return;
        }

        if (route === "POST /api/hooks/rotate") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          const slug = String(body.slug ?? "");
          const record = webhooks.list().find(row => row.slug === slug);
          if (record === undefined) {
            send(res, 404, apiError("webhook-unknown", { slug }));
            return;
          }
          if (adminMintRefused({ at: new Date().toISOString(), event: "rotated", kind: "webhook", id: record.id, label: slug, by: caller.userId ?? "operator" })) return;
          const rotated = webhooks.rotate(record.id);
          log(`webhook ${record.id} (${slug}): secret rotated; the previous one works until ${rotated?.previousUntil}`);
          send(res, 200, { secret: rotated?.secret, previousUntil: rotated?.previousUntil ?? null });
          return;
        }

        // The rotation was because of a leak: end the overlap now rather than in a day.
        if (route === "POST /api/hooks/revoke-previous") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          const slug = String(body.slug ?? "");
          const record = webhooks.list().find(row => row.slug === slug);
          if (record === undefined) {
            send(res, 404, apiError("webhook-unknown", { slug }));
            return;
          }
          webhooks.revokePrevious(record.id);
          recordToken({ at: new Date().toISOString(), event: "revoked", kind: "webhook", id: record.id, label: slug, by: caller.userId ?? "operator", reason: "revoked" });
          log(`webhook ${record.id} (${slug}): previous secret revoked`);
          send(res, 200, { ok: true });
          return;
        }

        if (route === "POST /api/automations") {
          if (refused()) return;
          const body = await readJson(req);
          const name = typeof body.name === "string" ? body.name.trim() : "";
          const instruction = typeof body.body === "string" ? body.body.trim() : "";
          if (name === "") {
            send(res, 400, apiError("routine-needs-name"));
            return;
          }
          if (instruction === "") {
            send(res, 400, apiError("routine-needs-body"));
            return;
          }
          
          const box = orchestrator.boxClient();
          if (box === undefined) {
            send(res, 503, apiError("no-box"));
            return;
          }
          const slug = slugify(name), runAs = typeof body.agent === "string" && body.agent.trim() !== "" ? body.agent.trim() : undefined;
          const decision = orchestrator.scheduler.runnerDecision({ slug: "", boxId: registry.defaultBox().id, runAs }, id => registry.tryGet(id)?.profile.name ?? id);
          if (decision.reason) { send(res, 400, { error: decision.reason }); return; }

          const triggerType = typeof body.triggerType === "string" ? body.triggerType : "";
          let triggerLines = "";
          if (triggerType === "schedule") {
            const schedule = typeof body.schedule === "string" ? body.schedule.trim() : "";
            if (schedule === "") {
              send(res, 400, apiError("routine-needs-schedule"));
              return;
            }
            triggerLines = `schedule: "${schedule.replace(/"/g, '\\"')}"`;
          } else if (triggerType === "webhook") {
            triggerLines = `trigger: webhook`;
          } else if (triggerType === "message") {
            const match = typeof body.match === "string" ? body.match.trim() : "";
            if (match === "") {
              send(res, 400, apiError("routine-needs-pattern"));
              return;
            }
            triggerLines = `trigger: message\nmatch: "${match.replace(/"/g, '\\"')}"`;
          } else {
            send(res, 400, apiError("routine-trigger-invalid"));
            return;
          }
          
          const firstLine = (instruction.split("\n")[0] ?? "").trim().slice(0, 200).replace(/"/g, '\\"');
          let frontmatter = `---\nname: "${name.replace(/"/g, '\\"')}"\ndescription: "${firstLine}"\n${triggerLines}\n`;
          
          if (typeof body.agent === "string" && body.agent.trim() !== "") {
            frontmatter += `agent: "${body.agent.trim().replace(/"/g, '\\"')}"\n`;
          }
          if (typeof body.deliver === "string" && body.deliver.trim() !== "") {
            frontmatter += `deliver: "${body.deliver.trim().replace(/"/g, '\\"')}"\n`;
          }
          if (triggerType === "schedule" && typeof body.timezone === "string" && body.timezone.trim() !== "") {
            frontmatter += `timezone: "${body.timezone.trim().replace(/"/g, '\\"')}"\n`;
          }
          frontmatter += `paused: true\nauthored_by: web\n---\n`;
          
          const fileContent = frontmatter + instruction + "\n";
          const dirPath = `${skillsDir(registry.defaultBox())}/${slug}`; // orchestrator.boxClient() is the installation's own box
          
          try {
            // Refuse to overwrite an existing skill — renaming or editing is a different action.
            const existing = await box.readFile(`${dirPath}/${SKILL_FILENAME}`).catch(() => undefined);
            if (existing !== undefined) {
              send(res, 409, apiError("skill-exists", { slug }));
              return;
            }
            await box.exec(`mkdir -p '${dirPath}'`, { timeoutMs: 5000 });
            await box.writeFile(`${dirPath}/${SKILL_FILENAME}`, fileContent);
            await orchestrator.skills.refresh(true);
            log(`automation created: ${slug} (${triggerType})${caller.userId === undefined ? "" : ` by ${caller.userId}`}`);
            send(res, 200, { ok: true, slug });
          } catch {
            const reachable = await box.health().then(() => true, () => false);
            send(res, reachable ? 500 : 503, apiError(reachable ? "routine-write-failed" : "no-box"));
          }
          return;
        }

        if (route === "POST /api/schedules/run") {
          if (refused()) return;
          const slug = String((await readJson(req)).slug ?? ""), entry = (await orchestrator.scheduler.status()).find(row => row.slug === slug);
          const runner = entry && orchestrator.scheduler.runnerDecision({ slug, runAs: entry.agent, boxId: entry.boxId }).agent; // the agent that owns it, whose box decides (INV-2094)
          if (entry && callerRole !== "admin" && !(runner ? mayReadAgent(runner) : mayReadBox(entry.boxId ?? registry.box.id))) { send(res, 403, apiError("box-not-yours")); return; }
          const result = await orchestrator.scheduler.runNow(slug);
          if (!result.ok) {
            send(res, 400, { error: result.reason });
            return;
          }
          send(res, 200, { ok: true });
          return;
        }

        if (route === "POST /api/tasks") {
          if (refused()) return;
          const board = orchestrator.tasks;
          if (board === undefined) {
            send(res, 503, apiError("task-board-missing"));
            return;
          }
          const body = await readJson(req);
          const created = board.create({
            title: String(body.title ?? ""),
            ...(typeof body.description === "string" ? { description: body.description } : {}),
            requester: caller.userId ?? "web", origin: {kind:"user"},
            ...(typeof body.assigneeId === "string" && body.assigneeId !== "" ? { assigneeId: body.assigneeId } : {}),
            ...(typeof body.reviewerId === "string" && body.reviewerId !== "" ? { reviewerId: body.reviewerId } : {}),
          });
          if (created === undefined) {
            send(res, 400, apiError("task-needs-title"));
            return;
          }
          const waiting = credentialWaits.gate(created.id, caller.userId ?? "web"); // before it is anyone's to start (INV-1666): a credential its assignee lacks blocks it now, with a card
          send(res, 200, { task: taskView(board.get(created.id) ?? created), ...(waiting !== undefined ? { coverage: waiting.coverage } : {}) });
          return;
        }

        // Secrets an agent asked for (AskSecret): names and descriptions, never values.
        if (route === "GET /api/secrets/requests") {
          send(res, 200, { requests: [...pendingSecrets.values()].filter(entry => mayReadAgent(entry.agentId)) });
          return;
        }
        if (route === "POST /api/secrets/requests/answer" || route === "POST /api/secrets/requests/dismiss") {
          if (refusedRole("admin")) return;
          const body = await readJson(req), id = String(body.id ?? "");
          if (route === "POST /api/secrets/requests/dismiss") { send(res, 200, { dismissed: dismissSecret(secretAnswers, id, caller.userId ?? "operator") }); return; }
          if (typeof body.value === "string" && body.value !== "" && adminActRefused({ act: "vault.answer", subject: id })) return; // the request's id, never the value
          const saved = answerSecret(secretAnswers, id, typeof body.value === "string" ? body.value : "", caller.userId ?? "operator"); // straight to the vault (secret-requests.ts)
          if (saved === "saved") send(res, 200, { saved: true }); else if (saved === "unknown") send(res, 404, apiError("request-not-pending", { id })); else send(res, 400, apiError("value-required"));
          return;
        }

        // Desktops handed to the person (HandOverDesktop), and the hand-back.
        if (route === "GET /api/handover") {
          send(res, 200, { pending: [...pendingHandovers.values()].filter(entry => mayReadAgent(entry.agentId)) });
          return;
        }
        if (route === "POST /api/handover/back") {
          if (refused()) return;
          const body = await readJson(req);
          const agentId = String(body.agent ?? "");
          const handover = pendingHandovers.get(agentId);
          pendingHandovers.delete(agentId);
          if (handover === undefined) {
            send(res, 404, apiError("desktop-not-handed-over"));
            return;
          }
          orchestrator.bus.deliverSystem(
            agentId,
            `[The person handed the desktop back to you. Continue your task — start by taking a screenshot, because the screen changed while you were not there${typeof body.note === "string" && body.note.trim() !== "" ? `. They said: ${body.note.trim().slice(0, 300)}` : ""}.]`,
            handover.conversation ?? MAIN_CONVERSATION, handover.work
          );
          send(res, 200, { returned: true });
          return;
        }

        if (route === "POST /api/tasks/commit") {
          if (refused()) return;
          const board = orchestrator.tasks;
          if (board === undefined) {
            send(res, 503, apiError("task-board-missing"));
            return;
          }
          const body = await readJson(req);
          const committed = board.commit(String(body.id ?? ""), caller.userId ?? "web");
          if (committed === undefined) {
            send(res, 404, apiError("task-unknown", { task: String(body.id ?? "") }));
            return;
          }
          send(res, 200, { committed, task: board.get(String(body.id ?? "")) ? taskView(board.get(String(body.id ?? ""))!) : undefined });
          return;
        }

        const delivered = await taskDeliveryRoute(route, { board: orchestrator.tasks, refused: () => refused(), readJson: () => readJson(req), mayRead: mayReadTask, by: caller.userId ?? "web", view: taskView }); if (delivered) { if (delivered.status) send(res, delivered.status, delivered.body); return; }
        const checkResponse = await resultCheckRoute(route, url, { checks: orchestrator.resultChecks, tasks: orchestrator.tasks, refused: write => refusedRole(write ? "admin" : "viewer"), mayRead: mayReadTask, readJson: () => readJson(req), by: caller.userId ?? "web" }); if (checkResponse) { if (checkResponse.status) send(res, checkResponse.status, checkResponse.body); return; }
        const recoveredReply = await deliveryRecoveryRoute(route, url, { recovery: replyRecovery, refused: () => refusedRole("admin"), readJson: () => readJson(req), mayRead: row => mayReadAgent(row.agentId) && (!row.taskId || !orchestrator.tasks?.get(row.taskId) || mayReadTask(orchestrator.tasks.get(row.taskId)!)), by: caller.userId ?? "web" }); if (recoveredReply) { if (recoveredReply.status) send(res, recoveredReply.status, recoveredReply.body); return; }
        if (route === "POST /api/tasks/update") {
          if (refused()) return;
          const board = orchestrator.tasks;
          if (board === undefined) {
            send(res, 503, apiError("task-board-missing"));
            return;
          }
          const body = await readJson(req);
          const status = String(body.status ?? "");
          const blockedBy = parseBlockers(body.blockedBy); const blockerRefusal = blockedBy === undefined ? undefined : blockerProblem(board, String(body.id ?? ""), blockedBy); // what it waits on, set by a person (INV-1740)
          if (blockerRefusal !== undefined) { send(res, 400, apiError(blockerRefusal.code, blockerRefusal.vars)); return; }
          const updated = board.update(
            String(body.id ?? ""),
            {
              ...(isTaskStatus(status) ? { status } : {}), ...(parseLevel(body.level) !== undefined ? { level: parseLevel(body.level)! } : {}), // a person's own level (INV-1650)
              ...(typeof body.note === "string" && body.note.trim() !== ""
                ? { note: body.note }
                : {}),
              ...(typeof body.assigneeId === "string"
                ? { assigneeId: body.assigneeId === "" ? null : body.assigneeId }
                : {}),
              // A board is for telling tasks apart; renaming a row is ordinary curation.
              ...(typeof body.title === "string" && body.title.trim() !== ""
                ? { title: body.title }
                : {}),
              ...(typeof body.description === "string" ? { description: body.description } : {}),
              ...(typeof body.due === "string" ? { due: body.due.trim() === "" ? null : body.due } : {}),
              ...(typeof body.waitingOn === "string" ? { waitingOn: body.waitingOn.trim() === "" ? null : body.waitingOn } : {}),
              ...(typeof body.snoozeUntil === "string" ? { snoozeUntil: body.snoozeUntil.trim() === "" ? null : body.snoozeUntil } : {}), ...(blockedBy !== undefined ? { blockedBy } : {}),
            },
            caller.userId ?? "web"
          );
          if (updated === undefined) {
            send(res, 404, apiError("task-unknown", { task: String(body.id ?? "") }));
            return;
          }
          send(res, updated.coerced ? 409 : 200, { task: taskView(updated.task), ...(updated.coerced ? { note: updated.coerced, ...apiError("task-delivery-refused", { reason: updated.coerced }) } : {}) });
          return;
        }
        // A close proposal (INV-529) and its objection: the assignee's way of not waiting
        // on a requester who has moved on, and the requester's way of saying no.
        if (route === "POST /api/tasks/propose-close" || route === "POST /api/tasks/oppose-close") {
          if (refused()) return;
          const board = orchestrator.tasks;
          if (board === undefined) {
            send(res, 503, apiError("task-board-missing"));
            return;
          }
          const body = await readJson(req);
          const who = caller.userId ?? "web";
          const result =
            route === "POST /api/tasks/propose-close"
              ? board.proposeClose(String(body.id ?? ""), who, String(body.reason ?? ""))
              : board.opposeClose(String(body.id ?? ""), who, typeof body.note === "string" ? body.note : undefined);
          if ("refused" in result) {
            send(res, 409, { error: result.refused });
            return;
          }
          send(res, 200, { task: result.task ? taskView(result.task) : undefined });
          return;
        }

        // Scopes: named authority bundles (tools + secret grants). Admin only, because
        // a scope is who-may-do-what for every agent placed in it.
        if (route === "GET /api/scopes") {
          if (refusedRole("admin")) return;
          send(res, 200, { scopes: orchestrator.scopes?.list() ?? [], allTools: ALL_TOOLS });
          return;
        }

        if (route === "POST /api/scopes") {
          if (refusedRole("admin")) return;
          if (orchestrator.scopes === undefined) {
            send(res, 503, apiError("scopes-missing"));
            return;
          }
          const body = await readJson(req);
          if (!Array.isArray(body.scopes)) {
            send(res, 400, apiError("scopes-array"));
            return;
          }
          const scopes = (body.scopes as Record<string, unknown>[])
            .filter(s => typeof s.name === "string" && s.name.trim() !== "")
            .map(s => ({
              id: typeof s.id === "string" ? s.id : "",
              name: s.name as string,
              ...(Array.isArray(s.tools) ? { tools: (s.tools as unknown[]).filter((t): t is string => typeof t === "string") } : {}),
              secretIds: Array.isArray(s.secretIds)
                ? (s.secretIds as unknown[]).filter((x): x is string => typeof x === "string")
                : [],
              ...(Array.isArray(s.egressHosts) ? { egressHosts: (s.egressHosts as unknown[]).filter((h): h is string => typeof h === "string") } : {}),
              ...(typeof s.filesRoot === "string" ? { filesRoot: s.filesRoot } : {}),
            }));
          if (adminActRefused(...scopeActs(orchestrator.scopes.list(), scopes))) return;
          orchestrator.scopes.save(scopes);
          log(`scopes updated (${scopes.length})`);
          send(res, 200, { scopes: orchestrator.scopes.list() });
          return;
        }

        // The credential vault: names, descriptions and grants — never values. Admin
        // only, because a secret's grants are who-may-do-what.
        if (route === "GET /api/vault") {
          if (refusedRole("admin")) return;
          send(res, 200, { secrets: vault.list(), neededBy: secretsNeededBy(orchestrator.credentials, registry.list().map(agent => agent.id), registry.listBoxes().flatMap(box => orchestrator.skillsFor(box.id).current().skills)) }); // who needs each, for the Secrets list (INV-1666)
          return;
        }

        if (route === "POST /api/vault") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          const id = typeof body.id === "string" ? body.id.trim() : "";
          if (id === "") {
            send(res, 400, apiError("secret-needs-id"));
            return;
          }
          const grants: Grant[] = Array.isArray(body.grants)
            ? (body.grants as Record<string, unknown>[])
                .filter(g => typeof g.holder === "string" && g.holder !== "")
                .map(g => ({
                  holder: g.holder as string,
                  ...(typeof g.expiresAt === "string" && g.expiresAt !== ""
                    ? { expiresAt: g.expiresAt }
                    : {}),
                }))
            : [];
          if (adminActRefused({ act: "vault.save", subject: id, after: grants.map(grant => grant.holder).join(", ") })) return; // the name and who may use it, never the value
          vault.setSecret({
            id,
            ...(typeof body.description === "string" ? { description: body.description } : {}),
            ...(typeof body.value === "string" && body.value !== "" ? { value: body.value } : {}),
            grants, ...(body.kind === "git" ? { kind: "git" as const } : body.kind === null ? { kind: null } : {}), // git: delivered to git by helper, not to the environment (INV-1408)
            // Where it may be typed into a page (INV-402). Sent as a list or a comma string.
            ...(Array.isArray(body.domains)
              ? { domains: (body.domains as unknown[]).filter((d): d is string => typeof d === "string").map(d => d.trim()).filter(Boolean) }
              : typeof body.domains === "string"
                ? { domains: body.domains.split(",").map(d => d.trim()).filter(Boolean) }
                : {}),
          });
          log(`vault: saved secret ${id}`);
          send(res, 200, { secrets: vault.list() });
          return;
        }

        // Connected services (INV-422): an admin starts an authorization or pastes app
        // credentials; the token lands in the vault under oauth:<provider>, granted to
        // whoever the admin named, and is never returned by any route.
        if (route === "GET /api/connectors") {
          if (refusedRole("admin")) return;
          send(res, 200, { providers: oauth.providers(localeOf(req, url)), connected: oauth.connected(), redirectUri: oauthCallbackUrl(req) });
          return;
        }

        if (route === "POST /api/connectors/begin" || route === "POST /api/connectors/connect") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          const grants: Grant[] = typeof body.grant === "string" && body.grant.trim() !== "" ? [{ holder: body.grant.trim() }] : [];
          const input = {
            provider: String(body.provider ?? ""),
            clientId: String(body.clientId ?? ""),
            clientSecret: String(body.clientSecret ?? ""),
            grants,
          };
          try {
            if (route === "POST /api/connectors/begin") {
              const redirectUri = oauthCallbackUrl(req);
              const scopes = typeof body.scopes === "string" ? body.scopes.split(/[\s,]+/).filter(Boolean) : undefined;
              const started = oauth.begin({ ...input, redirectUri, ...(scopes !== undefined ? { scopes } : {}) });
              log(`connectors: ${input.provider} authorization started`);
              send(res, 200, { url: started.url });
            } else {
              if (adminActRefused({ act: "connector.connect", subject: input.provider, ...(grants[0] ? { to: grants[0].holder } : {}) })) return;
              const done = await oauth.connect(input);
              log(`connectors: ${done.provider} connected`);
              send(res, 200, { connected: oauth.connected() });
            }
          } catch (error) {
            send(res, 400, { error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }

        // ── memory, browsed and corrected (INV-426) ─────────────────────────────
        // Authorization is the same question every driving route asks — may this
        // caller act on this agent — applied to the list too, so a summary never names
        // an agent the caller could not open.
        if (route === "GET /api/memory") {
          if (refused()) return;
          const visible = registry.list().filter(agent => agent.profile.hidden !== true && mayReadAgent(agent.id));
          const boxes = registry.listBoxes().filter(box => mayReadBox(box.id)).map(box => ({
            id: box.id, name: box.name,
            owner: box.members !== "everyone" && box.members.length === 1 ? principals.byId(box.members[0]!)?.name : undefined,
          }));
          send(res, 200, { boxes, agents: memoryAdmin.summary(visible) });
          return;
        }
        if (route === "GET /api/memory/agent") {
          const agentId = url.searchParams.get("agent") ?? "";
          if (!registry.has(agentId)) {
            send(res, 404, apiError("agent-unknown", { agent: agentId }));
            return;
          }
          if (refused(agentId)) return;
          if (!mayReadAgent(agentId)) { send(res, 403, apiError("box-not-yours")); return; }
          send(res, 200, { agent: agentId, ...memoryAdmin.detail(agentId) });
          return;
        }
        // The standing files (INV-777): read and written on the host, the copy that counts; a
        // write is pushed to the agent's box so the copy it may edit is current.
        if (route === "GET /api/standing") {
          const agentId = url.searchParams.get("agent") ?? "";
          if (!registry.has(agentId)) {
            send(res, 404, apiError("agent-unknown", { agent: agentId }));
            return;
          }
          if (refused(agentId)) return;
          send(res, 200, { agent: agentId, cap: STANDING_BYTE_CAP, files: readStanding(registry.dirFor(agentId), registry.get(agentId).profile.name) });
          return;
        }
        if (route === "POST /api/standing") {
          const body = await readJson(req);
          const agentId = String(body.agent ?? "");
          if (!registry.has(agentId)) {
            send(res, 404, apiError("agent-unknown", { agent: agentId }));
            return;
          }
          if (refused(agentId)) return;
          const name = String(body.name ?? "");
          if (!isStandingName(name) || typeof body.text !== "string") {
            send(res, 400, apiError("standing-file-name", { names: STANDING_FILES.join(", ") }));
            return;
          }
          const agent = registry.get(agentId);
          const result = writeStanding(registry.dirFor(agentId), agent.profile.name, name, body.text, "person");
          if (!result.ok) {
            send(res, 413, { error: result.refusal });
            return;
          }
          log(`standing: ${caller.userId ?? "operator"} edited ${name} of ${agent.profile.name}`);
          void orchestrator.syncStanding(agentId).catch(() => undefined);
          send(res, 200, { ok: true, files: readStanding(registry.dirFor(agentId), agent.profile.name) });
          return;
        }
        if (route === "POST /api/memory/change") {
          const body = await readJson(req);
          const agentId = String(body.agent ?? "");
          if (!registry.has(agentId)) {
            send(res, 404, apiError("agent-unknown", { agent: agentId }));
            return;
          }
          if (refused(agentId)) return;
          const scope = body.scope === "shared" ? "shared" : "own";
          const result = memoryAdmin.change({
            agentId,
            scope,
            key: String(body.key ?? ""),
            version: String(body.version ?? ""),
            ...(typeof body.text === "string" ? { text: body.text } : {}),
            by: caller.userId ?? "operator",
          });
          if (result.ok) {
            log(`memory: ${caller.userId ?? "operator"} ${typeof body.text === "string" ? "edited" : "withdrew"} a ${scope} line of ${registry.get(agentId).profile.name}`);
            send(res, 200, { ok: true, ...(result.version !== undefined ? { version: result.version } : {}), ...memoryAdmin.detail(agentId) });
          } else if (result.conflict) {
            send(res, 409, { error: result.why, current: result.current ?? null });
          } else {
            send(res, 400, { error: result.why });
          }
          return;
        }
        if (route === "POST /api/memory/source") {
          const body = await readJson(req);
          const agentId = String(body.agent ?? "");
          if (!registry.has(agentId)) {
            send(res, 404, apiError("agent-unknown", { agent: agentId }));
            return;
          }
          if (refused(agentId)) return;
          const source = String(body.source ?? "");
          if (body.action === "preview") {
            send(res, 200, memoryAdmin.sourceImpact(agentId, source));
            return;
          }
          if (body.action !== "withdraw") {
            send(res, 400, apiError("preview-or-withdraw"));
            return;
          }
          const result = memoryAdmin.withdrawSource({
            agentId,
            source,
            version: String(body.version ?? ""),
            by: caller.userId ?? "operator",
          });
          if (result.ok) {
            log(`memory: ${caller.userId ?? "operator"} withdrew source ${source} for ${registry.get(agentId).profile.name}`);
            send(res, 200, { ok: true, ...memoryAdmin.detail(agentId) });
          } else if (result.conflict) send(res, 409, { error: result.why });
          else send(res, 400, { error: result.why });
          return;
        }

        if (route === "POST /api/vault/remove") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          if (adminActRefused({ act: "vault.remove", subject: String(body.id ?? "") })) return;
          vault.removeSecret(String(body.id ?? ""));
          send(res, 200, { secrets: vault.list() });
          return;
        }

        // The chat channels: which exist, which are running, and the people who may
        // use them. The roster is the access-control list now, not a flat allow list.
        // The bridges to other people's tools: what is running, and how much of every
        // agent's prompt each one is spending.
        const clientTokens = await clientTokenRoute(route, { readJson: () => readJson(req), userId: caller.userId, role: callerRole, principals, tokens: mcpTokens, freshSignIn });
        if (clientTokens !== undefined) { if (route === "POST /api/client-tokens/revoke") v1.ended(); send(res, clientTokens.status, clientTokens.body); return; } // tokens for /api/v1; a revoked one's streams and desktops close
        const devicesReply = await deviceRoute(route, { readJson: () => readJson(req), userId: caller.userId, role: callerRole, principals, devices: v1.devices, freshSignIn, publicUrl: configuredPublicUrl,
          relay: pairingRelay(phoneRelay, principals.installation().mode) }); // personal: through the relay (INV-2327)
        if (devicesReply !== undefined) { send(res, devicesReply.status, devicesReply.body); return; } // a person's phones (INV-2214)
        const relayReply = await phoneRelayRoute(route, { relay: phoneRelay, role: callerRole, readJson: () => readJson(req) }); // the Mac going to sleep, told to phones (INV-2327)
        if (relayReply !== undefined) { send(res, relayReply.status, relayReply.body); return; }
        if (route === "POST /api/mcp/tokens") {
          if (refusedRole("driver")) return;
          const fresh = freshSignIn(); if (!fresh.ok) { send(res, 403, fresh.error); return; }
          const body = await readJson(req);
          const owner = caller.userId ?? (String(body.principalId ?? "") || (soleAdmin(principals.list()) ?? "")); // nobody signed in: the one admin (INV-1681)
          if (owner === "" || (caller.userId === undefined && !principals.list().some(person => person.id === owner))) {
            send(res, 400, apiError("token-needs-person", { admins: principals.list().filter(person => person.role === "admin").length }));
            return;
          }
          let minted: ReturnType<typeof mcpTokens.mint>; // its line first: none is made when it cannot be written (INV-2313)
          try { minted = mcpTokens.mint(owner, String(body.label ?? ""), new Date(), caller.userId === undefined ? "person" : "sign-in", caller.userId ?? "operator", fresh.signedInAt); }
          catch { send(res, 503, apiError("admin-ledger-failed")); return; }
          log(`mcp token issued to ${owner} (${minted.label})`);
          send(res, 200, { token: minted.token, label: minted.label, createdAt: minted.createdAt });
          return;
        }

        if (route === "POST /api/mcp/tokens/revoke") {
          if (refusedRole("driver")) return;
          const body = await readJson(req);
          // A driver may only revoke their own; an admin may revoke anyone's.
          const isAdmin = roleAtLeast(caller.userId === undefined ? "admin" : principals.roleOf(caller.userId), "admin");
          if (!mcpTokens.revoke(String(body.createdAt ?? ""), entry => entry.principalId === caller.userId || isAdmin, caller.userId ?? "operator")) {
            send(res, 404, apiError("token-not-yours"));
            return;
          }
          send(res, 200, { revoked: true });
          return;
        }

        if (route === "POST /api/extensions/reload") {
          if (refused()) return;
          const applied = await orchestrator.reloadExtensions();
          if (applied === undefined) {
            send(res, 409, apiError("extensions-missing"));
            return;
          }
          send(res, 200, { ok: true, ...applied });
          return;
        }

        // Operator rules (INV-427): what they are, what was ignored, and a re-read after an
        // edit — the edge reloads, like MCP servers; every change lands in the policy log.
        if (route === "GET /api/rules") {
          if (refusedRole("admin")) return;
          send(res, 200, { rules: orchestrator.rules.list(), ignored: orchestrator.rules.ignored() });
          return;
        }
        if (route === "POST /api/rules/reload") {
          if (refusedRole("admin")) return;
          if (adminActRefused({ act: "policy.rules-reload" })) return; // policy.jsonl says which rules loaded; this says who asked
          orchestrator.rules.reload();
          send(res, 200, { ok: true, rules: orchestrator.rules.list(), ignored: orchestrator.rules.ignored() });
          return;
        }

        if (route === "POST /api/mcp/reload") {
          if (refused()) return;
          // The edges reload; the core does not (R36). An operator edited mcpServers in
          // config.json and wants it applied without dropping the Feishu socket.
          const applied = orchestrator.reloadMcp();
          if (applied === undefined) {
            send(res, 409, apiError("mcp-not-from-config"));
            return;
          }
          send(res, 200, { ok: true, ...applied, servers: orchestrator.mcp.statuses() });
          return;
        }

        if (route === "GET /api/mcp") {
          send(res, 200, {
            setup: { admins: principals.list().filter(person => person.role === "admin").length, bootstrap: bootstrapPending() },
            servers: callerRole === "admin" ? orchestrator.mcp.statuses() : [], // the installation's, so an admin's (INV-2083)
            budget: TOOL_BUDGET_WARNING,
            extensions: callerRole === "admin" ? orchestrator.extensions?.current() ?? null : null,
            // Never the secrets — only that they exist, whose they are, and when; to anyone but an admin, only their own (INV-2083).
            // `mine` for nobody signed in is the one admin's (INV-1681).
            tokens: mcpTokens.list().filter(entry => callerRole === "admin" || entry.principalId === caller.userId)
              .map(entry => ({ ...entry, mine: entry.principalId === (caller.userId ?? soleAdmin(principals.list())) })),
          });
          return;
        }

        if (route === "GET /api/channels") {
          if (refusedRole("admin")) return;
          invites.dropWhere(invite => invite.expiresAt < Date.now());
          const publicUrl = configuredPublicUrl();
          send(res, 200, {
            bootstrapPending: caller.userId === undefined && bootstrapPending(),
            publicUrl: publicUrl ?? "",
            publicUrlLocked: configCredentialSource("AGENTBOX_PUBLIC_URL") === "environment",
            feishuCallbackTemplate: signInCallbackUrl(publicUrl, "CHANNEL_ID"),
            channels: channels.list(localeOf(req, url)), // each status in the reader's language (INV-1702)
            // The doors as records (docs/22 §2): what the settings dialog edits.
            // Credentials are reported as present/absent, never as values.
            records: channelRecords.map(record => ({
              id: record.id,
              type: record.type,
              name: record.name,
              defaultAgent: record.defaultAgent,
              groupMessages: record.groupMessages ?? "all",
              grandfathered: record.id === record.type,
              credentialsSet: channelCredentialsSet(record),
              envBase: channelEnvBase(record.id),
            })),
            agents: registry
              .list()
              .filter(record => record.profile.hidden !== true)
              .map(record => ({ id: record.id, name: record.profile.name })),
            principals: principals.list().map(person => ({
              ...person, usableSignIns: usableSignIns(person), retiredSignIns: person.identities.filter(identity => retiredSignIn(person, identity)),
            })), installation: principals.installation(),
            knocks: [...knocks.values()],
            invites: invites.list().map(({ code, role, principalId, expiresAt }) => ({ code, role, principalId, expiresAt })),
          });
          return;
        }

        if (route === "POST /api/channels/public-url") {
          if (refusedRole("admin")) return;
          if (configCredentialSource("AGENTBOX_PUBLIC_URL") === "environment") {
            send(res, 409, apiError("public-url-from-env", { url: process.env.AGENTBOX_PUBLIC_URL ?? "" }));
            return;
          }
          const body = await readJson(req);
          const nonLocal = (exposure?.level ?? "local") !== "local";
          const parsed = parsePublicUrlInput(body.publicUrl, nonLocal);
          if ("error" in parsed) {
            send(res, 400, apiError(parsed.error));
            return;
          }
          if (parsed.url === null && nonLocal && !exposure?.behindGateway && process.env.AGENTBOX_INSECURE !== "1") {
            send(res, 400, apiError("public-url-https"));
            return;
          }
          if (adminActRefused({ act: "channel.public-url", after: parsed.url ?? "" })) return;
          saveConfig({ env: { AGENTBOX_PUBLIC_URL: parsed.url } });
          reapplyConfigEnv(loadConfig());
          log(`channels: AGENTBOX_PUBLIC_URL ${parsed.url ? `set to ${parsed.url}` : "cleared"}`);
          send(res, 200, { publicUrl: configuredPublicUrl() ?? "" });
          return;
        }

        // A door made or edited from the settings dialog. id and type are immutable
        // (they are identity — docs/22 §4); name and defaultAgent change freely and
        // take effect at once; a new door's adapter registers at startup, so adding
        // one answers with restartNeeded.
        if (route === "POST /api/channels/records") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          const id = String(body.id ?? "").trim();
          const type = String(body.type ?? "feishu");
          if (type !== "feishu" && type !== "dingtalk" && type !== "telegram" && type !== "tailmsg") {
            send(res, 400, apiError("channel-type-unknown", { type }));
            return;
          }
          const defaultAgent =
            body.defaultAgent === undefined ? undefined : String(body.defaultAgent);
          if (defaultAgent !== undefined && defaultAgent !== "") {
            try {
              registry.resolve(defaultAgent);
            } catch {
              send(res, 400, apiError("agent-named-unknown", { agent: defaultAgent }));
              return;
            }
          }
          const groupMessages =
            body.groupMessages === "all" || body.groupMessages === "addressed"
              ? (body.groupMessages as "all" | "addressed")
              : undefined;
          if (body.groupMessages !== undefined && groupMessages === undefined) {
            send(res, 400, apiError("group-messages"));
            return;
          }
          const tailmsg = type === "tailmsg" ? parseTailmsgRecordConfig(body.tailmsg) : undefined;
          if (typeof tailmsg === "string") {
            send(res, 400, { error: tailmsg });
            return;
          }
          const appId = typeof body.appId === "string" ? body.appId.trim() : "";
          const appSecret = typeof body.appSecret === "string" ? body.appSecret.trim() : "";
          if ((appId !== "") !== (appSecret !== "")) {
            const base = channelEnvBase(id);
            const [idKey, secretKey] = type === "dingtalk"
              ? [`${base}_CLIENT_ID`, `${base}_CLIENT_SECRET`]
              : [`${base}_APP_ID`, `${base}_APP_SECRET`];
            send(res, 400, apiError("channel-app-unset", { id: idKey, secret: secretKey }));
            return;
          }
          const wasKnown = channelRecords.some(record => record.id === id);
          if (adminActRefused({ act: "channel.save", subject: id, after: type }, ...(appId !== "" ? [{ act: "channel.credentials", subject: id }] : []))) return;
          let updated: ReturnType<typeof upsertChannelRecord> | undefined;
          try {
            updated = upsertChannelRecord(
              channelRecordsPath,
              {
                id,
                type,
                ...(typeof body.name === "string" ? { name: body.name } : {}),
                ...(defaultAgent !== undefined ? { defaultAgent } : {}),
                ...(groupMessages !== undefined ? { groupMessages } : {}),
                ...(tailmsg !== undefined ? { tailmsg } : {}),
              },
              registry.box.id
            );
          } catch (error) {
            send(res, 400, { error: error instanceof Error ? error.message : String(error) });
            return;
          }
          // Live for routing: defaultAgentFor and incarnationOf read these directly,
          // so a changed default applies to the next message without a restart.
          channelRecords.splice(0, channelRecords.length, ...updated);
          for (const record of updated) channelIncarnations.set(record.id, record.incarnation);
          let credentialsSaved = false;
          if (appId !== "" && appSecret !== "") {
            const base = channelEnvBase(id);
            // Into the config's env map, beside the other channel credentials —
            // where they live long-term is the docs/15 decision; this follows the
            // installation's existing convention rather than preempting it. The
            // names follow each vendor's own vocabulary, like the grandfathered
            // pairs do: Feishu apps have app ids, DingTalk apps have client ids.
            saveConfig({
              env:
                type === "dingtalk"
                  ? { [`${base}_CLIENT_ID`]: appId, [`${base}_CLIENT_SECRET`]: appSecret }
                  : { [`${base}_APP_ID`]: appId, [`${base}_APP_SECRET`]: appSecret },
            });
            credentialsSaved = true;
          }
          // A door whose credentials are in hand opens *now* — registerAndStart
          // refuses when the name is already live, so this is exactly the boot-time
          // registration, just later. Only replacing the credentials of an
          // already-running adapter still takes a restart.
          let started = false;
          if (type === "feishu" || type === "dingtalk") {
            const base = channelEnvBase(id);
            const savedEnv = loadConfig().env ?? {};
            const idKey = type === "feishu" ? `${base}_APP_ID` : `${base}_CLIENT_ID`;
            const secretKey = type === "feishu" ? `${base}_APP_SECRET` : `${base}_CLIENT_SECRET`;
            const liveAppId = appId !== "" ? appId : (process.env[idKey] ?? savedEnv[idKey]);
            const liveSecret =
              appSecret !== "" ? appSecret : (process.env[secretKey] ?? savedEnv[secretKey]);
            if (
              typeof liveAppId === "string" &&
              liveAppId !== "" &&
              typeof liveSecret === "string" &&
              liveSecret !== ""
            ) {
              const liveDoor =
                type === "feishu"
                  ? (() => {
                      const door = new FeishuChannel(
                        liveAppId,
                        liveSecret,
                        line => log(line),
                        ingress,
                        id,
                        sentRoots
                      );
                      door.meetingRemoteControl =
                        channelRecords.find(entry => entry.id === id)?.meetingRemoteControl === true;
                      door.lastInboundAt = () => lastInboundFor(id);
                      door.alreadyHandled = handledAlready;
                      door.recentThreads = () => recentThreadsFor(id);
                      return door;
                    })()
                  : (() => {
                      const door = new DingTalkChannel(
                        liveAppId,
                        liveSecret,
                        line => log(line),
                        ingress,
                        process.env[`${base}_CARD_TEMPLATE_ID`],
                        process.env[`${base}_TASK_CARD_TEMPLATE_ID`],
                        id
                      );
                      door.alreadyHandled = handledAlready;
                      return door;
                    })();
              started = channels.registerAndStart(liveDoor, STARTING);
            }
          } else if (type === "tailmsg") {
            started = channels.registerAndStart(tailmsgDoorFromRecord(updated.find(record => record.id === id)!, tailmsgDoorDeps), STARTING);
          }
          log(
            `channel records: ${id} ${wasKnown ? "updated" : "added"}` +
              (credentialsSaved ? " (credentials saved)" : "") +
              (started ? " (door opened live)" : "")
          );
          send(res, 200, { restartNeeded: credentialsSaved && !started && wasKnown, started });
          return;
        }

        if (route === "POST /api/channels/records/remove") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          const id = String(body.id ?? "").trim();
          let updated: ReturnType<typeof upsertChannelRecord> | undefined;
          try {
            if (adminActRefused({ act: "channel.remove", subject: id })) return;
            updated = removeChannelRecord(channelRecordsPath, id, registry.box.id);
          } catch (error) {
            send(res, 400, { error: error instanceof Error ? error.message : String(error) });
            return;
          }
          channelRecords.splice(0, channelRecords.length, ...updated);
          channelIncarnations.delete(id);
          log(`channel records: ${id} removed`);
          send(res, 200, { restartNeeded: true });
          return;
        }

        const peopleReply = await peopleRoute(route, { principals, invites, newCode: newInviteCode, refusedAdmin: () => refusedRole("admin", currentCallerRole()), readJson: () => readJson(req),
          signOut: id => { v1.endAccess([id], false, caller.userId ?? "operator"); return epochs.bump(id); }, // removed, or signed out everywhere: their devices too (INV-2214)
          currentSessionIdentity: "sessionIdentity" in decision && gatewayCaller.userId === undefined ? decision.sessionIdentity : undefined,
          usableSignIns, retiredSignIn, planRemoval: (person, kept, disposition) => planBoxDispositions(personalBoxes, person, kept, disposition, personalQuota, mayProvision, residentRules, { identity: caller.userId, record: adminAct }),
          boxesOf: id => ({ quota: personalQuotaFor(id, loadConfig(), directoryQuotaContext(id)) ?? null, held: personalBoxesOf(registry.listBoxes(), id).length }), lastActive: people => lastActiveByPrincipal(mergePaths(), people),
          doorType: door => channelRecords.find(record => record.id === door)?.type, publicUrl: configuredPublicUrl(), callerId: () => caller.userId, log,
          disk: () => diskWatch.notice(), ledger: () => auditStatus(auditLedgerAt(join(agentboxHome(), ADMINISTRATION_LEDGER)), auditLedgerAt(join(agentboxHome(), TOKENS_LEDGER))), // INV-2337
          freshSignIn, signInEnded: identity => v1.endAccess([identity], true, caller.userId ?? "operator"), // an invite is a credential; a sign-in taken ends its devices (INV-2214)
          recordInvite: invite => appendTokenRecord(join(agentboxHome(), TOKENS_LEDGER), { at: new Date().toISOString(), event: "minted", kind: "invite", ...invite, by: caller.userId ?? "operator" }),
          record: adminAct });
        if (peopleReply !== undefined) { if (peopleReply.status !== 0) send(res, peopleReply.status, peopleReply.body); return; }
        const activationReply = await activationRoute(route, url.searchParams, { ...admissionDeps, admission: orgAdmission, refusedAdmin: () => refusedRole("admin", currentCallerRole()), readJson: () => readJson(req),
          callerId: () => caller.userId, doors: () => channelRecords, onboarding, boxesHeld: id => personalBoxesOf(registry.listBoxes(), id).length });
        if (activationReply !== undefined) { if (activationReply.status !== 0) send(res, activationReply.status, activationReply.body); return; }

        // One click on a knock. The person is told on the channel they knocked from,
        // because "approved silently" reads as "still ignored" from their side.
        if (route === "POST /api/channels/approve") {
          if (refusedRole("admin")) return; principals.requireOrganisation(); // a knock lets a new person in (INV-1689)
          const body = await readJson(req);
          const identity = String(body.identity ?? "");
          const knock = knocks.get(identity);
          // Through a door whose directory covers them it is an activation: the person, their box and their agent as any activation makes them (INV-2221, INV-2220).
          const role0 = activationRole(body.role ?? "driver"), door0 = identity.split(":")[0] ?? "";
          const activated = role0 === undefined ? undefined : orgAdmission.approveRequest(identity, role0, caller.userId ?? "operator", knock !== undefined);
          if (activated !== undefined) {
            knocks.delete(identity); void channels.push(door0, identity, tr("access.activated", doorLocale(door0)));
            send(res, 200, { principals: principals.list(), knocks: [...knocks.values()] }); return;
          }
          if (knock === undefined) { send(res, 404, apiError("knock-unknown")); return; }
          // The CAS half of the knock: commit only if the world the knock was
          // observed in is still the world now. A replaced door or an identity that
          // got linked some other way in the meantime makes this approval stale —
          // stamping it through anyway is how an old tenant's subject inherits a
          // new tenant's access.
          if (knock.incarnation !== incarnationOf(identity) || principals.isKnown(identity)) {
            knocks.delete(identity);
            send(res, 409, {
              error:
                "That knock went stale — the channel was replaced or the id is already " +
                "linked. Ask them to send another message.",
            });
            return;
          }
          const role: Role = body.role === "viewer" || body.role === "admin" ? body.role : "driver";
          if (adminActRefused({ act: "people.add", person: identity, subject: identity, after: role, reason: "a knock approved" })) return;
          const roster = principals.list();
          roster.push({ id: identity, name: knock.senderLabel, role, identities: [identity] });
          principals.save(roster);
          knocks.delete(identity);
          log(`channel approve: ${identity} (${knock.senderLabel}) as ${role}`);
          void channels.push(
            knock.channel,
            identity,
            `You're in as ${role}. Just say what you need done; @AgentName first picks who does it.`
          );
          send(res, 200, { principals: principals.list(), knocks: [...knocks.values()] });
          return;
        }

        if (route === "POST /api/channels/dismiss") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          knocks.delete(String(body.identity ?? ""));
          send(res, 200, { knocks: [...knocks.values()] });
          return;
        }

        // Replaces the whole people roster. Only an admin edits who may do what —
        // otherwise a driver could promote themselves, which is the access-control
        // check being decorative.
        if (route === "POST /api/principals") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          if (!Array.isArray(body.principals)) {
            send(res, 400, apiError("principals-array"));
            return;
          }
          const roster: Principal[] = [];
          for (const raw of body.principals as Record<string, unknown>[]) {
            const name = typeof raw.name === "string" ? raw.name.trim() : "";
            if (name === "") continue;
            const role: Role =
              raw.role === "admin" || raw.role === "driver" ? (raw.role as Role) : "viewer";
            const identities = Array.isArray(raw.identities)
              ? (raw.identities as unknown[]).filter((i): i is string => typeof i === "string")
              : [];
            roster.push({
              id: typeof raw.id === "string" && raw.id !== "" ? raw.id : (identities[0] ?? name),
              name,
              role,
              identities,
            });
          }
          principals.reload();
          const previous = principals.list();
          if (leavesNoAdmin(previous, roster)) { send(res, 409, apiError("last-admin")); return; } // INV-2053
          if (previous.some(person => !roster.some(next => next.id === person.id))) {
            send(res, 409, apiError("principals-use-remove")); return;
          }
          if (claimedTwice(roster)) { send(res, 409, apiError("principals-identity-twice")); return; }
          if (!recorded(adminAct, ...rosterActs(previous, roster))) { send(res, 503, apiError("admin-ledger-failed")); return; } // written before it changes (INV-2313)
          principals.save(roster);
          const dropped = previous.flatMap(person => person.identities.filter(identity => !(roster.find(next => next.id === person.id)?.identities ?? []).includes(identity)));
          if (dropped.length > 0) v1.endAccess(dropped, true, caller.userId ?? "operator"); // a sign-in a save took away ends its devices (INV-2214)
          log(`principals roster updated (${roster.length} people)`);
          send(res, 200, { principals: principals.list() });
          return;
        }

        // Ending a standing grant. The next identical action asks again.
        if (route === "POST /api/policy/revoke") {
          if (refused()) return;
          const body = await readJson(req);
          const fingerprint = String(body.fingerprint ?? ""), grant = orchestrator.policy.standingGrants().find(item => item.fingerprint === fingerprint);
          if (grant && !seesAgent(grant.agentId)) { send(res, 403, apiError("role-needed", { need: "admin", role: callerRole })); return; } // another box's grant
          const revoked = orchestrator.policy.revokeStanding(fingerprint);
          if (!revoked) {
            send(res, 404, apiError("standing-approval-unknown"));
            return;
          }
          send(res, 200, { revoked: true });
          return;
        }

        if (await workFileRoute(route, url, res, { send, box: id => {
          const own = registry.defaultBox(), entry = id === null ? own : registry.boxById(id);
          if (!entry || !mayReadBox(entry.id)) return undefined;
          return entry.id === own.id ? { work: workRootOf(own), client: orchestrator.boxClient() }
            : { work: workDir(entry), client: orchestrator.boxClientById(entry.id) };
        } })) return;

        if (route === "POST /api/file") {
          // The other direction: a person hands the agent a document. Driving is required — a viewer
          // may read what the agents made and may not add to it.
          if (refused()) return;
          const body = await readJson(req);
          const path = String(body.path ?? ""), work = workRootOf(registry.defaultBox());
          if (!withinWork(path, work)) {
            send(res, 403, apiError("upload-outside-work", { dir: work }));
            return;
          }
          const client = orchestrator.boxClient();
          if (!client) {
            send(res, 503, apiError("box-not-running"));
            return;
          }
          try {
            send(res, 200, await client.uploadFile(path, String(body.base64 ?? "")));
          } catch (error) {
            send(res, 400, { error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }

        if (route === "GET /api/catalog") {
          send(res, 200, {
            experts: CATALOG_EXPERTS.map(entry => ({
              slug: entry.slug,
              domain: entry.domain,
              name: entry.name,
              title: entry.title,
              summary: summaryIn(entry, localeOf(req, url)),
              description: entry.description,
              tools: entry.tools,
              skills: entry.skills,
            })),
            crews: CATALOG_CREWS.map(crew => ({
              slug: crew.slug,
              domain: crew.domain,
              name: crew.name,
              summary: summaryIn(crew, localeOf(req, url)),
              members: crew.members.map(slug => {
                const row = expertNamed(slug);
                return { slug, name: row?.name, title: row?.title };
              }),
            })),
            connectors: CATALOG_CONNECTORS,
          });
          return;
        }

        if (route === "POST /api/catalog/install") {
          if (refused()) return;
          const body = await readJson(req);
          const targetBox = templateTarget(body.boxId);
          if (targetBox === undefined) return;
          const slug = String(body.slug ?? "").trim();
          const rows = profilesFor(slug);
          if (rows === undefined) {
            send(res, 404, apiError("catalog-unknown", { slug }));
            return;
          }
          const existing = new Set(registry.agentsIn(targetBox).map(agent => agent.profile.name));
          const created: { id: string; name: string }[] = [];
          const skipped: string[] = [];
          for (const row of rows) {
            if (existing.has(row.name)) { skipped.push(row.name); continue; }
            // The catalog is the first-party shelf of the same format (docs/29 §6): an expert
            // is installed the way any template is, so its origin is on its profile and its
            // first turn is the same first turn. A crew's members arrive on the crew's team.
            const imported = orchestrator.importTemplate(catalogTemplate(row), {
              caller,
              connected: ["browser", ...channelRecords.map(record => record.type)],
              shareId: `catalog:${row.slug}`, tags: crewTeam(slug),
              ...(targetBox !== undefined ? { boxId: targetBox } : {}),
              log,
            });
            existing.add(row.name);
            created.push({ id: imported.agent.id, name: imported.agent.profile.name });
            log(`catalog ${slug}: created ${imported.agent.profile.name} (${imported.agent.id})`);
          }
          send(res, 200, { slug, created, skipped });
          return;
        }

        // The shelf (docs/39 §2): everything a person can stamp into a box, in one list.
        if (route === "GET /api/templates/shelf") {
          const visibleAgents = registry.list().filter(agent => mayReadBox(registry.boxOf(agent.id).id));
          const mine = visibleAgents.flatMap(agent => {
            const versions = orchestrator.stagedTemplates(agent.id);
            const latest = versions[versions.length - 1];
            if (latest === undefined) return [];
            const stamped = visibleAgents.filter(other => other.profile.importedFrom?.name === latest.name).length;
            return [{ agentId: agent.id, agentName: agent.profile.name, version: latest.version, name: latest.name, description: latest.description, counts: latest.counts, stagedAt: latest.stagedAt, stamped }];
          });
          const imported = visibleAgents
            .filter(agent => agent.profile.importedFrom !== undefined && !String(agent.profile.importedFrom.id ?? "").startsWith("catalog:"))
            .map(agent => ({ agentId: agent.id, agentName: agent.profile.name, boxId: registry.boxOf(agent.id).id, from: agent.profile.importedFrom }));
          const marketplace = shelfTemplates().map(t => ({
            slug: t.slug, name: t.name, title: t.title, description: descriptionIn(t, localeOf(req, url)),
            ...(t.createdBy !== undefined ? { createdBy: t.createdBy } : {}),
            skills: t.skills, routines: t.routines, connectors: t.connectors, memoryCount: t.memoryCount,
          }));
          const catalog = [
            ...CATALOG_EXPERTS.map(entry => ({ kind: "expert", slug: entry.slug, name: entry.name, title: entry.title, summary: summaryIn(entry, localeOf(req, url)), domain: entry.domain })),
            ...CATALOG_CREWS.map(crew => ({ kind: "crew", slug: crew.slug, name: crew.name, title: "", summary: summaryIn(crew, localeOf(req, url)), domain: crew.domain, members: crew.members })),
          ];
          const labels = personalBoxes.names();
          send(res, 200, { mine, imported, catalog, marketplace, boxes: orchestrator.boxStatus().filter(box => mayReadBox(box.id)).map(box => ({ ...withBoxBackend(box), name: labels.get(box.id) ?? box.name })) });
          return;
        }
        // Stamp: one template, one box, one new agent (or a crew's several). Wraps the two
        // existing paths — a staged version of mine, or a catalog entry — behind one verb.
        if (route === "POST /api/templates/stamp") {
          if (refused()) return;
          const body = await readJson(req);
          const boxId = templateTarget(body.boxId);
          if (boxId === undefined) return;
          const name = typeof body.name === "string" && body.name.trim() !== "" ? body.name.trim() : undefined;
          // A name that is free: the template's own, or the template's own with a number,
          // so nobody is asked to invent one (docs/39 §2 — the shelf's verb is one click).
          const freeName = (wanted: string): string => {
            const taken = new Set(registry.agentsIn(boxId).map(agent => agent.profile.name));
            if (!taken.has(wanted)) return wanted;
            for (let n = 2; n < 100; n += 1) if (!taken.has(`${wanted} ${n}`)) return `${wanted} ${n}`;
            return `${wanted} ${Date.now()}`;
          };
          if (typeof body.templateSlug === "string" && body.templateSlug !== "") {
            const entry = shelfTemplates().find(t => t.slug === body.templateSlug);
            if (entry === undefined) {
              send(res, 404, apiError("shelf-template-unknown", { slug: body.templateSlug }));
              return;
            }
            const parsed = parseTemplate(readFileSync(entry.path, "utf8"));
            if ("problem" in parsed) {
              send(res, 400, { error: parsed.problem });
              return;
            }
            const imported = orchestrator.importTemplate(parsed.template, {
              caller,
              connected: ["browser", ...channelRecords.map(record => record.type)],
              shareId: `shelf:${entry.slug}`,
              ...(boxId !== undefined ? { boxId } : {}),
              name: freeName(name ?? entry.name),
              log,
            });
            send(res, 200, { created: [{ id: imported.agent.id, name: imported.agent.profile.name }] });
            return;
          }
          if (typeof body.catalogSlug === "string" && body.catalogSlug !== "") {
            const rows = profilesFor(body.catalogSlug);
            if (rows === undefined) {
              send(res, 404, apiError("catalog-unknown", { slug: body.catalogSlug }));
              return;
            }
            const created: { id: string; name: string }[] = [];
            for (const row of rows) {
              const imported = orchestrator.importTemplate(catalogTemplate(row), {
                caller,
                connected: ["browser", ...channelRecords.map(record => record.type)],
                shareId: `catalog:${row.slug}`, tags: crewTeam(body.catalogSlug),
                ...(boxId !== undefined ? { boxId } : {}),
                ...(name !== undefined && rows.length === 1 ? { name } : {}),
                log,
              });
              created.push({ id: imported.agent.id, name: imported.agent.profile.name });
            }
            send(res, 200, { created });
            return;
          }
          const sourceAgent = typeof body.agentId === "string" ? registry.tryGet(body.agentId) : undefined;
          if (sourceAgent === undefined) {
            send(res, 400, apiError("stamp-needs-source"));
            return;
          }
          if (!mayReadBox(registry.boxOf(sourceAgent.id).id)) {
            send(res, 403, apiError("template-not-yours")); return;
          }
          const versions = orchestrator.stagedTemplates(sourceAgent.id);
          const wanted = typeof body.version === "number" ? versions.find(v => v.version === body.version) : versions[versions.length - 1];
          if (wanted === undefined) {
            send(res, 404, apiError("template-not-staged", { agent: sourceAgent.profile.name }));
            return;
          }
          const parsed = parseTemplate(readFileSync(wanted.path, "utf8"));
          if ("problem" in parsed) {
            send(res, 400, { error: parsed.problem });
            return;
          }
          const imported = orchestrator.importTemplate(parsed.template, {
            caller,
            connected: ["browser", ...channelRecords.map(record => record.type)],
            ...(boxId !== undefined ? { boxId } : {}),
            ...(name !== undefined ? { name } : {}),
            log,
          });
          send(res, 200, { created: [{ id: imported.agent.id, name: imported.agent.profile.name }] });
          return;
        }
        // Setup progress per box a person may read; installation controls are the admin's (first-screen-route.ts, INV-2311).
        const me = caller.userId !== undefined && principals.isKnown(caller.userId) ? principals.resolve(caller.userId).id : undefined;
        const setup = await setupRoute(route, { role: callerRole, person: me, mode: principals.installation().mode, installationBox: registry.box.id, entries: () => registry.listBoxes(), boxes: () => orchestrator.boxStatus(),
          mayReadBox, agents: () => registry.list().filter(agent => mayReadAgent(agent.id) && !agent.profile.hidden).map(agent => ({ id: agent.id, boxId: registry.boxOf(agent.id).id })),
          hasTranscript: id => registry.readTranscript(id).length > 0, modelConfigured: () => modelConfigured(orchestrator.provider), autoBox: id => autoBoxes.view(id),
          reviewed: () => new Set((orchestrator.tasks?.list() ?? []).filter(task => task.status === "review" || task.status === "done").map(task => task.assigneeId ?? "")),
          door: () => channelRecords.some(channelCredentialsSet), search: () => configuredProviders().length > 0, bootstrapPending: () => caller.userId === undefined && bootstrapPending() });
        if (setup !== undefined) { send(res, setup.status, setup.body); return; }

        // For the composer's "/" menu. Names and descriptions only — the same index the agent gets,
        // for the same reason.
        if (route === "GET /api/teaching-drafts") {
          if (refusedRole("admin")) return;
          // Authoring hints (INV-755) are derived on read, never stored: advice for the reviewer that
          // must not change a draft's digest or stop it being published.
          send(res, 200, {
            drafts: orchestrator.teachDrafts.list()
              .filter(draft => mayReadBox(draft.boxId))
              .map(draft => ({ ...draft, hints: draft.skill ? authoringHints(parseSkillFile(draft.skill)) : [] })),
          });
          return;
        }
        if (route === "POST /api/teaching-drafts/clarify") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          if (typeof body.id !== "string" || typeof body.digest !== "string" || typeof body.answer !== "string") {
            send(res, 400, apiError("teach-needs-answer"));
            return;
          }
          try {
            if (!mayReadBox(orchestrator.teachDrafts.get(body.id).boxId)) {
              send(res, 403, apiError("teach-box-not-yours"));
              return;
            }
            const draft = await orchestrator.clarifyTeachingDraft(body.id, body.digest, body.answer,
              caller.userId ?? "local-operator", caller);
            send(res, 200, { draft });
          } catch (error) {
            send(res, 409, { error: error instanceof Error ? error.message : "Could not clarify the teaching draft" });
          }
          return;
        }
        if (route === "POST /api/teaching-drafts/approve" || route === "POST /api/teaching-drafts/reject") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          if (typeof body.id !== "string" || typeof body.digest !== "string") {
            send(res, 400, apiError("teach-review-first"));
            return;
          }
          try {
            if (!mayReadBox(orchestrator.teachDrafts.get(body.id).boxId)) {
              send(res, 403, apiError("teach-box-not-yours"));
              return;
            }
            if (route.endsWith("/approve") && adminActRefused({ act: "teaching.approve", subject: body.id })) return;
            const draft = route.endsWith("/approve")
              ? await orchestrator.approveTeachingDraft(body.id, body.digest, caller.userId ?? "local-operator")
              : orchestrator.teachDrafts.reject(body.id, body.digest);
            send(res, 200, { draft });
          } catch (error) {
            send(res, 409, { error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        // An operation draft's dry run (INV-1378): its cases on the teaching agent's own desktop; nothing commits.
        if (route === "POST /api/teaching-drafts/dryrun") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          try {
            const draft = orchestrator.teachDrafts.get(String(body.id ?? ""));
            if (!mayReadBox(draft.boxId)) {
              send(res, 403, apiError("teach-box-not-yours"));
              return;
            }
            const box = orchestrator.boxFor(draft.agentId);
            if (box === undefined) throw new Error("The teaching agent's box is not connected; retry when it is");
            const display = orchestrator.registry.displayIndexFor(draft.agentId);
            const owner = orchestrator.registry.boxOwnerTokenFor(draft.agentId);
            const done = await orchestrator.teachDrafts.dryRun(draft.id, request => box.browser({ ...request, display, ...(owner !== undefined ? { owner } : {}) }), desktopRunner(box, { display, ...(owner !== undefined ? { owner } : {}) }));
            send(res, 200, { draft: done });
          } catch (error) {
            send(res, 409, { error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        // A published skill's versions, and a rollback that publishes one of them again (INV-1376).
        if (route === "GET /api/teaching-drafts/versions" || route === "POST /api/teaching-drafts/rollback") {
          if (refusedRole("admin")) return;
          const body = route.startsWith("POST") ? await readJson(req) : { id: url.searchParams.get("id") ?? "" };
          if (typeof body.id !== "string" || body.id === "") {
            send(res, 400, apiError("teach-name-draft"));
            return;
          }
          try {
            if (!mayReadBox(orchestrator.teachDrafts.get(body.id).boxId)) {
              send(res, 403, apiError("teach-box-not-yours"));
              return;
            }
            if (route.startsWith("POST")) {
              const version = Number(body.version);
              if (!Number.isSafeInteger(version) || version < 1) {
                send(res, 400, apiError("teach-name-version"));
                return;
              }
              if (adminActRefused({ act: "teaching.rollback", subject: body.id, after: String(version) })) return;
              await orchestrator.approveTeachingDraft(body.id, "", caller.userId ?? "local-operator", version);
            }
            send(res, 200, { versions: orchestrator.teachDrafts.versions(body.id) });
          } catch (error) {
            send(res, 409, { error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (route === "GET /api/skills") {
          const loaded = await orchestrator.skills.refresh();
          send(res, 200, {
            skills: loaded.skills.map(skill => ({
              slug: skill.slug,
              name: skill.name,
              description: skill.description,
              scope: skill.scope,
              path: skill.path,
            })),
            // Surfaced rather than swallowed: a skill with no description is invisible to the agent
            // while appearing to exist, and the person who wrote it is the only one who can fix it.
            problems: loaded.problems,
          });
          return;
        }

        if (route === "GET /api/progress") {
          const agentId = url.searchParams.get("agent") ?? "";
          if (!orchestrator.registry.has(agentId)) {
            send(res, 404, apiError("agent-unknown", { agent: agentId }));
            return;
          }
          // The plan and todos belong to a conversation now; the page shows whichever
          // thread it is viewing, defaulting to the team room.
          const conversation = url.searchParams.get("conversation") ?? MAIN_CONVERSATION;
          if (refused(agentId)) return;
          const progress = conversationProgress(orchestrator.registry, orchestrator.bus, agentId, conversation), task = progress.attention?.taskId ? orchestrator.tasks?.get(progress.attention.taskId) : undefined; send(res, 200, { ...progress, ...(progress.attention && task && mayReadTask(task) ? { attention: { ...progress.attention, reading: readingFor(task) } } : {}) });
          return;
        }

        if (route === "POST /api/stop") {
          const body = await readJson(req);
          const agentId = String(body.agent ?? "");
          if (refused(agentId)) return;
          if (!orchestrator.registry.has(agentId)) {
            send(res, 404, apiError("agent-unknown", { agent: agentId }));
            return;
          }
          // Stop is per turn; persistent work cancellation is handled by workControlRoute.
          orchestrator.policy.stop(agentId);
          send(res, 202, { stopped: agentId });
          return;
        }

        if (route === "POST /api/approve" || route === "POST /api/deny") {
          // Answering an approval is driving: it is the moment a person authorises an action.
          if (refused()) return;
          const body = await readJson(req);
          const id = String(body.id ?? "");
          const scope =
            body.scope === "session" || body.scope === "always" ? body.scope : "once";
          const waiting = orchestrator.policy.pending().find(item => item.id === id);
          if (waiting && !seesAgent(waiting.agentId)) { send(res, 403, apiError("role-needed", { need: "admin", role: callerRole })); return; } // another box's approval (INV-2083)
          // Who answered, on the record (R8); the same path as an answer from a phone (approval-answer.ts).
          if (!answerApproval(approvalAnswers, { id, allow: route === "POST /api/approve", scope, reason: String(body.reason ?? "") || undefined, decider: deciderOf(caller) })) {
            // 404 rather than an error for an unknown id: the usual cause is a second click or a page left open.
            send(res, 404, apiError("approval-not-waiting"));
            return;
          }
          send(res, 200, { id });
          return;
        }

        // ── settings: which provider, persisted ────────────────────────────────────
        //
        // The choice used to live only in the launch command, and a restart that forgot
        // the flag silently became a different company's model with a credential that
        // could not work. The file is the fix; this pair of routes is the interface to
        // it. The provider, model, vision and summary-model fields take effect on save
        // (INV-1268): the orchestrator swaps its default runtime and a turn already running
        // finishes on the pair it started with. The host door, the startup item and the box
        // image still wait for a restart, and the reply says which it was.
        if (route === "GET /api/config") {
          if (callerRole !== "admin") {
            send(res, 200, { presets: modelPresets(orchestrator.provider).map(({ name, label, models }) => ({ name, label, models })) });
            return;
          }
          const config = loadConfig();
          const live = orchestrator.provider;
          const presets = modelPresets(live);
          send(res, 200, {
            current: describeProvider(live),
            // What is in force right now, and which of the file's variables the shell overrides
            // (INV-1268): a saved model that the page cannot make effective says so.
            effective: {
              provider: presets.find(preset => preset.label === live.label)?.name ?? null,
              configured: await modelConfigured(live),
              label: live.label,
              model: live.model,
              vision: live.vision,
              summaryModel: process.env.AGENTBOX_SUMMARY_MODEL ?? null,
              locked: lockedConfigEnv(config),
            },
            settings: {
              vision: config.env?.AGENTBOX_VISION === "1" ? "on" : config.env?.AGENTBOX_VISION === "0" ? "off" : "auto",
              summaryModel: config.env?.AGENTBOX_SUMMARY_MODEL ?? null, ...userAgentSettings(config.env), // INV-2325
            },
            config: {
              provider: config.provider ?? null,
              model: config.model ?? null,
              baseUrl: config.baseUrl ?? null,
              boxImage: config.boxImage ?? null,
              startupItem: config.startupItem ?? false,
            },
            // The host door, and why it is or is not usable right now.
            hostExec: {
              enabled: hostRunner.enabled,
              cwd: config.hostExec?.cwd ?? null,
              unavailableReason: hostRunner.unavailableReason() ?? null, // from the live runner, what an agent would reach
            },
            // Whether a credential is present is worth showing; the credential is not.
            presets,
            // The search providers in the same shape as the model presets: which key each
            // reads, and whether this installation has one. A capability that degrades
            // silently reads as covered (absences.ts), and the page is where a person
            // learns it — the CLI prints the same fact to stdout nobody in the desktop
            // app reads.
            search: {
              providers: SEARCH_PROVIDERS.map(provider => ({
                name: provider.name,
                keyEnv: provider.keyEnv,
                keyPresent: (process.env[provider.keyEnv] ?? "") !== "",
              })),
            },
          });
          return;
        }

        if (route === "POST /api/config") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);

          const providerValue = body.provider;
          if (
            typeof providerValue === "string" &&
            !providerNames().includes(providerValue.toLowerCase())
          ) {
            send(res, 400, {
              ...apiError("provider-unknown-known", { provider: providerValue, known: providerNames().join(", ") }),
            });
            return;
          }

          const field = (value: unknown): string | null | undefined =>
            value === null ? null : typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

          // The key is stored under the variable the chosen provider reads, and only
          // there: the UI cannot write arbitrary environment variables.
          const key = field(body.key);
          // Host execution: a whole object or nothing. Enabling without a working
          // directory is refused here rather than saved and failed later.
          let hostExecChange: AgentboxConfigHostExec | null | undefined;
          if (body.hostExec !== undefined) {
            const incoming = (body.hostExec ?? {}) as { enabled?: unknown; cwd?: unknown };
            const enabled = incoming.enabled === true;
            const cwd = typeof incoming.cwd === "string" ? incoming.cwd.trim() : "";
            if (enabled && cwd === "") {
              send(res, 400, {
                ...apiError("host-exec-needs-dir"),
              });
              return;
            }
            hostExecChange =
              enabled || cwd !== "" ? { enabled, ...(cwd !== "" ? { cwd } : {}) } : null;
          }
          let startupItemChange: boolean | null | undefined;
          if (body.startupItem !== undefined) {
            startupItemChange = typeof body.startupItem === "boolean" ? body.startupItem : null;
          }
          // The box image override (INV-856). A value names what docker pulls when the
          // machine has no image — usually a mirror; an empty value clears back to the
          // release default. Applied on the next box start, like the rest of the file.
          let boxImageChange: string | null | undefined;
          if (body.boxImage !== undefined) {
            const value = typeof body.boxImage === "string" ? body.boxImage.trim() : "";
            boxImageChange = value !== "" ? value : null;
          }
          const settingsEnv = modelSettingsEnv(body); // vision, the summary model and the User-Agent (model-settings.ts)
          if ("refused" in settingsEnv) { send(res, 400, settingsEnv.refused); return; }
          const envChange: Record<string, string | null> = { ...settingsEnv.env };
          if (key !== undefined && key !== null) {
            const name = typeof providerValue === "string" ? providerValue : loadConfig().provider;
            const profile = name ? providerForChoice(name, orchestrator.provider) : orchestrator.provider;
            envChange[profile.keyEnv] = key;
          }
          // The search key, under the chosen provider's variable — the same one-variable
          // rule as the model key, so the page still cannot write arbitrary variables.
          // An empty choice ("none") clears whichever of the three is set, because a key
          // nobody wanted is worse than none; a named choice with a blank key changes
          // nothing, matching the model key's "leave blank to keep" above.
          if (body.searchProvider !== undefined || body.searchKey !== undefined) {
            const chosen = typeof body.searchProvider === "string" ? body.searchProvider : "";
            const searchKey = field(body.searchKey);
            if (chosen === "") {
              if (searchKey !== undefined) {
                send(res, 400, apiError("search-needs-provider"));
                return;
              }
              for (const provider of SEARCH_PROVIDERS) envChange[provider.keyEnv] = null;
            } else {
              const provider = SEARCH_PROVIDERS.find(candidate => candidate.name === chosen);
              if (provider === undefined) {
                send(res, 400, {
                  ...apiError("search-provider-unknown", { provider: chosen, known: SEARCH_PROVIDERS.map(p => p.name).join(", ") }),
                });
                return;
              }
              if (searchKey !== undefined) envChange[provider.keyEnv] = searchKey;
            }
          }

          const before = loadConfig();
          if (adminActRefused({ act: "model.settings", subject: configChangeNames(body, envChange) })) return; // what changed, by name: never a key
          const path = saveConfig({
            provider: providerValue === null ? null : field(providerValue)?.toLowerCase(),
            model: body.model === null ? null : field(body.model),
            baseUrl: body.baseUrl === null ? null : field(body.baseUrl),
            ...(boxImageChange !== undefined ? { boxImage: boxImageChange } : {}),
            ...(hostExecChange !== undefined ? { hostExec: hostExecChange } : {}),
            ...(startupItemChange !== undefined ? { startupItem: startupItemChange } : {}),
            ...(Object.keys(envChange).length > 0 ? { env: envChange } : {}),
          });
          log(`config saved to ${path}`);

          // Apply the model side now (INV-1268). The file is already written; what can still
          // fail is resolving it, and then the old runtime stays and the page hears why.
          const after = loadConfig();
          const { locked } = reapplyConfigEnv(after);
          let profile: ProviderProfile;
          try {
            profile = resolveProvider(undefined, after.provider);
          } catch (error) {
            send(res, 400, { saved: true, applied: false, error: error instanceof Error ? error.message : String(error) });
            return;
          }
          const credentialled =
            process.env[profile.keyEnv] !== undefined ||
            (profile.keyEnv === "ANTHROPIC_API_KEY" && process.env.ANTHROPIC_AUTH_TOKEN !== undefined);
          if (!credentialled) {
            send(res, 400, { saved: true, applied: false, ...apiError("model-saved-not-applied", { env: profile.keyEnv, label: profile.label }) });
            return;
          }
          const live = orchestrator.provider;
          const sameRuntime =
            live.label === profile.label && live.model === profile.model && live.baseUrl === profile.baseUrl &&
            live.keyEnv === profile.keyEnv && live.vision === profile.vision && live.maxTokens === profile.maxTokens;
          if (!sameRuntime) orchestrator.setDefaultProvider(profile);
          const restartNeeded =
            (hostExecChange !== undefined && JSON.stringify(hostExecChange ?? null) !== JSON.stringify(before.hostExec ?? null)) ||
            (startupItemChange !== undefined && (startupItemChange ?? false) !== (before.startupItem ?? false)) ||
            (boxImageChange !== undefined && (boxImageChange ?? null) !== (before.boxImage ?? null));
          send(res, 200, {
            saved: true,
            applied: !sameRuntime,
            current: describeProvider(orchestrator.provider),
            locked,
            restartNeeded,
            note: restartNeeded
              ? "Model settings are in force now; a change to host execution, the startup item or the box image takes effect when the server restarts."
              : locked.length > 0
                ? `Saved. ${locked.join(", ")} is set in the server's environment and overrides the file until the server starts without it.`
                : "Saved and in force. Turns already running finish on the previous model.",
          });
          return;
        }

        // Brings the box up from the page — the first-run path, where telling someone
        // to go find a terminal is the product giving up. The docker output streams to
        // every connected page as events, because an image pull is minutes long and a
        // silent minutes-long button is indistinguishable from a broken one.
        // Apply update / reset (INV-1538)
        const boxUpdated = kubernetes ? undefined : await boxUpdateRoute(route, boxUpdate, { record: adminAct, readJson: () => readJson(req) as Promise<Record<string, unknown>>, refusedAdmin: () => refusedRole("admin") });
        if (boxUpdated !== undefined) { if (boxUpdated.status !== 0) send(res, boxUpdated.status, boxUpdated.body); return; }
        const pushRoute = await pushBudgetRoute(route, pushBudget, { record: adminAct, readJson: () => readJson(req) as Promise<Record<string, unknown>>, refusedAdmin: () => refusedRole("admin"), agentIds: () => registry.list().map(agent => agent.id) }); if (pushRoute !== undefined) { if (pushRoute.status !== 0) send(res, pushRoute.status, pushRoute.body); return; } // INV-1576
        const teamReview = await teamMemoryReviewRoute(route, { record: adminAct, registry, readJson: () => readJson(req) as Promise<Record<string, unknown>>, refusedAdmin: () => refusedRole("admin"), by: () => (caller.userId !== undefined ? principals.resolve(caller.userId).name ?? caller.userId : "the operator"), log, mayReadAgent }); if (teamReview !== undefined) { if (teamReview.status !== 0) send(res, teamReview.status, teamReview.body); return; } // INV-1581
        if (route === "POST /api/outbox/decide" && refused()) return; const outboxAnswer = await outboxRoute(route, { drafts: orchestrator.outboxDrafts, policy: orchestrator.policy, readJson: () => readJson(req) as Promise<Record<string, unknown>>, mayAnswer: id => caller.userId === undefined || mayReadAgent(id), answered: (draft, how) => broadcast({ type: "approval_settled", id: draft.approvalId, agentId: draft.agentId, how }), decider: () => deciderOf(caller), by: () => (caller.userId !== undefined ? principals.resolve(caller.userId).name ?? caller.userId : "the operator") }); if (outboxAnswer !== undefined) { send(res, outboxAnswer.status, outboxAnswer.body); return; } // the Outbox: approve, edit, reject (INV-1739)
        const orgReview = await orgKnowledgeRoute(route, { ledger: orchestrator.orgKnowledge, registry, tasks: () => orchestrator.tasks, receipts: orchestrator.receipts, readJson: () => readJson(req) as Promise<Record<string, unknown>>, params: url.searchParams, refusedAdmin: () => refusedRole("admin"), by: () => caller.userId ?? orchestrator.people.operator, nameOf: id => (principals.byId(id) ?? principals.resolve(id)).name ?? id, log, mayReadAgent, mayReadTask }); if (orgReview !== undefined) { if (orgReview.status !== 0) send(res, orgReview.status, orgReview.body); return; } // promotion and review of the organisation's knowledge (INV-1729)
        const orgSkillAnswer = await orgSkillRoute(route, {
          ...orgSkills, box: id => orchestrator.boxClientById(id), readJson: () => readJson(req) as Promise<Record<string, unknown>>, params: url.searchParams,
          boxes: () => registry.listBoxes().filter(entry => caller.userId === undefined || mayEnterBox(entry, principals.resolve(caller.userId).id)).map(entry => ({ id: entry.id, name: entry.name, skills: skillsDir(entry) })),
          refusedDriver: () => refusedRole("driver"),
          tell: (id, outcome) => void reach.tell(id, tr(`org-skills.offer-${outcome.decision}`, resolveLocale({}), { name: outcome.name, reason: outcome.reason ?? "" }), { about: "organisation skill offer", exempt: true }), // INV-2221
          refusedAdmin: () => refusedRole("admin"), by: () => caller.userId ?? orchestrator.people.operator, nameOf: id => (principals.byId(id) ?? principals.resolve(id)).name ?? id, log,
        });
        if (orgSkillAnswer !== undefined) { if (orgSkillAnswer.status !== 0) send(res, orgSkillAnswer.status, orgSkillAnswer.body); return; } // INV-2222
        const orgItems = await orgCorrectionRoute(route, { ledger: orchestrator.orgKnowledge, readJson: () => readJson(req) as Promise<Record<string, unknown>>, refused: () => refused(), principalId: caller.userId === undefined ? undefined : principals.resolve(caller.userId).id, nameOf: id => principals.byId(id)?.name ?? id, boxName: id => registry.listBoxes().find(box => box.id === id)?.name, log }); if (orgItems !== undefined) { if (orgItems.status !== 0) send(res, orgItems.status, orgItems.body); return; } // INV-1730
        const governanceResponse = await governanceRoute(route,url,{service:globalWork,adapter:()=>governanceResources({by:caller.userId ?? "web",host:orchestrator,outbox,pauses:agentPauses,control:workControl,replies:replyRecovery,external:involuteConfig?.agents ?? [],mayReadAgent,mayReadTask,mayReadBox}),refused:()=>refusedRole("admin"),readJson:()=>readJson(req) as Promise<Record<string,unknown>>,by:caller.userId ?? "web"}); if(governanceResponse){if(governanceResponse.status)send(res,governanceResponse.status,governanceResponse.body);return;}
        const workStop = await workControlRoute(route,url,workControl,{host:orchestrator,pauses:agentPauses,mayReadAgent,mayReadTask:id=>{const task=orchestrator.tasks?.get(id);return !!task && mayReadTask(task);},readJson:()=>readJson(req) as Promise<Record<string,unknown>>,refusedAdmin:()=>refusedRole("admin"),by:()=>caller.userId ?? "the operator"}); if(workStop!==undefined){if(workStop.status!==0)send(res,workStop.status,workStop.body);return;}
        const longWork = await longWorkRoute(route, { record: adminAct, readJson: () => readJson(req) as Promise<Record<string, unknown>>, refusedAdmin: () => refusedRole("admin") }); if (longWork !== undefined) { if (longWork.status !== 0) send(res, longWork.status, longWork.body); return; } const taskArchive = await taskArchiveRoute(route, { tasks: orchestrator.tasks, audience: (() => { const agents = new Set(registry.list().map(agent => agent.id)), people = new Set(principals.list().flatMap(person => [person.id, ...person.identities])); return (task: Task) => taskAudience(task, agents, people); })(), readJson: () => readJson(req) as Promise<Record<string, unknown>>, refusedAdmin: () => refusedRole("admin") }); if (taskArchive !== undefined) { if (taskArchive.status !== 0) send(res, taskArchive.status, taskArchive.body); return; }
        const person = await personRoute(route, orchestrator.people, { readJson: () => readJson(req) as Promise<Record<string, unknown>>, caller: () => (caller.userId === undefined ? undefined : { id: caller.userId, name: principals.resolve(caller.userId).name ?? caller.userId }) }); if (person !== undefined) { send(res, person.status, person.body); return; } /* INV-1653 */ const factsRoute = await agentFactsRoute(route, orchestrator.agentFacts.state, { readJson: () => readJson(req) as Promise<Record<string, unknown>>, refused: () => refused(), hasAgent: id => registry.has(id) }); if (factsRoute !== undefined) { if (factsRoute.status !== 0) send(res, factsRoute.status, factsRoute.body); return; } /* INV-1625 */ const pauseRoute = await agentPauseRoute(route, agentPauses, { record: adminAct, readJson: () => readJson(req) as Promise<Record<string, unknown>>, refusedAdmin: () => refusedRole("admin"), agentIds: () => registry.list().map(agent => agent.id), caller: () => (caller.userId !== undefined ? principals.resolve(caller.userId).name ?? caller.userId : "the operator") }); if (pauseRoute !== undefined) { if (pauseRoute.status !== 0) send(res, pauseRoute.status, pauseRoute.body); return; } const byName = () => (caller.userId !== undefined ? principals.resolve(caller.userId).name ?? caller.userId : "the operator"); const issues = await exceptionRoute(route, { ledger: orchestrator.exceptions, readJson: () => readJson(req) as Promise<Record<string, unknown>>, mayRead: id => id === undefined || mayReadAgent(id), refused: id => (id === undefined ? refusedRole("admin") : refused(id)), by: byName, titleOf: id => orchestrator.tasks?.get(id)?.title, retry: exceptionRetryDeps({ ledger: orchestrator.exceptions, prompt: (id, text, conversation) => orchestrator.prompt(id, text, undefined, { conversation, lane: "user", origin: "host:retry", steerable: false }), boxFor: id => orchestrator.boxFor(id), ownerOf: id => registry.boxOwnerTokenFor(id), watch: job => orchestrator.jobWatch.watch(job), by: byName, redeliver: async chatKey => { const door = channels.adapterFor(chatKey); if (door?.sendToChat === undefined) throw new Error(`no door can send to ${chatKey}`); return outboxSender.retry(chatKey, { sendToChat: (key, text) => door.sendToChat!(key, text) }); }, runRoutine: slug => orchestrator.scheduler.runNow(slug), reconnectBox: () => keeper.tick().then(state => { box = state; return state; }), notReady: id => { const task = orchestrator.tasks?.get(id); return task === undefined || orchestrator.tasks === undefined ? undefined : notReady(task, orchestrator.tasks); } }) }); if (issues !== undefined) { if (issues.status !== 0) send(res, issues.status, issues.body); return; } /* the Issues view (INV-1741) */ const spendRoute = await spendLimitRoute(route, spendLimits, { record: adminAct, readJson: () => readJson(req) as Promise<Record<string, unknown>>, refusedAdmin: () => refusedRole("admin"), agentIds: () => registry.list().map(agent => agent.id) }); if (spendRoute !== undefined) { if (spendRoute.status !== 0) send(res, spendRoute.status, spendRoute.body); return; } const permRoute = await toolPermissionRoute(route, url, { refused: id => refused(id), agent: id => { const record = registry.tryGet(id); return record === undefined ? undefined : { id, name: record.profile.name, ...(record.profile.toolPermissions !== undefined ? { toolPermissions: record.profile.toolPermissions } : {}) }; }, allTools: ALL_TOOLS, floorContext: () => orchestrator.policy.floorContext() }); if (permRoute !== undefined) { if (permRoute.status !== 0) send(res, permRoute.status, permRoute.body); return; } const versionRoute = await configVersionRoute(route, url, { registry, refused: id => refused(id), readJson: () => readJson(req) as Promise<Record<string, unknown>>, by: () => (caller.userId !== undefined ? principals.resolve(caller.userId).name ?? caller.userId : "the operator"), log }); if (versionRoute !== undefined) { if (versionRoute.status !== 0) send(res, versionRoute.status, versionRoute.body); return; } const guestsRoute = await guestRoute(route, guestDesk, { record: adminAct, query: () => url.searchParams, send: (chatKey, text) => channels.tryPushToChat(chatKey, text, { kind: "notice", about: "a guest answer an Admin approved" }), readJson: () => readJson(req) as Promise<Record<string, unknown>>, refusedAdmin: () => refusedRole("admin"), agentIds: () => registry.list().map(agent => agent.id), installationMode: () => principals.installation().mode, by: () => (caller.userId !== undefined ? principals.resolve(caller.userId).name ?? caller.userId : "the operator") }); if (guestsRoute !== undefined) { if (guestsRoute.status !== 0) send(res, guestsRoute.status, guestsRoute.body); return; } /* INV-1708 */ const installed = installationRoute(route, { principals }); if (installed !== undefined) { send(res, installed.status, installed.body); return; } const merging = await mergeRoute(route, { record: adminAct, paths: mergePaths, desktop: options.desktop === true, doorType: door => channelRecords.find(record => record.id === door)?.type, refusedAdmin: () => refusedRole("admin"), readJson: () => readJson(req) as Promise<Record<string, unknown>>, by: () => (caller.userId !== undefined ? principals.resolve(caller.userId).name : "the operator"), log }); if (merging !== undefined) { if (merging.status !== 0) send(res, merging.status, merging.body); return; } // "these are all me" (INV-1698) // INV-1554, INV-1615, INV-1664, INV-1669
        const stranded = await strandedAgentsRoute(route, { record: adminAct, hidden: hiddenBox, registry, busy: () => orchestrator.bus.activeAgentIds(), readJson: () => readJson(req) as Promise<Record<string, unknown>>,
          refusedAdmin: () => refusedRole("admin"), log }); if (stranded !== undefined) { if (stranded.status !== 0) send(res, stranded.status, stranded.body); return; } // INV-2310
        const diagnostics = await diagnosticsRoute(route, { record: adminAct, refusedAdmin: () => refusedRole("admin"), agents: () => registry.list().map(agent => ({ id: agent.id, name: agent.profile.name })), activeTurns: id => orchestrator.bus.activeTurnsOf(id), queued: id => orchestrator.bus.pendingCount(id), watchedJobs: id => orchestrator.jobWatch.countFor(id), eventSubscribers: () => events.size, box: () => orchestrator.boxClient(), home: agentboxHome() }); if (diagnostics !== undefined) { if (diagnostics.status !== 0) send(res, diagnostics.status, diagnostics.body); return; } // INV-1559
        const rest = await providerRestRoute(route, { refusedAdmin: () => refusedRole("admin"), readJson: () => readJson(req) as Promise<Record<string, unknown>>, rests: providerRests, quotaLine: locale => quotaStatusLine(Date.now(), locale), locale: localeOf(req, url) }); if (rest !== undefined) { if (rest.status !== 0) send(res, rest.status, rest.body); return; } // INV-1577
        const fallbacks = await fallbackRoute(route, { record: adminAct,
          refusedAdmin: () => refusedRole("admin"), readJson: () => readJson(req) as Promise<Record<string, unknown>>,
          names: () => loadConfig().fallbackProviders ?? [], save: names => { saveConfig({ fallbackProviders: names }); },
          presets: () => modelPresets(orchestrator.provider).map(({ name, label, model, keyPresent, keySource }) => ({ name, label, model, hasKey: keyPresent, keySource })),
          usage: () => orchestrator.usage.since(0, Number.MAX_SAFE_INTEGER),
        }); if (fallbacks !== undefined) { if (fallbacks.status !== 0) send(res, fallbacks.status, fallbacks.body); return; } // INV-1578
        if (route === "POST /api/box/up") {
          if (refusedRole("admin")) return;
          const start = sharedStart.request();
          send(res, start.status, start.body);
          return;
        }

        // One real round trip against the endpoint before anything is saved: "invalid
        // api key" from the vendor beats a saved config that fails at the next restart.
        if (route === "POST /api/config/test") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          const name = typeof body.provider === "string" ? body.provider.toLowerCase() : "";
          if (!providerNames().includes(name)) {
            send(res, 400, apiError("provider-unknown", { provider: name }));
            return;
          }
          try {
            const profile = { ...providerForChoice(name, orchestrator.provider) };
            if (typeof body.model === "string" && body.model.trim() !== "") {
              profile.model = body.model.trim();
            }
            if (typeof body.baseUrl === "string" && body.baseUrl.trim() !== "") {
              profile.baseUrl = body.baseUrl.trim();
            }
            const key =
              typeof body.key === "string" && body.key.trim() !== ""
                ? body.key.trim()
                : undefined;
            const result = await testProvider(profile, key);
            send(res, 200, result);
          } catch (error) {
            send(res, 200, { ok: false, ...modelTestError(name, error) });
          }
          return;
        }

        // Exits with the code the desktop shell treats as "start me again". Under a bare
        // CLI the process simply ends, which the page says out loud before asking.
        if (route === "POST /api/channels/sweep") {
          // The shell calls this when the machine wakes from sleep (docs/26): a socket that
          // died overnight still says "connected", and the ten-minute sweep is the only thing
          // that notices. Asking the vendor now turns "no reaction for a quarter of an hour"
          // into a reply within seconds of the lid opening.
          if (refused()) return;
          await channels.sweep().catch(() => {});
          send(res, 200, { ok: true });
          return;
        }

        if (route === "POST /api/restart") {
          if (refusedRole("admin")) return; // the installation's, not a driver's (INV-2083)
          log("restart requested from the UI");
          send(res, 202, { restarting: true });
          setTimeout(() => process.exit(RESTART_EXIT_CODE), 300);
          return;
        }

        // A person takes an agent's desktop over, or hands it back (INV-404). While they hold
        // it the agent's writes are refused as USER_IN_CONTROL; the noVNC tab is opened after.
        if (route === "POST /api/desktop/pin") {
          if (refused()) return;
          const body = await readJson(req);
          const agentId = String(body.agent ?? "");
          if (!registry.has(agentId)) { send(res, 404, apiError("agent-none")); return; }
          if (refused(agentId)) return;
          if (typeof body.pinned !== "boolean") { send(res, 400, apiError("pinned-boolean")); return; }
          const client = orchestrator.boxClient(agentId);
          if (!client) { send(res, 503, apiError("box-unavailable")); return; }
          const result = await client.pinDisplay(registry.displayIndexFor(agentId), registry.boxOwnerTokenFor(agentId), body.pinned);
          send(res, 200, result);
          return;
        }

        if (route === "POST /api/desktop/control") {
          if (refused()) return;
          const body = await readJson(req);
          const agentId = String(body.agent ?? "");
          const controller = body.controller === "user" ? "user" : "agent";
          if (!registry.has(agentId)) {
            send(res, 404, apiError("agent-unknown", { agent: agentId }));
            return;
          }
          const client = orchestrator.boxClient(agentId);
          if (!client) {
            send(res, 503, apiError("box-unavailable"));
            return;
          }
          try {
            if (controller === "user" && await orchestrator.ensureAgentDesktop(agentId) === undefined) {
              send(res, 503, apiError("desktop-start-failed"));
              return;
            }
            const info = await client.setDisplayControl(registry.displayIndexFor(agentId), controller, undefined, { agentId });
            log(`${registry.get(agentId).profile.name}'s desktop: ${controller === "user" ? "a person took over" : "handed back"}`);
            send(res, 200, info);
            // The hand-back is the moment the demonstration is complete (INV-406): the
            // teaching turn starts now, not on the request's clock.
            if (controller === "agent") {
              void orchestrator.teachFrom(agentId, caller).catch(error => log(`teach: ${error instanceof Error ? error.message : String(error)}`));
            }
          } catch (error) {
            send(res, 400, { error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }

        if (route === "POST /api/record") {
          if (refused()) return;
          const body = await readJson(req);
          const agentId = String(body.agent ?? "");
          const action = String(body.action ?? "");
          if (!registry.has(agentId)) {
            send(res, 404, apiError("agent-unknown", { agent: agentId }));
            return;
          }
          const client = orchestrator.boxClient(agentId);

          if (!client) {
            send(res, 503, apiError("box-unavailable"));
            return;
          }

          // Recorded per desktop, and every agent has its own, so this records exactly
          // the screen the person is looking at.
          const index = registry.displayIndexFor(agentId);
          const name = registry.get(agentId).profile.name;
          try {
            const result =
              action === "start"
                ? await client.startRecording({ display: index, name })
                : await client.stopRecording(index);
            log(
              action === "start"
                ? `recording ${name}'s desktop to ${result.file}`
                : `recording saved: ${result.file} (${result.size_bytes ?? 0} bytes)`
            );
            send(res, 200, result);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            send(res, 400, { error: message });
          }
          return;
        }

        if (route === "GET /api/state") {
          // Since local midnight, because "what did today cost" is the question a
          // person glancing at the top bar is asking.
          const midnight = new Date();
          midnight.setHours(0, 0, 0, 0);
          send(res, 200, {
            provider: callerRole === "admin" ? describeProvider(orchestrator.provider) : undefined,
            build,
            usageToday: caller.userId === undefined ? orchestrator.usage.totalsSince(midnight.getTime()) : orchestrator.usage.sum(orchestrator.usage.since(0, Number.MAX_SAFE_INTEGER).filter(record => Date.parse(record.at) >= midnight.getTime() && mayReadAgent(record.agentId))),
            // Broken out by person, with a readable name where the id is a principal.
            usageByPrincipal: orchestrator.usage
              .byPrincipalSince(midnight.getTime())
              .filter(entry => caller.userId === undefined || entry.principal === principals.resolve(caller.userId).id)
              .map(entry => ({
                principal: entry.principal,
                name: entry.principal === "" ? "unattributed" : principals.resolve(entry.principal).name,
                inputTokens: entry.totals.inputTokens,
                outputTokens: entry.totals.outputTokens,
              })),
            // What kind of box this is travels with its status, because every surface that
            // shows the box has to be able to say so — a class shown only on a settings
            // page is a class nobody reads (docs/18 §3.1).
            box: {
              ...box,
              ok: box.connected,
              own: registry.box.id,
              starting: sharedStart.starting,
              backend: backend.backend,
              ...(kubernetes ? { namespace: backend.namespace ?? DEFAULT_NAMESPACE } : {}),
              ...auditedClass(classifyBox(provisioner.boxName, loadConfig(), registry.box.name)),
              // Only while there is no box to describe, and only for a Docker box: an
              // attached box's health is a network question, not a Docker question.
              docker:
                box.connected || provisioner.kind !== "docker"
                  ? undefined
                  : await dockerEnvironmentForPage(),
            },
            allTools: ALL_TOOLS,
            // Every box this installation drives, own first (docs/30). An agent's row names its
            // box and its desktop path is on that box.
            boxes: orchestrator.boxStatus().filter(box => mayReadBox(box.id)).map(withBoxBackend),
            agents: registry.list().filter(record => mayReadBox(registry.boxOf(record.id).id)).map(record => {
              const index = registry.displayIndexFor(record.id);
              const boxEntry = registry.boxOf(record.id);
              const own = boxEntry.id === registry.box.id;
              const desktopPrefix = own ? `desktop/${index}` : `desktop/b/${boxEntry.id}/${index}`;
              return {
                id: record.id,
                name: record.profile.name,
                title: record.profile.title ?? "",
                description: record.profile.description,
                boxId: boxEntry.id,
                boxName: boxEntry.name,
                // null means unrestricted — every tool, including ones added later.
                tools: record.profile.tools ?? null,
                tags: record.profile.tags ?? [],
                ...(record.profile.scopeId !== undefined ? { scopeId: record.profile.scopeId } : {}),
                ...(record.profile.provider !== undefined ? { provider: record.profile.provider } : {}),
                ...(record.profile.model !== undefined ? { model: record.profile.model } : {}),
                // Every agent has its own desktop, so the UI shows whichever one
                // belongs to the agent you are looking at.
                displayIndex: index,
                desktopUrl:
                  `/${desktopPrefix}/vnc.html?autoconnect=1&resize=scale` +
                  `&path=${desktopPrefix}/websockify`,
                // Mid-turn right now, so a page opened after the turn began shows the agent is
                // on it — the live event is the only other way to learn this, and it is past.
                running: orchestrator.bus.isActive(record.id), facts: orchestrator.agentFacts.forAgent(record.id), // the four facts the row is drawn from (INV-1625)
              };
            }),
          });
          return;
        }

        if (route === "GET /api/activity") {
          send(res, 200, activity.list().filter(mayReadEvent));
          return;
        }

        if (route === "GET /api/transcript") {
          const id = url.searchParams.get("agent") ?? "";
          if (!registry.has(id)) {
            send(res, 404, apiError("agent-unknown", { agent: id }));
            return;
          }
          // Which thread — the team room by default, or one outside chat.
          const conversation = url.searchParams.get("conversation") ?? MAIN_CONVERSATION;
          // Mapped for reading, not replayed raw: the stored form is written for the
          // model, and the roster is what lets a wake prompt be split back into the
          // messages that caused it.
          const shown = displayOf(id, conversation), span = /^(\d+)-(\d+)$/.exec(url.searchParams.get("span") ?? ""), asked = url.searchParams.get("requests") === "1" ? asRequests(shown) : shown, drawn = url.searchParams.get("sent") === "1" ? withSent(asked, sentLedger.in(conversation)) : asked; send(res, 200, span ? spanOf(shown, Number(span[1]), Number(span[2])) : url.searchParams.get("all") === "1" ? drawn : latestForDisplay(drawn, Math.min(Math.max(Number(url.searchParams.get("tail")) || DISPLAY_TAIL, 1), 5000))); // the newest part only, unless asked (INV-1624); what the chat was sent beside it, when asked (INV-1841)
          return;
        }

        // One emoji per message, kept beside the transcript (INV-111). Read by anyone who
        // can read the thread; set by anyone who may drive, because a viewer reads and
        // changes nothing — and a reaction is a change other people see.
        if (route === "GET /api/reactions") {
          const id = url.searchParams.get("agent") ?? "";
          if (!registry.has(id)) {
            send(res, 404, apiError("agent-unknown", { agent: id }));
            return;
          }
          const conversation = url.searchParams.get("conversation") ?? MAIN_CONVERSATION;
          send(res, 200, readReactions(registry.contextStore(id, conversation).path("reactions")));
          return;
        }
        if (route === "POST /api/reactions") {
          if (refused()) return;
          const body = await readJson(req);
          const id = String(body.agent ?? "");
          if (!registry.has(id)) {
            send(res, 404, apiError("agent-unknown", { agent: id }));
            return;
          }
          if (refused(id)) return;
          const conversation = typeof body.conversation === "string" && body.conversation !== "" ? body.conversation : MAIN_CONVERSATION;
          const index = Number(body.index);
          if (!Number.isInteger(index) || index < 0) {
            send(res, 400, apiError("message-index"));
            return;
          }
          const emoji = body.emoji === null || body.emoji === "" ? null : body.emoji;
          if (emoji !== null && !isReactionEmoji(emoji)) {
            send(res, 400, apiError("reaction-unknown"));
            return;
          }
          const by = caller.userId ?? "operator";
          const map = setReaction(registry.contextStore(id, conversation).path("reactions"), { index, emoji, by });
          broadcast({ type: "reaction", agentId: id, conversation, index, emoji, by });
          send(res, 200, map);
          return;
        }

        // Every thread an agent has, so the page can offer a switcher. The team room
        // is always first; the rest are outside chats, newest activity first.
        if (route === "GET /api/conversations") {
          const id = url.searchParams.get("agent") ?? "";
          if (!registry.has(id)) {
            send(res, 404, apiError("agent-unknown", { agent: id }));
            return;
          }
          const sorted = registry.listConversations(id).sort((a, b) => {
            if (a.id === MAIN_CONVERSATION) return -1;
            if (b.id === MAIN_CONVERSATION) return 1;
            return String(b.lastAt ?? "").localeCompare(String(a.lastAt ?? ""));
          });
          // Paged, because the label below costs a file-head read per conversation and
          // a room's worth of topics would pay it for entries nobody scrolled to.
          const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 200);
          const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
          const forks = orchestrator.pendingWork?.forks?.children(id) ?? [], only = url.searchParams.get("ids")?.split(",").slice(0, 50);
          const page = (only ? sorted.filter(row => only.includes(row.id)) : sorted.slice(offset, offset + limit)).map(conversation => { // each thread's children, folded under it in the picker (INV-1667)
            // Labelled by what was said, because the id is a flattened chatKey nobody
            // can read. Head-of-file only, so a page stays cheap.
            const firstLine = conversation.id === MAIN_CONVERSATION ? undefined : registry.conversationFirstLine(id, conversation.id);
            const reply = only || url.searchParams.get("replies") === "1" ? lastReply(registry.transcriptPathFor(id, conversation.id)) : undefined; // asked for: a tail read per row
            const children = forks.filter(fork => fork.parent === conversation.id).map(fork => ({ id: fork.child, brief: fork.brief, status: fork.status, ...(fork.reason !== undefined ? { reason: fork.reason } : {}), lastAt: fork.lastAt })); const chatKey = conversations.chatKeyFor(conversation.id); return { ...conversation, ...(firstLine !== undefined ? { firstLine } : {}),
              ...(reply !== undefined ? { lastReply: reply } : {}),
              ...(chatKey !== undefined ? { chat: chatKey.split(":").slice(0, 2).join(":"), topic: chatKey.split(":").length > 2 } : {}), ...(children.length > 0 ? { forks: children } : {}) };
          });
          send(res, 200, { conversations: page, total: sorted.length });
          return;
        }

        // ── boxes (docs/30) ─────────────────────────────────────────────────────────
        // What needs me, and what I am waiting on (INV-543). Per person: the questions
        // put to them, the closes they have not objected to, the reviews they owe, the
        // tasks they asked for that have been nudged — and, on the other side, what they
        // are waiting on somebody else for. The operator's own credential has no person,
        // so it sees the installation's: everything with a clock on it.
        // The page's words, in the language this person reads (INV-544). One bundle with
        // the chat strings, so the same installation stops speaking Chinese in Feishu and
        // English on the page; `?lang=` is the override before there is anywhere to store a preference.
        if (route === "GET /api/i18n") {
          const locale = localeOf(req, url);
          send(res, 200, { locale, messages: MESSAGES[locale] });
          return;
        }

        // The built-in prompt parts a team may override, and the decision when a default moved (INV-1465). Admin only: the words every agent reads.
        if (route === "GET /api/prompt-parts") { if (refusedRole("admin")) return; send(res, 200, { parts: partViews().map(part => partIn(part, localeOf(req, url))), stray: strayOverrides() }); return; }
        if (route === "POST /api/prompt-parts") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          const key = String(body.key ?? "") as PartKey, kind = String(body.decision ?? "");
          if (!partViews().some(part => part.key === key) || !["edit", "keep", "default"].includes(kind)) { send(res, 400, apiError("prompt-part-decision")); return; }
          if (adminActRefused({ act: "prompt.part", subject: key, after: kind })) return;
          const view = decidePart(key, kind === "edit" ? { kind: "edit", text: String(body.text ?? "") } : { kind: kind as "keep" | "default" });
          log(`prompt part ${key}: ${kind}${caller.userId === undefined ? "" : ` by ${caller.userId}`} → ${view.status}`);
          send(res, 200, { part: partIn(view, localeOf(req, url)) }); return;
        }
        if (route === "GET /api/attention") {
          const me = caller.userId === undefined ? undefined : principals.resolve(caller.userId);
          const board = orchestrator.tasks;
          const answer = await decisionsFor(decisionWorld, { principalId: me?.id ?? "", identities: me?.identities ?? [], all: me === undefined, // one projection with /api/v1/inbox (decisions.ts)
            sees: { agent: mayReadAgent, box: mayReadBox, task: task => task.assigneeId ? mayReadAgent(task.assigneeId) : task.requester === me?.id } });
          const update = boxUpdate.available(); // an admin is shown a box that can be updated (INV-1538)
          if (update !== undefined && (me === undefined || roleAtLeast(principals.roleOf(me.id), "admin"))) answer.mine.unshift({ kind: "box-update", ref: "box", title: "The box can be updated", detail: `It runs ${update.runningRef ?? "an older image"}; this app expects ${update.expectedRef}. Settings → Boxes → Apply update.` });
          if (me === undefined || roleAtLeast(principals.roleOf(me.id), "admin")) for (const { agentId, day } of spendLimits.pausedForSpend()) answer.mine.unshift({ kind: "spend-limit", ref: agentId, title: `${registry.tryGet(agentId)?.profile.name ?? agentId} is paused: its daily spend line was reached`, detail: `Reached on ${day}; it resumes tomorrow by itself. Resume it now or raise the line in Settings → Team → Agents.` }); // INV-1615
          if (me === undefined || roleAtLeast(principals.roleOf(me.id), "admin")) for (const rest of providerRests.list()) answer.mine.unshift({ kind: "provider-resting", ref: rest.account, title: `${rest.label} is out of usage`, detail: `Every agent on it waits until ${new Date(rest.until).toLocaleString()}; top up the plan or Retry now in Settings → Model.` }); // INV-1577
          if (me === undefined || roleAtLeast(principals.roleOf(me.id), "admin")) for (const probe of probeKeeper?.recent() ?? []) answer.mine.unshift({ kind: "boundary-probe", ref: probe.agentId, title: `${probe.agentName} reached for this machine's credentials`, detail: `${probe.count} attempt${probe.count === 1 ? "" : "s"} in the last hour, refused; the latest ${probe.detail}.${probe.paused ? ` ${probe.agentName} is paused — Settings → Team.` : ""}` }); // INV-1553
          const verified = board?.path ? new VerificationReports(reportsDir(board.path)) : undefined; // a finished verification on work in review (INV-1925)
          if (verified && board) answer.mine.push(...reportAttention(verified, board, id => registry.has(id) && mayReadAgent(id)));
          answer.mine.push(...ownerAttention(orchestrator.orgKnowledge.staleItems(), owner => me === undefined || (owner !== undefined && (owner === me.id || me.identities.includes(owner))))); // an organisation item its owner must look at again (INV-1731)
          if (me === undefined || roleAtLeast(principals.roleOf(me.id), "admin")) for (const item of pendingReviews(registry.readSharedMemory())) answer.mine.unshift({ kind: "team-memory", ref: item.writer, title: `${registry.tryGet(item.writer)?.profile.name ?? "An agent"} wants the team to remember something`, detail: `"${item.record.text.slice(0, 140)}" — approve or reject in Settings → Team → Team memory.` }); // INV-1581
          send(res, 200, { ...answer, mine: [...answer.mine].sort((a, b) => urgencyOf(a.kind) - urgencyOf(b.kind)).map(item => ({ ...item, ...(board?.get(item.ref) && mayReadTask(board.get(item.ref)!) ? { reading: readingFor(board.get(item.ref)!) } : {}), decision: isDecision(item.kind), ...(board?.get(item.ref)?.level !== undefined ? { level: board!.get(item.ref)!.level } : {}) })), who: me?.name ?? "this installation" }); // decisions first and marked (INV-1647)
          return;
        }

        const nodes = await nodeRoute(route, { recordMint, recordToken, readJson: () => readJson(req), refusedAdmin: () => refusedRole("admin"), person: () => (caller.userId === undefined ? undefined : principals.resolve(caller.userId).id), installationMode: () => principals.installation().mode, connectCodes, box: id => registry.boxById(id), connected: id => orchestrator.boxStatus().some(box => box.id === id && box.connected), revokeBox: id => { connectCodes.revoke(id, caller.userId ?? "operator"); orchestrator.revokeBox(id); }, log }); if (nodes !== undefined) { if (nodes.status !== 0) send(res, nodes.status, nodes.body); return; } // an organisation's nodes (INV-1697)
        if (route === "GET /api/boxes") {
          await orchestrator.probeBoxes(1500);
          // Only the boxes this person is in (INV-538). A box somebody is not a member of
          // is not theirs to see the name of: a list that shows it and refuses to open it
          // tells them it exists, which is the one thing a members set is for.
          // Registered boxes carry their lifecycle state and version (INV-434).
          const nameOfPrincipal = (id: string): string => principals.list().find(person => person.id === id)?.name ?? id;
          const labels = personalBoxes.names(), yours = yoursOf(registry.listBoxes(), me, principals.installation().mode, registry.box.id);
          const boxes = orchestrator.boxStatus().filter(box => mayReadBox(box.id)).map(status => {
            const label = labels.get(status.id);
            const backendBox = { ...withBoxBackend(status), ...(yours.has(status.id) ? { yours: true } : {}) }; // the person's own: "your sandbox" (INV-2311)
            const box = label === undefined ? backendBox : { ...backendBox, name: label, personal: true };
            const entry = registry.listBoxes().find(candidate => candidate.id === box.id);
            const membership =
              entry === undefined
                ? {}
                : { members: entry.members, membersLabel: membersLabel(entry, nameOfPrincipal, localeOf(req, url)) };
            const registration = connectCodes.registrationOf(box.id);
            return registration === undefined
              ? { ...box, ...membership, ...(kubernetes && personalBoxes.manages(box.id) ? { kind: "kubernetes" } : {}) }
              : { ...box, ...membership, ...nodeOfBox(connectCodes, box.id), state: connectCodes.stateOf(box.id, box.connected), ...(registration.version !== undefined ? { version: registration.version } : {}), lastSeenAt: registration.lastSeenAt };
          });
          send(res, 200, { boxes, own: registry.box.id, backend: backend.backend, ...(kubernetes ? { namespace: backend.namespace ?? DEFAULT_NAMESPACE } : {}) });
          return;
        }

        // ── xwatchdog audit stream ──────────────────────────────────────────
        if (route === "GET /api/xwatchdog/events") {
          // The behaviour audit is an admin's to read, not any signed-in session's: it is the
          // record of what people did on a company jump box, bound to their identity.
          if (refusedRole("admin")) return;
          const boxId = url.searchParams.get("boxId") ?? undefined;
          const since = Number(url.searchParams.get("since") ?? 0);
          const limit = Math.min(Number(url.searchParams.get("limit") ?? 100) || 100, 500);
          const tail = url.searchParams.get("tail") === "1" || url.searchParams.get("tail") === "true";
          const client = boxId ? orchestrator.boxClientById(boxId) : orchestrator.boxClient();
          if (!client) {
            send(res, 404, apiError("box-client-missing"));
            return;
          }
          try {
            const result = await client.xwatchdogEvents(since, limit, tail);
            // A killed or unreachable auditor on a session that can sudo is the thing an operator
            // must not miss. Logged here (the host, which the box user does not control) and
            // flagged in the payload so the audit view can show the session red.
            if (result.at_risk === true) {
              log(`[audit] HIGH-RISK: xwatchdog not answering on box ${boxId ?? registry.box.id} — auditor may be down or killed`);
            }
            send(res, 200, { ...result, boxId: boxId ?? registry.box.id });
          } catch (error) {
            send(res, 502, {
              ...apiError("watchdog-query-failed", { detail: error instanceof Error ? error.message : String(error) }),
            });
          }
          return;
        }

        // Attaching is an owner's act: it puts another machine's authority in the roster.
        // Connection codes (INV-434): minted by an admin, one-time, fifteen minutes; the list
        // shows expiry and who, never a code. Revocation cuts a registered box off.
        if (route === "POST /api/boxes/connect-codes") {
          if (refusedRole("admin")) return; const fresh = freshSignIn(); if (!fresh.ok) { send(res, 403, fresh.error); return; } // a stale session mints no credential (INV-2214)
          if (boxRegistrationModeAt(principalsPath(), options.desktop === true) === "organisation") { send(res, 409, apiError("box-code-organisation")); return; } // an organisation's boxes come from its nodes and its Admins (INV-1697)
          const body = await readJson(req);
          const codeExpires = new Date(Date.now() + CONNECT_CODE_TTL_MS).toISOString(); // its line first (INV-2313)
          const codeBy = caller.userId ?? "operator";
          if (adminMintRefused({ at: new Date().toISOString(), event: "minted", kind: "connect-code", expiresAt: codeExpires, by: codeBy, ...(fresh.signedInAt !== undefined ? { signedInAt: fresh.signedInAt } : {}) })) return;
          const minted = connectCodes.mint({ by: caller.userId ?? "operator", ...(typeof body.name === "string" && body.name.trim() !== "" ? { name: body.name.trim() } : {}) });
          log(`boxes: a connection code was minted by ${caller.userId ?? "operator"}, expires ${minted.expiresAt}`);
          send(res, 200, minted);
          return;
        }
        if (route === "GET /api/boxes/connect-codes") {
          if (refusedRole("admin")) return;
          send(res, 200, { pending: connectCodes.listPending() });
          return;
        }
        const rotated = await boxTokenRoute(route, { boxes: () => registry.listBoxes(), ownBoxId: registry.box.id, clientFor: id => orchestrator.boxClientById(id), provisioner, // a box's new token (R7)
          keeperOf: id => personalBoxes.tokenKeeper(id),
          home: agentboxHome(), readJson: () => readJson(req), refusedAdmin: () => refusedRole("admin"), by: () => caller.userId ?? "operator", record: recordToken, log });
        if (rotated !== undefined) { if (rotated.status !== 0) send(res, rotated.status, rotated.body); return; }
        if (route === "POST /api/boxes/revoke") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          const entry = registry.listBoxes().find(candidate => candidate.id === body.box || candidate.name === body.box);
          if (entry === undefined || entry.id === registry.box.id) {
            send(res, 404, apiError("box-unregistered", { box: String(body.box ?? "") }));
            return;
          }
          if (adminActRefused({ act: "box.revoke", box: entry.id, boxName: entry.name })) return;
          connectCodes.revoke(entry.id, caller.userId ?? "operator");
          const cut = orchestrator.revokeBox(entry.id);
          log(`boxes: ${entry.name} revoked by ${caller.userId ?? "operator"}; ${cut.agentsLiving} agent(s) live there`);
          send(res, 200, {
            revoked: entry.id,
            agentsLiving: cut.agentsLiving,
            note:
              `${entry.name} takes no new connections or work from here. ` +
              (cut.agentsLiving > 0 ? `${cut.agentsLiving} agent(s) live there; anything they were running on that machine is not known to have stopped. ` : "") +
              "Stop the runner on its own machine to be sure.",
          });
          return;
        }

        if (route === "POST /api/boxes/attach") {
          if (refused() || (boxRegistrationModeAt(principalsPath(), options.desktop === true) === "organisation" && refusedRole("admin"))) return; // on an organisation, an Admin's act (docs/96 §8 Q3)
          const body = await readJson(req);
          const name = String(body.name ?? "").trim();
          const baseUrl = String(body.baseUrl ?? "").trim();
          if (adminActRefused({ act: "box.attach", boxName: name, subject: baseUrl })) return; // the address, never the token
          let tokenFile = typeof body.tokenFile === "string" ? body.tokenFile.trim() : "";
          if (tokenFile === "" && typeof body.token === "string" && body.token.trim() !== "") {
            // A token pasted in is kept in a file of its own, mode 0600, never in the record.
            const dir = join(agentboxHome(), "boxes");
            mkdirSync(dir, { recursive: true, mode: 0o700 });
            tokenFile = join(dir, `${name}.token`);
            writeFileSync(tokenFile, `${body.token.trim()}\n`, { mode: 0o600 });
          }
          let entry: ReturnType<typeof attachedBox>;
          try {
            entry = attachedBox({
              name,
              baseUrl,
              tokenFile,
              ...(Number.isInteger(Number(body.displayFloor)) && Number(body.displayFloor) >= 1 ? { displayFloor: Number(body.displayFloor) } : {}),
              ...(typeof body.workDir === "string" && body.workDir.trim() !== "" ? { workDir: body.workDir.trim() } : {}),
            });
          } catch (error) {
            send(res, 400, { error: error instanceof Error ? error.message : String(error) });
            return;
          }
          try {
            boxPins().forget(baseUrl); // attaching is saying which box this address is: its certificate is pinned afresh (box-tls.ts)
            const result = await orchestrator.attachBox(entry);
            log(`attached box ${entry.name} (${entry.id}) at ${baseUrl}: ${result.detail}`);
            send(res, 200, { box: entry, ...result });
          } catch (error) {
            send(res, 409, { error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }

        // Moving a box: a new address for the same id, so its agents stay its agents.
        if (route === "POST /api/boxes/update") {
          if (refused()) return;
          const body = await readJson(req);
          const name = String(body.name ?? "").trim();
          const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
          let tokenFile = typeof body.tokenFile === "string" ? body.tokenFile.trim() : "";
          try {
            const existing = registry.boxByName(name);
            if (existing && mayReadBox(existing.id) && personalBoxes.manages(existing.id)) { send(res, 409, apiError("personal-box-managed")); return; }
            if (refusedRole("admin")) return;
            if (existing === undefined) {
              send(res, 404, apiError("box-named-unknown", { name }));
              return;
            }
            if (personalBoxes.manages(existing.id)) { send(res, 409, apiError("personal-box-managed")); return; }
            // Changing who a box is for is an admin's act, and only an admin's (INV-538).
            const members =
              body.members === "everyone"
                ? ("everyone" as const)
                : Array.isArray(body.members)
                  ? (body.members as unknown[]).filter((id): id is string => typeof id === "string" && id.trim() !== "")
                  : undefined;
            const unconfined = members === undefined ? undefined : await nodeMembersRefusal(connectCodes, existing, members, async () => (await orchestrator.boxClientById(existing.id)?.health(3000))?.confinement); if (unconfined !== undefined) { send(res, unconfined.status, unconfined.body); return; } // INV-1697
            if (members !== undefined) {
              const allocationError = personalAllocationRefusal(personalBoxes.quotaEntries(), existing, members, loadConfig(), Array.isArray(members) && members[0] ? directoryQuotaContext(members[0]) : undefined);
              if (allocationError !== undefined) { send(res, 409, { error: allocationError }); return; }
            }
            if (adminActRefused({ act: "box.update", box: existing.id, boxName: name, ...(members !== undefined ? { after: members === "everyone" ? "everyone" : members.join(", ") } : {}) })) return;
            if (tokenFile === "" && typeof body.token === "string" && body.token.trim() !== "") {
              const dir = join(agentboxHome(), "boxes");
              mkdirSync(dir, { recursive: true, mode: 0o700 });
              tokenFile = join(dir, `${name}.token`);
              writeFileSync(tokenFile, `${body.token.trim()}\n`, { mode: 0o600 });
            }
            if (baseUrl !== "") boxPins().forget(baseUrl); // moved on purpose: the box at the new address is pinned afresh (box-tls.ts)
            const result = await orchestrator.updateBox(name, {
              ...(baseUrl !== "" ? { endpoint: { baseUrl, tokenFile: tokenFile !== "" ? tokenFile : (existing.endpoint?.tokenFile ?? "") } } : {}),
              ...(Number.isInteger(Number(body.displayFloor)) && Number(body.displayFloor) >= 1 ? { displayFloor: Number(body.displayFloor) } : {}),
              ...(members !== undefined ? { members } : {}),
            });
            if (members !== undefined) {
              openDesktops.recheck(); // who may stay on its open desktops changed too (INV-2071)
              log(`box ${name} is now for ${members === "everyone" ? "everyone" : members.map(id => principals.list().find(person => person.id === id)?.name ?? id).join(", ")}`);
            }
            log(`box ${name} moved to ${result.box.endpoint?.baseUrl ?? "(no endpoint)"}: ${result.detail}`);
            send(res, 200, result);
          } catch (error) {
            send(res, 409, { error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }

        if (route === "POST /api/boxes/detach") {
          if (refused()) return;
          const body = await readJson(req);
          try {
            const target = registry.boxByName(String(body.name ?? "")) ?? registry.boxById(String(body.name ?? ""));
            if (target && mayReadBox(target.id) && personalBoxes.manages(target.id)) { send(res, 409, apiError("personal-box-remove")); return; }
            if (refusedRole("admin")) return;
            if (target && personalBoxes.manages(target.id)) { send(res, 409, apiError("personal-box-remove")); return; }
            if (adminActRefused({ act: "box.detach", ...(target ? { box: target.id } : {}), boxName: String(body.name ?? "") })) return;
            const entry = orchestrator.detachBox(String(body.name ?? "")); openDesktops.recheck();
            log(`detached box ${entry.name} (${entry.id})`);
            send(res, 200, { ok: true, box: entry });
          } catch (error) {
            send(res, 409, { error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }

        // ── templates (docs/29) ─────────────────────────────────────────────────────
        // Import: the agent is created from the profile, the recipe goes into the box, and
        // the new bot's first turn installs the rest. The response is immediate; what landed
        // arrives as a template_import event when the setup turn ends.
        // A catalog expert as a file, in the same format a bot's own template takes.
        if (route === "GET /api/catalog/template") {
          const expert = expertNamed(url.searchParams.get("slug") ?? "");
          if (expert === undefined) {
            send(res, 404, apiError("catalog-agent-unknown"));
            return;
          }
          res.writeHead(200, {
            "content-type": "application/json; charset=utf-8",
            "content-disposition": `attachment; filename="${expert.slug}.lumenbox-template.json"`,
          });
          res.end(`${JSON.stringify(catalogTemplate(expert), null, 2)}\n`);
          return;
        }

        if (route.startsWith("POST /api/templates/") && !templatesEnabled()) {
          send(res, 404, apiError("templates-off"));
          return;
        }

        // Bundles, listed and attached (INV-421 A4): a person binds an existing bundle to a
        // box, which grants only what that bundle already holds; binding twice is once.
        if (route === "GET /api/bundles") {
          if (refusedRole("admin")) return;
          send(res, 200, {
            bundles: orchestrator.bundles.list().map(bundle => ({ ...bundle, secretIds: [...bundle.secretIds] })),
            attachments: orchestrator.bundles.attachments(),
            dangling: orchestrator.bundles.dangling(),
            boxes: registry.listBoxes().filter(box => mayReadBox(box.id)).map(box => ({ id: box.id, name: box.name })),
          });
          return;
        }
        if (route === "POST /api/bundles/attach") {
          if (refusedRole("admin")) return;
          const body = await readJson(req);
          const box = typeof body.box === "string" ? registry.listBoxes().find(entry => entry.id === body.box || entry.name === body.box) : undefined;
          if (box === undefined) {
            send(res, 404, apiError("box-missing", { box: String(body.box ?? "") }));
            return;
          }
          const bundleId = String(body.bundle ?? "");
          if (adminActRefused({ act: "policy.bundle-attach", box: box.id, boxName: box.name, subject: bundleId })) return;
          if (!orchestrator.bundles.attach(box, bundleId)) {
            send(res, 404, apiError("bundle-unknown", { bundle: bundleId }));
            return;
          }
          log(`bundles: ${bundleId} attached to box ${box.name}`);
          send(res, 200, { attachments: orchestrator.bundles.attachments(), effective: orchestrator.bundles.forBox(box) ?? null });
          return;
        }

        if (route === "POST /api/templates/import") {
          if (refused()) return;
          const body = await readJson(req);
          const boxId = templateTarget(body.boxId);
          if (boxId === undefined) return;
          let raw = typeof body.template === "string" ? body.template : body.template !== undefined ? JSON.stringify(body.template) : "";
          let shareId: string | undefined;
          if (raw === "" && typeof body.shareId === "string" && /^[A-Za-z0-9_-]{21}$/.test(body.shareId)) {
            const control = controlPlane();
            if (control === undefined) {
              send(res, 400, apiError("share-id-needs-control"));
              return;
            }
            const reply = await control.call(`/api/templates/${body.shareId}/document`, "GET").catch(error => ({ ok: false as const, status: 502, error: String(error instanceof Error ? error.message : error), body: {} }));
            if (!reply.ok) {
              send(res, reply.status, { error: reply.error });
              return;
            }
            raw = String(reply.body.document ?? "");
            shareId = body.shareId;
          }
          if (raw === "") {
            send(res, 400, apiError("template-input"));
            return;
          }
          const parsed = parseTemplate(raw);
          if ("problem" in parsed) {
            send(res, 400, { error: parsed.problem });
            return;
          }
          const connected = [
            "browser",
            ...channelRecords.map(record => record.type),
            // every connector the template names that a configured MCP server or a live
            // connector door satisfies; the rest stay pending and the setup turn asks (mcp-connectors.ts)
            ...parsed.template.connectors.filter(connector => connectorSatisfied(connector, orchestrator.mcp.statuses().map(status => status.name))),
          ];
          // The template's bundle references against the target box's own bundles (INV-421):
          // resolved, missing, or a same-named bundle that does not cover the needs. Nothing
          // is attached from a name; the gaps travel to the setup cue and back to the caller.
          // Fetching a shared document awaited the network; authority may have changed.
          if (refused()) return;
          if (!mayReadBox(boxId)) {
            send(res, 403, apiError("box-not-yours")); return;
          }
          const targetBox = registry.boxById(boxId)!;
          const bundleResolutions = resolveBundleRefs(parsed.template.bundles, orchestrator.bundles.forBox(targetBox));
          let imported: ReturnType<typeof orchestrator.importTemplate>;
          try {
            imported = orchestrator.importTemplate(parsed.template, {
              bundleResolutions,
              ...(body.update === true ? { update: true } : {}),
              caller,
              ...(typeof body.name === "string" && body.name.trim() !== "" ? { name: body.name.trim() } : {}),
              ...(shareId !== undefined ? { shareId } : {}),
              boxId,
              connected,
              log,
            });
          } catch (error) {
            send(res, 409, { error: error instanceof Error ? error.message : String(error) });
            return;
          }
          const { agent, pending } = imported;
          if (imported.existing === "same-version") {
            send(res, 200, { id: agent.id, name: agent.profile.name, templateId: imported.id, pending, existing: true, summary: `${agent.profile.name} already carries this version; nothing was created.` });
            return;
          }
          broadcast({ type: "template_import", agentId: agent.id, agentName: agent.profile.name, summary: imported.existing === "updated" ? `Updating ${agent.profile.name}…` : `Adding ${parsed.template.profile.name}…`, complete: false });
          void imported.settled.then(result => {
            broadcast({
              type: "template_import",
              agentId: agent.id,
              agentName: agent.profile.name,
              summary: result?.summary ?? `Added ${agent.profile.name}, but there was no box to install its recipe into.`,
              complete: true,
            });
          });
          const coverage = orchestrator.credentials.forAgent(agent.id, templateSkillNeeds([...parsed.template.skills, ...parsed.template.routines]), caller.userId)?.coverage; const said = coverage === undefined ? undefined : templateCredentialEvent({ id: agent.id, name: agent.profile.name }, parsed.template.profile.name, coverage); if (said !== undefined) broadcast(said); // what the imported work needs and lacks, said before anyone asks it for anything (INV-1666)
          send(res, 200, { id: agent.id, name: agent.profile.name, templateId: imported.id, pending, ...(coverage !== undefined ? { coverage } : {}) });
          return;
        }

        // Export is a conversation: the button sends the bot the sentence, the bot follows the
        // export-template skill and stages a version with PackTemplate.
        if (route === "POST /api/templates/share") {
          const body = await readJson(req);
          const agentId = String(body.agent ?? "");
          if (refused(agentId)) return;
          const agent = registry.tryGet(agentId);
          if (agent === undefined) {
            send(res, 404, apiError("agent-none"));
            return;
          }
          const staged = orchestrator.stagedTemplates(agent.id);
          const sentence = staged.length === 0
            ? "Create a template of yourself that I can share with somebody else."
            : "Update the shared template of yourself.";
          void orchestrator
            .prompt(agent.id, sentence, caller)
            .catch(error => log(`template share for ${agent.profile.name} failed: ${error instanceof Error ? error.message : String(error)}`));
          send(res, 202, { sent: sentence });
          return;
        }

        if (route === "GET /api/templates/mine") {
          const agentId = url.searchParams.get("agent") ?? "";
          const agent = registry.tryGet(agentId);
          if (agent === undefined) {
            send(res, 404, apiError("agent-none"));
            return;
          }
          if (!mayReadBox(registry.boxOf(agent.id).id)) {
            send(res, 403, apiError("template-not-yours")); return;
          }
          const share = orchestrator.templateShareOf(agent.id);
          send(res, 200, {
            id: orchestrator.templateIdOf(agent.id),
            versions: orchestrator.stagedTemplates(agent.id),
            ...(share?.published ? { share } : {}),
            canPublish: controlPlane() !== undefined,
            ...(agent.profile.importedFrom !== undefined ? { importedFrom: agent.profile.importedFrom } : {}),
          });
          return;
        }

        // Publishing sends a staged version to the control plane, which hands back the link.
        // The box speaks with its own token; the person clicked, so the audit names them here.
        if (route === "POST /api/templates/publish" || route === "POST /api/templates/unpublish") {
          const body = await readJson(req);
          const agentId = String(body.agent ?? "");
          if (refused(agentId)) return;
          const control = controlPlane();
          if (control === undefined) {
            send(res, 400, apiError("publish-needs-control"));
            return;
          }
          const agent = registry.tryGet(agentId);
          if (agent === undefined) {
            send(res, 404, apiError("agent-none"));
            return;
          }
          try {
            if (route.endsWith("/unpublish")) {
              const share = orchestrator.templateShareOf(agent.id);
              if (share === undefined) {
                send(res, 404, apiError("nothing-published"));
                return;
              }
              const reply = await control.call(`/api/templates/${share.shareId}/unpublish`, "POST", {});
              if (!reply.ok) {
                send(res, reply.status, { error: reply.error });
                return;
              }
              orchestrator.setTemplateShare(agent.id, { ...share, published: false });
              log(`unpublished template ${share.shareId} of ${agent.profile.name}`);
              send(res, 200, { ok: true });
              return;
            }
            const wanted = Number(body.version);
            const versions = orchestrator.stagedTemplates(agent.id);
            const version = Number.isInteger(wanted) && wanted > 0 ? versions.find(entry => entry.version === wanted) : versions.at(-1);
            if (version === undefined) {
              send(res, 404, apiError("nothing-staged"));
              return;
            }
            const visibility = body.visibility === "tenant" ? "tenant" : "public";
            const document = readFileSync(version.path, "utf8");
            const staged = await control.call("/api/templates", "POST", {
              document,
              sourceAgentId: agent.id,
              visibility,
              ...(caller.userId !== undefined ? { ownerUserId: caller.userId, ownerName: caller.userId } : {}),
            });
            if (!staged.ok) {
              send(res, staged.status, { error: staged.error });
              return;
            }
            const shareId = String(staged.body.shareId);
            const remoteVersion = Number(staged.body.version);
            const published = await control.call(`/api/templates/${shareId}/publish`, "POST", { version: remoteVersion });
            if (!published.ok) {
              send(res, published.status, { error: published.error });
              return;
            }
            const share = { shareId, url: typeof published.body.url === "string" ? published.body.url : undefined, visibility, version: version.version, published: true };
            orchestrator.setTemplateShare(agent.id, share);
            log(`published template ${shareId} of ${agent.profile.name} (${visibility})${share.url === undefined ? "" : ` at ${share.url}`}`);
            send(res, 200, { ok: true, share });
          } catch (error) {
            send(res, 502, apiError("control-plane-silent", { detail: error instanceof Error ? error.message : String(error) }));
          }
          return;
        }

        // A shared template by id, fetched from the control plane with this box's token: the
        // storefront for the dialog, then the document for the import.
        if (route === "GET /api/templates/preview") {
          const control = controlPlane();
          const shareId = url.searchParams.get("shareId") ?? "";
          if (control === undefined || !/^[A-Za-z0-9_-]{21}$/.test(shareId)) {
            send(res, 400, apiError(control === undefined ? "control-plane-missing" : "share-id-invalid"));
            return;
          }
          try {
            const reply = await control.call(`/api/templates/${shareId}/document`, "GET");
            if (!reply.ok) {
              send(res, reply.status, { error: reply.error });
              return;
            }
            send(res, 200, reply.body);
          } catch (error) {
            send(res, 502, apiError("control-plane-silent", { detail: error instanceof Error ? error.message : String(error) }));
          }
          return;
        }

        // The document itself, as a file a person hands to somebody else.
        if (route === "GET /api/templates/download") {
          const agentId = url.searchParams.get("agent") ?? "";
          const agent = registry.tryGet(agentId);
          if (agent === undefined) { send(res, 404, apiError("agent-none")); return; }
          if (!mayReadBox(registry.boxOf(agent.id).id)) {
            send(res, 403, apiError("template-not-yours")); return;
          }
          const wanted = Number(url.searchParams.get("version") ?? "");
          const versions = orchestrator.stagedTemplates(agentId);
          const version = Number.isInteger(wanted) && wanted > 0 ? versions.find(entry => entry.version === wanted) : versions.at(-1);
          if (version === undefined) {
            send(res, 404, apiError("template-none-staged"));
            return;
          }
          const text = readFileSync(version.path, "utf8");
          const filename = `${slugify(version.name || "bot")}.lumenbox-template.json`;
          res.writeHead(200, {
            "content-type": "application/json; charset=utf-8",
            "content-disposition": `attachment; filename="${filename}"`,
          });
          res.end(text);
          return;
        }
        // A paused routine is one frontmatter line; turning it on or off is that line.
        if (route === "POST /api/schedules/resume" || route === "POST /api/schedules/pause" || route === "POST /api/schedules/mode") {
          if (refused()) return;
          const body = await readJson(req);
          const slug = String(body.slug ?? "").trim();
          const mode = route.endsWith("/mode") ? String(body.mode ?? "") : undefined;
          const box = orchestrator.boxClient();
          if (box === undefined || !/^[A-Za-z0-9._-]+$/.test(slug) || (mode !== undefined && !["off", "observe", "auto"].includes(mode))) {
            send(res, 400, apiError(box === undefined ? "no-box" : mode !== undefined ? "routine-mode" : "skill-slug-invalid")); return;
          }
          const path = `${skillsDir(registry.defaultBox())}/${slug}/${SKILL_FILENAME}`; // orchestrator.boxClient() is the installation's own box
          try {
            const existing = await box.readFile(path);
            const resumed = route.endsWith("/resume"); if (resumed) orchestrator.scheduler.resume(slug, caller.userId === undefined ? "the operator" : principals.resolve(caller.userId).name ?? caller.userId); // a host pause clears with the file's (INV-1665)
            if (resumed) {
              const left = unresolvedPlaceholders(existing.content);
              if (left.length > 0) {
                send(res, 409, apiError("skill-placeholders", { slug, left: left.map(id => `{${id}}`).join(", ") }));
                return;
              }
            }
            const updated = mode !== undefined ? rewriteFrontmatter(existing.content, { set: { mode } })
              : resumed ? rewriteFrontmatter(existing.content, { drop: ["paused"] }) : rewriteFrontmatter(existing.content, { set: { paused: "true" } });
            await box.writeFile(path, updated);
            await orchestrator.skills.refresh(true);
            log(`${mode !== undefined ? `mode ${mode} for` : resumed ? "resumed" : "paused"} ${slug}${caller.userId === undefined ? "" : ` for ${caller.userId}`}`);
            send(res, 200, { ok: true, paused: mode === undefined ? !resumed : undefined, ...(mode !== undefined ? { mode } : {}) });
          } catch (error) {
            send(res, 404, apiError("skill-read-failed", { path, detail: error instanceof Error ? error.message : String(error) }));
          }
          return;
        }

        if (route === "POST /api/agents") {
          if (refused()) return;
          const body = await readJson(req);
          const name = String(body.name ?? "").trim();
          if (name === "") {
            send(res, 400, apiError("agent-needs-name"));
            return;
          }
          const tools = readToolList(body.tools); const asks = readToolPermissions(body); // ask-before settings (INV-1664)
          if (tools instanceof Error || asks instanceof Error) {
            send(res, 400, { error: (tools instanceof Error ? tools : (asks as Error)).message });
            return;
          }
          const tags = Array.isArray(body.tags) ? (body.tags as string[]) : undefined;
          const boxId = typeof body.boxId === "string" && body.boxId.trim() !== "" ? body.boxId.trim() : undefined;
          if (boxId !== undefined && registry.boxById(boxId) === undefined) {
            send(res, 400, apiError("box-id-unknown", { box: boxId }));
            return;
          }
          if (!mayReadBox(boxId ?? registry.box.id)) { send(res, 403, apiError("box-not-yours")); return; }
          const created = registry.create({
            name,
            description: String(body.description ?? ""),
            ...(boxId !== undefined ? { boxId } : {}),
            ...(typeof body.title === "string" && body.title.trim() !== ""
              ? { title: body.title.trim() }
              : {}),
            // A full set is stored as no restriction, so a later new tool reaches an
            // agent that was created with "everything" rather than being withheld.
            ...(tools !== undefined && tools !== null && tools.length < ALL_TOOLS.length
              ? { tools }
              : {}),
            // Recorded so "whose agent is this" has an answer. Undefined on a box with no gateway in
            // front, which is the single-user case and stays as it was.
            ...(caller.userId !== undefined ? { ownerUserId: caller.userId } : {}),
            ...(typeof body.scopeId === "string" && body.scopeId !== "" ? { scopeId: body.scopeId } : {}),
            ...(typeof body.provider === "string" && body.provider !== "" ? { provider: body.provider } : {}),
            ...(typeof body.model === "string" && body.model !== "" ? { model: body.model } : {}),
            ...(tags !== undefined ? { tags } : {}),
            visibility: body.visibility === "private" ? "private" : "shared",
          });
          log(
            `created agent ${created.profile.name} (${created.id})` +
              (caller.userId === undefined ? "" : ` for ${caller.userId}`)
          ); if (asks !== undefined && asks !== null) registry.update(created.id, { toolPermissions: asks }); registry.configVersions.saved(created.id, registry.get(created.id).profile, (caller.userId !== undefined ? principals.resolve(caller.userId).name ?? caller.userId : "the operator")); // before its first turn, so that turn already asks; its version 1 (INV-1669)
          // Its first turn, so the new agent speaks before anyone has to.
          void orchestrator
            .prompt(created.id, firstRunCue(caller.userId !== undefined ? principals.resolve(caller.userId).name ?? caller.userId : undefined), caller, { steerable: false, lane: "background", synthetic: true }) // model-text: cue
            .catch(error => log(`first run for ${created.profile.name} failed: ${error instanceof Error ? error.message : String(error)}`));
          send(res, 200, { id: created.id, name: created.profile.name });
          return;
        }

        // Deleting an agent, with the records decision made explicit: archive the
        // directory (transcript, memory, plan — readable, restorable by moving it
        // back) or delete it outright. Refused mid-turn, because tearing the state
        // out from under a running turn manufactures exactly the interrupted-turn
        // recovery case for no reason; and refused for the last agent, because an
        // empty roster is a page with nothing to click.
        if (route === "POST /api/agents/delete") {
          const body = await readJson(req);
          const agentId = String(body.id ?? "");
          if (refused(agentId)) return;
          if (!registry.has(agentId)) {
            send(res, 404, apiError("agent-unknown", { agent: agentId }));
            return;
          }
          if (orchestrator.bus.activeAgentIds().includes(agentId)) {
            send(res, 409, {
              ...apiError("agent-busy"),
            });
            return;
          }
          if (registry.list().length <= 1) {
            send(res, 400, apiError("agent-last"));
            return;
          }
          const archive = body.records !== "delete";
          const name = registry.get(agentId).profile.name;
          const result = registry.remove(agentId, { archive });
          log(
            archive
              ? `deleted agent ${name}; records archived to ${result.archivedTo}`
              : `deleted agent ${name} and its records`
          );
          send(res, 200, { deleted: agentId, ...(result.archivedTo ? { archivedTo: result.archivedTo } : {}) });
          return;
        }

        // The human path for editing an agent: persona, role label, name, tool set.
        // Distinct from the model-facing UpdateAgent tool, which cannot touch tools —
        // an agent must not be able to widen anyone's tool set, including its own.
        if (route === "POST /api/agents/update") {
          const body = await readJson(req);
          const agentId = String(body.id ?? "");
          if (refused(agentId)) return;
          if (!registry.has(agentId)) {
            send(res, 404, apiError("agent-unknown", { agent: agentId }));
            return;
          }
          const tools = readToolList(body.tools); const asks = readToolPermissions(body); const before = registry.get(agentId).profile; // ask-before settings (INV-1664); the profile before the save, version 1 when it has no history (INV-1669)
          if (tools instanceof Error || asks instanceof Error) {
            send(res, 400, { error: (tools instanceof Error ? tools : (asks as Error)).message });
            return;
          }
          const updated = registry.update(agentId, {
            ...(typeof body.name === "string" && body.name.trim() !== ""
              ? { name: body.name.trim() }
              : {}),
            ...(typeof body.title === "string" ? { title: body.title.trim() } : {}),
            ...(typeof body.description === "string" ? { description: body.description } : {}),
            ...(tools !== undefined
              ? { tools: tools === null || tools.length >= ALL_TOOLS.length ? null : tools }
              : {}),
            ...(Array.isArray(body.tags) ? { tags: body.tags as string[] } : {}),
            ...(typeof body.scopeId === "string" ? { scopeId: body.scopeId === "" ? null : body.scopeId } : {}),
            ...(typeof body.provider === "string" ? { provider: body.provider === "" ? null : body.provider } : {}),
            ...(typeof body.model === "string" ? { model: body.model === "" ? null : body.model } : {}), ...(Array.isArray(body.fallbackProviders) || body.fallbackProviders === null ? { fallbackProviders: (body.fallbackProviders as unknown[] | null)?.map(String) ?? null } : {}), ...(asks !== undefined ? { toolPermissions: asks } : {}), // INV-1578, INV-1664
          });
          log(`updated agent ${updated.profile.name} (${agentId}) from the UI`); registry.configVersions.saved(agentId, updated.profile, (caller.userId !== undefined ? principals.resolve(caller.userId).name ?? caller.userId : "the operator"), { before }); // a save is a version (INV-1669)
          send(res, 200, { id: agentId, name: updated.profile.name });
          return;
        }
        if (await modelReadinessRoute(route, url, registry, orchestrator.provider, refused, body => send(res, 200, body))) return;
        if (route === "POST /api/prompt") { // one path with a phone's message (send-message.ts)
          const body = await readJson(req), agentId = String(body.agent ?? "");
          if (refused(agentId)) return;
          const messageId = typeof body.messageId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(body.messageId) ? body.messageId : randomUUID();
          const sent = await sendMessage(sendDeps, { agentId, text: String(body.text ?? ""), conversation: typeof body.conversation === "string" ? body.conversation : undefined,
            ...(caller.userId !== undefined ? { userId: caller.userId } : {}), messageId, surfaceAction: body.surfaceAction, workRelation: body.workRelation });
          if ("refused" in sent) send(res, sent.status, apiError(sent.refused, sent.vars)); else if ("failed" in sent) send(res, 500, { error: sent.failed }); else send(res, 202, { accepted: true });
          return;
        }

        if (route === "GET /api/events") {
          events.connect(req, res, mayReadEvent);
          return;
        }

        send(res, 404, apiError("route-unknown", { route }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log(`error on ${route}: ${message}`);
        if (!res.headersSent) { const { status, ...reply } = routeErrorReply(error, localeOf(req, url)); send(res, status ?? (error instanceof UnknownAgentError ? 400 : 500), { error: message, ...reply }); }
      }
    })();
  });

  /**
   * The WebSocket upgrade that actually carries the screen.
   *
   * Node does not proxy an upgrade for us: the handshake has to be replayed to the
   * upstream verbatim and then the two sockets joined byte-for-byte, because
   * everything after it is framed RFB rather than HTTP.
   */
  server.on("upgrade", (req, clientSocket: Socket, head: Buffer) => {
    const [pathname, rawQuery] = (req.url ?? "").split("?");
    // Off local the socket's address carries its ticket: read here, and in no address that goes further (desktop-streams.ts).
    const ticket = ticketsRequired() ? ticketIn(rawQuery ? `?${rawQuery}` : "") : undefined;
    const query = ticketsRequired() ? withoutTicket(rawQuery ? `?${rawQuery}` : "").slice(1) : rawQuery;
    let mode: "view" | "control" | undefined, person = "operator";
    // A socket a page on another site opened would carry this browser's cookie: only our own page may (browser-guard.ts, R5).
    if (originRefusal(req, exposure?.publicOrigin, true, exposure?.hsts === true) !== undefined) { clientSocket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
    if (clientDesktop(req, clientSocket, head, pathname ?? "", rawQuery)) return; // a client's view ticket, or any socket through the relay (INV-2214)
    // The RFB socket carries the screen, so it needs the same check. A browser sends the
    // cookie on an upgrade but cannot set a header, which is why the cookie exists. Asked again
    // whenever who may do what changes, because the socket outlives the moment it was let in (INV-2071).
    const admitted = (): number | NonNullable<ReturnType<typeof desktopRouteOf>> => {
      const decision = admit({ authorization: req.headers.authorization, cookie: req.headers.cookie, direct: isDirectLocal(req) });
      if (!decision.allow) return 401;
      // And the role, not only the token: this socket is bidirectional, so authorising it as though
      // it only carried pixels is what let someone who may only watch drive the desktop instead.
      const gateway = callerOf(req.headers, decision.allow, gatewayTrust(trustsGatewayIdentity(), gatewayIdentityKey()));
      // A person signed in here is who the roster says, whatever a header does or does not say (INV-2228).
      const session = readSession(parseCookies(req.headers.cookie).get(SESSION_COOKIE), sessionSecret)?.identity;
      principals.reload();
      // The ticket's mode is the most this stream is; the role, asked again each time, can only lower it.
      const route = desktopRouteOf(pathname ?? "", query ? `?${query}` : "", mode !== "view" && mayDriveDesktop(gateway, session === undefined ? undefined : principals.roleOf(session)));
      if (!route) return 404;
      const identity = gateway.userId ?? session;
      person = streamPerson(gateway.userId, session);
      const targetBox = registry.boxById(route.boxId ?? registry.box.id);
      return !targetBox || (identity !== undefined && !mayEnterBox(targetBox, principals.resolve(identity).id)) ? 403 : route;
    };
    let desktop = admitted();
    if (typeof desktop === "number") {
      if (desktop === 404) clientSocket.destroy(); else clientSocket.end(`HTTP/1.1 ${desktop === 401 ? "401 Unauthorized" : "403 Forbidden"}\r\n\r\n`);
      return;
    }
    const display = Number(/^\/(?:vnc|vnc-ro)\/(\d+)\//.exec(desktop.upstream)?.[1]), boxOf = desktop.boxId ?? registry.box.id;
    if (ticketsRequired()) {
      // One use: spent here whether or not the box then answers. The refusal says which it was, and nothing else.
      const spent = desktopTickets.redeem(ticket, person, `${boxOf}/${display}`);
      if ("refused" in spent) { clientSocket.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n${spent.refused}\n`); return; }
      mode = spent.mode;
      const again = admitted();
      if (typeof again === "number") { clientSocket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
      desktop = again;
    }
    const joined = desktop;
    const held: { stream?: HeldStream } = {};
    const opening: StreamOpen = { person, box: boxOf, display, mode: joined.upstream.startsWith("/vnc-ro/") ? "view" : "control", by: ticketsRequired() ? "ticket" : "session" };
    openDesktops.hold(clientSocket, () => { const again = admitted(); return typeof again !== "number" && again.upstream === joined.upstream; }, () => {
      held.stream?.end("revoked");
      // Said to the page before the socket is taken away, so it can tell the person their access ended rather than offer to reopen.
      try { clientSocket.write(closeFrame(REVOKED_CLOSE_CODE, "Your access to this desktop ended.")); } catch { /* already gone */ }
    });

    void (async () => {
      // noVNC reconnects its socket without reloading the HTML after a box restart.
      // That socket is explicit demand too; only its own desktop should be restored.
      const agent = registry.agentsIn(boxOf).find(entry => registry.displayIndexFor(entry.id) === display);
      if (agent && await orchestrator.ensureAgentDesktop(agent.id) === undefined) {
        clientSocket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");
        return;
      }
      if (clientSocket.destroyed) return;
      await openUpgrade(req, clientSocket, head, joined.upstream, joined.boxId, { held, open: { ...opening, ...(agent !== undefined ? { agent: agent.id } : {}) } });
    })().catch(() => clientSocket.destroy());
  });

  /** A desktop socket a client's ticket opens, or one the relay carries: read-only, held while its holder may watch (client-api/desktops.ts). False for the page's own. */
  function clientDesktop(req: IncomingMessage, clientSocket: Socket, head: Buffer, pathname: string, rawQuery: string | undefined): boolean {
    const admitted = v1.desktopUpgrade(pathname, rawQuery ? `?${rawQuery}` : "", clientSocket.remoteAddress ?? "");
    if (admitted === undefined) return false;
    if ("refused" in admitted) { clientSocket.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n${admitted.refused}\n`); return true; }
    const held: { stream?: HeldStream } = {};
    // Once revoked, revoked for this socket: access given back meanwhile does not reopen a socket already ended.
    let revoked = false;
    const mayStay = () => !revoked && !clientSocket.writableEnded && admitted.mayStay();
    openDesktops.hold(clientSocket, mayStay, () => {
      revoked = true;
      held.stream?.end("revoked");
      try { clientSocket.write(closeFrame(REVOKED_CLOSE_CODE, "Your access to this desktop ended.")); } catch { /* already gone */ }
    });
    const open: StreamOpen = { person: admitted.personId, box: admitted.boxId, display: admitted.display, agent: admitted.agentId, mode: "view", by: "ticket", via: admitted.via };
    void (async () => {
      if (await orchestrator.ensureAgentDesktop(admitted.agentId) === undefined) { clientSocket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n"); return; }
      // Asked again after each wait: a holder whose access ended meanwhile gets no connection to the box (and openUpgrade asks once more).
      if (!clientSocket.destroyed && mayStay()) await openUpgrade(req, clientSocket, head, admitted.upstream, admitted.boxId === registry.box.id ? undefined : admitted.boxId, { held, open, mayStay });
      else clientSocket.destroy();
    })().catch(() => clientSocket.destroy());
    return true;
  }

  /** The RFB socket, joined to whichever host port boxd is published on right now. */
  async function openUpgrade(
    req: IncomingMessage,
    clientSocket: Socket,
    head: Buffer,
    upstreamPath: string,
    boxId?: string,
    /** Its holder, so whoever ends it says why; whether it may still open (desktop-streams.ts). */
    watching?: { held: { stream?: HeldStream }; open: StreamOpen; mayStay?: () => boolean }
  ): Promise<void> {
    const origin = await resolveBoxdOrigin(false, boxId);
    if (!origin || watching?.mayStay?.() === false) {
      clientSocket.destroy();
      return;
    }

    const connectUpstream = origin.protocol === "https:" ? (cb: () => void) => connectToBox(`https://${origin.host}:${origin.port}`, {}, cb) : (cb: () => void) => netConnect(origin.port, origin.host, cb);
    const upstream = connectUpstream(() => {
      const headers = Object.entries(req.headers)
        // The browser's own Authorization, if any, is dropped in favour of the box
        // token below: what authorises this hop is being the host, not being the
        // person — the person was already checked above.
        .filter(([key]) => key.toLowerCase() !== "authorization")
        .map(([key, value]) =>
          `${key}: ${Array.isArray(value) ? value.join(", ") : value}\r\n`
        )
        .join("");
      // The box token on the upgrade, because the premise that only the host can reach
      // the daemon does not hold. Measured 2026-08-28 on Docker 29/OrbStack: a container
      // on the default bridge reached this box's daemon at its private-network address,
      // because that engine's DOCKER-FORWARD chain accepts forwarding out of every
      // bridge — user-defined networks are not isolated from each other there, however
      // widely that is believed. The daemon's upgrade handler is deliberately
      // unauthenticated (src/boxd/main.ts) on the strength of that premise, so the
      // premise is now carried rather than assumed.
      const carried =
        origin.token !== undefined ? `authorization: Bearer ${origin.token}\r\n` : "";
      upstream.write(`GET ${upstreamPath} HTTP/1.1\r\n${carried}${headers}\r\n`);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
      if (watching === undefined) return;
      // The stream is open when the box says so; from then on what moves on it is counted, and how it ends is recorded.
      const ended = (reason: StreamEnd) => () => watching.held.stream?.end(reason);
      // The answer's first line may arrive in pieces: wait for enough of it to read.
      let answer = Buffer.alloc(0);
      const answered = (chunk: Buffer): void => {
        answer = Buffer.concat([answer, chunk]);
        if (answer.length < 12) return;
        upstream.off("data", answered);
        if (!answer.toString("latin1", 0, 12).startsWith("HTTP/1.1 101") || clientSocket.destroyed) return;
        const stream = desktopStreams.opened(watching.open, clientSocket);
        watching.held.stream = stream;
        upstream.on("data", (more: Buffer) => stream.moved("down", more));
        clientSocket.on("data", (more: Buffer) => stream.moved("up", more));
      };
      upstream.on("data", answered);
      upstream.once("close", ended("box-gone"));
      // A browser that goes away half-closes first; the socket itself closes only once the box has let go.
      clientSocket.once("end", ended("left")).once("close", ended("left"));
    });

    const drop = () => {
      upstream.destroy();
      clientSocket.destroy();
    };
    // The same deadline as the page: a socket to a box that never answers would otherwise sit
    // in "Connecting…" for as long as the kernel's connect timeout, with the old picture behind it.
    upstream.setTimeout(DESKTOP_UPSTREAM_TIMEOUT_MS, drop);
    upstream.once("data", () => upstream.setTimeout(0));
    upstream.on("error", drop);
    // On close too: a socket closed for its holder (INV-2071) is destroyed, and a destroyed source ends no pipe.
    clientSocket.on("error", drop).on("close", drop);
  }

  const host = options.host ?? "127.0.0.1";

  // The old justification for having no authentication was that this binds loopback:
  // anything able to reach it can already drive the agents. That stopped being true when
  // the orchestrator moved into the box, where it binds 0.0.0.0 and only Docker's publish
  // address keeps it local. So a non-loopback bind without a configured token gets one
  // persisted in the installation state, rather than being served openly.
  /**
   * Where this is reachable, and whether its configuration is as strong as that requires
   * (docs/106 §5, docs/10 S-2; INV-578, INV-2204). A bind other machines can reach is private
   * unless the operator says otherwise, and private without HTTPS does not start: it refuses and
   * names what is missing, here, before a token is made or a port is opened.
   */
  exposure = resolveExposure({
    host, port: options.port, declared: process.env.AGENTBOX_EXPOSURE, publicUrl: process.env.AGENTBOX_PUBLIC_URL,
    behindGateway: trustsGatewayIdentity(), insecure: process.env.AGENTBOX_INSECURE === "1", noToken: process.env.AGENTBOX_NO_TOKEN === "1",
    trustedProxies: (process.env.AGENTBOX_TRUSTED_PROXIES ?? "").trim() !== "", gatewaySigned: gatewayIdentityKey() !== undefined,
  });
  for (const note of exposure.notes) log(note);
  const configured = options.token ?? process.env.AGENTBOX_UI_TOKEN;
  let token = configured, previousUi: PreviousToken | undefined;
  if (process.env.AGENTBOX_NO_TOKEN === "1") {
    token = undefined;
  } else if (!token && (!isLoopback(host) || exposure.level !== "local")) {
    // No token on a bind that is not loopback, or off local, gets one persisted in the
    // installation state rather than being served openly.
    token = uiToken();
    log(exposure.level === "local"
      ? `Operator UI token: read ${join(agentboxHome(), "ui-token")} on the server, then open the installation URL with ?token=<value>.`
      : `Operator token: kept in ${join(agentboxHome(), "ui-token")} on the server, for the CLI there. It does not sign anyone in at this level: the first Admin opens /bootstrap, everyone else /login.`);
  }
  if (token) holdHostToken(token); // whatever this web answers to is kept out of what agents see (INV-1543)
  previousUi = previousTokenFrom(process.env.AGENTBOX_UI_TOKEN_PREVIOUS, process.env.AGENTBOX_UI_TOKEN_PREVIOUS_UNTIL); // a tenant box's rotated-out UI token, for the overlap (R7)
  if (previousUi !== undefined) holdHostToken(previousUi.token);
  if (!token) {
    log("no UI token: anything that can reach this port can drive the agents");
  }
  // Derived, so rotating the token ends every web session with it — and so there is no
  // second secret to store. Assigned before anything can serve a request.
  sessionSecret = sessionKey(token);
  // Under TLS the cookie says so, and a browser stops sending it over plain HTTP.
  secureCookies = exposure.secureCookies;
  proxies = trustedProxies(process.env.AGENTBOX_TRUSTED_PROXIES);
  if (exposure.level !== "local") desktopStreams = new DesktopStreams({ record: desktopSessionLedger(join(agentboxHome(), DESKTOP_SESSIONS_LEDGER), log), idleMs: DESKTOP_IDLE_MS });
  signIns = signInGuard({ enabled: exposure.level !== "local", record: signInLedger(join(agentboxHome(), SIGN_INS_LEDGER), log), log });
  await new Promise<void>(resolve => server.listen(options.port, host, resolve));
  // Where a job in the box reaches this server (docs/33 §1), and the lease renewal that ends a
  // route when its job is gone.
  orchestrator.mcpFace.baseUrl = faceBaseUrl(options.port);
  orchestrator.modelRelay.baseUrl = faceBaseUrl(options.port);
  const renewRoutes = setInterval(() => {
    void orchestrator.mcpFace.renew();
    orchestrator.modelRelay.sweep();
    void orchestrator.sweepDelegates().catch(() => {});
  }, RENEW_EVERY_MS);
  renewRoutes.unref();

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : options.port;
  // Scheduled skills start firing only once something is serving. A CLI invocation that asks one
  // question should not begin running someone's automations as a side effect, so this lives here
  // rather than in the orchestrator's constructor.
  if (process.env.AGENTBOX_SCHEDULER !== "0") {
    orchestrator.scheduler.start();
    log("scheduled skills are armed; set AGENTBOX_SCHEDULER=0 to leave them idle");
  }

  options.onReady?.(`http://${host}:${port}`);

  // An operator's Ctrl-C or `kill` is not evidence that an open turn crashes the
  // process, and without this marker it was billed as exactly that: two quick
  // restarts in one minute spent a healthy turn's whole resume budget and it was
  // given up on. Synchronous appends, so it is safe this close to exit; `once`, so
  // an embedded second server does not stamp the same turns twice.
  const markCleanExit = () => {
    const marked = orchestrator.noteCleanShutdown();
    if (marked > 0) log(`shutting down with ${marked} turn(s) open; marked for a free resume`);
  };
  process.once("SIGINT", markCleanExit);
  process.once("SIGTERM", markCleanExit);

  return () => {
    personalBoxesStopping = true;
    stopExecutionFeed?.();
    events.close(); v1.close(); void phoneRelay?.close(); // the client API's streams and its agent watch, and the relay
    // The backup timer, or an embedding that restarts the server in one process leaves the old one
    // firing alongside the new — two backups a tick, sharing a timestamp and a partial directory.
    backups?.stop();
    clearInterval(boxWatch); diskWatch.stop();
    clearInterval(teachWatch);
    // Same reason as the backups: an old tick beside a new one delivers a reminder twice (INV-861).
    clearInterval(reminderTimer); clearInterval(directoryRefresh);
    channels.stop();
    orchestrator.scheduler.stop();
    server.close();
    process.removeListener("SIGINT", markCleanExit);
    process.removeListener("SIGTERM", markCleanExit);
  };
}

/**
 * Where in the box a desktop request goes — and, for someone who may only watch, the view-only
 * copy of the same desktop.
 *
 * The browser's URL is identical either way, so nothing about the page depends on the role and a
 * viewer cannot reach the driving stream by editing an address: the choice is made here, from the
 * identity the gateway asserted, and boxd itself does not authenticate this path.
 *
 * Read-only used to mean only that the HTTP routes refused to mutate. The screen was proxied to
 * anyone with a session, and x11vnc was not started view-only, so a viewer could type into the
 * desktop over RFB — every mutation check passed while the person did whatever they liked.
 */
/**
 * Rides the box-class sentence into noVNC's own page, above the screen a person is
 * about to type into. Injected server-side because the page is the vendor's, not
 * ours — and pointer-events pass through, so it labels without getting in the way.
 * An empty notice injects nothing; a page with no </body> is returned untouched.
 */
// The desktop page carried a box-class banner until 2026-09-02; it is gone (see proxyDesktop),
// and the sentence lives in the main UI's #boxnotice only.

export function desktopUpstreamPath(
  pathname: string,
  search: string,
  canDrive: boolean
): string | undefined {
  return desktopRouteOf(pathname, search, canDrive)?.upstream;
}

/**
 * `/desktop/<index>/…` is the installation's own box; `/desktop/b/<boxId>/<index>/…` is an
 * attached one (docs/30). Both map to boxd's `/vnc/<index>/…` on the box named.
 */
export function desktopRouteOf(
  pathname: string,
  search: string,
  canDrive: boolean
): { boxId: string | undefined; upstream: string } | undefined {
  const match = /^\/desktop\/(?:b\/([A-Za-z0-9_-]+)\/)?(\d+)(\/.*)?$/.exec(pathname);
  if (!match) return undefined;
  const rest = match[3] ?? "/";
  return { boxId: match[1], upstream: `/${canDrive ? "vnc" : "vnc-ro"}/${match[2]}${rest}${search}` };
}
