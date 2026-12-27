import { migrations } from "./org-changes.ts";

// A service endpoint can change targets between connections. Pin each session to this home.
export const identityQuery = "SELECT name,data FROM org_documents WHERE name IN ('schema','installation')";
export function checkIdentity(rows: Array<Record<string, unknown>>, installation: string, expected?: string) {
  const version = rows.find(r => r.name === "schema")?.data;
  if ((expected !== undefined && version !== expected) || rows.length !== 2 || !migrations.some(m => String(m.version) === version)
      || !rows.some(r => r.name === "installation" && r.data === installation)) {
    throw new Error("Organisation database identity mismatch");
  }
  return String(version);
}
