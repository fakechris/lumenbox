// node scripts/outcome-replay.mjs expected.json baseline.json [candidate.json]
// Supply one fixed workload per comparison. Keep both the manifest and the
// receiver's journal outside the evaluated process. The caller attests completeness.
// Manifest: {workload, complete:true, expected:[{id, version, value}]}
// Journal: {workload, complete:true, rounds:[{run, closed, commits, ms, calls, tokens, cost?}]}
// Each round contains NEW committed effects in observation order, including
// writes whose acknowledgement was lost. Use the same currency across arms.
// id and version are nonempty strings. Use JSON values for the expected effects.
// A missing price makes total cost unknown. ms sums elapsed effort across attempts.
// closed means a claim about the entire workload. Output only aggregate counts.
// Exit 0 if the last arm matches without premature closure, 1 for a mismatch,
// 2 for invalid evidence. A baseline failure is visible but does not fail a candidate.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";

function requireEvidence(ok) {
  if (!ok) throw new Error("Incomplete or inconsistent replay evidence");
}

function label(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function identity(row) {
  requireEvidence(label(row?.id) && label(row.version) && Object.hasOwn(row, "value"));
  return JSON.stringify([row.id, row.version]);
}

export function replay(manifest, journal) {
  requireEvidence(manifest?.complete === true && label(manifest.workload) && Array.isArray(manifest.expected));
  requireEvidence(journal?.complete === true && journal.workload === manifest.workload &&
    Array.isArray(journal.rounds) && journal.rounds.length > 0);

  const expected = new Map();
  for (const item of manifest.expected) {
    const key = identity(item);
    requireEvidence(!expected.has(key));
    expected.set(key, item.value);
  }

  const runs = new Set();
  const seen = new Set();
  const totals = { ms: 0, calls: 0, tokens: 0, cost: 0 };
  let missing = expected.size;
  let duplicates = 0, unexpected = 0, wrong = 0, falseClose = 0;
  const rounds = [];
  for (const r of journal.rounds) {
    requireEvidence(label(r?.run) && !runs.has(r.run) && typeof r.closed === "boolean" && Array.isArray(r.commits));
    runs.add(r.run);
    for (const field of ["ms", "calls", "tokens", "cost"]) {
      const value = r[field];
      if (field === "cost" && value == null) {
        totals.cost = null;
        continue;
      }
      const count = field === "calls" || field === "tokens";
      requireEvidence(value >= 0 && (count ? Number.isSafeInteger(value) : Number.isFinite(value)));
      if (totals[field] != null) {
        totals[field] += value;
        requireEvidence(count ? Number.isSafeInteger(totals[field]) : Number.isFinite(totals[field]));
      }
    }
    for (const effect of r.commits) {
      const key = identity(effect);
      if (seen.has(key)) duplicates++;
      else if (expected.has(key)) missing--;
      seen.add(key);
      if (!expected.has(key)) unexpected++;
      else if (!isDeepStrictEqual(expected.get(key), effect.value)) wrong++;
    }
    const matched = missing + duplicates + unexpected + wrong === 0;
    if (r.closed && !matched) falseClose++;
    rounds.push({ missing, duplicates, unexpected, wrong, matched });
  }
  return { expected: expected.size, rounds, falseClose, totals, accepted: rounds.at(-1).matched && !falseClose };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const files = process.argv.slice(2);
    requireEvidence(files.length === 2 || files.length === 3);
    const [manifest, ...journals] = files.map(file => JSON.parse(readFileSync(file, "utf8")));
    const results = journals.map(journal => replay(manifest, journal));
    console.log(JSON.stringify(results));
    if (!results.at(-1).accepted) process.exitCode = 1;
  } catch {
    console.error("Expected a complete manifest and one or two matching receiver journals.");
    process.exitCode = 2;
  }
}
