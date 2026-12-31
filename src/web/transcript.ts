import { admittedText } from "../host/admitted-text.ts";
import { withTold } from "./said-in-thread.ts";
/**
 * Turns a stored transcript into something a person can read.
 *
 * The transcript is written for the model: turn prompts carry the orchestrator's
 * scaffolding, and tool traffic is stored as raw content blocks — which is the point,
 * since blocks are what make an agent's claim of work checkable. None of it is a
 * conversation, and the UI showed it as one: wake prompts appeared as if the user had
 * typed them, and every tool round became an empty bubble because a blocks entry has
 * no text field.
 *
 * The mapping happens here rather than in the page because it is a real parse of a
 * real format, and doing it in the browser puts it out of reach of the tests.
 */

import { parseWakePrompt, type WakeMessage } from "../host/prompt.ts";
import { optionLabel } from "../host/ask-options.ts";
import { SurfaceReplay } from "../host/show-ui.ts";
import type { SurfaceCall, SurfaceDraw } from "../host/show-ui-catalog.ts";
import { type EditDiff, editDiffOf } from "./line-diff.ts";
import type { GateVerdict } from "../host/gate-verdict.ts";
import { entryChannel } from "../host/model-text.ts";
import { BUDGET_REPORT, BUDGET_SLICE_REPORT } from "../host/turn-budget.ts";
import type { HeardRow, SaidRow } from "../agents/heard-record.ts";
import { activityPhrases, type Phrase } from "../host/activity-phrase.ts";
import { type HistoryEntry } from "../host/compaction.ts";
import { personWordsIn } from "../host/person-word.ts";
import type { ConsentDecision } from "../host/consent-record.ts";

export interface DisplayTool {
  turnId?: string;
  executionId?: string;
  attempt?: number;
  toolUseId?: string;
  /** The model call that asked for this step, as its entry recorded it. */
  callId?: string;
  name: string;
  /** What the step was, in words a person reads (activity-phrase.ts), in both languages: the page picks its own. */
  phrase?: { en: string; zh: string };
  /** The argument that identifies the call, e.g. the command bash ran. */
  detail: string;
  /** Filled in from the matching tool_result, so a call and its outcome stay together. */
  result?: string;
  isError?: boolean;
  /** For AskUser: the question and its answers, so the page can draw the card again on reload. */
  question?: { question: string; options?: string[]; fallback?: string; questionId?: string; closed?: true };
  /** For ShowUI: the card as this call left it, in A2UI messages, so it can be drawn again on reload (docs/79). `calls`: every call that made it what it is now, as the page is sent them (surface-calls.ts). */
  surface?: SurfaceDraw & { calls?: SurfaceCall[] };
  /** For edit_file: what changed, as `-`/`+` lines, so the row reads as a diff rather than two paragraphs (INV-112). */
  diff?: EditDiff;
  /** The policy gate's verdict on this step and why (INV-1664), joined from its ledger by the call's id. */
  gate?: GateVerdict;
  /** A colleague asked for a result (INV-2037): who, and whether their answer has come back into this conversation. */
  /** `text`: the words that were sent, as the teammate received them, so the page can find that message in the teammate's conversation (INV-3304). */
  /** `id`: the message as the host queued it, read off the send's own receipt. `unsent`: the send was refused, so nobody was asked. */
  delegate?: { to: string; toId?: string; reported: boolean; text?: string; id?: string; unsent?: true };
}

/**
 * What started this turn, when it was not a person typing.
 *
 * The harness opens turns with a bracketed cue as the first token — `[webhook]`, `[scheduled]`,
 * `[first run]`, `[resumed]`, `[system]`. `fromPerson` on the entry is the authority where it
 * exists; the cue is the fallback for turns recorded before that field did.
 */
export function triggerOf(text: string, fromPerson: boolean): string | undefined {
  const cue = /^\[([a-z][a-z ]{2,20})\]/.exec(text.trimStart());
  if (cue === null) return undefined;
  const label = cue[1]!.trim();
  const known: Record<string, string> = {
    webhook: "started by a webhook",
    scheduled: text.trimStart().startsWith("[scheduled] This turn was started manually.") ? "started manually"
      : text.trimStart().startsWith("[scheduled] This turn was retried automatically.") ? "retried automatically" : "started by a timer",
    "first run": "first run",
    resumed: "picked up after a restart",
    system: "system",
    "template setup": "setting itself up",
  };
  // The known cues are the harness's own vocabulary and win outright: nobody types
  // "[webhook] This turn was started by something calling this routine's URL". They have to
  // win, because turns recorded before the synthetic flag existed are stored as though a
  // person had opened them. Any other bracketed word is only a cue when nobody typed it.
  if (known[label] !== undefined) return known[label];
  return fromPerson ? undefined : `started by ${label}`;
}

