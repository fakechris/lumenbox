import type { Hooked, Listening, Scheduled } from "./routine-kinds.ts";
import type { RunToken } from "./routine-runs-live.ts";
import type { RunCheck } from "./routine-check.ts";
import type { IdleOwner } from "./routine-idle.ts";
import type { RoutineReason } from "./routine-runs.ts";
import type { NamedEnd } from "./routine-end.ts";
import type { NamedStall } from "./routine-stall.ts";
import type { Urgency } from "./event-urgency.ts";
import type { DeliverWhen } from "./routine-resolve.ts";
import type { RunResult } from "./run-result.ts";
/** How one run ended, as its runner tells it: the result, why, a code, its own turns' tokens (INV-2153), and what it reported in one line (INV-2641). */
export type RunEnd = { result: RunResult; reason?: string; code?: string; modelFailure?: string; tokens?: number; said?: string; found?: string };
export interface SchedulerDeps {
  routineDrafts?: () => readonly import("./outbox-drafts.ts").Draft[];
  scopeBox?: (agent: string) => import("./routine-resources.ts").ScopeBox | undefined;
  allowed?: (skill: { slug: string; boxId?: string }) => boolean;
  /** The installation's own box: its routines keep their bare slug as their key, on disk and in memory (routine-ledger.ts, INV-2756). */
  homeBox?: () => string;
  /** The skills with schedules, re-read each tick so an edit takes effect without a restart. */
  due: () => Promise<readonly Scheduled[]>;
  /** The skills with listeners, re-read on each message so an edit takes effect at once. */
  listeners?: () => Promise<readonly Listening[]>;
  /** The skills that fire on a webhook, re-read per call for the same reason. */
  hooked?: () => Promise<readonly Hooked[]>;
  /**
   * Runs a turn and comes back with what the agent said.
   *
   * Only a waiting webhook needs this: the caller is holding an HTTP connection open and the
   * point of waiting is to hand back the answer. Everything else fires and forgets.
   */
  /** What the turn said, with its own result and tokens when known (INV-2153); a failed `code` when it never started. */
  runAndSay?: (agent: string, prompt: string, toolScope?: readonly string[], slug?: string, run?: RunToken) => Promise<string | (RunEnd & { said: string }) | { result: "failed"; code: string; reason: string }>;
  /**
   * Starts a turn. Rejecting is fine: the next window is the retry.
   *
   * `deliver` is the chat this run reports to, when the skill named one — the runner
   * hands it over rather than resolving it, because which conversation a chatKey means
   * and how a reply reaches it are the caller's business, not the clock's.
   */
  /**
   * `slug` names the routine whose commitments are reconciled afterwards; `identity` names
   * whose result history the run is written to when that is not the same thing (INV-802):
   * a listener passes no slug, because a listener run is not reconciled, but its results
   * are its own — not one `ad-hoc` history every listener shares.
   */
  run: (agent: string, prompt: string, deliver?: string, slug?: string, toolScope?: readonly string[], deliverWhen?: DeliverWhen, identity?: string, origin?: string, urgency?: Urgency, run?: RunToken) => Promise<void | RunEnd>;
  /**
   * Asked before every run (INV-1666): a reason means "not now" — the window is skipped with it and
   * the routine is held until a person resumes it, through the same `skip` / `hold` doors as the
   * overlap rule and the failure streak. Undefined, or no check at all, runs.
   */
  precheck?: (skill: { slug: string; name: string; boxId?: string }, agent: string) => Promise<RoutineReason | undefined>;
  /** Runs a routine's own `check:` in its box before a timed window (routine-check.ts, INV-2653). Absent: a routine that names one runs every window and says the check failed. */
  check?: RunCheck;
  /** When a person last wrote to a box, so a routine nobody is around for pauses (INV-741, routine-idle.ts). Absent: never. */
  idle?: IdleOwner;
  /** Every run's end (INV-1741): the exception list counts a failed one and resolves on a success. */
  requestHelp?: (key: string, agent: string, kind: import("./routine-help.ts").HelpKind, ids?: string[], origin?: import("./routine-help.ts").HelpOrigin, asked?: string) => void;
  definition?: (agent: string, slug: string, revision: string | undefined) => Promise<string | undefined>;
  readInput?: (agent: string, conversation: string) => readonly unknown[];
  finished?: (skill: { slug: string; name: string }, agent: string, result: RunResult | undefined, reason: string | undefined, code?: string, ids?: string[], run?: string, inspect?: import("./routine-retry-policy.ts").Preserved) => void;
  /** A due window did not run and the routine's stall stands at this (INV-2646): the exception list's one entry. `over`: a run started and ended it, or the routine was switched off or removed. */
  stalled?: (stall: NamedStall, over?: "started" | "off" | "missed") => void;
  /** A routine reached the end its file declares (routine-end.ts, INV-2654): once, when the host first sees it. */
  ended?: (ended: NamedEnd) => void;
  /** How a task closed — done, dropped — for a routine that is `for:` it; undefined while it is live or unknown. */
  taskOver?: (taskId: string) => string | undefined;
  /** A routine in observe mode was triggered and did not run (INV-1458); the audit row. */
  observed?: (slug: string, would: string) => void;
  /**
   * What a routine committed to last time and where it stands (INV-528), prepended to
   * its prompt so a retro opens with its own previous "next week" rather than a blank.
   */
  priorCommitments?: (slug: string) => string | undefined;
  /** Why the agent cannot take a routine's turn in its chat now (INV-2036): skipped when due, refused by hand, never a 0-second Done. */
  busy?: (skill: { slug: string; name: string; deliver?: string; allowedTools?: readonly string[] }, agent: string) => RoutineReason | undefined;
  /** What a run is told, once, when its routine lost the desktop by moving out of the main conversation (routine-desktop.ts, INV-2684). */
  lostDesktop?: (skill: Scheduled, agent: string, inMainBefore: boolean) => string;
  /** The work directory of an agent's box, which a run's prompt names (INV-1737); the image's when not given. */
  workDirOf?: (agent: string) => string;
  /** Who a schedule wakes when it names nobody. */
  /** The agent a skill runs as when its file names none: the stable default of this sandbox. */
  defaultAgent: (boxId?: string) => string | undefined;
  /** Resolves a name to an agent id, so `agent:` can be compared against the default. */
  resolveAgent?: (nameOrId: string, boxId?: string) => string | undefined;
  /** A routine's runner record (routine-binding.ts), when somebody has decided who runs it; no `runner` on it means the default agent. */
  binding?: (slug: string, boxId?: string) => { runner?: string } | undefined;
  /** The agent whose built-in heartbeat this slug is. */
  heartbeatOf?: (slug: string, boxId?: string) => string | undefined;
  /** Whether this agent is still there to run in this sandbox. */
  canRun?: (agentId: string, boxId?: string) => boolean;
  now?: () => Date;
  log?: (line: string) => void;
  /** What an agent has been billed since a moment, so each run's cost goes on its record. */
  spentSinceAgent?: (sinceMs: number, agentId: string) => number;
  /**
   * Where to keep the run history. `null` means keep none, which is what a test wants; omitted means
   * the default path, which is what production wants.
   */
  path?: string | null;
}
