/**
 * Who a turn runs for (INV-3375). `caller.userId` is how the person signed in (`web:ada`, a door's id); the roster keeps
 * one id for them however they sign in (`principals.resolve(identity).id`), and a Vault grant (`principal:<id>`), a
 * member's own key, a name and the doors they speak from are kept under that id. The turn resolves it once, when it
 * starts, and carries both: what is the person's is read by `personId`, what is the sign-in's (a wait a chat answers,
 * an approval card) keeps `userId`.
 */

import type { MemberStamp, OrgCaller } from "./org-reads.ts";

type Caller = { userId?: string | undefined; personId?: string | undefined } | undefined;

/** The caller of a turn for this sign-in, with the roster's id when it is another one. `personOf` is the roster's resolver. */
export function turnCaller(userId: string, orgReader: MemberStamp | undefined, personOf?: (id: string) => string | undefined): OrgCaller {
  const personId = personOf?.(userId);
  return { userId, orgReader, ...(personId !== undefined && personId !== userId ? { personId } : {}) };
}

/** The roster's id of who the turn runs for; the sign-in when the roster has nobody for it. Undefined when nobody drives it. */
export function personOf(caller: Caller): string | undefined {
  return caller?.personId ?? caller?.userId;
}

/**
 * Who a Vault read is for: the roster's id, and the sign-in as `identity` when it differs, so a grant or a key saved under
 * the sign-in before INV-2819 still belongs to its owner (the same compatibility as the connectors' `identity`).
 */
export function vaultPrincipal(caller: Caller): { principalId?: string; identity?: string } {
  const person = personOf(caller);
  if (person === undefined) return {};
  return person === caller?.userId ? { principalId: person } : { principalId: person, identity: caller!.userId! };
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
