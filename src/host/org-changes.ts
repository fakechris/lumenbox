import { mysqlStatement } from "./org-mysql-schema.ts";
import { createHash } from "node:crypto";
import { dialects, type Backend } from "./org-dialects.ts";

// Append only. The checksum format below pins the dialect set for each release.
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
  { name: "usage-and-budgets", sql: [
    "CREATE TABLE org_usage (seq {sequence} PRIMARY KEY, stream TEXT NOT NULL, archived INTEGER NOT NULL, occurred_at TEXT NOT NULL, " +
      "event_kind TEXT NOT NULL, subject_key TEXT NOT NULL, usage_seq BIGINT NOT NULL, input_tokens BIGINT NOT NULL, output_tokens BIGINT NOT NULL, data TEXT NOT NULL)",
    "CREATE INDEX org_usage_stream ON org_usage(stream,archived,seq)",
    "CREATE INDEX org_usage_cursor ON org_usage(usage_seq)",
    "CREATE TABLE org_budget_events (seq {sequence} PRIMARY KEY, stream TEXT NOT NULL, archived INTEGER NOT NULL, occurred_at TEXT NOT NULL, " +
      "event_kind TEXT NOT NULL, subject_key TEXT NOT NULL, data TEXT NOT NULL)",
    "CREATE INDEX org_budget_events_stream ON org_budget_events(stream,archived,seq)",
    "CREATE TABLE org_usage_history (seq {sequence} PRIMARY KEY, stream TEXT NOT NULL, archived INTEGER NOT NULL, occurred_at TEXT NOT NULL, " +
      "event_kind TEXT NOT NULL, subject_key TEXT NOT NULL, data TEXT NOT NULL)",
    "CREATE INDEX org_usage_history_stream ON org_usage_history(stream,archived,seq)",
  ] },
  { name: "security-audit", sql: [
    "CREATE TABLE org_security_events (seq {sequence} PRIMARY KEY, stream TEXT NOT NULL, archived INTEGER NOT NULL, occurred_at TEXT NOT NULL, " +
      "event_kind TEXT NOT NULL, subject_key TEXT NOT NULL, data TEXT NOT NULL)",
    "CREATE INDEX org_security_events_stream ON org_security_events(stream,archived,seq)",
  ] },
  { name: "organisation-assets", sql: [
    "CREATE TABLE org_asset_events (seq {sequence} PRIMARY KEY, stream TEXT NOT NULL, archived INTEGER NOT NULL, occurred_at TEXT NOT NULL, " +
      "event_kind TEXT NOT NULL, subject_key TEXT NOT NULL, data TEXT NOT NULL)",
    "CREATE INDEX org_asset_events_stream ON org_asset_events(stream,archived,seq)",
  ] },
  { name: "configuration-history", sql: [
    "CREATE TABLE org_config_events (seq {sequence} PRIMARY KEY, stream TEXT NOT NULL, archived INTEGER NOT NULL, occurred_at TEXT NOT NULL, " +
      "event_kind TEXT NOT NULL, subject_key TEXT NOT NULL, data TEXT NOT NULL)",
    "CREATE INDEX org_config_events_stream ON org_config_events(stream,archived,seq)",
  ] },
  { name: "usage-time-window", sql: [
    "CREATE INDEX org_usage_window ON org_usage(archived,occurred_at,seq)",
  ] },
  { name: "shared-settings", sql: [
    "CREATE TABLE org_model_settings (id TEXT PRIMARY KEY, data TEXT NOT NULL)",
    "CREATE TABLE org_box_quotas (scope_kind TEXT NOT NULL, subject TEXT NOT NULL, quota INTEGER NOT NULL CHECK(quota BETWEEN 0 AND 99), PRIMARY KEY(scope_kind,subject))",
    "CREATE TABLE org_channels (id TEXT PRIMARY KEY, channel_type TEXT NOT NULL, incarnation INTEGER NOT NULL CHECK(incarnation=1), position_no INTEGER NOT NULL UNIQUE, data TEXT NOT NULL)",
  ] },
];

export function statements(change: typeof changes[number], backend: Backend) {
  const ddl = change.sql.map(sql => sql.replace("{sequence}", dialects[backend].sequence));
  return backend === "mysql" ? ddl.map(mysqlStatement) : ddl;
}
// Never derive an old digest from the current driver registry. Extend this list only at
// a new migration boundary. A new driver must supply its own verified baseline for old SQL.
const checksumFormats: readonly { from: number; engines: readonly Backend[] }[] = [
  { from: 1, engines: ["sqlite","postgres"] },
  { from: 4, engines: ["sqlite","postgres","mysql"] },
];

function checksum(version: number, change: typeof changes[number]) {
  const format = checksumFormats.findLast(entry => version >= entry.from)!;
  const sql = format.engines.map(engine => statements(change, engine));
  return createHash("sha256").update(JSON.stringify([version, change.name, ...sql])).digest("hex");
}

export const migrations = changes.map((change, index) => ({
  version: index + 1, name: change.name,
  checksum: checksum(index + 1, change),
}));
