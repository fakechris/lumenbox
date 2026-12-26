import { readOrg, writeOrg } from "./org-db.ts";
import { channelContact, type ChannelContact } from "./channel-contacts.ts";
/**
 * The people. A Principal is a person the system can name, place in a role, and
 * attribute work to — the human half of "who did this", which until now was a bare
 * token or an opaque `channel:id`.
 *
 * Deliberately small. This is not SSO or an org directory; it is the least that makes
 * the other objects honest: a name to show instead of `telegram:123`, a role that says
 * what a person may do (a viewer may read, a driver may command, an admin may change
 * settings), and a stable id to bill and audit against across every channel that
 * person speaks from.
 *
 * One person, many identities: the same human is `telegram:123` at home and
 * `feishu:ou_x` at work, and both should resolve to one Principal so their history and
 * their spend are one person's, not three strangers'. The file maps every identity to
 * its principal; an identity nobody has claimed is its own principal at the lowest
 * role, which is what keeps a fresh install working before anyone has configured a
 * thing.
 *
 * Two rules from docs/22 §4 live here, because this file is the access-control list:
 *
 * - **A link records the channel incarnation it was bound under.** A vendor subject
 *   from a replaced app must never be presumed equal to one from the old app, so a
 *   link from a retired incarnation stops resolving — mechanically, in `reload`,
 *   because the comparison happens there and not in anyone's memory of a config
 *   change. Legacy plain-string links are read as incarnation 1, the grandfathered
 *   one, and rewritten in the stamped form on the next save.
 * - **An identity belongs to at most one person.** Two principals claiming one link
 *   used to resolve last-write-wins, which is a coin toss over the access-control
 *   list. Now the first claim in roster order wins, later ones are dropped loudly, and
 *   `save` applies the same rule so the file never holds the conflict.
 *
 * ~/.agentbox/principals.json, 0600 like the config — it holds no secrets, but it is
 * the access-control list, and a world-readable one invites the question of who edited
 * it.
 */

import { withRosterLock } from "./roster-lock.ts";
import { guardRoster, installationOf, PersonalInstallationOnly, type Installation } from "./installation.ts";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentboxHome } from "../config.ts";

/**
 * What a person may do. Ordered: each role is a superset of the ones before it.
 *
 * - `viewer` reads — the transcript, the desktop, the files — and changes nothing.
 * - `driver` commands agents: sends prompts, answers approvals, takes over a desktop.
 * - `admin` also changes what the system is: settings, provider, the roster, and who
 *   else may do what.
 */
export type Role = "viewer" | "driver" | "admin";

const RANK: Record<Role, number> = { viewer: 0, driver: 1, admin: 2 };

export function roleAtLeast(have: Role | undefined, need: Role): boolean {
  if (have === undefined) return false;
  return RANK[have] >= RANK[need];
}

export interface Principal {
  id: string;
  name: string;
  role: Role;
  /** Every `channel:id` (or web token subject) this person speaks from. */
  identities: string[];
  /**
   * Verified merge anchors, currently just `email:alice@corp.com` (docs/48). The one value that
   * is the same for one human across Feishu and DingTalk inside an org, so a new channel identity
   * carrying a matching email is known to be this person. Email only — nothing uncertain merges.
   */
  anchors?: string[];
  /**
   * The ids this person had before a merge (INV-1698): several principals one person confirmed were
   * all them, folded into one. An alias is looked up by `byId` — a record that still names the old
   * id finds this person — and never by `resolve`, which is for channel identities: an inbound
   * message is matched by a link with its incarnation, never by an old id.
   */
  aliases?: string[];
  /**
   * The agent a direct message to this person reaches (INV-2220, docs/109 §4): the one made for them
   * in their personal box when an Admin activated them, until they choose another. A fact about the
   * person, not about a box — they may hold several boxes, or none. It may name an agent that has
   * since been deleted: a reader checks the registry. Kept by every save; changed by `setHomeAgent`.
   */
  homeAgentId?: string;
}

/**
 * Whom the installation itself stands for when nobody is signed in (INV-1681): its one admin —
 * on the desktop app, the Owner created at first start (INV-1685), so the unsigned operator is a
 * person and not a role.
 * The desktop operator holds the UI token and acts as admin (`GET /api/me`), and what it owns
 * — its MCP tokens, the supervision and watchdog tokens issued for it — belongs to that person.
 * None or several admins: nobody, and whoever asks has to name one.
 */
