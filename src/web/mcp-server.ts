/**
 * The side door: this installation, as an MCP server.
 *
 * The two other surfaces answer "make my agents do something" for a person — a chat
 * from a phone, a workshop in a browser. This one answers it for *somebody else's
 * agent*: a Claude Code session, an IDE, whatever a person already works in. The
 * argument for building it is the same argument that says not to build a better coding
 * harness — meet people where they are, and be the thing their agent reaches for
 * rather than the thing competing for their attention.
 *
 * **What it offers is deliberately narrow, and it is the part nobody else has.** Not
 * "here are all our tools": a persistent Linux box with a desktop, a team that can be
 * given work and asked about later, and the organisation layer around both. An
 * external agent gets a computer and a workforce; it does not get our memory, our
 * files wholesale, or the ability to reconfigure the installation.
 *
 * **Every call has an owner.** The token is issued to a principal, so an outside
 * agent's work is attributed, billed, budgeted and audited exactly as a person's is —
 * and when it asks for something that needs consent, the approval card goes to the
 * phone of the person whose token it is. That is the whole differentiator: a bare MCP
 * wrapper hands an agent capability with nobody's name on it.
 *
 * Hand-rolled JSON-RPC over HTTP, like the client half and for the same reason: three
 * methods is small enough to own, and owning it keeps the dependency count where it is.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { IdempotencyStore } from "./idempotency.ts";
import { idempotencyKeyOf, ignoredFields, SIDE_DOOR_CAPABILITIES } from "./mcp-contract.ts";

/** Prefix so a token is recognisable in a log or a config file as ours. */
const TOKEN_PREFIX = "lmbx_";

export interface McpAccessToken {
  token: string;
  /** Whose it is. Every call made with it is attributed here. */
  principalId: string;
  label: string;
  createdAt: string;
}

export function mintMcpToken(principalId: string, label: string): McpAccessToken {
  return {
    token: `${TOKEN_PREFIX}${randomBytes(24).toString("hex")}`,
    principalId,
    label: label.trim().slice(0, 60) || "unnamed",
    createdAt: new Date().toISOString(),
  };
}

/** Constant-time, because this compares a secret against attacker-supplied input. */
function sameToken(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function principalForToken(
  presented: string | undefined,
  tokens: readonly McpAccessToken[]
): string | undefined {
  if (presented === undefined || presented === "") return undefined;
  return tokens.find(entry => sameToken(entry.token, presented))?.principalId;
}

/** One tool, as this server describes and runs it. */
export interface McpServerTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /**
   * Annotations are declared, never guessed.
   *
   * The reference implementation infers them from a regular expression over the tool's
   * name, which reads `get_and_delete_thing` as read-only and `download` as safe. Our
   * tools are ours; we know which ones change the world and say so.
   */
  readOnly: boolean;
  /** `meta.idempotencyKey`: the call's key (INV-1507); `meta.signal`: aborted when the caller hangs up (INV-1508). */
  run: (input: Record<string, unknown>, principalId: string, meta?: { idempotencyKey?: string; signal?: AbortSignal }) => Promise<string>;
  /** Preferred when present: the same text with `structuredContent` beside it (INV-1506); the text is what `run` says. */
  runWithRecord?: (input: Record<string, unknown>, principalId: string, meta?: { signal?: AbortSignal }) => Promise<{ text: string; structured: Record<string, unknown> }>;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

/** Bodies are small by construction; anything larger is a mistake or an attack. */
const MAX_BODY_BYTES = 1024 * 1024;

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > MAX_BODY_BYTES) throw new Error("request body too large");
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Serves one MCP request. Returns true when it handled the route.
 *
 * Mounted inside the existing web server rather than given a port of its own: it is
 * the same installation with the same identities, and a second listener would be a
 * second thing to secure, publish and remember.
 */
