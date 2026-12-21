/**
 * The page's two ways of putting a file in a sandbox:
 *
 * - `POST /api/upload?agent=&conversation=&name=` (INV-2492): a file given to an agent in its conversation from the composer —
 *   "+" → Upload a file…, a drop on the conversation, a paste. The body is the bytes, `Content-Type` their type, any type, up to
 *   200 MB, streamed to disk and on into the sandbox (upload-spool.ts). It goes where a phone's upload goes, by the same
 *   function (conversation-uploads.ts): the client names the file, never where it lands. Who
 *   may upload is who may message that agent (the page's `refused`, which asks whether the person may enter its sandbox), and
 *   the store asks again. The answer's `id` is sent with the message (`POST /api/prompt` `attachments`).
 * - `POST /api/file` (the screen panel's Files tab): a file put at a path in the installation's own work folder, by someone who
 *   may drive. Confined to the work folder.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { MAIN_CONVERSATION } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import { isForkChild } from "../host/pending-work.ts";
import { apiError } from "./api-error.ts";
import type { ChatAccess } from "./client-api/conversations.ts";
import { conversationIdOf } from "./client-api/conversations.ts";
import { PAGE_FILE_MAX_BYTES, UPLOAD_SPOOL_BUDGET, acceptUpload, attachedUploads, withAttachments } from "./conversation-uploads.ts";
import { UploadSpool } from "./upload-spool.ts";
import { withinWork } from "./work-file-routes.ts";

const STATUS = {
  "upload-type-refused": 415, "upload-too-large": 413, "box-not-running": 503, "box-not-yours": 403, "box-needs-update": 409, "uploads-busy": 503, "upload-cancelled": 400,
} as const;

/** One spool per installation's home, made the first time a file is sent (upload-spool.ts). */
const spools = new Map<string, UploadSpool>();
function spoolOf(home: string, log: (line: string) => void): UploadSpool {
  const dir = join(home, "uploads");
  let spool = spools.get(dir);
  if (spool === undefined) { spool = new UploadSpool(dir, UPLOAD_SPOOL_BUDGET, log); spools.set(dir, spool); }
  return spool;
}

export interface UploadRouteDeps {
  audit: (agentId?: string, fileId?: string, complete?: boolean) => boolean;
  send: (res: ServerResponse, status: number, body: unknown) => void;
  readJson: () => Promise<Record<string, unknown>>;
  /** The page's check that the caller may drive (and, given an agent, enter its sandbox); it has answered when true. */
  refused: (agentId?: string) => boolean;
  has: (agentId: string) => boolean;
  /** Who is asking, as the roster names them; undefined for the installation's own credential. */
  personId: string | undefined;
  files: Pick<ChatAccess, "store" | "uploads">;
  /** This installation's home: the spool lives under it. */
  home: string;
  log: (line: string) => void;
  /** The installation's own work folder and the client that reaches it (`POST /api/file`). */
  ownWork: () => { work: string; client: Pick<BoxClient, "uploadFile"> | undefined };
}

export async function uploadRoute(route: string, req: IncomingMessage, url: URL, res: ServerResponse, deps: UploadRouteDeps): Promise<boolean> {
  const { send } = deps;
  if (route === "POST /api/upload") {
    const agentId = url.searchParams.get("agent") ?? "", conversation = url.searchParams.get("conversation") || MAIN_CONVERSATION;
    if (!deps.has(agentId)) { send(res, 404, apiError("agent-unknown", { agent: agentId })); return true; }
    if (deps.refused(agentId)) return true;
    if (isForkChild(conversation)) { send(res, 409, apiError("fork-read-only")); return true; }
    // Streamed to this installation's disk, cut at the cap, then into the sandbox in parts: never whole in memory (INV-2492).
    const spooled = await spoolOf(deps.home, deps.log).receive(req, PAGE_FILE_MAX_BYTES);
    if ("refused" in spooled) {
      // Cut mid-body: the rest is never read, so this connection ends with the answer rather than carrying another request.
      if (!req.complete) res.setHeader("connection", "close");
      if (!res.destroyed) send(res, STATUS[spooled.refused], apiError(spooled.refused));
      return true;
    }
    const type = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase() || "application/octet-stream";
    let record: Awaited<ReturnType<typeof acceptUpload>>;
    try {
      if (deps.audit(agentId)) return true;
      record = await acceptUpload(deps.files, {
        agentId, conversation, conversationId: conversationIdOf(agentId, conversation), personId: deps.personId, name: url.searchParams.get("name") ?? "", type, spooled,
      });
    } finally {
      spooled.release(); // in the sandbox now, or not going there: either way the host's copy goes
    }
    if ("refused" in record) { send(res, STATUS[record.refused], apiError(record.refused)); return true; }
    deps.audit(agentId, record.id, true);
    send(res, 200, { id: record.id, name: record.name, path: record.path, mimeType: record.mimeType, kind: record.kind, sizeBytes: record.sizeBytes });
    return true;
  }
  if (route === "POST /api/file") {
    // The other direction: a person hands the agent a document. Driving is required — a viewer
    // may read what the agents made and may not add to it.
    if (deps.refused()) return true;
    const body = await deps.readJson();
    const path = String(body.path ?? ""), { work, client } = deps.ownWork();
    if (!withinWork(path, work)) { send(res, 403, apiError("upload-outside-work", { dir: work })); return true; }
    if (!client) { send(res, 503, apiError("box-not-running")); return true; }
    try {
      if (deps.audit()) return true;
      const uploaded = await client.uploadFile(path, String(body.base64 ?? ""));
      deps.audit(undefined, undefined, true);
      send(res, 200, uploaded);
    } catch (error) {
      send(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }
  return false;
}

/**
 * What `POST /api/prompt` sends the agent: the words, and the files its `attachments` name — this person's uploads to this
 * conversation — in the note the agent reads (conversation-uploads.ts). A message with files and no words is a message.
 */
export function promptWithFiles(uploads: ChatAccess["uploads"], body: Record<string, unknown>, agentId: string, personId: string | undefined): string | "upload-unknown" | "attachments-too-many" {
  const conversation = typeof body.conversation === "string" && body.conversation !== "" ? body.conversation : MAIN_CONVERSATION;
  const files = attachedUploads(uploads, body.attachments, personId ?? "", conversationIdOf(agentId, conversation));
  if (files === "too-many") return "attachments-too-many";
  if (files === "unknown") return "upload-unknown";
  return withAttachments(String(body.text ?? ""), files);
}
