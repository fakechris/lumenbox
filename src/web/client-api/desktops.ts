/**
 * Watching an agent's desktop from a client (docs/106 §4.2 Desktop, §5 R6; docs/110 §4; INV-2214).
 *
 * A client holds no page session, so it cannot use the page's ticket (desktop-streams.ts, issued by redirecting the desktop page
 * to itself). It asks `POST /desktops/{agentId}/tickets` instead and gets one of these: one person, one credential, one desktop,
 * one use within 60 seconds, read-only — `control` is not offered (a device has no `desktop:control`; v1 watches). The socket
 * opened with it is the sandbox's view-only stream (`/vnc-ro/`) whatever is sent on it.
 *
 * Where the socket arrives decides nothing by itself. Over HTTPS it comes to `/desktop/[b/<box>/]<n>/websockify?ticket=…`; through
 * the encrypted relay (a personal installation, phone-relay.ts) to `/vnc-ro/<n>/websockify?ticket=…` on a socket the relay names
 * `relay:<device>`. A relay socket never looks like this machine, but at the local level the page's own sockets need no ticket,
 * so a relay socket is held to a ticket explicitly — and only the device the ticket was issued to may spend it there.
 *
 * The open stream is asked again whenever somebody's access changes (open-desktops.ts `recheck`): the credential still works and
 * its person may still enter the box, or it closes.
 */

import { randomBytes } from "node:crypto";
import type { BoxClient } from "../../box/client.ts";
import { mayDrive } from "../auth.ts";
import { desktopClipboard } from "../desktop-clipboard.ts";
import { type Call, refuse } from "./frame.ts";
import { apiTime } from "./times.ts";
import { sightOf } from "./visibility.ts";

export const DESKTOP_TICKET_TTL_MS = 60_000;
/** A client's ticket, told apart from the page's by its prefix. */
export const CLIENT_TICKET_PREFIX = "lbxt_";

interface ClientTicket { personId: string; credentialId: string; agentId: string; boxId: string; display: number; expiresAt: number; used: boolean }

/** What a socket that came with a client's ticket is let into, or why not. */
export type DesktopAdmission =
  | { refused: string }
  | { boxId: string; display: number; agentId: string; upstream: string; personId: string; credentialId: string; via: string; mayStay(): boolean };

/** What the ticket operation and the socket's gate read (mount.ts wires it). */
export interface DesktopAccess {
  /** Where an agent's desktop is: its box and display; undefined when its sandbox has none to watch now. */
  desktopOf(agentId: string): { boxId: string; display: number; path: string; relayPath: string } | undefined;
  issue(ticket: Omit<ClientTicket, "expiresAt" | "used">): { ticket: string; expiresAt: number };
  boxClient(agentId: string): BoxClient | undefined;
}

/** The live client tickets, in memory: a restart forgets every one, which is right for a credential a minute long. */
export class ClientDesktopTickets {
  private readonly tickets = new Map<string, ClientTicket>();
  constructor(private readonly now: () => number = () => Date.now()) {}

  issue(ticket: Omit<ClientTicket, "expiresAt" | "used">): { ticket: string; expiresAt: number } {
    const now = this.now();
    for (const [value, held] of this.tickets) if (held.expiresAt + DESKTOP_TICKET_TTL_MS < now) this.tickets.delete(value);
    const value = `${CLIENT_TICKET_PREFIX}${randomBytes(24).toString("base64url")}`;
    const expiresAt = now + DESKTOP_TICKET_TTL_MS;
    this.tickets.set(value, { ...ticket, expiresAt, used: false });
    return { ticket: value, expiresAt };
  }

