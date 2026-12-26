import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentboxHome } from "../config.ts";


export const SPOOL_MAX_FILES = 256;
export const SPOOL_MAX_BYTES = 16 * 1024 * 1024;
const SPOOL_SUFFIX = ".otlp.json";

interface SpoolEntry {
  name: string;
  bytes: number;
}

/**
 * A bounded, disk-backed queue of OTLP request bodies the collector did not accept (INV-3584).
 * Oldest batches are dropped first when a bound is reached, and every drop is counted.
 * Each file is an envelope `{ target, body }`: `target` is a SHA-256 digest of the collector
 * endpoint and the auth identity the batch was meant for. Neither the URL (which may embed
 * credentials) nor the credentials themselves are written. A batch whose digest is not the
 * current destination's, or that is not in this format, is dropped rather than sent.
 * The directory is 0700 and each file 0600, because span events may carry conversation text
 * (gen_ai.content).
 */

/** Why a spooled batch was dropped. Counted separately so one reason is never reported as another. */
export interface SpoolDrops {
  /** The queue exceeded its file or byte bound; the oldest batches went first. */
  capacity: number;
  /** The collector rejected the batch permanently (a 4xx other than 408 and 429). */
  rejected: number;
  /** The batch was stored for another collector URL or auth identity, or is not in the current format. */
  mismatch: number;
}

class TraceSpool {
  readonly drops: SpoolDrops = { capacity: 0, rejected: 0, mismatch: 0 };

  get dropped(): number {
    return this.drops.capacity + this.drops.rejected + this.drops.mismatch;
  }
  private seq = 0;
  constructor(
    readonly dir: string,
    private readonly maxFiles: number,
    private readonly maxBytes: number
  ) {}

  private async entries(): Promise<SpoolEntry[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const out: SpoolEntry[] = [];
    for (const name of names.filter(n => n.endsWith(SPOOL_SUFFIX)).sort()) {
      try {
        out.push({ name, bytes: (await stat(join(this.dir, name))).size });
      } catch {
        // Removed concurrently.
      }
    }
    return out;
  }

  /** Stores one request body; false when it could not be stored (it is then dropped). */
  async put(body: string): Promise<boolean> {
    const bytes = Buffer.byteLength(body);
    if (bytes > this.maxBytes) {
      this.drops.capacity += 1;
      return false;
    }
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await chmod(this.dir, 0o700).catch(() => undefined);
      const name = `${String(Date.now()).padStart(15, "0")}-${String(this.seq++).padStart(8, "0")}-${randomBytes(3).toString("hex")}${SPOOL_SUFFIX}`;
      const tmp = join(this.dir, `${name}.tmp`);
      await writeFile(tmp, body, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, join(this.dir, name));
    } catch {
      return false;
    }
    await this.enforce();
    return true;
  }

  private async enforce(): Promise<void> {
    const entries = await this.entries();
    let total = entries.reduce((sum, e) => sum + e.bytes, 0);
    let count = entries.length;
    for (const entry of entries) {
      if (count <= this.maxFiles && total <= this.maxBytes) break;
      try {
        await unlink(join(this.dir, entry.name));
      } catch {
        // Already gone.
      }
      count -= 1;
      total -= entry.bytes;
      this.drops.capacity += 1;
    }
  }

  /**
   * Stored batches, oldest first. A batch stored for another destination, or not in the current
   * format, is removed and counted as a mismatch.
   */
  async list(target: string): Promise<{ name: string; body: string }[]> {
    const out: { name: string; body: string }[] = [];
    for (const entry of await this.entries()) {
      let text: string;
      try {
        text = await readFile(join(this.dir, entry.name), "utf8");
      } catch {
        continue; // Removed concurrently.
      }
      let parsed: { target?: unknown; body?: unknown } | undefined;
      try {
        parsed = JSON.parse(text) as { target?: unknown; body?: unknown };
      } catch {
        parsed = undefined;
      }
      if (parsed !== undefined && typeof parsed.target === "string" && typeof parsed.body === "string" && parsed.target === target) {
        out.push({ name: entry.name, body: parsed.body });
        continue;
      }
      await this.remove(entry.name);
      this.drops.mismatch += 1;
    }
    return out;
  }

  async pending(): Promise<boolean> {
    return (await this.entries()).length > 0;
  }

  async remove(name: string): Promise<void> {
    await unlink(join(this.dir, name)).catch(() => undefined);
  }

  async size(): Promise<{ files: number; bytes: number }> {
    const entries = await this.entries();
    return { files: entries.length, bytes: entries.reduce((sum, e) => sum + e.bytes, 0) };
  }
}

