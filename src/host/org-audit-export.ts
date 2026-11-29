/**
 * The organisation's audit export (INV-2314, docs/111 §3, §7, §8 gap 5): every audit ledger of the whole
 * installation, every box together, for one time window, as one `.tar.gz` an Admin downloads from Settings → Audit
 * or the operator writes with `agentbox audit export --all`.
 *
 * It holds audit records, never what is inside a person's box (docs/111 §1 rule 1): no transcript, no message a
 * person sent, no fetched page or kept tool result, no turn's opening words, and of a memory edit only who changed
 * which entry of whose agent and the versions, never the text before or after. `ORGANISATION_LEDGERS` is the one
 * list of what goes in; `ORGANISATION_OMITS` is what is left out and why, and both travel in the manifest.
 *
 * Each ledger's file is one contiguous run of the ledger's lines, from the first whose time falls in the window to
 * the last that does, in the ledger's own order (archives, rotated generation, live file). A line inside the run
 * whose own time is outside the window (a revocation's line written late, a standing grant re-stated) stays in, so
 * the run has no holes. The manifest says, per file, where the run sits in the ledger (`first`, `last`), how many
 * lines it has, the time of its first and last line, its SHA-256, and a chain over its lines that starts from the
 * digest of the ledger's line just before the run. `audit verify` (audit-verify.ts) checks all of it offline.
 *
 * What that proves, and does not, is docs/111 §7: the lines are contiguous and unchanged as the ledger stood when
 * the export was made. It is not tamper-evidence against the operator, who holds the disk (§6), and the package is
 * not signed: a manifest rewritten with its files passes. Its weight over time comes from keeping exports off the
 * machine — a later export whose run starts where an earlier one ended must name the earlier's last line.
 *
 * The export streams: each ledger is read line by line three times (find the run, measure it, write it) and written
 * to the sink as it is read, waiting when the sink is slow. A ledger that changes under the export in a way that
 * moves its run (a compaction mid-export) fails the export rather than writing a file its manifest does not describe.
 */

import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { createGzip } from "node:zlib";
import type { AgentRegistry } from "../agents/registry.ts";
import { ADMINISTRATION_LEDGER } from "./admin-ledger.ts";
import { ledgerGaps, redactLine } from "./audit-export.ts";
import { chainStep, ledgerSources, PACKAGE_ROOT, sha256, streamLines, tarEnd, tarHeader, tarPadding, writeAll } from "./audit-package.ts";

export const ORGANISATION_FORMAT = "agentbox-organisation-audit/1";

/** What a ledger's line becomes in the package, besides redaction. */
type Shape = (record: Record<string, unknown>) => Record<string, unknown>;

/** A memory edit's line without the memory: who, whose agent, which entry and which versions (docs/111 §1 rule 1). */
const withoutMemory: Shape = ({ before: _before, after: _after, ...rest }) => rest;

/** The ledgers the organisation's package carries, each whole for the window (docs/111 §3, docs/05 §2.4.1). */
export const ORGANISATION_LEDGERS: readonly { file: string; shape?: Shape }[] = [
  { file: ADMINISTRATION_LEDGER },
  { file: "tokens.jsonl" },
  { file: "sign-ins.jsonl" },
  { file: "desktop-sessions.jsonl" },
  { file: "activations.jsonl" },
  { file: "org-skills.jsonl" },
  { file: "org-skill-setup.jsonl" },
  { file: "policy.jsonl" },
  { file: "vault-audit.jsonl" },
  { file: "memory-audit.jsonl", shape: withoutMemory },
  { file: "network-events.jsonl" },
  { file: "usage.jsonl" },
  { file: "auto-review.jsonl" },
  { file: "answer-review.jsonl" },
  { file: "delegate-calls.jsonl" },
  { file: "ingress.jsonl" },
];

/** What a per-box export carries and this one does not, and why: the content of people's boxes. */
export const ORGANISATION_OMITS: Readonly<Record<string, string>> = {
  transcripts: "conversations inside a box",
  "messages.jsonl": "what people said through the doors",
  "turns.jsonl": "each turn's opening words",
  fetched: "pages an agent read",
  results: "what an agent's tools returned",
  "memory-audit.jsonl before/after": "the text of an agent's memory",
};

export interface LedgerContinuity {
  /** Positions of the run in the ledger as it stood (1-based, blank lines not counted). */
  first: number;
  last: number;
  /** SHA-256 of the ledger's line just before `first`, as the package would write it; null when `first` is 1. */
  before: string | null;
  /** The chain after the last line: chainStep over every line from `before` (or ""). */
  head: string;
}

