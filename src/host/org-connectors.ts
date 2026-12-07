/**
 * Organisation connections (INV-2781, INV-2810): what an admin records once for the organisation.
 *
 * Three kinds are recorded — an OAuth app (`oauth_app`), a shared secret for an endpoint (`managed_secret`) and an MCP
 * template with a personal key slot (`shared_template`) — and none of them is used by an agent yet: there is no OAuth
 * sign-in for members, no host proxy that sends the shared secret, no MCP server started from a template, and no
 * policy floor. The page says so; nothing here claims otherwise.
 *
 * The secrets an admin enters are kept in the vault with no grant at all (`grants: []`): no agent's command, sandbox or
 * browser fill can resolve them, and only an admin's deliberate scope grant could. Each one has an opaque id of its own
 * (`orgSecretId`), stored on the record, so two connections never share one, whatever their names.
 */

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
  private items: OrgConnectorRecord[] = [];
  private readonly filePath: string;

  constructor(home: string = agentboxHome()) {
    this.filePath = orgConnectorsPath(home);
    this.reload();
  }

  reload(): void {
    this.items = [];
    if (!existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<OrgConnectorsFile>;
      if (Array.isArray(parsed?.items)) this.items = parsed.items;
    } catch {
      this.items = [];
    }
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, `${JSON.stringify({ items: this.items }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.filePath);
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
        id: existing.id,
        memberBindings: existing.memberBindings,
        createdAt: existing.createdAt,
        updatedAt: now,
      };
      this.items = this.items.map(item => (item.id === existing.id ? updated : item));
      this.save();
      return { ...updated, memberBindings: { ...updated.memberBindings } };
    }
    const created: OrgConnectorRecord = {
      ...input,
      id: input.id && input.id.trim() ? input.id.trim() : `orgc_${randomUUID().slice(0, 8)}`,
      memberBindings: {},
      createdAt: now,
      updatedAt: now,
    };
    this.items.push(created);
    this.save();
    return { ...created, memberBindings: {} };
  }

  remove(id: string): OrgConnectorRecord | undefined {
    const existing = this.items.find(item => item.id === id);
    if (!existing) return undefined;
    this.items = this.items.filter(item => item.id !== id);
    this.save();
    return existing;
  }

  /** A personal key a member saved before INV-2810, when binding still pretended to work: they may remove it. No new binding is made. */
  unbindMember(id: string, principalId: string): MemberConnectorBinding | undefined {
    const existing = this.items.find(item => item.id === id);
    if (!existing) return undefined;
    const removed = existing.memberBindings[principalId];
    if (!removed) return undefined;
    delete existing.memberBindings[principalId];
    existing.updatedAt = new Date().toISOString();
    this.save();
    return removed;
  }

  /** Changes stored fields without counting as a save (`updatedAt` stays): for the INV-2810 migration. */
  patch(id: string, change: Partial<Pick<OrgConnectorRecord, "clientSecretId" | "managedSecretId" | "secretNeeded">>): void {
    const existing = this.items.find(item => item.id === id);
    if (!existing) return;
    for (const [key, value] of Object.entries(change) as [keyof typeof change, unknown][]) {
      if (value === undefined) delete existing[key];
      else (existing as unknown as Record<string, unknown>)[key] = value;
    }
    this.save();
  }
}

/** What the migration needs of the vault: the ids and grants it holds, and a write that keeps the value it does not name. */
export interface OrgSecretVault {
  list(): readonly { id: string; grants: readonly Grant[] }[];
  setSecret(input: { id: string; grants: Grant[] }): void;
}

const SECRET_FIELDS = ["clientSecretId", "managedSecretId"] as const;
type SecretUse = { record: OrgConnectorRecord; field: (typeof SECRET_FIELDS)[number] };

/**
 * INV-2810, at every start and a no-op once done. Before it, an organisation secret was stored under an id made from the
 * connection's name with a grant to every agent (`*`). Two things are put right:
 *
 * - every organisation secret loses its grants, so no agent can read it;
 * - connections that shared one id (any two names of only Chinese characters did, and "GitHub" and "github!") stop
 *   sharing it. The value under it is whichever connection saved last, so the one saved last (`updatedAt`) keeps it;
 *   each other one, and any whose secret is gone (removing one connection removed the other's), is marked
 *   `secretNeeded` for an admin to enter it again.
 *
 * One `org-connector.secrets-migrated` line in the administration ledger names what changed, written before the change.
 */
export function migrateOrgConnectorSecrets(store: OrgConnectorStore, vault: OrgSecretVault, record: WriteAdminAct, log: (line: string) => void): void {
  const held = new Map(vault.list().map(secret => [secret.id, secret]));
  const users = new Map<string, SecretUse[]>();
  for (const item of store.listAll()) {
    for (const field of SECRET_FIELDS) {
      const id = item[field];
      if (id) users.set(id, [...(users.get(id) ?? []), { record: item, field }]);
    }
  }
  const reenter: SecretUse[] = [];
  const revoke: string[] = [];
  for (const [id, list] of users) {
    const secret = held.get(id);
    const latest = [...list].sort((a, b) => b.record.updatedAt.localeCompare(a.record.updatedAt) || b.record.createdAt.localeCompare(a.record.createdAt))[0];
    reenter.push(...list.filter(use => secret === undefined || use !== latest));
    if (secret !== undefined && secret.grants.length > 0) revoke.push(id);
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
