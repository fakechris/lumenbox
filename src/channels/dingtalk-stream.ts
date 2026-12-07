/**
 * Opening one DingTalk stream socket, and saying how the connection stands.
 *
 * The wire half of the adapter's connection: ask the gateway for an endpoint and a ticket,
 * open the websocket, hand each frame on. When to open one, and what follows a failure, is
 * decided by the owner in stream-connection.ts (INV-2833).
 */

import type { StatusLine } from "./status-line.ts";
import type { StreamAttempt, StreamState } from "./stream-connection.ts";

const GATEWAY = "https://api.dingtalk.com/v1.0/gateway/connections/open";

/** The gateway answered, and the answer was no. */
export class GatewayRefused extends Error {
  constructor(
    readonly status: number,
    body: string
  ) {
    super(`dingtalk gateway: ${status} ${body.slice(0, 300)}`);
  }

  /** Whether the app's credentials or request were turned down, which no amount of waiting changes. */
  get final(): boolean {
    return this.status >= 400 && this.status < 500 && this.status !== 408 && this.status !== 429;
  }
}

/** How a frame is answered on the socket it came from. */
export interface StreamWire {
  respond: (headers: { messageId: string }, data: string) => void;
}

/** Whether a frame is one of the vendor's own keepalives, which is what silence is measured against. */
function isPing(raw: string): boolean {
  try {
    const frame = JSON.parse(raw) as { type?: string; headers?: { topic?: string } };
    return frame.type === "SYSTEM" && (frame.headers?.topic === "ping" || frame.headers?.topic === "KEEPALIVE");
  } catch {
    return false;
  }
}

/**
 * One attempt: resolves when the socket is open, rejects when the gateway or the
 * handshake failed. The attempt's signal cancels the gateway request and closes the
 * socket, so an attempt that is abandoned leaves nothing running.
 */
export async function openStream(
  app: { clientId: string; clientSecret: string; subscriptions: { type: string; topic: string }[] },
  attempt: StreamAttempt,
  onFrame: (raw: string, wire: StreamWire) => void
): Promise<void> {
  const opened = await fetch(GATEWAY, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...app, ua: "lumenbox" }),
    signal: attempt.signal,
  });
  if (!opened.ok) throw new GatewayRefused(opened.status, await opened.text());
  const { endpoint, ticket } = (await opened.json()) as { endpoint?: string; ticket?: string };
  if (!endpoint || !ticket) throw new Error("dingtalk gateway: no endpoint in response");
  attempt.signal.throwIfAborted();

  const socket = new WebSocket(`${endpoint}?ticket=${ticket}`);
  attempt.signal.addEventListener("abort", () => socket.close(), { once: true });

  // The ack echoes the transport id back through the socket. Splitting "reply on
  // the wire" from "interpret the frame" keeps the adapter's receive() drivable without one.
  const wire: StreamWire = {
    respond: (headers, data) =>
      socket.send(
        JSON.stringify({
          code: 200,
          headers: { ...headers, contentType: "application/json" },
          message: "OK",
          data,
        })
      ),
  };
  socket.addEventListener("message", event => {
    const raw = String(event.data);
    attempt.heard(isPing(raw));
    onFrame(raw, wire);
  });
  socket.addEventListener("close", () => attempt.closed("connection closed"));

  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("dingtalk: websocket error")), {
      once: true,
    });
  });
}

/**
 * The connection as a status line for the channel list, in the words the other socket
 * door uses. Undefined when there is no connection to describe.
 */
export function streamStatus(state: StreamState | undefined, now = Date.now()): StatusLine | undefined {
  if (state === undefined || state.phase === "stopped") return undefined;
  const minutes = Math.round((now - state.since) / 60_000);
  if (state.phase === "open") return { key: "channel.status.socket-ready", vars: { minutes } };
  if (state.phase === "connecting") return { key: "channel.status.socket-connecting", vars: { minutes } };
  return { key: "channel.status.socket-lost-why", vars: { minutes, why: state.why } };
}
