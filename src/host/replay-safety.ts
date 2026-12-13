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
  if (name === "read_file" || name === "list_dir" || name === "ReadHistory" || name === "SearchHistory") return true;
  if (name === "Tasks" && input.action === "list") return true;
  return false;
}

/**
 * Whether the protocol's own declaration (INV-525) says this call lands the same state
 * twice: a read, or an idempotent write that carries the key making it so. Everything else
 * is `unsafe`, and a restart answers it `outcome_unknown` rather than running it again.
 *
 * Only the declaration counts. A field in the model's input — an `operation_id`, say — is
 * not a contract: no executor here reads it, `bash` does not forward it to the box, and
 * the job ids boxd does dedupe are minted by the tool per dispatch, never taken from the
 * call. A keyed `bash` that took effect before the crash would run again (INV-798).
 */
export function replaysToSameState(name: string, input: Record<string, unknown>): boolean {
  const declared = idempotencyOf(name);
  if (declared.kind === "read") return true;
  if (declared.kind === "idempotent") return declared.key === undefined || input[declared.key] !== undefined;
  return false;
}
