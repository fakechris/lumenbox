import { randomInt, randomUUID } from "node:crypto";
/**
 * Managing the people of an installation (INV-2053, INV-2054, INV-2056, INV-2057): the People list an
 * admin reads (each person's doors, when they were last active, their personal-box quota and use),
 * removing a person, and the invitation codes — for a new person, or a sign-in code bound to one already
 * on the roster, so the person who comes back is the same principal with the same boxes and agents.
 *
 * The roster always keeps an admin: removing the last one, saving a roster without one, or signing the last
 * one out everywhere is refused here rather than trusted to the page, because one click on the wrong row cannot
 * be undone — a signed-out last admin has nobody left to make them a code (INV-2082).
 */
import { type ApiError, apiError } from "./api-error.ts";
import { invitationLink } from "./sign-in.ts";
import { isInviteBrowserIdentity } from "./session.ts";
import { soleAdmin, type Principal, type Principals, type Role } from "../host/principals.ts";
import type { Invite } from "../host/invite-redeem.ts";
import { doorOfIdentity } from "../host/self-merge.ts";
import type { InviteStore } from "./invite-store.ts";
import type { AdminAct, LedgerStatus, WriteAdminAct } from "../host/admin-ledger.ts";
import type { DiskNotice } from "../host/disk-watch.ts";
import { unrecorded, unrecordedMint } from "./admin-act.ts";

/** A live code: who it admits (or links), what the admin wrote it is for, and until when. */
export interface PendingInvite extends Invite { note?: string; inviteId?: string }

/** How long a code may last: fifteen minutes unless the admin chose longer. */
export const INVITE_MINUTES = [15, 60, 24 * 60, 7 * 24 * 60] as const;
const NOTE_LIMIT = 80;

export function inviteMinutes(value: unknown): number {
  return INVITE_MINUTES.find(minutes => minutes === value) ?? INVITE_MINUTES[0];
}

/** A roster that once had an admin and would have none: the change that locks everyone out of the settings. */
export function leavesNoAdmin(before: readonly Pick<Principal, "role">[], after: readonly Pick<Principal, "role">[]): boolean {
  return before.some(person => person.role === "admin") && !after.some(person => person.role === "admin");
}

/**
 * What saving a roster changes about who may do what, one act per change, for the administration ledger before the
 * save (INV-2313): a person added, a role changed, a sign-in linked or taken away. A rename is not an audit act.
 */
export function rosterActs(before: readonly Principal[], after: readonly Principal[]): AdminAct[] {
  return after.flatMap((next): AdminAct[] => {
    const was = before.find(person => person.id === next.id), identities = signInsOf(next);
    if (was === undefined) return [{ act: "people.add", person: next.id, after: next.role }];
    return [
      ...(was.role !== next.role ? [{ act: "people.role", person: next.id, before: was.role, after: next.role }] : []),
      ...identities.filter(identity => !was.identities.includes(identity)).map(subject => ({ act: "people.sign-in-link", person: next.id, subject })),
      ...was.identities.filter(identity => !identities.includes(identity)).map(subject => ({ act: "people.sign-in-revoke", person: next.id, subject })),
    ];
  });
}

/** A person's sign-ins as the roster keeps them: trimmed, each once. */
const signInsOf = (person: Pick<Principal, "identities">) => [...new Set(person.identities.map(identity => identity.trim()).filter(Boolean))];

/**
 * Whether a roster gives one sign-in to two people. The roster would keep the first and drop the second without a word, so
 * the ledger would say a sign-in was linked that never was: such a save is refused before anything is written (INV-2313).
 */
export function claimedTwice(roster: readonly Pick<Principal, "identities">[]): boolean {
  const all = roster.flatMap(signInsOf);
  return new Set(all).size !== all.length;
}

