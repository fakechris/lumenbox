/**
 * Joining, wired once for the server (docs/111 §2.1): who is told what (join-notices.ts), the page that waits in a browser
 * (join-wait-page.ts), and what runs by the clock: the sweep for requests nobody was told of, and a directory's daily read.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { ChannelAdapter } from "../channels/manager.ts";
import type { Activations } from "../host/activations.ts";
import type { DirectorySource } from "../host/directory.ts";
import type { Locale } from "../i18n/locale.ts";
import type { admission } from "./activation-routes.ts";
import type { AdminAlerts } from "./admin-alerts.ts";
import { JOIN_NOTICES_FILE, JoinNotices, personDoor } from "./join-notices.ts";
import { joinWaitCookie, joinWaitRoute } from "./join-wait-page.ts";
import type { JoinWaits } from "./join-waits.ts";

const SWEEP_MS = 30_000, DIRECTORY_MS = 60 * 60_000;

export interface JoiningDeps {
  home: string;
  activations: Activations;
  admission: ReturnType<typeof admission>;
  sourceOf(door: string): DirectorySource | undefined;
  doors(): readonly { id: string; name: string; type: string }[];
  alerts: Pick<AdminAlerts, "joins">;
  adapter(key: string): ChannelAdapter | undefined;
  locale(door: string): Locale;
  publicUrl(): string | undefined;
  secureCookies(): boolean;
  waits: JoinWaits | undefined;
  send(res: ServerResponse, status: number, body: unknown, type?: string): void;
  log(line: string): void;
}

export function startJoining(deps: JoiningDeps) {
  const { admission: desk, log } = deps, doorIds = () => deps.doors().map(door => door.id);
  const notices = new JoinNotices(join(deps.home, JOIN_NOTICES_FILE), {
    activations: deps.activations, waiting: () => desk.waiting(doorIds()), tellAdmins: (text, link) => deps.alerts.joins(text, link),
    locale: deps.locale, publicUrl: deps.publicUrl, log, ...personDoor(deps.adapter, door => deps.doors().find(each => each.id === door)?.type),
  });
  const timers = [setInterval(() => { void notices.sweep(); }, SWEEP_MS), setInterval(() => { void desk.refreshStale(doorIds()); }, DIRECTORY_MS)];
  for (const timer of timers) timer.unref();
  return {
    decided: notices.decided.bind(notices),
    adminsReached: notices.reached.bind(notices),
    /** Somebody who asked in the chat was let in from there (`POST /api/channels/approve`). */
    approvedInChat(identity: string, by: string): void {
      const colon = identity.indexOf(":"), source = deps.sourceOf(identity.slice(0, colon));
      if (source !== undefined) void notices.decided(source, [{ subject: identity.slice(colon + 1), asked: true }], "approved", by);
    },
    /** At a sign-in that asked to join: the cookie its browser waits with. */
    cookie: (req: IncomingMessage | undefined, asked: { providerId: string; identity: string }) =>
      joinWaitCookie(req, { ...asked, source: desk.sourceOfDoor(asked.providerId) }, { waits: deps.waits, secure: deps.secureCookies() }),
    /** Answers the page that waits; false for any other route. */
    page(route: string, req: IncomingMessage, url: URL, res: ServerResponse): boolean {
      const reply = joinWaitRoute(route, req, url, { waits: deps.waits, channels: deps.doors, canTell: identity => notices.canTell(identity), nameOf: desk.askedName });
      if (reply === undefined) return false;
      res.setHeader("cache-control", "no-store");
      if (reply.status === 302) { res.writeHead(302, { location: reply.location }); res.end(); } else deps.send(res, 200, reply.body, reply.type);
      return true;
    },
    stop(): void { for (const timer of timers) clearInterval(timer); },
  };
}
