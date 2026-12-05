/**
 * The installation's half of wake-only push (docs/110 §5, INV-2215, wired by INV-2326): send the
 * gateway `{ to, connId, seq }` for each phone to wake, and say which capabilities it answered
 * `DeviceNotRegistered` for, so the device store forgets them.
 *
 * Nothing else lives here. Which devices are woken and how they asked to be is the device store's
 * (src/web/device-credentials.ts); what a wake is about and the words a phone fetches for it are the
 * client API's (src/web/client-api/push.ts), read off the change ledger — the `seq` a phone is sent
 * is a change record's.
 */

import type { PushTicket } from "./gateway-server.ts";

/** One phone to wake: the gateway's capability for it and the app's own handle for this connection. */
export interface WakeTarget {
  readonly token: string;
  readonly connId: string;
}

/** Quiet hours: local `HH:MM` in an IANA time zone, from `from` until `until`. What they hold back is wake-rules.ts's. */
export interface QuietHours {
  readonly from: string;
  readonly until: string;
  readonly timeZone: string;
}

const minutesOf = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** Whether `date` falls in these quiet hours, in their time zone. A window that crosses midnight (22:00–07:00) is one window. */
export function isWithinQuietHours(quiet: QuietHours | undefined, date: Date): boolean {
  if (quiet === undefined) return false;
  const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: quiet.timeZone }).formatToParts(date);
  const now = Number(parts.find(part => part.type === "hour")!.value) * 60 + Number(parts.find(part => part.type === "minute")!.value);
  const from = minutesOf(quiet.from), until = minutesOf(quiet.until);
  if (from === until) return false;
  return from < until ? now >= from && now < until : now >= from || now < until;
}

/** Whether a time zone is one this runtime knows: quiet hours in an unknown one are refused when they are set, not ignored later. */
export function knownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** The most recipients the gateway takes in one request (gateway-server.ts). */
const BATCH = 100;

/**
 * Wakes these phones for change `seq`: `[{ to, connId, seq }]`, at most a hundred a request, and nothing more — no title,
 * no text, no server address. Says each capability the gateway called gone to `gone` as its batch is answered, so a later
 * batch that fails loses none of them; answers how many the gateway took. A gateway that does not answer, answers an error,
 * or redirects (which would carry the capabilities somewhere unchecked) is an error for the caller to log: nothing is
 * retried, and the phone is not told.
 */
export async function sendWakes(
  gatewayUrl: string, targets: readonly WakeTarget[], seq: number,
  options: { gone?: (token: string) => void; ticket?: (token: string, ticket: PushTicket) => void; fetchImpl?: typeof fetch } = {},
): Promise<{ sent: number; gone: string[] }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let sent = 0;
  const gone: string[] = [];
  for (let start = 0; start < targets.length; start += BATCH) {
    const batch = targets.slice(start, start + BATCH);
    const answer = await fetchImpl(`${gatewayUrl}/v1/push/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(batch.map(target => ({ to: target.token, connId: target.connId, seq }))),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!answer.ok) throw new Error(`the push gateway answered ${answer.status}`);
    const tickets = ((await answer.json()) as { data?: PushTicket[] }).data;
    if (!Array.isArray(tickets)) throw new Error("the push gateway answered without tickets");
    // A ticket per recipient, in the order they were sent.
    tickets.slice(0, batch.length).forEach((ticket, at) => {
      options.ticket?.(batch[at]!.token, ticket);
      if (ticket.status === "ok") sent += 1;
      else if (ticket.details?.error === "DeviceNotRegistered") { gone.push(batch[at]!.token); options.gone?.(batch[at]!.token); }
    });
  }
  return { sent, gone };
}
