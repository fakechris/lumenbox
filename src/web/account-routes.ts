/**
 * Multi-account sign-in, identity switching, and logout for web sessions.
 *
 * Each signed-in organisation account in a browser is stored as an independently HMAC-signed
 * session token inside HttpOnly cookies (`agentbox_who` for the active session, `agentbox_accounts`
 * for all saved sessions in this browser). Every read validates signatures, roster membership, and
 * revocation epochs; raw session tokens are never returned to page JavaScript.
 */

import type { IncomingMessage } from "node:http";
import { redeemInvite } from "../host/invite-redeem.ts";
import type { Principals, Role } from "../host/principals.ts";
import { apiError } from "./api-error.ts";
import { parseCookies } from "./auth.ts";
import type { InviteStore } from "./invite-store.ts";
import {
  clearSessionCookie,
  clearUiCookie,
  makeAccountsCookie,
  makeSession,
  MAX_SESSION_ACCOUNTS,
  newWebIdentity,
  readAccountSessions,
  readSession,
  SESSION_ACCOUNTS_COOKIE,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  sessionCookieForRaw,
} from "./session.ts";
import type { SessionEpochs } from "./session-epochs.ts";

export interface BrowserAccount {
  principalId: string;
  identity: string;
  name: string;
  role: Role;
  label: string;
  active: boolean;
}

interface ValidAccountEntry extends BrowserAccount {
  raw: string;
}

export interface AccountSessionDeps {
  principals: Pick<Principals, "isKnown" | "resolve" | "installation">;
  epochs: Pick<SessionEpochs, "of">;
  sessionSecret: string;
  secureCookies: boolean;
  roleLabel: (installation: ReturnType<Principals["installation"]>, principalId: string | undefined, role: Role) => string;
}

export interface AccountRouteDeps extends AccountSessionDeps {
  readJson: () => Promise<Record<string, unknown>>;
  log: (line: string) => void;
  onChanged?: () => void;
  gateway?: boolean;
}

export interface AccountRouteReply {
  status: number;
  body: unknown;
  setCookie?: string[];
}

function publicAccount(entry: ValidAccountEntry, active = entry.active): BrowserAccount {
  return {
    principalId: entry.principalId,
    identity: entry.identity,
    name: entry.name,
    role: entry.role,
    label: entry.label,
    active,
  };
}

function validateRaw(
  raw: string,
  deps: AccountSessionDeps,
): Omit<ValidAccountEntry, "active"> | undefined {
  const session = readSession(raw, deps.sessionSecret);
  if (session === undefined) return undefined;
  if (!deps.principals.isKnown(session.identity)) return undefined;
  const person = deps.principals.resolve(session.identity);
  if (session.epoch < deps.epochs.of(person.id)) return undefined;
  return {
    raw,
    principalId: person.id,
    identity: session.identity,
    name: person.name,
    role: person.role,
    label: deps.roleLabel(deps.principals.installation(), person.id, person.role),
  };
}

function readValidAccounts(
  cookieHeader: string | undefined,
  deps: AccountSessionDeps,
): { activePrincipalId: string | null; entries: ValidAccountEntry[] } {
  const cookies = parseCookies(cookieHeader);
  const activeRaw = cookies.get(SESSION_COOKIE);
  const activeValid = activeRaw !== undefined ? validateRaw(activeRaw, deps) : undefined;
  const activePrincipalId = activeValid?.principalId ?? null;

  const byPrincipal = new Map<string, ValidAccountEntry>();
  if (activeValid !== undefined) {
    byPrincipal.set(activeValid.principalId, { ...activeValid, active: true });
  }
  for (const item of readAccountSessions(cookies.get(SESSION_ACCOUNTS_COOKIE), deps.sessionSecret)) {
    const valid = validateRaw(item.raw, deps);
    if (valid === undefined) continue;
    if (!byPrincipal.has(valid.principalId)) {
      byPrincipal.set(valid.principalId, {
        ...valid,
        active: valid.principalId === activePrincipalId,
      });
    }
  }
  return { activePrincipalId, entries: [...byPrincipal.values()].slice(0, MAX_SESSION_ACCOUNTS) };
}

/** Valid signed-in accounts currently held in this browser's cookies (never exposes tokens). */
export function listBrowserAccounts(
  cookieHeader: string | undefined,
  deps: AccountSessionDeps,
): BrowserAccount[] {
  return readValidAccounts(cookieHeader, deps).entries.map(entry => publicAccount(entry));
}

