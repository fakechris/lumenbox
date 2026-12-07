/**
 * The remote half of the MCP client (mcp.ts): a server spoken to over Streamable HTTP, every
 * request through the host's one guarded way out (src/egress/outbound.ts, INV-2806).
 */

import { guardedFetch, type OutboundDeps } from "../egress/outbound.ts";
import { CALL_TIMEOUT_MS, START_TIMEOUT_MS, discoveredTools, type ListedTool, type McpServerConfig, type McpServerStatus, type McpTool, type ToolServer } from "./mcp.ts";

/**
 * A remote MCP server, spoken to over Streamable HTTP.
 *
 * The hosted servers — Linear's, Notion's — are URLs, not processes: the same JSON-RPC
 * methods the stdio child answers, carried in HTTP POSTs, the session named by a response
 * header instead of a pipe. A reply arrives either as one JSON document or as an
 * `text/event-stream` of `data:` lines; both are the same messages, so both parsers end at
 * `settle`. A server that forgets the session (restart, expiry) gets one re-initialize and
 * then reports the failure like any other.
 */
export class RemoteMcpServer implements ToolServer {
  readonly config: McpServerConfig;
  private session: string | undefined;
  private tools: McpTool[] = [];
  private detail = "not started";
  private startPromise: Promise<void> | undefined;
  private stops = 0;
  private nextId = 1;

  constructor(
    options: McpServerConfig,
    private readonly log: (line: string) => void,
    private readonly onListed: (tools: readonly McpTool[]) => void = () => {},
    /** How requests leave (INV-2806): always `guardedFetch`; tests stand a local server in for a public one. */
    private readonly outbound: OutboundDeps = {}
  ) {
    if (options.url === undefined) throw new Error(`${options.name}: a remote server needs a url`);
    this.config = options;
  }

  status(): McpServerStatus {
    return { name: this.config.name, running: this.startPromise !== undefined, toolCount: this.tools.length, detail: this.detail };
  }

  listTools(): McpTool[] {
    return this.tools;
  }

  /** Starts if needed, and resolves once the tool list is known. Never throws to callers. */
  ensureStarted(): Promise<void> {
    if (this.startPromise !== undefined) return this.startPromise;
    const stops = this.stops;
    this.startPromise = this.start(stops).catch(error => {
      if (stops !== this.stops) return;
      this.detail = error instanceof Error ? error.message : String(error);
      this.log(`mcp ${this.config.name}: ${this.detail}`);
      this.startPromise = undefined; // a later turn retries, like a stdio server that was down
    });
    return this.startPromise;
  }

  private async start(stops: number): Promise<void> {
    try {
      await this.handshake(stops);
    } catch (error) {
      // What the server said is not repeated: this detail reaches a person's page (INV-2806).
      throw error instanceof RemoteSaid ? new Error("the server refused the handshake") : error;
    }
  }

