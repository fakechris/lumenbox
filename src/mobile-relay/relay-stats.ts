/**
 * Bounded, RRD-style in-memory telemetry and optional atomic persistence for the standalone relay.
 * Stores aggregate counts, rates, and per-process salted hash IDs only — never route IDs, IPs,
 * public keys, or payloads.
 */

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type StatsWindowKey = "1h" | "24h" | "7d" | "30d";

export interface StatsWindowSpec {
  readonly key: StatsWindowKey;
  readonly stepMs: number;
  readonly capacity: number;
}

export const STATS_WINDOWS: readonly StatsWindowSpec[] = [
  { key: "1h", stepMs: 10_000, capacity: 360 },
  { key: "24h", stepMs: 60_000, capacity: 1_440 },
  { key: "7d", stepMs: 300_000, capacity: 2_016 },
  { key: "30d", stepMs: 1_800_000, capacity: 1_440 },
];

const WINDOW_BY_KEY = new Map<StatsWindowKey, StatsWindowSpec>(STATS_WINDOWS.map((w) => [w.key, w]));
const PERSIST_VERSION = 1;
const MAX_ACTIVE_ROWS = 500;

export function parseStatsWindow(raw: string | null | undefined): StatsWindowKey {
  if (raw === "1h" || raw === "24h" || raw === "7d" || raw === "30d") return raw;
  return "1h";
}

export interface RrdBucket {
  ts: number;
  samples: number;
  upBpsSum: number;
  downBpsSum: number;
  upBpsMax: number;
  downBpsMax: number;
  upFpsSum: number;
  downFpsSum: number;
  hostsSum: number;
  sessionsSum: number;
  socketsSum: number;
  socketsMax: number;
  rssSum: number;
  rssMax: number;
  errors429: number;
  errors503: number;
  errorsProtocol: number;
  errorsOffline: number;
}

interface PersistedRing {
  stepMs: number;
  capacity: number;
  buckets: RrdBucket[];
}

export interface RelayTotals {
  upstreamBytes: number;
  downstreamBytes: number;
  upstreamFrames: number;
  downstreamFrames: number;
  hostConnects: number;
  clientConnects: number;
  errors429: number;
  errors503: number;
  errorsProtocol: number;
  errorsOffline: number;
}

interface PersistedStatsFile {
  version: number;
  savedAtMs: number;
  totals: RelayTotals;
  rings: Record<string, PersistedRing>;
}

export interface RrdPointView {
  readonly ts: number;
  readonly upBps: number;
  readonly downBps: number;
  readonly upBpsMax: number;
  readonly downBpsMax: number;
  readonly upFps: number;
  readonly downFps: number;
  readonly hosts: number;
  readonly sessions: number;
  readonly sockets: number;
  readonly socketsMax: number;
  readonly rssBytes: number;
  readonly rssMax: number;
  readonly errors429: number;
  readonly errors503: number;
  readonly errorsProtocol: number;
  readonly errorsOffline: number;
}

export interface SeriesSummary {
  readonly current: number;
  readonly average: number;
  readonly maximum: number;
  readonly total?: number;
}

export interface ActiveConnectionView {
  readonly id: string;
  readonly role: "host" | "session";
  readonly ip?: string;
  readonly connectedAtMs: number;
  readonly uptimeSec: number;
  readonly sessionCount?: number;
  readonly upBytes: number;
  readonly downBytes: number;
  readonly upFrames: number;
  readonly downFrames: number;
  readonly upBps: number;
  readonly downBps: number;
}

export interface RelayStatsSnapshot {
  readonly version: string;
  readonly nowMs: number;
  readonly startedAtMs: number;
  readonly uptimeSec: number;
  readonly window: StatsWindowKey;
  readonly stepMs: number;
  readonly current: {
    readonly hosts: number;
    readonly sessions: number;
    readonly sockets: number;
    readonly rssBytes: number;
    readonly upBps: number;
    readonly downBps: number;
    readonly upFps: number;
    readonly downFps: number;
  };
  readonly totals: RelayTotals;
  readonly summary: {
    readonly upBps: SeriesSummary;
    readonly downBps: SeriesSummary;
    readonly hosts: SeriesSummary;
    readonly sessions: SeriesSummary;
    readonly sockets: SeriesSummary;
    readonly rssBytes: SeriesSummary;
    readonly errors429: SeriesSummary;
    readonly errors503: SeriesSummary;
    readonly errorsProtocol: SeriesSummary;
    readonly errorsOffline: SeriesSummary;
  };
  readonly points: readonly RrdPointView[];
  readonly active: readonly ActiveConnectionView[];
  readonly activeTruncated: boolean;
  readonly showIp?: boolean;
}

