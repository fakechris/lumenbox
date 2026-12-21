/**
 * The Comments tool (INV-3346): the agent's side of an anchored comment. It lists the open threads on its own work — the
 * files on tasks it is assigned or delivered, the cards it drew — answers one, and resolves one once it has changed what
 * the comment points at. A person reads the answer in the thread, where they left the comment.
 */

import { outcomeLine } from "../protocol/index.ts";
import { agentAuthor, anchorWords, commentText, type CommentLedger, type CommentThread } from "./comments.ts";
import type { TaskStore } from "./tasks.ts";

export const COMMENTS_TOOL = "Comments";

/** What the tool reads from the turn. */
export interface CommentsContext { comments?: CommentLedger }

export function withCommentsTool(tools: { name: string; input_schema: unknown }[]): void {
  tools.push({
    name: COMMENTS_TOOL,
    description: "Comments people left on your delivered files and cards, each pointing at one place. list: the open ones on your work. " +
      "reply: answer one. resolve: close one after changing what it points at, with a line on what changed.",
    input_schema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "reply", "resolve"] },
        id: { type: "string", description: "The comment's id, e.g. c-1a2b3c4d." },
        text: { type: "string", description: "reply: your answer; resolve: what you changed (optional)." },
      },
      required: ["action"],
    },
  } as never);
}

/** Whether a thread is on this agent's work: a file on a task it is assigned or delivered, or a card it drew. */
function mine(thread: CommentThread, agentId: string, tasks: TaskStore | undefined): boolean {
  if (thread.target.kind === "surface") return thread.target.agentId === agentId;
  const { taskId, deliveryId } = thread.target, task = tasks?.get(taskId);
  return task !== undefined && (task.assigneeId === agentId || task.deliverables?.find(item => item.id === deliveryId)?.by === agentId);
}

function where(thread: CommentThread): string {
  const on = thread.target.kind === "deliverable" ? `${thread.target.name} (task ${thread.target.taskId})` : `card ${thread.target.surfaceId}`;
  return `${on} · ${anchorWords(thread.anchor, false)}`;
}

export function commentsTool(context: CommentsContext & { agent: { id: string }; tasks?: TaskStore }, input: Record<string, unknown>): { text: string; isError?: boolean } {
  const ledger = context.comments;
  if (ledger === undefined) return { text: outcomeLine("refused", "there are no comments here"), isError: true };
  const action = String(input.action ?? ""), agentId = context.agent.id;
  if (action === "list") {
    const open = ledger.list(thread => thread.status === "open" && mine(thread, agentId, context.tasks));
    if (open.length === 0) return { text: `${outcomeLine("ok")} No open comments on your work.` };
    return { text: [outcomeLine("ok"), ...open.map(thread => {
      const quote = thread.anchor.kind !== "region" && thread.anchor.quote ? ` · quote ${JSON.stringify(thread.anchor.quote)}` : "";
      return `- ${thread.id} · ${where(thread)}${quote}\n${thread.entries.map(entry => `   ${entry.by}: ${entry.text}`).join("\n")}`;
    })].join("\n") };
  }
  if (action !== "reply" && action !== "resolve") return { text: outcomeLine("refused", "action is list, reply or resolve"), isError: true };
  const id = String(input.id ?? "").trim(), thread = ledger.get(id);
  if (!thread || !mine(thread, agentId, context.tasks)) return { text: outcomeLine("refused", `there is no comment ${id} on your work; list them first`), isError: true };
  const text = input.text === undefined || input.text === "" ? undefined : commentText(input.text);
  if (typeof text === "object") return { text: outcomeLine("refused", text.error), isError: true };
  if (action === "reply") {
    if (text === undefined) return { text: outcomeLine("refused", "reply needs text"), isError: true };
    ledger.reply(id, agentAuthor(agentId), text);
    return { text: `${outcomeLine("ok")} Answered ${id}; the person reads it in the thread.` };
  }
  if (thread.status === "resolved") return { text: `${outcomeLine("ok")} ${id} was already resolved.` };
  if (text !== undefined) ledger.reply(id, agentAuthor(agentId), text);
  ledger.setStatus(id, "resolved", agentAuthor(agentId));
  return { text: `${outcomeLine("ok")} Resolved ${id}. The person can reopen it.` };
}
