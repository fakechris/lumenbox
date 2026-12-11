/**
 * What became of what waited on a person, once answered (INV-2707): `GET /inbox/receipts` and `GET /inbox/receipts/{id}`.
 *
 * An answered item leaves `GET /inbox`, and the answer's own `DecisionAck` is all a phone kept of it. The Mac's dock reads
 * what was decided from two records, and so does this: a task's history read as answers to its waits (person-word.ts
 * `settlementsOf`, whose newest is the card's line `receiptOf`), and the gate's record of every consent answered or ended
 * (consent-record.ts, which draws the conversation's consent lines). No receipt is written anywhere of its own: the change
 * ledger says only that one exists, by id, routed as the item was, which is the order `since` pages in — a number that only
 * rises, so a later answer is never slotted in front of a position already read (INV-2409).
 *
 * Seen by whoever reaches the agent the item was from, or the work it was on (reach.ts, as `/changes` routes an `inbox`
 * change), narrowed by a service token's view. The person's words — what they wrote, the files they handed, a refusal's
 * reason, the exact text a consent covered — only with `chat:read` and, for a service token, a view with conversation text.
 */

import { createHash } from "node:crypto";
import { handedFilesIn } from "../../channels/drop-files.ts";
import type { ConsentDecided } from "../../host/consent-record.ts";
import { settlementsOf, type ReceiptKind } from "../../host/person-word.ts";
import type { Task } from "../../host/tasks.ts";
import type { ConsentBy } from "../transcript.ts";
import type { ChangeLine } from "./change-ledger.ts";
import type { Call } from "./frame.ts";
import { refuse } from "./frame.ts";
import { apiTime } from "./times.ts";
import { sightOf } from "./visibility.ts";
import type { RECEIPT_OUTCOMES } from "./schema-receipts.ts";

/** What the receipts read beyond the board (mount.ts wires it): the gate's answered consents, and who an id in either record is. */
export interface ReceiptAccess {
  consents(): readonly ConsentDecided[];
  consentVisible?(row: ConsentDecided, person: NonNullable<Call["caller"]>["person"]): boolean;
  /** Who answered a consent, as the conversation's line names them for the reader `me` (consent-in-thread.ts `whoAnswered`). */
  whoAnswered(row: Pick<ConsentDecided, "by">, me: string): ConsentBy;
  /** The roster person a roster id or a chat identity is. */
  personOf(id: string): { id: string; name: string } | undefined;
}

type Outcome = (typeof RECEIPT_OUTCOMES)[number];

const WORK_OUTCOME: Record<ReceiptKind, Outcome> = { accepted: "done", returned: "returned", answered: "answered", dropped: "stopped", closed: "closed", lapsed: "lapsed" };
const CONSENT_OUTCOME: Record<ConsentDecided["decision"], Outcome> = { once: "allowed", session: "allowed", always: "allowed", refused: "denied", expired: "expired", withdrawn: "withdrawn" };

/** One answer, as both records give it, with how it is routed: before it is cut to what a caller may read. */
export interface Answered {
  id: string;
  itemId: string;
  kind: "approval" | "review" | "question";
  outcome: Outcome;
  at: string;
  agentId?: string;
  workId?: string;
  requester?: string;
  title?: string;
  /** The person's words as recorded: the note with any files handed in it. */
  said?: string;
  by: { raw: string; host?: true };
  consent?: ConsentDecided;
}

/** A receipt's id: opaque to a client, the same for the same answer on every read and after a restart. */
export const receiptIdOf = (key: string): string => `rc_${createHash("sha256").update(key).digest("base64url").slice(0, 22)}`;

/** Every answer the two records hold, oldest first. `isAgent`: whether an id in a task's history is an agent's. */
export function answeredOf(tasks: readonly Task[], consents: readonly ConsentDecided[], isAgent: (id: string) => boolean): Answered[] {
  const found: Answered[] = [];
  for (const task of tasks) {
    for (const { receipt, waited } of settlementsOf(task, isAgent)) {
      const itemId = waited === "review" ? `review:${task.id}` : task.assigneeId !== undefined ? `question:task:${task.id}` : `question:${task.id}`;
      found.push({
        id: receiptIdOf(`work\n${task.id}\n${receipt.at}\n${receipt.by}`), itemId, kind: waited === "review" ? "review" : "question", outcome: WORK_OUTCOME[receipt.what], at: receipt.at,
        ...(task.assigneeId !== undefined ? { agentId: task.assigneeId } : {}), workId: task.id, requester: task.requester, title: receipt.title,
        ...(receipt.text !== undefined ? { said: receipt.text } : {}), by: { raw: receipt.by, ...(receipt.what === "closed" || receipt.what === "lapsed" ? { host: true as const } : {}) },
      });
    }
  }
  for (const row of consents) {
    found.push({ id: receiptIdOf(`approval\n${row.id}`), itemId: `approval:${row.id}`, kind: "approval", outcome: CONSENT_OUTCOME[row.decision], at: row.at, agentId: row.agentId, by: { raw: row.by }, consent: row });
  }
  return found.sort((a, b) => a.at.localeCompare(b.at));
}

/** The change record that says a receipt exists, routed as its item was: the agent, the work and who asked. Never its words. */
export const receiptLine = (answered: Answered): Omit<ChangeLine, "seq" | "at"> => ({
  type: "receipt", id: answered.id, op: "upsert",
  ...(answered.agentId !== undefined ? { assigneeId: answered.agentId } : {}), ...(answered.requester !== undefined ? { requester: answered.requester } : {}),
  ...(answered.workId !== undefined ? { workId: answered.workId } : {}),
});

