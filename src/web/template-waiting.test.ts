/**
 * What a create answers about connectors (INV-2397), on the real server: a team template whose members read a CRM,
 * made while no CRM connector is here, names the connector and the routine that does not run; with the connector's
 * server configured, nothing is missing.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startWebServer } from "./server.ts";
import type { BoxClient } from "../box/client.ts";
import type { BoxProvisioner } from "../box/provisioner.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { catalogMembers } from "../host/catalog-install.ts";
import { recipeDirFor } from "../host/template.ts";
import { HostSandbox } from "../host/host-sandbox.ts";

import { resolveProvider } from "../host/provider.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

type Reply = { created: { id: string; name: string }[]; waiting: { id: string; name: string; connectors: string[]; routines: string[] }[] };
type RawReply = { status: number; body: Record<string, unknown> };

async function served(config: Record<string, unknown>, run: (post: (path: string, body: unknown) => Promise<Reply>, raw: (path: string, body: unknown) => Promise<RawReply>, files: Map<string, string>) => Promise<void>, configured = true): Promise<void> {
  const home = tempDir("template-waiting-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  writeFileSync(join(home, "config.json"), JSON.stringify(config));
  const files = new Map<string, string>();
  let seeded!: () => void;
  const ready = new Promise<void>(resolve => { seeded = resolve; });
  let stop: (() => void) | undefined;
  try {
    let base = "";
    const client = new Proxy({
      health: async () => ({ ok: true, resolution: undefined, contract: undefined }),
      listDir: async (path: string) => {
        const entries = new Map<string, string>();
        for (const file of files.keys()) {
          if (!file.startsWith(`${path}/`)) continue;
          const rest = file.slice(path.length + 1);
          entries.set(rest.split("/")[0]!, rest.includes("/") ? "directory" : "file");
        }
        return { path, entries: [...entries].map(([name, type]) => ({ name, type, size: 0 })) };
      },
      exec: async () => ({ stdout: "", stderr: "", exit_code: 0 }),
      uploadFile: async (path: string, content: string) => {
        files.set(path, Buffer.from(content, "base64").toString("utf8"));
        if (path.endsWith("/skills/.seeded")) seeded();
      },
      readFile: async (path: string) => {
        if (!files.has(path)) throw new Error("ENOENT");
        return { content: files.get(path) };
      },
      writeFile: async (path: string, content: string) => { files.set(path, content); return { path, bytes_written: content.length }; },
    }, { get: (target, key) => key === "then" ? undefined : key in target ? target[key as keyof typeof target] : async () => ({}) }) as unknown as BoxClient;
    const boxProvisioner = { kind: "docker", label: "fake", boxName: "agentbox-box", endpoint: async () => undefined, connect: async () => client } satisfies BoxProvisioner;
    const provider = resolveProvider("anthropic");
    if (configured) provider.baseUrl = "http://127.0.0.1:1";
    stop = await startWebServer({ provider, port: 0, host: "127.0.0.1", token: "waiting-fixture", useBox: true, boxProvisioner, onLog: () => {}, onReady: url => { base = url; } });
    const raw = async (path: string, body: unknown): Promise<RawReply> => {
      const response = await fetch(base + path, { method: "POST", headers: { authorization: "Bearer waiting-fixture", "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
    await ready; // Compare template writes against the complete startup files.
    await run(async (path, body) => {
      const response = await raw(path, body);
      assert.equal(response.status, 200, path);
      return response.body as unknown as Reply;
    }, raw, files);
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
}

test("a team template made without its connector answers which connector is missing and which routine does not run", async () => {
  // Each route on its own installation: the older one skips a name that is already there.
  for (const [path, body] of [["/api/templates/stamp", { catalogSlug: "sales-desk" }], ["/api/catalog/install", { slug: "sales-desk" }]] as const) {
    await served({}, async post => {
      const made = await post(path, body);
      assert.deepEqual(made.waiting.map(row => row.id), made.created.map(row => row.id), `${path}: one entry for each agent made`);
      const brief = made.waiting.find(row => row.name === "Shang")!;
      assert.deepEqual([brief.connectors, brief.routines], [["mcp:crm"], ["Morning sales brief"]], `${path}: the connector and the routine, by name`);
      const lacksNothing = await post("/api/templates/stamp", { catalogSlug: "ship" });
      assert.deepEqual(lacksNothing.waiting.map(row => [row.connectors, row.routines]), lacksNothing.created.map(() => [[], []]), "a team that needs no connector waits for none");
    });
  }
});

test("without a model, a recipe team stays uncreated and profile-only agents need no greeting turn", async () => {
  await served({}, async (post, raw) => {
    const home = process.env.AGENTBOX_HOME!;
    const roster = () => new AgentRegistry(join(home, "agents")).list().map(a => a.id);
    const before = roster();
    const blocked = await raw("/api/templates/stamp", { catalogSlug: "sales-desk" });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, "template-model-missing");
    assert.deepEqual(roster(), before);
    const team = await post("/api/templates/stamp", { catalogSlug: "ship" });
    assert.ok(team.created.length > 0);
    for (const agent of team.created) assert.ok(!existsSync(join(home, "agents", agent.id, "conversation.jsonl")));
  }, false);
});

test("catalog install rejects a later member's unowned recipe before creating any team member", async () => {
  await served({}, async (_post, raw, files) => {
    const registry = new AgentRegistry(join(process.env.AGENTBOX_HOME!, "agents"));
    const members = catalogMembers("sales-desk")!;
    const conflictDir = recipeDirFor(members[1]!.template.profile.name, registry.defaultBox());
    files.set(`${conflictDir}/recipe.json`, "catalog sentinel bytes");
    const before = registry.list().map(agent => agent.id);
    const beforeFiles = [...files];
    const response = await raw("/api/catalog/install", { slug: "sales-desk" });
    assert.equal(response.status, 409);
    assert.match(String(response.body.error), /Nothing was changed/);
    assert.deepEqual(new AgentRegistry(join(process.env.AGENTBOX_HOME!, "agents")).list().map(agent => agent.id), before);
    assert.deepEqual([...files], beforeFiles, "a conflict wrote no files, including skills");
    assert.equal(existsSync(join(process.env.AGENTBOX_HOME!, "template-recipe-paths.json")), false);
    assert.equal(existsSync(join(process.env.AGENTBOX_HOME!, "learnings")), false);
  });
});

/**
 * The connector's server here: a shell that starts another below it, which writes a rising number to `beat` for as
 * long as it lives (a minute at most). Shells, not node: under a loaded suite two more node starts take seconds.
 */