export interface OrganisationManifest {
  format: typeof ORGANISATION_FORMAT;
  generatedAt: string;
  from: string;
  to: string;
  /** Every box and its agents, by name: who the lines' ids are (docs/111 §1: a box's name, never what is in it). */
  boxes: { id: string; name: string; agents: { id: string; name: string }[] }[];
  /** Per file, by path inside the package: its lines, the time of its first and last line, its SHA-256. */
  files: Record<string, { lines: number; firstAt: string | null; lastAt: string | null; sha256: string; bytes: number }>;
  continuity: Record<string, LedgerContinuity>;
  omits: Readonly<Record<string, string>>;
  redactions: { exact: number; pattern: number };
  gaps?: { file: string; from: string; to: string; late: number; lost: number }[];
  proves: string;
}

export interface OrganisationExportOptions {
  home: string;
  registry: Pick<AgentRegistry, "listBoxes" | "agentsIn">;
  from: string;
  to: string;
  held?: ReadonlyMap<string, string>;
  now?: () => Date;
}

export const PROVES =
  "Each file is lines first..last of its ledger as the ledger stood when this package was made, in order, none left out, none changed since. " +
  "It does not prove the ledger was never edited before that: whoever runs the server holds the disk, and this package is not signed.";

function timeOf(line: string): string | undefined {
  try {
    const record = JSON.parse(line) as Record<string, unknown>;
    const at = typeof record.at === "string" ? record.at : typeof record.receivedAt === "string" ? record.receivedAt : undefined;
    return at !== undefined && !Number.isNaN(Date.parse(at)) ? at : undefined;
  } catch { return undefined; }
}

/** Checks a window and returns it as instants. */
export function exportWindow(from: string, to: string): { from: number; to: number } {
  const window = { from: Date.parse(from), to: Date.parse(to) };
  if (Number.isNaN(window.from) || Number.isNaN(window.to) || window.from > window.to) throw new Error(`the range ${from} .. ${to} is not two instants in order`);
  return window;
}

interface Planned { file: string; sources: string[]; shape?: Shape; first: number; last: number; before: string | null }

/**
 * Writes the organisation's package for a window to `sink` as a `.tar.gz`, and returns its manifest. The sink is
 * ended when the package is whole; on a failure it is destroyed, so a reader never takes a part for the whole.
 */
