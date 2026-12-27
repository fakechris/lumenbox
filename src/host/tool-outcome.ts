import { createHash } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { BoxError } from "../box/client.ts";
import type { Outcome } from "../protocol/index.ts";
import type { CommitHow } from "./pending-work.ts";
import type { ToolEffect } from "./mcp.ts";
import { egressDeniedBlock, type NetworkEventLog } from "../egress/events.ts";

export function decorateToolOutcome(outcome: ToolOutcome, id: string, network: Pick<NetworkEventLog, "query"> | undefined, vision: boolean | undefined): ToolOutcome {
  try {
    const refused = network && egressDeniedBlock(network.query({ toolUse: id, refused: true, limit: 1000 }).events);
    if (refused !== undefined) outcome = { ...outcome, text: `${outcome.text}\n\n${refused}` };
  } catch {
    // The relay ledger must never decide a tool result.
  }
  if (vision !== false || !outcome.images?.length) return outcome;
  const { images: _unseen, ...rest } = outcome;
  return { ...rest, text: `${outcome.text}\n[an image was attached, but this model cannot see images]` };
}

export interface ToolOutcome {
  resultRead?: import("./model-links.ts").ResultRead;
  pendingJob?: import("../protocol/index.ts").JobStartedResult;
  snapshotId?: string; url?: string; sent?: boolean; navigated?: boolean; // browser batch step evidence
  /** Explicit disposition on the last successful whole-plan write. */
  nextStep?: "continue" | "stop";
  /** Process status before rendering output. Never parse console text for progress. */
  processStatus?: number | "timeout" | "running" | "unknown";
  text: string;
  skillPreview?: string;
  routineReceipt?: { slug: string; boxId?: string; registered?: boolean; destination?: string };
  /** Acknowledge the result only after its transcript entry is durable. */
  afterPersist?: () => Promise<void>;
  /** Structured execution outcome, separate from business verification. */
  delivery?: import("../protocol/index.ts").Delivery;
  outcome?: Outcome; unavailable?: string; // host preflight failed before dispatch; never inferred from an uncertain write
  /**
   * Fork ledger ids to commit once this result is durably in the parent's transcript
   * (docs/32 §1). Written by the turn engine after the results entry is appended — the tool
   * cannot know that moment, and committing before it is the review's finding #5.
   */
  commit?: { id: string; how: CommitHow }[];
  /** base64 image payloads to attach to the tool result. */
  images?: { mediaType: "image/webp" | "image/png" | "image/jpeg" | "image/gif"; data: string }[];
  isError?: boolean;
  /**
   * What the transcript stores instead of `text`, when the two must differ.
   *
   * The model sees `text`; the durable record sees this. Exactly one tool uses it, and
   * the reason is the only reason worth having: `RunOnHost` is told which vault secrets a
   * command was given, so for those calls the harness *knows* the output may contain a
   * credential — no pattern, no guess, no model judgement (docs/15). Every other approach
   * to keeping secrets out of the record is a suspicion applied everywhere; this is
   * certainty applied in one place.
   *
   * It is not containment from the model, which nothing achieves: the model read the
   * output and can restate it. It is containment from the *record*, which is what R7 is
   * about.
   */
  recordAs?: string;
  /**
   * The approval this call is waiting on, when the policy gate put it in front of a person
   * instead of running it (INV-774). The step ledger records it, so a restart parks the
   * turn on the person's answer rather than answering the call `outcome_unknown`.
   */
  approval?: { id: string };
  /**
   * What the result asked the harness to do (INV-861), and which prefixed tool asked — the
   * turn applies them through effects.ts after the call, never inside a fork.
   */
  effects?: ToolEffect[];
  effectsFrom?: string;
}

export async function commitToolResults(results: Pick<ToolOutcome, "commit" | "afterPersist">[],
  ledger?: Pick<import("./pending-work.ts").PendingWork, "commit">): Promise<void> {
  const entries = results.flatMap(result => result.commit ?? []);
  if (entries.length) ledger?.commit(entries);
  for (const { afterPersist } of results) {
    if (!afterPersist) continue;
    // Withdrawal is idempotent. A failed disk write leaves the receipt available for replay.
    try {
      await afterPersist();
    } catch (error) {
      console.warn("Retrying job result acknowledgement:", error);
      try { await afterPersist(); }
      catch (retryError) { console.warn("Job result acknowledgement still pending:", retryError); }
    }
  }
}

