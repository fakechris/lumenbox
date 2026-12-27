// Compare database contents without writing member or audit records to test logs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [, , root, snapshot] = process.argv;
const marker = path => JSON.parse(readFileSync(join(path, "organisation-db.json"), "utf8"));
const live = marker(join(root, "live"));
const restored = marker(join(root, "restored"));
assert.equal(live.backend, "postgres");
assert.equal(restored.backend, "postgres");
assert.equal(restored.installation, live.installation);
assert.equal(restored.uriPath, join(root, "recovered"));
assert.deepEqual(marker(snapshot), {backend:"sqlite", installation:live.installation});

function read(db, sql) {
  return execFileSync("psql", ["-XAt", "-v", "ON_ERROR_STOP=1", "-d", db, "-c", sql], {encoding:"utf8"});
}
assert.equal(read("recovered", "SELECT tableowner FROM pg_tables WHERE schemaname='public' AND tablename='org_members'").trim(), "recovery_operator");
const tables = "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename";
const names = read("transfer", tables).trim().split("\n");
assert.deepEqual(read("recovered", tables).trim().split("\n"), names);
assert.ok(names.includes("org_schema_migrations") && names.includes("org_member_history"));
for (const name of names) {
  assert.match(name, /^org_[a-z_]+$/);
  // Revision UUIDs are invalidation signals. Event sequence numbers are local to each database.
  let sql = 'SELECT to_jsonb(t) FROM ' + name + ' t ORDER BY 1';
  if (name === "org_documents") sql = `SELECT name, CASE WHEN name IN ('boxRevision','rosterRevision')
    THEN (length(data)>0)::text ELSE data END FROM org_documents ORDER BY name`;
  if (name === "org_events") sql = "SELECT jsonb_build_array(stream,data) FROM org_events ORDER BY stream,seq";
  const source = read("transfer", sql);
  if (["org_members","org_boxes","org_sessions","org_events","org_member_history","org_admin_grants"].includes(name))
    assert.ok(source.length, "missing recovery fixture for " + name);
  assert.ok(source === read("recovered", sql), "recovery mismatch in " + name);
}
console.log("PASS PostgreSQL outage, offline SQLite restore, refused overwrite and fresh PostgreSQL recovery:", names.length, "tables");
