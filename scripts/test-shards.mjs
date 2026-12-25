/**
 * The suite split across CI jobs (INV-3385), judged as one run.
 *
 * Each shard (`node scripts/test-floor.mjs --shard=i/n --summary=<file>`) writes what it ran: the
 * test files it executed and its TAP counts. A shard on its own cannot tell whether a file was lost
 * — the file may simply belong to another shard — so the judgement happens here, once every shard
 * has reported:
 *   - every shard 1..n reported, once, and all agree on n;
 *   - every tracked test file was executed by exactly one shard (none missing, none twice: two
 *     shards running one file means the split is not the partition it is meant to be);
 *   - the shards together ran at least `floor` tests and none failed.
 *
 * The floor is the unsharded run's: since INV-3126 the guard against a lost suite is the tracked
 * file list, not a case count, so the count only has to show that something ran.
 *
 *   node scripts/test-shards.mjs <dir-with-shard-summaries>
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_FLOOR = 1;

/** Parses `i/n` (1 ≤ i ≤ n) as Node's `--test-shard` does, or returns undefined. */
export function parseShard(text) {
  const match = /^(\d+)\/(\d+)$/.exec(text ?? "");
  if (!match) return undefined;
  const index = Number(match[1]);
  const total = Number(match[2]);
  return index >= 1 && index <= total ? { index, total } : undefined;
}

/**
 * Judges the shards' summaries against the tracked test files.
 * @param {string[]} expected tracked test files (`git ls-files`)
 * @param {{shard: {index: number, total: number}, files: string[], tests: number, pass: number, fail: number}[]} shards
 * @returns {{ok: boolean, problems: string[], tests: number, pass: number, missing: string[], duplicated: string[]}}
 */
export function aggregateShards(expected, shards, { floor = DEFAULT_FLOOR } = {}) {
  const problems = [];
  if (!expected.length) problems.push("no tracked test files");
  if (!shards.length) problems.push("no shard summaries");

  const totals = new Set(shards.map(s => s.shard.total));
  if (totals.size > 1) problems.push(`shards disagree on the shard count: ${[...totals].join(", ")}`);
  const of = shards[0]?.shard.total ?? 0;
  const indexes = shards.map(s => s.shard.index);
  for (let i = 1; i <= of; i++) {
    const n = indexes.filter(x => x === i).length;
    if (n === 0) problems.push(`shard ${i}/${of} did not report`);
    if (n > 1) problems.push(`shard ${i}/${of} reported ${n} times`);
  }

  const ranBy = new Map();
  for (const s of shards) {
    for (const file of new Set(s.files)) ranBy.set(file, [...(ranBy.get(file) ?? []), s.shard.index]);
  }
  const missing = expected.filter(file => !ranBy.has(file));
  const duplicated = [...ranBy].filter(([, by]) => by.length > 1).map(([file]) => file).sort();
  if (missing.length) problems.push(`${missing.length} tracked test file(s) ran in no shard: ${missing.join(", ")}`);
  if (duplicated.length) {
    problems.push(
      `${duplicated.length} test file(s) ran in more than one shard: ` +
        duplicated.map(file => `${file} (${ranBy.get(file).join(", ")})`).join(", ")
    );
  }

  const tests = shards.reduce((sum, s) => sum + s.tests, 0);
  const pass = shards.reduce((sum, s) => sum + s.pass, 0);
  const fail = shards.reduce((sum, s) => sum + s.fail, 0);
  if (fail > 0) problems.push(`${fail} test(s) failed`);
  if (tests < floor) problems.push(`${tests} test(s) ran across the shards; the floor is ${floor}`);
  if (!pass) problems.push("no test passed");

  return { ok: problems.length === 0, problems, tests, pass, missing, duplicated };
}

/** The tracked test files, as the unsharded run lists them. */
export function trackedTestFiles() {
  return execFileSync("git", ["ls-files", "-z", "--", "*.test.ts", "*.test.mjs", "*.sweep.ts"], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
}

/**
 * One summary for each shard: its latest attempt's (INV-3595). After "Re-run failed jobs" a run holds the failed attempt's
 * summary and the rerun's; judging the older one kept a run red whose shards had all passed. The latest is taken whether it
 * passed or failed. Two summaries of one shard from one attempt are both kept, and `aggregateShards` says so.
 * @param {{shard: {index: number}, attempt?: number}[]} shards
 */
export function latestAttempts(shards) {
  const newest = new Map();
  for (const s of shards) newest.set(s.shard.index, Math.max(newest.get(s.shard.index) ?? 0, s.attempt ?? 0));
  return shards.filter(s => (s.attempt ?? 0) === newest.get(s.shard.index));
}

/** The attempt a summary's artifact folder names (`test-shard-<i>-<attempt>/…`), or 0 when it names none. */
export function attemptOf(name) {
  const match = /(?:^|[\\/])test-shard-\d+-(\d+)[\\/]/.exec(name);
  return match ? Number(match[1]) : 0;
}

/** Every `*.json` under `dir`, at any depth: the downloaded artifacts keep one folder each, named with their attempt. */
function readSummaries(dir) {
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter(name => name.endsWith(".json"))
    .sort()
    .map(name => ({ ...JSON.parse(readFileSync(join(dir, name), "utf8")), attempt: attemptOf(name) }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: node scripts/test-shards.mjs <dir-with-shard-summaries>");
    process.exit(2);
  }
  const shards = latestAttempts(readSummaries(dir));
  const expected = trackedTestFiles();
  const result = aggregateShards(expected, shards);
  for (const s of shards) {
    console.log(`[test-shards] shard ${s.shard.index}/${s.shard.total}: ${s.files.length} files, ${s.tests} tests, ${s.pass} passed`);
  }
  if (!result.ok) {
    for (const problem of result.problems) console.error(`[test-shards] ${problem}`);
    process.exit(1);
  }
  console.log(
    `[test-shards] ${result.pass} tests ran across ${shards.length} shards. ` +
      `Each of the ${expected.length} tracked test files ran in one shard and only one.`
  );
}
