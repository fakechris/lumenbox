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

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Sender, SendOutcome } from "../channels/outbox-sender.ts";
import { guardedFetch, type OutboundDeps } from "../egress/outbound.ts";
import type { EpisodeChange, ExceptionEntry, ExceptionLedger } from "../host/exceptions.ts";
import { exceptionCondition, type HelpCondition, type HelpEvent, helpEvent, signHelpEvent, testEvent, WEBHOOK_KEY_PREFIX } from "../host/help-events.ts";
import type { NotifyTargets } from "../host/notify-targets.ts";
import { NotDelivered, OUTBOX_MAX_ATTEMPTS, type Outbox, type Receipt } from "../host/outbox.ts";

export interface HelpWebhookDeps {
  ledger: Pick<ExceptionLedger, "watch" | "get">;
  targets: Pick<NotifyTargets, "targetFor" | "byScope">;
  /** The host's one outbound sender, the one chat messages go through. */
  sender: { send(input: { adapter: Sender; chatKey: string; text: string; purpose: { kind: "notice"; about: string } }): Promise<SendOutcome>; retry(chatKey: string, adapter: Sender): Promise<unknown> };
  outbox: Pick<Outbox, "pending" | "entries" | "dropped">;
  /** An organisation installation; a personal one sends nothing. */
  enabled: () => boolean;
  nameOf: (agent: string) => string;
  /** The page's public address, for the link back. */
  origin?: () => string | undefined;
  log: (line: string) => void;
  now?: () => Date;
  /** How a request leaves: the host's one guarded request (egress/outbound.ts); tests answer the lookup and stand in the socket. */
  outbound?: OutboundDeps;
  /** Where what was told as open is kept, so a restart neither tells it again nor forgets to tell it cleared. */
  statePath?: string;
}

/** A condition told as open, and which source it came from: `episodes` for the exception list. */
type Told = { family: string; condition: HelpCondition };

const PURPOSE = "help event ";

