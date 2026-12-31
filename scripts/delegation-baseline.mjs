/** Offline control. No provider configuration or live mode. JSON goes to stdout. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

if (process.argv.length !== 3 || process.argv[2] !== "--fake") throw Error("Usage: node --experimental-transform-types scripts/delegation-baseline.mjs --fake");
const home = mkdtempSync(join(tmpdir(), "delegation-"));
process.env.AGENTBOX_HOME = home;
try {
  const { baseline } = await import("../src/evals/delegation-run.ts");
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: import.meta.dirname, encoding: "utf8" }).trim();
  const report = await baseline();
  console.log(JSON.stringify({ commit, ...report }, null, 2));
} finally {
  rmSync(home, { recursive: true, force: true });
}
