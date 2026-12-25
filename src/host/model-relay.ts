/**
 * The model relay: a delegated engine's model traffic, through the host, on a per-job route.
 *
 * Claude Code, pi and opencode all speak to a model over HTTP with a credential in the
 * environment. The rule here is that no credential enters the box (docs/08 §7), and the
 * presets file said from docs/25 until this landed that the seam for that is a relay "nothing
 * in this repository provides yet". This provides it: a route minted per delegation, a bearer that
 * is only good for that route, a lease the engine keeps alive by using it, and one place
 * where the provider's real key is attached. The engine is told `ANTHROPIC_BASE_URL` (or
 * the OpenAI equivalent, or a models.json entry) pointing here, and it never learns more.
 *
 * Same address and lifetime rules as the MCP face (docs/33): reached at `faceBaseUrl`,
 * which an attached box cannot reach, so an attached box gets no relay and is told so.
 *
 * Bytes are forwarded, not rewritten — the wire is the provider's own, so a Claude Code
 * that expects Anthropic's Messages API gets exactly that, streaming included. The relay
 * reads the stream as it passes only to count tokens, which is how a delegated run becomes
 * a row in usage.jsonl with the agent, the work and the job on it (kind `delegate`).
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { agentSlot } from "../config-custom-models.ts";
import { anthropicBaseUrl } from "./anthropic-base-url.ts";
import type { ProviderProfile } from "./provider.ts";
import { countUsage, officialOpenAIAddress } from "./provider-usage.ts";
import { toolsAnswered, toolsAsked } from "./relay-tools.ts";
import { classifyFailure } from "./transient.ts";
import type { UsageLog } from "./usage.ts";
import type { UsageSource } from "./usage-source.ts";

export const RELAY_PATH = /^\/relay\/([0-9a-f]{32})(\/.*)?$/;
/** How long a route lives without traffic, and the absolute ceiling with it. */
export const RELAY_LEASE_MS = 30 * 60_000;
export const RELAY_CEILING_MS = 12 * 60 * 60_000;
const IN_FLIGHT_LIMIT = 8;
const BODY_LIMIT_BYTES = 32 * 1024 * 1024;
/**
 * Whether a request asks a model for work, and so is a model call to count. Reading the list of models or an answer already
 * given, counting a prompt and cancelling go the same way and use nothing. Any other POST counts, with no figure if none came.
 */
const asksModel = (method: string | undefined, suffix: string) =>
  method === "POST" && !/\/(models|count_tokens|input_tokens|cancel)(\/|$)/.test(suffix.split("?")[0]!);
/** What an engine may call. Anything else on the provider is not the engine's business. */
const ALLOWED_SUFFIX = /^\/(v1\/)?(messages|chat\/completions|responses|models)(\/.*)?$/;

export interface RelayRoute {
  key: string;
  token: string;
  agentId: string;
  agentName: string;
  conversation: string;
  workId?: string;
  jobId?: string;
  /** The turn and the tool step that asked for it, and the work that turn belongs to. */
  root?: string;
  turnId?: string;
  step?: string;
  preset: string;
  createdAt: number;
  leaseUntil: number;
  ceiling: number;
  inFlight: number;
  calls: number;
}

/** A delegated engine's calls belong to the work of the turn that started it, one level below it, as the job they came from. */
type Started = Pick<RelayRoute, "agentId" | "conversation" | "workId" | "jobId" | "turnId" | "step" | "root">;
function delegateSource(from: Started): UsageSource {
  return {
    role: "delegate", parent: { agentId: from.agentId, conversation: from.conversation },
    ...(from.root !== undefined ? { root: from.root } : {}), ...(from.jobId !== undefined ? { job: from.jobId } : {}),
    ...(from.turnId !== undefined ? { turn: from.turnId } : {}), ...(from.step !== undefined ? { step: from.step } : {}),
  };
}

