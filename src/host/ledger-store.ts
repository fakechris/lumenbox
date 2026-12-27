/** Single authority for installation ledgers. The selected schema owns a stream
 * even when it is empty. The legacy adapter is only for unadopted paths.
 * A failed database operation must never be retried against a file. */
import { existsSync, readFileSync } from "node:fs";
import { appendOrg, orgStream, streamName, type OrgDatabase } from "./org-db.ts";
import * as files from "./jsonl.ts";
import { control, controlLines } from "./org-control.ts";
import { newestByKey } from "./newest-by-key.ts";
export type { LedgerKind } from "./jsonl.ts";

export function appendLine(path:string, line:string, beforeFile?:()=>void):void {
  if (appendOrg(path,line)) return;
  beforeFile?.();
  files.appendLine(path,line);
}

export function appendLineDurably(path:string,line:string):void {
  if (!appendOrg(path,line)) files.appendLineDurably(path,line);
}

export function appendPrivate(path:string,line:string, legacy:(line:string)=>void):void {
  if (!appendOrg(path,line)) legacy(line);
}

export function maintainLedger(path:string, compact:()=>void):void {
  if (!orgStream(path)) compact();
}

export function ledgerLines(path:string, fileError?:(error:unknown)=>void):Iterable<string> {
  const db = orgStream(path);
  if (db) return db.iterate(streamName(path));
  try { return existsSync(path) ? readFileSync(path,"utf8").split("\n") : []; }
  catch (error) {
    if (!fileError) throw error;
    fileError(error);
    return [];
  }
}

export function ledgerText(path:string):string {
  return Array.from(ledgerLines(path)).join("\n");
}

export function readRecords<T>(path:string, bad:(line:number,detail:string)=>void):T[] {
  const db = orgStream(path);
  if (!db) return files.readRecords<T>(path,bad);
  return db.lines(streamName(path)).map(line=>JSON.parse(line) as T);
}

export function usageSince<T extends {seq:number}>(path:string, after:number, limit:number):T[] {
  const db = orgStream(path);
  if (db && Number.isSafeInteger(after) && Number.isSafeInteger(limit) && limit >= 0) {
    return db.query("SELECT data FROM org_usage WHERE archived=0 AND usage_seq>? ORDER BY usage_seq,seq LIMIT "+limit,String(after))
      .map(row=>JSON.parse(row.data!) as T);
  }
  return readRecords<T>(path,()=>{}).filter(row=>typeof row?.seq==="number" && row.seq>after).slice(0,limit);
}

/** Incremental activity projection shared by the roster and the merge preview. */
const activity = new WeakMap<OrgDatabase,{cursor:string; newest:Map<string,string>}>();
export function lastSpendByPrincipal(path: string) {
  const db = orgStream(path);
  if (!db) return newestByKey(path,"principal","at");
  const state = activity.get(db) ?? {cursor:"0",newest:new Map<string,string>()};
  // Keep the same incremental read contract as the file cursor. A reconnect
  // that replaces the database object starts with an empty cache.
  const rows = db.query("SELECT subject_key,MAX(occurred_at) AS latest,MAX(seq) AS newest_seq FROM org_usage WHERE archived=0 AND seq>? GROUP BY subject_key",state.cursor);
  for (const row of rows) {
    const id = row.subject_key!;
    if (id && row.latest! > (state.newest.get(id) ?? "")) state.newest.set(id,row.latest!);
    if (BigInt(row.newest_seq!) > BigInt(state.cursor)) state.cursor = String(row.newest_seq);
  }
  activity.set(db,state);
  return state.newest;
}

/** Audit views include already-imported history. Never mix it with stale
 * archives beside a selected database, even if the result is empty. */
export function* auditRecords(path:string, history:"current"|"monthly"|"rotated", onFileError?:(error:unknown)=>void, month=""):Generator<string> {
  const db = orgStream(path);
  if (db) {
    const name = streamName(path);
    if (control(name)) yield* controlLines(db,name,true);
    yield* db.iterate(name);
    return;
  }
  const archives = history === "monthly" ? files.archivePaths(path).filter(a=>a.slice(-13,-6)>=month) : history === "rotated" ? [path+".1"] : [];
  for (const file of [...archives,path]) {
    if (!existsSync(file)) continue;
    try { yield* readFileSync(file,"utf8").split("\n"); }
    catch (error) {
      if (!onFileError) throw error;
      onFileError(error);
    }
  }
}

export function usageWindow<T>(path:string, sinceMs:number, principal?:string):T[]|undefined {
    const db = orgStream(path);
    const date = new Date(sinceMs);
    if (!db || db.activeVersion < 8 || !Number.isFinite(date.getTime()) || date.toISOString().length !== 24) {
      return undefined;
    }
    const filter = principal === undefined ? "" : " AND subject_key=?";
    const args = principal === undefined ? [] : [principal];
    // Two index ranges, even on SQLite. Check the boundary second exactly in JS.
    const select = "SELECT seq,data FROM org_usage WHERE archived=0" + filter;
    const rows = db.query(select + " AND occurred_at='' UNION ALL " + select + " AND occurred_at>=? ORDER BY seq",
      ...args, ...args, date.toISOString().slice(0,19));
    return rows.map(row => JSON.parse(row.data!) as T);
}
