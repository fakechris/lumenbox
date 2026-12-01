/** Stamp the daemon artifact itself; a node launcher or nearby package is not its identity. */
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
let commit = "unknown";
try {
  commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "unknown";
} catch {
  commit = "unknown";
}
await build({ entryPoints: ["src/boxd/main.ts"], bundle: true, platform: "node", target: "node22", format: "cjs",
  outfile: "docker/box/boxd.cjs", define: { __BOXD_BUILD__: JSON.stringify({ version, commit }) } });
await build({ entryPoints: ["src/boxd/check-documents.ts"], bundle: true, platform: "node", target: "node22", format: "cjs", outfile: "docker/box/check-documents.cjs" });
