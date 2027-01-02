/**
 * Web routes for Password & Secret Vault (Secure Store) and Permissions & Guardrails Ledger (INV-2778).
 * Also hosts the legacy Admin `/api/vault*` endpoints moved out of server.ts to preserve file ceilings.
 *
 * Security invariants:
 *   - Plaintext secret values are NEVER returned by any read path.
 *   - Regular members (`driver`) only see and mutate credentials exclusively scoped to their own
 *     principal / personal sandbox / own agents — never organisation-wide `*` or another member's secrets.
 *   - Admin state mutations record an administration ledger act before taking effect.
 */

import { createHash } from "node:crypto";
import type { Grant, SecretView, Vault } from "../host/vault.ts";
import type { CustomConnectorRecord } from "../host/custom-connectors.ts";
import type { SiteSessionRecord } from "../protocol/browser-session.ts";
import type { BrowserRequest, BrowserResponse } from "../protocol/index.ts";
import type { PolicyGate } from "../host/policy.ts";
import type { Orchestrator } from "../host/orchestrator.ts";
import { apiKeyId, commandName, internalName, nameHandedBack, ownLoginId } from "../host/vault-names.ts";
import { isOrgSecretId } from "../host/org-connectors.ts";
import { apiError } from "./api-error.ts";
import type { BrowserSessionsDeps } from "./browser-sessions-routes.ts";
import type { Locale } from "../i18n/locale.ts";
import { clearEveryones, everyonesApprovals, type EveryonesApprovalsDeps, namedHolders, resetEveryones } from "./everyones-approvals.ts";

export interface StandingGrantSummary {
  fingerprint: string;
  agentId: string;
  principalId?: string;
  personId?: string;
  description: string;
}

export interface RoutinePermissionSummary {
  agentId: string;
  name: string;
  triggerType: string;
  enabled: boolean;
}

export interface SecurityCenterDeps {
  vault: Vault;
  neededBy(): Record<string, string[]>;
  /** A person's "ask me before every step", kept by the policy gate (INV-2820). */
  askModes: Pick<PolicyGate, "askMode" | "setAskMode">;
  connectors(opts: { admin: boolean; principalId?: string; visibleBoxIds: readonly string[] }): CustomConnectorRecord[];
  browserSites(): string[];
  browserSessions(): SiteSessionRecord[];
  revokeBrowserSession(record: SiteSessionRecord): Promise<boolean>;
  standingGrants(): StandingGrantSummary[];
  revokeStanding(fingerprint: string, by?: string): boolean;
  routines(): RoutinePermissionSummary[] | Promise<RoutinePermissionSummary[]>;
  /** Who is in the organisation and whose each sandbox is: for what an Admin does to everybody's (everyones-approvals.ts). */
  roster?: Pick<EveryonesApprovalsDeps, "people" | "boxes" | "boxOf">;
}

export interface SecurityCenterContext {
  route: string;
  role: "admin" | "driver" | "viewer" | "none";
  principalId?: string;
  /** The reader's language, for a Team sandbox's label. */
  locale?: Locale;
  /** False only on a single-machine installation, where the signed-out operator is its one person. */
  isOrganisation: boolean;
  personalBoxId?: string;
  visibleBoxIds: readonly string[];
  ownAgentIds: readonly string[];
  /** Every sandbox that is the caller's alone, a second one included, and the agents in them. Never a Team sandbox. */
  own: { boxIds: readonly string[]; agentIds: readonly string[] };
  seesAgent(agentId: string): boolean;
  seesGrant?(grant: StandingGrantSummary): boolean;
  body(): Promise<Record<string, unknown>>;
  send(status: number, body: unknown): void;
  refusedAdmin(): boolean;
  adminActRefused(act: { act: string; subject?: string; after?: string; to?: string; person?: string; box?: string; boxName?: string }): boolean;
  log(line: string): void;
}

