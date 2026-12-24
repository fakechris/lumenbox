/**
 * The box's MCP face (docs/33): a delegated engine inside the box reaches the host's MCP tools
 * through a per-job route on the host, and never holds a credential.
 *
 * A route is minted when `Delegate` starts an engine with tools named: a key in the path, a
 * bearer token in the job's environment, the exact tool names it may call (expanded from the
 * request at mint, intersected with what the delegating turn itself may call), and a lease the
 * host renews from `box.jobs()` while the job is running. `tools/call` runs the policy gate
 * with `delegated` set (no approval reuse, no input in the log), the PreToolUse/PostToolUse
 * hooks, then `McpManager.call`; the result is clamped and a line goes to the audit ledger with
 * a digest of it. WorkBuddy's `LocalMcpHost` and QwenWork's "MCP Adaptor" are the shape
 * (research/2026-09-02-coordination-mcp-memory.md §二).
 */

import { engineToolNames } from "./engine-tools.ts";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentboxHome } from "../config.ts";
import type { HookRunner } from "./hooks.ts";
import type { ConversationEvent } from "./turn-events.ts";
import { appendLine } from "./jsonl.ts";
import { redactDeep } from "./secret-redaction.ts";
import { MCP_SEPARATOR, type McpTool } from "./mcp.ts";
import { awaitDelegatedConsent } from "./delegated-consent.ts";
import { type DelegateReport, validateDelegateReport } from "./delegate-report.ts";
import type { PolicyGate } from "./policy.ts";
import { askedInRoutine } from "./policy-describe.ts";
import type { McpServerTool } from "../web/mcp-server.ts";
import { isLoopbackHost } from "../egress/loopback.ts";

export const MCP_FACE_TOKEN_VARIABLE = "LUMENBOX_MCP_TOKEN";
export const ROUTE_PATH = /^\/mcp\/r\/([0-9a-f]{32})$/;

export const LEASE_MS = 30 * 60_000;
export const CEILING_MS = 12 * 60 * 60_000;
export const RENEW_EVERY_MS = 5 * 60_000;
/** Calls in flight per route before the next one is refused. */
export const IN_FLIGHT_LIMIT = 4;
/** A route's result is clamped here; a direct call's is clamped only on replay. */
export const RESULT_MAX_CHARS = 200_000;
/** How long an engine's permission prompt waits for a person, and how often it looks. */
export const PERMISSION_WAIT_MS = 10 * 60_000;
export const PERMISSION_POLL_MS = 1_000;

/** Claude Code's tool names onto the gate's, where the gate has rules for them. */
export function mapEngineTool(name: string, input: Record<string, unknown>): string {
  const lower = name.toLowerCase();
  // Only these are checked under our own names, so an operator's list or rule about `bash`
  // or `write_file` covers the engine's too. The names themselves come from the one table.
  if (!POLICY_MAPPED.has(lower) || (lower === "bash" && typeof input.command !== "string")) return `engine:${name}`;
  return engineToolNames(lower)?.[0] ?? `engine:${name}`;
}

/** The engine tools the policy gate sees under our names. */
const POLICY_MAPPED: ReadonlySet<string> = new Set(["bash", "write", "edit", "multiedit", "webfetch"]);

export function auditPath(): string {
  return process.env.AGENTBOX_DELEGATE_CALLS ?? join(agentboxHome(), "delegate-calls.jsonl");
}

export interface McpRoute {
  key: string;
  token: string;
  agentId: string;
  agentName: string;
  conversation: string;
  workId?: string;
  /** The delegation the turn that opened this route stood on, for a member. */
  delegation?: string;
  authorized?: (target?: string) => boolean;
  jobId?: string;
  /** Exact tool names, expanded at mint. */
  allowed: string[];
  /** The route also answers the engine's permission prompts through the policy gate. */
  permission?: true;
  /** The route also takes the engine's report through `delegate_submit` (INV-1261). */
  submit?: true;
  createdAt: number;
  leaseUntil: number;
  ceiling: number;
  inFlight: number;
}

