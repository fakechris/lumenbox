/**
 * A channel's status, said in its reader's language (INV-1702).
 *
 * The status line was fixed in English when the door registered ("set FEISHU_APP_ID and
 * FEISHU_APP_SECRET"), so Settings → Channels read English to a Chinese reader. A line is now a
 * key and its blanks, worded when the list is read; an environment variable's name is a blank and
 * stays as typed. An adapter's own error text has no key and is shown as it came.
 */

import { tr } from "../i18n/messages.ts";
import type { Locale } from "../i18n/locale.ts";

export type StatusLine = { key: string; vars?: Record<string, string | number> } | { text: string };

/**
 * A door's connection as its chip shows it (INV-2856). `running` only says the door was started,
 * and a started door whose socket is down and being retried is not connected.
 */
export type Connection = "connected" | "reconnecting" | "stopped";

/** What a door with a long-lived connection says of it: the words, and which live state they describe. */
export type SocketLine = { key: string; vars?: Record<string, string | number>; connection: Exclude<Connection, "stopped"> };

export interface ChannelStatus {
  name: string;
  configured: boolean;
  running: boolean;
  /** The door's own account of its connection when it gives one; otherwise connected when started. */
  connection: Connection;
  detail: string;
}

export const STARTING: StatusLine = { key: "channel.status.starting" };
export const CONNECTED: StatusLine = { key: "channel.status.connected" };

/** What a person must set before the channel can start: one variable or a pair. */
export function needsEnv(first: string, second?: string): StatusLine {
  return second === undefined ? { key: "channel.status.set-one", vars: { name: first } } : { key: "channel.status.set-two", vars: { first, second } };
}

/**
 * The line of a long-lived connection, said the same way by every door that has one: open, being
 * opened, or lost and being retried. Only an open one is connected; `since` is when it entered the state.
 */
export function socketLine(state: "ready" | "connecting" | "lost", since: number, why?: string, now = Date.now()): SocketLine {
  const minutes = Math.round((now - since) / 60_000);
  if (state === "ready") return { key: "channel.status.socket-ready", vars: { minutes }, connection: "connected" };
  if (state === "connecting") return { key: "channel.status.socket-connecting", vars: { minutes }, connection: "reconnecting" };
  return { ...(why !== undefined ? { key: "channel.status.socket-lost-why", vars: { minutes, why } } : { key: "channel.status.socket-lost", vars: { minutes } }), connection: "reconnecting" };
}

/**
 * One row of the channel list. A started door that reports its socket is listed by that report, in
 * state and in words; one that reports nothing is connected from the moment it started, as before.
 */
export function listed(status: Omit<ChannelStatus, "detail" | "connection">, line: StatusLine | string, socket: SocketLine | undefined, locale: Locale): ChannelStatus {
  if (!status.running) return { ...status, connection: "stopped", detail: statusText(line, locale) };
  return { ...status, connection: socket?.connection ?? "connected", detail: statusText(socket ?? line, locale) };
}

/** A plain string is text as written, which is how a test and an adapter's error say it. */
export function statusText(line: StatusLine | string, locale: Locale): string {
  if (typeof line === "string") return line;
  return "text" in line ? line.text : tr(line.key, locale, line.vars ?? {});
}