export async function exportOrganisation(options: OrganisationExportOptions, sink: Writable): Promise<OrganisationManifest> {
  const window = exportWindow(options.from, options.to);
  const held = options.held ?? new Map<string, string>();
  const now = (options.now ?? (() => new Date()))();
  const redactions = { exact: 0, pattern: 0 };
  const shapeLine = (line: string, shape: Shape | undefined, count: boolean): string => {
    let text = line;
    if (shape !== undefined) {
      try { text = JSON.stringify(shape(JSON.parse(line) as Record<string, unknown>)); } catch { text = JSON.stringify({ unreadable: true }); }
    }
    const redacted = redactLine(text, held);
    if (count) { redactions.exact += redacted.exact; redactions.pattern += redacted.pattern; }
    return redacted.text;
  };

  // 1. Where each ledger's run is: the first and last line whose time falls in the window.
  const planned: Planned[] = [];
  for (const ledger of ORGANISATION_LEDGERS) {
    const sources = ledgerSources(join(options.home, ledger.file));
    let position = 0, first = 0, last = 0, previous: string | undefined, beforeRaw: string | undefined;
    for await (const line of streamLines(sources)) {
      position += 1;
      const at = timeOf(line);
      const inside = at !== undefined && Date.parse(at) >= window.from && Date.parse(at) <= window.to;
      if (inside) { if (first === 0) { first = position; beforeRaw = previous; } last = position; }
      previous = line;
    }
    planned.push({ file: ledger.file, sources, ...(ledger.shape !== undefined ? { shape: ledger.shape } : {}), first, last,
      before: first > 1 && beforeRaw !== undefined ? sha256(shapeLine(beforeRaw, ledger.shape, false)) : null });
  }

  // 2. What each file will be, so its tar header can say its size and the manifest can go first.
  const files: OrganisationManifest["files"] = {};
  const continuity: OrganisationManifest["continuity"] = {};
  const measure = async (ledger: Planned) => {
    const digest = createHash("sha256");
    let chain = ledger.before ?? "", lines = 0, bytes = 0, firstAt: string | null = null, lastAt: string | null = null;
    for await (const text of runOf(ledger, line => shapeLine(line, ledger.shape, true))) {
      digest.update(`${text}\n`);
      chain = chainStep(chain, text);
      lines += 1; bytes += Buffer.byteLength(text) + 1;
      const at = timeOf(text);
      if (lines === 1) firstAt = at ?? null;
      lastAt = at ?? lastAt;
    }
    files[ledger.file] = { lines, firstAt, lastAt, sha256: digest.digest("hex"), bytes };
    if (ledger.first > 0) continuity[ledger.file] = { first: ledger.first, last: ledger.last, before: ledger.before, head: chain };
  };
  for (const ledger of planned) await measure(ledger);

  const gaps: NonNullable<OrganisationManifest["gaps"]> = [];
  for (const file of [ADMINISTRATION_LEDGER, "tokens.jsonl"]) {
    const lines: string[] = [];
    // Only the lines that say a gap: a ledger's other lines are not held for this.
    for await (const line of streamLines(ledgerSources(join(options.home, file)))) if (line.includes("\"recordedLate\"") || line.includes("\"ledger.lost\"")) lines.push(line);
    gaps.push(...ledgerGaps(file, lines).filter(gap => Date.parse(gap.to) >= window.from && Date.parse(gap.from) <= window.to));
  }

  const manifest: OrganisationManifest = {
    format: ORGANISATION_FORMAT,
    generatedAt: now.toISOString(),
    from: options.from,
    to: options.to,
    boxes: options.registry.listBoxes().map(box => ({ id: box.id, name: box.name, agents: options.registry.agentsIn(box.id).map(agent => ({ id: agent.id, name: agent.profile.name })) })),
    files,
    continuity,
    omits: ORGANISATION_OMITS,
    redactions,
    ...(gaps.length > 0 ? { gaps } : {}),
    proves: PROVES,
  };

  // 3. The package: the manifest first, then each file, checked against what was measured as it is written.
  const gzip = createGzip();
  gzip.pipe(sink);
  try {
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    await writeAll(gzip, tarHeader(`${PACKAGE_ROOT}/manifest.json`, manifestBytes.length, now));
    await writeAll(gzip, manifestBytes);
    await writeAll(gzip, tarPadding(manifestBytes.length));
    for (const ledger of planned) {
      const expected = files[ledger.file]!;
      await writeAll(gzip, tarHeader(`${PACKAGE_ROOT}/${ledger.file}`, expected.bytes, now));
      const digest = createHash("sha256");
      let bytes = 0;
      for await (const text of runOf(ledger, line => shapeLine(line, ledger.shape, false))) {
        const chunk = Buffer.from(`${text}\n`);
        bytes += chunk.length;
        if (bytes > expected.bytes) break;
        digest.update(chunk);
        await writeAll(gzip, chunk);
      }
      if (bytes !== expected.bytes || digest.digest("hex") !== expected.sha256) throw new Error(`${ledger.file} changed while it was exported; export again`);
      await writeAll(gzip, tarPadding(expected.bytes));
    }
    await writeAll(gzip, tarEnd());
    await new Promise<void>((resolve, reject) => { sink.once("finish", resolve); sink.once("close", resolve); sink.once("error", reject); gzip.end(); });
  } catch (error) {
    gzip.destroy();
    sink.destroy(error instanceof Error ? error : new Error(String(error)));
    throw error;
  }
  return manifest;
}

/** The run's lines, shaped, read again from the ledger. */
async function* runOf(ledger: Planned, shape: (line: string) => string): AsyncGenerator<string> {
  if (ledger.first === 0) return;
  let position = 0;
  for await (const line of streamLines(ledger.sources)) {
    position += 1;
    if (position < ledger.first) continue;
    if (position > ledger.last) return;
    yield shape(line);
  }
}

/** The report, for the terminal. */
export function describeOrganisationExport(manifest: OrganisationManifest, out: string): string[] {
  const total = Object.values(manifest.files).reduce((sum, file) => sum + file.lines, 0);
  const lines = [
    `Audit export for the whole installation, ${manifest.from} .. ${manifest.to}`,
    `  ${out}`,
    `  ${total} record(s) across ${Object.keys(manifest.files).length} ledger(s); ${manifest.boxes.length} box(es)`,
  ];
  for (const [file, entry] of Object.entries(manifest.files)) if (entry.lines > 0) lines.push(`  ${file}: ${entry.lines}`);
  for (const gap of manifest.gaps ?? []) lines.push(`  ${gap.file}: ${gap.lost > 0 ? `${gap.lost} line(s) lost` : `${gap.late} line(s) written late`}, ${gap.from} .. ${gap.to}`);
  lines.push(`  redacted: ${manifest.redactions.exact} held value(s), ${manifest.redactions.pattern} credential-shaped string(s)`);
  lines.push(`  not included: ${Object.keys(manifest.omits).join(", ")}`);
  lines.push(`  check it: agentbox audit verify ${out}`);
  return lines;
}
