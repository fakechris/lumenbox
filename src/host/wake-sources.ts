/**
 * What will wake an agent again, and whether a promise it just made has any of it behind it (INV-2652).
 *
 * An agent could say "I'll look again on Friday", "I'll tell you when the build finishes" or "I'll
 * tell you when they reply" and end its turn with nothing that would ever start the turn it promised.
 * The parts existed and did not meet: a reminder tool the prompt steered away from, a commitments
 * check that ran on a routine's report only and did not count a reminder, a guard that read "I'll
 * check" but not "on Friday". This file is the one home for the question they each answered a piece
 * of: **at the end of a turn, is there a registered source that will open the turn the agent says it
 * will have?**
 *
 * The set is closed. A wake source is something the host itself fires or already watches:
 *
 *   - `reminder`: an open reminder in the pending-work ledger (reminders.ts);
 *   - `routine`: a skill with a schedule that runs as this agent, a one-time `@at` or a recurring one;
 *   - `task-due`: a live task assigned to the agent with a due date or a snooze still ahead — the
 *     host wakes the assignee when it comes (task-wakes.ts), unless the task is a request waiting
 *     on a person's answer, whose date is that person's;
 *   - `task-dependency`: a live task of the agent's waiting on other tasks — it is woken when the
 *     last of them closes (task-deps.ts);
 *   - `fork`, `delegate`, `job`: work running for this conversation that reports back into it — a
 *     fork or a delegated engine in the ledger, a background job from an extension, a command whose
 *     end wakes (job-watch.ts);
 *   - `question`, `approval`: something put to a person in this turn, whose answer opens the next;
 *   - `goal`: the goal loop is carrying this conversation and continues it by itself.
 *
 * Nothing else counts — not a line in a notes file, not a todo, not the sentence itself. The model
 * keeps no books here: the host reads its own ledgers and says what is missing (guards.ts
 * `promise-without-wake`, kept per turn by turn-guards.ts), once, inside the turn.
 *
 * What holds a promise is deliberately narrow, because a source that holds everything holds nothing:
 *
 *   - anything registered during this turn holds it — the agent just set it up, and which sentence it
 *     was for is not the host's to second-guess;
 *   - work already running for this conversation holds a promise about something finishing or
 *     answering, never one about a date;
 *   - something registered in an earlier turn holds a promise only when it is about the same thing
 *     (`matches`, the commitments check's own test), so one old reminder does not excuse every later
 *     "I'll get back to you".
 *
 * What a turn carries besides its words needs no reading at turn end, because each is refused or made
 * durable where it is registered: a task waiting on something outside must name when to look again
 * (task-wakes.ts), and a command's end-wake is written down before the turn moves on (job-watch.ts).
 */

import { matches } from "./commitments.ts";
import type { CrossTurnPromise } from "./guards.ts";
import type { WatchedJob } from "./job-watch.ts";
import type { OpenFork } from "./pending-work.ts";
import { dateWakesAssignee } from "./task-wakes.ts";
import type { Task } from "./tasks.ts";

export const WAKE_KINDS = ["reminder", "routine", "task-due", "task-dependency", "fork", "delegate", "job", "question", "approval", "goal"] as const;
export type WakeKind = (typeof WAKE_KINDS)[number];

export interface WakeSource {
  kind: WakeKind;
  /** What it is registered under: a ledger id, a routine's name, a task id, a job id. Unique within its kind. */
  id: string;
  /** What it is about, in the words it was registered with. */
  about: string;
  /** When the clock fires it, for the kinds a clock fires. */
  at?: number;
}

/** What the host can see of one agent in one conversation. Every field is the host's own record; absent means it keeps none. */
export interface WakeWorld {
  agentId: string;
  /** The agent's name, which is how a routine says whom it runs as. */
  agentName: string;
  conversation: string;
  now: number;
  /** The open records of the pending-work ledger. */
  ledger?: readonly Pick<OpenFork, "id" | "kind" | "agentId" | "parent" | "child" | "brief" | "data">[];
  tasks?: readonly (Pick<Task, "id" | "title" | "status"> & Partial<Pick<Task, "assigneeId" | "due" | "snoozeUntil" | "blockedBy" | "waitingOn" | "history">>)[];
  /** Skills with a schedule, as the turn was shown them. */
  routines?: readonly { name: string; description?: string; runAs?: string; schedule?: { source: string } }[];
  /** A routine file written during this turn: not in the list above until the next turn reads it. */
  routineWritten?: string;
  /** Commands this conversation let go of that are still running. */
  jobs?: readonly Pick<WatchedJob, "jobId" | "command" | "onEnd">[];
  /** A question or an approval put to a person in this turn. */
  asked?: "question" | "approval";
  /** The goal loop is carrying this conversation. */
  goal?: string;
}

