/**
 * Who a turn runs for (INV-3375). `caller.userId` is how the person signed in (`web:ada`, a door's id); the roster keeps
 * one id for them however they sign in (`principals.resolve(identity).id`), and a Vault grant (`principal:<id>`), a
 * member's own key, a name and the doors they speak from are kept under that id. The turn resolves it once, when it
 * starts, and carries both: what is the person's is read by `personId`, what is the sign-in's (a wait a chat answers,
 * an approval card) keeps `userId`.
 */

import type { MemberStamp, OrgCaller } from "./org-reads.ts";
import { mayEnterBox } from "../box/membership.ts";
import { roleAtLeast, type Principals } from "./principals.ts";
import type { BoxEntry } from "../box/boxes.ts";

type Caller = { userId?: string | undefined; personId?: string | undefined } | undefined;

/**
 * The caller of a turn for this sign-in, with the roster's id for it, kept also when the two are the same: having one is what says
 * a person was found, and a sign-in alone may be somebody else's later. A contact or a peer has none. `resolved` is the id the message was
 * admitted with (INV-3378), which stands for the whole turn and what follows it; `personOf`, the roster, only for a message without one.
 */
export function turnCaller(userId: string, orgReader: MemberStamp | undefined, personOf?: (id: string) => string | undefined, resolved?: string): OrgCaller {
  const personId = resolved ?? personOf?.(userId);
  return { userId, orgReader, ...(personId !== undefined ? { personId } : {}) };
}

/** The roster's id of who the turn runs for; the sign-in when the roster has nobody for it. Undefined when nobody drives it. */
export function personOf(caller: Caller): string | undefined {
  return caller?.personId ?? caller?.userId;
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
 * Whether the person a task's mandate names may still command work. On a personal installation the page signed in as
 * nobody is its owner at this machine, under the name "web", which no roster lists: the request that made the task had an
 * admin's rights, so its continuation has them too (INV-3415). An organisation's roster is the whole answer.
 */
export function mandateMayDrive(principals: Pick<Principals, "byId" | "roleOf" | "installation" | "isKnown">, id: string): boolean {
  if (id === "web" && principals.installation().mode === "single-machine" && !principals.isKnown(id)) return true;
  const person = principals.byId(id);
  return roleAtLeast(person?.id === id ? person.role : principals.roleOf(id), "driver");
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
