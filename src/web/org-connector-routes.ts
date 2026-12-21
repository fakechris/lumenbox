/**
 * Web routes for organisation connections (INV-2781, INV-2810):
 *   - GET  /api/org-connectors          (admin & driver: the connections the caller may see; no secret, no credential in a URL or argument)
 *   - POST /api/org-connectors/save     (admin only, ledger-recorded)
 *   - POST /api/org-connectors/remove   (admin only, ledger-recorded)
 *   - POST /api/org-connectors/secret   (admin only, ledger-recorded: enters a connection's secret and nothing else)
 *   - POST /api/org-connectors/bind     (admin delegation to a routine version only, never a member key)
 *   - POST /api/org-connectors/unbind   (admin & driver: removes a personal key saved before INV-2810)
 *
 * Only a managed read explicitly assigned to one agent in one box is callable.
 */

import { readEndpoint } from "../host/org-reads.ts";
import type { Grant } from "../host/vault.ts";
import { sanitizeArgsSecrets, sanitizeUrlSecrets } from "../host/custom-connectors.ts";
import {
  isOrgConnectorVisible,
  orgSecretId,
  type OrgConnectorMode,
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
  routineSnapshot?: import("../host/org-reads.ts").RoutineSnapshot;
  mayDelegate?: (record: OrgConnectorRecord, owner: string) => boolean;
  canReadOrg?: (record: OrgConnectorRecord) => boolean;
  vault: OrgConnectorVault;
}

export interface OrgConnectorRouteContext {
  route: string;
  role: "admin" | "driver" | "viewer" | "none";
  /** The roster's id of who asks (`principals.resolve`), not the sign-in identity. */
  personId?: string;
  /** The sign-in identity, for a personal key saved under it before INV-2810; never a roster id. */
  identity?: string;
  visibleBoxIds: readonly string[];
  body(): Promise<Record<string, unknown>>;
  send(status: number, body: unknown): void;
  refusedAdmin(): boolean;
  adminActRefused(act: { act: string; subject: string; to?: string }): boolean;
  log(line: string): void;
}

/** A header name and nothing else: a value pasted here would be a credential shown to every member. */
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

/** `undefined` for a scope nobody can match: by team (a person is in no team) and by nothing at all. */
function parseVisibility(raw: unknown): OrgConnectorVisibility | undefined {
  if (typeof raw !== "object" || raw === null) return { kind: "all_members" };
  const obj = raw as Record<string, unknown>;
  if (obj.kind === "boxes" && Array.isArray(obj.boxIds)) {
    const boxIds = obj.boxIds.filter((b): b is string => typeof b === "string" && b.trim() !== "").map(b => b.trim());
    return boxIds.length > 0 ? { kind: "boxes", boxIds } : undefined;
  }
  return obj.kind === undefined || obj.kind === "all_members" ? { kind: "all_members" } : undefined;
}

/** A URL with its credentials (user:password, secret-like query values) taken out; an unreadable one is dropped. */
function cleanUrl(url: string | undefined, name: string): string {
  if (!url) return "";
  try {
    return sanitizeUrlSecrets(url, name).sanitizedUrl;
  } catch {
    return "";
  }
}

/** Whether what was typed into the URL, command or arguments carries a credential, which has no place there. */
function carriesCredential(name: string, url: string | undefined, command: string | undefined, args: readonly string[]): boolean {
  if (url && sanitizeUrlSecrets(url, name).extracted.length > 0) return true;
  return sanitizeArgsSecrets([...(command ? command.split(/\s+/) : []), ...args], name).extracted.length > 0;
}

function bindingOf(record: OrgConnectorRecord, ctx: Pick<OrgConnectorRouteContext, "personId" | "identity">) {
  const keys = [ctx.personId, ctx.identity].filter((k): k is string => k !== undefined);
  if (keys.length === 0) keys.push("default");
  for (const key of keys) if (record.memberBindings[key]) return { key, binding: record.memberBindings[key]! };
  return undefined;
}

