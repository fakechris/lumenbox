import type { OrgDatabase } from "./org-db.ts";

// Only installation-owned ledgers belong here. Unrelated files, even in
// an organisation home, keep their existing retention and replay rules.
export const controls = [
  { version:4, table:"org_usage", streams:["usage.jsonl"] },
  { version:4, table:"org_budget_events", streams:["spend-limits.jsonl"] },
  { version:4, table:"org_usage_history", streams:["usage.jsonl.history.jsonl"] },
  { version:5, table:"org_security_events", streams:["policy.jsonl","sign-ins.jsonl","desktop-sessions.jsonl","routine-grants.jsonl","vault-audit.jsonl"] },
  { version:6, table:"org_asset_events", streams:["org-skills.jsonl","org-skill-setup.jsonl","org-knowledge.jsonl"] },
  { version:7, table:"org_config_events", streams:["memory-audit.jsonl","network-events.jsonl"] },
];
export const catalogs = ["org-connectors.json","org-shared-catalog.json"];
export function control(name: string) {
  if (/^agents\/[^/]+\/config-versions\.jsonl$/.test(name)) return controls.at(-1);
  return controls.find(c => c.streams.includes(name));
}

export type ControlEntry = [string,string,boolean];

// Keep UTC timestamps with whole-second precision as supplied. Unknown dates
// always participate in budget checks. Keep the original JSON untouched.
function usageTime(at: unknown) {
  const ms = typeof at === "string" ? Date.parse(at) : NaN;
  if (!Number.isFinite(ms)) return "";
  const iso = new Date(ms).toISOString();
  if (iso.length !== 24) return "";
  return at === iso.replace(".000Z", "Z") ? String(at) : iso;
}

export function validateUsage(r: Record<string, unknown>, previous = 0) {
  if (!Number.isSafeInteger(r.seq) || Number(r.seq) <= previous || r.seq === Number.MAX_SAFE_INTEGER) {
    throw new Error("Invalid or non-increasing usage sequence");
  }
  for (const key of ["inputTokens","outputTokens","cacheReadTokens","cacheWriteTokens"]) {
    if (r[key] !== undefined && (!Number.isSafeInteger(r[key]) || Number(r[key]) < 0)) throw new Error("Invalid usage counters");
  }
  return Number(r.seq);
}

export function upgradeUsage(db: OrgDatabase) {
  let cursor = "0", previous = 0;
  for (;;) {
    const rows = db.query("SELECT seq,usage_seq,occurred_at,data FROM org_usage WHERE archived=0 AND seq>? ORDER BY seq LIMIT 256", cursor);
    for (const row of rows) {
      cursor = String(row.seq);
      const record = JSON.parse(row.data!);
      previous = validateUsage(record,previous);
      if (previous !== Number(row.usage_seq)) throw new Error("Usage cursor mismatch");
      const time = usageTime(record.at);
      if (row.occurred_at !== time) db.query("UPDATE org_usage SET occurred_at=? WHERE seq=?",time,cursor);
    }
    if (rows.length < 256) return;
  }
}

function project([name,data,archived]: ControlEntry) {
  const spec = control(name);
  if (!spec) throw new Error("Unknown organisation stream");
  const r = JSON.parse(data);
  if (!r || typeof r !== "object" || Array.isArray(r)) throw new Error("Invalid organisation record");
  const field = (...values: unknown[]) => String(values.find(v => typeof v === "string" || typeof v === "number") ?? "");
  const args = [name, archived ? "1" : "0",field(r.at,r.timestamp,r.time),field(r.kind,r.event,r.type,r.action,r.outcome),
    name === "usage.jsonl" ? field(r.principal) : field(r.principal,r.actor,r.by,r.agentId,r.subject,r.id,r.row?.agentId)];
  let columns = "stream,archived,occurred_at,event_kind,subject_key";
  if (name === "usage.jsonl") {
    columns += ",usage_seq,input_tokens,output_tokens";
    validateUsage(r);
    args[2] = usageTime(r.at);
    args.push(String(r.seq), String(r.inputTokens ?? 0), String(r.outputTokens ?? 0));
  }
  args.push(data);
  return { table:spec.table,columns,args };
}

export function insertControl(db: OrgDatabase, name:string, data:string) {
  insertBatch(db,[[name,data,false]]);
}

export function insertBatch(db: OrgDatabase, entries:ControlEntry[]) {
  if (!entries.length) return;
  const records = entries.map(project);
  const { table,columns,args } = records[0]!;
  if (records.some(r=>r.table !== table)) throw new Error("Mixed organisation tables");
  const tuple = "("+args.map(()=>"?").join(",")+")";
  db.query(`INSERT INTO ${table}(${columns},data) VALUES ${records.map(()=>tuple).join(",")}`, ...records.flatMap(r=>r.args));
}

export function* controlLines(db: OrgDatabase, name: string, archived = false) {
  const spec = control(name);
  if (!spec) throw new Error("Unknown organisation stream");
  const source = `FROM ${spec.table} WHERE stream=? AND archived=?`;
  const args = [name, archived ? "1" : "0"];
  const last = db.query(`SELECT MAX(seq) AS last ${source}`,...args)[0]?.last;
  if (!last) return;
  let cursor = "0";
  while (cursor !== String(last)) {
    const rows = db.query(`SELECT seq,data ${source} AND seq>? AND seq<=? ORDER BY seq LIMIT 256`,...args,cursor,String(last));
    if (!rows.length) throw new Error("Missing organisation control records");
    for (const row of rows) { cursor = String(row.seq); yield row.data!; }
  }
}