export interface ModelRelayDeps {
  isCancelled?: (workId:string) => boolean;
  /** The provider a delegated engine's traffic goes to, and the key for it. */
  provider: () => ProviderProfile;
  key: (profile: ProviderProfile) => string | undefined;
  usage?: () => UsageLog | undefined;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
}

type ToolRow = Parameters<ReturnType<UsageLog["calls"]["start"]>["tool"]>[0];
interface Awaited { askedAt: number; settle: (tool: ToolRow) => void }
/** A tool whose result never comes back is forgotten once this many newer ones wait on a route. */
const AWAITED_LIMIT = 512;

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

// Keep credentials out of routes. A named slot can change behind the same key reference.
function revision(profile: ProviderProfile, key: string | undefined): string | undefined {
  if (!key) return;
  const slot = profile.customModelSlot ? agentSlot(profile.customModelSlot) : undefined;
  if (profile.customModelSlot && (!slot || slot.baseUrl !== profile.baseUrl ||
      (slot.wire ?? "anthropic") !== (profile.wire ?? "anthropic") || (slot.auth ?? "bearer") !== profile.auth)) return;
  return createHash("sha256").update(JSON.stringify([key, slot?.model])).digest("hex");
}

export class ModelRelay {
  managedConnection?: (agent: string, client: import("../box/client.ts").BoxClient) => boolean;
  /** Where the box reaches this host; set by the web server once it listens. */
  baseUrl: string | undefined;
  private readonly bindings = new WeakMap<RelayRoute, { profile: ProviderProfile; revision: string; model?: string; authorized?: () => boolean }>();
  private readonly routes = new Map<string, RelayRoute>();
  private readonly requests = new Map<string,Set<AbortController>>();
  /** The tools each route's model has asked for whose results have not come back yet, by the provider's id for the call. */
  private readonly awaited = new WeakMap<RelayRoute, Map<string, Awaited>>();
  private readonly now: () => number;

