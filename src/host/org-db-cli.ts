import { MysqlLoginRequired } from "./org-adapters.ts";
import { resolve } from "node:path";
import { databaseAt } from "./org-db.ts";
import { schemaPlan } from "./org-schema.ts";
import { migratePersonal, migrateOrganisation, upgradeOrganisation } from "./org-migrate.ts";
import { organisationStorage } from "./org-storage.ts";

export function cmdOrgDatabase(home: string, args: string[], out: (line: string) => void, err: (line: string) => void): number {
  const [command, backend, uriPath] = args;
  const status = command === "status" && args.length === 1;
  const personal = backend === "personal-sqlite" && args.length === 2;
  const sqlite = backend === "sqlite" && args.length === 2;
  const external = (backend === "postgres" || backend === "mysql") && args.length === 3 && uriPath && !uriPath.includes("://");
  const schema = args.length === 1 && ["validate", "plan", "upgrade"].includes(command ?? "");
  if (!schema && !status && (command !== "migrate" || !(personal || sqlite || external))) {
    err("Usage: lumenbox org-db status | org-db plan | org-db validate | org-db upgrade | org-db migrate sqlite|personal-sqlite | org-db migrate postgres URI_FILE | org-db migrate mysql URI_FILE");
    return 1;
  }
  let selected = false;
  try {
    if (schema) {
      if (command === "upgrade") { out(JSON.stringify(upgradeOrganisation(home))); return 0; }
      const db = databaseAt(home);
      if (!db) { err("No organisation database selected. Use org-db migrate first."); return 1; }
      const plan = schemaPlan(db);
      out(JSON.stringify(plan));
      return 0;
    }
    if (!status) {
      if (personal) migratePersonal(home);
      else migrateOrganisation(home, sqlite ? { backend: "sqlite" } : { backend: backend === "mysql" ? "mysql" : "postgres", uriPath: resolve(uriPath!) });
      selected = true;
    }
    out(JSON.stringify(organisationStorage(home)));
    return 0;
  } catch (error) {
    if (error instanceof MysqlLoginRequired) err(error.message);
    // Connection errors may include user names, filenames or details of the imported records.
    err(schema ? "Schema check or upgrade failed. Check version, migration history, access and installation. Stop writers before upgrade."
      : selected ? "Database selected but verification failed. Keep writers stopped and check the target."
      : status ? "Cannot verify organisation storage. Check the installation identity. If initial selection was interrupted, stop writers and repeat org-db migrate with the original target."
        : "Migration failed. Stop writers and check the source, database access and empty destination before retrying.");
    return 1;
  }
}
