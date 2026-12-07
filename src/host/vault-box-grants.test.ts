import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { Vault } from "./vault.ts";
import { connectorSecretIds, migratePersonalBoxGrants, PERSONAL_BOX_GRANTS } from "./vault-box-grants.ts";

useTempDirCleanup();

const grantsOf = (vault: Vault, id: string) => vault.list().find(s => s.id === id)?.grants;

test("a personal installation moves its own box's grants to everyone once at start, recorded, and nothing else (INV-2808)", () => {
  const dir = tempDir("inv2808-start-");
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  const ledger = join(dir, "vault-migrations.jsonl");
  vault.setSecret({ id: "site_github_com", value: "pw", username: "chris", grants: [{ holder: "box:box-local", sandbox: true }] });
  vault.setSecret({ id: "OTHER_BOX_KEY", value: "o", grants: [{ holder: "box:box-attached" }] });
  vault.setSecret({ id: "mcp_box_box_local_search_token_1a2b3c4d", value: "c", grants: [{ holder: "box:box-local" }] });
  const connectors = connectorSecretIds(
    { listAll: () => [{ secretIds: ["mcp_box_box_local_search_token_1a2b3c4d"] }] },
    { listAll: () => [] },
  );
  assert.equal(vault.covers("site_github_com", { agentId: "agent-1" }), false, "a box: grant is matched by nobody");

  const first = migratePersonalBoxGrants(vault, { personal: true, installationBoxId: "box-local", connectorSecretIds: connectors, ledger, now: new Date("2026-12-07T00:00:00Z") });
  assert.deepEqual(first, { ran: true, moved: [{ secretId: "site_github_com", from: "box:box-local", to: "*" }] });
  assert.deepEqual(grantsOf(vault, "site_github_com"), [{ holder: "*", sandbox: true }], "the grant's other fields are kept");
  assert.equal(vault.covers("site_github_com", { agentId: "agent-1" }), true);
  assert.equal(vault.usernameOf("site_github_com", { agentId: "agent-1" }), "chris", "the username is kept");
  assert.deepEqual(grantsOf(vault, "OTHER_BOX_KEY"), [{ holder: "box:box-attached" }], "another box's grant is never moved");
  assert.deepEqual(grantsOf(vault, "mcp_box_box_local_search_token_1a2b3c4d"), [{ holder: "box:box-local" }], "a connector's key keeps its grant");
  const lines = readFileSync(ledger, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(lines, [{ migration: PERSONAL_BOX_GRANTS, at: "2026-12-07T00:00:00.000Z", installationBoxId: "box-local", moved: first.moved }]);
  assert.equal(readFileSync(ledger, "utf8").includes("pw"), false, "the record holds no value");

  // A second start does nothing, even to an own-box grant saved since.
  vault.setSecret({ id: "LATER_KEY", value: "l", grants: [{ holder: "box:box-local" }] });
  assert.deepEqual(migratePersonalBoxGrants(vault, { personal: true, installationBoxId: "box-local", connectorSecretIds: connectors, ledger }), { ran: false, moved: [] });
  assert.deepEqual(grantsOf(vault, "LATER_KEY"), [{ holder: "box:box-local" }]);
  assert.equal(readFileSync(ledger, "utf8").trim().split("\n").length, 1);
});

test("an unreadable vault is neither migrated nor recorded as migrated (INV-2808)", () => {
  const dir = tempDir("inv2808-broken-");
  const path = join(dir, "vault.json"), ledger = join(dir, "vault-migrations.jsonl");
  writeFileSync(path, "{ torn", { mode: 0o600 });
  const vault = new Vault(path, join(dir, "vault-audit.jsonl"));
  assert.equal(vault.loadFailed(), true);
  assert.deepEqual(migratePersonalBoxGrants(vault, { personal: true, installationBoxId: "box-local", connectorSecretIds: [], ledger }), { ran: false, moved: [] });
  assert.equal(existsSync(ledger), false, "no record, so the start that reads the vault runs it");
  assert.equal(readFileSync(path, "utf8"), "{ torn", "the file is left as it was");

  writeFileSync(path, JSON.stringify({ secrets: [{ id: "K", value: "v", grants: [{ holder: "box:box-local" }] }] }));
  vault.reload();
  assert.equal(vault.loadFailed(), false);
  assert.equal(migratePersonalBoxGrants(vault, { personal: true, installationBoxId: "box-local", connectorSecretIds: [], ledger }).moved.length, 1);
});

test("a record that cannot be read or written moves no grant and is an error, not \"not run\" (INV-2808)", () => {
  const dir = tempDir("inv2808-ledger-");
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  vault.setSecret({ id: "K", value: "v", grants: [{ holder: "box:box-local" }] });
  const run = (ledger: string) => migratePersonalBoxGrants(vault, { personal: true, installationBoxId: "box-local", connectorSecretIds: [], ledger });

  const directory = join(dir, "is-a-directory");
  mkdirSync(directory);
  assert.throws(() => run(directory), /EISDIR/);
  assert.deepEqual(grantsOf(vault, "K"), [{ holder: "box:box-local" }]);

  if (process.getuid?.() !== 0) { // root reads and writes past file modes
    const unreadable = join(dir, "unreadable.jsonl");
    writeFileSync(unreadable, "", { mode: 0o000 });
    assert.throws(() => run(unreadable), /EACCES/);
    const readOnly = join(dir, "read-only.jsonl");
    writeFileSync(readOnly, "", { mode: 0o400 });
    assert.throws(() => run(readOnly), /EACCES/);
    assert.deepEqual(grantsOf(vault, "K"), [{ holder: "box:box-local" }], "nothing moved without a record");
  }
});
