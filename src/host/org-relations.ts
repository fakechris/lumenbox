import { randomUUID } from "node:crypto";
import { deepStrictEqual } from "node:assert";
import type { OrgDatabase } from "./org-db.ts";
import { asLink, parseAdminScopes } from "./org-access.ts";
import type { DirectoryRecord } from "./directory.ts";

type Member = { id: string; name: string; role: string; identities?: unknown[]; adminScopes?: string[] };

/** The compatibility document is assembled from a single statement snapshot. Empty arrays
 * in the extension payload distinguish missing legacy fields. They never carry grants. */
export function relationalMembers(db: OrgDatabase): Member[] {
  const members = new Map<string, Member>();
  const rows = db.query(`SELECT id,name,role,data,0 AS kind,position_no AS ordinal FROM org_members
    UNION ALL SELECT member_id,identity,CAST(incarnation AS TEXT),link_data,1,ordinal FROM org_identities
    UNION ALL SELECT member_id,'','',duty,2,ordinal FROM org_admin_grants ORDER BY kind,ordinal`);
  for (const { id, name, role, data, kind } of rows) {
    if (Number(kind) === 0) {
      const rest = JSON.parse(data!);
      if (Object.hasOwn(rest,"adminScopes")) rest.adminScopes = [];
      if (Object.hasOwn(rest,"identities")) rest.identities = [];
      members.set(id!, { ...rest, id, name, role });
    } else {
      const member = members.get(id!);
      if (!member) throw new Error("Orphaned member relation");
      if (Number(kind) === 1) {
        const raw = JSON.parse(data!), link = asLink(raw);
        if (!link || link.identity !== name || link.incarnation !== Number(role)) throw new Error("Invalid identity relation");
        member.identities ??= [];
        member.identities.push(raw);
      } else {
        member.adminScopes ??= [];
        member.adminScopes.push(data!);
      }
    }
  }
  return [...members.values()];
}

function event(db: OrgDatabase, kind: string, before?: Member, after?: Member) {
  db.query("INSERT INTO org_member_history VALUES(?,?,?,?,?,?)", randomUUID(), (before ?? after)!.id, kind,
    new Date().toISOString(), before?.role ?? "", after?.role ?? "");
}

export function storeMembers(db: OrgDatabase, people: Member[], backfill = false) {
  const held = new Map((backfill ? [] : relationalMembers(db)).map((person,index) => [person.id, { person, index }]));
  const seen = new Set<string>();
  const changed = people.filter((person,index) => {
    const { id, name, role, identities, adminScopes } = person;
    if (!id || typeof id !== "string" || typeof name !== "string" || !["admin","driver","viewer"].includes(role) || seen.has(id)) throw new Error("Invalid member");
    if (identities !== undefined && !Array.isArray(identities)) throw new Error("Invalid member identities");
    if (adminScopes !== undefined && (!parseAdminScopes(adminScopes) || (adminScopes.length && role !== "driver"))) throw new Error("Invalid member duties");
    seen.add(id);
    const old = held.get(id);
    if (old && old.index !== index) db.query("UPDATE org_members SET position_no=? WHERE id=?", String(index), id);
    return !old || old.person.role !== role || old.person.name !== name ||
      JSON.stringify(old.person.identities) !== JSON.stringify(identities) || JSON.stringify(old.person.adminScopes) !== JSON.stringify(adminScopes) ||
      !sameExtensions(old.person, person);
  });
  // Release all old bindings before inserting any new ones, including a move between two existing members.
  const replaced = new Set(changed.map(p => p.id));
  for (const [id, { person }] of held) {
    if (seen.has(id) && !replaced.has(id)) continue;
    db.query("DELETE FROM org_identities WHERE member_id=?", id);
    db.query("DELETE FROM org_admin_grants WHERE member_id=?", id);
    if (!seen.has(id)) {
      db.query("DELETE FROM org_members WHERE id=?", id);
      event(db, "removed", person);
    }
  }
  for (const [index, person] of people.entries()) {
    const { id, name, role, identities, adminScopes, ...rest } = person;
    if (!replaced.has(id)) continue;
    const data = JSON.stringify({ ...rest, identities: identities && [], adminScopes: adminScopes && [] });
    db.query("INSERT INTO org_members VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET position_no=excluded.position_no,name=excluded.name,role=excluded.role,data=excluded.data", id, String(index), name, role, data);
    for (const [ordinal, raw] of (identities ?? []).entries()) {
      const link = asLink(raw);
      if (!link || !Number.isSafeInteger(link.incarnation)) throw new Error("Invalid sign-in");
      db.query("INSERT INTO org_identities VALUES(?,?,?,?,?)", id, String(ordinal), link.identity, String(link.incarnation), JSON.stringify(raw));
    }
    for (const [ordinal, duty] of (adminScopes ?? []).entries()) db.query("INSERT INTO org_admin_grants VALUES(?,?,?)", id, duty, String(ordinal));
    const old = held.get(id)?.person;
    if (!old) event(db, backfill ? "baseline" : "joined", undefined, person);
    else {
      if (old.role !== role) event(db, "role", old, person);
      if (JSON.stringify(old.identities) !== JSON.stringify(identities)) event(db, "identities", old, person);
      if (JSON.stringify(old.adminScopes) !== JSON.stringify(adminScopes)) event(db, "duties", old, person);
    }
  }
}

