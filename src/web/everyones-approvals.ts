/**
 * What everybody in an organisation has let their agents do without asking, and the website logins their sandboxes
 * hold: who has how many, and taking them away, one person or all of them.
 *
 * Settings → Supervision acts on the presser's own, an Admin's press included. This is the other half, in the admin
 * console's Supervision: an Admin's act on other people, which names them first. It reads counts and names only: never
 * what an approval was for, nor which site a login is to (docs/111 §2.1). Nobody's choice between "important actions"
 * and "every step" is touched: putting it back would make somebody's agents ask less than that person chose.
 *
 * Both take access away, so they take effect even when their line cannot be written yet (admin-ledger.ts `revokes`).
 */
import type { BoxEntry } from "../box/boxes.ts";
import type { Locale } from "../i18n/locale.ts";

/** Whose: a person's, a sandbox's own (a Team sandbox, or one kept after its person left), or nobody's that was written down. */
export interface ApprovalHolder {
  key: string;
  /** The person's or the sandbox's name; absent for what has no holder written down. */
  name?: string;
  /** A sandbox several people use. Absent on one kept after its person left. */
  team?: true;
  approvals: number;
  logins: number;
}

interface Grant { fingerprint: string; agentId: string; principalId?: string; personId?: string }
interface Session { boxId: string }

export interface EveryonesApprovalsDeps<S extends Session = Session> {
  locale: Locale;
  by: string;
  people(): readonly { id: string; name: string }[];
  boxes(): readonly BoxEntry[];
  boxOf(agentId: string): string | undefined;
  grants(): readonly Grant[];
  sessions(): readonly S[];
  revoke(fingerprint: string, by: string): boolean;
  clear(session: S): Promise<boolean>;
  /** Writes the ledger's line first; true when the act was refused and answered. */
  refused(act: { act: string; person?: string; box?: string; boxName?: string }): boolean;
}

const NOBODY = "nobody";

/** Whom an act's line names: the person, or the sandbox. */
function towards(row: ApprovalHolder): { person?: string; box?: string; boxName?: string } {
  const id = row.key.slice(row.key.indexOf(":") + 1);
  return row.key.startsWith("person:") ? { person: id } : row.key.startsWith("box:") ? { box: id, boxName: row.name } : {};
}

function holders<S extends Session>(deps: EveryonesApprovalsDeps<S>) {
  const people = deps.people(), boxes = deps.boxes(), known = new Set(people.map(person => person.id));
  const found = new Map<string, { row: ApprovalHolder; grants: Grant[]; sessions: S[] }>();
  const at = (key: string, row: Omit<ApprovalHolder, "key" | "approvals" | "logins">) => {
    const have = found.get(key) ?? { row: { key, ...row, approvals: 0, logins: 0 }, grants: [], sessions: [] };
    found.set(key, have);
    return have;
  };
  const person = (id: string) => at(`person:${id}`, { name: people.find(one => one.id === id)?.name ?? id });
  /** A sandbox of one person's is that person's; any other is its own. */
  const sandbox = (id: string | undefined) => {
    const box = boxes.find(one => one.id === id);
    if (box === undefined) return at(NOBODY, {});
    const owner = Array.isArray(box.members) && box.members.length === 1 ? box.members[0] : undefined;
    if (owner !== undefined && known.has(owner)) return person(owner);
    return at(`box:${box.id}`, { name: box.name, ...(box.members === "everyone" || box.members.length > 1 ? { team: true as const } : {}) });
  };
  for (const grant of deps.grants()) {
    const id = grant.personId ?? grant.principalId;
    const held = id !== undefined && known.has(id) ? person(id) : sandbox(deps.boxOf(grant.agentId));
    held.grants.push(grant); held.row.approvals++;
  }
  for (const session of deps.sessions()) {
    if (!boxes.some(box => box.id === session.boxId)) continue; // the sandbox is gone, and the login with it; only its record is left
    const held = sandbox(session.boxId);
    held.sessions.push(session); held.row.logins++;
  }
  return found;
}

/** Who holds any, people first and each by name. */
export function everyonesApprovals<S extends Session>(deps: EveryonesApprovalsDeps<S>): { holders: ApprovalHolder[] } {
  const rank = (key: string) => (key.startsWith("person:") ? 0 : key.startsWith("box:") ? 1 : 2);
  return { holders: [...holders(deps).values()].map(held => held.row)
    .sort((a, b) => rank(a.key) - rank(b.key) || (a.name ?? "").localeCompare(b.name ?? "", deps.locale)) };
}

/** The holders a page named; undefined when the body names none, so a press never reaches anybody it did not show. */
export function namedHolders(body: Record<string, unknown>): string[] | undefined {
  const keys = body.holders;
  return Array.isArray(keys) && keys.length > 0 && keys.length <= 5000 && keys.every(key => typeof key === "string") ? keys : undefined;
}

/** Takes the standing approvals of the holders named, each with its own line. Answers what the page shows next, and how many went. */
export function resetEveryones<S extends Session>(deps: EveryonesApprovalsDeps<S>, keys: readonly string[]): { status: number; body: unknown } | undefined {
  const found = holders(deps);
  let count = 0;
  for (const key of new Set(keys)) {
    const held = found.get(key);
    if (held === undefined || held.grants.length === 0) continue;
    if (deps.refused({ act: "permissions.reset-others", ...towards(held.row) })) return undefined;
    for (const grant of held.grants) if (deps.revoke(grant.fingerprint, deps.by)) count++;
  }
  return { status: 200, body: { ok: true, count, ...everyonesApprovals(deps) } };
}

/** Signs the sandboxes of the holders named out of every website. One that does not answer keeps its logins and is named. */
export async function clearEveryones<S extends Session>(deps: EveryonesApprovalsDeps<S>, keys: readonly string[]): Promise<{ status: number; body: unknown } | undefined> {
  const found = holders(deps), offline = new Set<string>();
  let count = 0;
  for (const key of new Set(keys)) {
    const held = found.get(key);
    if (held === undefined || held.sessions.length === 0) continue;
    if (deps.refused({ act: "permissions.clear-others", ...towards(held.row) })) return undefined;
    for (const session of held.sessions) {
      if (!offline.has(session.boxId) && await deps.clear(session)) count++;
      else offline.add(session.boxId);
    }
  }
  const names = deps.boxes().filter(box => offline.has(box.id)).map(box => box.name);
  return { status: 200, body: { ok: true, count, ...(offline.size ? { offline: names } : {}), ...everyonesApprovals(deps) } };
}
