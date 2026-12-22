/**
 * A consent, once answered, as one line in the conversation it was asked in (INV-2385, docs/99 §6).
 *
 * In a chat product a card that is answered becomes its answer where it stood: "Approved · who · when".
 * Here the card waits at the end of the conversation, so its answer is a line in the thread at the time
 * it was given: what was allowed or refused (the words the card showed; the exact text on demand), for
 * how long, who answered and through which door. It is read from the gate's record (consent-record.ts),
 * so it survives a reload and every person who may read the conversation sees it. It grants nothing:
 * it is a line, not a card.
 *
 * Which conversation: the one holding the step that waited on it; a consent no step waited on (an
 * extension's confirmation, a draft) goes where its answer was taken back to, as approval-answer.ts does.
 */

import { MAIN_CONVERSATION } from "../agents/registry.ts";
import { consentRecordAt, decidedByPerson, type ConsentDecided } from "../host/consent-record.ts";
import { soleAdmin, type Principals } from "../host/principals.ts";
import type { ConsentBy, DisplayEntry } from "./transcript.ts";

export type ConsentLine = Extract<DisplayEntry, { kind: "consent" }>;
type People = Pick<Principals, "list" | "byId" | "resolve">;

/** The consent lines of one conversation, for whoever reads it (`viewer`: the reader's sign-in; none is the installation's operator). */
export function consentsIn(path: string, people: People) {
  const record = consentRecordAt(path);
  return (agentId: string, conversation: string, shown: readonly DisplayEntry[], viewer: string | undefined, allowed?: (row: ConsentDecided) => boolean): ConsentLine[] => {
    const steps = new Set(shown.flatMap(entry => entry.kind === "tools" ? entry.tools.flatMap(tool => tool.gate?.approvalId !== undefined ? [tool.gate.approvalId] : []) : []));
    const me = viewer === undefined ? soleAdmin(people.list()) : people.resolve(viewer).id;
    return record.of(agentId)
      .filter(row => (row.call ? steps.has(row.id) : (row.conversation ?? MAIN_CONVERSATION) === conversation))
      .filter(row => allowed?.(row) ?? true)
      .map(row => ({ kind: "consent" as const, id: row.id, at: row.at, decision: row.decision, detail: row.description, ...(row.action !== undefined ? { action: row.action } : {}),
        ...(row.phrase !== undefined ? { phrase: row.phrase } : {}), by: whoAnswered(row, people, me), ...(row.reason !== undefined ? { reason: row.reason } : {}),
        ...(row.local !== undefined ? { local: row.local } : {}), ...(row.note !== undefined ? { note: row.note } : {}) }));
  };
}

/** Who answered, as a reader is told: their name or "you", and the door, never an identity's raw id. */
export function whoAnswered(row: Pick<ConsentDecided, "by">, people: People, me: string | undefined): ConsentBy {
  if (!decidedByPerson(row.by)) return { door: "host" };
  const [who = "", where = ""] = row.by.split(" ");
  if (who.startsWith("channel:")) return { door: doorOf(who.slice("channel:".length)) }; // the chat's own account: nobody on the roster
  const id = who === "user" ? soleAdmin(people.list()) : who.slice("user:".length), 
    person = id === undefined ? undefined : people.byId(id); // a decision names who answered by roster id (auth.ts `deciderOf`)
  const door = where.startsWith("device:") ? "phone" : where.startsWith("token:") ? "app" : where.startsWith("channel:") ? doorOf(where.slice("channel:".length)) : "web";
  return { door, ...(person !== undefined ? { name: person.name } : {}), ...(person !== undefined && person.id === me ? { you: true as const } : {}) };
}

const doorOf = (identity: string): ConsentBy["door"] => {
  const kind = identity.split(":")[0]!.split("-")[0];
  return kind === "feishu" || kind === "dingtalk" || kind === "telegram" ? kind : "chat";
};
