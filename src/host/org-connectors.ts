/**
 * Organisation connections (INV-2781, INV-2810): what an admin records once for the organisation.
 *
 * Recording a connection grants no access. Only an explicit reader and box enable a fixed, host-side
 * GET with a managed token (INV-3041). Personal OAuth and shared templates remain records only.
 * Every connection stores its own opaque orgSecretId (INV-2810). Never share a secret ID based on a display name.
 * Vault grants stay empty: commands, sandboxes and browser fills never receive the secret.
 */

import { catalogStore, readOrg, writeOrg } from "./org-db.ts";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { agentboxHome } from "../config.ts";
import type { WriteAdminAct } from "./admin-ledger.ts";
import type { Grant } from "./vault.ts";

export type OrgConnectorMode = "oauth_app" | "managed_secret" | "shared_template";

/**
 * Who sees a connection. `teams` is only ever read from a record saved before INV-2810: a person belongs to no team
 * (agents do), so it never matched a member, and it is no longer accepted.
 */
export type OrgConnectorVisibility =
  | { kind: "all_members" }
  | { kind: "teams"; teams: string[] }
  | { kind: "boxes"; boxIds: string[] };

export interface MemberConnectorBinding {
  principalId: string;
  boxId: string;
  secretId?: string;
  boundAt: string;
}

export interface OrgConnectorRecord {
  id: string;
  name: string;
  description?: string;
  mode: OrgConnectorMode;
  provider?: string;
  clientId?: string;
  clientSecretId?: string;
  scopes?: string[];
  readerId?: string;
  routineGrant?: { owner: string; slug: string; key: string; definition: string; fingerprint: string };
  readRevision?: string;
  endpointUrl?: string;
  authHeader?: string;
  managedSecretId?: string;
  /** Its secret was lost to a name collision before INV-2810 (another connection's save overwrote or removed it): an admin enters it again. */
  secretNeeded?: true;
  transport?: "url" | "stdio";
  command?: string;
  args?: string[];
  secretSlotName?: string;
  visibility: OrgConnectorVisibility;
  enabled: boolean;
  memberBindings: Record<string, MemberConnectorBinding>;
  createdAt: string;
  updatedAt: string;
}

interface OrgConnectorsFile {
  items: OrgConnectorRecord[];
}

export function orgConnectorsPath(home: string = agentboxHome()): string {
  return join(home, "org-connectors.json");
}

export interface VisibilityCaller {
  admin: boolean;
  visibleBoxIds: readonly string[];
}

export function isOrgConnectorVisible(record: OrgConnectorRecord, caller: VisibilityCaller): boolean {
  if (caller.admin) return true;
  if (!record.enabled) return false;
  if (record.visibility.kind === "all_members") return true;
  if (record.visibility.kind === "boxes") {
    const boxSet = new Set(caller.visibleBoxIds);
    return record.visibility.boxIds.some(b => boxSet.has(b));
  }
  return false;
}

/** A vault id for one organisation secret: opaque and new each time, never derived from the connection's name. */
export function orgSecretId(kind: "oauth" | "managed"): string {
  return `org_${kind}_${randomUUID().replaceAll("-", "")}`;
}

export class OrgConnectorStore {
  private stale = false;
  private snapshot: OrgConnectorRecord[] = [];
  private get items() {
    if (this.stale) this.reload();
    return this.snapshot;
  }
  /** Live diagnostics only. Permissions always come from the record. */
  private readonly failures = new Set<string>();
  readFailed(id: string): boolean { return this.failures.has(id); }
  noteRead(id: string, ok: boolean): void {
    if (ok) this.failures.delete(id);
    else this.failures.add(id);
  }
  private readonly filePath: string;

  constructor(home: string = agentboxHome()) {
    this.filePath = orgConnectorsPath(home);
    this.reload();
  }

  reload(): void {
    this.failures.clear();
    this.snapshot = [];
    const db = catalogStore(this.filePath);
    const content = db ? readOrg(this.filePath) : undefined;
    this.stale = false;
    if (content === undefined && (db || !existsSync(this.filePath))) return;
    try {
      const parsed = JSON.parse(content ?? readFileSync(this.filePath, "utf8")) as Partial<OrgConnectorsFile>;
      if (Array.isArray(parsed?.items)) this.snapshot = parsed.items;
    } catch {
      this.failures.clear();
      this.snapshot = [];
    }
  }

