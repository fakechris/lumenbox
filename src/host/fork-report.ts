/**
 * A fork's report, kept apart from running anybody for it (INV-3603).
 *
 * The report is a fact once the fork has ended: what it found is in its own conversation, and what its starter is to read
 * is on its record (`fork.handed`), for the request it was started under. Telling the starter is a second thing and only a
 * reminder — a message that may be dropped, refused or never sent, and loses nothing when it is. A turn that opens for the
 * request reads from the record whatever it has not read; that it read it is what its own opening entry says (`forkReceipts`).
 */
import { randomUUID } from "node:crypto";
import type { AgentBus } from "../agents/bus.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { SYSTEM_SENDER } from "../agents/senders.ts";
import type { WorkStamp } from "../agents/work-attention.ts";
import type { Delivery } from "../agents/turn-outcome.ts";
import type { CommitHow, PendingWork } from "./pending-work.ts";

type Host = { bus: Pick<AgentBus, "workAttention">; pendingWork?: PendingWork | undefined };

/**
 * Records a fork's report and settles its ledger row, then reminds its starter when the request it is for has the focus.
 * A request set aside, or one that is over, is not sent anything: the report is on record, and is read when a turn opens for it.
 */
export function keepReport(
  host: Host,
  fork: { id: string | undefined; agentId: string; parent: string; status: string },
  text: string,
  work: WorkStamp | string | undefined,
  remind: () => Delivery,
  log: (line: string) => void = line => console.error(`[deliver] ${line}`),
): void {
  const workId = typeof work === "string" ? work : work?.id;
  if (fork.id !== undefined) {
    host.pendingWork?.forks?.handed(fork.id, text, workId);
    host.pendingWork?.commit([{ id: fork.id, how: (fork.status === "failed" ? "failed" : "late") satisfies CommitHow }]);
  }
  const focus = host.bus.workAttention;
  if (fork.id !== undefined && host.pendingWork?.forks && work !== undefined && focus) {
    const own = focus.noteOf(work, fork.agentId, fork.parent);
    if (!own || own.aside) return;
  }
  try { remind(); }
  catch (error) { log(`fork ${fork.id ?? "(unrecorded)"} ended (${fork.status}); its starter could not be reminded: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`); }
}

type Opened = { role?: string; at?: string; forkReceipts?: { id: string }[] };
type Records = { registry: Pick<AgentRegistry, "readTranscript">; pendingWork?: PendingWork | undefined };

/** The reports on record in a conversation, split by whether a turn there has read them: its opening entry names each it read. */
function reportsIn(host: Records, agentId: string, conversation: string) {
  const forks = host.pendingWork?.forks?.handedIn(agentId, conversation) ?? [];
  if (forks.length === 0) return { unread: forks, read: forks };
  const readAt = new Map<string, string>();
  for (const entry of host.registry.readTranscript(agentId, conversation) as Opened[]) {
    if (entry.role !== "user" || entry.at === undefined) continue;
    for (const receipt of entry.forkReceipts ?? []) if ((readAt.get(receipt.id) ?? "") < entry.at) readAt.set(receipt.id, entry.at);
  }
  const unread = forks.filter(fork => fork.routineRunId === undefined && (readAt.get(fork.id) ?? "") < fork.handed.at);
  return { unread, read: forks.filter(fork => !unread.includes(fork)) };
}

/** The reports a request has on record and has not read: what it is still owed, whether or not anything is queued for it. */
export function unreadReports(host: Records, work: { id: string; owner: string; conversation: string }): string[] {
  return reportsIn(host, work.owner, work.conversation).unread.filter(fork => fork.handed.work === work.id).map(fork => fork.id);
}

/**
 * What opens a turn, with the reports on record that this request has not read put in, and reminders of ones it has read
 * taken out. `work` is the request the turn is for, when it is for one: a report for another request waits for that one.
 */
export function withReports(host: Records, agentId: string, conversation: string, work: WorkStamp | undefined, inbound: readonly InboundMessage[]): readonly InboundMessage[] {
  const { unread, read } = reportsIn(host, agentId, conversation);
  if (unread.length + read.length === 0) return inbound;
  const stale = new Set(read.filter(fork => fork.routineRunId === undefined).map(fork => fork.id));
  const kept = inbound.filter(message => message.forkReceipt === undefined || !stale.has(message.forkReceipt));
  const announced = new Set(kept.flatMap(message => message.forkReceipt ?? []));
  const added = unread.filter(fork => !announced.has(fork.id) && (fork.handed.work === undefined || fork.handed.work === work?.id)).map((fork): InboundMessage => ({
    id: randomUUID(), fromId: SYSTEM_SENDER, fromName: SYSTEM_SENDER, text: fork.handed.text, priority: false, receivedAt: fork.handed.at,
    ...(conversation !== "main" ? { conversation } : {}), forkReceipt: fork.id, steerable: false,
    ...(work ? { work, execution: { kind: "derived", source: "work", id: work.id } } : { execution: { kind: "host", source: "notice" } }),
  }));
  return added.length === 0 && kept.length === inbound.length ? inbound : [...kept, ...added];
}
