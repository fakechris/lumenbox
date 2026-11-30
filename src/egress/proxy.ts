/**
 * The proxy inside the box.
 *
 * An ordinary HTTP proxy on loopback. The one an agent's commands use (port 8791) never dials the
 * destination itself: every connection is handed to a relay outside the box, which opens it from
 * wherever the relay runs, so the box appears on the user's network instead of on a datacentre
 * address. The browser's (port 8792, INV-2368) runs whether or not a relay is named, and every
 * navigation, redirect hop, subresource, script fetch and WebSocket the browser makes is one stream
 * here, judged before it is opened (dial.ts): through the relay when there is one, from the box
 * when there is not.
 *
 * One request per connection for plain HTTP: a browser reuses a proxy connection for the next
 * request, to any host, and a connection already piped to one destination would carry it there
 * unjudged. The origin is told `Connection: close`, so the next request opens a stream of its own.
 *
 * Loopback only, and deliberately: a proxy listening on the container's other interfaces would
 * be an open proxy for anything that could route to it.
 */

import { createServer, type Server, type Socket } from "node:net";
import { tokenFromProxyAuthorization } from "./call.ts";
import { dialerFor, type DialOptions } from "./dial.ts";
import { ALLOW_HINT, ALLOW_HINT_ZH } from "./hard-deny.ts";
import { parseProxyTarget, type StreamRequest } from "./protocol.ts";

export interface ProxyOptions extends DialOptions {
  /** host:port of the relay outside the box. Optional only for the browser's class (dial.ts). */
  relay?: string;
  token: string;
  port?: number;
  /**
   * Which call a connection belongs to (INV-784, call.ts): the credential in its
   * `Proxy-Authorization` when boxd vouches for it, or the one browser action in flight
   * when it carries none. Absent means nothing is attributed, which is what the proxy
   * did before.
   */
  calls?: { resolve(credential: string | undefined): string | undefined };
  /** A stream a rule refused (INV-2368): boxd tells the agent which address and why, on the action's result. */
  onRefused?: (refusal: { host: string; port: number; detail: string; call?: string }) => void;
  log?: (line: string) => void;
}

/** Where an agent's commands find the proxy when a relay is named; docs/06 lists it. */
export const DEFAULT_PORT = 8791;
/** Where box-chrome sends the browser (docker/box/box-chrome), with or without a relay (INV-2368). */
export const BROWSER_PORT = 8792;
/** On an answer the proxy wrote itself rather than the destination: a client may tell the two apart. */
export const REFUSED_HEADER = "x-lumenbox-proxy";
/** A request head longer than this is not one. */
const MAX_HEAD_BYTES = 16_384;

