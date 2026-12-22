/**
 * What a person allowed or refused, read back from the gate's own record (INV-2385).
 *
 * A consent card asked, a person answered, and the card went: nothing in the conversation said what had
 * been allowed, for how long, by whom. When the agent later spoke of "the step you approved", the step
 * could not be found. The answer was never lost — `policy.jsonl` holds the request and its answer, and
 * is the record an audit reads — so the conversation reads it from there too, and the line it draws is
 * there after a reload and for everyone who may read that conversation.
 *
 * Read incrementally: the file is append-only between restarts and holds a row for every checked call,
 * so each read takes only what was written since the last, and only the consent rows are parsed.
 */

import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { PolicyEvent } from "./policy.ts";
import type { Phrase } from "./activity-phrase.ts";

/** How a consent ended: allowed at a scope, refused by somebody, or ended by the host with nobody's answer. */
export type ConsentDecision = "once" | "session" | "always" | "refused" | "expired" | "withdrawn";

export interface ConsentDecided {
  id: string;
  agentId: string;
  principalId?: string; personId?: string;
  returnTo?: import("../agents/work-attention.ts").WorkReturn;
  /** The action as the card showed it: the exact text the consent covered. */
  description: string;
  action?: string;
  /** The card's one sentence, in both languages (INV-2398); a request recorded before it has none. */
  phrase?: Phrase;
  askedAt: string;
  /** The conversation the answer was taken back to, when the request carried one (approval-answer.ts). */
  conversation?: string;
  /** A tool step in a transcript waited on it: the line belongs where that step is. */
  call: boolean;
  decision: ConsentDecision;
  /** Who answered, as the gate names them (auth.ts `deciderOf`): `user:<id>[ device:… | channel:…]`, `channel:<identity>`, or the host. */
  by: string;
  at: string;
  /** What the person said when refusing. Never the host's own reason, which is written for the model. */
  reason?: string;
  /** A card about this computer (INV-2394): its kind, so the line can say what came of it; and what did (a folder's name). */
  local?: { kind: string };
  note?: string;
}

type Asked = Extract<PolicyEvent, { kind: "approval-requested" }>;

/** Who decides is a person through a door, or the host (`host`, `work-control`, `delegated-consent`, …). */
export const decidedByPerson = (by: string): boolean => by === "user" || by.startsWith("user:") || by.startsWith("channel:");

const readers = new Map<string, ConsentRecord>();

/** The one reader of a gate's record at `path`: the conversation's lines and `/api/v1`'s receipts read the same rows, parsed once. */
export function consentRecordAt(path: string): ConsentRecord {
  let reader = readers.get(path);
  if (reader === undefined) { reader = new ConsentRecord(path); readers.set(path, reader); }
  return reader;
}

export class ConsentRecord {
  private offset = 0;
  private readonly asked = new Map<string, Asked>();
  private readonly called = new Set<string>();
  private readonly decided = new Map<string, ConsentDecided>();

  constructor(private readonly path: string) {}

  /** Every consent of one agent that has been answered or ended, oldest answer first. */
  of(agentId: string): ConsentDecided[] {
    return this.all().filter(row => row.agentId === agentId);
  }

  /** Every consent answered or ended, of every agent, oldest answer first: the receipts `/api/v1` lists (INV-2707). */
  all(): ConsentDecided[] {
    this.catchUp();
    return [...this.decided.values()].map(row => ({ ...row, call: this.called.has(row.id) })).sort((a, b) => a.at.localeCompare(b.at));
  }

  private catchUp(): void {
    let size: number;
    try { size = statSync(this.path).size; } catch { return; }
    // Shorter than what was read: the gate compacted it when it started. Read it again from the top.
    if (size < this.offset) { this.offset = 0; this.asked.clear(); this.called.clear(); this.decided.clear(); }
    if (size === this.offset) return;
    const buffer = Buffer.alloc(size - this.offset), fd = openSync(this.path, "r");
    try { readSync(fd, buffer, 0, buffer.length, this.offset); } finally { closeSync(fd); }
    const text = buffer.toString("utf8"), end = text.lastIndexOf("\n");
    if (end < 0) return; // a line still being written: taken next time, whole
    this.offset += Buffer.byteLength(text.slice(0, end + 1));
    for (const line of text.slice(0, end).split("\n")) if (line.includes("\"approval")) this.note(line);
  }

  private note(line: string): void {
    let event: PolicyEvent;
    try { event = JSON.parse(line) as PolicyEvent; } catch { return; }
    if (event.kind === "checked") { if (event.gate?.approvalId !== undefined) this.called.add(event.gate.approvalId); return; }
    if (event.kind === "approval-requested") { this.asked.set(event.id, event); return; }
    const decision = decisionOf(event);
    if (decision === undefined || !("by" in event) || !("id" in event)) return;
    const asked = this.asked.get(event.id);
    // A standing grant compaction wrote back is the same answer again; one whose request left the live file cannot be described.
    if (asked === undefined || event.by === "compaction" || this.decided.has(event.id)) return;
    const reason = "reason" in event && decision === "refused" ? event.reason?.trim() : undefined;
    const note = event.kind === "approval-granted" ? event.note : undefined, local = asked.local !== undefined ? { local: { kind: asked.local.kind } } : {};
    this.decided.set(event.id, {
      id: event.id, agentId: asked.agentId, description: asked.description, ...(asked.action !== undefined ? { action: asked.action } : {}), ...(asked.phrase !== undefined ? { phrase: asked.phrase } : {}), askedAt: asked.at,
      ...(asked.returnTo !== undefined ? { conversation: asked.returnTo.conversation } : {}), call: false, decision, by: event.by, at: event.at, ...(reason ? { reason } : {}), ...local, ...(note !== undefined ? { note } : {}),
      ...(asked.principalId !== undefined ? { principalId: asked.principalId } : {}), ...(asked.personId !== undefined ? { personId: asked.personId } : {}),
      ...(asked.returnTo !== undefined ? { returnTo: asked.returnTo } : {}),
    });
  }
}

/** The answer a row records, or undefined for a row that is no answer. */
function decisionOf(event: PolicyEvent): ConsentDecision | undefined {
  if (event.kind === "approval-granted") return "once";
  if (event.kind === "approval-granted-session") return "session";
  if (event.kind === "approval-granted-always") return "always";
  if (event.kind === "approval-withdrawn") return "withdrawn"; // said by the row itself (INV-2849); the readings below are for rows written before it
  if (event.kind !== "approval-denied" && event.kind !== "approval-expired") return undefined;
  if (/work cancelled/i.test(event.reason ?? "")) return "withdrawn"; // the work it was for was stopped: nobody refused the step
  if (decidedByPerson(event.by)) return "refused";
  // The host ends a consent when nobody answered in time (approval-wait.ts, delegated-consent.ts), or when nothing waits on it any more.
  return /\bwaited\b|\bin time\b/.test(event.reason ?? "") ? "expired" : "withdrawn";
}
