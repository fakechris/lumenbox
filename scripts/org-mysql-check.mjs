import assert from "node:assert/strict";
import { join } from "node:path";
import { databaseAt } from "../src/host/org-db.ts";

const root = process.argv[2];
const live = databaseAt(join(root,"live"));
const restored = databaseAt(join(root,"restore"));
const scratch = databaseAt(join(root,"new"));
try {
  assert.equal(live.config.backend, "mysql");
  assert.equal(restored.config.backend, "mysql");
  assert.equal(restored.config.installation, live.config.installation);
  assert.equal(restored.config.uriPath, join(root,"recovered.uri"));
  const tables = "SELECT table_name AS name FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY table_name";
  const names = live.query(tables);
  assert.deepEqual(restored.query(tables), names);
  assert.ok(names.length >= 13);
  for (const {name} of names) {
    assert.match(name,/^org_[a-z_]+$/);
    // The restore generates new access revisions and local event sequence numbers.
    const read = db => {
      if (name === "org_events") return db.query("SELECT stream,data FROM org_events ORDER BY stream,seq");
      return db.query("SELECT * FROM "+name).map(row => {
        if (name === "org_documents" && ["boxRevision","rosterRevision"].includes(row.name)) row.data = Boolean(row.data);
        return JSON.stringify(row);
      }).sort();
    };
    assert.ok(JSON.stringify(read(live)) === JSON.stringify(read(restored)), "recovery mismatch in "+name);
  }
  scratch.query(scratch.sql.session,"Member","9");
  scratch.query(scratch.sql.session,"Member","2");
  scratch.query(scratch.sql.session,"member","3");
  assert.equal(String(scratch.query("SELECT epoch FROM org_sessions WHERE principal='Member'")[0].epoch),"9");
  scratch.query(scratch.sql.provision,"owner","created","first");
  scratch.query(scratch.sql.provisionUnlessCreated,"owner","quota","later");
  assert.equal(scratch.query("SELECT at FROM org_provision WHERE owner='owner'")[0].at,"first");
  scratch.saveBox("one","owner","request","{}");
  assert.throws(()=>scratch.saveBox("two","owner","request","{}"));
  scratch.close();
  const reopened = databaseAt(join(root,"new"));
  try {
    assert.deepEqual(reopened.query("SELECT id FROM org_boxes").map(row=>row.id),["one"]);
  } finally { reopened.close(); }
  console.log("PASS MySQL recovery:",names.length,"tables, case-sensitive identities, epochs, provisioning and box uniqueness");
} finally {
  live.close();
  restored.close();
  scratch.close();
}
