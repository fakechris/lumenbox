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
import { MAIN_CONVERSATION, type AgentRegistry } from "../agents/registry.ts";
import { SYSTEM_SENDER } from "../agents/senders.ts";
import type { WorkStamp } from "../agents/work-attention.ts";
import type { Delivery } from "../agents/turn-outcome.ts";
import type { ForkChild } from "./fork-events.ts";
import type { CommitHow, PendingWork } from "./pending-work.ts";

/** How much of a report is kept and handed over: what a message to an agent may carry, less the room to say it was cut. */
export const REPORT_CHARS = 7600;

/** The report as it is kept and handed over. One that is too long says so, how much is missing and where the whole of it is: never cut in silence. */
export function bounded(text: string, child: string | undefined): string {
  if (text.length <= REPORT_CHARS) return text;
  return `${text.slice(0, REPORT_CHARS)}\n\n[This report was cut here: ${text.length - REPORT_CHARS} more characters are not in it. ` +
    (child !== undefined ? `The whole of what the fork wrote is in its own conversation (${child}).]` : "The whole of what the fork wrote is in its own conversation.]");
}

/** What a report's reminder is sent under: the fork it is of and the report's own id. A notice that a report could not be saved has neither. */
export type ReportMark = { forkReceipt?: string; id?: string };

type Host = { bus: Pick<AgentBus, "workAttention">; pendingWork?: PendingWork | undefined };

/**
 * Records a fork's report and settles its ledger row (`settle`, when it ends some other way than by reporting: a restart
 * that dropped it), then reminds its starter when the request it is for has the focus.
 * A request set aside, or one that is over, is not sent anything: the report is on record, and is read when a turn opens for it.
 */
export function keepReport(
  host: Host,
  fork: { id: string | undefined; agentId: string; parent: string; child?: string; status: string },
  whole: string,
  work: WorkStamp | string | undefined,
  remind: (text: string, mark: ReportMark) => Delivery,
  log: (line: string) => void = line => console.error(`[deliver] ${line}`),
  settle?: () => void,
): void {
  const forks = host.pendingWork?.forks, known = fork.id !== undefined && forks?.get(fork.id) !== undefined;
  const workId = typeof work === "string" ? work : work?.id, text = bounded(whole, fork.child ?? forks?.get(fork.id ?? "")?.child), report = randomUUID();
  // A fork this host keeps no record of (no fork record at all) has only the message to carry its report: told, then settled.
  const saved = known ? forks!.handed(fork.id!, report, text, workId) : undefined;
  if (saved === false) {
    // Its row is left open: the request stays owed it, and the next start reads the fork's conclusion from its conversation again.
    // Nothing is run a second time for that, and nothing is retried here.
    log(`fork ${fork.id} ended (${fork.status}) and its report could not be saved on its record: its row stays open, and the next start reads what it concluded again`);
  } else if (fork.id !== undefined) {
    if (settle) settle(); else host.pendingWork?.commit([{ id: fork.id, how: (fork.status === "failed" ? "failed" : "late") satisfies CommitHow }]);
  }
  const focus = host.bus.workAttention;
  if (saved === true && work !== undefined && focus) {
    const own = focus.noteOf(work, fork.agentId, fork.parent);
    if (!own || own.aside) return;
  }
  // Unsaved, what is sent is a notice of the failure and no report's reminder: it carries no report's mark, so no later reading
  // of the record takes it for a reminder of a report that was replaced or read, and drops it.
  try { if (saved === false) remind(`${text}\n\n${UNSAVED}`, {}); else remind(text, { ...(fork.id !== undefined ? { forkReceipt: fork.id } : {}), id: report }); }
  catch (error) { log(`fork ${fork.id ?? "(unrecorded)"} ended (${fork.status}); its starter could not be reminded: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`); }
}

/** Said with a report the host could not keep: this message is then the only copy in this process, and the person should know it. */
export const UNSAVED = "[The host could not save this report on the fork's record. Until the host is started again this message is the only copy of it. " +
  "The fork's row stays open, and at the next start what the fork concluded is read from its conversation again. Tell the person.]";

/**
 * Which forks the cleanup of old fork history keeps whatever their age: one whose row is still open, and one whose report a
 * request that still stands has not read. A request that was answered or stopped holds nothing, so history still ends.
 */