export function helpWebhook(deps: HelpWebhookDeps) {
  const now = () => (deps.now ?? (() => new Date()))();
  const told = new Map<string, Told>(load(deps.statePath).map(item => [item.condition.key, item]));
  const save = () => { if (deps.statePath !== undefined) store(deps.statePath, [...told.values()]); };
  // What was told before a restart is what each source is compared with now: still there, nothing is said; gone, it is told cleared.
  const families = new Map<string, Map<string, HelpCondition>>();
  for (const { family, condition } of told.values()) if (family !== "episodes") families.set(family, (families.get(family) ?? new Map()).set(condition.key, condition));

  /** The door for a `webhook:<scope>` key: what the outbox sends through, on the first try and on every retry after. */
  const door = (chatKey: string): Sender | undefined => {
    if (!chatKey.startsWith(WEBHOOK_KEY_PREFIX)) return undefined;
    const scope = chatKey.slice(WEBHOOK_KEY_PREFIX.length);
    return {
      sendToChat: async (_key, body) => {
        const target = deps.targets.byScope(scope);
        if (target === undefined) throw new NotDelivered("no webhook address is set for this target any more");
        const event = JSON.parse(body) as Pick<HelpEvent, "eventId" | "type" | "subject">;
        // The sender serializes this destination. Retire earlier opens before the first
        // resolution attempt, including replay after restart or an ambiguous HTTP failure.
        if (event.type.endsWith(".resolved")) {
          for (const receipt of deps.outbox.pending()) {
            if (!receipt.chatKey.startsWith(WEBHOOK_KEY_PREFIX)) continue;
            if (receipt.chatKey === chatKey && receipt.text === body) break;
            if (!receipt.purpose.startsWith("notice: " + PURPOSE)) continue;
            const prior = JSON.parse(receipt.text) as HelpEvent;
            if (prior.subject === event.subject && prior.type + ".resolved" === event.type) {
              deps.outbox.dropped(receipt.id, "Superseded by " + event.eventId);
            }
          }
        }
        const timestamp = String(Math.floor(now().getTime() / 1000));
        // Resolved once, judged, and the socket opened to the judged address with the name kept for TLS: no second answer is dialled.
        const response = await guardedFetch(target.url, {
          method: "POST", timeoutMs: 10_000, maxBytes: 64_000, noRedirects: true,
          headers: {
            "Content-Type": "application/json", "Idempotency-Key": event.eventId, "X-Lumenbox-Event-Id": event.eventId, "X-Lumenbox-Event-Type": event.type,
            "X-Lumenbox-Timestamp": timestamp, "X-Lumenbox-Signature": signHelpEvent(target.secret, timestamp, body),
          },
          body,
        }, deps.outbound);
        if (response.status === 429) throw new NotDelivered("the webhook refused this request (429)");
        if (response.status < 200 || response.status > 299) throw new Error(`the webhook answered ${response.status}`);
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

  function announce(condition: HelpCondition, phase: "open" | { resolved: "cleared" | "dismissed" }, family: string): void {
    if (phase !== "open" && told.delete(condition.key)) save();
    let event: HelpEvent;
    try {
      if (!deps.enabled() || deps.targets.targetFor(condition.agent) === undefined) return;
      const origin = deps.origin?.();
      event = helpEvent(condition, phase, now().toISOString(), { nameOf: deps.nameOf, ...(origin !== undefined ? { origin } : {}) });
    } catch (error) {
      deps.log(`help webhook: ${condition.key} not announced — ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (phase === "open") {
      told.set(condition.key, { family, condition });
      try { save(); } catch (error) { told.delete(condition.key); throw error; }
    }
    void deliver(event, condition.agent).catch(error => deps.log(`help webhook: ${event.eventId} not queued — ${error instanceof Error ? error.message : String(error)}`));
  }

  const onEpisode = (entry: ExceptionEntry, change: EpisodeChange) => {
    const condition = exceptionCondition(entry);
    if (condition === undefined) return;
    announce(condition, change === "opened" ? "open" : { resolved: entry.resolution === "dismissed" ? "dismissed" : "cleared" }, "episodes");
  };
  const unwatch = deps.ledger.watch(onEpisode);

  return {
    door,
    /**
     * After a restart, once the host has started: an episode told as open that closed while the host was down — or that
     * the list no longer holds — is told cleared now, once. One still open keeps its window: nothing is said again.
     */
    reconcile(): void {
      for (const { family, condition } of [...told.values()]) {
        if (family !== "episodes") continue;
        const entry = deps.ledger.get(condition.key);
        if (entry?.resolvedAt === undefined && entry !== undefined) continue;
        announce(condition, { resolved: entry?.resolution === "dismissed" ? "dismissed" : "cleared" }, family);
      }
    },
    /** What one source of conditions sees now, whole: what is new opens, what is gone resolves; compared with what was told, across restarts. */
    observe(family: string, conditions: readonly HelpCondition[]): void {
      const open = families.get(family) ?? new Map<string, HelpCondition>();
      families.set(family, open);
      const seen = new Set(conditions.map(condition => condition.key));
      for (const condition of conditions) if (!open.has(condition.key)) { open.set(condition.key, condition); announce(condition, "open", family); }
      for (const [key, condition] of open) if (!seen.has(key)) { open.delete(key); announce(condition, { resolved: "cleared" }, family); }
    },
    /** A condition declared by the host where it happens (a spend alert, a turn that gave up in a loop); `clear` closes it. */
    declare(family: string, condition: HelpCondition): void {
      const open = families.get(family) ?? new Map<string, HelpCondition>();
      families.set(family, open);
      if (open.has(condition.key)) return;
      announce(condition, "open", family);
      open.set(condition.key, condition);
    },
    clear(family: string, match: (condition: HelpCondition) => boolean): void {
      const open = families.get(family);
      for (const [key, condition] of open ?? []) if (match(condition)) { open!.delete(key); announce(condition, { resolved: "cleared" }, family); }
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
    /** What is open now in one source, as told: the stuck agents a restart still holds, say. */
    openIn: (family: string): HelpCondition[] => [...(families.get(family)?.values() ?? [])],
    stop: unwatch,
  };
}

function load(path: string | undefined): Told[] {
  if (path === undefined || !existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { told?: Told[] };
    return Array.isArray(parsed.told) ? parsed.told.filter(item => typeof item?.family === "string" && typeof item.condition?.key === "string") : [];
  } catch {
    return [];
  }
}

function store(path: string, told: Told[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ told })}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

/** A webhook that keeps failing is one line under "Needs you", however many events wait behind it: its latest receipt. */
export function oncePerWebhook<T extends { chatKey: string }>(problems: readonly T[]): T[] {
  const latest = new Map<string, T>();
  for (const receipt of problems) if (receipt.chatKey.startsWith(WEBHOOK_KEY_PREFIX)) latest.set(receipt.chatKey, receipt);
  return problems.filter(receipt => !receipt.chatKey.startsWith(WEBHOOK_KEY_PREFIX) || latest.get(receipt.chatKey) === receipt);
}
