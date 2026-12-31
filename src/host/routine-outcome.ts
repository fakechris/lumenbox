/**
 * Structured outcome declaration for unattended routine runs (INV-2958).
 *
 * A routine run used to fall back to `done` whenever its turn ended without crashing, so a run
 * that hit missing credentials or could not act still read as `done` and cleared open exceptions.
 * This module owns the single structured declaration tool (`ReportRoutineOutcome`), records the
 * declaration on the live Run when it is made (INV-2973), and resolves undeclared clean turns to
 * `unreported` rather than `done` — never by parsing model prose or guessing from tool errors.
 */

import type { AuthorityCarrier } from "./routine-authority.ts";
import { helpText, isHelpKind, type HelpKind } from "./routine-help.ts";
import { chooseMainReport } from "./routine-report-file.ts";
import { redactText } from "./secret-redaction.ts";
import type Anthropic from "@anthropic-ai/sdk";
import { isRoutineConversation } from "./routine-session.ts";
import type { RunResult } from "./run-result.ts";

export const ROUTINE_OUTCOME_TOOL = "ReportRoutineOutcome";

export type DeclaredRoutineOutcome = "done" | "noop" | "blocked" | "failed";

export const DECLARED_ROUTINE_OUTCOMES: ReadonlySet<DeclaredRoutineOutcome> = new Set([
  "done",
  "noop",
  "blocked",
  "failed",
]);

/** A request for help says what it needs in at most this many characters. */
export const ASKED_MAX = 400;

export interface RoutineOutcomeDeclaration {
  reviewedReceipts?: string[];
  outcome: DeclaredRoutineOutcome;
  needsHuman?: HelpKind;
  /** What the run needs from the person, in its own words (INV-3249). Shown inside the installation only; never sent out. */
  asked?: string;
  alertIds?: string[];
  reason?: string;
}

export function routineOutcomeToolDefinition(): Anthropic.Tool {
  return {
    name: ROUTINE_OUTCOME_TOOL,
    description:
      "Declare the structured final outcome of this routine run before ending the turn: " +
      "`done` (completed the routine's work), `noop` (checked and found nothing to act on), " +
      "`blocked` (cannot finish without external input, permission, or dependency), or " +
      "`failed` (could not complete the work). Provide a concise reason unless requesting help. Recover routine problems yourself. " +
      "Check receipts and recover first. Use blocked with needsHuman only for a decision, missing input or confirmed missing credentials. A service error alone proves none of these. " +
      "The host contacts the owner even without messaging tools. Never put secrets in tool arguments.",
    input_schema: {
      type: "object",
      properties: {
        outcome: {
          type: "string",
          enum: ["done", "noop", "blocked", "failed", "inspect"],
          description: "Final structured outcome, or inspect for a read-only view of the current permission snapshot.",
        },
        alertIds: { type: "array", items: { type: "string" }, description: "Alert IDs covered by this outcome only. For partial work name only those handled, or only those needing help." },
        mainReport: { type: "string", description: "To main: latest full .md read_file or write_file path for body and copy. Scheduled always includes blocked/failed." },
        needsHuman: { type: "string", enum: Object.keys(helpText), description: "Only for blocked. Omit reason. Never ask for credentials in chat." },
        question: { type: "string", description: "Required for risk and input. Lead with one action only the person can take, then evidence, recommendation and consequence. Local only. No secrets." },
        separateInput: { type: "boolean", description: "True only if input is needed in addition to an existing Outbox approval." },
        reason: {
          type: "string",
          description: "Short explanation of the outcome (required for failures and blocks without needsHuman).",
        },
      },
      required: ["outcome"],
    },
  };
}

