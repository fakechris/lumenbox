/**
 * Who may drive the agents.
 *
 * The UI had no authentication, and the justification was that it binds loopback: anything
 * able to reach it can already drive the agents. That held while the orchestrator ran on
 * someone's own machine. It does not hold now that it runs inside the box and binds
 * 0.0.0.0, with only Docker's publish address keeping it local — one flag, or a Kubernetes
 * Service, and the UI is open.
 *
 * So the rule is: a configured token is required; no token is allowed only on loopback; and
 * no token on a non-loopback bind gets one generated rather than being served openly.
 * Failing open there would be the one mistake that cannot be walked back.
 *
 * The mechanism is a cookie, not a header, because of what the page loads. The desktop is an
 * iframe and a recording is a video element, and neither can carry an Authorization header —
 * so a scheme that only understood headers would authenticate the API and leave the screen
 * unprotected. A token in the query string is accepted once, to bootstrap the cookie, and
 * the page then replaces the URL so it does not sit in history.
 */

import { timingSafeEqual, type KeyObject } from "node:crypto";
import { roleAtLeast, type Role } from "../host/principals.ts";
import type { ExposureLevel } from "./exposure.ts";
import { IDENTITY_HEADER, verifyIdentity } from "./gateway-identity.ts";

export const COOKIE_NAME = "agentbox_ui";

/**
 * Who the gateway says this is.
 *
 * Read only from a request that also presented a valid token, because the token is the proof that
 * the request came through the gateway — and the gateway strips these headers off whatever the
 * client sent before setting them. A box reachable directly (a developer's laptop, a misconfigured
 * publish) would otherwise accept any claimed identity, so the check is not optional.
 *
 * The trust this creates is real and one-directional: the box believes the gateway completely. A box
 * that was told the gateway's public key (gateway-identity.ts, docs/10 S-4) believes only what the
 * gateway signed, so the UI token alone names nobody; one that was not believes these two headers.
 */
export const USER_HEADER = "x-agentbox-user";
export const ROLE_HEADER = "x-agentbox-role";

/**
 * The names and addresses a container uses for the machine it runs on: Docker Desktop's and
 * OrbStack's `host.docker.internal` (and its IPs), Lima's, Podman's.
 */
import { BOX_SIDE_HOSTS } from "../box/host-names.ts";

/**
 * Why a request is refused because it came from the box side, or undefined (INV-1543).
 *
 * The web binds loopback, and under Docker a box still reaches it as host.docker.internal; on
 * OrbStack its connections even arrive from 127.0.0.1. The box's Chromium once opened this page
 * there, and its cookie jar kept the UI token for weeks. Under those names only the agents' MCP
 * face (`/mcp/r/<key>`) is served. A shell can forge Host; a browser cannot, and the token is
 * what a shell would need.
 */
export function boxSideRefusal(hostHeader: string | undefined, path: string): string | undefined {
  const name = (hostHeader ?? "").trim().toLowerCase().replace(/:\d+$/, "");
  if (!BOX_SIDE_HOSTS.has(name) || /^\/mcp\/r\/[0-9a-f]{32}$/.test(path)) return undefined;
  return `${name} is how a box reaches this machine; the LumenBox page and its API are not served on it.`;
}

/**
 * The control plane's wire vocabulary (`src/control/store.ts`), which is not ours.
 *
 * One vocabulary, one meaning (INV-537). The box used to carry a second role type —
 * `owner | member | viewer` — beside the roster's `viewer | driver | admin`, bridged by a
 * paragraph of ad-hoc downgrading in the server. Two words for one thing is how a
 * permission ends up meaning something different two files apart, so the wire words are
 * now translated here, at the edge, and nothing past this file knows them.
 */
export type GatewayRole = "owner" | "member" | "viewer";

const GATEWAY_ROLES: Record<GatewayRole, Role> = { owner: "admin", member: "driver", viewer: "viewer" };

export interface Caller {
  /** Opaque; the box never learns a name or a tenant, and does not need to. */
  userId: string | undefined;
  /**
   * What this person may do — or `undefined` when nobody asserted anything.
   *
   * Absent is not "everything" (INV-537). It used to be `owner`, and that conflated two
   * different callers: the operator holding the installation token, who is indeed an
   * admin, and a request that simply carried no header, which is a fact about the request.
   * The server decides what an unasserted caller may do; this function reports what was
   * asserted.
   */
  role: Role | undefined;
}

