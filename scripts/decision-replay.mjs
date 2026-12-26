// node scripts/decision-replay.mjs > evidence.jsonl
// Run the long sweep separately from the short test on the floor. Only synthetic evidence goes to stdout.
import { spawnSync } from "node:child_process";
import { hermeticEnv } from "./test-env.mjs";
import { underOsNetworkDeny } from "./test-sandbox.mjs";

const sweep = `
  import { development, replayDecision } from "./src/evals/decision-replay.ts";
  import { useTempDirCleanup } from "./src/testing/temp-dir.ts";
  import { test } from "node:test";
  useTempDirCleanup();
  for (const fixture of development) {
    test(fixture[0], async () => console.log("DECISION", JSON.stringify(await replayDecision(fixture))));
  }
  test("long", async () => console.log("DECISION", JSON.stringify(await replayDecision(development[5], 32, true))));
`;
const runner = underOsNetworkDeny(process.execPath, [
  "--experimental-transform-types", "--import", "./scripts/test-network-guard.mjs", "--input-type=module", "--eval", sweep,
]);
const result = spawnSync(runner.command, runner.args, {
  env: { ...hermeticEnv(), AGENTBOX_TEST_OS_NET: runner.osNet }, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
});
if (result.error) throw result.error;
const rows = result.stdout.split("\n").filter(line => line.startsWith("DECISION "));
for (const line of rows) console.log(line.slice("DECISION ".length));
if (result.status !== 0 || rows.length !== 7) {
  console.error(result.stderr, result.stdout);
  process.exitCode = 1;
}