export function soleAdmin(people: readonly { id: string; role: string }[]): string | undefined {
  const admins = people.filter(person => person.role === "admin");
  return admins.length === 1 ? admins[0]!.id : undefined;
}

/** A link as stored: the identity plus the incarnation it was bound under. */
export interface IdentityLink {
  identity: string;
  incarnation: number;
  browserExpiresAt?: number;
}

interface StoredPrincipal {
  id: string;
  name: string;
  role: Role;
  links: IdentityLink[];
  anchors: string[];
  aliases: string[];
  homeAgentId?: string;
}

interface PrincipalsFile {
  contacts?: ChannelContact[];
  bootstrap?: Record<string, unknown>;
  /** Owner or Admin (INV-1685): written by installation.ts, carried unchanged by every save here. */
  installation?: unknown;
  principals: Array<{
    adminScopes?: AdminScope[];
    id: string;
    name: string;
    role: Role;
    /** Stamped links, or plain strings from before incarnations existed. */
    identities: Array<string | IdentityLink>;
    /** Verified merge anchors, e.g. `email:alice@corp.com` (docs/48). Absent on older files. */
    anchors?: string[];
    /** Ids folded into this one by a merge (INV-1698). Absent on older files. */
    aliases?: string[];
    /** The person's home agent (INV-2220). Absent until one is made for them. */
    homeAgentId?: string;
  }>;
}

/** The anchor string for a work email — lowercased, so casing never splits one person in two. */
export function emailAnchor(email: string): string {
  return `email:${email.trim().toLowerCase()}`;
}

export function principalsPath(): string {
  return process.env.AGENTBOX_PRINCIPALS ?? join(agentboxHome(), "principals.json");
}

/** A roster id for a new person: opaque and random. `Principals.newId` is the one that also checks the roster. */
export const newPersonId = (): string => `p-${randomBytes(9).toString("base64url")}`;

/** A save that would give one id to two people. The web answers 409. */
export class RosterIdTwice extends Error {
  constructor(readonly id: string) { super(`Two people cannot share the id ${id}.`); this.name = "RosterIdTwice"; }
}

/** How many records a list of people holds under each id, and the ids held more than once. */
function idCounts(people: readonly { id?: unknown }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const person of people) if (typeof person?.id === "string") counts.set(person.id, (counts.get(person.id) ?? 0) + 1);
  return counts;
}
const idsTwice = (people: readonly { id?: unknown }[]): Set<string> => new Set([...idCounts(people)].filter(([, count]) => count > 1).map(([id]) => id));

/**
 * The people, and the resolution from an identity to a person.
 *
 * Read on construction and re-read on demand, so an edit in the settings dialog or the
 * file itself takes effect without a restart — the same property the channel allow
 * list already has, and for the same reason.
 */
export class Principals {
  private stored: StoredPrincipal[] = [];
  private readonly contacts = new Map<string, ChannelContact>();
  private mode: Installation = { mode: "organisation" };
  private byIdentity = new Map<string, Principal>();
  /** anchor → the principals holding it. Several means a conflict, which never auto-merges. */
  private byAnchor = new Map<string, StoredPrincipal[]>();
  /** An old id → the person it was folded into (INV-1698). */
  private byAlias = new Map<string, StoredPrincipal>();
  private readonly incarnationOf: (identity: string) => number;
  private readonly warn: (line: string) => void;
  private readonly changed: () => void;
  /** Ids the file gives to more than one person. Whose records they are cannot be proven, so they name nobody (INV-3418). */
  private twice = new Set<string>();

  constructor(
    private readonly path: string = principalsPath(),
    options: {
      /**
       * The current incarnation of the channel an identity belongs to, by prefix.
       * Defaults to 1 for everything — correct while `ensureChannelRecords` pins
       * every incarnation to 1, and replaced by the real lookup where channels are
       * loaded. Web token subjects and unknown prefixes are 1 forever.
       */
      incarnationOf?: (identity: string) => number;
      warn?: (line: string) => void;
      /** After every save: who may do what may have changed (INV-2071). */
      changed?: () => void;
    } = {}
  ) {
    this.incarnationOf = options.incarnationOf ?? (() => 1);
    this.warn = options.warn ?? (line => console.error(`[principals] ${line}`));
    this.changed = options.changed ?? (() => {});
    this.reload();
  }

