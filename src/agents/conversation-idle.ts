/**
 * Waiting on one conversation instead of on everybody (INV-2638).
 *
 * `AgentBus.idle()` answers "is the whole installation quiet": no turn in flight and nothing ready
 * anywhere. That was the same as "the turn I started is over" while a member ran one turn at a time.
 * It stopped being the same when conversations began running side by side: a routine in the main
 * conversation, a job in a child conversation or a colleague at work kept a finished answer from
 * being read, and after ten minutes turned it into an error.
 *
 * Whoever owes one reply — a chat door, a routine reporting to a chat, a waiting webhook — waits
 * here. What it still covers is everything that can add to that reply: the turn itself with all
 * it joins inside it, a turn cut short and queued again, and a turn opened in the same conversation
 * by what arrived while the first one ran. What it no longer covers is anybody else's work; a result
 * that comes back later opens its own turn and travels by its own delivery.
 */
import type { AgentBus } from "./bus.ts";
import { MAIN_CONVERSATION } from "./registry.ts";

type Conversations = Pick<AgentBus, "isActive" | "queuedCount" | "heldCount">;

/** Resolves once this member has no turn in flight in this conversation and nothing there ready to start one. */
export async function conversationIdle(bus: Conversations, agentId: string, conversation: string = MAIN_CONVERSATION, timeoutMs = 10 * 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  // Held messages wait on a person, not on a turn: counting them would wait for somebody who was never asked.
  while (bus.isActive(agentId, conversation) || bus.queuedCount(agentId, conversation) > bus.heldCount(agentId, conversation)) {
    if (Date.now() >= deadline) throw new Error(`${conversation} did not settle within ${timeoutMs / 1000}s`);
    // A poll, as `idle()` is: the turn that ends may queue the next one, so there is no single promise to await.
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