  private async handshake(stops: number): Promise<void> {
    const init = (await this.post(
      { jsonrpc: "2.0", id: this.nextId++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agentbox", version: "1" } } },
      START_TIMEOUT_MS
    )) as { result?: unknown };
    if (stops !== this.stops) return;
    if (init === undefined) throw new Error("the server never answered initialize");
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized" }, START_TIMEOUT_MS);
    if (stops !== this.stops) return;
    const listed = (await this.post({ jsonrpc: "2.0", id: this.nextId++, method: "tools/list", params: {} }, START_TIMEOUT_MS)) as {
      result?: { tools?: ListedTool[] };
    };
    if (stops !== this.stops) return;
    this.tools = discoveredTools(this.config.name, listed?.result?.tools ?? []);
    this.detail = `${this.tools.length} tool${this.tools.length === 1 ? "" : "s"} (remote)`;
    this.log(`mcp ${this.config.name}: ${this.detail}`);
    this.onListed(this.tools);
  }

  /** Calls a tool by its bare (unprefixed) name and returns the result as text. */
  async call(bareName: string, input: unknown): Promise<string> {
    await this.ensureStarted();
    const result = (await this.post(
      { jsonrpc: "2.0", id: this.nextId++, method: "tools/call", params: { name: bareName, arguments: input ?? {} } },
      CALL_TIMEOUT_MS
    )) as { result?: { content?: { type?: string; text?: string }[]; isError?: boolean; structuredContent?: unknown } } | undefined;
    if (result === undefined) throw new Error(`The ${this.config.name} MCP server is not answering: ${this.detail}`);
    const content = result.result?.content ?? [];
    const text = content
      .map(block =>
        block.type === "text" && typeof block.text === "string"
          ? block.text
          : `(${block.type ?? "content"} omitted — this bridge carries text)`
      )
      .join("\n");
    const body =
      text !== ""
        ? text
        : result.result?.structuredContent !== undefined
          ? JSON.stringify(result.result.structuredContent)
          : "(the tool returned nothing)";
    if (result.result?.isError === true) throw new Error(body);
    return body;
  }

  /** One POST; resolves to the response with `id` (a notification resolves to undefined). */
  private async post(body: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const id = typeof body.id === "number" ? body.id : undefined;
    // The one guarded way out (src/egress/outbound.ts): judged address, pinned socket, redirects
    // judged per hop and stripped of the token when they leave the origin, body capped.
    const response = await guardedFetch(this.config.url!, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(this.session !== undefined ? { "mcp-session-id": this.session } : {}),
        ...this.config.headers,
      },
      body: JSON.stringify(body),
      timeoutMs,
      ...(this.config.fromConfig === true ? { allowPrivate: true } : {}),
      ...(id !== undefined ? { complete: streamAnswered(id) } : {}),
    }, this.outbound);
    const session = response.headers.get("mcp-session-id");
    if (session !== null && session !== "") this.session = session;
    if (response.status === 202) return undefined;
    if (response.status === 404 && this.session !== undefined) {
      // the session expired server-side: once, drop it and let the caller's retry re-initialize
      this.session = undefined;
      this.startPromise = undefined;
      throw new Error("the server forgot the session; retrying will re-initialize");
    }
    if (response.status < 200 || response.status > 299) throw new Error(`the server answered HTTP ${response.status}`);
    const contentType = response.headers.get("content-type") ?? "";
    const text = response.text();
    if (contentType.includes("text/event-stream")) {
      for (const event of text.split(/\n\n/)) {
        for (const line of event.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "" || payload === "[DONE]") continue;
          let message: { id?: number; result?: unknown; error?: { message?: string } };
          try {
            message = JSON.parse(payload);
          } catch {
            continue;
          }
          if (id !== undefined && message.id === id) {
            if (message.error !== undefined) throw new RemoteSaid(message.error.message ?? "the server refused");
            return { result: message.result ?? {} };
          }
        }
      }
      return undefined; // a stream that answered somebody else's request (or only notifications)
    }
    let message: { id?: number; result?: unknown; error?: { message?: string } };
    try {
      message = JSON.parse(text);
    } catch {
      // A parse error quotes the text it choked on; the remote body stays out of every message.
      throw new Error("the server's answer was not JSON-RPC");
    }
    if (id !== undefined && message.id !== id) return undefined;
    if (message.error !== undefined) throw new RemoteSaid(message.error.message ?? "the server refused");
    return { result: message.result ?? {} };
  }

  stop(): void {
    this.stops += 1;
    const session = this.session;
    this.session = undefined;
    this.tools = [];
    this.startPromise = undefined;
    if (session === undefined) return;
    void guardedFetch(this.config.url!, {
      method: "DELETE",
      headers: { "mcp-session-id": session, ...this.config.headers },
      timeoutMs: 5_000,
      ...(this.config.fromConfig === true ? { allowPrivate: true } : {}),
    }, this.outbound).catch(() => {});
  }
}

/** A JSON-RPC error in the server's own words: relayed to the model from a call, never shown as a server's status. */
class RemoteSaid extends Error {}

/**
 * Incremental line-buffered SSE matcher factory: parses each newly arrived `data:` line once
 * (O(N) instead of O(N^2)) and stops the stream as soon as the JSON-RPC reply with `id` lands.
 */
export function streamAnswered(id: number): () => (chunk: string) => boolean {
  return () => {
    let pending = "";
    return chunk => {
      pending += chunk;
      for (let nl = pending.indexOf("\n"); nl >= 0; nl = pending.indexOf("\n")) {
        const line = pending.slice(0, nl).trimEnd();
        pending = pending.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        try {
          if ((JSON.parse(line.slice(5).trim()) as { id?: unknown }).id === id) return true;
        } catch {
          // ignore partial or non-JSON data lines
        }
      }
      return false;
    };
  };
}