export function parseRoutineOutcomeInput(
  input: Record<string, unknown>,
  parkedDraft?: string
): { ok: true; declaration: RoutineOutcomeDeclaration } | { ok: false; error: string } {
  const rawOutcome = typeof input.outcome === "string" ? input.outcome.trim() : "";
  if (!DECLARED_ROUTINE_OUTCOMES.has(rawOutcome as DeclaredRoutineOutcome)) {
    return {
      ok: false,
      error: `${ROUTINE_OUTCOME_TOOL} requires \`outcome\` to be one of: done, noop, blocked, failed.`,
    };
  }
  const outcome = rawOutcome as DeclaredRoutineOutcome;
  const ids = input.alertIds;
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !id || /\s/.test(id)))) {
    return { ok: false, error: "Provide a nonempty list of alert IDs." };
  }
  const scope = ids ? { alertIds: [...new Set<string>(ids)] } : {};
  if (input.needsHuman !== undefined) {
    if (outcome !== "blocked" || !isHelpKind(input.needsHuman)) return { ok: false, error: "Use blocked with needsHuman credential, risk or input." };
    // What it needs, for the person who will answer: read inside the installation, so it is cut to size and passed through the vault's redaction.
    const asked = input.needsHuman !== "credential" && typeof input.question === "string" ? redactText(input.question.replace(/\s+/g, " ").trim()).slice(0, ASKED_MAX) : "";
    if (input.needsHuman === "input" && !asked && (!parkedDraft || input.separateInput === true)) {
      return { ok: false, error: "Provide a question naming the missing input and what it will unblock. If you can look it up, do that first." };
    }
    if (input.needsHuman === "risk" && !asked) {
      return { ok: false, error: "Provide a question with the risk, evidence and decision needed. If you can recover independently, continue without asking the owner." };
    }
    return { ok: true, declaration: { outcome, ...scope, needsHuman: input.needsHuman, ...(asked ? { asked } : {}), reason: helpText[input.needsHuman].en } };
  }
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if ((outcome === "blocked" || outcome === "failed") && reason === "") {
    return {
      ok: false,
      error: `${ROUTINE_OUTCOME_TOOL} requires a non-empty \`reason\` when \`outcome\` is \`${outcome}\`.`,
    };
  }
  return {
    ok: true,
    declaration: { outcome, ...scope, ...(reason !== "" ? { reason } : {}) },
  };
}

/**
 * What a live routine Run holds of its own ending, set by the tools as they are called (INV-2973): the outcome it
 * declared, and a send the host held in the Outbox. Read when the run settles; never read back from the transcript,
 * whose indices a compaction or a rollover in the middle of the run moves.
 */
export interface RoutineRunMarks extends AuthorityCarrier {
  id?: string;
  source?: import("./routine-process.ts").RoutineOrigin;
  alertIds?: string[];
  readonly key?: string;
  readonly trigger?: import("./routine-runs-live.ts").RunTrigger;
  resumedFrom?: string;
  reconcile?: boolean;
  routineSlug?: string;
  reportExpected?: boolean;
  hostOutbound?: boolean;
  toolScope?: readonly string[];
  clarifying?: boolean;
  incident?: import("./routine-incidents.ts").IncidentActions;
  state: "taken" | "ended";
  requestHelp?: (kind: HelpKind, ids?: string[], asked?: string) => void;
  declared?: RoutineOutcomeDeclaration;
  /** Reservations and uncertain sends have run + purpose + destination identity. */
  deliveryHolds?: Map<string, "pending" | "unconfirmed" | "queued">;
  /** A definitive no-send may be retried against the exact original request. */
  failedDeliveries?: Map<string, string>;
  /** A send the host held back: parked in the Outbox (`draftId`), or a shell send the outbound gate refused (INV-2973). */
  parked?: { draftId?: string; reason: string };
}

/** The Run going now in a routine's conversation, if any (schedule.ts `liveRunIn`). */
export type RoutineRunOf = (conversation: string) => RoutineRunMarks | undefined;

/** Notes on the live Run that a send was held in the Outbox: the run is blocked, whatever it declares (INV-2960). */
export function markRoutineParked(runOf: RoutineRunOf | undefined, conversation: string, parked: { draftId?: string; reason: string }): void {
  const run = runOf?.(conversation);
  if (run?.state === "taken") run.parked = parked;
}

