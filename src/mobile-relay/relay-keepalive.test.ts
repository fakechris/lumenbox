import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import net from "node:net";
import { test } from "node:test";
import { startRelayServer } from "./relay-server.ts";
import { connectWebSocket } from "./ws-wire.ts";

test("relay sends keepalive pings and drops unresponsive dead sockets", async () => {
  const relay = await startRelayServer(0, "127.0.0.1", { pingIntervalMs: 40 });
  try {
    // 1. Healthy ws-wire client automatically responds to ping with pong and stays open.
    const healthy = await connectWebSocket(relay.url);
    healthy.sendText(JSON.stringify({ type: "host_register", routeId: "keepalive-ok" }));
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(healthy.isOpen, true);

    // 2. Unresponsive raw socket that never answers pong is closed on the next heartbeat cycle.
    const silentClosed = await new Promise<boolean>((resolve, reject) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: relay.port });
      const key = randomBytes(16).toString("base64");
      const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      let buf = Buffer.alloc(0);
      let sawPing = false;
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error("silent socket was not closed by ping timeout"));
      }, 1_000);
      sock.on("error", () => {});
      sock.once("connect", () => {
        sock.write(
          `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${relay.port}\r\n` +
            `Upgrade: websocket\r\nConnection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        );
      });
      sock.on("data", (chunk) => {
        buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
        const end = buf.indexOf("\r\n\r\n");
        if (end >= 0 && !sawPing) {
          const head = buf.subarray(0, end).toString("latin1");
          assert.match(head, /^HTTP\/1\.1 101 /);
          assert.ok(head.includes(accept));
          const after = buf.subarray(end + 4);
          if (after.length >= 2 && (after[0]! & 0x0f) === 0x09) sawPing = true;
          buf = after;
        } else if (buf.length >= 2 && (buf[0]! & 0x0f) === 0x09) {
          sawPing = true;
        }
      });
      sock.once("close", () => {
        clearTimeout(timer);
        resolve(sawPing);
      });
    });

    assert.equal(silentClosed, true, "server sent ping before closing unresponsive socket");
    assert.equal(healthy.isOpen, true, "healthy socket remained open throughout");
    healthy.close(1000, "done");
  } finally {
    await relay.close();
  }
});
