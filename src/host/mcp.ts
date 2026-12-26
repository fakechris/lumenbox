/**
 * MCP clients: the tools other people wrote.
 *
 * The agents here have a dozen hand-built tools, and the ecosystem has thousands —
 * search, ticket systems, databases, the vendor SDK somebody published last week.
 * Writing each of those is a tax nobody should pay twice, so this speaks the protocol
 * they already publish instead.
 *
 * **Hand-rolled, over stdio, on purpose.** The wire is JSON-RPC 2.0 in newline-delimited
 * JSON over a child process's stdin and stdout: `initialize`, `tools/list`, `tools/call`.
 * That is small enough to own outright, and owning it keeps the two-dependency rule that
 * every other integration here has kept. The SDK and the HTTP transports become worth
 * their weight when a server we actually want speaks only those; the seam for that is
 * this file's public surface, which names servers and tools and never mentions a pipe.
 *
 * **The tools an MCP server offers are ordinary tools once they arrive.** They are
 * offered through the same allowlist an agent's profile and its scope already narrow,
 * they pass the same policy gate, and their calls and results land in the same
 * transcript as everything else — so an external tool cannot become a hole in either
 * the authorization story or the evidence one.
 *
 * A server that will not start, or dies, is reported and skipped. An installation whose
 * ticket system is down should lose that tool, not every turn.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HostProcessDeps, proxyEnvironment } from "./host-runner.ts";
import { minimalEnv } from "./minimal-env.ts";
import type { CapabilityLedger } from "./mcp-capabilities.ts";
import { expandEnv, pinnedPackage } from "./mcp-connectors.ts";
import { ownGroup, stopProcessGroup } from "./process-group.ts";
import type { OutboundDeps } from "../egress/outbound.ts";
import { RemoteMcpServer } from "./mcp-remote.ts";

export { RemoteMcpServer };

/** A description's first sentence, clamped — enough to choose by, not to call by. */
function firstSentence(text: string): string {
  const line = text.split(/(?<=[.!?])\s|\n/, 1)[0] ?? text;
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** Tool names carry their server, so two servers may both offer `search`. */
export const MCP_SEPARATOR = "__";

export interface McpServerConfig {
  /** How this server is named in tool names and in the settings dialog. */
  name: string;
  /** stdio: the command to spawn. Exactly one of `command` and `url` must be set. */
  command?: string;
  args?: string[];
  /**
   * The child's environment beyond `minimalEnv` (INV-2404): the server's credentials, by name. The
   * orchestrator's own environment — model keys, the page token — is not inherited; a value may name
   * one of its variables as `${NAME}`, which is how a variable the server relied on is granted.
   */
  env?: Record<string, string>;
  /** The OS sandbox around the process (INV-1344): on unless the operator wrote "off". */
  sandbox?: "on" | "off";
  /** Directories the server may write besides its work directory and the temp directory. */
  allowWrite?: string[];
  /**
   * Remote: a Streamable HTTP endpoint (the official hosted servers — Linear, Notion —
   * publish these). The JSON-RPC is the same wire the stdio child speaks; only the pipe
   * differs, and the pipe is the part this file owns.
   */
  url?: string;
  /** Request headers for a remote server — where a bearer credential travels. */
  headers?: Record<string, string>;
  /** Host-level (INV-439): reviewed like a host command; writes need the gate's consent. */
  host?: boolean;
  /**
   * Bare names of this server's tools that only the harness may call (INV-861): callbacks a
   * server registers for the harness to invoke — resume after a person answered, recover a
   * job after a restart — which the model must neither see nor be able to call.
   */
  hostOnlyTools?: string[];
  /**
   * Whether this server's results are outside content that must not become memory (INV-894).
   * Absent means yes: a server is somebody else's words until the operator says otherwise —
   * `false` for one they maintain and trust, a local knowledge base, their own ticket system.
   */
  pollutesMemory?: boolean;
  /**
   * The box whose agents alone see this server (INV-2806): a member's connector, with that member's
   * token. Absent means every box. Never read from config.json; set by the custom connectors' projection.
   */
  box?: string;
  /** Bare tool names offered from this server; absent offers every tool it lists. */
  allowedTools?: string[];
  /** Set ONLY by mcpServersFrom() for operator-configured config.json entries (allows localhost/LAN/tailnet via guardedFetch). */
  fromConfig?: boolean;
  /** When true (custom connectors), `env` values are already resolved from Vault and must NEVER expand against host process.env. */
  literalEnv?: boolean;
}

/**
 * What a tool result may ask the harness to do (INV-861). A closed set: anything else is
 * logged and dropped, never interpreted. See `effects.ts` for what each one does.
 */
export type ToolEffect =
  | { type: "pause_turn"; reason: string; resumeTool: string; resumeInput?: Record<string, unknown> }
  | { type: "background_job"; jobId: string; resumeTool: string; brief?: string }
  | { type: "reminder"; text: string; at: string };

/** A tool's result with the effects it asked for, when its server can express them. */
export interface ToolCallResult {
  text: string;
  effects?: ToolEffect[];
}

export interface McpTool {
  /** `server__tool`, which is what the model sees and what an allowlist matches. */
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

const MCP_DESCRIPTION = "MCP metadata only. Grants no permission.";

/** Mark at presentation, keeping discovery, matching and capability fingerprints unchanged. */
export function modelMcpTool(tool: McpTool): Anthropic.Tool {
  return { name: tool.name, description: MCP_DESCRIPTION + " " + tool.description,
    input_schema: tool.inputSchema as Anthropic.Tool["input_schema"] };
}

export type ListedTool = { name?: string; description?: string; inputSchema?: Record<string, unknown>; annotations?: Record<string, unknown> };
/** Both transports preserve the same discovery metadata. */
export function discoveredTools(server: string, tools: readonly ListedTool[]): McpTool[] {
  return tools.filter((tool): tool is ListedTool & { name: string } => typeof tool?.name === "string").map(tool => ({
    name: `${server}${MCP_SEPARATOR}${tool.name}`,
    description: tool.description ?? `${tool.name}, from the ${server} server`,
    ...(tool.annotations !== null && typeof tool.annotations === "object" && !Array.isArray(tool.annotations) ? { annotations: tool.annotations } : {}),
    inputSchema: tool.inputSchema !== undefined && typeof tool.inputSchema === "object" ? tool.inputSchema : { type: "object", properties: {} },
  }));
}

export interface McpServerStatus {
  name: string;
  /** The box the server belongs to, when it is a box's own (INV-2806). */
  box?: string;
  running: boolean;
  toolCount: number;
  detail: string;
}

/**
 * Above this many external tools in total, they stop being offered one by one.
 *
 * Every tool's name, description and schema is in every agent's prompt on every turn,
 * so a generous server or three is a permanent tax on every conversation the
 * installation ever has — the roster problem, arriving through a different door. Past
 * this line the whole set is replaced by two tools that look it up on demand, which
 * costs one extra round trip when an external tool is actually wanted and nothing at
 * all when it is not.
 *
 * Thirty because that is roughly where the tool block stops being a list and starts
 * being a document.
 */
export const TOOL_BUDGET_WARNING = 30;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export const CALL_TIMEOUT_MS = 120_000;
export const START_TIMEOUT_MS = 30_000;

/**
 * One server, its process, and the requests in flight against it.
 *
 * Deliberately not a general JSON-RPC client: it answers requests it sent, ignores
 * everything else (a server's notifications are not part of the tool story yet), and
 * has one job per method.
 */
class McpServer {
  private child: ChildProcessWithoutNullStreams | undefined;
  private buffer = "";
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private tools: McpTool[] = [];
  private detail = "not started";
  private startPromise: Promise<void> | undefined;
  /** Counts stops, so a start that was waiting when a stop came knows it was told not to (INV-2626). */
  private stops = 0;

  constructor(
    readonly config: McpServerConfig,
    private readonly log: (line: string) => void,
    /** Told the tool list each time it is learned, so the manager can keep the ledger (INV-813). */
    private readonly onListed: (tools: readonly McpTool[]) => void = () => {},
    /**
     * The sandbox and egress proxy for the child (INV-1344). Absent means the caller chose to
     * run servers bare — a test, or `mcp: null`'s sibling; given, a server runs sandboxed or not
     * at all, unless its own config says `sandbox: "off"`.
     */
    private readonly host?: HostProcessDeps
  ) {}

  /**
   * The command under the host sandbox (INV-1344): writes only in a work directory of its own
   * under the temp directory plus `allowWrite`; network only through the host egress proxy.
   * Throws when a sandbox was wired in but cannot be applied: a server does not start bare.
   */
  private async confine(): Promise<{ command: string; args: string[]; env: Record<string, string> }> {
    const bare = { command: this.config.command!, args: this.config.args ?? [], env: {} };
    if (this.host === undefined || this.config.sandbox === "off") return bare;
    const sandbox = this.host.sandbox;
    if (sandbox === undefined) throw new Error(`${this.config.name} would run bare: no host sandbox is available and its config does not say sandbox: "off"`);
    const egress = await this.host.egress;
    const safeName = this.config.name.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "") || "server";
    const cwd = join(tmpdir(), `agentbox-mcp-${safeName}`);
    mkdirSync(cwd, { recursive: true });
    const wrapped = sandbox.wrap(bare.command, bare.args, { cwd, allowWrite: this.config.allowWrite ?? [], loopbackPorts: egress === undefined ? [] : [egress.port] });
    this.log(`mcp ${this.config.name}: under ${wrapped.mechanism}; ${wrapped.rules.join("; ")}`);
    return { command: wrapped.command, args: wrapped.args, env: { ...(egress === undefined ? {} : proxyEnvironment(egress.port)), ...wrapped.env } };
  }

  status(): McpServerStatus {
    return {
      name: this.config.name,
      running: this.child !== undefined && this.child.exitCode === null,
      toolCount: this.tools.length,
      detail: this.detail,
    };
  }

  listTools(): McpTool[] {
    return this.tools;
  }

  /** Starts if needed, and resolves once the tool list is known. Never throws to callers. */
  ensureStarted(): Promise<void> {
    if (this.startPromise !== undefined) return this.startPromise;
    const stops = this.stops;
    this.startPromise = this.start().catch(error => {
      // A start that a stop overtook is not this server's news any more: a later start may be running.
      if (stops !== this.stops) return;
      // Stopped, which also clears the promise so a later turn retries: a server that was down
      // when the box booted should not be dead for the life of the process.
      this.stop();
      this.detail = error instanceof Error ? error.message : String(error);
      this.log(`mcp ${this.config.name}: ${this.detail}`);
    });
    return this.startPromise;
  }

  private async start(): Promise<void> {
    if (this.config.url !== undefined) throw new Error(`${this.config.name} is a remote server; use RemoteMcpServer`);
    const stops = this.stops;
    const confined = await this.confine();
    // Stopped while the sandbox was being prepared: a process started now would have nobody to stop it.
    if (stops !== this.stops) throw new Error(`${this.config.name} was stopped before it started`);
    const parent = this.host?.environment ?? process.env;
    const child = spawn(confined.command, confined.args, {
      stdio: ["pipe", "pipe", "pipe"],
      // The leader of a group of its own, so a stop reaches what it started too (process-group.ts).
      detached: process.platform !== "win32",
      // Built, not inherited (INV-2404): minimalEnv, then user env (without host process.env expansion for custom connectors),
      // then confined.env last so sandbox/proxy variables can never be overridden.
      env: {
        ...minimalEnv(parent),
        ...Object.fromEntries(Object.entries(this.config.env ?? {}).map(([name, value]) => [name, this.config.literalEnv === true ? value : expandEnv(value, parent)])),
        ...confined.env,
      },
    });
    this.child = child;
    ownGroup(child);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => this.onData(chunk as string));
    child.stderr.setEncoding("utf8");
    // A server's stderr is its diagnostics, not our failure: logged, never fatal.
    child.stderr.on("data", chunk => {
      const line = String(chunk).trim();
      if (line !== "") this.log(`mcp ${this.config.name}: ${line.slice(0, 200)}`);
    });
    // Only while it is the current process: one that was stopped has been answered for already.
    child.on("error", error => { if (this.child === child) this.fail(error.message); });
    child.on("exit", code => {
      if (this.child !== child) return;
      this.child = undefined;
      this.fail(`exited (${code ?? "signal"})`);
      // What it started may have outlived it, holding the pipes this process reads.
      this.end(child);
    });

    await this.request(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "agentbox", version: "1" },
      },
      START_TIMEOUT_MS
    );
    // The handshake is three steps and the third has no reply: a server may hold back
    // its tools until it knows the client is ready.
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });

    const listed = (await this.request("tools/list", {}, START_TIMEOUT_MS)) as {
      tools?: ListedTool[];
    };
    this.tools = discoveredTools(this.config.name, listed.tools ?? []);
    this.detail = `${this.tools.length} tool${this.tools.length === 1 ? "" : "s"}`;
    this.log(`mcp ${this.config.name}: ${this.detail}`);
    this.onListed(this.tools);
    if (this.tools.length > TOOL_BUDGET_WARNING) {
      this.log(
        `mcp ${this.config.name}: ${this.tools.length} tools is a lot — every one of them ` +
          `is in every agent's prompt. Narrow it with an agent's tool list or a scope.`
      );
    }
  }

  /** Calls a tool by its bare (unprefixed) name and returns the result as text. */
  async call(bareName: string, input: unknown): Promise<string> {
    await this.ensureStarted();
    if (this.child === undefined || this.child.exitCode !== null) {
      throw new Error(`The ${this.config.name} MCP server is not running: ${this.detail}`);
    }
    const result = (await this.request("tools/call", {
      name: bareName,
      arguments: input ?? {},
    })) as {
      content?: { type?: string; text?: string }[];
      isError?: boolean;
      structuredContent?: unknown;
    };
    const text = (result.content ?? [])
      .map(block =>
        block.type === "text" && typeof block.text === "string"
          ? block.text
          : // Images and resources are named rather than dropped silently: an agent
            // told "(image)" knows to ask another way, one told nothing does not.
            `(${block.type ?? "content"} omitted — this bridge carries text)`
      )
      .join("\n");
    const body =
      text !== ""
        ? text
        : result.structuredContent !== undefined
          ? JSON.stringify(result.structuredContent)
          : "(the tool returned nothing)";
    if (result.isError === true) throw new Error(body);
    return body;
  }

  private request(method: string, params: unknown, timeoutMs = CALL_TIMEOUT_MS): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.config.name}: ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private send(message: unknown): void {
    if (this.child === undefined) throw new Error(`${this.config.name} is not running`);
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let at = this.buffer.indexOf("\n");
    while (at >= 0) {
      const line = this.buffer.slice(0, at).trim();
      this.buffer = this.buffer.slice(at + 1);
      if (line !== "") this.onMessage(line);
      at = this.buffer.indexOf("\n");
    }
  }

  private onMessage(line: string): void {
    let message: { id?: number; result?: unknown; error?: { message?: string } };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      // A server that writes prose to stdout is misbehaving, not fatal.
      this.log(`mcp ${this.config.name}: unreadable line ${line.slice(0, 120)}`);
      return;
    }
    if (typeof message.id !== "number") return;
    const waiting = this.pending.get(message.id);
    if (waiting === undefined) return;
    this.pending.delete(message.id);
    clearTimeout(waiting.timer);
    if (message.error !== undefined) {
      waiting.reject(new Error(message.error.message ?? "the server refused"));
      return;
    }
    waiting.resolve(message.result ?? {});
  }

  /** Every in-flight request fails at once: a dead pipe answers nothing, ever. */
  private fail(detail: string): void {
    this.detail = detail;
    this.startPromise = undefined;
    for (const [id, waiting] of this.pending) {
      this.pending.delete(id);
      clearTimeout(waiting.timer);
      waiting.reject(new Error(`${this.config.name}: ${detail}`));
    }
  }

  /**
   * Stops the server and everything it started — the sandbox's launcher is not the server, and a
   * signal to it alone can leave the server running (INV-2626). Returns at once; the group is gone within the grace period.
   */
  stop(): void {
    this.stops++;
    this.startPromise = undefined;
    const child = this.child;
    this.child = undefined;
    this.tools = [];
    if (child === undefined) return;
    this.fail("stopped");
    this.end(child);
  }

  /** Ends the child's whole process group, bounded; says so if part of it could not be ended. */
  private end(child: ChildProcessWithoutNullStreams): void {
    void stopProcessGroup(child).then(gone => {
      if (!gone) this.log(`mcp ${this.config.name}: part of its process group outlived SIGKILL`);
    });
  }
}

