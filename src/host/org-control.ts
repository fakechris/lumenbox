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
    for (const n of [r.seq,r.inputTokens ?? 0,r.outputTokens ?? 0]) {
      if (!Number.isSafeInteger(n)) throw new Error("Invalid usage counters");
      args.push(String(n));
    }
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
