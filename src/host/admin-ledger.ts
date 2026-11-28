/**
 * The administration ledger (docs/111 §3, §7; INV-2298, INV-2313): `<home>/administration.jsonl`.
 *
 * One line per audit act, meaning an act that changes who may do what or reaches into somebody
 * else's box. It says who did it and at which role, what they did, to whom or to what, when, and
 * from where. It is written **before** the act takes effect, and a write that fails throws: the
 * caller refuses the act (`admin-ledger-failed`), so an act with no line never happens. It never
 * holds a credential, a secret's value or what is in a box: a thing is named (a person's roster id,
 * a box, a door, a key's name), never shown. It is append-only, never compacted, and `audit export`
 * carries it.
 *
 * Every Admin route that changes state writes here, through the request's own writer (`adminActor`),
 * or says in the architecture guard which other ledger holds its act or why it is not an audit act.
 */

import { join } from "node:path";
import { appendLineDurably } from "./jsonl.ts";
import type { Role } from "./principals.ts";

export const ADMINISTRATION_LEDGER = "administration.jsonl";

/** Who acted and from where: filled once per request by the server, never by a route. */
export interface AdminActor {
  /** A roster id, or `operator` for the installation's own credential. */
  by: string;
  /** The role the actor held when they acted. */
  role?: Role;
  /** Where the request came from (sign-in-limits.ts `clientAddress`), and the connection's own end when it differs. */
  address?: string;
  peer?: string;
  /** The door the actor's session signed in through (`web`, `dingtalk`, `gateway`), and the device for a client's credential. */
  door?: string;
  device?: string;
}

export interface AdminAct extends Partial<AdminActor> {
  /** What was done, as `<area>.<verb>`: `personal-box.transfer`, `people.role`. */
  act: string;
  box?: string;
  boxName?: string;
  /** The roster id the act was done to, when it is about one person. */
  person?: string;
  /** The name of what the act was done to: a door, a sign-in, a key's or a scope's name. Never a value. */
  subject?: string;
  /** What it was and what it became, where that is a name or a role (`driver` → `admin`). Never a value. */
  before?: string;
  after?: string;
  /** The roster id the act takes something from, and the one it gives it to. */
  from?: string;
  to?: string;
  /** For a transfer the owner agreed to: who asked for it. */
  askedBy?: string;
  reason?: string;
}

/** Writes one act, durably. Throws when it cannot: refuse the act. */
export type WriteAdminAct = (act: AdminAct) => void;

export function administrationLedger(home: string, now: () => Date = () => new Date()): WriteAdminAct {
  const path = join(home, ADMINISTRATION_LEDGER);
  return act => appendLineDurably(path, JSON.stringify({ at: now().toISOString(), ...act, ...(act.reason !== undefined ? { reason: act.reason.slice(0, 300) } : {}) }));
}

/**
 * The ledger as one request writes it: who is acting and from where come from the request, so a
 * route names only what it did. A field the act sets itself wins (a member answering a hand-over is
 * the `by` of their own answer).
 */
export function adminActor(write: WriteAdminAct, actor: () => AdminActor): WriteAdminAct {
  return act => write({ ...actor(), ...act });
}

/** Writes every act, or none of the state changes may follow: false when a line could not be written. */
export function recorded(write: WriteAdminAct, ...acts: AdminAct[]): boolean {
  try { for (const act of acts) write(act); return true; }
  catch { return false; }
}
