/**
 * How far the AI may take a task on its own (INV-1650): one number per task, from 1 to 5.
 *
 * Before this, "how far" was answered in four places that did not know each other: the policy
 * gate per tool, the mandate per task, the goal gate per claim, the project's autonomy level in
 * the work kernel. None of them said, for one task, where the agent should stop and hand back,
 * and the person could neither see nor change it. The levels:
 *
 *   L1  understand and tidy: extract what is asked, summarise the background; no action.
 *   L2  analyse and propose: a plan or recommendation, handed back; no action in the world.
 *   L3  do part of it: intermediate results a person finishes. Outward steps need authorization.
 *   L4  do most of it: every step that reaches outside — a send, a publish, a payment, a
 *       delete — needs applicable authorization.
 *   L5  end to end: do it, verify it (the goal gate), deliver it.
 *
 * A scope is a ceiling. Only explicit settings narrow it or grant L5 outside evaluation.
 */

import { posix } from "node:path";

export type Level = 1 | 2 | 3 | 4 | 5;

export const LEVEL_MEANING: Record<Level, string> = {
  1: "L1 — understand and tidy only: extract, summarise, organise; take no action",
  2: "L2 — analyse and propose: hand back a plan or recommendation; do not act on it",
  3: "L3 — produce intermediate results for a person to finish. Outward steps need applicable authorization",
  4: "L4 — do most of it: any step that reaches outside the box (a send, a publish, a payment, a delete) needs applicable authorization; a message or a post to someone else is drafted with the Outbox tool and sent once approved",
  5: "L5 — end to end: do it, verify it, deliver it",
};

/** Neither a file extension, an acceptance test nor text copied from a service grants authority. */
export function defaultLevel(evalMode: boolean): { level: Level; reasons: string[] } {
  return evalMode ? { level: 5, reasons: ["eval mode"] }
    : { level: 4, reasons: ["sandbox work allowed, policy checks each action that reaches outside"] };
}

/** What a level permits a tool call to do, by the call's side-effect tier (side-effects.ts). */
export function levelAllows(level: Level, tier: string): "allow" | "ask" | "deny" {
  const outward = tier === "reach" || tier === "spend" || tier === "credential" || tier === "irreversible";
  if (!outward) return level >= 3 ? "allow" : tier === "observe" ? "allow" : "deny";
  return level >= 5 ? "allow" : level >= 3 ? "ask" : "deny";
}

const HAND_IN = new Set(["update", "submit", "request_check", "handoff", "propose_close"]);

/**
 * A call that hands the result back: reading the board, moving the task this turn serves, showing the person a card or a line,
 * asking them a question. L1 and L2 end in exactly that, so the task's level does not refuse it; every other call is still asked.
 */
export function handsBack(tool: string, input: Record<string, unknown>, taskId: string | undefined): boolean {
  if (tool === "Tell") return !Array.isArray(input.files) || input.files.length === 0;
  if (tool === "ReportRoutineOutcome" || tool === "ShowUI" || tool === "AskUser" || tool === "Comments") return true;
  if (tool !== "Tasks") return false;
  const action = String(input.action ?? "");
  if (action === "read" || action === "list") return true;
  if (action === "update" && (String(input.assignee ?? "").trim() || input.assignee_id || input.level !== undefined)) return false;
  return taskId !== undefined && input.id === taskId && HAND_IN.has(action);
}

/**
 * Keeping its own notes and report, and handing a file to the person who asked (INV-2407): a summary or a plan is
 * often a file. A write counts only when its path, with every `..` resolved, is inside the work folder, outside the
 * folders the agent's own skills, routines, memory and standing files live in, and in no hidden folder. A file
 * that runs later is judged by `runsLater` and never counts. Shell, browser and messages are still refused.
 */
export function keepsOwnWork(tool: string, input: Record<string, unknown>, place: { work: string; apart: readonly string[]; runsLater: (path: string) => boolean }, taskId?: string): boolean {
  if (tool === "DeliverFile") {
    const named = String(input.task_id ?? "").trim();
    return named === "" || named === taskId;
  }
  if (tool !== "write_file" && tool !== "edit_file") return false;
  if (typeof input.path !== "string" || !input.path.startsWith("/")) return false;
  const path = posix.normalize(input.path);
  const inside = (folder: string) => path.startsWith(`${folder.replace(/\/+$/, "")}/`);
  if (!inside(place.work) || place.apart.some(inside) || path.split("/").some(part => part.startsWith("."))) return false;
  return !place.runsLater(path);
}

export function parseLevel(raw: unknown): Level | undefined {
  const n = typeof raw === "string" ? Number(raw.replace(/^L/i, "")) : raw;
  return n === 1 || n === 2 || n === 3 || n === 4 || n === 5 ? n : undefined;
}

/** The task an agent is doing in this conversation: the policy gate's level (below) and the config version a turn records against (INV-1669), and the fork record (INV-1667). */
export function currentTaskOf<T extends { id?: string; status: string; conversation?: string }>(context: { agent: { id: string }; conversation?: string; taskBinding?: { taskId: string }; tasks?: { forAgent: (agentId: string) => readonly T[] } }): T | undefined {
  if (context.taskBinding) return context.tasks?.forAgent(context.agent.id).find(task => task.id === context.taskBinding!.taskId);
  return undefined; // Conversation activity is not task identity; admission supplies the binding.
}

/** The level of the task an agent is doing in this conversation, for the policy gate; none when it has no task in hand. */
export function levelOfCurrentTask(context: { agent: { id: string }; conversation?: string; taskBinding?: { taskId: string }; tasks?: { forAgent: (agentId: string) => readonly { id?: string; status: string; conversation?: string; level?: Level }[] } }): Level | undefined {
  return currentTaskOf(context)?.level;
}
