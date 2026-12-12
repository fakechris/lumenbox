/**
 * The help webhook as the server starts it (INV-3000): the targets file, the exception list it hears,
 * and the conditions the host watches that are not one failure — an approval left waiting, a chain of
 * agents the bus stopped, a turn that gave up going in circles, a chat the outbox gave up on.
 *
 * `AGENTBOX_ROUTINE_HELP_WEBHOOK` (INV-2999) still works: when no organisation address is set, it
 * becomes that address, with a signing secret the host makes. An Admin reads the secret by rotating it.
 */

import { defaultLimits } from "../host/policy.ts";
import type { PausedChain } from "../agents/bus-event.ts";
import type { Sender } from "../channels/outbox-sender.ts";
import type { ExceptionLedger } from "../host/exceptions.ts";
import { APPROVAL_WAIT_NOTICE_MS, channelConditions, type HelpCondition } from "../host/help-events.ts";
import { join } from "node:path";
import { NotifyTargets, notifyTargetsPath, ORG_SCOPE } from "../host/notify-targets.ts";
import type { Outbox } from "../host/outbox.ts";
import type { TurnEvent } from "../host/turn-events.ts";
import { type HelpWebhookDeps, helpWebhook, oncePerWebhook } from "./help-webhook.ts";
import { type HelpWebhookRouteDeps, helpWebhookRoute } from "./help-webhook-routes.ts";

export interface HelpWebhookStart {
  home: string;
  envUrl?: string | undefined;
  origin: () => string | undefined;
  /** The exception list, the approvals waiting and the chains the bus stopped. */
  host: { exceptions: ExceptionLedger; policy: { pending(): readonly { id: string; agentId: string; requestedAt: string }[] }; bus: { pausedChains(): readonly PausedChain[] } };
  registry: { tryGet(id: string): { profile: { name: string } } | undefined };
  outbox: Outbox;
  sender: HelpWebhookDeps["sender"];
  enabled: () => boolean;
  turns: Set<(event: TurnEvent) => void>;
  /** The chat door for a chat key: what the outbox sends any other key's messages through. */
  chatDoor: (chatKey: string) => { sendToChat?: (chatKey: string, text: string) => Promise<void> } | undefined;
  log: (line: string) => void;
  now?: () => Date;
  /** The host's start gate (INV-2852): what was told before a restart is reconciled, and conditions first looked at, once it opens. */
  started?: Promise<unknown>;
}

/** Approvals past their notice time and stopped chains, as conditions: what `observe` compares with what it saw last. */
export function watchedConditions(input: { approvals(): readonly { id: string; agentId: string; requestedAt: string }[]; chains(): readonly PausedChain[] }, now: Date): { approvals: HelpCondition[]; chains: HelpCondition[] } {
  const approvals = input.approvals().filter(approval => now.getTime() - Date.parse(approval.requestedAt) >= APPROVAL_WAIT_NOTICE_MS).map(approval => ({
    key: `approval:${approval.id}`, kind: "approval.waiting" as const, since: new Date(Date.parse(approval.requestedAt) + APPROVAL_WAIT_NOTICE_MS).toISOString(),
    agent: approval.agentId, approval: approval.id,
  }));
  const chains = input.chains().map(chain => ({ key: `chain:${chain.fromId}:${chain.toId}:${chain.at}`, kind: "agent.stuck" as const, since: chain.at, agent: chain.toId }));
  return { approvals, chains };
}