/** The receipts not yet in the ledger (`known`: the ids it holds), oldest first; none older than `horizon`, which the ledger has let go of. */
export function receiptChanges(known: ReadonlySet<string>, answered: readonly Answered[], horizon: number) {
  return answered.filter(entry => !known.has(entry.id) && Date.parse(entry.at) >= horizon).map(receiptLine);
}

/**
 * The door a work's answer came through, where its record says: only the page's own writer (`web`, `web:<session>`). A person's id
 * or chat identity names who, not where — the page writes the identity a person signed in with, which is also what a chat
 * writes — so no door is claimed for it.
 */
const doorOfWriter = (by: string): "web" | undefined => (by === "web" || by.startsWith("web:") ? "web" : undefined);

/** Who answered, for this caller: the host, an agent, or a person by name and the door they came through. */
function byFor(call: Call, entry: Answered, receipts: ReceiptAccess) {
  const me = call.caller!.person.id;
  if (entry.consent !== undefined) {
    const who = receipts.whoAnswered(entry.consent, me);
    if (who.door === "host") return { kind: "host", door: "host" };
    const device = / device:(\S+)/.exec(entry.consent.by)?.[1];
    return { kind: "person", door: who.door, ...(who.name !== undefined ? { name: who.name } : {}), ...(who.you ? { you: true, ...(device !== undefined ? { deviceId: device } : {}) } : {}) };
  }
  if (entry.by.host) return { kind: "host", door: "host" };
  const actor = call.deps.world.actor(entry.by.raw);
  if (actor?.kind === "agent") return { kind: "agent", agentId: entry.by.raw, name: actor.name };
  const person = receipts.personOf(entry.by.raw), door = doorOfWriter(entry.by.raw);
  return { kind: "person", ...(door !== undefined ? { door } : {}), ...(person !== undefined ? { name: person.name, ...(person.id === me ? { you: true } : {}) } : {}) };
}

/** The resource, built field by field for this caller. */
function resourceOf(call: Call, entry: Answered, receipts: ReceiptAccess, words: boolean) {
  const handed = words && entry.said !== undefined ? handedFilesIn(entry.said) : undefined;
  const files = handed?.files.map(file => ({ name: file.name, ...(file.mimeType !== undefined ? { mimeType: file.mimeType, sizeBytes: file.sizeBytes } : {}) })) ?? [];
  const agentName = entry.agentId === undefined ? undefined : call.deps.world.actor(entry.agentId)?.name;
  const consent = entry.consent;
  return {
    id: entry.id, itemId: entry.itemId, kind: entry.kind, outcome: entry.outcome, at: apiTime(entry.at), by: byFor(call, entry, receipts),
    ...(entry.agentId !== undefined ? { agentId: entry.agentId } : {}), ...(agentName !== undefined ? { agentName } : {}), ...(entry.workId !== undefined ? { workId: entry.workId } : {}),
    ...(entry.title !== undefined ? { title: entry.title } : {}), ...(handed !== undefined && handed.text !== "" ? { text: handed.text } : {}), ...(files.length > 0 ? { files } : {}),
    ...(consent !== undefined ? {
      approval: {
        id: consent.id, decision: consent.decision, ...(consent.action !== undefined ? { action: consent.action } : {}),
        ...(words ? { detail: consent.description, ...(consent.reason !== undefined ? { reason: consent.reason } : {}) } : {}),
      },
    } : {}),
  };
}

/** The answers as they stand now, by id, and the caller's sight of them. */
async function readable(call: Call) {
  const receipts = call.deps.receipts;
  // What changed, brought up to date first: an answer given a moment ago is in the ledger before it is read.
  await call.deps.decisions.noteInbox();
  const isAgent = (id: string) => call.deps.world.actor(id)?.kind === "agent";
  const byId = new Map(answeredOf(call.deps.world.tasks(), receipts?.consents() ?? [], isAgent).map(entry => [entry.id, entry]));
  const sight = sightOf(call);
  const words = sight.text && call.caller!.credential.scopes.includes("chat:read");
  const visible = (entry: Answered) => sight.change(receiptLine(entry)) && (entry.consent === undefined || (receipts?.consentVisible?.(entry.consent, call.caller!.person) ?? true));
  return { receipts, byId, visible, words };
}

export async function listInboxReceipts(call: Call) {
  const { receipts, byId, visible, words } = await readable(call);
  const { changes } = call.deps.world;
  const since = typeof call.params.since === "number" ? call.params.since : 0;
  const limit = typeof call.params.limit === "number" ? call.params.limit : 50;
  // From another installation's history: nothing is listed, and the client goes on from here.
  if (since > changes.latest) return { items: [], durableSeq: changes.latest, hasMore: false, reset: true };
  const found = changes.after(Math.max(since, changes.floor));
  const lines = found.reset ? [] : found.lines;
  const items: ReturnType<typeof resourceOf>[] = [];
  let scanned = 0;
  for (const line of lines) {
    if (items.length >= limit) break;
    scanned += 1;
    const entry = line.type === "receipt" ? byId.get(line.id) : undefined;
    if (entry !== undefined && receipts !== undefined && visible(entry)) items.push(resourceOf(call, entry, receipts, words));
  }
  const durableSeq = scanned === 0 ? Math.max(since, changes.floor) : lines[scanned - 1]!.seq;
  return { items, durableSeq, hasMore: scanned < lines.length, reset: since < changes.floor };
}

export async function getInboxReceipt(call: Call) {
  const { receipts, byId, visible, words } = await readable(call);
  const entry = byId.get(String(call.params.id));
  // One the caller may not see answers as one that does not exist.
  if (entry === undefined || receipts === undefined || !visible(entry)) return refuse("api-not-found");
  return resourceOf(call, entry, receipts, words);
}
