// The existing roster and box transactions are synchronous. Keep the driver on its
// own event loop until callers can await all persistence, including sign-in checks.
import { workerData } from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { Client } from "pg";

const { channel, uriPath } = workerData as { channel: MessagePort; uriPath: string };
let client: Client | undefined;
let broken = false;
channel.on("message", async ({ sql, values, signal }) => {
  try {
    if (broken) throw new Error();
    if (!client) {
      client = new Client({
        connectionString: readFileSync(uriPath, "utf8").trim(),
        application_name: "lumenbox", connectionTimeoutMillis: 3500, statement_timeout: 4000, idle_in_transaction_session_timeout: 10000,
      });
      client.on("error", () => { broken = true; });
      await client.connect();
    }
    const result = await client.query(sql, values);
    channel.postMessage({ rows: result.rows });
  } catch {
    // Neither driver diagnostics nor connection strings cross the process boundary.
    channel.postMessage({ failed: true });
  } finally {
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  }
});
