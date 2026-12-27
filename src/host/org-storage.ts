import { controls } from "./org-control.ts";
import { resolve } from "node:path";
import { databaseAt } from "./org-db.ts";

/** Shared by the admin console and local CLI. Never return a URI, path, or installation ID. */
export function organisationStorage(home: string) {
  const db = databaseAt(home);
  if (!db) return { backend: "legacy", schema: null, counts: null };
  db.checkReady();
  const row = db.query(`SELECT
    (SELECT COUNT(*) FROM org_members) AS members,
    (SELECT COUNT(*) FROM org_boxes) AS boxes,
    (SELECT COUNT(*) FROM org_sessions) AS epochs,
    (SELECT COUNT(*) FROM org_provision) AS provisions`)[0]!;
  const ledgers: Record<string,number> = {};
  const selected = controls.filter(c=>c.version <= db.activeVersion).map(c=>String(c.table));
  if (db.activeVersion>=9) selected.push("org_channels","org_model_settings","org_box_quotas");
  if (selected.length) {
    const counts = db.query("SELECT "+selected.map(c=>"(SELECT COUNT(*) FROM "+c+") AS "+c).join(","))[0]!;
    for (const c of selected) ledgers[c] = Number(counts[c]);
  }
  return {
    backend: db.config.backend, schema: db.document("schema"),
    counts: { members: Number(row.members), boxes: Number(row.boxes), epochs: Number(row.epochs), provisions: Number(row.provisions), ...ledgers },
  };
}

export function standardRoster(home: string, path: string): boolean {
  return resolve(path) === resolve(home, "principals.json");
}
