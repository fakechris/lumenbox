/**
 * One pass of the board's ageing (INV-527) and close proposals (INV-529), and who hears of it.
 *
 * Overdue or idle tasks have their requester asked where the task lives, twice, then are
 * archived; a close nobody objected to in time closes. `TaskStore.age` only proposes: a nudge
 * counts once it has been put in front of somebody (INV-530), and this is where that is decided.
 *
 * - Work that came from a chat is asked about in that chat, and counts when the push lands.
 *   One message per room per sweep, inside the room's budget for the day (INV-535): four rails
 *   each speaking for itself is how a person ends up with twenty notices and reads none — an
 *   ask can wait, an act cannot, and both travel together.
 * - Work a person asked for from no chat (no conversation, or the app's `main`) has no room to
 *   push to. Its asking is the row a counted nudge leaves under "waiting on you", so it counts
 *   only when that row is one somebody is listed (INV-2658): a task no person is shown has not
 *   been asked about. An archive or a close of such work is told to its agent's own person; when
 *   no chat door reaches them — the desktop app alone — it is left under "Needs you" instead
 *   (`leaveNotice`, INV-2680), so it is never said to nobody.
 * - Work an agent noted for itself, which no person is shown, is asked of that agent (INV-2680):
 *   a note through the reminder ledger, as a task's date wakes it (task-wakes.ts) — written down,
 *   so it counts, once per ageing gap. Asked as often as a person would be and still silent, it is
 *   archived like any other, the reason on the card; nobody else is told, since nobody else saw it.
 *   Proposed every hour and counted never, it used to stay on the board and in the log for good.
 *   While the agent is paused nothing is asked or archived and nothing is said: a paused agent
 *   cannot answer. When it is resumed it is asked once — not once for every hour it missed — and
 *   its silence counts from there.
 */

import type { FollowUpBudget, FollowUpItem } from "./follow-up-budget.ts";
import type { OutboundPurpose } from "./outbound.ts";
import type { PendingWork } from "./pending-work.ts";
import { taskAudience } from "./task-audience.ts";
import { type TaskWakeMarks, taskAgeingNote, writeTaskWake } from "./task-wakes.ts";
import type { AgingEvent, Task, TaskStore } from "./tasks.ts";
import { ageingArchivable, ageingClockAt, TASK_NUDGE_GAP_MS, TASK_NUDGES_BEFORE_ARCHIVE } from "./task-ageing.ts";

interface Reached { delivered: boolean; why?: string }

export interface AgingSweepDeps {
  board: Pick<TaskStore, "age" | "settleCloseProposals" | "recordNudge" | "list">;
  followUps: Pick<FollowUpBudget, "compose" | "reserve" | "release" | "record">;
  /** A task carries a *conversation id*, not a chat's key: the directory says which chat it delivers to, if any. */
  chatKeyFor(conversation: string): string | undefined;
  /** The chat doors' push; undefined while no door is up. */
  push: ((chatKey: string, text: string, purpose: OutboundPurpose) => Promise<Reached>) | undefined;
  /** Whether a nudge counted now leaves a row somebody is listed (`nudgeListed`, attention.ts). */
  listed(task: Task, reason: "overdue" | "idle"): boolean;
  /** An agent tells its own person (`PersonReach.tellOwner`). */
  tellOwner(agentId: string, text: string, why: { about: string; exempt?: boolean }): Promise<Reached>;
  /** What could not be told to a person, left where they look (exceptions.ts `noteForPeople`). */
  leaveNotice(task: Task, text: string): void;
  /** The agents that note work for themselves, and how they are asked about it. */
  makers: {
    /** The agent that made a task no person is shown (`agentMaker`), or undefined. */
    makerOf(task: Task): string | undefined;
    paused(agentId: string): boolean;
    /** Undefined with no home to keep it in: then nothing is asked, or counted. */
    ledger: Pick<PendingWork, "prepare"> | undefined;
    /** Which tasks were held while their agent was paused, so the resume asks once: a file beside the board. */
    marks: TaskWakeMarks;
  };
  /** Every event, as it is proposed: the log and the page's stream. */
  announce(event: AgingEvent): void;
  log(line: string): void;
}

/** The agent that made a task no person is shown — its requester, else its assignee — or undefined when it is a person's. */
export function agentMaker(task: Task, agentIds: ReadonlySet<string>, personIds?: ReadonlySet<string>): string | undefined {
  if (taskAudience(task, agentIds, personIds) === "user") return undefined;
  return [task.requester, task.assigneeId].find(id => id !== undefined && agentIds.has(id));
}

/** When the sweep archives this nudged task if nobody answers: its remaining nudges, a gap apart, then one gap more. Undefined when it never does. */
export function ageingArchiveAt(task: Task, now: number): string | undefined {
  if (task.aging === undefined || !ageingArchivable(task, now)) return undefined;
  const gaps = Math.max(1, TASK_NUDGES_BEFORE_ARCHIVE - task.aging.nudges + 1);
  return new Date(ageingClockAt(task) + gaps * TASK_NUDGE_GAP_MS).toISOString();
}

