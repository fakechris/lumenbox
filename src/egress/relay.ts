/**
 * The relay outside the box.
 *
 * Accepts streams from the box's proxy and opens each one from here, so the agent's browsing
 * leaves from this machine's network rather than from wherever the box runs. That is the whole
 * feature: a datacentre address gets blocked, geofenced or served a different page, and
 * anything on the user's own network is otherwise unreachable from a box.
 *
 * It refuses to start without a token. A relay with no token is an open proxy on whatever
 * network it can reach, which is worth failing loudly over rather than defaulting to.
 *
 * Deliberately not a general proxy: it speaks one small protocol, forwards bytes, and applies
 * whatever restrictions it was given. It never parses the traffic.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { createServer, connect as netConnect, isIP, type Server, type Socket } from "node:net";
import { siteAllows } from "./browser-sites.ts";
import { browserDenied, hardDenied, hardDeniedAddress } from "./hard-deny.ts";
import { decodeCall } from "./call.ts";
import {
  EgressProtocolError,
  decodeRequest,
  encodeResponse,
  type StreamRequest,
} from "./protocol.ts";

export interface RelayOptions {
  token: string;
  port?: number;
  /** Loopback by default: a relay on a routable address is reachable by more than the box. */
  host?: string;
  /**
   * Destinations the relay will open. Empty means anywhere.
   *
   * Here because the relay's reason to exist is reaching the user's network, and "the user's
   * network" is exactly what an agent should not be able to sweep. A deployment that only
   * wants public egress sets this to what it means.
   */
  allow?: readonly string[];
  /**
   * Per box (INV-423, docs/50 G4): each box authenticates with its own token, and its
   * allow list is the union of the global one above and what its bundles grant. A stream
   * whose token names no box is refused, unless it carries the relay's own `token` —
   * which stays valid so a relay started the old way keeps working.
   */
  boxes?: readonly RelayBox[];
  /** Every decision, allowed or not, for the network event log (INV-432). */
  onEvent?: (event: NetworkEvent) => void;
  /**
   * Host ports that are channels on purpose (INV-1224): the web port behind which the MCP
   * face and the model relay live, and this relay's own. Everything else on the host, and
   * every cloud metadata address, is refused before any allow list is read.
   */
  channelPorts?: readonly number[];
  /**
   * How a name becomes addresses (INV-1343). The relay dials the address it checked, never the
   * name, so a second DNS answer cannot undo the check. Tests hand in a fake; the default is
   * the system resolver with every answer.
   */
  lookup?: (host: string) => Promise<readonly { address: string; family: number }[]>;
  /** How a checked address is dialled. Tests stand a public address in for a loopback upstream; the default is `net.connect`. */
  dial?: (address: string, port: number, family: number) => Socket;
  log?: (line: string) => void;
}

const systemLookup: NonNullable<RelayOptions["lookup"]> = host => dnsLookup(host, { all: true });

/** The addresses a host stands for: itself when it is already one, else what the resolver says. */
async function resolve(host: string, lookup: NonNullable<RelayOptions["lookup"]>) {
  const family = isIP(host);
  return family !== 0 ? [{ address: host, family }] : lookup(host);
}

export interface RelayBox {
  name: string;
  token: string;
  /** Hosts this box may reach beyond the global list. Empty adds nothing. */
  allow?: readonly string[];
}

/** One decision the relay made: who asked, for what, and what it said. */
export interface NetworkEvent {
  at: string;
  /** The box name, or `relay` for a stream carrying the relay's own token. */
  box: string;
  host: string;
  port: number;
  allowed: boolean;
  /** Why it was refused, when it was. `hard-denied` is a target no list could allow (hard-deny.ts). */
  reason?: "unauthorized" | "not allowed" | "hard-denied" | "unresolved";
  /** For a hard denial: which rule. */
  detail?: string;
  /**
   * The same stream, when it closed (INV-1224): bytes each way and how long it lived. The
   * relay is a tunnel, so method and status are not seen here — only what crossed.
   */
  closed?: true;
  bytesUp?: number;
  bytesDown?: number;
  ms?: number;
  /**
   * Whether the stream named the call it belongs to (INV-784, call.ts). `call` means the
   * four fields below say who; `unattributed` is a stream from a proxy that predates the
   * token, a connection boxd did not vouch for, or two browser actions in flight at once.
   * Never a reason to refuse: the record is what changes, not the decision.
   */
  attribution: "call" | "unattributed";
  agentId?: string;
  turnId?: string;
  toolUseId?: string;
  jobId?: string;
}

