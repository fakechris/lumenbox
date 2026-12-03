import type { TurnInterrupt } from "./step-interrupt.ts";

export interface ActiveTurn {
  workId?: string;
  principalId?: string;
  conversation?: string;
  controller: TurnInterrupt;
  /** True while the running turn was started by the user, not by a wake. */
  userDriven: boolean;
  /** A person's work is moving in this turn — their message, or the host continuing it: side work yields (INV-1824). */
  forPerson?: boolean; preempted?: boolean;
}
