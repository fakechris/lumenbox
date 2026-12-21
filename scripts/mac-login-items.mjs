/**
 * The Login Items rows a macOS install has for one app.
 *
 * macOS records a login item against the app's code identity, and an ad-hoc signature has only
 * the cdhash of that exact build: every update is a different app to the system, so every update
 * that registered itself left another row with the same name and the same path. The rows are
 * separate records, so System Settings removes them one at a time and no button removes them
 * all. This does, in one go, and says what it found.
 *
 * Usage: node scripts/mac-login-items.mjs [--app LumenBox] [--clean]
 *   --clean   leave exactly one row for the app (the first one); the others go.
 *
 * It drives System Events over Apple Events, so the terminal that runs it needs permission to
 * control System Events (System Settings ▸ Privacy & Security ▸ Automation). It changes only
 * the rows of the named app.
 */

import { execFileSync } from "node:child_process";

const DEFAULT_APP = "LumenBox";

function appleScript(source) {
  return execFileSync("osascript", ["-e", source], { encoding: "utf8" }).trim();
}

/** The rows the system holds for an app, with the path each points at. */
export function loginItemRows(app) {
  const names = appleScript(`tell application "System Events" to get the name of every login item`);
  const paths = appleScript(`tell application "System Events" to get the path of every login item`);
  const split = value => value.split(",").map(each => each.trim().replace(/^"|"$/g, "")).filter(each => each !== "");
  return split(names).map((name, index) => ({ name, path: split(paths)[index] ?? "" })).filter(row => row.name === app);
}

/** Removes the extra rows, keeping the first; returns how many were there and how many went. */
export function cleanLoginItems(app) {
  const before = loginItemRows(app).length;
  const escaped = app.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  let current = before;
  while (current > 1) {
    appleScript(`tell application "System Events" to delete login item "${escaped}"`);
    const next = loginItemRows(app).length;
    if (next >= current) break;
    current = next;
  }
  return { before, after: current };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const appIndex = args.indexOf("--app");
  const app = appIndex >= 0 && args[appIndex + 1] ? args[appIndex + 1] : DEFAULT_APP;
  if (!args.includes("--clean")) {
    const rows = loginItemRows(app);
    console.log(`${rows.length} Login Items row(s) for ${app}:`);
    for (const row of rows) console.log(`  ${row.path}`);
    if (rows.length > 1) console.log("Run again with --clean to keep one and remove the rest.");
  } else {
    const { before, after } = cleanLoginItems(app);
    console.log(`${before} row(s) for ${app}, ${after} left.`);
  }
}