interface TrackedConnection {
  readonly id: string;
  readonly role: "host" | "session";
  readonly ip?: string;
  readonly connectedAtMs: number;
  upBytes: number;
  downBytes: number;
  upFrames: number;
  downFrames: number;
  lastUpBytes: number;
  lastDownBytes: number;
  upBps: number;
  downBps: number;
  sessionCount?: () => number;
}

interface ErrorDelta {
  errors429: number;
  errors503: number;
  errorsProtocol: number;
  errorsOffline: number;
}

class RingSeries {
  readonly spec: StatsWindowSpec;
  buckets: RrdBucket[] = [];

  constructor(spec: StatsWindowSpec) {
    this.spec = spec;
  }

  record(
    nowMs: number,
    sample: {
      upBps: number;
      downBps: number;
      upFps: number;
      downFps: number;
      hosts: number;
      sessions: number;
      sockets: number;
      rssBytes: number;
    },
    errDelta: ErrorDelta,
  ): void {
    const bucketTs = Math.floor(nowMs / this.spec.stepMs) * this.spec.stepMs;
    const last = this.buckets[this.buckets.length - 1];
    if (last && last.ts === bucketTs) {
      last.samples += 1;
      last.upBpsSum += sample.upBps;
      last.downBpsSum += sample.downBps;
      last.upBpsMax = Math.max(last.upBpsMax, sample.upBps);
      last.downBpsMax = Math.max(last.downBpsMax, sample.downBps);
      last.upFpsSum += sample.upFps;
      last.downFpsSum += sample.downFps;
      last.hostsSum += sample.hosts;
      last.sessionsSum += sample.sessions;
      last.socketsSum += sample.sockets;
      last.socketsMax = Math.max(last.socketsMax, sample.sockets);
      last.rssSum += sample.rssBytes;
      last.rssMax = Math.max(last.rssMax, sample.rssBytes);
      last.errors429 += errDelta.errors429;
      last.errors503 += errDelta.errors503;
      last.errorsProtocol += errDelta.errorsProtocol;
      last.errorsOffline += errDelta.errorsOffline;
      return;
    }

    if (last && bucketTs < last.ts) {
      return;
    }

    this.buckets.push({
      ts: bucketTs,
      samples: 1,
      upBpsSum: sample.upBps,
      downBpsSum: sample.downBps,
      upBpsMax: sample.upBps,
      downBpsMax: sample.downBps,
      upFpsSum: sample.upFps,
      downFpsSum: sample.downFps,
      hostsSum: sample.hosts,
      sessionsSum: sample.sessions,
      socketsSum: sample.sockets,
      socketsMax: sample.sockets,
      rssSum: sample.rssBytes,
      rssMax: sample.rssBytes,
      errors429: errDelta.errors429,
      errors503: errDelta.errors503,
      errorsProtocol: errDelta.errorsProtocol,
      errorsOffline: errDelta.errorsOffline,
    });
    const cutoff = bucketTs - (this.spec.capacity - 1) * this.spec.stepMs;
    while (this.buckets.length > this.spec.capacity || (this.buckets[0] && this.buckets[0].ts < cutoff)) {
      this.buckets.shift();
    }
  }

  toPoints(): RrdPointView[] {
    return this.buckets.map((b) => {
      const n = Math.max(1, b.samples);
      return {
        ts: b.ts,
        upBps: b.upBpsSum / n,
        downBps: b.downBpsSum / n,
        upBpsMax: b.upBpsMax,
        downBpsMax: b.downBpsMax,
        upFps: b.upFpsSum / n,
        downFps: b.downFpsSum / n,
        hosts: b.hostsSum / n,
        sessions: b.sessionsSum / n,
        sockets: b.socketsSum / n,
        socketsMax: b.socketsMax,
        rssBytes: b.rssSum / n,
        rssMax: b.rssMax,
        errors429: b.errors429,
        errors503: b.errors503,
        errorsProtocol: b.errorsProtocol,
        errorsOffline: b.errorsOffline,
      };
    });
  }

