/**
 * Compare tracked tests to actual isolated runner entries. Case counts are informational.
 *
 * `--shard=i/n --summary=<file>` (CI, INV-3385) runs only Node's `--test-shard=i/n` part of the
 * suite and of the sweeps, and writes what it ran to <file>; whether every tracked file ran is then
 * judged once over all the shards by scripts/test-shards.mjs, since one shard cannot know.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { missingEntries, seenEntries } from "./test-discovery.mjs";
import { fileURLToPath } from "node:url";
import { hermeticEnv } from "./test-env.mjs";
import { underOsNetworkDeny } from "./test-sandbox.mjs";
import { parseShard, trackedTestFiles } from "./test-shards.mjs";

const flag = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const shardText = flag("shard");
const shard = shardText === undefined ? undefined : parseShard(shardText);
const summaryPath = flag("summary");
if ((shardText !== undefined && !shard) || (shard && !summaryPath) || (summaryPath && !shard)) {
  console.error("usage: node scripts/test-floor.mjs [--shard=<i>/<n> --summary=<file>]");
  process.exit(2);
}

const expected = trackedTestFiles();

/** The runner for one set of test files: the guard first, the OS sandbox around, TAP out. */
function runnerFor(globs) {
  return underOsNetworkDeny(process.execPath, [
    "--experimental-transform-types",
    // In place before the first test module: a test may not reach the network.
    "--import",
    fileURLToPath(new URL("./test-network-guard.mjs", import.meta.url)),
    "--import", fileURLToPath(new URL("./test-discovery.mjs", import.meta.url)),
    "--test",
    "--test-reporter=tap",
    "--test-timeout=30000",
    // Bound parallelism on busy developer machines without relaxing per-file deadlines.
    ...(process.env.AGENTBOX_TEST_CONCURRENCY ? [`--test-concurrency=${process.env.AGENTBOX_TEST_CONCURRENCY}`] : []),
    // Node sorts the files the globs match and keeps every n-th, so the shards partition the list.
    ...(shard ? [`--test-shard=${shard.index}/${shard.total}`] : []),
    ...globs,
  ]);
}

/** Runs one set of files under the hermetic environment and returns its exit code and TAP. */
function runFiles(runner) {
  return new Promise(resolve => {
    const child = spawn(
      runner.command,
      runner.args,
      // An allowlisted environment, not this shell's: see scripts/test-env.mjs. The run
      // must not be able to read a credential that happens to be exported here, and must
      // not be able to reach the live installation in ~/.agentbox.
      { stdio: ["ignore", "pipe", "inherit"], env: { ...hermeticEnv(), AGENTBOX_TEST_OS_NET: runner.osNet } }
    );
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      output += chunk;
      process.stdout.write(chunk);
    });
    child.on("close", code => resolve({ code, output }));
  });
}

const summary = tap => ({
  pass: Number(/^# pass (\d+)$/m.exec(tap)?.[1] ?? 0),
  fail: Number(/^# fail (\d+)$/m.exec(tap)?.[1] ?? 0),
  total: Number(/^# tests (\d+)$/m.exec(tap)?.[1] ?? 0),
});

const main = runnerFor([
  "src/**/*.test.ts",
  // The documents are checked like the code is: two of them claiming one number, or one
  // domain, is the same class of defect as two functions claiming one name.
  "scripts/*.test.mjs",
]);
console.error(
  main.osNet === "denied"
    ? `[test-floor] network: denied by the OS (${main.why}); loopback open; the in-process guard is the second layer`
    : `[test-floor] network: NOT denied by the OS — ${main.why}; only the in-process guard (fetch/http/https/net/tls) is in force. ` +
        "A spawned curl or git could reach out from a test on this machine; CI denies it."
);
const first = await runFiles(main);

// The sweeps (`*.sweep.ts`, INV-1332) run after the parallel suite, alone: each starts a dozen
// hosts as child processes and kills them, which beside a hundred concurrent test files is
// enough load to push unrelated files over the per-test clock, and to be pushed over it itself.
// Alone they take seconds.
console.error("[test-floor] sweeps: the crash sweep runs after the suite, alone");
const second = await runFiles(runnerFor(["src/**/*.sweep.ts"]));

const tap = `${first.output}\n${second.output}`;
const code = first.code !== 0 ? first.code : second.code;
const counts = [summary(first.output), summary(second.output)];
const pass = counts[0].pass + counts[1].pass;
const fail = counts[0].fail + counts[1].fail;
const total = counts[0].total + counts[1].total;

if (shard) {
  // Written before the verdict, so a failing shard's artifact still says what it ran.
  mkdirSync(dirname(summaryPath), { recursive: true });
  const files = [...seenEntries(tap)].sort();
  writeFileSync(summaryPath, `${JSON.stringify({ shard, files, tests: total, pass, fail }, null, 2)}\n`);
}

// Counted from the TAP summaries rather than by counting `ok` lines: subtests each emit one, so
// counting lines would inflate the number and make the floor meaningless.
if (code !== 0 || fail > 0) {
  console.error(`\n[test-floor] ${fail} test(s) failed.`);
  process.exit(1);
}

if (total === 0) {
  // Distinguished from "below the floor" because it means something different: the runner found
  // nothing at all, which is usually a glob or a working-directory problem, not lost tests.
  console.error(
    "\n[test-floor] No tests ran at all. The glob matched nothing, or every file failed to import."
  );
  process.exit(1);
}

if (shard) {
  console.log(`[test-floor] shard ${shard.index}/${shard.total}:`, pass, "tests ran in", seenEntries(tap).size,
    "files. Whether every tracked file ran is judged over all shards (scripts/test-shards.mjs).");
  process.exit(0);
}

const missing = missingEntries(expected, tap);
if (!expected.length || missing.length || !pass) {
  console.error("[test-floor] No tracked tests, no passes, or missing test entries", missing);
  process.exit(1);
}
console.log("[test-floor]", pass, "tests ran. All", expected.length, "tracked test files were discovered.");
