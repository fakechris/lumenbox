/**
 * What no allow list can switch on (INV-1224, after SPACE's gateway order: platform hard
 * refusals first, then explicit deny, then explicit allow, then the default).
 *
 * Two targets are refused before any list is consulted, because a list is an operator's
 * convenience and these are not conveniences:
 *
 *   - **cloud metadata**: 169.254.0.0/16 (AWS, Azure, Alibaba, Tencent IMDS), `fd00:ec2::254`,
 *     `metadata.google.internal` and `metadata` — on a cloud VM a request there returns the
 *     instance's own credentials to whatever asked;
 *   - **the host itself**: loopback, the bridge's names for the host (`host.docker.internal`,
 *     `host.lima.internal`, `gateway.docker.internal`), except the ports that are channels on
 *     purpose — the web port (the MCP face and the model relay live behind it) and the egress
 *     relay's own port, which the operator names.
 *
 * This decides for traffic that comes through the egress relay. Traffic the box sends directly
 * (not through the proxy) is not decided here; docs/06 §9 says what each platform lets through.
 */

import { isIP } from "node:net";
import { classifyAddress, forbiddenAddress, plainAddress } from "./address.ts";
import { isLoopbackHost } from "./loopback.ts";

const METADATA_NAMES = new Set(["metadata.google.internal", "metadata", "instance-data", "fd00:ec2::254", "[fd00:ec2::254]"]);
/** The host's names that are not loopback; loopback itself, `*.localhost` included because counting more only refuses more, is loopback.ts's. */
const HOST_NAMES = new Set(["host.docker.internal", "host.lima.internal", "gateway.docker.internal", "docker.for.mac.localhost", "0.0.0.0", "::", "[::]"]);

function linkLocalV4(host: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  return match !== null && Number(match[1]) === 169 && Number(match[2]) === 254;
}

export interface HardDenyOptions {
  /** Host ports that are channels on purpose: the web port and the egress relay's own port. */
  channelPorts: readonly number[];
}

/** The reason this target is refused outright, or undefined when the allow list may decide. */
export function hardDenied(host: string, port: number, options: HardDenyOptions): string | undefined {
  const name = host.trim().toLowerCase().replace(/\.$/, "");
  if (linkLocalV4(name) || METADATA_NAMES.has(name)) return "cloud metadata address";
  if (isLoopbackHost(name, { subdomains: true }) || HOST_NAMES.has(name)) {
    if (options.channelPorts.includes(port)) return undefined;
    return `host port ${port} is not an explicit channel (channels: ${options.channelPorts.join(", ") || "none"})`;
  }
  return undefined;
}

/**
 * The same two refusals for an address a name *resolved to* (INV-1343). `hardDenied` reads the
 * host the box named; an allow-listed name whose DNS answer is 169.254.169.254 or 127.0.0.1
 * got past it, so the relay asks this about every answer before it dials one.
 */
export function hardDeniedAddress(address: string, port: number, options: HardDenyOptions): string | undefined {
  const plain = plainAddress(address);
  const kind = classifyAddress(plain);
  if (kind === "link-local" || METADATA_NAMES.has(plain)) return "cloud metadata address";
  if (kind === "loopback" || kind === "unspecified") {
    if (options.channelPorts.includes(port)) return undefined;
    return `host port ${port} is not an explicit channel (channels: ${options.channelPorts.join(", ") || "none"})`;
  }
  return undefined;
}

/**
 * The browser's class (INV-2368): what a page can make the box's browser open, which is wider than
 * what an agent's command needs and harder to see, because a redirect, a subresource, a script's
 * fetch or WebSocket and a link the agent clicks all arrive here as one more stream. Stricter than
 * the two refusals above: every inside address `forbiddenAddress` names (loopback, private,
 * link-local, carrier, unspecified, multicast, malformed), and the host's names on every port —
 * the browser has no channel on the host to use. One exception, and only for the operator's own
 * words: a host an allow list names explicitly (`named`, not `*` and not an empty list) may be a
 * private or carrier address, so a deployment that lets the browser open its intranet says which.
 * Never loopback, link-local or a metadata address, named or not.
 *
 * Asked of the host the page named (an IP literal is its own answer) and of every address a name
 * resolved to, by whatever resolves it: the relay on its side, the box's browser proxy on the
 * box's (`src/egress/dial.ts`). The caller dials the address it asked about.
 */
export function browserDenied(host: string, addresses: readonly string[], named: boolean): string | undefined {
  const name = host.trim().toLowerCase().replace(/\.$/, "");
  if (METADATA_NAMES.has(name) && isIP(plainAddress(name)) === 0) return `${host} is a cloud metadata address`;
  if (isLoopbackHost(name, { subdomains: true }) || HOST_NAMES.has(name)) return `${host} is the machine the box runs on`;
  const literal = isIP(plainAddress(name)) !== 0 ? plainAddress(name) : undefined;
  for (const address of literal !== undefined ? [literal, ...addresses] : addresses) {
    const plain = plainAddress(address);
    const reason = METADATA_NAMES.has(plain) ? "is a cloud metadata address" : forbiddenAddress(plain);
    if (reason === undefined) continue;
    const kind = classifyAddress(plain);
    if (named && !METADATA_NAMES.has(plain) && (kind === "private" || kind === "carrier")) continue;
    return plain === literal ? `${plain} ${reason}` : `${host} resolves to ${plain}, which ${reason}`;
  }
  return undefined;
}
