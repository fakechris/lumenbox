/**
 * Who a turn runs for (INV-3375, INV-3420). Three questions, three facts, and no lookup here answers two of them:
 *   - who is signed in now: the roster's current binding of a sign-in (`Principals.signedIn`), asked by a door of the
 *     request in front of it;
 *   - whose a record is: the roster id written on it when it was made (`Principals.byId`), whoever holds any sign-in today;
 *   - whether that person may do it now: their role and what they are let into, as things stand.
 * `caller.userId` is the name a message came under (`web:ada`, a door's id); `caller.personId` is the roster id its door
 * found for it, once, when the message was admitted. What is the person's is read by `personId`; what is the sign-in's
 * (a chat a card is sent to) keeps `userId`. Nothing downstream looks the name up again: by then it may be somebody else's.
 */

import { HARNESS_ACTORS } from "./task-actors.ts";
import type { MemberStamp, OrgCaller } from "./org-reads.ts";
import { mayEnterBox } from "../box/membership.ts";
import { roleAtLeast, type Principals } from "./principals.ts";
import type { BoxEntry } from "../box/boxes.ts";

type Caller = { userId?: string | undefined; personId?: string | undefined } | undefined;

/**
 * The caller of a turn: the name its message came under and the roster person its door found for it (INV-3378), which
 * stands for the whole turn and what follows it. A message with none is a contact's, a peer's or an unlisted caller's.
 */
export function turnCaller(userId: string, orgReader: MemberStamp | undefined, personId?: string): OrgCaller {
  return { userId, orgReader, ...(personId !== undefined ? { personId } : {}) };
}

/**
 * The key a turn's own things are kept under: the roster id its door found, else the name it came under, for a caller the
 * roster does not list (a contact, a peer, an installation with no roster). The roster names a sign-in nobody holds so
 * that it is never a member's id (`Principals.resolve`), and that name is what a door hands on.
 */
export function personOf(caller: Caller): string | undefined {
  return caller?.personId ?? caller?.userId;
}

/**
 * What a record made in a turn keeps of who asked: `principalId`, the name the turn's message came under, which is where
 * its card is answered; and `personId`, the roster person the door found, which is whose it is. A reader of the record
 * takes the owner from `personId` and looks nothing up by the name (INV-3420).
 */
export function askedBy(caller: Caller): { principalId?: string; personId?: string } {
  if (caller?.userId === undefined) return {};
  return { principalId: caller.userId, ...(caller.personId !== undefined ? { personId: caller.personId } : {}) };
}

/**
 * The person a stored record names: the roster id written on it, or the id a merge folded it into. Undefined when the
 * roster has nobody under it, whoever signs in with a name of that spelling today. With no roster at all, an id is its own.
 */
export function recordPerson(principals: Pick<Principals, "byId" | "list">, id: string): string | undefined {
  return principals.byId(id)?.id ?? (principals.list().length === 0 ? id : undefined);
}

/**
 * Who a Vault read is for: the roster's id only. A grant or key saved under a sign-in is not matched through that sign-in,
 * because a sign-in can be re-bound to another person and would hand them what the first one saved (INV-3378).
 */
export function vaultPrincipal(caller: Caller): { principalId?: string } {
  const person = personOf(caller);
  return person === undefined ? {} : { principalId: person };
}

/** The roster's name for the turn's person (rules, INV-156) and the doors they speak from (INV-754), looked up by roster id. */
export function callerNames(caller: Caller, roster: { principalName?: (id: string) => string | undefined; principalIdentities?: (id: string) => readonly string[] | undefined }):
  { callerName?: string | undefined; callerIdentities?: readonly string[] } {
  const person = personOf(caller);
  if (person === undefined) return {};
  return {
    ...(roster.principalName !== undefined ? { callerName: roster.principalName(person) } : {}),
    ...(roster.principalIdentities !== undefined ? { callerIdentities: roster.principalIdentities(person) ?? [] } : {}),
  };
}

/** Whether the person with this roster id may command agents on this box now: a driver, and let into it. Undefined when no one on the roster has the id; it is never looked up as a sign-in. */
export function personMayDrive(principals: Pick<Principals, "byId">, id: string, box: BoxEntry): boolean | undefined {
  const person = principals.byId(id);
  return person?.id !== id ? undefined : roleAtLeast(person.role, "driver") && mayEnterBox(box, id);
}

/**
 * Whether the writer is the person a record kept (INV-3422): both are roster ids — the one written on the record when it
 * was made, the one the writer's door found — and they are equal, or the record's was folded into the writer's by a
 * merge. A one-person installation holds one person under every name. Nothing here asks who holds a sign-in: a record
 * that kept one is nobody's, whoever signs in under it today.
 */
/**
 * Whether a record's person can be found at all: false for one that kept a name the roster has nobody under (a sign-in, from
 * before records kept the roster id). Such work is nobody's to answer as theirs; an Admin still closes it, as the operator's
 * page does, so a reminder about it never stands with nothing anybody can do (INV-3422).
 */
export function recordUnowned(principals: Pick<Principals, "byId" | "list">, kept: string, isAgent: (id: string) => boolean): boolean {
  return principals.list().length > 0 && !isAgent(kept) && !HARNESS_ACTORS.has(kept) && recordPerson(principals, kept) === undefined;
}

export function recordIsFor(principals: Pick<Principals, "byId" | "list" | "installation">, kept: string, by: string): boolean {
  return kept === by || principals.installation().mode === "single-machine" || recordPerson(principals, kept) === by;
}

/**
 * Whether the person a task's mandate names may still command work. The mandate keeps the roster id of who asked, and that
 * is the only thing looked up: a name that is nobody's id on the roster commands nothing, whoever signs in under it today
 * (INV-3420). On a personal installation the page signed in as nobody is its owner at this machine, under the name "web",
 * which no roster lists: the request that made the task had an admin's rights, so its continuation has them too (INV-3415).
 */
export function mandateMayDrive(principals: Pick<Principals, "byId" | "installation" | "isKnown">, id: string): boolean {
  if (id === "web" && principals.installation().mode === "single-machine" && !principals.isKnown(id)) return true;
  return roleAtLeast(principals.byId(id)?.role, "driver");
}

/**
 * Why a resumed turn may not go on, or undefined when it may (INV-3378). It keeps the person it was admitted for, whoever
 * holds the sign-in now; whether they may still command this agent is asked again, of that person and never of the
 * sign-in. `mayDrive` answers for a roster id as things stand now: undefined when it is nobody's on the roster. A turn
 * admitted for a person (`personId`) then stops; one that never was a person's (a contact, a peer) carries no `personId`.
 */
export function resumeRefusal(first: { resumeOf?: unknown; principalId?: string; personId?: string } | undefined, mayDrive?: (person: string) => boolean | undefined): string | undefined {
  const person = first?.personId ?? first?.principalId;
  if (first?.resumeOf === undefined || person === undefined || mayDrive === undefined) return undefined;
  const now = mayDrive(person);
  if (now === true || (now === undefined && first.personId === undefined)) return undefined;
  return `This interrupted work was for ${person}, who ${now === undefined ? "is no longer on the roster" : "may no longer command this agent"}, so it is not continued, for them or anyone else. Start it again as the person it is for.`;
}
