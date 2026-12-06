/**
 * Web routes for "Connect Apps (Apps & MCP)" and conversational Custom connectors (INV-2777).
 * Kept out of server.ts to preserve file-size ceilings and keep role/sandbox isolation testable.
 */

import { CONNECTOR_DOORS } from "../host/mcp-connectors.ts";
import { TOOL_BUDGET_WARNING, type McpServerStatus } from "../host/mcp.ts";
import {
  type CustomConnectorRecord,
  type CustomConnectorStore,
  type McpProbeResult,
  type ParsedMcpEntry,
  parseMcpServersJson,
  probeMcpEntry,
} from "../host/custom-connectors.ts";
import type { Grant } from "../host/vault.ts";
import { OrgConnectorStore } from "../host/org-connectors.ts";
import { OrgSharedCatalogStore } from "../host/org-shared-catalog.ts";
import { orgConnectorRoute } from "./org-connector-routes.ts";
import { orgSharedCatalogRoute } from "./org-shared-catalog-routes.ts";
import { topologyRoute, type TopologyRouteDeps } from "./topology-routes.ts";
import { apiError, type ApiError } from "./api-error.ts";

export interface AppConnectorVault {
  put?(id: string, value: string, grants: readonly Grant[], meta?: { label?: string }): void;
  setSecret?(input: { id: string; value: string; grants: Grant[]; description?: string }): void;
  remove?(id: string): boolean;
  removeSecret?(id: string): unknown;
}

export function summarizeChatChannels(
  liveList: readonly { name: string; running: boolean }[],
  records: readonly { id: string; type: string; name?: string }[],
): { id: string; type: string; name: string; running: boolean; credentialsSet: boolean }[] {
  const live = new Map(liveList.map(c => [c.name, c.running]));
  return records.map(r => {
    const on = live.get(r.id) === true || (r.name ? live.get(r.name) === true : false);
    return { id: r.id, type: r.type, name: r.name || r.id, running: on, credentialsSet: on };
  });
}

export interface AppConnectorRouteDeps {
  store: CustomConnectorStore;
  vault: AppConnectorVault;
  oauthProviders(locale: string): unknown[];
  oauthConnected(): { id: string; provider: string; grants?: { holder: string }[] }[];
  oauthBegin?(input: { provider: string; clientId: string; clientSecret: string; grants: Grant[]; redirectUri: string; scopes?: string[] }): { url: string };
  oauthConnect?(input: { provider: string; clientId: string; clientSecret: string; grants: Grant[] }): Promise<{ provider: string }>;
  redirectUri?(): string;
  mcpStatuses(): McpServerStatus[];
  reloadMcp?(): void;
  probe?: (entry: ParsedMcpEntry, bearerToken?: string) => Promise<McpProbeResult>;
  chatChannels?(): { id: string; type: string; name: string; running: boolean; credentialsSet: boolean }[];
  orgConnectors?: OrgConnectorStore;
  orgCatalog?: OrgSharedCatalogStore;
  topology?: TopologyRouteDeps;
}

export interface AppConnectorRouteContext {
  route: string;
  locale: string;
  role: "admin" | "driver" | "viewer" | "none";
  principalId?: string;
  principalName?: string;
  isOrganisation: boolean;
  personalBoxId?: string;
  visibleBoxIds: readonly string[];
  teams?: readonly string[];
  body(): Promise<Record<string, unknown>>;
  send(status: number, body: unknown): void;
  refusedAdmin?(): boolean;
  adminActRefused?(act: { act: string; subject: string; to?: string }): boolean;
  audit?(act: string, subject: string, detail?: string): void;
  log?(line: string): void;
}

function canMutateConnector(ctx: AppConnectorRouteContext, item: CustomConnectorRecord): boolean {
  if (ctx.role === "admin") return true;
  if (ctx.role !== "driver") return false;
  if (item.scope !== "sandbox") return false;
  if (item.ownerPrincipalId && ctx.principalId && item.ownerPrincipalId === ctx.principalId) return true;
  if (item.boxId && ctx.personalBoxId && item.boxId === ctx.personalBoxId) return true;
  return false;
}

