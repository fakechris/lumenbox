/**
 * Telling the host whether a reply reached its chat (INV-2849).
 *
 * The host keeps a reply owed from the moment its turn ends (host/delivery-recovery.ts `claimOriginal`) until the
 * channel that asked says what came of sending it. Said for the message that asked; a second word about the same
 * message changes nothing, so the failure path may say "failed" after the words already went.
 */

export interface ReplyOutcomeDeps {
  /** `failure`: why the send was not confirmed; absent when the reply's words went. */
  replyOutcome?: (messageId: string, failure?: string) => void;
}

export function replied(deps: ReplyOutcomeDeps, message: { id?: string | undefined }, error?: unknown): void {
  if (message.id === undefined) return;
  deps.replyOutcome?.(message.id, error === undefined ? undefined : (error instanceof Error ? error.message : String(error)) || "the send failed");
}
