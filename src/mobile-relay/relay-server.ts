/**
 * Stateless zero-knowledge WebSocket relay server (docs/110 §3.2, INV-2216).
 *
 * The relay stores no database, user keys, or transcripts. It pairs one Mac host per `routeId`
 * with any number of multiplexed phone sessions, validates X25519 public-key canonical encoding
 * and rejects low-order points on handshake envelopes, enforces trusted-proxy-aware per-IP rate
 * limits, bounds per-socket queued bytes, and sheds load under memory pressure.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type net from "node:net";
import { isCanonicalX25519PublicKey } from "./noise.ts";
import { fromBase64Url } from "./pairing.ts";
import { RELAY_DASHBOARD_HTML } from "./relay-dashboard-html.ts";
import { parseStatsWindow, RelayStats } from "./relay-stats.ts";
import { type MinimalWebSocket, upgradeServerSocket } from "./ws-wire.ts";

const MAX_ROUTE_ID_LENGTH = 128;

function normalizeIp(ip: string): string {
  const trimmed = ip.trim();
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
}

export function extractClientIp(
  req: http.IncomingMessage,
  trustedProxies: ReadonlySet<string>,
): string {
  const directPeer = normalizeIp(req.socket.remoteAddress ?? "unknown");
  if (!trustedProxies.has(directPeer)) return directPeer;

  const xff = req.headers["x-forwarded-for"];
  const raw = Array.isArray(xff) ? xff.join(",") : (xff ?? "");
  if (!raw) return directPeer;

  const chain = raw
    .split(",")
    .map((entry) => normalizeIp(entry))
    .filter((entry) => entry.length > 0);
  for (let i = chain.length - 1; i >= 0; i--) {
    const candidate = chain[i]!;
    if (!trustedProxies.has(candidate)) return candidate;
  }
  return directPeer;
}

class PerIpRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAtMs: number }>();
  private readonly limitPerMinute: number;
  private readonly now: () => number;

  constructor(limitPerMinute: number, now: () => number) {
    this.limitPerMinute = limitPerMinute;
    this.now = now;
  }

  allow(ip: string): boolean {
    const nowMs = this.now();
    const cur = this.buckets.get(ip);
    if (!cur || cur.resetAtMs <= nowMs) {
      this.buckets.set(ip, { count: 1, resetAtMs: nowMs + 60_000 });
      return true;
    }
    if (cur.count >= this.limitPerMinute) return false;
    cur.count += 1;
    return true;
  }
}

export interface RelayAdminOptions {
  readonly host?: string;
  readonly port: number;
  readonly token?: string;
  readonly statsFile?: string;
  readonly showIp?: boolean;
  readonly version?: string;
  readonly sampleIntervalMs?: number;
  readonly persistIntervalMs?: number;
  readonly onWarn?: (message: string) => void;
}

export interface RelayServerOptions {
  readonly trustedProxies?: readonly string[];
  readonly maxConnectionsPerIpPerMinute?: number;
  readonly maxTotalSockets?: number;
  readonly maxFrameBytes?: number;
  readonly maxOutboundQueueBytes?: number;
  readonly memoryWatermarkBytes?: number;
  readonly memoryUsageBytes?: () => number;
  readonly pingIntervalMs?: number;
  readonly now?: () => number;
  readonly stats?: RelayStats;
  readonly admin?: RelayAdminOptions;
}

export interface RunningRelayServer {
  readonly server: http.Server;
  readonly port: number;
  readonly url: string;
  readonly adminUrl?: string;
  readonly stats?: RelayStats;
  close(): Promise<void>;
}

function tokensEqual(presented: string, expected: string): boolean {
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function isAdminAuthorized(req: http.IncomingMessage, expectedToken: string): boolean {
  const headerToken = req.headers["x-admin-token"];
  if (typeof headerToken === "string" && tokensEqual(headerToken, expectedToken)) {
    return true;
  }
  const auth = req.headers.authorization;
  if (typeof auth === "string") {
    if (auth.startsWith("Bearer ")) {
      return tokensEqual(auth.slice(7), expectedToken);
    }
    if (auth.startsWith("Basic ")) {
      try {
        const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
        const colon = decoded.indexOf(":");
        if (colon >= 0) {
          return tokensEqual(decoded.slice(colon + 1), expectedToken);
        }
      } catch {
        return false;
      }
    }
  }
  return false;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Validates the unencrypted Noise handshake envelope at the relay before forwarding it:
 * checks message1/message2's leading 32-byte ephemeral X25519 key for canonical encoding and
 * rejects low-order points without inspecting or holding any static keys or secrets.
 */