  constructor(private readonly deps: ModelRelayDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  defaultProfile(): ProviderProfile {
    return this.deps.provider();
  }

  endJob(jobId: string) {
    for (const route of this.routes.values()) if (route.jobId === jobId) this.revoke(route.key, "delegation ended");
  }

  mint(input: {
    authorized?: () => boolean;
    provider?: ProviderProfile;
    model?: string;
    agentId: string;
    agentName: string;
    conversation: string;
    workId?: string;
    jobId?: string;
    turnId?: string;
    step?: string;
    preset: string;
  }): { route: RelayRoute; url: string } | { error: string } {
    if(input.workId && this.deps.isCancelled?.(input.workId))return {error:"Work cancelled"};
    if (this.baseUrl === undefined) {
      return { error: "The model relay has no address yet (the web server has not said where the box can reach it)." };
    }
    const profile = { ...(input.provider ?? this.defaultProfile()) };
    const version = revision(profile, this.deps.key(profile));
    if (!version) {
      return { error: `The relay has no credential for ${profile.label}: set ${profile.keyEnv} on the host.` };
    }
    const now = this.now();
    const route: RelayRoute = {
      key: randomBytes(16).toString("hex"),
      token: randomBytes(32).toString("hex"),
      agentId: input.agentId,
      agentName: input.agentName,
      conversation: input.conversation,
      ...(input.workId !== undefined ? { workId: input.workId } : {}),
      ...(input.jobId !== undefined ? { jobId: input.jobId } : {}),
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}), ...(input.step !== undefined ? { step: input.step } : {}),
      ...this.rootOf(input),
      preset: input.preset,
      createdAt: now,
      leaseUntil: now + RELAY_LEASE_MS,
      ceiling: now + RELAY_CEILING_MS,
      inFlight: 0,
      calls: 0,
    };
    this.bindings.set(route, { profile, authorized: input.authorized, revision: version, ...(input.model ? { model: input.model } : {}) });
    this.routes.set(route.key, route);
    this.deps.log?.(`relay route ${route.key} minted for ${input.agentName} (${input.preset} → ${profile.label})`);
    return { route, url: `${this.baseUrl.replace(/\/$/, "")}/relay/${route.key}` };
  }

  /** The work the starting turn is on, as the turn's own rows have it; its work id when the turn is not known. */
  private rootOf(from: { turnId?: string; workId?: string }): { root?: string } {
    const root = this.deps.usage?.()?.sources?.of(from.turnId)?.root ?? from.workId;
    return root === undefined ? {} : { root };
  }

  /**
   * An engine was started whose model calls go somewhere else: a relay the operator configured, or the box's own credential.
   * They cannot be counted here. The start can, so a report says the figure is missing instead of showing nothing.
   */
  outside(from: Omit<Started, "root"> & { agentName: string; preset: string }): void {
    const { label, model } = this.defaultProfile();
    this.deps.usage?.()?.record({
      kind: "anomaly", anomaly: "unmetered_delegate", engine: from.preset, agentId: from.agentId, agentName: from.agentName, conversation: from.conversation,
      ...(from.workId !== undefined ? { workId: from.workId } : {}), source: delegateSource({ ...from, ...this.rootOf(from) }), provider: label, model, round: 0,
      metering: "missing", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    });
  }

  bindJob(key: string, jobId: string): void {
    const route = this.routes.get(key);
    if (route !== undefined) route.jobId = jobId;
  }

  revoke(key: string, why: string): void {
    for(const request of this.requests.get(key) ?? [])request.abort();this.requests.delete(key);
    if (this.routes.delete(key)) this.deps.log?.(`relay route ${key} revoked: ${why}`);
  }

  revokeAll(why: string): number {
    const count = this.routes.size;
    for (const key of [...this.routes.keys()]) this.revoke(key, why);
    return count;
  }

  /** The bearer, or the x-api-key an Anthropic-wire engine sends instead; one 401 for every way to be wrong. */
  authenticate(key: string, headers: IncomingMessage["headers"]): RelayRoute | undefined {
    const route = this.routes.get(key);
    if (route === undefined) return undefined;
    if(route.workId && this.deps.isCancelled?.(route.workId)){this.revoke(key,"work cancelled");return undefined;}
    const bearer = /^Bearer\s+(.+)$/i.exec(headers.authorization ?? "")?.[1]?.trim();
    const apiKey = typeof headers["x-api-key"] === "string" ? headers["x-api-key"].trim() : undefined;
    const presented = bearer ?? apiKey;
    if (presented === undefined || presented === "" || !sameSecret(route.token, presented)) return undefined;
    const now = this.now();
    if (now > route.leaseUntil || now > route.ceiling) {
      this.revoke(key, now > route.ceiling ? "ceiling reached" : "lease lapsed");
      return undefined;
    }
    // Using the route is what keeps it: an engine mid-task renews itself by talking.
    route.leaseUntil = Math.min(route.ceiling, now + RELAY_LEASE_MS);
    return route;
  }

  active(): readonly RelayRoute[] {
    return [...this.routes.values()];
  }

  /**
   * One of an engine's model calls, on the record of calls (INV-3590): when it began and how it ended, the tools its answer
   * asked for, and, from the request now arriving, how the tools asked for earlier went. A tool the engine ran is never timed
   * here, only bounded: it began no earlier than the answer that asked for it ended, and ended no later than its result arrived.
   * Only what passes is read; nothing forwarded is changed, and a record that cannot be kept changes nothing else.
   */
  private watch(route: RelayRoute, provider: string, model: string, sent: unknown) {
    const calls = this.deps.usage?.()?.calls;
    if (calls === undefined || route.turnId === undefined) return undefined;
    try {
      const arrived = Date.now(), awaited = this.awaited.get(route) ?? new Map<string, Awaited>();
      this.awaited.set(route, awaited);
      for (const { use, failed } of toolsAnswered(sent)) {
        const open = awaited.get(use);
        if (open === undefined) continue; // sent again with the history, or never asked for through here
        awaited.delete(use);
        open.settle({ use, status: failed === undefined ? "unknown" : failed ? "failed" : "ok", atMostMs: Math.max(0, arrived - open.askedAt) });
      }
      const call = calls.start({
        agentId: route.agentId, conversation: route.conversation, turnId: route.turnId, ...(route.workId !== undefined ? { workId: route.workId } : {}),
        engine: route.preset, ...(route.jobId !== undefined ? { job: route.jobId } : {}), round: route.calls, provider, model,
      });
      return { id: call.id, end: (result: Parameters<typeof call.end>[0], answer?: string) => {
        try {
          call.end(result);
          const askedAt = Date.now();
          for (const tool of answer === undefined ? [] : toolsAsked(answer)) {
            call.tool({ ...tool, at: askedAt });
            awaited.set(tool.use, { askedAt, settle: call.tool });
            if (awaited.size > AWAITED_LIMIT) awaited.delete(awaited.keys().next().value!);
          }
        } catch { /* the record is beside the traffic, never in its way */ }
      } };
    } catch { return undefined; }
  }

  /** Drops routes past their lease; called on a timer beside the face's renew. */
  sweep(): number {
    const now = this.now();
    let dropped = 0;
    for (const [key, route] of this.routes) {
      if (now > route.leaseUntil || now > route.ceiling) {
        this.revoke(key, now > route.ceiling ? "ceiling reached" : "lease lapsed");
        dropped += 1;
      }
    }
    return dropped;
  }

  /**
   * Forwards one request. The engine's own credential headers are dropped and the
   * provider's attached; everything else about the request rides as sent.
   */
  async proxy(req: IncomingMessage, res: ServerResponse, route: RelayRoute, suffix: string): Promise<void> {
    if (!ALLOWED_SUFFIX.test(suffix)) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `The relay does not forward ${suffix}.` } }));
      return;
    }
    if (route.inFlight >= IN_FLIGHT_LIMIT) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `${IN_FLIGHT_LIMIT} requests are already in flight on this route.` } }));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const buffer = chunk as Buffer;
      size += buffer.length;
      if (size > BODY_LIMIT_BYTES) {
        res.writeHead(413, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Request body too large for the relay." } }));
        return;
      }
      chunks.push(buffer);
    }
    const body = Buffer.concat(chunks);
    // Revalidate after reading the body. A global default change cannot redirect a live job.
    const binding = this.bindings.get(route);
    const key = binding && this.deps.key(binding.profile);
    if (!binding || !key || binding.authorized?.() === false || this.routes.get(route.key) !== route ||
        (route.workId && this.deps.isCancelled?.(route.workId)) ||
        revision(binding.profile, key) !== binding.revision) {
      this.revoke(route.key, "delegated configuration is no longer available");
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Delegated model access changed. Return to the requesting agent." } }));
      return;
    }
    const { profile } = binding;
    let model = binding.model ?? profile.model, sent: unknown;
    try {
      const parsed = JSON.parse(body.toString("utf8")) as { model?: unknown };
      sent = parsed;
      if (typeof parsed.model === "string" && parsed.model !== "") model = parsed.model;
    } catch {
      // Not JSON, or empty: a models listing.
    }

    if (binding.model && model !== binding.model) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "This model is outside the delegation." } }));
      return;
    }
    const origin = (profile.baseUrl ?? "https://api.anthropic.com").replace(/\/$/, "");
    // An engine's Anthropic call brings its own /v1: an address that ends in one would send it twice (INV-2967).
    const upstream = `${profile.wire !== "openai" && suffix.startsWith("/v1/") ? anthropicBaseUrl(origin) : origin}${suffix}`;
    const headers: Record<string, string> = {};
    for (const name of ["content-type", "accept", "anthropic-version", "anthropic-beta", "user-agent", "x-stainless-lang", "x-app"]) {
      const value = req.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    if (profile.auth === "bearer") headers.authorization = `Bearer ${key}`;
    else headers["x-api-key"] = key;

    if(!this.routes.has(route.key) || route.workId && this.deps.isCancelled?.(route.workId)){res.writeHead(401);res.end();return;}
    const controller=new AbortController(), requests=this.requests.get(route.key) ?? new Set<AbortController>();requests.add(controller);this.requests.set(route.key,requests);
    const forget=()=>{requests.delete(controller);if(!requests.size)this.requests.delete(route.key);};
    route.inFlight += 1;
    const asked = asksModel(req.method, suffix);
    if (asked) route.calls += 1;
    const watch = asked ? this.watch(route, profile.label, model, sent) : undefined;
    const doFetch = this.deps.fetch ?? fetch;
    let response: Response;
    try {
      response = await doFetch(upstream, {
        redirect: "error",
        method: req.method ?? "POST",
        headers,
        ...(req.method === "GET" || req.method === "HEAD" ? {} : { body }),
        signal: AbortSignal.any([controller.signal,AbortSignal.timeout(10 * 60_000)]),
      });
    } catch (error) {
      forget();route.inFlight -= 1;
      watch?.end(controller.signal.aborted ? { status: "cancelled" } : { status: "failed", failure: classifyFailure(error) });
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `The relay could not reach ${profile.label}: ${error instanceof Error ? error.message : String(error)}` } }));
      return;
    }

    const responseHeaders: Record<string, string> = {};
    for (const name of ["content-type", "cache-control", "anthropic-ratelimit-requests-remaining", "retry-after", "request-id"]) {
      const value = response.headers.get(name);
      if (value !== null) responseHeaders[name] = value;
    }
    res.writeHead(response.status, responseHeaders);
    // Counted as it passes: the whole body is kept only up to a cap, which is far more
    // than the usage events need, and a stream longer than that is still forwarded whole.
    const seen: string[] = [];
    let seenBytes = 0, cut = false;
    try {
      if (response.body === null) {
        res.end();
      } else {
        const reader = response.body.getReader();
        for (;;) {
          controller.signal.throwIfAborted();
          const { done, value } = await reader.read();
          if (done) break;
          if (value === undefined) continue;
          if (seenBytes < 4 * 1024 * 1024) {
            seen.push(Buffer.from(value).toString("utf8"));
            seenBytes += value.length;
          }
          if (!res.write(value)) await new Promise<void>(resolve => res.once("drain", resolve));
        }
        res.end();
      }
    } catch (error) {
      this.deps.log?.(`relay route ${route.key}: stream ended early (${error instanceof Error ? error.message : String(error)})`);
      cut = true;
      res.end();
    } finally {
      forget();route.inFlight -= 1;
      const answer = seen.join(""), counted = countUsage(answer, officialOpenAIAddress(profile.baseUrl));
      const usage = this.deps.usage?.();
      // A call that failed is on record with no tokens: nobody said what it used, and that is not zero.
      if (controller.signal.aborted) watch?.end({ status: "cancelled" });
      else if (cut || response.status >= 400) watch?.end({ status: "failed", failure: cut ? "transient" : classifyFailure({ status: response.status }) });
      else watch?.end({ status: "completed", ...(counted.metering === "missing" || counted.metering === "invalid" ? {}
        : { input: counted.inputTokens, output: counted.outputTokens, cacheRead: counted.cacheReadTokens, cacheWrite: counted.cacheWriteTokens }) }, answer);
      if (asked && usage !== undefined && response.status < 400) {
        usage.record({
          kind: "delegate", engine: route.preset,
          ...(binding.authorized ? { workerModel: profile.customModelSlot } : {}),
          agentId: route.agentId,
          agentName: route.agentName,
          ...(route.workId !== undefined ? { workId: route.workId } : {}),
          conversation: route.conversation, source: delegateSource(route),
          provider: profile.label,
          model,
          round: route.calls, ...(watch ? { call: watch.id } : {}),
          ...counted,
        });
      }
    }
  }
}