function parseWizardInput(body: Record<string, unknown>): { ok: true; entries: ParsedMcpEntry[]; bearerToken?: string; source: "wizard-url" | "wizard-json" } | { ok: false; refusal: ApiError | { error: string } } {
  const mode = body.mode === "json" ? "json" : "url";
  if (mode === "json") {
    const parsed = parseMcpServersJson(String(body.json ?? ""));
    if (!parsed.ok) return { ok: false, refusal: { error: parsed.error } };
    return { ok: true, entries: parsed.entries, source: "wizard-json" };
  }
  const name = String(body.name ?? "").trim();
  const rawUrl = String(body.url ?? "").trim();
  if (!name) return { ok: false, refusal: apiError("apps-name-required") };
  if (!rawUrl) return { ok: false, refusal: apiError("apps-url-required") };
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return { ok: false, refusal: apiError("apps-url-invalid") };
  }
  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    return { ok: false, refusal: apiError("apps-url-scheme") };
  }
  const authMode = body.authMode === "bearer" || body.authMode === "oauth" ? body.authMode : "none";
  const token = typeof body.token === "string" && body.token.trim() ? body.token.trim() : undefined;
  const extractedSecrets = authMode === "bearer" && token
    ? [{ key: `${name.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}_TOKEN`, value: token }]
    : [];
  return {
    ok: true,
    source: "wizard-url",
    bearerToken: token,
    entries: [{ name, transport: "url", url: parsedUrl.toString(), authMode, extractedSecrets }],
  };
}

export function isAppConnectorRoute(route: string): boolean {
  return route.includes("/api/apps") || route.includes("/api/connectors") || route.includes("/api/org-connectors")
    || route.includes("/api/org-catalog") || route.includes("/api/org-topology") || route === "GET /api/chat-channels/summary";
}

export function createOrgConnectorStores(home: string): { orgConnectors: OrgConnectorStore; orgCatalog: OrgSharedCatalogStore } {
  return { orgConnectors: new OrgConnectorStore(home), orgCatalog: new OrgSharedCatalogStore(home) };
}

