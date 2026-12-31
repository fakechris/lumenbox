/**
 * A background fork across a restart of the host (INV-2644, docs/117 §3.3).
 *
 * Work handed to a background fork is work somebody was told is under way: the parent ended its
 * turn saying so, and an event that was taken on and moved to the background is answered from the
 * fork's result. It has to outlive the process. Until this file a restart dropped every fork — the
 * parent got a note with the fork's last words, and decided whether to start over — and a fork a
 * steer had started again was not in the ledger at all, so it vanished without the note while its
 * record still read "running".
 *
 * Now the ledger says which forks report by message (pending-work.ts), and after a restart each of
 * those goes on from where it was:
 *
 *   - a brief still in the queue is replayed with the rest of the inbox;
 *   - a turn the restart interrupted continues the way any interrupted turn does
 *     (`resumeInterrupted`, by name — the one home for that), with its checkpoints, its parked
 *     approvals and its limit on being started again;
 *   - a fork that had finished and not yet been read is simply read.
 *
 * Then `reportWhenDone` (fork-tool.ts) hands its findings to the parent conversation, the same
 * routine and the same single note a steered fork ends with.
 *
 * A fork that cannot go on is not dropped either. It ends as `partial`, with what it had said, and
 * the parent is told once: the record is settled only when that note is admitted, and a note
 * already queued is found by its tag on the next start. `partial` because that is what it is — the
 * parent may steer the same fork on, in its conversation and worktree, or start over.
 *
 * What makes it stop (`forkRefusal`), so that a fork which takes the host down is not picked up
 * forever:
 *
 *   - `FORK_PICKUPS` restarts since it was started or last steered, of any kind;
 *   - its turn has been started again `MAX_RESUMES` times after a crash (resume.ts — a clean
 *     shutdown is not counted against a turn);
 *   - it was started more than `FORK_MAX_AGE_MS` ago: a fork is not a standing worker;
 *   - its brief is gone: nothing queued, no turn open, nothing in its conversation.
 *
 * A fork joined inside its parent's turn is not here. Its parent's turn was interrupted with it and
 * is resumed with the ledger's "dropped" note in front of it; whether to fork again is that turn's
 * to decide, which is what it already did (pending-work.ts `sweep`).
 */

import { keepReport, owedForks } from "./fork-report.ts";
import { ForkEvents, forkEventsPath } from "./fork-events.ts";
import type { AgentBus } from "../agents/bus.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import { fenceLine } from "./fork-fence.ts";
import { expireKeptWorktrees, parentWakeMessage, reportWhenDone, saidSoFar } from "./fork-tool.ts";
import type { OpenFork, PendingWork, SweepDeps } from "./pending-work.ts";
import { type InterruptedTurn, resumeSpent, type TurnLedger } from "./resume.ts";

/** How many restarts may pick one fork up between two starts of it (a spawn, or a steer that starts it again). */
export const FORK_PICKUPS = 3;
/** How long after it was started a fork is still picked up. */
export const FORK_MAX_AGE_MS = 24 * 60 * 60_000;

/** What recovery needs of the host; the orchestrator is one. */
export interface ForkHost {
  tasks?: import("./tasks.ts").TaskStore;
  registry: AgentRegistry;
  bus: AgentBus;
  pendingWork: PendingWork | undefined;
  turns: Pick<TurnLedger, "interrupted"> | undefined;
  boxFor(agentId: string): BoxClient | undefined;
  /** Continues the interrupted turns `only` selects, fork turns included; a turn it will not continue is ended and counted as abandoned. */
  resumeInterrupted(only: (turn: InterruptedTurn) => boolean): { resumed: number; abandoned: number; parked?: number };
}

const turnOf = (fork: OpenFork) => (turn: InterruptedTurn): boolean => turn.agentId === fork.agentId && turn.conversation === fork.child;

/** Why this background fork cannot go on after a restart, or undefined when it can. Read before anything of its is cancelled. */
export function forkRefusal(host: Pick<ForkHost, "registry" | "bus" | "turns">, fork: OpenFork, now = Date.now()): string | undefined {
  if (now - Date.parse(fork.at) > FORK_MAX_AGE_MS) {
    return `it was started more than ${Math.round(FORK_MAX_AGE_MS / 3_600_000)} hours ago, and a fork is not kept going that long`;
  }
  if (fork.resumes >= FORK_PICKUPS) return `it had already been picked up after ${FORK_PICKUPS} restarts`;
  const turn = host.turns?.interrupted({ includeForks: true }).find(turnOf(fork));
  if (turn !== undefined) {
    return resumeSpent(turn) ? `the process ended ${turn.attempt} times with its turn running, and a turn is not started again after that` : undefined;
  }
  const briefKept = (fork.inboxSeq !== undefined && host.bus.hasQueuedFork(fork.agentId, fork.child, { inboxSeq: fork.inboxSeq })) || host.registry.readTranscript(fork.agentId, fork.child).length > 0;
  return briefKept ? undefined : "its brief was lost before it began";
}

