/**
 * Compact per-file unified diff for organisation skill updates (INV-3393).
 * Pure function with zero side effects and bounded memory/output so large skill files never stall review.
 */

import type { SkillFiles } from "./org-skills.ts";

export interface SkillFileDiff {
  path: string;
  status: "added" | "removed" | "modified";
  addedLines: number;
  removedLines: number;
  patch: string;
}

export interface SkillFilesDiff {
  added: string[];
  removed: string[];
  modified: string[];
  unchanged: string[];
  files: SkillFileDiff[];
}

const CONTEXT_LINES = 3;
const MAX_LCS_CELLS = 200_000;
const MAX_PATCH_LINES = 240;

type Op = { kind: "=" | "-" | "+"; line: string };

function splitLines(text: string): string[] {
  if (text === "") return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function capPatch(lines: string[]): string {
  if (lines.length <= MAX_PATCH_LINES) return lines.join("\n");
  return [...lines.slice(0, MAX_PATCH_LINES), `… (${lines.length - MAX_PATCH_LINES} more lines)`].join("\n");
}

function lcsOps(before: readonly string[], after: readonly string[]): Op[] {
  const m = before.length;
  const n = after.length;
  if (m * n > MAX_LCS_CELLS) {
    return [
      ...before.map(line => ({ kind: "-" as const, line })),
      ...after.map(line => ({ kind: "+" as const, line })),
    ];
  }
  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i * cols + j] =
        before[i] === after[j]
          ? dp[(i + 1) * cols + (j + 1)]! + 1
          : Math.max(dp[(i + 1) * cols + j]!, dp[i * cols + (j + 1)]!);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (before[i] === after[j]) {
      ops.push({ kind: "=", line: before[i]! });
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
      ops.push({ kind: "-", line: before[i]! });
      i++;
    } else {
      ops.push({ kind: "+", line: after[j]! });
      j++;
    }
  }
  while (i < m) ops.push({ kind: "-", line: before[i++]! });
  while (j < n) ops.push({ kind: "+", line: after[j++]! });
  return ops;
}

function formatModifiedPatch(beforeText: string, afterText: string): { addedLines: number; removedLines: number; patch: string } {
  const before = splitLines(beforeText);
  const after = splitLines(afterText);
  // Trim common prefix and suffix before running LCS to keep DP tiny on typical edits.
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }
  const middle = lcsOps(before.slice(prefix, before.length - suffix), after.slice(prefix, after.length - suffix));
  const ops: Op[] = [
    ...before.slice(0, prefix).map(line => ({ kind: "=" as const, line })),
    ...middle,
    ...before.slice(before.length - suffix).map(line => ({ kind: "=" as const, line })),
  ];
  let addedLines = 0;
  let removedLines = 0;
  const changedIndexes: number[] = [];
  for (let idx = 0; idx < ops.length; idx++) {
    const kind = ops[idx]!.kind;
    if (kind === "+") { addedLines++; changedIndexes.push(idx); }
    else if (kind === "-") { removedLines++; changedIndexes.push(idx); }
  }
  if (changedIndexes.length === 0) return { addedLines: 0, removedLines: 0, patch: "" };
  const ranges: [number, number][] = [];
  for (const idx of changedIndexes) {
    const start = Math.max(0, idx - CONTEXT_LINES);
    const end = Math.min(ops.length - 1, idx + CONTEXT_LINES);
    const prev = ranges[ranges.length - 1];
    if (prev !== undefined && start <= prev[1] + 1) prev[1] = Math.max(prev[1], end);
    else ranges.push([start, end]);
  }
  const out: string[] = [];
  for (const [start, end] of ranges) {
    let oldLine = 1;
    let newLine = 1;
    for (let k = 0; k < start; k++) {
      if (ops[k]!.kind !== "+") oldLine++;
      if (ops[k]!.kind !== "-") newLine++;
    }
    let oldCount = 0;
    let newCount = 0;
    const hunk: string[] = [];
    for (let k = start; k <= end; k++) {
      const op = ops[k]!;
      if (op.kind === "=") { oldCount++; newCount++; hunk.push(` ${op.line}`); }
      else if (op.kind === "-") { oldCount++; hunk.push(`-${op.line}`); }
      else { newCount++; hunk.push(`+${op.line}`); }
    }
    out.push(`@@ -${oldLine},${oldCount} +${newLine},${newCount} @@`, ...hunk);
  }
  return { addedLines, removedLines, patch: capPatch(out) };
}

/** Computes a deterministic per-file diff between two snapshots of an organisation skill. */
export function diffSkillFiles(before: SkillFiles, after: SkillFiles): SkillFilesDiff {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const added: string[] = [];
  const removed: string[] = [];
  const modified: string[] = [];
  const unchanged: string[] = [];
  const files: SkillFileDiff[] = [];

  for (const path of paths) {
    const prev = before[path];
    const next = after[path];
    if (prev === undefined && next !== undefined) {
      const lines = splitLines(next);
      added.push(path);
      files.push({ path, status: "added", addedLines: lines.length, removedLines: 0, patch: capPatch(lines.map(line => `+${line}`)) });
    } else if (prev !== undefined && next === undefined) {
      const lines = splitLines(prev);
      removed.push(path);
      files.push({ path, status: "removed", addedLines: 0, removedLines: lines.length, patch: capPatch(lines.map(line => `-${line}`)) });
    } else if (prev !== undefined && next !== undefined) {
      if (prev === next) {
        unchanged.push(path);
      } else {
        const diff = formatModifiedPatch(prev, next);
        modified.push(path);
        files.push({ path, status: "modified", ...diff });
      }
    }
  }
  return { added, removed, modified, unchanged, files };
}
