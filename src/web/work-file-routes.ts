import type { ServerResponse } from "node:http";
import { posix } from "node:path";
import { BoxError } from "../box/client.ts";
import type { BoxClient } from "../box/client.ts";
import { apiError, localizedBody, type ApiError } from "./api-error.ts";

function fileReadFailure(error: unknown): { status: number; code: "file-not-found" | "file-access-denied" | "file-unavailable" | "file-too-large" | "file-read-failed" } {
  const message = error instanceof Error ? error.message : String(error);
  if (/over the \d+-byte limit for handing a file over/i.test(message)) {
    return { status: 413, code: "file-too-large" };
  }
  if (error instanceof BoxError && (error.kind === "unreachable" || error.kind === "timeout")) {
    return { status: 503, code: "file-unavailable" };
  }
  if ((error instanceof BoxError && error.status === 403) || /EACCES|EPERM|permission denied|operation not permitted|outside .*Only files under/i.test(message)) {
    return { status: 403, code: "file-access-denied" };
  }
  if ((error instanceof BoxError && error.status === 404) || /\bfile not found\b|\bdoes not exist\b|ENOENT|ENOTDIR|no such file or directory/i.test(message)) {
    return { status: 404, code: "file-not-found" };
  }
  if (error instanceof BoxError && error.status === 503) {
    return { status: 503, code: "file-unavailable" };
  }
  return { status: 500, code: "file-read-failed" };
}

export function withinWork(path: string, work: string): boolean {
  if (path.includes("\0")) return false;
  const normalized = posix.normalize(path);
  return normalized === work || normalized.startsWith(`${work}/`);
}

function inlineFileMediaType(mediaType: string): string {
  return /^text\//i.test(mediaType) && !/;\s*charset=/i.test(mediaType)
    ? `${mediaType}; charset=utf-8`
    : mediaType;
}

/**
 * A file in a box was written by an agent, and an agent may have been steered by what it read: what the page opens from
 * there is not the host's own. Served from the host's origin, an HTML or SVG file ran its scripts with the person's
 * session and could call /api/* (INV-3318). So every file is served sandboxed: an opaque origin, no scripts, no forms.
 * A PDF is the exception: browsers refuse to show one under a sandbox, and its viewer is not the page's origin.
 */
function boxFilePolicy(page: string | undefined, mediaType: string): string | undefined {
  if (/^application\/pdf\b/i.test(mediaType)) return page;
  return page ? `${page}; sandbox` : "sandbox";
}

export async function workFileRoute(route: string, url: URL, res: ServerResponse, deps: {
  box: (id: string | null) => { work: string; client?: Pick<BoxClient, "listDir" | "downloadFile"> } | undefined;
  send: (res: ServerResponse, status: number, body: unknown) => void;
}): Promise<boolean> {
  const listing = route === "GET /api/files";
  if (!listing && route !== "GET /api/file") return false;
  function refuse(status: number, body: ApiError & { root?: string }) {
    // A direct navigation has no application shell to translate the JSON error.
    if (!listing && res.req?.headers["sec-fetch-dest"] === "document") {
      res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end((localizedBody(body, res.req) as ApiError).error);
    } else deps.send(res, status, body);
  }
  const boxId = url.searchParams.get("boxId"), box = deps.box(boxId);
  if (!box) {
    refuse(403, apiError("box-not-yours"));
    return true;
  }
  const { work, client } = box;
  const path = listing ? url.searchParams.get("dir") ?? work : url.searchParams.get("path") ?? "";
  const confined = listing ? "browse-outside-work" : "handover-outside-work";
  if (!withinWork(path, work)) {
    refuse(403, apiError(confined, { dir: work }));
    return true;
  }
  const root = listing ? { root: work } : {};
  if (!client) {
    refuse(503, { ...apiError("box-not-running"), ...root });
    return true;
  }
  try {
    if (listing) {
      // Every listing is the daemon's work-only one, the page's no-boxId call included: a text check
      // alone let a link inside the work folder list whatever the box can read (INV-2094).
      const subfolder = posix.normalize(path) !== work;
      if (subfolder && (await client.listDir(work, true)).work_only !== true) {
        refuse(503, { ...apiError("work-browsing-needs-update"), ...root });
        return true;
      }
      const dir = await client.listDir(path, true);
      if (subfolder && dir.work_only !== true) refuse(503, { ...apiError("work-browsing-needs-update"), ...root });
      else deps.send(res, 200, { path: dir.path, entries: dir.entries, ...root });
    } else {
      const file = await client.downloadFile(path);
      const bytes = Buffer.from(file.base64, "base64");
      const filename = posix.basename(file.path) || "file";
      const fallback = filename.replace(/[^\x20-\x7E]|["\\]/g, "_");
      const encoded = encodeURIComponent(filename).replace(/['()*]/g, char => "%" + char.charCodeAt(0).toString(16));
      const asked = url.searchParams.get("download"), attachment = asked === "1" || (boxId !== null && asked !== "0"); // download=0: opened in a tab
      const page = res.getHeader("content-security-policy"), sandboxed = boxFilePolicy(typeof page === "string" ? page : undefined, file.media_type);
      res.writeHead(200, {
        "content-type": attachment ? file.media_type : inlineFileMediaType(file.media_type),
        "content-length": bytes.length,
        "content-disposition": `${attachment ? "attachment" : "inline"}; filename="${fallback}"; filename*=UTF-8''${encoded}`,
        "cache-control": "no-store",
        ...(sandboxed !== undefined ? { "content-security-policy": sandboxed } : {}),
      });
      res.end(bytes);
    }
  } catch (error) {
    const failure = fileReadFailure(error);
    refuse(failure.status, { ...apiError(failure.code), ...root });
  }
  return true;
}