  private save(items: OrgConnectorRecord[]): void {
    try {
      if (catalogStore(this.filePath) && writeOrg(this.filePath, { items })) {
        this.snapshot = items;
        return;
      }
    } catch (error) { this.stale = true; throw error; }
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, `${JSON.stringify({ items }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.filePath);
    this.snapshot = items;
  }

  listAll(): OrgConnectorRecord[] {
    return this.items.map(item => ({ ...item, memberBindings: { ...item.memberBindings } }));
  }

  listVisible(caller: VisibilityCaller): OrgConnectorRecord[] {
    return this.listAll().filter(item => isOrgConnectorVisible(item, caller));
  }

  byId(id: string): OrgConnectorRecord | undefined {
    const found = this.items.find(item => item.id === id);
    return found ? { ...found, memberBindings: { ...found.memberBindings } } : undefined;
  }

  upsert(
    input: Omit<OrgConnectorRecord, "id" | "createdAt" | "updatedAt" | "memberBindings"> & { id?: string },
  ): OrgConnectorRecord {
    const now = new Date().toISOString();
    const existing = input.id ? this.items.find(item => item.id === input.id) : undefined;
    if (existing) {
      const updated: OrgConnectorRecord = {
        ...existing,
        ...input,
        routineGrant: undefined,
        readRevision: input.readerId ? randomUUID() : undefined,
        id: existing.id,
        memberBindings: existing.memberBindings,
        createdAt: existing.createdAt,
        updatedAt: now,
      };
      this.failures.delete(existing.id);
      this.save(this.items.map(item => item.id === existing.id ? updated : item));
      return { ...updated, memberBindings: { ...updated.memberBindings } };
    }
    const created: OrgConnectorRecord = {
      ...input,
      ...(input.readerId ? { readRevision: randomUUID() } : {}),
      id: input.id && input.id.trim() ? input.id.trim() : `orgc_${randomUUID().slice(0, 8)}`,
      memberBindings: {},
      createdAt: now,
      updatedAt: now,
    };
    this.save([...this.items, created]);
    return { ...created, memberBindings: {} };
  }

  remove(id: string): OrgConnectorRecord | undefined {
    const existing = this.byId(id);
    if (!existing) return undefined;
    this.failures.delete(id);
    this.save(this.items.filter(item => item.id !== id));
    return existing;
  }

  /** A personal key a member saved before INV-2810, when binding still pretended to work: they may remove it. No new binding is made. */
  unbindMember(id: string, principalId: string): MemberConnectorBinding | undefined {
    const existing = this.byId(id);
    if (!existing) return undefined;
    const removed = existing.memberBindings[principalId];
    if (!removed) return undefined;
    delete existing.memberBindings[principalId];
    existing.updatedAt = new Date().toISOString();
    this.save(this.items.map(item => item.id === id ? existing : item));
    return removed;
  }

  /** Changes stored fields without counting as a save (`updatedAt` stays): for the INV-2810 migration. */
  delegate(id: string, revision: string, grant?: OrgConnectorRecord["routineGrant"]) {
    const record = this.items.find(row => row.id === id && row.readRevision === revision);
    if (!record) return false;
    this.save(this.items.map(row => row === record ? { ...row, routineGrant: grant, readRevision: randomUUID(), updatedAt: new Date().toISOString() } : row));
    return true;
  }

  patch(id: string, change: Partial<Pick<OrgConnectorRecord, "clientSecretId" | "managedSecretId" | "secretNeeded">>): void {
    const existing = this.byId(id);
    if (!existing) return;
    this.failures.delete(id);
    if (existing.readerId) { existing.readRevision = randomUUID(); delete existing.routineGrant; }
    for (const [key, value] of Object.entries(change) as [keyof typeof change, unknown][]) {
      if (value === undefined) delete existing[key];
      else (existing as unknown as Record<string, unknown>)[key] = value;
    }
    this.save(this.items.map(item => item.id === id ? existing : item));
  }
}

/** What the migration needs of the vault: what it holds (no value), whether it could be read, and a write that keeps the value it does not name. */
export interface OrgSecretVault {
  list(): readonly { id: string; description: string; grants: readonly Grant[] }[];
  setSecret(input: { id: string; grants: Grant[] }): void;
  /** The vault file was there and could not be read (`Vault.unreadable`): it looks empty and is not. */
  readonly unreadable?: boolean;
}

/** The vault ids organisation connections use, before INV-2810 and since: reserved, never granted to anyone, never saved by another route. */
export function isOrgSecretId(id: string): boolean {
  return /^org_(oauth|managed)_/i.test(id);
}

const SECRET_FIELDS = ["clientSecretId", "managedSecretId"] as const;
type SecretUse = { record: OrgConnectorRecord; field: (typeof SECRET_FIELDS)[number] };

/** The connection a secret saved before INV-2810 says it belongs to: its description was `Org … secret (<name>)`. */
function describedOwner(description: string, uses: readonly SecretUse[]): SecretUse | undefined {
  const named = /^Org (?:managed proxy|OAuth client) secret \((.*)\)$/.exec(description)?.[1];
  const owners = named === undefined ? [] : uses.filter(use => use.record.name === named);
  return owners.length === 1 ? owners[0] : undefined;
}

/**
 * INV-2810, at every start and a no-op once done. Before it, an organisation secret was stored under an id made from the
 * connection's name with a grant to every agent (`*`). Two things are put right:
 *
 * - every vault secret under the reserved prefixes (`isOrgSecretId`) loses its grants, whether or not a connection
 *   still names it, so a lost record or an unreadable org-connectors.json cannot leave one readable;
 * - connections that shared one id (any two names of only Chinese characters did, and "GitHub" and "github!") stop
 *   sharing it. Whose value is under it is not guessed: only when the secret's old description names exactly one of
 *   them does that one keep it. Every other one, and any whose secret is gone (removing one connection removed the
 *   other's), is marked `secretNeeded` for an admin to enter it again. When the vault could not be read, no record is
 *   touched on this start: an empty-looking vault proves nothing gone.
 *
 * One `org-connector.secrets-migrated` line in the administration ledger names what changed, written before the change.
 */
export function migrateOrgConnectorSecrets(store: OrgConnectorStore, vault: OrgSecretVault, record: WriteAdminAct, log: (line: string) => void): void {
  const secrets = vault.list();
  const revoke = secrets.filter(secret => isOrgSecretId(secret.id) && secret.grants.length > 0).map(secret => secret.id);
  const reenter: SecretUse[] = [];
  if (vault.unreadable === true) {
    log("org-connectors: the vault could not be read; no connection's secret is marked missing on this start");
  } else {
    const held = new Map(secrets.map(secret => [secret.id, secret]));
    const users = new Map<string, SecretUse[]>();
    for (const item of store.listAll()) {
      for (const field of SECRET_FIELDS) {
        const id = item[field];
        if (id) users.set(id, [...(users.get(id) ?? []), { record: item, field }]);
      }
    }
    for (const [id, uses] of users) {
      const secret = held.get(id);
      const keeper = secret === undefined ? undefined : uses.length === 1 ? uses[0] : describedOwner(secret.description, uses);
      reenter.push(...uses.filter(use => use !== keeper));
    }
  }
  if (revoke.length === 0 && reenter.length === 0) return;
  try {
    record({ act: "org-connector.secrets-migrated", by: "host", items: [
      ...revoke.map(id => ({ kind: "org-secret", title: id, action: "made host-only" })),
      ...reenter.map(use => ({ kind: "org-connection", title: use.record.name, action: "secret to be entered again" })),
    ] });
  } catch (error) {
    log(`org-connectors: the ledger line for the secret migration could not be written: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const id of revoke) vault.setSecret({ id, grants: [] });
  for (const use of reenter) store.patch(use.record.id, { [use.field]: undefined, secretNeeded: true });
  log(`org-connectors: ${revoke.length} organisation secret(s) made host-only; ${reenter.length} connection(s) need their secret entered again`);
}