/** Same command, arguments and environment: the process would come up identical. */
/**
 * Whether a server already running is the one the configuration now asks for. Everything about it but the list of tools
 * it may offer, which is applied to a running server: a server whose confinement, write access, host placement or
 * environment changed is another server, and is started again. Compared on a few fields only, a tightening saved in
 * Settings was reported as "kept" and was not in force until the host restarted (INV-2852).
 */
export function sameServer(a: McpServerConfig, b: McpServerConfig): boolean {
  const comparable = (config: McpServerConfig) => {
    const { allowedTools: _applied, ...rest } = config;
    return JSON.stringify(Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined).sort(([left], [right]) => left.localeCompare(right))));
  };
  return comparable(a) === comparable(b);
}


/**
 * Every configured MCP server, and the tools they add up to.
 *
 * Lazy: nothing is spawned until a turn is actually built, so a CLI question does not
 * start somebody's ticket-system bridge as a side effect.
 */
/**
 * What the manager asks of a server. `McpServer` is the stdio child; a `VirtualServer` is
 * in-process — the extension layer (docs/34) registers its tools as one, so they flow through
 * the same list, the same lookup pair, the same allowlists, the same fork fence and the same
 * MCP face as a real server's, and nothing downstream has to know the difference.
 */
export interface ToolServer {
  readonly config: { name: string; hostOnlyTools?: string[]; box?: string; allowedTools?: string[] };
  status(): McpServerStatus;
  listTools(): McpTool[];
  ensureStarted(): Promise<void>;
  call(bareName: string, input: unknown): Promise<string>;
  /** The result with its effects; servers that cannot express effects omit this. */
  callDetailed?(bareName: string, input: unknown): Promise<ToolCallResult>;
  stop(): void;
}

