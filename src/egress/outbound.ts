/**
 * The host's one guarded HTTP request to an address somebody else named (INV-2807).
 *
 * A remote MCP server's URL is typed by a person — a member, in an organisation — and the host
 * then sends requests there, with that person's token, from a machine that can reach its own
 * loopback (the web UI, boxd), the cloud metadata service and the LAN. So the request is judged
 * the way the box's browser proxy judges a stream (dial.ts), with the same rules:
 *
 *   - the name and every address it resolves to are asked of `browserDenied` (hard-deny.ts) with no
 *     allowance: loopback, link-local and metadata, private, carrier, ULA, unspecified, multicast,
 *     the host's bridge names, the cluster API, and every IPv6 spelling that carries one of those
 *     (mapped, NAT64, 6to4, Teredo — address.ts);
 *   - the name is resolved **once**, and the socket is opened to the address that was judged, with
 *     the original name kept for the Host header and for TLS (SNI and the certificate check). A
 *     second DNS answer — rebinding — never reaches a socket, because there is no second query;
 *   - redirects are not followed by anything but this loop: each hop is a new request, judged
 *     again; a hop to another origin carries no credential (only the headers in `CARRIED` survive
 *     it), and https never redirects down to http;
 *   - the body is capped, and nothing here puts a remote body into an error message.
 *
 * 198.18.0.0/15 (benchmarking, RFC 2544) is refused when the URL names it literally — nothing real
 * lives there — and allowed as a name's answer, the same as the web reader (address.ts): fake-IP
 * proxies (Clash, Surge) answer every public name from that range, and refusing it would turn
 * remote MCP off for everybody behind one. What such a proxy then dials is decided by its own rules.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { ClientRequest, type IncomingMessage } from "node:http";
import { connect as netConnect, isIP } from "node:net";
import type { Duplex } from "node:stream";
import { connect as tlsConnect } from "node:tls";
import { plainAddress } from "./address.ts";
import { browserDenied } from "./hard-deny.ts";

/** Where a judged request is opened: the address that was judged, and the name it was for. */
export interface DialTarget {
  address: string;
  port: number;
  tls: boolean;
  /** The URL's host name, for SNI and the certificate check; absent for an IP literal. */
  servername?: string;
}

export interface OutboundDeps {
  /** Every address a name resolves to. Tests answer differently on each call to stand in for rebinding. */
  lookup?: (host: string) => Promise<readonly string[]>;
  /** How a judged address is opened; tests point it at a local server while recording what was dialled. */
  dial?: (target: DialTarget) => Duplex;
}

export interface OutboundRequest {
  method: "GET" | "POST" | "DELETE";
  headers?: Readonly<Record<string, string>>;
  body?: string;
  timeoutMs: number;
  /** Bytes of body read before the request fails; default 4 MB. */
  maxBytes?: number;
}

export interface OutboundResponse {
  status: number;
  /** Where the answer came from, after any redirects. */
  url: string;
  headers: Headers;
  text(): string;
}

/** A request that was not sent, or not finished. `policy` is true when a rule refused it rather than the network failing. */
export class OutboundRefused extends Error {
  constructor(
    message: string,
    readonly policy: boolean
  ) {
    super(message);
  }
}

const MAX_REDIRECTS = 5;
const DEFAULT_MAX_BYTES = 4_000_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** The only request headers that survive a hop to another origin: nothing here identifies anybody. */
const CARRIED = new Set(["accept", "content-type", "user-agent", "mcp-protocol-version"]);

async function resolveAll(host: string): Promise<readonly string[]> {
  return (await dnsLookup(host, { all: true, verbatim: true })).map(entry => entry.address);
}

function defaultDial(target: DialTarget): Duplex {
  if (!target.tls) return netConnect({ host: target.address, port: target.port });
  return tlsConnect({ host: target.address, port: target.port, ALPNProtocols: ["http/1.1"], ...(target.servername !== undefined ? { servername: target.servername } : {}) });
}

function benchmarking(address: string): boolean {
  const match = /^198\.(\d+)\./.exec(address);
  return match !== null && (Number(match[1]) === 18 || Number(match[1]) === 19);
}

