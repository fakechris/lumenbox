#!/usr/bin/env node
/**
 * The page's state has one owner (INV-2853): what the server told the page is held in the page's store
 * (src/web/page-store.ts), by id, and changed in one place. This holds the line against the two ways it
 * used to spread, and against the way an answer used to be taken in wherever it arrived (INV-3827):
 *
 *   - a top-level `var` in a page script (src/web/next-*-ui.ts): a second place that holds something;
 *   - a call of `refreshSoon()` (src/web/*-ui.ts): every list read again, for an event or a press that
 *     changed one of them. A press reads again what it changed (`readAgain`); an event marks what it may
 *     have changed (page-store.ts).
 *   - a call of `getJson()` in a page script (src/web/next-*-ui.ts): a read whose answer the script takes in by its
 *     own rule, or by none. What is read and held is read through its slot (`readLatest`, page-read.ts), which drops
 *     the answer to an earlier question and one from before a write.
 *   - a call of `postJson()` in a page script whose answer the script takes by its own `.then(function (got)`: a write's
 *     answer taken in as it comes, so of two writes the one answered last is what is shown, whichever was sent last
 *     (INV-3882). What a write answers with about something held is taken in through `writeLatest` or `writeNext`
 *     (page-read.ts). Those left answer with something of their own: a note, a preview, a thing just made.
 *
 * Each count is held in `page-state-baseline.json` and may only fall. Run by `npm run arch`.
 *
 *   node scripts/page-state-guard.mjs                    print the problems, exit 1 if any
 *   node scripts/page-state-guard.mjs --write-baseline   lower the baseline to what is counted (never raise it)
 *   node scripts/page-state-guard.mjs --list             where each write's answer is taken by hand; what goes wrong there
 *                                                        and how it looks is docs/solutions/page-wrong-after-a-press.md
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const BASELINE_FILE = "page-state-baseline.json";

/** The counts, and where each was found, for the page scripts under `root`. */
export function countPageState(root) {
  const dir = join(root, "src", "web"), found = { vars: [], refreshSoon: [], getJson: [], postAnswer: [] };
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith("-ui.ts") || name.endsWith(".test.ts")) continue;
    const text = readFileSync(join(dir, name), "utf8"), lines = text.split("\n");
    // A call may put space, or a line break, before its bracket: counted over the whole text, at the line the name is on.
    if (name.startsWith("next-")) for (const call of text.matchAll(/(?<!function\s+)\bgetJson\s*\(/g)) found.getJson.push(`src/web/${name}:${text.slice(0, call.index).split("\n").length}`);
    // The call's own brackets may nest and run over lines; what follows them is what is looked at.
    if (name.startsWith("next-")) for (const call of text.matchAll(/\bpostJson\s*\((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*\)\s*\.then\(\s*function\s*\(\s*\w/g)) found.postAnswer.push(`src/web/${name}:${text.slice(0, call.index).split("\n").length}`);
    lines.forEach((line, index) => {
      if (name.startsWith("next-") && /^var\s/.test(line)) found.vars.push(`src/web/${name}:${index + 1}`);
      for (const _call of line.matchAll(/(?<!function )\brefreshSoon\(\)/g)) found.refreshSoon.push(`src/web/${name}:${index + 1}`);
    });
  }
  return found;
}

/** What is over its ceiling, in sentences. */
export function pageStateProblems(found, baseline) {
  const problems = [];
  if (found.vars.length > baseline.vars) problems.push(`${found.vars.length} top-level vars in the page scripts, over the ceiling of ${baseline.vars}: hold it in the page's store (page-store.ts) instead — ${found.vars.slice(-3).join(", ")}`);
  if (found.refreshSoon.length > baseline.refreshSoon) problems.push(`${found.refreshSoon.length} calls of refreshSoon(), over the ceiling of ${baseline.refreshSoon}: read again only the lists the action changed (readAgain) — ${found.refreshSoon.join(", ")}`);
  if (found.getJson.length > baseline.getJson) problems.push(`${found.getJson.length} calls of getJson() in the page scripts, over the ceiling of ${baseline.getJson}: read what is held through its slot (readLatest, page-read.ts) — ${found.getJson.slice(-3).join(", ")}`);
  if (found.postAnswer.length > (baseline.postAnswer ?? 0)) problems.push(`${found.postAnswer.length} calls of postJson() in the page scripts take their answer by hand, over the ceiling of ${baseline.postAnswer ?? 0}: take in what a write answers with through writeLatest or writeNext (page-read.ts) — ${found.postAnswer.slice(-3).join(", ")}`);
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
  const path = join(root, BASELINE_FILE), baseline = JSON.parse(readFileSync(path, "utf8")), found = countPageState(root);
  if (process.argv.includes("--list")) { for (const at of found.postAnswer) console.log(at); process.exit(0); }
  if (process.argv.includes("--write-baseline")) {
    const next = { vars: Math.min(baseline.vars, found.vars.length), refreshSoon: Math.min(baseline.refreshSoon, found.refreshSoon.length), getJson: Math.min(baseline.getJson, found.getJson.length),
      postAnswer: Math.min(baseline.postAnswer ?? found.postAnswer.length, found.postAnswer.length) };
    writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`[page-state] ${BASELINE_FILE}: ${next.vars} top-level vars, ${next.refreshSoon} refreshSoon() calls, ${next.getJson} getJson() calls, ${next.postAnswer} postJson() answers taken by hand (lowered only)`);
    process.exit(0);
  }
  const problems = pageStateProblems(found, baseline);
  if (problems.length > 0) { for (const problem of problems) console.error(problem); process.exit(1); }
  console.log(`[page-state] ok: ${found.vars.length} top-level vars in the page scripts, ${found.refreshSoon.length} refreshSoon() calls, ${found.getJson.length} getJson() calls, ${found.postAnswer.length} postJson() answers taken by hand; none may grow`);
}