/** The host's fork record (made here when the host made its own ledger), told what its cleanup of old history may not forget. */
export function forkRecordOf(host: Pick<ForkHost, "registry" | "bus">, ledger: PendingWork, own: boolean): void {
  if (own) ledger.forks = new ForkEvents(forkEventsPath(), line => console.error(`[fork-events] ${line}`));
  if (ledger.forks) ledger.forks.holds = owedForks({ registry: host.registry, bus: host.bus, pendingWork: ledger });
}

/** How the restart sweep keeps its note for a fork it dropped: as that fork's report, for its request, reminded of when the request has the focus. */
export const keepDropped = (host: Pick<ForkHost, "bus" | "pendingWork">): SweepDeps["keep"] => (fork, text, settle) =>
  keepReport(host, { id: fork.id, agentId: fork.agentId, parent: fork.parent, child: fork.child, status: "partial" }, text, fork.workId,
    (report, mark) => host.bus.deliverSystem(fork.agentId, report, fork.parent, fork.workId, undefined, undefined, undefined, mark), undefined, settle);

/**
 * Ends a background fork that cannot go on: what it had said goes on record as its report, `partial`, for the request it was
 * started under, and its row is settled. Its starter is reminded when the request has the focus; nothing waits on that.
 */
export function failFork(host: Pick<ForkHost, "registry" | "bus" | "pendingWork">, fork: OpenFork, why: string): void {
  const agent = host.registry.tryGet(fork.agentId);
  if (agent === undefined) return;
  const said = saidSoFar(host.registry, fork.agentId, fork.child);
  const kept = host.pendingWork?.forks?.get(fork.id)?.worktreePath;
  const text =
    `--- fork ${fork.id} (partial: not continued after a restart) ---\n` +
    `This fork was running in the background when the host restarted, and it was not continued: ${why}. ` +
    `Its brief began: "${fork.brief}". ` +
    (said === ""
      ? "It had said nothing yet."
      : "What it had said so far is below. It is where the fork had got to, not a finished result, and a step that was " +
        `running when it stopped may or may not have happened.\n\n${said}`) +
    (kept !== undefined ? `\n[worktree kept at ${kept}]` : "") + fenceLine(host, fork.id);
  host.pendingWork?.forks?.reported(fork.id, "partial", `not continued after a restart: ${why}`);
  keepReport(host, { id: fork.id, agentId: agent.id, parent: fork.parent, child: fork.child, status: "partial" }, parentWakeMessage(fork.id, "partial", text), fork.workId,
    (report, mark) => host.bus.deliverSystem(agent.id, report, fork.parent, fork.workId, undefined, undefined, undefined, mark), undefined,
    () => host.pendingWork?.commit([{ id: fork.id, how: "partial", why }]));
  console.error(`[pending-work] background fork ${fork.id} of ${fork.parent} ended as partial after a restart: ${why}`);
}

/**
 * Continues the forks the sweep kept, once the inbox has replayed: each interrupted turn is picked
 * up by name, and each fork is waited for and reported. Also where kept worktrees are looked at on
 * a start, for agents that never fork again.
 */
export function continueForks(host: ForkHost): { continued: number; failed: number } {
  const ledger = host.pendingWork;
  let continued = 0;
  let failed = 0;
  for (const fork of ledger?.resumable.splice(0) ?? []) {
    const agent = host.registry.tryGet(fork.agentId);
    if (agent === undefined) continue;
    if (host.resumeInterrupted(turnOf(fork)).abandoned > 0) {
      // Its work was stopped, or its conversation moved on, while the host was down: the turn is ended, not continued.
      const why = "the turn it was in could not be continued";
      failFork(host, fork, why);
      failed += 1;
      continue;
    }
    ledger?.forks?.resumed(fork.agentId, fork.child, "host restarted");
    // The hold the dead process had on the parent's work went with it; taken again for as long as this fork runs.
    const work = fork.workId !== undefined ? host.bus.workAttention?.forId(fork.agentId, fork.parent, fork.workId) : undefined;
    const box = host.boxFor(agent.id);
    void reportWhenDone(
      { agent, bus: host.bus, registry: host.registry, pendingWork: ledger, tasks: host.tasks,
         ...(box !== undefined ? { box } : {}), ...(work !== undefined ? { work } : {}), ...(fork.workId !== undefined ? { workId: fork.workId } : {}) },
      fork,
      () => host.turns?.interrupted({ includeForks: true }).some(turnOf(fork)) === true
    );
    continued += 1;
  }
  for (const agent of host.registry.list()) {
    const box = host.boxFor(agent.id);
    if (box !== undefined) void expireKeptWorktrees({ agent, bus: host.bus, pendingWork: ledger, box }).catch(() => undefined);
  }
  return { continued, failed };
}