/** A virtual server's entry: a tool with a run, optionally host-only, optionally with effects. */
export interface VirtualToolEntry {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  hostOnly?: boolean;
  run: (input: Record<string, unknown>) => Promise<string | ToolCallResult>;
}

/** An in-process server: tools with a `run` each, no child, nothing to start or stop. */
export class VirtualServer implements ToolServer {
  readonly config: { name: string; hostOnlyTools: string[] };
  private readonly runs = new Map<string, (input: Record<string, unknown>) => Promise<string | ToolCallResult>>();
  private readonly tools: McpTool[] = [];

  constructor(name: string, entries: readonly VirtualToolEntry[], private readonly detail = "in-process") {
    this.config = { name, hostOnlyTools: entries.filter(entry => entry.hostOnly === true).map(entry => entry.name) };
    for (const entry of entries) {
      this.tools.push({ name: `${name}${MCP_SEPARATOR}${entry.name}`, description: entry.description, inputSchema: entry.inputSchema });
      this.runs.set(entry.name, entry.run);
    }
  }

  status(): McpServerStatus {
    return { name: this.config.name, running: true, toolCount: this.tools.length, detail: this.detail };
  }

  listTools(): McpTool[] {
    return this.tools;
  }

  ensureStarted(): Promise<void> {
    return Promise.resolve();
  }

