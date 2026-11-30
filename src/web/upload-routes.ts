/**
 * The page's two ways of putting a file in a sandbox:
 *
 * - `POST /api/upload?agent=&conversation=&name=` (INV-2492): a file given to an agent in its conversation from the composer —
 *   "+" → Upload a file…, a drop on the conversation, a paste. The body is the bytes, `Content-Type` their type. It goes where a
 *   phone's upload goes, by the same function (conversation-uploads.ts): the client names the file, never where it lands. Who
 *   may upload is who may message that agent (the page's `refused`, which asks whether the person may enter its sandbox), and
 *   the store asks again. The answer's `id` is sent with the message (`POST /api/prompt` `attachments`).
 * - `POST /api/file` (the screen panel's Files tab): a file put at a path in the installation's own work folder, by someone who
 *   may drive. Confined to the work folder.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { MAIN_CONVERSATION } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import { isForkChild } from "../host/pending-work.ts";
import { apiError } from "./api-error.ts";
import type { ChatAccess } from "./client-api/conversations.ts";
import { conversationIdOf } from "./client-api/conversations.ts";
import { UPLOAD_MAX_BYTES, acceptUpload, attachedUploads, withAttachments } from "./conversation-uploads.ts";
import { withinWork } from "./work-file-routes.ts";

const STATUS = { "upload-type-refused": 415, "upload-too-large": 413, "box-not-running": 503, "box-not-yours": 403 } as const;

export interface UploadRouteDeps {
  send: (res: ServerResponse, status: number, body: unknown) => void;
  readJson: () => Promise<Record<string, unknown>>;
  /** The page's check that the caller may drive (and, given an agent, enter its sandbox); it has answered when true. */
  refused: (agentId?: string) => boolean;
  has: (agentId: string) => boolean;
  /** Who is asking, as the roster names them; undefined for the installation's own credential. */
  personId: string | undefined;
  files: Pick<ChatAccess, "store" | "uploads">;
  /** The installation's own work folder and the client that reaches it (`POST /api/file`). */
  ownWork: () => { work: string; client: Pick<BoxClient, "uploadFile"> | undefined };
}

/** A body of bytes, at most `UPLOAD_MAX_BYTES`; undefined when it is more. */
async function readBytes(req: IncomingMessage): Promise<Buffer | undefined> {
  if (Number(req.headers["content-length"] ?? "0") > UPLOAD_MAX_BYTES) return undefined;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > UPLOAD_MAX_BYTES) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export async function uploadRoute(route: string, req: IncomingMessage, url: URL, res: ServerResponse, deps: UploadRouteDeps): Promise<boolean> {
  const { send } = deps;
  if (route === "POST /api/upload") {
    const agentId = url.searchParams.get("agent") ?? "", conversation = url.searchParams.get("conversation") || MAIN_CONVERSATION;
    if (!deps.has(agentId)) { send(res, 404, apiError("agent-unknown", { agent: agentId })); return true; }
    if (deps.refused(agentId)) return true;
    if (isForkChild(conversation)) { send(res, 409, apiError("fork-read-only")); return true; }
    const bytes = await readBytes(req);
    if (bytes === undefined) { req.resume(); send(res, 413, apiError("upload-too-large")); return true; }
    const type = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase() || "application/octet-stream";
    const record = await acceptUpload(deps.files, {
      agentId, conversation, conversationId: conversationIdOf(agentId, conversation), personId: deps.personId, name: url.searchParams.get("name") ?? "", type, bytes,
    });
    if ("refused" in record) { send(res, STATUS[record.refused], apiError(record.refused)); return true; }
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
      send(res, 200, await client.uploadFile(path, String(body.base64 ?? "")));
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