/**
 * The caller, from headers that only count when the request was authorised by token.
 *
 * `allowedByToken` is passed rather than re-derived so there is exactly one place that decides
 * whether a request was authenticated, and this cannot disagree with it.
 */
export function callerOf(
  headers: { [key: string]: string | string[] | undefined },
  allowedByToken: boolean,
  /**
   * A gateway stands in front (`gatewayIdentity`, config.ts): its public key, when the box was told one, and
   * then only a signed assertion counts (S-4); `true` for a gateway that sends the plain headers. Without
   * one the headers are anyone's words (INV-1543).
   */
  behindGateway: boolean | KeyObject
): Caller {
  if (!allowedByToken || behindGateway === false) return { userId: undefined, role: undefined };
  const first = (name: string): string | undefined => {
    const value = headers[name];
    return Array.isArray(value) ? value[0] : value;
  };
  const signed = behindGateway === true ? undefined : verifyIdentity(behindGateway, first(IDENTITY_HEADER));
  if (behindGateway !== true && signed === undefined) return { userId: undefined, role: undefined };
  const claimedRole = signed !== undefined ? signed.role : first(ROLE_HEADER);
  // Three cases, and conflating the last two is a privilege escalation. Absent means nobody
  // is asserting anything — reported as `undefined`, for the caller to decide about.
  // Present and recognised is what the gateway sends, translated into our vocabulary.
  // Present and *unrecognised* means something upstream is wrong, and the answer there is
  // the least privilege, not the most — a typo in a header must not become an admin.
  const role: Role | undefined =
    claimedRole === undefined
      ? undefined
      : (GATEWAY_ROLES[claimedRole as GatewayRole] ?? "viewer");
  return { userId: signed !== undefined ? signed.userId : first(USER_HEADER), role };
}

/**
 * Whether this caller may change things, as opposed to watching them.
 *
 * An unasserted caller may: that is the operator holding the installation's own
 * credential — the CLI, a script, a single-person install — and it is what this has
 * always meant. Everyone the roster or a gateway names is held to their role.
 */
export function mayDrive(caller: Caller): boolean {
  return caller.role === undefined || roleAtLeast(caller.role, "driver");
}

/**
 * Who answered an approval, as `policy.jsonl` names them (docs/106 §5 R8): `user:<roster id>` of the person the door found
 * for the request, as the phone and a chat write it, or `user` for the operator's own credential. Never the sign-in: the
 * row is read later by that id, when the sign-in may be somebody else's (INV-3420).
 */
export function deciderOf(person: string | undefined): string {
  return person === undefined ? "user" : `user:${person}`;
}

/**
 * Whether a person is joined to a desktop's driving stream rather than its view-only one (INV-2228).
 *
 * `mayDrive` asks only what a gateway asserted, and reads no assertion as yes — right for the
 * operator holding the installation's credential, wrong for a person who signed in here: their
 * role is the roster's, there is no header, and a roster viewer was handed the keyboard. So the
 * roster role of a signed-in person counts as well. Where a gateway speaks too, both must allow
 * it: a gateway's word can lower what the roster gives and never raise it.
 */
export function mayDriveDesktop(gateway: Caller, rosterRole: Role | undefined): boolean {
  return mayDrive(gateway) && (rosterRole === undefined || roleAtLeast(rosterRole, "driver"));
}

/**
 * Whether this caller may drive at all, and why not if not.
 *
 * One function, called from every route that changes something, rather than a check per
 * handler — which is how one handler ends up missing it. A refusal names the role that
 * would be needed, because a permission system returning a blank 403 generates a support
 * conversation every time.
 *
 * **It no longer asks about the agent** (INV-540). Per-agent `visibility` was retired by
 * docs/22 §3 — authority lives on the box and every agent in a box is equal — but the
 * check stayed here for weeks, so two principals in one box got different answers about
 * the same box's work, which is the thing the model forbids. What replaced it is real:
 * `mayEnterBox` (INV-538), asked by the same callers straight after this. `ownerUserId`
 * survives as attribution — whose creation this is, shown on the card — and never as a
 * gate.
 *
 * **This is accident prevention, not a security boundary.** Everyone in a box shares a
 * filesystem and passwordless sudo inside it, so a member who wants another member's
 * transcript can read it from a shell. What this buys is that ordinary use does not cross
 * wires. A real boundary between two people is two boxes with different members.
 */
