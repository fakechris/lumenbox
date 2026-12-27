/**
 * Who said each message an agent heard, written by the host when the agent starts on it (INV-1845).
 *
 * The page used to work this out afterwards from the transcript, which is written for the model: whether a
 * user-role entry was the person, the host, a teammate or a timer was read off flags that older records lack and
 * off the opening words of the text. Every repair to the conversation view on 2026-11-13 (INV-1838, 1841, 1843)
 * added a rule to that guess. The bus, when it hands a turn its messages, knows each one's sender, the part of
 * the host that wrote it, whether a request stands behind it and which request — set by the host, never by the
 * sender. This keeps that, keyed by the message id the transcript already cites (`causedBy`), so a conversation
 * can be drawn from what was known when it happened. Records from before this file existed keep the old reading.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appendLine, type LedgerKind } from "../host/jsonl.ts";
import type { InboundMessage } from "./admitted-message.ts";
import { personMessage } from "./work-attention.ts";

/** What was heard is what happened: never compacted. */
export const LEDGER_KIND: LedgerKind = "record";

/** Who a message was from, as the host knew it. */
export type Speaker =
  | { by: "person"; principal?: string }
  /** A routine, a webhook, a resume or the host continuing a request: the harness speaking for a person who set it up. */
  | { by: "routine" }
  | { by: "teammate"; from: string }
  /** A part of the host writing on its own account: an audit, a job notice, a reminder. */
  | { by: "host"; origin: string };

/** What an agent said to the person in a turn, as the host filed it: the line it opened with, something it told them while working (INV-1853), or its reply (INV-1845). */
export interface SaidRow {
  routine?: { slug: string; boxId: string };
  /** Stable tool call identity for a delivered Tell, independent of failed or queued siblings. */
  callId?: string;
  turnId: string;
  at: string;
  conversation: string;
  kind: "opening" | "told" | "reply" | "skill-preview" | "routine-receipt";
  text: string;
  root?: string;
  /** What a `told` line carried: a path in the box, or a task's kept deliverable. */
  files?: { name: string; path?: string; deliverable?: { task: string; id: string }; sha256?: string; size?: number }[];
}

export interface HeardRow {
  id: string;
  at: string;
  conversation: string;
  speaker: Speaker;
  /** A request stands behind it (INV-1844): its standing, or the request it belongs to. */
  asked: boolean;
  root?: string;
}

export function speakerOf(message: InboundMessage, isAgent: (id: string) => boolean): Speaker {
  if (personMessage(message)) return { by: "person", ...(message.principalId !== undefined ? { principal: message.principalId } : {}) };
  if (message.fromId === "user") return message.origin !== undefined ? { by: "host", origin: message.origin } : { by: "routine" };
  if (isAgent(message.fromId)) return { by: "teammate", from: message.fromName };
  return { by: "host", origin: message.origin ?? "board" };
}

export class HeardRecord {
  private readonly cache = new Map<string, Map<string, HeardRow>>();
  private readonly saidCache = new Map<string, Map<string, SaidRow[]>>();
  /** When a person last spoke to each agent — and to each agent in each conversation — by the rows read and written here. */
  private readonly lastPersonAt = new Map<string, string>();

  /**
   * What the agent said to the person, written where the turn files it — the same place the chat reply is read
   * from — so the conversation and the chat take the agent's words from one record rather than each from its own
   * reading of the transcript.
   */
  said(agentId: string, conversation: string, turnId: string, text: string, kind: SaidRow["kind"], root?: string, files?: SaidRow["files"], callId?: string, at?: string, routine?: SaidRow["routine"]): SaidRow | undefined {
    if (text.trim() === "") return undefined;
    try {
      mkdirSync(this.dir, { recursive: true });
      const row: SaidRow = { ...(routine ? { routine } : {}), ...(callId !== undefined ? { callId } : {}), turnId, at: at ?? new Date().toISOString(), conversation, kind, text,
        ...(root !== undefined ? { root } : {}), ...(files !== undefined && files.length > 0 ? { files } : {}) };
      appendLine(this.pathFor(agentId), JSON.stringify({ said: true, ...row }));
      const turns = this.saidRows(agentId);
      turns.set(turnId, [...(turns.get(turnId) ?? []), row]);
      return row;
    } catch (error) {
      this.onError(`heard record: what ${agentId} said in ${turnId} was not recorded (${error instanceof Error ? error.message : String(error)})`);
      return undefined;
    }
  }