const twoProcessServer = (beat: string): string[] =>
  ["-c", `sh -c 'n=0; while [ $n -lt 1200 ]; do n=$((n+1)); echo $n > "$0"; sleep 0.05; done' "$0" & wait`, beat];
const beatOf = (beat: string): string => existsSync(beat) ? readFileSync(beat, "utf8") : "";
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("with the connector's server configured, the same create says nothing is missing; closing the server ends the connector's server and what it started", async () => {
  // The connector's server writes here, not in the installation's home: that directory is removed at close.
  const beat = join(realpathSync(tempDir("template-waiting-beat-")), "beat");
  // Under the host sandbox where this machine has one, as an installation runs it; bare where it has none.
  const sandbox = new HostSandbox().unavailableReason() === undefined ? {} : { sandbox: "off" };
  await served({ mcpServers: { crm: { command: "/bin/sh", args: twoProcessServer(beat), allowWrite: [dirname(beat)], ...sandbox } } }, async post => {
    const made = await post("/api/templates/stamp", { catalogSlug: "sales-desk" });
    assert.ok(made.created.length > 0);
    assert.deepEqual(made.waiting.map(row => [row.connectors, row.routines]), made.created.map(() => [[], []]));
    // Started by the create, in the background; the bound is most of this test's own limit, not an expectation.
    for (let waited = 0; beatOf(beat) === "" && waited < 20_000; waited += 50) await pause(50);
    assert.notEqual(beatOf(beat), "", "20 s after the create, the connector's server and the program it starts are not running");
  });
  // Closed. The server is given half a second to end by itself; what it started ends with it (INV-2626).
  let still = true;
  for (let waited = 0; still && waited < 5_000; waited += 300) {
    const before = beatOf(beat);
    await pause(300);
    still = beatOf(beat) !== before;
  }
  assert.equal(still, false, "five seconds after the server closed, a program the connector's server started is still running");
});
