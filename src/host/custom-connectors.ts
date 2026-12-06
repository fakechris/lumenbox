/**
 * Custom MCP servers and conversational Custom connectors (INV-2777).
 *
 * Keeps metadata, scope (installation vs personal sandbox), discovered/pruned tool lists,
 * and organisation policy (`allowMemberCustomMcp`) in `<home>/custom-connectors.json`.
 * Plaintext secrets (Bearer tokens, API keys, env secrets) NEVER live in this file: callers
 * store them in the Vault and pass only Vault secret IDs here.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { browserDenied } from "../egress/hard-deny.ts";
import { plainAddress } from "../egress/address.ts";
import { TOOL_BUDGET_WARNING, type McpServerConfig } from "./mcp.ts";

export interface DiscoveredToolSummary {
  name: string;
  description?: string;
}

export interface CustomConnectorRecord {
  id: string;
  name: string;
  description?: string;
  kind: "mcp" | "custom";
  source: "wizard-url" | "wizard-json" | "chat";
  scope: "installation" | "sandbox";
  boxId?: string;
  agentId?: string;
  ownerPrincipalId?: string;
  transport?: "url" | "stdio";
  url?: string;
  authMode?: "none" | "bearer" | "oauth";
  command?: string;
  args?: string[];
  /** Persistent sandbox tool directory for stdio commands (`$LUMENBOX_TOOLS/...`, docs/122). */
  persistentPath?: string;
  /** Vault secret IDs linked to this connector (never plaintext values). */
  secretIds: string[];
  /** Vault secret IDs created and owned by this connector (only these may be deleted on remove). */
  ownedSecretIds?: string[];
  discoveredTools: DiscoveredToolSummary[];
  /** Optional pruned subset of tool names when total exceeds TOOL_BUDGET_WARNING. */
  allowedTools?: string[];
  enabled: boolean;
  backgroundSync: boolean;
  status: "connected" | "paused" | "error";
  lastError?: string;
  lastTestedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomConnectorsFile {
  version: 1;
  policy: {
    /** Organisation policy (Decision 2): regular members may add custom MCPs in their own sandbox by default. */
    allowMemberCustomMcp: boolean;
  };
  items: CustomConnectorRecord[];
}

export interface ParsedMcpEntry {
  name: string;
  transport: "url" | "stdio";
  url?: string;
  authMode?: "none" | "bearer" | "oauth";
  command?: string;
  args?: string[];
  persistentPath?: string;
  /** Extracted secret key/value pairs to store in Vault (stripped from config). */
  extractedSecrets: { key: string; value: string }[];
}

export interface McpProbeResult {
  ok: boolean;
  tools: DiscoveredToolSummary[];
  overBudget: boolean;
  budget: number;
  error?: string;
}

const SECRET_KEY_PATTERN = /(token|secret|key|auth|password|passwd|pwd|cookie|bearer|credential|api[-_]?key)/i;
const INLINE_SECRET_VALUE_RE = /^(?:Bearer\s+\S+|sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|lin_api_[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,})$/i;
const PERSISTENT_TOOLS_ROOT = "$LUMENBOX_TOOLS";

function sanitizeSlug(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "custom-mcp";
}

function toSecretKeyName(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "SECRET";
}

/** Builds a scope- and sandbox-isolated opaque Vault secret ID so same-name connectors never collide (INV-2788). */
export function buildScopedConnectorSecretId(
  scope: "installation" | "sandbox",
  boxId: string | undefined,
  connectorName: string,
  secretKey: string,
): string {
  const scopeTag = scope === "installation" ? "org" : `box_${sanitizeSlug(boxId || "sandbox")}`;
  const nameTag = sanitizeSlug(connectorName).replace(/-/g, "_");
  const keyTag = toSecretKeyName(secretKey);
  const suffix = randomUUID().slice(0, 8);
  return `mcp_${scopeTag}_${nameTag}_${keyTag}_${suffix}`.slice(0, 96);
}

