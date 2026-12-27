import { OAuthGate } from "../host/oauth.ts";
import { mayEnterBox } from "../box/membership.ts";
import { OrgReads } from "../host/org-reads.ts";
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
  buildScopedConnectorSecretId,
  isValidConnectorName,
  parseMcpServersJson,
  probeMcpEntry,
  sanitizeUrlSecrets,
  placeCredentials,
} from "../host/custom-connectors.ts";
import type { Grant } from "../host/vault.ts";
import { routineOutboundForHost } from "../host/routine-outbound.ts";
import { routineContentHash } from "../host/routine-grants.ts";
import { OrgConnectorStore } from "../host/org-connectors.ts";
import { OrgSharedCatalogStore } from "../host/org-shared-catalog.ts";
import { orgConnectorRoute } from "./org-connector-routes.ts";
import { orgSharedCatalogRoute } from "./org-shared-catalog-routes.ts";
import { topologyRoute, type TopologyRouteDeps } from "./topology-routes.ts";
import { apiError, type ApiError } from "./api-error.ts";
import type { Connection } from "../channels/status-line.ts";

export interface AppConnectorVault {
  list?(): readonly { id: string; grants: readonly Grant[] }[];
  heldValues?(): ReadonlyMap<string, string>;
  put?(id: string, value: string, grants: readonly Grant[], meta?: { label?: string }): void;
  setSecret?(input: { id: string; value: string; grants: Grant[]; description?: string }): void;
  remove?(id: string): boolean;
  removeSecret?(id: string): unknown;
}

/**
 * Whether a door's credentials exist — in the environment or saved in the config — read by the names the doors themselves
 * start from (server.ts): Feishu and DingTalk by the record id, uppercased; Telegram by `TELEGRAM_BOT_TOKEN` alone; a
 * tailmsg door needs none. The one answer for the sign-in doors, the first screen and the chat channels page (INV-2822).
 */
export function hasChannelCredentials(
  record: { id: string; type: string },
  envBase: string,
  savedEnv?: Readonly<Record<string, string | undefined>>,
  procEnv?: Readonly<Record<string, string | undefined>>,
): boolean {
  const has = (k: string) => {
    const v = procEnv?.[k] ?? savedEnv?.[k];
    return typeof v === "string" && v.trim() !== "";
  };
  if (record.type === "feishu") return has(`${envBase}_APP_ID`) && has(`${envBase}_APP_SECRET`);
  if (record.type === "dingtalk") return has(`${envBase}_CLIENT_ID`) && has(`${envBase}_CLIENT_SECRET`);
  if (record.type === "telegram") return has("TELEGRAM_BOT_TOKEN");
  return record.type === "tailmsg";
}

/** One chat channel as the settings page reads it: no secret, and the connection its chip shows. */
export interface ChatChannelSummary { id: string; type: string; name: string; running: boolean; connection: Connection; credentialsSet: boolean; detail?: string }