function validateHandshakeEnvelopeText(text: string): boolean {
  const msg = parseJsonObject(text);
  if (!msg) return false;
  if (
    msg.type !== "pair_hello" &&
    msg.type !== "pair_ready" &&
    msg.type !== "ik_hello" &&
    msg.type !== "ik_ready"
  ) {
    return false;
  }
  if (typeof msg.message !== "string") return false;
  try {
    const raw = fromBase64Url(msg.message);
    if (raw.byteLength < 48) return false;
    const ephemeralPub = raw.subarray(0, 32);
    return isCanonicalX25519PublicKey(ephemeralPub);
  } catch {
    return false;
  }
}

interface HostSlot {
  readonly routeId: string;
  readonly ws: MinimalWebSocket;
  readonly sessions: Map<string, MinimalWebSocket>;
}

export async function startRelayServer(
  port = 0,
  host = "127.0.0.1",
  options?: RelayServerOptions,
): Promise<RunningRelayServer> {
  const trustedProxies = new Set((options?.trustedProxies ?? []).map(normalizeIp));
  const now = options?.now ?? (() => Date.now());
  const rateLimiter = new PerIpRateLimiter(options?.maxConnectionsPerIpPerMinute ?? 120, now);
  const maxTotalSockets = options?.maxTotalSockets ?? 10_000;
  const maxFrameBytes = options?.maxFrameBytes ?? 2 * 1024 * 1024;
  const maxOutboundQueueBytes = options?.maxOutboundQueueBytes ?? 8 * 1024 * 1024;
  const watermarkBytes = options?.memoryWatermarkBytes ?? 0;
  const readMemory = options?.memoryUsageBytes ?? (() => process.memoryUsage().rss);
  const pingIntervalMs = options?.pingIntervalMs ?? 25_000;

  const hosts = new Map<string, HostSlot>();
  const allSockets = new Set<MinimalWebSocket>();
  const socketAlive = new Map<MinimalWebSocket, boolean>();
  const pingTimer =
    pingIntervalMs > 0
      ? setInterval(() => {
          for (const ws of [...allSockets]) {
            if (!ws.isOpen) continue;
            if (socketAlive.get(ws) === false) {
              ws.close(1001, "Ping timeout");
              continue;
            }
            socketAlive.set(ws, false);
            ws.ping();
          }
        }, pingIntervalMs)
      : undefined;
  pingTimer?.unref?.();
  const underMemoryPressure = (): boolean => watermarkBytes > 0 && readMemory() >= watermarkBytes;
  const ownsStats = !options?.stats && Boolean(options?.admin);
  const stats =
    options?.stats ??
    (options?.admin
      ? new RelayStats({
          version: options.admin.version,
          now,
          readMemory,
          readSocketCount: () => allSockets.size,
          statsFile: options.admin.statsFile,
          showIp: options.admin.showIp,
          sampleIntervalMs: options.admin.sampleIntervalMs,
          persistIntervalMs: options.admin.persistIntervalMs,
          onWarn: options.admin.onWarn,
        })
      : undefined);
  if (ownsStats) stats?.startTimers();

  const server = http.createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/ready") {
      const overloaded = underMemoryPressure() || allSockets.size >= maxTotalSockets;
      res.writeHead(overloaded ? 503 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: overloaded ? "unready" : "ready" }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });

  server.on("upgrade", (req, socket, head) => {
    if (underMemoryPressure() || allSockets.size >= maxTotalSockets) {
      stats?.recordError("errors503");
      socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");
      return;
    }
    const clientIp = extractClientIp(req, trustedProxies);
    if (!rateLimiter.allow(clientIp)) {
      stats?.recordError("errors429");
      socket.end("HTTP/1.1 429 Too Many Requests\r\n\r\n");
      return;
    }

    const ws = upgradeServerSocket(req, socket, head, { maxFrameBytes, maxOutboundQueueBytes });
    if (!ws) return;
    allSockets.add(ws);
    socketAlive.set(ws, true);
    ws.onPong(() => socketAlive.set(ws, true));
    ws.onClose(() => {
      allSockets.delete(ws);
      socketAlive.delete(ws);
    });

    let role: "unassigned" | "host" | "client" = "unassigned";
    let boundSlot: HostSlot | null = null;
    let clientSessionId = "";
    let clientHandshakeDone = false;

    ws.onText((text) => {
      socketAlive.set(ws, true);
      if (underMemoryPressure()) {
        stats?.recordError("errors503");
        ws.close(1013, "Relay memory pressure");
        return;
      }

      if (role === "unassigned") {
        const init = parseJsonObject(text);
        if (!init) {
          stats?.recordError("errorsProtocol");
          ws.close(4001, "Invalid routing JSON");
          return;
        }
        const routeId = typeof init.routeId === "string" ? init.routeId : "";
        if (!routeId || routeId.length > MAX_ROUTE_ID_LENGTH || !/^[A-Za-z0-9_-]+$/.test(routeId)) {
          stats?.recordError("errorsProtocol");
          ws.close(4001, "Invalid routeId");
          return;
        }

        if (init.type === "host_register") {
          const prev = hosts.get(routeId);
          if (prev) prev.ws.close(4000, "Replaced by newer host connection");
          role = "host";
          const slot: HostSlot = { routeId, ws, sessions: new Map() };
          boundSlot = slot;
          hosts.set(routeId, slot);
          stats?.registerHost(ws, routeId, () => slot.sessions.size, clientIp);
          ws.sendText(JSON.stringify({ type: "host_registered", routeId }));
          ws.onClose(() => {
            stats?.unregister(ws);
            if (hosts.get(routeId) === slot) hosts.delete(routeId);
            for (const clientWs of slot.sessions.values()) {
              clientWs.sendText(JSON.stringify({ type: "host_offline", routeId }));
              clientWs.close(4004, "Host disconnected");
            }
            slot.sessions.clear();
          });
          return;
        }

        if (init.type === "client_connect") {
          const slot = hosts.get(routeId);
          if (!slot?.ws.isOpen) {
            stats?.recordError("errorsOffline");
            ws.sendText(JSON.stringify({ type: "relay_error", reason: "host_offline" }));
            ws.close(4004, "Host offline");
            return;
          }
          role = "client";
          boundSlot = slot;
          clientSessionId = `s_${randomBytes(8).toString("base64url")}`;
          slot.sessions.set(clientSessionId, ws);
          stats?.registerSession(ws, clientSessionId, clientIp);
          slot.ws.sendText(JSON.stringify({ type: "session_open", sessionId: clientSessionId }));
          ws.sendText(JSON.stringify({ type: "client_connected", sessionId: clientSessionId }));
          ws.onClose(() => {
            stats?.unregister(ws);
            slot.sessions.delete(clientSessionId);
            if (slot.ws.isOpen) {
              slot.ws.sendText(JSON.stringify({ type: "session_close", sessionId: clientSessionId }));
            }
          });
          return;
        }

        stats?.recordError("errorsProtocol");
        ws.close(4001, "Expected host_register or client_connect");
        return;
      }

      if (role === "client" && boundSlot) {
        if (!clientHandshakeDone) {
          if (!validateHandshakeEnvelopeText(text)) {
            stats?.recordError("errorsProtocol");
            ws.close(4003, "Invalid handshake public key or envelope");
            return;
          }
          clientHandshakeDone = true;
        }
        stats?.recordUpstream(ws, boundSlot.ws, Buffer.byteLength(text, "utf8"));
        boundSlot.ws.sendText(
          JSON.stringify({ type: "session_text", sessionId: clientSessionId, payload: text }),
        );
        return;
      }

      if (role === "host" && boundSlot) {
        const env = parseJsonObject(text);
        if (!env) {
          stats?.recordError("errorsProtocol");
          ws.close(4001, "Invalid host envelope");
          return;
        }
        const sid = typeof env.sessionId === "string" ? env.sessionId : "";
        const target = boundSlot.sessions.get(sid);
        if (!target) return;
        if (env.type === "session_text" && typeof env.payload === "string") {
          if (!validateHandshakeEnvelopeText(env.payload)) {
            stats?.recordError("errorsProtocol");
            target.close(4003, "Invalid responder handshake envelope");
            return;
          }
          stats?.recordDownstream(ws, target, Buffer.byteLength(env.payload, "utf8"));
          target.sendText(env.payload);
        } else if (env.type === "session_reject") {
          boundSlot.sessions.delete(sid);
          target.close(4003, typeof env.reason === "string" ? env.reason : "Rejected by host");
        }
      }
    });

    ws.onBinary((bytes) => {
      socketAlive.set(ws, true);
      if (underMemoryPressure()) {
        stats?.recordError("errors503");
        ws.close(1013, "Relay memory pressure");
        return;
      }
      if (role === "client" && boundSlot) {
        if (!clientHandshakeDone) {
          stats?.recordError("errorsProtocol");
          ws.close(4003, "Binary frame before Noise handshake");
          return;
        }
        const sidBytes = Buffer.from(clientSessionId, "ascii");
        const wrapped = new Uint8Array(1 + sidBytes.byteLength + bytes.byteLength);
        wrapped[0] = sidBytes.byteLength;
        wrapped.set(sidBytes, 1);
        wrapped.set(bytes, 1 + sidBytes.byteLength);
        stats?.recordUpstream(ws, boundSlot.ws, bytes.byteLength);
        boundSlot.ws.sendBinary(wrapped);
      } else if (role === "host" && boundSlot) {
        if (bytes.byteLength < 2) return;
        const sidLen = bytes[0] ?? 0;
        if (bytes.byteLength < 1 + sidLen) return;
        const sid = Buffer.from(bytes.subarray(1, 1 + sidLen)).toString("ascii");
        const target = boundSlot.sessions.get(sid);
        if (target) {
          const payload = bytes.subarray(1 + sidLen);
          stats?.recordDownstream(ws, target, payload.byteLength);
          target.sendBinary(payload);
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  const addr = server.address() as net.AddressInfo;

  let adminServer: http.Server | undefined;
  let adminUrl: string | undefined;
  if (options?.admin && stats) {
    const adminHost = options.admin.host?.trim() || "127.0.0.1";
    const adminToken = options.admin.token ?? "";
    adminServer = http.createServer((req, res) => {
      const parsedUrl = new URL(req.url ?? "/", "http://relay-admin");
      if (parsedUrl.pathname === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (parsedUrl.pathname === "/ready") {
        const overloaded = underMemoryPressure() || allSockets.size >= maxTotalSockets;
        res.writeHead(overloaded ? 503 : 200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: overloaded ? "unready" : "ready" }));
        return;
      }
      if (adminToken && !isAdminAuthorized(req, adminToken)) {
        res.writeHead(401, {
          "content-type": "application/json",
          "www-authenticate": 'Basic realm="lumenbox-relay"',
          "cache-control": "no-store",
        });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (parsedUrl.pathname === "/" || parsedUrl.pathname === "/dashboard") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy":
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
        });
        res.end(RELAY_DASHBOARD_HTML);
        return;
      }
      if (parsedUrl.pathname === "/api/stats") {
        const windowKey = parseStatsWindow(parsedUrl.searchParams.get("window"));
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(stats.snapshot(windowKey)));
        return;
      }
      if (parsedUrl.pathname === "/metrics") {
        res.writeHead(200, {
          "content-type": "text/plain; version=0.0.4; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end(stats.renderPrometheusMetrics());
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
    await new Promise<void>((resolve) => adminServer!.listen(options.admin!.port, adminHost, resolve));
    const adminAddr = adminServer.address() as net.AddressInfo;
    const displayAdminHost = adminHost.includes(":") && !adminHost.startsWith("[") ? `[${adminHost}]` : adminHost;
    adminUrl = `http://${displayAdminHost}:${adminAddr.port}`;
  }

  return {
    server,
    port: addr.port,
    url: `ws://${host}:${addr.port}/ws`,
    ...(adminUrl ? { adminUrl } : {}),
    ...(stats ? { stats } : {}),
    close: () =>
      new Promise<void>((resolve) => {
        if (pingTimer) clearInterval(pingTimer);
        if (ownsStats) stats?.stop();
        for (const ws of allSockets) ws.close(1001, "Server shutting down");
        const finishMain = () => server.close(() => resolve());
        if (adminServer) {
          adminServer.close(() => finishMain());
        } else {
          finishMain();
        }
      }),
  };
}
