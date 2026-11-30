/**
 * How the box's proxy opens the stream a client asked for: through the relay, from the box itself
 * after judging the address, or to the box's own loopback.
 *
 * Three ways because the box's browser goes through this proxy in every topology (INV-2368), and
 * the address has to be judged where the name is resolved:
 *
 *   - **through the relay**, when one is named: the relay resolves the name on its side, judges every
 *     answer and dials the address it judged (relay.ts). A browser stream says `Class: browser`, so
 *     the relay holds it to `browserDenied` rather than its ordinary rules;
 *   - **directly**, for the browser when no relay is named (a personal Docker box, a Kubernetes pod,
 *     an attached box): the name is resolved here, in the box — where `host.docker.internal`, a
 *     cluster's service names and the pod network mean what they mean to the browser — each answer
 *     is asked of `browserDenied`, and the address asked about is the one dialled, so a second DNS
 *     answer (rebinding) never reaches a socket;
 *   - **the box's own loopback**, for the browser's `localhost` and 127.0.0.0/8: what an agent serves
 *     in its box is its own work and stays reachable, except the ports the box runs itself on
 *     (`refusedLocal`, boxd's list: the daemon, the browsers' debugging ports, the desktops' VNC,
 *     these proxies). Never forwarded to the relay, whose loopback is another machine's.
 *
 * No second classifier: the address rules are `browserDenied` (hard-deny.ts) over `classify()`
 * (address.ts); the relay's rules are the relay's.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { connect as netConnect, isIP, type Socket } from "node:net";
import { plainAddress } from "./address.ts";
import { siteAllows } from "./browser-sites.ts";
import { browserDenied } from "./hard-deny.ts";
import { isLoopbackHost } from "./loopback.ts";
import { decodeResponse, encodeRequest, type StreamRequest } from "./protocol.ts";

/** An open stream and whatever arrived behind its answer; or why it was not opened. */
export type DialResult =
  | { socket: Socket; rest: Buffer }
  | { refused: string; /** A rule refused it, as opposed to a network that failed. */ policy: boolean };

export type Dialer = (request: StreamRequest) => Promise<DialResult>;

export interface DialOptions {
  /** host:port of the relay outside the box; absent means the browser's streams leave from the box. */
  relay?: string;
  /** `browser` holds every stream to `browserDenied`; without it a relay is required. */
  class?: "browser";
  /** Why a port on the box's loopback is not the browser's to open, or undefined when it is. */
  refusedLocal?: (port: number) => string | undefined;
  /** The installation's private sites the browser may open (browser-sites.ts), as boxd holds them now. */
  sites?: () => readonly string[];
  /** Addresses never opened whatever the list says: the sandbox's gateway, the cluster's API server. */
  never?: () => readonly string[];
  lookup?: (host: string) => Promise<readonly { address: string; family: number }[]>;
  /** How an address is dialled; tests stand a public address in for a loopback upstream. */
  dial?: (address: string, port: number) => Socket;
  timeoutMs?: number;
}

const RELAY_TIMEOUT_MS = 20_000;

