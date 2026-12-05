import type { AgentBus } from "../agents/bus.ts";
import type { ExceptionLedger } from "./exceptions.ts";
import { noteJobEnd } from "./exceptions.ts";
import { JobWatch, type JobWatchDeps } from "./job-watch.ts";
import type { PendingWork } from "./pending-work.ts";
import type { AgentRegistry } from "../agents/registry.ts";

interface WatchHost {
  bus: AgentBus;
  exceptions: ExceptionLedger;
  pendingWork?: PendingWork;
  generations: { current(id: string): number };
  registry: Pick<AgentRegistry, "boxOf" | "withContext">;
}

export function createJobWatch(host: WatchHost, box: JobWatchDeps["box"],
  closed: () => boolean): JobWatch {
  return new JobWatch({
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
    released: job => { if (job.work) host.bus.workAttention?.release(job.work, job.jobId); },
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
}
