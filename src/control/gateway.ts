/**
 * The way a person reaches their box.
 *
 * ```
 * person → gateway ── session cookie ──► which tenant is this?
 *                  ── allocate/find ──► that tenant's box
 *                  ── proxy /* ───────► the box's UI, with its UI token injected
 * ```
 *
 * The decisions, and why each one is the way it is:
 *
 *   - **The box's UI token never reaches the browser.** The gateway holds it and injects it, the way
 *     the existing web server already injects the box token when proxying a desktop. A token in a
 *     browser is a token in history, in a bookmark, and in a screenshot; and here it would be
 *     *another tenant's* box credential, not just the user's own.
 *   - **The session cookie carries a person, a tenant, a role and a signature.** No server-side
 *     session table, so the gateway restarts without logging everyone out — and no trust in the
 *     cookie's contents, because it is signed. An unsigned cookie holding a tenant id would be an
 *     invitation to type someone else's.
 *   - **The box is told who is asking, and cannot be lied to about it.** Identity arrives as headers
 *     the gateway injects after stripping any the client sent. The box trusts them only alongside a
 *     valid UI token, which is the proof the request came through here — see 09-tenancy.md §4.
 *   - **Identity is a seam, not a decision.** The design deliberately leaves authentication
 *     unspecified: OIDC, a password list, or an existing provider all fit behind
 *     `IdentityProvider`. What matters is that it yields a tenant before anything else runs. The
 *     implementation here is a password list, and its shortcomings are written down rather than
 *     hidden ([`PasswordListIdentity`]).
 *   - **A person's request never waits on a box being created.** Allocation is slow — seconds at
 *     best, minutes when an image has to be pulled — so a request that arrives before the box is
 *     ready gets a page saying so, not a hung connection.
 *   - **The gateway is not in the path of a turn.** It proxies a UI. Agents keep working while it is
 *     down; nobody can watch them, which is recoverable, and a restart costs nothing.
 */

import { createHmac, randomBytes, timingSafeEqual, type KeyObject } from "node:crypto";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { connect as netConnect, type Socket } from "node:net";
import { parseCookies, safeNext } from "../web/auth.ts";
import { HSTS } from "../web/exposure.ts";
import { IDENTITY_HEADER, signIdentity } from "../web/gateway-identity.ts";
import { originRefusal, securityHeaders } from "../web/browser-guard.ts";
import { clientAddress, type SignInGuard } from "../web/sign-in-limits.ts";
import { adminRouteOf, handleAdmin } from "./admin.ts";
import { isPasswordHash, verifyPasswordHash } from "./passwords.ts";
import type { BoxAllocator, BoxHandle } from "./allocator.ts";
import { isRole, type ControlStore, type Role } from "./store.ts";
import { handleTemplateApi, renderSharePage, sharePageIdOf, templateRouteOf } from "./templates.ts";

export const SESSION_COOKIE = "agentbox_session";

/** How long a session lasts. Short enough that a stolen cookie expires, long enough to work a day. */
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export interface IdentityProvider {
  /**
   * Who is this, if anyone.
   *
   * Returns a tenant *name*, not an id: an identity provider knows about people and organisations,
   * not about this system's primary keys.
   */
  authenticate(username: string, password: string): Promise<string | undefined>;
}

/**
 * A password list.
 *
 * Each password is a slow hash (`scrypt.…`, passwords.ts, docs/10 S-3) or, below the public level,
 * still in clear, compared timing-safe; `plain` says how many are, and a public gateway does not
 * start with any. Wrong tries wait and are recorded by the sign-in limits (R4). Honest about what it
 * is not: no second factor, and rotation is the operator editing the list. A user who is not on the
 * list costs one hash, like one who is.
 */
export class PasswordListIdentity implements IdentityProvider {
  constructor(private readonly users: ReadonlyMap<string, { password: string; tenant: string }>) {}

