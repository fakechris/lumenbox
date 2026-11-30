/**
 * The private sites the sandbox's browser may open (INV-2368): an Admin's list, per installation,
 * Settings → Sandboxes. Empty by default, and then the browser opens no private-network address.
 *
 * An entry is an exact host name (`intranet.example.com`, no wildcard), an address (`10.20.0.5`,
 * `fd12::5`) or a CIDR (`10.20.0.0/16`). What it lets through is decided per stream, where the name
 * resolves (`browserDenied`, hard-deny.ts): a listed name for whatever private addresses it resolves
 * to *at that moment* — the address is still pinned for the stream, so rebinding gains nothing — and a
 * listed address or CIDR for the addresses in it.
 *
 * Never allowable, whatever the list says, because `browserDenied` asks first and the list is only
 * consulted for a private or carrier-internal address: loopback, link-local (169.254.0.0/16, the
 * cloud metadata service, `fd00:ec2::254`), unspecified and multicast addresses in every spelling,
 * the host's names (`host.docker.internal` and kin), the sandbox's gateway and the cluster's API
 * server (`never`, from boxd), and the sandbox's own control ports. Entries that could only ever
 * name those are refused here, so the page says so at once; a CIDR that merely contains one (even
 * `0.0.0.0/0`) is kept, and the part inside a never-range stays refused.
 */

import { BlockList, isIP } from "node:net";
import { classifyAddress, plainAddress } from "./address.ts";
import { neverOpenedName } from "./hard-deny.ts";

/** At most this many: the list rides each browser stream's preamble to a relay (protocol.ts). */
export const MAX_BROWSER_SITES = 64;

/** Ranges no entry may lie inside, as CIDRs: they never mean another machine on the LAN. */
export const NEVER_RANGES = ["0.0.0.0/8", "127.0.0.0/8", "169.254.0.0/16", "224.0.0.0/3", "::/128", "::1/128", "fe80::/10", "ff00::/8", "fd00:ec2::254/128"];

const NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

export type SiteEntry = { ok: true; entry: string } | { ok: false; reason: "not-a-site" | "never" };

interface Cidr { address: string; prefix: number; family: 4 | 6 }

function parseCidr(value: string): Cidr | undefined {
  const [address = "", prefixText, extra] = value.split("/");
  if (extra !== undefined) return undefined;
  const family = isIP(address);
  if (family === 0) return undefined;
  const max = family === 4 ? 32 : 128;
  const prefix = prefixText === undefined ? max : Number(prefixText);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max || (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText))) return undefined;
  return { address, prefix, family: family as 4 | 6 };
}

function bits(address: string, family: 4 | 6): bigint {
  if (family === 4) return address.split(".").reduce((sum, part) => (sum << 8n) + BigInt(Number(part)), 0n);
  const halves = address.split("::");
  const groups = (part: string | undefined) => (part ? part.split(":") : []);
  const head = groups(halves[0]), tail = groups(halves[1]);
  const all = [...head, ...new Array<string>(8 - head.length - tail.length).fill("0"), ...tail];
  return all.reduce((sum, group) => (sum << 16n) + BigInt(Number.parseInt(group, 16)), 0n);
}

function text(value: bigint, family: 4 | 6): string {
  if (family === 4) return [24n, 16n, 8n, 0n].map(shift => String((value >> shift) & 255n)).join(".");
  const groups = [112n, 96n, 80n, 64n, 48n, 32n, 16n, 0n].map(shift => ((value >> shift) & 0xffffn).toString(16));
  return plainAddress(groups.join(":"));
}

/** The network a CIDR names, with its host bits cleared: what a NetworkPolicy's `ipBlock` accepts. */
function network(cidr: Cidr): string {
  const width = cidr.family === 4 ? 32n : 128n;
  const mask = ((1n << width) - 1n) ^ ((1n << (width - BigInt(cidr.prefix))) - 1n);
  return `${text(bits(cidr.address, cidr.family) & mask, cidr.family)}/${cidr.prefix}`;
}

