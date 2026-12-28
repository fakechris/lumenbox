/**
 * Local LAN, Tailscale/MagicDNS, and mDNS (`_lumenbox._tcp`) discovery for personal-mode direct
 * phone connections (`docs/110 §3.1`).
 */

import { execFile, spawn } from "node:child_process";
import { BlockList, isIPv4, isIPv6 } from "node:net";
import { networkInterfaces } from "node:os";
import { isLoopbackHost, isLoopbackPeer } from "../egress/loopback.ts";
import { MDNS_SERVICE_TYPE } from "./pairing.ts";

const privateLanIp = new BlockList();
privateLanIp.addSubnet("10.0.0.0", 8);
privateLanIp.addSubnet("172.16.0.0", 12);
privateLanIp.addSubnet("192.168.0.0", 16);

const tailscaleCgnat = new BlockList();
tailscaleCgnat.addSubnet("100.64.0.0", 10);

const privateIpv6Ula = new BlockList();
privateIpv6Ula.addSubnet("fc00::", 7, "ipv6");

export const DIRECT_WS_PATH = "/direct";

export interface DirectNetwork {
  readonly name: string;
  readonly address: string;
  readonly prefix: number;
  readonly kind?: "lan" | "tailscale";
  readonly magicDns?: string;
  allows(ip: string): boolean;
}

/** Strips IPv4-mapped IPv6 prefix (`::ffff:`) and scope zone (`%en0`). */
export function normalizeRemoteIp(raw: string | undefined): string {
  if (!raw) return "";
  let ip = raw.trim();
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);
  if (ip.toLowerCase().startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (isIPv4(mapped)) return mapped;
  }
  return ip;
}

export function isPrivateLanIpv4(ip: string): boolean {
  const normalized = normalizeRemoteIp(ip);
  return isIPv4(normalized) && privateLanIp.check(normalized);
}

export function isTailscaleIpv4(ip: string): boolean {
  const normalized = normalizeRemoteIp(ip);
  return isIPv4(normalized) && tailscaleCgnat.check(normalized);
}

export function normalizeMagicDnsName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/\.+$/, "").toLowerCase();
  if (!trimmed || trimmed.length > 253) return undefined;
  if (!trimmed.endsWith(".ts.net")) return undefined;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

/**
 * Validates that a direct candidate WebSocket URL points only to a private LAN, Tailscale/MagicDNS,
 * or `.local` target — never a public IP or arbitrary internet domain.
 */
export function isAllowedDirectCandidateUrl(
  raw: string,
  options?: { allowLoopback?: boolean },
): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") return false;
  if (url.username || url.password || url.search || url.hash) return false;
  if (!url.pathname.startsWith("/")) return false;
  const port = url.port ? Number(url.port) : url.protocol === "wss:" ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;

  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return false;
  if (isPrivateLanIpv4(host) || isTailscaleIpv4(host)) return true;
  if (isIPv6(host) && privateIpv6Ula.check(host, "ipv6")) return true;
  if (host.endsWith(".local") && /^[a-z0-9.-]+$/.test(host)) return true;
  if (normalizeMagicDnsName(host) !== undefined) return true;
  if (options?.allowLoopback && (isLoopbackHost(host) || isLoopbackPeer(host))) {
    return true;
  }
  return false;
}

/** Wi-Fi and wired private IPv4 networks (excludes VPNs, Docker bridges, and public IPs). */
export function localNetworks(interfaces = networkInterfaces()): DirectNetwork[] {
  return Object.entries(interfaces).flatMap(([name, addresses]) => {
    if (!/^(?:en\w+|eth\d+|wl\w+)$/.test(name)) return [];
    return (addresses ?? []).flatMap(({ family, internal, address, cidr }) => {
      if (internal || family !== "IPv4" || !privateLanIp.check(address) || !cidr) return [];
      const prefix = Number(cidr.split("/")[1]);
      if (!Number.isInteger(prefix) || prefix < 1 || prefix > 30) return [];
      const peers = new BlockList();
      peers.addSubnet(address, prefix);
      return [{
        name,
        address,
        prefix,
        kind: "lan" as const,
        allows: (ip: string) => {
          const peer = normalizeRemoteIp(ip);
          return isIPv4(peer) && privateLanIp.check(peer) && peers.check(peer);
        },
      }];
    });
  });
}