export async function appConnectorRoute(deps: AppConnectorRouteDeps, ctx: AppConnectorRouteContext): Promise<boolean> {
  if (ctx.route === "GET /api/connectors") {
    if (ctx.refusedAdmin?.()) return true;
    ctx.send(200, { providers: deps.oauthProviders(ctx.locale), connected: deps.oauthConnected(), redirectUri: deps.redirectUri?.() ?? "" });
    return true;
  }
  if (ctx.route === "POST /api/connectors/begin" || ctx.route === "POST /api/connectors/connect") {
    if (ctx.refusedAdmin?.()) return true;
    const body = await ctx.body();
    const grants: Grant[] = typeof body.grant === "string" && body.grant.trim() !== "" ? [{ holder: body.grant.trim() }] : [];
    const input = { provider: String(body.provider ?? ""), clientId: String(body.clientId ?? ""), clientSecret: String(body.clientSecret ?? ""), grants };
    try {
      if (ctx.route === "POST /api/connectors/begin") {
        const redirectUri = deps.redirectUri?.() ?? "";
        const scopes = typeof body.scopes === "string" ? body.scopes.split(/[\s,]+/).filter(Boolean) : undefined;
        const started = deps.oauthBegin!({ ...input, redirectUri, ...(scopes !== undefined ? { scopes } : {}) });
        ctx.log?.(`connectors: ${input.provider} authorization started`);
        ctx.send(200, { url: started.url });
      } else {
        if (ctx.adminActRefused?.({ act: "connector.connect", subject: input.provider, ...(grants[0] ? { to: grants[0].holder } : {}) })) return true;
        const done = await deps.oauthConnect!(input);
        ctx.log?.(`connectors: ${done.provider} connected`);
        ctx.send(200, { connected: deps.oauthConnected() });
      }
    } catch (error) {
      ctx.send(400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }
  if (ctx.route.includes("/api/org-topology") && deps.topology) {
    return topologyRoute(deps.topology, {
      route: ctx.route, role: ctx.role, principalId: ctx.principalId,
      body: ctx.body, send: ctx.send, refusedAdmin: () => ctx.refusedAdmin?.() ?? false,
    });
  }
  if (ctx.route.includes("/api/org-catalog") && deps.orgCatalog) {
    return orgSharedCatalogRoute(
      { store: deps.orgCatalog },
      {
        route: ctx.route, role: ctx.role, principalId: ctx.principalId, principalName: ctx.principalName,
        personalBoxId: ctx.personalBoxId, body: ctx.body, send: ctx.send,
        refusedAdmin: () => ctx.refusedAdmin?.() ?? false,
        adminActRefused: a => ctx.adminActRefused?.(a) ?? false,
        log: line => ctx.log?.(line),
      },
    );
  }
  if (ctx.route.includes("/api/org-connectors") && deps.orgConnectors) {
    return orgConnectorRoute(
      {
        store: deps.orgConnectors,
        vault: {
          setSecret: i => { if (deps.vault.setSecret) deps.vault.setSecret(i); else deps.vault.put?.(i.id, i.value, i.grants, { label: i.description }); },
          removeSecret: id => { if (deps.vault.removeSecret) deps.vault.removeSecret(id); else deps.vault.remove?.(id); },
        },
      },
      {
        route: ctx.route, role: ctx.role, principalId: ctx.principalId, personalBoxId: ctx.personalBoxId,
        teams: ctx.teams ?? [], visibleBoxIds: ctx.visibleBoxIds, body: ctx.body, send: ctx.send,
        refusedAdmin: () => ctx.refusedAdmin?.() ?? false,
        adminActRefused: a => ctx.adminActRefused?.(a) ?? false,
        log: line => ctx.log?.(line),
      },
    );
  }
  if (ctx.route === "GET /api/chat-channels/summary") {
    if (ctx.role === "none" || ctx.role === "viewer") {
      ctx.send(403, apiError("apps-denied"));
      return true;
    }
    ctx.send(200, { channels: deps.chatChannels?.() ?? [], isOrganisation: ctx.isOrganisation });
    return true;
  }
  if (!ctx.route.includes("/api/apps")) return false;
  if (ctx.role === "none" || ctx.role === "viewer") {
    ctx.send(403, apiError("apps-denied"));
    return true;
  }
  const admin = ctx.role === "admin";
  const probeFn = deps.probe ?? ((entry, token) => probeMcpEntry(entry, token));

  if (ctx.route === "GET /api/apps") {
    const policy = deps.store.policy();
    const visible = deps.store.listVisible({ admin, principalId: ctx.principalId, visibleBoxIds: ctx.visibleBoxIds });
    const oauthConnected = admin ? deps.oauthConnected() : [];
    const runtimeMcp = admin ? deps.mcpStatuses() : [];
    const catalog = [
      ...CONNECTOR_DOORS.map(door => ({
        slug: door.slug,
        title: door.title,
        summary: door.summary,
        kind: "mcp-catalog" as const,
        setup: door.setup,
        upstream: door.upstream,
        credential: door.credential,
      })),
    ];
    const orgProvided = ctx.isOrganisation
      ? visible.filter(item => item.scope === "installation")
      : [];
    ctx.send(200, {
      connected: visible,
      oauthConnected,
      oauthProviders: admin ? deps.oauthProviders(ctx.locale) : [],
      runtimeMcp,
      catalog,
      orgProvided,
      policy: {
        allowMemberCustomMcp: policy.allowMemberCustomMcp,
        canAddCustomMcp: admin || (policy.allowMemberCustomMcp && !!ctx.personalBoxId),
        personalBoxId: ctx.personalBoxId ?? "",
        isOrganisation: ctx.isOrganisation,
        budget: TOOL_BUDGET_WARNING,
      },
    });
    return true;
  }

  if (ctx.route === "POST /api/apps/policy") {
    if (!admin) {
      ctx.send(403, apiError("apps-admin-only"));
      return true;
    }
    const body = await ctx.body();
    const allow = body.allowMemberCustomMcp !== false;
    if (ctx.adminActRefused?.({ act: "apps.policy", subject: "allowMemberCustomMcp", to: String(allow) })) return true;
    const updated = deps.store.setAllowMemberCustomMcp(allow);
    ctx.audit?.("apps.policy", "allowMemberCustomMcp", String(allow));
    ctx.send(200, { policy: updated });
    return true;
  }

  if (ctx.route === "POST /api/apps/mcp/test") {
    const policy = deps.store.policy();
    if (!admin) {
      if (!policy.allowMemberCustomMcp) {
        ctx.send(403, apiError("apps-member-disabled"));
        return true;
      }
      if (!ctx.personalBoxId) {
        ctx.send(403, apiError("apps-personal-sandbox-only"));
        return true;
      }
    }
    const body = await ctx.body();
    const parsed = parseWizardInput(body);
    if (!parsed.ok) {
      ctx.send(400, { ok: false, ...parsed.refusal });
      return true;
    }
    const first = parsed.entries[0]!;
    const result = await probeFn(first, parsed.bearerToken ?? first.extractedSecrets[0]?.value);
    ctx.send(200, {
      ...result,
      parsedName: first.name,
      transport: first.transport,
      persistentPath: first.persistentPath ?? "",
      entryCount: parsed.entries.length,
    });
    return true;
  }

  if (ctx.route === "POST /api/apps/mcp/save") {
    const body = await ctx.body();
    const policy = deps.store.policy();
    if (!admin) {
      if (!policy.allowMemberCustomMcp) {
        ctx.send(403, apiError("apps-member-disabled"));
        return true;
      }
      if (body.riskAcknowledged !== true) {
        ctx.send(400, apiError("apps-risk-required"));
        return true;
      }
      const targetBox = typeof body.boxId === "string" && body.boxId.trim() ? body.boxId.trim() : ctx.personalBoxId;
      if (!ctx.personalBoxId || !targetBox || targetBox !== ctx.personalBoxId || body.scope === "installation") {
        ctx.send(403, apiError("apps-personal-sandbox-only"));
        return true;
      }
    }
    const parsed = parseWizardInput(body);
    if (!parsed.ok) {
      ctx.send(400, parsed.refusal);
      return true;
    }
    const scope: "installation" | "sandbox" = admin && body.scope !== "sandbox" ? "installation" : "sandbox";
    const boxId = scope === "sandbox"
      ? (typeof body.boxId === "string" && body.boxId.trim() ? body.boxId.trim() : ctx.personalBoxId)
      : undefined;
    if (admin && ctx.adminActRefused?.({ act: "apps.mcp-save", subject: parsed.entries.map(e => e.name).join(","), to: scope })) return true;
    const allowedTools = Array.isArray(body.allowedTools)
      ? body.allowedTools.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : undefined;
    const discoveredTools = Array.isArray(body.discoveredTools)
      ? body.discoveredTools
        .filter((item): item is { name: string; description?: string } => typeof item === "object" && item !== null && typeof (item as { name?: unknown }).name === "string")
        .map(item => ({ name: item.name, ...(typeof item.description === "string" ? { description: item.description } : {}) }))
      : [];
    const saved: CustomConnectorRecord[] = [];
    for (const entry of parsed.entries) {
      const secretIds: string[] = [];
      for (const secret of entry.extractedSecrets) {
        const secretId = `mcp_${entry.name.toLowerCase().replace(/[^a-z0-9_]/g, "_")}_${secret.key}`.slice(0, 80);
        const grants: Grant[] = boxId ? [{ holder: `box:${boxId}` }] : [{ holder: "*" }];
        if (deps.vault.setSecret) deps.vault.setSecret({ id: secretId, value: secret.value, grants, description: `${entry.name} (${secret.key})` });
        else deps.vault.put?.(secretId, secret.value, grants, { label: `${entry.name} (${secret.key})` });
        secretIds.push(secretId);
      }
      const record = deps.store.upsert({
        name: entry.name,
        description: typeof body.description === "string" ? body.description.trim() || undefined : undefined,
        kind: "mcp",
        source: parsed.source,
        scope,
        boxId,
        ownerPrincipalId: ctx.principalId,
        transport: entry.transport,
        url: entry.url,
        authMode: entry.authMode,
        command: entry.command,
        args: entry.args,
        persistentPath: entry.persistentPath,
        secretIds,
        discoveredTools,
        ...(allowedTools && allowedTools.length > 0 ? { allowedTools } : {}),
        enabled: true,
        backgroundSync: body.backgroundSync === true,
        status: "connected",
        lastTestedAt: new Date().toISOString(),
      });
      saved.push(record);
      ctx.audit?.("apps.mcp.save", record.name, `${record.scope}:${record.transport}`);
    }
    if (scope === "installation") deps.reloadMcp?.();
    ctx.send(200, { ok: true, items: saved });
    return true;
  }

  if (ctx.route === "POST /api/apps/custom") {
    const body = await ctx.body();
    const secretId = String(body.secretId ?? "").trim();
    const name = String(body.name ?? "").trim();
    if (!secretId && !name) {
      ctx.send(400, apiError("apps-custom-missing"));
      return true;
    }
    const targetBox = typeof body.boxId === "string" && body.boxId.trim() ? body.boxId.trim() : ctx.personalBoxId;
    if (!admin && targetBox && ctx.personalBoxId && targetBox !== ctx.personalBoxId) {
      ctx.send(403, apiError("apps-custom-other-sandbox"));
      return true;
    }
    if (admin && ctx.adminActRefused?.({ act: "apps.custom", subject: secretId || name, ...(targetBox ? { to: targetBox } : {}) })) return true;
    const record = secretId
      ? deps.store.registerFromAskSecret({
        secretId,
        description: typeof body.description === "string" ? body.description : undefined,
        agentId: typeof body.agentId === "string" ? body.agentId : undefined,
        boxId: targetBox,
        ownerPrincipalId: ctx.principalId,
      })
      : deps.store.upsert({
        name,
        description: typeof body.description === "string" ? body.description : undefined,
        kind: "custom",
        source: "chat",
        scope: targetBox ? "sandbox" : "installation",
        boxId: targetBox,
        agentId: typeof body.agentId === "string" ? body.agentId : undefined,
        ownerPrincipalId: ctx.principalId,
        secretIds: [],
        discoveredTools: [],
        enabled: true,
        backgroundSync: false,
        status: "connected",
      });
    ctx.send(200, { ok: true, item: record });
    return true;
  }

  if (ctx.route === "POST /api/apps/toggle") {
    const body = await ctx.body();
    const id = String(body.id ?? "").trim();
    const existing = deps.store.byId(id);
    if (!existing) {
      ctx.send(404, apiError("apps-not-found"));
      return true;
    }
    if (!canMutateConnector(ctx, existing)) {
      ctx.send(403, apiError("apps-change-denied"));
      return true;
    }
    if (admin && ctx.adminActRefused?.({ act: "apps.toggle", subject: existing.name })) return true;
    const updated = deps.store.toggle(id, {
      ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
      ...(typeof body.backgroundSync === "boolean" ? { backgroundSync: body.backgroundSync } : {}),
      ...(Array.isArray(body.allowedTools) ? { allowedTools: body.allowedTools.filter((x): x is string => typeof x === "string") } : {}),
    });
    ctx.send(200, { ok: true, item: updated });
    return true;
  }

  if (ctx.route === "POST /api/apps/remove") {
    const body = await ctx.body();
    const id = String(body.id ?? "").trim();
    const existing = deps.store.byId(id);
    if (!existing) {
      ctx.send(404, apiError("apps-not-found"));
      return true;
    }
    if (!canMutateConnector(ctx, existing)) {
      ctx.send(403, apiError("apps-remove-denied"));
      return true;
    }
    if (admin && ctx.adminActRefused?.({ act: "apps.remove", subject: existing.name })) return true;
    const removed = deps.store.remove(id);
    if (removed) {
      for (const secretId of removed.secretIds) {
        if (deps.vault.removeSecret) deps.vault.removeSecret(secretId);
        else deps.vault.remove?.(secretId);
      }
      ctx.audit?.("apps.remove", removed.name, removed.id);
    }
    ctx.send(200, { ok: true, removed });
    return true;
  }

  return false;
}
