/**
 * The help webhook (INV-3000): one more door the host's own messages go through.
 *
 * Nothing here decides that a person is needed, and nothing here keeps its own record of what was
 * sent. The exception list decides and dedupes (an episode is one failure window, help-events.ts);
 * the outbox carries it (outbox.ts, outbox-sender.ts) under a receipt, with the same backoff, the
 * same attempt limit, the same pickup after a restart and the same Retry as a chat message. A
 * webhook that keeps failing is therefore what any door that keeps failing is: one entry in Issues
 * that a later send clears, and one line under "Needs you" (`oncePerWebhook`).
 *
 * The door itself only adds what a chat does not need: the address is checked against the private
 * network refusals the box's browser uses (egress/hard-deny.ts) before every request, redirects are
 * refused, and the body is signed with the target's secret (notify-targets.ts).
 */

import { lookup as dnsLookup } from "node:dns/promises";
import type { Sender, SendOutcome } from "../channels/outbox-sender.ts";
import { browserDenied } from "../egress/hard-deny.ts";
import type { EpisodeChange, ExceptionEntry, ExceptionLedger } from "../host/exceptions.ts";
import { exceptionCondition, type HelpCondition, type HelpEvent, helpEvent, signHelpEvent, testEvent, WEBHOOK_KEY_PREFIX } from "../host/help-events.ts";
import type { NotifyTargets } from "../host/notify-targets.ts";
import { OUTBOX_MAX_ATTEMPTS, type Outbox, type Receipt } from "../host/outbox.ts";

export interface HelpWebhookDeps {
  ledger: Pick<ExceptionLedger, "watch">;
  targets: Pick<NotifyTargets, "targetFor" | "byScope">;
  /** The host's one outbound sender, the one chat messages go through. */
  sender: { send(input: { adapter: Sender; chatKey: string; text: string; purpose: { kind: "notice"; about: string } }): Promise<SendOutcome>; retry(chatKey: string, adapter: Sender): Promise<unknown> };
  outbox: Pick<Outbox, "pending" | "entries">;
  /** An organisation installation; a personal one sends nothing. */
  enabled: () => boolean;
  nameOf: (agent: string) => string;
  /** The page's public address, for the link back. */
  origin?: () => string | undefined;
  log: (line: string) => void;
  now?: () => Date;
  post?: typeof fetch;
  /** Every address a name resolves to. */
  resolve?: (host: string) => Promise<string[]>;
}

const PURPOSE = "help event ";

