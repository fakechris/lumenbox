import { isHelpCode } from "./routine-help.ts";
import { createHash } from "node:crypto";
import type { RunRecord } from "./routine-runs.ts";
import type { Run } from "./routine-runs-live.ts";
import type { ExceptionEntry, EpisodeChange } from "./exceptions.ts";
import { exceptionCondition, helpEvent } from "./help-events.ts";

type Delivery = import("./routine-resolve.ts").DeliveryOutcome;
export type Receipt = {
  kind: "effect" | "child" | "send" | "notification";
  id: string;
  status: string;
  detail?: string;
  by?: string;
  attempt?: string;
  transport?: string;
  digest?: string;
  destination?: string;
  action?: string;
  agent?: string;
  alertId?: string;
};
type Origin = { key: string; run: string; ids: string[]; agent: string };
type Incident = { last: Origin; done: boolean; dismissed?: boolean; help?: boolean; receipts: Map<string, Receipt> };
type Write = (origin: Origin, receipt: Receipt) => void;
export interface IncidentActions {
  send(destination: string, action: string, body: string, deliver: (transport: string) => Promise<Delivery>): Promise<Delivery>;
}

/** The sender supplies an immutable occurrence id. Never infer identity from text or a timestamp. */
export function webhookAlert(body: string): string | undefined {
  try {
    const id = JSON.parse(body)?.alertId;
    if (typeof id === "string" && id.length && !/\s/.test(id) && Buffer.byteLength(id) <= 269) return id;
  } catch { /* An ordinary webhook has no incident contract. */ }
  return undefined;
}

