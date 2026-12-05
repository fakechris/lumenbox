/**
 * Automatic Git worktree isolation, in-flight branch occupancy notice, explore/execute model & tool
 * routing, and per-fork usage attribution for implicit worker sessions (INV-2605, docs/116 §4).
 *
 * Safety invariant: a managed worktree with uncommitted tracked edits, untracked files, unmerged
 * unique commits, or an unfinished (`blocked`/`partial`) handoff is NEVER auto-deleted unless the
 * caller explicitly requests `forceDiscard`.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { dirname, posix } from "node:path";
import type { BoxClient } from "../box/client.ts";
import { quoteForShell } from "./presets.ts";
import { type ProviderProfile, summaryRuntimeFor } from "./provider.ts";
import type { UsageRecord } from "./usage.ts";
import { describeWorktree, WORKTREE_TIMEOUT_MS, type WorktreeState, worktreeState } from "./worktree-state.ts";

export type ForkMode = "explore" | "execute";
export type ForkIsolation = "auto" | "worktree" | "shared";

export interface ManagedWorktree {
  path: string;
  branch: string;
  repoRoot: string;
  baseRef: string;
  worktreeDir: string;
}

export interface SiblingForkSummary {
  id: string;
  title: string;
  branch?: string;
  cwd?: string;
}

export interface BranchOccupancy {
  repoRoot: string;
  baseRef: string;
  activeWorktrees: { path: string; branch?: string }[];
  unmergedBranches: string[];
  siblingForks: SiblingForkSummary[];
}

export interface WorktreeLanding {
  state: WorktreeState;
  summary: string;
  cleaned: boolean;
  keptReason?: string;
  cleanupWarning?: string;
  uniqueCommits?: number;
}

/** Capabilities unavailable to `mode: "explore"` read-only forks (both offer and dispatch fence). */
export const EXPLORE_WITHHELD_TOOLS: ReadonlySet<string> = new Set([
  "bash",
  "write_file",
  "edit_file",
  "FeishuWrite",
  "DingTalkWrite",
  "computer",
  "browser_act",
  "browser_upload",
  "browser_fill_secret",
  "PackTemplate",
  "Delegate",
  "Jobs",
  "Outbox",
  "OrgCorrection",
  "Operation",
]);

/** Returns a refusal message when an `explore` fork attempts a mutating tool or non-GET connector call. */
export function isExploreMutatingCall(name: string, input: Record<string, unknown>): string | undefined {
  if (EXPLORE_WITHHELD_TOOLS.has(name)) {
    return `${name} is not available in explore mode (read-only). Report findings back to the parent turn so an execute fork can make changes.`;
  }
  if (name === "connector_request") {
    const method = String(input.method ?? "GET").trim().toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return `connector_request ${method} is not available in explore mode (read-only). Only GET/HEAD calls are permitted.`;
    }
  }
  return undefined;
}

/**
 * Resolves the model client and profile for a fork child:
 * - `mode: "explore"` routes through the installation's lightweight/summary runtime when configured
 *   (`summaryRuntimeFor`), smoothly falling back to the parent's model when unset.
 * - `mode: "execute"` (or omitted) inherits the parent's primary model and client unchanged.
 */
export function resolveForkRuntime(
  mode: ForkMode | undefined,
  primary: ProviderProfile | undefined,
  primaryClient: Anthropic
): { client: Anthropic; provider: ProviderProfile | undefined; routed: boolean } {
  if (mode !== "explore" || primary === undefined) {
    return { client: primaryClient, provider: primary, routed: false };
  }
  const light = summaryRuntimeFor(primary, primaryClient);
  const routed = light.profile.model !== primary.model || light.profile.label !== primary.label;
  return { client: light.client, provider: light.profile, routed };
}

/** Resolves a relative tool path against a fork's bound working directory (`worktreePath` or `cwd`). */
export function resolveChildToolPath(rawPath: string, defaultCwd?: string): string {
  const trimmed = rawPath.trim();
  if (defaultCwd === undefined || defaultCwd.trim() === "" || trimmed === "") return rawPath;
  if (trimmed.startsWith("/") || trimmed.startsWith("~") || /^[A-Za-z]:[\\/]/.test(trimmed)) return rawPath;
  return posix.join(defaultCwd, trimmed);
}

/** Sanitizes a fork id into a safe directory & git branch slug. */
export function sanitizeForkSlug(forkId: string): string {
  const cleaned = forkId.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned !== "" ? cleaned.slice(0, 64) : `fork-${Date.now().toString(36)}`;
}