  serialize(): PersistedRing {
    return { stepMs: this.spec.stepMs, capacity: this.spec.capacity, buckets: this.buckets };
  }

  load(raw: PersistedRing | undefined): void {
    if (!raw || raw.stepMs !== this.spec.stepMs || raw.capacity !== this.spec.capacity || !Array.isArray(raw.buckets)) {
      return;
    }
    const valid: RrdBucket[] = [];
    for (const item of raw.buckets) {
      if (isValidBucket(item)) valid.push(item);
    }
    valid.sort((a, b) => a.ts - b.ts);
    this.buckets = valid.slice(-this.spec.capacity);
  }
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function isValidBucket(raw: unknown): raw is RrdBucket {
  if (typeof raw !== "object" || raw === null) return false;
  const b = raw as Record<string, unknown>;
  return (
    isFiniteNum(b.ts) &&
    isFiniteNum(b.samples) &&
    isFiniteNum(b.upBpsSum) &&
    isFiniteNum(b.downBpsSum) &&
    isFiniteNum(b.upBpsMax) &&
    isFiniteNum(b.downBpsMax) &&
    isFiniteNum(b.upFpsSum) &&
    isFiniteNum(b.downFpsSum) &&
    isFiniteNum(b.hostsSum) &&
    isFiniteNum(b.sessionsSum) &&
    isFiniteNum(b.socketsSum) &&
    isFiniteNum(b.socketsMax) &&
    isFiniteNum(b.rssSum) &&
    isFiniteNum(b.rssMax) &&
    isFiniteNum(b.errors429) &&
    isFiniteNum(b.errors503) &&
    isFiniteNum(b.errorsProtocol) &&
    isFiniteNum(b.errorsOffline)
  );
}

function summarizeGauge(values: readonly number[], current: number, maxOverride?: readonly number[]): SeriesSummary {
  if (values.length === 0) return { current, average: current, maximum: current };
  let sum = 0;
  let max = current;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]!;
    sum += v;
    const peak = maxOverride ? Math.max(v, maxOverride[i] ?? v) : v;
    if (peak > max) max = peak;
  }
  return { current, average: sum / values.length, maximum: max };
}

function summarizeCounter(values: readonly number[], total: number): SeriesSummary {
  if (values.length === 0) return { current: 0, average: 0, maximum: 0, total };
  let sum = 0;
  let max = 0;
  for (const v of values) {
    sum += v;
    if (v > max) max = v;
  }
  return { current: values[values.length - 1] ?? 0, average: sum / values.length, maximum: max, total };
}

export interface RelayStatsOptions {
  readonly version?: string;
  readonly now?: () => number;
  readonly readMemory?: () => number;
  readonly readSocketCount?: () => number;
  readonly statsFile?: string;
  readonly showIp?: boolean;
  readonly sampleIntervalMs?: number;
  readonly persistIntervalMs?: number;
  readonly onWarn?: (message: string) => void;
}

export class RelayStats {
  private readonly version: string;
  private readonly now: () => number;
  private readonly readMemory: () => number;
  private readonly readSocketCount: () => number;
  private readonly statsFile?: string;
  private readonly showIp: boolean;
  private readonly onWarn: (message: string) => void;
  private readonly idSalt = randomBytes(16).toString("hex");
  private readonly startedAtMs: number;
  private readonly rings = new Map<StatsWindowKey, RingSeries>();
  private readonly connections = new Map<object, TrackedConnection>();
  private readonly totals: RelayTotals = {
    upstreamBytes: 0,
    downstreamBytes: 0,
    upstreamFrames: 0,
    downstreamFrames: 0,
    hostConnects: 0,
    clientConnects: 0,
    errors429: 0,
    errors503: 0,
    errorsProtocol: 0,
    errorsOffline: 0,
  };

