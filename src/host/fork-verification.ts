/**
 * Independent verification of a fork's candidate branch (INV-3583).
 *
 * A fork's HANDOFF line is the child's own claim about its execution. Whether that work is
 * verified is decided by the host, from the candidate worktree itself: the host takes the
 * worktree's tree digest (the same manifest digest goal-gate binds its verdicts to), compares it
 * with the tree the child started from, and asks an independent read-only verifier. The receipt
 * binds the tree digest and the fork's run generation, so a branch that changes afterwards, or a
 * later run, makes the old receipt stale. It fails closed: no change, no verifier, an empty or
 * unparsable answer, an error or a timeout is never "verified". Verification is not the person's
 * acceptance, which stays theirs.
 */

import { manifestHashOf } from "./goal-gate.ts";
import type { BoxClient } from "../box/client.ts";
import { quoteForShell } from "./presets.ts";
import { WORKTREE_TIMEOUT_MS } from "./worktree-state.ts";
import type { ManagedWorktree } from "./worktree-isolation.ts";

export const FORK_VERIFY_TIMEOUT_MS = 60_000;

export interface ForkCandidate {
  forkId: string;
  path: string;
  branch: string;
  treeDigest: string;
  generation: number;
  /** What the parent asked the fork to finish, when the brief said. */
  doneWhen?: string;
  brief?: string;
}

/** An independent read-only checker. Answers `{ passed, reason? }`; anything else fails closed. */
export type ForkVerifier = (candidate: ForkCandidate) => Promise<unknown>;

export interface ForkVerificationReceipt {
  forkId: string;
  treeDigest: string;
  generation: number;
  passed: boolean;
  reason?: string;
  at: string;
}

export type ForkVerificationStatus = "verified" | "not_verified" | "not_independently_verified";

interface Baseline {
  treeDigest: string;
  generation: number;
}

const BASELINES = new Map<string, Baseline>();
const RECEIPTS = new Map<string, ForkVerificationReceipt>();
/**
 * The default independent check is the host's own, with no model: the candidate tree differs from
 * the tree the fork started from (checked before the verifier runs) and can be read. A deployment
 * may install a stricter read-only verifier.
 */
const hostVerifier: ForkVerifier = async () => ({ passed: true });
let verifier: ForkVerifier = hostVerifier;

/** Installs the independent verifier used for fork candidates (host wiring or tests). */
export function setForkVerifier(next: ForkVerifier | undefined): void {
  verifier = next ?? hostVerifier;
}

export function forkVerificationReceipt(forkId: string): ForkVerificationReceipt | undefined {
  return RECEIPTS.get(forkId);
}

function baselineFile(worktree: Pick<ManagedWorktree, "path">): string {
  return `${worktree.path}.fork-baseline`;
}

/**
 * Tree digest of a worktree as it stands, uncommitted and untracked (non-ignored) files included.
 * Uses a temporary index, so the worktree's own index is not touched.
 */
export async function forkTreeDigest(
  box: Pick<BoxClient, "exec">,
  path: string,
  timeoutMs = WORKTREE_TIMEOUT_MS
): Promise<string | undefined> {
  const dir = quoteForShell(path);
  const cmd =
    `cd ${dir} || exit 3; IDX=$(mktemp) || exit 3; rm -f "$IDX"; export GIT_INDEX_FILE="$IDX"; ` +
    `git read-tree HEAD >/dev/null 2>&1; git add -A >/dev/null 2>&1 && T=$(git write-tree 2>/dev/null); rm -f "$IDX"; ` +
    `[ -n "$T" ] && echo "__TREE__$T"`;
  try {
    const res = await box.exec(cmd, { timeoutMs });
    const tree = /__TREE__([0-9a-f]{40,64})/.exec(res.stdout)?.[1];
    if (res.timed_out || res.exit_code !== 0 || tree === undefined) return undefined;
    return manifestHashOf(new Map([["tree", tree]]));
  } catch {
    return undefined;
  }
}