export function summarizeChatChannels(
  liveList: readonly { name: string; running: boolean; connection?: Connection; detail?: string }[],
  records: readonly { id: string; type: string; name?: string; credentialsSet?: boolean }[],
  hasCredentials?: (record: { id: string; type: string; name?: string }) => boolean,
  includeDetail = false,
): ChatChannelSummary[] {
  const live = new Map(liveList.map(c => [c.name, c]));
  return records.map(r => {
    const door = live.get(r.id);
    const on = door?.running === true;
    const creds = hasCredentials ? hasCredentials(r) : (r.credentialsSet === true || on);
    // The door's own account of its connection (INV-2856); a door that gives none is connected when it runs.
    const connection = !on ? "stopped" : door.connection ?? "connected";
    return { id: r.id, type: r.type, name: r.name || r.id, running: on, connection, credentialsSet: creds,
      ...(includeDetail && door?.detail !== undefined ? { detail: door.detail } : {}) };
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
  probe?: (entry: ParsedMcpEntry, secrets?: Readonly<Record<string, string>>) => Promise<McpProbeResult>;
  chatChannels?(includeDetail: boolean): ChatChannelSummary[];
  orgConnectors?: OrgConnectorStore;
  routineSnapshot?: import("../host/org-reads.ts").RoutineSnapshot;
  mayDelegate?: (record: import("../host/org-connectors.ts").OrgConnectorRecord, owner: string) => boolean;
  canReadOrg?: (record: import("../host/org-connectors.ts").OrgConnectorRecord) => boolean;
  orgCatalog?: OrgSharedCatalogStore;
  topology?: TopologyRouteDeps;
}

export interface AppConnectorRouteContext {
  route: string;
  locale: string;
  role: "admin" | "driver" | "viewer" | "none";
  /** The roster's id of who asks (`principals.resolve`); connections and the catalog key a person by it (INV-2810, INV-2819). */
  personId?: string;
  principalName?: string;
  isOrganisation: boolean;
  personalBoxId?: string;
  visibleBoxIds: readonly string[];
  ownAgentIds?: readonly string[];
  body(): Promise<Record<string, unknown>>;
  send(status: number, body: unknown): void;
  refusedAdmin?(): boolean;
  adminActRefused?(act: { act: string; subject: string; to?: string }): boolean;
  audit?(act: string, subject: string, detail?: string): void;
  log?(line: string): void;
}

/**
 * Whether a stored owner is the caller: their roster id, and only that (INV-3391). A record saved under a sign-in is not
 * matched through whoever holds that sign-in now, who may be somebody else; an owner nobody can prove is nobody.
 */
const isCaller = (ctx: Pick<AppConnectorRouteContext, "personId">, owner: string | undefined): boolean =>
  owner !== undefined && owner === ctx.personId;

function canMutateConnector(ctx: AppConnectorRouteContext, item: CustomConnectorRecord): boolean {
  if (ctx.role === "admin") return true;
  if (ctx.role !== "driver") return false;
  if (item.scope !== "sandbox") return false;
  if (isCaller(ctx, item.ownerPrincipalId)) return true;
  if (item.boxId && ctx.personalBoxId && item.boxId === ctx.personalBoxId) return true;
  return false;
}

/** Whether every grant on a Vault secret belongs solely to this caller (INV-2788). */
function callerOwnsVaultSecret(vault: AppConnectorVault, secretId: string, ctx: AppConnectorRouteContext): boolean {
  if (ctx.role === "admin") return true;
  if (ctx.role !== "driver") return false;
  if (!vault.list) return false;
  const found = vault.list().find(s => s.id === secretId);
  if (!found || found.grants.length === 0) return false;
  const ownAgents = new Set(ctx.ownAgentIds ?? []);
  return found.grants.every(g => {
    if (g.holder === "*") return false;
    if (g.holder.startsWith("principal:") && isCaller(ctx, g.holder.slice("principal:".length))) return true;
    if (ctx.personalBoxId && g.holder === `box:${ctx.personalBoxId}`) return true;
    if (g.holder.startsWith("agent:") && ownAgents.has(g.holder.slice(6))) return true;
    return false;
  });
}

/** Shared policy & sandbox-isolation gate for member connector writes (INV-2788). */
function checkMemberConnectorWrite(
  ctx: AppConnectorRouteContext,
  body: Record<string, unknown>,
  policy: { allowMemberCustomMcp: boolean },
): { status: number; body: ApiError } | null {
  if (ctx.role === "admin") return null;
  if (!policy.allowMemberCustomMcp) return { status: 403, body: apiError("apps-member-disabled") };
  if (body.riskAcknowledged !== true) return { status: 400, body: apiError("apps-risk-required") };
  const targetBox = typeof body.boxId === "string" && body.boxId.trim() ? body.boxId.trim() : ctx.personalBoxId;
  if (!ctx.personalBoxId || !targetBox || targetBox !== ctx.personalBoxId || body.scope === "installation") {
    return { status: 403, body: apiError("apps-personal-sandbox-only") };
  }
  return null;
}

/** Removes the given connector secrets nothing references any more, those the caller may manage. */
function dropUnusedSecrets(deps: AppConnectorRouteDeps, ctx: AppConnectorRouteContext, ids: readonly string[]): void {
  const stillReferenced = new Set(deps.store.listAll().flatMap(item => item.secretIds));
  for (const secretId of ids) {
    if (stillReferenced.has(secretId)) continue;
    if (deps.vault.list && !callerOwnsVaultSecret(deps.vault, secretId, ctx)) continue;
    if (deps.vault.removeSecret) deps.vault.removeSecret(secretId);
    else deps.vault.remove?.(secretId);
  }
}

/** What a probe fills each `${KEY}` of an entry with: the values just extracted from it, never stored to be read back. */
const secretsOf = (entry: ParsedMcpEntry): Record<string, string> => Object.fromEntries(entry.extractedSecrets.map(({ key, value }) => [key, value]));

function parseWizardInput(body: Record<string, unknown>): { ok: true; entries: ParsedMcpEntry[]; source: "wizard-url" | "wizard-json" } | { ok: false; refusal: ApiError | { error: string } } {
  const mode = body.mode === "json" ? "json" : "url";
  if (mode === "json") {
    const parsed = parseMcpServersJson(String(body.json ?? ""));
    if (!parsed.ok) return { ok: false, refusal: { error: parsed.error } };
    return { ok: true, entries: parsed.entries, source: "wizard-json" };
  }
  const name = String(body.name ?? "").trim();
  const rawUrl = String(body.url ?? "").trim();
  if (!name) return { ok: false, refusal: apiError("apps-name-required") };
  if (!isValidConnectorName(name)) return { ok: false, refusal: apiError("apps-name-invalid") };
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
  const urlSanitized = sanitizeUrlSecrets(parsedUrl.toString(), name);
  const authMode = body.authMode === "bearer" || body.authMode === "oauth"
    ? body.authMode
    : urlSanitized.extracted.length > 0 ? "bearer" : "none";
  const token = typeof body.token === "string" && body.token.trim() ? body.token.trim() : undefined;
  // A token typed into the form is a Bearer header; what came in the address goes back in the address (INV-2812).
  const tokenKey = `${name.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}_TOKEN`, bearer = authMode === "bearer" && token !== undefined;
  const extractedSecrets = [...urlSanitized.extracted, ...(bearer ? [{ key: tokenKey, value: token }] : [])];
  return {
    ok: true,
    source: "wizard-url",
    entries: [{ name, transport: "url", url: urlSanitized.sanitizedUrl, authMode, headers: bearer ? { Authorization: `Bearer \${${tokenKey}}` } : {}, extractedSecrets }],
  };
}

/**
 * Where a pasted command would run, asked before anything is saved (INV-2806). A stdio entry starts
 * on this computer — the host, outside every sandbox — so only an Admin may add one, and only after
 * confirming exactly that. A member's command is not offered: there is no way to start a stdio
 * server inside a member's sandbox, and starting it on the host would hand the member this computer.
 */
function stdioRefusal(admin: boolean, body: Record<string, unknown>, entries: readonly ParsedMcpEntry[], saving: boolean): ApiError | undefined {
  if (!entries.some(entry => entry.transport === "stdio")) return undefined;
  if (!admin) return apiError("apps-stdio-admin-only");
  if (saving && body.hostStdioConfirmed !== true) return apiError("apps-host-stdio-confirm");
  return undefined;
}

/**
 * Whether a name is already an installation-wide server's (INV-2806). Inside a box an installation
 * server keeps its name, so a box connector of that name would never be offered; it is refused at
 * save rather than shadowed later. An installation save may replace its own record of that name,
 * but not a server from config.json.
 */
function nameTaken(deps: AppConnectorRouteDeps, scope: "installation" | "sandbox", name: string): boolean {
  const own = new Set(deps.store.listAll().filter(item => item.scope === "installation").map(item => item.name.toLowerCase()));
  const shared = deps.mcpStatuses().filter(server => server.box === undefined).map(server => server.name.toLowerCase());
  const wanted = name.toLowerCase();
  return scope === "sandbox" ? own.has(wanted) || shared.includes(wanted) : shared.includes(wanted) && !own.has(wanted);
}

export function isAppConnectorRoute(route: string): boolean {
  return route.includes("/api/apps") || route.includes("/api/connectors") || route.includes("/api/org-connectors")
    || route.includes("/api/org-catalog") || route.includes("/api/org-topology") || route === "GET /api/chat-channels/summary";
}

export function readerSnapshot(host: () => import("../host/orchestrator.ts").Orchestrator): import("../host/org-reads.ts").RoutineSnapshot {
  return async (record, slug) => {
    if (!record.readerId || record.visibility.kind !== "boxes" || !slug) return;
    const live = await routineOutboundForHost(host(), {}).resolve(slug, record.readerId);
    if (!live?.contentHash || live.unverified || live.boxId !== record.visibility.boxIds[0] || live.slug !== slug) return;
    return { key: host().scheduler.keyOf({ slug, boxId: live.boxId }), definition: routineContentHash(live.files), fingerprint: live.contentHash };
  };
}

export function createOrgConnectorStores(home: string, vault: import("../host/vault.ts").Vault, registry: Pick<import("../agents/registry.ts").AgentRegistry, "boxOf">,
  directory: () => Pick<import("../host/principals.ts").Principals, "byId" | "list">,
  routineSnapshot?: import("../host/org-reads.ts").RoutineSnapshot) {
  const orgConnectors = new OrgConnectorStore(home);
  const mayDelegate = (record: import("../host/org-connectors.ts").OrgConnectorRecord, owner: string) => {
    const person = directory().byId(owner); // the grant keeps its owner's roster id
    if (!record.readerId || !person || person.id !== owner || person.role !== "admin" || !person.identities.length) return false;
    const box = registry.boxOf(record.readerId);
    return record.visibility.kind === "boxes" && record.visibility.boxIds[0] === box.id && mayEnterBox(box, owner);
  };
  const reads = new OrgReads(orgConnectors, vault, undefined, (who, record) => {
    try {
      const box = registry.boxOf(who.agentId);
      if (box.id !== who.boxId) return false;
      if (who.principalId === undefined) {
        const run = who.routine?.(), grant = record.routineGrant;
        return !!run?.definition && !!grant && run.key === grant.key && run.definition === grant.definition && mayDelegate(record, grant.owner);
      }
      const people = directory(), stamp = who.orgReader;
      if (stamp?.gateway) return !people.list().length && stamp.member === who.principalId && mayEnterBox(box, stamp.member);
      const person = people.byId(who.principalId); // the turn's person, by roster id (connector-tools.ts)
      if (stamp && person?.id !== stamp.member) return false;
      return !!person && person.identities.length > 0 && person.role !== "viewer" && mayEnterBox(box, person.id);
    } catch { return false; }
  }, routineSnapshot);
  const oauth = new OAuthGate(vault, undefined, undefined, reads);
  const canReadOrg = (record: import("../host/org-connectors.ts").OrgConnectorRecord) => {
    if (!record.readerId) return false;
    try { return reads.allows(record, { agentId: record.readerId, boxId: registry.boxOf(record.readerId).id }); }
    catch { return false; }
  };
  return { oauth, orgStores: { orgConnectors, canReadOrg, routineSnapshot, mayDelegate, orgCatalog: new OrgSharedCatalogStore(home) } };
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
      // The roster id, which boxes and members are recorded under; the login id is not one (INV-2818).
      route: ctx.route, role: ctx.role, principalId: ctx.personId,
      body: ctx.body, send: ctx.send, refusedAdmin: () => ctx.refusedAdmin?.() ?? false,
    });
  }
  if (ctx.route.includes("/api/org-catalog") && deps.orgCatalog) {
    return orgSharedCatalogRoute(
      { store: deps.orgCatalog },
      {
        route: ctx.route, role: ctx.role, principalId: ctx.personId, principalName: ctx.principalName,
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
        store: deps.orgConnectors, canReadOrg: deps.canReadOrg, routineSnapshot: deps.routineSnapshot, mayDelegate: deps.mayDelegate,
        vault: {
          setSecret: i => { if (deps.vault.setSecret) deps.vault.setSecret(i); else deps.vault.put?.(i.id, i.value, i.grants, { label: i.description }); },
          removeSecret: id => { if (deps.vault.removeSecret) deps.vault.removeSecret(id); else deps.vault.remove?.(id); },
        },
      },
      {
        route: ctx.route, role: ctx.role, personId: ctx.personId,
        visibleBoxIds: ctx.visibleBoxIds, body: ctx.body, send: ctx.send,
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
    ctx.send(200, { channels: deps.chatChannels?.(ctx.role === "admin") ?? [], isOrganisation: ctx.isOrganisation });
    return true;
  }
  if (!ctx.route.includes("/api/apps")) return false;
  deps.store.migrateLegacySecretIds(deps.vault);
  if (ctx.role === "none" || ctx.role === "viewer") {
    ctx.send(403, apiError("apps-denied"));
    return true;
  }
  const admin = ctx.role === "admin";
  const probeFn = deps.probe ?? ((entry, token) => probeMcpEntry(entry, token));

  if (ctx.route === "GET /api/apps") {
    const policy = deps.store.policy();
    const runtimeAll = deps.mcpStatuses();
    // A record's server is the one of its own box and name (INV-2806): a same-named server elsewhere is not its status.
    const runtimeByKey = new Map(runtimeAll.map(srv => [`${srv.box ?? ""}\u0000${srv.name}`, srv]));
    const visible = deps.store.listVisible({ admin, principalId: ctx.personId, visibleBoxIds: ctx.visibleBoxIds }).map(raw => {
      const item = !admin && raw.scope === "installation"
        ? (() => { const { command: _c, args: _a, env: _e, secretRefs: _r, ...rest } = raw; return { ...rest, secretIds: [] }; })()
        : raw;
      const live = item.kind === "mcp" ? runtimeByKey.get(`${item.scope === "sandbox" ? (item.boxId ?? "") : ""}\u0000${item.name}`) : undefined;
      if (!live) return item;
      return {
        ...item,
        status: !item.enabled ? "paused" as const : live.running ? "connected" as const : "error" as const,
        ...(!live.running && live.detail ? { lastError: live.detail } : {}),
      };
    });
    const oauthConnected = admin ? deps.oauthConnected() : [];
    const runtimeMcp = admin ? runtimeAll : [];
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
    // The test sends the same request a save would, so it asks the same questions first (INV-2807).
    const body = await ctx.body();
    const denied = checkMemberConnectorWrite(ctx, body, deps.store.policy());
    if (denied) {
      ctx.send(denied.status, denied.body);
      return true;
    }
    const parsed = parseWizardInput(body);
    if (!parsed.ok) {
      ctx.send(400, { ok: false, ...parsed.refusal });
      return true;
    }
    const scope: "installation" | "sandbox" = admin && body.scope !== "sandbox" ? "installation" : "sandbox";
    const stdio = stdioRefusal(admin && scope === "installation", body, parsed.entries, false);
    if (stdio) {
      ctx.send(400, { ok: false, ...stdio });
      return true;
    }
    const first = parsed.entries[0]!;
    const result = await probeFn(first, secretsOf(first));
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
    const denied = checkMemberConnectorWrite(ctx, body, policy);
    if (denied) {
      ctx.send(denied.status, denied.body);
      return true;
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
    if (scope === "sandbox" && (!boxId || !ctx.visibleBoxIds.includes(boxId))) {
      ctx.send(403, apiError("apps-change-denied"));
      return true;
    }
    const refused = stdioRefusal(admin && scope === "installation", body, parsed.entries, true)
      ?? (parsed.entries.some(entry => nameTaken(deps, scope, entry.name)) ? apiError("apps-name-taken") : undefined);
    if (refused) {
      ctx.send(refused.code === "apps-name-taken" ? 409 : 400, refused);
      return true;
    }
    if (ctx.adminActRefused?.({ act: "apps.mcp-save", subject: parsed.entries.map(e => e.name).join(","), to: scope })) return true;
    if (body.allowedTools !== undefined && !Array.isArray(body.allowedTools)) {
      ctx.send(400, apiError("apps-tool-list"));
      return true;
    }
    const allowedTools = Array.isArray(body.allowedTools)
      ? body.allowedTools.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : undefined;
    const saved: CustomConnectorRecord[] = [];
    for (const entry of parsed.entries) {
      const replaced = deps.store.listAll().find(item => item.name.toLowerCase() === entry.name.toLowerCase() && item.scope === scope && (item.boxId ?? "") === (boxId ?? ""));
      const secretIds: string[] = [];
      const secretRefs: Record<string, string> = {};
      for (const secret of entry.extractedSecrets) {
        const secretId = buildScopedConnectorSecretId(scope, boxId, entry.name, secret.key);
        const grants: Grant[] = boxId ? [{ holder: `box:${boxId}` }] : [{ holder: "*" }];
        if (deps.vault.setSecret) deps.vault.setSecret({ id: secretId, value: secret.value, grants, description: `${entry.name} (${secret.key})` });
        else deps.vault.put?.(secretId, secret.value, grants, { label: `${entry.name} (${secret.key})` });
        secretIds.push(secretId);
        secretRefs[secret.key] = secretId;
      }
      // Verify connection & discover tools server-side rather than trusting client-supplied claims (INV-2790).
      // A server the probe could not reach is saved switched off: nothing starts it (INV-2806).
      let verifiedStatus: "connected" | "paused" | "error" = "paused";
      let verifiedError: string | undefined;
      let discoveredTools: { name: string; description?: string }[] = [];
      if (entry.transport === "url") {
        const probeResult = await probeFn(entry, secretsOf(entry));
        verifiedStatus = probeResult.ok ? "connected" : "error";
        verifiedError = probeResult.ok ? undefined : (probeResult.error ?? "Connection failed.");
        discoveredTools = probeResult.ok ? probeResult.tools : [];
      } else {
        // Reached only by an Admin at installation scope who confirmed it starts on this computer (stdioRefusal).
        verifiedStatus = "connected";
      }
      // Only an explicit selection intersected with the server's own probe grants remote tools.
      const selected = entry.transport === "url"
        ? discoveredTools.map(tool => tool.name).filter(name => allowedTools?.includes(name))
        : allowedTools;
      if (selected?.length === 0 && verifiedStatus === "connected") verifiedStatus = "paused";
      const record = deps.store.upsert({
        name: entry.name,
        description: typeof body.description === "string" ? body.description.trim() || undefined : undefined,
        kind: "mcp",
        source: parsed.source,
        scope,
        boxId,
        ownerPrincipalId: ctx.personId,
        transport: entry.transport,
        url: entry.url,
        authMode: entry.authMode,
        command: entry.command,
        args: entry.args,
        ...(entry.env !== undefined ? { env: entry.env } : {}),
        ...(entry.headers !== undefined ? { headers: entry.headers } : {}),
        secretRefs,
        ...(entry.transport === "stdio" ? { hostStdioConfirmed: true } : {}),
        persistentPath: entry.persistentPath,
        secretIds,
        ownedSecretIds: secretIds,
        discoveredTools,
        ...(selected !== undefined ? { allowedTools: selected } : {}),
        enabled: verifiedStatus === "connected",
        backgroundSync: body.backgroundSync === true,
        status: verifiedStatus,
        ...(verifiedError ? { lastError: verifiedError } : {}),
        lastTestedAt: new Date().toISOString(),
      });
      saved.push(record);
      // What the record it replaced held and this one does not is removed, not left behind in the Vault (INV-2812).
      if (replaced?.ownedSecretIds) dropUnusedSecrets(deps, ctx, replaced.ownedSecretIds);
      ctx.audit?.("apps.mcp.save", record.name, `${record.scope}:${record.transport}`);
    }
    deps.reloadMcp?.();
    ctx.send(200, { ok: true, items: saved });
    return true;
  }

  if (ctx.route === "POST /api/apps/custom") {
    const body = await ctx.body();
    const policy = deps.store.policy();
    const denied = checkMemberConnectorWrite(ctx, body, policy);
    if (denied) {
      ctx.send(denied.status, denied.body);
      return true;
    }
    const secretId = String(body.secretId ?? "").trim();
    const name = String(body.name ?? "").trim();
    if (!secretId && !name) {
      ctx.send(400, apiError("apps-custom-missing"));
      return true;
    }
    if (secretId && !callerOwnsVaultSecret(deps.vault, secretId, ctx)) {
      ctx.send(403, apiError("apps-secret-denied"));
      return true;
    }
    const scope: "installation" | "sandbox" = admin && body.scope !== "sandbox" && !body.boxId ? "installation" : "sandbox";
    const targetBox = scope === "sandbox"
      ? (typeof body.boxId === "string" && body.boxId.trim() ? body.boxId.trim() : ctx.personalBoxId)
      : undefined;
    if (ctx.adminActRefused?.({ act: "apps.custom", subject: secretId || name, ...(targetBox ? { to: targetBox } : {}) })) return true;
    const record = secretId
      ? deps.store.registerFromAskSecret({
        secretId,
        description: typeof body.description === "string" ? body.description : undefined,
        agentId: typeof body.agentId === "string" ? body.agentId : undefined,
        boxId: targetBox,
        ownerPrincipalId: ctx.personId,
        ownsSecret: false,
      })
      : deps.store.upsert({
        name,
        description: typeof body.description === "string" ? body.description : undefined,
        kind: "custom",
        source: "chat",
        scope,
        boxId: targetBox,
        agentId: typeof body.agentId === "string" ? body.agentId : undefined,
        ownerPrincipalId: ctx.personId,
        secretIds: [],
        ownedSecretIds: [],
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
    if (!admin && body.enabled === true && existing.kind === "mcp" && !deps.store.policy().allowMemberCustomMcp) {
      ctx.send(403, apiError("apps-member-disabled"));
      return true;
    }
    if (ctx.adminActRefused?.({ act: "apps.toggle", subject: existing.name })) return true;
    // Switching on a server the probe never reached probes it again first: a failed record does not start (INV-2806).
    if (body.enabled === true && existing.kind === "mcp" && existing.transport === "url" && existing.status !== "connected" && existing.url) {
      // Probed as it connects: a record that keeps its credentials' places is filled from the Vault, an older one by its first secret as Bearer.
      const held = deps.vault.heldValues?.(), refs = existing.secretRefs ?? {};
      const legacy = existing.headers === undefined && !existing.url.includes("${"), token = existing.secretIds.map(sid => held?.get(sid)).find(value => typeof value === "string" && value.length > 0);
      const placed = legacy ? { url: existing.url, headers: token ? { Authorization: "Bearer ${TOKEN}" } : {} } : placeCredentials(existing.url, existing.headers, refs, held);
      const probed = await probeFn({ name: existing.name, transport: "url", url: placed.url, headers: placed.headers, extractedSecrets: [] }, legacy && token ? { TOKEN: token } : {});
      const current = deps.store.byId(id);
      if (!current || current.updatedAt !== existing.updatedAt) {
        ctx.send(409, apiError("apps-connection-changed"));
        return true;
      }
      deps.store.upsert({
        ...existing,
        status: probed.ok ? "connected" : "error",
        lastError: probed.ok ? undefined : (probed.error ?? "Connection failed."),
        lastTestedAt: new Date().toISOString(),
        ...(probed.ok ? { discoveredTools: probed.tools, allowedTools: (existing.allowedTools ?? (existing.discoveredTools ?? []).map(tool => tool.name)).filter(name => probed.tools.some(tool => tool.name === name)) } : {}),
      });
      if (!probed.ok) {
        ctx.send(400, apiError("apps-probe-failed"));
        return true;
      }
    }
    const offers = deps.store.byId(id)?.discoveredTools ?? [];
    const selected = Array.isArray(body.allowedTools) ? body.allowedTools.filter((x): x is string =>
      typeof x === "string" && !!x.trim() && (existing.transport !== "url" || offers.some(tool => tool.name === x))) : undefined;
    const updated = deps.store.toggle(id, {
      ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
      ...(typeof body.backgroundSync === "boolean" ? { backgroundSync: body.backgroundSync } : {}),
      ...(selected !== undefined ? { allowedTools: selected } : {}),
    });
    if (existing.kind === "mcp") deps.reloadMcp?.();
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
    if (ctx.adminActRefused?.({ act: "apps.remove", subject: existing.name })) return true;
    const removed = deps.store.remove(id);
    if (removed) {
      dropUnusedSecrets(deps, ctx, removed.ownedSecretIds ?? removed.secretIds.filter(sid => sid.startsWith("mcp_")));
      if (removed.kind === "mcp") deps.reloadMcp?.();
      ctx.audit?.("apps.remove", removed.name, removed.id);
    }
    ctx.send(200, { ok: true, removed });
    return true;
  }

  return false;
}