/**
 * Where LLM-call spans go: an OTLP/HTTP endpoint (an opik collector, a Jaeger
 * OTLP receiver, anything that speaks the protocol). Off unless configured —
 * the default box has no tracer at all, and this file is the only place that
 * knows the wire format.
 *
 * Zero-dependency by design (the repo rule): OTLP/HTTP JSON is one POST, and
 * delivery is fire-and-forget in the webhookDelivery sense — a dead collector
 * must never slow, fail, or even be visible to the turn being traced.
 */

export type SpanAttributeValue = string | number | boolean;

/**
 * The OpenTelemetry semantic conventions these spans follow (INV-815), pinned.
 *
 * `gen_ai.system` was renamed `gen_ai.provider.name` in semconv 1.37.0 and a backend that
 * aggregates by the new name files the old one under "unknown provider". The GenAI
 * conventions have no release of their own yet (docs/71 §5: every page is Development, the
 * schema URL is TODO), so the pin is the core semconv release that carries the rename, and
 * the schema URL on every export says which vocabulary the attribute names belong to.
 */
export const GENAI_SEMCONV = {
  version: "1.37.0",
  schemaUrl: "https://opentelemetry.io/schemas/1.37.0",
  attributes: {
    providerName: "gen_ai.provider.name",
    requestModel: "gen_ai.request.model",
    responseModel: "gen_ai.response.model",
    usageInputTokens: "gen_ai.usage.input_tokens",
    usageOutputTokens: "gen_ai.usage.output_tokens",
    /** Deprecated in 1.37.0; still written beside providerName until 0.5.0 so dashboards keyed on it keep working. */
    legacySystem: "gen_ai.system",
  },
} as const;

/**
 * The well-known `gen_ai.provider.name` value for a provider label, per semconv 1.37.0's
 * enumeration (`anthropic`, `openai`, `deepseek`, …); a label outside it becomes a lowercase
 * token so the attribute is still one word a backend can group by.
 */
