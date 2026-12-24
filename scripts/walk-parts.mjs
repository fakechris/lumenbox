/** The walk's parts, judged together (INV-3539): `node scripts/walk-parts.mjs <dir with each part's summary>`. See lib/walk-parts.mjs. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { aggregateParts, LANGS } from "./lib/walk-parts.mjs";
import { STEPS } from "./lib/walk-steps.mjs";

const dir = process.argv[2];
if (!dir) { console.error("usage: node scripts/walk-parts.mjs <dir with each part's summary>"); process.exit(2); }
const parts = readdirSync(dir, { recursive: true }).map(String).filter(name => name.endsWith(".json")).sort().map(name => JSON.parse(readFileSync(join(dir, name), "utf8")));
for (const { part, walked, seconds } of parts) console.log(`[walk-parts] part ${part.index}/${part.total}: ${walked.length} steps in ${seconds} s`);
const result = aggregateParts(STEPS.map(step => step.name), parts);
for (const problem of result.problems) console.error(`[walk-parts] ${problem}`);
if (!result.ok) process.exit(1);
console.log(`[walk-parts] each of the ${STEPS.length} steps was walked once in ${LANGS.join(" and ")}: ${result.walked} in all.`);
