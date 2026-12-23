// PROTOTYPE (INV-3508). Sustained writes with a reader beside them; then a reader that holds its transaction open.
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const out = child => new Promise(resolve => { let text = ""; child.stdout.on("data", c => { text += c; }); child.on("exit", () => resolve(text.trim().split("\n").at(-1))); });
const writer = (mode, dir) => spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", "proto/step.ts", mode, dir, "agents", "50"], { env: { ...process.env, PROTO_ROUNDS: "15" }, stdio: ["ignore", "pipe", "inherit"] });
const reader = (mode, dir, hold) => spawn(process.execPath, ["proto/reader.mjs", mode, dir, "13", ...(hold ? ["hold"] : [])], { stdio: ["ignore", "pipe", "inherit"] });
const mb = path => existsSync(path) ? Number((statSync(path).size / 1e6).toFixed(2)) : 0;
for (const [mode, hold] of [["A"], ["B"], ["B", true]]) {
  const dir = mkdtempSync(join(tmpdir(), "proto-"));
  const w = out(writer(mode, dir)), r = out(reader(mode, dir, hold));
  const [wrote, read] = await Promise.all([w, r]);
  console.log(wrote); console.log(read);
  if (mode === "B") {
    const db = new DatabaseSync(join(dir, "control.db")), before = { dbMB: mb(join(dir, "control.db")), walMB: mb(join(dir, "control.db-wal")) };
    const s = performance.now(); const result = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get(); const ms = Number((performance.now() - s).toFixed(1));
    console.log(JSON.stringify({ checkpointAfter: hold ? "a held read transaction" : "ordinary reads", before, checkpointMs: ms, result, after: { dbMB: mb(join(dir, "control.db")), walMB: mb(join(dir, "control.db-wal")) } }));
    db.close();
  }
}