export function genAiProviderName(label: string): string {
  const bare = label.replace(/\(.*?\)/g, "").trim().toLowerCase();
  const known: Record<string, string> = {
    anthropic: "anthropic",
    openai: "openai",
    deepseek: "deepseek",
    "x.ai": "x_ai",
    xai: "x_ai",
    groq: "groq",
    mistral: "mistral_ai",
    "mistral ai": "mistral_ai",
    perplexity: "perplexity",
    cohere: "cohere",
    "aws bedrock": "aws.bedrock",
    "azure openai": "azure.ai.openai",
    gemini: "gcp.gemini",
    "vertex ai": "gcp.vertex_ai",
  };
  return known[bare] ?? bare.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

/**
 * Feature flags controlling what enrichment the tracer sends beyond the base LLM span.
 * Every flag defaults off: a plain `AGENTBOX_TRACE_URL` gets exactly what shipped before,
 * and each layer is opted into by an env var so the operator controls payload size and
 * privacy exposure.
 *
 * ```
 * AGENTBOX_TRACE_TOOLS=1       # child spans per tool call  → Tools page
 * AGENTBOX_TRACE_MESSAGES=1    # user/assistant text events  → Evaluations page
 * AGENTBOX_TRACE_VERSION=1.0   # gen_ai.agent.version        → Experiments page
 * ```
 */
export interface TraceFeatures {
  /** Emit a child span for each tool execution (gen_ai.operation.name = execute_tool). */
  tools: boolean;
  /** Attach user/assistant message content as span events (gen_ai.user.message, gen_ai.assistant.message). */
  messages: boolean;
  /** Written as `gen_ai.agent.version` on every span; enables version comparison. */
  agentVersion?: string;
}

export const DEFAULT_TRACE_FEATURES: TraceFeatures = { tools: false, messages: false };

export interface SpanHandle {
  /** The 16-hex-character span ID, for creating child spans in the same trace. */
  readonly spanId: string;
  /**
   * Records a timestamped event on this span. GenAI semconv defines
   * `gen_ai.user.message`, `gen_ai.assistant.message`, `gen_ai.system.message`
   * with a `gen_ai.content` attribute carrying the text.
   */
  addEvent(name: string, attributes?: Record<string, SpanAttributeValue>): void;
  /**
   * Closes the span and queues it for delivery. `error` marks it failed and
   * records the message; the span is still sent — a failed call is exactly
   * the one a trace backend is for.
   */
  end(attributes?: Record<string, SpanAttributeValue>, error?: unknown): void;
}

export interface Tracer {
  /**
   * Opens a span. `traceId` groups spans across calls: pass a uuid and its
   * dashes are stripped to the 32 hex characters OTLP wants, so every round
   * of one turn lands in one trace. `parentSpanId` makes this a child span.
   */
  start(
    name: string,
    attributes?: Record<string, SpanAttributeValue>,
    opts?: { traceId?: string; parentSpanId?: string; expiresAt?: number; link?: { traceId: string; spanId: string } }
  ): SpanHandle;
  /** Sends whatever is queued now. Exists for tests and clean shutdowns. */
  flush(): Promise<void>;
  /** What enrichment beyond the base LLM span is active. */
  readonly features: TraceFeatures;
}

export interface OtlpTracerOptions {
  /** Injectable for tests, the repo's standing convention. */
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  /** Extra resource attributes, beyond service.name. */
  resource?: Record<string, SpanAttributeValue>;
  /**
   * Authorization header value for the OTLP endpoint. Grafana Cloud wants
   * `Basic base64(instanceId:token)`; other collectors may want `Bearer …`.
   * Absent means no auth header, which is correct for a local Jaeger or Opik.
   */
  auth?: string;
  /** Flush cadence and batch size; tests shrink them. */
  flushIntervalMs?: number;
  flushAt?: number;
  /** Feature flags; absent or partial fields default off. */
  features?: Partial<TraceFeatures>;
  /**
   * Directory of the bounded disk queue for batches the collector did not accept (INV-3584).
   * Absent means no disk queue: a failed batch is dropped, as before.
   */
  spoolDir?: string;
  /** Disk queue bounds; defaults 256 batches and 16 MiB. */
  spoolMaxFiles?: number;
  spoolMaxBytes?: number;
  /** First retry delay after a failure; doubles up to 60 s. */
  retryBaseMs?: number;
}

type OtlpValue =
  | { stringValue: string }
  | { intValue: string }
  | { doubleValue: number }
  | { boolValue: boolean };

function otlpValue(value: SpanAttributeValue): OtlpValue {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  // int64 is a string in OTLP JSON: a 2^53-safe integer survives, a double would not.
  if (Number.isInteger(value)) return { intValue: String(value) };
  return { doubleValue: value };
}

function otlpAttributes(attributes: Record<string, SpanAttributeValue>) {
  return Object.entries(attributes).map(([key, value]) => ({ key, value: otlpValue(value) }));
}

/** A uuid without its dashes is already a valid OTLP trace id; anything else gets a fresh one. */
function traceIdOf(hint: string | undefined): string {
  const stripped = hint?.replace(/-/g, "") ?? "";
  return /^[0-9a-f]{32}$/i.test(stripped) ? stripped.toLowerCase() : randomBytes(16).toString("hex");
}

interface OtlpEvent {
  timeUnixNano: string;
  name: string;
  attributes: ReturnType<typeof otlpAttributes>;
}

interface FinishedSpan {
  links?: { traceId: string; spanId: string }[];
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: ReturnType<typeof otlpAttributes>;
  events?: OtlpEvent[];
  status: { code: number; message?: string };
}

/**
 * The collector address, configured as the *base* (opik: `http://host:8080/api/v1/private/otel`)
 * with `/v1/traces` appended here — one thing to document, and a URL pasted with the path
 * already on it is not double-suffixed.
 */
export function tracesEndpoint(base: string): string {
  const trimmed = base.replace(/\/+$/, "");
  return trimmed.endsWith("/v1/traces") ? trimmed : `${trimmed}/v1/traces`;
}

/** Truncate to a byte-safe length so a single message event does not blow up the OTLP payload. */
const MESSAGE_CONTENT_LIMIT = 32_768;

/**
 * Irreversible identity of where batches go: the collector endpoint (including any userinfo or
 * query it carries) and the Authorization value. Only this digest is written to the spool.
 */
export function traceDestinationDigest(endpoint: string, auth: string | undefined): string {
  let canonical = endpoint;
  try {
    canonical = new URL(endpoint).href;
  } catch {
    // Not a URL: hash it as given.
  }
  return createHash("sha256").update(JSON.stringify([canonical, auth ?? ""])).digest("hex");
}

/**
 * A bounded description of an export failure for the log. Never the error's own message: fetch,
 * URL and Headers errors can quote a URL with embedded credentials or an Authorization value.
 */
function exportFailureCategory(error: unknown): string {
  if (error instanceof ExportError && error.status !== undefined) return `collector returned ${error.status}`;
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError" || name === "AbortError") return "timeout or aborted";
  const message = error instanceof Error ? error.message : "";
  if (/credentials|invalid header|ByteString|parse URL|Invalid URL/i.test(message)) return "invalid header or request";
  if (message === "fetch failed") return "network error";
  return "export error";
}

class ExportError extends Error {
  constructor(message: string, readonly permanent: boolean, readonly status?: number) {
    super(message);
  }
}

/**
 * A minimal OTLP/HTTP tracer. Spans are buffered and posted in batches; every
 * failure is logged (throttled, so a dead endpoint does not spam one line per
 * round) and dropped, never thrown into the caller.
 */
export function otlpTracer(baseUrl: string, options?: OtlpTracerOptions): Tracer {
  const endpoint = tracesEndpoint(baseUrl);
  const destination = traceDestinationDigest(endpoint, options?.auth);
  const fetchImpl = options?.fetchImpl ?? fetch;
  const log = options?.log ?? (() => {});
  const flushAt = options?.flushAt ?? 32;
  const auth = options?.auth;
  const features: TraceFeatures = {
    tools: options?.features?.tools ?? false,
    messages: options?.features?.messages ?? false,
    agentVersion: options?.features?.agentVersion,
  };
  const resource = otlpAttributes({
    "service.name": "agentbox-host",
    // Grafana Agent Observability: opt this service's spans into conversation ingest.
    // A span-level `agento11y.record=false` can still exclude individual calls.
    "agento11y.record": true,
    ...(options?.resource ?? {}),
  });
  const queue: FinishedSpan[] = [];
  const expiry = new WeakMap<FinishedSpan, number>();
  let lastFailureLog = 0;
  const spool = options?.spoolDir !== undefined
    ? new TraceSpool(options.spoolDir, options.spoolMaxFiles ?? SPOOL_MAX_FILES, options.spoolMaxBytes ?? SPOOL_MAX_BYTES)
    : undefined;
  const retryBaseMs = options?.retryBaseMs ?? 1_000;
  let retryDelayMs = retryBaseMs;
  let nextRetryAt = 0;
  const reportedDrops: SpoolDrops = { capacity: 0, rejected: 0, mismatch: 0 };

  const timer = setInterval(() => {
    if (queue.length > 0) {
      void flush();
      return;
    }
    // Idle: still resend batches left on disk after a recovery or a restart, once backoff allows.
    if (spool !== undefined && Date.now() >= nextRetryAt) {
      void spool.pending().then(pending => { if (pending) void flush(); }).catch(() => undefined);
    }
  }, options?.flushIntervalMs ?? 5_000);
  timer.unref?.();

  const bodyOf = (batch: FinishedSpan[]): string =>
    JSON.stringify({
      resourceSpans: [
        {
          resource: { attributes: resource },
          schemaUrl: GENAI_SEMCONV.schemaUrl,
          scopeSpans: [{ scope: { name: "agentbox-host" }, spans: batch, schemaUrl: GENAI_SEMCONV.schemaUrl }],
        },
      ],
    });

  /** Posts one OTLP body; throws on any failure. A 4xx other than 408 and 429 is permanent. */
  async function post(body: string): Promise<void> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (auth) headers["authorization"] = auth;
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      const status = response.status;
      const permanent = status >= 400 && status < 500 && status !== 408 && status !== 429;
      throw new ExportError(`collector returned ${status}`, permanent, status);
    }
  }

  function isPermanent(error: unknown): boolean {
    return error instanceof ExportError && error.permanent;
  }

  function noteFailure(count: number, error: unknown, stored: boolean): void {
    const now = Date.now();
    if (now - lastFailureLog <= 60_000) return;
    lastFailureLog = now;
    const drops = spool !== undefined ? dropSummary() : "";
    log(
      `${stored ? "queued on disk" : "dropped"} ${count} span(s): ${exportFailureCategory(error)}${drops}`
    );
  }

  /** Drop counts by reason since the last failure log, or "" when nothing new was dropped. */
  function dropSummary(): string {
    if (spool === undefined) return "";
    const parts: string[] = [];
    const reasons: [keyof SpoolDrops, string][] = [
      ["capacity", "dropped by the disk queue bound"],
      ["rejected", "rejected permanently by the collector"],
      ["mismatch", "stored for another collector or auth identity, or in an older format"],
    ];
    for (const [reason, text] of reasons) {
      const delta = spool.drops[reason] - reportedDrops[reason];
      if (delta > 0) parts.push(`${delta} queued batch(es) ${text}`);
      reportedDrops[reason] = spool.drops[reason];
    }
    return parts.length > 0 ? `; ${parts.join("; ")}` : "";
  }

  function backoff(): void {
    nextRetryAt = Date.now() + retryDelayMs;
    retryDelayMs = Math.min(retryDelayMs * 2, 60_000);
  }

  /** Sends stored batches oldest first, while the collector accepts them and the backoff allows. */
  async function drainSpool(force: boolean): Promise<void> {
    if (spool === undefined) return;
    const mismatchedBefore = spool.drops.mismatch;
    const entries = await spool.list(destination);
    if (spool.drops.mismatch > mismatchedBefore) {
      log(`dropped ${spool.drops.mismatch - mismatchedBefore} stored trace batch(es): stored for another collector or auth identity, or in an older format`);
    }
    for (const entry of entries) {
      if (!(force || Date.now() >= nextRetryAt)) return;
      try {
        await post(entry.body);
      } catch (error) {
        if (isPermanent(error)) {
          await spool.remove(entry.name);
          spool.drops.rejected += 1;
          log(`dropped 1 stored trace batch, rejected permanently: ${exportFailureCategory(error)}`);
          continue;
        }
        backoff();
        return;
      }
      await spool.remove(entry.name);
      retryDelayMs = retryBaseMs;
      nextRetryAt = 0;
      force = true;
    }
  }

  let inFlight: Promise<void> | undefined;

  /** Flushes after any flush already running, so a caller that awaits flush() sees its own batch handled. */
  function flush(): Promise<void> {
    const previous = inFlight;
    const run = (previous ?? Promise.resolve()).then(() => flushOnce(), () => flushOnce());
    inFlight = run;
    void run.finally(() => { if (inFlight === run) inFlight = undefined; });
    return run;
  }

  async function flushOnce(): Promise<void> {
    if (queue.length === 0 && spool === undefined) return;
    try {
      if (queue.length > 0) {
        const batch = queue.splice(0, queue.length).filter(span => (expiry.get(span) ?? Infinity) > Date.now());
        if (!batch.length) return;
        const body = bodyOf(batch);
        try {
          await post(body);
          retryDelayMs = retryBaseMs;
          nextRetryAt = 0; // the collector answered: replay stored batches now
        } catch (error) {
          // With a disk queue the batch is kept, bounded, and retried with backoff (INV-3584);
          // without one it is dropped, so a dead collector never piles spans up without bound.
          let stored = false;
          if (spool !== undefined && isPermanent(error)) {
            spool.drops.rejected += 1;
          } else if (spool !== undefined) {
            // Never persist short-lived send IDs or sacrifice normal model spans in a mixed batch.
            const durable = batch.filter(span => !expiry.has(span));
            if (durable.length) stored = await spool.put(JSON.stringify({ target: destination, body: bodyOf(durable) }));
            backoff();
          }
          noteFailure(batch.length, error, stored);
          return;
        }
      }
      await drainSpool(false);
    } catch {
      // Exporting never throws into the caller.
    }
  }

  // After a restart, resend what the previous process left on disk even if no new span arrives.
  if (spool !== undefined) void flush();

  return {
    start(name, attributes, opts) {
      const spanId = randomBytes(8).toString("hex");
      const traceId = traceIdOf(opts?.traceId);
      const parentSpanId = opts?.parentSpanId;
      const startNanos = String(Date.now() * 1_000_000);
      const events: OtlpEvent[] = [];
      return {
        spanId,
        addEvent(eventName, eventAttrs) {
          events.push({
            timeUnixNano: String(Date.now() * 1_000_000),
            name: eventName,
            attributes: otlpAttributes(eventAttrs ?? {}),
          });
        },
        end(extra, error) {
          // Only a numeric provider status may accompany the bounded error category.
          const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
          const merged = { ...(attributes ?? {}), ...(extra ?? {}),
            ...(typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
              ? { "http.response.status_code": status } : {}) };
          const finished: FinishedSpan = {
            traceId,
            ...(opts?.link ? { links: [opts.link] } : {}),
            spanId,
            ...(parentSpanId ? { parentSpanId } : {}),
            name,
            kind: opts?.expiresAt ? 1 : 3, // INTERNAL send milestone or CLIENT model call
            startTimeUnixNano: startNanos,
            endTimeUnixNano: String(Date.now() * 1_000_000),
            attributes: otlpAttributes(merged),
            ...(events.length > 0 ? { events } : {}),
            status:
              error === undefined
                ? { code: 1 }
                : {
                    code: 2,
                    // A provider error can echo the full input, including secrets.
                    message: "Operation failed",
                  },
          };
          if (opts?.expiresAt !== undefined) expiry.set(finished, opts.expiresAt);
          queue.push(finished);
          if (queue.length >= flushAt) void flush();
        },
      };
    },
    flush,
    features,
  };
}

