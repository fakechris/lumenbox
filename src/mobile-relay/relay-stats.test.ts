import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { generateX25519Keypair } from "./noise.ts";
import { toBase64Url } from "./pairing.ts";
import { startRelayServer } from "./relay-server.ts";
import { RelayStats, STATS_WINDOWS } from "./relay-stats.ts";
import { connectWebSocket, type MinimalWebSocket } from "./ws-wire.ts";

useTempDirCleanup();

function makeHandshakeMessage(type: string): string {
  const kp = generateX25519Keypair();
  const payload = new Uint8Array(48);
  payload.set(kp.publicKey, 0);
  return JSON.stringify({ type, message: toBase64Url(payload) });
}

function createWsReader(ws: MinimalWebSocket) {
  const texts: string[] = [];
  const textWaiters: ((v: string) => void)[] = [];
  const bins: Uint8Array[] = [];
  const binWaiters: ((v: Uint8Array) => void)[] = [];
  ws.onText((text) => {
    const waiter = textWaiters.shift();
    if (waiter) waiter(text);
    else texts.push(text);
  });
  ws.onBinary((bytes) => {
    const waiter = binWaiters.shift();
    if (waiter) waiter(bytes);
    else bins.push(bytes);
  });
  return {
    nextText: (): Promise<string> => {
      const queued = texts.shift();
      return queued !== undefined ? Promise.resolve(queued) : new Promise((resolve) => textWaiters.push(resolve));
    },
    nextBinary: (): Promise<Uint8Array> => {
      const queued = bins.shift();
      return queued !== undefined ? Promise.resolve(queued) : new Promise((resolve) => binWaiters.push(resolve));
    },
  };
}