  /**
   * The gate for a socket: undefined when it is not a client's (the page's own gate then answers it). `relayDevice` is the device a
   * relay socket came from. `live` asks whether the credential works and its person may still enter the box, now and later.
   */
  admit(pathname: string, search: string, relayDevice: string | undefined, live: (ticket: { personId: string; credentialId: string; boxId: string }) => boolean, defaultBoxId: string): DesktopAdmission | undefined {
    const params = new URLSearchParams(search), value = params.get("ticket") ?? undefined;
    if (relayDevice === undefined && value?.startsWith(CLIENT_TICKET_PREFIX) !== true) return undefined;
    // Through the relay a ticket is always asked for, at every level: the socket is a phone's, never this machine's.
    if (value === undefined || value === "") return { refused: "ticket-missing" };
    const ticket = this.tickets.get(value);
    if (ticket === undefined) return { refused: "ticket-unknown" };
    if (ticket.used) return { refused: "ticket-used" };
    ticket.used = true; // one use: spent here, whether or not the box then answers
    if (ticket.expiresAt <= this.now()) return { refused: "ticket-expired" };
    const direct = /^\/desktop\/(?:b\/([A-Za-z0-9_-]+)\/)?(\d+)(\/[\w./-]*)?$/.exec(pathname), relayed = /^\/vnc-ro\/(\d+)(\/[\w./-]*)?$/.exec(pathname);
    const at = relayDevice !== undefined ? (relayed === null ? undefined : { boxId: ticket.boxId, display: Number(relayed[1]), rest: relayed[2] ?? "/" })
      : direct === null ? undefined : { boxId: direct[1] ?? defaultBoxId, display: Number(direct[2]), rest: direct[3] ?? "/" };
    if (at === undefined || at.boxId !== ticket.boxId || at.display !== ticket.display) return { refused: "ticket-other-desktop" };
    if (relayDevice !== undefined && relayDevice !== ticket.credentialId) return { refused: "ticket-other-person" };
    const holder = { personId: ticket.personId, credentialId: ticket.credentialId, boxId: ticket.boxId };
    if (!live(holder)) return { refused: "ticket-other-person" };
    params.delete("ticket");
    const query = params.toString();
    return {
      boxId: ticket.boxId, display: ticket.display, agentId: ticket.agentId, personId: ticket.personId, credentialId: ticket.credentialId,
      via: `${ticket.credentialId.startsWith("dev_") ? "device" : "token"}:${ticket.credentialId}`,
      // The sandbox's view-only stream, always: nothing sent on it drives the desktop.
      upstream: `/vnc-ro/${ticket.display}${at.rest}${query === "" ? "" : `?${query}`}`,
      mayStay: () => live(holder),
    };
  }
}

function reachableDesktopAgent(call: Call): string {
  const agentId = String(call.params.agentId);
  if (!call.deps.world.agents().some(agent => agent.id === agentId) || !sightOf(call).agent(agentId)) return refuse("api-not-found");
  return agentId;
}

export function issueDesktopTicket(call: Call) {
  const agentId = reachableDesktopAgent(call);
  if (call.body.mode === "control") return refuse("desktop-control-refused");
  const desktop = call.deps.desktops.desktopOf(agentId);
  if (desktop === undefined) return refuse("desktop-unavailable");
  const { person, credential } = call.caller!;
  const { ticket, expiresAt } = call.deps.desktops.issue({ personId: person.id, credentialId: credential.id, agentId, boxId: desktop.boxId, display: desktop.display });
  return {
    ticket, path: `${desktop.path}?ticket=${ticket}`, relayPath: `${desktop.relayPath}?ticket=${ticket}`, mode: "view",
    expiresInSeconds: DESKTOP_TICKET_TTL_MS / 1000, expiresAt: apiTime(new Date(expiresAt).toISOString()),
  };
}

export async function useDesktopClipboard(call: Call) {
  const agentId = String(call.params.agentId);
  const desktop = call.deps.desktops.desktopOf(agentId);
  if (desktop === undefined) return refuse("desktop-unavailable");
  const client = call.deps.desktops.boxClient(agentId);
  if (client === undefined) return refuse("desktop-unavailable");
  const displays = await client.listDisplays().catch(() => []);
  if (!displays.some(display => display.index === desktop.display)) return refuse("desktop-unavailable");
  call.reauthorize();
  const current = call.deps.desktops.desktopOf(agentId);
  if (current?.boxId !== desktop.boxId || current.display !== desktop.display) return refuse("desktop-unavailable");
  const box = call.deps.desktops.boxClient(agentId);
  if (box === undefined) return refuse("desktop-unavailable");
  const answer = await desktopClipboard(box, current.display, call.body);
  if (answer.status !== 200 || !("text" in answer.body)) return refuse("desktop-clipboard-failed");
  const { text, pasted } = answer.body;
  return { text, ...(pasted === true ? { pasted } : {}) };
}

export function authorizeDesktopClipboard(call: Call): void {
  const { person } = call.caller!;
  reachableDesktopAgent(call);
  if (!mayDrive({ userId: person.id, role: person.role })) refuse("desktop-clipboard-refused");
}
