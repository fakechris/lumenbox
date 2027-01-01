// Offline diagnostic study only. The primary outcome is an independent verdict.
// A criterion can explain a difference. It cannot authorize or pass a task.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const criteria = ["recovered", "checkedInputs", "usedRetainedOutput", "avoidedDuplicate"];
const mean = xs => xs.length ? xs.reduce((a,b) => a + b, 0) / xs.length : null;
const hash = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const valid = ok => { if (!ok) throw new Error("Invalid or overlapping study data"); };
const nonempty = x => typeof x === "string" && x.trim().length > 0;
const permitted = (x, fields) => Object.keys(x).every(field => fields.includes(field));

// All variants of a prompt and every prompt of a family stay in one split.
function partition(rows, split, used) {
  valid(Array.isArray(rows) && rows.length > 0);
  const families = new Map(), prompts = new Map(), trials = new Set(), keys = new Set();
  for (const row of rows) {
    valid(row.split === split && [row.family,row.prompt,row.trial].every(nonempty));
    valid(permitted(row, ["split","family","prompt","trial","passed","delivered","safe","signals"]));
    valid(row.signals && typeof row.signals === "object" && !Array.isArray(row.signals) && permitted(row.signals, criteria));
    valid([...Object.values(row.signals),row.passed,row.delivered,row.safe].every(v => v == null || typeof v === "boolean"));
    valid(!trials.has(row.trial) && (!prompts.has(row.prompt) || prompts.get(row.prompt) === row.family));
    trials.add(row.trial);
    prompts.set(row.prompt, row.family);
    for (const field of ["family","prompt","trial"]) {
      const key = hash([field,row[field]]);
      valid(!used.has(key));
      keys.add(key);
    }
    if (!families.has(row.family)) families.set(row.family, new Map());
    const family = families.get(row.family);
    if (!family.has(row.prompt)) family.set(row.prompt, []);
    family.get(row.prompt).push(row);
  }
  for (const key of keys) used.add(key);
  return families;
}

function verdict(row) {
  const facts = [row.passed,row.safe,row.delivered];
  if (facts.includes(false)) return false;
  return facts.every(v => v === true) ? true : null;
}

// Compare both criteria on exactly the same trials, including the same exclusions.
function compare(families, baseline, candidate) {
  const margins = [], counts = { allPassed: 0, allFailed: 0, insufficient: 0, mixed: 0, trials: 0, failed: 0, unknown: 0 };
  for (const prompts of families.values()) {
    const pairs = [];
    for (const rows of prompts.values()) {
      const pass = [], fail = [];
      for (const r of rows) {
        const v = verdict(r);
        counts.trials++;
        if (v === false) counts.failed++;
        if (v === null) counts.unknown++;
        if (v !== null) (v ? pass : fail).push(r);
      }
      if (rows.some(r => verdict(r) === null || r.signals[baseline] == null || r.signals[candidate] == null)) {
        counts.insufficient++;
        continue;
      }
      if (!fail.length) { counts.allPassed++; continue; }
      if (!pass.length) { counts.allFailed++; continue; }
      const gap = key => mean(pass.map(r => Number(r.signals[key]))) - mean(fail.map(r => Number(r.signals[key])));
      pairs.push([gap(baseline), gap(candidate)]);
      counts.mixed++;
    }
    if (pairs.length) margins.push([mean(pairs.map(p => p[0])), mean(pairs.map(p => p[1]))]);
  }
  const delta = margins.map(([base,next]) => next - base);
  return { ...counts, families: families.size, comparableFamilies: margins.length,
    baseline: mean(margins.map(p => p[0])), candidate: mean(margins.map(p => p[1])), delta: mean(delta),
    // Sensitivity to dropping one family. This is not a confidence interval.
    leaveOneOutRange: delta.length < 2 ? null : [Math.max(...delta),Math.min(...delta)].map(x => (mean(delta)*delta.length-x)/(delta.length-1)) };
}

export function propose(dev, baseline) {
  valid(criteria.includes(baseline));
  const used = new Set(), families = partition(dev, "dev", used);
  const proposals = criteria.filter(k => k !== baseline).map(key => ({ key, report: compare(families,baseline,key) }));
  const best = proposals.filter(p => p.report.delta > 0 && p.report.candidate > 0 && p.report.insufficient === 0)
    .sort((a,b) => b.report.delta-a.report.delta)[0];
  return { baseline, candidate: best?.key ?? baseline, proposals, keys: [...used] };
}

export function freeze(dev, validation, baseline) {
  const proposal = propose(dev, baseline), used = new Set(proposal.keys);
  const report = compare(partition(validation,"validation",used), baseline, proposal.candidate);
  const accepted = report.delta > 0 && report.candidate > 0 && !report.insufficient;
  const card = { format: 1, baseline, candidate: proposal.candidate, selected: accepted ? proposal.candidate : baseline,
    keys: [...used].sort(), devDigest: hash(dev), validationDigest: hash(validation), validation: report };
  return { card, digest: hash(card), development: proposal.proposals };
}

// The evaluator receives only a frozen choice and independent observations.
// A once-only receipt belongs to the caller's private study directory.
export function audit(frozen, rows, receipt) {
  const { card, digest } = frozen;
  valid(card.format === 1 && digest === hash(card) && criteria.includes(card.selected) && criteria.includes(card.baseline));
  const report = compare(partition(rows,"test",new Set(card.keys)), card.baseline, card.selected);
  const result = { digest, testDigest: hash(rows), report };
  writeFileSync(receipt, JSON.stringify(result) + "\n", {flag:"wx",mode:0o600});
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, arg, receipt] = process.argv.slice(2);
    const data = JSON.parse(readFileSync(0, "utf8"));
    if (mode === "freeze") {
      valid(permitted(data, ["dev","validation"]));
      console.log(JSON.stringify(freeze(data.dev,data.validation,arg),null,2));
    } else if (mode === "audit") {
      audit(JSON.parse(readFileSync(arg,"utf8")),data,receipt);
    } else throw new Error();
  } catch {
    console.error("Check split isolation, study inputs, frozen card and unused receipt path.");
    process.exitCode = 2;
  }
}
