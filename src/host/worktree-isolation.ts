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
import { recordForkBaseline } from "./fork-verification.ts";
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
  /** Note about the parent's uncommitted changes carried into (or kept out of) this worktree (INV-3582). */
  projectionNotice?: string;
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
 * Whether a fork asked for an isolated worktree: explicit `isolation: "worktree"`, or `auto`
 * (the default) for anything but `explore`. `shared`, and `auto` + `explore`, never create one.
 */
export function isolationRequested(mode: ForkMode | undefined, isolation: ForkIsolation | undefined): boolean {
  const chosen = isolation ?? "auto";
  return chosen === "worktree" || (chosen === "auto" && mode !== "explore");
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
  const projection = await projectParentChanges(box, worktree, timeoutMs);
  if (projection.notice !== undefined) worktree.projectionNotice = projection.notice;
  await recordForkBaseline(box, worktree, timeoutMs);
  return {
    worktree,
    occupancy,
    occupancyNotice: formatOccupancyNotice(occupancy, worktree.path, worktree.branch),
  };
}

export const PROJECTION_FILE_LIMIT_BYTES = 16 * 1024 * 1024;
export const PROJECTION_TOTAL_LIMIT_BYTES = 64 * 1024 * 1024;

export interface ParentProjection {
  /** Whether the parent's uncommitted tracked changes were applied to the child worktree. */
  projected: boolean;
  /** Text for the child prompt and the parent's handoff, when there is something to say. */
  notice?: string;
}

const HEAD_FALLBACK = "子任务基于 HEAD，父目录的未提交改动未带入";

