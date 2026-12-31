/**
 * The Fork tool: implicit parallel worker sessions with verbatim forwarded context,
 * mid-run steering & blocked-fork resumption, targeted cancellation, automatic Git worktree
 * isolation, and durable ledger settlement (INV-2603, INV-2605, docs/116).
 */

import { keepReport } from "./fork-report.ts";
import { posix } from "node:path";
import type { Pause } from "../agents/pause.ts";
import type Anthropic from "@anthropic-ai/sdk";
import { MAIN_CONVERSATION } from "../agents/registry.ts";
import { ASYNC_CONTRACT } from "./async-contract.ts";
import { stopAndConfirmJob } from "./job-watch.ts";
import { stopUnconfirmed } from "./fork-events.ts";
import { formatForkPrompt, formatForkSteerPrompt, type Handoff, parseForkSpecs, readHandoff } from "./fork-handoff.ts";
import { holdThroughPause, pausedJoinText } from "./fork-pause.ts";
import { type CommitHow, forkTag } from "./pending-work.ts";
import { holdThroughUrgent } from "./urgent-hold.ts";
import type { ToolOutcome } from "./tool-outcome.ts";
import { childAdmission, childScope, routedScope, workerFields } from "./child-scope.ts";
import { resultScope } from "./derived-execution.ts";
import { childExecution, routineOwner } from "./routine-execution.ts";
import { collectForkConfigurationNotices, FORK_PREFIX, MAX_FORKS, SILENCE_TOOL, type ToolContext } from "./tools.ts";
import { TURN_FAILED_LEAD } from "./transient.ts";
import { fenceLine } from "./fork-fence.ts";
import { forkRoot } from "./fork-check.ts";
import { advanceForkGeneration, forgetForkBaseline, forkStatesFor } from "./fork-verification.ts";
import { spawnPoint } from "./usage-source.ts";
import {
  backgroundForkStartText,
  isolationRefusedAllText,
  isolationRefusedNote,
  isolationRefusedText,
  type ForkIsolation,
  type ForkMode,
  type ManagedWorktree,
  provisionForkBatch,
  settleForkWorktree,
} from "./worktree-isolation.ts";

/**
 * How many background forks one agent may have out at once (INV-2644). A single call was always
 * bounded (`MAX_FORKS`); calls were not, and a background fork now outlives its turn and a restart.
 */
export const MAX_BACKGROUND_FORKS = 12;
/** How long the worktree of a fork that stopped short is kept for a steer before `expireKeptWorktrees` looks at it. */
export const KEPT_WORKTREE_MS = 7 * 24 * 60 * 60_000;

/** Fork ids explicitly cancelled before completion so late callbacks do not overwrite `aborted`. */
interface CancelledFork {
  notifyParent: boolean;
  settled: Promise<void>;
  settle: () => void;
}

const CANCELLED_FORKS = new Map<string, CancelledFork>();
/** Recent `(forkId, normalized message)` steers for idempotent deduplication (docs/81). */
const SEEN_STEERS = new Map<string, Set<string>>();
/**
 * Fork ids `reportWhenDone` is waiting on, per bus: the wait belongs to the host that runs the child.
 * The value says a steer started the fork again while that wait was already reading it.
 */
const REPORTING = new WeakMap<object, Map<string, boolean>>();
/** Managed git worktrees provisioned for fork ids, retained until cleaned or discarded. */
const FORK_WORKTREES = new Map<string, ManagedWorktree>();

function rememberCancelled(id: string, notifyParent: boolean): CancelledFork {
  let cancellation = CANCELLED_FORKS.get(id);
  if (cancellation === undefined) {
    let settle: () => void = () => {};
    const settled = new Promise<void>(resolve => { settle = () => resolve(); });
    cancellation = { notifyParent, settled, settle };
    CANCELLED_FORKS.set(id, cancellation);
  } else {
    cancellation.notifyParent = notifyParent;
  }
  if (CANCELLED_FORKS.size > 1000) {
    const oldest = CANCELLED_FORKS.keys().next().value;
    if (oldest !== undefined) CANCELLED_FORKS.delete(oldest);
  }
  return cancellation;
}

