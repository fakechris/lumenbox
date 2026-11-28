/**
 * Every credential this installation hands out or takes back, on the record (docs/106 §5 R8, INV-2204).
 *
 * `<home>/tokens.jsonl`, one line per event, appended and never rewritten: a side-door token minted
 * for a person (the watchdog's, the supervisor's, `agentbox mcp`'s, one made in Settings) or revoked
 * — by its holder, by an Admin, by a directory sync or a removal that took the person's access —, a
 * client API token (personal or service, docs/106 §4.3) minted or revoked the same ways, and
 * a box's token rotated, and a device (docs/106 §4.3, INV-2214) signed in, its refresh token rotated, a
 * pairing code shown for it, or the device ended — by its person, an Admin, a directory sync, or because
 * a spent refresh token came back (`refresh-reuse`, which ends the whole family). A token minted from a
 * page session names when that person signed in (`signedInAt`, INV-2318). Who did it and for whom,
 * never the token or its hash. `audit export` includes the file.
 *
 * Sign-ins are in `sign-ins.jsonl` (sign-in-limits.ts), desktop sessions in
 * `desktop-sessions.jsonl` (desktop-streams.ts), decisions on approvals in `policy.jsonl`.
 */
import { appendLine, appendLineDurably } from "../host/jsonl.ts";
import type { ClientTokenKind, Scope, ServiceView } from "./client-api/schema.ts";

export const TOKENS_LEDGER = "tokens.jsonl";

export type TokenRecord =
  | { at: string; event: "minted"; kind: "side-door"; for: string; label: string; via: "sign-in" | "person"; by: string; signedInAt?: string }
  | { at: string; event: "revoked"; kind: "side-door"; for: string; label: string; by: string; reason: "revoked" | "access-ended" }
  // A client API token (INV-2213): personal or service, named by its public id; a service token's view as minted.
  | { at: string; event: "minted"; kind: ClientTokenKind; id: string; for: string; label: string; scopes: Scope[]; expiresAt: string; view?: ServiceView; by: string; signedInAt?: string }
  | { at: string; event: "revoked"; kind: ClientTokenKind; id: string; for: string; label: string; by: string; reason: "revoked" | "access-ended" }
  // A device (INV-2214): `id` is the device, `family` its sign-in's refresh-token family; `expiresAt` is when the family ends.
  | { at: string; event: "minted"; kind: "device"; id: string; for: string; label: string; scopes: Scope[]; expiresAt: string; method: "oauth" | "pairing"; provider?: string; family: string; by: string; signedInAt?: string }
  | { at: string; event: "rotated"; kind: "device"; id: string; for: string; family: string; by: string }
  | { at: string; event: "revoked"; kind: "device"; id: string; for: string; label: string; family: string; by: string; reason: "removed" | "signed-out" | "access-ended" | "refresh-reuse" }
  | { at: string; event: "pairing-shown"; kind: "device"; for: string; by: string; expiresAt: string; signedInAt?: string }
  // An invite (redeemed, a sign-in) and a box's connection code: credentials too, made only after a recent sign-in (INV-2214). Never the code.
  | { at: string; event: "minted"; kind: "invite"; for?: string; role: string; expiresAt: string; by: string; signedInAt?: string }
  | { at: string; event: "minted"; kind: "connect-code"; expiresAt: string; by: string; signedInAt?: string }
  | { at: string; event: "rotated"; kind: "box"; box: string; boxName: string; by: string; confirmed: boolean; overlapUntil?: string }
  // A webhook's secret (INV-2313): rotated, its line first; the previous one revoked. Named by the hook's id and slug, never the secret.
  | { at: string; event: "rotated"; kind: "webhook"; id: string; label: string; by: string }
  | { at: string; event: "revoked"; kind: "webhook"; id: string; label: string; by: string; reason: "revoked" }
  // A node's credential (INV-2313): enrolled, its line first; revoked, with the boxes it cut off.
  | { at: string; event: "minted"; kind: "node"; label: string; by: string }
  | { at: string; event: "revoked"; kind: "node"; label: string; by: string; boxes: string[] }
  | { at: string; event: "rotation-refused"; kind: "box"; box: string; boxName: string; by: string; reason: string };

/** Appends to `<home>/tokens.jsonl`; a failed write is said, not thrown: a full disk must not undo a revocation. */
export function tokenLedger(path: string, log: (line: string) => void): (record: TokenRecord) => void {
  return record => {
    try { appendLine(path, JSON.stringify(record)); } catch (error) { log(`tokens: could not record a ${record.event} ${record.kind} token: ${error instanceof Error ? error.message : String(error)}`); }
  };
}

/**
 * Appends one record durably and throws when it cannot: for a credential an Admin is about to make, which is then not
 * made (docs/111 §7, INV-2313). A revocation keeps `tokenLedger`'s said-not-thrown write: refusing it would keep the credential alive.
 */
export function appendTokenRecord(path: string, record: TokenRecord): void {
  appendLineDurably(path, JSON.stringify(record));
}