export interface PeopleDeps {
  principals: Principals;
  invites: InviteStore;
  mcpTokens?: Pick<import("./mcp-tokens.ts").McpTokenStore,"heldCount"|"revokeHolder">;
  devices?: {list(id:string): unknown[]};
  newCode: () => string;
  refusedAdmin: () => boolean;
  sessionDelegate?: () => boolean;
  readJson: () => Promise<Record<string, unknown>>;
  /** Every browser the person holds stops being served; returns their new generation. */
  signOut: (principalId: string) => number;
  usableSignIns: (person: Principal) => readonly string[];
  retiredSignIn: (person: Principal, identity: string) => boolean;
  currentSessionIdentity?: string | undefined;
  planRemoval: (person: Principal, kept: Principal[], disposition: unknown) => () => Promise<void>;
  /** Personal boxes: the quota that applies to the person (null: none) and how many they hold. */
  boxesOf: (principalId: string) => { quota: number | null; held: number };
  /** When each person last did something: wrote through a door, spent, or opened the app. */
  lastActive: (people: readonly Principal[]) => Map<string, string>;
  doorType: (door: string) => string | undefined;
  publicUrl: string | undefined;
  callerId: () => string | undefined;
  log: (line: string) => void;
  /**
   * Whether this request's sign-in is recent enough to make an invite (recent-sign-in.ts, INV-2214): an invite is a
   * credential — redeemed, it is a fresh sign-in — so a stale session must not be able to make one and launder itself.
   */
  freshSignIn: () => { ok: true; signedInAt?: string } | { ok: false; error: ApiError };
  /** An invite about to be made, for `tokens.jsonl` (never the code); throws when it cannot be written, and no code is made. */
  recordInvite: (invite: { for?: string; role: Role; expiresAt: string; signedInAt?: string }) => void;
  /** Whether the audit files take writes, and what waits to be written (admin-ledger.ts, INV-2337): shown on the People pane. */
  ledger?: () => LedgerStatus;
  /** The home's volume past 85% full, from the last periodic reading (disk-watch.ts, INV-2338); undefined below it. */
  disk?: () => DiskNotice | undefined;
  /** The administration ledger, for this request: each act below is written before it takes effect (docs/111 §7, INV-2313). */
  record: WriteAdminAct;
  now?: () => number;
}

type Reply = { status: number; body: unknown };