/** Tailscale CGNAT (`100.64.0.0/10`) interfaces and optional MagicDNS hostname (`*.ts.net`). */
export function tailscaleNetworks(
  interfaces = networkInterfaces(),
  magicDns?: string,
): DirectNetwork[] {
  const normalizedDns = normalizeMagicDnsName(magicDns);
  const found: DirectNetwork[] = [];
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (!/^(?:utun\d+|tailscale\d*|ts\d+)$/.test(name)) continue;
    for (const entry of addresses ?? []) {
      if (entry.internal || entry.family !== "IPv4" || !tailscaleCgnat.check(entry.address)) continue;
      const prefix = entry.cidr ? Number(entry.cidr.split("/")[1]) : 32;
      found.push({
        name,
        address: entry.address,
        prefix: Number.isInteger(prefix) && prefix >= 1 && prefix <= 32 ? prefix : 32,
        kind: "tailscale",
        ...(found.length === 0 && normalizedDns ? { magicDns: normalizedDns } : {}),
        allows: (ip: string) => isTailscaleIpv4(ip),
      });
    }
  }
  return found;
}

/** Best-effort lookup of this machine's Tailscale MagicDNS hostname (`tailscale status --json`). */
export function readTailscaleMagicDns(
  exec: typeof execFile = execFile,
  timeoutMs = 1_500,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      exec("tailscale", ["status", "--json"], { timeout: timeoutMs, maxBuffer: 512 * 1024 }, (err, stdout) => {
        if (err || !stdout) {
          resolve(undefined);
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout)) as {
            BackendState?: unknown;
            Self?: { DNSName?: unknown; Online?: unknown };
          };
          if (parsed.BackendState !== "Running") {
            resolve(undefined);
            return;
          }
          resolve(typeof parsed.Self?.DNSName === "string" ? normalizeMagicDnsName(parsed.Self.DNSName) : undefined);
        } catch {
          resolve(undefined);
        }
      });
    } catch {
      resolve(undefined);
    }
  });
}

/** Builds prioritized direct candidate URLs: LAN IPv4s first, then MagicDNS, then Tailscale IPv4. */
export function buildDirectUrls(networks: readonly DirectNetwork[], port: number, path = DIRECT_WS_PATH): string[] {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return [];
  const seen = new Set<string>();
  const add = (host: string) => {
    const formatted = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    seen.add(`ws://${formatted}:${port}${path}`);
  };
  for (const net of networks) {
    if (net.kind !== "tailscale") add(net.address);
  }
  for (const net of networks) {
    if (net.kind === "tailscale" && net.magicDns) add(net.magicDns);
  }
  for (const net of networks) {
    if (net.kind === "tailscale") add(net.address);
  }
  return [...seen];
}

export interface MdnsAdvertiser {
  stop(): void;
}

export interface MdnsAdvertiserOptions {
  readonly port: number;
  readonly routeId: string;
  readonly instanceName?: string;
  readonly path?: string;
  readonly platform?: NodeJS.Platform;
  readonly spawnProcess?: typeof spawn;
  readonly log?: (line: string) => void;
}

function sanitizeInstanceName(routeId: string, preferred?: string): string {
  const base = (preferred ?? `LumenBox-${routeId.replace(/^host_/, "").slice(0, 8)}`).replace(/[^A-Za-z0-9._ -]/g, "");
  return (base.trim() || "LumenBox").slice(0, 60);
}

/**
 * Publishes `_lumenbox._tcp` on the local network using native OS tooling (`dns-sd` on macOS,
 * `avahi-publish-service` on Linux). Carries only public routing metadata (`v=1`, `route`, `path`)
 * — never `hostPub` or pairing secrets.
 */
export function startMdnsAdvertiser(options: MdnsAdvertiserOptions): MdnsAdvertiser {
  const platform = options.platform ?? process.platform;
  const spawnFn = options.spawnProcess ?? spawn;
  const path = options.path ?? DIRECT_WS_PATH;
  const name = sanitizeInstanceName(options.routeId, options.instanceName);
  const txt = ["v=1", `route=${options.routeId}`, `path=${path}`];

  let cmd: string | undefined;
  let args: string[] | undefined;
  if (platform === "darwin") {
    cmd = "/usr/bin/dns-sd";
    args = ["-R", name, MDNS_SERVICE_TYPE, "local", String(options.port), ...txt];
  } else if (platform === "linux") {
    cmd = "avahi-publish-service";
    args = [name, MDNS_SERVICE_TYPE, String(options.port), ...txt];
  }

  if (!cmd || !args) return { stop() {} };

  let child: ReturnType<typeof spawn> | undefined;
  let stopped = false;
  try {
    child = spawnFn(cmd, args, { stdio: "ignore" });
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (!stopped && err.code !== "ENOENT") {
        options.log?.(`phone mdns: ${err.message}`);
      }
      child = undefined;
    });
    child.unref?.();
  } catch (err) {
    options.log?.(`phone mdns: ${err instanceof Error ? err.message : String(err)}`);
    child = undefined;
  }

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      if (!child) return;
      try {
        child.kill("SIGTERM");
      } catch { /* Already exited. */ }
      child = undefined;
    },
  };
}
