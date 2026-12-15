// Loaded before each test module in the runner's isolated child. Report the actual entry file,
// independently of the globs used to select tests and of how many assertions a file registers.
import { relative } from "node:path";

if (process.argv[1] && /\.(?:test\.(?:ts|mjs)|sweep\.ts)$/.test(process.argv[1])) {
  console.log("TEST_ENTRY " + JSON.stringify(relative(process.cwd(), process.argv[1]).replaceAll("\\", "/")));
}

export function missingEntries(expected, tap) {
  const seen = new Set([...tap.matchAll(/^# TEST_ENTRY (".*")$/gm)].map(match => JSON.parse(match[1])));
  return expected.filter(file => !seen.has(file));
}
