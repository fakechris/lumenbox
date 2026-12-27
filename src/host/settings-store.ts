import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { GRANDFATHERED_TYPES } from "../channels/channel-types.ts";
import { randomUUID } from "node:crypto";
import { readJsonObject, writeSnapshot } from "../snapshot-file.ts";
import { databaseAt, type OrgDatabase } from "./org-db.ts";

type Fields = Record<string,unknown>;
const models = ["provider","model","wire","fallbackProviders","modelDefaults","providerSettings",
  "sharedModels","routineModels","modelBudgets","customModelSlot"];
const quotas = ["personalBoxQuota","personBoxQuotas","departmentBoxQuotas"];
const managed = new Set([...models,...quotas]);
const revisionKey = "settingsRevision";

function selected(path:string) {
  if (basename(path)!=="config.json" && basename(path)!=="channels.json") return;
  const db = databaseAt(dirname(path));
  if (db && db.activeVersion >= 8) return db;
}

export function hasDatabaseSettings(home:string) {
  return Boolean(selected(join(home,"config.json")));
}

function object(value:unknown):Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid settings object");
  return value as Fields;
}

function split(raw:Fields) {
  const local:Fields = {}, policy:Fields = {};
  for (const [key,value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (quotas.includes(key) && key !== "personalBoxQuota" && !Object.keys(object(value)).length) continue;
    Object.defineProperty(managed.has(key) ? policy : local,key,{value,enumerable:true,writable:true,configurable:true});
  }
  return {local,policy};
}

// Provider credentials, custom endpoints, environment overrides and machine
// settings stay local. Reject unknown credential-bearing fields inside policy.
function checkMetadata(value:unknown) {
  if (!value || typeof value!=="object") return;
  for (const [key,child] of Object.entries(value)) {
    if (/^(?:key|api[_-]?key|.*secret|password|access[_-]?token|refresh[_-]?token|token|authorization|credentials?)$/i.test(key)) throw new Error("Unexpected credential in settings");
    checkMetadata(child);
  }
}

function policyRows(db:OrgDatabase):Fields {
  const result:Fields = {};
  const rows = db.query("SELECT id,data,'' AS subject FROM org_model_settings UNION ALL SELECT scope_kind AS id,CAST(quota AS "+(db.sql.castText ?? "TEXT")+") AS data,subject FROM org_box_quotas");
  for (const row of rows) {
    const id = row.id!;
    if (models.includes(id)) result[id] = JSON.parse(row.data!);
    else if (id === "personalBoxQuota") result[id] = Number(row.data);
    else if (quotas.includes(id)) {
      result[id] ??= {};
      const map = result[id];
      Object.defineProperty(map,row.subject!,{value:Number(row.data),enumerable:true,configurable:true,writable:true});
    } else throw new Error("Unknown policy setting");
  }
  return result;
}

function replacePolicy(db:OrgDatabase, policy:Fields) {
  db.query("DELETE FROM org_model_settings");
  db.query("DELETE FROM org_box_quotas");
  for (const [key,value] of Object.entries(policy)) {
    if (models.includes(key)) {
      checkMetadata(value);
      db.query("INSERT INTO org_model_settings(id,data) VALUES(?,?)",key,JSON.stringify(value));
    } else {
      const rows = key==="personalBoxQuota" ? {"":value} : object(value);
      for (const [subject,n] of Object.entries(rows)) {
        if (typeof n!=="number" || !Number.isInteger(n) || n<0 || n>99) throw new Error("Invalid box quota");
        db.query("INSERT INTO org_box_quotas(scope_kind,subject,quota) VALUES(?,?,?)",key,subject,String(n));
      }
    }
  }
}

function snapshot(path:string,data:Fields) {
  mkdirSync(dirname(path),{recursive:true});
  writeSnapshot(path,JSON.stringify(data,null,2)+"\n",0o600);
}

// Only mixed saves need a local journal. A crash before COMMIT keeps the
// previous settings. After COMMIT finish the local half before serving a read.
function recover(db:OrgDatabase,path:string) {
  const pending = path+".pending";
  if (!existsSync(pending)) return;
  db.transaction(()=>{
    if (!existsSync(pending)) return;
    const stage = object(JSON.parse(readFileSync(pending,"utf8")));
    if (stage.installation!==db.config.installation || typeof stage.revision!=="string") throw new Error("Unknown pending configuration");
    if (db.document(revisionKey)===stage.revision) snapshot(path,object(stage.local));
    unlinkSync(pending);
  });
}

export function loadSettings(path:string,onWarn:(message:string)=>void,localOnly=false):Fields|undefined {
  const db = localOnly ? undefined : selected(path);
  if (db) return activeSettings(db,path);
  if (!existsSync(path)) return undefined;
  let parsed:unknown;
  try { parsed = JSON.parse(readFileSync(path,"utf8")); }
  catch {
    onWarn(`config: ${path} is not valid JSON, using defaults`);
    return undefined;
  }
  if (!parsed || typeof parsed!=="object" || Array.isArray(parsed)) {
    onWarn(`config: ${path} should contain an object, using defaults`);
    return undefined;
  }
  return parsed as Fields;
}

export function readSettings(path:string) {
  const db = selected(path);
  return db ? activeSettings(db,path) : readJsonObject(path);
}

function activeSettings(db:OrgDatabase,path:string) {
  recover(db,path);
  const local = readJsonObject(path);
  if (local==="unreadable") throw new Error("Repair local configuration before opening settings");
  const fields = local==="absent"?{}:local;
  for (const key of managed) delete fields[key];
  return {...fields,...policyRows(db)};
}

export function saveSettings(path:string,raw:Fields) {
  const db = selected(path);
  if (!db) { snapshot(path,raw); return; }
  const {policy,local} = split(raw);
  db.transaction(()=>{
    recover(db,path);
    const stored = readJsonObject(path);
    if (stored==="unreadable") throw new Error("Repair local configuration before saving settings");
    if (stored!=="absent") for (const key of managed) delete stored[key];
    const changed = !same(stored==="absent"?{}:stored,local);
    if (!same(policyRows(db),policy)) {
      replacePolicy(db,policy);
      if (changed) {
        const revision = randomUUID();
        db.put(revisionKey,revision);
        snapshot(path+".pending",{installation:db.config.installation,revision,local});
      }
    } else if (changed) snapshot(path,local);
  });
  recover(db,path);
}

function validType(type:unknown) {
  return typeof type==="string" && (GRANDFATHERED_TYPES as readonly string[]).includes(type);
}

function channelRows(db:OrgDatabase) {
  return db.query("SELECT id,channel_type,incarnation,data FROM org_channels ORDER BY position_no").map(row=>{
    const record = object(JSON.parse(row.data!));
    if (!record.id || !validType(record.type) || record.id!==row.id || record.type!==row.channel_type || record.incarnation!==Number(row.incarnation)) throw new Error("Invalid channel identity");
    return record;
  });
}

function replaceChannels(db:OrgDatabase,channels:unknown[]) {
  db.query("DELETE FROM org_channels");
  for (const [index,item] of channels.entries()) {
    const record = object(item);
    checkMetadata(record);
    const {id,type,incarnation} = record;
    if (typeof id!=="string" || !id || typeof type!=="string" || !validType(type) || incarnation!==1) throw new Error("Invalid channel identity");
    db.query("INSERT INTO org_channels(id,channel_type,incarnation,position_no,data) VALUES(?,?,?,?,?)",id,type,"1",String(index),JSON.stringify(record));
  }
}

export function readChannels(path:string):string|undefined {
  const db = selected(path);
  if (db) return JSON.stringify({channels:channelRows(db)});
  return existsSync(path) ? readFileSync(path,"utf8") : undefined;
}

export function saveChannels(path:string,channels:unknown[]) {
  const db = selected(path);
  if (!db) { snapshot(path,{channels}); return; }
  db.transaction(()=>replaceChannels(db,channels));
}

function legacy(path:string):Fields {
  const value = readJsonObject(path);
  if (value==="unreadable") throw new Error("Invalid legacy settings");
  return value==="absent"?{}:value;
}

export function importSettings(home:string,source:OrgDatabase|undefined,dest:OrgDatabase,previous:number,target:number) {
  if (target<8 || (previous>=8 && source===dest)) return;
  const adopted = previous>=8 ? source : undefined;
  const file = join(home,"config.json");
  if (adopted) recover(adopted,file);
  else if (existsSync(file+".pending")) throw new Error("Resolve pending configuration before adoption");
  const policy = adopted ? policyRows(adopted) : split(legacy(file)).policy;
  const channelPath = join(home,"channels.json");
  const channels = adopted ? channelRows(adopted) : existsSync(channelPath) ? legacy(channelPath).channels : [];
  if (!Array.isArray(channels)) throw new Error("Invalid channel list");
  replacePolicy(dest,policy);
  replaceChannels(dest,channels);
  if (adopted) {
    const revision = adopted.document(revisionKey);
    if (revision) dest.put(revisionKey,revision);
  }
  if (!same(policyRows(dest),policy) || !same({channels:channelRows(dest)},{channels})) throw new Error("Settings verification failed");
}