/** The routes' dependencies, read off the server's own objects. */
export function securityCenterDeps(input: {
  vault: Vault;
  neededBy(): Record<string, string[]>;
  orchestrator: Pick<Orchestrator, "customConnectors" | "policy" | "scheduler" | "registry">;
  people: EveryonesApprovalsDeps["people"];
  /** What people call each personal sandbox, by its id. */
  boxNames(): ReadonlyMap<string, string>;
  browserSites(): string[];
  sessions: Pick<BrowserSessionsDeps, "store" | "dispatch">;
}): SecurityCenterDeps {
  const { orchestrator, sessions } = input;
  return {
    vault: input.vault,
    neededBy: input.neededBy,
    askModes: orchestrator.policy,
    connectors: opts => orchestrator.customConnectors.listVisible(opts),
    browserSites: input.browserSites,
    browserSessions: () => sessions.store.list(),
    revokeBrowserSession: r => revokeStoredBrowserSession(r, sessions.dispatch, (b, d, dom) => sessions.store.remove(b, d, dom)),
    standingGrants: () => orchestrator.policy.standingGrants(),
    revokeStanding: (fp, by) => orchestrator.policy.revokeStanding(fp, by),
    routines: async () => (await orchestrator.scheduler.status({ includeListeners: true }))
      .map(e => ({ agentId: e.agent ?? "", name: e.name, triggerType: e.schedule || "listener", enabled: e.paused !== true })),
    roster: {
      people: input.people,
      boxes: () => { const names = input.boxNames(); return orchestrator.registry.listBoxes().map(box => ({ ...box, name: names.get(box.id) ?? box.name })); },
      boxOf: id => (orchestrator.registry.has(id) ? orchestrator.registry.boxOf(id).id : undefined),
    },
  };
}

const ACCOUNT_PREFIX = "account:";

function ownedByCaller(secret: SecretView, ctx: SecurityCenterContext): boolean {
  if (ctx.role === "admin" && !ctx.isOrganisation) return true;
  if ((ctx.role !== "driver" && ctx.role !== "admin") || !secret.grants.length) return false;
  const ownHolders = new Set<string>();
  if (ctx.principalId) ownHolders.add(`principal:${ctx.principalId}`);
  if (ctx.personalBoxId) ownHolders.add(`box:${ctx.personalBoxId}`);
  for (const agentId of ctx.ownAgentIds) ownHolders.add(`agent:${agentId}`);
  if (ownHolders.size === 0) return false;
  return secret.grants.every(grant => grant.holder !== "*" && ownHolders.has(grant.holder));
}

function isOrgScoped(secret: SecretView): boolean {
  return secret.grants.length === 0 || secret.grants.some(grant => grant.holder === "*");
}

const mayInspect = (secret: SecretView, ctx: SecurityCenterContext): boolean =>
  ownedByCaller(secret, ctx) || (ctx.role === "admin" && isOrgScoped(secret));

function vaultInventory(deps: SecurityCenterDeps, ctx: SecurityCenterContext) {
  return deps.vault.list().map(secret => ({ ...(mayInspect(secret, ctx) ? secret : { id: secret.id, grants: secret.grants, restricted: true }), name: commandName(secret.id) }));
}

function extractMaskedAccount(description: string): { maskedAccount: string; label: string } {
  const parts = description.split(" · ").map(part => part.trim()).filter(Boolean);
  let maskedAccount = "";
  const rest: string[] = [];
  for (const part of parts) {
    if (part.startsWith(ACCOUNT_PREFIX)) {
      maskedAccount = part.slice(ACCOUNT_PREFIX.length).trim();
    } else if (!maskedAccount && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(part)) {
      maskedAccount = maskAccountIdentifier(part);
    } else {
      rest.push(part);
    }
  }
  return { maskedAccount, label: rest.join(" · ") };
}

function normalizeDomains(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw.filter((d): d is string => typeof d === "string")
    : typeof raw === "string"
      ? raw.split(/[\s,]+/)
      : [];
  const cleaned: string[] = [];
  for (const item of list) {
    const trimmed = item.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (trimmed && !cleaned.includes(trimmed)) cleaned.push(trimmed);
  }
  return cleaned;
}

function toSecureItem(secret: SecretView, lastUsed: Record<string, { at: string } | undefined>, ctx: SecurityCenterContext) {
  const kind: "website" | "api" = secret.domains && secret.domains.length > 0 ? "website" : "api";
  const { maskedAccount, label } = extractMaskedAccount(secret.description || "");
  return {
    id: secret.id,
    name: commandName(secret.id),
    kind,
    label: label || commandName(secret.id),
    maskedAccount,
    domains: secret.domains ?? [],
    grants: secret.grants,
    scope: isOrgScoped(secret) ? "organisation" : "personal",
    lastUsed: lastUsed[secret.id]?.at ?? null,
    canRemove: ctx.role === "admin" || ownedByCaller(secret, ctx),
  };
}