  private readonly duties = new Map<string, AdminScope[]>();

  adminScopes(id: string): AdminScope[] {
    return [...this.duties.get(id) ?? []];
  }

  delegationTargets() {
    return this.stored.filter(p => p.role === "driver" && !this.twice.has(p.id)).map(p => ({
      id: p.id, name: p.name, binding: bindingOf(p.links), scopes: this.adminScopes(p.id),
    }));
  }

  /** Ordinary roster edits cannot grant duties. Compare and audit under the roster write lock. */
  delegate(id: string, binding: unknown, previous: AdminScope[], next: AdminScope[], record: () => boolean): boolean {
    return withRosterLock(this.path, () => {
      const raw = readOrg(this.path);
      if (!raw) return false;
      const file = JSON.parse(raw) as PrincipalsFile;
      const matches = file.principals.filter(p => p.id === id);
      const person = matches[0];
      if (matches.length !== 1 || !person || person.role !== "driver" || bindingOf(person.identities) !== binding ||
          (parseAdminScopes(person.adminScopes) ?? []).join() !== previous.join()) return false;
      if (!record()) return false;
      if (next.length) person.adminScopes = next;
      else delete person.adminScopes;
      this.persist(file);
      return true;
    });
  }

  reload(): void {
    this.duties.clear();
    this.stored = [];
    this.contacts.clear();
    this.byIdentity.clear();
    this.byAnchor.clear();
    this.byAlias.clear();
    this.twice = new Set();
    this.mode = { mode: "organisation" };
    const raw = readOrg(this.path);
    if (raw === undefined) return;
    try {
      const parsed = JSON.parse(raw) as PrincipalsFile;
      this.mode = installationOf(parsed);
      for (const contact of parsed.contacts ?? []) {
        if (contact && typeof contact.identity === "string" && contact.incarnation === this.incarnationOf(contact.identity)) {
          this.contacts.set(contact.identity, contact);
        }
      }
      const claimed = new Set<string>();
      this.twice = idsTwice(parsed.principals ?? []);
      for (const id of this.twice) this.warn(`the roster holds more than one person under the id ${id}: it names nobody until one of them is removed`);
      for (const raw of parsed.principals ?? []) {
        if (typeof raw?.id !== "string" || typeof raw?.name !== "string") continue;
        const role: Role = raw.role === "admin" || raw.role === "driver" || raw.role === "viewer"
          ? raw.role
          : "viewer";
        const links: IdentityLink[] = [];
        for (const entry of Array.isArray(raw.identities) ? raw.identities : []) {
          const link = asLink(entry);
          if (link === undefined) continue;
          if (claimed.has(link.identity)) {
            // One identity, one person. The first claim in roster order wins; a
            // silent coin toss over the access-control list is the bug this replaces.
            this.warn(`${link.identity} is claimed twice; keeping the first claim, dropping it from ${raw.name}`);
            continue;
          }
          claimed.add(link.identity);
          links.push(link);
        }
        const anchors = [
          ...new Set(
            (Array.isArray(raw.anchors) ? raw.anchors : [])
              .filter((a): a is string => typeof a === "string")
              .map(a => a.trim().toLowerCase())
              .filter(Boolean)
          ),
        ];
        const aliases = [...new Set((Array.isArray(raw.aliases) ? raw.aliases : []).filter((a): a is string => typeof a === "string" && a !== "" && a !== raw.id))];
        const principal: StoredPrincipal = { id: raw.id, name: raw.name, role, links, anchors, aliases, ...(typeof raw.homeAgentId === "string" && raw.homeAgentId !== "" ? { homeAgentId: raw.homeAgentId } : {}) };
        this.stored.push(principal);
        // Kept and listed, so a save loses nobody; its sign-ins, aliases and anchors resolve to nobody.
        if (this.twice.has(principal.id)) continue;
        const duties = parseAdminScopes(raw.adminScopes);
        if (role === "driver" && duties?.length) this.duties.set(raw.id, duties);
        for (const alias of aliases) if (!this.byAlias.has(alias)) this.byAlias.set(alias, principal);
        for (const anchor of anchors) {
          (this.byAnchor.get(anchor) ?? this.byAnchor.set(anchor, []).get(anchor)!).push(principal);
        }
        for (const link of links) {
          // A link from a retired incarnation stays on the record (visible in the
          // roster, preserved across saves) but resolves nothing: the person behind
          // the old app's subject is not known to be the person behind the new one.
          if (link.incarnation !== this.incarnationOf(link.identity)) continue;
          this.byIdentity.set(link.identity, this.viewOf(principal));
        }
      }
    } catch {
      // A broken file is an empty roster, not a broken server: everyone falls back to
      // the unknown-identity path, which is a viewer, which changes nothing.
    }
  }