  /** What the agent said in one turn, in order; empty for a turn from before this record. */
  saidIn(agentId: string, turnId: string): readonly SaidRow[] {
    return this.saidRows(agentId).get(turnId) ?? [];
  }

  private saidRows(agentId: string): Map<string, SaidRow[]> {
    const cached = this.saidCache.get(agentId);
    if (cached !== undefined) return cached;
    this.rows(agentId); // reads the file once, filling both
    const filled = this.saidCache.get(agentId) ?? new Map<string, SaidRow[]>();
    this.saidCache.set(agentId, filled);
    return filled;
  }
  constructor(private readonly dir: string, private readonly onError: (why: string) => void = () => {}) {}

  /** The messages a turn is about to start on. A failed write is reported and never holds the turn up. */
  note(agentId: string, conversation: string, messages: readonly InboundMessage[], isAgent: (id: string) => boolean): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      const rows = this.rows(agentId);
      for (const message of messages) {
        if (rows.has(message.id)) continue;
        const speaker = speakerOf(message, isAgent), root = message.work?.id ?? message.goal?.workId;
        const asked = speaker.by === "person" || speaker.by === "routine" || message.asked === true || root !== undefined;
        const row: HeardRow = { id: message.id, at: message.receivedAt, conversation, speaker, asked, ...(root !== undefined ? { root } : {}) };
        appendLine(this.pathFor(agentId), JSON.stringify(row));
        rows.set(row.id, row);
        this.spoke(agentId, row);
      }
    } catch (error) {
      this.onError(`heard record: ${messages.length} message(s) to ${agentId} were not recorded (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  /** What the host knew about one message, or undefined for a message from before this record. */
  get(agentId: string, id: string): HeardRow | undefined {
    return this.rows(agentId).get(id);
  }

  /**
   * When a person last spoke to this agent, or undefined when this record has no message of theirs
   * (INV-741). The speaker is the one the host wrote down when the turn took the message, so a
   * routine's prompt, a teammate, a webhook and a host notice are none of them this. With a
   * conversation, only what they wrote there (INV-1928).
   */
  lastPerson(agentId: string, conversation?: string): string | undefined {
    this.rows(agentId);
    return this.lastPersonAt.get(conversation === undefined ? agentId : `${agentId}\n${conversation}`);
  }

  private spoke(agentId: string, row: HeardRow): void {
    if (row.speaker?.by !== "person" || typeof row.at !== "string") return;
    for (const key of [agentId, `${agentId}\n${row.conversation}`]) {
      const last = this.lastPersonAt.get(key);
      if (last === undefined || row.at > last) this.lastPersonAt.set(key, row.at);
    }
  }

  private rows(agentId: string): Map<string, HeardRow> {
    let rows = this.cache.get(agentId);
    if (rows !== undefined) return rows;
    rows = new Map();
    const path = this.pathFor(agentId);
    if (existsSync(path)) for (const line of readFileSync(path, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        const row = JSON.parse(line) as HeardRow & { said?: true } & Partial<SaidRow>;
        if (row.said === true) {
          const turns = this.saidCache.get(agentId) ?? new Map<string, SaidRow[]>(); this.saidCache.set(agentId, turns);
          const said = row as unknown as SaidRow; turns.set(said.turnId, [...(turns.get(said.turnId) ?? []), said]);
        } else { rows.set(row.id, row); this.spoke(agentId, row); }
      } catch { /* a torn last line is the crash it records */ }
    }
    this.cache.set(agentId, rows);
    return rows;
  }

  private pathFor(agentId: string): string {
    return join(this.dir, `${agentId.replace(/[^\w-]/g, "_")}.jsonl`);
  }
}
