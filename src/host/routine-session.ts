/**
 * A routine's own session and the record its runs open with (docs/117 §3.1, INV-2641).
 *
 * A routine used to run in a conversation that belonged to somebody else: the agent's main
 * conversation, or the chat it reported to. Every run paid for that conversation's whole history and
 * every run's rounds became what its next summary was made of, so an agent with a routine every ten
 * minutes could no longer say what its person had asked it on the first day.
 *
 * So each routine has one conversation of its own, named by its slug: created by its first run, the
 * same one after a restart, never a person's. Three things keep it small:
 *
 * - **What a run needs from the last one is a record the host hands it**, not something to find in
 *   the transcript: when it last ran and how that ended (the scheduler's own run list), and what the
 *   agent wrote down for next time — its checkpoints in this conversation, with their bounds.
 * - **The transcript is replaced, not summarised.** After a few runs, or once it holds a summary at
 *   all, the next run opens a new stretch: the checkpoints come along and nothing else does. No
 *   summariser is called, so a routine never carries a summary of a summary.
 * - **Nobody reads it by accident.** It is not in the list of an agent's conversations and counts
 *   towards no unread number; a person opens it from the routine's own run list.
 */

import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentBus } from "../agents/bus.ts";
import { type AgentRegistry, conversationIdFor } from "../agents/registry.ts";
import type { HistoryEntry } from "./compaction.ts";
import type { Checkpoint } from "./durable.ts";
import { isRoutineTrigger } from "./legacy-host-prompts.ts";
import type { RoutineRun } from "./routine-runs.ts";

import { ROUTINE_PREFIX as PREFIX, isRoutineConversation } from "../agents/routine-identity.ts";
export { isRoutineConversation };

/** The conversation a routine's runs happen in. The slug decides it, so a restart finds the same one. */
export function routineConversation(slug: string): string {
  return PREFIX + conversationIdFor(slug);
}

/** The routine whose own conversation this is, by its slug; undefined for any other conversation. */
export function routineOfConversation(conversation: string): string | undefined {
  return isRoutineConversation(conversation) && conversation.length > PREFIX.length ? conversation.slice(PREFIX.length) : undefined;
}

/** The runs a routine's conversation holds before its next run opens a new stretch. */
export const SESSION_RUNS = 6;
/** And the entries: one run that called a hundred tools is as long as six that called none. */
export const SESSION_ENTRIES = 240;

/** Why a routine's conversation is replaced before its next run, or undefined while it is still small. */
export function sessionSpent(entries: readonly unknown[]): "runs" | "entries" | "summarised" | undefined {
  const history = entries as readonly HistoryEntry[];
  // A summary here means one run outgrew the window by itself. The next run does not build on it.
  if (history.some(entry => "kind" in entry && entry.kind === "summary")) return "summarised";
  if (history.length >= SESSION_ENTRIES) return "entries";
  return history.filter(isRoutineTrigger).length >= SESSION_RUNS ? "runs" : undefined;
}

type Sessions = Pick<AgentRegistry, "readTranscript" | "contextStore" | "readDurableState" | "writeCheckpoints">;

function checkpointsAt(path: string): Checkpoint[] {
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as Checkpoint[]).filter(entry => typeof entry?.name === "string" && typeof entry?.value === "string" && typeof entry?.at === "string") : [];
  } catch {
    return []; // a torn file is no checkpoints, as it is for the prompt
  }
}

/**
 * Brings what the agent wrote down into a stretch that has nothing yet. Separate from opening the
 * stretch, and run before every run, so a host that stopped between the two still carries it.
 */
function carryNotes(registry: Sessions, agentId: string, conversation: string): void {
  const store = registry.contextStore(agentId, conversation), { epoch } = store.current();
  if (epoch === 0 || registry.readTranscript(agentId, conversation).length > 0 || existsSync(store.path("checkpoints"))) return;
  const notes = checkpointsAt(store.path("checkpoints", epoch - 1));
  if (notes.length > 0) registry.writeCheckpoints(agentId, notes, conversation);
}

/**
 * Called before a routine's run is prompted: a conversation past its bound gets a new stretch.
 * The old one stays on disk as an earlier version of the same conversation, as after any switch.
 * Not while a turn is still running there — a run the host picked back up finishes where it began.
 */
