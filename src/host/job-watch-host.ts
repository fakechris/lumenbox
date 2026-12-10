import type { AgentBus } from "../agents/bus.ts";
import type { ExceptionLedger } from "./exceptions.ts";
import { noteJobEnd } from "./exceptions.ts";
import { JobWatch, type JobWatchDeps } from "./job-watch.ts";
import type { PendingWork } from "./pending-work.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import type { Task } from "./tasks.ts";
import { reconsider, STRANDED_GRACE_MS, WaitingSweep, type WaitingWorld } from "./work-owed.ts";

interface WatchHost {
  bus: AgentBus;
  exceptions: ExceptionLedger;
  pendingWork?: PendingWork;
  generations: { current(id: string): number };
  registry: Pick<AgentRegistry, "boxOf" | "withContext">;
  policy?: { pending(): readonly { returnTo?: { work: { id: string } } }[] };
  tasks?: { get(id: string): Task | undefined; turnFinished(id: string, now?: Date): unknown };
}

/** The host as the owed-work rule reads it (work-owed.ts); undefined while the host keeps no work roots. */
export function waitingWorldOf(host: WatchHost): WaitingWorld | undefined {
  const attention = host.bus.workAttention;
  if (attention === undefined) return undefined;
  return {
    attention,
    approvals: () => host.policy?.pending() ?? [],
    queued: (agentId, work) => host.bus.relatedPending(agentId, work),
    ledger: () => host.pendingWork?.open() ?? [],
    active: (agentId, conversation) => host.bus.isActive(agentId, conversation),
    ...(host.tasks !== undefined ? { tasks: host.tasks } : {}),
    wake: agentId => { void host.bus.wake(agentId); },
    log: line => console.error(`[work] ${line}`),
  };
}

/**
 * Looks again at a work whenever something it was owed ends (INV-2851): a ledger record of it settled, a hold on it let
 * go. And once a minute, at every work, for the path that forgot to say. A moment after the event, so the message a
 * settled record sends has been queued before the work is judged to be owed nothing.
 */
function watchOwed(host: WatchHost, closed: () => boolean, rewatch: () => void): (workId: string | undefined) => void {
  const hooked = new WeakSet<PendingWork>();
  const again = (workId: string | undefined): void => {
    const ledger = host.pendingWork;
    if (ledger !== undefined && !hooked.has(ledger)) { hooked.add(ledger); ledger.onSettled(item => again(item.workId)); }
    if (workId === undefined) return;
    setTimeout(() => { const world = closed() ? undefined : waitingWorldOf(host); if (world !== undefined) reconsider(world, workId); }, 1_000).unref?.();
  };
  let sweep: WaitingSweep | undefined;
  const timer = setInterval(() => {
    if (closed()) { clearInterval(timer); return; }
    again(undefined);
    const world = waitingWorldOf(host);
    if (world === undefined) return;
    // A wake still written down as owed whose job nobody is watching any more is watched again, as at a start.
    try { rewatch(); sweep ??= new WaitingSweep(world, STRANDED_GRACE_MS); sweep.pass(); }
    catch (error) { console.error(`[work] the sweep for work waiting on nothing failed (${error instanceof Error ? error.message : String(error)})`); }
  }, 60_000);
  timer.unref?.();
  return again;
}

export function createJobWatch(host: WatchHost, box: JobWatchDeps["box"],
  closed: () => boolean): JobWatch {
  const again = watchOwed(host, closed, () => { watch.recover(); });
  const watch: JobWatch = new JobWatch({
    box,
    ledger: () => host.pendingWork,
    generation: id => host.generations.current(host.registry.boxOf(id).id),
    log: line => console.error(`[jobs] ${line}`),
    observed: (job, end) => {
      if (end.exit_code === undefined && !end.interrupted) return;
      const commands = host.pendingWork?.open().filter(row => row.kind === "command" && row.child === job.jobId && row.workId === job.work?.id);
      if (commands?.length) host.pendingWork?.commit(commands.map(row => ({ id: row.id, how: "unknown", why: "Process exit observed; business result not verified" })));
    },
    isCancelled: id => !!host.bus.workAttention?.cancelled(id),
    started: job => { if (job.work) host.bus.workAttention?.hold(job.work, job.jobId); },
    released: job => { if (job.work) { host.bus.workAttention?.release(job.work, job.jobId); again(job.work.id); } },
    ended: (job, end) => noteJobEnd(host.exceptions, job, end),
    withdraw: (agent, conversation, id, work) => host.bus.withdrawJobReceipt(agent, conversation, id, work),
    wake: async (agent, conversation, text, work, receipts) => {
      if (closed()) return;
      await host.registry.withContext(agent, conversation, async () => {
        host.bus.sendFromUser(agent, text, { conversation, work, steerable: false, lane: "background", synthetic: true,
          origin: "host:jobs", ...(receipts ? { jobBatch: { work, receipts } } : {}) });
        await host.bus.runExclusive(agent, { userDriven: true, conversation });
      });
    },
  });
  return watch;
}
