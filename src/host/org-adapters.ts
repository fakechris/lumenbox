import { DatabaseSync } from "node:sqlite";
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";
import { join } from "node:path";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import type { Backend, OrgConfig } from "./org-db.ts";
import { dialects } from "./org-dialects.ts";

declare const ORG_PG_WORKER: string;
type Row = Record<string,string>;
interface Connection {
  query(sql: string, values: string[], inside: boolean, expected?: string): Row[];
  close(): void;
}

function sqlite(home: string, _config: OrgConfig, create: boolean): Connection {
  const path = join(home,"organisation.sqlite");
  if (!create && !existsSync(path)) throw new Error("Missing organisation database");
  const db = new DatabaseSync(path);
  try {
    chmodSync(path, 0o600);
    db.exec("PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON");
    return { query: (sql,values) => db.prepare(sql).all(...values) as Row[], close: () => db.close() };
  } catch (error) { db.close(); throw error; }
}

class RemoteDatabase implements Connection {
  private readonly worker: Worker;
  private readonly port: MessageChannel["port1"];
  private readonly mysql: boolean;
  private stopped = false;
  constructor(config: OrgConfig, create: boolean, private readonly invalidate: () => void) {
    const {uriPath,installation,backend} = config;
    this.mysql = backend === "mysql";
    const scheme = this.mysql ? /^mysql:\/\// : /^postgres(ql)?:\/\//;
    if (!uriPath || !scheme.test(readFileSync(uriPath,"utf8").trim())) throw new Error("Invalid database URI file");
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    const bundled = typeof ORG_PG_WORKER !== "undefined";
    this.worker = new Worker(bundled ? ORG_PG_WORKER : new URL(import.meta.url.endsWith(".ts") ? "./org-pg-worker.ts" : "./org-pg-worker.js", import.meta.url), {
      eval: bundled, workerData: { channel: port2, uriPath, installation, create, backend }, transferList: [port2],
    });
    const failed = () => { if (!this.stopped) this.invalidate(); };
    this.worker.once("error", failed);
    this.worker.once("exit", failed);
    this.worker.unref();
  }
  close() {
    if (this.stopped) return;
    this.stopped = true;
    this.port.close();
    void this.worker.terminate();
  }
  query(sql: string, values: string[], inside: boolean, expected?: string): Row[] {
    if (this.stopped) throw new Error("Organisation database unavailable");
    let index = 0;
    const signal = new Int32Array(new SharedArrayBuffer(4));
    this.port.postMessage({ sql: this.mysql ? sql : sql.replaceAll("?", () => "$" + ++index), values, signal, inside, expected });
    if (Atomics.wait(signal, 0, 0, 9000) === "timed-out") {
      this.invalidate();
      throw new Error("Organisation database timed out");
    }
    const answer = receiveMessageOnPort(this.port)?.message;
    if (this.mysql && answer?.secureLogin) throw new MysqlLoginRequired();
    if (!answer?.rows) throw new Error("Organisation database query failed");
    return answer.rows;
  }
}

type Open = (home: string, config: OrgConfig, create: boolean, invalidate: () => void) => Connection;
const remote: Open = (_, config, create, invalidate) => new RemoteDatabase(config,create,invalidate);
// Fixed diagnostic only. Raw driver errors can contain user and connection details.
export class MysqlLoginRequired extends Error {
  constructor() { super("MySQL requires secure authentication. Configure verified TLS (ssl-ca) or a local Unix socket (socketPath) in the URI file, then check org-db status."); }
}

const drivers: Record<Backend, Open> = { sqlite, postgres:remote, mysql:remote };

export function openAdapter(home: string, config: OrgConfig, create: boolean, invalidate: () => void, version: () => number) {
  if (!Object.hasOwn(drivers,config.backend)) throw new Error("Invalid organisation database configuration");
  const connection = drivers[config.backend](home,config,create,invalidate);
  const sql = dialects[config.backend];
  let inside = false;
  const query = (statement: string, ...values: string[]) => connection.query(statement, values, inside, version() ? String(version()) : undefined);
  function transaction<T>(action: () => T): T {
    if (inside) return action();
    query(sql.begin);
    inside = true;
    try {
      if (sql.lock) query(sql.lock);
      const result = action();
      query("COMMIT");
      return result;
    } catch (error) {
      try { query("ROLLBACK"); } catch { /* Worker discards a lost session. Keep the original failure and allow a later reconnect. */ }
      throw error;
    } finally { inside = false; }
  }
  return { sql, query, transaction, close: () => connection.close() };
}
