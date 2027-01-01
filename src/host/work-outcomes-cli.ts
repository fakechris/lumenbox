/**
 * `lumenbox eval outcomes`: the report of work-outcomes.ts over this installation's own records (INV-3970).
 *
 * It opens files and prints. It writes nothing, not a cache and not a report file: a store that tidies itself on opening
 * (the task board, the usage ledger) is never constructed here, the lines are read as they lie. What it prints holds ids,
 * times and counts and stays on this machine.
 */

import { receiptReader } from "./outcome-files.ts";
import { currentForkChecks } from "./fork-check.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { auditRecords, ledgerLines } from "./ledger-store.ts";
import type { PolicyEvent } from "./policy-events.ts";
import type { VerificationRecord } from "./review-dispatch.ts";
import type { Rates } from "./spend.ts";
import type { Task } from "./tasks.ts";
import { BUCKET_MS, type UsageSum } from "./usage-history.ts";
import { isUse, type UsageRecord } from "./usage.ts";
import { outcomeReport, renderOutcomes, workOutcomes, type OutcomeInput, type WorkOutcome } from "./work-outcomes.ts";

const USAGE = "Usage: lumenbox eval outcomes [--from <ISO time>] [--to <ISO time>] [--rows] [--json]";

function rowsOf<T>(path: string, damaged = () => {}): T[] {
  const rows: T[] = [];
  for (const line of ledgerLines(path, damaged)) {
    if (line.trim() === "") continue;
    try { const row = JSON.parse(line) as T; if (row !== null && typeof row === "object") rows.push(row); else damaged(); } catch { damaged(); }
  }
  return rows;
}

/** Compaction writes the batch before cutting the live ledger. Count the overlap once.
 * A damaged line may be the last one, with no following sequence to reveal the hole. */
function usageWindow(path: string): Pick<OutcomeInput, "usage" | "usageFromStart" | "usageAfterMs"> {
  let damaged = false, covered = 0, after: number | undefined;
  const bad = () => { damaged = true; };
  const usage: (UsageRecord | UsageSum)[] = [];
  const valid = (row: UsageRecord | UsageSum) => row && Number.isFinite(Date.parse(row.at)) &&
    [row.inputTokens, row.outputTokens, row.cacheReadTokens, row.cacheWriteTokens].every(n => Number.isFinite(n) && n >= 0);
  const sequence = (n: number) => Number.isSafeInteger(n) && n > 0;
  for (const batch of rowsOf<{ from: number; to: number; rows: UsageSum[] }>(path + ".history.jsonl", bad)) {
    if (!sequence(batch.from) || !sequence(batch.to) || batch.from > batch.to || !Array.isArray(batch.rows)) { bad(); continue; }
    if (batch.to <= covered) continue;
    if (covered && batch.from !== covered + 1) bad();
    // The oldest retained sum dates the start of its quarter hour, not the first retained call.
    if (!covered && batch.from > 1) after = Infinity;
    for (const row of batch.rows) {
      if (!valid(row) || !sequence(row.calls)) { bad(); continue; }
      if (after !== undefined) after = Math.min(after, Date.parse(row.at) + BUCKET_MS - 1);
      usage.push(row);
    }
    covered = batch.to;
  }
  const archived = covered;
  for (const row of rowsOf<UsageRecord>(path, bad)) {
    if (!sequence(row.seq)) { bad(); continue; }
    if (row.seq <= archived) continue;
    if (covered && row.seq !== covered + 1) bad();
    if ((!covered && row.seq > 1) || after === Infinity) after = Date.parse(row.at);
    covered = row.seq;
    if (!isUse(row)) continue;
    if (!valid(row)) { bad(); continue; }
    usage.push(row);
  }
  return { usage, usageFromStart: !damaged && after === undefined, ...(!damaged && after !== undefined ? { usageAfterMs: after } : {}) };
}