export function startEgressProxy(options: ProxyOptions): Server {
  const log = options.log ?? (() => {});
  const dial = dialerFor(options);

  const server = createServer(client => {
    client.setNoDelay(true);
    let head = Buffer.alloc(0);

    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      // The whole header block, not just the request line: the credential that says whose
      // connection this is lives in the headers, and the blank line is the only thing that
      // says they have all arrived.
      const headersEnd = head.indexOf("\r\n\r\n");
      if (headersEnd === -1) {
        if (head.length > MAX_HEAD_BYTES) client.destroy();
        return;
      }
      const lineEnd = head.indexOf("\r\n");

      const line = head.subarray(0, lineEnd).toString("utf8");
      const target = parseProxyTarget(line);
      if (!target) {
        // A relative request line means someone pointed a client at this as if it were an
        // origin server. Say so rather than hanging.
        client.end("HTTP/1.1 400 Bad Request\r\n\r\nThis is a proxy, not a server.\r\n");
        return;
      }

      client.off("data", onData);
      // Held until the stream is open: a body sent while the name resolves must not be emitted to nobody.
      client.pause();
      const { headers, proxyAuthorization } = splitHeaders(head.subarray(lineEnd + 2, headersEnd));
      const body = head.subarray(headersEnd + 4);
      const rest = target.connect
        ? // The client sends its own headers after the CONNECT line; they are the proxy's,
          // not the destination's, so everything up to the blank line is dropped.
          body
        : Buffer.concat([
            // Rewritten to origin form: an origin server must not receive an absolute URI,
            // and most reject one. The proxy's own credential is dropped with it.
            Buffer.from(`${target.method} ${target.path} ${versionOf(line)}\r\n`),
            Buffer.from(headers.map(header => `${header}\r\n`).join("")),
            Buffer.from("\r\n"),
            body,
          ]);

      const call = options.calls?.resolve(tokenFromProxyAuthorization(proxyAuthorization));
      void open({ token: options.token, host: target.host, port: target.port, ...(call !== undefined ? { call } : {}) }, target.connect, rest);
    };

    const open = async (request: StreamRequest, isConnect: boolean, pending: Buffer) => {
      let dialed: Awaited<ReturnType<typeof dial>>;
      try {
        dialed = await dial(request);
      } catch (error) {
        dialed = { refused: describe(error), policy: false };
      }
      if ("refused" in dialed) {
        log(`egress: ${request.host}:${request.port} refused (${dialed.refused})`);
        if (dialed.policy) {
          try {
            options.onRefused?.({ host: request.host, port: request.port, detail: dialed.refused, ...(request.call !== undefined ? { call: request.call } : {}) });
          } catch {
            // A record must never decide a stream.
          }
        }
        // A page the browser shows for a plain request; a CONNECT's body is not shown, which is why
        // boxd puts the same sentence on the action's result.
        const text = dialed.policy ? `Not opened: ${dialed.refused}.\r\n${dialed.refused.includes(ALLOW_HINT) ? `${ALLOW_HINT_ZH}\r\n` : ""}` : `${dialed.refused}\r\n`;
        const status = dialed.policy ? "403 Forbidden" : "502 Bad Gateway";
        const marked = `${REFUSED_HEADER}: ${dialed.policy ? "refused" : "failed"}`;
        client.end(`HTTP/1.1 ${status}\r\n${marked}\r\ncontent-type: text/plain; charset=utf-8\r\ncontent-length: ${Buffer.byteLength(text)}\r\nconnection: close\r\n\r\n${text}`);
        return;
      }
      const upstream = dialed.socket;
      upstream.setNoDelay(true);
      // CONNECT gets its own 200 so the client starts TLS; a plain request does not, since
      // the destination's own response is what follows.
      if (isConnect) client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (pending.length > 0) upstream.write(pending);
      if (dialed.rest.length > 0) client.write(dialed.rest);
      upstream.pipe(client);
      client.pipe(upstream);
      upstream.resume();
      client.resume();
      const drop = () => {
        upstream.destroy();
        client.destroy();
      };
      upstream.on("error", error => {
        log(`egress: stream error for ${request.host}:${request.port}: ${describe(error)}`);
        drop();
      });
      client.on("error", drop);
    };

    client.on("data", onData);
    client.on("error", () => client.destroy());
  });

  server.listen(options.port ?? DEFAULT_PORT, "127.0.0.1", () => {
    log(`egress proxy on 127.0.0.1:${options.port ?? DEFAULT_PORT} ${options.relay !== undefined ? `via ${options.relay}` : "from this box"}${options.class !== undefined ? ` (${options.class})` : ""}`);
  });
  return server;
}

/** The header lines, minus the ones that belong to this hop, and the credential they carried. */
function splitHeaders(block: Buffer): { headers: string[]; proxyAuthorization: string | undefined } {
  const headers: string[] = [];
  let proxyAuthorization: string | undefined;
  let upgrade = false;
  for (const header of block.toString("utf8").split("\r\n")) {
    if (header === "") continue;
    const at = header.indexOf(":");
    const name = at === -1 ? "" : header.slice(0, at).trim().toLowerCase();
    if (name === "proxy-authorization") {
      proxyAuthorization = header.slice(at + 1).trim();
      continue;
    }
    if (name === "upgrade") upgrade = true;
    if (name === "connection" || name === "proxy-connection" || name === "keep-alive") continue;
    headers.push(header);
  }
  // One request per stream (see the top of this file); an upgrade keeps its connection, which is then the WebSocket's alone.
  headers.push(upgrade ? "Connection: Upgrade" : "Connection: close");
  return { headers, proxyAuthorization };
}

function versionOf(requestLine: string): string {
  return requestLine.split(/\s+/)[2] ?? "HTTP/1.1";
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type { Socket };
export { splitHostPort } from "./dial.ts";