  /** `alice:secret:acme,bob:hunter2:beta` — for a config file or an environment variable. */
  static parse(spec: string): PasswordListIdentity {
    const users = new Map<string, { password: string; tenant: string }>();
    for (const entry of spec.split(",")) {
      const [username, password, tenant] = entry.trim().split(":");
      if (!username || !password || !tenant) continue;
      users.set(username, { password, tenant });
    }
    return new PasswordListIdentity(users);
  }

  /** How many entries hold a password in clear. */
  get plain(): number {
    return [...this.users.values()].filter(user => !isPasswordHash(user.password)).length;
  }

  async authenticate(username: string, password: string): Promise<string | undefined> {
    const found = this.users.get(username);
    if (found === undefined || isPasswordHash(found.password)) {
      return (await verifyPasswordHash(password, found?.password)) && found !== undefined ? found.tenant : undefined;
    }
    const a = Buffer.from(password);
    const b = Buffer.from(found.password);
    return a.length === b.length && timingSafeEqual(a, b) ? found.tenant : undefined;
  }
}

/**
 * Who a request is, once its cookie has been checked.
 *
 * A person and a tenant, not one or the other: the same person may belong to more than one team, so
 * "which tenant" is part of the session rather than derivable from the user.
 */
export interface Session {
  userId: string;
  tenantId: string;
  role: Role;
}

/**
 * Signs and checks a session, so no session table is needed and no cookie is believed.
 *
 * The cookie names who signed in; it is not the last word on what they may still do. Every request
 * and every desktop socket checks the store too (`Gateway.admit`): the tenant and the person are
 * active, the membership still exists, and the role the box is told is the membership's current
 * one. So suspending a tenant or a person, removing a member or lowering a role takes effect now,
 * not when the cookie expires.
 */
export class SessionSigner {
  constructor(private readonly secret: Buffer) {}

  issue(session: Session, now = Date.now()): string {
    const expires = now + SESSION_TTL_MS;
    const body = `${session.userId}.${session.tenantId}.${session.role}.${expires}`;
    return `${body}.${this.sign(body)}`;
  }

  /** The session, or undefined if the cookie is forged, corrupt or expired. */
  verify(value: string | undefined, now = Date.now()): Session | undefined {
    if (value === undefined) return undefined;
    const at = value.lastIndexOf(".");
    if (at <= 0) return undefined;
    const body = value.slice(0, at);
    const signature = value.slice(at + 1);
    const expected = this.sign(body);
    if (
      signature.length !== expected.length ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    ) {
      return undefined;
    }
    const [userId, tenantId, role, expires] = body.split(".");
    if (userId === undefined || tenantId === undefined || role === undefined) return undefined;
    if (expires === undefined || Number(expires) <= now) return undefined;
    // An unrecognised role is not silently upgraded or downgraded — the whole cookie is refused,
    // because a signed cookie carrying nonsense means the signing key is not what we think it is.
    if (!isRole(role)) return undefined;
    return { userId, tenantId, role };
  }

  private sign(body: string): string {
    return createHmac("sha256", this.secret).update(body).digest("base64url");
  }
}