/** Strips userinfo (`user:pass@`) and secret-like query parameters from a URL into extracted Vault secrets (INV-2788). */
export function sanitizeUrlSecrets(rawUrl: string, keyPrefix: string): {
  sanitizedUrl: string;
  extracted: { key: string; value: string }[];
} {
  const parsed = new URL(rawUrl);
  const extracted: { key: string; value: string }[] = [];
  const prefix = toSecretKeyName(keyPrefix);
  if (parsed.username || parsed.password) {
    if (parsed.username) extracted.push({ key: `${prefix}_URL_USER`, value: decodeURIComponent(parsed.username) });
    if (parsed.password) extracted.push({ key: `${prefix}_URL_PASSWORD`, value: decodeURIComponent(parsed.password) });
    parsed.username = "";
    parsed.password = "";
  }
  const secretParams: string[] = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    if (!v.trim() || v.trim().startsWith("${")) continue;
    if (SECRET_KEY_PATTERN.test(k) || INLINE_SECRET_VALUE_RE.test(v.trim())) {
      extracted.push({ key: `${prefix}_QUERY_${toSecretKeyName(k)}`, value: v.trim() });
      secretParams.push(k);
    }
  }
  for (const k of secretParams) parsed.searchParams.delete(k);
  return { sanitizedUrl: parsed.toString(), extracted };
}

/** Strips secret-like CLI flags and inline tokens from stdio args into extracted Vault secrets (INV-2788). */
export function sanitizeArgsSecrets(args: readonly string[], keyPrefix: string): {
  sanitizedArgs: string[];
  extracted: { key: string; value: string }[];
} {
  const extracted: { key: string; value: string }[] = [];
  const sanitizedArgs: string[] = [];
  const prefix = toSecretKeyName(keyPrefix);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const eqIdx = arg.indexOf("=");
    if (eqIdx > 0) {
      const lhs = arg.slice(0, eqIdx);
      const rhs = arg.slice(eqIdx + 1);
      if (rhs && !rhs.startsWith("${") && (SECRET_KEY_PATTERN.test(lhs) || INLINE_SECRET_VALUE_RE.test(rhs))) {
        const key = `${prefix}_ARG_${toSecretKeyName(lhs.replace(/^-+/, ""))}`;
        extracted.push({ key, value: rhs });
        sanitizedArgs.push(`${lhs}=\${${key}}`);
        continue;
      }
    }
    if (/^-{1,2}[A-Za-z0-9_-]+$/.test(arg) && SECRET_KEY_PATTERN.test(arg) && i + 1 < args.length) {
      const next = args[i + 1]!;
      if (next && !next.startsWith("-") && !next.startsWith("${")) {
        const key = `${prefix}_ARG_${toSecretKeyName(arg.replace(/^-+/, ""))}`;
        extracted.push({ key, value: next });
        sanitizedArgs.push(arg, `\${${key}}`);
        i++;
        continue;
      }
    }
    if (INLINE_SECRET_VALUE_RE.test(arg.trim())) {
      const key = `${prefix}_ARG_SECRET_${i}`;
      extracted.push({ key, value: arg.trim() });
      sanitizedArgs.push(`\${${key}}`);
      continue;
    }
    sanitizedArgs.push(arg);
  }
  return { sanitizedArgs, extracted };
}

/** Defense-in-depth redaction for any legacy record before returning it over the API (INV-2788). */
export function redactConnectorForRead(item: CustomConnectorRecord): CustomConnectorRecord {
  let url = item.url;
  if (url) {
    try {
      url = sanitizeUrlSecrets(url, item.name).sanitizedUrl;
    } catch {
      // Leave unparseable URLs untouched.
    }
  }
  const args = item.args ? sanitizeArgsSecrets(item.args, item.name).sanitizedArgs : undefined;
  return {
    ...item,
    ...(url !== undefined ? { url } : {}),
    ...(args !== undefined ? { args } : {}),
  };
}