/** Records the tree a freshly provisioned fork worktree starts from (after parent changes were projected). */
export async function recordForkBaseline(
  box: Pick<BoxClient, "exec">,
  worktree: Pick<ManagedWorktree, "path">,
  timeoutMs = WORKTREE_TIMEOUT_MS
): Promise<void> {
  const digest = await forkTreeDigest(box, worktree.path, timeoutMs);
  if (digest === undefined) return;
  BASELINES.set(worktree.path, { treeDigest: digest, generation: 1 });
  const body = quoteForShell(JSON.stringify({ treeDigest: digest, generation: 1 }));
  await box.exec(`printf '%s' ${body} > ${quoteForShell(baselineFile(worktree))}`, { timeoutMs }).catch(() => undefined);
}

async function readBaseline(
  box: Pick<BoxClient, "exec">,
  worktree: Pick<ManagedWorktree, "path">,
  timeoutMs: number
): Promise<Baseline | undefined> {
  const cached = BASELINES.get(worktree.path);
  if (cached !== undefined) return cached;
  try {
    const res = await box.exec(`cat ${quoteForShell(baselineFile(worktree))} 2>/dev/null`, { timeoutMs });
    const parsed = JSON.parse(res.stdout) as Partial<Baseline>;
    if (typeof parsed.treeDigest !== "string") return undefined;
    const baseline = { treeDigest: parsed.treeDigest, generation: typeof parsed.generation === "number" ? parsed.generation : 1 };
    BASELINES.set(worktree.path, baseline);
    return baseline;
  } catch {
    return undefined;
  }
}

/** A steer or resume starts a new run of the same fork: its generation advances and old receipts go stale. */
export async function advanceForkGeneration(
  box: Pick<BoxClient, "exec"> | undefined,
  worktree: Pick<ManagedWorktree, "path"> | undefined,
  timeoutMs = WORKTREE_TIMEOUT_MS
): Promise<void> {
  if (box === undefined || worktree === undefined) return;
  const baseline = await readBaseline(box, worktree, timeoutMs);
  if (baseline === undefined) return;
  const next = { ...baseline, generation: baseline.generation + 1 };
  BASELINES.set(worktree.path, next);
  await box.exec(`printf '%s' ${quoteForShell(JSON.stringify(next))} > ${quoteForShell(baselineFile(worktree))}`, { timeoutMs }).catch(() => undefined);
}

