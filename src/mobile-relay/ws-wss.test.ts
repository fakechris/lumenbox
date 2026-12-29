import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import https from "node:https";
import type net from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { connectWebSocket, upgradeServerSocket } from "./ws-wire.ts";

useTempDirCleanup();

function makeSelfSignedCert(dir: string): { key: Buffer; cert: Buffer } {
  const key = join(dir, "relay.key");
  const cert = join(dir, "relay.crt");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

test("connectWebSocket supports wss:// with strict TLS verification and rejects bad schemes", async () => {
  const dir = tempDir("ws-wss-");
  const creds = makeSelfSignedCert(dir);
  const server = https.createServer(creds, (_req, res) => {
    res.writeHead(200);
    res.end("ok");
  });
  server.on("upgrade", (req, socket, head) => {
    const ws = upgradeServerSocket(req, socket, head, {
      maxFrameBytes: 1024 * 1024,
      maxOutboundQueueBytes: 1024 * 1024,
    });
    if (!ws) return;
    ws.onText((text) => ws.sendText(`echo:${text}`));
    ws.onBinary((bytes) => ws.sendBinary(bytes));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  const wssUrl = `wss://127.0.0.1:${port}/ws`;

  try {
    // Untrusted self-signed cert must be rejected when CA is not provided.
    await assert.rejects(() => connectWebSocket(wssUrl, { timeoutMs: 2_000 }));

    // Unsupported schemes still fail loudly.
    await assert.rejects(() => connectWebSocket(`https://127.0.0.1:${port}/ws`), /ws:\/\/ and wss:\/\//);

    // Trusted CA connects over TLS and round-trips text + binary frames.
    const ws = await connectWebSocket(wssUrl, { ca: creds.cert, timeoutMs: 3_000 });
    const textReply = new Promise<string>((resolve) => ws.onText(resolve));
    const binReply = new Promise<Uint8Array>((resolve) => ws.onBinary(resolve));
    ws.sendText("hello-tls");
    ws.sendBinary(new Uint8Array([1, 2, 3, 4]));
    assert.equal(await textReply, "echo:hello-tls");
    assert.deepEqual([...(await binReply)], [1, 2, 3, 4]);
    ws.close(1000, "done");
  } finally {
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  }
});
