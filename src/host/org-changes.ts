import { createHash } from "node:crypto";
import type { Backend } from "./org-db.ts";

// Append only. Both dialects participate in the digest, even on a single-backend installation.
export const changes = [
  { name: "baseline", sql: [
    "CREATE TABLE org_documents (name TEXT PRIMARY KEY, data TEXT NOT NULL)",
    "CREATE TABLE org_members (id TEXT PRIMARY KEY, position_no INTEGER NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, data TEXT NOT NULL)",
    "CREATE TABLE org_sessions (principal TEXT PRIMARY KEY, epoch BIGINT NOT NULL CHECK(epoch >= 0))",
    "CREATE TABLE org_boxes (id TEXT PRIMARY KEY, owner TEXT NOT NULL, request TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(owner,request))",
    "CREATE TABLE org_provision (owner TEXT PRIMARY KEY, outcome TEXT NOT NULL, at TEXT NOT NULL)",
    "CREATE TABLE org_events (seq {sequence} PRIMARY KEY, stream TEXT NOT NULL, data TEXT NOT NULL)",
    "CREATE INDEX org_stream ON org_events(stream,seq)",
  ] },
  { name: "migration-history", sql: [
    "CREATE TABLE org_schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL, execution_ms INTEGER NOT NULL, app_version TEXT NOT NULL)",
  ] },
  { name: "member-relations", sql: [
    "CREATE TABLE org_identities (member_id TEXT NOT NULL REFERENCES org_members(id), ordinal INTEGER NOT NULL, identity TEXT NOT NULL UNIQUE, incarnation BIGINT NOT NULL, link_data TEXT NOT NULL, PRIMARY KEY(member_id,ordinal))",
    "CREATE TABLE org_admin_grants (member_id TEXT NOT NULL REFERENCES org_members(id), duty TEXT NOT NULL, ordinal INTEGER NOT NULL, PRIMARY KEY(member_id,duty), UNIQUE(member_id,ordinal))",
    "CREATE TABLE org_departments (source_id TEXT NOT NULL, department_id TEXT NOT NULL, label TEXT NOT NULL, parent_id TEXT, PRIMARY KEY(source_id,department_id))",
    "CREATE TABLE org_directory_people (source_id TEXT NOT NULL, subject TEXT NOT NULL, label TEXT NOT NULL, PRIMARY KEY(source_id,subject))",
    "CREATE TABLE org_memberships (source_id TEXT NOT NULL, subject TEXT NOT NULL, department_id TEXT NOT NULL, PRIMARY KEY(source_id,subject,department_id))",
    "CREATE INDEX org_department_members ON org_memberships(source_id,department_id)",
    "CREATE TABLE org_member_history (event_id TEXT PRIMARY KEY, member_id TEXT NOT NULL, event_kind TEXT NOT NULL, occurred_at TEXT NOT NULL, prior_role TEXT, next_role TEXT)",
    "CREATE INDEX org_member_events ON org_member_history(member_id,occurred_at)",
  ] },
];

export function statements(change: typeof changes[number], backend: Backend) {
  return change.sql.map(sql => sql.replace("{sequence}", backend === "sqlite" ? "INTEGER" : "BIGSERIAL"));
}
export const migrations = changes.map((change, index) => ({
  version: index + 1, name: change.name,
  checksum: createHash("sha256").update(JSON.stringify([index + 1, change.name, statements(change, "sqlite"), statements(change, "postgres")])).digest("hex"),
}));
