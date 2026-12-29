/**
 * CLI parser and runner for the standalone `@lumenopen/lumenbox-relay` package.
 * Reads configuration from the injected `env` map and CLI flags,
 * starts `startRelayServer`, and handles graceful `SIGINT`/`SIGTERM` shutdown.
 */

import { isLoopbackHost } from "../egress/loopback.ts";
import { type RelayServerOptions, type RunningRelayServer, startRelayServer } from "./relay-server.ts";

export interface RelayCliConfig {
  readonly action: "serve" | "help" | "version";
  readonly host: string;
  readonly port: number;
  readonly trustedProxies: readonly string[];
  readonly maxConnectionsPerIpPerMinute: number;
  readonly maxTotalSockets: number;
  readonly memoryWatermarkBytes: number;
  readonly adminHost: string;
  readonly adminPort: number | null;
  readonly adminToken: string;
  readonly adminShowIp: boolean;
  readonly statsFile: string;
}

export const RELAY_CLI_HELP = `Usage: lumenbox-relay [options]

Start a stateless zero-knowledge WebSocket relay for LumenBox personal Mac and phone pairing.

Options:
  --host <addr>               Bind address (default: 0.0.0.0, env: RELAY_HOST)
  --port <num>                Listen port (default: 8787, env: RELAY_PORT or PORT)
  --trusted-proxy <ip,...>    Trusted reverse-proxy IP(s) for X-Forwarded-For (env: RELAY_TRUSTED_PROXIES)
  --max-conn-per-ip <num>     Max WebSocket upgrades per IP per minute (default: 120, env: RELAY_MAX_CONN_PER_IP_PER_MIN)
  --max-sockets <num>         Max concurrent WebSocket connections (default: 10000, env: RELAY_MAX_SOCKETS)
  --max-memory-mb <num>       Load-shed RSS watermark in MiB, 0 disables (default: 0, env: RELAY_MAX_MEMORY_MB)
  --admin-host <addr>         Dashboard bind address (default: 127.0.0.1, env: RELAY_ADMIN_HOST)
  --admin-port <num>          Enable dashboard & /metrics on a separate port (env: RELAY_ADMIN_PORT)
  --admin-token <token>       Require token (Basic/Bearer/X-Admin-Token) for dashboard & /metrics (env: RELAY_ADMIN_TOKEN)
  --admin-show-ip             Show live client IPs in the dashboard only, never persisted (env: RELAY_ADMIN_SHOW_IP)
  --stats-file <path>         Optional RRD ring-buffer JSON file for history across restarts (env: RELAY_STATS_FILE)
  -h, --help                  Show this help message
  -v, --version               Show version

Health endpoints:
  GET /health                 Liveness probe (200 OK)
  GET /ready                  Readiness probe (200 ready / 503 overloaded)

Admin dashboard endpoints (when --admin-port is set):
  GET /                       Cacti-style HTML/SVG monitoring dashboard
  GET /api/stats?window=1h    RRD JSON snapshot (1h | 24h | 7d | 30d)
  GET /metrics                Prometheus metrics exposition

Security:
  Terminate TLS in front of this process (Caddy, Nginx, Cloudflare Tunnel, etc.) so
  clients connect over wss://. The relay stores no database, keys, or transcripts.
`;

