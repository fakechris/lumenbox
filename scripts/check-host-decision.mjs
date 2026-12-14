// A design-time counterexample check. No model, execution, persistence or product imports.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function named(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function checkDecision(rows) {
  if (!Array.isArray(rows) || rows.length < 2) throw new Error("Supply at least two cases for one decision.");
  const seen = new Map();
  let fields;
  for (const [i, row] of rows.entries()) {
    const { case: label, facts, required } = row ?? {};
    if (!named(label) || !named(required) || !facts || typeof facts !== "object" || Array.isArray(facts)) {
      throw new Error(`Row ${i + 1} needs a case, facts object and required decision.`);
    }
    const keys = Object.keys(facts).sort();
    if (keys.some(key => !named(key) || !(typeof facts[key] === "boolean" || named(facts[key]) || Number.isSafeInteger(facts[key])))) {
      throw new Error(`Use named, scalar facts in "${label}". Represent missing evidence explicitly.`);
    }
    fields ??= JSON.stringify(keys);
    if (fields !== JSON.stringify(keys)) throw new Error(`Different fact names in "${label}". Supply the same observations in every case.`);
    const input = JSON.stringify(keys.map(key => facts[key]));
    const prior = seen.get(input);
    if (prior && prior.required !== required) {
      throw new Error(`Identical host observations require different decisions in "${prior.case}" and "${label}". These facts are insufficient.`);
    }
    seen.set(input, row);
  }
  if (new Set(rows.map(row => row.required)).size < 2) throw new Error("Include both sides of the decision.");
  return `${rows.length} cases, ${seen.size} distinct observations. No contradiction in this sample. Coverage and implementation still need review.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(checkDecision(JSON.parse(readFileSync(0, "utf8"))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
