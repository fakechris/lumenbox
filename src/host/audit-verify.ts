/**
 * `agentbox audit verify <package>` (INV-2314, docs/111 §7): checks an audit package offline, with nothing but the
 * package. For the organisation's `.tar.gz` (or the directory it unpacks to): every file the manifest names is
 * there, has the lines, bytes and SHA-256 the manifest says, and its chain — from the digest of the ledger's line
 * before the run to the last line — comes out at the manifest's `head`, over exactly `last - first + 1` lines. A
 * line taken out of the middle of any ledger fails it, naming the file. (A per-box export is a directory of files with
 * counts, not a package with continuity; it is not what this checks.)
 *
 * Read as a stream: a package is never held in memory whole.
 */

import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createGunzip } from "node:zlib";
import { chainStep, LineSplitter, PACKAGE_ROOT, readTar, type TarEntryReader } from "./audit-package.ts";
import { ORGANISATION_FORMAT, type OrganisationManifest } from "./org-audit-export.ts";

export interface VerifyReport {
  ok: boolean;
  format: string;
  /** Files checked and found as the manifest says. */
  checked: string[];
  /** What is wrong, each naming its file. */
  problems: string[];
}

interface FileCheck {
  lines: number;
  bytes: number;
  chain: string;
  digest: ReturnType<typeof createHash>;
  tail: string;
}

function checker(start: string): { reader: TarEntryReader; result: () => FileCheck } {
  const state: FileCheck = { lines: 0, bytes: 0, chain: start, digest: createHash("sha256"), tail: "" };
  const split = new LineSplitter(line => { state.lines += 1; state.chain = chainStep(state.chain, line); });
  return {
    reader: { data: chunk => { state.bytes += chunk.length; state.digest.update(chunk); split.data(chunk); }, end: () => { state.tail = split.end(); } },
    result: () => state,
  };
}

/** What is wrong with one file against its manifest entry, in words that name the file. */
function problemsOf(file: string, found: FileCheck, manifest: OrganisationManifest): string[] {
  const entry = manifest.files[file]!;
  const run = manifest.continuity[file];
  const problems: string[] = [];
  const where = run !== undefined ? ` (lines ${run.first}..${run.last} of the ledger)` : "";
  if (found.tail !== "") problems.push(`${file}: ends in a line with no newline: it was cut or edited`);
  if (found.lines !== entry.lines) problems.push(`${file}: ${found.lines} line(s), the manifest says ${entry.lines}${where}`);
  if (run !== undefined && run.last - run.first + 1 !== entry.lines) problems.push(`${file}: the manifest's run ${run.first}..${run.last} is not ${entry.lines} line(s)`);
  if (run === undefined && entry.lines > 0) problems.push(`${file}: has lines but no continuity in the manifest`);
  if (found.bytes !== entry.bytes) problems.push(`${file}: ${found.bytes} byte(s), the manifest says ${entry.bytes}`);
  if (found.digest.digest("hex") !== entry.sha256) problems.push(`${file}: its SHA-256 is not the manifest's`);
  if (run !== undefined && found.chain !== run.head) problems.push(`${file}: its lines do not chain to the manifest's head: a line is missing, added, changed or moved${where}`);
  return problems;
}

function readManifest(text: string): OrganisationManifest {
  const manifest = JSON.parse(text) as OrganisationManifest;
  if (manifest.format !== ORGANISATION_FORMAT) throw new Error(`not an organisation audit package (${String(manifest.format)})`);
  return manifest;
}

/** Checks a `.tar.gz` package as a stream: the manifest comes first, every file after it is checked as it passes. */
async function verifyTarball(path: string): Promise<VerifyReport> {
  let manifest: OrganisationManifest | undefined;
  let manifestText = "";
  const problems: string[] = [];
  const checked: string[] = [];
  const seen = new Set<string>();
  await readTar(createReadStream(path).pipe(createGunzip()), (name, _size) => {
    const relative = name.startsWith(`${PACKAGE_ROOT}/`) ? name.slice(PACKAGE_ROOT.length + 1) : name;
    if (relative === "manifest.json") {
      return { data: chunk => { manifestText += chunk.toString("utf8"); }, end: () => { manifest = readManifest(manifestText); } };
    }
    if (manifest === undefined) { problems.push(`${relative}: comes before the manifest`); return undefined; }
    if (manifest.files[relative] === undefined) { problems.push(`${relative}: is in the package but not in the manifest`); return undefined; }
    seen.add(relative);
    const check = checker(manifest.continuity[relative]?.before ?? "");
    return { data: check.reader.data, end: () => { check.reader.end(); problems.push(...problemsOf(relative, check.result(), manifest!)); checked.push(relative); } };
  });
  if (manifest === undefined) return { ok: false, format: "unknown", checked, problems: ["manifest.json: is not in the package"] };
  for (const file of Object.keys(manifest.files)) if (!seen.has(file)) problems.push(`${file}: is in the manifest but not in the package`);
  return { ok: problems.length === 0, format: manifest.format, checked: checked.filter(file => !problems.some(problem => problem.startsWith(`${file}:`))), problems };
}

/** Checks a directory: an unpacked organisation package (`tar xzf` makes `audit/`). */
async function verifyDirectory(dir: string): Promise<VerifyReport> {
  const root = existsSync(join(dir, "manifest.json")) ? dir : join(dir, PACKAGE_ROOT);
  const manifest = readManifest(readFileSync(join(root, "manifest.json"), "utf8"));
  const problems: string[] = [];
  const checked: string[] = [];
  for (const file of Object.keys(manifest.files)) {
    const path = join(root, file);
    if (!existsSync(path)) { problems.push(`${file}: is in the manifest but not in the package`); continue; }
    const check = checker(manifest.continuity[file]?.before ?? "");
    for await (const chunk of createReadStream(path)) check.reader.data(chunk as Buffer);
    check.reader.end();
    const found = problemsOf(file, check.result(), manifest);
    problems.push(...found);
    if (found.length === 0) checked.push(file);
  }
  return { ok: problems.length === 0, format: manifest.format, checked, problems };
}

export async function verifyAuditPackage(path: string): Promise<VerifyReport> {
  if (!existsSync(path)) throw new Error(`no package at ${path}`);
  return statSync(path).isDirectory() ? verifyDirectory(path) : verifyTarball(path);
}

export function describeVerify(report: VerifyReport, path: string): string[] {
  if (report.ok) return [`${path}: whole — ${report.checked.length} file(s) are as the manifest says, every ledger's lines contiguous and unchanged since the export`];
  return [`${path}: NOT whole`, ...report.problems.map(problem => `  ${problem}`)];
}