function mib(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/**
 * Carries the parent checkout's uncommitted tracked changes (staged and unstaged) into a freshly
 * created fork worktree, so the child does not start from a stale HEAD (INV-3582). Read-only on the
 * parent: it only runs `git diff`/`ls-files`/`status` there and never commits. Untracked files are
 * not carried. Over the size caps, when a changed path is a symlink, or when the patch does not
 * apply cleanly, the child stays at HEAD and the notice says so and why.
 */
export async function projectParentChanges(
  box: Pick<BoxClient, "exec">,
  worktree: Pick<ManagedWorktree, "path" | "repoRoot">,
  timeoutMs = WORKTREE_TIMEOUT_MS
): Promise<ParentProjection> {
  const root = quoteForShell(worktree.repoRoot);
  const child = quoteForShell(worktree.path);
  const patch = quoteForShell(`${worktree.path}.parent.patch`);
  const inspect =
    `cd ${root} || exit 3; ` +
    `git diff --binary --full-index HEAD > ${patch} || { echo "__DIFF_FAILED__"; exit 0; }; ` +
    `echo "__PATCH_BYTES__$(wc -c < ${patch})"; ` +
    `echo "__UNTRACKED__$(git ls-files --others --exclude-standard | wc -l)"; ` +
    `echo "__CHANGED__"; git diff --name-only --no-renames -z HEAD | tr '\\0' '\\n'; ` +
    `echo "__MODES__"; git diff --raw --no-renames --no-abbrev HEAD; ` +
    `echo "__SYMLINKS__"; git diff --name-only --no-renames -z HEAD | xargs -0 -r -I{} sh -c 'if [ -L "$1" ]; then printf "%s\\n" "$1"; fi' _ {}; ` +

    `echo "__SIZES__"; git diff --name-only --no-renames -z HEAD | xargs -0 -r -I{} sh -c 'if [ -f "$1" ] && [ ! -L "$1" ]; then wc -c < "$1"; fi' _ {}; ` +

    `echo "__END__"`;
  const drop = async () => { await box.exec(`rm -f ${patch}`, { timeoutMs }).catch(() => undefined); };
  const untrackedNote = (count: number) =>
    count > 0 ? `父目录有 ${count} 个未跟踪文件，未带入子 worktree。` : "";
  let out = "";
  try {
    const res = await box.exec(inspect, { timeoutMs });
    if (res.timed_out || res.exit_code !== 0) {
      await drop();
      return { projected: false, notice: `${HEAD_FALLBACK}（无法读取父目录的未提交改动）。` };
    }
    out = res.stdout;
  } catch (error) {
    await drop();
    return { projected: false, notice: `${HEAD_FALLBACK}（无法读取父目录的未提交改动：${error instanceof Error ? error.message : String(error)}）。` };
  }
  const section = (from: string, to: string) => {
    const a = out.indexOf(from);
    const b = out.indexOf(to);
    return a < 0 || b < 0 ? [] : out.slice(a + from.length, b).split("\n").map(line => line.trim()).filter(Boolean);
  };
  const fallback = async (reason: string, untracked: number): Promise<ParentProjection> => {
    await drop();
    return { projected: false, notice: [`${HEAD_FALLBACK}（${reason}）。`, untrackedNote(untracked)].filter(Boolean).join(" ") };
  };
  if (out.includes("__DIFF_FAILED__") || !out.includes("__END__")) return fallback("无法读取父目录的未提交改动", 0);
  const patchBytes = Number(/__PATCH_BYTES__[ \t]*(\d+)/.exec(out)?.[1] ?? "0");
  const untracked = Number(/__UNTRACKED__[ \t]*(\d+)/.exec(out)?.[1] ?? "0");
  const changed = section("__CHANGED__", "__MODES__");
  if (changed.length === 0 || patchBytes === 0) {
    await drop();
    const note = untrackedNote(untracked);
    return { projected: false, ...(note !== "" ? { notice: note } : {}) };
  }
  const modes = section("__MODES__", "__SYMLINKS__");
  const symlinks = section("__SYMLINKS__", "__SIZES__");
  const symlinkMode = modes.some(line => /^:\d{6} \d{6} /.test(line) && (line.startsWith(":120000") || /^:\d{6} 120000 /.test(line)));
  if (symlinks.length > 0 || symlinkMode) {
    return fallback(`涉及符号链接${symlinks.length > 0 ? `：${symlinks.slice(0, 3).join("、")}` : ""}`, untracked);
  }
  const sizes = section("__SIZES__", "__END__").map(Number).filter(n => Number.isFinite(n));
  const largest = Math.max(0, ...sizes);
  const total = sizes.reduce((sum, n) => sum + n, 0);
  if (largest > PROJECTION_FILE_LIMIT_BYTES) {
    return fallback(`单个改动文件 ${mib(largest)} 超过单文件上限 ${mib(PROJECTION_FILE_LIMIT_BYTES)}`, untracked);
  }
  if (total > PROJECTION_TOTAL_LIMIT_BYTES || patchBytes > PROJECTION_TOTAL_LIMIT_BYTES) {
    return fallback(`改动文件共 ${mib(Math.max(total, patchBytes))} 超过总量上限 ${mib(PROJECTION_TOTAL_LIMIT_BYTES)}`, untracked);
  }
  try {
    const applied = await box.exec(`git -C ${child} apply --binary --whitespace=nowarn ${patch}`, { timeoutMs });
    if (applied.timed_out || applied.exit_code !== 0) {
      const detail = applied.timed_out ? "timed out" : (applied.stderr || applied.stdout).trim().slice(0, 200);
      // `git apply` is atomic on failure, but reset the fresh child to HEAD anyway so nothing partial remains.
      await box.exec(`git -C ${child} reset -q --hard HEAD && git -C ${child} clean -q -fd`, { timeoutMs }).catch(() => undefined);
      return fallback(`补丁未能干净应用：${detail}`, untracked);
    }
  } catch (error) {
    return fallback(`补丁未能应用：${error instanceof Error ? error.message : String(error)}`, untracked);
  }
  await drop();
  const note = [
    `已带入父目录 ${changed.length} 个已跟踪文件的未提交改动（含已暂存改动）。`,
    untrackedNote(untracked),
  ].filter(Boolean).join(" ");
  return { projected: true, notice: note };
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

const ISOLATION_REFUSED_ADVICE =
  "Fix the worktree problem and fork again, do the work in this conversation, or fork with isolation: \"shared\" " +
  "if sharing the parent's directory is acceptable.";

/** Parent-facing text for one fork that was not started because its requested worktree failed (INV-3581). */
export function isolationRefusedText(index: number, reason: string): string {
  return (
    `--- fork ${index + 1} NOT STARTED ---\n` +
    `Worktree isolation was requested for this fork, but its isolated git worktree could not be created: ${reason}. ` +
    "The fork was not started, so it did not run in the parent's directory. " +
    ISOLATION_REFUSED_ADVICE
  );
}

/** Parent-facing text when every fork in a call was refused for a failed worktree (INV-3581). */
export function isolationRefusedAllText(indices: readonly number[], reasons: readonly (string | undefined)[]): string {
  const each = indices.map(
    index => `fork ${index + 1} requested worktree isolation, but its isolated git worktree could not be created (${reasons[index]})`
  );
  return `No fork was started: ${each.join("; ")}. Nothing ran in the parent's directory. ${ISOLATION_REFUSED_ADVICE}`;
}

export interface ProvisionedFork {
  mode?: ForkMode;
  cwd?: string;
  worktree?: ManagedWorktree;
  occupancyNotice?: string;
  /** Set when worktree isolation was requested but could not be provisioned: this fork is not started (INV-3581). */
  isolationFailure?: string;
}

/**
 * Provisions isolated git worktrees for one Fork call, sequentially to avoid `.git/worktrees`
 * lockfile races and so each sibling's occupancy notice sees all previously provisioned sibling
 * branches. Fail closed (INV-3581): when isolation was requested (explicit `worktree`, or `auto`
 * outside explore) and provisioning failed, `isolationFailure` carries the reason and the caller
 * must not start that fork in the parent's directory.
 */
export async function provisionForkBatch(
  context: {
    agent: { id: string };
    box?: Pick<BoxClient, "exec">;
    boxWorkDir?: string;
    pendingWork?: { forks?: { children(agentId: string): readonly {
      id: string; title?: string; brief: string; status: string;
      worktreeBranch?: string; worktreePath?: string; cwd?: string;
    }[] } };
  },
  specs: readonly { title?: string; brief: string; mode?: ForkMode; cwd?: string; isolation?: ForkIsolation }[],
  ids: readonly (string | undefined)[],
  defaults: { defaultMode?: ForkMode; defaultCwd?: string; defaultIsolation?: ForkIsolation; stamp: string },
  remember: (id: string, worktree: ManagedWorktree) => void
): Promise<ProvisionedFork[]> {
  const existingSiblings: SiblingForkSummary[] = (context.pendingWork?.forks?.children(context.agent.id) ?? [])
    .filter(item => item.status === "running" || item.status === "waiting" || item.status === "stuck")
    .map(item => ({
      id: item.id,
      title: item.title ?? item.brief,
      ...(item.worktreeBranch !== undefined ? { branch: item.worktreeBranch } : {}),
      ...(item.worktreePath !== undefined ? { cwd: item.worktreePath } : item.cwd !== undefined ? { cwd: item.cwd } : {}),
    }));
  const batchSiblings: SiblingForkSummary[] = [];
  const provisioned: ProvisionedFork[] = [];
  for (const [index, spec] of specs.entries()) {
    const mode = spec.mode ?? defaults.defaultMode;
    const cwd = spec.cwd ?? defaults.defaultCwd;
    const isolation = spec.isolation ?? defaults.defaultIsolation;
    const forkId = ids[index] ?? `${defaults.stamp}-${index + 1}`;
    let worktree: ManagedWorktree | undefined;
    let occupancyNotice: string | undefined;
    let isolationFailure: string | undefined;
    if (cwd !== undefined && context.box !== undefined) {
      const outcome = await provisionForkWorktree(context.box, {
        cwd,
        forkId,
        ...(context.boxWorkDir !== undefined ? { boxWorkDir: context.boxWorkDir } : {}),
        ...(mode !== undefined ? { mode } : {}),
        ...(isolation !== undefined ? { isolation } : {}),
        siblingForks: [...existingSiblings, ...batchSiblings],
      });
      worktree = outcome.worktree;
      occupancyNotice = outcome.occupancyNotice;
      if (outcome.error !== undefined && worktree === undefined && isolationRequested(mode, isolation)) {
        isolationFailure = outcome.error;
      }
      if (worktree !== undefined && ids[index] !== undefined) remember(ids[index]!, worktree);
    }
    batchSiblings.push({
      id: forkId,
      title: spec.title ?? spec.brief,
      ...(worktree !== undefined ? { branch: worktree.branch, cwd: worktree.path } : cwd !== undefined ? { cwd } : {}),
    });
    provisioned.push({
      ...(mode !== undefined ? { mode } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
      ...(worktree !== undefined ? { worktree } : {}),
      ...(occupancyNotice !== undefined ? { occupancyNotice } : {}),
      ...(isolationFailure !== undefined ? { isolationFailure } : {}),
    });
  }
  return provisioned;
}

/** Background Fork receipt opening; counts only the forks that were actually started (INV-3581). */
export function backgroundForkStartText(total: number, refusedCount: number): string {
  const started = total - refusedCount;
  return `Started ${started} fork${started === 1 ? "" : "s"} in the background.`;
}

/** Background Fork receipt note naming siblings that were refused because their worktree failed (INV-3581). */
export function isolationRefusedNote(indices: readonly number[], reasons: readonly (string | undefined)[]): string {
  if (indices.length === 0) return "";
  const each = indices.map(
    index => `fork ${index + 1} requested worktree isolation, but its isolated git worktree could not be created (${reasons[index]})`
  );
  return ` Not started: ${each.join("; ")}. Nothing ran in the parent's directory for ${indices.length === 1 ? "it" : "them"}.`;
}
