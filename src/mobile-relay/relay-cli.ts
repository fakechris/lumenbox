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
  -h, --help                  Show this help message
  -v, --version               Show version

Health endpoints:
  GET /health                 Liveness probe (200 OK)
  GET /ready                  Readiness probe (200 ready / 503 overloaded)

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

  const requireValue = (flag: string, i: number): string => {
    const val = argv[i + 1];
    if (val === undefined || val === "") throw new Error(`Missing value for ${flag}`);
    return val;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      return { action: "help", host, port, trustedProxies, maxConnectionsPerIpPerMinute, maxTotalSockets, memoryWatermarkBytes: maxMemoryMb * 1024 * 1024 };
    }
    if (arg === "-v" || arg === "--version") {
      return { action: "version", host, port, trustedProxies, maxConnectionsPerIpPerMinute, maxTotalSockets, memoryWatermarkBytes: maxMemoryMb * 1024 * 1024 };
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
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  return {
    action: "serve",
    host,
    port,
    trustedProxies: [...new Set(trustedProxies)],
    maxConnectionsPerIpPerMinute,
    maxTotalSockets,
    memoryWatermarkBytes: maxMemoryMb * 1024 * 1024,
  };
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
  };
  const relay = await startRelayServer(config.port, config.host, serverOptions);
  const displayHost = config.host.includes(":") && !config.host.startsWith("[") ? `[${config.host}]` : config.host;
  stdout(`lumenbox-relay ${version} listening on ${relay.url}`);
  stdout(`health: http://${displayHost}:${relay.port}/health | ready: http://${displayHost}:${relay.port}/ready`);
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
