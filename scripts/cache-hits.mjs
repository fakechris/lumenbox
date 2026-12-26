#!/usr/bin/env node
/**
 * Compare opening requests across builds without sending any data.
 * node scripts/cache-hits.mjs [--home DIR] [--since ISO] [--until ISO] [--summary]
 * Only retained usage details can identify round zero. Archived turn headers supply
 * build and prompt changes. A changed segment is an observation, not proof of eviction.
 */
import { createReadStream, readdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { comparisons, describe } from "./cache-comparison.mjs";
import { parseArgs } from "node:util";
import { cacheFigures, cacheKnown, isCall } from "../src/host/cache-figures.ts";

const string = { type: "string" };
const { values } = parseArgs({ options: { home: string, since: string, until: string, summary: { type: "boolean" } } });
const home = values.home ?? process.env.AGENTBOX_HOME ?? join(homedir(), ".agentbox");
const since = values.since === undefined ? -Infinity : Date.parse(values.since);
const until = values.until === undefined ? Infinity : Date.parse(values.until);
if (!(since < until)) throw new Error("Expected --since earlier than --until (ISO dates)");
async function* lines(file) {
  const stream = createReadStream(join(home, file), { encoding: "utf8" });
  let skipped = 0;
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    try { yield JSON.parse(line); } catch { skipped++; }
  }
  if (skipped) console.error(file + ": skipped " + skipped + " malformed rows");
}

const first = [], later = [], seen = new Set();
for await (const row of lines("usage.jsonl")) {
  if (row?.kind !== "turn" || !isCall(row) || !Number.isInteger(row.round) || row.round < 0) continue;
  // A continuation restarts round numbering inside the same turn. A time filter
  // must not turn the first retained continuation in the interval into an opener.
  const opening = row.round === 0 && !seen.has(row.turnId);
  if (row.turnId) seen.add(row.turnId);
  const at = Date.parse(row.at);
  if (!(at >= since && at < until)) continue;
  for (const field of ["inputTokens", "cacheReadTokens", "cacheWriteTokens"]) row[field] ??= 0;
  (opening ? first : later).push(row);
}
const wanted = new Set(first.map(r => r.turnId).filter(Boolean));
const begins = new Map();
const files = readdirSync(home);
const details = await comparisons(files, lines, first);
const logs = files.filter(name => /^turns(?:\.\d{4}-\d{2})?\.jsonl$/.test(name));
for (const file of logs.sort().reverse()) {
  if (!wanted.size) break;
  for await (const r of lines(file)) {
    if (r?.event === "begin" && wanted.delete(r.id)) begins.set(r.id, r);
  }
}

const input = row => row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens;
const pct = n => n === undefined ? "unknown" : (100 * n).toFixed(2) + "%";
function report(label, rows) {
  const { share, covered, of, calls } = cacheFigures(rows);
  let read = 0, known = 0, writes = 0;
  for (const row of rows) if (cacheKnown(row, "cacheRead")) {
    known += input(row);
    read += row.cacheReadTokens;
    writes += row.cacheWriteTokens;
  }
  console.log(label + " | " + of + "/" + calls + " reads known | input coverage " + pct(covered) +
    " | hit " + pct(share) + " (" + read + "/" + known + ") | non-hit " + (known - read) + " incl. writes " + writes);
}

const groups = new Map(), changes = new Map(), prefixes = new Map();
for (const row of first.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
  const begin = begins.get(row.turnId);
  const conversation = row.conversation ?? begin?.conversation ?? "main";
  const scope = conversation === "main" ? "main" : conversation.startsWith("routine/") ? "routine"
    : conversation.startsWith("fork/") ? "fork" : "other";
  const build = begin?.build;
  const label = [build?.version ?? "unknown-build", build?.commit, row.model ?? "unknown-model", scope].filter(Boolean).join(" ");
  if (!groups.has(label)) groups.set(label, []);
  groups.get(label).push(row);
  const change = begin?.promptChanged?.join("+") ?? "no comparison";
  if (!changes.has(change)) changes.set(change, []);
  changes.get(change).push(row);
  const wire = describe(details.get(row.call));
  if (!prefixes.has(wire.label)) prefixes.set(wire.label, []);
  prefixes.get(wire.label).push(row);
  if (values.summary) continue;
  const fp = begin?.promptFingerprint;
  const hashes = fp ? ["stable", "volatile", "tools"].map(k => k + "=" + (fp[k]?.slice(0, 6) ?? "?")).join(" ")
    : begin?.promptHash?.slice(0, 8) ?? "";
  const known = cacheKnown(row, "cacheRead");
  console.log(row.at, label, known ? "read " + row.cacheReadTokens + " of " + input(row) : "read unknown",
    hashes, "changed=" + (change || "none"), begin?.volatileInTail ? "tail" : "", "prefix=" + wire.label, wire.detail);
}
report("First rounds", first);
report("Later rounds", later);
for (const [label, rows] of groups) report("First " + label, rows);
for (const [change, rows] of changes) report("First changed=" + (change || "none"), rows);
console.log("Opening request comparisons are observations, not provider miss reasons. Each breakdown counts the same calls.");
for (const [label, rows] of prefixes) report("First prefix=" + label, rows);
