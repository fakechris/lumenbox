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

import type { AgentBus } from "../agents/bus.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import { expireKeptWorktrees, parentWakeMessage, reportWhenDone } from "./fork-tool.ts";
import type { OpenFork, PendingWork } from "./pending-work.ts";
import { type InterruptedTurn, resumeSpent, type TurnLedger } from "./resume.ts";

/** How many restarts may pick one fork up between two starts of it (a spawn, or a steer that starts it again). */
export const FORK_PICKUPS = 3;
/** How long after it was started a fork is still picked up. */
export const FORK_MAX_AGE_MS = 24 * 60 * 60_000;
/** How much of what a fork had said is handed over when it cannot go on: its end, which is where it had got to. */
const PARTIAL_CHARS = 4000;

/** What recovery needs of the host; the orchestrator is one. */
export interface ForkHost {
  registry: AgentRegistry;
  bus: AgentBus;
  pendingWork: PendingWork | undefined;
  turns: Pick<TurnLedger, "interrupted"> | undefined;
  boxFor(agentId: string): BoxClient | undefined;
  /** Continues the interrupted turns `only` selects, fork turns included; a turn it will not continue is ended and counted as abandoned. */
  resumeInterrupted(only: (turn: InterruptedTurn) => boolean): { resumed: number; abandoned: number; parked?: number };
}

/**
 * Everything the child had said, oldest first: its replies, and what it wrote beside its tool calls
 * in rounds that never reached a reply — after an interruption that is often all there is.
 */
function saidSoFar(host: Pick<ForkHost, "registry">, fork: OpenFork): string {
  const entries = host.registry.readTranscript(fork.agentId, fork.child) as { role?: string; kind?: string; text?: string; blocks?: { type?: string; text?: string }[] }[];
  return entries
    .filter(entry => entry.role === "assistant")
    .flatMap(entry => (entry.kind === undefined ? [entry.text] : entry.kind === "blocks" ? (entry.blocks ?? []).filter(block => block.type === "text").map(block => block.text) : []))
    .filter((text): text is string => typeof text === "string" && text.trim() !== "")
    .join("\n\n")
    .trim();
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
  const briefKept = host.bus.hasQueuedText(fork.agentId, fork.child, "") || host.registry.readTranscript(fork.agentId, fork.child).length > 0;
  return briefKept ? undefined : "its brief was lost before it began";
}

/**
 * Ends a background fork that cannot go on: the parent is handed what it had said, as `partial`,
 * and its record says so. Returns whether the note was admitted — the caller settles the ledger
 * only then, so a note that could not be written is tried again on the next start.
 */
export function failFork(host: Pick<ForkHost, "registry" | "bus" | "pendingWork">, fork: OpenFork, why: string): boolean {
  const agent = host.registry.tryGet(fork.agentId);
  if (agent === undefined) return true;
  const said = saidSoFar(host, fork);
  const kept = host.pendingWork?.forks?.get(fork.id)?.worktreePath;
  const text =
    `--- fork ${fork.id} (partial: not continued after a restart) ---\n` +
    `This fork was running in the background when the host restarted, and it was not continued: ${why}. ` +
    `Its brief began: "${fork.brief}". ` +
    (said === ""
      ? "It had said nothing yet."
      : "What it had said so far is below. It is where the fork had got to, not a finished result, and a step that was " +
        `running when it stopped may or may not have happened.\n\n${said.length > PARTIAL_CHARS ? `…${said.slice(-PARTIAL_CHARS)}` : said}`) +
    (kept !== undefined ? `\n[worktree kept at ${kept}]` : "");
  const told = host.bus.deliverSystem(agent.id, parentWakeMessage(fork.id, "partial", text), fork.parent, fork.workId) !== undefined || host.bus.inboxless;
  if (told) {
    host.pendingWork?.forks?.reported(fork.id, "partial", `not continued after a restart: ${why}`);
    console.error(`[pending-work] background fork ${fork.id} of ${fork.parent} ended as partial after a restart: ${why}`);
  }
  return told;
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
      // Counted only when the parent was told: untold, the record stays open and the next start says it.
      if (failFork(host, fork, why)) {
        ledger?.commit([{ id: fork.id, how: "partial", why }]);
        failed += 1;
      }
      continue;
    }
    ledger?.forks?.resumed(fork.agentId, fork.child, "host restarted");
    // The hold the dead process had on the parent's work went with it; taken again for as long as this fork runs.
    const work = fork.workId !== undefined ? host.bus.workAttention?.forId(fork.agentId, fork.parent, fork.workId) : undefined;
    const box = host.boxFor(agent.id);
    void reportWhenDone(
      { agent, bus: host.bus, registry: host.registry, pendingWork: ledger, ...(box !== undefined ? { box } : {}), ...(work !== undefined ? { work } : {}), ...(fork.workId !== undefined ? { workId: fork.workId } : {}) },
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
