import { appendOrg } from "./org-db.ts";
/**
 * The administration ledger (docs/111 §3, §7; INV-2298, INV-2313): `<home>/administration.jsonl`.
 *
 * One line per audit act, meaning an act that changes who may do what or reaches into somebody
 * else's box. It says who did it and at which role, what they did, to whom or to what, when, and
 * from where. It is written **before** the act takes effect. What a failed write does depends on what
 * the act does (docs/111 §7, INV-2337): an act that **grants** — gives somebody access, a credential,
 * a role, a setting — throws, and the caller refuses it (`admin-ledger-failed`), so a grant with no
 * line never happens; an act that **revokes** — signs somebody out, takes a sign-in or a role away,
 * removes a person, cuts a box off — takes effect anyway, because a member who filled the disk must
 * not thereby keep their access. Its line waits in memory and is written as soon as the file takes
 * writes again, with `recordedLate`; lines a restart lost are counted and said. It never
 * holds a credential, a secret's value or what is in a box: a thing is named (a person's roster id,
 * a box, a door, a key's name), never shown. It is append-only, never compacted, and `audit export`
 * carries it.
 *
 * Every Admin route that changes state writes here, through the request's own writer (`adminActor`),
 * or says in the architecture guard which other ledger holds its act or why it is not an audit act.
 */

import { closeSync, existsSync, openSync, readFileSync, writeSync } from "node:fs";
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
  agentId?: string;
  requestId?: string;
  connectionId?: string;
  phase?: "requested" | "completed";
  fileId?: string;
  box?: string;
  boxName?: string;
  /** The roster id the act was done to, when it is about one person. */
  person?: string;
  /** The name of what the act was done to: a door, a sign-in, a key's or a scope's name. Never a value. */
  subject?: string;
  /** What it was and what it became, where that is a name or a role (`driver` → `admin`). Never a value. */
  before?: string;
  after?: string;
  /** For a version rollback: the historical version whose snapshot was republished forward (INV-3394). */
  fromVersion?: string;
  /** The roster id the act takes something from, and the one it gives it to. */
  from?: string;
  to?: string;
  /** For a transfer the owner agreed to: who asked for it. */
  askedBy?: string;
  reason?: string;
  /** For an act on many things at once (a bulk disposal of work, INV-2366): the operation, and each thing by name. */
  operation?: string;
  items?: AdminItem[];
}

/** One of the things an act on many was done to: what it is, by name, what was to be done to it, and what came of it. */
export interface AdminItem {
  kind: string;
  title: string;
  action?: string;
  outcome?: string;
  detail?: string;
  box?: string;
  agent?: string;
}

/** Writes one act, durably. Throws when it cannot: refuse the act. */
export type WriteAdminAct = (act: AdminAct) => void;

export function administrationLedger(home: string, now: () => Date = () => new Date(), log?: (line: string) => void): WriteAdminAct {
  const book = auditLedgerAt(join(home, ADMINISTRATION_LEDGER), now, log);
  return act => book.append({ at: now().toISOString(), ...act, ...(act.reason !== undefined ? { reason: act.reason.slice(0, 300) } : {}) }, revokes(act));
}

const RANK: Record<string, number> = { viewer: 0, driver: 1, admin: 2 };

/**
 * The one list of acts that take access away (INV-2337). Everything else grants and fails closed. A role change revokes
 * when the role it ends at is lower than the one it started from.
 */
export const REVOKING_ACTS: ReadonlySet<string> = new Set(["people.undelegate", "people.sign-out", "people.sign-in-revoke", "people.remove",
  "handover.revoked", "box.revoke", "personal-box.sign-ins-cleared", "org-connector.secrets-migrated"]);

/** Whether an act takes access away, and so takes effect even when its line cannot be written yet. */
export function revokes(act: Pick<AdminAct, "act" | "before" | "after">): boolean {
  if (REVOKING_ACTS.has(act.act)) return true;
  return act.act === "people.role" && (RANK[act.after ?? ""] ?? 0) < (RANK[act.before ?? ""] ?? 0);
}

/** Why a ledger could not be written, as an Admin reads it: the disk full, read-only, not ours, or failing. */
export type LedgerFailure = "ENOSPC" | "EROFS" | "EACCES" | "EIO" | "other";

export interface LedgerStatus {
  /** Set while the file refuses writes: why, and since when. */
  failing?: { reason: LedgerFailure; since: string };
  /** Lines of acts that took effect and wait to be written. */
  pending: number;
  /** Lines a restart lost before they could be written, since this process started (from the reserve). */
  lost: number;
}

const RESERVE_BYTES = 512;
const RETRY_MS = 30_000;

function reasonOf(error: unknown): LedgerFailure {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOSPC" || code === "EROFS" || code === "EACCES" || code === "EIO" ? code : code === "EPERM" ? "EACCES" : "other";
}

/**
 * One append-only audit file and the lines it owes (INV-2337): `administration.jsonl` and `tokens.jsonl` write through
 * one each. A grant's line is written or the append throws. A revocation's line that cannot be written waits here, in
 * order, and is written with `recordedLate` before anything after it, tried again on every append and every thirty
 * seconds. How many wait is kept in `<file>.unwritten`, made at the first open while the disk has room and rewritten in
 * place (no new block is needed on a full disk), so a restart that loses them says how many, when it opens the file.
 */