/** What the face needs from the host, narrowed so it can be faked. */
export interface McpFaceDeps {
  isCancelled?: (workId:string) => boolean;
  returnFor?: (agentId:string,conversation:string,workId:string,delegation?:string) => import("../agents/work-attention.ts").WorkReturn | undefined;
  /** The servers the route's agent may reach: its box's view (INV-2806), never another box's connectors. */
  mcp: (agentId: string) => { tools(): McpTool[]; call(name: string, input: unknown): Promise<string> } | undefined;
  policy?: PolicyGate;
  hooks?: HookRunner;
  /** The box a job runs in, for the lease's liveness check. */
  jobsOf: (agentId: string) => Promise<{ job_id: string; running?: boolean; status?: string; exit_code?: number }[]> | undefined;
  /** Told when the lease renewal sees a route's job end, so the fork ledger can settle it. */
  onJobEnded?: (jobId: string, status: { exit_code?: number; running?: boolean } | undefined) => void;
  /** `null` keeps no audit file. */
  auditPath?: string | null;
  log?: (line: string) => void;
  now?: () => number;
  /** How often a waiting permission prompt looks for its answer; a test shortens it. */
  pollMs?: number;
  /** A delegate's call is told with the conversation it serves and no turn: the engine runs between turns too. */
  onEvent?: (event: Extract<ConversationEvent, { type: "delegate_call" }>) => void;
}

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Expands a request (`server__tool` or `server__*`) against the tools a turn may call.
 *
 * Exact names at mint, never a live wildcard: a server hot-swapped by `mcp reload` must not
 * hand a running engine tools nobody named. A wildcard that matches nothing is an error, so a
 * typo does not become a silent empty face.
 */
export function expandRequested(
  requested: readonly string[],
  allowedMcp: readonly string[]
): { allowed: string[] } | { error: string } {
  const allowed = new Set<string>();
  const known = new Set(allowedMcp);
  for (const raw of requested) {
    const name = raw.trim();
    if (name === "") continue;
    if (name.endsWith(`${MCP_SEPARATOR}*`)) {
      const prefix = name.slice(0, -1);
      const matches = allowedMcp.filter(tool => tool.startsWith(prefix));
      if (matches.length === 0) return { error: `${name} matches no MCP tool you may call.` };
      for (const match of matches) allowed.add(match);
      continue;
    }
    if (!known.has(name)) return { error: `${name} is not an MCP tool you may call, so you cannot lend it.` };
    allowed.add(name);
  }
  if (allowed.size === 0) return { error: "No MCP tools were named." };
  return { allowed: [...allowed].sort() };
}

/** How many closed routes are remembered for `closedSaid`; older ones are forgotten, and their engines get the stranger's answer. */
const CLOSED_KEPT = 500;
/** Each reason `revoke` is given by the places that close a route, as a sentence for the engine that held it. */
const CLOSED_SAID: Record<string, string> = {
  "work cancelled": "the work it served was cancelled",
  "member paused": "the agent that delegated was paused",
  "MCP servers reloaded": "a tool server this route named was stopped or replaced",
  "extensions reloaded": "the host's extensions were reloaded, which closes every route",
  "lease lapsed": "it was not renewed in time",
  "ceiling reached": "it reached the longest time a delegation's tool access lasts",
  "authorisation withdrawn": "the authorisation it ran under no longer holds",
  "job gone": "the sandbox no longer lists the delegated job",
  "job ended": "the delegated job ended",
  "job failed to start": "the delegated job failed to start",
  "config file could not be written": "the host could not write the engine's tool configuration, so the job was not started",
};
/** `job <status>`: the status the sandbox reported when the renewal saw the job had ended, said only when it is shaped like one. */
const jobEnded = (why: string) => (/^job [a-z][a-z_-]{0,31}$/.test(why) ? `the delegated job ended (the sandbox reports it as ${why.slice(4)})` : undefined);

export class McpFace {
  private readonly routes = new Map<string, McpRoute>();
  /** Routes that closed: a digest of the bearer (never the bearer) and the recorded reason. In memory only. */
  private readonly closed = new Map<string, { digest: Buffer; why: string; at: number }>();
  /** Where the box reaches this host: set once the web server knows its port and topology. */
  baseUrl: string | undefined;

