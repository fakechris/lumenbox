/**
 * A file a person gives an agent in a conversation: one home for what is taken, where it lands and what the agent is told,
 * whichever screen it came from — a phone (`POST /api/v1/uploads`, INV-2214) or the page's composer (`POST /api/upload`,
 * INV-2492).
 *
 * - What is taken: an image whose bytes are the type it names (at most 10 MB), a voice note or another file (at most
 *   `UPLOAD_MAX_BYTES`, 20 MB); at most `ATTACH_MAX` with one message. Checked here; the page checks the same before it sends.
 * - Where it lands: the conversation's `inbox` in the agent's sandbox, under a name the sender's name is made safe into and
 *   that never overwrites (chat-files.ts) — never a place the client names, never a sandbox the person may not enter.
 * - What the agent is told: each file's path, type and size, after the words, in the note a chat's files are named in
 *   (channels/drop-files.ts). Nothing is opened, run or read on the way: the bytes are the sender's, untrusted, and stay as sent.
 *
 * An upload is named by an id for 24 hours, in memory, for the person and conversation it was made in; a message names it.
 */

import { randomBytes } from "node:crypto";
import { handedFilesNote } from "../channels/drop-files.ts";
import type { ChatAccess, UploadRecord } from "./client-api/conversations.ts";
import { UPLOAD_MAX_BYTES } from "./client-api/schema.ts";

export const UPLOAD_TTL_MS = 24 * 60 * 60_000;
export const IMAGE_MAX = 10 * 1024 * 1024;
/** Files one message may carry. */
export const ATTACH_MAX = 10;
export { UPLOAD_MAX_BYTES };

/** The images taken, and the bytes each begins with: an image is what it says it is, or it is refused. */
const IMAGES: Record<string, (bytes: Buffer) => boolean> = {
  "image/png": bytes => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  "image/jpeg": bytes => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  "image/gif": bytes => bytes.subarray(0, 6).toString("latin1") === "GIF87a" || bytes.subarray(0, 6).toString("latin1") === "GIF89a",
  "image/webp": bytes => bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP",
  "image/heic": bytes => bytes.subarray(4, 8).toString("latin1") === "ftyp",
  "image/heif": bytes => bytes.subarray(4, 8).toString("latin1") === "ftyp",
};

/** What an upload is, by its `Content-Type`; undefined for what is not taken. */
export function uploadKindOf(type: string): UploadRecord["kind"] | undefined {
  if (type.startsWith("image/")) return IMAGES[type] !== undefined ? "image" : undefined;
  if (type.startsWith("audio/")) return "voice";
  return type.startsWith("application/") || type.startsWith("text/") ? "file" : undefined;
}

export type UploadRefusal = "upload-type-refused" | "upload-too-large" | "box-not-running" | "box-not-yours";

/** One file into a conversation: checked, stored where the conversation's files go, and recorded for the message that sends it. */
export async function acceptUpload(chat: Pick<ChatAccess, "store" | "uploads">, input: {
  agentId: string; conversation: string; conversationId: string; personId: string | undefined; name: string; type: string; bytes: Buffer;
}): Promise<UploadRecord | { refused: UploadRefusal }> {
  const { bytes, type } = input, kind = uploadKindOf(type);
  if (kind === undefined || (kind === "image" && !IMAGES[type]!(bytes))) return { refused: "upload-type-refused" };
  if (bytes.length > (kind === "image" ? IMAGE_MAX : UPLOAD_MAX_BYTES)) return { refused: "upload-too-large" };
  const stored = await chat.store(input.agentId, input.conversation, { name: input.name, base64: bytes.toString("base64") }, input.personId);
  if (stored === "no-box") return { refused: "box-not-running" };
  if (stored === "refused") return { refused: "box-not-yours" };
  const record: UploadRecord = {
    id: `up_${randomBytes(16).toString("hex")}`, personId: input.personId ?? "", conversationId: input.conversationId, name: stored.name, path: stored.path,
    mimeType: type, kind, sizeBytes: bytes.length, expiresAt: Date.now() + UPLOAD_TTL_MS,
  };
  chat.uploads.put(record);
  return record;
}

/** The uploads a message names: this person's, to this conversation, still named; or why not. */
export function attachedUploads(uploads: ChatAccess["uploads"], ids: unknown, personId: string, conversationId: string): UploadRecord[] | "too-many" | "unknown" {
  const list = ids === undefined || ids === null ? [] : ids;
  if (!Array.isArray(list) || list.length > ATTACH_MAX || list.some(id => typeof id !== "string")) return "too-many";
  const now = Date.now(), files = (list as string[]).map(id => uploads.get(id));
  if (files.some(file => file === undefined || file.personId !== personId || file.conversationId !== conversationId || file.expiresAt < now)) return "unknown";
  return files as UploadRecord[];
}

/** The words the agent receives: what was typed, then each file's path, type and size. */
export function withAttachments(text: string, files: readonly UploadRecord[]): string {
  return handedFilesNote(text, files.map(file => ({ path: file.path, mimeType: file.mimeType, sizeBytes: file.sizeBytes })));
}
