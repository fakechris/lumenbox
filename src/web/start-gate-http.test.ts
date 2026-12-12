import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import type { BoxProvisioner } from "../box/provisioner.ts";
import { skillsDir } from "../host/box-paths.ts";
import { Webhooks, webhooksPath, type WebhookRecord } from "../host/webhooks.ts";
import { startRelayServer } from "../mobile-relay/index.ts";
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

test("one authenticated webhook waits through a slow start; other writes are not admitted", { timeout: 25_000 }, async () => {
  const home = tempDir("agentbox-start-gate-http-");
  const previous = process.env.AGENTBOX_HOME, previousRelay = process.env.AGENTBOX_MOBILE_RELAY;
  process.env.AGENTBOX_HOME = home;
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const registry = new AgentRegistry(), agent = registry.create({ name: "Ada" });
  writeFileSync(join(home, "principals.json"), JSON.stringify({
    principals: [{ id: "local:owner", name: "Owner", role: "admin", identities: [] }],
    installation: { mode: "single-machine", ownerId: "local:owner" },
  }));
  const relay = await startRelayServer(0, "127.0.0.1");
  process.env.AGENTBOX_MOBILE_RELAY = relay.url;
  const relayIdentity = join(home, "relay-host-key.json");
  const slug = "startup-hook", root = skillsDir(undefined);
  const hooks = new Webhooks(webhooksPath(home));
  const hook = hooks.ensure(registry.box.id, slug), missing = hooks.ensure(registry.box.id, "removed-hook");
  const post = (secret: string, wait = 0, target: WebhookRecord = hook) => fetch(`${base}/hooks/${target.id}?wait=${wait}`, {
    method: "POST", headers: { authorization: `Bearer ${secret}` }, body: "A test event",
  });
  const dialling = signal(), connected = signal();
  const box = new Proxy({
    listDir: async (path: string) => ({ entries: path === root ? [{ name: slug, type: "directory" }] : [] }),
    readFile: async (path: string) => ({ content: path === `${root}/${slug}/SKILL.md`
      ? "---\nname: Startup hook\ndescription: A startup test\ntrigger: webhook\nagent: Ada\nmode: observe\n---\nRecord that the hook ran.\n"
      : "" }),
  }, { get: (target, key) => (key === "then" || key === "identity" ? undefined : Reflect.get(target, key) ?? (async () => ({}))) }) as unknown as BoxClient;
  const boxProvisioner = {
    kind: "docker", label: "slow", boxName: "agentbox-box", endpoint: async () => undefined,
    // The box takes its time: the start is waiting here, before it has read what the last run left.
    connect: async () => { dialling.resolve(); await connected.promise; return box; },
  } satisfies BoxProvisioner;
  let starting: Promise<() => void> | undefined;
  try {
    let ready = false;
    const logs: string[] = [];
    starting = startWebServer({ port, host: "127.0.0.1", token: "t0k", useBox: true, boxProvisioner, onLog: line => logs.push(line), onReady: () => { ready = true; } });
    await dialling.promise;

    assert.equal(existsSync(relayIdentity), false, "the phone connector cannot start serving its client API before recovery");
    assert.equal((await fetch(base + "/readyz")).status, 503, "a listening socket is not readiness");
    assert.equal((await post("bad-secret")).status, 401, "an invalid hook is refused without waiting for recovery");
    assert.equal((await fetch(base + "/api/prompt", {
      method: "POST", headers: { authorization: "Bearer t0k" }, body: JSON.stringify({ agent: agent.id, text: "must not run" }),
    })).status, 503);
    let answered = false;
    const early = post(hook.secret).then(reply => { answered = true; return reply; });
    const refused = post(missing.secret, 0.01, missing);
    void early.catch(() => {});
    void refused.catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(answered, false);
    assert.equal(ready, false);

    connected.resolve();
    await starting;
    assert.equal(ready, true);
    assert.equal(existsSync(relayIdentity), true, "a recovered personal installation starts its phone connector");
    assert.equal((await fetch(base + "/readyz")).status, 200);
    assert.equal((await early).status, 202, "the original request succeeds without resending");
    assert.equal((await refused).status, 409, "an expired result wait cannot turn a refusal into acceptance");
    assert.equal(logs.filter(line => line.includes(`webhook ${hook.id}: ${slug} started`)).length, 1);
    assert.equal((await post(hook.secret, 1)).status, 200, "a ready host can still return a waited-for result");
  } finally {
    connected.resolve();
    (await starting?.catch(() => undefined))?.();
    await relay.close();
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
    if (previousRelay === undefined) delete process.env.AGENTBOX_MOBILE_RELAY; else process.env.AGENTBOX_MOBILE_RELAY = previousRelay;
  }
});
