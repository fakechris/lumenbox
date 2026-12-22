/**
 * Desktops an agent handed to a person (HandOverDesktop), and the hand-back (INV-2849).
 *
 * A handover waits under its own id, on disk (host/person-waits.ts). It used to be one slot per agent in memory: a
 * second handover replaced the first, a cancelled work deleted the row without telling the page, and after a restart
 * the hand-back answered "not handed over" while the agent, told to wait for it, was never woken. Now two handovers by
 * one agent are two waits, each handed back by its id; a restart keeps them; and every ending — handed back, or
 * withdrawn with its work or its agent — is told once, so the card and "Needs you" lose it together.
 */

import { type AgentRegistry, MAIN_CONVERSATION } from "../agents/registry.ts";
import type { WorkStamp } from "../agents/work-attention.ts";
import type { PersonWait, PersonWaits } from "../host/person-waits.ts";

export interface Handover extends PersonWait {
  /** The id the page and the hand-back name: the wait's own. */
  id: string;
  agentName: string;
  instruction: string;
  reason: string;
  desktopPath?: string;
}

export type HandoverWaits = PersonWaits<Handover>;

/** A desktop was handed over. `conversation`: where the agent asked (INV-2849). */
export interface HandoverPendingEvent { type: "handover_pending"; id: string; agentId: string; agentName: string; instruction: string; reason: string; conversation?: string }
export interface HandOverDeps {
  waits: HandoverWaits;
  registry: Pick<AgentRegistry, "tryGet" | "boxOf" | "box">;
  broadcast(event: HandoverPendingEvent): void;
}

/**
 * Where the agent's desktop is on this server. It is on the agent's box, own or attached — the plain /desktop/<index>
 * form named the own box's display of that number, which is somebody else's screen.
 */
function desktopPathOf(registry: HandOverDeps["registry"], agentId: string): string | undefined {
  const index = registry.tryGet(agentId)?.profile.displayIndex;
  if (index === undefined) return undefined;
  const boxEntry = registry.boxOf(agentId);
  const prefix = boxEntry.id === registry.box.id ? `desktop/${index}` : `desktop/b/${boxEntry.id}/${index}`;
  return `/${prefix}/vnc.html?autoconnect=1&resize=scale&path=${prefix}/websockify`;
}

/** The host's side of HandOverDesktop: the handover waits, and the page is told. */
export function handOverFor(deps: HandOverDeps): (input: { agentId: string; agentName: string; instruction: string; reason: string; conversation?: string; work?: WorkStamp | undefined; principalId?: string; personId?: string }) => string {
  return input => {
    const id = deps.waits.newId("ho"), desktopPath = desktopPathOf(deps.registry, input.agentId);
    const { work, ...asked } = input;
    deps.waits.ask({ ...asked, ...(work !== undefined ? { work } : {}), id, waitId: id, at: new Date().toISOString(), ...(desktopPath !== undefined ? { desktopPath } : {}) });
    deps.broadcast({ type: "handover_pending", id, agentId: input.agentId, agentName: input.agentName, instruction: input.instruction, reason: input.reason,
      ...(input.conversation !== undefined ? { conversation: input.conversation } : {}) });
    return "in the app";
  };
}

/**
 * The person hands a desktop back. `handoverId` names which; a body from a page that names none hands back the agent's
 * only one. `missing`: the agent has none waiting; `changed`: it has, but not the one the page showed.
 */
export function handBack(
  waits: HandoverWaits,
  input: { agentId: string; handoverId: unknown; by: string; note?: unknown; mayAnswer?: (wait: Handover) => boolean },
  deliver: (agentId: string, text: string, conversation: string, work?: WorkStamp) => void
): "missing" | "changed" | "returned" {
  const theirs = waits.list().filter(handover => handover.agentId === input.agentId && (input.mayAnswer?.(handover) ?? true));
  if (theirs.length === 0) return "missing";
  const current = typeof input.handoverId === "string" ? theirs.find(handover => handover.id === input.handoverId) : theirs.length === 1 ? theirs[0] : undefined;
  if (current === undefined || waits.end(current.waitId, { how: "answered", by: input.by }) === undefined) return "changed";
  const note = typeof input.note === "string" && input.note.trim() !== "" ? `. They said: ${input.note.trim().slice(0, 300)}` : "";
  deliver(
    input.agentId,
    `[The person handed the desktop back to you. Continue your task — start by taking a screenshot, because the screen changed while you were not there${note}.]`,
    current.conversation ?? MAIN_CONVERSATION, current.work
  );
  return "returned";
}
