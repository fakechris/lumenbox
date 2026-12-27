/**
 * Custom MCP servers and conversational Custom connectors (INV-2777).
 *
 * Keeps metadata, scope (installation vs personal sandbox), discovered/pruned tool lists,
 * and organisation policy (`allowMemberCustomMcp`) in `<home>/custom-connectors.json`.
 * Plaintext secrets (Bearer tokens, API keys, env secrets) NEVER live in this file: callers
 * store them in the Vault and pass only Vault secret IDs here.
 */

import { credentialIn } from "./secret-scan.ts";
import { commandName } from "./vault-names.ts";
import { mkdirSync } from "node:fs";
import { readJsonObject, setAside, writeSnapshot } from "../snapshot-file.ts";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { guardedFetch, OutboundRefused, type OutboundDeps } from "../egress/outbound.ts";
import { TOOL_BUDGET_WARNING, type McpServerConfig } from "./mcp.ts";
import { streamAnswered } from "./mcp-remote.ts";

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
  /** A stdio server's variables; a secret one is `${KEY}`, filled from the Vault when it starts (INV-2806). */
  env?: Record<string, string>;
  /** A URL server's request headers, a secret one as `${KEY}` (INV-2812). Absent on a record saved before it: those send their first secret as Bearer. */
  headers?: Record<string, string>;
  /** Which Vault secret each `${KEY}` in `url`, `headers`, `args` and `env` names. Values never live here. */
  secretRefs?: Record<string, string>;
  /**
   * An Admin confirmed that this stdio command starts on this computer, outside any sandbox
   * (INV-2806). Without it a stdio record never starts.
   */
  hostStdioConfirmed?: boolean;
  /** Persistent sandbox tool directory for stdio commands (`$LUMENBOX_TOOLS/...`, docs/122). */
  persistentPath?: string;
  /** Vault secret IDs linked to this connector (never plaintext values). */
  secretIds: string[];
  /** Vault secret IDs created and owned by this connector (only these may be deleted on remove). */
  ownedSecretIds?: string[];
  discoveredTools: DiscoveredToolSummary[];
  /** Explicit tool grants. An empty list grants nothing. Older records may omit it. */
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
  /** A stdio server's variables, a secret one as `${KEY}` naming an extracted secret. */
  env?: Record<string, string>;
  /** A URL server's request headers, a secret one as `${KEY}` naming an extracted secret (INV-2812). */
  headers?: Record<string, string>;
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

export function toSecretKeyName(raw: string): string {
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
  // The same connector's same secret is one id, so saving it again replaces its value instead of leaving the last one; and
  // two different ones are never one id (INV-2812). The readable part may be cut to fit; the digest of the exact scope,
  // box, name and key after it is what keeps them apart, however long the name or however its words split.
  const digest = createHash("sha256").update(JSON.stringify([scope, boxId ?? "", connectorName, secretKey])).digest("hex").slice(0, 12);
  return `${`mcp_${scopeTag}_${nameTag}_${keyTag}`.slice(0, 83)}_${digest}`;
}

/**
 * Whether a flag or parameter name names a secret, read as words (INV-2812): `--api-key`, `--auth`, `access_token` do,
 * `--keyboard-layout` does not, though "key" is in it.
 */