export function dispatchRoutineOutcome(
  input: Record<string, unknown>,
  conversation: string,
  runOf?: RoutineRunOf,
  caller?: Pick<import("./tools.ts").ToolContext, "agent" | "jobWatch">
): { text: string; isError?: true } {
  if (!isRoutineConversation(conversation)) {
    return {
      text: `${ROUTINE_OUTCOME_TOOL} is only available inside a routine run.`,
      isError: true,
    };
  }
  if (input.outcome === "inspect") {
    const active = runOf?.(conversation);
    return active?.state === "taken" && active.authority ? { text: active.authority.text }
      : { text: "No active permission snapshot.", isError: true };
  }
  const run = runOf?.(conversation);
  const parsed = parseRoutineOutcomeInput(input, run?.parked?.draftId);
  if (!parsed.ok) return { text: parsed.error, isError: true };
  const { outcome, reason } = parsed.declaration;
  if (run?.state !== "taken") {
    // A turn after its run ended (a fork's result that came back late): counted for no run, and the model is told so.
    return { text: `No run of this routine is going now: the outcome ${outcome} counts for no run. Say it plainly in your reply.` };
  }
  const reviewed = input.reviewedReceipts;
  if (reviewed !== undefined) {
    if (!Array.isArray(reviewed) || !reviewed.length || reviewed.length > 4 || !reason ||
      (outcome !== "done" && outcome !== "noop") || reviewed.some(id => !run.authority?.reviewIds?.includes(id))) {
      return { text: "Review only the listed receipt IDs, with a reason and done or noop.", isError: true };
    }
    parsed.declaration.reviewedReceipts = [...new Set<string>(reviewed)];
  }
  if (run.alertIds?.length && parsed.declaration.alertIds?.some(id => !run.alertIds!.includes(id))) {
    return { text: "Report only alert IDs assigned to this run.", isError: true };
  }
  if (run.declared?.needsHuman !== undefined) return { text: "This run has already requested help. Stop here." };
  // The draft already owns the approval, expiry and delivery. A generic request for input
  // must not outlive it. Separate credential and risk requests still go to the owner.
  if (run.parked?.draftId && parsed.declaration.needsHuman === "input" && input.separateInput !== true) {
    run.declared = { outcome: "blocked", reason: run.parked.reason, alertIds: parsed.declaration.alertIds };
    chooseMainReport(run, undefined);
    return { text: "The Outbox already holds this send for approval. No duplicate input request was opened." };
  }
  if (parsed.declaration.needsHuman) {
    if (!run.requestHelp) return { text: "The host cannot record help for this run.", isError: true };
    run.requestHelp(parsed.declaration.needsHuman, parsed.declaration.alertIds, parsed.declaration.asked);
  }
  run.declared = parsed.declaration;
  const note = chooseMainReport(run, input.mainReport);
  const jobs = run.execution && caller?.jobWatch?.routineJobs(run.execution.root, caller.agent.id, conversation);
  const waiting = jobs?.length
    ? `\nThis run still waits for job exit or notification: ${jobs.join(", ")}. Check Jobs. Reporting an outcome does not detach jobs.`
    : "";
  return {
    text: (reason !== undefined
      ? `Routine outcome recorded: ${outcome} (${reason}).`
      : `Routine outcome recorded: ${outcome}.`) + note + waiting,
  };
}

export const UNREPORTED_REASON = `routine ended without calling ${ROUTINE_OUTCOME_TOOL}`;

/**
 * Combines the turn-ledger outcome with the routine's structured declaration (or deliberate silence).
 * Never parses natural language prose; an undeclared clean turn becomes `unreported`, not `done`.
 */
export function resolveRoutineOutcome<T extends { result: RunResult; reason?: string; code?: string }>(
  base: T,
  declared: RoutineOutcomeDeclaration | undefined,
  silent: { reason: string } | undefined
): T {
  // Crashed / aborted turns always stay failed.
  if (base.result === "failed") return base;
  // A local-computer refusal keeps its dedicated code and partial outcome.
  if (base.code !== undefined) return base;
  if (declared?.needsHuman !== undefined) return { ...base, result: "blocked", code: "help_" + declared.needsHuman, reason: helpText[declared.needsHuman].en };
  // If the turn hit a budget/loop limit, honor an explicit blocked/failed declaration, else keep partial.
  if (base.result === "partial") {
    if (declared !== undefined && (declared.outcome === "blocked" || declared.outcome === "failed")) {
      return { ...base, result: declared.outcome, ...(declared.reason !== undefined ? { reason: declared.reason } : {}) };
    }
    return base;
  }
  if (declared !== undefined) {
    return {
      ...base,
      result: declared.outcome,
      ...(declared.reason !== undefined ? { reason: declared.reason } : {}),
    };
  }
  if (silent !== undefined) {
    return { ...base, result: "noop", reason: silent.reason };
  }
  return { ...base, result: "unreported", reason: UNREPORTED_REASON };
}

