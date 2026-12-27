// Run with node --experimental-transform-types, with the server stopped.
import { resolve } from "node:path";
import { migrateOrganisation } from "../src/host/org-migrate.ts";
const [, , home, backend, uriPath] = process.argv;
if (!home || !["sqlite", "postgres", "mysql"].includes(backend) || (backend !== "sqlite") !== Boolean(uriPath)) {
  throw new Error("Expected HOME sqlite | HOME postgres URI_FILE | HOME mysql URI_FILE");
}
try {
  migrateOrganisation(home, { backend, ...(uriPath && { uriPath: resolve(uriPath) }) });
  console.log("Organisation database verified and selected:", backend);
} catch {
  console.error("Migration failed. Check the source, access and empty destination before retrying.");
  process.exitCode = 1;
}