export function startHelpWebhook(input: HelpWebhookStart) {
  const now = input.now ?? (() => new Date());
  const targets = new NotifyTargets(notifyTargetsPath(input.home), now);
  if (input.envUrl?.trim() && targets.byScope(ORG_SCOPE) === undefined) {
    const set = targets.set(ORG_SCOPE, input.envUrl);
    if (!set.ok) input.log(`help webhook: AGENTBOX_ROUTINE_HELP_WEBHOOK is not used — ${set.reason}`);
  }
  const nameOf = (id: string) => input.registry.tryGet(id)?.profile.name ?? id;
  const hook = helpWebhook({ ledger: input.host.exceptions, targets, sender: input.sender, outbox: input.outbox, enabled: input.enabled, nameOf, log: input.log, now, origin: input.origin,
    statePath: join(input.home, "help-webhook-told.json") });
  const sweep = () => {
    const seen = watchedConditions({ approvals: () => input.host.policy.pending(), chains: () => input.host.bus.pausedChains() }, now());
    hook.observe("approvals", seen.approvals);
    hook.observe("chains", seen.chains);
    hook.observe("channels", channelConditions(input.outbox.problems()));
  };
  const timer = setInterval(sweep, 60_000);
  timer.unref();
  void (input.started ?? Promise.resolve()).then(() => { hook.reconcile(); sweep(); }, () => {});
  // A turn that gave up in a loop is one event until the agent starts its next turn, across a restart too.
  const stuck = new Set<string>(hook.openIn("stuck").flatMap(condition => (condition.agent !== undefined ? [condition.agent] : [])));
  const onTurn = (event: TurnEvent) => {
    if (event.type === "stuck" && !stuck.has(event.agentId)) {
      stuck.add(event.agentId);
      hook.declare("stuck", { key: `stuck:${event.agentId}:${now().toISOString()}`, kind: "agent.stuck", since: now().toISOString(), agent: event.agentId });
    } else if (event.type === "round" && stuck.delete(event.agentId)) hook.clear("stuck", condition => condition.agent === event.agentId);
  };
  input.turns.add(onTurn);
  /** The door the outbox sends a key's messages through, on a restart and on a person's Retry: the webhook's, or the chat's. */
  const door = (chatKey: string): Sender | undefined => {
    const webhook = hook.door(chatKey);
    if (webhook !== undefined) return webhook;
    const chat = input.chatDoor(chatKey);
    return chat?.sendToChat === undefined ? undefined : { sendToChat: (key, text) => chat.sendToChat!(key, text) };
  };
  /**
   * The spend alerts (INV-3002): SpendLimits declares each window as one `spend.alert`, and settles it
   * when the window ends. One event, two outputs: the admins' chat line (`tellAdmins`) and the webhook,
   * both from the declaration, so a window already open says nothing to either.
   */
  const spendPath = (tellAdmins: (text: string) => void) => ({
    openAlerts: () => hook.openIn("spend").map((item): [string, number] => {
      const key = item.key.slice("spend:".length);
      // Legacy entries did not store expiry. Recover the original start and the configured duration.
      const hours = key.startsWith("ceiling ") ? defaultLimits().budgetWindowHours : key.startsWith("spend wake ") ? 1 : 24;
      return [key, item.expires ?? Date.parse(item.since) + Math.max(1, hours) * 3_600_000];
    }),
    raise: (key: string, agent: string | undefined, text: string, expires: number) => {
      hook.declare("spend", { key: "spend:" + key, kind: "spend.alert", since: now().toISOString(), expires, ...(agent !== undefined ? { agent } : {}) });
      tellAdmins(text);
    },
    settle: (key: string) => { hook.clear("spend", condition => condition.key === `spend:${key}`); },
  });
  return {
    targets, hook, sweep, door, spendPath,
    mustDoor: (chatKey: string): Sender => {
      const found = door(chatKey);
      if (found === undefined) throw new Error(`no door can send to ${chatKey}`);
      return found;
    },
    /** The outbox's problems for "Needs you", a failing webhook once. */
    problems: () => oncePerWebhook(input.outbox.problems()),
    route: (route: string, deps: Omit<HelpWebhookRouteDeps, "targets" | "hook">) => helpWebhookRoute(route, { ...deps, targets, hook }),
    stop: () => { clearInterval(timer); input.turns.delete(onTurn); hook.stop(); },
  };
}
