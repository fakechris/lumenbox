/**
 * Whether something is this machine: the one place that decides it (INV-2361, docs/114 §2.6).
 *
 * Several rules rest on it — no token on a loopback bind, `isDirectLocal`, plain `ws://` and
 * `http://` only to this machine, the box's cleartext and sensitive-input exemptions, the egress
 * relay's refusal of the host itself. Seven copies once each answered it a little differently,
 * and a rule is as strong as its weakest copy. Nothing outside this file compares against a
 * loopback spelling; `src/host/architecture-guard.test.ts` keeps it so.
 *
 * Two questions, because they are asked of two different things:
 *
 * - **A peer** (`isLoopbackPeer`) is an address a socket reports, or an IP literal: never a name.
 *   Loopback is 127.0.0.0/8 (RFC 1122 §3.2.1.3: an address in it never appears outside a host),
 *   `::1` (RFC 4291 §2.5.3), and either of those IPv4 addresses in the IPv4-mapped form
 *   (RFC 4291 §2.5.5.2) — dotted `::ffff:127.0.0.1`, as a dual-stack socket reports it, or hex
 *   `::ffff:7f00:1`, as the URL parser writes it. `0.0.0.0` and `::` are "unspecified", not
 *   loopback: bound, they mean every interface. Private ranges (RFC 1918, fc00::/7) are other
 *   machines.
 * - **A host** (`isLoopbackHost`) is a hostname or a URL's `hostname`: any loopback literal above,
 *   bracketed or not, or the name `localhost` in any case. Not a host with a port, not a name with
 *   `localhost` inside it (`localhost.evil.com`), not the absolute `localhost.`: that one may not
 *   be in the hosts file, and then the system resolver asks DNS.
 *
 *   Names under `localhost` (`foo.localhost`) are loopback by RFC 6761 §6.3, but only a resolver
 *   that implements it says so, and that section is a SHOULD: Node's `getaddrinfo` passes such a
 *   name to the hosts file and then DNS, which may answer anything. Chromium answers them itself,
 *   so `subdomains: true` is for a name a browser resolves (the box's pages) — or for a refusal,
 *   where counting more names as this machine only refuses more.
 */

import { BlockList, isIP } from "node:net";

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

/** Whether an IP address — a socket's `remoteAddress`, a bind address, a literal — is this machine's loopback. */
export function isLoopbackPeer(address: string | undefined): boolean {
  if (typeof address !== "string") return false;
  const family = isIP(address);
  if (family === 0) return false;
  // BlockList reads an IPv4-mapped IPv6 address (either spelling) against the IPv4 subnet.
  return LOOPBACK.check(address, family === 6 ? "ipv6" : "ipv4");
}

export interface LoopbackHostOptions {
  /** Count `*.localhost` as loopback: only for a name a browser resolves, or for a refusal. */
  subdomains?: boolean;
}

/** Whether a hostname, or a URL's `hostname`, names this machine's loopback. */
export function isLoopbackHost(host: string | undefined, options: LoopbackHostOptions = {}): boolean {
  if (typeof host !== "string") return false;
  const bracketed = /^\[(.*)\]$/.exec(host);
  if (bracketed !== null) return isIP(bracketed[1]!) === 6 && isLoopbackPeer(bracketed[1]);
  if (isIP(host) !== 0) return isLoopbackPeer(host);
  const name = host.toLowerCase();
  if (name === "localhost") return true;
  return options.subdomains === true && /^(?:[a-z0-9_-]+\.)+localhost$/.test(name);
}