  private pendingErrors: ErrorDelta = { errors429: 0, errors503: 0, errorsProtocol: 0, errorsOffline: 0 };
  private lastSampleAtMs: number;
  private lastUpBytes = 0;
  private lastDownBytes = 0;
  private lastUpFrames = 0;
  private lastDownFrames = 0;
  private instantUpBps = 0;
  private instantDownBps = 0;
  private instantUpFps = 0;
  private instantDownFps = 0;
  private hostCount = 0;
  private sessionCount = 0;
  private sampleTimer?: ReturnType<typeof setInterval>;
  private persistTimer?: ReturnType<typeof setInterval>;
  private readonly sampleIntervalMs: number;
  private readonly persistIntervalMs: number;

  constructor(options?: RelayStatsOptions) {
    this.version = options?.version ?? "unknown";
    this.now = options?.now ?? (() => Date.now());
    this.readMemory = options?.readMemory ?? (() => process.memoryUsage().rss);
    this.readSocketCount = options?.readSocketCount ?? (() => this.connections.size);
    this.statsFile = options?.statsFile;
    this.showIp = options?.showIp === true;
    this.onWarn = options?.onWarn ?? (() => {});
    this.sampleIntervalMs = options?.sampleIntervalMs ?? 2_000;
    this.persistIntervalMs = options?.persistIntervalMs ?? 30_000;
    this.startedAtMs = this.now();
    this.lastSampleAtMs = this.startedAtMs;

    for (const spec of STATS_WINDOWS) {
      this.rings.set(spec.key, new RingSeries(spec));
    }

    if (this.statsFile) {
      this.loadFromFile(this.statsFile);
    }
  }

  startTimers(): void {
    if (!this.sampleTimer && this.sampleIntervalMs > 0) {
      this.sampleTimer = setInterval(() => this.sample(), this.sampleIntervalMs);
      this.sampleTimer.unref?.();
    }
    if (!this.persistTimer && this.statsFile && this.persistIntervalMs > 0) {
      this.persistTimer = setInterval(() => this.save(), this.persistIntervalMs);
      this.persistTimer.unref?.();
    }
  }

  stop(): void {
    if (this.sampleTimer) {
      clearInterval(this.sampleTimer);
      this.sampleTimer = undefined;
    }
    if (this.persistTimer) {
      clearInterval(this.persistTimer);
      this.persistTimer = undefined;
    }
    this.sample();
    if (this.statsFile) this.save();
  }

  private anonymize(rawId: string): string {
    return createHash("sha256").update(`${this.idSalt}:${rawId}`).digest("hex").slice(0, 10);
  }

  registerHost(handle: object, routeId: string, getSessionCount: () => number, clientIp?: string): void {
    const nowMs = this.now();
    this.connections.set(handle, {
      id: `h_${this.anonymize(`host:${routeId}:${nowMs}`)}`,
      role: "host",
      ...(this.showIp && clientIp ? { ip: clientIp } : {}),
      connectedAtMs: nowMs,
      upBytes: 0,
      downBytes: 0,
      upFrames: 0,
      downFrames: 0,
      lastUpBytes: 0,
      lastDownBytes: 0,
      upBps: 0,
      downBps: 0,
      sessionCount: getSessionCount,
    });
    this.hostCount += 1;
    this.totals.hostConnects += 1;
  }

  registerSession(handle: object, sessionId: string, clientIp?: string): void {
    const nowMs = this.now();
    this.connections.set(handle, {
      id: `c_${this.anonymize(`session:${sessionId}`)}`,
      role: "session",
      ...(this.showIp && clientIp ? { ip: clientIp } : {}),
      connectedAtMs: nowMs,
      upBytes: 0,
      downBytes: 0,
      upFrames: 0,
      downFrames: 0,
      lastUpBytes: 0,
      lastDownBytes: 0,
      upBps: 0,
      downBps: 0,
    });
    this.sessionCount += 1;
    this.totals.clientConnects += 1;
  }

  unregister(handle: object): void {
    const conn = this.connections.get(handle);
    if (!conn) return;
    this.connections.delete(handle);
    if (conn.role === "host") this.hostCount = Math.max(0, this.hostCount - 1);
    else this.sessionCount = Math.max(0, this.sessionCount - 1);
  }