/** The question an AskUser call carried, in the shape the page draws. */
export function questionOf(input: unknown): { question: string; options?: string[]; fallback?: string } | undefined {
  const args = (input ?? {}) as { question?: unknown; options?: unknown; default?: unknown };
  const question = typeof args.question === "string" ? args.question.trim() : "";
  if (question === "") return undefined;
  const options = Array.isArray(args.options)
    ? args.options.map(optionLabel).filter((option): option is string => option !== undefined)
    : [];
  const fallback = typeof args.default === "string" && args.default.trim() !== "" ? args.default.trim() : undefined;
  return {
    question,
    ...(options.length > 0 ? { options } : {}),
    ...(fallback !== undefined ? { fallback } : {}),
  };
}

/** When a teammate's messages reached the agent, so the work they started is timed from then (INV-1924). */
function heardAt(raw: unknown): { at?: string } {
  const at = stamp(raw).at;
  return at ? { at } : {};
}

function messageSource(conversation?: string) {
  return /^(feishu|dingtalk|telegram)/.exec(conversation ?? "")?.[1] as "feishu" | "dingtalk" | "telegram" | undefined;
}

function stamp(raw: unknown): { answeredBy?: string; fallbackFrom?: string; at?: string; messageAt?: string; turnId?: string; executionId?: string; callId?: string; textThrough?: number; causedBy?: string[] } {
  const entry = raw as { answeredBy?: unknown; fallbackFrom?: unknown; at?: unknown; messageAt?: unknown; turnId?: unknown; executionId?: unknown; callId?: unknown; textThrough?: unknown; causedBy?: unknown };
  return { ...(typeof entry.answeredBy === "string" ? { answeredBy: entry.answeredBy } : {}),
    ...(typeof entry.fallbackFrom === "string" ? { fallbackFrom: entry.fallbackFrom } : {}),
    ...(Array.isArray(entry.causedBy) ? { causedBy: entry.causedBy.filter((id): id is string => typeof id === "string") } : {}),
    ...(typeof entry.at === "string" && entry.at ? { at: entry.at } : {}),
    ...(entry.messageAt !== undefined ? { messageAt: typeof entry.messageAt === "string" ? entry.messageAt : "" } : {}),
    ...(typeof entry.turnId === "string" ? { turnId: entry.turnId } : {}),
    ...(typeof entry.executionId === "string" ? { executionId: entry.executionId } : {}),
    ...(typeof entry.callId === "string" ? { callId: entry.callId } : {}),
    ...(typeof entry.textThrough === "number" ? { textThrough: entry.textThrough } : {}) };
}