export function namesSecret(name: string): boolean {
  const words = name.replace(/^-+/, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return /^api[-_]?key$/i.test(name.replace(/^-+/, "")) ||
    words.some(word => ["token", "secret", "key", "apikey", "auth", "authorization", "password", "passwd", "pwd", "cookie", "bearer", "credential", "credentials"].includes(word));
}

const safeDecode = (text: string): string => { try { return decodeURIComponent(text.replace(/\+/g, " ")); } catch { return text; } };
const looksSecret = (value: string): boolean => INLINE_SECRET_VALUE_RE.test(value.trim()) || credentialIn(value) !== undefined;

/**
 * Records one taken credential under its key and returns the `${KEY}` left in its place. A key already used in this
 * address or argument list (two `api_key=` parameters, two `--token` flags) gets its occurrence after it, `_2`, `_3`, so
 * each place keeps its own value and filling it back gives what was written (INV-2812).
 */
function takeInto(extracted: { key: string; value: string }[]): (key: string, value: string) => string {
  return (key, value) => {
    let unique = key;
    for (let n = 2; extracted.some(entry => entry.key === unique); n++) unique = `${key}_${n}`;
    extracted.push({ key: unique, value });
    return `\${${unique}}`;
  };
}

/**
 * Takes the credentials out of a URL and leaves `${KEY}` where each was (INV-2788, INV-2812): the user and password, a
 * secret query or fragment parameter, a path segment shaped like a credential. Filled from the Vault where the URL is
 * used, each goes back where it came from, never moved into an Authorization header.
 */
export function sanitizeUrlSecrets(rawUrl: string, keyPrefix: string): {
  sanitizedUrl: string;
  extracted: { key: string; value: string }[];
} {
  const parsed = new URL(rawUrl);
  const extracted: { key: string; value: string }[] = [];
  const prefix = toSecretKeyName(keyPrefix);
  const take = takeInto(extracted);
  // Each value is kept exactly as it was written in the address, escapes and all, so filling it back gives the same URL.
  const user = parsed.username ? take(`${prefix}_URL_USER`, parsed.username) : "";
  const password = parsed.password ? take(`${prefix}_URL_PASSWORD`, parsed.password) : "";
  const userinfo = user || password ? `${user}${password ? `:${password}` : ""}@` : "";
  const params = (raw: string, part: "QUERY" | "FRAGMENT") => raw.split("&").map(pair => {
    const at = pair.indexOf("=");
    if (at <= 0) return pair;
    const name = pair.slice(0, at), raw = pair.slice(at + 1), value = safeDecode(raw);
    if (!value.trim() || value.trim().startsWith("${") || !(namesSecret(safeDecode(name)) || looksSecret(value))) return pair;
    return `${name}=${take(`${prefix}_${part}_${toSecretKeyName(safeDecode(name))}`, raw)}`;
  }).join("&");
  const path = parsed.pathname.split("/").map((segment, at) => segment && looksSecret(safeDecode(segment)) ? take(`${prefix}_PATH_${at}`, segment) : segment).join("/");
  const query = parsed.search ? `?${params(parsed.search.slice(1), "QUERY")}` : "";
  const fragment = parsed.hash ? `#${parsed.hash.slice(1).includes("=") ? params(parsed.hash.slice(1), "FRAGMENT") : parsed.hash.slice(1)}` : "";
  return { sanitizedUrl: `${parsed.protocol}//${userinfo}${parsed.host}${path}${query}${fragment}`, extracted };
}

/**
 * Takes the credentials out of a stdio server's arguments and leaves `${KEY}` where each was (INV-2788, INV-2812): a
 * value after or in a flag that names a secret, a header given as an argument (`--header "Authorization: Bearer …"`), a
 * URL's credentials, and anything shaped like a credential.
 */
export function sanitizeArgsSecrets(args: readonly string[], keyPrefix: string): {
  sanitizedArgs: string[];
  extracted: { key: string; value: string }[];
} {
  const extracted: { key: string; value: string }[] = [];
  const sanitizedArgs: string[] = [];
  const prefix = toSecretKeyName(keyPrefix);
  const take = takeInto(extracted);
  const header = (arg: string, at: number): string | undefined => {
    const match = /^([A-Za-z0-9-]+):\s*(Bearer\s+|Basic\s+|Token\s+)?(.+)$/i.exec(arg.trim());
    if (!match || match[3]!.startsWith("${") || !(namesSecret(match[1]!) || /^(?:x-)?api-?key$/i.test(match[1]!) || looksSecret(match[3]!))) return undefined;
    return `${match[1]}: ${match[2] ?? ""}${take(`${prefix}_ARG_${toSecretKeyName(match[1]!)}_${at}`, match[3]!.trim())}`;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(arg.trim())) {
      try { const url = sanitizeUrlSecrets(arg.trim(), `${prefix}_ARG_${i}`); extracted.push(...url.extracted); sanitizedArgs.push(url.sanitizedUrl); continue; } catch { /* not a URL after all */ }
    }
    const asHeader = /^(?:-H|--header)$/.test(arg) && i + 1 < args.length ? header(args[i + 1]!, i + 1) : undefined;
    if (asHeader !== undefined) { sanitizedArgs.push(arg, asHeader); i++; continue; }
    const inline = header(arg, i);
    if (inline !== undefined && !arg.startsWith("-")) { sanitizedArgs.push(inline); continue; }
    const eqIdx = arg.indexOf("=");
    if (eqIdx > 0 && arg.startsWith("-")) {
      const lhs = arg.slice(0, eqIdx), rhs = arg.slice(eqIdx + 1);
      if (rhs && !rhs.startsWith("${") && (namesSecret(lhs) || looksSecret(rhs))) {
        sanitizedArgs.push(`${lhs}=${take(`${prefix}_ARG_${toSecretKeyName(lhs.replace(/^-+/, ""))}`, rhs)}`);
        continue;
      }
    }
    if (/^-{1,2}[A-Za-z0-9_-]+$/.test(arg) && namesSecret(arg) && i + 1 < args.length) {
      const next = args[i + 1]!;
      if (next && !next.startsWith("-") && !next.startsWith("${")) {
        sanitizedArgs.push(arg, take(`${prefix}_ARG_${toSecretKeyName(arg.replace(/^-+/, ""))}`, next));
        i++;
        continue;
      }
    }
    if (!arg.startsWith("${") && looksSecret(arg)) { sanitizedArgs.push(take(`${prefix}_ARG_SECRET_${i}`, arg.trim())); continue; }
    sanitizedArgs.push(arg);
  }
  return { sanitizedArgs, extracted };
}