export async function handleMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: {
    tools: readonly McpServerTool[];
    principalFor: (presented: string | undefined) => string | undefined;
    log: (line: string) => void;
    /** Which path this serves. `/mcp` is the person's side door; `/mcp/r/<key>` a route (docs/33). */
    path?: string;
    /** Who answers `initialize` as. */
    serverName?: string;
    /** Said instead of the one sentence when the caller is known to have held this path and why it closed is on record (INV-3474). */
    refusal?: string;
    /** Request-level idempotency for mutating tools (INV-1358): same key → the first answer, waiting while it runs. */
    idempotency?: IdempotencyStore;
  }
): Promise<boolean> {
  if (req.url?.split("?")[0] !== (deps.path ?? "/mcp")) return false;

  const send = (status: number, body: unknown): void => {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(payload),
    });
    res.end(payload);
  };

  if (req.method !== "POST") {
    send(405, { error: "MCP is a POST endpoint." });
    return true;
  }

  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim();
  const principalId = deps.principalFor(bearer);
  if (principalId === undefined) {
    // No hint about whether the token was absent, malformed or simply unknown: the
    // difference is only useful to somebody guessing.
    send(401, { error: deps.refusal ?? "This endpoint needs an access token issued to a person." });
    return true;
  }

  let request: JsonRpcRequest;
  try {
    request = (await readBody(req)) as JsonRpcRequest;
  } catch (error) {
    send(400, { error: error instanceof Error ? error.message : "unreadable body" });
    return true;
  }

  const id = request.id ?? null;
  const reply = (result: unknown) => send(200, { jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) =>
    send(200, { jsonrpc: "2.0", id, error: { code, message } });

  switch (request.method) {
    case "initialize":
      reply({
        protocolVersion: "2025-06-18",
        // Every side-door capability, true or false, never omitted (INV-1358, mcp-contract.ts).
        capabilities: { tools: { listChanged: false }, experimental: { lumenbox: SIDE_DOOR_CAPABILITIES } },
        serverInfo: { name: deps.serverName ?? "lumenbox", version: "1" },
      });
      return true;

    // No reply by protocol; answered with an empty 200 so a client is not left waiting.
    case "notifications/initialized":
      send(200, {});
      return true;

    case "tools/list":
      reply({
        tools: deps.tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.readOnly ? tool.inputSchema : withIdempotencyKey(tool.inputSchema),
          annotations: {
            readOnlyHint: tool.readOnly,
            destructiveHint: !tool.readOnly,
            openWorldHint: true,
          },
        })),
      });
      return true;

    case "tools/call": {
      const name = String(request.params?.name ?? "");
      const tool = deps.tools.find(entry => entry.name === name);
      if (tool === undefined) {
        fail(-32602, `No tool named ${name}.`);
        return true;
      }
      const args = (request.params?.arguments ?? {}) as Record<string, unknown>;
      // Fields the schema does not name are accepted, not acted on, and said (INV-1358).
      const ignored = ignoredFields(args, tool.inputSchema);
      const trailer = ignored.length > 0 ? `\n\nignored_fields: ${ignored.join(", ")}` : "";
      // A retry wearing the first call's key gets the first answer; while the first call is still
      // running it waits for it; the same key on a different body is a conflict, not a replay.
      const key = tool.readOnly ? undefined : idempotencyKeyOf(req.headers as Record<string, unknown>, request.params);
      const claim = deps.idempotency?.claim(key, { tool: name, args }) ?? { kind: "none" as const };
      if (claim.kind === "conflict") {
        fail(-32009, "Idempotency-Key reused with a different request. Use a new key for a new request.");
        return true;
      }
      if (claim.kind === "replay") {
        const first = await claim.reply;
        reply(first.body);
        return true;
      }
      try {
        const hangup = new AbortController(); // A long poll lets go of its listener when the caller does (INV-1508).
        res.once("close", () => { if (!res.writableEnded) hangup.abort(); });
        const answer = tool.runWithRecord !== undefined ? await tool.runWithRecord(args, principalId, { signal: hangup.signal }) : await tool.run(args, principalId, { ...(key !== undefined ? { idempotencyKey: key } : {}), signal: hangup.signal });
        const text = typeof answer === "string" ? answer : answer.text;
        const result = { content: [{ type: "text", text: `${text}${trailer}` }], ...(typeof answer === "string" ? {} : { structuredContent: answer.structured }) };
        if (claim.kind === "fresh") deps.idempotency?.settle(key, { status: 200, body: result });
        reply(result);
      } catch (error) {
        // An MCP error result, not a transport error: the caller's agent should read
        // this and decide, the same as any other failed tool.
        const detail = error instanceof Error ? error.message : String(error);
        deps.log(`mcp server: ${name} failed for ${principalId}: ${detail}`);
        const result = { content: [{ type: "text", text: `${detail}${trailer}` }], isError: true };
        if (claim.kind === "fresh") deps.idempotency?.settle(key, { status: 200, body: result });
        reply(result);
      }
      return true;
    }

    default:
      fail(-32601, `Unsupported method: ${String(request.method)}`);
      return true;
  }
}

/**
 * A changing tool's schema, with the argument that makes a retry safe (INV-1512). A generic MCP
 * client sets no header per call, so the key has to be something the model can see and fill in;
 * the header and `_meta` still win when a client does send them.
 */
export function withIdempotencyKey(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  if ("idempotency_key" in properties) return schema;
  return { ...schema, properties: { ...properties, idempotency_key: { type: "string", description: "Any unique string for this request. Send the same one on a retry and you get the first answer instead of doing it twice." } } };
}
