/**
 * `lumenbox eval outcomes`: the report of work-outcomes.ts over this installation's own records (INV-3970).
 *
 * It opens files and prints. It writes nothing, not a cache and not a report file: a store that tidies itself on opening
 * (the task board, the usage ledger) is never constructed here, the lines are read as they lie. What it prints holds ids,
 * times and counts and stays on this machine.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { auditRecords, ledgerLines } from "./ledger-store.ts";
import type { PolicyEvent } from "./policy-events.ts";
import type { VerificationRecord } from "./review-dispatch.ts";
import type { Rates } from "./spend.ts";
import type { Task } from "./tasks.ts";
import type { UsageSum } from "./usage-history.ts";
import { isUse, type UsageRecord } from "./usage.ts";
import { outcomeReport, renderOutcomes, workOutcomes, type OutcomeInput, type WorkOutcome } from "./work-outcomes.ts";

const USAGE = "Usage: lumenbox eval outcomes [--from <ISO time>] [--to <ISO time>] [--rows] [--json]";

function rowsOf<T>(path: string): T[] {
  const rows: T[] = [];
  for (const line of ledgerLines(path, () => {})) {
    if (line.trim() === "") continue;
    try { const row = JSON.parse(line) as T; if (row !== null && typeof row === "object") rows.push(row); } catch { /* a torn line is one row, not the file */ }
  }
  return rows;
}

/** Everything the report reads, from the files under `home`. Read only. */
export function readOutcomeInput(home: string): Omit<OutcomeInput, "fromMs" | "toMs"> {
  // The board: one snapshot a line, the newest of each task standing.
  const tasks = new Map<string, Task>();
  for (const line of rowsOf<{ kind?: string; task?: Task }>(join(home, "tasks.jsonl"))) if (line.kind === "task" && typeof line.task?.id === "string") tasks.set(line.task.id, line.task);
  // The usage ledger is a window: what compaction took off it is added up beside it, and a row both hold is counted once.
  const usagePath = join(home, "usage.jsonl"), batches = rowsOf<{ from?: number; to?: number; rows?: UsageSum[] }>(usagePath + ".history.jsonl").filter(batch => Array.isArray(batch.rows));
  const covered = batches.reduce((most, batch) => Math.max(most, batch.to ?? 0), 0), ledger = rowsOf<UsageRecord>(usagePath);
  const usage: (UsageRecord | UsageSum)[] = [...batches.flatMap(batch => batch.rows!), ...ledger.filter(row => isUse(row) && row.seq > covered)];
  const first = Math.min(...batches.map(batch => batch.from ?? Infinity), ...ledger.map(row => (typeof row.seq === "number" ? row.seq : Infinity)));
  let rates: Rates | undefined;
  try { rates = (JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { rates?: Rates }).rates; } catch { /* no config, no rates: tokens are still counted */ }
  return {
    tasks: [...tasks.values()], usage, usageFromStart: first <= 1, ...(rates !== undefined ? { rates } : {}),
    turns: auditRecords(join(home, "turns.jsonl"), "monthly", () => {}),
    verdicts: rowsOf<VerificationRecord>(join(home, "verifications.jsonl")),
    policy: rowsOf<PolicyEvent>(join(home, "policy.jsonl")),
  };
}

const cell = (row: WorkOutcome): string =>
  [row.taskId, row.startedAt.slice(0, 16), row.version ?? "?", row.kind, row.execution.is, row.verification.is, row.delivery.is, row.acceptance.is,
    `asks ${row.asks}+${row.approvals}`, row.waitedMs === undefined ? "waited ?" : `waited ${Math.round(row.waitedMs / 60_000)}m`,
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
  const found = workOutcomes({ ...readOutcomeInput(io.home), ...(from !== undefined ? { fromMs: Number(from) } : {}), ...(to !== undefined ? { toMs: Number(to) } : {}) });
  const report = outcomeReport(found);
  if (flags.has("json")) { io.out(JSON.stringify({ report, rows: found.rows }, null, 2)); return 0; }
  for (const line of renderOutcomes(report)) io.out(line);
  if (!flags.has("rows")) return 0;
  io.out("");
  io.out("Each piece of work: task, began, version, kind, execution, check, delivery, the person, asks+approvals, waited, tokens, turns cut/resumed");
  for (const row of found.rows) io.out(`  ${cell(row)}`);
  return 0;
}