export function openRoutineSession(registry: Sessions, bus: Pick<AgentBus, "isActive">, agentId: string, conversation: string): { renewed?: ReturnType<typeof sessionSpent> } {
  const spent = bus.isActive(agentId, conversation) ? undefined : sessionSpent(registry.readTranscript(agentId, conversation));
  if (spent !== undefined) {
    const store = registry.contextStore(agentId, conversation);
    store.advance(`routine-${randomUUID()}`, store.current().epoch);
  }
  carryNotes(registry, agentId, conversation);
  return spent !== undefined ? { renewed: spent } : {};
}

/** Every routine conversation an agent has, for the readers that must not miss one: an export, a search for what to forget. */
export function routineConversations(registry: Pick<AgentRegistry, "contextStore">, agentId: string): string[] {
  const dir = dirname(registry.contextStore(agentId, `${PREFIX}x`).root);
  if (!existsSync(dir)) return [];
  const ids = new Set<string>();
  for (const name of readdirSync(dir)) {
    const id = /^(.+?)\.jsonl(\.epochs)?$/.exec(name)?.[1];
    if (id !== undefined && !id.endsWith(".heard")) ids.add(PREFIX + id);
  }
  return [...ids].sort();
}

/** How many of its last runs a routine is told about. */
export const RECORD_RUNS = 3;
/** How much of what a run reported is kept on the audit list only. */
export const REPORTED_CHARS = 200;

/** What a run reported, as its record keeps it: its reply in one line, or that it had nothing to say. */
export function reportedLine(said: string, silent?: { reason: string }): string | undefined {
  const text = (said.trim() !== "" ? said : silent !== undefined ? `nothing to say: ${silent.reason}` : "").replace(/\s+/g, " ").trim();
  return text === "" ? undefined : text.length > REPORTED_CHARS ? `${text.slice(0, REPORTED_CHARS - 1)}…` : text;
}

// Only host-defined codes, never a model explanation, endpoint error or prior refusal.
const causes = new Map([
  ["help_credential", "credential help requested"], ["help_input", "input help requested"], ["help_risk", "review requested"],
  ["outbox_pending", "outbound action held"], ["delivery_unconfirmed", "delivery unconfirmed"],
  ["delivery_queued", "delivery queued"], ["definition_unavailable", "definition or outbound permissions could not be verified"],
  ["awaiting_clarification", "clarification pending"], ["desktop_unavailable", "desktop unavailable"],
  ["turn_not_started", "turn did not start"], ["check_failing", "source check failing"], ["superseded_by_urgent", "preempted by urgent work"],
]);

/**
 * What every run of a routine opens with, after its trigger: its own last runs, and where to keep
 * what the next one needs. `runs` is the scheduler's list, newest first. Windows that did not run are
 * not repeated here — the note about skipped windows says those once (routine-stall.ts).
 */
export function runRecord(runs: readonly RoutineRun[]): string {
  const ended = runs.filter(run => run.outcome !== "running" && run.outcome !== "skipped").slice(0, RECORD_RUNS);
  const lines = ended.map(run => {
    const how = run.outcome === "interrupted" ? "interrupted by a restart" : run.outcome;
    const receipts = run.receipts?.filter(r => r.kind === "effect") ?? [];
    const verified = receipts.map(r => [r.detail ?? "legacy", r.status]).slice(-20);
    const cause = run.effect === "unknown" ? "an action lacked confirmation at close, check receipts before retrying" +
      (verified.length ? ". Verification receipts (attempt, status): " + JSON.stringify(verified) : "") : run.code && causes.get(run.code);
    return `- ${run.at.slice(0, 16).replace("T", " ")}Z: ${how}${cause ? " (" + run.code + ", " + cause + ")" : ""} [policy ${run.authority?.generation ?? "legacy"}]`;
  });
  return [
    "",
    "",
    "[run record] This routine runs in a conversation of its own, which the host replaces with an empty one every few runs: " +
      "do not rely on finding an earlier run in it. Keep what the next run needs — a cursor, what you already reported — " +
      "with Checkpoint, under a stable name; your checkpoints are in your prompt at every run.",
    ended.length === 0 ? "No earlier run is on record." : `Its last ${ended.length === 1 ? "run" : `${ended.length} runs`}, newest first:`,
    ...lines,
  ].join("\n");
}