function parseIntInRange(raw: string, name: string, min: number, max: number): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) throw new Error(`${name} must be an integer between ${min} and ${max}`);
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function parseProxyList(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function parseRelayCliArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): RelayCliConfig {
  let host = env.RELAY_HOST?.trim() || "0.0.0.0";
  let port = parseIntInRange(env.RELAY_PORT ?? env.PORT ?? "8787", "RELAY_PORT", 0, 65_535);
  const trustedProxies: string[] = env.RELAY_TRUSTED_PROXIES ? parseProxyList(env.RELAY_TRUSTED_PROXIES) : [];
  let maxConnectionsPerIpPerMinute = parseIntInRange(
    env.RELAY_MAX_CONN_PER_IP_PER_MIN ?? "120",
    "RELAY_MAX_CONN_PER_IP_PER_MIN",
    1,
    1_000_000,
  );
  let maxTotalSockets = parseIntInRange(env.RELAY_MAX_SOCKETS ?? "10000", "RELAY_MAX_SOCKETS", 1, 1_000_000);
  let maxMemoryMb = parseIntInRange(env.RELAY_MAX_MEMORY_MB ?? "0", "RELAY_MAX_MEMORY_MB", 0, 1_048_576);
  let adminHost = env.RELAY_ADMIN_HOST?.trim() || "127.0.0.1";
  let adminPort: number | null = env.RELAY_ADMIN_PORT?.trim()
    ? parseIntInRange(env.RELAY_ADMIN_PORT, "RELAY_ADMIN_PORT", 0, 65_535)
    : null;
  let adminToken = env.RELAY_ADMIN_TOKEN ?? "";
  let adminShowIp = /^(1|true|yes)$/i.test((env.RELAY_ADMIN_SHOW_IP ?? "").trim());
  let statsFile = env.RELAY_STATS_FILE?.trim() || "";

  const requireValue = (flag: string, i: number): string => {
    const val = argv[i + 1];
    if (val === undefined || val === "") throw new Error(`Missing value for ${flag}`);
    return val;
  };

  const makeConfig = (action: RelayCliConfig["action"]): RelayCliConfig => ({
    action,
    host,
    port,
    trustedProxies: [...new Set(trustedProxies)],
    maxConnectionsPerIpPerMinute,
    maxTotalSockets,
    memoryWatermarkBytes: maxMemoryMb * 1024 * 1024,
    adminHost,
    adminPort,
    adminToken,
    adminShowIp,
    statsFile,
  });

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      return makeConfig("help");
    }
    if (arg === "-v" || arg === "--version") {
      return makeConfig("version");
    }
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined;
    const takeValue = (): string => {
      if (inline !== undefined) {
        if (inline === "") throw new Error(`Missing value for ${flag}`);
        return inline;
      }
      const value = requireValue(flag, i);
      i += 1;
      return value;
    };

    switch (flag) {
      case "--host":
        host = takeValue().trim();
        if (!host) throw new Error("--host cannot be empty");
        break;
      case "--port":
        port = parseIntInRange(takeValue(), "--port", 0, 65_535);
        break;
      case "--trusted-proxy":
      case "--trusted-proxies":
        trustedProxies.push(...parseProxyList(takeValue()));
        break;
      case "--max-conn-per-ip":
        maxConnectionsPerIpPerMinute = parseIntInRange(takeValue(), "--max-conn-per-ip", 1, 1_000_000);
        break;
      case "--max-sockets":
        maxTotalSockets = parseIntInRange(takeValue(), "--max-sockets", 1, 1_000_000);
        break;
      case "--max-memory-mb":
        maxMemoryMb = parseIntInRange(takeValue(), "--max-memory-mb", 0, 1_048_576);
        break;
      case "--admin-host":
        adminHost = takeValue().trim();
        if (!adminHost) throw new Error("--admin-host cannot be empty");
        break;
      case "--admin-port":
        adminPort = parseIntInRange(takeValue(), "--admin-port", 0, 65_535);
        break;
      case "--admin-token":
        adminToken = takeValue();
        break;
      case "--admin-show-ip":
        adminShowIp = true;
        break;
      case "--stats-file":
        statsFile = takeValue().trim();
        if (!statsFile) throw new Error("--stats-file cannot be empty");
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  return makeConfig("serve");
}

export async function runRelayCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  version: string,
  options?: {
    stdout?: (line: string) => void;
    stderr?: (line: string) => void;
    onStarted?: (server: RunningRelayServer) => void;
  },
): Promise<number> {
  const stdout = options?.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const stderr = options?.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));

  let config: RelayCliConfig;
  try {
    config = parseRelayCliArgs(argv, env);
  } catch (err) {
    stderr(`error: ${err instanceof Error ? err.message : String(err)}`);
    stderr("Run `lumenbox-relay --help` for usage.");
    return 1;
  }

  if (config.action === "help") {
    stdout(RELAY_CLI_HELP.trimEnd());
    return 0;
  }
  if (config.action === "version") {
    stdout(version);
    return 0;
  }

  const serverOptions: RelayServerOptions = {
    trustedProxies: config.trustedProxies,
    maxConnectionsPerIpPerMinute: config.maxConnectionsPerIpPerMinute,
    maxTotalSockets: config.maxTotalSockets,
    memoryWatermarkBytes: config.memoryWatermarkBytes,
    ...(config.adminPort !== null
      ? {
          admin: {
            host: config.adminHost,
            port: config.adminPort,
            token: config.adminToken || undefined,
            showIp: config.adminShowIp,
            statsFile: config.statsFile || undefined,
            version,
            onWarn: (message: string) => stderr(`warn: ${message}`),
          },
        }
      : {}),
  };
  const relay = await startRelayServer(config.port, config.host, serverOptions);
  const displayHost = config.host.includes(":") && !config.host.startsWith("[") ? `[${config.host}]` : config.host;
  stdout(`lumenbox-relay ${version} listening on ${relay.url}`);
  stdout(`health: http://${displayHost}:${relay.port}/health | ready: http://${displayHost}:${relay.port}/ready`);
  if (relay.adminUrl) {
    stdout(`dashboard: ${relay.adminUrl}/ | metrics: ${relay.adminUrl}/metrics`);
    if (!isLoopbackHost(config.adminHost) && !config.adminToken) {
      stderr("warn: admin dashboard is bound to a non-loopback address without --admin-token");
    }
  }
  if (!isLoopbackHost(config.host)) {
    stdout("note: terminate TLS in front of this port so remote clients connect via wss://");
  }
  options?.onStarted?.(relay);

  await new Promise<void>((resolve) => {
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      void relay.close().finally(resolve);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}