export const owedForks = (host: Records & { bus: { workAttention?: Pick<NonNullable<AgentBus["workAttention"]>, "byId"> | undefined } }) => (): ((fork: ForkChild) => boolean) => {
  const open = new Set((host.pendingWork?.open() ?? []).map(row => row.id));
  return fork => {
    if (open.has(fork.id)) return true;
    const work = fork.handed?.work === undefined ? undefined : host.bus.workAttention?.byId(fork.handed.work);
    return !!work && work.status !== "answered" && work.status !== "cancelled" && unreadReports(host, work).includes(fork.id);
  };
};

type Opened = { role?: string; forkReceipts?: { id: string; message?: string }[] };
type Records = { registry: Pick<AgentRegistry, "readTranscript">; pendingWork?: PendingWork | undefined };

/**
 * The reports on record in a conversation, split by whether a turn there has read them. A turn's opening entry names the
 * message that carried each report it read, and a report is carried under its own id: read is that id being named, never one
 * time being later than another.
 */
function reportsIn(host: Records, agentId: string, conversation: string, run?: string) {
  // A routine's fork reports to its Run: only a turn of that Run reads it, and once the Run is over nobody does.
  const forks = (host.pendingWork?.forks?.handedIn(agentId, conversation) ?? []).filter(fork => fork.routineRunId === undefined || fork.routineRunId === run);
  if (forks.length === 0) return { unread: forks, read: forks };
  const named = new Set<string>();
  for (const entry of host.registry.readTranscript(agentId, conversation) as Opened[])
    if (entry.role === "user") for (const receipt of entry.forkReceipts ?? []) if (receipt.message !== undefined) named.add(receipt.message);
  return { unread: forks.filter(fork => !named.has(fork.handed.id)), read: forks.filter(fork => named.has(fork.handed.id)) };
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
  const run = inbound.find(message => message.routineRunId !== undefined)?.routineRunId;
  return openReports(reportsIn(host, agentId, conversation, run), conversation, work, inbound);
}

/** One snapshot per queue inspection, never shared across turns. A stale reminder can
 * still open a newer unread report. Use the exact same projection as the turn. */
export const spentReports = (host: Records) => (agent: string, counted?: ReadonlySet<string>) => {
  const snapshots = new Map<string, ReturnType<typeof reportsIn>>();
  return (message: InboundMessage): boolean => {
    if (!message.forkReceipt || message.fromId !== SYSTEM_SENDER) return false;
    const conversation = message.conversation ?? MAIN_CONVERSATION;
    const key = JSON.stringify([conversation, message.routineRunId]);
    let reports = snapshots.get(key);
    if (!reports) {
      reports = reportsIn(host, agent, conversation, message.routineRunId);
      snapshots.set(key, reports);
    }
    const inputs = openReports(reports, conversation, message.work, [message]);
    // Empty projections are always spent. Only settlement can discount a live
    // reminder, and only when every input is already on its unread list.
    return inputs.every(input => input.forkReceipt !== undefined && counted?.has(input.forkReceipt));
  };
};

function openReports({ unread, read }: ReturnType<typeof reportsIn>, conversation: string, work: WorkStamp | undefined, inbound: readonly InboundMessage[]): readonly InboundMessage[] {
  if (unread.length + read.length === 0) return inbound;
  // A reminder of a report already read, or of one a newer report has replaced, opens nothing.
  const current = new Map([...unread, ...read].map(fork => [fork.id, fork.handed.id])), stale = new Set(read.map(fork => fork.handed.id));
  const kept = inbound.filter(message => message.forkReceipt === undefined || !current.has(message.forkReceipt) || (current.get(message.forkReceipt) === message.id && !stale.has(message.id)));
  const announced = new Set(kept.map(message => message.id));
  const added = unread.filter(fork => !announced.has(fork.handed.id) && (fork.routineRunId !== undefined || fork.handed.work === undefined || fork.handed.work === work?.id)).map((fork): InboundMessage => ({
    id: fork.handed.id, fromId: SYSTEM_SENDER, fromName: SYSTEM_SENDER, text: fork.handed.text, priority: false, receivedAt: fork.handed.at,
    ...(conversation !== "main" ? { conversation } : {}), forkReceipt: fork.id, steerable: false, ...(fork.routineRunId !== undefined ? { routineRunId: fork.routineRunId } : {}),
    ...(work ? { work } : {}),
    execution: fork.routineRunId !== undefined ? { kind: "derived", source: "routine", id: fork.routineRunId } : work ? { kind: "derived", source: "work", id: work.id } : { kind: "host", source: "notice" },
  }));
  return added.length === 0 && kept.length === inbound.length ? inbound : [...kept, ...added];
}