function canSaveOverSecret(secret: SecretView, ctx: SecurityCenterContext, scopeChoice: "organisation" | "personal"): boolean {
  if (ctx.role !== "admin") return ownedByCaller(secret, ctx);
  // An Admin saving a personal credential must never overwrite another member's personal secret
  // or silently downgrade an organisation `*` secret (INV-2792).
  if (scopeChoice === "personal" && ctx.principalId) {
    if (isOrgScoped(secret)) return false;
    return secret.grants.every(g => g.holder === `principal:${ctx.principalId}` || (ctx.personalBoxId !== undefined && g.holder === `box:${ctx.personalBoxId}`));
  }
  // An Admin saving an organisation credential must not overwrite a specific member's personal secret.
  if (scopeChoice === "organisation" && !isOrgScoped(secret)) {
    const ownPrincipal = ctx.principalId ? `principal:${ctx.principalId}` : undefined;
    return secret.grants.every(g => ownPrincipal !== undefined && g.holder === ownPrincipal);
  }
  return true;
}

function ownerTagFor(ctx: SecurityCenterContext, scopeChoice: "organisation" | "personal"): string {
  if (scopeChoice === "organisation") return "org";
  if (ctx.principalId) return `p_${ctx.principalId.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`;
  return "personal";
}

const SECRET_ID_MAX = 64;

/**
 * The id a save goes to. One longer than 64 characters keeps its start and ends in a hash of the whole, so two long
 * addresses that differ only past the cut are two secrets, not one overwriting the other (INV-2822). A site saved
 * before that under the cut id is still found there when the entry is for the same site.
 */
export function deriveSecretId(kind: "website" | "api", rawId: string, domains: string[], label: string, ownerTag: string, entries: readonly Pick<SecretView, "id" | "domains">[] = []): string {
  const explicit = rawId.trim();
  const base = explicit
    ? explicit
    : kind === "website"
      ? `site_${ownerTag}_${domains[0] ?? label}`
      : `${label}_${ownerTag}`;
  const slug = base.replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  const cased = kind === "api" ? slug.toUpperCase() : slug.toLowerCase();
  if (cased.length <= SECRET_ID_MAX) return cased;
  const cut = cased.slice(0, SECRET_ID_MAX);
  if (kind === "website" && entries.some(entry => entry.id === cut && domains.length > 0 && (entry.domains ?? []).includes(domains[0]!))) return cut;
  const hash = createHash("sha256").update(cased).digest("hex").slice(0, 8);
  return `${cased.slice(0, SECRET_ID_MAX - hash.length - 1)}_${kind === "api" ? hash.toUpperCase() : hash}`;
}