  constructor(private readonly deps: McpFaceDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /**
   * Mints a route for a job about to start. `allowedMcp` is the delegating turn's own effective
   * MCP list — profile ∩ scope ∩ the chat's bound scope — computed by the turn, never here.
   */
  mint(input: {
    agentId: string;
    agentName: string;
    conversation: string;
    workId?: string;
    delegation?: string;
    authorized?: McpRoute["authorized"];
    requested: readonly string[];
    allowedMcp: readonly string[];
    /** Serve the engine's permission prompts too (Claude Code's `--permission-prompt-tool`). */
    permission?: boolean;
    /** Serve `delegate_submit`, the report's way in (INV-1261). */
    submit?: boolean;
  }): { route: McpRoute; url: string } | { error: string } {
    if (input.conversation.startsWith("fork/")) {
      return { error: "A fork cannot delegate with tools: a child never has more than its parent." };
    }
    if (this.baseUrl === undefined) {
      return { error: "The MCP face has no address yet (the web server has not said where the box can reach it)." };
    }
    const expanded =
      input.requested.length === 0 && (input.permission === true || input.submit === true)
        ? { allowed: [] as string[] }
        : expandRequested(input.requested, input.allowedMcp);
    if ("error" in expanded) return expanded;
    const now = this.now();
    const route: McpRoute = {
      key: randomBytes(16).toString("hex"),
      token: randomBytes(32).toString("hex"),
      agentId: input.agentId,
      agentName: input.agentName,
      conversation: input.conversation,
      ...(input.workId !== undefined ? { workId: input.workId } : {}), ...(input.delegation !== undefined ? { delegation: input.delegation } : {}),
      authorized: input.authorized,
      allowed: expanded.allowed,
      ...(input.permission === true ? { permission: true as const } : {}),
      ...(input.submit === true ? { submit: true as const } : {}),
      createdAt: now,
      leaseUntil: now + LEASE_MS,
      ceiling: now + CEILING_MS,
      inFlight: 0,
    };
    this.routes.set(route.key, route);
    this.deps.log?.(`route ${route.key} minted for ${input.agentName}: ${route.allowed.join(", ")}`);
    return { route, url: `${this.baseUrl.replace(/\/$/, "")}/mcp/r/${route.key}` };
  }

  /** The job the route serves, once the box has named it. */
  bindJob(key: string, jobId: string): void {
    const route = this.routes.get(key);
    if (route !== undefined) route.jobId = jobId;
  }

  revoke(key: string, why: string): void {
    const route = this.routes.get(key);
    if (route === undefined) return;
    this.routes.delete(key);
    const now = this.now();
    for (const [old, entry] of this.closed) if (now - entry.at > CEILING_MS || this.closed.size >= CLOSED_KEPT) this.closed.delete(old); else break;
    this.closed.set(key, { digest: createHash("sha256").update(route.token).digest(), why, at: now });
    this.deps.log?.(`route ${key} revoked: ${why}`);
  }

  /**
   * Why a route closed, for the engine that held it and nobody else (INV-3474): the reason `revoke` recorded, in a
   * sentence. An engine whose route closed under it used to get the stranger's 401 and could only guess, usually that
   * its whole task was unauthorised. Known by the bearer it presents, so a caller that never held the route learns
   * nothing, not even that there was one. It opens nothing: the route stays closed.
   */
  private closedSaid(key: string, presented: string | undefined): string | undefined {
    const entry = this.closed.get(key);
    if (entry === undefined || presented === undefined || presented === "") return undefined;
    if (!timingSafeEqual(entry.digest, createHash("sha256").update(presented).digest())) return undefined;
    const said = CLOSED_SAID[entry.why] ?? jobEnded(entry.why) ?? "the host recorded a reason that this answer has no words for";
    return `This delegation's access to the host's tools has ended: ${said}. The route is closed.`;
  }

  /** What a request on a route's path is served with: its tools and principal while it is open, or why it closed. */
  serving(key: string, presented: string | undefined): { serverName: string; tools: McpServerTool[]; principalFor: () => string | undefined; refusal?: string } {
    const route = this.authenticate(key, presented);
    const refusal = route === undefined ? this.closedSaid(key, presented) : undefined;
    return { serverName: "lumenbox-face", tools: route === undefined ? [] : this.toolsFor(route), principalFor: () => route?.agentId, ...(refusal !== undefined ? { refusal } : {}) };
  }

  /**
   * The routes that named a tool of a server that was stopped or replaced (INV-2806): a box's own
   * server only for routes of that box's agents. A save that changed nothing a route holds revokes nothing.
   */
  revokeServers(changed: readonly { name: string; box?: string }[], boxOf: (agentId: string) => string, why: string): number {
    let count = 0;
    for (const route of [...this.routes.values()]) {
      const touched = changed.some(server =>
        (server.box === undefined || server.box === boxOf(route.agentId)) && route.allowed.some(tool => tool.startsWith(`${server.name}${MCP_SEPARATOR}`)));
      if (!touched) continue;
      this.revoke(route.key, why);
      count++;
    }
    return count;
  }

  /** Every route, e.g. when the MCP server list changes underneath them (docs/33 §0a). */
  revokeAll(why: string): number {
    const count = this.routes.size;
    for (const key of [...this.routes.keys()]) this.revoke(key, why);
    return count;
  }

  private expired(route: McpRoute, target?: string) {
    return this.routes.get(route.key) !== route || this.now() > Math.min(route.leaseUntil, route.ceiling) ||
      (!!route.workId && !!this.deps.isCancelled?.(route.workId)) || route.authorized?.(target) === false;
  }

  /** Which of the conditions `expired` covers closed this route: said where it is known, so the record does not merge them. */
  private lapseOf(route: McpRoute): string {
    const now = this.now();
    if (now > route.ceiling) return "ceiling reached";
    if (now > route.leaseUntil) return "lease lapsed";
    return route.workId !== undefined && this.deps.isCancelled?.(route.workId) === true ? "work cancelled" : "authorisation withdrawn";
  }

  /** Path parsing, then the bearer, then the lease: one 401 for every way to be wrong. */
  authenticate(key: string, presented: string | undefined): McpRoute | undefined {
    const route = this.routes.get(key);
    if (route === undefined || presented === undefined || presented === "") return undefined;
    if (!sameSecret(route.token, presented)) return undefined;
    const now = this.now();
    if (now > route.leaseUntil || now > route.ceiling) {
      this.revoke(key, now > route.ceiling ? "ceiling reached" : "lease lapsed");
      return undefined;
    }
    if (this.expired(route)) { this.revoke(key, this.lapseOf(route)); return undefined; }
    return route;
  }

  /** For the web log and tests. */
  active(): readonly McpRoute[] {
    return [...this.routes.values()];
  }

  /**
   * Extends the lease of every route whose job the box still lists as running; ends the rest.
   * Called by the web server every `RENEW_EVERY_MS`. A route with no job yet (the start is in
   * flight) keeps its first lease untouched.
   */
  async renew(): Promise<void> {
    const now = this.now();
    for (const route of [...this.routes.values()]) {
      if (now > route.ceiling) {
        this.revoke(route.key, "ceiling reached");
        continue;
      }
      if (this.expired(route)) { this.revoke(route.key, this.lapseOf(route)); continue; }
      if (route.jobId === undefined) continue;
      let jobs: { job_id: string; running?: boolean; status?: string }[] | undefined;
      try {
        jobs = await this.deps.jobsOf(route.agentId);
      } catch {
        // The box did not answer: the lease is not renewed and lapses on its own if that lasts.
        continue;
      }
      if (jobs === undefined) continue;
      const mine = jobs.find(job => job.job_id === route.jobId);
      const running = mine !== undefined && (mine.running === true || mine.status === "running");
      if (running) route.leaseUntil = Math.min(now + LEASE_MS, route.ceiling);
      else {
        this.revoke(route.key, mine === undefined ? "job gone" : `job ${mine.status ?? "ended"}`);
        this.deps.onJobEnded?.(route.jobId, mine as { exit_code?: number; running?: boolean } | undefined);
      }
    }
  }

  /** The MCP tools a route serves, each running through the gate, the hooks and the ledger. */
  /** Reports accepted through `delegate_submit`, by job id, until settling takes them. */
  private readonly reports = new Map<string, DelegateReport>();

  /** The report the engine delivered for this job, once; absent when it delivered none. */
  takeReport(jobId: string): DelegateReport | undefined {
    const report = this.reports.get(jobId);
    this.reports.delete(jobId);
    return report;
  }

  toolsFor(route: McpRoute): McpServerTool[] {
    const manager = this.deps.mcp(route.agentId);
    const live = new Map((manager?.tools() ?? []).map(tool => [tool.name, tool]));
    const permission: McpServerTool[] =
      route.permission === true
        ? [
            {
              name: "permission",
              description:
                "Asks this host whether the engine may make a tool call. Answers allow or deny; " +
                "when a person's consent is needed it waits for them.",
              inputSchema: {
                type: "object",
                properties: {
                  tool_name: { type: "string" },
                  input: { type: "object" },
                  tool_use_id: { type: "string" },
                },
                required: ["tool_name", "input"],
              },
              readOnly: true,
              run: input => this.permit(route, String(input.tool_name ?? ""), (input.input ?? {}) as Record<string, unknown>),
            },
          ]
        : [];
    // The report's way in (INV-1261): checked here, while the run is on; a bad one is an error
    // the engine reads and corrects. An accepted one is kept by job id past the route's end,
    // because the route is revoked when the job ends and settling comes after.
    const submit: McpServerTool[] =
      route.submit === true
        ? [
            {
              name: "delegate_submit",
              description:
                "Deliver your report for this delegated run: what was done (each item with evidence that can be " +
                "looked at — a command and its output, a path, or a diff summary), what was not done, problems, " +
                "and a verdict of done, partial or failed. Answers accepted, or lists what to fix; call again until accepted.",
              inputSchema: {
                type: "object",
                properties: {
                  done: { type: "array", items: { type: "object", properties: { what: { type: "string" }, evidence: { type: "object" } }, required: ["what", "evidence"] } },
                  not_done: { type: "array", items: { type: "object", properties: { what: { type: "string" }, why: { type: "string" } }, required: ["what"] } },
                  problems: { type: "array", items: { type: "string" } },
                  verdict: { type: "string", enum: ["done", "partial", "failed"] },
                },
                required: ["done", "not_done", "problems", "verdict"],
              },
              readOnly: false,
              run: async input => {
                if (this.expired(route)) throw new Error("Delegation ended");
                const checked = validateDelegateReport(input);
                if ("errors" in checked) throw new Error(`Report not accepted:\n- ${checked.errors.join("\n- ")}\nFix these and call delegate_submit again.`);
                if (route.jobId !== undefined) this.reports.set(route.jobId, checked.report);
                this.deps.log?.(`route ${route.key}: report accepted (${checked.report.verdict}, ${checked.report.done.length} done, ${checked.report.not_done.length} not done)`);
                return "Report accepted. The run can end now.";
              },
            },
          ]
        : [];
    return [...permission, ...submit, ...route.allowed.map(name => {
      const tool = live.get(name);
      return {
        name,
        description: tool?.description ?? `${name} (its server is not up right now)`,
        inputSchema: tool?.inputSchema ?? { type: "object", properties: {} },
        // Unknown external tools are not read-only by assumption.
        readOnly: false,
        run: (input: Record<string, unknown>) => this.call(route, name, input),
      };
    })];
  }

  /**
   * The engine's permission prompt, answered by the policy gate.
   *
   * The engine's tool names are mapped onto ours where the gate has rules for them (its
   * Bash is our bash, with the command in the same place), so an operator's approval list
   * applies to a delegated run as it does to the agent's own. A needed consent is asked
   * of the person as "[delegated engine job-…] bash rm -rf …" and waited for here, up to
   * the limit; no answer is a deny, and so is the person's refusal. The answer is the
   * shape Claude Code reads: `{"behavior":"allow","updatedInput":…}` or
   * `{"behavior":"deny","message":…}`.
   */
  private async permit(route: McpRoute, engineTool: string, input: Record<string, unknown>): Promise<string> {
    // An engine identifier can require additional scope, never grant it.
    const targets = engineToolNames(engineTool) ?? [`engine:${engineTool}`];
    const cancelled = () => targets.some(target => this.expired(route, target));
    const allow = JSON.stringify({ behavior: "allow", updatedInput: input });
    const deny = (message: string) => JSON.stringify({ behavior: "deny", message });
    if (cancelled()) return deny("Delegation ended or operation outside its scope");
    // The waiting is shared with the ACP session's permission question (delegated-consent.ts).
    const consent = await awaitDelegatedConsent(
      this.deps.policy,
      { agentId: route.agentId, agentName: route.agentName, ...(route.jobId !== undefined ? { jobId: route.jobId } : {}), engineTool, input,
        ...askedInRoutine(route.conversation), ...(route.workId ? {returnTo:this.deps.returnFor?.(route.agentId,route.conversation,route.workId,route.delegation)} : {}) },
      { cancelled, now: () => this.now(), pollMs: this.deps.pollMs, log: line => this.deps.log?.(`route ${route.key}: ${line}`), by: "mcp-face" }
    );
    return consent.allow ? (cancelled() ? deny("Work cancelled") : allow) : deny(consent.reason);
  }

  private async call(route: McpRoute, name: string, input: Record<string, unknown>): Promise<string> {
    if (this.expired(route, name)) throw new Error("Delegation ended");
    if (route.inFlight >= IN_FLIGHT_LIMIT) {
      throw new Error(`${IN_FLIGHT_LIMIT} calls are already in flight on this route; wait for one to finish.`);
    }
    route.inFlight += 1;
    const started = this.now();
    let ok = false;
    let text = "";
    try {
      const decision = this.deps.policy?.check({
        kind: "tool", ...askedInRoutine(route.conversation), ...(route.workId ? {returnTo:this.deps.returnFor?.(route.agentId,route.conversation,route.workId,route.delegation)} : {}),
        agentId: route.agentId,
        agentName: route.agentName,
        tool: name,
        input,
        delegated: { ...(route.jobId !== undefined ? { jobId: route.jobId } : {}) },
      });
      if (decision !== undefined && !decision.allow) throw new Error(decision.reason);
      if (this.deps.hooks?.has("PreToolUse", name)) {
        const hook = await this.deps.hooks.run("PreToolUse", {
          session_id: route.jobId ?? route.key,
          agent_name: route.agentName,
          tool_name: name,
          tool_input: input,
          delegated: true,
        });
        if (hook.blocked) throw new Error(`Blocked by a PreToolUse hook: ${hook.reason ?? "no reason given"}`);
      }
      const manager = this.deps.mcp(route.agentId);
      if (manager === undefined) throw new Error("No MCP servers are connected on the host.");
      if (this.expired(route, name)) throw new Error("Work cancelled");
      text = await manager.call(name, input);
      if (this.expired(route, name)) throw new Error("Delegation ended during the call");
      if (text.length > RESULT_MAX_CHARS) text = `${text.slice(0, RESULT_MAX_CHARS)}\n[clamped to ${RESULT_MAX_CHARS} characters]`;
      if (this.deps.hooks?.has("PostToolUse", name)) {
        const hook = await this.deps.hooks.run("PostToolUse", {
          session_id: route.jobId ?? route.key,
          agent_name: route.agentName,
          tool_name: name,
          tool_input: input,
          tool_response: text.slice(0, 20_000),
          is_error: false,
          delegated: true,
        });
        if (this.expired(route, name)) throw new Error("Delegation ended after the call");
        if (hook.blocked && hook.reason) text = `${text}\n\n[PostToolUse hook] ${hook.reason}`;
      }
      ok = true;
      return text;
    } finally {
      route.inFlight -= 1;
      const ms = this.now() - started;
      this.audit({
        at: new Date(this.now()).toISOString(),
        routeKey: route.key,
        agentId: route.agentId,
        ...(route.workId !== undefined ? { workId: route.workId } : {}),
        ...(route.jobId !== undefined ? { jobId: route.jobId } : {}),
        tool: name,
        inputBytes: Buffer.byteLength(JSON.stringify(input)),
        resultBytes: Buffer.byteLength(text),
        resultSha256: createHash("sha256").update(text).digest("hex"),
        ok,
        ms,
      });
      this.deps.log?.(`${route.agentName} job ${route.jobId ?? route.key}: ${name} ${ok ? "ok" : "refused/failed"} (${ms} ms)`);
      this.deps.onEvent?.({
        type: "delegate_call",
        agentId: route.agentId,
        agentName: route.agentName,
        conversation: route.conversation,
        scope: "conversation",
        tool: name,
        ok,
        ms,
      });
    }
  }

  private audit(record: Record<string, unknown>): void {
    const path = this.deps.auditPath === undefined ? auditPath() : this.deps.auditPath;
    if (path === null) return;
    try {
      mkdirSync(dirname(path), { recursive: true });
      appendLine(path, JSON.stringify(redactDeep(record)));
    } catch (error) {
      this.deps.log?.(`cannot write ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/**
 * Where a job in this box reaches the web server (docs/33 §1). Self-contained boxes run the
 * orchestrator inside the container, so loopback; otherwise the operator's `AGENTBOX_MCP_FACE_URL`
 * or Docker Desktop's name for the host's loopback — a Linux engine needs the web server bound
 * to the bridge address and the variable set (docs/06).
 */
export function faceBaseUrl(port: number, env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.AGENTBOX_MCP_FACE_URL;
  if (configured !== undefined && configured !== "") return configured;
  const boxd = env.AGENTBOX_BOXD_URL ?? "";
  const selfContained = /^https?:\/\//.test(boxd) && URL.canParse(boxd) && isLoopbackHost(new URL(boxd).hostname);
  return selfContained ? `http://127.0.0.1:${port}` : `http://host.docker.internal:${port}`;
}