  recordUpstream(clientHandle: object, hostHandle: object, bytes: number): void {
    if (bytes <= 0) return;
    this.totals.upstreamBytes += bytes;
    this.totals.upstreamFrames += 1;
    const client = this.connections.get(clientHandle);
    if (client) {
      client.upBytes += bytes;
      client.upFrames += 1;
    }
    const host = this.connections.get(hostHandle);
    if (host) {
      host.upBytes += bytes;
      host.upFrames += 1;
    }
  }

  recordDownstream(hostHandle: object, clientHandle: object, bytes: number): void {
    if (bytes <= 0) return;
    this.totals.downstreamBytes += bytes;
    this.totals.downstreamFrames += 1;
    const host = this.connections.get(hostHandle);
    if (host) {
      host.downBytes += bytes;
      host.downFrames += 1;
    }
    const client = this.connections.get(clientHandle);
    if (client) {
      client.downBytes += bytes;
      client.downFrames += 1;
    }
  }

  recordError(kind: keyof ErrorDelta): void {
    this.totals[kind] += 1;
    this.pendingErrors[kind] += 1;
  }

  sample(nowMs = this.now()): void {
    const elapsedMs = nowMs - this.lastSampleAtMs;
    const dtSec = elapsedMs > 0 ? elapsedMs / 1_000 : 0;
    const upDelta = Math.max(0, this.totals.upstreamBytes - this.lastUpBytes);
    const downDelta = Math.max(0, this.totals.downstreamBytes - this.lastDownBytes);
    const upFrameDelta = Math.max(0, this.totals.upstreamFrames - this.lastUpFrames);
    const downFrameDelta = Math.max(0, this.totals.downstreamFrames - this.lastDownFrames);

    if (dtSec > 0) {
      this.instantUpBps = upDelta / dtSec;
      this.instantDownBps = downDelta / dtSec;
      this.instantUpFps = upFrameDelta / dtSec;
      this.instantDownFps = downFrameDelta / dtSec;
      for (const conn of this.connections.values()) {
        conn.upBps = Math.max(0, conn.upBytes - conn.lastUpBytes) / dtSec;
        conn.downBps = Math.max(0, conn.downBytes - conn.lastDownBytes) / dtSec;
        conn.lastUpBytes = conn.upBytes;
        conn.lastDownBytes = conn.downBytes;
      }
      this.lastSampleAtMs = nowMs;
      this.lastUpBytes = this.totals.upstreamBytes;
      this.lastDownBytes = this.totals.downstreamBytes;
      this.lastUpFrames = this.totals.upstreamFrames;
      this.lastDownFrames = this.totals.downstreamFrames;
    }

    const errDelta = this.pendingErrors;
    this.pendingErrors = { errors429: 0, errors503: 0, errorsProtocol: 0, errorsOffline: 0 };

    const samplePoint = {
      upBps: this.instantUpBps,
      downBps: this.instantDownBps,
      upFps: this.instantUpFps,
      downFps: this.instantDownFps,
      hosts: this.hostCount,
      sessions: this.sessionCount,
      sockets: this.readSocketCount(),
      rssBytes: this.readMemory(),
    };
    for (const ring of this.rings.values()) {
      ring.record(nowMs, samplePoint, errDelta);
    }
  }

