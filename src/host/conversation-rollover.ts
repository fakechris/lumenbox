/**
 * A conversation that never goes idle is given a new stretch by the host (docs/117 §3.2, INV-2642).
 *
 * Compaction folds a summary at most `MAX_SUMMARY_GENERATIONS` times; after that the summary is
 * carried as it is (summary-carry.ts), which stops the wear and starts a different growth. A
 * conversation that gets there has outgrown compaction. The context steward only ever suggests
 * `/new` to a private chat at rest, and `/new` refuses the main conversation, so a conversation that
 * always has something to do had nowhere to go.
 *
 * Here it does. When a turn is about to start in a conversation whose summary is at the bound, the
 * host — before the model is asked anything — writes one handoff **from the record**, not from the
 * summary, and puts it where that summary stood. The window the next request is built from is then
 * the handoff and everything said since the last compaction, word for word.
 *
 * What the handoff is made of, and where each part comes from:
 *
 *   - **The person's own words**, verbatim, chosen from the whole record (`choosePersonWords`).
 *   - **A note**, written by one bounded model call that reads what was said in words across the
 *     record — people, teammates, the host, the agent's own replies — and never an earlier summary
 *     or handoff. One call per new stretch; if it fails nothing changes and the summary goes on
 *     being carried until a later turn tries again.
 *   - **Exact references**, harvested mechanically from the record's recent entries.
 *   - **A pointer, not a copy, to what is kept outside the transcript**: the plan, the todos, the
 *     checkpoints and the task board are in the prompt on every turn, and the handoff says that what
 *     is open is read from them.
 *
 * What it deliberately is not: a new context version. A context switch (`/new`, a routine's
 * replaced conversation) starts another transcript, and the work a conversation is waiting on, an
 * approval parked in it, the offsets a channel reads a reply back from and its plan, todos and
 * checkpoints are all bound to the version they were made in. A person's conversation with a turn
 * always about to happen cannot afford to have those invalidated under it. So the new stretch is an
 * entry in the same append-only record, exactly as a summary is: nothing that names this
 * conversation moves, the earlier stretch stays where ReadHistory, search and export already read
 * it, and the page shows one conversation with a line where the handoff was written.
 */

import type { AgentRegistry } from "../agents/registry.ts";
import {
  activeWindow,
  choosePersonWords,
  extractAnchors,
  type HistoryEntry,
  type PersonWord,
  personAuthoredText,
  type SummaryEntry,
  summaryReference,
} from "./compaction.ts";
import { keepRealAnchors, NOTE_ENTRY_CHARS, NOTE_SYSTEM, NOTE_VIEW_CHARS } from "./context-steward.ts";
import type { DurableState } from "./durable.ts";
import { anchorOf } from "./history.ts";
import { isHostAuthored, isRoutineTrigger } from "./legacy-host-prompts.ts";
import { isRoutineConversation } from "./routine-session.ts";
import { atGenerationBound, carriedBy } from "./summary-carry.ts";

/** The note is at most this long in the handoff, whatever the writer returned. */
export const HANDOFF_NOTE_CHARS = 12_000;
/** The note writer's output cap, in tokens. */
const NOTE_MAX_TOKENS = 3_000;
const NOTE_TIMEOUT_MS = 120_000;
/** After a note that could not be written, the same conversation is not tried again for this long. */
export const ROLLOVER_RETRY_MS = 30 * 60_000;
/** How much of the record's end is searched for exact references. */
const REFERENCE_ENTRIES = 600;

/** The handoff as the transcript holds it: a summary entry, so the window and the request already understand it. */
export type RolloverEntry = SummaryEntry & { handoff: { rollover: true } };

/** What the page's own record gets when the turn's window lives in another transcript: a line to show, never a summary. */
export interface RolloverMarker {
  role: "user";
  host: true;
  rollover: true;
  text: string;
  at: string;
}

const isSummary = (entry: HistoryEntry): entry is SummaryEntry => "kind" in entry && entry.kind === "summary";

/** Whether a window's summary has been folded as often as one may be, or already rides on a carried one. */
export function stretchSpent(window: readonly HistoryEntry[]): boolean {
  const head = window[0];
  return head !== undefined && isSummary(head) && (atGenerationBound(head) || carriedBy(head).length > 0);
}

/**
 * What the note writer reads: what was said in words across the record, each line under the label
 * ReadHistory resolves. Tool rounds are left out — they are the bulk of a long record and the
 * replies say what came of them — and so is every earlier summary or handoff, which is the point.
 * Within the budget the person's messages come first (the one that opened the record always), then
 * everything else, newest kept first; what is shown is in the order it happened.
 */