export async function peopleRoute(route: string, deps: PeopleDeps): Promise<Reply | undefined> {
  const removing = route === "POST /api/principals/remove";
  const revoking = route === "POST /api/principals/revoke-sign-in";
  const policy = route === "POST /api/people/invite-policy";
  if (!policy && !removing && !revoking && !["GET /api/people", "POST /api/principals/logout", "POST /api/channels/invite"].includes(route)) return undefined;
  const delegated = () => route === "POST /api/principals/logout" && deps.sessionDelegate?.();
  if (!delegated() && deps.refusedAdmin()) return { status: 0, body: undefined };
  const now = (deps.now ?? Date.now)();
  const { principals, invites } = deps;
  principals.reload();
  if (!removing && !revoking) invites.dropWhere(invite => invite.expiresAt < now);

  if (route === "GET /api/people") {
    // A live invite's code is a sign-in waiting to happen: shown only to a recent sign-in, as making one is.
    const showCodes = deps.freshSignIn().ok;
    const people = principals.list(), active = deps.lastActive(people), admins = people.filter(person => person.role === "admin").length;
    const me = deps.callerId(), self = me === undefined || !principals.isKnown(me) ? undefined : principals.resolve(me).id;
    const disk = deps.disk?.();
    return {
      status: 200,
      body: {
        installation: principals.installation(), invitesEnabled: invites.enabled,
        ...(deps.ledger !== undefined ? { ledger: deps.ledger() } : {}), ...(disk !== undefined ? { disk } : {}),
        people: people.map(person => ({
          id: person.id, name: person.name, role: person.role, identities: person.identities,
          doors: [...new Set(person.identities.map(doorOfIdentity))].map(door => ({ door, ...(deps.doorType(door) ? { type: deps.doorType(door) } : {}) })),
          ...(active.has(person.id) ? { lastActive: active.get(person.id) } : {}),
          boxes: deps.boxesOf(person.id),
          ...(deps.mcpTokens && deps.devices && principals.installation().mode === "organisation" ? {
            credentials:deps.mcpTokens.heldCount(person), devices:deps.devices.list(person.id).length,
          } : {}),
          lastAdmin: person.role === "admin" && admins === 1,
          self: person.id === self,
        })),
        invites: invites.list().map(invite => ({
          ...(invite.inviteId ? { inviteId: invite.inviteId } : invite.code !== undefined && showCodes ? { code: invite.code } : {}), role: invite.role, expiresAt: invite.expiresAt,
          ...(invite.principalId !== undefined ? { principalId: invite.principalId, name: principals.byId(invite.principalId)?.name } : {}),
          ...(invite.note !== undefined ? { note: invite.note } : {}),
        })),
      },
    };
  }

  const body = await deps.readJson();
  principals.reload();
  if (!delegated() && deps.refusedAdmin()) return { status: 0, body: undefined };

  if (removing || revoking) {
    const roster = principals.list(), person = principals.byId(String(body.principalId ?? ""));
    if (person === undefined) return { status: 404, body: apiError("person-unknown", { person: String(body.principalId ?? "") }) };
    if (revoking) {
      const identity = body.identity;
      if (typeof identity !== "string" || !person.identities.includes(identity))
        return { status: 404, body: apiError("sign-in-unknown") };
      const identities = person.identities.filter(entry => entry !== identity);
      if (identity === deps.currentSessionIdentity || !deps.retiredSignIn(person, identity)) {
        if (identities.length === 0) return { status: 409, body: apiError("sign-in-last") };
        // The browser making this request proves its own invite link works, recorded expiry or not (INV-2138); a session on a removed channel proves nothing about signing in again.
        const current = deps.currentSessionIdentity;
        const liveHere = current !== undefined && identities.includes(current) && isInviteBrowserIdentity(current);
        if (soleAdmin(roster) === person.id && !liveHere && !deps.usableSignIns({ ...person, identities }).length)
          return { status: 409, body: apiError("sign-in-last-admin") };
      }
      const refused = unrecorded(deps.record, { act: "people.sign-in-revoke", person: person.id, subject: identity }); if (refused) return refused;
      principals.save(roster.map(entry => entry.id === person.id ? { ...entry, identities } : entry), undefined, deps.callerId() ?? "operator"); // ends what the sign-in made (INV-3398)
      return { status: 200, body: { principals: principals.list() } };
    }
    const plan = body.disposition as { action?:unknown; boxIds?:unknown; recipient?:unknown } | undefined;
    const ticket = body.handover === true ? randomUUID() : undefined;
    if (ticket && (principals.installation().mode !== "organisation" || principals.signedIn(deps.callerId() ?? "")?.id === person.id ||
      body.previousRole !== person.role || JSON.stringify(body.previousIdentities) !== JSON.stringify(person.identities) ||
      person.id !== body.principalId || !Array.isArray(plan?.boxIds) || !["transfer","keep"].includes(String(plan.action))))
      return { status:409, body:{ error:"Review the member and handover again." } };
    const kept = roster.filter(entry => entry.id !== person.id);
    if (leavesNoAdmin(roster, kept)) return { status: 409, body: apiError("last-admin") };
    // The removal is written first; what becomes of their computers is written by the plan, before anything moves.
    const refused = unrecorded(deps.record, { act: "people.remove", person: person.id, before: person.role }); if (refused) return refused;
    let dispose: () => Promise<void>;
    try { dispose = deps.planRemoval(person, kept, body.disposition); }
    catch (error) { return { status: 409, body: { error: (error as Error).message } }; }
    if (ticket && Array.isArray(plan?.boxIds)) {
      const failed = unrecorded(deps.record, { act:"handover.open", phase:"requested", requestId:ticket, person:person.id,
        ...(plan.boxIds.length && plan.action === "transfer" ? { to:String(plan.recipient) } : {}),
        items:plan.boxIds.map(title => ({ kind:"box", title })) });
      if (failed) return failed;
    }
    // End credentials bound to the roster id too. Re-activating that id must not revive an old integration.
    if (principals.installation().mode === "organisation") {
      try { deps.mcpTokens?.revokeHolder(person, deps.callerId() ?? "operator"); }
      catch { return { status:503, body:{ error:"Credential revocation failed. Check the credential store and review access." } }; }
    }
    principals.save(kept, undefined, deps.callerId() ?? "operator");
    const ended = [person.id,...(person.aliases ?? [])];
    for (const id of ended) deps.signOut(id);
    invites.dropWhere(invite => !!invite.principalId && ended.includes(invite.principalId));
    deps.log(`principal removed: ${person.name} (${person.id}) by ${deps.callerId() ?? "the operator"}`);
    // A receipt failure must never skip the already planned retention or transfer.
    const receipt = ticket && unrecorded(deps.record, { act:"handover.revoked", phase:"completed", requestId:ticket, person:person.id });
    try { await dispose(); }
    catch (error) { return { status: 409, body: { error: (error as Error).message } }; }
    if (receipt) return receipt;
    return { status: 200, body: { principals: principals.list(), ...(ticket ? { ticket } : {}) } };
  }

  // Signing one person out of everywhere (INV-537): their generation moves on, and every browser and tab they
  // left signed in stops being served on its next request. Nobody else is touched, which is why an admin will
  // use it instead of rotating the token. Never the last admin: nobody would be left to let them back in.
  if (route === "POST /api/principals/logout") {
    const principalId = String(body.principalId ?? "").trim(), roster = principals.list(), person = roster.find(entry => entry.id === principalId);
    if (delegated() && (!person || person.role === "admin" || person.id === principals.signedIn(deps.callerId() ?? "")?.id)) {
      return { status:403, body:apiError("role-needed", {need:"admin", role:"driver"}) };
    }
    if (person === undefined) return { status: 404, body: apiError("person-unknown", { person: principalId }) };
    if (leavesNoAdmin(roster, roster.filter(entry => entry.id !== person.id))) return { status: 409, body: apiError("last-admin") };
    const refused = unrecorded(deps.record, { act: "people.sign-out", person: person.id }); if (refused) return refused;
    const epoch = deps.signOut(person.id);
    deps.log(`signed out everywhere: ${person.name} (generation ${epoch})`);
    return { status: 200, body: { name: person.name, epoch } };
  }

  // A code for somebody on the roster links a new door to them: same human, another phone, or back after
  // being signed out. Without a principalId it admits a new person at the named role (an organisation only, INV-1689).
  const fresh = deps.freshSignIn();
  if (!fresh.ok) return { status: 403, body: fresh.error };
  const org = principals.installation().mode === "organisation";
  if (policy) {
    if (!org || typeof body.enabled !== "boolean") return { status: 400, body: apiError("body-invalid") };
    const refused = unrecorded(deps.record, {
      act: "people.invite-policy", before: String(invites.enabled), after: String(body.enabled),
    });
    if (refused) return refused;
    invites.configure(body.enabled);
    return { status: 200, body: { invitesEnabled: invites.enabled } };
  }
  if (!invites.enabled) return { status: 403, body: apiError("invites-disabled") };
  const principalId = typeof body.principalId === "string" && body.principalId !== "" ? body.principalId : undefined;
  const person = principalId === undefined ? undefined : principals.byId(principalId);
  if (principalId === undefined) principals.requireOrganisation();
  else if (person === undefined) return { status: 404, body: apiError("person-unknown", { person: principalId }) };
  const role: Role = person?.role ?? (body.role === "admin" || body.role === "viewer" ? body.role : "driver");
  const note = typeof body.note === "string" ? body.note.trim().slice(0, NOTE_LIMIT) : "";
  const privileged = org && role === "admin";
  const minutes = privileged ? 15 : inviteMinutes(body.minutes);
  const invite: PendingInvite = { role, ...(privileged ? { inviteId: randomUUID() } : {}), ...(person ? { principalId: person.id } : {}), ...(note ? { note } : {}), expiresAt: now + minutes * 60_000 };
  // An invite is a credential, so its record is tokens.jsonl's (token-ledger.ts), written before the code exists (INV-2313).
  const unwritten = unrecordedMint(() => deps.recordInvite({ ...(person ? { for: person.id } : {}), role, expiresAt: new Date(invite.expiresAt).toISOString(), ...(fresh.signedInAt !== undefined ? { signedInAt: fresh.signedInAt } : {}) }));
  if (unwritten) return unwritten;
  const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  const code = privileged ? Array.from({ length: 16 }, () => alphabet[randomInt(alphabet.length)]).join("") : deps.newCode();
  invites.set(code, invite);
  deps.log(`channel invite: ${person ? `for ${person.name}` : role}, ${minutes} min, created`); // never the code: a log reader could redeem it
  const forPerson = person ? { principalId: person.id, name: person.name } : {};
  return { status: 200, body: { code, ...invite, ...forPerson, minutes, ...(privileged ? {} : invitationLink(deps.publicUrl, code)) } }; // the link the app accepts (INV-1701)
}
