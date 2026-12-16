/**
 * Receipts for what the host sends into a chat (INV-1460): one per message, under an id that
 * is the same for the same message, so a send can be tried again without being sent twice.
 *
 * Inbound has an ingress ledger — every message's arrival and fate — and outbound had nothing:
 * a vendor timeout after a successful send looked exactly like a failed send, so the Feishu
 * door refused to retry at all, and one network blink was one answer lost. The deliveries
 * ledger knows an *answer* is owed; this knows whether a *message* went.
 *
 * Append-only and replayed, like the other ledgers here: `open` carries the text (it is what
 * a retry after a restart needs), `sent`, `failed` and `dropped` settle or count against it.
 * Only pending receipts keep their text once compacted. Keep terminal evidence until its
 * owner has recorded it. A sent message's words are the
 * transcript's business. Dropped is a verdict, never a timeout: the door said the conversation
 * cannot take it, so no retry will change the answer.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { appendLineDurably, type LedgerKind } from "./jsonl.ts";

export const LEDGER_KIND: LedgerKind = "queue";

/** Tries before a pending message becomes a problem for a person, and the backoff between them. */
export const OUTBOX_MAX_ATTEMPTS = 3;
export const OUTBOX_BACKOFF_MS = { first: 5_000, cap: 300_000 } as const;

export interface Receipt {
  incident?: true;
  id: string;
  chatKey: string;
  /** The purpose as `describePurpose` words it; the gate already judged it. */
  purpose: string;
  routine?: import("./routine-outbound.ts").RoutineDelivery;
  help?: { id: string; person: string };
  text: string;
  status: "pending" | "sent" | "dropped";
  attempts: number;
  uncertain?: boolean;
  lastError?: string;
  /** The message id the door returned, when it returns one. */
  sentId?: string;
  reason?: string;
  at: string;
}

type Line =
  | { event: "dispatch" | "release"; id: string; at: string }
  | { event: "open"; receipt: Omit<Receipt, "status" | "attempts"> }
  | { event: "sent"; id: string; sentId?: string; at: string }
  | { event: "failed"; certain?: true; id: string; error: string; at: string }
  | { event: "dropped"; certain?: true; id: string; reason: string; at: string };

/**
 * The id a message is sent under: the chat, the purpose and the words. A notice adds the day,
 * because the same digest tomorrow is a new message while the same digest retried is not.
 */
export function outboundId(chatKey: string, purpose: string, text: string, day?: string): string {
  return createHash("sha256").update([chatKey, purpose, text, day ?? ""].join("\u0000")).digest("hex").slice(0, 16);
}

/** How long to wait before attempt `n + 1`, after `n` failures: 5 s doubling to 5 min. */
export function retryDelayMs(failures: number): number {
  return Math.min(OUTBOX_BACKOFF_MS.first * 2 ** Math.max(0, failures - 1), OUTBOX_BACKOFF_MS.cap);
}

/** Only a transport that knows the whole message was rejected may authorize replay. */
export class NotDelivered extends Error {
  constructor(message: string, readonly permanent = false) { super(message); }
}

const COMPACT_AT = 500;

export class Outbox {
  private settled = 0;

  constructor(private readonly path: string, private readonly now: () => Date = () => new Date(),
    private readonly unresolved?: () => ReadonlySet<string>) {
    mkdirSync(dirname(path), { recursive: true });
  }

  /** Notes the message before it goes; `duplicate` when this id was already sent or is still on its way. */
  enqueue(receipt: Pick<Receipt, "id" | "chatKey" | "purpose" | "text" | "routine" | "help" | "incident">): "queued" | "duplicate" {
    if (this.replay().has(receipt.id)) return "duplicate";
    this.append({ event: "open", receipt: { ...receipt, uncertain: false, at: this.now().toISOString() } });
    return "queued";
  }

  /** Compare and append immediately before crossing the transport boundary. */
  dispatch(id: string): boolean {
    const row = this.get(id);
    if (!row || row.status !== "pending" || row.uncertain !== false) return false;
    this.append({ event: "dispatch", id, at: this.now().toISOString() });
    return true;
  }

  /** Called only for the exact reply a person explicitly selected for recovery. */
  release(id: string): void {
    const row = this.get(id);
    if (row?.status === "pending" && row.uncertain && !row.incident)
      this.append({ event: "release", id, at: this.now().toISOString() });
  }