export type DisplayEntry = (
  /** Something a chat door sent that the transcript does not hold: a notice, a card, a file (sent-in-thread.ts). */
  | { kind: "sent"; what: "text" | "image" | "file" | "card"; door: string; at: string; card?: string; text?: string; name?: string }
  /** A consent card answered or ended, at the time it was (consent-in-thread.ts, INV-2385): the exact text it covered is `detail`. */
  | { kind: "consent"; id: string; at: string; decision: ConsentDecision; detail: string; action?: string; phrase?: Phrase; by: ConsentBy; reason?: string; local?: { kind: string }; note?: string }
  | {
      kind: "text";
      sidePoint?: string;
      sidechats?: { id: string; title: string }[];
      bubbles?: Extract<DisplayEntry, { kind: "text" }>[];
      role: "user" | "assistant"; provenance?: "unknown";
      /** Where a request came from, when it was not this page: the chat door, or a routine the person set (INV-1845). */
      source?: "feishu" | "dingtalk" | "telegram" | "routine";
      text: string;
      /**
       * Prose that came in the same turn as tool calls: running commentary, not the
       * answer. Known here by construction — a `blocks` entry is by definition a round
       * that went on to call something — so a reload renders the same distinction the
       * live stream draws when a `tool_start` follows an open message.
       */
      aside?: true;
      /** Commentary said before a step of a turn: on the page as it streamed and left where it was said (INV-2380), so drawn there after it too (INV-2495). */
      live?: true;
      /** Said to the person while the tools ran: the turn's opening line, a message in its own right. */
      opening?: true;
      /** The person's words on a card, which answered or sent back this piece of work (person-word.ts, INV-2379). */
      answers?: { task: string; title: string; what: "answered" | "returned" };
      /** Told to the person in the middle of the turn (Tell, INV-1853): a message in its own right, with the files it carried. */
      routine?: SaidRow["routine"];
      told?: true; files?: (NonNullable<SaidRow["files"]>[number] & { copyGone?: "space-limit" | "removed" })[]; // copyGone: its copy as sent let go or removed (host/kept-limit.ts)
      /** When it was said, from the transcript; absent on entries written before it was kept. */
      at?: string;
      turnId?: string; executionId?: string; textThrough?: number; answeredBy?: string; fallbackFrom?: string; causedBy?: string[];
      /** The model call that said it (INV-3587): what the call details file it under. Absent on what the host wrote and on older entries. */
      callId?: string;
    }
  /** A turn a teammate started: the messages, without the scaffolding around them. */
  | { kind: "peer"; messages: WakeMessage[]; at?: string }
  /**
   * A turn nobody typed: a webhook fired, a timer came round, the process restarted.
   *
   * Stored with role "user" because that is what opens a turn, and drawn as the person's own
   * words until now — so a webhook's brief appeared in the chat as something Chris had said.
   * Harmless while both sides looked alike; glaring the moment the person's messages became a
   * filled bubble (docs/46), which is the usual way a display bug is finally seen.
   */
  | { kind: "trigger"; internal?: true; provenance?: "host" | "unknown"; label: string; text: string; at?: string; /** On the line that leads a shortened thread: how many entries came before it (INV-1624). */ skipped?: number }
  | { kind: "tools"; tools: DisplayTool[]; at?: string }
  /** Something the host wrote in the agent's place when a turn ended early: a state of the turn, not something the agent said. */
  | { kind: "status"; what: "stopped" | "budget" | "budget-check" | "connection" | "failed" | "empty"; text: string; at?: string }
  /** Turns nobody asked for in this conversation, folded to a count (request-thread.ts). `first`/`last` index the unfolded entries. */
  | { kind: "background"; turns: number; steps: number; first: number; last: number; from?: string; to?: string }
) & {
  /** Part of a turn that no person's request opened: an audit the host dispatched, and what followed from it. */
  background?: true;
  /** The host time this message was received or said; distinct from the transcript time used by the work fold. */
  messageAt?: string;
  /** The message a press on "Needs you" landed on (request-thread.ts `anchorAt`, INV-2739): the page scrolls to it and marks it. */
  anchored?: true;
};

/** Who answered a consent, as a reader is told: a name (or "you") and the door it came through; the host has neither. */
export interface ConsentBy { door: "web" | "phone" | "app" | "feishu" | "dingtalk" | "telegram" | "chat" | "host"; name?: string; you?: true }

export interface RosterEntry {
  id: string;
  name: string;
}

/** The host's receipt for a message it queued for a teammate (bus.send): the one place the message's id is written on the sender's side. */
const SENT_RECEIPT = /^Recorded and queued for [^\n]*?, as message ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/;