export async function securityCenterRoute(deps: SecurityCenterDeps, ctx: SecurityCenterContext): Promise<boolean> {
  // ── Legacy Admin Vault routes (moved from server.ts) ─────────────────────────
  if (ctx.route === "GET /api/vault") {
    if (ctx.refusedAdmin()) return true;
    ctx.send(200, { secrets: vaultInventory(deps, ctx), lastUsed: deps.vault.lastUses(), neededBy: deps.neededBy() });
    return true;
  }

  if (ctx.route === "POST /api/vault") {
    if (ctx.refusedAdmin()) return true;
    const body = await ctx.body();
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (id === "") {
      ctx.send(400, apiError("secret-needs-id"));
      return true;
    }
    // An organisation connection's secret is granted to nobody (INV-2810); its own page enters it, nothing here re-grants it.
    if (isOrgSecretId(id)) {
      ctx.send(400, apiError("secret-id-reserved"));
      return true;
    }
    const inventory = deps.vault.list();
    const existing = inventory.find(secret => secret.id === id);
    // This legacy grant editor has no scope selector. A command name must never create a competing raw binding.
    if (internalName(id) || (existing ? !mayInspect(existing, ctx) : inventory.some(secret => commandName(secret.id) === id))) {
      ctx.send(403, apiError("security-secret-denied"));
      return true;
    }
    const grants: Grant[] = Array.isArray(body.grants)
      ? (body.grants as Record<string, unknown>[])
          .filter(g => typeof g.holder === "string" && g.holder !== "")
          .map(g => ({
            holder: g.holder as string,
            ...(typeof g.expiresAt === "string" && g.expiresAt !== "" ? { expiresAt: g.expiresAt } : {}),
            ...(g.sandbox === true ? { sandbox: true as const } : {}),
          }))
      : [];
    const after = grants.map(grant => `${grant.holder}${grant.sandbox ? " +sandbox" : ""}`).join(", ");
    if (ctx.adminActRefused({ act: "vault.save", subject: id, after })) return true;
    deps.vault.setSecret({
      id,
      ...(typeof body.description === "string" ? { description: body.description } : {}),
      ...(typeof body.value === "string" && body.value.trim() !== "" ? { value: body.value } : {}),
      grants,
      ...(body.kind === "git" ? { kind: "git" as const } : body.kind === null ? { kind: null } : {}),
      ...(Array.isArray(body.domains)
        ? { domains: (body.domains as unknown[]).filter((d): d is string => typeof d === "string").map(d => d.trim()).filter(Boolean) }
        : typeof body.domains === "string"
          ? { domains: body.domains.split(",").map(d => d.trim()).filter(Boolean) }
          : {}),
    });
    ctx.log(`vault: saved secret ${id}`);
    ctx.send(200, { secrets: vaultInventory(deps, ctx) });
    return true;
  }

  if (ctx.route === "POST /api/vault/remove") {
    if (ctx.refusedAdmin()) return true;
    const body = await ctx.body();
    const id = String(body.id ?? "");
    const entries = deps.vault.list();
    if (!entries.some(secret => secret.id === id) && entries.some(secret => commandName(secret.id) === id)) {
      ctx.send(404, apiError("security-secret-not-found"));
      return true;
    }
    if (ctx.adminActRefused({ act: "vault.remove", subject: id })) return true;
    deps.vault.removeSecret(id);
    ctx.send(200, { secrets: vaultInventory(deps, ctx) });
    return true;
  }

  // ── Scoped Secure Store & Permissions Ledger (INV-2778) ──────────────────────
  if (!ctx.route.includes("/api/secure-store") && !ctx.route.includes("/api/permissions")) return false;
  if (ctx.role === "none" || ctx.role === "viewer") {
    ctx.send(403, apiError("security-denied"));
    return true;
  }
  const admin = ctx.role === "admin";

  if (ctx.route === "GET /api/secure-store") {
    // A read writes nothing: the personal own-box grant migration runs once at start (vault-box-grants.ts, INV-2808).
    const lastUsed = deps.vault.lastUses();
    const items = deps.vault.list().flatMap(secret => {
      if (mayInspect(secret, ctx)) return [toSecureItem(secret, lastUsed, ctx)];
      if (!admin) return [];
      return [{ ...toSecureItem({ id: secret.id, description: "", grants: secret.grants }, lastUsed, ctx), restricted: true }];
    });
    ctx.send(200, {
      websites: items.filter(item => item.kind === "website"),
      apiKeys: items.filter(item => item.kind === "api"),
      scope: admin ? "admin" : "personal",
      personalBoxId: ctx.personalBoxId ?? "",
      // The signed-out operator of an organisation has no personal scope; the page defaults to the organisation's (INV-2808).
      personalScope: !(ctx.isOrganisation && !ctx.principalId),
    });
    return true;
  }

  if (ctx.route === "POST /api/secure-store/save") {
    const body = await ctx.body();
    const kind: "website" | "api" = body.kind === "website" ? "website" : "api";
    const domains = kind === "website" ? normalizeDomains(body.domains ?? body.site) : [];
    const label = String(body.label ?? "").trim();
    const account = String(body.account ?? "").trim();
    // Never trim secret values: passwords and tokens may legitimately have leading/trailing whitespace (INV-2792).
    const value = typeof body.value === "string" ? body.value : "";
    const scopeChoice = admin && body.scope === "organisation" ? "organisation" : "personal";
    // The signed-out operator of an organisation is nobody's person: "personal" would mean everyone (INV-2808).
    if (scopeChoice === "personal" && !ctx.principalId && ctx.isOrganisation) {
      ctx.send(400, apiError("security-personal-needs-person"));
      return true;
    }
    const asked = nameHandedBack(String(body.id ?? "").trim(), ctx.principalId);
    if (asked === undefined) {
      ctx.send(400, apiError("secret-id-reserved"));
      return true;
    }
    const name = deriveSecretId(kind, asked, domains, label, ownerTagFor(ctx, scopeChoice),
      deps.vault.list().filter(row => canSaveOverSecret(row, ctx, scopeChoice))); // only what this caller holds may shape the id (INV-3380)

    if (kind === "website" && domains.length === 0) {
      ctx.send(400, apiError("security-site-required"));
      return true;
    }
    if (!name) {
      ctx.send(400, apiError("secret-needs-id"));
      return true;
    }
    if (isOrgSecretId(name)) {
      ctx.send(400, apiError("secret-id-reserved"));
      return true;
    }

    const holder = scopeChoice === "organisation" ? "*" : `principal:${ctx.principalId}`;
    const entries = deps.vault.list();
    const plain = entries.find(row => row.id === name);
    const editable = plain !== undefined && canSaveOverSecret(plain, ctx, scopeChoice);
    // An old client editing a literal entry without selecting a scope must not silently create a shadow of its own entry
    // or the organisation's. Another member's is neither, and answers as no entry does (INV-3380).
    const legacyEdit = body.scope === undefined && plain !== undefined && (editable || isOrgScoped(plain));
    const id = !ctx.isOrganisation || legacyEdit ? name
      : kind === "api" ? apiKeyId(entries, name, holder)
      : scopeChoice === "personal" && ctx.principalId ? ownLoginId(name, ctx.principalId, editable) : name;
    if (!id) {
      ctx.send(400, apiError("secret-id-reserved"));
      return true;
    }
    const existing = deps.vault.list().find(item => item.id === id);
    const mayEdit = existing !== undefined && canSaveOverSecret(existing, ctx, scopeChoice);
    // A value of only spaces is no value: nothing could sign in with it.
    const hasValue = value.trim() !== "";
    // A secret the caller may not save over answers as no secret does, so a save without a value cannot ask whether
    // somebody else's exists (INV-2793): only a write onto it is refused.
    if (!mayEdit && !hasValue) {
      ctx.send(400, apiError("value-required"));
      return true;
    }
    if (existing && !mayEdit) {
      ctx.send(403, apiError("security-secret-denied"));
      return true;
    }

    const sandboxFlag = body.sandbox === true ? ({ sandbox: true as const }) : {};
    let grants: Grant[];
    if (scopeChoice === "organisation") {
      grants = [{ holder: "*", ...sandboxFlag }];
    } else if (ctx.principalId) {
      grants = [{ holder: `principal:${ctx.principalId}`, ...sandboxFlag }];
    } else {
      // The signed-out operator of a personal installation is its one person: `*` so agents can resolve it (INV-2792).
      grants = [{ holder: "*", ...sandboxFlag }];
    }

    const descParts: string[] = [];
    if (account) descParts.push(`${ACCOUNT_PREFIX}${maskAccountIdentifier(account)}`);
    if (label) descParts.push(label);
    const description = descParts.join(" · ");

    if (admin && ctx.adminActRefused({ act: "secure-store.save", subject: id, to: scopeChoice })) return true;
    deps.vault.setSecret({
      id,
      description,
      ...(hasValue ? { value } : {}),
      ...(account ? { username: account } : {}),
      grants,
      ...(kind === "website" ? { domains } : {}),
    });
    ctx.log(`secure-store: saved ${kind} credential ${id} (${scopeChoice})`);
    const saved = deps.vault.list().find(item => item.id === id);
    ctx.send(200, { ok: true, item: saved ? toSecureItem(saved, deps.vault.lastUses(), ctx) : null });
    return true;
  }

  if (ctx.route === "POST /api/secure-store/remove") {
    const body = await ctx.body();
    const id = String(body.id ?? "").trim();
    const existing = deps.vault.list().find(item => item.id === id);
    // Do not distinguish "does not exist" from "belongs to someone else" (INV-2793).
    if (!existing || (!admin && !ownedByCaller(existing, ctx))) {
      ctx.send(404, apiError("security-secret-not-found"));
      return true;
    }
    if (ctx.adminActRefused({ act: "secure-store.remove", subject: id })) return true;
    deps.vault.removeSecret(id);
    ctx.log(`secure-store: removed credential ${id}`);
    ctx.send(200, { ok: true, removed: id });
    return true;
  }

  if (ctx.route === "GET /api/permissions/everyone" || ctx.route === "POST /api/permissions/everyone/reset" || ctx.route === "POST /api/permissions/everyone/clear-browser") {
    if (ctx.refusedAdmin()) return true;
    // A single-machine installation has nobody else: its two actions in Settings already act on everything.
    if (!ctx.isOrganisation || deps.roster === undefined) { ctx.send(404, {}); return true; }
    const everyone: EveryonesApprovalsDeps<SiteSessionRecord> = {
      ...deps.roster, locale: ctx.locale ?? "zh", by: ctx.principalId ?? "operator",
      grants: () => deps.standingGrants(), sessions: () => deps.browserSessions(),
      revoke: (fingerprint, by) => deps.revokeStanding(fingerprint, by), clear: session => deps.revokeBrowserSession(session),
      refused: act => ctx.adminActRefused(act),
    };
    if (ctx.route.startsWith("GET")) { ctx.send(200, everyonesApprovals(everyone)); return true; }
    const keys = namedHolders(await ctx.body());
    if (keys === undefined) { ctx.send(400, apiError("body-invalid")); return true; }
    const done = ctx.route.endsWith("/reset") ? resetEveryones(everyone, keys) : await clearEveryones(everyone, keys);
    if (done !== undefined) ctx.send(done.status, done.body);
    return true;
  }

  // Whose things the two quick actions act on. In an organisation: the caller's own sandboxes and the agents in them,
  // an Admin's press included. On a single-machine installation the Owner is everybody, so everything.
  const wholeInstallation = admin && !ctx.isOrganisation;
  const ownBoxes = new Set(ctx.own.boxIds), ownAgents = new Set(ctx.own.agentIds);

  if (ctx.route === "GET /api/permissions") {
    const pref = deps.askModes.askMode(ctx.principalId);
    const connectors = deps.connectors({ admin, principalId: ctx.principalId, visibleBoxIds: ctx.visibleBoxIds })
      .map(item => ({
        id: item.id,
        name: item.name,
        kind: item.kind,
        scope: item.scope,
        enabled: item.enabled,
        toolCount: item.discoveredTools.length,
      }));
    // Members only see their own personal sandboxes' browser sessions and their own agents' standing grants (INV-2793).
    const sessions = deps.browserSessions().filter(s => admin || ownBoxes.has(s.boxId));
    const allowedSites = admin ? deps.browserSites() : [];
    const websites = [
      ...sessions.map(s => ({
        kind: "session" as const,
        domain: !ctx.isOrganisation || ctx.visibleBoxIds.includes(s.boxId) ? s.domain : "",
        boxId: s.boxId,
        cookieCount: s.cookieCount,
        importedAt: s.importedAt,
      })),
      ...allowedSites
        .filter(site => !sessions.some(s => s.domain === site && (!ctx.isOrganisation || ctx.visibleBoxIds.includes(s.boxId))))
        .map(site => ({ kind: "allowlist" as const, domain: site, boxId: "", cookieCount: 0, importedAt: "" })),
    ];
    const local = deps.standingGrants().flatMap(grant => {
      if (!(admin ? ctx.seesAgent(grant.agentId) : ownAgents.has(grant.agentId))) return [];
      if (ctx.seesGrant?.(grant) !== false) return [grant];
      return admin ? [{ ...grant, principalId: undefined, description: "", rule: undefined, restricted: true }] : [];
    });
    const routines = (await deps.routines()).filter(r => !r.agentId || (admin ? ctx.seesAgent(r.agentId) : ownAgents.has(r.agentId)));
    ctx.send(200, {
      defaultMode: pref.defaultMode,
      updatedAt: pref.updatedAt,
      counts: {
        connectors: connectors.length,
        websites: websites.length,
        local: local.length,
        routines: routines.length,
      },
      items: { connectors, websites, local, routines },
      browserSessionCount: sessions.length,
      quickActions: wholeInstallation ? "installation" : "own",
    });
    return true;
  }

  if (ctx.route === "POST /api/permissions/default") {
    const body = await ctx.body();
    const mode = body.defaultMode;
    if (mode !== "important_only" && mode !== "always_ask") {
      ctx.send(400, apiError("security-mode-invalid"));
      return true;
    }
    const subject = ctx.principalId ?? "default";
    if (ctx.adminActRefused({ act: "permissions.default", subject, to: mode })) return true;
    const saved = deps.askModes.setAskMode(ctx.principalId, mode, ctx.principalId ?? "operator");
    if (saved === undefined) { ctx.send(500, apiError("security-mode-unrecorded")); return true; }
    ctx.log(`permissions: default mode set to ${saved.defaultMode} (${subject})`);
    ctx.send(200, { ok: true, ...saved });
    return true;
  }

  if (ctx.route === "POST /api/permissions/reset") {
    const grants = deps.standingGrants().filter(grant => wholeInstallation || ownAgents.has(grant.agentId));
    const subject = wholeInstallation ? "all" : (ctx.principalId ?? "default");
    if (ctx.adminActRefused({ act: "permissions.reset", subject })) return true;
    const saved = deps.askModes.setAskMode(ctx.principalId, "important_only", ctx.principalId ?? "operator");
    if (saved === undefined) { ctx.send(500, apiError("security-mode-unrecorded")); return true; }
    const by = ctx.principalId ?? "operator";
    let revokedCount = 0;
    for (const grant of grants) {
      if (deps.revokeStanding(grant.fingerprint, by)) revokedCount++;
    }
    ctx.log(`permissions: reset defaults for ${subject} by ${by} (revoked ${revokedCount} standing grant(s))`);
    ctx.send(200, { ok: true, defaultMode: saved.defaultMode, revokedCount });
    return true;
  }

  if (ctx.route === "POST /api/permissions/clear-browser") {
    // Only the caller's own personal sandboxes; never fall back to shared/team sandboxes (INV-2793).
    const targetSessions = deps.browserSessions().filter(s => wholeInstallation || ownBoxes.has(s.boxId));
    const affectedBoxes = Array.from(new Set(targetSessions.map(s => s.boxId)));
    for (const boxId of affectedBoxes) {
      if (ctx.adminActRefused({ act: "permissions.clear-browser", subject: boxId })) return true;
    }
    let clearedCount = 0;
    const failedBoxes: string[] = [];
    for (const session of targetSessions) {
      const ok = await deps.revokeBrowserSession(session);
      if (ok) {
        clearedCount++;
      } else if (!failedBoxes.includes(session.boxId)) {
        failedBoxes.push(session.boxId);
      }
    }
    if (failedBoxes.length > 0) {
      ctx.log(`permissions: browser clear incomplete — offline sandbox(es): ${failedBoxes.join(", ")}`);
      ctx.send(503, { ...apiError("security-sandbox-offline"), clearedCount, failedBoxes });
      return true;
    }
    ctx.log(`permissions: cleared ${clearedCount} sandbox browser session(s) across ${affectedBoxes.join(",") || "none"}`);
    ctx.send(200, { ok: true, clearedCount });
    return true;
  }

  return false;
}

