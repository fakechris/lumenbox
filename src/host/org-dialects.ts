export type Backend = "sqlite" | "postgres";

// Keep conflict targets explicit: a collision on (owner,request) must never reassign another box.
const shared = {
  member: "INSERT INTO org_members VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET position_no=excluded.position_no,name=excluded.name,role=excluded.role,data=excluded.data",
  box: "INSERT INTO org_boxes VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,request=excluded.request,data=excluded.data",
  document: "INSERT INTO org_documents VALUES(?,?) ON CONFLICT(name) DO UPDATE SET data=excluded.data",
  session: "INSERT INTO org_sessions VALUES(?,?) ON CONFLICT(principal) DO UPDATE SET epoch=excluded.epoch WHERE org_sessions.epoch<excluded.epoch",
  provision: "INSERT INTO org_provision VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET outcome=excluded.outcome, at=excluded.at",
  lastEvent: "SELECT CAST(MAX(seq) AS TEXT) AS last FROM org_events WHERE stream=?",
};
interface Dialect extends Record<keyof typeof shared,string> {
  provisionUnlessCreated: string;
  sequence: string;
  begin: string;
  lock?: string;
  occupied: string;
  catalog: string;
  columns: string;
}
const writes = { ...shared, provisionUnlessCreated: shared.provision + " WHERE org_provision.outcome<>'created'" };
export const dialects: Record<Backend,Dialect> = {
  sqlite: {
    occupied: "SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 1",
    ...writes, sequence:"INTEGER", begin:"BEGIN IMMEDIATE",
    catalog: "SELECT name FROM sqlite_master WHERE type IN ('table','index') AND name LIKE 'org_%'",
    columns: "SELECT m.name AS relation,p.name AS field FROM sqlite_master m,pragma_table_info(m.name) p WHERE m.type='table' AND m.name LIKE 'org_%' ORDER BY m.name,p.cid",
  },
  postgres: {
    occupied: "SELECT 1 FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' LIMIT 1",
    ...writes, sequence:"BIGSERIAL", begin:"BEGIN", lock:"SELECT pg_advisory_xact_lock(7812493)",
    catalog: "SELECT relname AS name FROM pg_class WHERE relnamespace=current_schema()::regnamespace AND relkind IN ('r','i') AND relname LIKE 'org_%'",
    columns: "SELECT table_name AS relation,column_name AS field FROM information_schema.columns WHERE table_schema=current_schema() AND table_name LIKE 'org_%' ORDER BY table_name,ordinal_position",
  },
};
