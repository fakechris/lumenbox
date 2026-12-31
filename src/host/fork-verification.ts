/**
 * Independent verification of a fork's candidate branch (INV-3583).
 *
 * A fork's HANDOFF line is the child's own claim about its execution. Whether that work is
 * verified is decided by the host, from the candidate worktree itself: the host takes the
 * worktree's tree digest (the same manifest digest goal-gate binds its verdicts to), compares it
 * with the tree the child started from, and, only when a deployment installed an independent
 * read-only verifier, asks it. With no verifier installed a changed candidate is reported as
 * "changed, not independently verified": the host saw a change, nobody checked it. The receipt
 * binds the tree digest and the fork's run generation. Explicit verdicts persist on the report without their reasons. It fails closed: no change, an empty
 * or unparsable answer, an error or a timeout is never "verified". Verification is not the
 * person's acceptance, which stays theirs.
 *
 * The starting tree and run generation are host memory, keyed by worktree path, never a file the
 * fork could rewrite. They are dropped when the fork's worktree is cleaned up, and the oldest are
 * evicted past a fixed cap.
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
  /** True only when an installed independent verifier passed this candidate. */
  checked?: true;
  passed: boolean;
  status: Exclude<ForkVerificationStatus, "not_independently_verified">;
  reason?: string;
  at: string;
}

export type ForkVerificationStatus = "verified" | "changed_not_independently_verified" | "not_verified" | "not_independently_verified";

interface Baseline {
  treeDigest: string;
  generation: number;
}

const BASELINES = new Map<string, Baseline>();
/** Upper bound on remembered fork baselines; the oldest inserted is evicted first. */
export const FORK_BASELINE_CAP = 1024;
/** No independent verifier is installed unless a deployment installs one. */
let verifier: ForkVerifier | undefined;

/** Installs the independent verifier used for fork candidates (host wiring or tests); undefined removes it. */
export function setForkVerifier(next: ForkVerifier | undefined): void {
  verifier = next;
}

export function forkVerifierInstalled(): boolean {
  return verifier !== undefined;
}

function rememberBaseline(path: string, baseline: Baseline): void {
  BASELINES.delete(path);
  BASELINES.set(path, baseline);
  while (BASELINES.size > FORK_BASELINE_CAP) {
    const oldest = BASELINES.keys().next().value;
    if (oldest === undefined) break;
    BASELINES.delete(oldest);
  }
}

/**
 * Forgets a fork's starting tree and generation. Called once the fork's worktree has been cleaned
 * up; a kept worktree (retained for resume) keeps its baseline so a later run is still compared
 * with the tree the fork started from.
 */
export function forgetForkBaseline(worktree: Pick<ManagedWorktree, "path">): void {
  BASELINES.delete(worktree.path);
}

/** How many fork baselines the host currently remembers (tests and diagnostics). */
export function forkBaselineCount(): number {
  return BASELINES.size;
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
  rememberBaseline(worktree.path, { treeDigest: digest, generation: 1 });
}

/** The starting tree lives only in host memory: after a host restart it is unknown and the fork is not verified. */
function readBaseline(worktree: Pick<ManagedWorktree, "path">): Baseline | undefined {
  return BASELINES.get(worktree.path);
}