/** The attribution fields for a stream, from the token it carried, if any. */
export function attributionOf(call: string | undefined): Pick<NetworkEvent, "attribution" | "agentId" | "turnId" | "toolUseId" | "jobId"> {
  const identity = decodeCall(call);
  if (identity === undefined) return { attribution: "unattributed" };
  return {
    attribution: "call",
    agentId: identity.agentId,
    turnId: identity.turnId,
    ...(identity.toolUseId !== undefined ? { toolUseId: identity.toolUseId } : {}),
    ...(identity.jobId !== undefined ? { jobId: identity.jobId } : {}),
  };
}

/**
 * Who a stream is from, and what it may reach: the box its token names, or the relay
 * itself on the shared token, or nobody.
 */
export function identify(
  token: string,
  options: Pick<RelayOptions, "token" | "allow" | "boxes">
): { box: string; allow: readonly string[] } | undefined {
  const global = options.allow ?? [];
  const named = (options.boxes ?? []).find(box => box.token === token);
  if (named !== undefined) {
    // Union, and "anywhere" only when both are empty: a global list that says "only
    // these" is not widened by a box that says nothing.
    const own = named.allow ?? [];
    return { box: named.name, allow: [...global, ...own] };
  }
  if (token === options.token) return { box: "relay", allow: global };
  return undefined;
}

const DEFAULT_PORT = 8790;
/** A stream that never sends its preamble is not a stream. */
const PREAMBLE_TIMEOUT_MS = 10_000;

export class RelayError extends Error {}

export function startEgressRelay(options: RelayOptions): Server {
  if (!options.token || options.token.length < 16) {
    throw new RelayError(
      "The relay needs a token of at least 16 characters. Without one it is an open proxy " +
        "for anything that can reach it."
    );
  }
  const log = options.log ?? (() => {});

  const server = createServer(box => {
    box.setNoDelay(true);
    box.setTimeout(PREAMBLE_TIMEOUT_MS, () => box.destroy());

    let head = Buffer.alloc(0);
    const onData = async (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      let decoded: ReturnType<typeof decodeRequest>;
      try {
        decoded = decodeRequest(head);
      } catch (error) {
        // No detail back on a protocol error: whatever is talking is not the box's proxy, and
        // telling it what was wrong only helps it guess again.
        log(`relay: rejected a stream (${describe(error)})`);
        box.destroy();
        return;
      }
      if (!decoded) return;

      box.off("data", onData);
      // Paused until the upstream is piped: bytes the box sends while the name resolves and the
      // dial completes wait in the buffer instead of being emitted to nobody.
      box.pause();
      box.setTimeout(0);
      const { request, rest } = decoded;

      const who = identify(request.token, options);
      const event = (allowed: boolean, reason?: NetworkEvent["reason"]) => {
        try {
          options.onEvent?.({
            at: new Date().toISOString(),
            box: who?.box ?? "unknown",
            host: request.host,
            port: request.port,
            allowed,
            ...(reason !== undefined ? { reason } : {}),
            ...attributionOf(request.call),
          });
        } catch {
          // The log must never decide a stream.
        }
      };
      if (who === undefined) {
        log(`relay: wrong token for ${request.host}:${request.port}`);
        event(false, "unauthorized");
        box.end(encodeResponse(false, "unauthorized"));
        return;
      }
      // The browser's streams are held to more (INV-2368, browserDenied): no inside address, no host
      // port at all, except a private address an allow list names. Everything else as before.
      const named = request.class === "browser" && namedBy(request, who.allow);
      const judge = (addresses: readonly string[]) =>
        request.class === "browser" ? browserDenied(request.host, addresses, { allow: address => named || siteAllows(request.host, address, request.sites ?? []) }) : undefined;
      const denied = judge([]) ?? hardDenied(request.host, request.port, { channelPorts: channelPorts(options) });
      if (denied !== undefined) {
        log(`relay: ${who.box}: ${request.host}:${request.port} refused outright: ${denied}`);
        options.onEvent?.({
          at: new Date().toISOString(),
          box: who.box,
          host: request.host,
          port: request.port,
          allowed: false,
          reason: "hard-denied",
          detail: denied,
          ...attributionOf(request.call),
        });
        box.end(encodeResponse(false, `hard-denied: ${denied}`));
        return;
      }
      if (!permitted(request, who.allow)) {
        log(`relay: ${who.box}: ${request.host}:${request.port} is not in the allow list`);
        event(false, "not allowed");
        box.end(encodeResponse(false, "not allowed"));
        return;
      }
      // What the name stands for, checked before the dial (INV-1343). The box's proxy is still
      // holding the stream open for the answer, so the wait costs it nothing it was not paying.
      let addresses: readonly { address: string; family: number }[];
      try {
        addresses = await resolve(request.host, options.lookup ?? systemLookup);
      } catch (error) {
        log(`relay: ${who.box}: ${request.host} does not resolve (${describe(error)})`);
        event(false, "unresolved");
        box.end(encodeResponse(false, "unresolved"));
        return;
      }
      const first = addresses[0];
      if (first === undefined) {
        event(false, "unresolved");
        box.end(encodeResponse(false, "unresolved"));
        return;
      }
      for (const { address } of addresses) {
        const browser = judge([address]);
        const deniedAddress = browser ?? hardDeniedAddress(address, request.port, { channelPorts: channelPorts(options) });
        if (deniedAddress === undefined) continue;
        const detail = browser ?? `${request.host} resolves to ${address}: ${deniedAddress}`;
        log(`relay: ${who.box}: ${request.host}:${request.port} refused outright: ${detail}`);
        options.onEvent?.({
          at: new Date().toISOString(),
          box: who.box,
          host: request.host,
          port: request.port,
          allowed: false,
          reason: "hard-denied",
          detail,
          ...attributionOf(request.call),
        });
        box.end(encodeResponse(false, `hard-denied: ${detail}`));
        return;
      }
      event(true);

      const opened = Date.now();
      let bytesUp = 0;
      let bytesDown = 0;
      const upstream = options.dial?.(first.address, request.port, first.family) ?? netConnect({ port: request.port, host: first.address, family: first.family });
      upstream.on("data", (chunk: Buffer) => { bytesDown += chunk.length; });
      box.on("data", (chunk: Buffer) => { bytesUp += chunk.length; });
      let closedOnce = false;
      const closed = () => {
        if (closedOnce) return;
        closedOnce = true;
        try {
          options.onEvent?.({
            at: new Date().toISOString(),
            box: who.box,
            host: request.host,
            port: request.port,
            allowed: true,
            closed: true,
            bytesUp,
            bytesDown,
            ms: Date.now() - opened,
            ...attributionOf(request.call),
          });
        } catch {
          // The log must never decide a stream.
        }
      };
      upstream.on("close", closed);
      box.on("close", closed);
      upstream.setNoDelay(true);

      upstream.on("connect", () => {
        log(`relay: ${request.host}:${request.port}`);
        box.write(encodeResponse(true));
        if (rest.length > 0) upstream.write(rest);
        upstream.pipe(box);
        box.pipe(upstream);
      });

      upstream.on("error", error => {
        // The reason goes back: "example.com refused" is the difference between a debuggable
        // failure and a page that just does not load.
        box.end(encodeResponse(false, describe(error)));
        upstream.destroy();
      });
      box.on("error", () => {
        upstream.destroy();
        box.destroy();
      });
    };

    box.on("data", onData);
    box.on("error", () => box.destroy());
  });

  const host = options.host ?? "127.0.0.1";
  server.listen(options.port ?? DEFAULT_PORT, host, () => {
    log(
      `egress relay on ${host}:${options.port ?? DEFAULT_PORT}` +
        ((options.allow ?? []).length > 0 ? `, allowing ${(options.allow ?? []).join(", ")}` : ", allowing anywhere")
    );
  });
  return server;
}

