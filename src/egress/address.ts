/**
 * What an IP address *is*, shared by the host's own fetches (src/host/web.ts) and the egress
 * relay (relay.ts, INV-1343). One classification, three policies on top of it: the host's web
 * reader refuses everything inside, the relay refuses only what INV-1224 names (cloud metadata
 * and the host itself) because a box reaching the user's LAN is the relay's reason to exist, and
 * the box's browser — wherever its names are resolved, relay or box — refuses everything inside
 * but a private address an operator named (`browserDenied`, hard-deny.ts, INV-2368).
 *
 * An IPv6 address is read as its sixteen bytes, never as a string with a prefix cut off
 * (INV-2363: `::ffff:7f00:1`, the URL parser's spelling of `::ffff:127.0.0.1`, kept its hex tail
 * after the cut and was taken for a public address). An IPv6 address that carries an IPv4 one is
 * classified as that IPv4 address when it is inside, in every form a socket or a translator turns
 * back into IPv4:
 *
 *   - IPv4-mapped `::ffff:0:0/96` (RFC 4291 §2.5.5.2): it *is* the IPv4 address to a dual-stack socket;
 *   - IPv4-translated `::ffff:0:0:0/96` (RFC 2765) and the deprecated IPv4-compatible `::/96`
 *     (RFC 4291 §2.5.5.1), except `::` and `::1`, which are addresses of their own;
 *   - NAT64 `64:ff9b::/96` (RFC 6052): a NAT64 gateway dials the IPv4 address on its side;
 *   - 6to4 `2002::/16` (RFC 3056) and Teredo `2001::/32` (RFC 4380, server and XOR-ed client):
 *     a relay delivers to the IPv4 address inside.
 *
 * The local-use NAT64 prefix `64:ff9b:1::/48` (RFC 8215) embeds at an operator's chosen length,
 * so it is private as a whole. Anything Node does not read as an address is "malformed", which
 * the web reader refuses: an unknown spelling fails closed.
 */

import { isIP } from "node:net";
import { isLoopbackPeer } from "./loopback.ts";

export type AddressClass =
  | "loopback"
  | "unspecified"
  | "private"
  | "link-local"
  | "carrier"
  | "multicast"
  | "malformed"
  | "public";

/** Without brackets, a zone (`%eth0`) or surrounding space, lowercased. */
function bare(ip: string): string {
  return ip.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
}

/** The sixteen bytes of an address Node reads as IPv6. */
function ipv6Bytes(ip: string): number[] {
  const halves = ip.split("::");
  const bytesOf = (part: string | undefined): number[] =>
    part === undefined || part === ""
      ? []
      : part.split(":").flatMap(group => {
          if (group.includes(".")) return group.split(".").map(Number);
          const value = Number.parseInt(group, 16);
          return [value >> 8, value & 0xff];
        });
  const head = bytesOf(halves[0]);
  const tail = bytesOf(halves[1]);
  return [...head, ...new Array<number>(16 - head.length - tail.length).fill(0), ...tail];
}

/** The IPv4 addresses an IPv6 address carries, in the forms listed at the top of this file. */
function carriedIpv4(bytes: number[]): string[] {
  const at = (from: number, xor = 0) => bytes.slice(from, from + 4).map(byte => byte ^ xor).join(".");
  const zero = (from: number, to: number) => bytes.slice(from, to).every(byte => byte === 0);
  const word = (index: number) => (bytes[index * 2]! << 8) | bytes[index * 2 + 1]!;
  if (zero(0, 10) && word(5) === 0xffff) return [at(12)]; // mapped
  if (zero(0, 8) && word(4) === 0xffff && word(5) === 0) return [at(12)]; // translated
  if (zero(0, 12)) return zero(12, 15) && bytes[15]! <= 1 ? [] : [at(12)]; // compatible, but not :: or ::1
  if (word(0) === 0x64 && word(1) === 0xff9b && zero(4, 12)) return [at(12)]; // NAT64
  if (word(0) === 0x2002) return [at(2)]; // 6to4
  if (word(0) === 0x2001 && word(1) === 0) return [at(12, 0xff), at(4)]; // Teredo: client, then server
  return [];
}

