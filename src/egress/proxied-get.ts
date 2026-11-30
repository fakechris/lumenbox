/**
 * One GET through an HTTP proxy, redirects not followed (INV-2368).
 *
 * For the box's fetch without a browser (boxd's degrade path, browser-recovery.ts): it goes through
 * the browser's proxy, so the address it reaches is judged by the same rules, at the same place, as
 * the browser's own traffic — and the caller follows each redirect by hand, so every hop is a stream
 * of its own, judged again. Plain HTTP is sent to the proxy in absolute form; HTTPS is a CONNECT and
 * then TLS to the destination, certificate checked as usual.
 */

import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { REFUSED_HEADER } from "./proxy.ts";

export interface ProxiedResponse {
  status: number;
  location?: string;
  body: string;
}

/** A refusal or failure the proxy answered with, in its own words. */
export class ProxyRefused extends Error {}

const MAX_BODY_BYTES = 5_000_000;

export function proxiedGet(url: URL, proxy: { host: string; port: number }, headers: Record<string, string>, timeoutMs = 20_000): Promise<ProxiedResponse> {
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(timeoutMs);
    const read = (response: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= MAX_BODY_BYTES) chunks.push(chunk);
      });
      response.on("end", () => {
        const location = response.headers.location;
        resolve({ status: response.statusCode ?? 0, ...(location !== undefined ? { location } : {}), body: Buffer.concat(chunks).toString("utf8") });
      });
      response.on("error", reject);
    };
    if (url.protocol === "http:") {
      const req = httpRequest({ host: proxy.host, port: proxy.port, method: "GET", path: url.href, headers: { ...headers, host: url.host }, signal }, response => {
        // The proxy's own answer (a refusal, or a stream it could not open) is marked; a destination's is not.
        if (response.headers[REFUSED_HEADER] !== undefined) {
          collect(response).then(text => reject(new ProxyRefused(text.trim())), reject);
          return;
        }
        read(response);
      });
      req.on("error", reject);
      req.end();
      return;
    }
    const connect = httpRequest({ host: proxy.host, port: proxy.port, method: "CONNECT", path: `${url.hostname}:${port}`, headers: { host: `${url.hostname}:${port}` }, signal });
    connect.on("connect", (answer: IncomingMessage, socket: Socket, head: Buffer) => {
      if (answer.statusCode !== 200) {
        // What follows the status is the proxy's reason; the socket ends after it.
        const chunks: Buffer[] = [head];
        socket.on("data", (chunk: Buffer) => chunks.push(chunk));
        socket.on("close", () => reject(new ProxyRefused(Buffer.concat(chunks).toString("utf8").trim() || `the proxy answered ${answer.statusCode}`)));
        socket.on("error", () => {});
        return;
      }
      const hostname = url.hostname.replace(/^\[|\]$/g, "");
      const tls = tlsConnect({ socket, ...(isIP(hostname) === 0 ? { servername: hostname } : {}) });
      const req = httpsRequest({ host: hostname, port, method: "GET", path: `${url.pathname}${url.search}`, headers: { ...headers, host: url.host }, createConnection: () => tls, signal }, read);
      req.on("error", reject);
      req.end();
    });
    connect.on("error", reject);
    connect.end();
  });
}

function collect(response: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    response.on("data", (chunk: Buffer) => chunks.push(chunk));
    response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    response.on("error", reject);
  });
}