  async call(bareName: string, input: unknown): Promise<string> {
    return (await this.callDetailed(bareName, input)).text;
  }

  async callDetailed(bareName: string, input: unknown): Promise<ToolCallResult> {
    const run = this.runs.get(bareName);
    if (run === undefined) throw new Error(`${this.config.name} has no tool named ${bareName}.`);
    const result = await run((input ?? {}) as Record<string, unknown>);
    return typeof result === "string" ? { text: result } : result;
  }

  stop(): void {}
}

/** One server's identity (INV-2806): its box and its name, so two boxes' servers of one name never meet. */
function serverKey(config: { name: string; box?: string }): string {
  return `${config.box ?? ""}\u0000${config.name}`;
}

/** A server as a log line names it. */
function label(config: { name: string; box?: string }): string {
  return config.box === undefined ? config.name : `${config.name} (box ${config.box})`;
}

/**
 * What one box's agents may reach of the installation's servers (INV-2806): every server that
 * belongs to no box, and that box's own. A turn, a tool call and a delegated engine's side door are
 * handed this view, never the manager, so a member's connector — and the token it carries — is
 * only ever used for the box it was saved for.
 */
export interface McpView {
  /** A visible server can finish startup after the roster is sent. */
  pendingDiscovery?(serverNames?: readonly string[]): boolean;
  tools(): McpTool[];
  toolsFor(serverNames: readonly string[] | undefined): McpTool[];
  describeTools(input?: { server?: string; tool?: string; pattern?: string }, allowed?: readonly string[]): string;
  owns(name: string): boolean;
  isHostTool(name: string): boolean;
  call(name: string, input: unknown): Promise<string>;
  callDetailed(name: string, input: unknown): Promise<ToolCallResult>;
}