export class AuditLedger {
  private readonly backlog: Record<string, unknown>[] = [];
  private failing: LedgerStatus["failing"];
  private lost = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly reserve: string;

  constructor(readonly path: string, private readonly now: () => Date = () => new Date(), private readonly log: (line: string) => void = () => {}) {
    this.reserve = `${path}.unwritten`;
    this.recoverReserve();
  }

  /** Appends one line. `revoking`: the act has happened or will; its line waits when it cannot be written now. */
  append(line: Record<string, unknown>, revoking: boolean): void {
    this.flush();
    if (this.backlog.length === 0) {
      try { const raw = JSON.stringify(line); if (!appendOrg(this.path, raw)) appendLineDurably(this.path, raw); return; }
      catch (error) { this.failed(error); }
    }
    if (!revoking) throw new Error(`${this.path} cannot be written (${this.failing?.reason ?? "other"}): the act is refused`);
    this.backlog.push(line);
    this.keepReserve();
    this.log(`audit: ${this.path} cannot be written (${this.failing?.reason}); ${this.backlog.length} line(s) wait to be written`);
    this.timer ??= setInterval(() => this.flush(), RETRY_MS);
    this.timer.unref?.();
  }

  /** Writes what waits, oldest first, each with when it was written; stops at the first that still cannot be. */
  flush(): void {
    while (this.backlog.length > 0) {
      try { const raw = JSON.stringify({ ...this.backlog[0], recordedLate: this.now().toISOString() }); if (!appendOrg(this.path, raw)) appendLineDurably(this.path, raw); }
      catch (error) { this.failed(error); return; }
      this.backlog.shift();
      this.keepReserve();
    }
    if (this.failing !== undefined) this.log(`audit: ${this.path} takes writes again; every waiting line is written`);
    this.failing = undefined;
    if (this.timer !== undefined) { clearInterval(this.timer); this.timer = undefined; }
  }

  status(): LedgerStatus {
    if (this.backlog.length > 0) this.flush();
    return { ...(this.failing !== undefined ? { failing: this.failing } : {}), pending: this.backlog.length, lost: this.lost };
  }

  private failed(error: unknown): void {
    this.failing ??= { reason: reasonOf(error), since: this.now().toISOString() };
  }

  /** Rewrites the reserve in place: how many lines wait, and since when. Best effort: a read-only disk takes nothing. */
  private keepReserve(): void {
    const text = JSON.stringify({ pending: this.backlog.length, since: this.backlog[0]?.at ?? null }).padEnd(RESERVE_BYTES, " ").slice(0, RESERVE_BYTES);
    try { const fd = openSync(this.reserve, "r+"); try { writeSync(fd, text, 0, "utf8"); } finally { closeSync(fd); } }
    catch { this.log(`audit: ${this.reserve} cannot be written either; ${this.backlog.length} waiting line(s) are lost if the server stops now`); }
  }

  /** At open: lines the last process could not write are lost; say how many, on the record, and make the reserve for next time. */
  private recoverReserve(): void {
    let waited: { pending?: number; since?: string | null } = {};
    try { waited = existsSync(this.reserve) ? JSON.parse(readFileSync(this.reserve, "utf8").trim() || "{}") as typeof waited : {}; } catch { waited = {}; }
    try {
      const fd = openSync(this.reserve, existsSync(this.reserve) ? "r+" : "w");
      try { writeSync(fd, JSON.stringify({ pending: 0, since: null }).padEnd(RESERVE_BYTES, " "), 0, "utf8"); } finally { closeSync(fd); }
    } catch { /* No reserve: the disk is full or read-only now; the first failure says so. */ }
    if ((waited.pending ?? 0) <= 0) return;
    this.lost = waited.pending!;
    this.log(`audit: ${this.lost} line(s) of ${this.path} from ${waited.since ?? "an unknown time"} were never written before the last restart: they are lost`);
    this.append({ at: this.now().toISOString(), act: "ledger.lost", count: this.lost, since: waited.since ?? null }, true);
  }
}

const ledgers = new Map<string, AuditLedger>();

/** The one AuditLedger for a file in this process: every writer of that file shares its order and what it owes. */
export function auditLedgerAt(path: string, now?: () => Date, log?: (line: string) => void): AuditLedger {
  let ledger = ledgers.get(path);
  if (ledger === undefined) { ledger = new AuditLedger(path, now, log); ledgers.set(path, ledger); }
  return ledger;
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

/** What the Admin page says about the audit files together: the first failure, and what waits and was lost in all of them. */
export function auditStatus(...books: AuditLedger[]): LedgerStatus {
  const each = books.map(book => book.status()), failing = each.find(status => status.failing !== undefined)?.failing;
  return { ...(failing !== undefined ? { failing } : {}), pending: each.reduce((n, status) => n + status.pending, 0), lost: each.reduce((n, status) => n + status.lost, 0) };
}
