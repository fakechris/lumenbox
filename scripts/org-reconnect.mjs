import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { OrgDatabase } from "../src/host/org-db.ts";

// Disposable integration databases only. Model a failover to the same installation
// at an older version. Reject ordinary SQL before the stale connection can be used.
export async function verifyReconnect(db) {
  const operator = new OrgDatabase(db.home, db.config);
  const version = db.document("schema");
  try {
    operator.put("schema", "3");
    const disconnect = db.config.backend === "mysql" ? "SELECT * FROM missing_fixture_table" : "SELECT pg_terminate_backend(pg_backend_pid())";
    assert.throws(() => db.query(disconnect), /query failed/);
    await delay(500);
    assert.throws(() => db.query("SELECT 1"), /query failed/);
    operator.put("schema", version);
    await delay(800);
    db.checkReady();
    console.log("PASS reconnect rejects version drift and resumes on the verified version");
  } finally { operator.close(); }
}