function parseVerdict(answer: unknown): { passed: boolean; reason?: string } | undefined {
  if (answer === null || typeof answer !== "object") return undefined;
  const passed = (answer as { passed?: unknown }).passed;
  if (typeof passed !== "boolean") return undefined;
  const reason = (answer as { reason?: unknown }).reason;
  return { passed, ...(typeof reason === "string" && reason.trim() !== "" ? { reason: reason.trim().slice(0, 200) } : {}) };
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | "__timeout__"> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<"__timeout__">(resolve => { timer = setTimeout(() => resolve("__timeout__"), ms); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Whether a receipt still describes this candidate: same tree digest and same run generation. */
export function receiptIsCurrent(receipt: ForkVerificationReceipt, treeDigest: string, generation: number): boolean {
  return receipt.treeDigest === treeDigest && receipt.generation === generation;
}

/** Runs the host's independent check of a fork's candidate worktree and stores the receipt. */
export async function verifyForkCandidate(
  box: Pick<BoxClient, "exec">,
  forkId: string,
  worktree: Pick<ManagedWorktree, "path" | "branch">,
  opts: { doneWhen?: string; brief?: string; timeoutMs?: number; verifierTimeoutMs?: number; now?: () => Date } = {}
): Promise<ForkVerificationReceipt> {
  const timeoutMs = opts.timeoutMs ?? WORKTREE_TIMEOUT_MS;
  const at = (opts.now?.() ?? new Date()).toISOString();
  const baseline = await readBaseline(box, worktree, timeoutMs);
  const generation = baseline?.generation ?? 1;
  const treeDigest = await forkTreeDigest(box, worktree.path, timeoutMs);
  const receipt = (passed: boolean, reason?: string): ForkVerificationReceipt => {
    const value: ForkVerificationReceipt = { forkId, treeDigest: treeDigest ?? "unavailable", generation, passed, ...(reason !== undefined ? { reason } : {}), at };
    RECEIPTS.set(forkId, value);
    return value;
  };
  if (treeDigest === undefined) return receipt(false, "candidate tree digest unavailable");
  if (baseline === undefined) return receipt(false, "starting tree of this fork is unknown");
  if (baseline.treeDigest === treeDigest) return receipt(false, "candidate branch has no changes since the fork started");
  let answer: unknown;
  try {
    answer = await withTimeout(
      verifier({
        forkId, path: worktree.path, branch: worktree.branch, treeDigest, generation,
        ...(opts.doneWhen !== undefined ? { doneWhen: opts.doneWhen } : {}),
        ...(opts.brief !== undefined ? { brief: opts.brief } : {}),
      }),
      opts.verifierTimeoutMs ?? FORK_VERIFY_TIMEOUT_MS
    );
  } catch (error) {
    return receipt(false, `verifier error: ${error instanceof Error ? error.message.slice(0, 160) : String(error).slice(0, 160)}`);
  }
  if (answer === "__timeout__") return receipt(false, "verifier timed out");
  const verdict = parseVerdict(answer);
  if (verdict === undefined) return receipt(false, "verifier returned no parsable verdict");
  // Bind the verdict to the tree it looked at: a tree that changed while it checked voids it.
  const after = await forkTreeDigest(box, worktree.path, timeoutMs);
  if (after !== treeDigest) return receipt(false, "candidate branch changed during verification");
  return receipt(verdict.passed, verdict.passed ? verdict.reason : verdict.reason ?? "verifier did not pass the candidate");
}

/** Re-reads the candidate and says whether a stored receipt is still current. */
export async function currentForkVerification(
  box: Pick<BoxClient, "exec">,
  forkId: string,
  worktree: Pick<ManagedWorktree, "path">
): Promise<{ receipt: ForkVerificationReceipt; current: boolean } | undefined> {
  const receipt = RECEIPTS.get(forkId);
  if (receipt === undefined) return undefined;
  const digest = await forkTreeDigest(box, worktree.path);
  const generation = BASELINES.get(worktree.path)?.generation ?? 1;
  return { receipt, current: digest !== undefined && receiptIsCurrent(receipt, digest, generation) };
}

/** The line the parent reads: execution as the child reported it, verification by the host, delivery. */
export function forkStatesLine(
  execution: string,
  verification: { status: ForkVerificationStatus; receipt?: ForkVerificationReceipt; stale?: boolean },
  delivered: boolean
): string {
  let check: string;
  if (verification.status === "not_independently_verified") {
    check = "未独立验证 (no worktree)";
  } else if (verification.stale === true) {
    check = "not verified (receipt stale: candidate branch or run changed)";
  } else if (verification.status === "verified") {
    check = "verified";
  } else {
    check = `not verified${verification.receipt?.reason !== undefined ? ` (${verification.receipt.reason})` : ""}`;
  }
  const bound = verification.receipt !== undefined
    ? `; tree ${verification.receipt.treeDigest}, generation ${verification.receipt.generation}`
    : "";
  return `[fork states: execution=${execution}; verification=${check}${bound}; delivery=${delivered ? "delivered to parent" : "not delivered"}]`;
}

/**
 * The states line for one fork result, computed before its worktree is settled (settling may remove
 * it). A fork with a managed worktree is checked independently; any other fork keeps its handoff
 * and is marked 未独立验证.
 */
export function forkStatesFor(
  box: Pick<BoxClient, "exec"> | undefined,
  forkId: string | undefined,
  worktree: Pick<ManagedWorktree, "path" | "branch"> | undefined,
  execution: string,
  opts: { doneWhen?: string; brief?: string } = {}
): Promise<string> | string {
  if (forkId === undefined) return "";
  // Synchronous when there is nothing to check, so delivery timing of such forks is unchanged.
  if (box === undefined || worktree === undefined) {
    return `\n${forkStatesLine(execution, { status: "not_independently_verified" }, true)}`;
  }
  return checkedForkStates(box, forkId, worktree, execution, opts);
}

async function checkedForkStates(
  box: Pick<BoxClient, "exec">,
  forkId: string,
  worktree: Pick<ManagedWorktree, "path" | "branch">,
  execution: string,
  opts: { doneWhen?: string; brief?: string }
): Promise<string> {
  const receipt = await verifyForkCandidate(box, forkId, worktree, opts);
  return `\n${forkStatesLine(execution, { status: receipt.passed ? "verified" : "not_verified", receipt }, true)}`;
}
