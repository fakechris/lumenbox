// Invoked in a disposable home by eval-report.mjs. A separate process keeps installation
// configuration and any other credentials out of every task, including compaction.
import { closeSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { livePair } from "../../src/evals/paired-episode.ts";

const { input, provider, amount, target, commit, verify } = JSON.parse(readFileSync(0, "utf8"));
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
    writeFileSync(fd, JSON.stringify({ commit, approvedMicroUSD: amount, ...run.report(), rounds }, null, 2));
  } finally { closeSync(fd); }
}
