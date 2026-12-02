/**
 * The Fork tool: implicit parallel worker sessions with verbatim forwarded context,
 * mid-run steering, targeted cancellation, and durable ledger settlement (INV-2603, docs/116).
 */

import { MAIN_CONVERSATION } from "../agents/registry.ts";
import { formatForkPrompt, type Handoff, parseForkSpecs, readHandoff } from "./fork-handoff.ts";
import { type CommitHow, forkTag } from "./pending-work.ts";
import type { ToolOutcome } from "./tool-outcome.ts";
import { FORK_PREFIX, MAX_FORKS, SILENCE_TOOL, type ToolContext } from "./tools.ts";

/** Fork ids explicitly cancelled before completion so late callbacks do not overwrite `aborted`. */
const CANCELLED_FORKS = new Set<string>();
/** Recent `(forkId, normalized message)` steers for idempotent deduplication (docs/81). */
const SEEN_STEERS = new Map<string, Set<string>>();

function rememberCancelled(id: string): void {
  CANCELLED_FORKS.add(id);
  if (CANCELLED_FORKS.size > 1000) {
    const oldest = CANCELLED_FORKS.values().next().value;
    if (oldest !== undefined) CANCELLED_FORKS.delete(oldest);
  }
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
): { id: string; child: string; parent: string; status?: string } | undefined {
  const ref = forkRef.trim();
  if (ref === "") return undefined;
  const fromEvents =
    context.pendingWork?.forks?.get(ref) ??
    context.pendingWork?.forks?.byChildConversation(context.agent.id, ref);
  if (fromEvents !== undefined && fromEvents.agentId === context.agent.id && (parent === undefined || fromEvents.parent === parent)) {
    return { id: fromEvents.id, child: fromEvents.child, parent: fromEvents.parent, status: fromEvents.status };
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

/**
 * Cancels one fork child by its ledger id (`pw-…`) or child conversation (`fork/…`), used both
 * by `Fork({ action: "cancel" })` and by the web UI's Stop button (Stage 2).
 */
export function cancelForkById(
  deps: Pick<ToolContext, "agent" | "bus" | "pendingWork" | "work">,
  forkRef: string,
  reason = "cancelled by parent",
  parent?: string
): { ok: true; id: string; child: string } | { ok: false; error: string } {
  const target = resolveForkTarget(deps, forkRef, parent);
  if (target === undefined) return { ok: false, error: `No fork matching "${forkRef}" was found.` };
  if (target.status !== undefined && target.status !== "running" && target.status !== "waiting") {
    return { ok: false, error: `${target.id} is already ${target.status}.` };
  }
  rememberCancelled(target.id);
  SEEN_STEERS.delete(target.id);
  const cancelledReason = reason.trim() || "cancelled by parent";
  deps.bus.cancelConversation?.(deps.agent.id, target.child);
  if (deps.work) deps.bus.workAttention?.release(deps.work, target.child);
  deps.pendingWork?.forks?.cancelled(target.id, cancelledReason);
  deps.pendingWork?.commit([{ id: target.id, how: "aborted", why: cancelledReason }]);
  return { ok: true, id: target.id, child: target.child };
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
      return { text: 'Fork steer needs both `fork_id` and `message`.', isError: true };
    }
    const target = resolveForkTarget(context, forkId, parent);
    if (target === undefined) {
      return { text: `No fork matching "${forkId}" exists in this conversation.`, isError: true };
    }
    if (target.status !== undefined && target.status !== "running" && target.status !== "waiting") {
      return { text: `${target.id}: this fork has already finished (${target.status}); fold its report instead of steering.` };
    }
    if (!recordSteerSeen(target.id, message)) {
      return { text: `${target.id}: that steer was already delivered; not sent twice.` };
    }
    const verdict = context.bus.steerConversation?.(context.agent.id, target.child, message, context.work) ?? "idle";
    if (verdict === "idle") {
      SEEN_STEERS.get(target.id)?.delete(message.replace(/\s+/g, " ").trim());
      return { text: `${target.id}: this fork is no longer running; fold its report instead of steering.` };
    }
    context.pendingWork?.forks?.steered(target.id, message);
    return { text: `${target.id}: steer delivered into the running fork.` };
  }

  if (action === "cancel") {
    const forkId = String(input.fork_id ?? input.id ?? "").trim();
    if (forkId === "") return { text: "Fork cancel needs `fork_id`.", isError: true };
    const reason = typeof input.reason === "string" ? input.reason.trim() : "cancelled by parent";
    const stopped = cancelForkById(context, forkId, reason || "cancelled by parent", parent);
    if (!stopped.ok) return { text: stopped.error, isError: true };
    return { text: `${stopped.id}: cancelled and recorded as aborted.` };
  }

  if (action !== "spawn") {
    return { text: `Unknown Fork action "${action}". Use "spawn", "steer", or "cancel".`, isError: true };
  }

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
            ...(context.taskBinding ? { data: { taskBinding: context.taskBinding } } : {}),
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

  const landed: (string | undefined)[] = specs.map(() => undefined);
  const hows: CommitHow[] = specs.map(() => "done");
  const handoffs: Handoff["status"][] = specs.map(() => "unstated");
  const runs = specs.map(async (spec, index) => {
    const conversation = children[index]!;
    const forkId = ids[index];
    const promptText = formatForkPrompt(spec, forwardedRequest, context.agent.profile.name);
    let result: string;
    try {
      const seq = context.bus.sendFromUser(context.agent.id, promptText, {
        conversation,
        ...(context.work ? { work: context.work } : {}),
        ...(context.taskBinding && context.turnId && context.workId && forkId
          ? {
              taskBinding: {
                taskId: context.taskBinding.taskId,
                role: "child" as const,
                ...(context.taskBinding.progressAdmission
                  ? { progressAdmission: { ...context.taskBinding.progressAdmission, kind: "child" as const } }
                  : {}),
                parent: { conversation: parent, turnId: context.turnId, workId: context.workId, forkId },
              },
            }
          : {}),
        steerable: false,
        origin: "host:fork",
      });
      if (forkId !== undefined) {
        context.pendingWork?.admitted(forkId, seq);
        const taskId = context.taskBinding?.taskId;
        context.pendingWork?.forks?.spawned({
          id: forkId,
          agentId: context.agent.id,
          parent,
          child: conversation,
          brief: spec.brief,
          ...(spec.title !== undefined ? { title: spec.title } : {}),
          ...(spec.structured ? { scope: spec.scope } : {}),
          ...(spec.doNotTouch !== undefined ? { doNotTouch: spec.doNotTouch } : {}),
          ...(spec.doneWhen !== undefined ? { doneWhen: spec.doneWhen } : {}),
          ...(forwardedRequest !== undefined ? { forwardedRequest } : {}),
          ...(taskId !== undefined ? { taskId } : {}),
        });
      }
      await context.bus.runExclusive(context.agent.id, { conversation });
      if (forkId !== undefined && CANCELLED_FORKS.has(forkId)) {
        hows[index] = "aborted";
        result = `--- fork ${index + 1} (cancelled) ---\nStopped before completion.`;
        landed[index] = result;
        return result;
      }
      const said = context.registry
        .readTranscript(context.agent.id, conversation)
        .filter(
          (entry): entry is { role: string; text: string; kind?: string } =>
            (entry as { role?: string }).role === "assistant" &&
            (entry as { kind?: string }).kind === undefined &&
            typeof (entry as { text?: string }).text === "string"
        )
        .map(entry => entry.text)
        .join("\n\n");
      const handoff = readHandoff(said);
      handoffs[index] = handoff.status;
      if (forkId !== undefined) context.pendingWork?.forks?.reported(forkId, handoff.status, handoff.reason);
      const label =
        handoff.status === "done"
          ? ""
          : ` (${handoff.status}${handoff.reason !== undefined ? `: ${handoff.reason}` : ""})`;
      result = `--- fork ${index + 1}${label} ---\n${handoff.body.trim() === "" ? "(said nothing)" : handoff.body}`;
    } catch (error) {
      if (forkId !== undefined && CANCELLED_FORKS.has(forkId)) {
        hows[index] = "aborted";
        result = `--- fork ${index + 1} (cancelled) ---\nStopped before completion.`;
        landed[index] = result;
        return result;
      }
      hows[index] = "failed";
      if (forkId !== undefined) {
        context.pendingWork?.forks?.reported(forkId, "failed", error instanceof Error ? error.message.slice(0, 200) : undefined);
      }
      result = `--- fork ${index + 1} FAILED ---\n${error instanceof Error ? error.message : String(error)}`;
    }
    if (forkId !== undefined) SEEN_STEERS.delete(forkId);
    landed[index] = result;
    return result;
  });

  if (input.background === true) {
    if (context.work) for (const child of children) context.bus.workAttention?.hold(context.work, child);
    for (const [index, run] of runs.entries()) {
      void run.then(text => {
        const forkId = ids[index];
        if (forkId !== undefined && CANCELLED_FORKS.has(forkId)) return;
        const tag = forkId !== undefined ? `${forkTag(forkId)} ` : "";
        const seq = context.bus.deliverSystem(
          context.agent.id,
          `${tag}A fork you started has finished. Fold it into what you tell the person; ` +
            `they never heard of the fork. If it changes nothing you need to say, call ` +
            `${SILENCE_TOOL} with the reason.\n\n${text}`,
          parent,
          context.work
        );
        if (context.work) context.bus.workAttention?.release(context.work, children[index]!);
        if (forkId !== undefined && (seq !== undefined || context.bus.inboxless)) {
          context.pendingWork?.commit([{ id: forkId, how: hows[index]! === "failed" ? "failed" : "late" }]);
        }
      });
    }
    const idNote =
      ids.length > 0
        ? ` Fork IDs (for steer/cancel if the person changes scope): ${ids.map((id, i) => `${id} (${specs[i]!.title ?? specs[i]!.brief.slice(0, 40)})`).join(", ")}.`
        : "";
    return {
      text:
        `Started ${specs.length} fork${specs.length === 1 ? "" : "s"} in the background.${idNote} ` +
        "Each reports here as a message when it lands. End your turn now with what the " +
        "person should hear — that you are on it, in your own words, not that you forked. " +
        "Until a fork's result arrives there is nothing more for you to do about it: do not " +
        "check on the forks' progress, do not predict or invent what they will find, do not " +
        "estimate how long they will take, and do not keep writing about the delegated work. " +
        "Each result reaches you as its own message, and that is when you fold it in.",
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
  const outcome = await Promise.race([all, woken]);
  unsubscribe();

  const commitFor = (indices: readonly number[]) =>
    indices.filter(index => ids[index] !== undefined && !CANCELLED_FORKS.has(ids[index]!)).map(index => ({ id: ids[index]!, how: hows[index]! }));

  if (outcome === "done") {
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
        `are below; combining them is yours to do.\n\n${landed.join("\n\n")}`,
      commit: commitFor(specs.map((_, index) => index)),
    };
  }

  const finished = specs.map((_, index) => index).filter(index => landed[index] !== undefined);
  const stillRunning = specs.map((_, index) => index).filter(index => landed[index] === undefined);
  for (const index of stillRunning) {
    void runs[index]?.then(text => {
      const forkId = ids[index];
      if (forkId !== undefined && CANCELLED_FORKS.has(forkId)) return;
      const tag = forkId !== undefined ? `${forkTag(forkId)} ` : "";
      const seq = context.bus.deliverSystem(
        context.agent.id,
        `${tag}A fork you were waiting on when a new instruction arrived has finished. ` +
          `Fold it into what you already reported if it still matters; if it does not, call ` +
          `${SILENCE_TOOL} with the reason.\n\n${text}`,
        parent,
        context.work
      );
      if (forkId !== undefined && (seq !== undefined || context.bus.inboxless)) {
        context.pendingWork?.commit([{ id: forkId, how: "late" }]);
      }
    });
  }
  return {
    text:
      `A new instruction arrived while ${specs.length} fork${specs.length === 1 ? "" : "s"} ` +
      `ran, so the join was cut short: ${finished.length} of ${specs.length} finished ` +
      `(below), and fork${stillRunning.length === 1 ? "" : "s"} ` +
      `${stillRunning.map(index => index + 1).join(", ")} ${stillRunning.length === 1 ? "is" : "are"} ` +
      "still running — each will arrive here as a message when it lands. The instruction " +
      "is in your next round; read it before deciding what to do with these." +
      (finished.length > 0 ? `\n\n${finished.map(index => landed[index]!).join("\n\n")}` : ""),
    commit: commitFor(finished),
  };
}
