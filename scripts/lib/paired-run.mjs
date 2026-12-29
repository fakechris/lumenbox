// Invoked in a disposable home by eval-report.mjs. A separate process keeps installation
// configuration and any other credentials out of every task, including compaction.
import { closeSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { livePair } from "../../src/evals/paired-episode.ts";

const { input, provider, amount, target, commit, verify } = JSON.parse(readFileSync(0, "utf8"));
// A plan may name a built-in suite instead of embedding the answers in a plan file.
if (input.syntheticSuite !== undefined) {
  const size = input.syntheticSuite;
  if (size === "mini" && verify) throw Error("mini is development only");
  if (input.roots !== undefined || !["mini", "full"].includes(size)) throw Error("invalid synthetic suite selection");
  const { syntheticRoots } = await import("../../src/evals/root-fixtures.ts");
  const { audit, toPairRoots } = await import("../../src/evals/root-suite.ts");
  const roots = syntheticRoots(size);
  audit(roots, size);
  input.roots = toPairRoots(roots);
}
const run = livePair(input, provider, amount);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, run.cancel);
const fd = openSync(target, "wx", 0o600);
const rounds = [];
try {
  const dev = await run.dev();
  rounds.push(dev);
  if (verify && dev.reason === "shortlist") rounds.push(...await run.verify());
  for (const r of rounds) console.log(r.split, r.reason, JSON.stringify(r.parent));
} finally {
  try {
    writeFileSync(fd, JSON.stringify({ commit, syntheticSuite: input.syntheticSuite, approvedMicroUSD: amount, ...run.report(), rounds }, null, 2));
  } finally { closeSync(fd); }
}
