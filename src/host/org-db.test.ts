import { holdHome } from "./home-lock.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { SessionEpochs } from "../web/session-epochs.ts";
import { Principals } from "./principals.ts";
import { Activations } from "./activations.ts";
import { directorySource } from "./directory.ts";
import { migrateOrganisation } from "./org-migrate.ts";
import { databaseAt, marker } from "./org-db.ts";
import { backupNow } from "./backup.ts";
import { ledgerSources, streamLines } from "./audit-package.ts";

useTempDirCleanup();

test("offline migration preserves membership, session revocation and audit order across a backup restore", async () => {
  const home = tempDir("org-source-"), roster = join(home, "principals.json");
  const people = new Principals(roster);
  people.save([{ id: "one", name: "Example", role: "admin", identities: ["web:one"] }]);
  const epochs = join(home, "session-epochs.json");
  new SessionEpochs(epochs).bump("one");
  const door = directorySource("staff", 1, "synthetic", "test");
  const path = join(home, "activations.jsonl");
  new Activations(path).request(door, { subject: "two", name: "Second" });
  const running = holdHome(home);
  try { assert.throws(() => migrateOrganisation(home, { backend: "sqlite" }), /Stop the organisation server/); }
  finally { running.stopped("migration test"); }
  migrateOrganisation(home, { backend: "sqlite" });
  const db = databaseAt(home)!;
  new Activations(path).activatePerson(door, { subject: "two", name: "Second" }, "driver", "one", true);
  db.saveBox("box1", "one", "activation", "{}");
  assert.throws(() => db.saveBox("box2", "one", "activation", "{}"));
  const original = readFileSync(roster, "utf8");
  const before = db.accessRevision();
  assert.throws(() => db.transaction(() => {
    db.put("principals.json", original);
    throw new Error("cancel edit");
  }), /cancel edit/);
  assert.equal(db.accessRevision(), before, "an aborted edit cannot invalidate the roster");
  people.save([...people.list(), { id: "two", name: "Second", role: "driver", identities: ["staff:two"] }]);
  const history = db.query("SELECT member_id,event_kind FROM org_member_history ORDER BY member_id");
  assert.deepEqual(history.map(row => [row.member_id, row.event_kind]), [["one", "baseline"], ["two", "joined"]]);
  assert.notEqual(db.accessRevision(), before, "open event streams must recheck access after a roster edit");
  assert.equal(readFileSync(roster, "utf8"), original, "legacy file is no longer a writer");
  assert.equal(new SessionEpochs(epochs).bump("one"), 2);
  const restored = backupNow({ from: home, to: tempDir("org-restore-"), stamp: "copy" }).path;
  db.close();
  for (const dir of [home, restored]) {
    assert.equal(new Principals(join(dir, "principals.json")).resolve("staff:two").id, "two");
    assert.equal(new SessionEpochs(join(dir, "session-epochs.json")).of("one"), 2);
    const events: string[] = [];
    for await (const line of streamLines(ledgerSources(join(dir, "activations.jsonl")))) events.push(line);
    assert.equal(events.length, 2);
    assert.deepEqual(events.map(line => JSON.parse(line)), new Activations(join(dir, "activations.jsonl")).audit());
    assert.equal(databaseAt(dir)!.query("SELECT owner FROM org_boxes WHERE id=?", "box1")[0]?.owner, "one");
    databaseAt(dir)!.close();
  }
  const selected = databaseAt(home)!;
  for (const key of ["schema", "installation"]) {
    const value = selected.document(key)!;
    selected.put(key, "other");
    assert.throws(() => selected.checkReady(), /identity mismatch/);
    selected.put(key, value);
    selected.checkReady();
  }
  selected.close();
  renameSync(join(home,marker),join(home,"old"));
  assert.throws(() => new Principals(roster), /Missing organisation database/);
});

test("a failed import never selects the target or silently converts a personal installation", () => {
  const home = tempDir("org-invalid-");
  const path = join(home, "principals.json");
  for (const data of [{ principals: [], installation: { mode: "single-machine" } }, { principals: [{ id: "one" }, { id: "one" }] }]) {
    writeFileSync(path, JSON.stringify(data));
    assert.throws(() => migrateOrganisation(home, { backend: "sqlite" }));
    assert.equal(existsSync(join(home, marker)), false);
    assert.equal(databaseAt(home), undefined);
  }
});