function sameExtensions(a: Member, b: Member) {
  function extras({ id, name, role, identities, adminScopes, ...rest }: Member) { return JSON.stringify(rest); }
  return extras(a) === extras(b);
}

// Keep the directory snapshot for sync cursors and provider-specific fields. Membership
// never grants access. Namespace vendor IDs by door, incarnation and tenant.
export function indexDirectory(db: OrgDatabase, raw: string) {
  const records = JSON.parse(raw) as Record<string, DirectoryRecord>;
  db.query("DELETE FROM org_memberships");
  db.query("DELETE FROM org_directory_people");
  db.query("DELETE FROM org_departments");
  for (const [channel, { source, snapshot }] of Object.entries(records)) {
    if (!snapshot) continue;
    if (source.channelId !== channel || !Number.isSafeInteger(source.incarnation) || typeof source.tenantKey !== "string") throw new Error("Invalid directory source");
    const key = JSON.stringify([channel, source.incarnation, source.tenantKey]);
    for (const d of snapshot.departments) db.query("INSERT INTO org_departments VALUES(?,?,?,?)", key, d.vendorId, d.name, d.parentVendorId ?? "");
    for (const person of snapshot.people) {
      db.query("INSERT INTO org_directory_people VALUES(?,?,?)", key, person.vendorSubject, person.name);
      for (const department of new Set(person.departmentVendorIds)) db.query("INSERT INTO org_memberships VALUES(?,?,?)", key, person.vendorSubject, department);
    }
  }
}

export function backfillRelations(db: OrgDatabase) {
  const roster = db.document("principals.json"), directory = db.document("directory.json");
  if (roster) {
    const people = JSON.parse(roster).principals;
    storeMembers(db, people, true);
    deepStrictEqual(relationalMembers(db), people);
  }
  if (directory) indexDirectory(db, directory);
}

export function copyRelations(source: OrgDatabase, dest: OrgDatabase, snapshot: boolean) {
  if (!source.usesRelations()) return;
  // Cross-backend import already rebuilt current relationships through put(). Keep the
  // source history instead of the temporary baseline events created while reading the import.
  dest.query("DELETE FROM org_member_history");
  const tables = ["org_member_history"];
  if (snapshot) tables.push("org_identities","org_admin_grants","org_departments","org_directory_people","org_memberships");
  for (const table of tables) for (const row of source.query("SELECT * FROM " + table)) {
    const values = Object.values(row).map(String);
    dest.query("INSERT INTO " + table + " VALUES(" + values.map(() => "?").join(",") + ")", ...values);
  }
}
