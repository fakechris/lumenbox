/**
 * What a create answers about connectors (INV-2397), on the real server: a team template whose members read a CRM,
 * made while no CRM connector is here, names the connector and the routine that does not run; with the connector's
 * server configured, nothing is missing.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startWebServer } from "./server.ts";

type Reply = { created: { id: string; name: string }[]; waiting: { id: string; name: string; connectors: string[]; routines: string[] }[] };

async function served(config: Record<string, unknown>, run: (post: (path: string, body: unknown) => Promise<Reply>) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "template-waiting-"));
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  writeFileSync(join(home, "config.json"), JSON.stringify(config));
  let stop: (() => void) | undefined;
  try {
    let base = "";
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "waiting-fixture", useBox: false, onLog: () => {}, onReady: url => { base = url; } });
    await run(async (path, body) => {
      const response = await fetch(base + path, { method: "POST", headers: { authorization: "Bearer waiting-fixture", "content-type": "application/json" }, body: JSON.stringify(body) });
      assert.equal(response.status, 200, path);
      return await response.json() as Reply;
    });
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

test("with the connector's server configured, the same create says nothing is missing", async () => {
  await served({ mcpServers: { crm: { command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] } } }, async post => {
    const made = await post("/api/templates/stamp", { catalogSlug: "sales-desk" });
    assert.ok(made.created.length > 0);
    assert.deepEqual(made.waiting.map(row => [row.connectors, row.routines]), made.created.map(() => [[], []]));
  });
});