function viewOf(record: OrgConnectorRecord, deps: OrgConnectorRouteDeps, ctx: Pick<OrgConnectorRouteContext, "personId" | "identity" | "role">) {
  const mine = bindingOf(record, ctx);
  return {
    id: record.id,
    name: record.name,
    description: record.description ?? "",
    mode: record.mode,
    provider: record.provider ?? "",
    clientId: record.clientId ?? "",
    hasClientSecret: Boolean(record.clientSecretId),
    hasManagedSecret: Boolean(record.managedSecretId),
    secretNeeded: record.secretNeeded === true,
    scopes: record.scopes ?? [],
    endpointUrl: cleanUrl(record.endpointUrl, record.name),
    authHeader: record.authHeader && HEADER_NAME.test(record.authHeader) ? record.authHeader : "",
    transport: record.transport ?? "url",
    command: record.command ? sanitizeArgsSecrets(record.command.split(/\s+/), record.name).sanitizedArgs.join(" ") : "",
    args: sanitizeArgsSecrets(record.args ?? [], record.name).sanitizedArgs,
    secretSlotName: record.secretSlotName ?? "",
    visibility: record.visibility,
    enabled: record.enabled,
    readerId: record.readerId,
    ...(ctx.role === "admin" ? { readRevision: record.readRevision, delegatedRoutine: record.routineGrant?.slug } : {}),
    inUse: deps.canReadOrg?.(record) ?? false,
    readFailed: deps.store.readFailed(record.id),
    hasSavedKey: Boolean(mine?.binding.secretId),
    updatedAt: record.updatedAt,
  };
}

