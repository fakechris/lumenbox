import { resultScope } from "./derived-execution.ts";
import { unreadReports } from "./fork-report.ts";
import type { AgentBus } from "../agents/bus.ts";
import type { ExceptionLedger } from "./exceptions.ts";
import { noteJobEnd } from "./exceptions.ts";
import { JobWatch, type JobWatchDeps } from "./job-watch.ts";
import type { PendingWork } from "./pending-work.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import type { Task } from "./tasks.ts";
import type { WorkStamp } from "../agents/work-attention.ts";
import { reconsider, STRANDED_GRACE_MS, WaitingSweep, type WaitingWorld } from "./work-owed.ts";

interface WatchHost {
  scheduler?: Pick<import("./schedule.ts").Scheduler, "liveRunIn">;
  bus: AgentBus;
  exceptions: ExceptionLedger;
  pendingWork?: PendingWork;
  generations: { current(id: string): number };
  registry: Pick<AgentRegistry, "boxOf" | "withContext" | "tryGet"> & Partial<Pick<AgentRegistry, "readTranscript">>;
  policy?: { pending(): readonly { returnTo?: { work: { id: string } } }[] };
  tasks?: WaitingWorld["tasks"];
  modelReady?: JobWatchDeps["ready"];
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
    reports: work => host.registry.readTranscript ? unreadReports({ registry: host.registry as never, pendingWork: host.pendingWork }, work) : [],
    active: (agentId, conversation) => host.bus.isActive(agentId, conversation),
    ...(host.tasks !== undefined ? { tasks: host.tasks } : {}),
    wake: agentId => { void host.bus.wake(agentId); },
    log: line => console.error(`[work] ${line}`),
  };
}

/** Said of a work whose job runs on a computer that cannot be asked about it: the reading a person gets is the one for a missing tool or computer. */
export const COMPUTER_OUT_OF_REACH = "required tool unavailable: Bash";

/** How the minute's look is started: given what to run, it runs it every minute with the time. A test hands in its own and calls it. */
export type MinuteTick = (run: (now: Date) => void) => void;
const everyMinute = (closed: () => boolean): MinuteTick => run => {
  const timer = setInterval(() => { if (closed()) clearInterval(timer); else run(new Date()); }, 60_000);
  timer.unref?.();
};

/**
 * Looks again at a work whenever something it was owed ends (INV-2851): a ledger record of it settled, a hold on it let
 * go. At once, with no pause: `reconsider` ends nothing that has a turn running, a message queued for it, a record
 * open, a hold or a consent, and every path that settles a record does so after the message it sends was queued or
 * its turn began (the job watch pays after its wake's turn; a fork commits once its note was admitted; a plan commits
 * after its summary was delivered). A path that settles first would leave the work owed nothing for an instant with
 * its message a step behind; nothing here does, and the sweep's rule of ending only on a second look is what stands
 * behind that. Once a minute every work is looked at, for the path that forgot to say.
 */
function watchOwed(host: WatchHost, rewatch: () => void, tick: MinuteTick): (workId: string | undefined) => void {
  const hooked = new WeakSet<PendingWork>();
  const again = (workId: string | undefined): void => {
    const ledger = host.pendingWork;
    if (ledger !== undefined && !hooked.has(ledger)) { hooked.add(ledger); ledger.onSettled(item => again(item.workId)); }
    const world = workId === undefined ? undefined : waitingWorldOf(host);
    if (world !== undefined) reconsider(world, workId!);
  };
  let sweep: WaitingSweep | undefined;
  tick(now => {
    again(undefined);
    const world = waitingWorldOf(host);
    if (world === undefined) return;
    // A wake still written down as owed whose job nobody is watching any more is watched again, as at a start.
    try { rewatch(); sweep ??= new WaitingSweep(world, STRANDED_GRACE_MS); sweep.pass(now); }
    catch (error) { console.error(`[work] the sweep for work waiting on nothing failed (${error instanceof Error ? error.message : String(error)})`); }
  });
  return again;
}

/**
 * What a person reads of a work while the computer its job runs on cannot be asked about it (INV-2851). The job is
 * not counted as running (`JobWatch.workJobs`), and the work says what a missing tool or computer says: it lacks its
 * computer, and goes on when that is back. A turn still running takes the same reading when it ends, from the root's
 * own note of what is unavailable. When the box answers again the work waits for related work as before.
 */
function readReach(host: WatchHost, job: { work?: WorkStamp; agentId: string }, reachable: boolean): void {
  const attention = host.bus.workAttention, stamp = job.work, root = stamp === undefined ? undefined : attention?.byId(stamp.id);
  if (attention === undefined || stamp === undefined || root === undefined) return;
  const waitingOnJobBox = root.unavailable?.some(block => block.participant === job.agentId && block.tool === "Bash");
  attention.capability(stamp, job.agentId, "Bash", reachable);
  if (root.status !== "waiting") return;
  if (!reachable && root.wait === "dependency") attention.settle(stamp, "waiting", COMPUTER_OUT_OF_REACH, "capability");
  else if (reachable && root.wait === "capability" && waitingOnJobBox && !attention.byId(stamp.id)?.unavailable?.length) attention.settle(stamp, "waiting", "waiting for related work", "dependency");
}

