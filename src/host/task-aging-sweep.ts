/**
 * One pass of the board's ageing (INV-527) and close proposals (INV-529), and who hears of it.
 *
 * Overdue or idle tasks have their requester asked where the task lives, twice, then are
 * archived; a close nobody objected to in time closes. `TaskStore.age` only proposes: a nudge
 * counts once it has been put in front of a person (INV-530), and this is where that is decided.
 *
 * - Work that came from a chat is asked about in that chat, and counts when the push lands.
 *   One message per room per sweep, inside the room's budget for the day (INV-535): four rails
 *   each speaking for itself is how a person ends up with twenty notices and reads none — an
 *   ask can wait, an act cannot, and both travel together.
 * - Work that came from no chat (no conversation, or the app's `main`) has no room to push to.
 *   Its asking is the row a counted nudge leaves under "waiting on you", so it counts only when
 *   that row is one somebody is listed (INV-2658): a task no person is shown has not been asked
 *   about, and two such nudges archived work nobody had been asked about. An archive or a
 *   close of such work is told to its agent's own person, when the agent is one person's.
 */

import type { FollowUpBudget, FollowUpItem } from "./follow-up-budget.ts";
import type { OutboundPurpose } from "./outbound.ts";
import type { AgingEvent, Task, TaskStore } from "./tasks.ts";

interface Reached { delivered: boolean; why?: string }

export interface AgingSweepDeps {
  board: Pick<TaskStore, "age" | "settleCloseProposals" | "recordNudge">;
  followUps: Pick<FollowUpBudget, "compose" | "reserve" | "release" | "record">;
  /** A task carries a *conversation id*, not a chat's key: the directory says which chat it delivers to, if any. */
  chatKeyFor(conversation: string): string | undefined;
  /** The chat doors' push; undefined while no door is up. */
  push: ((chatKey: string, text: string, purpose: OutboundPurpose) => Promise<Reached>) | undefined;
  /** Whether a nudge counted now leaves a row somebody is listed (`nudgeListed`, attention.ts). */
  listed(task: Task, reason: "overdue" | "idle"): boolean;
  /** An agent tells its own person (`PersonReach.tellOwner`). */
  tellOwner(agentId: string, text: string, why: { about: string; exempt?: boolean }): Promise<Reached>;
  /** Every event, as it is proposed: the log and the page's stream. */
  announce(event: AgingEvent): void;
  log(line: string): void;
}

/** Resolves when every message of this pass has landed or failed, and what landed has been counted. */
export async function sweepTaskAging(deps: AgingSweepDeps, now: Date = new Date()): Promise<void> {
  const { board, followUps, log } = deps;
  const byRoom = new Map<string, FollowUpItem[]>();
  const reasons = new Map<string, "overdue" | "idle">();
  const sending: Promise<unknown>[] = [];
  for (const event of [...board.age(now), ...board.settleCloseProposals(now)]) {
    deps.announce(event);
    const conversation = event.task.conversation;
    if (event.kind === "nudge") reasons.set(event.task.id, event.reason);
    if (conversation === undefined || conversation === "main") {
      if (event.kind !== "nudge") {
        const agent = event.task.assigneeId;
        if (agent !== undefined) sending.push(deps.tellOwner(agent, event.text, { about: `board: ${event.task.id} ${event.kind}`, exempt: true }));
      } else if (deps.listed(event.task, event.reason)) board.recordNudge(event.task.id, event.reason, now);
      else log(`tasks: the nudge for ${event.task.id} would be listed for nobody; not counted`);
      continue;
    }
    const room = byRoom.get(conversation) ?? [];
    room.push({ kind: event.kind === "nudge" ? "ask" : "act", text: event.text, ref: event.task.id });
    byRoom.set(conversation, room);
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
