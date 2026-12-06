/**
 * `agentbox doctor`: what this installation's home holds against its limits, read only (INV-2769).
 *
 * `box-doctor` asks the sandbox what is wrong with it; this asks the host's own state. Today it has one
 * check — the kept files (docs/05 §2.7a): what they take, of how much, and whether that is near the
 * limit past which the copies sent longest ago are let go. It changes nothing: letting go is the
 * running server's, after each Tell that kept a file and at start.
 *
 * Exit status: 0 when every check is fine, 1 when one is near or past its limit.
 */

import { loadConfig } from "../config.ts";
import { keptUsage } from "./kept-files.ts";
import { limitBytesOf, limitState } from "./kept-limit.ts";
import { tasksPath } from "./tasks.ts";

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

export function cmdDoctor(out: (line: string) => void): number {
  const kept = keptFilesReport(tasksPath(), limitBytesOf(loadConfig(line => out(line))));
  for (const line of kept.lines) out(line);
  return kept.attention ? 1 : 0;
}