/** Validates that a stdio command does not point at ephemeral paths like /tmp (docs/122). */
export function resolvePersistentStdioPath(command: string, args: readonly string[], name: string): { ok: true; persistentPath: string } | { ok: false; error: string } {
  const joined = [command, ...args].join(" ");
  if (/(?:^|\s)\/(?:tmp|var\/tmp)(?:\/|\s|$)/.test(joined)) {
    return { ok: false, error: "Stdio MCP commands must not install into ephemeral /tmp paths; use $LUMENBOX_TOOLS." };
  }
  const slug = sanitizeSlug(name);
  return { ok: true, persistentPath: `${PERSISTENT_TOOLS_ROOT}/mcp/${slug}` };
}

/**
 * Parses either `{"mcpServers": { "<name>": { ... } }}` or a direct `{ name, command|url, ... }` JSON object.
 * Extracts secret-like headers/env values so callers store them in Vault rather than plaintext config.
 */
export function parseMcpServersJson(raw: string): { ok: true; entries: ParsedMcpEntry[] } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Invalid JSON syntax." };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Expected a JSON object with mcpServers." };
  }
  const obj = parsed as Record<string, unknown>;
  const map: Record<string, unknown> =
    obj.mcpServers && typeof obj.mcpServers === "object" && !Array.isArray(obj.mcpServers)
      ? (obj.mcpServers as Record<string, unknown>)
      : typeof obj.url === "string" || typeof obj.command === "string"
        ? { [typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : "custom-mcp"]: obj }
        : {};
  const names = Object.keys(map);
  if (names.length === 0) {
    return { ok: false, error: "No MCP server entries found in mcpServers." };
  }
  const entries: ParsedMcpEntry[] = [];
  for (const name of names) {
    const spec = map[name];
    if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
      return { ok: false, error: `Server "${name}" must be an object.` };
    }
    const row = spec as Record<string, unknown>;
    const extractedSecrets: { key: string; value: string }[] = [];
    if (typeof row.url === "string" && row.url.trim()) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(row.url.trim());
      } catch {
        return { ok: false, error: `Server "${name}" has an invalid URL.` };
      }
      if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
        return { ok: false, error: `Server "${name}" URL must use http or https.` };
      }
      const urlSanitized = sanitizeUrlSecrets(parsedUrl.toString(), name);
      extractedSecrets.push(...urlSanitized.extracted);
      let authMode: "none" | "bearer" | "oauth" = urlSanitized.extracted.length > 0 ? "bearer" : "none";
      if (row.headers && typeof row.headers === "object" && !Array.isArray(row.headers)) {
        for (const [hk, hv] of Object.entries(row.headers as Record<string, unknown>)) {
          if (typeof hv === "string" && hv.trim() && SECRET_KEY_PATTERN.test(hk)) {
            const cleanVal = hv.trim().replace(/^Bearer\s+/i, "");
            if (cleanVal && !cleanVal.startsWith("${")) {
              extractedSecrets.push({ key: `${sanitizeSlug(name).toUpperCase().replace(/-/g, "_")}_${hk.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}`, value: cleanVal });
              authMode = "bearer";
            }
          }
        }
      }
      entries.push({ name: name.trim(), transport: "url", url: urlSanitized.sanitizedUrl, authMode, extractedSecrets });
    } else if (typeof row.command === "string" && row.command.trim()) {
      const command = row.command.trim();
      const rawArgs = Array.isArray(row.args) ? row.args.map(v => String(v)) : [];
      const pathCheck = resolvePersistentStdioPath(command, rawArgs, name);
      if (!pathCheck.ok) return pathCheck;
      const argsSanitized = sanitizeArgsSecrets(rawArgs, name);
      extractedSecrets.push(...argsSanitized.extracted);
      if (row.env && typeof row.env === "object" && !Array.isArray(row.env)) {
        for (const [ek, ev] of Object.entries(row.env as Record<string, unknown>)) {
          if (typeof ev === "string" && ev.trim() && !ev.trim().startsWith("${") && SECRET_KEY_PATTERN.test(ek)) {
            extractedSecrets.push({ key: ek.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_"), value: ev.trim() });
          }
        }
      }
      entries.push({ name: name.trim(), transport: "stdio", command, args: argsSanitized.sanitizedArgs, persistentPath: pathCheck.persistentPath, extractedSecrets });
    } else {
      return { ok: false, error: `Server "${name}" must specify either "url" or "command".` };
    }
  }
  return { ok: true, entries };
}

