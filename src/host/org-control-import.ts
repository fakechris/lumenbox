import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { importSettings } from "./settings-store.ts";
import { archivePaths } from "./jsonl.ts";
import { catalogs, controls, insertBatch, validateUsage, type ControlEntry as Entry } from "./org-control.ts";
import type { OrgDatabase } from "./org-db.ts";

// A large usage log need not fit in one JS string. Decode across chunk
// boundaries, rejecting invalid UTF-8 instead of silently changing the data.
function* lines(file:string) {
  const buffer = Buffer.alloc(64 * 1024);
  const decoder = new TextDecoder("utf-8",{fatal:true});
  const fd = openSync(file,"r");
  try {
    let pending = "";
    for (;;) {
      const count = readSync(fd,buffer,0,buffer.length,null);
      const chunk = pending + decoder.decode(buffer.subarray(0,count),{stream:count>0});
      const parts = chunk.split(/\r?\n/);
      pending = parts.pop()!;
      yield* parts;
      if (!count) { yield pending; return; }
    }
  } finally { closeSync(fd); }
}

function* files(home:string, streams:string[], version:number): Generator<Entry> {
  const names = [...streams];
  const root = join(home,"agents");
  if (version === 7 && existsSync(root)) {
    for (const dir of readdirSync(root,{withFileTypes:true})) {
      if (dir.isDirectory()) names.push("agents/"+dir.name+"/config-versions.jsonl");
    }
  }
  for (const name of names) {
    const path = join(home,name);
    for (const file of [...archivePaths(path),path+".1",path]) {
      if (!existsSync(file)) continue;
      for (const line of lines(file)) {
        if (line.trim()) yield [name,line,file !== path];
      }
    }
  }
}

function* rows(db: OrgDatabase, table:string): Generator<Entry> {
  let cursor = "0";
  for (;;) {
    const page = db.query(`SELECT seq,stream,data,archived FROM ${table} WHERE seq>? ORDER BY seq LIMIT 256`,cursor);
    for (const row of page) {
      cursor = String(row.seq);
      yield [row.stream!,row.data!,Number(row.archived) === 1];
    }
    if (page.length < 256) return;
  }
}

// Inside the destination transaction. Never consult a stale file once that
// stream has been adopted, including when its authoritative table is empty.
export function importControls(home:string, source:OrgDatabase|undefined, dest:OrgDatabase, previous:number, target:number) {
  for (const {version,table,streams} of controls) {
    if (version > target || (source === dest && version <= previous)) continue;
    const input = source && version <= previous ? rows(source,table) : files(home,streams,version);
    const expected = createHash("sha256"), actual = createHash("sha256");
    let batch: Entry[] = [], size = 0;
    const flush = () => {
      try { insertBatch(dest,batch); }
      catch { throw new Error("Cannot import organisation ledger "+table); }
      batch = [];
      size = 0;
    };
    let previousSeq = 0;
    for (const entry of input) {
      if (entry[0] === "usage.jsonl" && !entry[2]) {
        try { previousSeq = validateUsage(JSON.parse(entry[1]), previousSeq); }
        catch { throw new Error("Cannot import org_usage after sequence " + previousSeq); }
      }
      if (batch.length >= 100 || size + entry[1].length > 256 * 1024) flush();
      batch.push(entry);
      size += entry[1].length;
      expected.update(JSON.stringify(entry));
    }
    flush();
    for (const entry of rows(dest,table)) actual.update(JSON.stringify(entry));
    if (actual.digest("hex") !== expected.digest("hex")) throw new Error("Control ledger verification failed");
  }
  importSettings(home,source,dest,previous,target);
  if (target < 6 || (source === dest && previous >= 6)) return;
  for (const name of catalogs) {
    const path = join(home,name);
    const value = source && previous >= 6 ? source.document(name) : existsSync(path) ? readFileSync(path,"utf8") : undefined;
    if (value === undefined) continue;
    try {
      if (!Array.isArray(JSON.parse(value)?.items)) throw new Error();
    } catch { throw new Error("Invalid organisation catalog "+name); }
    dest.put(name,value);
    if (dest.document(name) !== value) throw new Error("Organisation catalog verification failed");
  }
}
