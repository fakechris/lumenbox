import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { apiKeyId, commandName } from "./vault-names.ts";
import { Vault } from "./vault.ts";
import { credentialCoverage } from "./credential-coverage.ts";
import { resolveHostSecrets } from "./host-secrets.ts";

useTempDirCleanup();

test("legacy names keep their meaning and a scheduled run never borrows another principal's key", () => {
  const dir = tempDir("command-names-");
  const open = () => new Vault(join(dir, "vault.json"), join(dir, "audit.jsonl"));
  const vault = open();
  const name = "SERVICE_KEY";
  vault.setSecret({ id: name, value: "existing", grants: [{ holder: "agent:original", sandbox: true }] });
  for (const owner of ["alice", "bob"]) {
    const holder = "principal:" + owner;
    const id = apiKeyId(vault.list(), name, holder)!;
    assert.notEqual(id, name);
    assert.equal(commandName(id), name);
    vault.setSecret({ id, value: owner, grants: [{ holder }] });
  }
  const reloaded = open();
  const use = (agentId: string, principalId?: string) => resolveHostSecrets(reloaded, [name], "fixture",
    { agentId, ...(principalId ? { principalId } : {}), scopeGrants: () => false }).env[name];
  assert.equal(use("original"), "existing");
  assert.equal(use("scheduled"), undefined);
  assert.equal(use("scheduled", "alice"), "alice");
  assert.equal(use("scheduled", "bob"), "bob");
  assert.equal(use("scheduled", "other"), undefined);
  const check = (principalId: string) => credentialCoverage({
    id: "scheduled", name: "Scheduled", principalId, bundles: [{ name: "b", needs: { secretIds: [name] } }],
  }, [], { secrets: reloaded.list(), servers: [], env: {} }).items[0]?.state;
  assert.equal(check("bob"), "present");
  assert.equal(check("other"), "missing");
  assert.equal(apiKeyId(reloaded.list(), "ORG__SERVICE_KEY", "principal:alice"), undefined);
  assert.equal(apiKeyId(reloaded.list(), "SERVICE_KEY", "*"), "@organisation/SERVICE_KEY");
  assert.equal(apiKeyId([{ id: name, grants: [{ holder: "principal:alice" }] }], name, "principal:alice"), name);
  assert.equal(apiKeyId([{ id: "ORG__SERVICE_KEY", grants: [] }], name, "*"), undefined);
});
