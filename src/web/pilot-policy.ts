import { matchRoute } from "./client-api/routes.ts";
import { pilotOperations } from "./client-api/pilot.ts";
import { safeNext } from "./auth.ts";
import { desktopClipboardMatch } from "./desktop-clipboard.ts";
import { desktopRouteOf } from "./desktop-path.ts";
import type { IncomingMessage } from "node:http";
import type { Attempt, SignInDoor, SignInGuard } from "./sign-in-limits.ts";
import type { DoorSignInDeps } from "./door-sign-in.ts";

type Request = Pick<IncomingMessage, "url" | "method">;
const pages = new Set(["/", "/admin", "/recording", "/oauth/callback", "/vendor/a2ui.js", "/vendor/markdown-it.js"]);
const methods = new Set(["GET", "POST", "PATCH", "PUT", "DELETE", "HEAD"]);

/** Classify before dispatch. Device operations have their own credential checks. */
export function pilotRoute(req: Request, channel: string, upgrade = false) {
  const path = safeNext(req.url?.split("?")[0]);
  if (!path || !methods.has(req.method ?? "")) return "deny";
  // Match exactly the path the web server will dispatch, never a normalized alternate spelling.
  if (new URL(path, "http://localhost").pathname !== path) return "deny";
  const get = req.method === "GET";
  if (upgrade) return get && path.startsWith("/desktop/") ? "browser" : "deny";
  if (get && path === `/auth/${channel}` && /^device=[a-f0-9]{32}$/.test(req.url!.slice(path.length + 1))) return "device";
  if (get && path === "/enter") return "enter";
  if (get && path === `/auth/${channel}/callback`) return "callback";
  if (req.method === "POST" && path.startsWith("/desktop/")) {
    const desktop = desktopRouteOf(path, "", true);
    return desktop && desktopClipboardMatch(desktop.upstream) ? "browser" : "deny";
  }
  if (get && (pages.has(path) || path.startsWith("/desktop/") || path.startsWith("/assets/fonts/"))) return "browser";
  // Browser API calls keep their own route and role checks.
  if (!path.startsWith("/api/")) return "deny";
  if (path.startsWith("/api/v1/")) {
    if (path.endsWith("/") || path.includes("//")) return "deny";
    const match = matchRoute(req.method!, path, pilotOperations);
    if (match.kind !== "operation") return "deny";
    return match.operation.operationId === "startOAuth" ? "start" : "native";
  }
  if (/^\/api\/(?:v[0-9]+|boxes\/register|login|operator-session|accounts\/switch)(?:\/|$)/.test(path)) return "deny";
  return "browser";
}

export interface PilotAudit {
  signIns: SignInGuard;
  attemptFrom(req: IncomingMessage, door: SignInDoor, account?: string): Attempt;
}

export function pilotAudit({ signIns, attemptFrom }: PilotAudit) {
  // These are already denied. Limit duplicate audit entries, never legitimate
  // sign-ins from coworkers sharing the same VPN address.
  function refusal(req: IncomingMessage, door: "pilot-api" | "pilot-admission", reason: string, account?: string) {
    const attempt = attemptFrom(req, door, account);
    if (signIns.blocked(attempt) === undefined) signIns.failed(attempt, reason);
  }
  const attempts: NonNullable<DoorSignInDeps["attempts"]> = {
    blocked: res => signIns.blocked(attemptFrom(res.req, "pilot-login")),
    failed(res, reason, account, counts) {
      if (counts === false) refusal(res.req, "pilot-admission", reason, account);
      else signIns.failed(attemptFrom(res.req, "pilot-login", account), reason);
    },
    succeeded: (res, account) => signIns.succeeded(attemptFrom(res.req, "pilot-login", account)),
  };
  return {
    attempts,
    denied(req: IncomingMessage, reason: "route-unavailable" | "grant-required" | "grant-unknown" | "grant-mismatch" | "grant-expired" | "upgrade-refused") {
      refusal(req, "pilot-api", reason);
    },
  };
}
