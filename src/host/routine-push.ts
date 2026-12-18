import { sameSource } from "./routine-facts.ts";
import { randomUUID } from "node:crypto";
import type { RunRecord } from "./routine-runs.ts";
import type { Hooked, Listening } from "./routine-kinds.ts";

export interface ListenerMessage {
  text: string;
  chatKey: string;
  threadKey?: string;
  messageId?: string;
  senderLabel?: string;
}
type Payload = { receivedAt: string } & ({ kind: "listener"; message: ListenerMessage } | { kind: "webhook"; body: string; from?: string; direct?: true });
export type PendingPush = Payload & { id: string; key: string; agent: string; binding: string; receipt?: string };

// A queued event is input, never a capability. Check the subscription again on dispatch.
// A home Box can change without changing the ledger key.
function binding(skill: Listening | Hooked) {
  return JSON.stringify([skill.boxId, skill.path, ...("match" in skill ? [skill.chat, skill.match] : [skill.deliver])]);
}

type Subscription = Hooked | Listening;
interface Catalog {
  listeners?: (() => Promise<readonly Listening[]>) | undefined;
  hooked?: (() => Promise<readonly Hooked[]>) | undefined;
}

export class RoutinePushes {
  private readonly pending = new Map<string, Map<string, PendingPush>>();
  private readonly draining = new Set<string>();
  constructor(private readonly save: (push: PendingPush) => boolean) {}

  // Consume in the same durable record that takes execution ownership. A crash after
  // admission must never replay this payload behind the interrupted run.
  note(row: RunRecord) {
    const key = row.slug;
    if (row.event === "started" && row.listenerReceipt) {
      // A duplicate can arrive while the first admission is awaiting its definition.
      const queue = this.pending.get(key);
      for (const [id, push] of queue ?? []) if (push.receipt === row.listenerReceipt && push.kind === "listener") queue?.delete(id);
      if (!queue?.size) this.pending.delete(key);
    }
    if (row.event === "queued" && row.push) {
      const queue = this.pending.get(key) ?? new Map<string, PendingPush>();
      queue.set(row.push.id, row.push);
      this.pending.set(key, queue);
    } else if (row.pushId && (row.event === "started" || row.event === "skipped")) {
      const queue = this.pending.get(key);
      queue?.delete(row.pushId);
      if (!queue?.size) this.pending.delete(key);
    }
  }

  // One skill can have a webhook, a listener and a timer. Include its other
  // queued triggers without treating them as admitted under today's subscription.
  countFor(key: string, agent: string, skill: Subscription) {
    let count = 0;
    for (const push of this.pending.get(key)?.values() ?? []) {
      if (push.agent === agent && sameSource(push.binding, skill)) count++;
    }
    return count;
  }
  count(key: string) { return this.pending.get(key)?.size ?? 0; }
  status(key: string, now: Date) {
    const queue = this.pending.get(key);
    if (!queue?.size) return {};
    // Concurrent admissions can finish catalog lookup out of arrival order.
    let oldest = Infinity;
    for (const item of queue.values()) {
      const time = Date.parse(item.receivedAt);
      if (time < oldest) oldest = time;
    }
    const age = now.getTime() - oldest;
    return { pendingPushes: this.count(key), ...(Number.isFinite(age) ? { oldestPushMs: Math.max(0, age) } : {}) };
  }

  // Resolve before applying the current listener's match. An absent or ambiguous
  // catalog entry is not proof that a subscription changed.
  async resolve(push: PendingPush, catalog: Catalog, key: (s: Subscription) => string,
    runner: (s: Subscription) => string | undefined, retire: (reason: string) => void) {
    const listener = push.kind === "listener";
    const rows = listener ? await catalog.listeners?.() : await catalog.hooked?.();
    if (!rows) return;
    const entries = rows.filter(s => key(s) === push.key);
    if (!entries.length) {
      const other = listener ? await catalog.hooked?.() : await catalog.listeners?.();
      if (other?.filter(s => key(s) === push.key).length === 1 && this.head(push.key) === push)
        retire("Queued event skipped because the trigger type changed.");
      return;
    }
    const skill = entries[0];
    if (!skill || entries.length !== 1 || this.head(push.key) !== push) return;
    if (skill.mode === "observe") return retire("Queued event skipped because the subscription now only observes.");
    if (binding(skill) !== push.binding) return retire("Queued event skipped because the subscription settings changed.");
    const agent = runner(skill);
    if (!agent) return;
    if (agent !== push.agent) return retire("Queued event skipped because the runner changed.");
    return skill;
  }

  duplicate(key: string, receipt?: string) {
    return !!receipt && [...this.pending.get(key)?.values() ?? []].some(push => push.receipt === receipt);
  }
  enqueue(skill: Listening | Hooked, agent: string, key: string, payload: Payload, receipt?: string) {
    if (this.duplicate(key, receipt)) return true;
    const entry = { ...payload, id: randomUUID(), agent, key, binding: binding(skill), ...(receipt ? { receipt } : {}) };
    return this.save(entry);
  }
  eligible(push: PendingPush, key: string, agent: string, skill: Listening | Hooked) {
    return push.key === key && push.agent === agent && push.binding === binding(skill) &&
      this.head(key)?.id === push.id && skill.mode !== "observe";
  }
  private head(key: string) { return this.pending.get(key)?.values().next().value; }
  async drain(run: (push: PendingPush) => Promise<unknown>, log: (line: string) => void, only?: string) {
    await Promise.all((only ? [only] : [...this.pending.keys()]).map(async key => {
      if (this.draining.has(key)) return;
      this.draining.add(key);
      try {
        for (;;) {
          const push = this.head(key);
          if (!push) return;
          await run(push);
          if (this.head(key) === push) return; // still held, retry on a later tick
        }
      } catch { log(key + ": queued event not admitted; checking again on next tick"); }
      finally { this.draining.delete(key); }
    }));
  }
}