/** A steer or resume starts a new run of the same fork: its generation advances and old receipts go stale. */
export function advanceForkGeneration(
  box: Pick<BoxClient, "exec"> | undefined,
  worktree: Pick<ManagedWorktree, "path"> | undefined
): void {
  if (box === undefined || worktree === undefined) return;
  const baseline = readBaseline(worktree);
  if (baseline === undefined) return;
  rememberBaseline(worktree.path, { ...baseline, generation: baseline.generation + 1 });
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

/**
 * Runs the host's check of a fork's candidate worktree. The receipt is returned to the caller,
 * which renders it into the states line the parent reads; nothing keeps it afterwards.
 */
export async function verifyForkCandidate(
  box: Pick<BoxClient, "exec">,
  forkId: string,
  worktree: Pick<ManagedWorktree, "path" | "branch">,
  opts: { doneWhen?: string; brief?: string; timeoutMs?: number; verifierTimeoutMs?: number; now?: () => Date } = {}
): Promise<ForkVerificationReceipt> {
  const timeoutMs = opts.timeoutMs ?? WORKTREE_TIMEOUT_MS;
  const at = (opts.now?.() ?? new Date()).toISOString();
  const baseline = readBaseline(worktree);
  const generation = baseline?.generation ?? 1;
  const treeDigest = await forkTreeDigest(box, worktree.path, timeoutMs);
  const receipt = (
    status: ForkVerificationReceipt["status"],
    reason?: string
  ): ForkVerificationReceipt => ({
    forkId, treeDigest: treeDigest ?? "unavailable", generation, passed: status === "verified", status,
    ...(reason !== undefined ? { reason } : {}), at,
  });
  if (treeDigest === undefined) return receipt("not_verified", "candidate tree digest unavailable");
  if (baseline === undefined) return receipt("not_verified", "starting tree of this fork is unknown");
  if (baseline.treeDigest === treeDigest) return receipt("not_verified", "candidate branch has no changes since the fork started");
  const check = verifier;
  // Nobody independent looked at the change: say so instead of calling it verified.
  if (check === undefined) return receipt("changed_not_independently_verified", "changed, not independently verified");
  let answer: unknown;
  try {
    answer = await withTimeout(
      check({
        forkId, path: worktree.path, branch: worktree.branch, treeDigest, generation,
        ...(opts.doneWhen !== undefined ? { doneWhen: opts.doneWhen } : {}),
        ...(opts.brief !== undefined ? { brief: opts.brief } : {}),
      }),
      opts.verifierTimeoutMs ?? FORK_VERIFY_TIMEOUT_MS
    );
  } catch (error) {
    return receipt("not_verified", `verifier error: ${error instanceof Error ? error.message.slice(0, 160) : String(error).slice(0, 160)}`);
  }
  if (answer === "__timeout__") return receipt("not_verified", "verifier timed out");
  const verdict = parseVerdict(answer);
  if (verdict === undefined) return receipt("not_verified", "verifier returned no parsable verdict");
  // Bind the verdict to the tree it looked at: a tree that changed while it checked voids it.
  const after = await forkTreeDigest(box, worktree.path, timeoutMs);
  if (after !== treeDigest) return receipt("not_verified", "candidate branch changed during verification");
  if (readBaseline(worktree) !== baseline) return receipt("not_verified", "candidate run changed during verification");
  const result = verdict.passed ? receipt("verified", verdict.reason) : receipt("not_verified", verdict.reason ?? "verifier did not pass the candidate");
  return { ...result, checked: true };
}

/** The line the parent reads: execution as the child reported it, verification by the host, delivery. */
export function forkStatesLine(
  execution: string,
  verification: { status: ForkVerificationStatus; receipt?: ForkVerificationReceipt; stale?: boolean },
  delivered: boolean
): string {
  let check: string;
  if (verification.status === "not_independently_verified") {
    check = "not independently verified (no worktree)";
  } else if (verification.stale === true) {
    check = "not verified (receipt stale: candidate branch or run changed)";
  } else if (verification.status === "verified") {
    check = "verified";
  } else if (verification.status === "changed_not_independently_verified") {
    check = "changed, not independently verified";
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
 * and is marked not independently verified.
 */
interface ForkStates { text: string; check?: import("./fork-check.ts").ForkCheck }
export function forkStatesFor(
  box: Pick<BoxClient, "exec"> | undefined,
  forkId: string | undefined,
  worktree: Pick<ManagedWorktree, "path" | "branch"> | undefined,
  execution: string,
  opts: { doneWhen?: string; brief?: string } = {}
): Promise<ForkStates> | string {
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
): Promise<ForkStates> {
  const receipt = await verifyForkCandidate(box, forkId, worktree, opts);
  const text = `\n${forkStatesLine(execution, { status: receipt.status, receipt }, true)}`;
  const { treeDigest, generation, passed, at } = receipt;
  return receipt.checked ? { text, check: { source: "fork-verifier", treeDigest, generation, passed, at } } : { text };
}
