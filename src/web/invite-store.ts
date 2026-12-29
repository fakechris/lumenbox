/**
 * Invitation codes that outlive a restart (INV-2082).
 *
 * They lived in the web process's memory, which was harmless while a code lasted fifteen minutes. A
 * code may now last a week (INV-2056), and its card says "works once, until {when}": a Save & restart,
 * a door change or an upgrade in that week killed it without a word, and the person holding it was
 * turned away.
 *
 * What is kept is the sha256 of each code beside what it admits — the role, whose code it is, the
 * admin's note, when it expires — never the code itself, which is shown once, to the admin who made
 * it, and listed afterwards only by the process that made it. A redeemed code is deleted before the
 * roster is written, and the deletion is saved, so a code still works once. Expired codes are dropped
 * on load. The file is 0600 and replaced whole on every change.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { PendingInvite } from "./people-routes.ts";

interface StoredInvite extends PendingInvite { hash: string }

const hashOf = (code: string) => createHash("sha256").update(code, "utf8").digest("hex");
const ROLES = new Set(["admin", "driver", "viewer"]);

function valid(entry: Partial<StoredInvite> | null): entry is StoredInvite {
  return typeof entry?.hash === "string" && /^[0-9a-f]{64}$/.test(entry.hash) && ROLES.has(String(entry.role)) && typeof entry.expiresAt === "number" &&
    (entry.principalId === undefined || typeof entry.principalId === "string") && (entry.note === undefined || typeof entry.note === "string");
}

export class InviteStore {
  /** By hash. `code` is known only for the codes this process made. */
  private invites = new Map<string, { invite: PendingInvite; code?: string }>();
  private enabledForOrg = false;
  private readOnly = false;

  /** `path` undefined: memory only, as a test wants. */
  constructor(private readonly path?: string, warn: (line: string) => void = () => {}, now: number = Date.now(), private readonly organisation = false) {
    if (path === undefined || !existsSync(path)) return;
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as { invites?: Partial<StoredInvite>[]; allowOrganisationInvites?: boolean };
      this.enabledForOrg = parsed.allowOrganisationInvites === true;
      if (!this.enabled) {
        if (parsed.invites?.length) this.save();
        return;
      }
      for (const { hash, ...invite } of (parsed.invites ?? []).filter(valid)) if (invite.expiresAt >= now) this.invites.set(hash, { invite });
      if (this.invites.size !== (parsed.invites ?? []).length) this.save();
    } catch (error) {
      // Keep the unreadable file intact. An organisation with unknown policy stays closed.
      if (this.organisation) this.invites.clear();
      this.enabledForOrg = false;
      warn(`invites: ${path} is unreadable (${error instanceof Error ? error.message : String(error)}); codes made before the restart do not work until it is fixed`);
      this.readOnly = true;
    }
  }

  get enabled(): boolean { return !this.organisation || this.enabledForOrg; }

  /** Policy and outstanding credentials change in the same atomic file replacement. */
  configure(enabled: boolean): void {
    if (!this.organisation || this.readOnly) throw new Error("Invitation policy unavailable");
    if (enabled === this.enabled) return;
    const old = this.invites;
    this.invites = new Map();
    this.enabledForOrg = enabled;
    try { this.save(); }
    catch (error) { this.invites = old; this.enabledForOrg = !enabled; throw error; }
  }

  private save(): void {
    if (this.path === undefined || this.readOnly) return;
    const invites = [...this.invites].map(([hash, { invite }]) => ({ hash, ...invite }));
    const partial = `${this.path}.partial`;
    writeFileSync(partial, `${JSON.stringify({ invites, allowOrganisationInvites: this.enabledForOrg }, null, 2)}\n`, { mode: 0o600 });
    chmodSync(partial, 0o600);
    renameSync(partial, this.path);
  }

  get(code: string): PendingInvite | undefined {
    if (!this.enabled) return undefined;
    const invite = this.invites.get(hashOf(code))?.invite;
    if (this.organisation && invite?.role === "admin" && (!invite.inviteId || code.length !== 16)) return undefined;
    return invite;
  }

  set(code: string, invite: PendingInvite): this {
    if (!this.enabled) throw new Error("Invitations disabled");
    this.invites.set(hashOf(code), invite.inviteId ? { invite } : { invite, code });
    this.save();
    return this;
  }

  delete(code: string): boolean {
    const gone = this.invites.delete(hashOf(code));
    if (gone) this.save();
    return gone;
  }

  /** Drops every code `drop` says to: the expired ones, or a removed person's. */
  dropWhere(drop: (invite: PendingInvite) => boolean): void {
    let changed = false;
    for (const [hash, { invite }] of this.invites) if (drop(invite)) changed = this.invites.delete(hash) || changed;
    if (changed) this.save();
  }

  /** The live codes; `code` is absent for one made before this process started, which nobody can show again. */
  list(): (PendingInvite & { code?: string })[] {
    return [...this.invites.values()].map(({ invite, code }) => ({ ...(code !== undefined ? { code } : {}), ...invite }));
  }
}