/** What the same call answers when it queued nothing (bus.send, SendToAgent): said as a result, not raised as an error. */
const SENT_REFUSAL = /^(Not sent:|Message was empty|An agent can't message itself|No agent found|No teammate called)/;

/** A colleague asked for a result, named rather than by id; a message sent for information only waits on nobody (INV-2037). */
function delegateOf(name: string, input: unknown, roster: readonly RosterEntry[]): { delegate?: { to: string; toId?: string; reported: boolean; text?: string } } {
  if (name !== "SendToAgent") return {};
  const args = (input ?? {}) as Record<string, unknown>;
  if (args.expect_result === false) return {};
  const raw = String(args.target_id ?? "").trim();
  if (raw === "") return {};
  const mate = roster.find(entry => entry.id === raw);
  const text = typeof args.message === "string" ? args.message : "";
  return { delegate: { to: mate?.name ?? raw, ...(mate !== undefined ? { toId: mate.id } : {}), reported: false, ...(text !== "" ? { text } : {}) } };
}

/** What the live view shows for a tool call: the argument that identifies the call. */
function toolDetail(name: string, input: unknown, roster: readonly RosterEntry[]): string {
  const args = (input ?? {}) as Record<string, unknown>;

  if (name === "bash" || name === "local_run" || name === "RunOnHost") return String(args.command ?? ""); // a command on this computer, verbatim (INV-2394)
  if (name === "local_files") return `${String(args.action ?? "")} ${String(args.path ?? "")}`.trim();
  if (name === "local_copy") return `${String(args.direction ?? "")}: ${String(args.local ?? "")}${typeof args.sandbox === "string" ? ` ⇄ ${args.sandbox}` : ""}`;
  if (name === "SendToAgent") {
    // Named, not an id: this row is the sender's record of messaging a teammate, and
    // a uuid tells the reader nothing about who that was.
    const target = roster.find(entry => entry.id === String(args.target_id ?? ""));
    const to = target ? target.name : String(args.target_id ?? "someone");
    return `${to}: ${String(args.message ?? args.text ?? "")}`; // the tool's field is message (INV-2037)
  }
  if (name === "computer") {
    const actions = Array.isArray(args.actions) ? args.actions : [];
    return actions
      .map(action => String((action as { action?: unknown }).action ?? ""))
      .join(" + ");
  }

  const first = Object.values(args)[0];
  return first === undefined ? "" : readable(first);
}

/** An argument as a person can read it: a list of things with names is their names, never "[object Object]". */
function readable(value: unknown): string {
  if (typeof value !== "object" || value === null) return String(value);
  const named = (item: Record<string, unknown>) => String(item.text ?? item.title ?? item.name ?? JSON.stringify(item));
  if (Array.isArray(value)) return value.map(item => typeof item === "object" && item !== null ? named(item as Record<string, unknown>) : String(item)).join(" · ");
  return JSON.stringify(value);
}

function resultText(block: Record<string, unknown>): string {
  const content = block.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .filter(part => (part as { type?: unknown }).type === "text")
    .map(part => String((part as { text?: unknown }).text ?? ""))
    .join("\n");
}

/** How the host's audit request opens, stamped or not (audit.ts buildAuditPrompt). */
/** The row where the host gave a long conversation a new stretch (INV-2642): one line that opens to the handoff it wrote. */
const ROLLOVER_LABEL = "continued from a handoff the host wrote";
const AUDIT_DISPATCH = /^(\[from the host \(host:audit\)[^\]]*\]\s*)?Audit task t\d+:|^\[from the host \(host:audit\)/;

export function toDisplayEntries(
  entries: readonly unknown[],
  roster: readonly RosterEntry[],
  /** The gate's verdict for a call by its tool_use id, when the gate kept one (INV-1664). */
  verdictOf: (callId: string) => GateVerdict | undefined = () => undefined,
  /** The conversation is a chat's: what is filed as said there, and is not the host's or a cue, came through the door from a person. */
  fromChat = false,
  /** What the host knew about a message when the agent started on it (heard-record.ts): where it has a row, it decides. */
  heardOf: (messageId: string) => HeardRow | undefined = () => undefined,
  /** What the host recorded the agent saying in a turn (heard-record.ts): where it has rows, they decide what is a bubble. */
  saidOf: (turnId: string) => readonly SaidRow[] = () => [],
  questionIdOf: (turnId: string, toolUseId: string) => string | { id: string; closed: true } | undefined = () => undefined,
  // v1 message IDs and sync cursors use display row positions. Keep one row per batch there.
  layout: "bubbles" | "v1" = "bubbles",
  received?: (id: string, message: string) => boolean,
): DisplayEntry[] {
  const saidHere = (turnId: unknown, kind: SaidRow["kind"], text: string): boolean | undefined => {
    const rows = typeof turnId === "string" ? saidOf(turnId) : [];
    return rows.length === 0 ? undefined : rows.some(row => row.kind === kind && (row.text.trim() === text.trim() || row.text.includes(text.trim())));
  };
  const saidAtIndex = new Map<string, number>();
  const saidMessageAt = (turnId: unknown, kind: SaidRow["kind"], text: string): { messageAt?: string } => {
    if (typeof turnId !== "string") return {};
    const rows = saidOf(turnId), key = turnId + "\0" + kind, from = saidAtIndex.get(key) ?? 0;
    const index = rows.findIndex((said, index) => index >= from && said.kind === kind && (said.text.trim() === text.trim() || said.text.includes(text.trim())));
    if (index < 0) return {};
    saidAtIndex.set(key, index + 1);
    return { messageAt: rows[index]!.at };
  };
  const display: DisplayEntry[] = [];
  const knownNames = roster.map(entry => entry.name);
  /** The ids of the calls in the entry just pushed, so results can be matched to it. */
  let awaiting: { entry: { tools: DisplayTool[] }; ids: string[]; inputs: unknown[] } | undefined;
  /** The ShowUI calls, in the order they were made: read once every result is known. */
  const cards: { tool: DisplayTool; input: unknown }[] = [];
  /** How many Tells of each turn have been drawn, so the nth is read from the nth line the host recorded. */
  const toldSoFar = new Map<string, number>();
  /** A person opened the turn being read and has not been shown anything of it yet. */
  let owedOpening = false;
  /**
   * Whether what is being read belongs to no request made in this conversation. A person speaking, or a routine a
   * person set, opens a request. The host's audit dispatch never does. A teammate's message belongs to the request
   * only when the agent had asked that teammate something while working on it, and a job notice only when the job
   * was started while working on it: both are as often the tail of a request as noise from elsewhere, and the
   * record says which. The host's other notes arrive inside a turn and continue whatever it is.
   */
  let background = false;
  /** Teammates the agent wrote to, and jobs it started, while working on the request now open. */
  const asked = new Set<string>(), started = new Set<string>();
  const JOB_ID = /\bjob-[0-9a-f]{6,}\b/g;
  const push = (entry: DisplayEntry) => { display.push(background ? { ...entry, background: true } : entry); };

  for (const raw of entries) {
    const entry = (raw ?? {}) as Record<string, unknown>;
    const blocks = Array.isArray(entry.blocks)
      ? (entry.blocks as Record<string, unknown>[])
      : [];

    if (entry.kind === "blocks") {
      // An assistant turn that called tools: its prose first, then the calls.
      const text = blocks
        .filter(block => block.type === "text")
        .map(block => String(block.text ?? ""))
        .join("")
        .trim();
      const calls = blocks.filter(block => block.type === "tool_use");
      if (!background) for (const call of calls) {
        const input = (call.input ?? {}) as Record<string, unknown>;
        const mate = input.target_id ?? input.agent ?? input.to;
        if ((call.name === "SendToAgent" || call.name === "Delegate") && typeof mate === "string") { asked.add(mate); asked.add(roster.find(entry => entry.id === mate)?.name ?? mate); }
      }
      // The first thing an agent says beside its calls in a turn a person opened went to that person while the
      // tools ran (turn.ts, the opening line) — in a chat it is a message they received. It is what was said,
      // not commentary: measured on 2026-11-13, 29 of 246 chat requests had their longest answer drawn as nothing.
      const told = saidHere(entry.turnId, "opening", text) ?? (entry.told === true || (owedOpening && calls.length > 0 && entry.silent === undefined));
      if (text && told) owedOpening = false;
      if (text) {
        push({
          kind: "text", role: "assistant", text,
          ...(told ? { opening: true as const } : { aside: true as const, ...(calls.length > 0 ? { live: true as const } : {}) }),
          ...(told ? saidMessageAt(entry.turnId, "opening", text) : {}), ...stamp(raw),
        });
      }

      const tools: DisplayTool[] = calls.map(block => {
        const question = block.name === "AskUser" ? questionOf(block.input) : undefined;
        const questionId = typeof entry.turnId === "string" && typeof block.id === "string" ? questionIdOf(entry.turnId, block.id) : undefined;
        return {
          ...(typeof entry.turnId === "string" && typeof block.id === "string" ? { turnId: entry.turnId, toolUseId: block.id, ...(typeof entry.executionId === "string" ? { executionId: entry.executionId } : {}), ...(typeof entry.attempt === "number" ? { attempt: entry.attempt } : {}) } : {}),
          ...(typeof entry.callId === "string" ? { callId: entry.callId } : {}),
          name: String(block.name ?? "tool"), phrase: activityPhrases(String(block.name ?? "tool"), block.input),
          detail: toolDetail(String(block.name ?? ""), block.input, roster),
          ...delegateOf(String(block.name ?? ""), block.input, roster),
          ...(question !== undefined
            ? { question: { ...question, ...(typeof questionId === "object" ? { questionId: questionId.id, closed: true as const } : questionId !== undefined ? { questionId } : {}) } }
            : {}),
          ...(editDiffOf(String(block.name ?? ""), block.input) !== undefined ? { diff: editDiffOf(String(block.name ?? ""), block.input)! } : {}),
          ...(verdictOf(String(block.id ?? "")) !== undefined ? { gate: verdictOf(String(block.id ?? ""))! } : {}),
        };
      });
      calls.forEach((block, index) => { if (block.name === "ShowUI") cards.push({ tool: tools[index]!, input: block.input }); });
      if (tools.length > 0) {
        const entryWithTools = { kind: "tools" as const, tools, ...heardAt(raw) };
        push(entryWithTools);
        awaiting = {
          entry: display.at(-1) as typeof entryWithTools,
          ids: calls.map(block => String(block.id ?? "")), inputs: calls.map(block => block.input),
        };
      }
      continue;
    }

    if (entry.kind === "results") {
      // Folded into the call it answers rather than shown as its own row: a call and
      // its outcome are one thing to a reader, and one collapsed row to the page.
      for (const block of blocks) {
        const at = awaiting?.ids.indexOf(String(block.tool_use_id ?? "")) ?? -1;
        const tool = at >= 0 ? awaiting!.entry.tools[at] : undefined;
        if (!tool) continue;
        if (!background) for (const job of resultText(block).match(JOB_ID) ?? []) started.add(job);
        tool.result = resultText(block);
        tool.isError = block.is_error === true;
        if (tool.delegate !== undefined) {
          const queued = SENT_RECEIPT.exec(tool.result);
          if (queued) {
            tool.delegate.id = queued[1]!;
            if (!tool.delegate.toId && received) {
              const hits = roster.filter(row => received(row.id, queued[1]!));
              if (hits.length === 1) Object.assign(tool.delegate, { toId: hits[0]!.id, to: hits[0]!.name });
            }
          } else if (tool.isError || SENT_REFUSAL.test(tool.result)) tool.delegate.unsent = true;
        }
        // What a Tell delivered is a message the person received then, drawn where it happened (INV-1853): the words and files as
        // the host recorded them, or — for a turn the record does not hold — as the call gave them.
        if (tool.name !== "Tell" || tool.isError) continue;
        const turn = typeof entry.turnId === "string" ? entry.turnId : "", nth = toldSoFar.get(turn) ?? 0;
        const input = (awaiting!.inputs[at] ?? {}) as { text?: unknown; files?: unknown }, paths = Array.isArray(input.files) ? input.files : [];
        const row = saidOf(turn).filter(said => said.kind === "told")[nth];
        const named = paths.filter((path): path is string => typeof path === "string" && path.startsWith("/")).map(path => ({ name: path.split("/").pop()!, path }));
        const files = row !== undefined ? row.files ?? [] : named;
        toldSoFar.set(turn, nth + 1);
        const toldText = row?.text ?? String(input.text ?? "");
        push({
          kind: "text", role: "assistant", text: toldText, told: true,
          ...(files.length > 0 ? { files } : {}),
          ...stamp(raw), ...(row !== undefined ? { messageAt: row.at } : {}),
        });
      }
      awaiting = undefined;
      continue;
    }

    const text = typeof entry.text === "string" ? entry.text : "";
    if (!text.trim()) continue;

    // A handoff that opened this context (INV-1190): host context, not the person speaking.
    // Folded like any other harness cue, so the page shows a quiet row that opens to the note.
    if (entry.kind === "summary" && typeof entry.handoff === "object" && entry.handoff !== null) {
      const lost = (entry.handoff as { lost?: unknown }).lost === true, stretch = (entry.handoff as { rollover?: unknown }).rollover === true;
      const source = stretch ? { provenance: "host" as const, ...(!lost ? { internal: true as const } : {}) } : {};
      push({ kind: "trigger", label: lost ? "handoff lost in the switch" : stretch ? ROLLOVER_LABEL : "carried over from the previous context", ...source, text, ...stamp(raw) });
      continue;
    }
    // The same handoff, as the conversation's own record holds it when the turn's window is kept elsewhere (INV-2642).
    if (entry.rollover === true && entry.host === true) {
      push({ kind: "trigger", label: ROLLOVER_LABEL, internal: true, provenance: "host", text, ...stamp(raw) });
      continue;
    }

    // What the host kept of an older stretch when it shortened the context: its own digest, filed
    // under the user role because that is where the model reads it. Never the person speaking.
    if (entry.kind === "summary") {
      push({ kind: "trigger", label: "summary of the earlier conversation", provenance: "host", text, ...stamp(raw) });
      continue;
    }

    if (entry.role === "user" && entry.fromPerson !== true && Array.isArray(entry.forkReceipts) && text.startsWith("[agent] Notices")) {
      push({ kind: "trigger", label: "System context", internal: true, provenance: "host", text, ...stamp(raw) });
      continue;
    }
    const heard = entry.role === "user" && Array.isArray(entry.causedBy) ? (entry.causedBy as string[]).map(heardOf).filter((row): row is HeardRow => row !== undefined) : [];
    // What a person said on a card reached the agent in the host's words (person-word.ts); it is theirs, shown where it was heard (INV-2379).
    const typed = heard.some(row => row.speaker.by === "person") || entry.fromPerson === true;
    const words = entry.role === "user" && !typed ? personWordsIn(text) : [];
    if (words.length > 0) {
      owedOpening = true; background = false; asked.clear();
      for (const word of words) push({ kind: "text", role: "user", text: word.text, answers: { task: word.task, title: word.title, what: word.what }, ...stamp(raw) });
      continue;
    }
    const spans = admittedText(raw as HistoryEntry);
    let batch: { bubbles?: Extract<DisplayEntry, { kind: "text" }>[] } = {};
    if (spans && (spans.context || spans.messages.length > 1)) {
      owedOpening = true; background = false; asked.clear();
      const bubbles: Extract<DisplayEntry, { kind: "text" }>[] = [];
      // Ranges follow admission order. Never shift a later receipt onto an earlier message if the ledger has gaps.
      const { causedBy: ids = [], ...metadata } = stamp(raw);
      const people = heard.filter(row => row.speaker.by === "person");
      const matched = people.length === spans.messages.length;
      const direct = ids.length === spans.messages.length;
      for (const [index, message] of spans.messages.entries()) {
        const receipt = direct ? heard.find(row => row.id === ids[index]) : matched ? people[index] : undefined;
        const id = receipt?.id ?? (direct ? ids[index] : undefined);
        const source = messageSource(receipt?.conversation);
        bubbles.push({ kind: "text", role: "user", text: message, ...metadata, ...(id ? { causedBy: [id] } : {}),
          ...(receipt ? { messageAt: receipt.at } : {}), ...(source ? { source } : {}) });
      }
      if (layout === "bubbles" || spans.context) {
        if (layout === "v1") push({ kind: "text", role: "user", text: spans.person, ...stamp(raw), bubbles });
        else bubbles.forEach(push);
        if (spans.context) push({ kind: "trigger", label: "Additional context", provenance: "host", text: spans.context, ...stamp(raw) });
        continue;
      }
      batch = { bubbles };
    }
    if (heard.length > 0) {
      // Who said it, as the host knew when the agent started on it (INV-1845): nothing here is read off the text.
      const by = (kind: string) => heard.some(row => row.speaker.by === kind);
      owedOpening = false;
      if (by("person")) {
        owedOpening = true; background = false; asked.clear();
        const door = messageSource(heard[0]!.conversation);
        const receivedAt = heard.find(row => row.speaker.by === "person")?.at;
        push({ kind: "text", role: "user", text, ...batch, ...(door !== undefined ? { source: door } : {}), ...stamp(raw), ...(receivedAt !== undefined ? { messageAt: receivedAt } : {}) });
      } else if (by("teammate")) {
        background = !heard.some(row => row.asked);
        const messages = parseWakePrompt(text, knownNames) ?? heard.flatMap(row => row.speaker.by === "teammate" ? [{ from: row.speaker.from, priority: false, text }] : []);
        push({ kind: "peer", messages, ...heardAt(raw) });
      } else {
        // The harness's own cue for a first turn or a template setup is no brief anybody wrote (INV-2061): a quiet row,
        // and what the agent says after it is said to the person, as it was asked to. So is a note the host wrote for the
        // person who set it off — a resume, a goal's continuation (INV-2677): the record says for whom it was queued, and
        // whose words they are is the channel table's to say (model-text.ts), as it is for an entry with no record.
        const reads = by("routine") ? entryChannel(raw as HistoryEntry) : undefined;
        if (reads === "cue" || reads === "host") {
          owedOpening = true; background = false;
          push({ kind: "trigger", label: reads === "host" ? "System context" : triggerOf(text, false) ?? "first run", provenance: "host", text, ...stamp(raw) });
          continue;
        }
        // A routine a person set opens a request; the host's own notes belong to one only when it stood behind them.
        background = by("routine") ? false : !heard.some(row => row.asked);
        if (by("routine")) { owedOpening = true; push({ kind: "text", role: "user", text, source: "routine", ...stamp(raw) }); continue; } // the routine's brief is the request
        push({ kind: "trigger", label: "System context", provenance: "host", text, ...stamp(raw) });
      }
      continue;
    }

    if (entry.role === "user") {
      // The flag where the entry has one; else the host's own openings, by the one table that
      // names them (model-text.ts), so a notice recorded before the flag is not shown as typed.
      const host = (raw as { host?: boolean }).host === true || entryChannel(raw as HistoryEntry) === "host", person = (raw as { fromPerson?: boolean }).fromPerson === true && !host;
      const peers = person ? undefined : parseWakePrompt(text, knownNames);
      if (peers) { owedOpening = false; background = !peers.some(message => asked.has(message.from)); push({ kind: "peer", messages: peers, ...heardAt(raw) }); continue; }
      const trigger = host ? "System context" : triggerOf(text, person);
      if (trigger !== undefined) {
        // A teammate's message whose sender cannot be read (it left the roster) cannot be tied to a request either.
        if (AUDIT_DISPATCH.test(text) || text.startsWith("[agent]")) background = true;
        else if (/^\[(A command you started earlier|\d+ commands you started earlier)/.test(text)) background = !(text.match(JOB_ID) ?? []).some(job => started.has(job));
        else if (!host && triggerOf(text, person) !== undefined && !/^\[(resumed|system)\]/.test(text.trimStart())) background = false; // a routine, a webhook, a first run: a person set those
        owedOpening = false; // the host opened this one: its prose beside the calls goes to nobody
        push({ kind: "trigger", label: trigger, provenance: host ? "host" : "unknown", text, ...stamp(raw) });
        continue;
      }
      owedOpening = true; background = false; asked.clear();
      push({ kind: "text", role: "user", ...batch, ...(!person && !fromChat ? { provenance: "unknown" as const } : {}), text, ...stamp(raw) });
      continue;
    }

    // Written by the host in the agent's place when the turn was cut short: said as a state, not as its words.
    // The period stays on the lead (transient.ts TURN_FAILED_LEAD); a category sits in the parenthesis before its own period.
    const failedTurn = /^This turn did not finish(?:\.| \([^)\n]+\)\.)/.test(text);
    const connection = failedTurn && text.includes("The model connection failed and no reply was written");
    const empty = entry.host === true && (entry.hostNotice === "empty_output" ||
      text === "The turn ended without anything to report. The model returned no text on its last round, so there is no answer here — not an empty one. Ask again, or ask for what is missing.");
    const ended = empty ? "empty" as const : /^A person stopped this turn\./.test(text) ? "stopped" as const
      : BUDGET_SLICE_REPORT.test(text) ? "budget-check" as const
      : BUDGET_REPORT.test(text) ? "budget" as const
      : connection ? "connection" as const
      : failedTurn ? "failed" as const
      : undefined;
    if (ended !== undefined) { push({ kind: "status", what: ended, text, ...stamp(raw) }); continue; }
    // Where the host recorded what was said in this turn, text it did not record as a reply was not said to anyone.
    if (entry.host === true && Array.isArray(entry.files) && entry.files.length) {
      push({ kind: "text", role: "assistant", text, files: entry.files, ...stamp(raw) });
      continue;
    }
    const reply = saidHere(entry.turnId, "reply", text);
    push({ kind: "text", role: "assistant", text, ...(reply === false ? { aside: true as const } : {}), ...(reply === true ? saidMessageAt(entry.turnId, "reply", text) : {}), ...stamp(raw) });
  }

  // A card the host refused was never shown: the replay draws only what the person saw (INV-3357).
  const replay = new SurfaceReplay();
  for (const { tool, input } of cards) {
    const surface = tool.isError ? undefined : replay.next(input);
    if (surface !== undefined) tool.surface = surface;
  }

  // A colleague's answer is reported once their message has come back into this conversation after the ask (INV-2037).
  // A message back says nothing of which ask it answers, so it is counted for one: the oldest still waiting when it came.
  // Two asks and one message back is one reported and one waiting, never two reported. A send that was refused waits on nobody.
  const waiting = new Map<string, NonNullable<DisplayTool["delegate"]>[]>();
  for (const item of display) {
    if (item.kind === "tools") {
      for (const tool of item.tools) if (tool.delegate !== undefined && tool.delegate.unsent !== true) waiting.set(tool.delegate.to, [...(waiting.get(tool.delegate.to) ?? []), tool.delegate]);
    } else if (item.kind === "peer") {
      for (const message of item.messages) { const first = waiting.get(message.from)?.shift(); if (first) first.reported = true; }
    }
  }
  return withTold(display, entries, saidOf);
}

/**
 * How much of a conversation the chat draws when it opens (INV-1624). The page renders every
 * entry it is sent, synchronously; on 2026-11-05 Vic's main chat was 13,943 entries (24 MB)
 * and opening it froze the window at 1.3 GB and full CPU, so a click on an approval never left
 * the page. The newest entries are what a person opens a chat to see; the rest stay on the
 * record and in History.
 */
export const DISPLAY_TAIL = 400;

/** The newest `limit` entries, led by one line saying how many earlier ones were left out. */
export function latestForDisplay(display: readonly DisplayEntry[], limit = DISPLAY_TAIL): DisplayEntry[] {
  if (display.length <= limit) return [...display];
  const left = display.length - limit;
  const tail = display.slice(left);
  const at = tail.find(entry => "at" in entry && typeof entry.at === "string") as { at?: string } | undefined;
  return [
    { kind: "trigger", label: "Earlier", skipped: left, text: `${left.toLocaleString("en-US")} earlier entries are not shown here, so the chat stays responsive. They are still on the record, and the agent's History tool reaches them.`, ...(at?.at !== undefined ? { at: at.at } : {}) },
    ...tail,
  ];
}