export function helpWebhook(deps: HelpWebhookDeps) {
  const now = () => (deps.now ?? (() => new Date()))();
  const post = deps.post ?? fetch;
  const resolve = deps.resolve ?? (async (host: string) => (await dnsLookup(host, { all: true })).map(answer => answer.address));
  const families = new Map<string, Map<string, HelpCondition>>();

  /** The door for a `webhook:<scope>` key: what the outbox sends through, on the first try and on every retry after. */
  const door = (chatKey: string): Sender | undefined => {
    if (!chatKey.startsWith(WEBHOOK_KEY_PREFIX)) return undefined;
    const scope = chatKey.slice(WEBHOOK_KEY_PREFIX.length);
    return {
      sendToChat: async (_key, body) => {
        const target = deps.targets.byScope(scope);
        if (target === undefined) throw new Error("no webhook address is set for this target any more");
        const url = new URL(target.url);
        const refused = browserDenied(url.hostname, await resolve(url.hostname.replace(/^\[|\]$/g, "")));
        if (refused !== undefined) throw new Error(`the webhook address is refused: ${refused}`);
        const event = JSON.parse(body) as Pick<HelpEvent, "eventId" | "type">;
        const timestamp = String(Math.floor(now().getTime() / 1000));
        const response = await post(url, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
          headers: {
            "Content-Type": "application/json", "Idempotency-Key": event.eventId, "X-Lumenbox-Event-Id": event.eventId, "X-Lumenbox-Event-Type": event.type,
            "X-Lumenbox-Timestamp": timestamp, "X-Lumenbox-Signature": signHelpEvent(target.secret, timestamp, body),
          },
          body,
        });
        await response.body?.cancel().catch(() => {});
        if (!response.ok) throw new Error(`the webhook answered ${response.status}`);
      },
    };
  };

  async function deliver(event: HelpEvent, agent: string | undefined): Promise<SendOutcome | undefined> {
    const target = deps.targets.targetFor(agent);
    if (target === undefined) return undefined;
    const chatKey = WEBHOOK_KEY_PREFIX + target.scope, adapter = door(chatKey)!;
    const outcome = await deps.sender.send({ adapter, chatKey, text: JSON.stringify(event), purpose: { kind: "notice", about: `${PURPOSE}${event.type} ${event.eventId}` } });
    // The receiver is back: what gave up on it while it was down goes now, and its line under "Needs you" with it.
    if (outcome.delivered && deps.outbox.pending().some(receipt => receipt.chatKey === chatKey && receipt.attempts >= OUTBOX_MAX_ATTEMPTS)) await deps.sender.retry(chatKey, adapter);
    return outcome;
  }

  function announce(condition: HelpCondition, phase: "open" | { resolved: "cleared" | "dismissed" }): void {
    let event: HelpEvent;
    try {
      if (!deps.enabled() || deps.targets.targetFor(condition.agent) === undefined) return;
      const origin = deps.origin?.();
      event = helpEvent(condition, phase, now().toISOString(), { nameOf: deps.nameOf, ...(origin !== undefined ? { origin } : {}) });
    } catch (error) {
      deps.log(`help webhook: ${condition.key} not announced — ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    void deliver(event, condition.agent).catch(error => deps.log(`help webhook: ${event.eventId} not queued — ${error instanceof Error ? error.message : String(error)}`));
  }

  const onEpisode = (entry: ExceptionEntry, change: EpisodeChange) => {
    const condition = exceptionCondition(entry);
    if (condition === undefined) return;
    announce(condition, change === "opened" ? "open" : { resolved: entry.resolution === "dismissed" ? "dismissed" : "cleared" });
  };
  const unwatch = deps.ledger.watch(onEpisode);

  return {
    door,
    /**
     * What one source of conditions sees now, whole: what is new opens, what is gone resolves. Kept in memory, so a
     * condition that clears while the host is down is not told as cleared; one still there after a restart is told
     * again under the same event id, which the receiver deduplicates on.
     */
    observe(family: string, conditions: readonly HelpCondition[]): void {
      const open = families.get(family) ?? new Map<string, HelpCondition>();
      families.set(family, open);
      const seen = new Set(conditions.map(condition => condition.key));
      for (const condition of conditions) if (!open.has(condition.key)) { open.set(condition.key, condition); announce(condition, "open"); }
      for (const [key, condition] of open) if (!seen.has(key)) { open.delete(key); announce(condition, { resolved: "cleared" }); }
    },
    /** A condition declared by the host where it happens (a spend alert, a turn that gave up in a loop); `clear` closes it. */
    declare(family: string, condition: HelpCondition): void {
      const open = families.get(family) ?? new Map<string, HelpCondition>();
      families.set(family, open);
      if (open.has(condition.key)) return;
      open.set(condition.key, condition);
      announce(condition, "open");
    },
    clear(family: string, match: (condition: HelpCondition) => boolean): void {
      const open = families.get(family);
      for (const [key, condition] of open ?? []) if (match(condition)) { open!.delete(key); announce(condition, { resolved: "cleared" }); }
    },
    /** The Admin's test: one event through the same door and receipts, to the target named. */
    async test(scope: string): Promise<SendOutcome | undefined> {
      if (deps.targets.byScope(scope) === undefined) return undefined;
      const chatKey = WEBHOOK_KEY_PREFIX + scope;
      return deps.sender.send({ adapter: door(chatKey)!, chatKey, text: JSON.stringify(testEvent(now().toISOString(), deps.origin?.())), purpose: { kind: "notice", about: `${PURPOSE}webhook.test test` } });
    },
    /** The webhook receipts the outbox still holds, newest first: what the Admin reads in Settings. */
    deliveries(limit = 50): { id: string; target: string; eventId?: string; type?: string; status: Receipt["status"]; attempts: number; lastError?: string; at: string }[] {
      return deps.outbox.entries().filter(receipt => receipt.chatKey.startsWith(WEBHOOK_KEY_PREFIX)).reverse().slice(0, limit).map(receipt => {
        const [type, eventId] = receipt.purpose.startsWith(`notice: ${PURPOSE}`) ? receipt.purpose.slice(`notice: ${PURPOSE}`.length).split(" ") : [];
        return { id: receipt.id, target: receipt.chatKey.slice(WEBHOOK_KEY_PREFIX.length), ...(type !== undefined ? { type } : {}), ...(eventId !== undefined ? { eventId } : {}),
          status: receipt.status, attempts: receipt.attempts, ...(receipt.lastError !== undefined ? { lastError: receipt.lastError } : {}), at: receipt.at };
      });
    },
    stop: unwatch,
  };
}

/** A webhook that keeps failing is one line under "Needs you", however many events wait behind it: its latest receipt. */
export function oncePerWebhook<T extends { chatKey: string }>(problems: readonly T[]): T[] {
  const latest = new Map<string, T>();
  for (const receipt of problems) if (receipt.chatKey.startsWith(WEBHOOK_KEY_PREFIX)) latest.set(receipt.chatKey, receipt);
  return problems.filter(receipt => !receipt.chatKey.startsWith(WEBHOOK_KEY_PREFIX) || latest.get(receipt.chatKey) === receipt);
}
