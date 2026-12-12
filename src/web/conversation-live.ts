/** Transient conversation state, owned by the same synchronous boundary that publishes SSE.
 * A transcript alone cannot describe discarded drafts, an active execution, or its current step.
 * Snapshots include this state so clients never guess it by replaying events older than their cursor.
 */
import type { DisplayEntry } from "./transcript.ts";
export interface ConversationLiveState {
  text: string; doing: string | Record<string, string>; turnId?: string; executionId?: string; textEnd?: number; at?: string;
  interrupting?: boolean;
}
interface LiveEvent {
  type: string; agentId?: string; conversation?: string; turnId?: string; executionId?: string;
  delta?: string; textEnd?: number; at?: string; phrase?: string | Record<string, string>; tool?: string; discardPartial?: boolean;
}
export class ConversationLive {
  private readonly active = new Map<string, ConversationLiveState>();
  private key(agent: string, conversation = "main") { return JSON.stringify([agent, conversation]); }
  event(event: LiveEvent): void {
    if (!event.agentId) return;
    const key = this.key(event.agentId, event.conversation);
    if (event.type === "turn_finished" || (event.type === "reset" && event.conversation !== undefined)) { this.active.delete(key); return; }
    if (event.type === "turn_started") {
      this.active.set(key, { text: "", doing: "", ...(event.turnId ? { turnId: event.turnId } : {}), ...(event.executionId ? { executionId: event.executionId } : {}) }); return;
    }
    const live = this.active.get(key);
    if (!live || (event.executionId && live.executionId && event.executionId !== live.executionId)) return;
    if (event.executionId) live.executionId = event.executionId;
    if (event.type === "text") { live.text += event.delta ?? ""; live.textEnd = event.textEnd; if (!live.at && event.at) live.at = event.at; }
    else if (event.type === "tool_start") { live.text = ""; delete live.at; live.doing = event.phrase || event.tool || ""; }
    else if (event.type === "interim") { live.text = ""; delete live.at; }
    else if (event.type === "retrying" && event.discardPartial) { live.text = ""; delete live.at; }
    else if (event.type === "step_interrupted") { live.text = ""; delete live.at; live.interrupting = true; }
    else if (event.type === "steered") { live.interrupting = false; live.doing = ""; }
  }
  snapshot(agent: string, conversation: string, shown: readonly DisplayEntry[], running: boolean): ConversationLiveState | null {
    if (!running) return null;
    const live = { ...(this.active.get(this.key(agent, conversation)) ?? { text: "", doing: "" }) };
    let through = 0;
    for (const entry of shown) {
      if (entry.kind === "text" && entry.executionId === live.executionId && typeof entry.textThrough === "number") {
        through = Math.max(through, entry.textThrough);
      }
    }
    if (typeof live.textEnd === "number") live.text = live.text.slice(Math.max(0, through - (live.textEnd - live.text.length)));
    return live;
  }
}