/** Everything the report reads, from the files under `home`. Read only. */
export function readOutcomeInput(home: string, includeReceipts = true): Omit<OutcomeInput, "fromMs" | "toMs"> {
  // A torn event could have superseded an otherwise valid fork report.
  let damaged = false;
  const events = rowsOf<import("./fork-events.ts").ForkEvent>(join(home, "fork-events.jsonl"), () => { damaged = true; });
  // The board: one snapshot a line, the newest of each task standing.
  const tasks = new Map<string, Task>();
  for (const line of rowsOf<{ kind?: string; task?: Task }>(join(home, "tasks.jsonl"))) if (line.kind === "task" && typeof line.task?.id === "string") tasks.set(line.task.id, line.task);
  let rates: Rates | undefined;
  try { rates = (JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { rates?: Rates }).rates; } catch { /* no config, no rates: tokens are still counted */ }
  return {
    tasks: [...tasks.values()], ...usageWindow(join(home, "usage.jsonl")), ...(rates !== undefined ? { rates } : {}),
    ...(includeReceipts ? { readReceipts: receiptReader(join(home, "tasks.jsonl"), ledgerLines(join(home, "activity.jsonl"), () => {})) } : {}),
    turns: auditRecords(join(home, "turns.jsonl"), "monthly", () => {}),
    verdicts: rowsOf<VerificationRecord>(join(home, "verifications.jsonl")),
    forkChecks: damaged ? [] : currentForkChecks(events),
    policy: rowsOf<PolicyEvent>(join(home, "policy.jsonl")),
  };
}

function evidenceCells(row: WorkOutcome): string[] {
  const evidence = row.deliveryEvidence;
  if (!evidence) return [];
  return [`answer ${evidence.answer}`, `attachments ${evidence.attachments}`,
    ...evidence.files.map(file => `${file.source} turn ${file.turnId} version ${file.version ?? "?"} copy ${file.copy} comparison ${file.comparison}`)];
}

const cell = (row: WorkOutcome): string =>
  [row.taskId, row.startedAt.slice(0, 16), row.version ?? "?", row.kind, row.execution.is, row.verification.is, row.delivery.is, row.acceptance.is,
    ...evidenceCells(row),
    `box ${row.boxImage}`, row.boxImages.some(image => image !== row.boxImage) ? `observed ${row.boxImages.join(",")}` : "",
    `asks ${row.asks ?? "?"}+${row.approvals}`, row.waitedMs === undefined ? "waited ?" : `waited ${Math.round(row.waitedMs / 60_000)}m`,
    row.tokens === undefined ? "tokens ?" : `tokens ${row.tokens}`, `cut ${row.interruptions}/resumed ${row.recoveries}`, row.labs.length > 0 ? `labs ${row.labs.join(",")}` : ""].filter(Boolean).join("  ");

export async function cmdOutcomes(args: string[], io: { home: string; out: (line: string) => void; err: (line: string) => void }): Promise<number> {
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i += 1) {
    const key = args[i]!;
    if (key === "--rows" || key === "--json") { flags.set(key.slice(2), "yes"); continue; }
    const value = args[i + 1], ms = value === undefined ? NaN : Date.parse(value);
    if ((key !== "--from" && key !== "--to") || Number.isNaN(ms)) { io.err(`eval outcomes: ${key} ${key === "--from" || key === "--to" ? "needs a time" : "is not an option"}\n${USAGE}`); return 2; }
    flags.set(key.slice(2), String(ms));
    i += 1;
  }
  const from = flags.get("from"), to = flags.get("to");
  const found = workOutcomes({ ...readOutcomeInput(io.home, flags.has("json") || flags.has("rows")), ...(from !== undefined ? { fromMs: Number(from) } : {}), ...(to !== undefined ? { toMs: Number(to) } : {}) });
  const report = outcomeReport(found);
  if (flags.has("json")) { io.out(JSON.stringify({ report, rows: found.rows }, null, 2)); return 0; }
  for (const line of renderOutcomes(report)) io.out(line);
  if (!flags.has("rows")) return 0;
  io.out("");
  io.out("Each piece of work: task, began, version, kind, execution, check, delivery, the person, answer and file receipts, Box build, asks+approvals, waited, tokens, turns cut/resumed");
  for (const row of found.rows) io.out(`  ${cell(row)}`);
  return 0;
}