export function refusalToDrive(caller: Caller): string | undefined {
  if (!mayDrive(caller)) {
    return "This account can watch but not drive. A driver or an admin can act on this.";
  }
  return undefined;
}


export interface AuthConfig {
  /** Undefined means no token was configured. */
  token?: string;
  /** What the server bound to, which decides whether no token is acceptable. */
  host: string;
  /** Where the installation is reachable (exposure.ts). Absent is local: the rule as it always was. */
  level?: ExposureLevel;
  /** The control plane's gateway stands in front, so the token arrives from it and from nobody else. */
  behindGateway?: boolean;
  /** The token a rotation replaced, still taken as a bearer until `until` (`previousTokenFrom`). */
  previous?: PreviousToken;
  now?: () => number;
}

/** The UI token the control plane rotated out of a tenant's box, and until when it still opens it (docs/106 §5 R7). */
export interface PreviousToken { token: string; until: number }

/**
 * `AGENTBOX_UI_TOKEN_PREVIOUS` and `…_UNTIL`, as the control plane writes them into a tenant box's
 * Secret when it rotates the box's tokens: the gateway may still hold the old one until the store
 * says otherwise, so the restarted box takes it as a bearer for the overlap, and never after.
 * Nothing without a time it ends.
 */
export function previousTokenFrom(token: string | undefined, until: string | undefined): PreviousToken | undefined {
  const value = token?.trim() ?? "", ends = Date.parse(until ?? "");
  return value === "" || !Number.isFinite(ends) ? undefined : { token: value, until: ends };
}

function bearerAccepted(config: AuthConfig, bearer: string): boolean {
  if (config.token !== undefined && config.token !== "" && sameToken(bearer, config.token)) return true;
  const previous = config.previous;
  return previous !== undefined && (config.now?.() ?? Date.now()) < previous.until && sameToken(bearer, previous.token);
}

export type AuthDecision =
  /** No token configured and bound to loopback: the old justification, still true. */
  | { allow: true; reason: "loopback" }
  | { allow: true; reason: "token"; setCookie?: string }
  | { allow: false; reason: "missing" | "wrong" }
  /** Private and public (R2): the token was in the address, or was offered from somewhere a machine caller is not. */
  | { allow: false; reason: "token-in-address" | "token-not-here" };

/** Constant-time, because this compares a secret against attacker-supplied input. */
function sameToken(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at <= 0) continue;
    const raw = part.slice(at + 1).trim();
    // A value that does not decode is kept as it was sent: one stray cookie of another application's
    // on the same host (`pref=100%`) must not make every request to this one throw.
    let value = raw;
    try { value = decodeURIComponent(raw); } catch { /* not percent-encoded; raw is the value */ }
    cookies.set(part.slice(0, at).trim(), value);
  }
  return cookies;
}

/**
 * Whether this request may proceed.
 *
 * Takes the pieces rather than the request, so the rule is testable without a server and
 * so the WebSocket upgrade path — which has headers but no response to write — can use the
 * same decision as an ordinary request.
 */
export function authorize(
  config: AuthConfig,
  request: {
    authorization?: string;
    cookie?: string;
    query?: string | null;
    /** The request came from this machine itself with no proxy between (`isDirectLocal`). Only asked off local. */
    direct?: boolean;
  }
): AuthDecision {
  if (config.level !== undefined && config.level !== "local") return authorizeMachine(config, request);
  if (!config.token) {
    // Only reachable when the server chose to run without one, which it does only on
    // loopback: startWebServer generates a token otherwise.
    return { allow: true, reason: "loopback" };
  }

  const bearer = /^Bearer\s+(.+)$/i.exec(request.authorization ?? "")?.[1]?.trim();
  if (bearer && bearerAccepted(config, bearer)) return { allow: true, reason: "token" };

  const query = request.query?.trim();
  if (query && sameToken(query, config.token)) {
    // Bootstrapping: the query token is accepted once and turned into a cookie, so the
    // iframe and video requests that follow are authenticated without it in every URL.
    // Checked before any existing cookie so reopening with ?token= refreshes Max-Age
    // instead of letting a 30-day-old cookie silently expire mid-session.
    // HttpOnly, because nothing in the page needs to read it; SameSite=Lax so a normal
    // navigation carries it. Not Secure: this is served over plain HTTP on a loopback
    // publish, and marking it Secure would stop the cookie being stored at all.
    return {
      allow: true,
      reason: "token",
      // Durable, for the same reason the identity cookie is: a person who closes the
      // window should not need the ?token= URL again to come back. Rotating the token
      // is what ends these, which is the revocation story either way.
      setCookie:
        `${COOKIE_NAME}=${encodeURIComponent(config.token)}; Path=/; ` +
        `Max-Age=${30 * 24 * 3_600}; HttpOnly; SameSite=Lax`,
    };
  }

  const cookie = parseCookies(request.cookie).get(COOKIE_NAME);
  if (cookie && sameToken(cookie, config.token)) return { allow: true, reason: "token" };

  return { allow: false, reason: cookie || bearer || query ? "wrong" : "missing" };
}