  sent(id: string, sentId?: string): void {
    this.append({ event: "sent", id, ...(sentId !== undefined ? { sentId } : {}), at: this.now().toISOString() });
    this.settle();
  }

  failed(id: string, error: string, proof: "rejected" | "unknown"): void {
    this.append({ event: "failed", ...(proof === "rejected" ? { certain: true } : {}), id, error: error.slice(0, 300), at: this.now().toISOString() });
  }

  dropped(id: string, reason: string, proof?: "rejected"): void {
    this.append({ event: "dropped", ...(proof ? { certain: true } : {}), id, reason: reason.slice(0, 300), at: this.now().toISOString() });
    this.settle();
  }

  get(id: string): Receipt | undefined { return this.replay().get(id); }

  /** Snapshot for recovery: a settled transport may still have an unclosed reply debt. */
  entries(): Receipt[] { return [...this.replay().values()]; }

  /** Still on its way, with the text a retry needs. */
  pending(): Receipt[] {
    return [...this.replay().values()].filter(receipt => receipt.status === "pending");
  }

  /** Pending and past the attempt limit: a person's problem now, not a timer's. */
  problems(): Receipt[] {
    return this.pending().filter(receipt => receipt.uncertain || receipt.attempts >= OUTBOX_MAX_ATTEMPTS);
  }

  private replay(): Map<string, Receipt> {
    const receipts = new Map<string, Receipt>();
    if (!existsSync(this.path)) return receipts;
    for (const line of readFileSync(this.path, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      let record: Line;
      try {
        record = JSON.parse(line) as Line;
      } catch {
        // Damage could have hidden a dispatch. Do not infer non-delivery from its absence.
        for (const row of receipts.values()) if (row.incident && row.status === "pending") row.uncertain = true;
        continue;
      }
      if (record.event === "open") {
        receipts.set(record.receipt.id, { ...record.receipt, uncertain: record.receipt.uncertain !== false, status: "pending", attempts: 0 });
        continue;
      }
      const receipt = receipts.get(record.id);
      if (receipt === undefined) continue;
      if (receipt.status !== "pending") continue;
      if (record.event === "dispatch") receipt.uncertain = true;
      else if (record.event === "release") receipt.uncertain = false;
      else if (record.event === "sent") Object.assign(receipt, { uncertain: false, status: "sent", ...(record.sentId !== undefined ? { sentId: record.sentId } : {}), text: "" });
      else if (record.event === "failed") Object.assign(receipt, { uncertain: !record.certain, attempts: receipt.attempts + 1, lastError: record.error });
      else if (record.event === "dropped") Object.assign(receipt, { ...(record.certain ? { uncertain: false } : {}), status: "dropped", reason: record.reason, text: "" });
    }
    return receipts;
  }

  private append(line: Line): void {
    appendLineDurably(this.path, JSON.stringify(line));
  }

  private settle(): void {
    this.settled += 1;
    if (this.settled < COMPACT_AT) return;
    // A sender can finish before the owner journals its result. Preserve those
    // terminal receipts without their text until the owner has consumed them.
    const pins = this.unresolved?.();
    const kept = this.entries().flatMap(receipt => {
      if (receipt.status !== "pending" && !pins?.has(receipt.id)) return [];
      const { id, at } = receipt;
      const lines = [JSON.stringify({ event: "open", receipt: { uncertain: receipt.uncertain, id, chatKey: receipt.chatKey, purpose: receipt.purpose, text: receipt.text, at,
        ...(receipt.incident ? { incident: true } : {}), ...(receipt.routine ? { routine: receipt.routine } : {}), ...(receipt.help ? { help: receipt.help } : {}) } })];
      if (receipt.status === "sent") lines.push(JSON.stringify({ event: "sent", id, at, sentId: receipt.sentId }));
      else if (receipt.status === "dropped") lines.push(JSON.stringify({ event: "dropped", id, at, reason: receipt.reason }));
      else for (let i = 0; i < receipt.attempts; i++)
        lines.push(JSON.stringify({ event: "failed", certain: !receipt.uncertain, id, error: receipt.lastError ?? "", at }));
      return lines;
    });
    const temporary = `${this.path}.tmp`;
    writeFileSync(temporary, kept.map(line => `${line}\n`).join(""), { mode: 0o600, flush: true });
    renameSync(temporary, this.path);
    this.settled = 0;
  }
}