/** Truncate text for a message event, respecting the payload budget. */
export function truncateForEvent(text: string): string {
  return text.length <= MESSAGE_CONTENT_LIMIT ? text : text.slice(0, MESSAGE_CONTENT_LIMIT) + "…[truncated]";
}

/**
 * The tracer the environment asks for, or none. `AGENTBOX_TRACE_URL` unset or
 * blank means no tracer exists at all — the turn engine's `deps.tracer?.` then
 * costs one property lookup per round, and the system behaves exactly as before.
 *
 * `AGENTBOX_TRACE_AUTH` carries the Authorization header value for the collector.
 * Grafana Cloud OTLP: `Basic base64(instanceId:glc_token)`.
 * Local Jaeger/Phoenix/Opik: leave unset.
 *
 * Feature flags (all default off):
 * - `AGENTBOX_TRACE_TOOLS=1`     — emit a child span per tool execution
 * - `AGENTBOX_TRACE_MESSAGES=1`  — attach user/assistant text as span events
 * - `AGENTBOX_TRACE_VERSION=x.y` — written as gen_ai.agent.version on every span
 */
export function tracerFromEnv(env: NodeJS.ProcessEnv = process.env): Tracer | undefined {
  const url = env.AGENTBOX_TRACE_URL?.trim();
  if (url === undefined || url === "") return undefined;
  const auth = env.AGENTBOX_TRACE_AUTH?.trim() || undefined;
  const features: TraceFeatures = {
    tools: env.AGENTBOX_TRACE_TOOLS === "1" || env.AGENTBOX_TRACE_TOOLS === "true",
    messages: env.AGENTBOX_TRACE_MESSAGES === "1" || env.AGENTBOX_TRACE_MESSAGES === "true",
    agentVersion: env.AGENTBOX_TRACE_VERSION?.trim() || undefined,
  };
  let spoolDir: string | undefined;
  try {
    spoolDir = join(agentboxHome(), "trace-spool");
  } catch {
    spoolDir = undefined; // nowhere safe to keep a disk queue: failed batches are dropped as before
  }
  return otlpTracer(url, {
    auth,
    features,
    log: line => console.error(`[trace] ${line}`),
    ...(spoolDir !== undefined ? { spoolDir } : {}),
  });
}