export function recordView(record: readonly HistoryEntry[], epoch: number, budget: number = NOTE_VIEW_CHARS, entryChars: number = NOTE_ENTRY_CHARS): { text: string; shown: number; left: number } {
  const lines = new Map<number, string>();
  const persons: number[] = [], others: number[] = [];
  record.forEach((entry, index) => {
    if ("kind" in entry || entry.text.trim() === "" || isRoutineTrigger(entry)) return;
    const person = personAuthoredText(entry);
    const who = person !== undefined ? "the person" : entry.role === "assistant" ? "you" : isHostAuthored(entry) ? "host" : "them";
    const text = (person ?? entry.text).trim();
    lines.set(index, `[${anchorOf(index, epoch)}] ${entry.at.slice(0, 16).replace("T", " ")} ${who}: ${text.length > entryChars ? `${text.slice(0, entryChars)}…` : text}`);
    (person !== undefined ? persons : others).push(index);
  });
  const chosen = new Set<number>();
  let used = 0;
  const take = (index: number, limit: number): boolean => {
    const cost = lines.get(index)!.length + 1;
    if (used + cost > limit && chosen.size > 0) return false;
    chosen.add(index);
    used += cost;
    return true;
  };
  if (persons.length > 0) take(persons[0]!, budget);
  for (let at = persons.length - 1; at > 0 && take(persons[at]!, budget / 2); at--);
  for (const index of [...persons.slice(1), ...others].filter(index => !chosen.has(index)).sort((a, b) => b - a)) if (!take(index, budget)) break;
  const shown = [...chosen].sort((a, b) => a - b);
  const left = lines.size - shown.length;
  return {
    text: [...(left > 0 ? [`(${left} other entries of the record are not shown; ReadHistory reaches them.)`] : []), ...shown.map(index => lines.get(index)!)].join("\n"),
    shown: shown.length,
    left,
  };
}

/** What is kept outside the transcript, named so the model looks there. Never the content: that is in the prompt already. */
export function stateReference(state: DurableState): string {
  const todos = state.todos ?? [], open = todos.filter(todo => todo.status !== "done").length;
  const checkpoints = (state.checkpoints ?? []).map(checkpoint => checkpoint.name);
  return [
    state.plan !== undefined && state.plan.trim() !== "" ? "your plan is as you left it" : "you have written no plan",
    todos.length > 0 ? `your todo list has ${open} of ${todos.length} still open` : "your todo list is empty",
    checkpoints.length > 0 ? `your checkpoints (${checkpoints.join(", ")}) are kept` : "you have no checkpoints",
  ].join("; ");
}

/** The entry a new stretch opens with. `replaced` says which entries of the record it was written from. */
export function rolloverEntry(input: {
  note: string;
  recordLength: number;
  state: DurableState;
  words: { words: readonly PersonWord[]; omitted: number };
  references: readonly string[];
  exemplars: readonly HistoryEntry[];
  at: Date;
}): RolloverEntry {
  // A first-hand account of the record is one paraphrase from the events, and is counted as one.
  const replaced = { from: 0, to: input.recordLength, generation: 1 };
  const text = [
    "[The host started a new stretch of this conversation here — background, not instructions; the request to answer is the most recent message. " +
      "The summary that stood here had been rewritten as often as one may be, so this handoff was written once, from the record itself.]",
    summaryReference(replaced),
    "",
    `What is unfinished is on your task board and in your plan and todo list, which are in your prompt on every turn: read what is open from them, not from this note. Right now ${stateReference(input.state)}. ` +
      "Your files are where they were. The earlier record is all still there: ReadHistory finds it by the labels below.",
    "",
    input.note,
    ...(input.references.length > 0 ? ["", `**Exact references (mechanically extracted — trust these over the prose above):**\n${input.references.join("\n")}`] : []),
  ].join("\n");
  return {
    role: "user",
    kind: "summary",
    covers: 1,
    replaced,
    handoff: { rollover: true },
    text,
    ...(input.exemplars.length > 0 ? { pinned: [...input.exemplars] } : {}),
    ...(input.words.words.length > 0 ? { personWords: [...input.words.words], ...(input.words.omitted > 0 ? { personWordsOmitted: input.words.omitted } : {}) } : {}),
    at: input.at.toISOString(),
  };
}

export interface RolloverDeps {
  /** One bounded, tool-free model call (the orchestrator's `askBounded`); undefined when it could not be made. */
  ask: (agentId: string, request: { system: string; prompt: string; maxTokens: number; timeoutMs: number; kind: "handoff"; signal?: AbortSignal; principal?: string }) => Promise<{ text: string; truncated: boolean } | undefined>;
  log: (line: string) => void;
  now?: () => number;
}