  private viewOf(principal: StoredPrincipal): Principal {
    return {
      id: principal.id,
      name: principal.name,
      role: principal.role,
      identities: principal.links.map(link => link.identity),
      ...(principal.anchors.length > 0 ? { anchors: [...principal.anchors] } : {}),
      ...(principal.aliases.length > 0 ? { aliases: [...principal.aliases] } : {}),
      ...(principal.homeAgentId !== undefined ? { homeAgentId: principal.homeAgentId } : {}),
    };
  }

  /**
   * The person a stored principal id names: their own id, or an id folded into theirs by a merge
   * (INV-1698), so a record written before the merge still finds who it was about. Undefined for
   * an id nobody holds. Not for a channel identity — that is `resolve`.
   */
  byId(id: string): Principal | undefined {
    if (this.twice.has(id)) return undefined;
    const own = this.stored.find(principal => principal.id === id);
    if (own !== undefined) return this.viewOf(own);
    const merged = this.byAlias.get(id);
    return merged === undefined ? undefined : this.viewOf(merged);
  }

  /** Owner or Admin: what kind of installation this roster belongs to (INV-1685). */
  installation(): Installation {
    return { ...this.mode };
  }

  /** Throws `PersonalInstallationOnly` on a single-machine installation: for an act that admits a new person without a roster save yet, such as an invite code or a directory sync (INV-1689). */
  requireOrganisation(): void {
    this.reload();
    if (this.mode.mode === "single-machine") throw new PersonalInstallationOnly();
  }

  list(): Principal[] {
    return this.stored.map(principal => this.viewOf(principal));
  }

  /**
   * The id a new person is kept under (INV-3418): opaque, so it is never somebody's sign-in or name, and held by nobody
   * here as an id, an alias or a sign-in. Every entrance that adds a person asks for one; none makes its own.
   */
  newId(): string {
    const taken = new Set(this.stored.flatMap(principal => [principal.id, ...principal.aliases, ...principal.links.map(link => link.identity)]));
    for (;;) { const id = newPersonId(); if (!taken.has(id)) return id; }
  }

  /**
   * The person behind an identity.
   *
   * An identity nobody has claimed resolves to an ad-hoc viewer named after the
   * identity — so the system works before anyone is configured, and an unconfigured
   * person can read but not command, which is the safe default.
   */
  hasCurrentIdentity(principalId: string, identity: string): boolean {
    return this.byIdentity.get(identity)?.id === principalId;
  }

  browserSignInExpiresAt(principalId: string, identity: string): number | undefined {
    return this.stored.find(person => person.id === principalId)?.links.find(link => link.identity === identity)?.browserExpiresAt;
  }

  resolve(identity: string): Principal {
    const known = this.byIdentity.get(identity);
    if (known !== undefined) return known;
    // Nobody holds it: a viewer under its own name. When that name is a member's roster id — somebody who joined under this
    // sign-in and has since given it up — the stranger is not handed the member's id, or everything kept under it (INV-3420).
    let id = identity;
    while (this.byId(id) !== undefined) id = `unlinked:${id}`;
    return { id, name: identity, role: "viewer", identities: [identity] };
  }

  roleOf(identity: string): Role {
    return this.resolve(identity).role;
  }

  /**
   * Who is signed in under this sign-in now: the current binding and nothing else (INV-3420). Undefined for a sign-in nobody
   * holds. A sign-in can pass to somebody else, so this answers a door's question about the request in front of it and is
   * never asked of a stored record: a record keeps the roster id it was written with, and that is read with `byId`. No
   * lookup here takes either kind: one that did named a member by an id-shaped sign-in somebody else had since taken.
   */
  signedIn(signIn: string): Principal | undefined {
    return this.byIdentity.get(signIn);
  }