export function operatorCookieFor(config: AuthConfig, candidate: string): AuthDecision {
  if (config.level !== undefined && config.level !== "local") return { allow: false, reason: "token-not-here" };
  if (!config.token) return { allow: true, reason: "loopback" };
  const trimmed = candidate.trim();
  if (!trimmed || !sameToken(trimmed, config.token)) return { allow: false, reason: "wrong" };
  return {
    allow: true,
    reason: "token",
    setCookie:
      `${COOKIE_NAME}=${encodeURIComponent(config.token)}; Path=/; ` +
      `Max-Age=${30 * 24 * 3_600}; HttpOnly; SameSite=Lax`,
  };
}

/**
 * The installation token off local (docs/106 §5 R2, INV-2204): a machine's credential, never a
 * person's way in.
 *
 * It opens everything and names nobody, so on a network it is not offered to browsers at all. In an
 * address it is refused whatever else the request carries — an address sits in history, in a proxy's
 * log and in a Referer. As a cookie it is not looked at, so a browser that kept one from before is
 * simply not signed in. As a bearer header it is what the callers that are not people present, and
 * it is accepted from where they are: through the control plane's gateway, which adds it to every
 * request it forwards to a tenant's box, or from this machine itself — the CLI, a script in the pod.
 * People sign in as themselves; `admit` in the server reads their session after this says no.
 */
function authorizeMachine(config: AuthConfig, request: { authorization?: string; query?: string | null; direct?: boolean }): AuthDecision {
  if (request.query !== null && request.query !== undefined && request.query.trim() !== "") return { allow: false, reason: "token-in-address" };
  const bearer = /^Bearer\s+(.+)$/i.exec(request.authorization ?? "")?.[1]?.trim();
  // No token cannot be reached off local — the server makes one — and must not mean "open" if it ever is.
  if (!bearer || !config.token) return { allow: false, reason: "missing" };
  if (!bearerAccepted(config, bearer)) return { allow: false, reason: "wrong" };
  if (config.behindGateway === true || request.direct === true) return { allow: true, reason: "token" };
  return { allow: false, reason: "token-not-here" };
}

/**
 * Where to send a person after they sign in: a path on this origin, or nothing (INV-724).
 *
 * A login `next` is attacker-chosen — it rides in a link — and the redirect it becomes carries the
 * fresh session with it, so a `next` that leaves the origin is a phishing page with our login in
 * front of it. The check has to be the browser's, not ours: a browser turns `\` into `/` and drops
 * tab and newline before it resolves a Location, so `/\evil.example` and `/<TAB>/evil.example` are
 * both `//evil.example` to it while `startsWith("//")` saw a path. Hence: resolve against a
 * placeholder origin the way a browser would and require the origin to be unchanged, and refuse
 * outright the characters that only ever appear in an attempt (backslash, control characters) and
 * any embedded scheme.
 *
 * One definition, used by the box's own login and by the control-plane gateway; they had one each
 * and both had a hole.
 */
export function safeNext(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined || value === "" || value.length > 512) return undefined;
  if (!value.startsWith("/") || value.startsWith("//")) return undefined;
  if (value.includes("\\") || value.includes("://")) return undefined;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return undefined;
  }
  const base = "http://next.invalid";
  let resolved: URL;
  try {
    resolved = new URL(value, base);
  } catch {
    return undefined;
  }
  return resolved.origin === base ? value : undefined;
}
