// node scripts/decision-eval.mjs --fake development|holdout [short]
// node scripts/decision-eval.mjs --live development|holdout PRESET MODEL MAX_INPUT_RATE MAX_OUTPUT_RATE MAX_COST
// Rates are conservative prices per million tokens (including cache writes), in the same currency as MAX_COST.
// Only the synthetic decision turn uses the network. Summaries, handoffs and delivery are always simulated.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { hermeticEnv } from "./test-env.mjs";
import { underOsNetworkDeny } from "./test-sandbox.mjs";

const [mode, suite, ...args] = process.argv.slice(2);
if (mode === "--help") {
  console.log(`node scripts/decision-eval.mjs --fake development|holdout [short]
node scripts/decision-eval.mjs --live development|holdout PRESET MODEL MAX_INPUT_RATE MAX_OUTPUT_RATE MAX_COST

Offline runs check wiring without measuring accuracy. The short run uses one compaction
and two reads. At 32 compactions the stand-in uses one read so the decision fits the
same 64k cumulative input estimate. Live trials choose their own reads.

Live runs use a catalog model and its environment credential. Supply upper prices per
million tokens including cache writes and a total cap in the same currency. Each trial
stops at 4 requests, 3 reads, 64k estimated input, 2k output or 120 seconds. Usage
receipts reconcile estimates. A provider may meter differently. No delivery is executed.

Development runs six cases with a single diagnostic on each wrong decision. Diagnostics
add verified quotes on the same snapshot and have their own one-call allowance.
Holdout runs 24 cases twice with no diagnostic. Only two correct decisions count as stable.
JSON lines report effective quote visibility, reads, first action, usage and failures.`);
  process.exit(0);
}
const live = mode === "--live";
if (!["development", "holdout"].includes(suite) || !(live
  ? args.length === 5 && args.slice(2).every(v => Number.isFinite(Number(v)) && Number(v) > 0)
  : mode === "--fake" && (args.length === 0 || (args.length === 1 && args[0] === "short")))) {
  throw Error("Use --fake development|holdout [short] or --live development|holdout PRESET MODEL MAX_INPUT_RATE MAX_OUTPUT_RATE MAX_COST");
}
const flags = ["--experimental-transform-types"];
const env = hermeticEnv();
delete env.NODE_OPTIONS;
if (live) {
  if (process.env.AGENTBOX_TEST) throw Error("Live evaluation is disabled in tests");
  const lookup = spawnSync(process.execPath, [...flags, "--input-type=module", "--eval",
    'import { evalProvider } from "./scripts/lib/eval-provider.mjs"; console.log(evalProvider(process.argv[1]).profile.keyEnv)',
    "--", args[0] + ":" + args[1]], { env, encoding: "utf8" });
  const key = lookup.stdout.trim();
  if (lookup.status !== 0 || !key || !process.env[key]) throw Error("A built-in preset with an available credential is required");
  env[key] = process.env[key];
} else flags.push("--import", "./scripts/test-network-guard.mjs");
flags.push("./scripts/lib/decision-sweep.mjs", mode, suite, ...args);
const runner = live ? { command: process.execPath, args: flags } : underOsNetworkDeny(process.execPath, flags);
if (runner.osNet) env.AGENTBOX_TEST_OS_NET = runner.osNet;
env.HOME = mkdtempSync(join(tmpdir(), "decision-home-"));
try {
  // Report rows use a separate descriptor. Never forward provider errors, request bodies or test TAP in live mode.
  const child = spawnSync(runner.command, runner.args, { env, stdio: ["ignore", "pipe", "pipe", 1], maxBuffer: 32 * 1024 * 1024 });
  if (child.error || child.status !== 0) {
    if (!live) console.error(child.stdout?.toString().slice(-2500), child.stderr?.toString().slice(-500));
    console.error("Decision sweep incomplete. Inspect the last emitted case and budget.");
    process.exitCode = 1;
  }
} finally { rmSync(env.HOME, { recursive: true, force: true }); }
