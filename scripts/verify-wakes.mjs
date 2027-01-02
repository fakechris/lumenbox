/**
 * INV-4036. Run from the repository root with node scripts/verify-wakes.mjs.
 * Keep each assertion with the ledger that can establish it. These are distinct
 * crash windows, so passing one owner cannot stand in for a missing check.
 */
import { spawnSync } from "node:child_process";
import { hermeticEnv } from "./test-env.mjs";
import { underOsNetworkDeny } from "./test-sandbox.mjs";

const checks = [
  // The inbox owns accepted input. The work root owns the stable request and cancellation.
  ["web", "work-admission", /a crash after inbox admission .* via web$/],
  ["IM", "work-admission", /a crash after inbox admission .* via IM$/],
  ["stop", "work-admission", /a cancellation committed before queue cleanup/],
  ["identity", "work-admission", /explicit continuation cannot acknowledge/],
  // Firing and completion are different records. A missed completion cannot authorize another firing.
  ["window", "schedule", /a window already fired is not fired again/],
  ["interrupted run", "schedule", /a run interrupted by a restart is reported/],
  ["reminder version", "task-wakes", /a due date or a snooze/],
  ["intake", "event-intake", /the ledger is what a new process reads/],
  ["event result", "event-intake", /a finished routine still answers its event after a crash/],
  // A reminder is disposable. The saved report belongs to the original request.
  ["report", "fork-report", /a saved report is owed once/],
  ["cancelled report", "fork-report", /arrive, stop, read/],
  ["independent wait", "fork-report", /a receipt arriving during selection/],
  // A reply debt can survive a crash. Dispatch is governed by the original target and disposition.
  ["owed reply", "delivery-recovery", /verified completed work can send/],
  ["unknown send", "delivery-recovery", /a lost send is unknown/],
  ["endpoint change", "delivery-recovery", /channel replacement during backoff/],
];

const files = [...new Set(checks.map(([, file]) => `src/host/${file}.test.ts`))];
const runner = underOsNetworkDeny(process.execPath, [
  "--experimental-transform-types", "--import", "./scripts/test-network-guard.mjs",
  "--test", "--test-reporter=tap", "--test-concurrency=3", ...files,
]);
const result = spawnSync(runner.command, runner.args, {
  env: { ...hermeticEnv(), AGENTBOX_TEST_OS_NET: runner.osNet },
  encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
});
if (result.error) throw result.error;
if (result.status !== 0) {
  process.stderr.write(result.stderr + result.stdout);
  process.exit(1);
}
const passed = result.stdout.split("\n").filter(line => /^ok \d+ - /.test(line) && !/# (SKIP|TODO)/i.test(line));
for (const [boundary, file, scenario] of checks) {
  const found = passed.some(test => scenario.test(test));
  console.log(found ? "PASS" : "MISSING", boundary, file);
  if (!found) process.exitCode = 1;
}