/** The account half of `GET /api/me`: how this browser is signed in, who else it holds, and whether there is anything to sign out of. */
export function accountView(cookieHeader: string | undefined, deps: AccountSessionDeps, gateway: boolean) {
  const accounts = gateway ? [] : listBrowserAccounts(cookieHeader, deps);
  return {
    authMode: gateway ? "gateway" as const : "session" as const,
    accounts,
    // A personal installation opened with its own credential: one person, and no sign-in page that could let them back in.
    signOut: gateway || accounts.length > 0 || deps.principals.installation().mode === "organisation",
  };
}

/**
 * Issues Set-Cookie headers for a new sign-in while preserving other valid signed-in accounts
 * already held by this browser.
 */
export function signInCookies(
  cookieHeader: string | undefined,
  identity: string,
  principalId: string,
  deps: AccountSessionDeps,
): string[] {
  const freshRaw = makeSession(identity, deps.sessionSecret, deps.epochs.of(principalId));
  const existing = readValidAccounts(cookieHeader, deps).entries
    .filter(entry => entry.principalId !== principalId)
    .map(entry => entry.raw);
  const merged = [freshRaw, ...existing].slice(0, MAX_SESSION_ACCOUNTS);
  if (merged.length <= 1) {
    return [sessionCookieForRaw(freshRaw, deps.secureCookies)];
  }
  return [
    sessionCookieForRaw(freshRaw, deps.secureCookies),
    makeAccountsCookie(merged, deps.secureCookies),
  ];
}

/**
 * Handles `/api/accounts`, `/api/accounts/switch`, and `/api/logout` before the main auth gate
 * (each route validates the browser's own signed HttpOnly cookies directly).
 */
export async function accountRoute(
  route: string,
  req: IncomingMessage,
  deps: AccountRouteDeps,
): Promise<AccountRouteReply | undefined> {
  if (
    route !== "GET /api/accounts" &&
    route !== "POST /api/accounts/switch" &&
    route !== "POST /api/logout"
  ) {
    return undefined;
  }

  if (deps.gateway) {
    if (route === "GET /api/accounts") {
      return { status: 200, body: { accounts: [], activePrincipalId: null } };
    }
    if (route === "POST /api/accounts/switch") {
      return { status: 400, body: apiError("sign-in-needed") };
    }
    return {
      status: 200,
      body: { ok: true, signedOut: true, remaining: [], redirect: "/gateway/logout" },
    };
  }

  const current = readValidAccounts(req.headers.cookie, deps);

  if (route === "GET /api/accounts") {
    return {
      status: 200,
      body: {
        accounts: current.entries.map(entry => publicAccount(entry)),
        activePrincipalId: current.activePrincipalId,
      },
    };
  }

  let body: Record<string, unknown> = {};
  try {
    body = await deps.readJson();
  } catch {
    body = {};
  }

  if (route === "POST /api/accounts/switch") {
    const targetPrincipal = typeof body.principalId === "string" ? body.principalId.trim() : "";
    const targetIdentity = typeof body.identity === "string" ? body.identity.trim() : "";
    const match = current.entries.find(entry =>
      (targetPrincipal !== "" && entry.principalId === targetPrincipal) ||
      (targetIdentity !== "" && entry.identity === targetIdentity),
    );
    if (match === undefined) {
      return { status: 401, body: apiError("sign-in-needed") };
    }
    const orderedRaws = [
      match.raw,
      ...current.entries.filter(entry => entry.principalId !== match.principalId).map(entry => entry.raw),
    ];
    const updatedAccounts = current.entries.map(entry =>
      publicAccount(entry, entry.principalId === match.principalId),
    );
    deps.onChanged?.();
    deps.log(`web account switch: ${match.name} (${match.principalId})`);
    return {
      status: 200,
      setCookie: [
        sessionCookieForRaw(match.raw, deps.secureCookies),
        makeAccountsCookie(orderedRaws, deps.secureCookies),
      ],
      body: {
        ok: true,
        account: publicAccount(match, true),
        accounts: updatedAccounts,
      },
    };
  }

  // POST /api/logout
  const scope = body.scope === "all" ? "all" : "current";
  const targetPrincipal = typeof body.principalId === "string" ? body.principalId.trim() : "";

  if (scope === "all") {
    deps.onChanged?.();
    deps.log("web logout: signed out all accounts in browser");
    return {
      status: 200,
      setCookie: [
        clearSessionCookie(deps.secureCookies),
        makeAccountsCookie([], deps.secureCookies),
        clearUiCookie(deps.secureCookies),
      ],
      body: { ok: true, signedOut: true, remaining: [], redirect: "/login" },
    };
  }

  if (targetPrincipal !== "" && targetPrincipal !== current.activePrincipalId) {
    const remainingEntries = current.entries.filter(entry => entry.principalId !== targetPrincipal);
    deps.onChanged?.();
    deps.log(`web logout: removed saved account ${targetPrincipal}`);
    return {
      status: 200,
      setCookie: [makeAccountsCookie(remainingEntries.map(entry => entry.raw), deps.secureCookies)],
      body: {
        ok: true,
        signedOut: false,
        remaining: remainingEntries.map(entry => publicAccount(entry)),
      },
    };
  }

  // Sign out the active account (or operator session) and land on /login; any other saved accounts remain switchable.
  const removeId = targetPrincipal !== "" ? targetPrincipal : current.activePrincipalId;
  const remainingEntries = removeId === null
    ? current.entries
    : current.entries.filter(entry => entry.principalId !== removeId);
  deps.onChanged?.();
  deps.log(`web logout: signed out ${removeId ?? "operator"}`);
  return {
    status: 200,
    setCookie: [
      clearSessionCookie(deps.secureCookies),
      makeAccountsCookie(remainingEntries.map(entry => entry.raw), deps.secureCookies),
      clearUiCookie(deps.secureCookies),
    ],
    body: {
      ok: true,
      signedOut: true,
      remaining: remainingEntries.map(entry => publicAccount(entry, false)),
      redirect: "/login",
    },
  };
}

