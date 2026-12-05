/**
 * The product pieces the compaction fidelity eval drives (INV-2657), gathered in one place so a
 * comparison can load them from another commit: `frozen.ts` lays this checkout's `src/evals/` over
 * that commit's tree, and this file's relative imports then reach that commit's compaction.
 *
 * The handoff a conversation continues from once its summary is at the bound (INV-2642) is newer
 * than most commits worth comparing with, so it is looked up and may be absent.
 */

import { AgentRegistry } from "../agents/registry.ts";
import { activeWindow, noteContextWindow } from "../host/compaction.ts";
import { compactHistory, historyToMessages } from "../host/turn.ts";

export interface FidelityStack {
  AgentRegistry: typeof AgentRegistry;
  activeWindow: typeof activeWindow;
  noteContextWindow: typeof noteContextWindow;
  compactHistory: typeof compactHistory;
  historyToMessages: typeof historyToMessages;
  /** Absent before INV-2642. */
  rollover?: {
    ConversationRollover: typeof import("../host/conversation-rollover.ts").ConversationRollover;
    noteSystem: string;
  };
}

export async function fidelityStack(): Promise<FidelityStack> {
  let rollover: FidelityStack["rollover"];
  try {
    const [{ ConversationRollover }, { NOTE_SYSTEM }] = await Promise.all([import("../host/conversation-rollover.ts"), import("../host/context-steward.ts")]);
    rollover = { ConversationRollover, noteSystem: NOTE_SYSTEM };
  } catch {
    rollover = undefined;
  }
  return { AgentRegistry, activeWindow, noteContextWindow, compactHistory, historyToMessages, ...(rollover !== undefined ? { rollover } : {}) };
}