/**
 * What a thrown box error means for the tool's verdict, or undefined when it is not a
 * box error at all and should propagate as the bug it is.
 *
 * A 403 is the desktop-ownership refusal (`DisplayOwnershipError` on the box side): the
 * call will be refused again. A timeout, a crash, or an unreachable box are all the same
 * fact for the model — the request may have run before the answer was lost.
 */
export function boxErrorOutcome(error: unknown): Outcome | undefined {
  if (!(error instanceof BoxError)) return undefined;
  if (error.status === 403 || error.status === 409 || error.status === 423 || error.status === 428 || error.kind === "refused") return "refused";
  if (error.kind === "timeout" || error.kind === "crashed" || error.kind === "unreachable") {
    return "unknown";
  }
  if (error.status !== undefined && error.status >= 500) return "unknown";
  return "failed";
}

export function toolResultBlock(
  toolUseId: string,
  outcome: ToolOutcome
): Anthropic.ToolResultBlockParam {
  const content: Anthropic.ToolResultBlockParam["content"] = [
    { type: "text", text: outcome.text },
  ];

  for (const image of outcome.images ?? []) {
    content.push({
      type: "image",
      source: { type: "base64", media_type: image.mediaType, data: image.data },
    });
  }

  return {
    type: "tool_result",
    tool_use_id: toolUseId,
    content,
    is_error: outcome.isError,
  };
}

/** Project only unresolved actions in this turn. Never retain raw arguments in a notice. */
export class ExecutionNotice {
  // Failed follow-up registration matters even when the model drops its promise.
  // Track by task, so a corrected date clears that task only. Do not store the note or date.
  private readonly rejectedDates = new Set<string>();
  private actions = new Map<string, { tool: string; state: "approval" | "refused" | "unknown" }>();
  get blocked(): boolean { return this.actions.size > 0; }
  record(tool: string, input: unknown, result: ToolOutcome): void {
    if (tool === "Tasks" && input && typeof input === "object" && "action" in input && input.action === "update" &&
        "id" in input && typeof input.id === "string" && "due" in input && typeof input.due === "string" && input.due.trim()) {
      const id = createHash("sha256").update(input.id).digest("hex");
      if (result.isError && !result.approval) this.rejectedDates.add(id);
      else if (!result.isError && !result.approval) this.rejectedDates.delete(id);
    }
    const key = createHash("sha256").update(JSON.stringify([tool, input])).digest("hex");
    const state = result.approval ? "approval" : result.outcome;
    if (state === "approval" || state === "refused" || state === "unknown") this.actions.set(key, { tool, state });
    else if (!result.isError) this.actions.delete(key);
  }
  /** The model text has already streamed. Only the host status is new. */
  suffix(waiting: boolean, chinese: boolean, incomplete?: string): string {
    const date = this.rejectedDates.size ? (chinese ? "任务日期更新失败，不能据此确认已安排复查。" : "The task date update failed. It does not confirm a follow-up.") : undefined;
    const details = [incomplete, date, this.actionStatus(waiting, chinese)].filter(Boolean);
    return details.length ? `\n\nLumenBox · ${details.join(" ")}` : "";
  }
  private actionStatus(waiting: boolean, chinese: boolean) {
    if (!this.blocked) return;
    const actions = [...this.actions.values()];
    if (!waiting && !actions.some(a => a.state === "approval")) return;
    const labels = chinese ? { approval: "待审批", refused: "未获准执行", unknown: "执行结果未知" }
      : { approval: "awaiting approval", refused: "refused", unknown: "outcome unknown" };
    const summary = [...new Set(actions.map(a => a.tool + " (" + labels[a.state] + ")"))].join(", ");
    return summary + (waiting ? (chinese ? "。正在等待你的答复。" : ". Waiting for your response.") : "");
  }
}