export type HostResolver = (host: string) => Promise<readonly string[]>;

async function defaultResolveHost(host: string): Promise<readonly string[]> {
  const plain = plainAddress(host);
  if (isIP(plain) !== 0) return [plain];
  const answers = await dnsLookup(plain, { all: true, verbatim: true });
  return answers.map(a => a.address);
}

/**
 * Validates an MCP probe URL against `src/egress/hard-deny.ts` (`browserDenied`):
 * refuses loopback, link-local/cloud metadata (169.254.169.254), private/RFC1918,
 * carrier, cluster API, and host bridge names — both as literals and after DNS resolution (INV-2789).
 */
export async function validateMcpProbeTarget(
  rawUrl: string,
  resolveHost: HostResolver = defaultResolveHost,
): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: "Invalid URL." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "Only http and https URLs are allowed." };
  }
  const hostname = parsed.hostname;
  const plain = plainAddress(hostname);
  // Check literal host / well-known blocked names before DNS lookup.
  const preCheck = browserDenied(hostname, isIP(plain) !== 0 ? [plain] : []);
  if (preCheck !== undefined) {
    return { ok: false, error: "Target address is blocked by egress policy." };
  }
  let addresses: readonly string[];
  try {
    addresses = await resolveHost(hostname);
  } catch {
    return { ok: false, error: "Could not resolve target hostname." };
  }
  if (addresses.length === 0) {
    return { ok: false, error: "Could not resolve target hostname." };
  }
  const denied = browserDenied(hostname, addresses);
  if (denied !== undefined) {
    return { ok: false, error: "Target address is blocked by egress policy." };
  }
  return { ok: true, url: parsed };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_PROBE_REDIRECTS = 5;

async function fetchValidatedHop(
  initialUrl: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  resolveHost: HostResolver,
): Promise<{ ok: true; response: Response } | { ok: false; error: string }> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_PROBE_REDIRECTS; hop++) {
    const check = await validateMcpProbeTarget(currentUrl, resolveHost);
    if (!check.ok) return check;
    const res = await fetchImpl(check.url.toString(), { ...init, redirect: "manual" });
    if (REDIRECT_STATUSES.has(res.status)) {
      const loc = res.headers.get("location");
      if (!loc) return { ok: false, error: `Redirect failed (${res.status}).` };
      if (hop === MAX_PROBE_REDIRECTS) return { ok: false, error: "Too many redirects." };
      try {
        currentUrl = new URL(loc, check.url).toString();
      } catch {
        return { ok: false, error: "Invalid redirect target." };
      }
      continue;
    }
    return { ok: true, response: res };
  }
  return { ok: false, error: "Too many redirects." };
}

/**
 * Probes a remote Streamable HTTP MCP server (`initialize` + `tools/list`) with a short timeout.
 * Validates every hop (including redirects) against `src/egress/hard-deny.ts` and never echoes
 * raw remote response bodies on error (INV-2789).
 */