/**
 * Whether the relay will open this destination.
 *
 * A pattern is a host, or `*.example.com` for a suffix, optionally with `:port`. Matched
 * against the requested host rather than the resolved address: the point is to express intent
 * ("only these services"), and an address check would be a different, weaker promise.
 */
/** The host ports a stream may reach: the operator's list, plus the port this relay listens on. */
function channelPorts(options: RelayOptions): number[] {
  return [...new Set([...(options.channelPorts ?? []), options.port ?? DEFAULT_PORT])];
}

export function permitted(
  request: Pick<StreamRequest, "host" | "port">,
  allow: readonly string[]
): boolean {
  if (allow.length === 0) return true;

  return allow.some(pattern => {
    const [patternHost, patternPort] = splitPattern(pattern);
    if (patternPort !== undefined && patternPort !== request.port) return false;
    if (patternHost === "*") return true;
    if (patternHost.startsWith("*.")) {
      const suffix = patternHost.slice(1);
      return request.host === patternHost.slice(2) || request.host.endsWith(suffix);
    }
    return request.host === patternHost;
  });
}

/** Whether a pattern other than `*` admits this destination: the operator named it (INV-2368). */
export function namedBy(request: Pick<StreamRequest, "host" | "port">, allow: readonly string[]): boolean {
  const explicit = allow.filter(pattern => splitPattern(pattern)[0] !== "*");
  return explicit.length > 0 && permitted(request, explicit);
}

function splitPattern(pattern: string): [string, number | undefined] {
  const at = pattern.lastIndexOf(":");
  if (at <= 0) return [pattern, undefined];
  const port = Number(pattern.slice(at + 1));
  if (!Number.isInteger(port)) return [pattern, undefined];
  return [pattern.slice(0, at), port];
}

function describe(error: unknown): string {
  if (error instanceof EgressProtocolError) return error.message;
  return error instanceof Error ? error.message : String(error);
}
