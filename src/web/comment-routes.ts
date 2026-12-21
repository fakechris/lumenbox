/**
 * The page's door to anchored comments (INV-3346, docs/79 §13).
 *
 *   GET  /api/comments?task=&delivery=            the threads on a delivered file
 *   GET  /api/comments?agent=&conversation=&surface=   the threads on a card
 *   POST /api/comments            { target, anchor, text }      a new thread
 *   POST /api/comments/reply      { id, text }
 *   POST /api/comments/status     { id, status: "open" | "resolved" }
 *   POST /api/comments/send       { ids }                      to the agent whose work it is (comment-delivery.ts)
 *
 * Who may: whoever may read the work sees its threads; writing also needs more than a viewer's role; sending is the
 * sender's own message, so it needs what their message to that agent would. Out of reach reads as no such thing.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { CommentDelivery, anchorFits, mayComment, type CommentDeliveryDeps } from "../host/comment-delivery.ts";
import { commentText, parseAnchor, type CommentLedger, type CommentTarget, type CommentThread } from "../host/comments.ts";
import type { Task } from "../host/tasks.ts";
import { apiError } from "./api-error.ts";
import { sendMessage, type SendMessageDeps } from "./send-message.ts";

/** The installation's own credential, as `by` is written elsewhere on the board. */
export const INSTALLATION = "web";

/** A target as the page names it; undefined when it names nothing. */
function targetOf(raw: unknown, deps: Pick<CommentDeliveryDeps, "tasks" | "surfaces">): CommentTarget | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const t = raw as Record<string, unknown>;
  if (t.kind === "deliverable") {
    const taskId = String(t.taskId ?? ""), deliveryId = String(t.deliveryId ?? "");
    const file = deps.tasks?.get(taskId)?.deliverables?.find(item => item.id === deliveryId);
    return file ? { kind: "deliverable", taskId, deliveryId, name: file.name } : undefined;
  }
  if (t.kind === "surface") {
    const agentId = String(t.agentId ?? ""), conversation = String(t.conversation ?? ""), surfaceId = String(t.surfaceId ?? "");
    return deps.surfaces.get(agentId, conversation, surfaceId) ? { kind: "surface", agentId, conversation, surfaceId } : undefined;
  }
  return undefined;
}

/** A thread as the page draws it: authors by name. */
function view(thread: CommentThread, nameOf: (by: string) => string) {
  return { ...thread, entries: thread.entries.map(entry => ({ ...entry, name: nameOf(entry.by), agent: entry.by.startsWith("agent:") })),
    ...(thread.resolvedBy ? { resolvedName: nameOf(thread.resolvedBy) } : {}) };
}

export interface CommentRouteDeps {
  comments: CommentLedger;
  delivery: CommentDelivery;
  world: Pick<CommentDeliveryDeps, "tasks" | "surfaces" | "mayReadTask" | "mayDrive" | "nameOf">;
  /** Who is asking: a principal id, or the installation's own credential. */
  by: string;
  viewer: boolean;
  readJson: () => Promise<Record<string, unknown>>;
  send: (res: ServerResponse, status: number, body: unknown) => void;
}

