/**
 * Web routes for Organisation Unified Connectors (INV-2781):
 *   - GET  /api/org-connectors                (admin & driver: scoped view, zero secrets)
 *   - POST /api/org-connectors/save           (admin only, ledger-recorded)
 *   - POST /api/org-connectors/remove         (admin only, ledger-recorded)
 *   - POST /api/org-connectors/bind           (admin & driver: 1-click personal OAuth bind or personal template key)
 *   - POST /api/org-connectors/unbind         (admin & driver: remove own personal binding)
 *   - POST /api/org-connectors/handover-clear (admin only, ledger-recorded: wipes outgoing member's tokens for a box)
 */

import type { Grant } from "../host/vault.ts";
import {
  isOrgConnectorVisible,
  type OrgConnectorMode,
  type OrgConnectorPolicyFloor,
  type OrgConnectorRecord,
  type OrgConnectorStore,
  type OrgConnectorVisibility,
} from "../host/org-connectors.ts";
import { apiError } from "./api-error.ts";

export interface OrgConnectorVault {
  setSecret(input: { id: string; value: string; grants: Grant[]; description?: string }): void;
  removeSecret(id: string): unknown;
}

export interface OrgConnectorRouteDeps {
  store: OrgConnectorStore;
  vault: OrgConnectorVault;
}

export interface OrgConnectorRouteContext {
  route: string;
  role: "admin" | "driver" | "viewer" | "none";
  principalId?: string;
  personalBoxId?: string;
  teams: readonly string[];
  visibleBoxIds: readonly string[];
  body(): Promise<Record<string, unknown>>;
  send(status: number, body: unknown): void;
  refusedAdmin(): boolean;
  adminActRefused(act: { act: string; subject: string; to?: string }): boolean;
  log(line: string): void;
}

function parseVisibility(raw: unknown): OrgConnectorVisibility {
  if (typeof raw === "object" && raw !== null) {
    const obj = raw as Record<string, unknown>;
    if (obj.kind === "teams" && Array.isArray(obj.teams)) {
      const teams = obj.teams.filter((t): t is string => typeof t === "string" && t.trim() !== "").map(t => t.trim());
      if (teams.length > 0) return { kind: "teams", teams };
    }
    if (obj.kind === "boxes" && Array.isArray(obj.boxIds)) {
      const boxIds = obj.boxIds.filter((b): b is string => typeof b === "string" && b.trim() !== "").map(b => b.trim());
      if (boxIds.length > 0) return { kind: "boxes", boxIds };
    }
  }
  return { kind: "all_members" };
}

function parsePolicyFloor(raw: unknown): OrgConnectorPolicyFloor {
  if (typeof raw !== "object" || raw === null) return {};
  const obj = raw as Record<string, unknown>;
  const blockedTools = Array.isArray(obj.blockedTools)
    ? obj.blockedTools.filter((t): t is string => typeof t === "string" && t.trim() !== "").map(t => t.trim())
    : undefined;
  return {
    ...(obj.readOnly === true ? { readOnly: true } : {}),
    ...(obj.requireWriteApproval === true ? { requireWriteApproval: true } : {}),
    ...(blockedTools && blockedTools.length > 0 ? { blockedTools } : {}),
  };
}

function sanitizeRecord(record: OrgConnectorRecord, principalId?: string) {
  const myKey = principalId ?? "default";
  const myBinding = record.memberBindings[myKey];
  return {
    id: record.id,
    name: record.name,
    description: record.description ?? "",
    mode: record.mode,
    provider: record.provider ?? "",
    clientId: record.clientId ?? "",
    hasClientSecret: Boolean(record.clientSecretId),
    scopes: record.scopes ?? [],
    endpointUrl: record.endpointUrl ?? "",
    authHeader: record.authHeader ?? "",
    hasManagedSecret: Boolean(record.managedSecretId),
    transport: record.transport ?? "url",
    command: record.command ?? "",
    args: record.args ?? [],
    secretSlotName: record.secretSlotName ?? "",
    visibility: record.visibility,
    policyFloor: record.policyFloor,
    enabled: record.enabled,
    bound: Boolean(myBinding),
    boundAt: myBinding?.boundAt ?? null,
    bindingCount: Object.keys(record.memberBindings).length,
    updatedAt: record.updatedAt,
  };
}

