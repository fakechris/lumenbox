/**
 * Sending anchored comments to the agent whose work they are on (INV-3346, docs/79 §13).
 *
 * The recipient is read off the record, never guessed: a delivered file goes to its task's current assignee, in the
 * task's conversation; a card goes to the agent that drew it, in the conversation it was drawn in. A task's assignee
 * can change after a file was delivered (a reassignment keeps the task), so the message says who delivered the file when
 * that is somebody else. A task with nobody on it, or stopped, holds the comments: they wait, and go once somebody is on it, with
 * a first line saying why they waited and when they were sent. The wake is the task board's own change event, and a
 * restart sweeps what still waits.
 *
 * The sender is a person, and the message is theirs: it goes the way their own message would, with their identity, and
 * only when they may still drive that agent. A queued batch checks that again when it goes.
 */

import { createHash } from "node:crypto";
import { MAIN_CONVERSATION } from "../agents/registry.ts";
import { commentMessage, surfaceComponents, type CommentAnchor, type CommentLedger, type CommentTarget, type CommentThread } from "./comments.ts";
import type { SurfaceLedger } from "./show-ui.ts";
import { isLive, type Task, type TaskStore } from "./tasks.ts";

export interface CommentDeliveryDeps {
  comments: CommentLedger;
  tasks?: TaskStore;
  surfaces: SurfaceLedger;
  has(agentId: string): boolean;
  nameOf(by: string): string;
  mayReadTask(task: Task, principal: string): boolean;
  mayDrive(agentId: string, principal: string): boolean;
  /** A person's message into a conversation; resolves once it is queued for the agent, or with why it was not. */
  submit(input: { agentId: string; conversation: string; text: string; principal: string; messageId: string; taskId?: string; chatLine: string }): Promise<{ refused?: string }>;
  /** Where the page is, for the line an outside chat gets instead of the comments themselves. */
  publicUrl?: () => string | undefined;
  log(line: string): void;
  now?: () => Date;
}

export type SendOutcome =
  | { outcome: "sent"; agentId: string; conversation: string }
  | { outcome: "queued"; reason: string }
  | { outcome: "refused"; error: string; status: number };

/** What a target is, read off the record: the task and file, or the card. Undefined when it no longer exists. */
function resolveTarget(deps: CommentDeliveryDeps, target: CommentTarget) {
  if (target.kind === "deliverable") {
    const task = deps.tasks?.get(target.taskId), file = task?.deliverables?.find(item => item.id === target.deliveryId);
    return task && file ? { kind: "deliverable" as const, task, file } : undefined;
  }
  const card = deps.surfaces.get(target.agentId, target.conversation, target.surfaceId);
  return card ? { kind: "surface" as const, card } : undefined;
}

/** Whether this person may see and comment on a target. */
export function mayComment(deps: Pick<CommentDeliveryDeps, "tasks" | "surfaces" | "mayReadTask" | "mayDrive">, target: CommentTarget, principal: string): boolean {
  const found = resolveTarget(deps as CommentDeliveryDeps, target);
  if (!found) return false;
  return found.kind === "deliverable" ? deps.mayReadTask(found.task, principal) : deps.mayDrive(found.card.agentId, principal);
}

/** Whether an anchor fits its target: lines or a region on a file, a component the card defines on a card. */
export function anchorFits(deps: Pick<CommentDeliveryDeps, "tasks" | "surfaces">, target: CommentTarget, anchor: CommentAnchor): string | undefined {
  const found = resolveTarget(deps as CommentDeliveryDeps, target);
  if (!found) return "there is no such file or card";
  if (found.kind === "surface") {
    if (anchor.kind !== "component") return "a card's comment points at one of its components";
    const type = surfaceComponents(found.card.messages).get(anchor.componentId);
    if (type === undefined) return `the card has no component ${anchor.componentId}`;
    if (anchor.row !== undefined && type !== "Table") return "only a Table's comment names a row";
    return undefined;
  }
  if (anchor.kind === "component") return "a file's comment points at lines or a region";
  const picture = /\.(png|jpe?g|gif|webp)$/i.test(found.file.name), text = /\.(md|txt|csv|json|log)$/i.test(found.file.name);
  if (anchor.kind === "region" && !picture) return "a region is for a picture";
  if (anchor.kind === "lines" && !text) return "lines are for a text file";
  return undefined;
}

