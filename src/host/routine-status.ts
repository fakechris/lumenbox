import type { CheckStatus } from "./routine-check.ts";
import type { Ended, RoutineEnd } from "./routine-end.ts";
import type { RoutineMode } from "./routine-kinds.ts";
import type { DeliverWhen } from "./routine-resolve.ts";
import type { RoutineHold } from "./routine-runs.ts";

export interface RoutineStatus {
  pendingPushes?: number;
  oldestPushMs?: number;
  bufferedWindows?: number;
  windowTiming?: { completed: number; over: number };
  historyUnavailable?: true;
  hostOutbound?: boolean;
  process?: import("./routine-process.ts").RoutineProcess;
  slug: string;
  name: string;
  described: string;
  schedule: string;
  agent: string | undefined;
  runnerId?: string | undefined;
  timezone: string | undefined;
  deliver: string | undefined;
  deliverWhen: DeliverWhen | undefined;
  authoredBy: string | undefined;
  because: string | undefined;
  lastRun: string | undefined;
  /** The next firing by the tick's own rules; absent when it will not fire again. */
  nextRun: string | undefined;
  running: boolean;
  paused: boolean;
  /** Its file says it is off: a person switched it off, whatever the host holds it for. */
  leftOff?: true;
  /** Recurring, one-time (`@at`), or on call (INV-430): the view groups on this. */
  kind: "schedule" | "once" | "webhook" | "message";
  /** The box the routine lives in; absent means the installation's own. */
  boxId: string | undefined;
  /** How it may act (INV-1458); `modeDefaulted` when the file says nothing and auto is assumed. */
  mode: RoutineMode;
  modeDefaulted: boolean;
  observed: { at: string; would: string; agent?: string }[];
  /** The host's pause, when it stopped this routine itself (INV-1665): `paused` is true and this says why. */
  hold: RoutineHold | undefined;
  /** Failed runs in a row, towards the pause. */
  failures: number;
  /** The next five firings, by the tick's rules; empty when paused, ended or on call. */
  upcoming: string[];
  /** The end its file declares, its timed runs so far, and the end it has reached (INV-2654); absent on a routine with none. */
  end?: RoutineEnd;
  runsCounted?: number;
  ended?: Ended;
  check?: CheckStatus;
}