export async function orgConnectorRoute(deps: OrgConnectorRouteDeps, ctx: OrgConnectorRouteContext): Promise<boolean> {
  if (!ctx.route.includes("/api/org-connectors")) return false;
  if (ctx.role === "none" || ctx.role === "viewer") {
    ctx.send(403, apiError("org-connectors-denied"));
    return true;
  }
  const callerScope = { admin: ctx.role === "admin", visibleBoxIds: ctx.visibleBoxIds };

  if (ctx.route === "GET /api/org-connectors") {
    ctx.send(200, { items: deps.store.listVisible(callerScope).map(item => viewOf(item, deps, ctx)) });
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
    const visibility = parseVisibility(body.visibility);
    if (!visibility) {
      ctx.send(400, apiError("org-connectors-scope-unsupported"));
      return true;
    }
    const text = (key: string) => (typeof body[key] === "string" ? (body[key] as string).trim() || undefined : undefined);
    const endpointUrl = text("endpointUrl"), command = text("command"), authHeader = text("authHeader");
    const args = Array.isArray(body.args) ? body.args.filter((a): a is string => typeof a === "string") : undefined;
    if (authHeader !== undefined && !HEADER_NAME.test(authHeader)) {
      ctx.send(400, apiError("org-connectors-auth-header-invalid"));
      return true;
    }
    if (endpointUrl !== undefined && !URL.canParse(endpointUrl)) {
      ctx.send(400, apiError("apps-url-invalid"));
      return true;
    }
    if (carriesCredential(name, endpointUrl, command, args ?? [])) {
      ctx.send(400, apiError("org-connectors-inline-secret"));
      return true;
    }
    const readerId = text("readerId");
    if (readerId && (mode !== "managed_secret" || visibility.kind !== "boxes" || visibility.boxIds.length !== 1 ||
      !readEndpoint(endpointUrl) || authHeader || !text("managedSecret"))) {
      ctx.send(400, apiError("org-connectors-read-invalid"));
      return true;
    }
    const to = readerId && visibility.kind === "boxes" ? [mode, visibility.boxIds[0], readerId].join("/") : mode;
    if (ctx.adminActRefused({ act: "org-connector.save", subject: name, to })) return true;

    const existing = typeof body.id === "string" && body.id.trim() ? deps.store.byId(body.id.trim()) : undefined;
    let clientSecretId = existing?.clientSecretId;
    let managedSecretId = existing?.managedSecretId;
    let secretNeeded = existing?.secretNeeded;
    // No grant at all: no agent's command, sandbox or browser fill may read an organisation secret (INV-2810).
    const rawClientSecret = typeof body.clientSecret === "string" ? body.clientSecret.trim() : "";
    if (mode === "oauth_app" && rawClientSecret) {
      clientSecretId = clientSecretId || orgSecretId("oauth");
      deps.vault.setSecret({ id: clientSecretId, value: rawClientSecret, grants: [], description: `Org OAuth client secret (${name}), host only` });
      secretNeeded = undefined;
    }
    const rawManagedSecret = typeof body.managedSecret === "string" ? body.managedSecret.trim() : "";
    if (mode === "managed_secret" && rawManagedSecret) {
      managedSecretId = managedSecretId || orgSecretId("managed");
      deps.vault.setSecret({ id: managedSecretId, value: rawManagedSecret, grants: [], description: `Org managed secret (${name}), host only` });
      secretNeeded = undefined;
    }

    const saved = deps.store.upsert({
      ...(existing ? { id: existing.id } : {}),
      name,
      description: text("description"),
      mode,
      provider: text("provider"),
      clientId: text("clientId"),
      clientSecretId,
      scopes: Array.isArray(body.scopes)
        ? body.scopes.filter((s): s is string => typeof s === "string" && s.trim() !== "")
        : typeof body.scopes === "string"
          ? body.scopes.split(/[\s,]+/).filter(Boolean)
          : undefined,
      endpointUrl,
      readerId,
      authHeader,
      managedSecretId,
      secretNeeded,
      transport: body.transport === "stdio" ? "stdio" : "url",
      command,
      args,
      secretSlotName: text("secretSlotName"),
      visibility,
      enabled: body.enabled !== false,
    });
    ctx.log(`org-connectors: saved ${saved.name} (${saved.mode})`);
    ctx.send(200, { ok: true, item: viewOf(saved, deps, ctx) });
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
    // A secret another connection still names stays: ids are unique now, but a record from before INV-2810 may share one.
    const stillNamed = new Set(deps.store.listAll().flatMap(item => [item.clientSecretId, item.managedSecretId]));
    for (const secretId of [existing.clientSecretId, existing.managedSecretId]) {
      if (secretId && !stillNamed.has(secretId)) deps.vault.removeSecret(secretId);
    }
    for (const binding of Object.values(existing.memberBindings)) {
      if (binding.secretId) deps.vault.removeSecret(binding.secretId);
    }
    ctx.log(`org-connectors: removed ${existing.name}`);
    ctx.send(200, { ok: true, removed: id });
    return true;
  }

  // The secret alone, for a connection whose secret was lost (`secretNeeded`) or is being replaced: no other field is
  // read or written, so what the card shows (cleaned URL, arguments, a legacy team scope) is never saved back.
  if (ctx.route === "POST /api/org-connectors/secret") {
    if (ctx.refusedAdmin()) return true;
    const body = await ctx.body();
    const record = deps.store.byId(String(body.id ?? "").trim());
    if (!record) {
      ctx.send(404, apiError("org-connectors-not-found"));
      return true;
    }
    const value = typeof body.secret === "string" ? body.secret.trim() : "";
    const field = record.mode === "oauth_app" ? "clientSecretId" : record.mode === "managed_secret" ? "managedSecretId" : undefined;
    if (!value || !field) {
      ctx.send(400, apiError("value-required"));
      return true;
    }
    if (ctx.adminActRefused({ act: "org-connector.secret", subject: record.name })) return true;
    const secretId = record[field] || orgSecretId(field === "clientSecretId" ? "oauth" : "managed");
    deps.vault.setSecret({ id: secretId, value, grants: [], description: `Org ${field === "clientSecretId" ? "OAuth client" : "managed"} secret (${record.name}), host only` });
    deps.store.patch(record.id, { [field]: secretId, secretNeeded: undefined });
    ctx.log(`org-connectors: secret entered for ${record.name}`);
    ctx.send(200, { ok: true, item: viewOf(deps.store.byId(record.id)!, deps, ctx) });
    return true;
  }

  if (ctx.route === "POST /api/org-connectors/bind") {
    const body = await ctx.body();
    if (body.routine !== undefined) {
      if (ctx.refusedAdmin()) return true;
      const owner = ctx.personId, record = deps.store.byId(String(body.id));
      const denied = () => { ctx.send(409, apiError("org-read-delegation")); return true; };
      if (!owner || !ctx.identity || !record?.readRevision || body.revision !== record.readRevision) return denied();
      let grant: OrgConnectorRecord["routineGrant"];
      if (body.routine !== null) {
        const slug = typeof body.routine === "string" ? body.routine.trim() : "";
        if (!slug || !deps.canReadOrg?.(record) || !deps.mayDelegate?.(record, owner)) return denied();
        const scope = await deps.routineSnapshot?.(record, slug).catch(() => undefined);
        if (!scope || !deps.mayDelegate(record, owner) || deps.store.byId(record.id)?.readRevision !== record.readRevision) return denied();
        if (body.fingerprint === undefined) { ctx.send(200, { fingerprint: scope.fingerprint }); return true; }
        if (scope.fingerprint !== body.fingerprint) return denied();
        grant = { ...scope, slug, owner };
      }
      if (ctx.adminActRefused({ act: "org-connector.delegate", subject: record.name, to: grant ? grant.slug + "/" + grant.fingerprint : "revoked" })) return true;
      if (!deps.store.delegate(record.id, record.readRevision, grant)) return denied();
      ctx.send(200, { ok: true });
      return true;
    }
    ctx.send(409, apiError("org-connectors-not-in-use"));
    return true;
  }

  if (ctx.route === "POST /api/org-connectors/unbind") {
    const body = await ctx.body();
    const id = String(body.id ?? "").trim();
    const record = deps.store.byId(id);
    const mine = record ? bindingOf(record, ctx) : undefined;
    const removed = mine ? deps.store.unbindMember(id, mine.key) : undefined;
    if (removed?.secretId) deps.vault.removeSecret(removed.secretId);
    const updated = deps.store.byId(id);
    ctx.send(200, { ok: true, item: updated ? viewOf(updated, deps, ctx) : null });
    return true;
  }

  return false;
}
