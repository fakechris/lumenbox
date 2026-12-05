/**
 * A desktop a routine's run borrows from the box and gives back (docs/120, INV-2684). The host picks the index; the
 * box copies the agent's browser login into it before its browser starts, and on return closes it and drops the copy.
 */

export interface BorrowDisplayRequest {
  /** The free desktop the run borrows: never the agent's own. */
  index: number;
  /** The agent's own desktop, whose browser login is copied one way into the borrowed one. */
  from: number;
  /** The agent's desktop claim, which the borrowed desktop is bound to for the run. */
  owner: string;
}

export interface BorrowDisplayResult {
  index: number;
  /** What was copied, as paths inside the browser profile — never their contents. */
  copied: string[];
}

export interface ReturnDisplayRequest {
  index: number;
  owner: string;
}

export interface ReturnDisplayResult {
  /** The desktop is no longer running; its copied profile is gone either way. */
  stopped: boolean;
  reason?: string;
}