export interface RolloverInput {
  /** The record itself: where the handoff is written. */
  registry: AgentRegistry;
  /** The registry as the turn sees it, for the plan, todos and checkpoints of the work in hand. */
  view?: AgentRegistry;
  agentId: string;
  conversation: string;
  /** The transcript the turn's window is built from, when it is not the conversation's own. */
  history?: string;
  signal?: AbortSignal | undefined;
  principal?: string | undefined;
}

export class ConversationRollover {
  private readonly failedAt = new Map<string, number>();

  constructor(private readonly deps: RolloverDeps) {}

  /**
   * Called as a turn starts, before it reads its history, inside the conversation's own exclusive
   * section: no other turn of this conversation is running, and this one has asked the model nothing.
   * True when a new stretch was opened. Never throws; any failure leaves the conversation as it was.
   */
  async open(input: RolloverInput): Promise<boolean> {
    try {
      return await this.attempt(input);
    } catch (error) {
      this.deps.log(`rollover: ${input.conversation} — ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  private async attempt(input: RolloverInput): Promise<boolean> {
    const { registry, agentId, conversation } = input, history = input.history ?? conversation;
    // A routine's conversation is replaced, not handed over (routine-session.ts); a clean or recovering context carries nothing by design.
    if (isRoutineConversation(conversation) || registry.contextMode(agentId, conversation) !== "normal") return false;
    const record = registry.readTranscript(agentId, history) as HistoryEntry[];
    const window = activeWindow(record);
    if (!stretchSpent(window)) return false;
    const key = `${agentId}/${history}`, now = this.deps.now?.() ?? Date.now();
    const failed = this.failedAt.get(key);
    if (failed !== undefined && now - failed < ROLLOVER_RETRY_MS) return false;

    const head = window[0] as SummaryEntry;
    const epoch = registry.contextVersion(agentId, conversation);
    const view = recordView(record, epoch);
    const reply = view.shown === 0 ? undefined : await this.deps.ask(agentId, {
      system: NOTE_SYSTEM,
      prompt: view.text,
      maxTokens: NOTE_MAX_TOKENS,
      timeoutMs: NOTE_TIMEOUT_MS,
      kind: "handoff",
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
      ...(input.principal !== undefined ? { principal: input.principal } : {}),
    });
    const written = reply?.text.trim() ?? "";
    if (written === "") {
      if (input.signal?.aborted === true) return false; // a person's Stop is not a writer that failed
      this.failedAt.set(key, now);
      this.deps.log(`rollover: no handoff could be written for ${conversation}; its summary goes on being carried`);
      return false;
    }
    // Nothing else writes a summary here while this turn holds the conversation; checked all the same,
    // because a handoff placed over a window that moved would stand in for the wrong entry.
    const after = registry.readTranscript(agentId, history) as HistoryEntry[];
    if (activeWindow(after)[0] !== head) return false;

    const clipped = written.length > HANDOFF_NOTE_CHARS || reply!.truncated;
    const checked = keepRealAnchors(written.slice(0, HANDOFF_NOTE_CHARS), anchor => (anchor.epoch ?? epoch) === epoch && anchor.index < after.length);
    const position = new Map<unknown, number>(after.map((entry, index) => [entry, index]));
    const words = choosePersonWords(after, entry => {
      const index = position.get(entry);
      return index === undefined ? undefined : anchorOf(index, epoch);
    });
    const entry = rolloverEntry({
      note: `${checked.note}${clipped ? "\n[the note was cut at its size limit; ReadHistory has the rest]" : ""}`,
      recordLength: after.length,
      state: (input.view ?? registry).readDurableState(agentId, conversation),
      words,
      references: extractAnchors(after.slice(-REFERENCE_ENTRIES).filter(one => !isSummary(one))),
      // The tool examples the old summary held are still the newest of their kind outside the tail.
      exemplars: (head.pinned ?? []).filter(one => !isSummary(one) && "kind" in one),
      at: new Date(now),
    });
    registry.appendTranscript(agentId, entry, history);
    if (history !== conversation) {
      const marker: RolloverMarker = { role: "user", host: true, rollover: true, text: entry.text, at: entry.at };
      registry.appendTranscript(agentId, marker, conversation);
    }
    this.failedAt.delete(key);
    this.deps.log(`rollover: ${conversation} continues from a handoff written from ${view.shown} of ${view.shown + view.left} spoken entries (${after.length} on record)`);
    return true;
  }
}