/** Who the comments go to now, or why nobody. */
function ownerOf(deps: CommentDeliveryDeps, target: CommentTarget): { agentId: string; conversation: string; task?: Task; deliveredBy?: string; what: string } | { none: string } | undefined {
  const found = resolveTarget(deps, target);
  if (!found) return undefined;
  if (found.kind === "surface") {
    const { card } = found;
    return deps.has(card.agentId) ? { agentId: card.agentId, conversation: card.conversation, what: card.title || card.surfaceId } : { none: "agent-gone" };
  }
  const { task, file } = found, assignee = task.assigneeId;
  // Stopped work keeps its last assignee on the record; the person stopped that agent, so a comment waits for the work to be taken up again.
  if (task.status === "dropped") return { none: "work-stopped" };
  if (assignee === undefined || !deps.has(assignee)) return { none: "no-assignee" };
  return { agentId: assignee, conversation: task.conversation ?? MAIN_CONVERSATION, task, what: file.name, ...(file.by !== undefined && file.by !== assignee ? { deliveredBy: file.by } : {}) };
}

export class CommentDelivery {
  private readonly sending = new Set<string>();
  private readonly now: () => Date;

  constructor(private readonly deps: CommentDeliveryDeps) {
    this.now = deps.now ?? (() => new Date());
    deps.tasks?.onChange(task => { void this.retry(task.id); });
  }

  /** A writer's name as the threads show it. */
  nameOf(by: string): string { return this.deps.nameOf(by); }

  /** Sends open threads on one thing, as one message from this person. */
  async send(ids: readonly string[], principal: string): Promise<SendOutcome> {
    const threads = ids.map(id => this.deps.comments.get(id));
    if (threads.length === 0 || threads.some(thread => thread === undefined)) return { outcome: "refused", error: "comment-unknown", status: 404 };
    const batch = threads as CommentThread[], target = batch[0]!.target;
    if (batch.some(thread => JSON.stringify(thread.target) !== JSON.stringify(target))) return { outcome: "refused", error: "comments-mixed", status: 400 };
    if (!mayComment(this.deps, target, principal)) return { outcome: "refused", error: "comment-unknown", status: 404 };
    if (batch.some(thread => thread.status !== "open")) return { outcome: "refused", error: "comment-resolved", status: 409 };
    const owner = ownerOf(this.deps, target);
    if (!owner) return { outcome: "refused", error: "comment-unknown", status: 404 };
    if ("none" in owner) {
      if (owner.none === "agent-gone") return { outcome: "refused", error: "comment-agent-gone", status: 409 };
      this.deps.comments.markQueued(batch.map(thread => thread.id), principal, owner.none, this.now());
      return { outcome: "queued", reason: owner.none };
    }
    if (!this.deps.mayDrive(owner.agentId, principal)) return { outcome: "refused", error: "box-not-yours", status: 403 };
    return this.deliver(batch, principal, owner, this.now().toISOString());
  }

  /** Sends what waits on this task, once it has somebody on it; the sender's right to reach that agent is checked again. */
  async retry(taskId: string): Promise<void> {
    const waiting = this.deps.comments.list(thread => thread.queued !== undefined && thread.status === "open" && thread.target.kind === "deliverable" && thread.target.taskId === taskId);
    const batches = new Map<string, CommentThread[]>();
    for (const thread of waiting) {
      const key = JSON.stringify([thread.target, thread.queued!.by, thread.queued!.at]);
      batches.set(key, [...(batches.get(key) ?? []), thread]);
    }
    for (const batch of batches.values()) {
      const first = batch[0]!, queued = first.queued!, owner = ownerOf(this.deps, first.target);
      if (!owner || "none" in owner) continue;
      if (!this.deps.mayDrive(owner.agentId, queued.by) || owner.task && !this.deps.mayReadTask(owner.task, queued.by)) {
        this.deps.log(`comments ${batch.map(t => t.id).join(",")} still wait: ${queued.by} may no longer reach ${owner.agentId}`);
        continue;
      }
      await this.deliver(batch, queued.by, owner, queued.at, queued.reason);
    }
  }

