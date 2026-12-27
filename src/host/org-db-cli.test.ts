import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { cli } from "../testing/home-format-kit.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { migrations } from "./org-changes.ts";
import { cmdOrgDatabase } from "./org-db-cli.ts";
import { databaseAt, marker } from "./org-db.ts";
import { Principals } from "./principals.ts";

useTempDirCleanup();

test("the installed command checks the configured roster before a migration and verifies it after restart", async t => {
  await Promise.all([migrate(t), refuse(t, ["status"]), refuse(t, ["migrate", "sqlite"])]);
});

async function migrate(t: Parameters<typeof cli>[0]) {
  const home = tempDir("org-cli-");
  const people = new Principals(join(home, "principals.json"));
  people.save([{ id: "one", name: "One", role: "admin", identities: ["web:one"] }]);
  const run = (...args: string[]) => cli(t, home, ["org-db", ...args]);
  const original = await run("status");
  assert.equal(original.status, 0, original.stderr);
  assert.equal(JSON.parse(original.stdout).backend, "legacy");
  assert.equal(existsSync(join(home, marker)), false);
  const rejected = await run("migrate", "postgres", "postgres://example.invalid/test");
  assert.equal(rejected.status, 1);
  assert.doesNotMatch(rejected.stderr, /example\.invalid/);
  assert.equal(existsSync(join(home, marker)), false);
  const migrated = await run("migrate", "sqlite");
  assert.equal(migrated.status, 0, migrated.stderr);
  for (const command of ["plan", "validate", "upgrade"]) {
    // Exercise the command parser between real process restarts without three more cold starts.
    let output = "";
    const status = cmdOrgDatabase(home, [command], line => { output = line; }, error => assert.fail(error));
    assert.equal(status, 0);
    assert.deepEqual(JSON.parse(output).pending, []);
  }
  databaseAt(home)?.close();
  const current = await run("status");
  assert.equal(current.status, 0, current.stderr);
  assert.deepEqual(JSON.parse(current.stdout), {
    backend: "sqlite", schema: String(migrations.length), counts: { members: 1, boxes: 0, epochs: 0, provisions: 0,
      org_usage:0, org_usage_history:0, org_budget_events:0, org_security_events:0, org_asset_events:0, org_config_events:0,
      org_channels:0, org_model_settings:0, org_box_quotas:0 },
  });
}

async function refuse(t: Parameters<typeof cli>[0], args: string[]) {
  const home = tempDir("org-override-");
  writeFileSync(join(home, "config.json"), JSON.stringify({ env: { AGENTBOX_PRINCIPALS: join(home, "elsewhere.json") } }));
  const result = await cli(t, home, ["org-db", ...args]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /AGENTBOX_PRINCIPALS/);
  assert.equal(result.stdout, "");
  for (const file of [marker, "organisation-db.required", "organisation.sqlite"]) assert.equal(existsSync(join(home, file)), false);
}
