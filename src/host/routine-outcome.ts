/**
 * Structured outcome declaration for unattended routine runs (INV-2958).
 *
 * A routine run used to fall back to `done` whenever its turn ended without crashing, so a run
 * that hit missing credentials or could not act still read as `done` and cleared open exceptions.
 * This module owns the single structured declaration tool (`ReportRoutineOutcome`), reads the
 * final valid declaration from a run's transcript slice, and resolves undeclared clean turns to
 * `unreported` rather than `done` — never by parsing model prose or guessing from tool errors.
 */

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

export interface RoutineOutcomeDeclaration {
  outcome: DeclaredRoutineOutcome;
  reason?: string;
}

export function routineOutcomeToolDefinition(): Anthropic.Tool {
  return {
    name: ROUTINE_OUTCOME_TOOL,
    description:
      "Declare the structured final outcome of this routine run before ending the turn: " +
      "`done` (completed the routine's work), `noop` (checked and found nothing to act on), " +
      "`blocked` (cannot finish without external input, permission, or dependency), or " +
      "`failed` (could not complete the work). Provide a concise `reason` (required for `blocked` and `failed`).",
    input_schema: {
      type: "object",
      properties: {
        outcome: {
          type: "string",
          enum: ["done", "noop", "blocked", "failed"],
          description: "Final structured outcome of this routine run.",
        },
        reason: {
          type: "string",
          description: "Short explanation of the outcome (required when outcome is `blocked` or `failed`).",
        },
      },
      required: ["outcome"],
    },
  };
}

export function parseRoutineOutcomeInput(
  input: Record<string, unknown>
): { ok: true; declaration: RoutineOutcomeDeclaration } | { ok: false; error: string } {
  const rawOutcome = typeof input.outcome === "string" ? input.outcome.trim() : "";
  if (!DECLARED_ROUTINE_OUTCOMES.has(rawOutcome as DeclaredRoutineOutcome)) {
    return {
      ok: false,
      error: `${ROUTINE_OUTCOME_TOOL} requires \`outcome\` to be one of: done, noop, blocked, failed.`,
    };
  }
  const outcome = rawOutcome as DeclaredRoutineOutcome;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if ((outcome === "blocked" || outcome === "failed") && reason === "") {
    return {
      ok: false,
      error: `${ROUTINE_OUTCOME_TOOL} requires a non-empty \`reason\` when \`outcome\` is \`${outcome}\`.`,
    };
  }
  return {
    ok: true,
    declaration: { outcome, ...(reason !== "" ? { reason } : {}) },
  };
}

export function dispatchRoutineOutcome(
  input: Record<string, unknown>,
  conversation: string
): { text: string; isError?: true } {
  if (!isRoutineConversation(conversation)) {
    return {
      text: `${ROUTINE_OUTCOME_TOOL} is only available inside a routine run.`,
      isError: true,
    };
  }
  const parsed = parseRoutineOutcomeInput(input);
  if (!parsed.ok) return { text: parsed.error, isError: true };
  const { outcome, reason } = parsed.declaration;
  return {
    text: reason !== undefined
      ? `Routine outcome recorded: ${outcome} (${reason}).`
      : `Routine outcome recorded: ${outcome}.`,
  };
}

interface BlockLike {
  type?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  is_error?: boolean;
}

/**
 * The last valid, non-error `ReportRoutineOutcome` declaration made in `entries.slice(from)`.
 */
export function routineOutcomeAfter(
  entries: readonly unknown[],
  from: number
): RoutineOutcomeDeclaration | undefined {
  const slice = (entries as readonly { kind?: string; blocks?: readonly BlockLike[] }[]).slice(from);
  const errored = new Set<string>();
  for (const entry of slice) {
    if (entry.kind !== "results" || !Array.isArray(entry.blocks)) continue;
    for (const block of entry.blocks) {
      if (block.type === "tool_result" && block.is_error === true && typeof block.tool_use_id === "string") {
        errored.add(block.tool_use_id);
      }
    }
  }
  let found: RoutineOutcomeDeclaration | undefined;
  for (const entry of slice) {
    if (entry.kind !== "blocks" || !Array.isArray(entry.blocks)) continue;
    for (const block of entry.blocks) {
      if (block.type !== "tool_use" || block.name !== ROUTINE_OUTCOME_TOOL) continue;
      if (typeof block.id === "string" && errored.has(block.id)) continue;
      if (block.input === null || typeof block.input !== "object") continue;
      const parsed = parseRoutineOutcomeInput(block.input as Record<string, unknown>);
      if (parsed.ok) found = parsed.declaration;
    }
  }
  return found;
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

/**
 * Ensures `ReportRoutineOutcome` is directly offered (never deferred) on routine conversations and
 * withheld everywhere else, so non-routine turns pay zero prompt/tool bytes.
 */
export function applyRoutineOutcomeRoster(
  roster: { resident: Anthropic.Tool[]; deferred: Anthropic.Tool[] },
  routineOutcomeOffered: boolean
): { resident: Anthropic.Tool[]; deferred: Anthropic.Tool[] } {
  if (!routineOutcomeOffered) {
    return {
      resident: roster.resident.filter(t => t.name !== ROUTINE_OUTCOME_TOOL),
      deferred: roster.deferred.filter(t => t.name !== ROUTINE_OUTCOME_TOOL),
    };
  }
  const hasResident = roster.resident.some(t => t.name === ROUTINE_OUTCOME_TOOL);
  const deferred = roster.deferred.filter(t => t.name !== ROUTINE_OUTCOME_TOOL);
  if (hasResident) return { resident: roster.resident, deferred };
  return { resident: [...roster.resident, routineOutcomeToolDefinition()], deferred };
}

/** Resolves the turn's workId, inheriting the active routine Run.id when in a routine conversation (INV-2958). */
export function resolveTurnWorkId(
  deps: { resumeOf?: { workId?: string } | undefined; routineRunIdOf?: ((conversation: string) => string | undefined) | undefined },
  inbound: readonly { routineRunId?: string | undefined }[],
  conversation: string,
  work: { id: string } | undefined,
  goal: { workId: string } | undefined,
  taskBinding: { role: string; progressAdmission?: { rootWorkId: string } | undefined } | undefined,
  fallback: () => string
): string {
  return (
    deps.resumeOf?.workId ??
    goal?.workId ??
    work?.id ??
    inbound.find(m => m.routineRunId !== undefined)?.routineRunId ??
    deps.routineRunIdOf?.(conversation) ??
    (taskBinding?.role === "executor" ? taskBinding.progressAdmission?.rootWorkId : undefined) ??
    fallback()
  );
}