export function createJobWatch(host: WatchHost, box: JobWatchDeps["box"],
  closed: () => boolean, tick: MinuteTick = everyMinute(closed), timing: Pick<JobWatchDeps, "retryMs" | "pollMs" | "mergeMs" | "lostAfterMs" | "now"> = {}): JobWatch {
  const again = watchOwed(host, () => { watch.recover(); }, tick);
  const watch: JobWatch = new JobWatch({
    ...timing,
    reach: (job, reachable) => readReach(host, job, reachable),
    box,
    ledger: () => { again(undefined); return host.pendingWork; }, // the ledger is opened after the watch is built: its settled records are heard from its first use
    generation: id => host.generations.current(host.registry.boxOf(id).id),
    log: line => console.error(`[jobs] ${line}`),
    exitReceipt: (job, client, receipt) => {
      if (!job.execution) return;
      const run = host.scheduler?.liveRunIn(job.scope?.routineParent?.conversation ?? job.conversation, job.execution.root);
      if (run?.state === "taken" && run.execution?.boot === job.execution.boot) run.resources?.observeExits(client, [receipt]);
    },
    observed: (job, end) => {
      if (end.exit_code === undefined && !end.interrupted) return;
      const commands = host.pendingWork?.open().filter(row => row.kind === "command" && row.child === job.jobId && row.workId === job.work?.id);
      if (commands?.length) host.pendingWork?.commit(commands.map(row => ({ id: row.id, how: "unknown", why: "Process exit observed; business result not verified" })));
    },
    isCancelled: id => !!host.bus.workAttention?.cancelled(id),
    started: job => { if (job.work) host.bus.workAttention?.hold(job.work, job.jobId); },
    released: job => { if (job.work) { host.bus.workAttention?.release(job.work, job.jobId); again(job.work.id); } },
    ended: (job, end) => noteJobEnd(host.exceptions, job, end),
    ready: async (agent, scope) => await host.modelReady?.(agent, scope) ?? true,
    withdraw: (agent, conversation, id, work) => host.bus.withdrawJobReceipt(agent, conversation, id, work),
    wake: async (agent, conversation, text, work, receipts, execution, scope) => {
      if (closed()) throw new Error("the host is stopping"); // not told: the next start brings the notice back
      return await host.registry.withContext(agent, conversation, async () => {
        const run = execution && host.scheduler?.liveRunIn(scope?.routineParent?.conversation ?? conversation, execution.root);
        if (execution && (!run || run.execution?.boot !== execution.boot || run.resources?.active === false || run.state !== "taken")) return "gone" as const;
        if (work && !host.bus.workAttention?.valid(work, agent)) {
          // Whoever started it is no longer at the request: what it was asked ended and the request was set aside, or the focus is
          // elsewhere. The end is still the request's, so its owner is told under it; a request already over keeps nothing. Its own
          // job, the owner reads whole. Somebody else's, only that it ended and how: what it ran and printed may hold what was
          // that agent's alone, and the note written for its starter tells the reader to go on with the work.
          const name = host.registry.tryGet(agent)?.profile.name ?? agent;
          const ends = (receipts ?? []).map(receipt => `- ${receipt.jobId}: ${receipt.brief ?? "how it ended is not known here"}`).join("\n");
          const told = agent === work.owner ? text : `[Background work ${name} started under this request has ended after ${name} had left it. Nobody is acting on it.]\n${ends}\n\n` +
            `What it ran and what it printed are not passed on. If the outcome matters, check what it was meant to produce or ask ${name}; nothing has been retried.`;
          // By id: the request as it is now, set aside or taken up again. One that is over keeps nothing, and then nobody was told.
          // It goes marked as what it is, a command's end, so it is kept as one if the focus moves again before it is read. The
          // mark names the jobs and how they ended, never what they ran or printed: that stays with whoever started them.
          const ended = { receipts: (receipts ?? []).map(receipt => ({ jobId: receipt.jobId, note: "", ...(receipt.brief !== undefined ? { brief: receipt.brief } : {}) })) };
          if (host.bus.deliverSystem(work.owner, told, work.conversation, work.id, undefined, undefined, undefined, { jobBatch: ended }).how !== "queued") return "gone" as const;
          void host.bus.wake(work.owner);
          return;
        }
        const receipt = resultScope(scope, agent, conversation);
        const owner = receipt.childScope?.routineParent ? undefined : run;
        const id = owner?.id ?? work?.id;
        // An earlier try whose turn never opened left its message queued: this one replaces it.
        for (const { jobId } of receipts ?? []) host.bus.withdrawJobReceipt(agent, conversation, jobId, work);
        host.bus.sendFromUser(agent, text, { conversation, work, ...receipt, execution: id
            ? { kind: "derived", source: "job", id }
            : scope?.lineage ? { kind: "derived", source: "child", id: scope.lineage.id } : {kind:"host", source:"notice"},
          ...(owner ? { routineRunId: owner.id, toolScope: owner.toolScope } : {}), steerable: false, lane: "background", synthetic: true,
          origin: "host:jobs", ...(receipts ? { jobBatch: { work, receipts } } : {}) });
        await host.bus.runExclusive(agent, { userDriven: true, conversation });
      });
    },
  });
  return watch;
}
