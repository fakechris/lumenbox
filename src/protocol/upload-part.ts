/**
 * A file written into the sandbox in parts (`POST /fs/upload-part`, boxd upload-part.ts): what is too big for one JSON body —
 * boxd reads at most 32 MB a request, and a whole upload at most 10 MB — goes as a run of parts under one `id`, each appended
 * at the offset the partial file already reaches, and takes its name in one rename on the part marked `done`. A part with
 * `abort` removes what was written. Nothing is ever half there under the final name.
 */
export interface UploadPartRequest {
  /** Where the whole file goes: confined as a whole upload is (fs-service.ts `uploadTarget`). */
  path: string;
  /** One upload's parts share it: 8 to 64 hex characters, chosen by the sender. */
  id: string;
  /** Where this part starts: the length the partial file has now (0 starts it again). */
  offset: number;
  /** This part's bytes, at most `UPLOAD_PART_MAX_BYTES` once decoded. */
  base64?: string;
  /** The last part: the file takes its name. */
  done?: boolean;
  /** Give up: what was written is removed. */
  abort?: boolean;
}

export interface UploadPartResult {
  path: string;
  /** The length written so far (the whole file's, after `done`). */
  size: number;
}

/** The largest part, decoded: 8 MB, whose base64 fits well inside boxd's 32 MB body. */
export const UPLOAD_PART_MAX_BYTES = 8 * 1024 * 1024;
