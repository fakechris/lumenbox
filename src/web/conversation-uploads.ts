/**
 * A file a person gives an agent in a conversation: one home for what is taken, where it lands and what the agent is told,
 * whichever screen it came from — a phone (`POST /api/v1/uploads`, INV-2214) or the page's composer (`POST /api/upload`,
 * INV-2492).
 *
 * - What is taken: a picture whose bytes are the type it names (at most 10 MB) — anything that claims to be a PNG, JPEG, GIF,
 *   WebP or HEIC picture and is not is refused. Otherwise, from the page, any file of any type up to `PAGE_FILE_MAX_BYTES`
 *   (200 MB: a Linux binary is commonly 30–100 MB), streamed to the host's disk and from there into the sandbox in parts,
 *   never whole in memory (upload-spool.ts, box-write.ts); from a phone, a voice note or an `application/`/`text/` file up to
 *   `UPLOAD_MAX_BYTES` (20 MB), as its contract says. At most `ATTACH_MAX` with one message. Checked here; the page checks the
 *   same before it sends. No type is refused for what it is: nothing the host receives is run, and a file lands in the sandbox
 *   not executable — the agent decides what to do with it there.
 * - Where it lands: the conversation's `inbox` in the agent's sandbox, under a name the sender's name is made safe into and
 *   that never overwrites (chat-files.ts) — never a place the client names, never a sandbox the person may not enter.
 * - What the agent is told: each file's path, type and size, after the words, in the note a chat's files are named in
 *   (channels/drop-files.ts). Nothing is opened, run or read on the way: the bytes are the sender's, untrusted, and stay as sent.
 *
 * An upload is named by an id for 24 hours, in memory, for the person and conversation it was made in; a message names it.
 */

import { randomBytes } from "node:crypto";
import { handedFilesNote } from "../channels/drop-files.ts";
import { SandboxNeedsUpdate } from "./box-write.ts";
import type { ChatAccess, UploadRecord } from "./client-api/conversations.ts";
import { UPLOAD_MAX_BYTES } from "./client-api/schema.ts";
import type { Spooled } from "./upload-spool.ts";

export const UPLOAD_TTL_MS = 24 * 60 * 60_000;
export const IMAGE_MAX = 10 * 1024 * 1024;
/** Files one message may carry. */
export const ATTACH_MAX = 10;
export { UPLOAD_MAX_BYTES };
/** The one place the page's file cap is set: any file a person gives an agent from the page, a picture excepted. */
export const PAGE_FILE_MAX_BYTES = 200 * 1024 * 1024;
/** What the uploads in flight may hold on this installation's disk at once (upload-spool.ts). */
export const UPLOAD_SPOOL_BUDGET = 1024 * 1024 * 1024;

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

export function imageMatches(type: string, bytes: Buffer): boolean {
  return Object.hasOwn(IMAGES, type) && IMAGES[type]!(bytes);
}

export type UploadRefusal = "upload-type-refused" | "upload-too-large" | "box-not-running" | "box-not-yours" | "box-needs-update";

/** What a page's upload is: a picture by its bytes, a voice note, or a file — any other type is a file too. */
function pageKindOf(type: string): UploadRecord["kind"] {
  if (IMAGES[type] !== undefined) return "image";
  return type.startsWith("audio/") ? "voice" : "file";
}

/**
 * One file into a conversation: checked, stored where the conversation's files go, and recorded for the message that sends
 * it. A phone's bytes are in memory (`bytes`, its 20 MB contract); the page's are spooled on disk (`spooled`), and its
 * spool file is the caller's to release.
 */
export async function acceptUpload(chat: Pick<ChatAccess, "store" | "uploads">, input: {
  agentId: string; conversation: string; conversationId: string; personId: string | undefined; name: string; type: string;
} & ({ bytes: Buffer } | { spooled: Spooled })): Promise<UploadRecord | { refused: UploadRefusal }> {
  const { type } = input, page = "spooled" in input;
  const size = page ? input.spooled.size : input.bytes.length, head = page ? input.spooled.head : input.bytes;
  const kind = page ? pageKindOf(type) : uploadKindOf(type);
  if (kind === undefined || (kind === "image" && !imageMatches(type, head))) return { refused: "upload-type-refused" };
  if (size > (kind === "image" ? IMAGE_MAX : page ? PAGE_FILE_MAX_BYTES : UPLOAD_MAX_BYTES)) return { refused: "upload-too-large" };
  const source = page ? { spooled: { path: input.spooled.path, size } } : { base64: input.bytes.toString("base64") };
  let stored: Awaited<ReturnType<ChatAccess["store"]>>;
  try {
    stored = await chat.store(input.agentId, input.conversation, { name: input.name, ...source }, input.personId);
  } catch (error) {
    if (error instanceof SandboxNeedsUpdate) return { refused: "box-needs-update" };
    throw error;
  }
  if (stored === "no-box") return { refused: "box-not-running" };
  if (stored === "refused") return { refused: "box-not-yours" };
  const record: UploadRecord = {
    id: `up_${randomBytes(16).toString("hex")}`, personId: input.personId ?? "", conversationId: input.conversationId, name: stored.name, path: stored.path,
    mimeType: type, kind, sizeBytes: size, expiresAt: Date.now() + UPLOAD_TTL_MS,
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
