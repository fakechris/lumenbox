/**
 * A file into the sandbox, whatever its size (INV-2492): what fits one whole upload goes as one (`/fs/upload`, at most 10 MB);
 * anything bigger, or anything spooled on disk, goes in parts (`/fs/upload-part`, protocol/upload-part.ts), read from its
 * buffer or its file one part at a time — the host never holds a big file whole. A sandbox whose daemon predates parts takes
 * what fits one upload and says it needs an update for the rest. A failed run of parts is removed from the sandbox.
 */
import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { BoxError, MissingBoxCapability, type BoxClient } from "../box/client.ts";
import { UPLOAD_PART_MAX_BYTES } from "../protocol/upload-part.ts";

/** What boxd's whole upload takes (fs-service.ts `MAX_DOWNLOAD_BYTES`). */
export const WHOLE_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

/** A file's bytes: in memory (a chat's file, a phone's), or spooled on the host's disk (the page's, upload-spool.ts). */
export type FileSource = { base64: string } | { spooled: { path: string; size: number } };

export class SandboxNeedsUpdate extends Error {
  constructor(size: number) { super(`the sandbox's daemon takes files of at most ${WHOLE_UPLOAD_MAX_BYTES} bytes whole and has no upload in parts; this one is ${size} bytes. Update the sandbox.`); }
}

/** One part's bytes, from wherever the file is. */
type Reader = { size: number; read(offset: number, length: number): Promise<Buffer>; close(): Promise<void> };
async function readerOf(source: FileSource): Promise<Reader> {
  if ("base64" in source) {
    const bytes = Buffer.from(source.base64, "base64");
    return { size: bytes.length, read: async (offset, length) => bytes.subarray(offset, offset + length), close: async () => {} };
  }
  const handle = await open(source.spooled.path, "r");
  return {
    size: source.spooled.size,
    read: async (offset, length) => { const part = Buffer.alloc(length); const { bytesRead } = await handle.read(part, 0, length, offset); return part.subarray(0, bytesRead); },
    close: () => handle.close(),
  };
}

export async function writeIntoBox(client: Pick<BoxClient, "uploadFile" | "uploadPart">, path: string, source: FileSource): Promise<void> {
  if ("base64" in source && Buffer.byteLength(source.base64, "base64") <= WHOLE_UPLOAD_MAX_BYTES) { await client.uploadFile(path, source.base64); return; }
  const reader = await readerOf(source), id = randomBytes(8).toString("hex");
  let sent = false; // a part is in the sandbox: whatever fails from here, the parts go
  try {
    let offset = 0;
    do {
      const part = await reader.read(offset, Math.min(UPLOAD_PART_MAX_BYTES, reader.size - offset));
      try {
        await client.uploadPart({ path, id, offset, base64: part.toString("base64"), done: offset + part.length >= reader.size });
      } catch (error) {
        // A daemon from before parts: what fits one upload still goes whole; the rest cannot.
        if (offset === 0 && error instanceof BoxError && (error.status === 404 || error instanceof MissingBoxCapability)) {
          if (reader.size > WHOLE_UPLOAD_MAX_BYTES) throw new SandboxNeedsUpdate(reader.size);
          await client.uploadFile(path, (await reader.read(0, reader.size)).toString("base64"));
          return;
        }
        sent = true; // the daemon may have taken it before it failed: abort below either way
        throw error;
      }
      sent = true;
      offset += part.length;
      if (part.length === 0) break;
    } while (offset < reader.size);
  } catch (error) {
    // A part failed, or reading the next one did: what reached the sandbox is removed, never left half there.
    if (sent) await client.uploadPart({ path, id, offset: 0, abort: true }).catch(() => {});
    throw error;
  } finally {
    await reader.close();
  }
}