/** Helper to revoke one stored browser session: ONLY removes stored metadata after the live sandbox confirms revocation (INV-2793). */
export async function revokeStoredBrowserSession(
  record: SiteSessionRecord,
  dispatch: (boxId: string | undefined, request: BrowserRequest) => Promise<{ boxId: string; result: BrowserResponse | undefined }>,
  removeFromStore: (boxId: string, display: number, domain: string) => boolean
): Promise<boolean> {
  try {
    const reply = await dispatch(record.boxId, {
      op: "revoke_session",
      display: record.display,
      session: { domain: record.domain, origin: record.origin },
    });
    if (!reply.result) return false;
  } catch {
    return false;
  }
  return removeFromStore(record.boxId, record.display, record.domain);
}

export function maskAccountIdentifier(raw: string): string {
  const value = raw.trim();
  if (!value) return "";
  const at = value.indexOf("@");
  if (at > 0 && at < value.length - 1) {
    const user = value.slice(0, at);
    const domain = value.slice(at + 1);
    const dot = domain.lastIndexOf(".");
    const maskedUser = `${user[0]}***`;
    if (dot > 0 && dot < domain.length - 1) {
      return `${maskedUser}@${domain[0]}***${domain.slice(dot)}`;
    }
    return `${maskedUser}@${domain[0]}***`;
  }
  if (value.length <= 2) return `${value[0]}***`;
  return `${value.slice(0, 2)}***${value.slice(-1)}`;
}