export class McpManager implements McpView {
  private servers: ToolServer[];
  private readonly ledger: CapabilityLedger | undefined;
  private readonly host: HostProcessDeps | undefined;
  private readonly outbound: OutboundDeps | undefined;

  constructor(
    configs: readonly McpServerConfig[],
    private readonly log: (line: string) => void = () => {},
    options: { ledger?: CapabilityLedger; host?: HostProcessDeps; outbound?: OutboundDeps } = {}
  ) {
    this.ledger = options.ledger;
    this.host = options.host;
    this.outbound = options.outbound;
    this.servers = configs.map(config => this.create(config));
  }

  /** stdio when a command is named, remote when a url is; the manager treats them alike. */
  private create(config: McpServerConfig): ToolServer {
    // Each time a server reports its tools, the ledger hears about it: a line when the set
    // changed from what was last recorded for that name, nothing when it did not (INV-813).
    const onListed = (tools: readonly McpTool[]) => {
      this.ledger?.record(label(config), tools, pinnedPackage(config.args));
    };
    return config.url !== undefined ? new RemoteMcpServer(config, this.log, onListed, this.outbound) : new McpServer(config, this.log, onListed, this.host);
  }

  /**
   * Applies a fresh server list without a restart (R36).
   *
   * The plugin layer is what hot-loads, never the core: a server whose config is unchanged
   * keeps its process and its tool list, one that changed or vanished is stopped, one that
   * is new is started in the background exactly as at boot. Editing `mcpServers` used to
   * mean restarting the web server and dropping the Feishu socket with it; now it means
   * this. Returns what it did, by name, for the log and the caller, and which servers were
   * stopped, so only the side-door routes that named one of them are revoked (INV-2806).
   */
  reload(configs: readonly McpServerConfig[]): { started: string[]; stopped: string[]; kept: string[]; changed: { name: string; box?: string }[] } {
    const fresh = new Map(configs.map(config => [serverKey(config), config]));
    const kept: string[] = [];
    const keptKeys = new Set<string>();
    const stopped: string[] = [];
    const changed: { name: string; box?: string }[] = [];
    const started: string[] = [];
    const remaining: ToolServer[] = [];
    for (const server of this.servers) {
      // Virtual servers are not config: they stay across a config reload.
      if (!(server instanceof McpServer) && !(server instanceof RemoteMcpServer)) {
        remaining.push(server);
        continue;
      }
      const next = fresh.get(serverKey(server.config));
      if (next !== undefined && sameServer(next, server.config)) {
        kept.push(label(server.config));
        keptKeys.add(serverKey(server.config));
        // A new list of offered tools needs no restart: it is read on every listing.
        server.config.allowedTools = next.allowedTools;
        remaining.push(server);
        continue;
      }
      server.stop();
      stopped.push(label(server.config));
      changed.push({ name: server.config.name, ...(server.config.box !== undefined ? { box: server.config.box } : {}) });
    }
    for (const config of fresh.values()) {
      if (keptKeys.has(serverKey(config))) continue;
      const server = this.create(config);
      remaining.push(server);
      void server.ensureStarted();
      started.push(label(config));
    }
    this.servers = remaining;
    this.log(
      `reloaded: ${started.length} started (${started.join(", ") || "-"}), ` +
        `${stopped.length} stopped (${stopped.join(", ") || "-"}), ${kept.length} kept`
    );
    return { started, stopped, kept, changed };
  }

