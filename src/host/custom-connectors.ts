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
import { TOOL_BUDGET_WARNING } from "./mcp.ts";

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

const SECRET_KEY_PATTERN = /(token|secret|key|auth|password|cookie|bearer)/i;
const PERSISTENT_TOOLS_ROOT = "$LUMENBOX_TOOLS";

function sanitizeSlug(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "custom-mcp";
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
      let authMode: "none" | "bearer" | "oauth" = "none";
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
      entries.push({ name: name.trim(), transport: "url", url: parsedUrl.toString(), authMode, extractedSecrets });
    } else if (typeof row.command === "string" && row.command.trim()) {
      const command = row.command.trim();
      const args = Array.isArray(row.args) ? row.args.map(v => String(v)) : [];
      const pathCheck = resolvePersistentStdioPath(command, args, name);
      if (!pathCheck.ok) return pathCheck;
      if (row.env && typeof row.env === "object" && !Array.isArray(row.env)) {
        for (const [ek, ev] of Object.entries(row.env as Record<string, unknown>)) {
          if (typeof ev === "string" && ev.trim() && !ev.trim().startsWith("${") && SECRET_KEY_PATTERN.test(ek)) {
            extractedSecrets.push({ key: ek.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_"), value: ev.trim() });
          }
        }
      }
      entries.push({ name: name.trim(), transport: "stdio", command, args, persistentPath: pathCheck.persistentPath, extractedSecrets });
    } else {
      return { ok: false, error: `Server "${name}" must specify either "url" or "command".` };
    }
  }
  return { ok: true, entries };
}

/**
 * Probes a remote Streamable HTTP MCP server (`initialize` + `tools/list`) with a short timeout.
 * For stdio commands, validates the command and persistent `$LUMENBOX_TOOLS` path without spawning
 * arbitrary untrusted binaries on the host during preview.
 */
export async function probeMcpEntry(
  entry: ParsedMcpEntry,
  bearerToken?: string,
  fetchImpl: typeof fetch = fetch,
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
    const initRes = await fetchImpl(entry.url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "lumenbox", version: "1.0.0" } },
      }),
      signal: controller.signal,
    });
    if (!initRes.ok) {
      return { ok: false, tools: [], overBudget: false, budget: TOOL_BUDGET_WARNING, error: `Handshake failed (${initRes.status})` };
    }
    const sessionId = initRes.headers.get("mcp-session-id");
    if (sessionId) headers["mcp-session-id"] = sessionId;
    const listRes = await fetchImpl(entry.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      signal: controller.signal,
    });
    if (!listRes.ok) {
      return { ok: false, tools: [], overBudget: false, budget: TOOL_BUDGET_WARNING, error: `tools/list failed (${listRes.status})` };
    }
    const text = await listRes.text();
    const jsonLine = text.trim().startsWith("data:")
      ? (text.split("\n").find(line => line.startsWith("data:"))?.slice(5).trim() ?? "{}")
      : text;
    const payload = JSON.parse(jsonLine) as { result?: { tools?: { name?: string; description?: string }[] }; error?: { message?: string } };
    if (payload.error) {
      return { ok: false, tools: [], overBudget: false, budget: TOOL_BUDGET_WARNING, error: payload.error.message || "MCP error" };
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
  } catch (error) {
    return {
      ok: false,
      tools: [],
      overBudget: false,
      budget: TOOL_BUDGET_WARNING,
      error: error instanceof Error ? error.message : String(error),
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

export class CustomConnectorStore {
  private readonly filePath: string;
  private data: CustomConnectorsFile;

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
    return this.data.items.map(item => ({ ...item }));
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
      .map(item => ({ ...item }));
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