  snapshot(windowKey: StatsWindowKey = "1h"): RelayStatsSnapshot {
    const nowMs = this.now();
    if (nowMs - this.lastSampleAtMs >= 1_000) this.sample(nowMs);

    const spec = WINDOW_BY_KEY.get(windowKey) ?? STATS_WINDOWS[0]!;
    const ring = this.rings.get(spec.key)!;
    const points = ring.toPoints();
    const currentSockets = this.readSocketCount();
    const currentRss = this.readMemory();

    const activeAll: ActiveConnectionView[] = [];
    for (const conn of this.connections.values()) {
      const entry: ActiveConnectionView = {
        id: conn.id,
        role: conn.role,
        ...(this.showIp && conn.ip ? { ip: conn.ip } : {}),
        connectedAtMs: conn.connectedAtMs,
        uptimeSec: Math.max(0, Math.floor((nowMs - conn.connectedAtMs) / 1_000)),
        upBytes: conn.upBytes,
        downBytes: conn.downBytes,
        upFrames: conn.upFrames,
        downFrames: conn.downFrames,
        upBps: conn.upBps,
        downBps: conn.downBps,
        ...(conn.role === "host" && conn.sessionCount ? { sessionCount: conn.sessionCount() } : {}),
      };
      activeAll.push(entry);
    }
    activeAll.sort((a, b) => {
      if (a.role !== b.role) return a.role === "host" ? -1 : 1;
      return b.upBytes + b.downBytes - (a.upBytes + a.downBytes);
    });

    const activeTruncated = activeAll.length > MAX_ACTIVE_ROWS;
    const active = activeTruncated ? activeAll.slice(0, MAX_ACTIVE_ROWS) : activeAll;

    return {
      version: this.version,
      nowMs,
      startedAtMs: this.startedAtMs,
      uptimeSec: Math.max(0, Math.floor((nowMs - this.startedAtMs) / 1_000)),
      window: spec.key,
      stepMs: spec.stepMs,
      current: {
        hosts: this.hostCount,
        sessions: this.sessionCount,
        sockets: currentSockets,
        rssBytes: currentRss,
        upBps: this.instantUpBps,
        downBps: this.instantDownBps,
        upFps: this.instantUpFps,
        downFps: this.instantDownFps,
      },
      totals: { ...this.totals },
      summary: {
        upBps: {
          ...summarizeGauge(
            points.map((p) => p.upBps),
            this.instantUpBps,
            points.map((p) => p.upBpsMax),
          ),
          total: this.totals.upstreamBytes,
        },
        downBps: {
          ...summarizeGauge(
            points.map((p) => p.downBps),
            this.instantDownBps,
            points.map((p) => p.downBpsMax),
          ),
          total: this.totals.downstreamBytes,
        },
        hosts: summarizeGauge(
          points.map((p) => p.hosts),
          this.hostCount,
        ),
        sessions: summarizeGauge(
          points.map((p) => p.sessions),
          this.sessionCount,
        ),
        sockets: summarizeGauge(
          points.map((p) => p.sockets),
          currentSockets,
          points.map((p) => p.socketsMax),
        ),
        rssBytes: summarizeGauge(
          points.map((p) => p.rssBytes),
          currentRss,
          points.map((p) => p.rssMax),
        ),
        errors429: summarizeCounter(
          points.map((p) => p.errors429),
          this.totals.errors429,
        ),
        errors503: summarizeCounter(
          points.map((p) => p.errors503),
          this.totals.errors503,
        ),
        errorsProtocol: summarizeCounter(
          points.map((p) => p.errorsProtocol),
          this.totals.errorsProtocol,
        ),
        errorsOffline: summarizeCounter(
          points.map((p) => p.errorsOffline),
          this.totals.errorsOffline,
        ),
      },
      points,
      active,
      activeTruncated,
      ...(this.showIp ? { showIp: true } : {}),
    };
  }

