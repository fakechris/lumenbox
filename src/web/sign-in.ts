/**
 * How a person comes in through the web (INV-1701). There is one sign-in, with two ways to
 * present yourself: an invite code (`POST /api/login`), or a Feishu or DingTalk door (`/auth/<door>`,
 * the OAuth dance in `door-sign-in.ts`). Either way the answer is the same session cookie, issued to
 * a person already on the roster or admitted by the code; an account nobody linked gets the
 * knock instructions, never a session. Who the person is and what they may do is then
 * `GET /api/me` — the app's join window (electron/organisations.cjs) reads it, and so will an
 * organisation issuing node credentials to its Admins (INV-1697).
 *
 * What lives here is what both pages and the invite route need to agree on: which doors a person
 * may sign in through, how they appear on `/login`, and the link an Admin hands out.
 */

import type { Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";

export type SignInDoor = { id: string; name: string; type: WebSignInType };

/** Where `LOGIN_HTML` takes its doors: replaced by nothing when there are none. */
export const SIGN_IN_DOORS_MARKER = "<!--sign-in-doors-->";

export function wantsHtml(accept: string | undefined): boolean {
  return (accept ?? "").split(",").some(value => {
    const [type, ...params] = value.trim().toLowerCase().split(";");
    return type?.trim() === "text/html" && !params.some(param => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(param));
  });
}

export function signInCallbackUrl(publicUrl: string | undefined, channelId: string): string | undefined {
  const base = publicUrl?.trim().replace(/\/+$/, "");
  return base ? `${base}/auth/${channelId}/callback` : undefined;
}

/**
 * Validate and normalize an installation's web sign-in base URL (`AGENTBOX_PUBLIC_URL`),
 * or return `{ clear: true }` when cleared, or `{ error }` when invalid.
 */
export function parsePublicUrlInput(
  raw: unknown,
  requireHttps: boolean,
): { url: string | null } | { error: "public-url-invalid" | "public-url-https" } {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (trimmed === "") return { url: null };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { error: "public-url-invalid" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { error: "public-url-invalid" };
  if (parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "") {
    return { error: "public-url-invalid" };
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (cleanPath !== "") return { error: "public-url-invalid" };
  if (requireHttps && parsed.protocol !== "https:") return { error: "public-url-https" };
  return { url: parsed.origin };
}

/**
 * The doors a person may sign in through on the web: Feishu and DingTalk doors whose app is set
 * (INV-729), and only on an installation with a public address — the vendor sends the person back to
 * it, so without one the button would lead to a refusal (`public-url-unset`). WeCom joins when it has
 * a door.
 */
/** The door types a person can sign in through on the web; `door-sign-in.ts` has one sign-in per type. */
export const WEB_SIGN_IN_TYPES = ["feishu", "dingtalk"] as const;
export type WebSignInType = (typeof WEB_SIGN_IN_TYPES)[number];
export const signsInOnWeb = (type: string): type is WebSignInType => (WEB_SIGN_IN_TYPES as readonly string[]).includes(type);

export function webSignInDoors(
  records: readonly { id: string; name: string; type: string }[],
  credentialsSet: (record: { id: string; type: string }) => boolean,
  publicUrl: string | undefined,
): SignInDoor[] {
  if (publicUrl === undefined || publicUrl.trim() === "") return [];
  return records.filter(record => signsInOnWeb(record.type) && credentialsSet(record)).map(record => ({ id: record.id, name: record.name || record.id, type: record.type as WebSignInType }));
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

/** What a person calls a channel: the name an Admin gave it, or the vendor's while it still has the default one. */
const channelLabel = (door: SignInDoor, locale: Locale) =>
  door.name.toLowerCase() === door.type ? tr(`page.bootstrap.vendor-${door.type}`, locale) : door.name;

/** One way to sign in again: straight to a channel (`channel`, as the person calls it), or the sign-in page. */
export type SignInAgainWay = { href: string; channel?: string };

/**
 * Where somebody whose sign-in is too old signs in again and lands back on `next` (`sign-in-again`, recent-sign-in.ts):
 * the channel this session came through, so that they return as the same person; else the ones they are linked to; else
 * the sign-in page. `doorsOf` is the channel of each of their sign-ins, this session's first.
 */
export function signInAgainWays(doors: readonly SignInDoor[], doorsOf: readonly string[], next: string, locale: Locale): SignInAgainWay[] {
  const query = "?next=" + encodeURIComponent(next);
  const mine = doors.filter(door => doorsOf.includes(door.id)), same = mine.filter(door => door.id === doorsOf[0]);
  const ways = (same.length ? same : mine).map(door => ({ href: `/auth/${encodeURIComponent(door.id)}${query}`, channel: channelLabel(door, locale) }));
  return ways.length ? ways : [{ href: "/login" + query }];
}

/** The sign-in page with one "Sign in with <door>" button per door, above the invite-code form. */
export function loginPageWithDoors(page: string, doors: readonly SignInDoor[], locale: Locale, next?: string, invitations = true): string {
  if (!invitations) {
    page = page.replace(/<!--invite-->[\s\S]*?<!--\/invite-->/g, "").replace(/\/\*invite\*\/[\s\S]*?\/\*\/invite\*\//g, "");
  }
  const query = next === undefined ? "" : "?next=" + encodeURIComponent(next);
  if (next !== undefined) page = page.replace('data-next=""', () => `data-next="${escapeHtml(next)}"`);
  if (doors.length === 0) return page.replace(SIGN_IN_DOORS_MARKER, invitations ? "" : `<p class="note">${escapeHtml(tr("page.login.no-channel", locale))}</p>`);
  const buttons = doors
    .map(door => `<a class="door" data-sign-in-door="${escapeHtml(door.id)}" href="/auth/${encodeURIComponent(door.id)}${query}">${escapeHtml(tr("page.login.with-channel", locale, { channel: channelLabel(door, locale) }))}</a>`)
    .join("");
  const alternative = invitations ? `<p class="note">${escapeHtml(tr("page.login.or-code", locale))}</p>` : "";
  return page.replace(SIGN_IN_DOORS_MARKER, `<div class="doors">${buttons}</div>${alternative}`);
}

/**
 * The invite as a link: `<public address>/login?code=…`, which the sign-in page fills in and the
 * app's "join an organisation" accepts as typed. Without a public address there is no link to give
 * — the address this server is bound to is wrong for anybody else — so the answer says why instead.
 */
export function invitationLink(publicUrl: string | undefined, code: string): { link: string } | { linkUnavailable: "public-url-unset" } {
  const base = publicUrl?.trim().replace(/\/+$/, "") ?? "";
  if (base === "") return { linkUnavailable: "public-url-unset" };
  return { link: `${base}/login?code=${encodeURIComponent(code)}` };
}
