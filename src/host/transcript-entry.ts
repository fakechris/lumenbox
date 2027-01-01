import type Anthropic from "@anthropic-ai/sdk";
import type { HistoryEntry } from "./compaction.ts";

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
      causedBy?: readonly string[]; forkReceipts?: { id: string; message: string }[];
      routineRunId?: string;
      /**
       * The person opened this turn, as opposed to a teammate or the harness.
       *
       * Kept because it answers a question no later reader can: whether the person has ever
       * talked to this agent in this conversation. That is what decides whether it may reach
       * them (docs/42 §2) — a worker nobody has spoken to has no chat anyone is reading.
       */
      fromPerson?: true; personRanges?: readonly [number, number][]; by?: readonly string[]; // by: who spoke, by principal (INV-2340); question-expiry.ts speakersOf writes it, spokeSince reads it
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
      /** The model call whose output this is (model-calls.ts). Absent on what the host wrote, and on entries from before it was kept. */
      callId?: string;
      textThrough?: number; answeredBy?: string; fallbackFrom?: string;
      /**
       * Written by the host, not said by the model (INV-775): the note a turn leaves when the
       * model produced no text. In the record so a reader sees what happened; excluded from
       * `replySince`, so it is never delivered as though the agent had said it.
       */
      host?: true;
      hostNotice?: import("./request-settlement.ts").WorkNotice;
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
      attempt?: number; callId?: string;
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
