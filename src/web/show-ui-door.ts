/**
 * Where a ShowUI call goes once it holds (docs/79 §3, §5): the ledger that rebuilds the card, the page,
 * and the chat that drove the agent.
 *
 * The page keeps one card per surface id and moves it in place. A chat cannot: every call posts another
 * message, and the ones above stay on screen with their buttons live. So each drawing has a name of its
 * own, kept in the ledger and carried by the buttons of the card posted for it, and a press is taken only
 * from the drawing that is current (surface-action.ts). A card the chat did not get leaves nothing there to
 * press, so the agent is told.
 */
import { randomUUID } from "node:crypto";
import type { ToolContext } from "../host/tools.ts";
import { compileSurface, type SurfaceLedger } from "../host/show-ui.ts";
import type { A2uiMessage } from "../host/show-ui-catalog.ts";
import type { TaskStore } from "../host/tasks.ts";
import { type ProgressSourceAccess, summarizeTaskProgress } from "../host/task-progress.ts";
import { taskProgressSurface } from "../host/task-progress-surface.ts";
import type { SurfaceEvent } from "./page-protocol.ts";

/** How long a call waits to hear that the chat got its card; a send still under way after that is taken to arrive. */
const DELIVERY_WAIT_MS = 5_000;

export interface ShowUiDoorDeps {
  surfaces: SurfaceLedger;
  broadcast(event: SurfaceEvent): void;
  /** The chat that drove the agent, when there is one: as a card, or as words. */
  toChat(input: { conversation: string; principalId?: string; agentId: string; agentName: string; surfaceId: string; draw?: string; title?: string;
    messages: readonly A2uiMessage[]; close?: boolean; delivery?: (reached: Promise<boolean>) => void }): string | undefined;
  tasks(): TaskStore | undefined;
  progressFor(principalId: string): ProgressSourceAccess;
}

export function showUiDoor(deps: ShowUiDoorDeps): NonNullable<ToolContext["showUI"]> {
  return async input => {
    const { agentId, agentName, surface: surfaceId } = input, conversation = input.conversation ?? "main";
    const existing = deps.surfaces.get(agentId, conversation, surfaceId);
    const compiled = compileSurface(input, existing);
    if (!compiled.ok) return { error: compiled.reason };
    const title = input.title ?? existing?.title, draw = randomUUID(), work = input.work ?? existing?.work;
    if (input.close === true) deps.surfaces.close(agentId, conversation, surfaceId);
    else deps.surfaces.record({
      agentId, agentName, conversation, surfaceId, draw, ...(work ? { work } : {}), ...(title !== undefined ? { title } : {}),
      messages: compiled.full, at: new Date().toISOString(),
    });
    deps.broadcast({
      type: "surface", agentId, agentName, surfaceId, ...(title !== undefined ? { title } : {}),
      messages: compiled.send, conversation, ...(input.toolUseId !== undefined ? { toolUseId: input.toolUseId } : {}),
    });
    let reached: Promise<boolean> | undefined;
    const where = deps.toChat({
      delivery: sent => { reached = sent; },
      conversation, ...(input.principalId !== undefined ? { principalId: input.principalId } : {}),
      agentId, agentName, surfaceId, draw, ...(title !== undefined ? { title } : {}),
      messages: taskProgressSurface(compiled.full, id => {
        const task = deps.tasks()?.get(id);
        return task?.assigneeId === agentId && (task.conversation ?? "main") === conversation ? summarizeTaskProgress(task, 128, deps.progressFor(input.principalId ?? task.requester)) : undefined;
      }),
      ...(input.close === true ? { close: true } : {}),
    });
    if (reached !== undefined && !await inTime(reached)) {
      return { where: "in the app (their chat did not get it, and earlier cards there no longer act: call ShowUI again to post it)" };
    }
    return { where: where ?? "in the app" };
  };
}

async function inTime(reached: Promise<boolean>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), DELIVERY_WAIT_MS); });
  return Promise.race([reached, late]).finally(() => clearTimeout(timer));
}