  /** A channel grant never participates in identity, browser or role resolution. */
  channelContacts(): ChannelContact[] {
    return [...this.contacts.values()].filter(row => !this.isKnown(row.identity) && row.incarnation === this.incarnationOf(row.identity));
  }

  allowsContact(door: string, identity: string): boolean {
    const row = this.contacts.get(identity);
    return row?.allowed === true && identity.startsWith(door + ":") && door !== "web" && !this.isKnown(identity)
      && row.incarnation === this.incarnationOf(identity);
  }

  /** A confirmed link spends the contact grant. Removing the link later cannot revive it. */
  setContact(identity: string, name: string, allowed: boolean, incarnation = this.incarnationOf(identity)): boolean {
    const row = channelContact(identity, incarnation, name, allowed);
    if (!row || this.isKnown(identity) || incarnation !== this.incarnationOf(identity)) return false;
    return withRosterLock(this.path, () => {
      const raw = readOrg(this.path);
      const file = raw !== undefined ? JSON.parse(raw) as PrincipalsFile : { principals: [] };
      if (file.principals.some(person => person.identities?.some(link => asLink(link)?.identity === identity))) return false;
      file.contacts = [...(file.contacts ?? []).filter(item => item.identity !== identity), row];
      this.persist(file);
      return true;
    });
  }

  /** True when this identity is a configured person, not the fallback viewer. */
  isKnown(identity: string): boolean {
    return this.byIdentity.has(identity);
  }

  /**
   * Replaces the whole roster. The settings dialog's save.
   *
   * Incarnations are preserved for links a principal already held and stamped from
   * the current channel incarnation for new ones — a stale link cannot be
   * resurrected by a round-trip through the dialog, and a fresh link records the
   * world it was made in. The one-identity-one-person rule is applied here too, so
   * the file never stores the conflict `reload` would have to resolve.
   */
  /**
   * Before a save that takes a sign-in from the person who had it — removed, revoked, or moved to somebody else (INV-3398).
   * Whatever was made from that sign-in ends here, the one place a sign-in leaves its holder: it may be somebody else's next.
   * It runs before the new roster is written, so no moment exists, not even a crash, where that roster is on disk and the
   * old grants still stand (after it, nothing would tell the next save that the sign-in had moved). Ending them early is
   * safe whatever follows. When it throws, the save is refused and the old roster stays.
   */
  signInsTaken: (identities: readonly string[], by: string) => void = () => {};

  /** `by`: who made the change, for the record of what it ended; the roster itself when a save is no one's request. */
  save(principals: Principal[], browserSignIn?: { identity: string; expiresAt: number }, by = "roster"): void {
    this.write(principals, browserSignIn, by);
    this.changed();
  }