/** Rejects path traversal segments, slashes, control chars, and MCP tool-name separator `__` (INV-2806). */
export function isValidConnectorName(name: string): boolean {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return false;
  if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("__")) return false;
  for (let i = 0; i < trimmed.length; i++) if (trimmed.charCodeAt(i) < 32) return false;
  return true;
}

function envValueLooksSecret(key: string, value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("${")) return false;
  if (SECRET_KEY_PATTERN.test(key) || INLINE_SECRET_VALUE_RE.test(trimmed)) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/.test(trimmed)) return true;
  return false;
}

/** Defense-in-depth redaction for any legacy record before returning it over the API (INV-2788, INV-2806). */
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
  const env = item.env
    ? Object.fromEntries(Object.entries(item.env).map(([k, v]) => [k, envValueLooksSecret(k, v) ? "[REDACTED]" : v]))
    : undefined;
  return {
    ...item,
    ...(url !== undefined ? { url } : {}),
    ...(args !== undefined ? { args } : {}),
    ...(env !== undefined ? { env } : {}),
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
    if (!isValidConnectorName(name)) {
      return { ok: false, error: `Server name "${name}" is invalid (must not contain "..", "/", "\\\\", or "__").` };
    }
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
      // Every header is kept under its own name, a secret one's value as `${KEY}` behind any scheme word (INV-2812).
      const headers: Record<string, string> = {};
      if (row.headers && typeof row.headers === "object" && !Array.isArray(row.headers)) {
        for (const [hk, hv] of Object.entries(row.headers as Record<string, unknown>)) {
          if (typeof hv !== "string" || !hv.trim()) continue;
          const scheme = /^(Bearer|Basic|Token)\s+/i.exec(hv.trim())?.[0] ?? "", cleanVal = hv.trim().slice(scheme.length);
          if (cleanVal && !cleanVal.startsWith("${") && (namesSecret(hk) || /^(?:x-)?api-?key$/i.test(hk) || looksSecret(cleanVal))) {
            const key = `${sanitizeSlug(name).toUpperCase().replace(/-/g, "_")}_${hk.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}`;
            extractedSecrets.push({ key, value: cleanVal });
            headers[hk] = `${scheme}\${${key}}`;
            authMode = "bearer";
          } else headers[hk] = hv;
        }
      }
      entries.push({ name: name.trim(), transport: "url", url: urlSanitized.sanitizedUrl, authMode, headers, extractedSecrets });
    } else if (typeof row.command === "string" && row.command.trim()) {
      const command = row.command.trim();
      const rawArgs = Array.isArray(row.args) ? row.args.map(v => String(v)) : [];
      const pathCheck = resolvePersistentStdioPath(command, rawArgs, name);
      if (!pathCheck.ok) return pathCheck;
      const argsSanitized = sanitizeArgsSecrets(rawArgs, name);
      extractedSecrets.push(...argsSanitized.extracted);
      // Every variable is kept by name (INV-2806): a secret one as a `${KEY}` the Vault fills at start, the rest as written.
      const env: Record<string, string> = {};
      if (row.env && typeof row.env === "object" && !Array.isArray(row.env)) {
        for (const [ek, ev] of Object.entries(row.env as Record<string, unknown>)) {
          if (typeof ev !== "string") continue;
          if (envValueLooksSecret(ek, ev)) {
            const key = ek.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
            extractedSecrets.push({ key, value: ev.trim() });
            env[ek] = `\${${key}}`;
          } else env[ek] = ev;
        }
      }
      entries.push({ name: name.trim(), transport: "stdio", command, args: argsSanitized.sanitizedArgs, ...(Object.keys(env).length > 0 ? { env } : {}), persistentPath: pathCheck.persistentPath, extractedSecrets });
    } else {
      return { ok: false, error: `Server "${name}" must specify either "url" or "command".` };
    }
  }
  return { ok: true, entries };
}