  renderPrometheusMetrics(): string {
    const sockets = this.readSocketCount();
    const rss = this.readMemory();
    const uptime = Math.max(0, Math.floor((this.now() - this.startedAtMs) / 1_000));
    return [
      "# HELP lumenbox_relay_uptime_seconds Process uptime in seconds.",
      "# TYPE lumenbox_relay_uptime_seconds gauge",
      `lumenbox_relay_uptime_seconds ${uptime}`,
      "# HELP lumenbox_relay_active_hosts Currently connected Mac host sockets.",
      "# TYPE lumenbox_relay_active_hosts gauge",
      `lumenbox_relay_active_hosts ${this.hostCount}`,
      "# HELP lumenbox_relay_active_sessions Currently connected mobile client sessions.",
      "# TYPE lumenbox_relay_active_sessions gauge",
      `lumenbox_relay_active_sessions ${this.sessionCount}`,
      "# HELP lumenbox_relay_active_sockets Total open WebSocket connections.",
      "# TYPE lumenbox_relay_active_sockets gauge",
      `lumenbox_relay_active_sockets ${sockets}`,
      "# HELP lumenbox_relay_rss_bytes Resident set size in bytes.",
      "# TYPE lumenbox_relay_rss_bytes gauge",
      `lumenbox_relay_rss_bytes ${rss}`,
      "# HELP lumenbox_relay_upstream_bytes_total Total client-to-host bytes relayed.",
      "# TYPE lumenbox_relay_upstream_bytes_total counter",
      `lumenbox_relay_upstream_bytes_total ${this.totals.upstreamBytes}`,
      "# HELP lumenbox_relay_downstream_bytes_total Total host-to-client bytes relayed.",
      "# TYPE lumenbox_relay_downstream_bytes_total counter",
      `lumenbox_relay_downstream_bytes_total ${this.totals.downstreamBytes}`,
      "# HELP lumenbox_relay_upstream_frames_total Total client-to-host frames relayed.",
      "# TYPE lumenbox_relay_upstream_frames_total counter",
      `lumenbox_relay_upstream_frames_total ${this.totals.upstreamFrames}`,
      "# HELP lumenbox_relay_downstream_frames_total Total host-to-client frames relayed.",
      "# TYPE lumenbox_relay_downstream_frames_total counter",
      `lumenbox_relay_downstream_frames_total ${this.totals.downstreamFrames}`,
      "# HELP lumenbox_relay_host_connects_total Total host registrations.",
      "# TYPE lumenbox_relay_host_connects_total counter",
      `lumenbox_relay_host_connects_total ${this.totals.hostConnects}`,
      "# HELP lumenbox_relay_client_connects_total Total mobile session connections.",
      "# TYPE lumenbox_relay_client_connects_total counter",
      `lumenbox_relay_client_connects_total ${this.totals.clientConnects}`,
      "# HELP lumenbox_relay_errors_total Total rejected or failed connections by reason.",
      "# TYPE lumenbox_relay_errors_total counter",
      `lumenbox_relay_errors_total{reason="rate_limited"} ${this.totals.errors429}`,
      `lumenbox_relay_errors_total{reason="overloaded"} ${this.totals.errors503}`,
      `lumenbox_relay_errors_total{reason="protocol"} ${this.totals.errorsProtocol}`,
      `lumenbox_relay_errors_total{reason="host_offline"} ${this.totals.errorsOffline}`,
      "",
    ].join("\n");
  }

  save(): void {
    if (!this.statsFile) return;
    try {
      const rings: Record<string, PersistedRing> = {};
      for (const [key, ring] of this.rings.entries()) {
        rings[key] = ring.serialize();
      }
      const payload: PersistedStatsFile = {
        version: PERSIST_VERSION,
        savedAtMs: this.now(),
        totals: { ...this.totals },
        rings,
      };
      mkdirSync(dirname(this.statsFile), { recursive: true });
      const tmp = `${this.statsFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
      renameSync(tmp, this.statsFile);
    } catch (err) {
      this.onWarn(`Failed to save relay stats file: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private loadFromFile(path: string): void {
    let rawText: string;
    try {
      rawText = readFileSync(path, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "ENOENT") {
        this.onWarn(`Failed to read relay stats file: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    try {
      const parsed = JSON.parse(rawText) as Partial<PersistedStatsFile>;
      if (parsed.version !== PERSIST_VERSION || typeof parsed.totals !== "object" || !parsed.totals) {
        this.onWarn("Ignoring incompatible relay stats file version");
        return;
      }
      const t = parsed.totals;
      for (const key of Object.keys(this.totals) as (keyof RelayTotals)[]) {
        const v = t[key];
        if (isFiniteNum(v)) this.totals[key] = v;
      }
      this.lastUpBytes = this.totals.upstreamBytes;
      this.lastDownBytes = this.totals.downstreamBytes;
      this.lastUpFrames = this.totals.upstreamFrames;
      this.lastDownFrames = this.totals.downstreamFrames;
      if (parsed.rings && typeof parsed.rings === "object") {
        for (const [key, ring] of this.rings.entries()) {
          ring.load(parsed.rings[key]);
        }
      }
    } catch {
      this.onWarn("Ignoring corrupt relay stats file");
    }
  }
}