const fromNoChat = (task: Task): boolean => task.conversation === undefined || task.conversation === "main";
const HELD = "held while paused";

/** Resolves when every message of this pass has landed or failed, and what landed has been counted. */
export async function sweepTaskAging(deps: AgingSweepDeps, now: Date = new Date()): Promise<void> {
  const { board, followUps, log, makers } = deps;
  const byRoom = new Map<string, FollowUpItem[]>();
  const reasons = new Map<string, "overdue" | "idle">();
  const sending: Promise<unknown>[] = [];
  const known = () => new Set(board.list().map(task => task.id));
  const resumed: Task[] = [];
  // Asked of the agent that made it: written down for it, and counted. Unwritten is unasked, and is tried again next pass.
  const ask = (task: Task, agentId: string, reason: "overdue" | "idle"): boolean => {
    const asked: Task = { ...task, aging: { nudges: (task.aging?.nudges ?? 0) + 1, lastNudgedAt: now.toISOString(), reason } };
    try {
      if (makers.ledger === undefined) throw new Error("no pending-work ledger");
      writeTaskWake(makers.ledger, { task, agentId, child: "task-ageing", text: taskAgeingNote(asked, reason, ageingArchiveAt(asked, now.getTime()), now) }, now);
    } catch (error) {
      log(`tasks: ${agentId} could not be asked about ${task.id} (${error instanceof Error ? error.message : String(error)}); tried again next pass`);
      return false;
    }
    board.recordNudge(task.id, reason, now);
    return true;
  };
  // A paused agent's notes are held: nothing proposed, nothing archived, nothing logged. Resumed, each held one is asked once.
  const hold = (task: Task): boolean => {
    const maker = fromNoChat(task) ? makers.makerOf(task) : undefined;
    if (maker === undefined) return false;
    if (makers.paused(maker)) {
      if (makers.marks.get(task.id) !== HELD) makers.marks.set(task.id, HELD, known());
      return true;
    }
    if (makers.marks.get(task.id) !== HELD) return false;
    resumed.push(task);
    return true;
  };
  for (const event of [...board.age(now, hold), ...board.settleCloseProposals(now)]) {
    deps.announce(event);
    const conversation = event.task.conversation;
    if (event.kind === "nudge") reasons.set(event.task.id, event.reason);
    if (conversation === undefined || conversation === "main") {
      const maker = makers.makerOf(event.task);
      if (event.kind !== "nudge") {
        if (maker !== undefined) continue; // the card says why; nobody else ever saw it
        const agent = event.task.assigneeId, task = event.task, text = event.text;
        if (agent === undefined) deps.leaveNotice(task, text);
        else sending.push(deps.tellOwner(agent, text, { about: `board: ${task.id} ${event.kind}`, exempt: true }).then(told => { if (!told.delivered) deps.leaveNotice(task, text); }));
      } else if (deps.listed(event.task, event.reason)) board.recordNudge(event.task.id, event.reason, now);
      else if (maker !== undefined) ask(event.task, maker, event.reason);
      else log(`tasks: the nudge for ${event.task.id} would be listed for nobody; not counted`);
      continue;
    }
    const room = byRoom.get(conversation) ?? [];
    room.push({ kind: event.kind === "nudge" ? "ask" : "act", text: event.text, ref: event.task.id });
    byRoom.set(conversation, room);
  }
  for (const task of resumed) {
    if (ask(task, makers.makerOf(task)!, task.due !== undefined && Date.parse(task.due) < now.getTime() ? "overdue" : "idle")) makers.marks.set(task.id, "asked after the resume", known());
  }
  for (const [conversation, items] of byRoom) {
    const chatKey = deps.chatKeyFor(conversation);
    if (chatKey === undefined || deps.push === undefined) {
      log(`tasks: ${items.length} notice(s) for ${conversation} have no chat to go to; not counted`);
      continue;
    }
    const message = followUps.compose(chatKey, items, now.getTime());
    if (message === undefined || message.text === "") {
      if ((message?.held.length ?? 0) > 0) log(`tasks: ${message!.held.length} nudge(s) for ${chatKey} held: today's follow-ups are spent`);
      continue;
    }
    followUps.reserve(chatKey);
    sending.push(deps.push(chatKey, message.text, { kind: "notice", about: "follow-up sweep" }).finally(() => followUps.release(chatKey)).then(result => {
      // A room we cannot reach has not been asked anything, and cannot be said to have not answered.
      if (!result.delivered) {
        log(`tasks: ${chatKey} was not told (${result.why ?? "no reason given"}); nothing counted`);
        return;
      }
      followUps.record(chatKey, now.getTime());
      for (const id of message.sent) {
        const reason = reasons.get(id);
        if (reason !== undefined) board.recordNudge(id, reason, now);
      }
    }));
  }
  await Promise.all(sending);
}