/** Computes the managed worktree directory and branch name inside the sandbox. */
export function resolveWorktreeTarget(
  repoRoot: string,
  forkId: string,
  boxWorkDir?: string
): { worktreeDir: string; worktreePath: string; branch: string } {
  const slug = sanitizeForkSlug(forkId);
  const baseRoot =
    boxWorkDir !== undefined && boxWorkDir.trim() !== ""
      ? boxWorkDir.replace(/\/+$/, "")
      : dirname(repoRoot.replace(/\/+$/, ""));
  const worktreeDir = posix.join(baseRoot, ".worktrees");
  const worktreePath = posix.join(worktreeDir, slug);
  const branch = `worker/${slug}`;
  return { worktreeDir, worktreePath, branch };
}

function parsePorcelainWorktrees(block: string): { path: string; branch?: string }[] {
  const out: { path: string; branch?: string }[] = [];
  let current: { path: string; branch?: string } | undefined;
  for (const raw of block.split("\n")) {
    const line = raw.trim();
    if (line === "") {
      if (current !== undefined) { out.push(current); current = undefined; }
      continue;
    }
    if (line.startsWith("worktree ")) {
      if (current !== undefined) out.push(current);
      current = { path: line.slice("worktree ".length).trim() };
    } else if (line.startsWith("branch ") && current !== undefined) {
      current.branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
    }
  }
  if (current !== undefined) out.push(current);
  return out;
}

/** Formats a concise, bounded avoidance block from scanned repository occupancy and sibling forks. */
export function formatOccupancyNotice(
  occupancy: BranchOccupancy,
  ownPath?: string,
  ownBranch?: string
): string | undefined {
  const lines: string[] = [];
  const otherWorktrees = occupancy.activeWorktrees.filter(
    wt => wt.path !== ownPath && wt.path !== occupancy.repoRoot && (ownBranch === undefined || wt.branch !== ownBranch)
  );
  for (const wt of otherWorktrees.slice(0, 8)) {
    lines.push(`- Active worktree: ${wt.branch ? `branch \`${wt.branch}\` at ` : ""}${wt.path}`);
  }
  const wtBranches = new Set(otherWorktrees.map(wt => wt.branch).filter(Boolean));
  const otherBranches = occupancy.unmergedBranches.filter(
    br => br !== occupancy.baseRef && br !== ownBranch && !wtBranches.has(br)
  );
  for (const br of otherBranches.slice(0, 8)) {
    lines.push(`- Unmerged branch: \`${br}\``);
  }
  for (const sib of occupancy.siblingForks.slice(0, 8)) {
    const loc = sib.branch ? ` (branch \`${sib.branch}\`)` : sib.cwd ? ` (${sib.cwd})` : "";
    lines.push(`- In-flight sibling run ${sib.id}: ${sib.title}${loc}`);
  }
  if (lines.length === 0) return undefined;
  return (
    "## In-Flight Repository Work (Do Not Touch)\n" +
    "Other active worktrees, unmerged branches, or sibling runs exist in this repository. " +
    "Do not switch to, reset, delete, or overwrite their branches or files:\n" +
    lines.join("\n")
  );
}

/**
 * Probes `cwd` in the sandbox for a Git repository, builds an in-flight branch/worktree occupancy
 * notice, and — when isolation applies (`isolation !== "shared"` and `mode !== "explore"`, or
 * explicit `isolation === "worktree"`) — provisions an isolated managed `git worktree` and branch.
 */