  /** Writes the roster, first ending what any sign-in no longer linked to the person who held it made. */
  private write(principals: Principal[], browserSignIn: { identity: string; expiresAt: number } | undefined, by: string): void {
    withRosterLock(this.path, () => {
    const raw = readOrg(this.path);
    const previousFile = raw !== undefined ? JSON.parse(raw) as PrincipalsFile : undefined;
    const before = (Array.isArray(previousFile?.principals) ? previousFile.principals : []).flatMap(person =>
      (Array.isArray(person?.identities) ? person.identities : []).flatMap(entry => { const link = asLink(entry); return link ? [{ person: String(person.id), identity: link.identity }] : []; }));
    const browserExpiries = new Map<string, number>();
    for (const person of Array.isArray(previousFile?.principals) ? previousFile.principals : []) {
      for (const entry of Array.isArray(person?.identities) ? person.identities : []) {
        const link = asLink(entry);
        if (link?.browserExpiresAt !== undefined) browserExpiries.set(link.identity, link.browserExpiresAt);
      }
    }
    if (browserSignIn) browserExpiries.set(browserSignIn.identity, browserSignIn.expiresAt);
    const previous = new Map<string, number>();
    // Aliases are the merge's record, not something the People dialog edits: a save keeps them.
    const aliasesOf = new Map(this.stored.map(principal => [principal.id, principal.aliases]));
    // Nor the home agent: a roster sent without it keeps it; an empty one (`setHomeAgent`) clears it.
    const homeOf = new Map(this.stored.map(principal => [principal.id, principal.homeAgentId]));
    for (const principal of this.stored) {
      for (const link of principal.links) {
        previous.set(`${principal.id}\0${link.identity}`, link.incarnation);
      }
    }
    const claimed = new Set<string>();
    const cleaned: StoredPrincipal[] = principals
      .filter(principal => principal.name.trim() !== "")
      .map(principal => ({
        id: principal.id,
        name: principal.name.trim(),
        role: principal.role,
        anchors: [...new Set((principal.anchors ?? []).map(a => a.trim().toLowerCase()).filter(Boolean))],
        aliases: [...new Set(principal.aliases ?? aliasesOf.get(principal.id) ?? [])],
        ...((principal.homeAgentId ?? homeOf.get(principal.id)) ? { homeAgentId: principal.homeAgentId ?? homeOf.get(principal.id) } : {}),
        links: [...new Set(principal.identities.map(identity => identity.trim()).filter(Boolean))]
          .filter(identity => {
            if (claimed.has(identity)) {
              this.warn(`${identity} is claimed twice; keeping the first claim, dropping it from ${principal.name}`);
              return false;
            }
            claimed.add(identity);
            return true;
          })
          .map(identity => ({
            identity,
            browserExpiresAt: browserExpiries.get(identity),
            incarnation:
              previous.get(`${principal.id}\0${identity}`) ?? this.incarnationOf(identity),
          })),
      }));
    // One id, one person. A file that already holds an id twice keeps its records through an unrelated save, so nobody is
    // lost; no save may put one more record under any id than the file had.
    const retained = new Map((previousFile?.principals ?? []).map(p => [p.id, p]));
    const preserve = (id: string, role: Role, links: IdentityLink[]) => {
      const old = retained.get(id);
      if (role !== "driver" || old?.role !== "driver" || !old.adminScopes || this.twice.has(id)) return undefined;
      return bindingOf(old.identities) === bindingOf(links) ? parseAdminScopes(old.adminScopes) : undefined;
    };
    const held = idCounts(previousFile?.principals ?? []);
    for (const [id, count] of idCounts(cleaned)) if (count > 1 && count > (held.get(id) ?? 0)) throw new RosterIdTwice(id);
    // Read under the lock, so the mode this save is checked against is the file's, not this process's cache.
    guardRoster(installationOf(previousFile), cleaned);
    const bootstrap = previousFile?.bootstrap ?? (previousFile?.principals?.length ? { disabled: true } : undefined);
    const contacts = (previousFile?.contacts ?? []).filter(row => !claimed.has(row.identity));
    const file: PrincipalsFile = {
      ...(contacts.length ? { contacts } : {}),
      ...(previousFile?.installation !== undefined ? { installation: previousFile.installation } : {}),
      ...(cleaned.length ? { bootstrap: { disabled: true, ...(bootstrap?.redeemedAt !== undefined ? { redeemedAt: bootstrap.redeemedAt, redeemedBy: bootstrap.redeemedBy } : {}) } } : bootstrap ? { bootstrap } : {}),
      principals: cleaned.map(principal => ({
        id: principal.id,
        name: principal.name,
        role: principal.role,
        identities: principal.links,
        adminScopes: preserve(principal.id, principal.role, principal.links),
        anchors: principal.anchors,
        ...(principal.aliases.length > 0 ? { aliases: principal.aliases } : {}),
        ...(principal.homeAgentId !== undefined ? { homeAgentId: principal.homeAgentId } : {}),
      })),
    };
    const after = new Set(cleaned.flatMap(person => person.links.map(link => `${person.id}\0${link.identity}`)));
    const taken = before.filter(link => !after.has(`${link.person}\0${link.identity}`)).map(link => link.identity);
    if (taken.length > 0) {
      try { this.signInsTaken(taken, by); }
      catch (error) {
        throw new Error(`The roster was not changed: what ${taken.join(", ")} made could not be ended (${error instanceof Error ? error.message : String(error)}).`);
      }
    }
    this.persist(file);
    });
  }