export interface GatewayOptions {
  store: ControlStore;
  allocator: BoxAllocator;
  identity: IdentityProvider;
  /** Signs sessions. Minted if absent, which logs everyone out on restart — fine for development. */
  sessionSecret?: Buffer;
  /** Signs who a proxied request is, for boxes told its public half (web/gateway-identity.ts, docs/10 S-4). */
  identityKey?: KeyObject;
  /** The image a new box is created from. */
  image: string;
  /**
   * Environment handed to a new box: provider configuration, and later the relay address.
   * A function is resolved at each allocation, so an admin change (e.g. the trace URL)
   * reaches the next box created without a control-plane restart.
   */
  boxEnv?: Record<string, string> | (() => Record<string, string> | undefined);
  /** Values the admin settings surface falls back to when no setting overrides them. */
  settingsDefaults?: { traceUrl?: string };
  /** True behind TLS: sets `Secure` on the cookie. */
  secureCookies?: boolean;
  /** Private and public over https (web/exposure.ts): every response says HSTS. */
  hsts?: boolean;
  /** Off local: the origin people open, which a browser's requests must come from (web/browser-guard.ts). */
  publicOrigin?: string;
  /** The password form's limiter and record (web/sign-in-limits.ts); absent or disabled, nothing waits. */
  signIns?: SignInGuard;
  /** A TLS terminator stands in front, so a person's address is the last `X-Forwarded-For` entry. */
  behindProxy?: boolean;
  /** The proxies that entry is believed from (`AGENTBOX_TRUSTED_PROXIES`); absent, from any peer. */
  trustedProxies?: import("node:net").BlockList;
  /**
   * Where this gateway is reached by a person, for the share links it hands out (docs/29
   * §6 B). Absent, templates can be staged and served but no link is built.
   */
  publicUrl?: string;
  log?: (line: string) => void;
}

export type GatewayRoute =
  | { kind: "login-page" }
  | { kind: "login-submit" }
  | { kind: "logout" }
  | { kind: "admin" }
  /** A box's own call about its templates, authenticated by its token, not a session. */
  | { kind: "template-api" }
  /** The public storefront of a shared template. */
  | { kind: "share-page"; shareId: string }
  | { kind: "proxy"; path: string };

/**
 * Routing, separated from the server so it can be tested without a socket.
 *
 * Everything that is not the gateway's own three paths is the box's, including `/`. The gateway owns
 * as little of the URL space as it can, because every path it claims is a path the box's UI cannot
 * use.
 */
export function routeOf(pathname: string, method: string): GatewayRoute {
  if (pathname === "/gateway/login") {
    return method === "POST" ? { kind: "login-submit" } : { kind: "login-page" };
  }
  if (pathname === "/gateway/logout") return { kind: "logout" };
  // The tenant's own administration, answered here rather than proxied: the box has no concept of a
  // tenant, and teaching it one would undo the separation this design rests on.
  if (pathname.startsWith("/api/admin/")) return { kind: "admin" };
  // Templates live here because a link has to outlive any one box, and a box speaks for itself
  // with its token. The box's own /api/templates/* routes (import, share, download) are proxied
  // as before: this claims only the control plane's shapes.
  if (templateRouteOf(pathname, method) !== undefined) return { kind: "template-api" };
  const shareId = sharePageIdOf(pathname);
  if (shareId !== undefined) return { kind: "share-page", shareId };
  return { kind: "proxy", path: pathname };
}

/**
 * The cookie header to forward to a box.
 *
 * Two cookies must not travel: the gateway's own session, which the box has no business seeing, and
 * `agentbox_ui`, which a client could otherwise set to *another* box's UI token and have the gateway
 * forward it faithfully. The gateway's injected `Authorization` header is the only credential the box
 * should be offered.
 */
/**
 * Headers the gateway asserts about a request, and therefore has to remove from it first.
 *
 * The rule is the same one that already applies to `Authorization` and the `agentbox_ui` cookie, and
 * it fails silently if forgotten: a client sending `X-Agentbox-Role: owner` would have it forwarded
 * faithfully to a box that trusts it, which is a privilege escalation with no trace.
 */
export const USER_HEADER = "x-agentbox-user";
export const ROLE_HEADER = "x-agentbox-role";

export function stripIdentityHeaders<T extends Record<string, unknown>>(headers: T): T {
  const copy = { ...headers };
  for (const name of Object.keys(copy)) {
    // Node lower-cases incoming header names, but a comparison that assumes so would break the
    // moment this is reused somewhere that does not.
    if (name.toLowerCase() === USER_HEADER || name.toLowerCase() === ROLE_HEADER || name.toLowerCase() === IDENTITY_HEADER) {
      delete copy[name];
    }
  }
  return copy;
}

