/**
 * The page somebody sees in a browser while their request to join waits for an Admin (docs/106 §8.1, join-waits.ts).
 *
 * The sign-in that asked leaves the page a wait in a cookie only this page is sent, and the page is one address that can
 * be closed, opened again and reloaded: each time it shows where the request stands now. While it is in front it asks
 * again by itself, and loads anew when the answer changed. What the answer is, and that it signs nobody in, is the
 * server's: an approval is shown with a button that signs in through the same channel, which a person who is still
 * signed in there passes in one press.
 */
import type { IncomingMessage } from "node:http";
import { tr } from "../i18n/messages.ts";
import { type AskedSignIn, CHECK_AGAIN_SECONDS, type JoinWaits, WAIT_TTL_MS } from "./join-waits.ts";
import { localeOf } from "./page-locale.ts";
import { joinWaitPage } from "./server-pages.ts";

export const JOIN_WAIT_PATH = "/join-request";
const COOKIE = "lumen-join";

const tokenOf = (req: IncomingMessage | undefined): string | undefined => new RegExp(`(?:^|;\\s*)${COOKIE}=(lbxw_[0-9a-f]{64})(?:;|$)`).exec(req?.headers.cookie ?? "")?.[1];
const cookieOf = (token: string, secure: boolean) => `${COOKIE}=${token}; Path=${JOIN_WAIT_PATH}; ${secure ? "Secure; " : ""}Max-Age=${WAIT_TTL_MS / 1000}; HttpOnly; SameSite=Lax`;

/** At the sign-in that asked to join: the cookie that lets this browser see what becomes of it. Undefined where no wait can be kept. */
export function joinWaitCookie(req: IncomingMessage | undefined, asked: AskedSignIn, deps: { waits: Pick<JoinWaits, "beginOnPage"> | undefined; secure: boolean }): string | undefined {
  const token = deps.waits?.beginOnPage(asked, tokenOf(req));
  return token === undefined ? undefined : cookieOf(token, deps.secure);
}

export interface JoinWaitPageDeps {
  waits: Pick<JoinWaits, "look"> | undefined;
  channels(): readonly { id: string; name: string; type: string }[];
  /** What the request calls its person. */
  nameOf(providerId: string, subject: string): string | undefined;
  /** Whether the channel's bot can write to them when it is decided. */
  canTell(identity: string): boolean;
}
export type JoinWaitReply = { status: 200; body: unknown; type?: "text/html" } | { status: 302; location: string };

/** `GET /join-request`, and `/join-request/state`, which the open page asks. Undefined for any other route. */
export function joinWaitRoute(route: string, req: IncomingMessage, url: URL, deps: JoinWaitPageDeps): JoinWaitReply | undefined {
  if (route !== `GET ${JOIN_WAIT_PATH}` && route !== `GET ${JOIN_WAIT_PATH}/state`) return undefined;
  const token = tokenOf(req), seen = token === undefined ? undefined : deps.waits?.look(token);
  if (route.endsWith("/state")) return { status: 200, body: { state: seen?.state ?? "unknown" } };
  if (seen === undefined) return { status: 302, location: "/login" };
  const locale = localeOf(req, url), door = deps.channels().find(each => each.id === seen.providerId);
  const channel = door === undefined ? seen.providerId : (door.name || door.id).toLowerCase() === door.type ? tr(`page.bootstrap.vendor-${door.type}`, locale) : door.name || door.id;
  const name = deps.nameOf(seen.providerId, seen.identity.slice(seen.providerId.length + 1));
  return { status: 200, type: "text/html", body: joinWaitPage({
    state: seen.state, channel, ...(name !== undefined ? { name } : {}), told: deps.canTell(seen.identity),
    signIn: door === undefined || seen.state === "ended" ? "/login" : `/auth/${encodeURIComponent(door.id)}`, again: CHECK_AGAIN_SECONDS,
  }, locale) };
}
