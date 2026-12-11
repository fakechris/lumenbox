/**
 * The page's port while a host is still starting (INV-2852): it is not bound. A webhook, a page or a phone that arrives
 * while the start waits — here on a box that is slow to connect, which is where a real start waits longest — is refused
 * by the system, not accepted and run against a host that has not recovered; the sender tries again, as it does for a
 * server that is down. Once the start has recovered the same request is answered.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import type { BoxClient } from "../box/client.ts";
import type { BoxProvisioner } from "../box/provisioner.ts";
import { startWebServer } from "./server.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function signal<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

/** A port nothing listens on: asked of the system, then given back. */
const freePort = () => new Promise<number>(resolve => {
  const probe = createServer();
  probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); });
});

test("a webhook that arrives while the host is still starting finds no port; after the start it is answered", { timeout: 25_000 }, async () => {
  const home = tempDir("agentbox-start-gate-http-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  const port = await freePort();
  const hook = `http://127.0.0.1:${port}/hooks/hk_does-not-matter`;
  const dialling = signal(), connected = signal();
  const box = new Proxy({}, { get: (_target, key) => (key === "then" ? undefined : async () => ({})) }) as unknown as BoxClient;
  const boxProvisioner = {
    kind: "docker", label: "slow", boxName: "agentbox-box", endpoint: async () => undefined,
    // The box takes its time: the start is waiting here, before it has read what the last run left.
    connect: async () => { dialling.resolve(); await connected.promise; return box; },
  } satisfies BoxProvisioner;
  let stop: (() => void) | undefined;
  try {
    let ready = false;
    const starting = startWebServer({ port, host: "127.0.0.1", token: "t0k", useBox: true, boxProvisioner, onLog: () => {}, onReady: () => { ready = true; } });
    await dialling.promise;

    const early = await fetch(hook, { method: "POST", body: "{}" }).then(reply => `answered ${reply.status}`, (error: Error & { cause?: { code?: string } }) => error.cause?.code ?? error.message);
    assert.equal(early, "ECONNREFUSED", "nothing accepts a request on a host that has not recovered");
    assert.equal(ready, false);

    connected.resolve();
    stop = await starting;
    assert.equal(ready, true);
    const late = await fetch(hook, { method: "POST", body: "{}" });
    assert.ok(late.status >= 400 && late.status < 500, `the same request now reaches the server, which answers it (${late.status}: no such hook)`);
  } finally {
    connected.resolve();
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
  }
});