export function forwardableCookies(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const kept = [...parseCookies(header).entries()].filter(
    ([name]) => name !== SESSION_COOKIE && name !== "agentbox_ui"
  );
  if (kept.length === 0) return undefined;
  return kept.map(([name, value]) => `${name}=${value}`).join("; ");
}

export class Gateway {
  private readonly signer: SessionSigner;
  private readonly log: (line: string) => void;

  constructor(private readonly options: GatewayOptions) {
    this.signer = new SessionSigner(options.sessionSecret ?? randomBytes(32));
    this.log = options.log ?? (() => {});
  }

  /**
   * Whether a signed session still stands, checked on every request and every desktop socket, not
   * just at sign-in: the tenant and the person are active and the person is still a member. This is
   * what makes suspending a tenant or a person, or removing a member, take effect now rather than
   * when the cookie expires. The role returned is the membership's current one, not the cookie's.
   */
  private admit(session: Session): { session: Session } | { refusal: string } {
    const tenant = this.options.store.getTenant(session.tenantId);
    if (tenant === undefined) return { refusal: "This account no longer exists.\n" };
    if (tenant.state !== "active") return { refusal: `This account is ${tenant.state}.\n` };
    const user = this.options.store.getUser(session.userId);
    if (user === undefined || user.state !== "active") return { refusal: "This user is suspended.\n" };
    const membership = this.options.store.membership(session.userId, session.tenantId);
    if (membership === undefined) return { refusal: "You are no longer a member of this account.\n" };
    return { session: { ...session, role: membership.role } };
  }

  /** Who this request is, from its signed cookie. */
  sessionOf(req: IncomingMessage): Session | undefined {
    const cookies = parseCookies(req.headers.cookie);
    return this.signer.verify(cookies.get(SESSION_COOKIE));
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://gateway");
    const route = routeOf(url.pathname, req.method ?? "GET");
    if (this.options.hsts === true) res.setHeader("strict-transport-security", HSTS);
    for (const [name, value] of Object.entries(securityHeaders(req, this.options.publicOrigin))) res.setHeader(name, value);
    // The session is a cookie, which a browser sends whoever wrote the page: what changes something comes from our own page.
    if (originRefusal(req, this.options.publicOrigin, false, this.options.hsts === true) !== undefined) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("This request did not come from this gateway's own page.\n");
      return;
    }

    if (route.kind === "login-page") return this.sendLoginPage(res, undefined, safeNext(url.searchParams.get("next")));
    if (route.kind === "login-submit") return this.handleLogin(req, res);
    if (route.kind === "template-api") return this.handleTemplateApi(req, res, url);
    if (route.kind === "share-page") {
      // A team-only page is for a current member, not for whoever still holds a cookie.
      const cookieSession = this.sessionOf(req);
      const admitted = cookieSession === undefined ? undefined : this.admit(cookieSession);
      const viewer = admitted !== undefined && "session" in admitted ? { tenantId: admitted.session.tenantId } : undefined;
      const page = renderSharePage(this.options.store, route.shareId, viewer);
      res.writeHead(page.status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(page.html);
      return;
    }
    if (route.kind === "logout") {
      res.writeHead(302, {
        location: "/gateway/login",
        "set-cookie": `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`,
      });
      res.end();
      return;
    }

    const cookieSession = this.sessionOf(req);
    if (cookieSession === undefined) {
      // A page navigation gets the login form; anything else gets a status, because redirecting an
      // API call or an image to HTML produces a confusing parse error instead of a clear 401.
      if ((req.headers.accept ?? "").includes("text/html")) {
        res.writeHead(302, { location: "/gateway/login" });
        res.end();
        return;
      }
      res.writeHead(401, { "content-type": "text/plain" });
      res.end("Not signed in.\n");
      return;
    }

    const admitted = this.admit(cookieSession);
    if ("refusal" in admitted) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end(admitted.refusal);
      return;
    }
    const session = admitted.session;