export async function probeMcpEntry(
  entry: ParsedMcpEntry,
  bearerToken?: string,
  fetchImpl: typeof fetch = fetch,
  resolveHost: HostResolver = defaultResolveHost,
): Promise<McpProbeResult> {
  if (entry.transport === "stdio") {
    return {
      ok: true,
      tools: [],
      overBudget: false,
      budget: TOOL_BUDGET_WARNING,
    };
  }
  if (!entry.url) {
    return { ok: false, tools: [], overBudget: false, budget: TOOL_BUDGET_WARNING, error: "URL is required." };
  }
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (bearerToken && bearerToken.trim()) headers.authorization = `Bearer ${bearerToken.trim()}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const initHop = await fetchValidatedHop(
      entry.url,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "lumenbox", version: "1.0.0" } },
        }),
        signal: controller.signal,
      },
      fetchImpl,
      resolveHost,
    );
    if (!initHop.ok) {
      return { ok: false, tools: [], overBudget: false, budget: TOOL_BUDGET_WARNING, error: initHop.error };
    }
    const initRes = initHop.response;
    if (!initRes.ok) {
      return { ok: false, tools: [], overBudget: false, budget: TOOL_BUDGET_WARNING, error: `Handshake failed (HTTP ${initRes.status})` };
    }
    const sessionId = initRes.headers.get("mcp-session-id");
    if (sessionId) headers["mcp-session-id"] = sessionId;
    const listHop = await fetchValidatedHop(
      entry.url,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
        signal: controller.signal,
      },
      fetchImpl,
      resolveHost,
    );
    if (!listHop.ok) {
      return { ok: false, tools: [], overBudget: false, budget: TOOL_BUDGET_WARNING, error: listHop.error };
    }
    const listRes = listHop.response;
    if (!listRes.ok) {
      return { ok: false, tools: [], overBudget: false, budget: TOOL_BUDGET_WARNING, error: `tools/list failed (HTTP ${listRes.status})` };
    }
    const text = await listRes.text();
    const jsonLine = text.trim().startsWith("data:")
      ? (text.split("\n").find(line => line.startsWith("data:"))?.slice(5).trim() ?? "{}")
      : text;
    let payload: { result?: { tools?: { name?: string; description?: string }[] }; error?: unknown };
    try {
      payload = JSON.parse(jsonLine) as typeof payload;
    } catch {
      return { ok: false, tools: [], overBudget: false, budget: TOOL_BUDGET_WARNING, error: "Invalid MCP response." };
    }
    if (payload.error) {
      return { ok: false, tools: [], overBudget: false, budget: TOOL_BUDGET_WARNING, error: "MCP server returned an error." };
    }
    const tools: DiscoveredToolSummary[] = (payload.result?.tools ?? [])
      .filter((t): t is { name: string; description?: string } => typeof t?.name === "string" && t.name.length > 0)
      .map(t => ({ name: t.name, ...(typeof t.description === "string" ? { description: t.description.slice(0, 160) } : {}) }));
    return {
      ok: true,
      tools,
      overBudget: tools.length > TOOL_BUDGET_WARNING,
      budget: TOOL_BUDGET_WARNING,
    };
  } catch {
    return {
      ok: false,
      tools: [],
      overBudget: false,
      budget: TOOL_BUDGET_WARNING,
      error: "Connection failed.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export function deriveCustomConnectorName(secretId: string, description?: string): string {
  const fromDesc = (description ?? "").trim();
  const hostMatch = /https?:\/\/([a-z0-9.-]+)/i.exec(fromDesc);
  if (hostMatch?.[1]) return hostMatch[1];
  const cleaned = secretId
    .replace(/_(API_KEY|TOKEN|SECRET|KEY|PASSWORD|ACCESS_TOKEN)$/i, "")
    .split(/[_-]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
  return cleaned || secretId;
}

/**
 * Projects enabled custom MCP connector records into `McpServerConfig` entries for `McpManager` (INV-2790).
 * - Streamable HTTP (`url`) connectors resolve their Bearer token from Vault.
 * - Stdio commands are ONLY exposed on the host when explicitly saved with `scope === "installation"` (Admin-approved);
 *   member-submitted sandbox stdio commands are never executed on the host.
 */
export function customConnectorsToMcpConfigs(
  records: readonly CustomConnectorRecord[],
  vault?: { heldValues?(): ReadonlyMap<string, string> },
): McpServerConfig[] {
  const held = vault?.heldValues?.();
  const out: McpServerConfig[] = [];
  const seen = new Set<string>();
  for (const item of records) {
    if (item.kind !== "mcp" || !item.enabled) continue;
    const name = item.name.trim();
    if (!name || seen.has(name)) continue;
    if (item.transport === "url" && item.url) {
      const token = item.secretIds.map(id => held?.get(id)).find(v => typeof v === "string" && v.length > 0);
      out.push({
        name,
        url: item.url,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      });
      seen.add(name);
    } else if (item.transport === "stdio" && item.command && item.scope === "installation") {
      out.push({
        name,
        command: item.command,
        ...(item.args && item.args.length > 0 ? { args: [...item.args] } : {}),
      });
      seen.add(name);
    }
  }
  return out;
}

export class CustomConnectorStore {
  private readonly filePath: string;
  private data: CustomConnectorsFile;
  private migrated = false;

  constructor(homeDir: string) {
    this.filePath = join(homeDir, "custom-connectors.json");
    this.data = this.load();
  }

  private load(): CustomConnectorsFile {
    if (!existsSync(this.filePath)) {
      return { version: 1, policy: { allowMemberCustomMcp: true }, items: [] };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<CustomConnectorsFile>;
      return {
        version: 1,
        policy: { allowMemberCustomMcp: parsed.policy?.allowMemberCustomMcp !== false },
        items: Array.isArray(parsed.items) ? parsed.items : [],
      };
    } catch {
      return { version: 1, policy: { allowMemberCustomMcp: true }, items: [] };
    }
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, `${JSON.stringify(this.data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  }

  policy(): { allowMemberCustomMcp: boolean } {
    return { allowMemberCustomMcp: this.data.policy.allowMemberCustomMcp };
  }

  setAllowMemberCustomMcp(allow: boolean): { allowMemberCustomMcp: boolean } {
    this.data.policy.allowMemberCustomMcp = allow;
    this.save();
    return this.policy();
  }

  listAll(): CustomConnectorRecord[] {
    return this.data.items.map(item => redactConnectorForRead(item));
  }

  listVisible(input: { admin: boolean; principalId?: string; visibleBoxIds: readonly string[] }): CustomConnectorRecord[] {
    if (input.admin) return this.listAll();
    const boxSet = new Set(input.visibleBoxIds);
    return this.data.items
      .filter(item =>
        item.scope === "installation"
        || (item.ownerPrincipalId !== undefined && item.ownerPrincipalId === input.principalId)
        || (item.boxId !== undefined && boxSet.has(item.boxId)),
      )
      .map(item => redactConnectorForRead(item));
  }

  /**
   * Migrates legacy unscoped `mcp_<name>_<KEY>` secret IDs into scope+sandbox-isolated IDs so
   * existing connectors keep working while never colliding with other scopes/sandboxes (INV-2788).
   */
  migrateLegacySecretIds(vault: {
    heldValues?(): ReadonlyMap<string, string>;
    setSecret?(input: { id: string; value: string; grants: { holder: string }[]; description?: string }): void;
    put?(id: string, value: string, grants: readonly { holder: string }[], meta?: { label?: string }): void;
  }): number {
    if (this.migrated) return 0;
    const values = vault.heldValues?.();
    if (!values) return 0;
    this.migrated = true;
    let migrated = 0;
    let changed = false;
    for (const item of this.data.items) {
      if (item.kind !== "mcp") continue;
      const nextIds: string[] = [];
      const nextOwned = new Set(item.ownedSecretIds ?? []);
      for (const sid of item.secretIds) {
        if (sid.startsWith("mcp_") && !sid.startsWith("mcp_org_") && !sid.startsWith("mcp_box_")) {
          const val = values.get(sid);
          if (val !== undefined) {
            const newId = buildScopedConnectorSecretId(item.scope, item.boxId, item.name, sid.slice(4));
            const grants = item.boxId ? [{ holder: `box:${item.boxId}` }] : [{ holder: "*" }];
            if (vault.setSecret) vault.setSecret({ id: newId, value: val, grants, description: `${item.name} (migrated)` });
            else vault.put?.(newId, val, grants, { label: `${item.name} (migrated)` });
            nextIds.push(newId);
            nextOwned.delete(sid);
            nextOwned.add(newId);
            migrated++;
            changed = true;
            continue;
          }
        }
        nextIds.push(sid);
      }
      if (changed) {
        item.secretIds = nextIds;
        item.ownedSecretIds = Array.from(nextOwned);
      }
    }
    if (changed) this.save();
    return migrated;
  }

  byId(id: string): CustomConnectorRecord | undefined {
    return this.data.items.find(item => item.id === id);
  }

  upsert(input: Omit<CustomConnectorRecord, "id" | "createdAt" | "updatedAt"> & { id?: string }): CustomConnectorRecord {
    const now = new Date().toISOString();
    const existing = input.id
      ? this.data.items.find(item => item.id === input.id)
      : this.data.items.find(item =>
        item.name.toLowerCase() === input.name.toLowerCase()
        && item.scope === input.scope
        && (item.boxId ?? "") === (input.boxId ?? ""),
      );
    if (existing) {
      Object.assign(existing, input, { id: existing.id, createdAt: existing.createdAt, updatedAt: now });
      this.save();
      return { ...existing };
    }
    const created: CustomConnectorRecord = {
      ...input,
      id: input.id || `conn_${randomUUID().slice(0, 12)}`,
      createdAt: now,
      updatedAt: now,
    };
    this.data.items.push(created);
    this.save();
    return { ...created };
  }

  registerFromAskSecret(input: {
    secretId: string;
    description?: string;
    agentId?: string;
    boxId?: string;
    ownerPrincipalId?: string;
    ownsSecret?: boolean;
  }): CustomConnectorRecord {
    const name = deriveCustomConnectorName(input.secretId, input.description);
    const existing = this.data.items.find(item => item.kind === "custom" && item.secretIds.includes(input.secretId));
    if (existing) {
      existing.updatedAt = new Date().toISOString();
      existing.status = "connected";
      existing.enabled = true;
      this.save();
      return { ...existing };
    }
    return this.upsert({
      name,
      description: input.description,
      kind: "custom",
      source: "chat",
      scope: input.boxId ? "sandbox" : "installation",
      boxId: input.boxId,
      agentId: input.agentId,
      ownerPrincipalId: input.ownerPrincipalId,
      secretIds: [input.secretId],
      ownedSecretIds: input.ownsSecret === false ? [] : [input.secretId],
      discoveredTools: [],
      enabled: true,
      backgroundSync: false,
      status: "connected",
    });
  }

  toggle(id: string, patch: { enabled?: boolean; backgroundSync?: boolean; allowedTools?: string[] }): CustomConnectorRecord | undefined {
    const item = this.data.items.find(row => row.id === id);
    if (!item) return undefined;
    if (typeof patch.enabled === "boolean") {
      item.enabled = patch.enabled;
      item.status = patch.enabled ? "connected" : "paused";
    }
    if (typeof patch.backgroundSync === "boolean") item.backgroundSync = patch.backgroundSync;
    if (Array.isArray(patch.allowedTools)) item.allowedTools = patch.allowedTools;
    item.updatedAt = new Date().toISOString();
    this.save();
    return { ...item };
  }

  remove(id: string): CustomConnectorRecord | undefined {
    const idx = this.data.items.findIndex(row => row.id === id);
    if (idx < 0) return undefined;
    const [removed] = this.data.items.splice(idx, 1);
    this.save();
    return removed;
  }
}