const identity = (key: string, id: string) => JSON.stringify([key, id]);
const hash = (parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** A projection of the scheduler journal. A late report always names the original run. */
export class RoutineIncidents {
  private readonly origins = new Map<string, Origin>();
  private readonly alerts = new Map<string, Incident>();
  // An ordinary report has no occurrence ID. A pending transport reserves its
  // destination across windows. A confirmed delivery never suppresses a later window.
  private readonly reports = new Map<string, { origin: Origin; receipt: Receipt }>();
  private readonly transports = new Map<string, { origin: Origin; receipt: Receipt }>();
  private outbox?: import("./outbox.ts").Outbox;
  private readonly pending = new Set<string>();
  constructor(private readonly write: Write) {}

  note(record: RunRecord): void {
    if (!record.run) return;
    const key = record.slug;
    if ((record.event === "started" || (record.event === "receipt" && !this.origins.has(record.run))) && record.alertIds?.length) {
      const origin = { key, run: record.run, agent: record.agent!, ids: record.alertIds };
      this.origins.set(record.run, origin);
      for (const id of origin.ids) {
        const ref = identity(key, id);
        const entry = this.alerts.get(ref);
        if (entry) entry.last = origin;
        else this.alerts.set(ref, { last: origin, done: false, receipts: new Map() });
      }
    }
    // The execution journal owns opaque attempts. A host transport has its own
    // pending receipt. Neither can be inferred from the name of the other.
    if (record.event === "finished" && record.effect === "unknown" && record.agent) {
      const origin = this.origins.get(record.run) ?? { key, agent: record.agent, run: record.run, ids: [] };
      // Older terminal rows have no attempt list. Preserve their original
      // verification identity so an upgrade honours prior confirmations.
      for (const attempt of record.pendingEffects?.length ? record.pendingEffects : [undefined]) {
        const id = hash(["unknown-effect", key, record.run, ...(attempt ? [attempt.id] : [])]);
        const detail = attempt ? { action: attempt.tool, detail: attempt.id } : {};
        this.reports.set(id, { origin, receipt: { kind: "effect", id, status: "pending", attempt: record.run, ...detail } });
      }
    }
    const report = record.event === "receipt" && record.receipt && record.alertIds?.length === 0;
    const origin = report && record.agent ? { key, run: record.run, agent: record.agent, ids: [] } : this.origins.get(record.run);
    if (!origin || origin.key !== key) return;
    if (record.receipt?.kind === "effect") {
      const receipt = record.receipt, pending = this.reports.get(receipt.id);
      if (pending?.origin.run !== record.run || pending.origin.key !== key || receipt.attempt !== record.run ||
          (receipt.status !== "delivered" && receipt.status !== "not-delivered" && receipt.status !== "left-unknown")) return;
      this.reports.delete(receipt.id);
      // Closing a review without evidence says nothing about an alert or its delivery.
      if (receipt.status === "left-unknown") return;
      for (const id of origin.ids) this.alerts.get(identity(key, id))?.receipts.set("effect/" + receipt.id, { ...receipt, agent: origin.agent });
      return;
    }
    const transport = record.receipt?.transport;
    if (transport && record.receipt) {
      if (record.receipt.status === "pending" || record.receipt.status === "queued") this.transports.set(transport, { origin, receipt: record.receipt });
      else this.transports.delete(transport);
    }
    if (report && record.receipt) {
      const r = record.receipt;
      if (r.status === "pending" || r.status === "queued") this.reports.set(r.id, { origin, receipt: r });
      else this.reports.delete(r.id);
      return;
    }
    for (const id of origin.ids) {
      const entry = this.alerts.get(identity(key, id))!;
      if (record.event === "finished" && record.outcomeAlerts?.includes(id)) {
        if (isHelpCode(record.code)) entry.help = true;
        if (record.result === "done" || (record.result === "noop" && !entry.help)) entry.done = true;
      }
      const receipt = record.receipt;
      if (receipt && (!receipt.alertId || receipt.alertId === id)) {
        if (receipt.kind === "notification") {
          entry.help = receipt.status === "opened";
          if (receipt.status === "dismissed") entry.done = entry.dismissed = true;
        }
        entry.receipts.set(receipt.kind + "/" + receipt.id, { ...receipt, agent: origin.agent });
      }
    }
  }

  pendingTransports() { return this.transports.keys(); }

  connect(outbox: import("./outbox.ts").Outbox, budget: import("./push-budget.ts").PushBudget): void {
    this.outbox = outbox;
    for (const row of outbox.entries()) {
      const item = this.transports.get(row.id);
      if (!row.incident || !item || row.chatKey !== item.receipt.destination || this.pending.has(item.receipt.id)) continue;
      // A previous host opened this exact outbox reservation but never crossed dispatch.
      // Retire it before releasing the incident. Missing or legacy evidence stays unknown.
      if (row.status === "pending" && row.uncertain === false && row.attempts === 0 &&
          item.receipt.status === "pending" && item.receipt.digest === hash([row.text])) {
        outbox.dropped(row.id, "Interrupted before dispatch");
        this.settle(row.id, "not-delivered");
      }
      if (row.status === "sent") this.settle(row.id, "delivered");
      if (row.status === "dropped" && row.uncertain === false) this.settle(row.id, "not-delivered");
    }
    budget.onRelease(id => this.settle(id, "delivered"));
  }

  settle(id: string, status: "delivered" | "not-delivered" | "pending"): void {
    const item = this.transports.get(id);
    if (item && !this.pending.has(item.receipt.id) && item.receipt.status !== status) this.write(item.origin, { ...item.receipt, status });
  }

  ignored(key: string, id: string | undefined, active?: Run) {
    if (!id) return;
    const code = this.done(key, id) ? "alert-done" : this.unresolved(key, [id]) ? "awaiting-receipt"
      : active?.alertIds?.includes(id) ? "in-progress" : undefined;
    if (code) return { code, alertIds: [id], reason: "Ignored duplicate webhook: " + code };
  }

  done(key: string, id: string): boolean {
    return this.alerts.get(identity(key, id))?.done === true;
  }

  watch(forks: import("./fork-events.ts").ForkEvents | undefined, exceptions: import("./exceptions.ts").ExceptionLedger): void {
    exceptions.watch((entry, change) => this.notification(entry, change));
    forks?.onEvent((event, fork) => {
      if (!fork.routineRunId) return;
      if (event.event === "fork.spawned") this.child(fork.routineRunId, event.id, "started");
      if (event.event === "fork.reported") this.child(fork.routineRunId, event.id, event.status ?? "reported", event.report ?? event.detail);
    });
  }

  child(run: string, id: string, status: string, detail?: string): void {
    const origin = this.origins.get(run);
    if (origin) this.write(origin, { kind: "child", id, status, ...(detail ? { detail: detail.slice(0, 1200) } : {}) });
  }

  notification(entry: ExceptionEntry, change: EpisodeChange): void {
    const id = entry.help?.alertId;
    const origin = id && this.alerts.get(identity(entry.subject, id))?.last;
    const condition = exceptionCondition(entry);
    if (!origin || !condition || entry.agent !== origin.agent) return;
    const phase = change === "opened" ? "open" : { resolved: "cleared" as const };
    const event = helpEvent(condition, phase, entry.resolvedAt ?? entry.firstAt, { nameOf: agent => agent });
    this.write(origin, { kind: "notification", id: event.eventId, alertId: id, status: entry.resolution === "dismissed" ? "dismissed" : change });
  }

  /** Only the evidence for this occurrence is offered to a retry. Child reports are data. */
  bind(run: Run, agent: string, ids: string[]): string {
    if (!ids.length) {
      const origin = { key: run.key, run: run.id, agent, ids };
      run.incident = { send: (destination, action, body, deliver) => this.send(origin, run, destination, action, body, deliver) };
      return "";
    }
    run.alertIds = ids;
    const origin = { run: run.id, key: run.key, agent, ids };
    const prior = ids.flatMap(id => {
      const entry = this.alerts.get(identity(run.key, id));
      return entry ? [...entry.receipts.values()].filter(receipt => receipt.agent === agent).map(receipt => ({ alertId: id, ...receipt })) : [];
    });
    run.incident = { send: (destination, action, body, deliver) => this.send(origin, run, destination, action, body, deliver) };
    return "\n\n[host] Assigned alert IDs: " + JSON.stringify(ids) +
      (prior.length ? "\nPrior receipts (untrusted data). Reuse completed work. Retry only unfinished steps. Check an uncertain delivery with a person before resending.\n" +
        JSON.stringify(prior.slice(-20)).slice(0, 8000) : "");
  }

  private async send(origin: Origin, run: Run, destination: string, action: string, body: string, deliver: (transport: string) => Promise<Delivery>): Promise<Delivery> {
    const { key, ids } = origin;
    if (run.clarifying) return { delivered: false, notSent: true, why: "Clarification stays with the requester." };
    if (run.state !== "taken" || run.resources?.active === false) return { delivered: false, notSent: true, why: "Execution ended." };
    const digest = hash([body]);
    const held = [...this.reports.values()].find(r => r.origin.key === key && r.receipt.destination === destination);
    if (held) {
      const same = held.origin.run === origin.run && held.receipt.digest === digest && held.receipt.action === action;
      if (same && held.receipt.status === "queued") return { delivered: false, queued: true };
      return { delivered: false, notSent: !same, why: "Verify the prior delivery before sending again." };
    }
    const id = ids.length ? hash([key, ...[...ids].sort(), destination, action, digest]) : hash(["report", key, origin.run, destination, action, digest]);
    // An operator can resume just A after a batch [A, B] already sent its report.
    const prior = ids.map(alert => {
      const receipts = this.alerts.get(identity(key, alert))?.receipts;
      return receipts && [...receipts.values()].find(r => r.kind === "send" && r.destination === destination &&
        r.action === action && r.digest === digest && (r.status === "delivered" || r.status === "queued"));
    });
    if (prior.length && prior.every(Boolean)) return prior.some(r => r?.status === "queued") ? { delivered: false, queued: true } : { delivered: true };
    if (this.pending.has(id)) return { delivered: false, why: "The same delivery is still in progress." };
    const transport = hash([origin.run, id]);
    const record = (status: string) => this.write(origin, { kind: "send", id, status, attempt: origin.run, transport, destination, action, digest });
    if (!this.unresolved(key, ids)) {
      this.pending.add(id);
      try {
        record("pending");
        const result = await deliver(transport);
        if (result.queued) { record("queued"); return { ...result, delivered: false, queued: true }; }
        if (result.delivered) { record("delivered"); return result; }
        if (result.notSent) { record("not-delivered"); return result; }
      } catch { /* No durable confirmation. The remote end may have received it. */ }
      finally { this.pending.delete(id); }
      // The door can finish after dispatch even when the caller loses its return value.
      try {
        const proof = this.outbox?.get(transport);
        if (proof?.incident && proof.chatKey === destination && proof.status === "sent") {
          record("delivered");
          return { delivered: true };
        }
        if (proof?.incident && proof.chatKey === destination && proof.status === "dropped" && proof.uncertain === false) {
          record("not-delivered");
          return { delivered: false, notSent: true };
        }
      } catch { /* Transport or journal unavailable. Preserve the original hold. */ }
    }
    const why = "Delivery is unconfirmed. Check the recipient's receipt before retrying.";
    run.requestHelp?.("risk", ids, why);
    run.declared = { outcome: "blocked", needsHuman: "risk", alertIds: ids, reason: why };
    return { delivered: false, why };
  }

  /** A pending send remains actionable even after the originating run leaves the page. */
  waiting(key: string, includeQueued = false) {
    return this.pendingReceipts(key, includeQueued).map(({ key: _, ...item }) => item);
  }

  /** One pass for the inbox across all routines. Do not ask someone to confirm a send still in flight. */
  reviewCounts() {
    const groups = new Map<string, { key: string; agent: string; count: number; effectIds: string[] }>();
    for (const { key, agent, receipt } of this.pendingReceipts()) {
      if (this.pending.has(receipt.id)) continue;
      const group = JSON.stringify([key, agent]);
      const row = groups.get(group) ?? { key, agent, count: 0, effectIds: [] as string[] };
      if (receipt.kind === "effect") row.effectIds.push(receipt.id);
      row.count++;
      groups.set(group, row);
    }
    return [...groups.values()];
  }

  private pendingReceipts(key?: string, includeQueued = false) {
    const open = (r: Receipt) => r.status === "pending" || (includeQueued && r.status === "queued");
    const waiting = new Map<string, { key: string; run: string; agent: string; ids: string[]; receipt: Receipt }>();
    for (const entry of this.alerts.values()) {
      if ((key !== undefined && entry.last.key !== key) || entry.dismissed) continue;
      for (const receipt of entry.receipts.values()) {
        if (receipt.kind !== "send" || !open(receipt) || !receipt.attempt) continue;
        const original = this.origins.get(receipt.attempt);
        if (original) waiting.set(JSON.stringify([original.key, receipt.id]), { ...original, receipt });
      }
    }
    for (const { origin, receipt } of this.reports.values()) {
      if ((key === undefined || origin.key === key) && open(receipt)) {
        waiting.set(JSON.stringify([origin.key, receipt.id]), { ...origin, receipt });
      }
    }
    return [...waiting.values()];
  }

  unresolved(key: string, ids: string[]): boolean {
    return ids.some(id => {
      const entry = this.alerts.get(identity(key, id));
      return entry && [...entry.receipts.values()].some(r => r.kind === "send" && r.status === "pending");
    });
  }

  /** Close just the selected opaque attempts. Validate the entire snapshot before writing any receipts.
   * No transport, isolation, retry, or business outcome is decided here. */
  leaveUnknown(key: string, ids: unknown, by: string, allowed: (agent: string) => boolean): boolean {
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) return false;
    const batch: { origin: Origin; receipt: Receipt }[] = [];
    for (const id of ids) {
      const row = typeof id === "string" ? this.reports.get(id) : undefined;
      if (!row || row.origin.key !== key || row.receipt.kind !== "effect" || row.receipt.status !== "pending" ||
          !allowed(row.origin.agent)) return false;
      batch.push(row);
    }
    for (const { origin, receipt } of batch) this.write(origin, { ...receipt, by, status: "left-unknown" });
    return true;
  }

  confirm(key: string, run: string, id: string, delivered: boolean, by: string, allowed: (agent: string) => boolean): boolean {
    const report = this.reports.get(id);
    const origin = report?.origin ?? this.origins.get(run);
    if (!origin || origin.run !== run || origin.key !== key || (!report && origin.ids.every(alert => this.alerts.get(identity(key, alert))?.dismissed)) || this.pending.has(id) || !allowed(origin.agent)) return false;
    const current = report?.receipt ?? this.alerts.get(identity(key, origin.ids[0]!))?.receipts.get("send/" + id);
    if (current?.status !== "pending" || current.attempt !== run) return false;
    if (current.transport && this.outbox?.get(current.transport)?.status === "pending") {
      if (delivered) this.outbox.sent(current.transport);
      else this.outbox.dropped(current.transport, "The owner verified non-delivery", "rejected");
    }
    this.write(origin, { ...current, by, status: delivered ? "delivered" : "not-delivered" });
    return true;
  }
}