function recordSteerSeen(forkId: string, message: string): boolean {
  const key = message.replace(/\s+/g, " ").trim();
  let seen = SEEN_STEERS.get(forkId);
  if (seen === undefined) {
    seen = new Set<string>();
    SEEN_STEERS.set(forkId, seen);
    if (SEEN_STEERS.size > 500) {
      const oldest = SEEN_STEERS.keys().next().value;
      if (oldest !== undefined) SEEN_STEERS.delete(oldest);
    }
  }
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

function resolveForkTarget(
  context: Pick<ToolContext, "agent" | "pendingWork">,
  forkRef: string,
  parent?: string
): { id: string; child: string; parent: string; status?: string; stopUnconfirmed?: boolean } | undefined {
  const ref = forkRef.trim();
  if (ref === "") return undefined;
  const fromEvents =
    context.pendingWork?.forks?.get(ref) ??
    context.pendingWork?.forks?.byChildConversation(context.agent.id, ref);
  if (fromEvents !== undefined && fromEvents.agentId === context.agent.id && (parent === undefined || fromEvents.parent === parent)) {
    return { id: fromEvents.id, child: fromEvents.child, parent: fromEvents.parent, status: fromEvents.status, stopUnconfirmed: stopUnconfirmed(fromEvents) };
  }
  const open = context.pendingWork
    ?.open()
    .find(
      item =>
        item.kind === "fork" &&
        item.agentId === context.agent.id &&
        (parent === undefined || item.parent === parent) &&
        (item.id === ref || item.child === ref)
    );
  if (open !== undefined) {
    return { id: open.id, child: open.child, parent: open.parent, status: "running" };
  }
  return undefined;
}

function parseMode(raw: unknown): ForkMode | undefined {
  if (typeof raw !== "string") return undefined;
  const normalized = raw.trim().toLowerCase();
  return normalized === "explore" || normalized === "execute" ? normalized : undefined;
}

function parseIsolation(raw: unknown): ForkIsolation | undefined {
  if (typeof raw !== "string") return undefined;
  const normalized = raw.trim().toLowerCase();
  return normalized === "auto" || normalized === "worktree" || normalized === "shared" ? normalized : undefined;
}

function readChildAssistantText(context: Pick<ToolContext, "agent" | "registry">, conversation: string): string {
  return context.registry
    .readTranscript(context.agent.id, conversation)
    .filter(
      (entry): entry is { role: string; text: string; kind?: string } =>
        (entry as { role?: string }).role === "assistant" &&
        (entry as { kind?: string }).kind === undefined &&
        typeof (entry as { text?: string }).text === "string"
    )
    .map(entry => entry.text)
    .join("\n\n");
}

/** How much of what a fork had said is handed over when it did not finish: its end, which is where it had got to. */
const SAID_CHARS = 4000;

/**
 * Everything the child had said, oldest first: its replies, and what it wrote beside its tool calls
 * in rounds that never reached a reply — after an interruption or a failure that is often all there is.
 */
export function saidSoFar(registry: Pick<ToolContext["registry"], "readTranscript">, agentId: string, conversation: string): string {
  const entries = registry.readTranscript(agentId, conversation) as { role?: string; kind?: string; text?: string; host?: true; blocks?: { type?: string; text?: string }[] }[];
  // A host status repeats the error. Quoting it shows the parent that failure twice (INV-2692).
  const said = entries
    .filter(entry => entry.role === "assistant" && entry.host !== true && !entry.text?.startsWith(TURN_FAILED_LEAD))
    .flatMap(entry => (entry.kind === undefined ? [entry.text] : entry.kind === "blocks" ? (entry.blocks ?? []).filter(block => block.type === "text").map(block => block.text) : []))
    .filter((text): text is string => typeof text === "string" && text.trim() !== "")
    .join("\n\n")
    .trim();
  return said.length > SAID_CHARS ? `…${said.slice(-SAID_CHARS)}` : said;
}

/**
 * A child's turn is not always run by whoever waits for it: after a pause, a steer or a restart the
 * bus's own wake often runs it first, and a failure there is thrown to nobody who reads the fork. The
 * waiter's call then returns as if the turn had gone well, and the child read as a fork that "said
 * nothing". So before the child is read, a failure of its last turn is thrown here, to be reported
 * the way a failure of the waiter's own call is (INV-2692).
 */
function throwIfTurnFailed(context: Pick<ToolContext, "agent" | "bus">, conversation: string): void {
  const why = context.bus.takeFailure?.(context.agent.id, conversation);
  if (why !== undefined) throw new Error(why);
}

/** What a parent reads of a fork that failed: why, and what it had said before then. */
function failureText(context: Pick<ToolContext, "agent" | "bus" | "registry">, conversation: string, error: unknown): string {
  context.bus.takeFailure?.(context.agent.id, conversation); // said here, so no later wait says it again
  const detail = error instanceof Error ? error.message : String(error);
  const said = saidSoFar(context.registry, context.agent.id, conversation);
  if (said === "") return detail;
  return (
    `${detail}\nWhat it had said before it failed is below. It is where the fork had got to, not a finished result, and a ` +
    `step that was running then may or may not have happened.\n\n${said}`
  );
}

function managedWorktreeForFork(context: Pick<ToolContext, "pendingWork">, forkId: string): ManagedWorktree | undefined {
  const cached = FORK_WORKTREES.get(forkId);
  if (cached !== undefined) return cached;
  const fork = context.pendingWork?.forks?.get(forkId);
  if (
    fork?.worktreePath === undefined || fork.worktreeBranch === undefined ||
    fork.worktreeRepoRoot === undefined || fork.worktreeBaseRef === undefined
  ) return undefined;
  const restored: ManagedWorktree = {
    path: fork.worktreePath,
    branch: fork.worktreeBranch,
    repoRoot: fork.worktreeRepoRoot,
    baseRef: fork.worktreeBaseRef,
    worktreeDir: posix.dirname(fork.worktreePath),
  };
  FORK_WORKTREES.set(forkId, restored);
  return restored;
}

export async function settleChildWorktree(...args: Parameters<typeof childWorktreeResult>): Promise<string | undefined> {
  return (await childWorktreeResult(...args))?.text;
}

async function childWorktreeResult(
  context: Pick<ToolContext, "pendingWork"> & { box?: ToolContext["box"] },
  forkId: string | undefined,
  status: Handoff["status"] | "failed",
  options?: { keepOnUnfinished?: boolean }
): Promise<{ text: string; cleaned: boolean } | undefined> {
  if (forkId === undefined || context.box === undefined) return undefined;
  const fork = context.pendingWork?.forks?.get(forkId);
  const wt = managedWorktreeForFork(context, forkId);
  if (wt === undefined) {
    return fork?.worktreePath !== undefined
      ? { cleaned: false, text: `${fork.worktreeBranch ?? "managed worktree"} @ ${fork.worktreePath} — not cleaned: persisted recovery metadata is incomplete` }
      : undefined;
  }
  const keepOnUnfinished = options?.keepOnUnfinished ?? (status === "blocked" || status === "partial" || status === "failed");
  const landing = await settleForkWorktree(context.box, wt, { keepOnUnfinished });
  const projection = wt.projectionNotice !== undefined ? `; ${wt.projectionNotice}` : "";
  if (landing.cleaned) {
    FORK_WORKTREES.delete(forkId);
    forgetForkBaseline(wt);
  }
  const tail = landing.cleaned
    ? `cleaned${landing.cleanupWarning !== undefined ? `; ${landing.cleanupWarning}` : ""}`
    : `not cleaned: ${landing.keptReason ?? "work preserved"}`;
  return { cleaned: landing.cleaned, text: `${wt.branch} @ ${wt.path} — ${landing.summary} (${tail})${projection}` };
}

export function parentWakeMessage(
  forkId: string | undefined,
  handoffStatus: Handoff["status"] | "failed",
  text: string,
  interruptedJoin = false
): string {
  const tag = forkId !== undefined ? `${forkTag(forkId)} ` : "";
  if (handoffStatus === "unstated") {
    const priority = interruptedJoin ? "Respect the newer instruction first. " : "";
    return tag + "A fork you started has finished its turn without a verdict. " + priority +
      "You still own the request. Check the evidence and continue any outstanding work without repeating completed actions.\n\n" + text;
  }
  const pauseHint =
    forkId !== undefined && (handoffStatus === "blocked" || handoffStatus === "partial")
      ? ` This fork paused (${handoffStatus}). If your context, memory, or existing authorization lets you decide, ` +
        `reply to the same fork via Fork({ action: "steer", fork_id: "${forkId}", message: "..." }) so it keeps its ` +
        `context and worktree without interrupting the person. Ask the person only when genuinely missing their decision, secret, or approval.`
      : "";
  const intro = interruptedJoin
    ? `${tag}A fork you were waiting on when a new instruction arrived has finished. ` +
      `Fold it into what you already reported if it still matters; if it does not, call ${SILENCE_TOOL} with the reason.`
    : `${tag}A fork you started has finished. Fold it into what you tell the person; ` +
      `they never heard of the fork. If it changes nothing you need to say, call ${SILENCE_TOOL} with the reason.`;
  return `${intro}${pauseHint}\n\n${text}`;
}

function parentCancelledMessage(forkId: string | undefined): string {
  const tag = forkId !== undefined ? `${forkTag(forkId)} ` : "";
  return `${tag}A fork you started was cancelled and will not continue. Do not wait for additional findings or invent a final result. Continue any remaining work and report only what is known.`;
}

/**
 * Cancels one fork child by its ledger id (`pw-…`) or child conversation (`fork/…`), used both
 * by `Fork({ action: "cancel" })` and by the web UI's Stop button (Stage 2).
 */
export async function cancelForkById(
  deps: Pick<ToolContext, "agent" | "bus" | "pendingWork" | "work" | "jobWatch"> & { box?: ToolContext["box"] },
  forkRef: string,
  reason = "cancelled by parent",
  parent?: string,
  notifyParent = true
): Promise<{ ok: true; id: string; child: string; worktreeStatus?: string } | { ok: false; error: string }> {
  const target = resolveForkTarget(deps, forkRef, parent);
  if (target === undefined) return { ok: false, error: `No fork matching "${forkRef}" was found.` };
  if (target.status !== undefined && target.status !== "running" && target.status !== "waiting" && target.status !== "stuck") {
    return { ok: false, error: `${target.id} is already ${target.status}.` };
  }
  const cancellation = rememberCancelled(target.id, notifyParent);
  SEEN_STEERS.delete(target.id);
  const cancelledReason = reason.trim() || "cancelled by parent";
  const wasActive = deps.bus.isActive(deps.agent.id, target.child);
  deps.jobWatch?.suppressConversationWakes(deps.agent.id, target.child);
  deps.bus.cancelConversation?.(deps.agent.id, target.child);
  const failUnconfirmed = (detail: string) => {
    const worktreeStatus = "not cleaned: target process termination is unconfirmed; worktree retained";
    deps.pendingWork?.forks?.reported(target.id, "stuck", `stop unconfirmed: ${detail}`, new Date(), worktreeStatus);
    return { ok: false as const, error: `${target.id}: ${detail}; worktree retained and termination unconfirmed.` };
  };
  if (deps.box === undefined || deps.jobWatch === undefined) {
    return failUnconfirmed(deps.box === undefined ? "the agent's Box is unavailable" : "job ownership is unavailable");
  }
  const jobWatch = deps.jobWatch;
  const stopErrors = jobWatch.takeUnconfirmedStops(deps.agent.id, target.child);
  const confirmedJobs = new Set<string>();
  const jobFailures = new Map<string, string>();
  let foundTargetJob = false;
  const stopOpenJobs = async () => {
    for (const job of jobWatch.openJobs(deps.agent.id, target.child)) {
      foundTargetJob = true;
      if (confirmedJobs.has(job.jobId)) continue;
      const stopped = await stopAndConfirmJob(deps.box!, job.jobId);
      if (stopped.confirmed) {
        confirmedJobs.add(job.jobId);
        jobFailures.delete(job.jobId);
      } else {
        jobFailures.set(job.jobId, `${job.jobId}: ${stopped.reason ?? "process exit is unconfirmed"}`);
      }
    }
  };
  await stopOpenJobs();
  const idleDeadline = Date.now() + 30_000;
  while (deps.bus.isActive(deps.agent.id, target.child) && Date.now() < idleDeadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const childStillActive = deps.bus.isActive(deps.agent.id, target.child);
  await stopOpenJobs();
  stopErrors.push(...jobWatch.takeUnconfirmedStops(deps.agent.id, target.child));
  if (childStillActive || stopErrors.length > 0 || jobFailures.size > 0) {
    return failUnconfirmed([
      ...(childStillActive ? ["the child turn did not become idle after cancellation"] : []),
      ...stopErrors,
      ...jobFailures.values(),
    ].join("; "));
  }
  const childFork = deps.pendingWork?.forks?.get(target.id);
  const hasEarlierTurn = childFork?.steps.some(step => step.event === "fork.resumed" || (step.event === "fork.reported" && step.status !== "done")) === true;
  if (!wasActive && !foundTargetJob) return failUnconfirmed("there is no active turn or durable child-job record to verify after restart");
  if (hasEarlierTurn) return failUnconfirmed("this fork has prior turns but no durable child-job ownership record");
  const wt = managedWorktreeForFork(deps, target.id);
  const savedPath = deps.pendingWork?.forks?.get(target.id)?.worktreePath;
  const worktreeStatus = (wt !== undefined || savedPath !== undefined)
    ? await settleChildWorktree(deps, target.id, "failed", { keepOnUnfinished: false })
    : undefined;
  if (deps.work) deps.bus.workAttention?.release(deps.work, target.child);
  deps.pendingWork?.forks?.cancelled(target.id, cancelledReason);
  if (worktreeStatus !== undefined) deps.pendingWork?.forks?.reported(target.id, "cancelled", cancelledReason, new Date(), worktreeStatus);
  deps.pendingWork?.commit([{ id: target.id, how: "aborted", why: cancelledReason }]);
  cancellation.settle();
  return { ok: true, id: target.id, child: target.child, ...(worktreeStatus !== undefined ? { worktreeStatus } : {}) };
}

/**
 * Waits for a fork that reports by message — one a steer started again, one a restart picked up
 * (fork-recovery.ts) — and hands its findings to the parent, once: read when its conversation has
 * gone quiet, held through a pause of its agent, and settled in the ledger only when the note is
 * admitted. `childOpen` says a turn of the child's is still parked (on a person's approval, after a
 * restart): it continues when they answer, and nothing is read before then.
 */
export function reportWhenDone(
  context: Pick<ToolContext, "tasks" | "agent" | "bus" | "registry" | "pendingWork" | "work" | "workId" | "routineRunId" | "routineParent"
    | "routineRunOf" | "routineOriginOf" | "conversation" | "executionCheck"> & { box?: ToolContext["box"] },
  target: { id: string; child: string; parent: string },
  childOpen?: () => boolean
): Promise<void> {
  const { bus, agent } = context;
  // One reader per fork at a time. A steer that arrives while one is waiting is usually read by that wait; when the wait
  // was already past its last look — settling the worktree, telling the parent — it is read by another, started as this one ends.
  const waiting = REPORTING.get(bus) ?? new Map<string, boolean>();
  if (waiting.has(target.id)) {
    waiting.set(target.id, true);
    return Promise.resolve();
  }
  REPORTING.set(bus, waiting.set(target.id, false));
  let read = 0;
  const cancelled = (): boolean => CANCELLED_FORKS.has(target.id);
  const tell = (status: Handoff["status"] | "failed", result: string): void => {
    const scope = context.pendingWork?.forks?.get(target.id)?.childScope;
    if (context.executionCheck?.current() === false || (context.routineRunId || scope?.routineParent?.runId) &&
        (routineOwner(context)?.state !== "taken" || routineOwner(context)?.resources?.active === false)) {
      context.pendingWork?.commit([{ id: target.id, how: "late" }]);
      return;
    }
    const text = parentWakeMessage(target.id, status, result), forWork = scope?.lineage ? scope.lineage.work : context.work ?? context.workId;
    keepReport(context, { ...target, agentId: agent.id, status }, text, forWork, (kept, mark) => bus.deliverSystem(agent.id, kept, target.parent, forWork,
      undefined, undefined, scope?.principalId, { ...resultScope(scope, agent.id, target.parent), ...mark }));
    // The report just made settled its record, and a steer queued behind it is a new start of the same fork. The fork stands on
    // its open record (INV-3529), so it is open again here, in the step that closed it and for the same request — not later,
    // when the steered turn may already have started and found nothing to stand on.
    if (read === 0 || waiting.get(target.id) !== true || cancelled()) return; // the same reading the restart below goes by
    try {
      context.pendingWork?.reopen({ id: target.id, agentId: agent.id, parent: target.parent, child: target.child, brief: known()?.brief ?? "", scope: known()?.childScope,
        ...(context.workId !== undefined ? { workId: context.workId } : {}) });
    } catch { /* unrecorded, it is refused and says so; nothing is guessed in its place */ }
  };
  const known = () => context.pendingWork?.forks?.get(target.id);
  if (context.work) bus.workAttention?.hold(context.work, target.child);
  return bus
    .runExclusive(agent.id, { conversation: target.child })
    .then(async () => {
      for (;;) {
        if (bus.pauseOf?.(agent.id) !== undefined) await holdThroughPause(context, target.child, { cancelled });
        // Read only once it is quiet: nothing parked, nothing running, nothing queued for it (a steer may have landed meanwhile).
        if (cancelled() || (childOpen?.() !== true && !bus.isActive(agent.id, target.child) && bus.queuedCount(agent.id, target.child) === 0)) break;
        await new Promise(resolve => setTimeout(resolve, 500).unref());
        await bus.runExclusive(agent.id, { conversation: target.child });
      }
      if (cancelled()) return;
      waiting.set(target.id, false); // whatever was steered in before this point is in what is read now
      read += 1;
      throwIfTurnFailed(context, target.child);
      const handoff = readHandoff(readChildAssistantText(context, target.child));
      const known = context.pendingWork?.forks?.get(target.id);
      const root = forkRoot(context, known), last = known?.steps.at(-1);
      const pendingStates = forkStatesFor(context.box, target.id, managedWorktreeForFork(context, target.id), handoff.status, { doneWhen: known?.doneWhen, brief: known?.brief });
      const { text: states, check } = typeof pendingStates === "string" ? { text: pendingStates, check: undefined } : await pendingStates;
      const wtStatus = await settleChildWorktree(context, target.id, handoff.status);
      const verified = check && known?.steps.at(-1) === last ? { ...check, ...(root ? { root } : {}) } : undefined;
      context.pendingWork?.forks?.reported(target.id, handoff.status, handoff.reason, new Date(), wtStatus, handoff.body, verified);
      const label = handoff.status === "done" ? "" : ` (${handoff.status}${handoff.reason !== undefined ? `: ${handoff.reason}` : ""})`;
      const wtLine = wtStatus !== undefined ? `\n[worktree ${wtStatus}]` : "";
      tell(handoff.status, `--- fork ${target.id}${label} ---\n${handoff.body.trim() === "" ? "(said nothing)" : handoff.body}${wtLine}${states}${fenceLine(context, target.id)}`);
    })
    .catch(async error => {
      if (cancelled()) return;
      const detail = error instanceof Error ? error.message : String(error);
      const wtStatus = await settleChildWorktree(context, target.id, "failed");
      context.pendingWork?.forks?.reported(target.id, "failed", detail.slice(0, 200), new Date(), wtStatus);
      tell("failed", `--- fork ${target.id} FAILED ---\n${failureText(context, target.child, error)}${wtStatus !== undefined ? `\n[worktree ${wtStatus}]` : ""}${fenceLine(context, target.id)}`);
    })
    .finally(() => {
      const steeredSince = read > 0 && waiting.get(target.id) === true;
      waiting.delete(target.id);
      if (context.work) bus.workAttention?.release(context.work, target.child);
      if (!steeredSince || cancelled() || context.executionCheck?.current() === false) return;
      // The steer queued behind the report is a new start of the same fork; its record was opened again as the report closed it (`tell`).
      advanceForkGeneration(context.box, managedWorktreeForFork(context, target.id));
      context.pendingWork?.forks?.resumed(agent.id, target.child, "parent-steer");
      void reportWhenDone(context, target, childOpen);
    });
}

/** How a step says the keeping period of a fork's worktree has run out; read back so it is said once. */
const EXPIRED = "expired";

/**
 * The end of a worktree kept for a fork that stopped short (INV-2644, docs/116 §2.5). A blocked,
 * partial or dropped fork keeps its worktree so a steer can go on in it; nothing ever came back for
 * the ones nobody steered. After `KEPT_WORKTREE_MS` without a word, one with nothing in it — no
 * edits, no commits of its own — is removed with its branch and the fork is closed; one that holds
 * work is never removed here: it stays, and the parent conversation is told once that it is theirs
 * to merge or discard. Called where a box is at hand: before a spawn, and at startup.
 */
export async function expireKeptWorktrees(
  context: Pick<ToolContext, "agent" | "bus" | "pendingWork"> & { box?: ToolContext["box"] },
  now = Date.now()
): Promise<{ removed: string[]; kept: string[] }> {
  const removed: string[] = [];
  const kept: string[] = [];
  const forks = context.pendingWork?.forks;
  if (forks === undefined || context.box === undefined) return { removed, kept };
  for (const fork of forks.children(context.agent.id)) {
    if (fork.worktreePath === undefined || (fork.status !== "stuck" && fork.status !== "dropped")) continue;
    const at = Date.parse(fork.lastAt);
    if (!Number.isFinite(at) || now - at < KEPT_WORKTREE_MS || stopUnconfirmed(fork)) continue;
    if (fork.steps.at(-1)?.event === "fork.retained") continue;
    const result = await childWorktreeResult(context, fork.id, "failed", { keepOnUnfinished: false });
    if (!result) continue;
    const status = result.text;
    const days = Math.round(KEPT_WORKTREE_MS / 86_400_000);
    if (result.cleaned) {
      forks.cancelled(fork.id, `${EXPIRED}: nothing was left in its worktree after ${days} days, so it was removed`);
      forks.reported(fork.id, "cancelled", `${EXPIRED}: worktree removed`, new Date(), status);
      removed.push(fork.id);
      continue;
    }
    // Recorded before the note, so a note that fails is not sent again on every spawn.
    forks.retained(fork.id, status, new Date(now));
    context.bus.deliverSystem(
      context.agent.id,
      `${forkTag(fork.id)} The worktree of a fork that stopped ${days} days ago ("${fork.title ?? fork.brief}") still holds work that is ` +
        `nowhere else, so it was not removed: ${status}. Merge what is worth keeping or discard it; it is not cleaned up for you.`,
      fork.parent
    );
    kept.push(fork.id);
  }
  return { removed, kept };
}
/**
 * What `action` may be. The schema's enum and the dispatcher below both read this list, so the
 * model is never offered an action the host refuses, nor refused one it was offered (INV-2656:
 * the dispatcher took a fourth word, `resume`, that the enum never listed; `steer` is how a
 * paused fork is resumed, and the one name for it).
 */
export const FORK_ACTIONS = ["spawn", "steer", "cancel"] as const;

/** The `Fork` tool as the model is sent it; beside the code that runs it, so the two are read together. */
export function forkTool(): Anthropic.Tool {
  return {
    name: "Fork",
    description:
      "Run parallel clean-context forks, or guide/stop them. `mode: \"explore\"` is read-only; repo `cwd` in " +
      "`execute` mode isolates a git worktree. `action: \"steer\"` guides a running fork or resumes a paused " +
      "one; `cancel` stops it. `background: true` returns at once. " + ASYNC_CONTRACT,
    input_schema: {
      type: "object",
      properties: {
        ...workerFields(),
        action: { type: "string", enum: [...FORK_ACTIONS] },
        briefs: {
          type: "array",
          description: "Brief strings or `{ title, scope, do_not_touch?, done_when, mode?, cwd?, isolation? }`.",
          items: {
            anyOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  title: { type: "string" },
                  scope: { type: "string" },
                  do_not_touch: { type: "array", items: { type: "string" } },
                  done_when: { type: "string" },
                  mode: { type: "string", enum: ["explore", "execute"] },
                  cwd: { type: "string" },
                  isolation: { type: "string", enum: ["auto", "worktree", "shared"] },
                },
                required: ["scope", "done_when"],
              },
            ],
          },
        },
        background: { type: "boolean", description: "Return at once." },
        mode: { type: "string", enum: ["explore", "execute"] },
        cwd: { type: "string" },
        isolation: { type: "string", enum: ["auto", "worktree", "shared"] },
        fork_id: { type: "string", description: "Fork id (`pw-…`) for `steer`/`cancel`." },
        message: { type: "string", description: "Guidance for `steer`." },
        reason: { type: "string", description: "Reason for `cancel`." },
      },
    },
  };
}