/** A clean empty round is intentional only if the run itself would settle as noop.
 * Reuse the scheduler's decision so an outstanding delivery or approval still wins. */
export function quietRoutineEnd(run: RoutineRunMarks | undefined): boolean {
  return run?.state === "taken" && !run.clarifying &&
    routineRunEnd<{ result: RunResult }>({ result: "done" }, run, undefined).result === "noop";
}

/** A routine run's end from what its Run holds: its declaration, and a held send, which makes it blocked (INV-2960, INV-2973). */
export function routineRunEnd<T extends { result: RunResult; reason?: string; code?: string }>(base: T, marks: RoutineRunMarks | undefined, silent: { reason: string } | undefined): T {
  const end = resolveRoutineOutcome(base, marks?.declared, silent);
  if (marks?.parked?.draftId && end.result !== "failed" && !end.code && !marks.declared?.needsHuman)
    return { ...end, result: "blocked", code: "outbox_pending", reason: marks.parked.reason };
  const failed = marks?.deliveryHolds?.size ? "Delivery is unconfirmed. Verify the recipient's receipt before retrying."
    : marks?.failedDeliveries?.values().next().value;
  if (failed !== undefined && !marks?.parked && (end.result === "done" || end.result === "noop" || end.result === "unreported") && !end.code)
    return { ...end, result: "blocked", code: "delivery_unconfirmed", reason: failed };
  return marks?.parked !== undefined && end.result !== "failed" && end.result !== "blocked" ? { ...end, result: "blocked", reason: marks.parked.reason } : end;
}

/**
 * Ensures `ReportRoutineOutcome` is directly offered (never deferred) on routine conversations and
 * withheld everywhere else, so non-routine turns pay zero prompt/tool bytes.
 */
export function applyRoutineOutcomeRoster(
  roster: { resident: Anthropic.Tool[]; deferred: Anthropic.Tool[] },
  routineOutcomeOffered: boolean,
  hasUpdates = false
): { resident: Anthropic.Tool[]; deferred: Anthropic.Tool[] } {
  if (!routineOutcomeOffered) {
    return {
      resident: roster.resident.filter(t => t.name !== ROUTINE_OUTCOME_TOOL),
      deferred: roster.deferred.filter(t => t.name !== ROUTINE_OUTCOME_TOOL),
    };
  }
  const hasResident = roster.resident.some(t => t.name === ROUTINE_OUTCOME_TOOL);
  const deferred = roster.deferred.filter(t => t.name !== ROUTINE_OUTCOME_TOOL);
  const resident = hasResident ? roster.resident : [...roster.resident, routineOutcomeToolDefinition()];
  if (!hasUpdates) return { resident, deferred };
  return { resident: resident.map(tool => tool.name !== ROUTINE_OUTCOME_TOOL ? tool : {
    ...tool, input_schema: { ...tool.input_schema, properties: { ...(tool.input_schema.properties as object),
      reviewedReceipts: { type: "array", items: { type: "string" }, description: "Listed receipt IDs checked this run. Explain in reason." },
    } },
  }), deferred };
}

/** Only the admitted routine reference identifies a run. A conversation can host other turns. */
export function resolveTurnWorkId(
  deps: { resumeOf?: { workId?: string } | undefined },
  inbound: readonly { routineRunId?: string | undefined }[],
  work: { id: string } | undefined,
  goal: { workId: string } | undefined,
  taskBinding: { role: string; progressAdmission?: { rootWorkId: string } | undefined } | undefined,
  fallback: () => string
): string {
  const root = inbound[0]?.routineRunId;
  if (inbound.some(m => m.routineRunId !== root) ||
      (root && [deps.resumeOf?.workId, goal?.workId, work?.id].some(id => id && id !== root)))
    throw new Error("Conflicting routine execution references.");
  return (
    deps.resumeOf?.workId ??
    goal?.workId ??
    work?.id ??
    root ??
    (taskBinding?.role === "executor" ? taskBinding.progressAdmission?.rootWorkId : undefined) ??
    fallback()
  );
}