    if (route.kind === "admin") {
      const admin = adminRouteOf(req.method ?? "GET", url.pathname);
      if (admin === undefined) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: `No admin route for ${req.method} ${url.pathname}` }));
        return;
      }
      const parsed = await readJsonBody(req);
      const result = await handleAdmin(admin, parsed, url.searchParams, {
        store: this.options.store,
        allocator: this.options.allocator,
        session,
        ...(this.options.settingsDefaults !== undefined
          ? { settingsDefaults: this.options.settingsDefaults }
          : {}),
        log: this.log,
      });
      res.writeHead(result.status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(result.body));
      return;
    }

    const box = await this.boxFor(session.tenantId);
    if (box === undefined) {
      // Starting, not broken. Said plainly and with a retry, because the alternative — a hung
      // request while an image pulls — looks identical to a system that is down.
      res.writeHead(503, { "content-type": "text/html; charset=utf-8", "retry-after": "5" });
      res.end(
        `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="5">` +
          `<title>Starting your box</title>` +
          `<body style="font:14px system-ui;padding:3rem;max-width:34rem">` +
          `<h1>Starting your box</h1>` +
          `<p>This takes a few seconds the first time, or a few minutes if the image has to be ` +
          `downloaded. This page will retry on its own.</p></body>`
      );
      return;
    }

    this.proxy(req, res, box, url, session);
  }

  /**
   * The tenant's box, allocated if they have none.
   *
   * Returns undefined while a box exists but is not ready, which the caller turns into a page rather
   * than a wait. Allocation errors are logged and reported the same way: a person seeing "starting"
   * and a retry is better served than one watching a spinner.
   */
  private async boxFor(tenantId: string): Promise<BoxHandle | undefined> {
    const existing = await this.options.allocator.find(tenantId);
    if (existing !== undefined) {
      return existing.state === "ready" ? existing : undefined;
    }
    try {
      const created = await this.options.allocator.allocate(tenantId, {
        image: this.options.image,
        env: typeof this.options.boxEnv === "function" ? this.options.boxEnv() : this.options.boxEnv,
      });
      return created.state === "ready" ? created : undefined;
    } catch (error) {
      this.log(
        `could not allocate a box for ${tenantId}: ` +
          (error instanceof Error ? error.message : String(error))
      );
      return undefined;
    }
  }

  /**
   * A box calling about its own templates. The token is the box's own (the one boxd holds), so
   * the caller is a box row, and every check below is against that row — never a session.
   */
  private async handleTemplateApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const route = templateRouteOf(url.pathname, req.method ?? "GET");
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const box = this.options.store.findBoxByToken("box", token);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    if (route === undefined) return json(404, { error: "No such route." });
    if (box === undefined) return json(401, { error: "A box token is needed." });
    const tenant = this.options.store.getTenant(box.tenantId);
    if (tenant === undefined || tenant.state !== "active") return json(403, { error: "This account is not active." });
    const body = req.method === "POST" ? await readJsonBody(req) : {};
    const reply = handleTemplateApi(route, body, box, { store: this.options.store, publicUrl: this.options.publicUrl });
    json(reply.status, reply.body);
  }

  private sendLoginPage(res: ServerResponse, message?: string, next?: string, status?: number): void {
    const body =
      `<!doctype html><meta charset="utf-8"><title>Sign in</title>` +
      `<body style="font:14px system-ui;padding:3rem;max-width:22rem">` +
      `<h1>Sign in</h1>` +
      (message === undefined
        ? ""
        : `<p style="color:#b00">${message.replace(/[<&]/g, character => (character === "<" ? "&lt;" : "&amp;"))}</p>`) +
      `<form method="post" action="/gateway/login">` +
      (next === undefined ? "" : `<input type="hidden" name="next" value="${next.replace(/[<&"]/g, character => ({ "<": "&lt;", "&": "&amp;", '"': "&quot;" })[character] ?? character)}">`) +
      `<p><label>User<br><input name="username" autocomplete="username" autofocus></label></p>` +
      `<p><label>Password<br><input name="password" type="password" ` +
      `autocomplete="current-password"></label></p>` +
      `<p><button>Sign in</button></p></form></body>`;
    res.writeHead(status ?? (message === undefined ? 200 : 401), {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(body);
  }

  private async handleLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    const form = new URLSearchParams(body);
    const username = form.get("username") ?? "";
    const password = form.get("password") ?? "";
    // Where to land after: a share page sends people here with the import in hand, and losing it
    // on the way through the form would make the button on that page a dead end.
    const next = safeNext(form.get("next"));

    // Counted by where it came from and by the name it was for, and asked before the password is compared.
    const attempt = { door: "gateway" as const, address: clientAddress(req, this.options.behindProxy === true, this.options.trustedProxies), peer: clientAddress(req, false), account: username };
    const wait = this.options.signIns?.blocked(attempt);
    if (wait !== undefined) {
      res.setHeader("retry-after", String(wait));
      this.sendLoginPage(res, `Too many attempts. Try again in ${wait}s.`, next, 429);
      return;
    }
    const tenantName = await this.options.identity.authenticate(username, password);
    if (tenantName === undefined) {
      this.options.signIns?.failed(attempt, "wrong-password");
      // One message for both failures: which of the two was wrong is not the visitor's business.
      this.log(`failed sign-in for ${JSON.stringify(username)}`);
      this.sendLoginPage(res, "That user and password did not match.", next);
      return;
    }

    this.options.signIns?.succeeded(attempt);
    const tenant = this.options.store.upsertTenant({ name: tenantName });
    const user = this.options.store.upsertUser({ username });
    // The first person into a tenant owns it; anyone after is a member. Somebody has to be able to
    // invite the second person, and a tenant whose only member cannot manage it is a dead end.
    // An existing membership is never downgraded by signing in again.
    const existing = this.options.store.membership(user.id, tenant.id);
    const role: Role =
      existing?.role ??
      (this.options.store.membersOf(tenant.id).length === 0 ? "owner" : "member");
    const membership = this.options.store.putMembership(user.id, tenant.id, role);

    this.options.store.audit({
      tenantId: tenant.id,
      actor: username,
      action: "signin",
      target: tenant.name,
      // From where, like the tries that did not get in: the record of a sign-in is not only who.
      detail: { userId: user.id, role: membership.role, address: attempt.address, ...(attempt.peer !== attempt.address ? { peer: attempt.peer } : {}) },
    });
    res.writeHead(302, {
      location: next ?? "/",
      "set-cookie":
        `${SESSION_COOKIE}=${this.signer.issue({
          userId: user.id,
          tenantId: tenant.id,
          role: membership.role,
        })}; Path=/; HttpOnly; SameSite=Lax` +
        (this.options.secureCookies === true ? "; Secure" : ""),
    });
    res.end();
  }

  /** The same person and role, signed for a box that checks (S-4); good as long as a session, because a desktop socket asks again while it is open. */
  private signedIdentity(session: Session): Record<string, string> {
    const key = this.options.identityKey;
    return key === undefined ? {} : { [IDENTITY_HEADER]: signIdentity(key, { userId: session.userId, role: session.role }, Date.now() + SESSION_TTL_MS) };
  }

  /** Forwards a request to the tenant's box UI, holding the credential back. */
  private proxy(
    req: IncomingMessage,
    res: ServerResponse,
    box: BoxHandle,
    url: URL,
    session: Session
  ): void {
    const target = new URL(box.uiUrl);
    const headers: Record<string, string | string[]> = {
      ...stripIdentityHeaders(req.headers),
      host: target.host,
      // The box's own credential, added here and never sent to the browser.
      authorization: `Bearer ${box.tokens.ui}`,
      // Who is asking. Set after stripping, so a client that sent `X-Agentbox-Role: owner` had it
      // removed rather than forwarded. The box trusts these only because they arrive with the UI
      // token above, which is the proof the request came through here.
      [USER_HEADER]: session.userId,
      [ROLE_HEADER]: session.role,
      ...this.signedIdentity(session),
    };
    const cookie = forwardableCookies(req.headers.cookie);
    if (cookie === undefined) delete headers.cookie;
    else headers.cookie = cookie;

    const upstream = httpRequest(
      {
        host: target.hostname,
        port: target.port,
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers,
      },
      response => {
        // A box's own Set-Cookie would land on the gateway's origin, where it would collide with
        // the session cookie and be sent to every other tenant's box on the next request.
        const { "set-cookie": _dropped, ...rest } = response.headers;
        res.writeHead(response.statusCode ?? 502, rest);
        response.pipe(res);
      }
    );

    upstream.on("error", error => {
      this.log(`proxy to ${box.externalId} failed: ${error.message}`);
      // The store is told, so the collector and the reaper both see it — this is often the first
      // thing that notices a box has died.
      this.options.store.setBoxState(box.id, "unreachable");
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "text/plain" });
        res.end("Your box is not answering. It is being restarted.\n");
      } else {
        res.end();
      }
    });

    req.pipe(upstream);
  }

  /**
   * The WebSocket upgrade that carries the desktop.
   *
   * Node will not proxy an upgrade, so the handshake is replayed verbatim and the sockets joined —
   * the same shape as the box's own desktop proxy, and for the same reason: everything after the
   * handshake is framed RFB, not HTTP.
   *
   * The session is checked here too. A browser sends cookies on an upgrade but cannot set headers,
   * which is exactly why the session is a cookie; without this check the screen would be reachable
   * without signing in.
   */
  async handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): Promise<void> {
    if (originRefusal(req, this.options.publicOrigin, true, this.options.hsts === true) !== undefined) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const cookieSession = this.sessionOf(req);
    if (cookieSession === undefined) {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    const admitted = this.admit(cookieSession);
    if ("refusal" in admitted) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const session = admitted.session;
    const box = await this.options.allocator.find(session.tenantId);
    if (box === undefined || box.state !== "ready") {
      socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");
      return;
    }

    const target = new URL(box.uiUrl);
    const upstream = netConnect(Number(target.port), target.hostname, () => {
      const forwarded: Record<string, string> = {};
      for (const [key, value] of Object.entries(stripIdentityHeaders(req.headers))) {
        if (key === "cookie" || key === "authorization" || key === "host") continue;
        forwarded[key] = Array.isArray(value) ? value.join(", ") : String(value ?? "");
      }
      forwarded.host = target.host;
      forwarded.authorization = `Bearer ${box.tokens.ui}`;
      forwarded[USER_HEADER] = session.userId;
      forwarded[ROLE_HEADER] = session.role;
      Object.assign(forwarded, this.signedIdentity(session));
      const cookie = forwardableCookies(req.headers.cookie);
      if (cookie !== undefined) forwarded.cookie = cookie;

      const lines = Object.entries(forwarded)
        .map(([key, value]) => `${key}: ${value}\r\n`)
        .join("");
      upstream.write(`GET ${req.url ?? "/"} HTTP/1.1\r\n${lines}\r\n`);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });

    const drop = () => {
      upstream.destroy();
      socket.destroy();
    };
    upstream.on("error", drop);
    socket.on("error", drop);
  }
}

/** A JSON body, or an empty object. A malformed body is a 400 the handler will produce, not a throw. */
async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.method === "GET" || req.method === "DELETE") return {};
  const raw = await readBody(req);
  if (raw.trim() === "") return {};
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    // A login form is a few hundred bytes. Anything larger is a mistake or an attempt.
    if (size > limit) throw new Error("request body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}