  private persist(file: PrincipalsFile): void {
    if (writeOrg(this.path, file)) { this.reload(); return; }
    mkdirSync(dirname(this.path), { recursive: true });
    const temp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    renameSync(temp, this.path);
    chmodSync(this.path, 0o600);
    this.reload();
  }

  /** Sets or clears (undefined) a roster person's home agent. False when nobody has that id. Who may do what is unchanged, so nothing is rechecked. */
  setHomeAgent(principalId: string, agentId: string | undefined): boolean {
    this.reload();
    if (!this.stored.some(principal => principal.id === principalId)) return false;
    this.write(this.list().map(principal => principal.id === principalId ? { ...principal, homeAgentId: agentId ?? "" } : principal), undefined, "roster");
    return true;
  }

  /**
   * Records a person's verified email, so a later channel identity carrying the same email links
   * to them (docs/48). No-op unless `identity` already belongs to a configured person: we anchor
   * a known person, never mint one from an email. Idempotent.
   */
  noteEmail(identity: string, email: string): void {
    this.reload();
    const anchor = emailAnchor(email);
    if (anchor === "email:") return;
    const owner = this.stored.find(p => p.links.some(l => l.identity === identity));
    if (owner === undefined) return;
    if (owner.anchors.includes(anchor)) return;
    this.save(this.list().map(p => (p.id === owner.id ? { ...p, anchors: [...(p.anchors ?? []), anchor] } : p)));
  }

  /**
   * Attaches an as-yet-unknown channel identity to the one person whose verified email matches
   * (docs/48). The safe, non-inventing half of the merge:
   *
   * - `linked` — exactly one configured person holds this email; the identity is now theirs.
   * - `conflict` — more than one person holds it; nothing is merged, and it is a person's call.
   * - `already` — the identity already belongs to someone; linkage is left alone.
   * - `no-match` — nobody holds this email; the identity stays the ad-hoc viewer it was.
   *
   * It never creates a principal and never moves an identity off its current owner: an email can
   * only pull a *new* identity toward a *known* person, never rewrite existing authority.
   */
  linkByEmail(identity: string, email: string): "linked" | "conflict" | "already" | "no-match" {
    this.reload();
    if (this.byIdentity.has(identity)) return "already";
    const anchor = emailAnchor(email);
    if (anchor === "email:") return "no-match";
    const holders = this.byAnchor.get(anchor) ?? [];
    if (holders.length === 0) return "no-match";
    if (holders.length > 1) {
      this.warn(`${anchor} is held by ${holders.length} people; not merging ${identity} — resolve it by hand`);
      return "conflict";
    }
    const owner = holders[0]!;
    this.save(
      this.list().map(p =>
        p.id === owner.id ? { ...p, identities: [...p.identities, identity.trim()] } : p
      )
    );
    return "linked";
  }

}

function asLink(entry: string | IdentityLink | unknown): IdentityLink | undefined {
  if (typeof entry === "string") {
    const identity = entry.trim();
    // Plain strings predate incarnations; they were all bound under the
    // grandfathered incarnation, which is 1 by definition.
    return identity === "" ? undefined : { identity, incarnation: 1 };
  }
  if (typeof entry === "object" && entry !== null) {
    const link = entry as Partial<IdentityLink>;
    if (typeof link.identity === "string" && link.identity.trim() !== "") {
      return {
        identity: link.identity.trim(),
        incarnation: typeof link.incarnation === "number" ? link.incarnation : 1,
        browserExpiresAt: Number.isFinite(link.browserExpiresAt) ? link.browserExpiresAt : undefined,
      };
    }
  }
  return undefined;
}

// Reject a stale grant if a sign-in moved between rendering the form and saving it.
function bindingOf(items: Array<string | IdentityLink>): string {
  const links = items.map(item => {
    const link = asLink(item);
    return JSON.stringify([link?.identity, link?.incarnation]);
  }).sort();
  return createHash("sha256").update(JSON.stringify(links)).digest("hex");
}

export const ADMIN_SCOPES = ["quotas", "audit", "storage"] as const;
export type AdminScope = typeof ADMIN_SCOPES[number];

export function parseAdminScopes(value: unknown): AdminScope[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const scopes = ADMIN_SCOPES.filter(key => value.includes(key));
  return scopes.length === value.length ? scopes : undefined;
}