function classifyIpv4(ip: string): AddressClass {
  const [a, b] = ip.split(".").map(Number) as [number, number, number, number];
  if (a === 127) return "loopback";
  if (a === 0) return "unspecified";
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "private";
  if (a === 169 && b === 254) return "link-local";
  if (a === 100 && b >= 64 && b <= 127) return "carrier";
  // 198.18/15 is left public on purpose: transparent proxies (Clash, Surge, WARP) hand it
  // back for *public* names, and it fronts no private network and no metadata service.
  if (a >= 224) return "multicast";
  return "public";
}

/** The class, and the IPv4 address that decided it when one did. */
function classify(ip: string): { kind: AddressClass; ipv4?: string } {
  const plain = bare(ip);
  const family = isIP(plain);
  if (family === 4) return { kind: classifyIpv4(plain), ipv4: plain };
  if (family !== 6) return { kind: "malformed" };
  const bytes = ipv6Bytes(plain);
  for (const ipv4 of carriedIpv4(bytes)) {
    const kind = classifyIpv4(ipv4);
    if (kind !== "public") return { kind, ipv4 };
  }
  if (isLoopbackPeer(plain)) return { kind: "loopback" };
  if (bytes.every(byte => byte === 0)) return { kind: "unspecified" };
  const head = (bytes[0]! << 8) | bytes[1]!;
  if ((head & 0xfe00) === 0xfc00) return { kind: "private" }; // fc00::/7 unique local
  if (head === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytes[4] === 0 && bytes[5] === 1) return { kind: "private" }; // 64:ff9b:1::/48
  if ((head & 0xffc0) === 0xfe80) return { kind: "link-local" }; // fe80::/10
  if ((head & 0xff00) === 0xff00) return { kind: "multicast" };
  return { kind: "public" };
}

/**
 * One spelling per address, so a set of addresses can be asked about any spelling of one:
 * an IPv4-mapped address as its dotted IPv4, any other IPv6 address in the URL parser's
 * compressed form (RFC 5952), anything else lowercased without brackets.
 */
export function plainAddress(ip: string): string {
  const plain = bare(ip);
  if (isIP(plain) !== 6) return plain;
  const bytes = ipv6Bytes(plain);
  if (bytes.slice(0, 10).every(byte => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) return bytes.slice(12).join(".");
  return new URL(`http://[${plain}]/`).hostname.slice(1, -1);
}

function isBenchmarkingIpv4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number) as [number, number, number, number];
  return a === 198 && (b === 18 || b === 19);
}

/** Whether an IP literal (IPv4 or any IPv6 form carrying IPv4) falls in 198.18.0.0/15 (RFC 2544 benchmarking). */
export function isBenchmarkingAddress(ip: string): boolean {
  const plain = bare(ip);
  const family = isIP(plain);
  if (family === 4) return isBenchmarkingIpv4(plain);
  if (family !== 6) return false;
  return carriedIpv4(ipv6Bytes(plain)).some(isBenchmarkingIpv4);
}

export function classifyAddress(ip: string): AddressClass {
  return classify(ip).kind;
}

/**
 * Whether an IP is one the host's web reader must not reach, and why.
 *
 * Deny-listed rather than allow-listed because the public internet is not enumerable.
 * The list is the addresses that mean "somewhere inside", in both families.
 */
export function forbiddenAddress(ip: string): string | undefined {
  const { kind, ipv4 } = classify(ip);
  switch (kind) {
    case "malformed":
      return "is not an address this understands";
    case "loopback":
      return "is this machine";
    case "private":
      return "is a private network";
    // Where cloud instances keep their credentials. The single most valuable address an
    // injected instruction can name, and the reason this check exists at all.
    case "link-local":
      return ipv4 !== undefined ? "is link-local, where cloud instances keep their credentials" : "is link-local";
    case "unspecified":
      return "is unspecified";
    case "carrier":
      return "is carrier-internal";
    case "multicast":
      return ipv4 !== undefined ? "is multicast or reserved" : "is multicast";
    default:
      return undefined;
  }
}
