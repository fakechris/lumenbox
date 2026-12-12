/**
 * Every routine lifecycle transition that a person should hear about, as one discriminated union.
 *
 * Consumers (routine-notices.ts) switch exhaustively on `event.kind` with a `never` guard so
 * adding a new abnormal or terminal routine state without wiring user notification fails typecheck.
 */

import type { NamedEnd } from "./routine-end.ts";
import type { IdledRoutine } from "./routine-idle.ts";
import type { NamedFailure } from "./routine-retry.ts";
import type { NamedStall } from "./routine-stall.ts";

export type RoutineLifecycleEvent =
  | { kind: "idle"; routines: readonly IdledRoutine[]; days: number }
  | { kind: "stalled"; stall: NamedStall }
  | { kind: "ended"; ended: NamedEnd }
  | { kind: "failed"; failure: NamedFailure }
  /** A continuous agent's routine ran well after a failure window (INV-3003). */
  | { kind: "recovered"; recovered: { slug: string; name: string; agent?: string; escalate?: string; failures: number; since?: string } };

export type RoutineLifecycleListener = (event: RoutineLifecycleEvent) => void;