  /** Every task something waits on, once: after a restart nothing else would wake them. */
  async sweep(): Promise<void> {
    const tasks = new Set(this.deps.comments.list(thread => thread.queued !== undefined && thread.target.kind === "deliverable")
      .map(thread => (thread.target as { taskId: string }).taskId));
    for (const taskId of tasks) await this.retry(taskId);
  }

  private async deliver(batch: CommentThread[], principal: string, owner: { agentId: string; conversation: string; task?: Task; deliveredBy?: string; what: string },
    sentAt: string, waited?: string): Promise<SendOutcome> {
    const ids = batch.map(thread => thread.id);
    if (ids.some(id => this.sending.has(id))) return { outcome: "refused", error: "comment-sending", status: 409 };
    for (const id of ids) this.sending.add(id);
    try {
      const zh = /[\u3400-\u9fff]/.test(owner.what + batch.map(t => t.entries.map(e => e.text).join("")).join(""));
      const lines: string[] = [];
      if (waited) lines.push(zh ? `这些评论在 ${sentAt} 发出，当时${waited === "work-stopped" ? "这项工作已停下" : "这项工作没有负责的 agent"}，等到现在才送达。先确认要求是否仍然有效。`
        : `These were sent at ${sentAt}, when ${waited === "work-stopped" ? "this work was stopped" : "nobody was assigned to this work"}; they waited until now. Check they still stand before acting.`);
      if (owner.deliveredBy) lines.push(zh ? `这份文件由 ${this.deps.nameOf(`agent:${owner.deliveredBy}`)} 交付，现在由你负责。` : `${this.deps.nameOf(`agent:${owner.deliveredBy}`)} delivered this file; the work is yours now.`);
      const text = commentMessage({ threads: batch, what: owner.what, ...(owner.task ? { taskId: owner.task.id } : {}), from: this.deps.nameOf(principal), sentAt,
        ...(lines.length ? { because: lines.join("\n") } : {}), nameOf: this.deps.nameOf });
      // The same batch sent again (a restart between admission and the record) is the same message, which admission takes once.
      const messageId = "comments-" + createHash("sha256").update(JSON.stringify([ids, principal, sentAt])).digest("hex").slice(0, 24);
      // An outside chat is not where an anchor can be read: it is told how many, from whom, and where the page is.
      const url = this.deps.publicUrl?.()?.trim(), from = this.deps.nameOf(principal);
      const chatLine = zh ? `〔控制台〕${from} 对《${owner.what}》留了 ${batch.length} 条评论待处理${url ? `，在网页上查看：${url}` : "，请在网页上查看"}`
        : `[console] ${from} left ${batch.length} comment${batch.length === 1 ? "" : "s"} on "${owner.what}" to handle${url ? `; read them on the page: ${url}` : "; read them on the page"}`;
      const result = await this.deps.submit({ agentId: owner.agentId, conversation: owner.conversation, text, principal, messageId, chatLine,
        // Feedback on live work continues it; on ended work it is a new message, and the agent decides whether to reopen.
        ...(owner.task && isLive(owner.task.status) ? { taskId: owner.task.id } : {}) });
      if (result.refused) return { outcome: "refused", error: result.refused, status: 409 };
      this.deps.comments.markSent(ids, principal, { agentId: owner.agentId, conversation: owner.conversation }, this.now());
      return { outcome: "sent", agentId: owner.agentId, conversation: owner.conversation };
    } finally { for (const id of ids) this.sending.delete(id); }
  }
}