test("RelayStats consolidates RRD buckets, bounds capacity, persists atomically, and anonymizes IDs", () => {
  const dir = tempDir("relay-stats-");
  const statsFile = join(dir, "rrd.json");
  let clock = 1_700_000_000_000;
  let rss = 64 * 1024 * 1024;
  const hostHandle = {};
  const clientHandle = {};
  const secretRouteId = "route-super-secret-xyz";

  const stats = new RelayStats({
    version: "1.2.3",
    now: () => clock,
    readMemory: () => rss,
    statsFile,
    sampleIntervalMs: 0,
    persistIntervalMs: 0,
  });

  stats.registerHost(hostHandle, secretRouteId, () => 1);
  stats.registerSession(clientHandle, "s_private_session_id");

  // Push two samples inside the same 10s bucket, then advance past 1h capacity.
  stats.recordUpstream(clientHandle, hostHandle, 1_000);
  stats.recordDownstream(hostHandle, clientHandle, 2_000);
  clock += 2_000;
  stats.sample(clock);

  stats.recordUpstream(clientHandle, hostHandle, 3_000);
  stats.recordError("errors429");
  clock += 2_000;
  stats.sample(clock);

  const oneHour = stats.snapshot("1h");
  assert.equal(oneHour.points.length, 1);
  assert.equal(oneHour.points[0]?.errors429, 1);
  assert.equal(oneHour.totals.upstreamBytes, 4_000);
  assert.equal(oneHour.totals.downstreamBytes, 2_000);
  assert.equal(oneHour.summary.upBps.total, 4_000);
  assert.equal(oneHour.summary.upBps.maximum, 1_500);
  assert.equal(oneHour.summary.downBps.maximum, 1_000);
  assert.equal(oneHour.active.length, 2);

  // Privacy: never leak raw routeId or sessionId in JSON snapshot or Prometheus output.
  const serializedSnapshot = JSON.stringify(oneHour);
  const prom = stats.renderPrometheusMetrics();
  assert.equal(serializedSnapshot.includes(secretRouteId), false);
  assert.equal(serializedSnapshot.includes("s_private_session_id"), false);
  assert.equal(prom.includes(secretRouteId), false);
  assert.match(prom, /lumenbox_relay_upstream_bytes_total 4000/);
  assert.match(prom, /lumenbox_relay_downstream_bytes_total 2000/);
  assert.match(prom, /lumenbox_relay_errors_total\{reason="rate_limited"\} 1/);

  // Advance beyond 1h ring capacity (360 buckets) and confirm memory stays bounded.
  const oneHourSpec = STATS_WINDOWS.find((w) => w.key === "1h")!;
  for (let i = 0; i < oneHourSpec.capacity + 25; i += 1) {
    clock += oneHourSpec.stepMs;
    rss += 1_024;
    stats.sample(clock);
  }
  assert.equal(stats.snapshot("1h").points.length, oneHourSpec.capacity);

  stats.save();
  stats.unregister(clientHandle);
  stats.unregister(hostHandle);

  // Reload from persisted RRD file into a fresh instance.
  const reloaded = new RelayStats({
    version: "1.2.3",
    now: () => clock,
    readMemory: () => rss,
    statsFile,
    sampleIntervalMs: 0,
    persistIntervalMs: 0,
  });
  const snap = reloaded.snapshot("1h");
  assert.equal(snap.totals.upstreamBytes, 4_000);
  assert.equal(snap.totals.downstreamBytes, 2_000);
  assert.equal(snap.totals.errors429, 1);
  assert.equal(snap.points.length, oneHourSpec.capacity);
  assert.equal(snap.active.length, 0);

  // Opt-in showIp surfaces client IP in memory only and never persists it to disk or Prometheus.
  const ipStatsFile = join(dir, "rrd-ip.json");
  const ipStats = new RelayStats({ showIp: true, statsFile: ipStatsFile, sampleIntervalMs: 0, persistIntervalMs: 0 });
  const h = {};
  const c = {};
  ipStats.registerHost(h, "route-a", () => 1, "203.0.113.10");
  ipStats.registerSession(c, "sess-a", "203.0.113.20");
  const ipSnap = ipStats.snapshot("1h");
  assert.equal(ipSnap.showIp, true);
  assert.equal(ipSnap.active.find((a) => a.role === "host")?.ip, "203.0.113.10");
  assert.equal(ipSnap.active.find((a) => a.role === "session")?.ip, "203.0.113.20");
  assert.equal(ipStats.renderPrometheusMetrics().includes("203.0.113."), false);
  ipStats.save();
  assert.equal(new RelayStats({ statsFile: ipStatsFile, sampleIntervalMs: 0, persistIntervalMs: 0 }).snapshot("1h").showIp, undefined);

  // Corrupt stats file falls back gracefully with a warning.
  const warnings: string[] = [];
  const corruptFile = join(dir, "corrupt.json");
  writeFileSync(corruptFile, "{not valid json");
  const recovered = new RelayStats({
    statsFile: corruptFile,
    onWarn: (msg) => warnings.push(msg),
    sampleIntervalMs: 0,
    persistIntervalMs: 0,
  });
  assert.equal(warnings.length, 1);
  assert.equal(recovered.snapshot("1h").totals.upstreamBytes, 0);
});

