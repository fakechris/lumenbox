import { createHash } from "node:crypto";
import { conversationIdFor } from "../../agents/registry.ts";
import { handedFilesIn } from "../../channels/drop-files.ts";
import { chatFilesRoot } from "../../host/prompt.ts";
import { inlineTypeOf } from "../../host/task-deliverables.ts";
import { safeFileName } from "../chat-files.ts";
import { IMAGE_MAX, imageMatches } from "../conversation-uploads.ts";
import type { DisplayEntry } from "../transcript.ts";
import type { conversationFor } from "./conversations.ts";
import type { Call } from "./frame.ts";

export function receivedFiles(text: string) {
  const note = handedFilesIn(text);
  return {
    text: note.text,
    files: note.files.map(file => {
      const mimeType = inlineTypeOf(file.name);
      const image = mimeType?.startsWith("image/") && (file.mimeType === undefined || mimeType === file.mimeType)
        && safeFileName(file.name) === file.name && file.name !== "";
      const sizeBytes = Number.isSafeInteger(file.sizeBytes) ? file.sizeBytes : undefined;
      return { ...file, sizeBytes, mimeType: image ? mimeType! : file.mimeType ?? "application/octet-stream", image: !!image && (file.sizeBytes === undefined || sizeBytes !== undefined) };
    }),
  };
}

export type ReceivedFile = ReturnType<typeof receivedFiles>["files"][number];

export function receivedId(conversationId: string, epoch: number, entry: number, part: number, file: ReceivedFile): string {
  const tag = createHash("sha256").update(JSON.stringify(file)).digest("base64url");
  return `in_${conversationId}.${epoch}.${entry}.${part}.${tag}`;
}

function personFiles(entry: DisplayEntry | undefined) {
  return entry?.kind === "text" && entry.role === "user" && !entry.background && entry.source !== "routine" ? receivedFiles(entry.text).files : [];
}

/** Box reach is checked before calling this. A legacy note supplies a label, not authority or proof of the original bytes. */
export async function readInboxImage(box: ReturnType<import("./chat-access.ts").ChatWorld["boxOf"]>, conversation: string, file: ReceivedFile) {
  const root = `${chatFilesRoot(conversationIdFor(conversation), box.box)}/inbox/`;
  if (!file.image || (file.path !== root + file.name && file.path !== `inbox/${file.name}`)) return undefined;
  if (file.sizeBytes !== undefined && file.sizeBytes > IMAGE_MAX) return undefined;
  const requested = root + file.name;
  const result = await box.client?.downloadFile(requested).catch(() => undefined);
  if (result === undefined || result.size > IMAGE_MAX) return undefined;
  const workspace = result.work_root;
  const expected = workspace && requested.startsWith(workspace.path + "/") ? workspace.resolved + requested.slice(workspace.path.length) : requested;
  if (result.path !== expected) return undefined; // not a symlink into another directory
  const bytes = Buffer.from(result.base64, "base64");
  if (bytes.length > IMAGE_MAX || (file.sizeBytes !== undefined && bytes.length !== file.sizeBytes) || !imageMatches(file.mimeType, bytes)) return undefined;
  return bytes;
}

export async function receivedImage(call: Call, id: string, target: ReturnType<typeof conversationFor>) {
  const { agent, conversation, id: conversationId } = target;
  const position = /^in_c_[A-Za-z0-9_-]+\.(\d{1,9})\.(\d{1,9})\.(\d{1,4})\.[A-Za-z0-9_-]{43}$/.exec(id);
  if (!position) return undefined;
  const [, e, n, p] = position, index = Number(n), part = Number(p);
  const { epoch, entries } = call.deps.chat.display(agent.id, conversation);
  if (epoch !== Number(e)) return undefined;
  const file = personFiles(entries[index])[part];
  if (!file || receivedId(conversationId, epoch, index, part, file) !== id) return undefined;
  const bytes = await call.deps.chat.readInboxImage?.(agent.id, conversation, file);
  return bytes === undefined ? undefined : { file, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}