  get configured(): boolean {
    return this.servers.length > 0;
  }

  /** Starts everything and resolves when each server has reported in, or failed to. */
  async ready(): Promise<void> {
    await Promise.all(this.servers.map(server => server.ensureStarted()));
  }

  /** Starts everything and waits up to `timeoutMs` for servers to report in; never rejects. */
  async waitReady(timeoutMs = 5_000): Promise<void> {
    if (this.servers.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.ready().catch(() => undefined),
      new Promise<void>(resolve => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
  }

  /**
   * Kicks every server off and returns immediately.
   *
   * A turn must not wait on somebody's ticket-system bridge to boot. The first turn
   * after a restart therefore runs with whatever tools are known — none, at first —
   * while the servers come up behind it, and the turn after that has them. Trading a
   * cold first turn for a first turn that starts on time is the right way round: the
   * tools are an addition to what an agent can do, and an addition that delays the
   * answer is not obviously an improvement.
   */
  warm(boxId?: string): void {
    const targets = boxId === undefined ? this.servers : this.visible(boxId);
    for (const server of targets) void server.ensureStarted();
  }

  /**
   * Installs or replaces an in-process server by name (the extension layer, docs/34). A real
   * server of the same name is not displaced: the virtual one is refused with a log line,
   * because "ext" colliding with somebody's configured server should be visible, not silent.
   */
  setVirtual(server: VirtualServer): boolean {
    const at = this.servers.findIndex(entry => entry.config.name === server.config.name && entry.config.box === undefined);
    if (at >= 0 && (this.servers[at] instanceof McpServer || this.servers[at] instanceof RemoteMcpServer)) {
      this.log(`a configured MCP server is already named ${server.config.name}; the in-process one is not installed`);
      return false;
    }
    if (at >= 0) this.servers[at] = server;
    else this.servers.push(server);
    return true;
  }

  /**
   * The servers one box's agents reach (INV-2806): the installation's, and the box's own. With no
   * box, only the installation's. Within a box an installation server keeps its name: a box's own
   * server of the same name is left out there, logged rather than silently shadowing it.
   */
  private visible(box: string | undefined): ToolServer[] {
    const shared = this.servers.filter(server => server.config.box === undefined);
    if (box === undefined) return shared;
    const taken = new Set(shared.map(server => server.config.name));
    return [...shared, ...this.servers.filter(server => server.config.box === box && !taken.has(server.config.name))];
  }

  /** The view one box's agents are handed (INV-2806); `undefined` is the installation's servers only. */
  forBox(box: string | undefined): McpView {
    return {
      tools: () => this.toolsOf(box),
      pendingDiscovery: names => this.visible(box).some(server =>
        (!names?.length || names.includes(server.config.name)) && !server.listTools().length),
      toolsFor: serverNames => this.toolsFor(serverNames, box),
      describeTools: (input, allowed) => this.describeTools(input, allowed, box),
      owns: name => this.serverFor(name, box) !== undefined,
      isHostTool: name => this.isHostTool(name, box),
      call: async (name, input) => (await this.run(name, input, box, false)).text,
      callDetailed: (name, input) => this.run(name, input, box, false),
    };
  }

  /**
   * Every tool a model may see, from every started server, prefixed by server name. Host-only
   * tools (INV-861) are left out here, so every list built from this one — the prompt, the
   * lookup pair, a box's bundle, the MCP face — leaves them out too.
   */
  tools(): McpTool[] {
    return this.toolsOf(undefined);
  }

  private toolsOf(box: string | undefined): McpTool[] {
    return this.visible(box).flatMap(server => offered(server).filter(tool => !this.isHostOnly(tool.name)));
  }

  /** Whether a prefixed tool name is one only the harness may call (INV-861). */
  isHostOnly(name: string): boolean {
    const server = this.serverFor(name, undefined);
    if (server === undefined) return false;
    const bare = name.slice(name.indexOf(MCP_SEPARATOR) + MCP_SEPARATOR.length);
    return server.config.hostOnlyTools?.includes(bare) === true;
  }

  statuses(): McpServerStatus[] {
    return this.servers.map(server => ({ ...server.status(), ...(server.config.box !== undefined ? { box: server.config.box } : {}) }));
  }

  /** Whether there are too many external tools to put all of them in every prompt. */
  overBudget(): boolean {
    return this.tools().length > TOOL_BUDGET_WARNING;
  }

  /**
   * The catalog a model reads when the tools are behind the lookup pair.
   *
   * Servers with a one-line count, and each tool as a name plus a clamped first
   * sentence — enough to decide *which* tool to ask about, not enough to call one.
   * `pattern` filters by a plain substring over name and description, because a
   * regular expression from a model is a way to get an error instead of an answer.
   */
  describeTools(input: { server?: string; tool?: string; pattern?: string } = {}, allowed?: readonly string[], box?: string): string {
    const allowSet = allowed === undefined ? undefined : new Set(allowed);
    const all = allowSet === undefined ? this.toolsOf(box) : this.toolsOf(box).filter(tool => allowSet.has(tool.name));
    if (all.length === 0) return "No MCP servers are connected.";

    // One named tool: the whole thing, schema included, which is what a caller needs.
    if (input.tool !== undefined && input.tool !== "") {
      const found = all.find(tool => tool.name === input.tool);
      if (found === undefined) return `No tool named ${input.tool}.`;
      return `${found.name}\n${MCP_DESCRIPTION} ${found.description}\n\ninput schema:\n${JSON.stringify(found.inputSchema, null, 2)}`;
    }

    const needle = (input.pattern ?? "").toLowerCase();
    const matching = all.filter(tool => {
      if (input.server !== undefined && input.server !== "") {
        if (!tool.name.startsWith(`${input.server}${MCP_SEPARATOR}`)) return false;
      }
      if (needle === "") return true;
      return (
        tool.name.toLowerCase().includes(needle) ||
        tool.description.toLowerCase().includes(needle)
      );
    });
    if (matching.length === 0) return "Nothing matched. Call this with no arguments to see everything.";

    const byServer = new Map<string, McpTool[]>();
    for (const tool of matching) {
      const server = tool.name.slice(0, tool.name.indexOf(MCP_SEPARATOR));
      byServer.set(server, [...(byServer.get(server) ?? []), tool]);
    }
    return [...byServer.entries()]
      .map(([server, tools]) =>
        [
          `## ${server} (${tools.length}) — ${MCP_DESCRIPTION}`,
          ...tools.map(tool => `- ${tool.name}: ${firstSentence(tool.description)}`),
        ].join("\n")
      )
      .join("\n\n");
  }

  /** Whether a tool name belongs to one of the installation's servers; a box's own are asked through `forBox`. */
  owns(name: string): boolean {
    return this.serverFor(name, undefined) !== undefined;
  }

  /**
   * Whether a tool's results must keep its exchange out of memory extraction (INV-894): any
   * tool of these servers, unless the operator set `pollutesMemory: false` on its server.
   * Asked of every server of that name, in any box: when one of them is somebody else's words, so is the name.
   */
  pollutesMemory(name: string): boolean {
    const at = name.indexOf(MCP_SEPARATOR);
    if (at <= 0) return false;
    return this.servers.some(server => server.config.name === name.slice(0, at) && (server.config as { pollutesMemory?: boolean }).pollutesMemory !== false);
  }

  /** Whether a tool belongs to a server the operator marked host-level (INV-439). */
  isHostTool(name: string, box?: string): boolean {
    return (this.serverFor(name, box)?.config as { host?: boolean } | undefined)?.host === true;
  }

  /**
   * The tools a box may see (INV-439): every server's, unless the box's bundles name
   * servers — then only those servers' tools. A bundle naming nothing narrows nothing,
   * which is the same rule skills follow.
   */
  toolsFor(serverNames: readonly string[] | undefined, box?: string): McpTool[] {
    const all = this.toolsOf(box);
    if (serverNames === undefined || serverNames.length === 0) return all;
    const wanted = new Set(serverNames);
    return all.filter(tool => {
      const at = tool.name.indexOf(MCP_SEPARATOR);
      return at > 0 && wanted.has(tool.name.slice(0, at));
    });
  }

  private serverFor(name: string, box: string | undefined): ToolServer | undefined {
    const at = name.indexOf(MCP_SEPARATOR);
    if (at <= 0) return undefined;
    const serverName = name.slice(0, at);
    return this.visible(box).find(server => server.config.name === serverName);
  }

  /** Runs a prefixed tool. Throws with a message worth relaying to the model. */
  async call(name: string, input: unknown): Promise<string> {
    return (await this.callDetailed(name, input)).text;
  }

  /** Runs a prefixed tool for a model, with the effects its result asks for. Host-only tools are refused. */
  async callDetailed(name: string, input: unknown): Promise<ToolCallResult> {
    return this.run(name, input, undefined, false);
  }

  /** Runs a prefixed tool on the harness's behalf — the only way a host-only tool runs (INV-861). */
  async callFromHost(name: string, input: unknown): Promise<ToolCallResult> {
    return this.run(name, input, undefined, true);
  }

  private async run(name: string, input: unknown, box: string | undefined, fromHost: boolean): Promise<ToolCallResult> {
    if (!fromHost && this.isHostOnly(name)) throw new Error(`${name} is called by the harness, not by agents.`);
    const server = this.serverFor(name, box);
    if (server === undefined) throw new Error(`No MCP server offers ${name}.`);
    const bare = name.slice(name.indexOf(MCP_SEPARATOR) + MCP_SEPARATOR.length);
    const allowed = server.config.allowedTools;
    if (allowed !== undefined && !allowed.includes(bare)) throw new Error(`${name} is not one of the tools offered from ${server.config.name}.`);
    if (server.callDetailed !== undefined) return server.callDetailed(bare, input);
    return { text: await server.call(bare, input) };
  }

  stop(): void {
    for (const server of this.servers) server.stop();
  }
}

/** A server's tools, narrowed to the ones its connector offers when it names any. */
function offered(server: ToolServer): McpTool[] {
  const allowed = server.config.allowedTools;
  const tools = server.listTools();
  if (allowed === undefined) return tools;
  return tools.filter(tool => allowed.includes(tool.name.slice(tool.name.indexOf(MCP_SEPARATOR) + MCP_SEPARATOR.length)));
}
