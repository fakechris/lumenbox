/** Compare tracked tests to actual isolated runner entries. Case counts are informational. */
import { execFileSync, spawn } from "node:child_process";
import { missingEntries } from "./test-discovery.mjs";
import { fileURLToPath } from "node:url";
import { hermeticEnv } from "./test-env.mjs";
import { underOsNetworkDeny } from "./test-sandbox.mjs";

const expected = execFileSync("git", ["ls-files", "-z", "--", "*.test.ts", "*.test.mjs", "*.sweep.ts"],
  { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }).split("\0").filter(Boolean);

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

const code = first.code !== 0 ? first.code : second.code;
const counts = [summary(first.output), summary(second.output)];
const pass = counts[0].pass + counts[1].pass;
const fail = counts[0].fail + counts[1].fail;
const total = counts[0].total + counts[1].total;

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

const missing = missingEntries(expected, first.output + "\n" + second.output);
if (!expected.length || missing.length || !pass) {
  console.error("[test-floor] No tracked tests, no passes, or missing test entries", missing);
  process.exit(1);
}
console.log("[test-floor]", pass, "tests ran. All", expected.length, "tracked test files were discovered.");