export async function provisionForkWorktree(
  box: Pick<BoxClient, "exec">,
  opts: {
    cwd: string;
    forkId: string;
    boxWorkDir?: string;
    mode?: ForkMode;
    isolation?: ForkIsolation;
    siblingForks?: readonly SiblingForkSummary[];
    timeoutMs?: number;
  }
): Promise<{
  worktree?: ManagedWorktree;
  occupancy?: BranchOccupancy;
  occupancyNotice?: string;
  error?: string;
}> {
  const timeoutMs = opts.timeoutMs ?? WORKTREE_TIMEOUT_MS;
  const probeCmd =
    `cd ${quoteForShell(opts.cwd)} 2>/dev/null || { echo "__NOT_A_DIR__"; exit 0; }; ` +
    `ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "__NOT_A_REPO__"; exit 0; }; ` +
    `echo "__ROOT__$ROOT"; ` +
    `BASE=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "HEAD"); ` +
    `echo "__BASE__$BASE"; ` +
    `echo "__WORKTREES__"; git worktree list --porcelain 2>/dev/null; ` +
    `echo "__UNMERGED__"; git branch --no-merged HEAD --format='%(refname:short)' 2>/dev/null; ` +
    `echo "__END__"`;

  let stdout = "";
  try {
    const res = await box.exec(probeCmd, { timeoutMs });
    if (res.timed_out) return { error: "git repository probe timed out" };
    stdout = res.stdout;
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  if (stdout.includes("__NOT_A_DIR__") || stdout.includes("__NOT_A_REPO__")) {
    return {};
  }
  const rootMatch = /__ROOT__(.+)/.exec(stdout);
  const baseMatch = /__BASE__(.+)/.exec(stdout);
  const wtAt = stdout.indexOf("__WORKTREES__");
  const unmergedAt = stdout.indexOf("__UNMERGED__");
  const endAt = stdout.indexOf("__END__");
  if (!rootMatch || wtAt < 0 || unmergedAt < 0 || endAt < 0) {
    return { error: "unexpected git probe output" };
  }
  const repoRoot = rootMatch[1]!.trim();
  const baseRef = baseMatch?.[1]?.trim() || "HEAD";
  const activeWorktrees = parsePorcelainWorktrees(stdout.slice(wtAt + "__WORKTREES__".length, unmergedAt));
  const unmergedBranches = stdout
    .slice(unmergedAt + "__UNMERGED__".length, endAt)
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean);

  const occupancy: BranchOccupancy = {
    repoRoot,
    baseRef,
    activeWorktrees,
    unmergedBranches,
    siblingForks: [...(opts.siblingForks ?? [])],
  };

  const isolation = opts.isolation ?? "auto";
  const shouldCreate =
    isolation === "worktree" || (isolation === "auto" && opts.mode !== "explore");

  if (!shouldCreate) {
    return { occupancy, occupancyNotice: formatOccupancyNotice(occupancy) };
  }

  const target = resolveWorktreeTarget(repoRoot, opts.forkId, opts.boxWorkDir);
  const addCmd =
    `mkdir -p ${quoteForShell(target.worktreeDir)} && ` +
    `git -C ${quoteForShell(repoRoot)} worktree add -b ${quoteForShell(target.branch)} ` +
    `${quoteForShell(target.worktreePath)} HEAD`;
  try {
    const created = await box.exec(addCmd, { timeoutMs });
    if (created.timed_out || created.exit_code !== 0) {
      const detail = created.timed_out ? "timed out" : (created.stderr || created.stdout || `exit ${created.exit_code}`).trim();
      return {
        occupancy,
        occupancyNotice: formatOccupancyNotice(occupancy),
        error: `git worktree add failed: ${detail.slice(0, 240)}`,
      };
    }
  } catch (error) {
    return {
      occupancy,
      occupancyNotice: formatOccupancyNotice(occupancy),
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const worktree: ManagedWorktree = {
    path: target.worktreePath,
    branch: target.branch,
    repoRoot,
    baseRef,
    worktreeDir: target.worktreeDir,
  };
  return {
    worktree,
    occupancy,
    occupancyNotice: formatOccupancyNotice(occupancy, worktree.path, worktree.branch),
  };
}

/**
 * Inspects a managed fork worktree on completion using `worktreeState` + unmerged commit count,
 * and safely removes it ONLY when completely clean with zero unmerged unique commits (or when
 * `forceDiscard` is explicitly requested). Dirty, unmerged, or resumable worktrees are always kept.
 */
export async function settleForkWorktree(
  box: Pick<BoxClient, "exec">,
  worktree: ManagedWorktree,
  opts?: { keepOnUnfinished?: boolean; forceDiscard?: boolean; timeoutMs?: number }
): Promise<WorktreeLanding> {
  const timeoutMs = opts?.timeoutMs ?? WORKTREE_TIMEOUT_MS;
  const state = await worktreeState(box, worktree.path, timeoutMs);

  let uniqueCommits: number | undefined;
  try {
    const revCmd =
      `git -C ${quoteForShell(worktree.repoRoot)} rev-list --count ` +
      `${quoteForShell(`${worktree.baseRef}..${worktree.branch}`)} 2>/dev/null || echo "unknown"`;
    const rev = await box.exec(revCmd, { timeoutMs });
    const countText = rev.stdout.trim();
    if (!rev.timed_out && /^\d+$/.test(countText)) {
      uniqueCommits = Number(countText);
    }
  } catch {
    uniqueCommits = undefined;
  }

  const parts = [describeWorktree(state)];
  if (uniqueCommits !== undefined && uniqueCommits > 0) {
    parts.push(`${uniqueCommits} unique commit${uniqueCommits === 1 ? "" : "s"} on ${worktree.branch}`);
  }
  const summary = parts.join("; ");

  const force = opts?.forceDiscard === true;
  if (!force) {
    if (opts?.keepOnUnfinished === true) {
      return { state, summary, cleaned: false, keptReason: "retained for resume", ...(uniqueCommits !== undefined ? { uniqueCommits } : {}) };
    }
    if (state.kind !== "repo") {
      return { state, summary, cleaned: false, keptReason: `worktree state ${state.kind}`, ...(uniqueCommits !== undefined ? { uniqueCommits } : {}) };
    }
    if (state.modified > 0 || state.untracked > 0) {
      return {
        state,
        summary,
        cleaned: false,
        keptReason: `dirty working tree (${describeWorktree(state)})`,
        ...(uniqueCommits !== undefined ? { uniqueCommits } : {}),
      };
    }
    if (uniqueCommits === undefined || uniqueCommits > 0) {
      return {
        state,
        summary,
        cleaned: false,
        keptReason:
          uniqueCommits === undefined
            ? "could not verify unmerged commits"
            : `${uniqueCommits} unmerged commit${uniqueCommits === 1 ? "" : "s"} on ${worktree.branch}`,
        ...(uniqueCommits !== undefined ? { uniqueCommits } : {}),
      };
    }
  }

  const branchFlag = force ? "-D" : "-d";
  const removeCmd =
    `git -C ${quoteForShell(worktree.repoRoot)} worktree remove ${force ? "--force " : ""}` +
    quoteForShell(worktree.path);
  let removed: Awaited<ReturnType<BoxClient["exec"]>>;
  try {
    removed = await box.exec(removeCmd, { timeoutMs });
  } catch (error) {
    return {
      state,
      summary,
      cleaned: false,
      keptReason: error instanceof Error ? error.message : String(error),
      ...(uniqueCommits !== undefined ? { uniqueCommits } : {}),
    };
  }
  if (removed.timed_out || removed.exit_code !== 0) {
    const reason = removed.timed_out
      ? "worktree removal timed out; state could not be confirmed"
      : (removed.stderr || removed.stdout || "worktree removal failed").trim().slice(0, 160);
    return { state, summary, cleaned: false, keptReason: reason, ...(uniqueCommits !== undefined ? { uniqueCommits } : {}) };
  }

  const branchCmd = `git -C ${quoteForShell(worktree.repoRoot)} branch ${branchFlag} ${quoteForShell(worktree.branch)}`;
  try {
    const branchRemoval = await box.exec(branchCmd, { timeoutMs });
    if (branchRemoval.timed_out || branchRemoval.exit_code !== 0) {
      const detail = branchRemoval.timed_out
        ? "branch cleanup timed out"
        : (branchRemoval.stderr || branchRemoval.stdout || "branch cleanup failed").trim().slice(0, 160);
      const branchState = branchRemoval.timed_out
        ? `${worktree.branch} state is unknown`
        : `${worktree.branch} was not removed`;
      return {
        state,
        summary,
        cleaned: true,
        cleanupWarning: `worktree removed; ${branchState}: ${detail}`,
        ...(uniqueCommits !== undefined ? { uniqueCommits } : {}),
      };
    }
    return { state, summary, cleaned: true, ...(uniqueCommits !== undefined ? { uniqueCommits } : {}) };
  } catch (error) {
    return {
      state,
      summary,
      cleaned: true,
      cleanupWarning: `worktree removed; ${worktree.branch} state is unknown after branch cleanup error: ${error instanceof Error ? error.message : String(error)}`,
      ...(uniqueCommits !== undefined ? { uniqueCommits } : {}),
    };
  }
}

export interface ForkUsageBreakdown {
  forkId: string;
  forkMode?: ForkMode;
  model: string;
  provider: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
}

/** Aggregates usage records by `forkId` for task cost routes and the fork inspector header. */
export function summariseForkUsage(records: readonly UsageRecord[]): ForkUsageBreakdown[] {
  const byFork = new Map<string, ForkUsageBreakdown>();
  for (const row of records) {
    if (row.forkId === undefined || row.forkId === "") continue;
    const existing = byFork.get(row.forkId);
    const total = row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
    if (existing === undefined) {
      byFork.set(row.forkId, {
        forkId: row.forkId,
        ...(row.forkMode !== undefined ? { forkMode: row.forkMode } : {}),
        model: row.model,
        provider: row.provider,
        calls: 1,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        cacheReadTokens: row.cacheReadTokens,
        cacheWriteTokens: row.cacheWriteTokens,
        totalTokens: total,
      });
    } else {
      existing.calls += 1;
      existing.inputTokens += row.inputTokens;
      existing.outputTokens += row.outputTokens;
      existing.cacheReadTokens += row.cacheReadTokens;
      existing.cacheWriteTokens += row.cacheWriteTokens;
      existing.totalTokens += total;
      if (existing.forkMode === undefined && row.forkMode !== undefined) existing.forkMode = row.forkMode;
      existing.model = row.model;
      existing.provider = row.provider;
    }
  }
  return [...byFork.values()];
}
