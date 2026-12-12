/**
 * `agentbox doctor`: what this installation's home holds against its limits, read only (INV-2769).
 *
 * `box-doctor` asks the sandbox what is wrong with it; this asks the host's own state. The kept files
 * (docs/05 §2.7a): what they take, of how much, and whether that is near the limit past which the
 * copies sent longest ago are let go. The backups directory (docs/05 §2.0, INV-2772): what it holds
 * and who wrote it, and which copies from before a format upgrade the next one lets go. It changes
 * nothing: letting go is the running server's, after each Tell that kept a file and at start, and the
 * next format upgrade's. And how the installation treats its lines (INV-3001): which only alert and which stop.
 *
 * Exit status: 0 when every check is fine, 1 when one is near or past its limit. The backups never
 * set it: what is there is the person's to judge.
 */

import { agentboxHome, loadConfig } from "../config.ts";
import { backupRoot, KEEP_BACKUPS } from "./backup.ts";
import { type BackupEntry, KEEP_FORMAT_BACKUPS, planBackups } from "./format-backups.ts";
import { keptUsage } from "./kept-files.ts";
import { limitBytesOf, limitState } from "./kept-limit.ts";
import { tasksPath } from "./tasks.ts";
import { join } from "node:path";
import { boxRegistrationModeAt } from "./installation.ts";
import { adminCeiling, operatingReport, stoppingAgents } from "./operating-report.ts";
import { withCeiling } from "./policy-limits.ts";
import { defaultLimits } from "./policy.ts";
import { principalsPath } from "./principals.ts";

export function amount(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** The kept files' lines, and whether they want attention. */
export function keptFilesReport(tasksFile: string, limitBytes: number): { lines: string[]; attention: boolean } {
  const usage = keptUsage(tasksFile), state = limitState(usage.bytes, limitBytes);
  const lines = [
    `kept files: ${amount(usage.bytes)} of ${amount(limitBytes)} (${Math.round(state.share * 100)}%)`,
    `  ${usage.copies} cop${usage.copies === 1 ? "y" : "ies"} under ${usage.taskKeys} task(s) and ${usage.sentKeys} conversation(s); ` +
      `what tasks delivered ${amount(usage.taskBytes)}, sent copies only ${amount(usage.sentBytes)}; sharing saves ${amount(usage.unsharedBytes - usage.bytes)}`,
  ];
  if (state.over && usage.taskBytes > limitBytes) lines.push("  past the limit with what tasks delivered alone, none of which is let go: raise keptFilesLimitMB in config.json");
  else if (state.over) lines.push("  past the limit: the running server lets the copies sent longest ago go after the next Tell that keeps a file, or at its next start");
  else if (state.near) lines.push("  near the limit: past it the copies sent longest ago go first (never what a task delivered); raise keptFilesLimitMB in config.json to keep more");
  return { lines, attention: state.near || state.over };
}

const total = (entries: readonly BackupEntry[]): number => entries.reduce((sum, entry) => sum + entry.bytes, 0);
const listed = (entries: readonly BackupEntry[]): string => `${entries.length} (${amount(total(entries))})`;

/** The backups directory's lines: what it holds, by who wrote it, and what the format-backup rule would remove. Never affects the exit status. */
export function backupsReport(home: string, root: string, keep: number): string[] {
  const plan = planBackups({ home, root, keep });
  const all = [...plan.kept, ...plan.remove, ...plan.snapshots, ...plan.other];
  const lines = [
    `backups: ${amount(total(all))} in ${root}`,
    `  before a format upgrade: ${listed(plan.kept)} kept, the newest ${keep} and the latest upgrade's`,
    `  agentbox backup snapshots: ${listed(plan.snapshots)}, the newest ${KEEP_BACKUPS} kept by agentbox backup`,
    `  other (releases, by hand, other homes): ${listed(plan.other)}, never removed by LumenBox`,
  ];
  if (plan.remove.length > 0) lines.push(`  the next format upgrade removes ${listed(plan.remove)}: ${plan.remove.map(entry => entry.name).join(", ")}`);
  return lines;
}

export function cmdDoctor(out: (line: string) => void): number {
  const kept = keptFilesReport(tasksPath(), limitBytesOf(loadConfig(line => out(line))));
  for (const line of kept.lines) out(line);
  for (const line of backupsReport(agentboxHome(), backupRoot(), KEEP_FORMAT_BACKUPS)) out(line);
  const organisation = boxRegistrationModeAt(principalsPath(), false) === "organisation";
  const ledger = join(agentboxHome(), "spend-limits.jsonl");
  for (const line of operatingReport(organisation, withCeiling(defaultLimits(), adminCeiling(ledger)), stoppingAgents(ledger))) out(line);
  if (organisation && boxRegistrationModeAt(principalsPath(), true) !== "organisation") out("  (the roster names no installation mode: this holds for `agentbox web`; the desktop app runs it as a personal install)");
  return kept.attention ? 1 : 0;
}
