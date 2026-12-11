/** Replacing a secret in the vault reaches the connector that uses it (INV-2852). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { sameServer, type McpServerConfig } from "../host/mcp.ts";
import { Vault } from "../host/vault.ts";
import { connectorsFollowVault } from "./connector-secrets.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("a secret replaced in the vault rebuilds the connectors: the one that sends it is started again, the others are kept", () => {
  const dir = tempDir("agentbox-connector-secrets-");
  try {
    const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
    vault.setSecret({ id: "CRM_KEY", value: "v1" });
    // The list of servers as it is built from the vault: the value is written into the server's headers.
    const build = (): McpServerConfig[] => [
      { name: "crm", url: "https://crm.example/mcp", headers: { Authorization: `Bearer ${vault.heldValues().get("CRM_KEY")}` } } as McpServerConfig,
      { name: "notes", command: "node", args: ["notes.js"] } as McpServerConfig,
    ];
    let running = build();
    const logged: string[] = [];
    connectorsFollowVault(vault, () => {
      const next = build();
      const changed = next.filter((server, index) => !sameServer(server, running[index]!)).map(server => ({ name: server.name }));
      running = next;
      return { changed };
    }, line => logged.push(line));

    vault.setSecret({ id: "CRM_KEY", value: "v2" });

    assert.equal((running[0] as { headers: Record<string, string> }).headers.Authorization, "Bearer v2", "the connector now sends the value the vault holds");
    assert.deepEqual(logged, ["connectors: crm started again with what the vault holds now"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
