/**
 * Downloading a task's deliverable (INV-1663): `GET /api/tasks/deliverable?task=t12&id=d2`; and a file an agent sent in a
 * conversation (INV-2770): `GET /api/sent-file?agent=a1&conversation=main&sha256=…&name=notes.txt`.
 *
 * The bytes come from the snapshot the host took when the agent delivered or sent the file, never from
 * the box: the box may have changed since, and what the page offers is what was handed over. Who may
 * download a deliverable is who may see the task on the board — the caller passes the same predicate the
 * board list uses, so the two cannot drift apart. A sent file is read as its agent is, and from the copy
 * `/api/v1/attachments` opens (task-deliverables.ts `readSent`), so the Mac and a phone open the same bytes.
 */

import type { ServerResponse } from "node:http";
import { inlineTypeOf, readSent, readSnapshot } from "../host/task-deliverables.ts";
import type { Task, TaskStore } from "../host/tasks.ts";
import { apiError } from "./api-error.ts";

export const DELIVERABLE_ROUTE = "GET /api/tasks/deliverable";
export const SENT_FILE_ROUTE = "GET /api/sent-file";

type Deps = {
  tasks: TaskStore | undefined;
  mayReadTask: (task: Task) => boolean;
  mayReadAgent: (agentId: string) => boolean;
  send: (res: ServerResponse, status: number, body: unknown) => void;
};

/** Handles the routes and answers true; false for any other route. */
export function deliverableRoute(route: string, url: URL, res: ServerResponse, deps: Deps): boolean {
  if (route === SENT_FILE_ROUTE) return sentFileRoute(url, res, deps);
  if (route !== DELIVERABLE_ROUTE) return false;
  const task = deps.tasks?.get(url.searchParams.get("task") ?? "");
  // Unknown and unreadable answer alike, so the route does not say which tasks exist.
  if (task === undefined || !deps.mayReadTask(task) || deps.tasks?.path == null) {
    deps.send(res, 404, apiError("task-none"));
    return true;
  }
  const item = (task.deliverables ?? []).find(entry => entry.id === url.searchParams.get("id"));
  const bytes = item === undefined ? undefined : readSnapshot(deps.tasks.path, task.id, item);
  if (item === undefined || bytes === undefined) {
    deps.send(res, 404, { error: item === undefined ? "No such deliverable." : "The deliverable's copy is missing or does not match its digest." });
    return true;
  }
  sendKept(res, url, item.name, item.sha256, bytes);
  return true;
}

/**
 * A file sent in a conversation, from its copy as sent. No copy (let go, removed, or lost) is `attachment-missing`, as it is to
 * a phone: never the sandbox's file now, which may not be what was sent. A conversation's copies are kept under its own name,
 * so a digest sent in another conversation opens nothing here.
 */
function sentFileRoute(url: URL, res: ServerResponse, deps: Deps): true {
  const [agent, conversation, sha256, name] = ["agent", "conversation", "sha256", "name"].map(key => url.searchParams.get(key) ?? "") as [string, string, string, string];
  if (agent === "" || !deps.mayReadAgent(agent)) {
    deps.send(res, 404, apiError("agent-unknown", { agent }));
    return true;
  }
  const bytes = deps.tasks?.path == null || !/^[0-9a-f]{64}$/.test(sha256) ? undefined : readSent(deps.tasks.path, agent, conversation || "main", sha256);
  if (bytes === undefined) {
    deps.send(res, 404, apiError("attachment-missing"));
    return true;
  }
  sendKept(res, url, name || "file", sha256, bytes);
  return true;
}

function sendKept(res: ServerResponse, url: URL, name: string, sha256: string, bytes: Buffer): void {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
  const inline = url.searchParams.get("inline") === "1" ? inlineTypeOf(name) : undefined;
  res.writeHead(200, {
    "content-type": inline ?? "application/octet-stream",
    "content-length": bytes.length,
    "content-disposition": `${inline !== undefined ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "x-content-type-options": "nosniff",
    "x-content-sha256": sha256,
    "cache-control": "no-store",
  });
  res.end(bytes);
}