export function dialerFor(options: DialOptions): Dialer {
  const timeoutMs = options.timeoutMs ?? RELAY_TIMEOUT_MS;
  const dial = options.dial ?? ((address: string, port: number) => netConnect({ host: address, port }));
  const lookup = options.lookup ?? (host => dnsLookup(host, { all: true }));
  if (options.relay !== undefined) splitHostPort(options.relay); // a malformed relay fails at start, not per stream
  return async request => {
    if (options.class === "browser" && isLoopbackHost(request.host, { subdomains: true })) {
      const refused = options.refusedLocal?.(request.port);
      if (refused !== undefined) return { refused: `${request.host}:${request.port} ${refused}`, policy: true };
      // A name is tried on both loopbacks: a dev server bound to `localhost` may be on either.
      const literal = plainAddress(request.host);
      const candidates = isIP(literal) !== 0 ? [literal] : ["127.0.0.1", "::1"];
      return firstOpen(candidates, request.port, dial, timeoutMs);
    }
    const sites = options.sites?.() ?? [];
    if (options.relay !== undefined) {
      // The relay judges where it resolves, so it is handed what could admit this stream: the name if listed, every address and CIDR.
      const relevant = sites.filter(site => site === request.host.toLowerCase() || /[\d:]/.test(site[0] ?? "") || site.includes("/"));
      return throughRelay(options.relay, { ...request, ...(options.class !== undefined ? { class: options.class } : {}), ...(relevant.length > 0 ? { sites: relevant } : {}) }, timeoutMs);
    }
    if (options.class !== "browser") return { refused: "no relay is configured", policy: false };
    // The name first (the host's names, a metadata name, an inside literal): refused without asking DNS.
    const allowance = { allow: (address: string) => siteAllows(request.host, address, sites), never: options.never?.() ?? [] };
    const byName = browserDenied(request.host, [], allowance);
    if (byName !== undefined) return { refused: byName, policy: true };
    const host = plainAddress(request.host);
    let addresses: string[];
    try {
      addresses = isIP(host) !== 0 ? [host] : (await lookup(host)).map(entry => entry.address);
    } catch (error) {
      return { refused: `${request.host} does not resolve (${describe(error)})`, policy: false };
    }
    const first = addresses[0];
    if (first === undefined) return { refused: `${request.host} does not resolve`, policy: false };
    for (const address of addresses) {
      const refused = browserDenied(request.host, [address], allowance);
      if (refused !== undefined) return { refused, policy: true };
    }
    return firstOpen([first], request.port, dial, timeoutMs);
  };
}

async function firstOpen(addresses: readonly string[], port: number, dial: NonNullable<DialOptions["dial"]>, timeoutMs: number): Promise<DialResult> {
  let last = "nothing to dial";
  for (const address of addresses) {
    const opened = await new Promise<DialResult>(resolve => {
      const socket = dial(address, port);
      socket.setTimeout(timeoutMs, () => socket.destroy(new Error("timed out")));
      socket.once("connect", () => { socket.setTimeout(0); resolve({ socket, rest: Buffer.alloc(0) }); });
      socket.once("error", error => { socket.destroy(); resolve({ refused: describe(error), policy: false }); });
    });
    if ("socket" in opened) return opened;
    last = opened.refused;
  }
  return { refused: last, policy: false };
}

function throughRelay(relay: string, request: StreamRequest, timeoutMs: number): Promise<DialResult> {
  const [relayHost, relayPort] = splitHostPort(relay);
  return new Promise(resolve => {
    const socket = netConnect(relayPort, relayHost);
    socket.setNoDelay(true);
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error("relay timed out")));
    let response = Buffer.alloc(0);
    let settled = false;
    const settle = (result: DialResult) => {
      if (settled) return;
      settled = true;
      socket.off("data", onData);
      resolve(result);
    };
    // Typed wide and narrowed here: newer @types/node describe a socket's `data` as `string | Buffer`.
    const onData = (chunk: string | Buffer) => {
      response = Buffer.concat([response, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
      let decoded: ReturnType<typeof decodeResponse>;
      try {
        decoded = decodeResponse(response);
      } catch (error) {
        socket.destroy();
        settle({ refused: describe(error), policy: false });
        return;
      }
      if (decoded === undefined) return;
      socket.setTimeout(0);
      if (!decoded.ok) {
        socket.destroy();
        settle({ refused: decoded.detail, policy: /^(hard-denied|not allowed|unauthorized)/.test(decoded.detail) });
        return;
      }
      // Paused until the caller pipes it, so nothing the destination sends first is lost.
      socket.pause();
      settle({ socket, rest: decoded.rest });
    };
    socket.on("connect", () => socket.write(encodeRequest(request)));
    socket.on("data", onData);
    socket.on("error", error => settle({ refused: `relay error: ${describe(error)}`, policy: false }));
    socket.on("close", () => settle({ refused: "the relay closed the stream", policy: false }));
  });
}

export function splitHostPort(value: string): [string, number] {
  const at = value.lastIndexOf(":");
  if (at <= 0) throw new Error(`Not a host:port: ${JSON.stringify(value)}`);
  const port = Number(value.slice(at + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Not a port in ${JSON.stringify(value)}`);
  }
  return [value.slice(0, at), port];
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
