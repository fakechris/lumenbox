/**
 * Organisation Unified Connectors store & security enforcement (INV-2781).
 * Supports three enterprise delivery modes:
 *   - `oauth_app`: Admin configures enterprise OAuth app once; members bind their personal account in 1 click
 *     without ever seeing clientSecret. Handover (`clearBindingsForBox`) wipes only the outgoing member's token.
 *   - `managed_secret`: Admin stores a shared secret in the org Vault; host proxy injects auth headers for
 *     in-scope sandboxes with zero plaintext ever entering the sandbox or model context.
 *   - `shared_template`: Admin publishes an MCP endpoint/command template with a personal secret slot;
 *     members activate it by supplying only their personal key.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { agentboxHome } from "../config.ts";

export type OrgConnectorMode = "oauth_app" | "managed_secret" | "shared_template";

export type OrgConnectorVisibility =
  | { kind: "all_members" }
  | { kind: "teams"; teams: string[] }
  | { kind: "boxes"; boxIds: string[] };

export interface OrgConnectorPolicyFloor {
  readOnly?: boolean;
  requireWriteApproval?: boolean;
  blockedTools?: string[];
}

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
  transport?: "url" | "stdio";
  command?: string;
  args?: string[];
  secretSlotName?: string;
  visibility: OrgConnectorVisibility;
  policyFloor: OrgConnectorPolicyFloor;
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
  teams: readonly string[];
  visibleBoxIds: readonly string[];
}

export function isOrgConnectorVisible(record: OrgConnectorRecord, caller: VisibilityCaller): boolean {
  if (caller.admin) return true;
  if (!record.enabled) return false;
  if (record.visibility.kind === "all_members") return true;
  if (record.visibility.kind === "teams") {
    const teamSet = new Set(caller.teams);
    return record.visibility.teams.some(t => teamSet.has(t));
  }
  const boxSet = new Set(caller.visibleBoxIds);
  return record.visibility.boxIds.some(b => boxSet.has(b));
}

export function isLockedByPolicyFloor(
  floor: OrgConnectorPolicyFloor,
  action: { isWrite: boolean; toolName?: string },
): { locked: boolean; reason?: "read_only" | "write_approval" | "blocked_tool" } {
  if (action.toolName && floor.blockedTools?.includes(action.toolName)) {
    return { locked: true, reason: "blocked_tool" };
  }
  if (action.isWrite && floor.readOnly) {
    return { locked: true, reason: "read_only" };
  }
  if (action.isWrite && floor.requireWriteApproval) {
    return { locked: true, reason: "write_approval" };
  }
  return { locked: false };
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

  bindMember(id: string, binding: MemberConnectorBinding): OrgConnectorRecord | undefined {
    const existing = this.items.find(item => item.id === id);
    if (!existing) return undefined;
    existing.memberBindings[binding.principalId] = binding;
    existing.updatedAt = new Date().toISOString();
    this.save();
    return { ...existing, memberBindings: { ...existing.memberBindings } };
  }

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

  /**
   * Handover cleanup (docs/123, INV-2753, INV-2781):
   * Clears all personal member bindings tied to a handed-over sandbox while keeping the
   * organisation's connector configuration intact for the successor.
   * Returns removed Vault secretIds so the caller can purge them from Vault.
   */
  clearBindingsForBox(boxId: string): { clearedCount: number; removedSecretIds: string[] } {
    let clearedCount = 0;
    const removedSecretIds: string[] = [];
    const now = new Date().toISOString();
    for (const item of this.items) {
      for (const [principalId, binding] of Object.entries(item.memberBindings)) {
        if (binding.boxId === boxId) {
          delete item.memberBindings[principalId];
          item.updatedAt = now;
          clearedCount++;
          if (binding.secretId) removedSecretIds.push(binding.secretId);
        }
      }
    }
    if (clearedCount > 0) this.save();
    return { clearedCount, removedSecretIds };
  }

  /**
   * Host-side proxy header builder for Mode B (`managed_secret`):
   * Enforces scope visibility and injects the managed secret strictly on the host side.
   */
  buildManagedProxyHeaders(
    id: string,
    caller: VisibilityCaller,
    resolveSecret: (secretId: string) => string | undefined,
  ): { ok: true; headers: Record<string, string> } | { ok: false; reason: "not_found" | "forbidden" | "not_managed" | "missing_secret" } {
    const record = this.byId(id);
    if (!record) return { ok: false, reason: "not_found" };
    if (record.mode !== "managed_secret") return { ok: false, reason: "not_managed" };
    if (!isOrgConnectorVisible(record, caller)) return { ok: false, reason: "forbidden" };
    if (!record.managedSecretId) return { ok: false, reason: "missing_secret" };
    const value = resolveSecret(record.managedSecretId);
    if (!value) return { ok: false, reason: "missing_secret" };
    const headerName = record.authHeader?.trim() || "Authorization";
    const headerValue = headerName.toLowerCase() === "authorization" && !/^(Bearer|Basic)\s+/i.test(value)
      ? `Bearer ${value}`
      : value;
    return { ok: true, headers: { [headerName]: headerValue } };
  }
}
