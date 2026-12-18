import { idempotencyOf } from "../protocol/idempotency.ts";

/**
 * Whether re-executing this call changes nothing outside the conversation.
 *
 * The declaration a resumed turn consults before re-running an interrupted call
 * instead of marking its outcome unknown. Conservative on purpose: only pure reads.
 * `Tasks` is safe for `list` alone — the same tool's `create` makes a task, which is
 * exactly the double-effect this list exists to prevent. `computer` is excluded even
 * for screenshots, because a batch mixes actions and a batch is judged whole.
 */
export function safeToReplay(name: string, input: Record<string, unknown>): boolean {
  return idempotencyOf(name).kind === "read" || (name === "Tasks" && input.action === "list");
}