export async function commentRoute(route: string, url: URL, _req: IncomingMessage, res: ServerResponse, deps: CommentRouteDeps): Promise<boolean> {
  if (!route.startsWith("GET /api/comments") && !route.startsWith("POST /api/comments")) return false;
  const { world, by } = deps, reach = (target: CommentTarget) => mayComment(world, target, by);
  const none = () => deps.send(res, 404, apiError("comment-unknown"));
  if (route === "GET /api/comments") {
    const q = url.searchParams, raw = q.has("task") ? { kind: "deliverable", taskId: q.get("task"), deliveryId: q.get("delivery") }
      : { kind: "surface", agentId: q.get("agent"), conversation: q.get("conversation"), surfaceId: q.get("surface") };
    const target = targetOf(raw, world);
    if (!target || !reach(target)) { none(); return true; }
    deps.send(res, 200, { threads: deps.comments.on(target).map(thread => view(thread, world.nameOf)) });
    return true;
  }
  if (!route.startsWith("POST ")) return false;
  if (deps.viewer) { deps.send(res, 403, apiError("role-needed", { need: "member", role: "viewer" })); return true; }
  const body = await deps.readJson();
  if (route === "POST /api/comments") {
    const target = targetOf(body.target, world);
    if (!target || !reach(target)) { none(); return true; }
    const anchor = parseAnchor(body.anchor), text = commentText(body.text);
    const misfit = typeof anchor === "string" ? anchor : anchorFits(world, target, anchor);
    if (misfit !== undefined || typeof anchor === "string") { deps.send(res, 400, apiError("comment-anchor", { reason: misfit ?? "" })); return true; }
    if (typeof text === "object") { deps.send(res, 400, apiError("comment-text", { reason: text.error })); return true; }
    const thread = deps.comments.open(target, anchor, by, text);
    deps.send(res, 200, { thread: view(thread, world.nameOf) });
    return true;
  }
  if (route === "POST /api/comments/send") {
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string").slice(0, 50) : [];
    const outcome = await deps.delivery.send(ids, by);
    if (outcome.outcome === "refused") { deps.send(res, outcome.status, apiError(outcome.error as never)); return true; }
    deps.send(res, 200, outcome);
    return true;
  }
  const id = String(body.id ?? ""), thread = deps.comments.get(id);
  if (!thread || !reach(thread.target)) { none(); return true; }
  if (route === "POST /api/comments/reply") {
    const text = commentText(body.text);
    if (typeof text === "object") { deps.send(res, 400, apiError("comment-text", { reason: text.error })); return true; }
    const after = deps.comments.reply(id, by, text)!;
    deps.send(res, 200, { thread: view(after, world.nameOf) });
    return true;
  }
  if (route === "POST /api/comments/status" && (body.status === "open" || body.status === "resolved")) {
    const after = deps.comments.setStatus(id, body.status, by)!;
    deps.send(res, 200, { thread: view(after, world.nameOf) });
    return true;
  }
  none();
  return true;
}

/** The delivery as the server wires it: a person's message goes the one way a person's message goes (send-message.ts). */
export function commentDeliveryFor(input: {
  comments: CommentLedger; tasks?: CommentDeliveryDeps["tasks"]; surfaces: CommentDeliveryDeps["surfaces"];
  agentName: (id: string) => string | undefined; personName: (id: string) => string | undefined; operatorName: string;
  reach: { mayDrive(agentId: string, principalId: string): boolean; mayReadTask(task: Task, principalId: string): boolean };
  sendDeps: SendMessageDeps; log: (line: string) => void; publicUrl: () => string | undefined;
}): CommentDelivery {
  const installation = (by: string) => by === INSTALLATION;
  return new CommentDelivery({
    comments: input.comments, ...(input.tasks ? { tasks: input.tasks } : {}), surfaces: input.surfaces, log: input.log, publicUrl: input.publicUrl,
    has: id => input.agentName(id) !== undefined,
    nameOf: by => by.startsWith("agent:") ? input.agentName(by.slice(6)) ?? by.slice(6) : installation(by) ? input.operatorName : input.personName(by) ?? by,
    mayDrive: (agentId, by) => installation(by) || input.reach.mayDrive(agentId, by),
    mayReadTask: (task, by) => installation(by) || input.reach.mayReadTask(task, by),
    submit: async ({ agentId, conversation, text, principal, messageId, chatLine, taskId }) => {
      const sent = await sendMessage(input.sendDeps, { agentId, conversation, text, messageId, chatLine, ...(taskId ? { taskBinding: { taskId, role: "executor" as const } } : {}),
        ...(installation(principal) ? {} : { userId: principal }) });
      return "refused" in sent ? { refused: sent.refused } : "failed" in sent ? { refused: "comment-send-failed" } : {};
    },
  });
}