/** Judges a URL's host and opens a socket to the one address that was judged. */
async function openJudged(target: URL, deps: OutboundDeps): Promise<Duplex> {
  if (target.protocol !== "http:" && target.protocol !== "https:") throw new OutboundRefused(`${target.protocol} is not http or https`, true);
  const host = plainAddress(target.hostname);
  const literal = isIP(host) !== 0;
  const byName = browserDenied(target.hostname, []);
  if (byName !== undefined) throw new OutboundRefused(byName, true);
  if (literal && benchmarking(host)) throw new OutboundRefused(`${host} is a benchmarking address, not a server`, true);
  let addresses: readonly string[];
  try {
    addresses = literal ? [host] : await (deps.lookup ?? resolveAll)(host);
  } catch {
    throw new OutboundRefused(`${target.hostname} does not resolve`, false);
  }
  if (addresses.length === 0) throw new OutboundRefused(`${target.hostname} does not resolve`, false);
  for (const address of addresses) {
    const refused = browserDenied(target.hostname, [address]);
    if (refused !== undefined) throw new OutboundRefused(refused, true);
  }
  const tls = target.protocol === "https:";
  return (deps.dial ?? defaultDial)({
    address: plainAddress(addresses[0]!),
    port: Number(target.port || (tls ? 443 : 80)),
    tls,
    ...(literal ? {} : { servername: target.hostname }),
  });
}

function once(target: URL, method: string, request: OutboundRequest, headers: Record<string, string>, body: string | undefined, socket: Duplex, deadline: AbortSignal): Promise<{ response: IncomingMessage; body: Buffer }> {
  const maxBytes = request.maxBytes ?? DEFAULT_MAX_BYTES;
  return new Promise((resolve, reject) => {
    const call = new ClientRequest({
      method,
      // No `host`: the socket is already open to the judged address (the socket layer is where reachability is decided), and the name travels in the Host header.
      path: `${target.pathname}${target.search}`,
      headers: { ...headers, host: target.host, "accept-encoding": "identity", ...(body !== undefined ? { "content-length": String(Buffer.byteLength(body)) } : {}) },
      createConnection: () => socket as never,
      signal: deadline,
    });
    let settled = false;
    const fail = (error: OutboundRefused) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error);
    };
    call.on("error", error => {
      fail(deadline.aborted ? new OutboundRefused(`${target.host} did not answer in time`, false) : new OutboundRefused(`${target.host}: ${error.message}`, false));
    });
    call.on("response", response => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) fail(new OutboundRefused(`${target.host} answered with more than ${maxBytes} bytes`, true));
        else chunks.push(chunk);
      });
      response.on("end", () => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve({ response, body: Buffer.concat(chunks) });
      });
      response.on("error", () => fail(new OutboundRefused(`${target.host} closed the answer early`, false)));
    });
    call.end(body);
  });
}

/**
 * One request to a URL somebody named, redirects followed by hand and each hop judged again.
 * Throws `OutboundRefused`; never puts the remote body in the message.
 */
export async function guardedFetch(url: string, request: OutboundRequest, deps: OutboundDeps = {}): Promise<OutboundResponse> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new OutboundRefused("not a URL", true);
  }
  const deadline = AbortSignal.timeout(request.timeoutMs);
  let headers: Record<string, string> = Object.fromEntries(Object.entries(request.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
  let body = request.body;
  let method: string = request.method;
  for (let hop = 0; ; hop++) {
    const socket = await openJudged(target, deps);
    const { response, body: received } = await once(target, method, request, headers, body, socket, deadline);
    const status = response.statusCode ?? 0;
    const location = response.headers.location;
    if (!REDIRECTS.has(status) || location === undefined) {
      const answer = new Headers();
      for (const [name, value] of Object.entries(response.headers)) {
        if (value !== undefined) answer.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      return { status, url: target.toString(), headers: answer, text: () => received.toString("utf8") };
    }
    if (hop >= MAX_REDIRECTS) throw new OutboundRefused(`more than ${MAX_REDIRECTS} redirects`, true);
    let next: URL;
    try {
      next = new URL(location, target);
    } catch {
      throw new OutboundRefused("a redirect to something that is not a URL", true);
    }
    if (target.protocol === "https:" && next.protocol !== "https:") throw new OutboundRefused("a redirect from https down to http", true);
    if (next.origin !== target.origin) headers = Object.fromEntries(Object.entries(headers).filter(([name]) => CARRIED.has(name)));
    if (status === 303 || ((status === 301 || status === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
      delete headers["content-type"];
    }
    target = next;
  }
}
