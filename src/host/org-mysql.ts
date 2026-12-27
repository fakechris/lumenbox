import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { MessagePort } from "node:worker_threads";
import { createConnection, type Connection, type RowDataPacket } from "mysql2/promise";
import { isLoopbackHost } from "../egress/loopback.ts";
import { checkIdentity, identityQuery } from "./org-identity.ts";

// Parse a small allowlist instead of passing arbitrary driver flags from the URI.
export function mysqlOptions(value: string) {
  const uri = new URL(value.trim());
  const host = uri.hostname.replace(/^\[|\]$/g, "");
  const database = decodeURIComponent(uri.pathname.slice(1));
  const socketPath = uri.searchParams.get("socketPath") ?? undefined;
  const ca = uri.searchParams.get("ssl-ca");
  const local = isLoopbackHost(host);
  if (uri.protocol !== "mysql:" || !host || !uri.username || !database || database.includes("/") || uri.hash ||
      [...uri.searchParams.keys()].some(key => !["socketPath","ssl-ca"].includes(key) || uri.searchParams.getAll(key).length !== 1) ||
      (socketPath !== undefined && (!local || !isAbsolute(socketPath) || uri.port || ca !== null)) ||
      (ca !== null && !isAbsolute(ca))) throw new Error("Invalid MySQL configuration");
  return {
    host, database, user:decodeURIComponent(uri.username), password:decodeURIComponent(uri.password),
    port:uri.port ? Number(uri.port) : 3306, socketPath,
    ssl: local && !ca ? undefined : {rejectUnauthorized:true, verifyIdentity:true, ...(ca ? {ca:readFileSync(ca)} : {})},
    connectTimeout:3500, charset:"utf8mb4", supportBigNumbers:true, bigNumberStrings:true,
    flags:["-LOCAL_FILES"], multipleStatements:false,
  };
}

export function serveMysql({channel,uriPath,installation,create}: {
  channel: MessagePort; uriPath:string; installation:string; create:boolean;
}) {
  let versionPin: string | undefined;
  let client: Connection | undefined;
  let retryAt = 0, delay = 250;
  function discard(connection: Connection) {
    if (connection !== client) return;
    client = undefined;
    retryAt = create ? Infinity : Date.now() + delay;
    delay = Math.min(5000,delay * 2);
    connection.destroy();
  }
  async function connect(expected?: string) {
    const connection = await createConnection(mysqlOptions(readFileSync(uriPath,"utf8")));
    client = connection;
    connection.on("error", () => discard(connection));
    const [server] = await connection.query<RowDataPacket[]>("SELECT VERSION() AS version");
    const version = String(server[0]?.version);
    const release = /^8\.(\d+)\.(\d+)/.exec(version);
    if (!release || (Number(release[1]) === 0 && Number(release[2]) < 19))
      throw new Error("MySQL 8.0.19 or newer 8.x required");
    await connection.query("SET SESSION autocommit=1, sql_mode='STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION', innodb_lock_wait_timeout=4, lock_wait_timeout=4");
    if (!create) {
      const [rows] = await connection.query<RowDataPacket[]>(identityQuery);
      versionPin = checkIdentity(rows, installation, expected ?? versionPin);
    }
    delay = 250;
    return connection;
  }
  channel.on("message", async ({sql,values,signal, inside, expected }) => {
    try {
      if (!client && (inside || Date.now() < retryAt)) throw new Error();
      const connection = client ?? await connect(expected);
      const [result] = values.length ? await connection.execute(sql,values) : await connection.query(sql);
      channel.postMessage({rows:Array.isArray(result) ? result : []});
    } catch (error) {
      // Some server errors roll back the entire transaction. Never continue it
      // in autocommit mode or reconnect under the interrupted caller.
      if (client) discard(client);
      const secureLogin = error instanceof Error && "code" in error && error.code === "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED";
      channel.postMessage({failed:true, secureLogin});
    } finally {
      Atomics.store(signal,0,1);
      Atomics.notify(signal,0);
    }
  });
}