export async function orgConnectorRoute(deps: OrgConnectorRouteDeps, ctx: OrgConnectorRouteContext): Promise<boolean> {
  if (!ctx.route.includes("/api/org-connectors")) return false;
  if (ctx.role === "none" || ctx.role === "viewer") {
    ctx.send(403, apiError("org-connectors-denied"));
    return true;
  }
  const admin = ctx.role === "admin";
  const callerScope = { admin, teams: ctx.teams, visibleBoxIds: ctx.visibleBoxIds };

  if (ctx.route === "GET /api/org-connectors") {
    const items = deps.store.listVisible(callerScope).map(item => sanitizeRecord(item, ctx.principalId));
    ctx.send(200, { items });
    return true;
  }

  if (ctx.route === "POST /api/org-connectors/save") {
    if (ctx.refusedAdmin()) return true;
    const body = await ctx.body();
    const name = String(body.name ?? "").trim();
    const mode = body.mode as OrgConnectorMode;
    if (!name) {
      ctx.send(400, apiError("org-connectors-name-required"));
      return true;
    }
    if (mode !== "oauth_app" && mode !== "managed_secret" && mode !== "shared_template") {
      ctx.send(400, apiError("org-connectors-mode-invalid"));
      return true;
    }
    if (ctx.adminActRefused({ act: "org-connector.save", subject: name, to: mode })) return true;

    const existing = typeof body.id === "string" && body.id.trim() ? deps.store.byId(body.id.trim()) : undefined;
    const slug = name.toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 40) || "conn";
    let clientSecretId = existing?.clientSecretId;
    let managedSecretId = existing?.managedSecretId;

    const rawClientSecret = typeof body.clientSecret === "string" ? body.clientSecret.trim() : "";
    if (mode === "oauth_app" && rawClientSecret) {
      clientSecretId = clientSecretId || `org_oauth_${slug}_secret`;
      deps.vault.setSecret({
        id: clientSecretId,
        value: rawClientSecret,
        grants: [{ holder: "*" }],
        description: `Org OAuth client secret (${name})`,
      });
    }

    const rawManagedSecret = typeof body.managedSecret === "string" ? body.managedSecret.trim() : "";
    if (mode === "managed_secret" && rawManagedSecret) {
      managedSecretId = managedSecretId || `org_managed_${slug}_secret`;
      // Host-only secret (no `sandbox: true` grant): never injected into sandbox environments.
      deps.vault.setSecret({
        id: managedSecretId,
        value: rawManagedSecret,
        grants: [{ holder: "*" }],
        description: `Org managed proxy secret (${name})`,
      });
    }

    const saved = deps.store.upsert({
      ...(existing ? { id: existing.id } : {}),
      name,
      description: typeof body.description === "string" ? body.description.trim() || undefined : undefined,
      mode,
      provider: typeof body.provider === "string" ? body.provider.trim() || undefined : undefined,
      clientId: typeof body.clientId === "string" ? body.clientId.trim() || undefined : undefined,
      clientSecretId,
      scopes: Array.isArray(body.scopes)
        ? body.scopes.filter((s): s is string => typeof s === "string" && s.trim() !== "")
        : typeof body.scopes === "string"
          ? body.scopes.split(/[\s,]+/).filter(Boolean)
          : undefined,
      endpointUrl: typeof body.endpointUrl === "string" ? body.endpointUrl.trim() || undefined : undefined,
      authHeader: typeof body.authHeader === "string" ? body.authHeader.trim() || undefined : undefined,
      managedSecretId,
      transport: body.transport === "stdio" ? "stdio" : "url",
      command: typeof body.command === "string" ? body.command.trim() || undefined : undefined,
      args: Array.isArray(body.args) ? body.args.filter((a): a is string => typeof a === "string") : undefined,
      secretSlotName: typeof body.secretSlotName === "string" ? body.secretSlotName.trim() || undefined : undefined,
      visibility: parseVisibility(body.visibility),
      policyFloor: parsePolicyFloor(body.policyFloor),
      enabled: body.enabled !== false,
    });
    ctx.log(`org-connectors: saved ${saved.name} (${saved.mode})`);
    ctx.send(200, { ok: true, item: sanitizeRecord(saved, ctx.principalId) });
    return true;
  }

  if (ctx.route === "POST /api/org-connectors/remove") {
    if (ctx.refusedAdmin()) return true;
    const body = await ctx.body();
    const id = String(body.id ?? "").trim();
    const existing = deps.store.byId(id);
    if (!existing) {
      ctx.send(404, apiError("org-connectors-not-found"));
      return true;
    }
    if (ctx.adminActRefused({ act: "org-connector.remove", subject: existing.name })) return true;
    deps.store.remove(id);
    if (existing.clientSecretId) deps.vault.removeSecret(existing.clientSecretId);
    if (existing.managedSecretId) deps.vault.removeSecret(existing.managedSecretId);
    for (const binding of Object.values(existing.memberBindings)) {
      if (binding.secretId) deps.vault.removeSecret(binding.secretId);
    }
    ctx.log(`org-connectors: removed ${existing.name}`);
    ctx.send(200, { ok: true, removed: id });
    return true;
  }

  if (ctx.route === "POST /api/org-connectors/bind") {
    const body = await ctx.body();
    const id = String(body.id ?? "").trim();
    const record = deps.store.byId(id);
    if (!record) {
      ctx.send(404, apiError("org-connectors-not-found"));
      return true;
    }
    if (!isOrgConnectorVisible(record, callerScope)) {
      ctx.send(403, apiError("org-connectors-denied"));
      return true;
    }
    if (record.mode === "managed_secret") {
      ctx.send(200, { ok: true, item: sanitizeRecord(record, ctx.principalId) });
      return true;
    }
    const principalKey = ctx.principalId ?? "default";
    const boxId = ctx.personalBoxId ?? "default";
    const personalSecret = typeof body.personalSecret === "string" ? body.personalSecret.trim() : "";
    if (record.mode === "shared_template" && record.secretSlotName && !personalSecret) {
      ctx.send(400, apiError("value-required"));
      return true;
    }
    let secretId: string | undefined;
    if (personalSecret) {
      secretId = `orgb_${record.id}_${principalKey.replace(/[^a-zA-Z0-9_]/g, "_")}`.slice(0, 72);
      const grants: Grant[] = ctx.principalId ? [{ holder: `principal:${ctx.principalId}` }] : [{ holder: `box:${boxId}` }];
      deps.vault.setSecret({
        id: secretId,
        value: personalSecret,
        grants,
        description: `${record.name} personal credential`,
      });
    }
    const updated = deps.store.bindMember(id, {
      principalId: principalKey,
      boxId,
      secretId,
      boundAt: new Date().toISOString(),
    });
    ctx.log(`org-connectors: member ${principalKey} bound ${record.name}`);
    ctx.send(200, { ok: true, item: updated ? sanitizeRecord(updated, ctx.principalId) : null });
    return true;
  }

  if (ctx.route === "POST /api/org-connectors/unbind") {
    const body = await ctx.body();
    const id = String(body.id ?? "").trim();
    const principalKey = ctx.principalId ?? "default";
    const removed = deps.store.unbindMember(id, principalKey);
    if (removed?.secretId) deps.vault.removeSecret(removed.secretId);
    const updated = deps.store.byId(id);
    ctx.send(200, { ok: true, item: updated ? sanitizeRecord(updated, ctx.principalId) : null });
    return true;
  }

  if (ctx.route === "POST /api/org-connectors/handover-clear") {
    if (ctx.refusedAdmin()) return true;
    const body = await ctx.body();
    const boxId = String(body.boxId ?? "").trim();
    if (!boxId) {
      ctx.send(400, apiError("org-connectors-box-required"));
      return true;
    }
    if (ctx.adminActRefused({ act: "org-connector.handover-clear", subject: boxId })) return true;
    const cleared = deps.store.clearBindingsForBox(boxId);
    for (const secretId of cleared.removedSecretIds) deps.vault.removeSecret(secretId);
    ctx.log(`org-connectors: handover cleared ${cleared.clearedCount} binding(s) for box ${boxId}`);
    ctx.send(200, { ok: true, clearedCount: cleared.clearedCount });
    return true;
  }

  return false;
}
