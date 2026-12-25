/**
 * A file written into the sandbox in parts (protocol/upload-part.ts): a file a person gives an agent may be a 100 MB
 * executable, which one JSON body cannot carry and the host should never hold whole. Each part is appended to
 * `<destination>.<id>.part` at the offset it already reaches; the part marked `done` renames it into place. Confined
 * exactly as a whole upload (fs-service.ts `uploadTarget`), and written with the default mode: nothing arrives executable.
 */
import { constants, lstat, open, rename, unlink } from "node:fs/promises";
import { UPLOAD_PART_MAX_BYTES, type UploadPartRequest, type UploadPartResult } from "../protocol/upload-part.ts";
import { uploadTarget } from "./fs-service.ts";
import { writable } from "./own-workspace.ts";

/** The daemon's own bound on one file written in parts, above any host's policy (the host decides what a person may send). */
export const UPLOAD_PARTS_MAX_TOTAL = 1024 * 1024 * 1024;

export async function uploadPart(request: UploadPartRequest): Promise<UploadPartResult> {
  if (!/^[a-f0-9]{8,64}$/.test(String(request.id ?? ""))) throw new Error("an upload's id is 8 to 64 hex characters");
  const { requested, destination } = await uploadTarget(request.path);
  const partial = `${destination}.${request.id}.part`;
  if (request.abort === true) {
    await unlink(partial).catch(() => {});
    return { path: requested, size: 0 };
  }
  const offset = Number(request.offset), bytes = Buffer.from(request.base64 ?? "", "base64");
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error(`offset ${String(request.offset)} is not a length`);
  if (bytes.length > UPLOAD_PART_MAX_BYTES) throw new Error(`a part of ${bytes.length} bytes is over the ${UPLOAD_PART_MAX_BYTES}-byte part limit`);
  if (offset + bytes.length > UPLOAD_PARTS_MAX_TOTAL) throw new Error(`${offset + bytes.length} bytes is over the ${UPLOAD_PARTS_MAX_TOTAL}-byte limit for one file`);
  // The partial file is never a link: its name is checked by nobody else, so one planted pointing outside the tree would
  // have the part written there. lstat and O_NOFOLLOW both refuse it.
  const there = await lstat(partial).catch(() => undefined);
  if (there?.isSymbolicLink()) throw new Error(`${partial} is a symlink; a part is never written through one`);
  // Parts in order, each once: a part that does not start where the file ends is refused, so a retry cannot double one.
  const has = offset === 0 ? 0 : there?.size;
  if (has !== offset) throw new Error(`part at ${offset} refused: the partial file holds ${has ?? "nothing"}`);
  try {
    const flags = constants.O_WRONLY | constants.O_NOFOLLOW | (offset === 0 ? constants.O_CREAT | constants.O_TRUNC : 0);
    const handle = await writable(partial, () => open(partial, flags, 0o644));
    try {
      // A write may take less than it was given (a disk filling up): the rest is written, or the part fails — never published short.
      for (let done = 0; done < bytes.length;) {
        const { bytesWritten } = await handle.write(bytes, done, bytes.length - done, offset + done);
        if (bytesWritten <= 0) throw new Error(`the disk took no more of ${partial} at ${offset + done}`);
        done += bytesWritten;
      }
    } finally { await handle.close(); }
    if (request.done === true) await rename(partial, destination);
  } catch (error) {
    await unlink(partial).catch(() => {});
    throw error;
  }
  return { path: requested, size: offset + bytes.length };
}
