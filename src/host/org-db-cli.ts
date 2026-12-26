import { resolve } from "node:path";
import { principalsPath } from "./principals.ts";
import { migrateOrganisation } from "./org-migrate.ts";
import { organisationStorage, standardRoster } from "./org-storage.ts";

export function cmdOrgDatabase(home: string, args: string[], out: (line: string) => void, err: (line: string) => void): number {
  const [command, backend, uriPath] = args;
  const status = command === "status" && args.length === 1;
  const sqlite = backend === "sqlite" && args.length === 2;
  const postgres = backend === "postgres" && args.length === 3 && uriPath && !uriPath.includes("://");
  if (!status && (command !== "migrate" || !(sqlite || postgres))) {
    err("Usage: agentbox org-db status | org-db migrate sqlite | org-db migrate postgres URI_FILE");
    return 1;
  }
  if (!standardRoster(home, principalsPath())) {
    err("Organisation storage requires the standard roster path. Check AGENTBOX_PRINCIPALS.");
    return 1;
  }
  let selected = false;
  try {
    if (!status) {
      migrateOrganisation(home, sqlite ? { backend: "sqlite" } : { backend: "postgres", uriPath: resolve(uriPath!) });
      selected = true;
    }
    out(JSON.stringify(organisationStorage(home)));
    return 0;
  } catch {
    // Connection errors may include user names, filenames or details of the imported records.
    err(selected ? "Database selected but verification failed. Keep writers stopped and check the target."
      : status ? "Cannot verify organisation storage. Check the selected database and its installation identity."
        : "Migration failed. Stop writers and check the source, database access and empty destination before retrying.");
    return 1;
  }
}