const LIVE_TASK = new Set(["open", "doing", "blocked", "review"]);
/** Work that reports back into the conversation it was started from, by itself. */
const REPORTS_BACK: ReadonlySet<WakeKind> = new Set(["fork", "delegate", "job", "question", "approval", "goal"]);

/** Every registered thing that will wake this agent, as the host's records stand now. */
export function wakeSources(world: WakeWorld): WakeSource[] {
  const out: WakeSource[] = [];
  for (const work of world.ledger ?? []) {
    if (work.agentId !== world.agentId) continue;
    if (work.kind === "reminder") {
      const at = Date.parse(String(work.data?.at ?? ""));
      out.push({ kind: "reminder", id: work.id, about: String(work.data?.text ?? work.brief), ...(Number.isNaN(at) ? {} : { at }) });
    } else if (work.parent !== world.conversation) continue;
    else if (work.kind === "fork") out.push({ kind: "fork", id: work.id, about: work.brief });
    else if (work.kind === "delegate" || work.kind === "orchestrate") out.push({ kind: "delegate", id: work.id, about: work.brief });
    else if (work.kind === "ext-job") out.push({ kind: "job", id: work.child, about: work.brief });
    // A command's owed wake counts when it wakes whatever the exit: the default wakes on failure alone, and "I'll tell you when it finishes" is about success.
    else if (work.kind === "job-wake" && work.data?.onEnd === "wake") out.push({ kind: "job", id: String(work.data.jobId), about: work.brief });
    else if (work.kind === "pause") out.push({ kind: "approval", id: work.id, about: work.brief });
  }
  for (const job of world.jobs ?? []) {
    if (job.onEnd === "wake" && !out.some(source => source.kind === "job" && source.id === job.jobId)) out.push({ kind: "job", id: job.jobId, about: job.command.slice(0, 200) });
  }
  const live = new Set((world.tasks ?? []).filter(task => LIVE_TASK.has(task.status)).map(task => task.id));
  for (const task of world.tasks ?? []) {
    if (task.assigneeId !== world.agentId || !LIVE_TASK.has(task.status)) continue;
    const at = [task.due, task.snoozeUntil].map(value => (value === undefined ? Number.NaN : Date.parse(value))).filter(value => value > world.now).sort((a, b) => a - b)[0];
    if (at !== undefined && dateWakesAssignee({ ...task, history: task.history ?? [] })) out.push({ kind: "task-due", id: task.id, about: task.title, at });
    if ((task.blockedBy ?? []).some(id => live.has(id))) out.push({ kind: "task-dependency", id: `${task.id}:deps`, about: task.title });
  }
  for (const routine of world.routines ?? []) {
    if (routine.schedule === undefined || (routine.runAs !== undefined && routine.runAs !== world.agentName)) continue;
    out.push({ kind: "routine", id: routine.name, about: `${routine.name} ${routine.description ?? ""}`.trim() });
  }
  if (world.routineWritten !== undefined) out.push({ kind: "routine", id: `written:${world.routineWritten}`, about: world.routineWritten });
  if (world.asked !== undefined) out.push({ kind: world.asked, id: `asked:${world.conversation}`, about: "" });
  if (world.goal !== undefined) out.push({ kind: "goal", id: `goal:${world.conversation}`, about: world.goal });
  return out;
}

/** The key a source is known by across two readings of the world. */
export const wakeKey = (source: WakeSource): string => `${source.kind}:${source.id}`;

/**
 * The source that holds a promise, or undefined when nothing does. `before` is the keys of what was
 * registered when the turn began: anything not in it was set up by this turn.
 */
export function backing(promise: CrossTurnPromise, sources: readonly WakeSource[], before: ReadonlySet<string>): WakeSource | undefined {
  return (
    sources.find(source => !before.has(wakeKey(source))) ??
    (promise.when === "event" ? sources.find(source => REPORTS_BACK.has(source.kind)) : undefined) ??
    sources.find(source => source.about !== "" && matches(promise.text, source.about))
  );
}

/** Whether a tool call wrote a routine: a skill file carrying a `schedule:`. Returns its path. */
export function routineWrittenBy(tool: string, input: unknown): string | undefined {
  if (tool !== "write_file" && tool !== "edit_file") return undefined;
  const args = (input ?? {}) as Record<string, unknown>;
  const path = String(args.path ?? "");
  const body = [args.content, args.new].filter(value => typeof value === "string").join("\n");
  return /SKILL\.md$/i.test(path) && /^schedule:\s*\S/m.test(body) ? path : undefined;
}