export interface InviteLoginDeps extends AccountRouteDeps {
  principals: Principals;
  invites: Pick<InviteStore, "get" | "delete" | "enabled">;
  waitFor(source: string): number | undefined;
  recordCodeFailure(source: string): boolean;
  source: string;
  signInFailed(reason: string): void;
  signInSucceeded(account: string): void;
  retryHeader: boolean;
}

/** Redeems an invite code for `POST /api/login` and merges the new session into `agentbox_accounts`. */
export async function inviteLoginRoute(
  req: IncomingMessage,
  deps: InviteLoginDeps,
): Promise<AccountRouteReply & { retryAfter?: number }> {
  if (!deps.invites.enabled) {
    deps.signInFailed("invites-disabled");
    return { status: 403, body: apiError("invites-disabled") };
  }
  const limited = () => {
    const wait = deps.waitFor(deps.source);
    if (wait === undefined) return;
    return {
      status: 429, body: apiError("code-attempts", { seconds: wait }),
      ...(deps.retryHeader ? { retryAfter: wait } : {}),
    };
  };
  const early = limited();
  if (early) return early;
  const body = await deps.readJson();
  // Other redemptions or a policy change may have finished while the request body arrived.
  const late = limited();
  if (late) return late;
  if (!deps.invites.enabled) return { status: 403, body: apiError("invites-disabled") };
  const code = String(body.code ?? "").trim().toUpperCase();
  const invite = deps.invites.get(code);
  if (invite === undefined || invite.expiresAt < Date.now()) {
    deps.invites.delete(code);
    if (deps.recordCodeFailure(deps.source)) {
      deps.log(`web login: too many wrong codes from ${deps.source}; refusing codes for a while`);
    }
    deps.signInFailed("wrong-code");
    return { status: 400, body: { ...apiError("code-not-live") } };
  }
  const identity = newWebIdentity();
  const name = String(body.name ?? "").trim().slice(0, 60);
  if (invite.principalId === undefined && name === "") {
    return { status: 400, body: apiError("say-who-you-are") };
  }
  deps.invites.delete(code);
  const redeemed = redeemInvite(
    deps.principals,
    invite,
    identity,
    name,
    Date.now() + SESSION_MAX_AGE_SECONDS * 1_000,
  );
  if (redeemed.kind === "gone") return { status: 409, body: apiError("invite-person-gone") };
  const setCookie = signInCookies(req.headers.cookie, identity, redeemed.person.id, deps);
  deps.signInSucceeded(redeemed.person.id);
  deps.log(
    `web login: ${
      redeemed.kind === "linked"
        ? `${identity} linked to ${redeemed.person.name}`
        : `${name} joined as ${invite.role}`
    }`,
  );
  return { status: 200, setCookie, body: { name: redeemed.person.name, role: redeemed.person.role } };
}
