// The existing roster and box transactions are synchronous. Keep the driver on its
// own event loop until callers can await all persistence, including sign-in checks.
import { workerData } from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { checkIdentity, identityQuery } from "./org-identity.ts";

const { channel, uriPath, installation, create } = workerData as {
  channel: MessagePort; uriPath: string; installation: string; create: boolean;
};
let versionPin: string | undefined;
let client: Client | undefined;
let retryAt = 0, delay = 250;

function discard(connection: Client) {
  if (connection !== client) return;
  client = undefined;
  retryAt = Date.now() + delay;
  delay = Math.min(5000, delay * 2);
  void connection.end().catch(() => {});
}

async function connect(expected?: string): Promise<Client> {
  const connectionString = readFileSync(uriPath, "utf8").trim();
  if (!/^postgres(ql)?:\/\//.test(connectionString)) throw new Error();
  const connection = new Client({
    connectionString, application_name: "lumenbox", connectionTimeoutMillis: 3500,
    statement_timeout: 4000, idle_in_transaction_session_timeout: 10000,
  });
  client = connection;
  connection.on("error", () => discard(connection));
  await connection.connect();
  // Creation is one offline transaction, without an identity until initialization.
  if (!create) versionPin = checkIdentity((await connection.query(identityQuery)).rows, installation, expected ?? versionPin);
  delay = 250;
  return connection;
}

if (workerData.backend === "mysql") {
  void import("./org-mysql.ts").then(({serveMysql}) => serveMysql(workerData));
} else channel.on("message", async ({ sql, values, signal, inside, expected }) => {
  let connected = false;
  try {
    // Never continue a transaction on a new connection or replay an ambiguous write.
    if (!client && (inside || Date.now() < retryAt)) throw new Error();
    const connection = client ?? await connect(expected);
    connected = true;
    const result = await connection.query(sql, values);
    if (sql === "COMMIT" && result.command !== "COMMIT") throw new Error();
    channel.postMessage({ rows: result.rows });
  } catch (error) {
    // Statement errors (e.g. duplicate IDs) leave the session usable for ROLLBACK.
    // Never reuse a failed handshake or a connection with an ambiguous outcome.
    const statementError = error instanceof Error && "severity" in error && error.severity === "ERROR";
    if (client && (!connected || !statementError || sql === "ROLLBACK")) discard(client);
    channel.postMessage({ failed: true });
  } finally {
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  }
});