export async function runForkTool(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
  // A fork that forks is a fan-out with no bottom, and the cost is exponential
  // rather than linear. One level, said plainly rather than silently capped.
  if ((context.conversation ?? "").startsWith(FORK_PREFIX)) {
    return {
      text:
        "You are already a fork, and a fork cannot fork again — that is a fan-out " +
        "with no bottom. Do this piece yourself and report back.",
      isError: true,
    };
  }

  const parent = context.conversation ?? MAIN_CONVERSATION;
  const action = typeof input.action === "string" ? input.action.trim().toLowerCase() : "spawn";

  if (action === "steer") {
    const forkId = String(input.fork_id ?? input.id ?? "").trim();
    const message = String(input.message ?? input.steer ?? "").trim();
    if (forkId === "" || message === "") {
      return { text: "Fork steer needs both `fork_id` and `message`.", isError: true };
    }
    const target = resolveForkTarget(context, forkId, parent);
    if (target === undefined) {
      return { text: `No fork matching "${forkId}" exists in this conversation.`, isError: true };
    }
    const inherited = context.pendingWork?.forks?.get(target.id)?.childScope;
    if (inherited && (inherited.workId !== context.workId || inherited.principalId !== context.caller?.userId))
      return { text: "That fork belongs to different work or a different requester.", isError: true };
    if (target.status === "done" || target.status === "cancelled" || target.status === "dropped") {
      return { text: `${target.id}: this fork has already finished (${target.status}); fold its report instead of steering.` };
    }
    if (target.stopUnconfirmed) {
      return { text: `${target.id}: cancellation is unconfirmed; retry cancellation before steering.`, isError: true };
    }
    if (!recordSteerSeen(target.id, message)) {
      return { text: `${target.id}: that steer was already delivered; not sent twice.` };
    }

    // Active child: inject mid-turn via steerConversation.
    if (target.status === undefined || target.status === "running" || target.status === "waiting") {
      const verdict = context.bus.steerConversation?.(context.agent.id, target.child, message, context.work) ?? "idle";
      if (verdict !== "idle") {
        await advanceForkGeneration(context.box, managedWorktreeForFork(context, target.id));
        context.pendingWork?.forks?.steered(target.id, message);
        return { text: `${target.id}: steer delivered into the running fork.` };
      }
    }

    // Paused (`stuck`: blocked/partial) or idle child: resume the SAME conversation and worktree in-place
    // so the parent can resolve questions without losing context or bothering the person.
    // The ledger first, as at a spawn (docs/32 §1): its record was settled when it reported, and a fork
    // running with none is lost to a restart without a word (INV-2644).
    const known = context.pendingWork?.forks?.get(target.id);
    const out = (context.pendingWork?.open() ?? []).filter(item => item.kind === "fork" && item.agentId === context.agent.id && item.background);
    if (out.length >= MAX_BACKGROUND_FORKS && !out.some(item => item.id === target.id)) {
      SEEN_STEERS.get(target.id)?.delete(message.replace(/\s+/g, " ").trim());
      return {
        text: `${target.id}: not started again — ${out.length} forks are already running in the background for you, which is as many as are allowed at once. Steer it once one of them has reported.`,
        isError: true,
      };
    }
    try {
      context.pendingWork?.reopen({
        scope: inherited ?? childScope(context),
        id: target.id,
        agentId: context.agent.id,
        parent: target.parent,
        child: target.child,
        brief: known?.brief ?? message,
        ...(context.workId !== undefined ? { workId: context.workId } : {}),
      });
    } catch (error) {
      SEEN_STEERS.get(target.id)?.delete(message.replace(/\s+/g, " ").trim());
      return { text: `${target.id}: could not record the fork before resuming it (${error instanceof Error ? error.message : String(error)}), so nothing was started.`, isError: true };
    }
    const steerRoutine = known?.routineRunId !== undefined; // the Run its parent was opened by (INV-2974)
    const steerText = formatForkSteerPrompt(message, known?.forwardedRequest, context.agent.profile.name, steerRoutine);
    const seq = context.bus.sendFromUser(context.agent.id, steerText, {
      execution: {kind:"derived",source:"child",id:target.id}, conversation: target.child, ...childAdmission(inherited ?? childScope(context), target.id),
      maxTextLength: steerText.length,
      ...(context.work ? { work: context.work } : {}),
      steerable: false,
      origin: "host:fork",
    });
    if (seq === undefined && !context.bus.inboxless) {
      SEEN_STEERS.get(target.id)?.delete(message.replace(/\s+/g, " ").trim());
      context.pendingWork?.commit([{ id: target.id, how: "failed", why: "its resume message could not be queued" }]);
      return { text: `${target.id}: could not enqueue resume message.`, isError: true };
    }
    // Whoever is reading this fork now learns of the steer once it is queued and before the awaits below: a report it makes
    // meanwhile must not leave the record closed under the turn this starts. Not before it is queued: a steer that could not
    // be would have the reader report the same words a second time.
    const reader = REPORTING.get(context.bus), joined = reader?.has(target.id) === true;
    if (joined) reader!.set(target.id, true);
    context.pendingWork?.admitted(target.id, seq);
    context.pendingWork?.forks?.resumed(context.agent.id, target.child, "parent-steer");
    await advanceForkGeneration(context.box, managedWorktreeForFork(context, target.id));
    context.pendingWork?.forks?.steered(target.id, message);
    if (!joined) void reportWhenDone(context, target); // the reader told above reads it, or starts the next reader as it ends
    return { text: `${target.id}: resumed the same fork session in the background with your guidance.` };
  }

  if (action === "cancel") {
    const forkId = String(input.fork_id ?? input.id ?? "").trim();
    if (forkId === "") return { text: "Fork cancel needs `fork_id`.", isError: true };
    const reason = typeof input.reason === "string" ? input.reason.trim() : "cancelled by parent";
    const stopped = await cancelForkById(context, forkId, reason || "cancelled by parent", parent, false);
    if (!stopped.ok) return { text: stopped.error, isError: true };
    const worktree = stopped.worktreeStatus !== undefined ? `\n[worktree ${stopped.worktreeStatus}]` : "";
    return { text: `${stopped.id}: cancelled and recorded as aborted.${worktree}` };
  }

  if (action !== "spawn") {
    return { text: `Unknown Fork action "${action}". Use ${FORK_ACTIONS.map(name => `"${name}"`).join(", ")}.`, isError: true };
  }

  const route = routedScope(context, input);
  if (!route.scope) return route;
  const specs = parseForkSpecs(input.briefs ?? input.workers);
  if (specs.length === 0) {
    return { text: "Fork needs at least one brief.", isError: true };
  }
  if (specs.length > MAX_FORKS) {
    return {
      text: `${specs.length} forks is more than the ${MAX_FORKS} allowed at once. Send fewer, larger pieces.`,
      isError: true,
    };
  }

  // Background forks outlive the turn and a restart (INV-2644), so how many one agent has out is bounded, not only how many one call starts.
  const background = input.background === true;
  if (background) {
    const out = (context.pendingWork?.open() ?? []).filter(item => item.kind === "fork" && item.agentId === context.agent.id && item.background);
    if (out.length + specs.length > MAX_BACKGROUND_FORKS) {
      return {
        text:
          `${out.length} fork${out.length === 1 ? " is" : "s are"} already running in the background for you (${out.map(item => item.id).join(", ")}); ` +
          `${specs.length} more would pass the ${MAX_BACKGROUND_FORKS} allowed at once, so nothing was started. Wait for one to report, ` +
          "cancel one you no longer need, or do this piece in this conversation.",
        isError: true,
      };
    }
  }
  await expireKeptWorktrees(context).catch(() => undefined); // best effort: a box that cannot be asked must not stop new work

  const defaultMode = parseMode(input.mode);
  const defaultCwd = typeof input.cwd === "string" && input.cwd.trim() !== "" ? input.cwd.trim() : undefined;
  const defaultIsolation = parseIsolation(input.isolation);

  const stamp = Date.now().toString(36);
  const children = specs.map((_, index) => `${FORK_PREFIX}${parent}-${stamp}-${index + 1}`);
  const forwardedRequest = context.forwardedRequest;

  // The ledger first (docs/32 §1): every fork is recorded, durably, before any message is
  // queued. A record that cannot be written means no fork starts.
  const ids: string[] = [];
  if (context.pendingWork !== undefined) {
    try {
      for (const [index, spec] of specs.entries()) {
        ids.push(
          context.pendingWork.prepare({
            agentId: context.agent.id,
            parent,
            child: children[index]!,
            brief: spec.brief,
            ...(context.workId !== undefined ? { workId: context.workId } : {}),
            ...(context.turnId !== undefined ? { turnId: context.turnId } : {}),
            data: { ...childExecution(context, "fork", children[index]!), ...(context.taskBinding ? { taskBinding: context.taskBinding } : {}), ...(background ? { background: true } : {}) },
          })
        );
      }
    } catch (error) {
      for (const id of ids) context.pendingWork.dropped(id, "unrecorded");
      return {
        text:
          `Could not record the fork${specs.length === 1 ? "" : "s"} before starting ` +
          `(${error instanceof Error ? error.message : String(error)}), so nothing was started. ` +
          "Do the work in this conversation instead, or try again.",
        isError: true,
      };
    }
  }

  // Provision isolated git worktrees sequentially; a fork whose requested worktree failed is refused (INV-3581).
  const provisioned = await provisionForkBatch(context, specs, ids, { defaultMode, defaultCwd, defaultIsolation, stamp }, (id, wt) => FORK_WORKTREES.set(id, wt));
  const refused = provisioned.map(item => item.isolationFailure);
  const refusedIndices = specs.map((_, index) => index).filter(index => refused[index] !== undefined);
  for (const index of refusedIndices) if (ids[index] !== undefined) context.pendingWork?.dropped(ids[index]!, "refused");
  if (refusedIndices.length === specs.length) return { text: isolationRefusedAllText(refusedIndices, refused), isError: true };

  const landed: (string | undefined)[] = specs.map(() => undefined);
  const hows: CommitHow[] = specs.map(() => "done");
  const handoffs: Handoff["status"][] = specs.map(() => "unstated");
  const configurationNoticeCollectors = ids.map(id =>
    id === undefined || background ? undefined : collectForkConfigurationNotices(context.agent.id, id)
  );
  // A pause that holds a child ends the join, as a new instruction does: the held ones report later (INV-2639).
  let heldByPause = (_pause: Pause): void => {};
  const paused = new Promise<Pause>(resolve => { heldByPause = resolve; });
  const runs = specs.map(async (spec, index) => {
    const conversation = children[index]!;
    const forkId = ids[index];
    const meta = provisioned[index]!;
    if (meta.isolationFailure !== undefined) {
      hows[index] = "failed";
      handoffs[index] = "blocked";
      const text = isolationRefusedText(index, refused[index]!);
      landed[index] = text;
      return text;
    }
    const parentIsRoutine = context.routineRunId !== undefined; // the Run the turn was opened by, not its words (INV-2974)
    const promptText = formatForkPrompt(spec, forwardedRequest, context.agent.profile.name, {
      ...(meta.mode !== undefined ? { mode: meta.mode } : {}),
      ...(meta.worktree !== undefined ? { worktreePath: meta.worktree.path, worktreeBranch: meta.worktree.branch } : {}),
      ...(meta.occupancyNotice !== undefined ? { occupancyNotice: meta.occupancyNotice } : {}),
      ...(meta.worktree?.projectionNotice !== undefined ? { projectionNotice: meta.worktree.projectionNotice } : {}),
      ...(parentIsRoutine ? { parentIsRoutine: true } : {}),
    });
    let result: string;
    try {
      const scope = route.scope;
      if (forkId !== undefined) {
        const taskId = context.taskBinding?.taskId;
        const recorded = context.pendingWork?.forks?.spawned({
          id: forkId, childScope: scope, causes: context.forkCauses, by: spawnPoint(context),
          agentId: context.agent.id,
          parent,
          child: conversation,
          brief: spec.brief,
          ...(spec.title !== undefined ? { title: spec.title } : {}),
          ...(spec.structured ? { scope: spec.scope } : {}),
          ...(spec.doNotTouch !== undefined ? { doNotTouch: spec.doNotTouch } : {}),
          ...(spec.doneWhen !== undefined ? { doneWhen: spec.doneWhen } : {}),
          ...(forwardedRequest !== undefined ? { forwardedRequest } : {}), ...(context.routineRunId !== undefined ? { routineRunId: context.routineRunId } : {}),
          ...(meta.mode !== undefined ? { mode: meta.mode } : {}),
          ...(meta.cwd !== undefined ? { cwd: meta.cwd } : {}),
          ...(meta.worktree !== undefined ? {
            worktreePath: meta.worktree.path,
            worktreeBranch: meta.worktree.branch,
            worktreeRepoRoot: meta.worktree.repoRoot,
            worktreeBaseRef: meta.worktree.baseRef,
          } : {}),
          ...(taskId !== undefined ? { taskId } : {}),
        });
        // Its report is kept on this record. A fork that cannot be put on it is not started: what it found could not be read back as its own.
        if (recorded === false) throw new Error("the host could not write this fork's record, so the fork was not started. Nothing ran. Start it again when the host can write its files");
      }
      const seq = context.bus.sendFromUser(context.agent.id, promptText, {
        conversation,
        maxTextLength: promptText.length,
        ...(context.work ? { work: context.work } : {}),
        execution: {kind:"derived",source:"child",id:forkId ?? conversation}, ...childAdmission(scope, forkId ?? conversation),
        steerable: false,
        origin: "host:fork",
      });
      if (forkId !== undefined) context.pendingWork?.admitted(forkId, seq);
      await context.bus.runExclusive(context.agent.id, { conversation });
      // Asked before awaiting, as the pause is below: with neither, the read follows the turn with nothing in between.
      if (context.bus.cutOffUntil?.(context.agent.id, conversation) !== undefined) await holdThroughUrgent(context, conversation, () => forkId !== undefined && CANCELLED_FORKS.has(forkId));
      if (context.bus.pauseOf?.(context.agent.id) !== undefined) {
        await holdThroughPause(context, conversation, {
          cancelled: () => forkId !== undefined && CANCELLED_FORKS.has(forkId),
          held: pause => heldByPause(pause),
        });
      }
      if (forkId !== undefined && CANCELLED_FORKS.has(forkId)) {
        hows[index] = "aborted";
        result = `--- fork ${index + 1} (cancelled) ---\nStopped before completion.`;
        landed[index] = result;
        return result;
      }
      throwIfTurnFailed(context, conversation);
      const said = readChildAssistantText(context, conversation);
      const handoff = readHandoff(said);
      handoffs[index] = handoff.status;
      const known = forkId !== undefined ? context.pendingWork?.forks?.get(forkId) : undefined;
      const root = forkRoot(context, known), last = known?.steps.at(-1);
      const pendingStates = forkStatesFor(context.box, forkId, forkId !== undefined ? managedWorktreeForFork(context, forkId) : undefined, handoff.status, { doneWhen: known?.doneWhen ?? spec.doneWhen, brief: spec.brief });
      const { text: states, check } = typeof pendingStates === "string" ? { text: pendingStates, check: undefined } : await pendingStates;
      const wtStatus = forkId !== undefined ? await settleChildWorktree(context, forkId, handoff.status) : undefined;
      const verified = check && known?.steps.at(-1) === last ? { ...check, ...(root ? { root } : {}) } : undefined;
      if (forkId !== undefined) context.pendingWork?.forks?.reported(forkId, handoff.status, handoff.reason, new Date(), wtStatus, handoff.body, verified);
      const label =
        handoff.status === "done"
          ? ""
          : ` (${handoff.status}${handoff.reason !== undefined ? `: ${handoff.reason}` : ""})`;
      const wtLine = wtStatus !== undefined ? `\n[worktree ${wtStatus}]` : "";
      result = `--- fork ${index + 1}${label} ---\n${handoff.body.trim() === "" ? "(said nothing)" : handoff.body}${wtLine}${states}${fenceLine(context, forkId)}`;
    } catch (error) {
      if (forkId !== undefined && CANCELLED_FORKS.has(forkId)) {
        hows[index] = "aborted";
        result = `--- fork ${index + 1} (cancelled) ---\nStopped before completion.`;
        landed[index] = result;
        return result;
      }
      hows[index] = "failed";
      const wtStatus = forkId !== undefined ? await settleChildWorktree(context, forkId, "failed") : undefined;
      if (forkId !== undefined) {
        context.pendingWork?.forks?.reported(
          forkId,
          "failed",
          error instanceof Error ? error.message.slice(0, 200) : undefined,
          new Date(),
          wtStatus
        );
      }
      const wtLine = wtStatus !== undefined ? `\n[worktree ${wtStatus}]` : "";
      result = `--- fork ${index + 1} FAILED ---\n${failureText(context, conversation, error)}${wtLine}${fenceLine(context, forkId)}`;
    }
    if (forkId !== undefined) SEEN_STEERS.delete(forkId);
    landed[index] = result;
    return result;
  });

  if (background) {
    if (context.work) for (const [index, child] of children.entries()) if (refused[index] === undefined) context.bus.workAttention?.hold(context.work, child);
    for (const [index, run] of runs.entries()) {
      if (refused[index] !== undefined) continue;
      void run.then(async text => {
        const forkId = ids[index];
        const cancellation = forkId === undefined ? undefined : CANCELLED_FORKS.get(forkId);
        if (cancellation !== undefined) {
          await cancellation.settled;
          if (context.work) context.bus.workAttention?.release(context.work, children[index]!);
          if (cancellation.notifyParent) {
            // That it was cancelled is what it has to report; its row was settled by the cancelling.
            keepReport(context, { id: forkId, agentId: context.agent.id, parent, child: children[index]!, status: "cancelled" }, parentCancelledMessage(forkId), context.work, (kept, mark) =>
              context.bus.deliverSystem(context.agent.id, kept, parent, context.work, undefined, undefined, undefined, { routineRunId: context.routineRunId, ...mark }), undefined, () => {});
          }
          return;
        }
        if (context.work) context.bus.workAttention?.release(context.work, children[index]!);
        const status = hows[index] === "failed" ? "failed" : handoffs[index]!;
        const report = parentWakeMessage(forkId, status, text, false);
        keepReport(context, { id: forkId, agentId: context.agent.id, parent, child: children[index]!, status }, report, context.work, (kept, mark) => context.bus.deliverSystem(
          context.agent.id,
          kept,
          parent,
          context.work, undefined, undefined, context.caller?.userId, { orgReader: context.caller?.orgReader, personId: context.caller?.personId, routineRunId: context.routineRunId, ...mark }
        ));
      });
    }
    const idNote =
      ids.length > 0
        ? ` Fork IDs (for steer/cancel): ${ids.map((id, i) => `${id} (${specs[i]!.title ?? specs[i]!.brief.slice(0, 40)}${provisioned[i]!.worktree ? `, ${provisioned[i]!.worktree!.branch}` : ""})`).join(", ")}.`
        : "";
    return {
      text:
        `${backgroundForkStartText(specs.length, refusedIndices.length)}${idNote}${isolationRefusedNote(refusedIndices, refused)} ` +
        "Each reports here as a message when it lands. End your turn now with what the " +
        "person should hear — that you are on it, in your own words, not that you forked. " +
        `${ASYNC_CONTRACT} Do not keep writing about the delegated work either: ` +
        "each result is its own message, and that is when you fold it in.",
    };
  }

  const all = Promise.all(runs).then(() => "done" as const);
  let unsubscribe = (): void => {};
  const woken = new Promise<"steered">(resolve => {
    unsubscribe =
      typeof context.bus.onSteering === "function"
        ? context.bus.onSteering(context.agent.id, parent, () => resolve("steered"))
        : () => {};
  });
  let outcome: "done" | "steered" | Pause;
  try {
    outcome = await Promise.race([all, woken, paused]);
  } catch (error) {
    const notices = configurationNoticeCollectors.flatMap(collect => collect?.() ?? []);
    for (const notice of notices) context.bus.deliverSystem(context.agent.id, notice, parent, context.work);
    throw error;
  } finally {
    unsubscribe();
  }

  const commitFor = (indices: readonly number[]) =>
    indices.filter(index => ids[index] !== undefined && !CANCELLED_FORKS.has(ids[index]!) && refused[index] === undefined).map(index => ({ id: ids[index]!, how: hows[index]! }));

  if (outcome === "done") {
    const configurationNotices = configurationNoticeCollectors.flatMap(collect => collect?.() ?? []);
    const outcomes = specs.map((_, index) => (hows[index] === "failed" ? "failed" : handoffs[index] ?? "unstated"));
    const tally = (["done", "partial", "blocked", "unstated", "failed"] as const)
      .map(status => [status, outcomes.filter(h => h === status).length] as const)
      .filter(([, n]) => n > 0)
      .map(([status, n]) => `${n} ${status}`)
      .join(", ");
    const unfinished = outcomes
      .map((status, index) => [status, index + 1] as const)
      .filter(([status]) => status !== "done" && status !== "unstated");
    const unstated = outcomes.flatMap((status, index) => (status === "unstated" ? [`fork ${index + 1}`] : []));
    const verdict =
      unstated.length === 0
        ? ""
        : ` Returned without a verdict line: ${unstated.join(", ")} — read their findings below to judge whether each is done.`;
    const retry =
      unfinished.length === 0
        ? ""
        : ` Not finished: ${unfinished.map(([status, n]) => `fork ${n} (${status})`).join(", ")} — retry those once if they matter, and say which are still missing.`;
    return {
      text:
        `${specs.length} fork${specs.length === 1 ? "" : "s"} finished (${tally}).${retry}${verdict} Their findings ` +
        `are below; combining them is yours to do.\n\n${landed.join("\n\n")}` +
        (configurationNotices.length > 0 ? `\n\n${configurationNotices.join("\n\n")}` : ""),
      commit: commitFor(specs.map((_, index) => index)),
    };
  }

  const finished = specs.map((_, index) => index).filter(index => landed[index] !== undefined);
  const stillRunning = specs.map((_, index) => index).filter(index => landed[index] === undefined && refused[index] === undefined);
  const finishedResults = finished.map(index => {
    const notices = configurationNoticeCollectors[index]?.() ?? [];
    return notices.length > 0 ? `${landed[index]}\n\n${notices.join("\n\n")}` : landed[index]!;
  });
  const stillRunningNotices = stillRunning.flatMap(index => configurationNoticeCollectors[index]?.() ?? []);
  for (const index of stillRunning) {
    // From here it reports by message, and a restart picks it up rather than dropping it (INV-2644).
    if (ids[index] !== undefined) context.pendingWork?.detached(ids[index]!);
    void runs[index]?.then(text => {
      const forkId = ids[index];
      if (forkId !== undefined && CANCELLED_FORKS.has(forkId)) return;
      const status = hows[index] === "failed" ? "failed" : handoffs[index]!;
      const report = parentWakeMessage(forkId, status, text, outcome === "steered");
      keepReport(context, { id: forkId, agentId: context.agent.id, parent, child: children[index]!, status }, report, context.work, (kept, mark) => context.bus.deliverSystem(
        context.agent.id,
        kept,
        parent,
        context.work, undefined, undefined, context.caller?.userId, { orgReader: context.caller?.orgReader, personId: context.caller?.personId, routineRunId: context.routineRunId, ...mark }
      ));
    });
  }
  const cutShort = typeof outcome === "object"
    ? pausedJoinText(outcome, specs.length, finished.length, stillRunning)
    : `A new instruction arrived while ${specs.length} fork${specs.length === 1 ? "" : "s"} ` +
      `ran, so the join was cut short: ${finished.length} of ${specs.length} finished ` +
      `(below), and fork${stillRunning.length === 1 ? "" : "s"} ` +
      `${stillRunning.map(index => index + 1).join(", ")} ${stillRunning.length === 1 ? "is" : "are"} ` +
      "still running — each will arrive here as a message when it lands. The instruction " +
      "is in your next round; read it before deciding what to do with these.";
  return {
    text:
      cutShort +
      (stillRunningNotices.length > 0 ? `\n\n${stillRunningNotices.join("\n\n")}` : "") +
      (finishedResults.length > 0 ? `\n\n${finishedResults.join("\n\n")}` : ""),
    commit: commitFor(finished),
  };
}