// The ledger keeps separate price classes. OTLP input is the inclusive total.
// A provider with an unknown split may still report a usable total.
export function traceUsage(usage: { input_tokens?: number; output_tokens?: number;
  cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null },
  metering?: import("./usage.ts").UsageMetering): Record<string, number> {
  const fields: Record<string, number> = {};
  if (metering === "missing" || metering === "invalid") return fields;
  const read = usage.cache_read_input_tokens, write = usage.cache_creation_input_tokens;
  if (usage.input_tokens != null) fields[GENAI_SEMCONV.attributes.usageInputTokens] = usage.input_tokens + (read ?? 0) + (write ?? 0);
  if (usage.output_tokens != null) fields[GENAI_SEMCONV.attributes.usageOutputTokens] = usage.output_tokens;
  if (read != null) fields["agentbox.usage.cache_read_tokens"] = read;
  if (write != null) fields["agentbox.usage.cache_write_tokens"] = write;
  return fields;
}

// Model attempts include provider switches. Keep them independent of retry budgets.
export function traceAttempts(executionId: string, continuation: number) {
  let lastRound = -1, count = 0;
  return (round: number, profile: { label: string; model: string }) => {
    if (round !== lastRound) { lastRound = round; count = 0; }
    return {
      [GENAI_SEMCONV.attributes.providerName]: genAiProviderName(profile.label),
      [GENAI_SEMCONV.attributes.legacySystem]: profile.label,
      [GENAI_SEMCONV.attributes.requestModel]: profile.model,
      "agentbox.execution_id": executionId,
      "agentbox.continuation": continuation,
      "agentbox.round": round,
      "agentbox.attempt": ++count,
    };
  };
}