/** Why a probe failed, in words that never carry the remote body or internal DNS IPs (INV-2789, INV-2807). */
function probeFailure(error: unknown): string {
  if (error instanceof OutboundRefused) return error.policy ? "Target address is blocked by egress policy." : `Connection failed: ${error.message}.`;
  return "Connection failed.";
}

function failedProbe(error: string): McpProbeResult {
  return { ok: false, tools: [], overBudget: false, budget: TOOL_BUDGET_WARNING, error };
}

/** Bytes of a probe answer read before it is given up on: a tool list, not a download. */
const PROBE_MAX_BYTES = 1_000_000;
const PROBE_TIMEOUT_MS = 8_000;

/**
 * Probes a remote Streamable HTTP MCP server (`initialize` + `tools/list`) with a short timeout.
 * Every request goes through `guardedFetch` (src/egress/outbound.ts, INV-2807): the name is
 * resolved once and the judged address is the one dialled, every redirect hop is judged again and
 * loses the token when it leaves the origin, the answer is capped, and no remote body is echoed.
 */
export async function probeMcpEntry(entry: ParsedMcpEntry, secrets: Readonly<Record<string, string>> = {}, deps: OutboundDeps = {}): Promise<McpProbeResult> {
  if (entry.transport === "stdio") return { ok: true, tools: [], overBudget: false, budget: TOOL_BUDGET_WARNING };
  if (!entry.url) return failedProbe("URL is required.");
  // The same request the connection will make: each credential where it was given (INV-2812).
  const placed = placeCredentials(entry.url, entry.headers, Object.fromEntries(Object.keys(secrets).map(key => [key, key])), new Map(Object.entries(secrets)));
  const url = placed.url;
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", ...placed.headers };
  if (headers.Authorization !== undefined) { headers.authorization = headers.Authorization; delete headers.Authorization; }
  const post = (url: string, body: { id: number } & Record<string, unknown>) =>
    guardedFetch(url, { method: "POST", headers, body: JSON.stringify(body), timeoutMs: PROBE_TIMEOUT_MS, maxBytes: PROBE_MAX_BYTES, complete: streamAnswered(body.id) }, deps);
  try {
    const initRes = await post(url, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "lumenbox", version: "1.0.0" } } });
    if (initRes.status < 200 || initRes.status > 299) return failedProbe(`Handshake failed (HTTP ${initRes.status})`);
    const sessionId = initRes.headers.get("mcp-session-id");
    if (sessionId) headers["mcp-session-id"] = sessionId;
    // The list goes where the handshake ended, which issued the session; a token never follows it to another origin.
    if (new URL(initRes.url).origin !== new URL(url).origin) for (const name of ["authorization", ...Object.keys(placed.headers)]) delete headers[name];
    const listRes = await post(initRes.url, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    if (listRes.status < 200 || listRes.status > 299) return failedProbe(`tools/list failed (HTTP ${listRes.status})`);
    const text = listRes.text();
    const jsonLine = text.trim().startsWith("data:")
      ? (text.split("\n").find(line => line.startsWith("data:"))?.slice(5).trim() ?? "{}")
      : text;
    let payload: { result?: { tools?: { name?: string; description?: string }[] }; error?: unknown };
    try {
      payload = JSON.parse(jsonLine) as typeof payload;
    } catch {
      return failedProbe("Invalid MCP response.");
    }
    if (payload.error) return failedProbe("MCP server returned an error.");
    const tools: DiscoveredToolSummary[] = (payload.result?.tools ?? [])
      .filter((t): t is { name: string; description?: string } => typeof t?.name === "string" && t.name.length > 0)
      .map(t => ({ name: t.name, ...(typeof t.description === "string" ? { description: t.description.slice(0, 160) } : {}) }));
    return { ok: true, tools, overBudget: tools.length > TOOL_BUDGET_WARNING, budget: TOOL_BUDGET_WARNING };
  } catch (error) {
    return failedProbe(probeFailure(error));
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

/** `${KEY}` filled from the Vault where the record names that secret; anything else is left as written. */
function fillSecrets(text: string, refs: Readonly<Record<string, string>>, held: ReadonlyMap<string, string> | undefined): string {
  return text.replace(/\$\{([A-Za-z0-9_]+)\}/g, (whole, key: string) => {
    const id = refs[key];
    const value = id === undefined ? undefined : held?.get(id);
    return value ?? whole;
  });
}

/**
 * A URL server's address and headers with each `${KEY}` filled where it stands (INV-2812). Shared by the probe and the
 * live connection, so what was tested is what connects. A placeholder whose secret is gone stays as written.
 */
export function placeCredentials(url: string, headers: Readonly<Record<string, string>> | undefined, refs: Readonly<Record<string, string>>, held: ReadonlyMap<string, string> | undefined): { url: string; headers: Record<string, string> } {
  return { url: fillSecrets(url, refs, held), headers: Object.fromEntries(Object.entries(headers ?? {}).map(([name, value]) => [name, fillSecrets(value, refs, held)])) };
}

/**
 * Projects enabled custom MCP connector records into `McpServerConfig` entries for `McpManager`
 * (INV-2790, INV-2806). Values are filled in memory here and never written back.
 * - A `url` connector runs only once its server-side probe passed (`status: "connected"`); its
 *   Bearer token comes from the Vault, and a sandbox's connector carries `box`, so the manager
 *   offers it — and sends that token — only for that box. The connection itself goes through
 *   `guardedFetch` like every remote server (mcp.ts).
 * - A stdio command runs only at installation scope with an Admin's confirmation that it starts on
 *   this computer (`hostStdioConfirmed`); its `${KEY}` args and env are filled from the Vault.
 *   A member's stdio entry is never saved (app-connector-routes.ts), and an old one never starts.
 * - Names: `taken` (config.json's) wins over an installation connector, and every installation name
 *   wins over a box's own connector; within a scope one name is one server. Nothing shadows silently:
 *   a box connector left out is reported on its card (app-connector-routes.ts).
 */
export function customConnectorsToMcpConfigs(
  records: readonly CustomConnectorRecord[],
  vault?: { heldValues?(): ReadonlyMap<string, string> },
  taken: ReadonlySet<string> = new Set(),
): McpServerConfig[] {
  const held = vault?.heldValues?.();
  const installation: McpServerConfig[] = [];
  const boxes: McpServerConfig[] = [];
  for (const item of records) {
    if (item.kind !== "mcp" || !item.enabled) continue;
    const name = item.name.trim();
    const box = item.scope === "sandbox" ? item.boxId : undefined;
    if (!isValidConnectorName(name) || (item.scope === "sandbox" && !box)) continue;
    const names = item.allowedTools ?? (item.transport === "url" ? (item.discoveredTools ?? []).map(tool => tool.name) : undefined);
    const allowed = names !== undefined ? { allowedTools: [...names] } : {};
    const refs = item.secretRefs ?? {};
    if (item.transport === "url" && item.url && item.status === "connected") {
      // A record saved before credentials kept their place sent its first secret as Bearer; it still does, until saved again.
      const legacy = item.headers === undefined && !item.url.includes("${");
      const token = legacy ? item.secretIds.map(id => held?.get(id)).find(v => typeof v === "string" && v.length > 0) : undefined;
      const placed = legacy ? { url: item.url, headers: token ? { Authorization: `Bearer ${token}` } : {} } : placeCredentials(item.url, item.headers, refs, held);
      (box === undefined ? installation : boxes).push({ name, url: placed.url, ...(box !== undefined ? { box } : {}), ...(Object.keys(placed.headers).length > 0 ? { headers: placed.headers } : {}), ...allowed });
    } else if (item.transport === "stdio" && item.command && item.scope === "installation" && item.hostStdioConfirmed === true) {
      const args = (item.args ?? []).map(arg => fillSecrets(arg, refs, held));
      const env = Object.fromEntries(Object.entries(item.env ?? {}).map(([key, value]) => [key, fillSecrets(value, refs, held)]));
      installation.push({ name, command: item.command, literalEnv: true, ...(args.length > 0 ? { args } : {}), ...(Object.keys(env).length > 0 ? { env } : {}), ...allowed });
    }
  }
  const out: McpServerConfig[] = [];
  const names = new Set(taken);
  for (const config of installation) {
    if (names.has(config.name)) continue;
    names.add(config.name);
    out.push(config);
  }
  const inBox = new Set<string>();
  for (const config of boxes) {
    const key = `${config.box}\u0000${config.name}`;
    if (names.has(config.name) || inBox.has(key)) continue;
    inBox.add(key);
    out.push(config);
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

  /** A file that is there and cannot be read starts the store empty, and is kept aside by the first save instead of being written over (INV-2848). */
  private unreadable = false;

  private load(): CustomConnectorsFile {
    const stored = readJsonObject(this.filePath);
    this.unreadable = stored === "unreadable";
    if (typeof stored === "string") return { version: 1, policy: { allowMemberCustomMcp: true }, items: [] };
    const parsed = stored as Partial<CustomConnectorsFile>;
    return {
      version: 1,
      policy: { allowMemberCustomMcp: parsed.policy?.allowMemberCustomMcp !== false },
      items: Array.isArray(parsed.items) ? parsed.items : [],
    };
  }

  protected save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    if (this.unreadable) setAside(this.filePath, message => console.error(`connectors: ${message}`));
    this.unreadable = false;
    writeSnapshot(this.filePath, `${JSON.stringify(this.data, null, 2)}\n`, 0o600);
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

  /** `principalId` is the roster id owners are saved under; a record saved under a sign-in is nobody's provable record (INV-3391). */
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
   * Migrates legacy unscoped `mcp_<name>_<KEY>` secret IDs into scope+sandbox-isolated IDs so existing connectors keep
   * working while never colliding with other scopes/sandboxes (INV-2788), and never reaching further or longer than
   * before (INV-2812): a record gets a copy only where a live grant of the legacy secret already covered it, granted to that
   * record's scope alone and expiring when that grant did; otherwise it loses the credential and is switched off to be
   * connected again. A credential still written in a stored URL or argument is moved into the Vault and left as `${KEY}`.
   * Nothing is removed until the new records are on disk and read back: a legacy secret nothing names then is removed, and
   * a save that fails leaves every old secret in place and the migration to run again.
   */
  migrateLegacySecretIds(vault: {
    heldValues?(): ReadonlyMap<string, string>;
    list?(): readonly { id: string; grants: readonly { holder: string; expiresAt?: string }[] }[];
    setSecret?(input: { id: string; value: string; grants: { holder: string; expiresAt?: string }[]; description?: string }): void;
    put?(id: string, value: string, grants: readonly { holder: string; expiresAt?: string }[], meta?: { label?: string }): void;
    removeSecret?(id: string): unknown;
    remove?(id: string): unknown;
  }, now: Date = new Date()): number {
    if (this.migrated) return 0;
    const values = vault.heldValues?.();
    if (!values) return 0;
    this.migrated = true;
    const before = structuredClone(this.data);
    const grantsOf = new Map((vault.list?.() ?? []).map(secret => [secret.id, secret.grants]));
    const holder = (item: CustomConnectorRecord) => item.boxId ? `box:${item.boxId}` : "*";
    // The live grant of the legacy secret that already reached this record, or undefined: what the copy may have, no more.
    const covering = (sid: string, item: CustomConnectorRecord): { expiresAt?: string } | undefined => (grantsOf.get(sid) ?? [])
      .filter(grant => grant.expiresAt === undefined || Date.parse(grant.expiresAt) > now.getTime())
      .filter(grant => grant.holder === "*" || grant.holder === holder(item))
      .sort((a, b) => (a.expiresAt === undefined ? 1 : 0) - (b.expiresAt === undefined ? 1 : 0) || Date.parse(b.expiresAt ?? "") - Date.parse(a.expiresAt ?? ""))[0];
    const store = (item: CustomConnectorRecord, key: string, value: string, expiresAt?: string): string => {
      const newId = buildScopedConnectorSecretId(item.scope, item.boxId, item.name, key);
      const grants = [{ holder: holder(item), ...(expiresAt !== undefined ? { expiresAt } : {}) }];
      if (vault.setSecret) vault.setSecret({ id: newId, value, grants, description: `${item.name} (migrated)` });
      else vault.put?.(newId, value, grants, { label: `${item.name} (migrated)` });
      return newId;
    };
    let migrated = 0, anyChanged = false;
    const legacyIds = new Set<string>();
    // Any write that fails, in the Vault or of the records, leaves the records as they were, removes nothing, and leaves
    // the migration to run again: a new secret already written is overwritten then, under the same id.
    const failed = () => { this.migrated = false; this.data = before; return 0; };
    try {
      for (const item of this.data.items) {
        if (item.kind !== "mcp") continue;
        let changed = false;
        const nextIds: string[] = [];
        const nextOwned = new Set(item.ownedSecretIds ?? []);
        const refs = { ...(item.secretRefs ?? {}) };
        for (const sid of item.secretIds) {
          if (!(sid.startsWith("mcp_") && !sid.startsWith("mcp_org_") && !sid.startsWith("mcp_box_"))) { nextIds.push(sid); continue; }
          legacyIds.add(sid);
          changed = true;
          const val = values.get(sid);
          nextOwned.delete(sid);
          const grant = covering(sid, item);
          if (val === undefined || grant === undefined) {
            // Not this record's to have: it keeps no credential, and is not left on as though it had one.
            for (const [key, id] of Object.entries(refs)) if (id === sid) delete refs[key];
            item.enabled = false; item.status = "error"; item.lastError = "Its credential belonged to another sandbox. Connect it again.";
            continue;
          }
          const newId = store(item, sid.slice(4), val, grant.expiresAt);
          for (const [key, id] of Object.entries(refs)) if (id === sid) refs[key] = newId;
          nextIds.push(newId); nextOwned.add(newId);
          migrated++;
        }
        // Plaintext left in a stored URL or argument by a record saved before secrets were taken out of them.
        if (item.url && !item.url.includes("${")) {
          let found: ReturnType<typeof sanitizeUrlSecrets> | undefined;
          try { found = sanitizeUrlSecrets(item.url, item.name); } catch { /* an address that does not parse is left as it was */ }
          if (found && found.extracted.length > 0) {
            for (const { key, value } of found.extracted) { const id = store(item, key, value); refs[key] = id; nextIds.push(id); nextOwned.add(id); }
            item.url = found.sanitizedUrl; item.headers ??= {}; changed = true;
          }
        }
        if (item.args?.length) {
          const { sanitizedArgs, extracted } = sanitizeArgsSecrets(item.args, item.name);
          if (extracted.length > 0) {
            for (const { key, value } of extracted) { const id = store(item, key, value); refs[key] = id; nextIds.push(id); nextOwned.add(id); }
            item.args = sanitizedArgs; changed = true;
          }
        }
        if (changed) {
          item.secretIds = [...new Set(nextIds)];
          item.ownedSecretIds = Array.from(nextOwned);
          item.secretRefs = refs;
          anyChanged = true;
        }
      }
      if (anyChanged) {
        this.save();
        if (JSON.stringify(readJsonObject(this.filePath)) !== JSON.stringify(JSON.parse(JSON.stringify(this.data)))) throw new Error("the saved connectors did not read back");
      }
    } catch {
      return failed();
    }
    const stillNamed = new Set(this.data.items.flatMap(item => item.secretIds));
    for (const sid of legacyIds) {
      if (stillNamed.has(sid)) continue;
      if (vault.removeSecret) vault.removeSecret(sid); else vault.remove?.(sid);
    }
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
    const name = deriveCustomConnectorName(commandName(input.secretId), input.description);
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
      // A remote server is "connected" only by a probe (the toggle route probes before it switches one on, INV-2806).
      item.status = !patch.enabled ? "paused" : item.kind === "mcp" && item.transport === "url" ? item.status : "connected";
    }
    if (typeof patch.backgroundSync === "boolean") item.backgroundSync = patch.backgroundSync;
    if (Array.isArray(patch.allowedTools)) item.allowedTools = patch.allowedTools;
    if (item.kind === "mcp" && item.allowedTools?.length === 0) {
      item.enabled = false;
      item.status = "paused";
    }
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