test("relay admin port serves dashboard, stats API, metrics, enforces token auth, and counts live traffic", async () => {
  const token = "secret-admin-token-42";
  const relay = await startRelayServer(0, "127.0.0.1", {
    admin: {
      host: "127.0.0.1",
      port: 0,
      token,
      version: "0.5.25",
      sampleIntervalMs: 0,
      persistIntervalMs: 0,
    },
  });
  assert.ok(relay.adminUrl);

  try {
    // Health and ready stay reachable without auth on the admin port.
    assert.equal((await fetch(`${relay.adminUrl}/health`)).status, 200);
    assert.equal((await fetch(`${relay.adminUrl}/ready`)).status, 200);

    // Dashboard, stats API, and metrics reject missing/wrong credentials.
    const unauth = await fetch(`${relay.adminUrl}/api/stats`);
    assert.equal(unauth.status, 401);
    assert.match(unauth.headers.get("www-authenticate") ?? "", /^Basic /);

    const wrong = await fetch(`${relay.adminUrl}/metrics`, {
      headers: { authorization: "Bearer wrong-token" },
    });
    assert.equal(wrong.status, 401);

    // Dashboard HTML loads with Basic auth.
    const basicHeader = `Basic ${Buffer.from(`admin:${token}`).toString("base64")}`;
    const dashRes = await fetch(`${relay.adminUrl}/`, { headers: { authorization: basicHeader } });
    assert.equal(dashRes.status, 200);
    const html = await dashRes.text();
    assert.match(html, /lumenbox-relay/);
    assert.match(html, /chart-traffic/);

    // Main relay port does not expose the admin dashboard.
    const pubDash = await fetch(`http://127.0.0.1:${relay.port}/api/stats`);
    assert.equal(pubDash.status, 404);

    // Connect one host and one client, send handshake + binary payload in both directions.
    const routeId = "dashboard-route-check";
    const hostWs = await connectWebSocket(relay.url);
    const hostReader = createWsReader(hostWs);
    hostWs.sendText(JSON.stringify({ type: "host_register", routeId }));
    assert.equal(JSON.parse(await hostReader.nextText()).type, "host_registered");

    const clientWs = await connectWebSocket(relay.url);
    const clientReader = createWsReader(clientWs);
    clientWs.sendText(JSON.stringify({ type: "client_connect", routeId }));
    const { sessionId } = JSON.parse(await clientReader.nextText()) as { sessionId: string };
    assert.equal(JSON.parse(await hostReader.nextText()).sessionId, sessionId);

    const clientHello = makeHandshakeMessage("pair_hello");
    clientWs.sendText(clientHello);
    await hostReader.nextText();

    const hostReady = makeHandshakeMessage("pair_ready");
    hostWs.sendText(JSON.stringify({ type: "session_text", sessionId, payload: hostReady }));
    await clientReader.nextText();

    const upBytes = new Uint8Array(128).fill(7);
    clientWs.sendBinary(upBytes);
    await hostReader.nextBinary();

    const downBytes = new Uint8Array(256).fill(9);
    const sidBuf = Buffer.from(sessionId, "ascii");
    const wrapped = new Uint8Array(1 + sidBuf.byteLength + downBytes.byteLength);
    wrapped[0] = sidBuf.byteLength;
    wrapped.set(sidBuf, 1);
    wrapped.set(downBytes, 1 + sidBuf.byteLength);
    hostWs.sendBinary(wrapped);
    await clientReader.nextBinary();

    relay.stats?.sample();
    const statsRes = await fetch(`${relay.adminUrl}/api/stats?window=24h`, {
      headers: { "x-admin-token": token },
    });
    assert.equal(statsRes.status, 200);
    const snapText = await statsRes.text();
    assert.equal(snapText.includes(routeId), false);
    const snap = JSON.parse(snapText) as {
      window: string;
      current: { hosts: number; sessions: number; sockets: number };
      totals: { upstreamBytes: number; downstreamBytes: number; upstreamFrames: number; downstreamFrames: number };
    };
    assert.equal(snap.window, "24h");
    assert.equal(snap.current.hosts, 1);
    assert.equal(snap.current.sessions, 1);
    assert.equal(snap.current.sockets, 2);
    assert.equal(snap.totals.upstreamBytes, Buffer.byteLength(clientHello, "utf8") + upBytes.byteLength);
    assert.equal(snap.totals.downstreamBytes, Buffer.byteLength(hostReady, "utf8") + downBytes.byteLength);
    assert.equal(snap.totals.upstreamFrames, 2);
    assert.equal(snap.totals.downstreamFrames, 2);

    const metricsRes = await fetch(`${relay.adminUrl}/metrics`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(metricsRes.status, 200);
    const metrics = await metricsRes.text();
    assert.match(metrics, /lumenbox_relay_active_hosts 1/);
    assert.match(metrics, /lumenbox_relay_active_sessions 1/);

    clientWs.close(1000, "done");
    hostWs.close(1000, "done");
  } finally {
    await relay.close();
  }
});