/** Whether `inner` lies wholly inside `outer`. CIDRs nest or are disjoint, so this is the only overlap there is. */
function within(inner: Cidr, outer: Cidr): boolean {
  if (inner.family !== outer.family || inner.prefix < outer.prefix) return false;
  const list = new BlockList();
  list.addSubnet(outer.address, outer.prefix, outer.family === 4 ? "ipv4" : "ipv6");
  return list.check(inner.address, inner.family === 4 ? "ipv4" : "ipv6");
}

const NEVER = NEVER_RANGES.map(range => parseCidr(range)!);

/** One entry as the list keeps it, or why it cannot be one. */
export function browserSiteEntry(raw: string): SiteEntry {
  const value = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "").replace(/^\[([^\]]+)\]$/, "$1").replace(/\.$/, "");
  if (value === "" || value.length > 100) return { ok: false, reason: "not-a-site" };
  const cidr = parseCidr(value);
  if (cidr !== undefined) {
    if (NEVER.some(range => within(cidr, range))) return { ok: false, reason: "never" };
    // A single address that carries an inside IPv4 address of a never kind (mapped, NAT64…) is one too.
    if (cidr.prefix === (cidr.family === 4 ? 32 : 128) && ["loopback", "link-local", "unspecified", "multicast", "malformed"].includes(classifyAddress(cidr.address))) return { ok: false, reason: "never" };
    return { ok: true, entry: cidr.prefix === (cidr.family === 4 ? 32 : 128) ? plainAddress(cidr.address) : network(cidr) };
  }
  if (value.includes("/")) return { ok: false, reason: "not-a-site" };
  // A name whose last label is a number is an address to a URL parser (`7` is 0.0.0.7), never a name.
  if (!NAME.test(value) || isIP(value) !== 0 || /(^|\.)\d+$/.test(value)) return { ok: false, reason: "not-a-site" };
  if (neverOpenedName(value)) return { ok: false, reason: "never" };
  return { ok: true, entry: value };
}

/** The list cleaned: valid entries, once each, at most `MAX_BROWSER_SITES`; anything else dropped. */
export function browserSites(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const kept = raw.map(entry => browserSiteEntry(String(entry))).flatMap(entry => (entry.ok ? [entry.entry] : []));
  return [...new Set(kept)].slice(0, MAX_BROWSER_SITES);
}

/** Whether the list lets `host` reach `address`: a listed name for any address it resolved to, a listed address or CIDR for the addresses in it. */
export function siteAllows(host: string, address: string, sites: readonly string[]): boolean {
  if (sites.length === 0) return false;
  const name = host.trim().toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  const plain = plainAddress(address);
  const family = isIP(plain);
  for (const site of sites) {
    if (site === name) return true;
    const cidr = parseCidr(site);
    if (cidr === undefined || family === 0) continue;
    const list = new BlockList();
    list.addSubnet(cidr.address, cidr.prefix, cidr.family === 4 ? "ipv4" : "ipv6");
    // BlockList reads an IPv4-mapped IPv6 address against the IPv4 subnet, so either spelling matches.
    if (list.check(plain, family === 4 ? "ipv4" : "ipv6")) return true;
  }
  return false;
}

/** The entries a NetworkPolicy can carry (addresses and CIDRs, as CIDRs), each with the never-ranges inside it excepted. */
export function policyBlocks(sites: readonly string[]): { cidr: string; except?: string[] }[] {
  return sites.flatMap(site => {
    const cidr = parseCidr(site);
    if (cidr === undefined) return [];
    const whole = network(cidr);
    const except = NEVER.filter(range => within(range, cidr) && network(range) !== whole).map(network);
    return [{ cidr: whole, ...(except.length > 0 ? { except } : {}) }];
  });
}
